# re-fmd-compiler: handoff notes for future sessions

Goal: an open C toolchain for FMD **FT60F01X** (target part FT60F011A-RB, SOP-8, 1K words ROM,
64 B RAM, 256 B EEPROM). End goal: the open compiler running **in a standalone web app on unkernel.dev**
(Linux-in-WASM running aarch64 user space) **and in VSCodium**, with flashing through an open programmer
(Arduino + WebSerial). Not "a unikernel": an earlier misreading. See docs/ROADMAP.md, "Web app and VSCodium". Today the
working compiler is **SDCC (pic14) + our post-passes + gputils + opcode re-encoder**. It beats the
vendor compiler on size and RAM and is within ~2% on speed, measured in simulation. **First silicon run 2026-12-14**: `examples/blink` (Timer0 interrupt, ~1 Hz)
built by the open toolchain, written by our own programmer (ESP32-S3), runs on a real FT60F011A-RB; blink
period within ~1% of the 16 MHz / 4T prediction. So the FMD encoding in our HEX is what the silicon executes.

Read first: `docs/FMD-ISA.md` (encoding + memory model), `docs/HARDWARE.md` (datasheet + full
app-note facts, EEPROM rules, community claims), `docs/PROGRAMMER.md` (ICSP protocol decoded from FMD's
own driver; the open programmer), `docs/ROADMAP.md` (history, numbers, web/VSCodium + LLVM plan).
**Publishing rules** (no vendor files or copied text, facts only with their source, no personal data):
`docs/PROVENANCE.md`. The repo is public (MIT).

