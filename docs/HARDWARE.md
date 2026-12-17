# FT60F01X hardware notes relevant to the toolchain

Sources, and how much to trust them:
* **[DS]** FT60F01x datasheet Rev1.19 (Chinese; LCSC C708769). Authoritative.
* **[AN]** FMD "MCU Application Note" Rev1.1 (English, all FMD families). Authoritative.
* **[VEN]** Vendor toolchain behaviour we measured (FMD IDE 3.1.1.8). Facts about their tools.
* **[COM]** Community notes (EEVblog thread "Fremont Micro Devices - microcontroller programming",
  user summaries). **Unverified**: treat as leads.

## Silicon facts used by the compiler [DS]

| Item | Value | Where it matters |
|---|---|---|
| ROM | 1K×14, vectors 0x000 / 0x004 | linker script, crt0 |
| PC / PCLATH | 10-bit PC; PCL writes take PC<9:8> from PCLATH<1:0> | computed jumps / tables |
| Stack | 8 levels, hardware, return addresses only | call depth (runtime routines use ≤3 levels) |
| RAM | 0x40–0x7F, **mirrored at 0xC0–0xFF** (all 64 bytes common) | `bankopt.py`: RAM needs no bank switch |
| STATUS | b5 PAGE (bank), b4 /TF, b3 /PF, b2 Z, b1 HC, b0 C; b7:6 unimplemented | no RP1/IRP |
| Config | UCFG0/1/2 at 0x2000/1/2 (see FMD-ISA.md) | `fmdconv.py --ucfg` |
| EEPROM | 256 bytes, EEADR 8-bit, ~2 ms self-timed write, CPU keeps running | `sdk/ft60f01x/rt/ee*.asm` |
| Clock | 16 MHz HFINTOSC ÷ IRCF (OSCCON<6:4>), 4 clocks per instruction | delays, cycle counts |
| HFINTOSC accuracy [DS 15.2] | 15.84–16.16 MHz calibrated: ±1 % at 25 °C, 2.0–5.5 V; −9.4 %/+8.1 % over −40…85 °C at 3 V. DS note: decouple close to VDD/VSS, 1 µF in parallel recommended (LFINTOSC 32 kHz: ±4.2 % at 25 °C) | timing, UART baud |
| Interrupt | vector 0x004, HW saves PC only, clears GIE; RETI sets GIE; latency 3–4 cycles | ISR prologue (W/STATUS/PCLATH save in 0x70–0x7F is what [AN] recommends) |
| WDT | fixed 32 kHz; WDT reset re-runs BOOT (reloads config) on rev ≥ M | — |
| PA3 | input-only; on FT60F011A-RB, if unused configure it as MCLR (UCFG0.MCLRE) [AN] | board bring-up |
| Watchdog/PWRT | share one counter; with PWRT on, execute CLRWDT early in init [DS 2.1.25] | crt0 option |

## Mandatory EEPROM procedure [DS §10, AN ch.1 §3]

1. After power-up wait ~100 ms (~40 ms when PWRT is enabled) before any EEPROM access.
2. Initialise once: write 0xAA **twice** to an EEPROM byte the application never uses again
   (`eeprom_init()` uses 0xFF).
3. Write: GIE=0 and loop until GIE reads 0 → EEADR → EEDAT → `EECON1 |= 0x34` (WREN3|WREN2|WREN1)
   → WR=1 (EECON2.0) → wait until WR=0 (~2 ms; WREN bits auto-clear) → restore GIE. Clear the
   watchdog while waiting if it is enabled. Don't change WREN bits mid-write.
4. Read: EEADR → RD=1 (EECON1.0) → EEDAT is valid on the next instruction. Reads during a write are invalid.

`fmdsim.py` models this and reports violations: a write started with GIE=1, or a read during programming.

## Application-note items for firmware writers [AN, read in full 2026-12-13]
* Instruction timing (AN ch.6 §2): 1 cycle; **2 cycles** for LJUMP, LCALL, RET, RETI, RETW, and for a taken
  BTSC/BTSS/INCRSZ/DECRSZ skip. FT60F01X is a 4T core: 0.25 µs per cycle at 16 MHz. (`fmdsim.py` counts this way.)
