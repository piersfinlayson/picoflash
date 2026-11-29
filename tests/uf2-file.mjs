// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Builds UF2 files for the tests.

export const NOT_MAIN_FLASH = 0x1;
export const FAMILY_ID_PRESENT = 0x2000;

/** A UF2 file. A block is [address, bytes, flags, family]. */
export function uf2(blocks) {
    const out = new Uint8Array(blocks.length * 512);
    blocks.forEach(([address, data, flags = 0, family = 0], i) => {
        const v = new DataView(out.buffer, i * 512, 512);
        [0x0A324655, 0x9E5D5157, flags, address, data.length, i, blocks.length, family]
            .forEach((w, j) => v.setUint32(j * 4, w, true));
        out.set(data, i * 512 + 32);
        v.setUint32(508, 0x0AB16F30, true);
    });
    return out;
}

export const fill = (n, b) => new Uint8Array(n).fill(b);

/** A block with a family ID. */
export const withFamily = (address, data, family) => [address, data, FAMILY_ID_PRESENT, family];
