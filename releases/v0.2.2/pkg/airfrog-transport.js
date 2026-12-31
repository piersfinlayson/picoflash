// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The transport for a target reached through one of Airfrog's PICOBOOT
// services, over Airfrog's WebSocket protocol (AWP). The JavaScript version
// of the Rust crate picoboot-airfrog.
//
// `airfrog` is Airfrog's client library's `Airfrog`, and `client` is the
// library's `airfrog.js` module, which exports `Service` and `Operation`.
//
//     const picoboot = Picoboot.fromTransport(new AirfrogTarget(airfrog, client));
//     const data = await picoboot.flashRead(0x10000000, 256);
//
// An AirfrogTarget uses the PICOBOOT service the last TARGET listed when it
// was made. A command to that service once TARGET no
// longer lists it fails without being sent. After a reboot, make a new
// AirfrogTarget.

import { PicobootStatusCmd } from './commands.js';
import { ProtocolError, TransportError } from './errors.js';
import { Target } from './target.js';
import { Transport } from './transport.js';

export const AIRFROG_TEXT = {
    SERVICE_COUNT: (count) => `Airfrog offers ${count} PICOBOOT services, expected 1`,
    INVALID_REPLY: 'Invalid PICOBOOT reply from Airfrog.',
    COMMAND_FAILED: (target, status) => `PICOBOOT command failed on ${target}: ${status}`,
    TARGET_RESTARTED: 'Target restarted. Try again.',
    NOT_OPEN: 'PICOBOOT service not open',
    OUT_DATA_LENGTH: (out, transfer) => `OUT data is ${out} bytes and dTransferLength is ${transfer}`,
    TRANSFER_TOO_LARGE: (len, max) => `Transfer of ${len} bytes is larger than Airfrog's limit of ${max}`,
    CLOSED: 'Connection to Airfrog closed.',
};

/** The size of the COMMAND request's timeout_ms and the PICOBOOT command packet, in bytes. */
const TIMEOUT_LEN = 4;
const PACKET_LEN = 32;
/** The size of the COMMAND response's status, as PICOBOOT's GET_COMMAND_STATUS returns it. */
const STATUS_LEN = 16;

/**
 * How much longer than the operation's timeout_ms the client waits for
 * Airfrog's response. Airfrog fails a command whose target stops responding
 * for 3 s.
 */
const RESPONSE_ALLOWANCE_MS = 5000;

const STATUS_OK = 0;

/** The PICOBOOT services and the names of their COMMAND and INTERFACE_RESET operations. */
const PICOBOOT_SERVICES = [
    { service: 'PICOBOOT_RP2350_SWD', command: 'PICOBOOT_RP2350_SWD_COMMAND', reset: 'PICOBOOT_RP2350_SWD_INTERFACE_RESET' },
    { service: 'PICOBOOT_ORICP', command: 'PICOBOOT_ORICP_COMMAND', reset: 'PICOBOOT_ORICP_INTERFACE_RESET' },
    { service: 'PICOBOOT_RP2040_SWD', command: 'PICOBOOT_RP2040_SWD_COMMAND', reset: 'PICOBOOT_RP2040_SWD_INTERFACE_RESET' },
];

/**
 * The target reached through Airfrog's PICOBOOT service. Each open claims the
 * target on the Airfrog connection and each close releases it.
 */
export class AirfrogTarget extends Transport {
    #airfrog;
    #service;
    #command;
    #interfaceReset;
    #chip;
    #status = new Uint8Array(STATUS_LEN);
    #opens = 0;

    /**
     * Uses the one PICOBOOT service in the last TARGET that supports COMMAND.
     * @param {object} airfrog - Airfrog's client library's `Airfrog`
     * @param {object} client - the library's `airfrog.js` module, for `Service` and `Operation`
     * @throws {ProtocolError} when TARGET lists none or more than one, for
     *         example while Airfrog identifies the target
     */
    constructor(airfrog, { Service, Operation }) {
        super();
        const target = airfrog.getTarget();
        const services = PICOBOOT_SERVICES.filter(s => target.supports(Service[s.service], Operation[s.command]));
        if (services.length !== 1) {
            throw new ProtocolError(AIRFROG_TEXT.SERVICE_COUNT(services.length), null);
        }
        this.#airfrog = airfrog;
        this.#service = Service[services[0].service];
        this.#command = Operation[services[0].command];
        this.#interfaceReset = Operation[services[0].reset];
        this.#chip = { [Service.PICOBOOT_RP2350_SWD]: 'RP2350', [Service.PICOBOOT_RP2040_SWD]: 'RP2040' }[this.#service] ?? null;
    }

    /** @returns {number} the PICOBOOT service in use */
    getService() {
        return this.#service;
    }

