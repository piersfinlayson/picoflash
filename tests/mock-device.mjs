// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Tests flash command chunking and transfer timeouts against a mock PICOBOOT
// device, and the transport interface against a fake transport.
//
// Usage: node tests/mock-device.mjs

import { Picoboot } from '../pkg/picoboot.js';
import { Target } from '../pkg/target.js';
import { UsbError, TransportError, ProtocolError } from '../pkg/errors.js';
import { Transport, PicobootStatusCmd } from '../pkg/index.js';

// The library logs every transfer
console.log = () => {};
console.error = () => {};

const CMD_ERASE = 0x03, CMD_READ = 0x84, CMD_WRITE = 0x05, CMD_EXIT_XIP = 0x06;

class MockDevice {
    constructor() {
        this.opened = false;
        this.flash = new Map();
        this.cmds = [];
        this.pending = null;      // command awaiting its data phase
        this.hangWriteAt = null;  // address of a write whose data never completes
        this.closes = 0;
        this.opens = 0;
        this.configuration = { interfaces: [{ interfaceNumber: 0 }] };
        this.vendorId = 0x2e8a;
        this.productId = 0x000f;
    }
    async open() { this.opened = true; this.opens++; }
    async close() { this.opened = false; this.closes++; }
    async selectConfiguration() {}
    async claimInterface() {}
    async releaseInterface() {}
    async controlTransferOut() { this.check(); return { status: 'ok' }; }
    async controlTransferIn() { this.check(); return { status: 'ok', data: new DataView(new ArrayBuffer(16)) }; }
    check() { if (!this.opened) throw new Error('device closed'); }
    async transferOut(ep, data) {
        this.check();
        if (this.pending && this.pending.id === CMD_WRITE) {
            const cmd = this.pending;
            this.pending = null;
            if (cmd.addr === this.hangWriteAt) return new Promise(() => {});
            for (let i = 0; i < data.length; i++) this.flash.set(cmd.addr + i, data[i]);
            this.ack = true;
            return { status: 'ok', bytesWritten: data.length };
        }
        if (data.length === 32) {
            const v = new DataView(data.buffer, data.byteOffset, 32);
            const cmd = { id: v.getUint8(8), len: v.getUint32(12, true), addr: v.getUint32(16, true), size: v.getUint32(20, true) };
            this.cmds.push(cmd);
            if (cmd.id === CMD_WRITE || cmd.id === CMD_READ) this.pending = cmd;
            else this.ack = true;
            return { status: 'ok', bytesWritten: 32 };
        }
        return { status: 'ok', bytesWritten: data.length };  // ack after an IN command
    }
    async transferIn(ep, len) {
        this.check();
        if (this.pending && this.pending.id === CMD_READ) {
            const cmd = this.pending;
            this.pending = null;
            const out = new Uint8Array(len);
            for (let i = 0; i < cmd.size; i++) out[i] = (cmd.addr + i) & 0xff;
            return { status: 'ok', data: new DataView(out.buffer) };
        }
        return { status: 'ok', data: new DataView(new ArrayBuffer(len)) };
    }
}

let failures = 0;
const check = (ok, what) => { if (!ok) { failures++; process.stdout.write(`FAIL ${what}\n`); } else process.stdout.write(`ok   ${what}\n`); };

const KB = 1024;
const timeouts = { endpoint: 200, reset: 200, commandStatus: 200 };
const dev = new MockDevice();
const pb = new Picoboot(dev, new Target('RP2350'), 0, 1, 2, 64, timeouts);

// Write a 1.69MB image
const image = new Uint8Array(0x1b0000).map((_, i) => (i * 7) & 0xff);
await pb.flashWrite(0x10000000, image);
const writes = dev.cmds.filter(c => c.id === CMD_WRITE);
check(writes.length === 27, `write split into 27 commands (got ${writes.length})`);
check(writes.every((c, i) => c.addr === 0x10000000 + i * 64 * KB && c.len === Math.min(64 * KB, image.length - i * 64 * KB)), 'write addresses and lengths');
check(image.every((b, i) => dev.flash.get(0x10000000 + i) === b), 'written data matches image');
check(dev.cmds.filter(c => c.id === CMD_EXIT_XIP).length === 1, 'one EXIT_XIP before the write');

