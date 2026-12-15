# Open programmer for FT60F01X (FT60F011A-RB)

Status (2026-12-14):
* **Main board: CH32X033F8P6 USB-CDC programmer** (`programmer/firmware/ch32x033`). It builds with
  MounRiver's WCH GCC: ~10 KB flash, 5 KB RAM. The board design is below. It hasn't run on hardware yet.
* Secondary: Arduino sketch (`programmer/firmware/fmdprog/fmdprog.ino`), same engine, for an Arduino Nano (5 V:
  D2 CLK, D3 DAT, D4 VDD) or an ESP32-S3 (3.3 V: GPIO4 CLK, GPIO5 DAT, GPIO6 VDD; critical sections via
  portENTER_CRITICAL; either USB port). Board picked by `ARDUINO_ARCH_ESP32`.
* **First silicon contact (2026-12-14), ESP32-S3 at 3.3 V, new FT60F011A-RB:** entry + reads work with every timing
  in `fmdprog.py probe` (VDD off 10 µs–20 ms, key gap 5 µs–5 ms, half bit 5/50 µs). Factory state: UCFG0 = 0x3FD8
  (CPB off, MCLRE 0, PWRT off, WDT **on**), UCFG1–3 = 0x3FFF, flash all 0x3FFF. An earlier all-0x0000 read was a
  wiring fault, not timing. FCFG 0x2010–0x201F of that part:
  `3FFF 3FFE 3FFF 3FCF 3FFF 3FFE 0152 3FFF / 36FF 0510 3FFF 3328 3331 1B47 1BD2 1900`. Word 0x2016 = 0x0152 passes
  FMD's high-byte check (0x01); word 0x201F (DEVID) = 0x1900.
* **First write on silicon (2026-12-14):** `write examples/blink/out/blink.hex` (erase 0x30 + 0x31, program 98 words,
  UCFG 0AD6 0BFB 0FF3 04FF with IDE checksum nibbles) → flash verify OK, UCFG verify OK, `config` reads it back.
  The erase/program sequences decoded from FMD's driver work as written. The Timer0 blink then ran standalone:
  30 periods in 30.14 s vs 30.47 s predicted (16 MHz, 4T, 31 × 65536 cycles per half period): ~1 %, within the
  DS's ±1 % plus stopwatch error.
* **Hardware tests (2026-12-14), `tests/hw/hwtest.py`, all PASS on silicon:** EEPROM read through the programmer
  (mode 0x23 sequence) works; EEPROM write/read + boot counter over 3 power cycles; SLEEP + software WDT
  (WDTPS 1:32768) wakes every ~1.03 s, STATUS /TO = /PD = 0 after the wake (PIC semantics); self-tests
  (78 result bytes: 8/16/32-bit arithmetic, compares, switch table, const tables, generic pointers,
  function pointers, Timer0 ISR) match fmdsim byte for byte.
* **EEPROM retention (2026-12-15):** after a night unpowered, `hwtest.py eecheck` PASS and a full `eeread` shows every
  test's results intact (ee_test 0x00–0x2F, sleep_wdt 0x40–0x42, self-tests 0x80–0xEE, `eeprom_init`'s 0xAA at 0xFF).
* Shared protocol engine: `programmer/firmware/fmdprog/fmdprog_core.h`. Host CLI: `tools/fmdprog.py`.
* **Tested without hardware** by `tests/prog_sim/test_prog.py`: the real host tool + the real engine + a
  pin-level FT60F01X model (`tests/prog_sim/target_sim.c`). It covers entry, flash/UCFG/ID-area reads, full write
  of a blank chip (erase flash + UCFG, program, verify), calibration-area protection, refusal of chip erase, and
  rejection of a late entry key. It has already caught two real bugs (a read sampled one clock late, and
  over-long script lines being truncated); a mutation check confirmed the first.
* `write` works on a **blank chip** (no pre-programmed part needed). It needs `--experimental` until confirmed on silicon.