* PORTA pull-ups need `OPTION.7 (/PAPU) = 0` *and* the WPUA bit; pull-ups only act on digital inputs.
* Wake-on-change: GIE=0; read PORTA; PAIF=0; IOCAx=1; PAIE=1; 1-2 NOPs; SLEEP; **NOP**; read PORTA;
  PAIF=0; IOCAx=0; PAIE=0; GIE=1. With GIE=1 during sleep, the ISR runs first and must read PORTA and
  clear PAIF itself.
* EEPROM: verify after writing and rewrite on mismatch. `EECON1.WRERR` = a write was cut by a reset; check it at power-up.
* Sleep current: switch off unused peripherals, don't leave inputs floating, set PA3 as MCLR if unused,
  FOSC0=1 puts Fosc/4 on PA4 (costs current), and LVR costs ~15 µA.
* PORTA writes are read-modify-write; UCFG1.RD_CTRL selects whether reads return the pad or the latch.
* Vendor C has `persistent` (variables not cleared at start-up). Our crt0 clears RAM, so that's not supported yet.
* Programmer/emulator: the target must be power-cycled by the tool. No >100 µF on VCC, no loads on
  ICSPCLK/ICSPDAT, LVR threshold below the tool's VCC. The production writer also writes UCFG, EEPROM,
  rolling codes, and calibrates Fosc via the CLKO pin (FMD tools only).

## Programming interface
The authoritative version is docs/PROGRAMMER.md (decoded from FMD's own driver). The community
summary below is kept for reference; where it differs, PROGRAMMER.md wins.

### Community summary [COM, unverified]

From the EEVblog thread and user notes. Superseded by docs/PROGRAMMER.md (decoded from FMD's driver and confirmed on silicon); kept to show where it was right and wrong.
* 4 wires: VCC (no high-voltage VPP), GND, ICSPCLK, ICSPDAT.
* Host→MCU LSB-first; MCU→host MSB-first; data sampled on the falling clock edge.
* Entry: power on, clock out 16-bit key 0x1CA3 (LSB-first), wait ~70 ms. No ack; verify by reading the ID.
* Frames: 5-bit command (LSB-first), optionally + 8-bit data + 1 dummy bit (write) or 8-bit
  response (MSB-first) + 1 turnaround bit (read).
* Standard-core commands: 0x04 reset address, 0x05 increment address, 0x08 load LSB latch,
  0x09 load MSB latch, 0x0A select space/trigger, 0x0C read low 7 bits, 0x0D read high 7 bits.
* Tools: DCProgrammer by DIMM-bl4 (closed source; CH341A/CH55x/FX2LP/FT232H/Arduino adapters).

## Community claims checked against our evidence

| Claim [COM] | Status |
|---|---|
| "Silicon executes standard PIC14 opcodes; SDCC/gputils output runs directly" | **False** for what a programmer writes: FMD-encoded HEX written unchanged runs on silicon (2026-12-14; FMD-ISA.md, last section). PIC-encoded output must go through `fmdconv.py`. |
| `@ addr` placement, `bit` types, HI-TECH-style extensions in FMDCC | Confirmed [VEN, AN ch.7] |
| Array index expression needs `(unsigned char)` cast | Confirmed: the IDE prints it as a warning after every build [VEN] |
| FMDCC floats are non-IEEE | [AN] lists 24-bit float/double for the older (HI-TECH-based "FCC") compiler. Not yet checked for clang-based FMDCC. |
| EEPROM needs the 0xAA ×2 init | Confirmed [DS, AN] |
| EEPROM size 128 bytes (`fmdcc.ini`, `.INC`) | **Wrong for FT60F01X**: [DS] says 256 bytes |
| Common RAM is only 0x70–0x7F (`fmdcc.ini`) | **Conservative**: [DS] says all of 0x40–0x7F is common |
| Config word at 0x2007 (`fmdcc.ini`) | **Wrong**: [DS] puts UCFG0–2 at 0x2000–0x2002 |
