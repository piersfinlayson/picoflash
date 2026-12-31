// Copyright (C) 2025 Piers Finlayson <piers@piers.rocks>
//
// MIT License

export class PicobootError extends Error {
    constructor(message) {
        super(message);
        this.name = 'PicobootError';
    }
}

export class TransportError extends PicobootError {
    /**
     * @param {string} message
     * @param {import('./target.js').Target|null} target
     * @param {*} [cause] - the transport's own error
     */
    constructor(message, target, cause) {
        super(message);
        this.name = 'TransportError';
        this.target = target;
        this.cause = cause;
    }
}

export class UsbError extends TransportError {
    constructor(message, target, originalError) {
        super(message, target, originalError);
        this.name = 'UsbError';
        this.originalError = originalError;
    }
}

export class ProtocolError extends PicobootError {
    constructor(message, target) {
        super(message);
        this.name = 'ProtocolError';
        this.target = target;
    }
}

export class ValidationError extends PicobootError {
    constructor(message, target) {
        super(message);
        this.name = 'ValidationError';
        this.target = target;
    }
}

export class NotFoundError extends PicobootError {
    constructor(message) {
        super(message);
        this.name = 'NotFoundError';
    }
}

export class StatusError extends PicobootError {
    constructor(message, target, status) {
        super(message);
        this.name = 'StatusError';
        this.target = target;
        this.status = status;
    }
}