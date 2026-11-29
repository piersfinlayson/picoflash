// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

import { ProtocolError } from './errors.js';

/**
 * The link to a PICOBOOT target. picoflash's USB transport is one. A
 * transport outside picoflash extends this class and overrides every method.
 *
 * A transport is open or closed. `Picoboot.connect()` opens it and
 * `Picoboot.disconnect()` closes it. Each method receives the `Picoboot`'s
 * timeouts, in milliseconds: `endpoint`, `commandStatus` and `reset`.
 *
 * A transport throws `TransportError` when its link fails.
 */
export class Transport {
    /**
     * @returns {import('./target.js').Target|null} the target, or null if
     *          unknown
     */
    getTarget() {
        return null;
    }

    /**
     * @returns {number|null} the most data, in bytes, in one command, or null
     *          for no limit
     */
    getMaxTransfer() {
        return null;
    }

    /**
     * @param {Object} timeouts
     * @returns {Promise<void>}
     */
    async open(timeouts) {
        throw unimplemented(this, 'open');
    }

    /**
     * @returns {Promise<void>}
     */
    async close() {
        throw unimplemented(this, 'close');
    }

    /**
     * Runs one PICOBOOT command, with its data phase and acknowledgement.
     * @param {import('./commands.js').PicobootCmd} cmd - token already set
     * @param {Uint8Array|null} data - OUT data, or null for none
     * @param {Object} timeouts
     * @returns {Promise<Uint8Array>} the IN data, empty if none
     */
    async command(cmd, data, timeouts) {
        throw unimplemented(this, 'command');
    }

    /**
     * @param {Object} timeouts
     * @returns {Promise<import('./commands.js').PicobootStatusCmd>} the last
     *          command's status
     */
    async commandStatus(timeouts) {
        throw unimplemented(this, 'commandStatus');
    }

    /**
     * Resets the PICOBOOT interface.
     * @param {Object} timeouts
     * @returns {Promise<void>}
     */
    async reset(timeouts) {
        throw unimplemented(this, 'reset');
    }

    /**
     * @returns {string} the transport's description, for `Picoboot.getInfo()`
     */
    toString() {
        return 'transport';
    }
}

function unimplemented(transport, method) {
    return new ProtocolError(`${transport.constructor.name} doesn't implement ${method}()`,
        transport.getTarget());
}
