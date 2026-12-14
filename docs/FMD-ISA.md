# FMD FT60F01X instruction set — binary encoding

Derived empirically on 2026-12-13 by assembling every mnemonic with the vendor toolchain
(FMD IDE 3.1.1.8, `FMDCC/bin/clang.exe -cc1 -triple fmd16 -chip FT60F01X -fmdarch=0`, linked with
`lld -flavor fmd16`). Reproduce with `python tools/sweep.py` and `python tools/sweep2.py 0`.

## Summary

The FT60F01X core is the Microchip mid-range (PIC14) core with **identical semantics and operand
fields, but a permuted opcode map** in every FMD tool's output (two independent sources: the
clang/lld fork and the IDE's own assembler). PIC14 output is translated word-for-word by
`tools/fmdconv.py`. Whether the silicon itself decodes this map or a programmer translates it is an
open question (see the end of this file); the byte-for-byte match with vendor HEX makes it moot when
programming through FMD's own tools. Semantics checked so far:

* `SUBWR f,d` = f − W and `SUBWI k` = k − W (same as PIC `subwf`/`sublw`); C=1 means *no borrow*.
* Skip instructions, `RETW` tables, `PCL`/`PCLATH` computed jumps and `STATUS.5` bank select behave as on PIC
  (vendor-compiled programs, including mul/div runtime routines, run correctly on `tools/fmdsim.py`).

Fields: `f` = 7-bit file address, `d` = destination (bit 7; 0 = W, 1 = f), `b` = bit number (bits 9..7),
`k8` = 8-bit literal, `k11` = 11-bit code address.

## Byte-oriented (`OOOOOO d fffffff`)

| FMD     | PIC14 equivalent | FMD opcode | PIC14 opcode |
|---------|------------------|-----------:|-------------:|
| ANDWR   | andwf            | `0x02xx`   | `0x05xx` |
| IORWR   | iorwf            | `0x03xx`   | `0x04xx` |
| XORWR   | xorwf            | `0x04xx`   | `0x06xx` |
| RLR     | rlf              | `0x05xx`   | `0x0Dxx` |
| RRR     | rrf              | `0x06xx`   | `0x0Cxx` |
| SWAPR   | swapf            | `0x07xx`   | `0x0Exx` |
| LDR     | movf             | `0x08xx`   | `0x08xx` |
| INCR    | incf             | `0x09xx`   | `0x0Axx` |
| INCRSZ  | incfsz           | `0x0Axx`   | `0x0Fxx` |
| ADDWR   | addwf            | `0x0Bxx`   | `0x07xx` |
| SUBWR   | subwf            | `0x0Cxx`   | `0x02xx` |
| DECR    | decf             | `0x0Dxx`   | `0x03xx` |
| DECRSZ  | decfsz           | `0x0Exx`   | `0x0Bxx` |
| COMR    | comf             | `0x0Fxx`   | `0x09xx` |
| CLRW    | clrw             | `0x0080`   | `0x0100` |
| CLRR f  | clrf f           | `0x0100\|f` | `0x0180\|f` |
| STR f   | movwf f          | `0x0180\|f` | `0x0080\|f` |

## Bit-oriented (`OOOO bbb fffffff`)

| FMD  | PIC14 | FMD      | PIC14    |
|------|-------|----------|----------|
| BCR  | bcf   | `0x1000` | `0x1000` |
| BTSC | btfsc | `0x1400` | `0x1800` |
| BSR  | bsf   | `0x1800` | `0x1400` |
| BTSS | btfss | `0x1C00` | `0x1C00` |

## Literal (`OOOOOO kkkkkkkk`) and control

| FMD     | PIC14  | FMD             | PIC14           |
|---------|--------|-----------------|-----------------|
| RETW k  | retlw  | `0x2100\|k`     | `0x3400\|k`     |
| ANDWI k | andlw  | `0x2400\|k`     | `0x3900\|k`     |
| IORWI k | iorlw  | `0x2500\|k`     | `0x3800\|k`     |
| XORWI k | xorlw  | `0x2600\|k`     | `0x3A00\|k`     |
| ADDWI k | addlw  | `0x2700\|k`     | `0x3E00\|k`     |
| SUBWI k | sublw  | `0x2800\|k`     | `0x3C00\|k`     |
| LDWI k  | movlw  | `0x2A00\|k`     | `0x3000\|k`     |
| LCALL k | call   | `0x3000\|k11`   | `0x2000\|k11`   |
| LJUMP k | goto   | `0x3800\|k11`   | `0x2800\|k11`   |
| NOP     | nop    | `0x0000`        | `0x0000`        |
| CLRWDT  | clrwdt | `0x0001`        | `0x0064`        |
| SLEEP   | sleep  | `0x0002`        | `0x0063`        |
| STTMD   | option | `0x0003`        | `0x0062`        |
| RET     | return | `0x0004`        | `0x0008`        |
| CTLIO k | tris k | `0x0000\|k` (k=5 only meaningful) | `0x0060\|k` |
| RETI    | retfie | `0x0009`        | `0x0009`        |

