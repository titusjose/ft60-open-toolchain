# Findings and roadmap

## What was established (2026-12-13)

1. **ISA.** FT60F01X = PIC14 mid-range semantics with a permuted opcode map (`docs/FMD-ISA.md`).
   All 37 instructions decoded from the vendor assembler; `fmdconv.py --selftest` checks 49 encodings.
2. **The vendor compiler** is clang 3.7 + lld 3.7 with a private `fmd16` target. Its output
   (`@func.frame_section.#`, `.args.`/`.temp.` static frames, `PAGESEL`, overlaid locals) looks
   like LLVM's old **PIC16 backend** (removed from upstream LLVM in 2010), ported forward. It uses
   no software stack: each function has static arg/temp areas, overlaid by the linker.
3. **Vendor miscompile.** Value-materialised compares (`x = (a == b);`, `x = (a >= b);`) emit an
   internal pseudo that the `.s` shows as `LDWI #0` but the object encodes as `NOP`, so the result
   is always 1. It reproduces with the IDE's exact flags and every `lld -opt` level (`tests/difftest.py`
   shows it in the `*-addsub-logic` rows). This is likely the `NULL MOVLW` pseudo in clang's string table.
4. **Vendor runtime libraries.** `fmdcc-stdlib-sp*.a` is correct for FT60F01X. `fmdcc-stdlib-sz*.a`
   contains opcodes that don't exist on this core (it was built for FT62F08X per `sources/test.sh`).
5. **FMD's own IDE supports SDCC.** `FMDIDE.exe` contains `sdcc -c -mpic14 -p16f684 --use-non-free`,
   `gpasm`, `gplink ... libsdcc.lib`, `16f684_g.lkr`, using the same PIC16F684 proxy as `scripts/ft60cc.sh`.
6. **The open pipeline works but is large.** Everything SDCC can fit passes the differential tests;
   the vendor compiler fails only the compare cases from (3). SDCC's code is 2–4× bigger, and its
   runtime has no RAM overlay, so 32-bit mul/div programs don't fit 1K words / 64 B:

   | test program (3 checks)   | vendor words | open (SDCC) words |
   |---------------------------|-------------:|------------------:|
   | uint16 `*`                | 123          | 526               |
   | uint16 `/`                | 154          | 375               |
   | int16 `%`                 | 163          | 492               |
   | uint32 `/`                | 258          | 466               |
   | int32 `<<`/`>>` (10 checks) | 507        | 941               |
   | int32 `*`, misc           | 226 / 390    | does not fit      |

   The biggest fixed costs are SDCC's `__sdcc_gsinit_startup` (156 words + 12 B RAM), `_mulint`
   (176 words) and generic-pointer helpers (52 words).

## Plan toward clang (original framing; see "Web app and VSCodium" below for the target platform)

SDCC is a usable stopgap. The real target is an LLVM backend, because that is what clang needs
and what can reach vendor-level density. Recommended route:

**Model it on llvm-mos** (the 6502 LLVM port), not on the old PIC16 backend. llvm-mos already
solved the same problems: an accumulator machine (W ≈ A), tiny RAM, "imaginary registers" in
fast memory (here: the 0x70–0x7F shared bank ≈ zero page), and a whole-program static stack
with call-graph overlay via LTO. Use the LLVM 2.8 PIC16 backend only as a reference for
PIC-specific ideas (banksel/pagesel insertion, frame sections).

| Milestone | Content | Done when |
|---|---|---|
| M0 ✅ | ISA RE, fmdconv, simulator, SDCC SDK, difftest harness | this repo |
| M1 | Hardware bring-up: `examples/blink` on a real FT60F011A; confirm option bits, interrupt, EEPROM | LED blinks, ISR fires. **Done 2026-12-14**: blink + Timer0 ISR (1 Hz ±1 %), EEPROM, SLEEP/WDT (1.03 s), on-chip self-tests = fmdsim (`tests/hw/hwtest.py`) |
| M2 | LLVM target skeleton `fmd` (TableGen regs + instr defs with the encodings in `FMD-ISA.md`), MC asm parser/printer, encoder, ELF object, disassembler | `llvm-mc` reproduces all 49 selftest encodings |
| M3 | Codegen: 8-bit ALU, 16/32-bit by legalisation, branches/skips, calls with static frames, banksel pass | difftest 8/16-bit programs pass on fmdsim |
| M4 | lld ELF linking for the FT60F01X map, crt0, compiler-rt-style mul/div/shift helpers, static-stack overlay | full difftest passes (third column: clang) |
| M5 | Size: within ~1.2× of vendor on difftest; C front-end extensions people rely on (`__interrupt`, `__at`, bit SFRs) | blink + a real app fit |
| M6 | Ship in the web app (unkernel.dev) and the VSCodium extension (see below) | `compile main.c → hex → flash` in the browser |

