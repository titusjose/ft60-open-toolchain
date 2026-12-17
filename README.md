# ft60cc: an open C toolchain and programmer for FMD FT60F01X

Write C for FMD's FT60F01X 8-bit microcontrollers (FT60F010A/011A/012A/013A; main target the SOP-8
FT60F011A-RB) and program the chip, using only open tools. No FMD software is needed.

* **Compiler:** C → SDCC (pic14 back-end) → our whole-program optimisation passes → gputils → a re-encoder
  that turns PIC14 words into FMD's encoding. On the test programs both compilers build, it needs **93% of the code size
  and 75% of the RAM** of FMD's own compiler, at about the same speed (101.5% of its cycles), and has no known miscompiles (FMD's compiler has one).
* **Programmer:** several ways to write the chip: our firmware on an ESP32-S3, an Arduino Nano or a
  CH32X033 board, or an unmodified CMSIS-DAP probe (DAPLink, WCH-LinkE). Reads, erases, writes and verifies
  flash and configuration words, reads EEPROM, and refuses to touch the factory calibration area.
* **Browser IDE:** `devenv/` is a complete development environment in a browser tab: VSCodium, the same compiler on
  unkernel (Linux compiled to WebAssembly), a project wizard, six examples, a programmer page that reads the chip's ID
  and configuration, wiring diagrams for every programmer, and flashing over WebUSB/WebHID/Web Serial.
* **Tested on silicon (2026-12-14 to 2026-12-17):** a timer-interrupt blink, EEPROM retention across power cycles,
  sleep/watchdog wake-up, and on-chip arithmetic self-tests whose results match the simulator byte for byte.

## Status