Unassigned on this core (vendor sim/linker never produced them for FT60F01X): `0x22xx`, `0x23xx`,
`0x29xx`, `0x2Bxx`–`0x2Fxx`, `0x0006`–`0x0008`, `0x000A`–`0x007F`. Opcodes in that space *do* appear in
`fmdcc-stdlib-sz*.a`, which is built for a different FMD family (FT62F08X) — see Findings.

## Memory model (datasheet FT60F01x Rev1.19 §1.2, §2; vendor fmdcc.ini where it agrees)

* ROM: 1K × 14 bit, 0x000–0x3FF; reset vector 0x000, interrupt vector 0x004. PC is 10 bits:
  `LCALL`/`LJUMP` carry 11 address bits (PCLATH not needed); writes to PCL take PC<9:8> from
  PCLATH<1:0> (PCLATH<2..> unused). 8-level hardware return stack.
* ID/config area 0x2000–0x201F: **UCFG0 0x2000, UCFG1 0x2001, UCFG2 0x2002** (8-bit values, read by
  hardware at power-up; *not* the PIC-style 0x2007 that `fmdcc.ini` lists). UCFG0: b6 CPB (0 = read
  protect), b5 MCLRE, b4 PWRTEB (0 = PWRT on), b3 WDTE, b0 FOSC0 (1 = Fosc/4 on PA4). UCFG1: b2 RD_CTRL
  (port read = pad vs latch), b1:0 LVREN (00 = LVR on). UCFG2: b3:0 LVRS (0011 2.0V … 1001 4.1V).
  Vendor HEX files carry no config words; the IDE/programmer sets them. `fmdconv.py --ucfg` can add them.
* RAM: 64 bytes at 0x40–0x7F, **all of it also visible at 0xC0–0xFF** (datasheet §2.1.2, §12.1: "the
  64 common RAM bytes fall in both banks"). `fmdcc.ini` only lists 0x70–0x7F as common: it is
  conservative. So GPR never needs bank selection; only bank-1 SFRs do.
* Bank select: STATUS.5 (`PAGE`, a.k.a. RP0). STATUS bits 7:6 are unimplemented (no RP1/IRP).
  FSR/INDF address 0x00–0xFF directly. Mirrored SFRs: INDF, PCL, STATUS, FSR, PCLATH, INTCON.
* Bank-1 SFRs: OPTION 0x81, TRISA 0x85, PIE1 0x8C, PCON 0x8E, OSCCON 0x8F, PR2 0x92, WPUA 0x95,
  IOCA 0x96, EEDAT 0x9A, EEADR 0x9B, EECON1 0x9C, EECON2 0x9D.
* Data EEPROM: **256 bytes** (EEADR is 8 bits). See docs/HARDWARE.md for the mandatory sequences.
* Clock: HFINTOSC 16 MHz with prescaler IRCF<2:0> in OSCCON (111 = 16 MHz … 000 = 32 kHz); one
  instruction cycle = 4 clocks (250 ns at 16 MHz). Interrupt latency 3–4 instruction cycles.
* The vendor IDE writes HEX files in UTF-16LE; `tools/fmdconv.py --utf16` does the same if a tool needs it.

## Open question: what encoding does the flash physically hold?

All FMD tools we have (the clang/lld fork, the IDE's built-in assembler at `FMDIDE.exe` 0x009CFA00)
emit the permuted encoding above, and our output matches vendor HEX byte-for-byte, so anything
programmed through FMD's IDE/programmer behaves like vendor-built code. Community notes claim the
silicon "executes standard PIC14 opcodes"; no PC-side code (FMDIDE.exe, FMDCom.dll, FMDUsbCom.dll,
Helper.dll, LibEncrypt.dll) translates opcodes, so if that claim is true the translation would live
in the programmer's firmware. Test: program a vendor-built HEX with the FMD tool, read the flash back
with a third-party reader (e.g. DCProgrammer), and compare with the HEX words. If they differ by the
table above, use `out/build/<name>.pic14.hex` (PIC encoding) for third-party programmers.
