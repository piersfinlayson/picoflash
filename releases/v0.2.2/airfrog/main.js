// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The picoflash extension's UI, in the Airfrog UI's picoflash tab. It programs
// an RP2040 or RP2350 target with a UF2 or BIN file through the target's
// PICOBOOT service, as `airfrog target program` does.

import { AirfrogTarget } from '../pkg/airfrog-transport.js';
import { FLASH_START, Picoboot, Target } from '../pkg/index.js';
import { outsideFlash, uf2OtherChip, uf2ToRuns } from '../js/uf2/uf2.js';
import { Airfrog, Operation, Service, addStyle, client, dom, mcuName, targetState } from './deps.js';
import { PICOFLASH } from './messages.js';

const { button, card, check, h, rows } = dom;

/** The most data in one erase or one read or write. */
const SEGMENT = 16 * 1024;
const STEP = 4 * 1024;
/** How long the target has to appear in its bootloader after a reset. */
const BOOTLOADER_WAIT_MS = 15000;
const REBOOT_DELAY_MS = 10;
const CHIPS = ['RP2040', 'RP2350'];
const BOOTLOADERS = [Service.PICOBOOT_RP2350_SWD, Service.PICOBOOT_RP2040_SWD];
const FIRMWARE_PICOBOOT = [Service.PICOBOOT_ORICP];

/** A failure. The log displays its lines. */
class Failure extends Error {
    constructor(...lines) {
        super(lines.join(' '));
        this.lines = lines;
    }
}

let airfrog = null;
/** The file dropped: its name, the runs of flash data to write and their address range. */
let file = null;
let busy = false;
/** Whether the log displays that the target isn't an RP2040 or RP2350 */
let unsupportedShown = false;

const hex = (value, digits) => `0x${value.toString(16).padStart(digits, '0')}`;

const target = rows([['target', PICOFLASH.TARGET]]);
const input = h('input', { type: 'file', accept: '.uf2,.bin', hidden: true, onchange: () => {
    const [chosen] = input.files;
    input.value = '';
    return chosen && load(chosen);
} });
const choose = button(PICOFLASH.CHOOSE, () => input.click());
const drop = h('div', { class: 'drop' }, PICOFLASH.DROP, choose, input);
const details = rows([['name', PICOFLASH.FILE], ['size', PICOFLASH.FILE_SIZE], ['binary', PICOFLASH.BINARY_SIZE],
    ['addresses', PICOFLASH.FLASH_REGION]]);
details.element.hidden = true;
const verify = check('verify', PICOFLASH.VERIFY, null, { checked: true });
const reboot = check('reboot', PICOFLASH.REBOOT, null, { checked: true });
const bootloader = check('bootloader', PICOFLASH.REBOOT_BOOTLOADER);
const optionBoxes = h('div', { class: 'stack' }, verify.element, reboot.element, bootloader.element);
const program = button(PICOFLASH.PROGRAM, run, { class: 'primary' });
const actions = h('div', { class: 'row actions spaced' }, program);
const progress = h('progress', { max: 1, value: 0, hidden: true });
const warning = h('p', { class: 'note', hidden: true }, PICOFLASH.WARNING);
const logTitle = h('h3', { hidden: true }, PICOFLASH.LOG);
const log = h('pre', { class: 'log', 'aria-live': 'polite', hidden: true });
const main = card(PICOFLASH.TITLE, null, target.element, h('h3', {}, PICOFLASH.FIRMWARE), drop, details.element,
    h('h3', {}, PICOFLASH.OPTIONS), optionBoxes, actions, progress, warning, logTitle, log);

/** Ticking one reboot option unticks the other. */
reboot.box.addEventListener('change', () => { bootloader.box.checked &&= !reboot.box.checked; });
bootloader.box.addEventListener('change', () => { reboot.box.checked &&= !bootloader.box.checked; });

for (const type of ['dragenter', 'dragover']) {
    drop.addEventListener(type, (e) => {
        e.preventDefault();
        drop.classList.toggle('over', !busy);
    });
}
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const [dropped] = e.dataTransfer.files;
    if (!busy && dropped) {
        load(dropped);
    }
});

function connected() {
    return Boolean(airfrog) && !airfrog.isClosed();
}

/** The target's chip, null until Airfrog identifies it. */
function chipOf(info) {
    return info?.identified() ? mcuName(info.targetid) ?? '' : null;
}

