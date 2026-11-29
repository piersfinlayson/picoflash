// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Tests the UF2 reader.
//
// Usage: node tests/uf2.mjs

import { outsideFlash, uf2ToRuns, uf2OtherChip } from '../js/uf2/uf2.js';
import { NOT_MAIN_FLASH, fill, uf2, withFamily } from './uf2-file.mjs';
import {
    UF2_ABSOLUTE_FAMILY_ID, UF2_DATA_FAMILY_ID, UF2_RP2040_FAMILY_ID, UF2_RP2350_ARM_NS_FAMILY_ID,
    UF2_RP2350_ARM_S_FAMILY_ID, UF2_RP2350_RISCV_FAMILY_ID,
} from '../pkg/constants.js';

let failures = 0;
const check = (ok, what) => { if (!ok) { failures++; process.stdout.write(`FAIL ${what}\n`); } else process.stdout.write(`ok   ${what}\n`); };
const throws = (fn) => { try { fn(); } catch (e) { return e; } return null; };

// Only the sectors that contain data, adjacent sectors together, the rest erased
{
    const r = uf2ToRuns(uf2([
        [0x10000000, fill(256, 1)],
        [0x10000100, fill(256, 2)],
        [0x10002000, fill(16, 3)],
    ]));
    check(r.runs.length === 2, 'two runs');
    check(r.runs[0].address === 0x10000000 && r.runs[0].data.length === 4096, 'the first run is one sector');
    check(r.runs[0].data[0] === 1 && r.runs[0].data[256] === 2 && r.runs[0].data[512] === 0xFF, 'a run is padded with erased bytes');
    check(r.runs[1].address === 0x10002000 && r.runs[1].data.length === 4096 && r.runs[1].data[15] === 3
        && r.runs[1].data[16] === 0xFF, 'the second run is the later sector');
    check(r.address === 0x10000000 && r.end === 0x10002010, 'address and end are the data\'s');
    check(r.families.length === 0, 'no family ID');
}
{
    const r = uf2ToRuns(uf2([[0x10000000, fill(256, 1)], [0x10001000, fill(256, 2)]]));
    check(r.runs.length === 1 && r.runs[0].data.length === 8192, 'adjacent sectors are one run');
}
{
    const r = uf2ToRuns(uf2([[0x10000F80, fill(256, 7)]]));
    check(r.runs.length === 1 && r.runs[0].data.length === 8192 && r.runs[0].data[0xF80] === 7
        && r.runs[0].data[0x1000 + 0x7F] === 7 && r.runs[0].data[0x1000 + 0x80] === 0xFF, 'a block across a sector boundary');
}
check(uf2ToRuns(uf2([[0x10000000, fill(256, 1)]]), 8192).runs[0].data.length === 8192, 'the sector size is the target\'s');

// Not written: not main flash, and the absolute family. The absolute block is
// at 0x10FFFF00 as picotool puts it for the RP2350's E10.
{
    const r = uf2ToRuns(uf2([
        withFamily(0x10FFFF00, fill(256, 0xEF), UF2_ABSOLUTE_FAMILY_ID),
        withFamily(0x10000000, fill(256, 1), UF2_RP2350_ARM_S_FAMILY_ID),
        [0x20000000, fill(256, 9), NOT_MAIN_FLASH],
    ]));
    check(r.runs.length === 1 && r.runs[0].address === 0x10000000 && r.runs[0].data.length === 4096,
        'absolute family and not-main-flash blocks aren\'t in a run');
    check(r.address === 0x10000000 && r.end === 0x10000100, 'they aren\'t in the address range');
    check(r.families.length === 1 && r.families[0] === UF2_RP2350_ARM_S_FAMILY_ID, 'nor in the families');
}
// A family ID counts only with its flag
check(uf2ToRuns(uf2([[0x10000000, fill(16, 1), 0, UF2_RP2040_FAMILY_ID]])).families.length === 0,
    'a family ID without the flag isn\'t one');

// Not a UF2
check(throws(() => uf2ToRuns(new Uint8Array(0))) !== null, 'an empty file isn\'t UF2');
check(throws(() => uf2ToRuns(new Uint8Array(100))) !== null, 'a file that isn\'t a whole number of blocks isn\'t UF2');
check(throws(() => uf2ToRuns(new Uint8Array(512))) !== null, 'a block without magic isn\'t UF2');
check(throws(() => uf2ToRuns(uf2([[0x10000000, fill(16, 1), NOT_MAIN_FLASH]]))) !== null, 'a file without flash data isn\'t usable');
{
    const bad = uf2([[0x10000000, fill(16, 1)]]);
    new DataView(bad.buffer).setUint32(16, 477, true);
    check(throws(() => uf2ToRuns(bad)) !== null, 'a payload over 476 bytes isn\'t UF2');
    const past = uf2([[0xFFFFFFF0, fill(32, 1)]]);
    check(throws(() => uf2ToRuns(past)) !== null, 'a block past 4 GB isn\'t UF2');
}

// The chip
check(uf2OtherChip([UF2_RP2040_FAMILY_ID], 'RP2350') === 'RP2040', 'an RP2040 file is for the other chip on an RP2350');
check(uf2OtherChip([UF2_RP2040_FAMILY_ID], 'RP2040') === null, 'an RP2040 file passes on an RP2040');
for (const family of [UF2_RP2350_ARM_S_FAMILY_ID, UF2_RP2350_RISCV_FAMILY_ID, UF2_RP2350_ARM_NS_FAMILY_ID]) {
    check(uf2OtherChip([family], 'RP2040') === 'RP2350' && uf2OtherChip([family], 'RP2350') === null,
        `family 0x${family.toString(16)} is for the RP2350`);
}
check(uf2OtherChip([], 'RP2350') === null && uf2OtherChip([UF2_DATA_FAMILY_ID], 'RP2040') === null,
    'no family and the data family pass');

// Flash ranges
const span = (address, end) => [{ address, end }];
check(outsideFlash(span(0x10000000, 0x11000000), 'RP2040') === null && outsideFlash(span(0x10000000, 0x11000001), 'RP2040') === 0x11000000,
    'an RP2040\'s flash ends at 0x10FFFFFF');
check(outsideFlash(span(0x10000000, 0x12000000), 'RP2350') === null && outsideFlash(span(0x10000000, 0x12000001), 'RP2350') === 0x12000000,
    'an RP2350\'s flash ends at 0x11FFFFFF');
check(outsideFlash(span(0x0FFFFF00, 0x10000000), 'RP2350') === 0x0FFFFF00 && outsideFlash(span(0x20000000, 0x20000100), 'RP2350') === 0x20000000,
    'data below flash or in RAM is outside it');
check(outsideFlash([...span(0x10000000, 0x10000100), ...span(0x20000000, 0x20000100), ...span(0x0, 0x100)], 'RP2350') === 0x20000000,
    'the first address in the file is reported');
check(uf2ToRuns(uf2([[0x10000000, fill(16, 1)], [0x10000100, fill(16, 1)]])).spans.length === 2, 'the reader reports each block\'s span');

process.stdout.write(failures ? `${failures} FAILED\n` : 'all passed\n');
process.exit(failures ? 1 : 0);
