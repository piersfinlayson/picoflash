// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

import { PicobootStatusCmd } from './commands.js';
import { UsbError, StatusError } from './errors.js';
import { Transport } from './transport.js';
import { REQUEST_RESET, REQUEST_GET_COMMAND_STATUS, RESPONSE_GET_COMMAND_STATUS_SIZE } from './constants.js';

/**
 * Waits for a USB transfer on transport's device, closing the device if it
 * takes longer than timeoutMs. A WebUSB transfer can only be cancelled by
 * closing the device, and every later transfer would wait behind it.
 * @param {UsbTransport} transport
 * @param {Promise<any>} transfer
 * @param {number|undefined} timeoutMs - no timeout where undefined
 * @param {string} operation
 * @returns {Promise<any>}
 */
async function withTimeout(transport, transfer, timeoutMs, operation) {
    if (!timeoutMs) {
        return await transfer;
    }

    let timer;
    let timedOut = false;
    const timeout = new Promise(resolve => {
        timer = setTimeout(() => {
            timedOut = true;
            resolve();
        }, timeoutMs);
    });

    try {
        const result = await Promise.race([transfer, timeout]);
        if (!timedOut) {
            return result;
        }
    } finally {
        clearTimeout(timer);
    }

    console.error(`${operation} timed out after ${timeoutMs}ms - closing device`);
    try {
        await transport.device.close();
    } catch (e) {
        console.error(`Failed to close device: ${e.message}`);
    }
    throw new UsbError(`${operation} timed out after ${timeoutMs}ms`, transport.target, null);
}

/**
 * picoflash's WebUSB transport.
 */
export class UsbTransport extends Transport {
    /**
     * @param {USBDevice} device
     * @param {import('./target.js').Target} target
     * @param {number} ifNum
     * @param {number} outEp
     * @param {number} inEp
     * @param {number} inEpMaxPacketSize
     * @param {USBInterface} [usbInterface] - where the interface is already
     *        claimed
     */
    constructor(device, target, ifNum, outEp, inEp, inEpMaxPacketSize, usbInterface) {
        super();
        this.device = device;
        this.target = target;
        this.ifNum = ifNum;
        this.outEp = outEp;
        this.inEp = inEp;
        this.inEpMaxPacketSize = inEpMaxPacketSize;
        this.interface = usbInterface ?? null;
    }

    getTarget() {
        return this.target;
    }

    getMaxTransfer() {
        return null;
    }

    async open(timeouts) {
        if (!this.device.opened) {
            try {
                await this.device.open();
                console.log('Device opened');
            } catch (e) {
                throw new UsbError(`Failed to open device: ${e.message}`, this.target, e);
            }
        }

        try {
            await this.device.selectConfiguration(1);
            console.log('Configuration selected');
        } catch (e) {
            throw new UsbError(`Failed to select configuration: ${e.message}`, this.target, e);
        }

        try {
            await this.device.claimInterface(this.ifNum);
            console.log(`Interface ${this.ifNum} claimed`);
        } catch (e) {
            throw new UsbError(`Failed to claim interface: ${e.message}`, this.target, e);
        }

        this.interface = this.device.configuration.interfaces.find(
            iface => iface.interfaceNumber === this.ifNum
        );
    }

    /**
     * Doesn't throw. Failures are logged.
     */
    async close() {
        // A timed out transfer has already closed the device
        if (!this.device.opened) {
            return;
        }

        try {
            await this.device.releaseInterface(this.ifNum);
            console.log(`Interface ${this.ifNum} released`);
        } catch (e) {
            console.error(`Failed to release interface: ${e.message}`);
        }

        try {
            await this.device.close();
            console.log('Device closed');
        } catch (e) {
            console.error(`Failed to close device: ${e.message}`);
        }
    }

    async command(cmd, data, timeouts) {
        await this.bulkWrite(cmd.toBytes(), true, timeouts);

        let result = new Uint8Array(0);

        if (cmd.isDataTransfer()) {
            if (cmd.direction() === 'IN') {
                result = await this.bulkRead(cmd.getTransferLen(), true, timeouts);
            } else {
                await this.bulkWrite(data, true, timeouts);
            }
        }

        if (cmd.direction() === 'IN') {
            await this.bulkWrite(new Uint8Array([0]), false, timeouts);
        } else {
            await this.bulkRead(1, false, timeouts);
        }

        return result;
    }

    async commandStatus(timeouts) {
        console.log('Getting command status');

        let result;
        try {
            result = await withTimeout(this, this.device.controlTransferIn({
                requestType: 'vendor',
                recipient: 'interface',
                request: REQUEST_GET_COMMAND_STATUS,
                value: 0,
                index: this.interface.interfaceNumber
            }, RESPONSE_GET_COMMAND_STATUS_SIZE), timeouts?.commandStatus, 'Get command status');
        } catch (e) {
            if (e instanceof UsbError) {
                throw e;
            }
            throw new UsbError(`Failed to get command status: ${e.message}`, this.target, e);
        }

        console.log(`Control transfer completed with status: ${result.status}`);
        if (result.status !== 'ok') {
            throw new StatusError(
                `Control transfer returned status: ${result.status}`,
                this.target,
                result.status
            );
        }

        const status = new PicobootStatusCmd(new Uint8Array(result.data.buffer));
        console.log(`Command status: ${status.toString()}`);
        return status;
    }