## Environment (Windows host)
* Vendor IDE: `D:\FMDIDE3.1.1.8` (`FMDCC\bin\clang.exe`, `lld.exe`; headers/ini in `FMDCC\`). Not redistributable. Another install folder:
  env `FMD_IDE_DIR` (read by tools/fmd_vendor.py; FMD's compiler is its `FMDCC` subfolder).
* Windows SDCC 4.6 at `D:\Program Files\SDCC` (has the pic14 libs Ubuntu strips). Python 3.7 at `python`.
* WSL `Ubuntu-24.04`, **no passwordless sudo**. gputils comes from Ubuntu .debs unpacked into
  `~/fmdtc/root` (`scripts/wsl_fetch_tools.sh`).
* From Git Bash, call WSL as `MSYS_NO_PATHCONV=1 wsl -d Ubuntu-24.04 --cd /mnt/c/... -- bash script.sh`.
  Put anything non-trivial in a script file: inline quoting gets mangled.
* Datasheet/app-note PDFs are in a local folder outside the repo (not redistributable) (C708769.pdf, "MCU Application Note.pdf").
  The app note was read in full on 2026-12-13; its relevant items are in docs/HARDWARE.md.
  Text extraction works with PyPDF2==2.12.1 (newer pypdf needs Python ≥3.8).

## Self-contained toolchain (preferred)
`toolchain/Dockerfile` (Debian trixie: SDCC 4.6.0 built from source with only pic14, Boost >= 1.79 needed;
gputils 1.5.2; Python 3). Image `ft60cc`; `FMD_RUNNER=docker` makes difftest use it. Its output is
byte-identical to the Windows SDCC 4.6 build. No libsdcc.lib needed: the generic-pointer helpers are ours
(sdk/ft60f01x/rt/gptr*.asm). Debian's `sdcc` package has NO pic14 port. Don't use it.

Dev environment (browser IDE): `devenv/` (see devenv/README.md; structure from the PY32 dev env). Linux image =
Alpine + static cross-built SDCC/gputils + `/opt/ft60cc`; `fmd-pyserver`/`fmdpy` + `tools/fmdpasses.py` exist because
Python start-up costs ~3-10 s on unkernel (blink build 49 s -> 5 s). `npm test` there; with FMD_COMPILE it builds every
wizard variant and fails on any SDCC warning. Programmer runs on the page (devenv/web/app/programmer.js) using
web/fmdprog.mjs + web/dap.mjs (copied into dist/app/lib by build.mjs). Opening an fmd: file from activate() must not
be awaited (it waits for the activation itself: the workbench hangs).
The menu bar is arranged by devenv/web/app/menus.js (build.mjs also exports VS Code's MenuRegistry and MenuId).
Web: `web/` (see web/README.md). `node web/unkernel_test.mjs` compiles blink inside unkernel (Linux-in-WASM)
from the arm64 bundle and must print "HEX IDENTICAL". unkernel `exec` runs as `user` (use sudo).

## Build and test (run both test scripts after every change)
```sh
MSYS_NO_PATHCONV=1 wsl -d Ubuntu-24.04 --cd /mnt/c/path/to/repo -- \
    bash scripts/ft60cc.sh -o examples/blink/out/blink examples/blink/main.c   # FMD_VERBOSE=1 / FMD_NOOPT=1
python tests/difftest.py            # vendor vs open on ~38 programs: correctness, words, RAM, cycles (~10 min)
python tests/difftest.py --filter misc --only open --keep   # one program, keep build dirs
python tests/rt_test.py             # arithmetic runtime unit tests (--exhaustive8: all 8-bit pairs)
python tests/page_cross_test.py     # jump/RETLW tables straddling 0x100 (sweeps a filler; 27 placements)
python tools/fmdconv.py --selftest  # 49 vendor-observed encodings
python tests/hw/hwtest.py --port COM4 all   # ON SILICON via the programmer: EEPROM, sleep/WDT, self-tests
```
`tests/hw/hwtest.py` builds `examples/hwtest/*.c`, writes the chip, powers it from the programmer, and reads the
results back from the data EEPROM (`fmdprog.py eeread`). Self-test results are compared with fmdsim and
with known-good bytes (GOLDEN, checked against Python C semantics).
Expected difftest result: everything `open: ok`. The only failures are **vendor** `*-addsub-logic`
(the known vendor miscompile below). Baseline totals (vendor = 100%, 2026-12-17): code ~92.6%, RAM ~75%, cycles ~101.5% (without `interrupts`,
whose cycle count is mostly waiting for the timer).

## Pipeline (`scripts/ft60cc.sh`)
`sdcc -mpic14 -pft60f01x -I sdk/ft60f01x -S` per C file (custom device in `sdk/ft60f01x/pic14devices.txt`;
`list p=` rewritten to 16f684 for gpasm) → whole-program passes on the .asm files, all run in one Python process by
`tools/fmdpasses.py` (bankopt on every file incl. fmd_ovl.asm; `FMD_PYTHON` picks the interpreter):
1. `tools/peephole.py`: drop SDCC's reversed loop for negative shift counts (UB in C); drop IRP (STATUS.7)
   writes; `__gptrget1` with a literal tag → FSR/INDF (RAM) or PCLATH + `CALL __fmd_cjmp` (code tables,
   `rt/cjmp.asm`); constant-only switch → RETLW table; `XORLW 0` after a Z-setting op.
2. `tools/initgen.py`: idata → straight-line `movlw/movwf` init (if smaller than the `_cinit` table);
   ≤7 zero-init bytes → `CLRF`s instead of the 64-byte clear loop (writes `fmd_init.inc`, `fmd_crt0.def`).
3. `tools/overlay.py`: compiled-stack RAM sharing (liveness colouring per function, frame placement
   over the call graph, ISR tree separate), dead-store/reload removal, copy coalescing, trimming
   SDCC's 16-byte shared STK block to what's used (needs STK usage of every called runtime routine:
   parsed from `sdk/ft60f01x/rt/*.asm`, plus the `LIBSDCC_STK` table for libsdcc `_gptr*`).
4. `tools/bankopt.py`: BANKSEL data-flow removal. RAM is common to both banks; only SFRs need a bank.
→ gpasm (`-p p16f684`) → `sdk/ft60f01x/crt0.asm` + `libfmdrt.lib` (from `sdk/ft60f01x/rt/*.asm`) +
SDCC `libsdcc.lib` → gplink with `sdk/ft60f01x/ft60f01x.lkr` → `tools/fmdconv.py` (PIC14→FMD words).
Outputs: `out/<n>.hex` (FMD encoding, same format as vendor HEX) and `out/build/<n>.pic14.hex`.

## Key facts (verified)
* **ISA**: PIC14 semantics, permuted opcodes (table in FMD-ISA.md; also confirmed from the IDE's own
  assembler at FMDIDE.exe VA 0x009CFA00). Extra names: STTMD=option (0x0003), CTLIO k=tris (0x000k).
  SUBWI k = k−W; C=1 means no borrow (same as PIC).
* **SDCC pic14 calling convention**: args concatenated MSB-first into W, STK00, STK01…; result MSB in
  W, rest in STK00…  8-bit helpers (`__muluchar`, `__divschar`…) return a 16-bit int. Callees may
  clobber all STKxx. STK00 is at 0x7F downward. WSAVE/SSAVE/PSAVE exist only for ISR context.
* **Memory**: all GPR 0x40–0x7F mirrored at 0xC0–0xFF; config UCFG0–2 at 0x2000–0x2002 (not 0x2007);
  EEPROM 256 B; PC 10-bit; STATUS b7:6 unimplemented. `fmdcc.ini` is wrong/conservative on three of these.
* **Vendor toolchain invocation** (copied from the IDE log): `clang -cc1 -triple fmd16 -x c -std=c89 -fno-signed-char
  -fmd-extensions -fno-caret-diagnostics -D _FMDCC_=1 -fmdarch=0 -fmdcid 0 -chip FT60F01X -D _FT60F01X
  -I FMDCC/include -g -emit-obj`; link `lld -flavor fmd16 -g -chip FT60F01X -hex X.HEX -map X.MAP x.o`
  (lld picks the runtime lib itself; for FT60F01X that is `fmdcc-stdlib-sp*.a`, while `sz*` is another family).
  lld writes the map + "Memory Summary" **only if an `.PRJ` file exists** in the cwd; it also writes
  `linkerDebug.log` (call paths, per-function frame sizes = their compiled stack). Under `-std=c89`
  use `__asm__("...")`: plain `asm(...)` becomes a call to an undefined function.
* **Vendor bug**: value-materialised compares (`x = (a == b)`, `<`, `>=`) emit `LDWI #0` in the .s but
  `NOP` in the object, so x is always 1. It reproduces with IDE flags. Don't "fix" difftest for it.
* Vendor FMDCC = clang 3.7 Debug build, backend `lib/Target/FMD16` (FrameLowering, CStackInfo,
  passes "Tempvar/Inst/Memsel Optimizer"), custom object format "FMD16", links with bank/page relocs.
  FMD's IDE also supports SDCC (`sdcc -mpic14 -p16f684`, `gpasm`, `gplink libsdcc.lib`), with a
  separate FMD SDCC kit we don't have.

## Gotchas learned the hard way
* Windows Python 3.7 defaults to cp1252: always `open(..., encoding='utf-8')` when rewriting docs. A failed
  write truncated docs/PROGRAMMER.md to 0 bytes once (before the repo was in git).
* Thumb leaf functions have no `push` prologue; scan linearly (tools/re_fmdlink/sweep_stores.py) or you'll miss
  constant-initialisation code (that's how the area mode table was found).
* gpasm: `OPTION`, `PAGE` etc. are reserved, so keep them out of the `.inc`. Generated asm needs
  `radix dec` (gpasm defaults to hex: `res 13` = 19 bytes).
* SDCC emits `PAGESEL $` after every call: `$` there is not a relative jump. Passes that skip
  "`$`-sections" must ignore PAGESEL/BANKSEL, or they silently skip every function that makes calls.
* `BANKSEL r0x..` is not a use of the register (overlay liveness).
* Never delete an instruction directly after a skip (BTFSC/BTFSS/DECFSZ/INCFSZ).
* Only compiler temporaries (r0x…) may get dead-store/reload removal; user globals and SFRs can be volatile.
* SDCC inlines single-use static functions into the caller's pBlock (`PAGESEL _f` then `_f:` label).
* `gplib -x` member extraction doesn't work here. Read the map instead.
* The vendor HEX is UTF-16LE with several records per line (no newlines); `read_ihex` handles both.
* **SDCC pic14 drops all arguments of calls through function pointers** (SDCC 4.6, visible in its raw
  output). `tools/peephole.py` stops the build if an address-taken function has parameters; parameterless
  function pointers work (difftest `fnptr`). The vendor compiler can't compile indirect calls at all.
* libsdcc's `_mulschar.o` also defines `_mulsuchar`/`_muluschar` (SDCC uses them for array indexing):
  all three are in our `rt/muls8.asm`, or gplink reports duplicate symbols.
* gpasm `-q` hides errors too; `ft60cc.sh` re-runs a failing gpasm without `-q` to show them.
* Docker runs must use `--user 1000:1000`: root-owned outputs on /mnt/c can't be overwritten from WSL.

## Repo map
`tools/` (fmdconv, fmddis, fmdsim [core + EEPROM model], pic14dis, gen_sdcc_header, bankopt, overlay,
initgen, peephole, fmd_vendor [drives vendor tools], sweep*.py [ISA RE], re_ide.py [FMDIDE.exe RE;
needs capstone+pefile]) · `sdk/ft60f01x/` (device txt, generated header/.c/.inc, lkr, crt0.asm,
eeprom.h, rt/*.asm runtime) · `tests/` (difftest.py, rt_test.py) · `examples/blink` · `docs/`.
Regenerate the header: `python tools/gen_sdcc_header.py D:/FMDIDE3.1.1.8/FMDCC/include/FT60F01X.h FT60F01X sdk/ft60f01x`.

## Programmer (docs/PROGRAMMER.md)
* Main board: user is building a **CH32X033F8P6 USB-CDC programmer**. Firmware in `programmer/firmware/ch32x033`
  (`python .../build.py` uses MounRiver's `riscv-wch-elf-gcc` 12 + WCH SDK zip + openwch/ch32x035 SimulateCDC
  stack, with `cdc_bridge.c` replacing its UART bridge). Board netlist/BOM in docs/PROGRAMMER.md (5 V rail, Q1
  P-FET switch + Q2 N-FET discharge for the 10 µs entry glitch, SW1 = D+ pull-up for the USB bootloader).
* Shared engine `programmer/firmware/fmdprog/fmdprog_core.h` (also used by the Arduino sketch). `tools/fmdprog.py`
  holds the sequences. **Run `python tests/prog_sim/test_prog.py` after any change**: it drives the real
  host + engine against a pin-level FT60F01X model in WSL (gcc).
* CMSIS-DAP probes (DAPLink, WCH-LinkE in DAP mode) as programmer, no probe firmware change: `tools/dapprog.py`
  (`fmdprog.py --dap ...`, `hwtest.py --dap ...`) and `web/dap.mjs`. Default wiring: VDD on SWDIO, DAT on open-drain
  nRST + 10 k pull-up to pin 1. 2026-12-17: LCKFB DAPLink on silicon, `hwtest.py --dap all` ALL PASS (plug it in
  with RST disconnected, or it boots its bootloader). WCH-LinkE-Mini on stock firmware: `--dap-vdd uart` wiring
  (TX powers the chip, RST senses VDD, DAT on SWDIO), `hwtest.py --dap --dap-vdd uart all` ALL PASS. Its firmware
  quirks (from FIRMWARE_CH32V305.bin): SWJ_Pins value 0x80 runs an ARM soft reset over SWD (we set bit 6), DAP_Delay
  doesn't wait (host waits), no ExecuteCommands (one command per packet, so the key must be one DAP_SWJ_Sequence).
  Another WCH image/probe: `tools/re_wchlink/dap_quirks.py <image>` + docs/PROGRAMMER.md "How these facts were found".
  Fake probe: `tests/prog_sim/fake_dap.py` (test_prog.py; web: `node web/dap_sim_test.mjs`).
* 2026-12-14: ESP32-S3 (Arduino sketch, 3.3 V) read the ID area and erased/wrote/verified blink on a real
  FT60F011A-RB (details in docs/PROGRAMMER.md status). FT60F011A SOP-8: 1 VDD, 3 PA1/ICSPDAT, 5 PA0/ICSPCLK, 8 VSS.
* Protocol facts come from disassembling `Update/DCData/FT60F01X.bin` (driver @0x0800C000) with
  `Update/Ver3in1/AppUpdateFMD3in1.bin` (FMD-Link STM32F0 firmware @0x08002800). Scripts in
  `tools/re_fmdlink/`. Decoded: area mode table, erase/write/EEPROM sequences, timings, UCFG write (blank chips supported).
  IDE checksum solved (`fmdprog.ide_checksum`). Open: which ID word FMD compares with a HEX, mode 0x56 meaning.

## Open items, in priority order
0. Done 2026-12-14: programmer (ESP32-S3 sketch) reads, erases, writes and verifies; blink, EEPROM,
   SLEEP/WDT and the self-tests (`tests/hw/hwtest.py`) all pass on silicon and match fmdsim.
1. **More hardware checks**: the CH32X033 board, flashing from the web app (WebSerial), and whether a 1 µF target cap (DS recommends it for oscillator accuracy) still allows entry
   with a longer VDD off-pulse (`probe` showed 1–20 ms off-pulses work).
2. Remaining size gap: `misc` program 399 vs 390 words (was 482 before the 2026-12-17 peephole rewrites). What's
   left: inlined static functions copy STKxx args into temporaries, generic-pointer writes whose tag is only
   known through a temporary (`fill`), and copy chains through overlay temporaries.
3. Not covered by tests yet: float (SDCC's libsdcc float is IEEE and big), call depth > 8, timers other
   than Timer0 in fmdsim. (Done: Timer0 + interrupts, tables across 0x100.)
4. Web app (unkernel, Debian arm64 image + WebSerial) and VSCodium extension. First: build libsdcc's
   `_gptr*` helpers from source so nothing depends on the Windows SDCC install; test with SDCC 4.2.
5. LLVM backend (`docs/ROADMAP.md`): model it on llvm-mos. Reuse ideas validated here: compiled stack
   (overlay.py), RAM-is-common bank rule (bankopt.py), runtime algorithms (rt/*.asm). Use
   `tests/difftest.py` as its oracle by adding a third builder column.