Until M4, `scripts/ft60cc.sh` stays the working compiler, and `tests/difftest.py` is how
every later backend is checked against the vendor compiler and against Python-computed results.

## FMDIDE.exe analysis (2026-12-13, `tools/re_ide.py`)

`FMDIDE.exe` is a 32-bit MFC app. Findings:

* **Built-in assembler** (function at VA `0x009CFA00`): accepts FMD *and* Microchip mnemonics
  (`LDWI`/`MOVLW`, `LJUMP`/`JUMP`/`GOTO`, `STTMD`, `CTLIO`/`TRIS`, …) and emits FMD words. All 37
  opcodes match `docs/FMD-ISA.md` exactly, an independent confirmation of the encoding table.
* **SDCC flow** (`0x00A213D0`…): the user picks `sdcc.exe`; before each build the IDE
  deletes and replaces SDCC's `pic14devices.txt` with `<kit>\sdcc\fmd\include\pic14\<chip>.txt`, and
  gputils' `header\p16f684.inc` / `lkr\16f684_g.lkr` with FMD versions from `<kit>\lib\`, then runs
  `sdcc -c -mpic14 -p16f684 --use-non-free` → `gpasm -c` → `gplink -m -r -s 16f684_g.lkr … libsdcc.lib`
  (`libsdcce.lib` + `16f1938` for enhanced-core chips). The `.HEX` goes straight to the checksum step.
* The IDE contains **no PIC→FMD conversion code** (no x86 constants for PIC literal opcodes
  `0x3900/0x3A00/0x3C00/0x3E00`), so FMD's SDCC kit (not installed here) must contain a gpasm that
  emits FMD encoding itself. Either way it's stock SDCC code generation, so it has the same size
  problem as `scripts/ft60cc.sh`. Dense code only comes from FMD's clang fork.

## Size work, step 1+2 (2026-12-13)

* `sdk/ft60f01x/crt0.asm` replaces libsdcc's generic startup (and the generic-pointer helpers
  it dragged in): clear 0x40–0x7F, then copy gplink's `_cinit` table only if a module has idata.
* `tools/bankopt.py` removes redundant `BANKSEL`s with a per-section data-flow analysis (all GPR is
  bank 0 on this chip, so every operand's bank is known before linking). `FMD_NOOPT=1` disables both.

Result: the timer/LED example went from 272 to 55 words (vendor: 49). All difftest programs now
fit and pass. Several are now *smaller* than vendor (8/16/32-bit shifts, 32-bit add/logic, 32-bit div).
Remaining gaps are almost all libsdcc arithmetic routines:

| program        | vendor | open before | open now |
|----------------|-------:|------------:|---------:|
| uint8 compare/logic | (miscompiled) | 450 | 179 |
| uint16 `/`     | 154 | 375 | 167 |
| uint32 `<<`/`>>` | 507 | 813 | 465 |
| int8 `*`       | 100 | not measured | 390 |
| uint32 `*`     | 245 | did not fit | 924 |
| misc           | 390 | did not fit | 706 |
| init-data      | 63  | –   | 137 |

Next: hand-written FMD-tuned `__mul*`/`__div*`/`__mod*` routines working in the shared bank,
then SDCC-output peepholes (temp copies), then RAM measurement vs vendor (overlay is the long-term issue).

## Size work, step 3: hand-written arithmetic runtime (2026-12-13)

`sdk/ft60f01x/rt/*.asm` → `libfmdrt.lib` (one member per routine, linked before libsdcc.lib):
`__mul{u,s}char __mulint __mullong`, `__{div,mod}{u,s}{char,int,long}`. All work in the shared-bank
STK registers (no bank switching, no RAM) except signed 32-bit div/mod (1 byte for the sign).
Division uses one unsigned core per width. `tests/rt_test.py` calls each routine directly on the
simulator (edge values + random; `--exhaustive8` for all 8-bit pairs).

Whole-program sizes (words), vendor vs open, same C source:

| program | vendor | open | | program | vendor | open |
|---|---:|---:|---|---|---:|---:|
| uint8 `*` | 100 | **94** | | uint16 `*` | 123 | 127 |
| int8 `*` | 100 | 107 | | uint16 `/` | 154 | **149** |
| uint8 `/` | 86 | 102 | | int16 `/` | 173 | 175 |
| int8 `/` | 162 | **122** | | uint32 `*` | 245 | **219** |
| int8 `%` | 147 | **119** | | uint32 `/` | 258 | **233** |
| uint16 `%` | 143 | 155 | | int32 `/` | 307 | **273** |
| int16 `%` | 163 | 179 | | int32 `%` | 280 | **272** |

Trade-off: the 32-bit division is ~3.7× slower than vendor (≈5000 vs ≈1370 cycles), because the
restore step is a subroutine call per bit; an unrolled variant would be faster but bigger.
Remaining gaps not in the runtime: inline shifts on 8/16-bit signed types, the `_cinit` copier
(init-data 137 vs 63), and general SDCC codegen (misc 529 vs 390).

## Size/speed/RAM work, steps 4–6 (2026-12-13)

Pipeline now: `sdcc -S` → `peephole.py` → `initgen.py` → `overlay.py` → `bankopt.py` → gpasm →
gplink (+ `crt0`, `libfmdrt.lib`) → `fmdconv.py`.

* **Speed:** mul = early-exit shift-add, div = normalising division (the vendor's algorithms,
  hand-written); 32-bit div went from ≈5000 to ≈1500 cycles on the benchmarks.
* **RAM (`overlay.py`):** liveness-based sharing of SDCC temporaries within a function, compiled-stack
  frame placement across the call graph (interrupt tree in its own region), copy coalescing,
  dead-store / redundant-reload removal, and trimming SDCC's fixed 16-byte shared block to the
  registers the program (and its linked runtime) actually uses. Freed shared bytes become normal RAM.
* **Startup (`initgen.py`):** initialised globals as `movlw/movwf` when that is smaller than the
  `_cinit` table; ≤7 zero-initialised bytes are cleared with `CLRF`s instead of the 64-byte loop.
* **`peephole.py`:** removes SDCC's reversed loop for negative shift counts (UB in C).

Totals over the 32 difftest programs that both compilers build correctly (vendor = 100%):
**code 95%, RAM 76%, cycles 102%.** No open-toolchain failures; the only failures are the
vendor's compare miscompile. Biggest remaining gap: `misc` (switch tables, structs, pointers:
482 vs 390 words) — general SDCC code generation, which is what the LLVM backend would replace.

