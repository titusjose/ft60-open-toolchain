# re-fmd-compiler — open toolchain for FMD FT60F01X (FT60F011A etc.)

Goal: compile firmware for FMD's PIC-like 8-bit MCUs with open tools, ultimately with **clang**
running in a unikernel. This repo currently contains:

| Path | What |
|---|---|
| `docs/FMD-ISA.md` | Full binary encoding of the FT60F01X instruction set (reverse-engineered, verified) |
| `docs/ROADMAP.md` | Findings + plan toward a clang/LLVM-based compiler |
| `docs/HARDWARE.md` | Datasheet/app-note facts the toolchain relies on, EEPROM rules, programming protocol, community claims checked |
| `CLAUDE.md` | Handoff notes for future (AI or human) sessions: environment, pipeline, verified facts, gotchas |
| `programmer/` | Open programmer: CH32X033 USB firmware (main), Arduino sketch, shared engine. See docs/PROGRAMMER.md |
| `tools/fmdprog.py`, `tests/prog_sim/` | Programmer host CLI; hardware-free end-to-end test against a simulated FT60F01X |
| `sdk/ft60f01x/eeprom.h` | EEPROM API (`eeprom_init/read/write`, datasheet-mandated sequence) |
| `tools/fmdconv.py` | PIC14 → FMD HEX re-encoder (`--selftest` checks it against vendor encodings) |
| `tools/fmddis.py` | FMD disassembler (prints FMD and Microchip mnemonics) |
| `tools/fmdsim.py` | FMD instruction-set simulator (core only, no peripherals) |
| `tools/gen_sdcc_header.py` | Generates SDCC header / SFR defs / gpasm `.inc` from a vendor chip header |
| `tools/fmd_vendor.py`, `tools/sweep*.py` | Drive the vendor toolchain for reverse engineering |
| `sdk/ft60f01x/` | SDCC device description, header, linker script for FT60F01X |
| `scripts/ft60cc.sh` | Build: C → SDCC (pic14) → optimisation passes → gpasm/gplink → fmdconv → FMD HEX |
| `tools/overlay.py` | Whole-program RAM sharing (compiled stack), dead-store removal, shared-bank trimming |
| `tools/bankopt.py`, `tools/peephole.py`, `tools/initgen.py` | Bank-switch removal, shift fix-up, direct initialisers |
| `sdk/ft60f01x/crt0.asm`, `sdk/ft60f01x/rt/` | Minimal startup; hand-written mul/div runtime (`tests/rt_test.py`) |
| `tests/difftest.py` | Differential test: vendor vs open toolchain, run on the simulator |
| `examples/blink/` | Minimal LED + timer-interrupt example |

## Quick start: self-contained (Docker, any OS)

```sh
docker build -t ft60cc toolchain          # SDCC 4.6 (pic14 only, from source) + gputils + Python
docker run --rm -v "$PWD:/work" ft60cc bash scripts/ft60cc.sh -o examples/blink/out/blink examples/blink/main.c
FMD_RUNNER=docker python tests/difftest.py --only open   # whole suite inside the container
```
Debian/Ubuntu's own `sdcc` package is built without the pic14 back-end, hence the image. The same
Dockerfile builds `linux/arm64` (`docker buildx build --platform linux/arm64 ...`) for unkernel.

## Quick start (Windows + WSL Ubuntu)

```sh
# one-time: fetch gputils (+ sdcc) from the Ubuntu archive into ~/fmdtc, no root needed
wsl -d Ubuntu-24.04 -- bash scripts/wsl_fetch_tools.sh

# build (uses Windows SDCC 4.6 at D:\Program Files\SDCC via WSL interop; override with SDCC=, SDCCLIB=)
wsl -d Ubuntu-24.04 -- bash scripts/ft60cc.sh -o examples/blink/out/blink examples/blink/main.c

python tools/fmddis.py examples/blink/out/blink.hex     # inspect
python tools/fmdsim.py examples/blink/out/blink.hex     # run on the core simulator
python tests/difftest.py                                # vendor-vs-open: correctness, words, RAM, cycles
python tests/rt_test.py                                 # arithmetic runtime unit tests
# FMD_NOOPT=1 disables all optimisation passes; FMD_VERBOSE=1 prints what they did
```

The output HEX contains code only; set the option/config bits in the FMD programmer as with
vendor-built HEX files. `examples/blink` has run on a real FT60F011A-RB
(2026-12-14), written with the open programmer (`tools/fmdprog.py` + ESP32-S3 or CH32X033 firmware).

Re-generate the SDK files from the vendor header (only register names, addresses and bit positions are extracted):

```sh
python tools/gen_sdcc_header.py "D:/FMDIDE3.1.1.8/FMDCC/include/FT60F01X.h" FT60F01X sdk/ft60f01x
```

## License
MIT (see `LICENSE`) for the code in this repository. Not included and under their own licenses: SDCC and
gputils (GPL; `toolchain/Dockerfile` builds them from upstream source, so a distributed toolchain image or
`toolchain/out` bundle must follow their terms), the unkernel npm package, and FMD's IDE/compiler/datasheets
(proprietary; never copied here; only register names, addresses and bit positions are extracted).