## Sources and how much to trust each
* **[VEN]** FMD's own code, disassembled (`tools/re_fmdlink/`): `D:\FMDIDE3.1.1.8\Update\DCData\FT60F01X.bin`
  is the FT60F01X programming driver the IDE downloads into its programmer. It's Cortex-M0 Thumb code linked
  against `Update\Ver3in1\AppUpdateFMD3in1.bin` (FMD-Link firmware, STM32F0, loaded at 0x08002800; the driver
  goes at 0x0800C000). This is the vendor's real algorithm; reading it is still our interpretation.
* **[COM]** EEVblog thread "Fremont Micro Devices - microcontroller programming". socram's logic-analyzer
  capture matches [VEN] step for step. Other posts are partly contradicted by [VEN].
* **[DS]** FT60F01x datasheet Rev1.19. **[AN]** FMD MCU Application Note Rev1.1.

## Physical interface
| Signal | FT60F011A-RB SOP-8 pin [DS fig. 1.5] | FMD-Link [VEN] | CH32X033 board | Arduino Nano | ESP32-S3 |
|---|---|---|---|---|---|
| ICSPCLK | 5 (PA0) | PA9 | PA0, pin 14 | D2 | GPIO4 |
| ICSPDAT | 3 (PA1), bidirectional | PA10 | PA1, pin 15 | D3 | GPIO5 |
| VDD (switched by programmer) | 1 | PC3 drives a switch | Q1/Q2 via PA4/PA5 | D4 direct | GPIO6 direct |
| GND | 8 (VSS) | | GND | GND | GND |