| Part | State |
|---|---|
| Compiler (`scripts/ft60cc.sh`) | Works. Differential tests against FMD's compiler on ~38 programs. Smaller than the vendor's on most tests; the largest remaining gap is the `misc` test (399 vs 390 words). |
| Programmer, ESP32-S3 sketch | Works on silicon; all hardware tests pass. |
| Programmer, DAPLink (LCSC/LCKFB) | Works on silicon; all hardware tests pass. |
| Programmer, WCH-LinkE-Mini (stock firmware) | Works on silicon with its own wiring (`--dap-vdd uart`); all hardware tests pass. The browser code has the same wiring (tested on the probe from Node). |
| Programmer, CH32X033 board | Firmware builds; the board hasn't been made yet. |
| Dev environment (`devenv/`) | VSCodium in the browser with the toolchain on Linux-in-WebAssembly: build (~5 s), flash, programmer page, project wizard, wiring diagrams, docs. The WCH-LinkE connects from Chrome and programs the real chip (2026-12-17). |
| Not supported yet | `float` (untested; SDCC's IEEE float routines are large for 1K words), calls through function pointers with arguments (an SDCC limitation; the build stops with an error), call depth over 8. |

## Quick start

### Build a program (Docker, any OS)

```sh
docker build -t ft60cc toolchain          # SDCC 4.6 (pic14 only, from source) + gputils + Python
docker run --rm --user 1000:1000 -v "$PWD:/work" ft60cc \
    bash scripts/ft60cc.sh -o examples/blink/out/blink examples/blink/main.c
```
Output: `examples/blink/out/blink.hex`, in FMD's encoding, ready for any FT60F01X programmer. Debian's and
Ubuntu's own `sdcc` packages lack the pic14 back-end, which is why the image builds SDCC from source.

### Program the chip

Wiring (FT60F011A-RB, SOP-8): pin 1 VDD, pin 3 ICSPDAT (PA1), pin 5 ICSPCLK (PA0), pin 8 GND. Each programmer's
exact wiring is in `docs/PROGRAMMER.md`.

```sh
python tools/fmdprog.py --port COM5 id                                   # ESP32/Arduino/CH32X033 firmware
python tools/fmdprog.py --port COM5 write examples/blink/out/blink.hex   # erase, write, verify
python tools/fmdprog.py --dap write examples/blink/out/blink.hex         # DAPLink
python tools/fmdprog.py --dap --dap-vdd uart write examples/blink/out/blink.hex   # WCH-LinkE (its wiring)
python tests/hw/hwtest.py --port COM5 all                                # hardware test suite on the chip
```
Needs Python 3.7+ with `pyserial`; for CMSIS-DAP probes also `pyusb` or `hidapi` (`docs/PROGRAMMER.md`).
The HEX contains code only. The configuration words (UCFG) come from `--ucfg` if given, else from the HEX if it
has them, else from FMD's IDE defaults.

### Simulate and test without hardware

```sh
python tools/fmddis.py examples/blink/out/blink.hex     # disassemble (FMD and Microchip mnemonics)
python tools/fmdsim.py examples/blink/out/blink.hex     # run on the instruction-set simulator
python tests/prog_sim/test_prog.py                      # programmer host + firmware engine vs a simulated chip
python tests/rt_test.py                                 # arithmetic runtime unit tests
FMD_RUNNER=docker python tests/difftest.py --only open  # compiler test suite (the vendor column needs FMD's IDE)
```
`FMD_NOOPT=1` builds without our optimisation passes; `FMD_VERBOSE=1` prints what each pass did.
A Windows + WSL setup without Docker is described in `CLAUDE.md` ("Environment").

## Documentation

| Document | What it covers |
|---|---|
| `docs/FMD-ISA.md` | The FT60F01X instruction encoding and memory model |
| `docs/HARDWARE.md` | Datasheet and application-note facts the toolchain relies on; EEPROM rules |
| `docs/PROGRAMMER.md` | The programming protocol, every programmer's wiring and status, the CH32X033 board design |
| `docs/ROADMAP.md` | History, measurements, the web app and VSCodium plan, a possible LLVM back-end |
| `docs/PROVENANCE.md` | Where every fact and file comes from, what is deliberately not included, rules for contributors |
| `devenv/README.md` | The browser IDE: build, run, deploy |
| `web/README.md` | The browser programmer and the minimal web app |
| `CLAUDE.md` | Working notes for maintainers (and AI assistants): environment, pipeline details, gotchas |

## Repository layout

| Path | What |
|---|---|
| `scripts/ft60cc.sh` | The compiler driver: C → SDCC → passes → gpasm/gplink → `fmdconv` → FMD HEX |
| `tools/peephole.py`, `initgen.py`, `overlay.py`, `bankopt.py` | Optimisation passes: shift fix-up, direct initialisers, whole-program RAM sharing, bank-switch removal |
| `tools/fmdconv.py`, `fmddis.py`, `fmdsim.py`, `pic14dis.py` | Re-encoder (`--selftest`), disassemblers, simulator |
| `sdk/ft60f01x/` | Chip header, SDCC device file, linker script, startup code, EEPROM API, runtime (`rt/`) |
| `tools/fmdprog.py`, `tools/dapprog.py` | Programmer host (serial firmware or CMSIS-DAP probe) |
| `programmer/firmware/` | Programmer firmware: shared engine, Arduino/ESP32 sketch, CH32X033 USB firmware |
| `devenv/` | The browser IDE (VSCodium + unkernel + the programmer); see `devenv/README.md` |
| `web/` | The browser programmer (`fmdprog.mjs`, `dap.mjs`) and the first, minimal web app |
| `toolchain/` | Dockerfile for the self-contained toolchain, bundle script for the web app |
| `tests/` | Compiler differential tests, runtime tests, page-crossing tests, programmer simulation, hardware tests |
| `examples/` | `blink`, `button`, `breathe`, `chaser`, `eeprom_counter`, `sleep_blink`, and the hardware test programs |
| `tools/sweep*.py`, `re_ide.py`, `fmd_vendor.py`, `gen_sdcc_header.py`, `tools/re_fmdlink/`, `tools/re_wchlink/` | Reverse-engineering and vendor-comparison scripts; they read vendor files from your own installation |

## License

MIT (see `LICENSE`) for everything in this repository. SDCC and gputils (GPL), the unkernel package, WCH's SDK
(fetched when building the CH32X033 firmware) and all FMD material are not included and keep their own
terms; `docs/PROVENANCE.md` explains what that means for built toolchain images and firmware. This project is
not affiliated with FMD or WCH.
