// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The texts the picoflash extension's UI displays.

export const PICOFLASH = {
    TITLE: 'picoflash',
    TARGET: 'Target',
    FIRMWARE: 'Firmware',
    OPTIONS: 'Options',
    LOG: 'Log',
    DROP: 'Drop a UF2 or BIN file here',
    CHOOSE: 'Select file',
    FILE: 'File',
    FILE_SIZE: 'File size',
    BINARY_SIZE: 'Binary size',
    FLASH_REGION: 'Flash region',
    /** A file's size, in bytes, KB or MB. */
    SIZE_OF: (n) => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`),
    /** A file's first and last address, in hex. */
    RANGE: (first, last) => `${first} to ${last}`,
    VERIFY: 'Verify after programming',
    REBOOT: 'Reboot into the new firmware',
    REBOOT_BOOTLOADER: 'Reboot into the bootloader',
    PROGRAM: 'Program',
    WARNING: 'Programming - do not interrupt',

    ENTERING: 'Entering the bootloader…',
    WRITING: 'Writing…',
    VERIFYING: 'Verifying…',
    REBOOTING: 'Rebooting into the new firmware…',
    REBOOTING_BOOTLOADER: 'Rebooting into the bootloader…',
    COMPLETE: 'Programming complete',

    INVALID_UF2: (name) => `Invalid UF2 file: ${name}`,
    NOT_RP: "Target isn't an RP2040 or RP2350. Program is disabled",
    WRONG_CHIP: (uf2, target) => `UF2 is for an ${uf2}. Target is an ${target}`,
    /** With the first address outside the flash, in hex. */
    OUTSIDE_FLASH: (address, chip) => `UF2 address ${address} is outside the ${chip}'s flash region`,
    NO_BOOTLOADER: "Target didn't enter bootloader",
    VERIFY_FAILED: (offset) => `Verification failed at offset ${offset}`,
    VERIFY_VALUES: (expected, received) => `Expected ${expected} received ${received}`,
    IN_USE: 'Target is in use by another client',
    CONNECTION_LOST: 'Connection lost during programming',
    INCOMPLETE: 'The firmware on the target is incomplete',
};