Other SOP-8 pins: 2 PA2/INT, 4 PA3/MCLRB, 6 PA5, 7 PA4/CLKO (FMD's writer uses it for Fosc calibration).
SOT23-6 FT60F010A: 1 PA4/CLKO, 2 VSS, 3 PA1/ICSPDAT, 4 PA2, 5 VDD, 6 PA0/ICSPCLK. ICSP Fmax is 6 MHz [DS];
our default bit time is ~100 kHz. The programmer must power-cycle the target fast (10 µs off-pulse, below):
keep target decoupling ≤ 100 nF, no large capacitors (> 100 µF) and no loads on PA0/PA1 [AN]. The UCFG
low-voltage-reset threshold must be below the programmer's supply [AN], which is why the board runs at 5 V.

## Protocol

### Entry [VEN 0x0800CA7C]
```
VDD off (≥100 ms) → VDD on → 20 ms → VDD off → 10 µs → VDD on → 22 µs →
send 0x1CA3 as 16 bits, LSB first → wait 80 ms
```
The key has to arrive within tens of µs of power-up, before the chip's own ~8 ms BOOT. FMD sends it once.
The firmware's `A<off_us>,<gap_us>,<key>` step does glitch + key with interrupts disabled.

### Frames [VEN send_bits 0x08008644, writes 0x0800A7D8/0x08008914, reads 0x080076A4/0x08007824]
* LSB first. DAT changes only while CLK is low; one CLK pulse per bit, so data is stable on both edges.
* **Implicit command**: 5 bits. **Write**: 5-bit op + 8 data bits + 1 clock with DAT low.
* **Read**: 5-bit op; programmer releases DAT; one rising edge (turnaround); then per bit: CLK low, sample,
  CLK high (bit k sampled after k+1 rising edges; 9 rising edges, ending low). FMD takes a 3-sample majority
  vote. Flash words are 14 bits: `read 0D` = bits 13..7, `read 0C` = bits 6..0.

### Commands
| Op | Type | Meaning |
|---|---|---|
| 0x01 | implicit | latch data registers into the write buffer |
| 0x02 | implicit | erase the area selected by the mode |
| 0x04 | implicit | reset the address counter (offset within the area) |
| 0x05 | implicit | increment address |
| 0x06 | implicit | start programming (or the prep step in mode 0x24) |
| 0x07 | implicit | end erase/program |
| 0x08 / 0x09 | write | data latch low / high 7 bits (EEPROM: data / address) |
| 0x0A | write | mode register |
| 0x0C / 0x0D | read | low / high 7 bits of the word at the current address |

### Memory areas and mode bytes [VEN driver init 0x0800DC7E + area table 0x0800DD7C]
Mode byte = (operation << 4) | area; operation 2 = read, 3 = write/erase-enable. The address counter is an
**offset inside the area selected by the mode** at the time of access.

| Area | Words | Read | Write/erase | Notes |
|---|---|---|---|---|
| Main flash | 0x000–0x3FF | 0x20 | 0x30 | program |
| UCFG | 0x2000–0x200F | 0x21 | 0x31 | UCFG0–3 at 0x2000–0x2003 |
| FCFG / IDs | 0x2010–0x201F | 0x25 | 0x35 | factory calibration; FMD's erase list never includes it. **Never erase/write** |
| | 0x2020 / 0x2030 / 0x2040 / 0x2050 | 0x26 / 0x29 / 0x22 / 0x2A | 0x36 / 0x39 / 0x32 / 0x3A | |

FMD's erase list is {0x30, 0x31, 0x32}. Chip erase (mode 0x3F, 0x0800CCCC) exists, but our tools refuse it
because it may hit calibration. Default timings [VEN 0x0800E4D4]: erase 5 × 10 ms, program pulse 2 ms + 5 µs,
EEPROM pulse 3 × that.

### Sequences [VEN]
| Operation | Sequence |
|---|---|
| Prep(x) (0x0800E510) | `mode 0x24; 09 0x1A; 08 x; 06`. x = 0 before program, 8 before erase |
| Read flash (0x0800DFFC) | `mode 0x20; 04; 05 × start; {0D; 0C; 05}*` |
| Read area (0x0800E30C) | `04; mode 0x56; mode(read); 04; 05 × (addr − base); {0D; 0C; 05}*` |
| Erase area (0x0800CD04) | `mode 0x20; prep(8); 04; mode(erase); 02; 50 ms; 07` |
| Write words (0x0800E87C) | `04; mode 0x56; mode 0x20; prep(0); 04; 05 × (addr − base); {mode(write); 09 bits13..7; 08 bits6..0; 01; 06; 2 ms + 5 µs; 07; 05}*` |
| EEPROM write (0x0800E60C) | `mode 0x23; {09 addr; 08 data; mode 0x37; 01; 06; 3 × pulse; 07}*` |
| EEPROM read (0x0800E068) | `mode 0x23; 09 addr; 01; read 0C` |
| SFR/RAM debug | `mode 0x52; 09 addr; read 0D` / `mode 0x51; 09; 08; 06; 01` |

`tools/fmdprog.py write` = erase 0x30 + 0x31 → program flash → program UCFG0–3 → verify both. UCFG comes
from the HEX's config block (FMD IDE HEX) if present, else `--ucfg`, else the IDE defaults for FT60F01X:
D6 FB F3 FF (WDT off, no read protection, PA3 I/O, LVR off).

### Config block in FMD IDE HEX files
User's IDE build `heloo.hex` (FT60F01X): 0x2000 0x0FD6, 0x2001 0x00FB, 0x2002 0x05F3, 0x2003 0x05FF,
0x2004 0x0300, 0x2005 0x0101, 0x2006 0x3F08. The low bytes are UCFG0–3. Bits 11..8 of 0x2000–0x2003 hold the
IDE's "ROM Checksum" (F055), one nibble per word. 0x2004–0x2006 look like ICID/marker words (the forum's MS81x
HEX has the same shape; FCC HEX files in the IDE's testlib have chip-specific 0x0315/0x0317 at 0x2005). The
checksum is computed in `FMDIDE.exe` at 0x009CD450 and is now **solved** (reproduces 6 IDE-built HEX files,
including a one-bit code change): 16-bit sum of the low and high bytes of flash words 0x000–0x3FC (1021 words,
blank = 0x3FFF), plus the low bytes of UCFG0–2; stored most significant nibble first in bits 11..8 of
UCFG0..3. `fmdprog.ide_checksum` / `with_checksum` (and `web/fmdprog.mjs`) compute it; UCFG written from
defaults or `--ucfg` gets the nibbles, a HEX's own config block is written as given. The datasheet defines UCFG as 8-bit, so the nibbles look informational (FMD's
writer displays them); we write them as given.

