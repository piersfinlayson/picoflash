# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.2] - 2026-12-31

- Fix: programming failed with "Target in use" if another extension used the
  target while it rebooted.

## [0.2.0] - 2026-11-29

picoflash's library programs a target through an Airfrog as well as over USB.
picoflash also includes an Airfrog extension.

- UF2 files now only write the flash sectors that contain data. An RP2350 UF2
  file with the erratum E10 block previously wrote 16 MB.
- Reads and writes larger than the transport's maximum are now split into several
  commands.
- `Connection` USB-only methods are deprecated.
- `checkAndClearHalts()` now only clears a halted endpoint.

## [0.1.5] - 2026-10-23

Flash reads, writes and erases are sent as 64KB commands to avoid a hang with a large one with some USB stacks.

The timeouts set by `setTimeouts()`, or passed to `requestDevice()`, `getDevices()` and `fromDevice()`, are now applied. A transfer that times out closes the device and throws `UsbError`. `isConnected()` then returns `false` and the next `Picoboot` call reconnects.

`FLASH_END_RP2040` and `FLASH_END_RP2350` are now defined. `index.js` exported them without a definition, so importing it failed.

## [0.1.4] - 2026-09-30

A stalled write now clears the OUT endpoint. It cleared IN, so every later command failed until the interface was reset.

## [0.1.3] - 2026-08-25

Devices with any vendor and product ID can now be flashed.  Enter the IDs next to Connect, or pass them in the URL as ?vid=&pid=.

The chip is worked out by asking the device for its chip info, rather than from its USB IDs, so a relabelled RP2350 gets REBOOT2, reboot to BOOTSEL and OTP.  Devices are named by their USB product name and chip, such as "One ROM (RP2350)".

One ROM (1209:f540 and 1209:f542) is found without entering anything.

Addresses and lengths accept underscores, so 0x1000_0000 works.  It previously read as 0x1000.

## [0.1.2] - 2025-03-19

Added picoboot.rebootRp2350() method.

Continued improvements to stalling behaviour.

## [0.1.1] - 2025-03-04

This release adds more robust error handling for the picoboot protocol.  Endpoint stalls are now resolved using CLEAR_FEATURE (ENDPOINT_HALT) as soon as they are detected.  This keeps the data toggle PID in sync between the host and device, which is critical for reliable communication.  INTERFACE_RESET is then called when the command status (using GET_CM_STATUS) is later queries and returns an error, which clears the _protocol_ stall condition on the device.  This should prevent host/device data toggle PID mismatches, which previously required unplugging and replugging the device to resolve.

The logic to detect and match interfaces on a plugged device has also been modified.  The new algorithm start looking at interface 1 (not 0) when there is more than 1 interface on the device.  This prevents using interface 0 on multi-interface devices.  This is more compatible with stock BOOTSEL RP2040/RP2350 devices, but requires that for another device implementation with more than 1 interface, the picoboot interface must be on interface 1 or higher.  For reference, picotool uses simpler logic - if there is one interface it uses it (interface 0), and if there is more than one interface it uses interface 1.

## [0.1.0] - 2025-11-03

### Added

- Initial release of picoboot-webusb
- WebUSB implementation of PICOBOOT protocol
- Support for RP2040 and RP2350 targets
- Support for custom VID/PID targets
- High-level APIs for flash operations
- Low-level command APIs
- Comprehensive error handling
- Device discovery and connection management
- Example HTML application
- Full API documentation
- Console logging throughout

### Features

- Pure JavaScript ES6 modules
- No build step required
- No external dependencies
- Browser-based USB communication
- Flash read/write/erase operations
- Device reboot support
- XIP mode control
- Exclusive access management
- Configurable timeouts