// Erase 1.69MB
dev.cmds = [];
await pb.flashErase(0x10000000, 0x1b0000);
const erases = dev.cmds.filter(c => c.id === CMD_ERASE);
check(erases.length === 27 && erases.every((c, i) => c.addr === 0x10000000 + i * 64 * KB && c.size === 64 * KB && c.len === 0), 'erase split into 27 64KB commands');

// Read 200KB
dev.cmds = [];
const data = await pb.flashRead(0x10001000, 200 * KB);
const reads = dev.cmds.filter(c => c.id === CMD_READ);
check(reads.length === 4 && reads[3].size === 200 * KB - 3 * 64 * KB, 'read split into 4 commands');
check(data.length === 200 * KB && data.every((b, i) => b === ((0x10001000 + i) & 0xff)), 'read data assembled in order');

// A write that never completes times out, closes the device and recovers
await pb.connect();
dev.hangWriteAt = 0x10020000;
const start = Date.now();
let err = null;
try { await pb.flashWrite(0x10000000, image); } catch (e) { err = e; }
check(err instanceof UsbError && /timed out after 200ms/.test(err.message), `timeout throws UsbError (${err && err.message})`);
check(Date.now() - start < 2000, 'timeout fires promptly');
check(!dev.opened && dev.closes >= 1, 'device closed on timeout');
check(!pb.isConnected(), 'isConnected() false after timeout');

dev.hangWriteAt = null;
const opensBefore = dev.opens;
await pb.flashWrite(0x10000000, image.subarray(0, 4 * KB));
check(dev.opens === opensBefore + 1, 'next call reopens the device');
await pb.connect();
check(pb.isConnected(), 'connect() after timeout connects again');


// The USB transport
check(new UsbError('x', null, null) instanceof TransportError, 'UsbError is a TransportError');
check(pb.getInfo() === '2E8A:000F', 'getInfo() over USB is VID:PID');
check((await pb.getConnection().bulkRead(4, false)).length === 4, 'deprecated bulkRead() works over USB');

// A fake transport. It runs READ, WRITE, FLASH_ERASE, OTP_READ and GET_INFO
// against its own flash and records each call.
class FakeTransport extends Transport {
    constructor(target, maxTransfer) {
        super();
        this.target = target;
        this.maxTransfer = maxTransfer;
        this.flash = new Map();
        this.calls = [];
        this.cmds = [];
        this.opened = false;
        this.fail = null;
    }
    getTarget() { return this.target; }
    getMaxTransfer() { return this.maxTransfer; }
    async open(timeouts) { this.calls.push(['open', timeouts]); this.opened = true; }
    async close() { this.calls.push(['close']); this.opened = false; }
    async reset(timeouts) { this.calls.push(['reset', timeouts]); }
    async commandStatus(timeouts) {
        const bytes = new Uint8Array(16);
        new DataView(bytes.buffer).setUint32(4, 9, true);
        return new PicobootStatusCmd(bytes);
    }
    async command(cmd, data, timeouts) {
        if (this.fail) throw this.fail;
        const b = cmd.toBytes();
        const v = new DataView(b.buffer);
        const c = { id: cmd.id(), token: v.getUint32(4, true), len: cmd.getTransferLen(),
            addr: v.getUint32(16, true), size: v.getUint32(20, true), timeouts };
        this.cmds.push(c);
        if (this.maxTransfer !== null && c.len > this.maxTransfer) {
            throw new TransportError(`${c.len} bytes is over the limit`, this.target, null);
        }
        if (c.id === CMD_WRITE) {
            data.forEach((x, i) => this.flash.set(c.addr + i, x));
        } else if (c.id === CMD_READ) {
            return Uint8Array.from({ length: c.len }, (_, i) => (c.addr + i) & 0xff);
        } else if (c.id === 0x8C) {
            const first = v.getUint16(16, true);
            return Uint8Array.from({ length: c.len }, (_, i) => (first * 2 + i) & 0xff);
        } else if (c.id === 0x8B) {
            const r = new Uint8Array(c.len);
            new DataView(r.buffer).setUint32(0, 3, true);
            return r;
        }
        return new Uint8Array(0);
    }
    toString() { return 'fake transport'; }
}

let threw = null;
try { Picoboot.fromTransport(new FakeTransport(null, null)); } catch (e) { threw = e; }
check(threw instanceof ProtocolError, 'fromTransport() throws ProtocolError for an unknown target');