### Chip ID
FMD's driver reads word 0x2016 in the FCFG area (mode 0x25) and checks its high byte for 0x01 or 0x10
(0x0800E2A4; likely the 1T/4T core check, cf. the app note's "ICID_1T MATCH NG"). The datasheet places DEVID at
0x201F. `fmdprog.py id` reads and prints the whole 0x2010–0x201F area. Which word FMD compares with the HEX's
0x2004/0x2005 is still open, so `write` doesn't gate on the ID yet.

## Still unknown
1. The IDE checksum algorithm (cosmetic, needed only to reproduce FMD's checksum display).
2. Which ID word FMD compares against a HEX, and the exact meaning of mode 0x56 (sent before area access).
3. Behaviour on silicon. Everything here is FMD's code as we read it, tested against our model.

## Suggested bring-up order (blank chips)
1. `ping`: a blank chip reads 0x3FFF. `id`: a factory part should show non-0x3FFF calibration/ID words;
   all 0x3FFF or all 0x0000 here means programming mode wasn't entered.
2. `config`: shows the factory UCFG.
3. `--experimental write examples/blink/out/blink.hex`, then `read`/`config` again and power the chip
   standalone: the LED on PA2 should blink.
4. `compare` then settles whether the flash holds FMD or PIC encoding (docs/FMD-ISA.md, open question).

## CH32X033 board (main design)
Why this chip: native USB full-speed device (no USB-UART bridge), runs from 5 V (2.0–5.5 V; 3.0–5.3 V with USB
[CH32X035/X033 datasheet V1.7]), so the MCU, the target and the ICSP lines share one 5 V rail. No level
shifting is needed, and targets with a high LVR threshold (up to 4.1 V) can still be programmed.

### Schematic (netlist)
| Ref | Part | Connections |
|---|---|---|
| U1 | CH32X033F8P6 (TSSOP20) | 9 VDD → +5V; 7 GND; 5 PC16/UDM → USB D−; 6 PC17/UDP → USB D+; 14 PA0 → R5; 15 PA1 → R6; 19 PA4 → Q1 gate; 20 PA5 → Q2 gate; 1 PA6 → R7/LED; 8 PC18 SWDIO, 18 PC19 SWCLK → J3; 16 PA2, 17 PA3 → J4 (spare/debug UART); 4 PB7 → 10 k to +5V |
| J1 | USB-C receptacle (USB 2.0) | VBUS → F1; GND; D+/D− (both A/B pairs joined) → U1 pins 6/5; CC1, CC2 → 5.1 kΩ (R1, R2) to GND |
| F1 | PTC fuse 500 mA | VBUS → +5V |
| C1, C2 | 10 µF + 100 nF | +5V to GND at U1 pin 9 |
| Q1 | P-MOSFET, SOT-23 (AO3401A / SI2301) | S → +5V, D → TGT_VDD, G → PA4 + R3 10 kΩ to +5V (target off while U1 is in reset) |
| Q2 | N-MOSFET, SOT-23 (2N7002 / AO3400) | D → TGT_VDD via R9 22 Ω, S → GND, G → PA5 + R4 100 kΩ to GND (actively discharges target VDD for the 10 µs entry glitch) |
| C3 | 100 nF, behind solder jumper JP1 | TGT_VDD to GND. Close JP1 only for a bare chip in a clip/socket; open it when the target board has its own 100 nF. Keep the **total** on TGT_VDD ≈ 100 nF: Q2 + R9 (22 Ω) give τ = 2.2 µs, so the 10 µs pulse takes 5 V down to ~0.06 V; with 200 nF it only reaches ~0.5 V |
| R5, R6 | 100 Ω | PA0 → TGT_CLK, PA1 ↔ TGT_DAT |
| R7, D1 | 1 kΩ + LED | PA6 → LED → GND ("target powered") |
| SW1, R8 | push-button + 4.7 kΩ | U1 pin 6 (D+) → R8 → SW1 → +5V. Hold while plugging in to enter WCH's USB bootloader [community-reported] |
| J2 | target header 1×5 | 1 TGT_VDD, 2 GND, 3 TGT_CLK, 4 TGT_DAT, 5 TGT_CLKO (→ PA2 via 1 kΩ, reserved for Fosc calibration) |
| J3 | SWD header 1×4 | VDD, PC18/SWDIO, PC19/SWCLK, GND (WCH-LinkE fallback) |
| J4 | optional 1×3 | PA2, PA3, GND |
| (opt.) | USBLC6-2SC6 | ESD on D+/D− |

Firmware turns Q2 off before turning Q1 on and the other way round, so both are never on at once. For bare
FT60F011A chips, wire an SOP-8 test clip/ZIF to J2 (1 VDD, 8 VSS, 5 CLK, 3 DAT).

### Minimal FT60F011A dev board
| Ref | Part | Connections |
|---|---|---|
| U1 | FT60F011A-RB, SOP-8 | no crystal: internal oscillator (FOSC = INTOSCIO) |
| C1 | 100 nF X7R, 0603/0805 | pin 1 (VDD) to pin 8 (VSS), as close to the pins as possible. No bulk capacitor (it would defeat the power-cycle entry); if one is needed standalone, put it behind a jumper that is open while programming |
| J1 | 1×5 header, same order as programmer J2 | 1 VDD, 2 GND, 3 pin 5 PA0/ICSPCLK, 4 pin 3 PA1/ICSPDAT, 5 pin 7 PA4/CLKO |
| R1 | 10 kΩ | pin 4 (PA3) to VDD. PA3 is input-only and is a plain input with the default UCFG (MCLRE = 0), so it must not float. Optional button to GND = reset once MCLRE = 1 |
| R2, D1 | 1 kΩ + LED | pin 2 (PA2) → R2 → LED → GND: `examples/blink` (≈3 mA at 5 V) |
| J2 | 1×8 or 2×4 header | every pin broken out |

Keep PA0/PA1 free of loads (LEDs, pull resistors, capacitors) [AN]. If the application uses them, add a
jumper so the load is disconnected while programming.

### Firmware build and flashing U1
```sh
python programmer/firmware/ch32x033/build.py     # MounRiver's WCH GCC; fetches WCH SDK + USB CDC stack
```
* USB bootloader: hold SW1 (D+ pulled high) while plugging in, then flash `build/fmdprog.bin` with wchisp
  (github.com/ch32-rs/wchisp) or WCH's WCHISPTool. The entry method is community-reported
  (github.com/Nable80/ch32x035_experiments), not from WCH documentation. Fallback: WCH-LinkE on J3.
* The board enumerates with WCH's CDC example VID/PID (0x1A86) as a serial port. Use
  `tools/fmdprog.py --port COMx`.

### Bring-up checklist
1. Before fitting a target: the COM port appears and `?` replies `fmdprog 0.2`.
2. Scope TGT_VDD during `ping`: 20 ms high, a ~10 µs dip to 0 V, then the key bursts within ~22 µs.
3. Scope CLK/DAT: data changes only while CLK is low; write frames are 14 clocks, reads 5 + 9.
4. Then follow "Suggested bring-up order".

## Browser / VSCodium use
The firmware speaks a line-based text protocol (lines ≤ 299 characters; longer lines get `ERR line too
long`). A web page can drive it over **WebSerial**, and a VSCodium extension through Node `serialport`. The
script strings in `tools/fmdprog.py` port to TypeScript one-to-one. See docs/ROADMAP.md, "Web app and VSCodium".
