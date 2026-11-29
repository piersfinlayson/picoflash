// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Adds to airfrog-site's fake Airfrog in a browser (tests/ui/fake-airfrog.mjs)
// an RP2040 or RP2350 boot ROM with flash: PICOBOOT's erase, write, read, exit
// XIP and reboot commands, and the targets a reset leads to. airfrog-extension.chrome.mjs
// imports it into the page, so it imports nothing.
//
// install(fake) replaces each session's targetCmd(). fake.rp holds:
//   boot, running   the targets after a reset into the bootloader and a reset
//   stuck           true: a reset leaves the target as it is
//   corruptAt       the address of a written byte that reads back inverted
//   dropAfter       the number of write commands after which the connection
//                   closes, 0 for none
//   delayMs         how long a read or write command takes
// fake.flash is the flash by address, and fake.commands each PICOBOOT
// command as { id, address, size }.

const TARGET_CMD = 0x22;
const RESET = 1, SWD_MEMORY = 2, PICOBOOT_RP2350_SWD = 3, PICOBOOT_ORICP = 4, PICOBOOT_RP2040_SWD = 7, GPIO = 6;
const PICOBOOT_MAGIC = 0x431fd10b;
const CMD = { REBOOT: 0x02, ERASE: 0x03, WRITE: 0x05, EXIT_XIP: 0x06, REBOOT2: 0x0a, READ: 0x84 };

const target = (targetid, firmware, fwFlags, services) =>
    ({ state: 1, swd: 0x3f, targetid, firmware, fwFlags, services: [[RESET, 0], [SWD_MEMORY, 0], ...services, [GPIO, 0]] });
const firmware = (services) => ({ ...target(0x00040927, 1, 1, services), services: [[RESET, 1], [SWD_MEMORY, 0], ...services, [GPIO, 0]] });
export const TARGETS = {
    identifying: { state: 0, swd: 0, targetid: 0, firmware: 0, fwFlags: 0, services: [[RESET, 0], [GPIO, 0]] },
    rp2350Boot: target(0x00040927, 0, 0, [[PICOBOOT_RP2350_SWD, 0]]),
    rp2350Running: target(0x00040927, 0, 0, []),
    // Firmware with PICOBOOT and a reset that can't select the bootloader
    rp2350Firmware: firmware([[PICOBOOT_ORICP, 0]]),
    rp2040Boot: target(0x01002927, 0, 0, [[PICOBOOT_RP2040_SWD, 0]]),
    rp2040Running: target(0x01002927, 0, 0, []),
    stm32: target((0x410 << 12) | (0x020 << 1) | 1, 0, 0, []),
};

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u32 = (v) => { const b = new Uint8Array(4); view(b).setUint32(0, v >>> 0, true); return b; };
const cat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
};

export function install(fake) {
    fake.flash = new Map();
    fake.commands = [];
    fake.rp = { boot: TARGETS.rp2350Boot, running: TARGETS.rp2350Running, stuck: false, corruptAt: null, dropAfter: 0, delayMs: 0 };
    let writes = 0;

    function targetCmd(p) {
        const v = view(p);
        const service = v.getUint16(0, true), op = v.getUint16(2, true), fields = p.subarray(4);
        if (!fake.target.services.some(([s, o]) => s === service && (o === 0 || o === op))) return this.error(3);
        if (fake.claimHolder !== this && service !== SWD_MEMORY) return this.error(2);
        if (service === RESET) {
            const before = fake.target;
            setTimeout(() => {
                fake.setTarget(TARGETS.identifying);
                this.respond(TARGET_CMD, new Uint8Array(0));
                setTimeout(() => fake.setTarget(fake.rp.stuck ? before : op === 1 ? fake.rp.running : fake.rp.boot), 20);
            }, 0);
            return undefined;
        }
        if (op === 2) return this.respond(TARGET_CMD, new Uint8Array(0));
        return picoboot.call(this, fields.subarray(4, 36), fields.subarray(36));
    }

    function picoboot(packet, out) {
        const pv = view(packet);
        const token = pv.getUint32(4, true), id = packet[8];
        const len = pv.getUint32(12, true), address = pv.getUint32(16, true), size = pv.getUint32(20, true);
        const status = (code) => cat(u32(token), u32(code), new Uint8Array([id, 0]), new Uint8Array(6));
        const ok = (data = new Uint8Array(0)) => {
            const send = () => this.respond(TARGET_CMD, cat(status(0), data));
            return fake.rp.delayMs && (id === CMD.WRITE || id === CMD.READ) ? setTimeout(send, fake.rp.delayMs) : send();
        };
        if (pv.getUint32(0, true) !== PICOBOOT_MAGIC) return this.respond(TARGET_CMD, status(1));
        fake.commands.push({ id, address, size });
        switch (id) {
            case CMD.ERASE:
                for (let i = 0; i < size; i++) fake.flash.delete(address + i);
                return ok();
            case CMD.WRITE:
                out.forEach((b, i) => fake.flash.set(address + i, b));
                if (fake.rp.corruptAt !== null && address <= fake.rp.corruptAt && fake.rp.corruptAt < address + out.length) {
                    fake.flash.set(fake.rp.corruptAt, ~fake.flash.get(fake.rp.corruptAt) & 0xff);
                }
                writes += 1;
                if (fake.rp.dropAfter && writes >= fake.rp.dropAfter) {
                    this.close(1006);
                    return undefined;
                }
                return ok();
            case CMD.READ:
                return ok(Uint8Array.from({ length: len }, (_, i) => fake.flash.get(address + i) ?? 0xff));
            case CMD.REBOOT:
                this.respond(TARGET_CMD, status(0));
                fake.setTarget(TARGETS.identifying);
                setTimeout(() => fake.setTarget(fake.rp.stuck ? fake.target : fake.rp.running), 20);
                return undefined;
            case CMD.REBOOT2: {
                this.respond(TARGET_CMD, status(0));
                const after = pv.getUint32(16, true) & 2 ? fake.rp.boot : fake.rp.running;
                fake.setTarget(TARGETS.identifying);
                setTimeout(() => fake.setTarget(fake.rp.stuck ? fake.target : after), 20);
                return undefined;
            }
            default: return id & 0x80 ? ok(new Uint8Array(len)) : ok();
        }
    }

    for (const s of fake.sessions) s.targetCmd = targetCmd;
    const connect = fake.connect.bind(fake);
    fake.connect = (out, close) => {
        const s = connect(out, close);
        if (s) s.targetCmd = targetCmd;
        return s;
    };
}