/** Whether Airfrog can reset the target into its bootloader. */
function canResetBoot(info) {
    return Boolean(info?.supports(Service.RESET, Operation.RESET_RESET_BOOT));
}

function render() {
    const info = airfrog?.getTarget();
    const chip = chipOf(info);
    target.values.target.textContent = chip || (info ? targetState(info).text : '-');
    if (chip === null || CHIPS.includes(chip)) {
        unsupportedShown = false;
    } else if (!unsupportedShown) {
        unsupportedShown = true;
        say(PICOFLASH.NOT_RP, 'bad');
    }
    const ready = connected() && CHIPS.includes(chip) && !busy;
    // An RP2350 reboots into its bootloader with REBOOT2. An RP2040 needs Airfrog's reset.
    const noBootloader = chip === 'RP2040' && !canResetBoot(info);
    if (noBootloader && !busy && bootloader.box.checked) {
        bootloader.box.checked = false;
        reboot.box.checked = true;
    }
    bootloader.box.disabled = busy || noBootloader;
    reboot.box.disabled = busy;
    verify.box.disabled = busy;
    choose.disabled = busy;
    program.disabled = !ready || !file;
    progress.hidden = !busy;
    warning.hidden = !busy;
}

/** Adds a line to the log, and displays the log. A result has a tone, ok or bad. */
function say(text, tone = '') {
    log.append(h('span', { class: tone }, `${text}\n`));
    log.hidden = false;
    logTitle.hidden = false;
    log.scrollTop = log.scrollHeight;
}

/** Reads a dropped or chosen file and displays what it will write. */
async function load(chosen) {
    file = null;
    details.element.hidden = true;
    try {
        const data = new Uint8Array(await chosen.arrayBuffer());
        if (/\.bin$/i.test(chosen.name)) {
            if (data.length === 0) {
                throw new Error('empty');
            }
            file = { runs: [{ address: FLASH_START, data }], families: [], address: FLASH_START,
                end: FLASH_START + data.length, spans: [{ address: FLASH_START, end: FLASH_START + data.length }] };
        } else {
            file = uf2ToRuns(data);
        }
        file.name = chosen.name;
        file.size = data.length;
    } catch (e) {
        file = null;
        say(PICOFLASH.INVALID_UF2(chosen.name), 'bad');
        render();
        return;
    }
    details.values.name.textContent = file.name;
    details.values.size.textContent = PICOFLASH.SIZE_OF(file.size);
    details.values.binary.textContent = PICOFLASH.SIZE_OF(file.spans.reduce((total, s) => total + s.end - s.address, 0));
    details.values.addresses.textContent = PICOFLASH.RANGE(hex(file.address, 8), hex(file.end - 1, 8));
    details.element.hidden = false;
    render();
}

const flashBytes = () => file.runs.reduce((total, r) => total + r.data.length, 0);

/**
 * Reboots the target's firmware into the RP2350 bootloader with REBOOT2
 * through the firmware's PICOBOOT service.
 */
async function rebootBootsel() {
    const info = airfrog.getTarget();
    const service = FIRMWARE_PICOBOOT.find(s => info.offers(s));
    if (service === undefined) {
        throw new Failure(PICOFLASH.NO_BOOTLOADER);
    }
    // The firmware's PICOBOOT service doesn't report a chip. Only the RP2350 has REBOOT2.
    class Firmware extends AirfrogTarget {
        getTarget() {
            return new Target('RP2350');
        }
    }
    const picoboot = Picoboot.fromTransport(new Firmware(airfrog, client));
    await picoboot.connect();
    try {
        await picoboot.getConnection().rebootBootsel(REBOOT_DELAY_MS);
    } finally {
        await picoboot.disconnect();
    }
}

/** Resets the target into its bootloader unless it is there. */
async function enterBootloader() {
    const there = (info) => info.identified() && BOOTLOADERS.some(s => info.offers(s));
    if (there(airfrog.getTarget())) {
        return;
    }
    say(PICOFLASH.ENTERING);
    if (canResetBoot(airfrog.getTarget())) {
        await airfrog.resetBoot();
    } else {
        await rebootBootsel();
    }
    if (!await airfrog.waitForTarget(BOOTLOADER_WAIT_MS, there)) {
        throw new Failure(PICOFLASH.NO_BOOTLOADER);
    }
}

