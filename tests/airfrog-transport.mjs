// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Tests AirfrogTarget against a mock Airfrog client that decodes PICOBOOT
// COMMAND requests as the AWP specification lays them out.
//
// Usage: node tests/airfrog-transport.mjs

import { Picoboot } from '../pkg/picoboot.js';
import { ProtocolError, TransportError } from '../pkg/errors.js';
import { AirfrogTarget, AIRFROG_TEXT } from '../pkg/airfrog-transport.js';

// The library logs every command
console.log = () => {};
console.error = () => {};
console.debug = () => {};

const CMD_ERASE = 0x03, CMD_READ = 0x84, CMD_WRITE = 0x05;
const STATUS_INVALID_STATE = 9;

const Service = { PICOBOOT_RP2350_SWD: 3, PICOBOOT_ORICP: 4, PICOBOOT_RP2040_SWD: 7 };
const Operation = {
    PICOBOOT_RP2350_SWD_COMMAND: 1, PICOBOOT_RP2350_SWD_INTERFACE_RESET: 2,
    PICOBOOT_ORICP_COMMAND: 1, PICOBOOT_ORICP_INTERFACE_RESET: 2,
    PICOBOOT_RP2040_SWD_COMMAND: 1, PICOBOOT_RP2040_SWD_INTERFACE_RESET: 2,
};
const client = { Service, Operation };

class MockAirfrog {
    constructor(services, maxTransfer = 4096) {
        this.services = services;
        this.maxTransfer = maxTransfer;
        this.flash = new Map();
        this.requests = [];
        this.claims = 0;
        this.fault = null;
        this.closed = false;
    }
    getTarget() {
        return { supports: (service, operation) => this.services.includes(service) && operation <= 2 };
    }
    getHost() { return 'airfrog.test'; }
    getMaxTransfer() { return this.maxTransfer; }
    isClosed() { return this.closed; }
    async claim() { this.claims += 1; }
    release() { this.claims -= 1; }
    async targetCmd(service, operation, fields) {
        this.requests.push({ service, operation, length: fields.length });
        this.timeouts = this.timeouts ?? [];
        if (operation === 2) {
            return new Uint8Array(0);
        }
        // timeout_ms u32, packet 32 bytes, out_data the rest
        const v = new DataView(fields.buffer, fields.byteOffset, fields.byteLength);
        const packet = new DataView(fields.buffer, fields.byteOffset + 4, 32);
        const id = packet.getUint8(8);
        const transfer = packet.getUint32(12, true);
        const addr = packet.getUint32(16, true);
        const out = fields.subarray(36);
        this.timeouts.push(v.getUint32(0, true));
        const status = new Uint8Array(16);
        const sv = new DataView(status.buffer);
        if (this.fault !== null) {
            sv.setUint32(4, this.fault, true);
            this.fault = null;
            return status;
        }
        if (id === CMD_WRITE) {
            out.forEach((b, i) => this.flash.set(addr + i, b));
            return status;
        }
        if (id === CMD_READ) {
            const response = new Uint8Array(16 + transfer);
            response.set(status);
            for (let i = 0; i < transfer; i++) response[16 + i] = this.flash.get(addr + i) ?? 0xff;
            return response;
        }
        return status;
    }
}

let failures = 0;
const check = (ok, what) => { if (!ok) { failures++; process.stdout.write(`FAIL ${what}\n`); } else process.stdout.write(`ok   ${what}\n`); };
const rejects = async (p) => { try { await p; } catch (e) { return e; } return null; };