## Size work, step 7: pattern rewrites on SDCC's output (2026-12-17)

Decision (2026-12-17): stay with SDCC + our passes rather than start the LLVM backend; close the remaining gap
with rewrites. Looking at `misc` showed four SDCC habits, all now handled in `tools/peephole.py`:

| Rewrite | Before | After |
|---|---|---|
| IRP writes (`BCF STATUS,7` / `BTFSC hi,0` / `BSF STATUS,7` around every FSR access) | 3 words per access | removed: FT60F01X has no IRP |
| Generic-pointer read with a literal tag (`table[i]` on a const table; `*&x`) | 7 words + `__gptrget1` (7) + `__codeptrget1` (11) | RAM: `MOVWF FSR` / `MOVF INDF,W`; code: PCLATH + `CALL __fmd_cjmp` (1-word helper) |
| Switch whose cases only return constants | GOTO table + `MOVLW k` / `GOTO end` per case | RETLW table entered with `CALL __fmd_cjmp`, then `GOTO end` |
| `XORLW 0x00` after an instruction that already set Z | 1 word | removed |

Result: `misc` 477 → 399 words (vendor 390) and 33 → 24 B RAM (vendor 31 B); every other difftest program is the same
size or smaller. Totals over the 34 programs both compilers build correctly: **code 92.6%, RAM 74.8%**, cycles
101.5% without `interrupts` (its cycle count is mostly the wait for timer interrupts). `tests/page_cross_test.py`
now also has a switch with real case bodies, so both table forms are swept across 0x100. On silicon (2026-12-17,
WCH-LinkE, `tests/hw/hwtest.py --dap --dap-vdd uart all`): ALL PASS (EEPROM over 3 power cycles, SLEEP/WDT, all
three self-tests byte-identical to the simulator; selftest_c uses the new table reads).

The RETLW switch uses one hardware-stack level while the table runs (it is a call into the table); the GOTO
table it replaces used none, so a switch in code already at the 8-level limit could overflow. Const-table reads
already used a level before (through `__gptrget1`).


## Web app and VSCodium (target platform, clarified 2026-12-13)

