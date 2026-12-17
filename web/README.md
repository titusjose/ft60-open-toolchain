# ft60cc web app

The open FT60F01X toolchain running in **unkernel** (Linux compiled to WebAssembly, aarch64 Debian user space),
plus flashing over **WebSerial** through the open programmer (programmer/firmware).

| File | What |
| --- | --- |
| `index.html`, `app.mjs` | The page: editor, Compile (in unkernel), Download / Open .hex, Connect / Read chip / Read EEPROM / Write chip |
| `fmdprog.mjs` | Programmer host: a port of `tools/fmdprog.py` (same sequences and safety rules) + WebSerial transport + Intel HEX reader |
| `serve.mjs` | Dev server: Range requests + cross-origin isolation headers, serves the Debian image and the toolchain bundle |
| `unkernel_test.mjs` | Headless proof: boots unkernel's Debian under Node, installs the bundle, compiles `examples/blink`, compares with the native HEX |
| `prog_sim_test.mjs` | `fmdprog.mjs` against the pin-level FT60F01X model (tests/prog_sim), like `tests/prog_sim/test_prog.py` |
| `serial_transport_test.mjs` | `webSerialTransport` against a fake port that behaves like the ESP32 sketch (boot banner on open, `\r\n`, silence -> timeout) |

```sh
docker buildx build --platform linux/arm64 -t ft60cc:arm64 --load toolchain     # cross-compiled, minutes
docker run --rm --platform linux/arm64 -v "$PWD:/work" -v "$PWD/toolchain/out:/out" ft60cc:arm64 \
    bash /work/toolchain/make_bundle.sh                                              # toolchain/out/ft60cc-arm64.tar.gz
cd web && npm install
node unkernel_test.mjs      # HEX IDENTICAL to native build  (install ~85 s once, compile ~8 s)
node prog_sim_test.mjs      # needs tests/prog_sim/target_sim (python tests/prog_sim/test_prog.py builds it)
node serial_transport_test.mjs
node serve.mjs              # http://localhost:8077/  (Chrome/Edge for WebSerial)
```

Flashing from the page: Chrome or Edge, programmer flashed with `programmer/firmware/fmdprog` (ESP32-S3, Nano)
or the CH32X033 firmware. **Connect programmer** opens the port and waits 2 s (USB-UART boards reset when the
port opens), **Read chip** shows flash/UCFG/ID, **Read EEPROM** dumps the data EEPROM, **Write chip** erases
flash + UCFG, programs the compiled (or opened) HEX and verifies. EEPROM and factory calibration are kept.
Only one program can hold the serial port: close the Arduino serial monitor and `fmdprog.py` first.

The guest runs commands as `user` (passwordless sudo) and has no network in this page: the bundle goes in
through a `MemoryFs` mount and `opt/ft60cc/install.sh` installs it offline.

## CMSIS-DAP probes
**Connect CMSIS-DAP** uses a DAPLink or a WCH-LinkE as the programmer: WebUSB for CMSIS-DAP v2,
WebHID for v1 (`dap.mjs`, a port of `tools/dapprog.py`, including the WCH-LinkE's `uart` wiring: pass
`{vdd: "uart", dat: "swdio", uart: await uartFromSerialPort(port)}` with the probe's own Web Serial port). The
dev environment (`devenv/`) is the full IDE built on these files. Pick the wiring in the selector next to the button.
The wirings are in docs/PROGRAMMER.md, "CMSIS-DAP probes". Test without hardware: `node web/dap_sim_test.mjs`.