const image = Uint8Array.from({ length: 10000 }, (_, i) => (i * 7) & 0xff);
{
    const mock = new MockAirfrog([Service.PICOBOOT_RP2350_SWD]);
    const transport = new AirfrogTarget(mock, client);
    check(transport.getService() === Service.PICOBOOT_RP2350_SWD && transport.getAirfrog() === mock,
        'the service in TARGET is used');
    check(transport.getTarget().type === 'RP2350' && transport.getMaxTransfer() === 4096, 'RP2350 and max_transfer');
    let e = await rejects(transport.command(null, null, { endpoint: 1000 }));
    check(e instanceof TransportError && e.message === AIRFROG_TEXT.NOT_OPEN, 'a command before open fails');

    const picoboot = Picoboot.fromTransport(transport);
    check(picoboot.getInfo() === 'airfrog airfrog.test', 'getInfo() is airfrog HOST');
    await picoboot.flashEraseAndWrite(0x10000000, image);
    const writes = mock.requests.filter(r => r.length > 36);
    check(writes.length === 3 && writes.every(w => w.length - 36 <= 4096), 'writes split at max_transfer');
    check(image.every((b, i) => mock.flash.get(0x10000000 + i) === b), 'out_data starts at offset 36');
    check(mock.timeouts.every(t => t === 5000) && mock.requests.some(r => r.operation === 2 && r.length === 0),
        'timeout_ms is at offset 0 and INTERFACE_RESET has no fields');
    const read = await picoboot.flashRead(0x10000000, image.length);
    check(read.every((b, i) => b === image[i]), 'in_data starts at offset 16');
    check(mock.claims === 0, 'the claim is released after each operation');

    await picoboot.connect();
    mock.fault = STATUS_INVALID_STATE;
    e = await rejects(picoboot.getConnection().flashRead(0x10000000, 16));
    check(e instanceof ProtocolError && e.message === AIRFROG_TEXT.COMMAND_FAILED('RP2350', 'INVALID_STATE')
        && e.status.getStatusName() === 'INVALID_STATE', `a failed status (${e?.message})`);
    check((await picoboot.getConnection().getCommandStatus()).getStatusName() === 'INVALID_STATE',
        'commandStatus() is the last status');

    mock.services = [];
    mock.requests = [];
    e = await rejects(picoboot.getConnection().flashRead(0x10000000, 16));
    check(e instanceof TransportError && e.message === AIRFROG_TEXT.TARGET_RESTARTED && mock.requests.length === 0,
        'a service TARGET no longer lists fails without sending');
    mock.services = [Service.PICOBOOT_RP2350_SWD];
    mock.closed = true;
    e = await rejects(picoboot.getConnection().flashRead(0x10000000, 16));
    check(e instanceof TransportError && e.message === AIRFROG_TEXT.CLOSED && mock.requests.length === 0,
        'a closed connection fails without sending');
    mock.closed = false;
    await picoboot.disconnect();
}
{
    const mock = new MockAirfrog([Service.PICOBOOT_RP2040_SWD]);
    const transport = new AirfrogTarget(mock, client);
    check(transport.getTarget().type === 'RP2040', 'the RP2040 service is an RP2040');
}
{
    const mock = new MockAirfrog([Service.PICOBOOT_ORICP]);
    const transport = new AirfrogTarget(mock, client);
    check(transport.getService() === Service.PICOBOOT_ORICP && transport.getTarget() === null,
        'firmware has no target');
    let e = null;
    try { Picoboot.fromTransport(transport); } catch (err) { e = err; }
    check(e instanceof ProtocolError, 'fromTransport() fails without a target');
}
for (const services of [[], [Service.PICOBOOT_RP2350_SWD, Service.PICOBOOT_RP2040_SWD]]) {
    let e = null;
    try { new AirfrogTarget(new MockAirfrog(services), client); } catch (err) { e = err; }
    check(e instanceof ProtocolError && e.message === AIRFROG_TEXT.SERVICE_COUNT(services.length),
        `${services.length} PICOBOOT services fail`);
}
{
    const mock = new MockAirfrog([Service.PICOBOOT_RP2350_SWD]);
    mock.claim = async () => { throw Object.assign(new Error('Target is in use by another client'), { code: 'BUSY' }); };
    const e = await rejects(new AirfrogTarget(mock, client).open({ endpoint: 1000 }));
    check(e instanceof TransportError && e.cause?.code === 'BUSY', 'open() fails with the claim error as its cause');
}

process.stdout.write(failures ? `${failures} FAILED\n` : 'all passed\n');
process.exit(failures ? 1 : 0);