The goal is to run the open compiler **in a standalone web app on [unkernel](https://unkernel.dev)** and
**in VSCodium**, not in a unikernel. unkernel is Linux 7.x compiled to WebAssembly, and its user space
is *unmodified aarch64 Linux binaries* run by an emulator (kwemu). Alpine and Debian arm64 packages
install with apk/apt. Host pages talk to it via the `unkernel` npm SDK: `createKernel`, `vm.exec`,
`mounts` with `MemoryFs` for files, and host commands exposed as `/run/kw/bin/NAME`. JSPI is required
(Chrome/Edge 137+). So the current pipeline (bash + SDCC + gputils + Python passes) can run in the
browser as Linux arm64 programs. No WASM port is needed.

Plan:
1. **Self-contained toolchain image**: Debian arm64 has `sdcc` and `gputils`, but its SDCC lacks the
   pic14 libraries (we already replace crt0 and the arithmetic runtime; still needed from libsdcc are
   the `_gptr*` pointer helpers, plus float if used). Build those from SDCC's sources with gputils, so
   nothing comes from the Windows SDCC install. Then check the passes against SDCC 4.2 (Debian)
   output, not just 4.6. Alpine availability of sdcc/gputils hasn't been checked (`apk search`).
2. **Web app**: page = editor + `createKernel(debian image with the toolchain)`; sources go in through a
   `MemoryFs` mount, `vm.exec('bash', ['ft60cc.sh', ...])`, and the HEX is read back from the mount.
   Flash via **WebSerial** to the `fmdprog` Arduino (docs/PROGRAMMER.md), with the host logic of
   `tools/fmdprog.py` ported to TypeScript. The simulator (`fmdsim.py`) can run in the same VM for
   "run without hardware".
3. **VSCodium extension**: same TypeScript; runs the toolchain natively (or the same unkernel image in
   Node via the SDK), and flashes through Node `serialport`. Diagnostics come from SDCC's
   `file:line: error` output.
4. Later, the LLVM/clang backend (M2–M5) replaces SDCC inside the same image; nothing else changes.

## Self-contained toolchain (2026-12-14)
* Debian/Ubuntu `sdcc` packages lack the pic14 port, so `toolchain/Dockerfile` builds SDCC 4.6.0 from source
  (pic14 only, on Debian trixie for Boost 1.83) plus gputils 1.5.2 and Python. amd64 output is byte-identical
  to the Windows SDCC 4.6 build. The full difftest passes inside the container (`FMD_RUNNER=docker`).
* libsdcc is no longer needed: crt0, mul/div/mod and now the generic-pointer helpers (`gptr*.asm`, using FSR
  only: FT60F01X has no IRP) are ours. Float isn't covered yet (it would still need libsdcc's float code).
* Found while testing pointers: **second vendor miscompile**. Reading a pointer out of a pointer table
  (`return pp[i];` with `const uint8_t * const *pp`) emits `LCALL #@getp.temp.` (a call into a RAM
  temporary). Open toolchain: correct.
* overlay.py fixes: const RETLW tables are no longer mistaken for function pointers (that had disabled
  frame sharing program-wide), and registers shared between inlined blocks are excluded before colouring.
* **Interrupts**: fmdsim now models Timer0 (OPTION prescaler, T0IF) and interrupt dispatch (push PC,
  clear GIE, jump to 0x004; RETI sets GIE). The new `interrupts` test (ISR doing multiplies while main does
  mul/div) exposed a real hazard: SDCC's pic14 ISR prologue saves only W/STATUS/PCLATH/FSR, so an ISR
  that calls a runtime helper clobbers the STK scratch registers of a helper interrupted in main.
  overlay.py now saves/restores exactly the STK registers used by both sides inside the ISR. Result:
  open 309 words / 34 B vs vendor 337 / 39, but ~3x the cycles in that interrupt-heavy test (bigger ISR).

## Web app: first end-to-end result (2026-12-14)
* `toolchain/Dockerfile` cross-compiles SDCC for arm64 (an emulated build took hours; cross takes minutes).
  arm64 output is byte-identical to amd64 and Windows.
* `toolchain/make_bundle.sh` packs SDCC + the gputils/python3 debs + our tools/SDK (46 MB gz). Its
  `install.sh` installs offline in a stock Debian trixie (apt with empty lists so it doesn't try the mirror).
* **In unkernel** (npm `unkernel` 0.3.0, Debian image, under Node 26): install 84 s once, compiling
  `examples/blink` 8 s, **HEX identical** to the native build (`web/unkernel_test.mjs`).
* The bundle now ships the packages pre-extracted (+ compiled .pyc): install is one tar, 84 s -> 10 s; 51 MB gz.
* `web/fmdprog.mjs`: JS port of the programmer host with a WebSerial transport; passes the pin-level
  simulator tests.
* **In Chromium** (Playwright, `node web/serve.mjs`): page loads, Linux boots, toolchain installed in 11 s,
  Compile of the editor's C in 8.6 s, HEX downloadable. WebSerial flashing is untested (needs the board).
* Next: keep the installed system on unkernel's persistent data disk (skip the 11 s); trim Python's stdlib
  from the bundle; VSCodium extension reusing `fmdprog.mjs`; hosting on a public origin.
