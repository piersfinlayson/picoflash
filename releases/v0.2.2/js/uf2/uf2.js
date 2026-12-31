// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

import {
    FLASH_START,
    SECTOR_SIZE,
    UF2_ABSOLUTE_FAMILY_ID,
    UF2_RP2040_FAMILY_ID,
    UF2_RP2350_ARM_NS_FAMILY_ID,
    UF2_RP2350_ARM_S_FAMILY_ID,
    UF2_RP2350_RISCV_FAMILY_ID,
} from '../../pkg/constants.js';

const BLOCK_SIZE = 512;
const HEADER_SIZE = 32;
const PAYLOAD_MAX = 476;
const MAGIC_START_0 = 0x0A324655;
const MAGIC_START_1 = 0x9E5D5157;
const MAGIC_END = 0x0AB16F30;
const FLAG_NOT_MAIN_FLASH = 0x00000001;
const FLAG_FAMILY_ID_PRESENT = 0x00002000;
const ERASED = 0xFF;

const RP2350_FAMILY_IDS = [
    UF2_RP2350_ARM_S_FAMILY_ID,
    UF2_RP2350_RISCV_FAMILY_ID,
    UF2_RP2350_ARM_NS_FAMILY_ID,
];

/**
 * Reads the flash data in a UF2 file. A block flagged not main flash and a
 * block of the absolute family, which picotool adds for the RP2350's erratum
 * E10 at 0x10FFFF00, aren't included.
 *
 * @param {Uint8Array} uf2Data
 * @param {number} [sectorSize] - the target's flash sector size
 * @returns {{runs: {address: number, data: Uint8Array}[], families: number[], spans: {address: number, end: number}[], address: number, end: number}}
 *          runs is the sectors that contain data, ascending by address, with
 *          adjacent sectors in one run and bytes the file doesn't set
 *          erased. families is the family IDs of the blocks included.
 *          spans is each block's address and end, in file order.
 *          address is the lowest address of data and end is one past the
 *          highest
 * @throws {Error} when the file isn't UF2 or contains no flash data
 */
export function uf2ToRuns(uf2Data, sectorSize = SECTOR_SIZE) {
    if (uf2Data.length === 0 || uf2Data.length % BLOCK_SIZE !== 0) {
        throw new Error('UF2 file is corrupted or invalid');
    }
    const sectors = new Map();
    const families = new Set();
    const spans = [];
    let lowest = Infinity;
    let highest = 0;

    for (let offset = 0; offset < uf2Data.length; offset += BLOCK_SIZE) {
        const view = new DataView(uf2Data.buffer, uf2Data.byteOffset + offset, BLOCK_SIZE);
        if (view.getUint32(0, true) !== MAGIC_START_0 || view.getUint32(4, true) !== MAGIC_START_1
            || view.getUint32(BLOCK_SIZE - 4, true) !== MAGIC_END) {
            throw new Error('UF2 file is corrupted or invalid');
        }
        const flags = view.getUint32(8, true);
        const family = view.getUint32(28, true);
        const hasFamily = (flags & FLAG_FAMILY_ID_PRESENT) !== 0;
        if ((flags & FLAG_NOT_MAIN_FLASH) !== 0 || (hasFamily && family === UF2_ABSOLUTE_FAMILY_ID)) {
            continue;
        }
        const blockAddress = view.getUint32(12, true);
        const size = view.getUint32(16, true);
        if (size > PAYLOAD_MAX || blockAddress + size > 0x100000000) {
            throw new Error('UF2 file is corrupted or invalid');
        }
        if (size === 0) {
            continue;
        }
        if (hasFamily) {
            families.add(family);
        }
        spans.push({ address: blockAddress, end: blockAddress + size });
        lowest = Math.min(lowest, blockAddress);
        highest = Math.max(highest, blockAddress + size);
        const payload = uf2Data.subarray(offset + HEADER_SIZE, offset + HEADER_SIZE + size);
        for (let i = 0; i < size;) {
            const at = blockAddress + i;
            const start = at - (at % sectorSize);
            let sector = sectors.get(start);
            if (!sector) {
                sector = new Uint8Array(sectorSize).fill(ERASED);
                sectors.set(start, sector);
            }
            const n = Math.min(size - i, start + sectorSize - at);
            sector.set(payload.subarray(i, i + n), at - start);
            i += n;
        }
    }
    if (sectors.size === 0) {
        throw new Error('UF2 file is corrupted or invalid');
    }

    const runs = [];
    for (const start of [...sectors.keys()].sort((a, b) => a - b)) {
        const last = runs[runs.length - 1];
        if (last && last.address + last.sectors.length * sectorSize === start) {
            last.sectors.push(sectors.get(start));
        } else {
            runs.push({ address: start, sectors: [sectors.get(start)] });
        }
    }
    return {
        runs: runs.map(({ address, sectors }) => {
            const data = new Uint8Array(sectors.length * sectorSize);
            sectors.forEach((s, i) => data.set(s, i * sectorSize));
            return { address, data };
        }),
        families: [...families],
        spans,
        address: lowest,
        end: highest,
    };
}

/** The last flash address of each chip. */
const FLASH_LAST = { RP2040: 0x10FFFFFF, RP2350: 0x11FFFFFF };

/**
 * The first address in the file outside the flash of `chip`.
 *
 * @param {{address: number, end: number}[]} spans - from uf2ToRuns(), in file order
 * @param {string} chip - 'RP2040' or 'RP2350'
 * @returns {number|null} null when every span is inside the flash
 */
export function outsideFlash(spans, chip) {
    for (const { address, end } of spans) {
        if (address < FLASH_START) {
            return address;
        }
        if (end - 1 > FLASH_LAST[chip]) {
            return Math.max(address, FLASH_LAST[chip] + 1);
        }
    }
    return null;
}

/**
 * The chip a UF2 file is for, other than `chip`. A file with no family ID,
 * or with the data family, is for either.
 *
 * @param {number[]} families - from uf2ToRuns()
 * @param {string} chip - 'RP2040' or 'RP2350'
 * @returns {string|null} 'RP2040' or 'RP2350', null where the file isn't for
 *          the other chip
 */
export function uf2OtherChip(families, chip) {
    for (const family of families) {
        const other = family === UF2_RP2040_FAMILY_ID ? 'RP2040'
            : RP2350_FAMILY_IDS.includes(family) ? 'RP2350' : null;
        if (other && other !== chip) {
            return other;
        }
    }
    return null;
}