    /** @returns {object} the Airfrog connection */
    getAirfrog() {
        return this.#airfrog;
    }

    /**
     * From the service: the RP2350 or RP2040 boot ROM, and null for
     * firmware.
     * @returns {Target|null}
     */
    getTarget() {
        return this.#chip && new Target(this.#chip);
    }

    /** @returns {number} HELLO's max_transfer */
    getMaxTransfer() {
        return this.#airfrog.getMaxTransfer();
    }

    async open(timeouts) {
        try {
            await this.#airfrog.claim(timeouts.endpoint);
        } catch (e) {
            throw this.#failure(e.message, e);
        }
        this.#opens += 1;
    }

    async close() {
        if (this.#opens === 0) {
            console.warn(`${this} closed more times than it was opened`);
            return;
        }
        this.#opens -= 1;
        this.#airfrog.release();
    }

    async command(cmd, data, timeouts) {
        this.#checkOpen();
        const transferLen = cmd.getTransferLen();
        const max = this.#airfrog.getMaxTransfer();
        if (transferLen > max) {
            throw this.#failure(AIRFROG_TEXT.TRANSFER_TOO_LARGE(transferLen, max));
        }
        const out = cmd.isDataTransfer() && cmd.direction() === 'OUT' ? data : new Uint8Array(0);
        const outLen = cmd.direction() === 'OUT' ? transferLen : 0;
        if ((out?.length ?? 0) !== outLen) {
            throw this.#failure(AIRFROG_TEXT.OUT_DATA_LENGTH(out?.length ?? 0, outLen));
        }
        this.#checkListed(this.#command);

        const timeoutMs = timeouts.endpoint;
        const request = new Uint8Array(TIMEOUT_LEN + PACKET_LEN + outLen);
        new DataView(request.buffer).setUint32(0, timeoutMs, true);
        request.set(cmd.toBytes(), TIMEOUT_LEN);
        request.set(out ?? [], TIMEOUT_LEN + PACKET_LEN);

        let response;
        try {
            response = await this.#airfrog.targetCmd(this.#service, this.#command, request,
                timeoutMs + RESPONSE_ALLOWANCE_MS);
        } catch (e) {
            throw this.#failure(e.message, e);
        }

        if (response.length < STATUS_LEN) {
            console.debug(`${response.length}-byte COMMAND response`);
            throw this.#failure(AIRFROG_TEXT.INVALID_REPLY);
        }
        this.#status = response.slice(0, STATUS_LEN);
        const inData = response.subarray(STATUS_LEN);
        const status = new PicobootStatusCmd(this.#status);
        const ok = status.getStatusCode() === STATUS_OK;
        const expected = ok && cmd.direction() === 'IN' ? transferLen : 0;
        if (inData.length !== expected) {
            console.debug(`${inData.length} bytes of IN data, expected ${expected}`);
            throw this.#failure(AIRFROG_TEXT.INVALID_REPLY);
        }
        if (!ok) {
            const target = this.getTarget()?.toString() ?? this.toString();
            const error = new ProtocolError(AIRFROG_TEXT.COMMAND_FAILED(target, status.getStatusName()), this.getTarget());
            error.status = status;
            throw error;
        }
        return inData;
    }

    async commandStatus(timeouts) {
        this.#checkOpen();
        return new PicobootStatusCmd(this.#status);
    }

    async reset(timeouts) {
        this.#checkOpen();
        this.#checkListed(this.#interfaceReset);
        try {
            await this.#airfrog.targetCmd(this.#service, this.#interfaceReset, new Uint8Array(0),
                timeouts.reset + RESPONSE_ALLOWANCE_MS);
        } catch (e) {
            throw this.#failure(e.message, e);
        }
        this.#status = new Uint8Array(STATUS_LEN);
    }

    /** @returns {string} airfrog HOST */
    toString() {
        return `airfrog ${this.#airfrog.getHost()}`;
    }

    #failure(message, cause) {
        return new TransportError(message, this.getTarget(), cause);
    }

    #checkOpen() {
        if (this.#opens === 0) {
            throw this.#failure(AIRFROG_TEXT.NOT_OPEN);
        }
    }

    /** Fails without sending, where the connection is closed or TARGET no longer lists operation. */
    #checkListed(operation) {
        if (this.#airfrog.isClosed()) {
            throw this.#failure(AIRFROG_TEXT.CLOSED);
        }
        if (!this.#airfrog.getTarget().supports(this.#service, operation)) {
            console.debug(`Airfrog no longer offers service ${this.#service} operation ${operation}`);
            throw this.#failure(AIRFROG_TEXT.TARGET_RESTARTED);
        }
    }
}