/** Writes each run, reads it back and reboots, as the options select. */
async function write(picoboot, state, options) {
    const connection = picoboot.getConnection();
    const sector = picoboot.getTarget().flashSectorSize();
    const total = flashBytes() * (options.verify ? 2 : 1);
    let done = 0;
    const step = (bytes) => {
        done += bytes;
        progress.value = done / total;
    };
    progress.value = 0;

    say(PICOFLASH.WRITING);
    state.writing = true;
    for (const { address, data } of file.runs) {
        for (let start = 0; start < data.length; start += SEGMENT) {
            const segment = data.subarray(start, Math.min(start + SEGMENT, data.length));
            await connection.flashErase(address + start, Math.ceil(segment.length / sector) * sector);
            for (let at = 0; at < segment.length; at += STEP) {
                const chunk = segment.subarray(at, at + STEP);
                await connection.flashWrite(address + start + at, chunk);
                step(chunk.length);
            }
        }
    }
    state.writing = false;

    if (options.verify) {
        say(PICOFLASH.VERIFYING);
        for (const { address, data } of file.runs) {
            for (let at = 0; at < data.length; at += STEP) {
                const expected = data.subarray(at, at + STEP);
                const received = await picoboot.flashRead(address + at, expected.length);
                const i = expected.findIndex((b, j) => b !== received[j]);
                if (i >= 0) {
                    throw new Failure(PICOFLASH.VERIFY_FAILED(hex(address + at + i - FLASH_START, 8)),
                        PICOFLASH.VERIFY_VALUES(hex(expected[i], 2), hex(received[i], 2)));
                }
                step(expected.length);
            }
        }
    }

    if (options.bootloader) {
        say(PICOFLASH.REBOOTING_BOOTLOADER);
        if (picoboot.getTarget().type === 'RP2350') {
            await connection.rebootBootsel(REBOOT_DELAY_MS);
        } else {
            await airfrog.resetBoot();
        }
    } else if (options.reboot) {
        say(PICOFLASH.REBOOTING);
        await connection.reboot(REBOOT_DELAY_MS);
    }
}

/** The failure's lines: the failure's own, or one for what Airfrog or the target reported. */
function reasons(e, state) {
    if (e instanceof Failure) {
        return e.lines;
    }
    if (e.code === 'BUSY' || e.cause?.code === 'BUSY') {
        return [PICOFLASH.IN_USE];
    }
    const lines = airfrog.isClosed() ? [PICOFLASH.CONNECTION_LOST] : [e.message];
    return state.writing ? [...lines, PICOFLASH.INCOMPLETE] : lines;
}

async function run() {
    const info = airfrog.getTarget();
    const chip = chipOf(info);
    const options = { verify: verify.box.checked, reboot: reboot.box.checked,
        bootloader: bootloader.box.checked && !bootloader.box.disabled };
    busy = true;
    log.replaceChildren();
    log.hidden = true;
    logTitle.hidden = true;
    render();
    const state = { writing: false };
    try {
        const other = uf2OtherChip(file.families, chip);
        if (other) {
            throw new Failure(PICOFLASH.WRONG_CHIP(other, chip));
        }
        const outside = outsideFlash(file.spans, chip);
        if (outside !== null) {
            throw new Failure(PICOFLASH.OUTSIDE_FLASH(hex(outside, 8), chip));
        }
        // Held until programming ends so no other client takes the target while it reboots.
        await airfrog.claim(BOOTLOADER_WAIT_MS);
        try {
            await enterBootloader();
            const picoboot = Picoboot.fromTransport(new AirfrogTarget(airfrog, client));
            await picoboot.connect();
            try {
                await write(picoboot, state, options);
            } finally {
                await picoboot.disconnect();
            }
        } finally {
            airfrog.release();
        }
        progress.value = 1;
        say(PICOFLASH.COMPLETE, 'ok');
    } catch (e) {
        const lines = reasons(e, state);
        lines.forEach(line => say(line, 'bad'));
    } finally {
        busy = false;
        render();
    }
}

addStyle();
document.title = PICOFLASH.TITLE;
document.body.replaceChildren(main);
render();
try {
    airfrog = await Airfrog.connectExtension();
    airfrog.addEventListener('target', render);
    airfrog.addEventListener('close', (e) => {
        if (!busy) {
            say(e.detail.message, 'bad');
        }
        render();
    });
    render();
} catch (e) {
    say(e.message, 'bad');
}