const fake = new FakeTransport(new Target('CUSTOM', 0x1209, 0xf542), 4096);
const fpb = Picoboot.fromTransport(fake);
check(!fpb.isConnected(), 'not connected before connect()');
await fpb.connect();
check(fpb.isConnected() && fake.opened, 'connect() opens the transport');
check(fake.calls[0][0] === 'open' && fake.calls[0][1] === fpb.timeouts, 'open() receives the timeouts');
check(fake.cmds.some(c => c.id === 0x8B) && fpb.getTarget().type === 'RP2350', 'chip detected over the transport');
check(fpb.getInfo() === 'fake transport', 'getInfo() is the transport\'s toString()');
check(fpb.getUsbDeviceInfo() === null, 'getUsbDeviceInfo() is null');

fake.cmds = [];
await fpb.flashWrite(0x10000000, image.subarray(0, 10000));
const fw = fake.cmds.filter(c => c.id === CMD_WRITE);
check(fw.length === 3 && fw[0].len === 4096 && fw[2].len === 10000 - 8192 && fw[1].addr === 0x10001000,
    'write split at the transport\'s limit');
check(image.subarray(0, 10000).every((b, i) => fake.flash.get(0x10000000 + i) === b), 'written data matches over the transport');
check(new Set(fake.cmds.map(c => c.token)).size === fake.cmds.length, 'each command has its own token');

fake.maxTransfer = 1000;
fake.cmds = [];
await fpb.flashWrite(0x10000000, image.subarray(0, 2000));
check(fake.cmds.filter(c => c.id === CMD_WRITE).map(c => c.len).join() === '768,768,464',
    'write split into whole pages under a limit that isn\'t one');

fake.cmds = [];
const fr = await fpb.flashRead(0x10000100, 2500);
check(fake.cmds.filter(c => c.id === CMD_READ).length === 3 && fr.every((b, i) => b === ((0x10000100 + i) & 0xff)),
    'read split at the transport\'s limit');

fake.cmds = [];
fake.maxTransfer = 64;
const otp = await fpb.getConnection().otpRead(10, 100, true);
const otpCmds = fake.cmds.filter(c => c.id === 0x8C);
check(otpCmds.length === 4 && otp.length === 200 && otp.every((b, i) => b === ((20 + i) & 0xff)),
    'OTP read split at the transport\'s limit');

fake.maxTransfer = null;
fake.cmds = [];
await fpb.flashRead(0x10000000, 200 * KB);
check(fake.cmds.filter(c => c.id === CMD_READ).length === 4, 'no limit uses 64KB commands');

fake.cmds = [];
await fpb.flashErase(0x10000000, 128 * KB);
check(fake.cmds.filter(c => c.id === CMD_ERASE).length === 2, 'erase over the transport');
check(fake.cmds.every(c => c.timeouts === fpb.timeouts), 'commands receive the timeouts');

check((await fpb.getConnection().getCommandStatus()).getStatusName() === 'INVALID_STATE', 'commandStatus() passes through');

threw = null;
try { await fpb.getConnection().bulkRead(4, false); } catch (e) { threw = e; }
check(threw instanceof ProtocolError, 'deprecated bulkRead() throws over another transport');

fake.fail = new TransportError('link down', fake.target, null);
threw = null;
try { await fpb.flashRead(0x10000000, 16); } catch (e) { threw = e; }
check(threw === fake.fail, 'a TransportError reaches the caller');
fake.fail = null;

await fpb.disconnect();
check(!fpb.isConnected() && !fake.opened, 'disconnect() closes the transport');

// A transport built against another copy of picoflash doesn't extend this
// copy's Transport.
const foreign = new FakeTransport(new Target('RP2350'), 4096);
Object.setPrototypeOf(foreign, Object.assign(Object.create(Object.prototype),
    Object.fromEntries(Object.getOwnPropertyNames(FakeTransport.prototype)
        .map(n => [n, FakeTransport.prototype[n]]))));
check(!(foreign instanceof Transport), 'foreign transport isn\'t an instance of Transport');
const forPb = Picoboot.fromTransport(foreign);
const forData = await forPb.flashRead(0x10000000, 32);
check(forData.length === 32 && !forPb.isConnected(), 'foreign transport reads and closes');

process.stdout.write(failures ? `${failures} FAILED\n` : 'all passed\n');
process.exit(failures ? 1 : 0);