    async reset(timeouts) {
        console.log('Resetting PICOBOOT interface');

        // INTERFACE_RESET clears HALT on both bulk endpoints if set
        try {
            await withTimeout(this, this.device.controlTransferOut({
                requestType: 'vendor',
                recipient: 'interface',
                request: REQUEST_RESET,
                value: 0,
                index: this.interface.interfaceNumber
            }), timeouts?.reset, 'Interface reset');
            console.log('Interface reset complete');
        } catch (e) {
            if (e instanceof UsbError) {
                throw e;
            }
            throw new UsbError(`Failed to reset PICOBOOT interface: ${e.message}`, this.target, e);
        }
    }

    /**
     * @returns {string} VID:PID
     */
    toString() {
        const hex = (n) => n.toString(16).padStart(4, '0').toUpperCase();
        return `${hex(this.device.vendorId)}:${hex(this.device.productId)}`;
    }

    /**
     * @param {string} direction - 'in' or 'out'
     * @param {number} ep_num
     * @returns {Promise<boolean>}
     */
    async getHaltState(direction, ep_num) {
        const ep_addr = (direction === 'in' ? 0x80 : 0x00) | ep_num;
        const result = await this.device.controlTransferIn({
            requestType: 'standard',
            recipient: 'endpoint',
            request: 0x00,       // GET_STATUS
            value: 0x0000,
            index: ep_addr
        }, 2);

        if (result.status !== 'ok') {
            throw new Error(`GET_STATUS failed: ${result.status}`);
        }
        const status = new DataView(result.data.buffer).getUint16(0, true);
        // Bit 0 of the status indicates whether the endpoint is halted
        return (status & 0x0001) !== 0;
    }

    /**
     * @param {string} direction - 'in' or 'out'
     * @param {number} epAddress
     * @returns {Promise<boolean>}
     */
    async isEndpointHalted(direction, epAddress) {
        const index = direction === 'in'
            ? epAddress | 0x80
            : epAddress & ~0x80;

        const result = await this.device.controlTransferIn({
            requestType: 'standard',
            recipient: 'endpoint',
            request: 0x00,      // GET_STATUS
            value: 0x0000,
            index: index
        }, 2);

        const status = new Uint16Array(result.data.buffer)[0];
        return (status & 0x0001) !== 0;  // bit 0 = ENDPOINT_HALT
    }

    /**
     * @returns {Promise<void>}
     */
    async checkAndClearHalts() {
        try {
            if (await this.isEndpointHalted('in', this.inEp)) {
                console.warn('Endpoint is halted, attempting to clear halt condition');
                await this.device.clearHalt('in', this.inEp);
                console.log('Halt condition cleared');
            }
            if (await this.isEndpointHalted('out', this.outEp)) {
                console.warn('OUT Endpoint is halted, attempting to clear halt condition');
                await this.device.clearHalt('out', this.outEp);
                console.log('OUT Halt condition cleared');
            }
        } catch (e) {
            console.error('Error while checking/clearing halt condition:', e);
        }
    }

    /**
     * @param {number} bufSize
     * @param {boolean} check
     * @param {Object} timeouts
     * @returns {Promise<Uint8Array>}
     */
    async bulkRead(bufSize, check, timeouts) {
        const maxPacketSize = this.inEpMaxPacketSize;
        const transferSize = Math.ceil(bufSize / maxPacketSize) * maxPacketSize;

        try {
            console.log(`Performing bulk read: requested=${bufSize}, transferSize=${transferSize}`);
            const result = await withTimeout(this, this.device.transferIn(this.inEp, transferSize),
                timeouts?.endpoint, 'Bulk read');
            console.log('Bulk read completed');

            if (result.status === 'stall') {
                // Linux/macOS
                // This is a hardware stall clear.  INTERFACE_RESET must still
                // be sent to clear the protocol stall condition.  This will
                // happen when GET_CMD_STATUS is queried after this error is
                // thrown, and that returns an error.
                await this.device.clearHalt('in', this.inEp);
            }
            if (result.status !== 'ok') {
                throw new Error(`Transfer status: ${result.status}`);
            }

            const data = new Uint8Array(result.data.buffer);

            if (check && data.length < bufSize) {
                throw new Error(`Read size mismatch: expected ${bufSize}, got ${data.length}`);
            }

            return data.slice(0, bufSize);
        } catch (e) {
            console.error('Bulk read error:', e);
            if (e instanceof UsbError) {
                throw e;
            }
            // Windows stall path
            //await this.checkAndClearHalts();
            throw new UsbError(`Error from device (${e.message})`, this.target, e);
        }
    }

    /**
     * @param {Uint8Array} data
     * @param {boolean} check
     * @param {Object} timeouts
     * @returns {Promise<number>}
     */
    async bulkWrite(data, check, timeouts) {
        try {
            const result = await withTimeout(this, this.device.transferOut(this.outEp, data),
                timeouts?.endpoint, 'Bulk write');

            if (result.status === 'stall') {
                // Linux/macOS
                // This is a hardware stall clear.  INTERFACE_RESET must still
                // be sent to clear the protocol stall condition.  This will
                // happen when GET_CMD_STATUS is queried after this error is
                // thrown, and that returns an error.
                await this.device.clearHalt('out', this.outEp);
            }
            if (result.status !== 'ok') {
                throw new Error(`Transfer status: ${result.status}`);
            }

            if (check && result.bytesWritten !== data.length) {
                throw new Error(`Write size mismatch: expected ${data.length}, wrote ${result.bytesWritten}`);
            }

            return result.bytesWritten;
        } catch (e) {
            console.error('Bulk write error:', e);
            if (e instanceof UsbError) {
                throw e;
            }
            // Windows stall path
            //await this.checkAndClearHalts();
            throw new UsbError(`Error from device (${e.message})`, this.target, e);
        }
    }
}
