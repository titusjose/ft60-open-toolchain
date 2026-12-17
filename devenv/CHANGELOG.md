# Changelog

## 0.1.0 (2026-12-17)

### Added
- The Open FT60F01X Development Environment: VSCodium in the browser, with the open ft60cc toolchain (SDCC 4.6
  pic14, the optimisation passes, gputils 1.5.2, the FMD re-encoder) on Linux in WebAssembly.
- Programmer support in the page: WCH-LinkE (stock firmware, TX-powered wiring), DAPLink and other CMSIS-DAP
  probes over WebUSB/WebHID, and the fmdprog firmware over Web Serial.
- The Programmer page: read the chip's ID, configuration words (decoded), ID/calibration area and EEPROM; check
  the wiring; write and verify; read the flash back.
- Programmer Connections: wiring drawings for every supported programmer.
- The project wizard (six kinds of project, pins chosen on a drawing of the chip), six examples, the Welcome page
  and this documentation.
