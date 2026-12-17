# Open FT60F01X Development Environment

A complete development environment for FMD's **FT60F01X** 8-bit microcontrollers (FT60F010A, FT60F011A,
FT60F012A, FT60F013A; the main target is the SOP-8 **FT60F011A-RB**), in a browser tab:

- **Editor:** VSCodium's web client (the open-source build of VS Code).
- **Compiler:** the open FT60F01X toolchain, *ft60cc*: SDCC's pic14 back-end, whole-program optimisation
  passes, gputils and a re-encoder for FMD's instruction encoding. It runs on real Linux compiled to
  WebAssembly ([unkernel](https://unkernel.dev)), inside the page.
- **Programmer:** an unmodified **WCH-LinkE** or **DAPLink** (CMSIS-DAP over WebUSB/WebHID), or the open
  *fmdprog* firmware on an ESP32-S3, Arduino Nano or CH32X033 board (Web Serial).
- **Storage:** projects live in the browser (IndexedDB) or in a folder on your computer. Nothing is uploaded.

It needs **Chrome or Edge 137 or newer** on a desktop computer: unkernel needs JSPI, and only Chromium browsers have
WebUSB, WebHID and Web Serial.

## Quick start

1. The starter project is open: `src/main.c` blinks an LED on PA2 once a second.
2. **Build** with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> (or the **Build** button in the status bar).
   The first build after opening the page waits for Linux to boot (a few seconds).
3. **Wire a programmer** to the chip: **FT60: Programmer Connections** draws the wiring for each one.
4. **Connect it**: click **No programmer** in the status bar and choose your programmer. The browser then asks
   which USB device (and for the WCH-LinkE, which serial port) to use.
5. **Flash** with <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>U</kbd>, or <kbd>F5</kbd> to build and flash. The program is
   written, read back and verified, then the chip runs it.

The **Welcome** page (FT60 sidebar → Welcome) walks through the same steps.

![The Welcome page](images/welcome.png)

## Menus

The menu (☰, top left) is arranged for this environment:

| Menu | What is in it |
|---|---|
| **File** | New Project Wizard, New Project, Switch Project, Open Local Folder as Project; new, save and close files; Upload Files, Export Workspace |
| **Edit**, **View** | the usual editor commands; View also opens the FT60 sidebar |
| **Build** | Build, Build and Flash, Clean, Disassemble, Run in Simulator, Download Firmware |
| **Program** | Connect and Disconnect Programmer, Flash, Build and Flash, the Programmer page, Read Chip, Check Wiring, Read EEPROM, Read Flash to File, Programmer Connections |
| **Terminal** | New Terminal, Split Terminal |
| **Help** | Welcome, Documentation, Programmer Connections, Show All Commands, Keyboard Shortcuts Reference, Changelog, View License, About |

VS Code's menus for other folders and workspaces, debugging and tasks are left out: they have no use here.

## The chip

FT60F011A-RB pinout (SOP-8, pin 1 next to the dot):

| Pin | Name | Notes |
|---|---|---|
| 1 | VDD | 2.0–5.5 V. Put 100 nF from pin 1 to pin 8, close to the chip |
| 2 | PA2 / INT | free I/O; the examples' LED pin |
| 3 | PA1 / ICSPDAT | programming data line; usable as I/O |
| 4 | PA3 / MCLR | **input only**, no internal pull-up: don't leave it floating |
| 5 | PA0 / ICSPCLK | programming clock line; usable as I/O |
| 6 | PA5 | free I/O |
| 7 | PA4 / CLKO | free I/O (clock output only if configured) |
| 8 | VSS | ground |

Memory: 1K words of program flash, 64 bytes of RAM (0x40–0x7F, visible from both banks), 256 bytes of data
EEPROM, an 8-level hardware call stack. The internal oscillator runs at 16 MHz; one instruction takes 4 clocks,
so code runs at 4 million instructions per second at most.

## Projects

- **FT60: New Project Wizard** asks what the chip should do (blink, button, breathing LED, chaser, EEPROM counter,
  low-power blink), lets you click the pins on a drawing of the chip, checks the choice (input-only PA3,
  programming lines, pull-ups) and writes a `src/main.c` that sets them up, with the wiring in a comment.
- **FT60: New Project** starts from the starter project or from one of the examples.
- A project lives **in this browser** (as many as you like; **FT60: Switch Project** or click its name in the
  status bar) or **in a folder on this computer** (**FT60: Open Local Folder as Project**), where git, another
  editor or a coding agent can use it too.

![The wizard: choose a signal, then click a pin](images/wizard-pins.png)

A project is `src/*.c` and `src/*.h`, a `Makefile` and `.vscode/settings.json`. `make` builds
`build/app.hex`; `make dis` disassembles it; `make sim` runs it on the simulator; `make clean` removes `build/`.

## Writing code

`#include <ft60f01x.h>` defines every register and bit with its datasheet name: `PORTA`, `TRISA`, `PA2`,
`T0IF`, `GIE`, `OSCCON`, `WDTCON`… Write bits directly (`PA2 = 1;`, `GIE = 0;`). Other things to know:

- **Interrupts:** one interrupt function, `void isr(void) __interrupt(0) { ... }`. Check and clear the flag of
  each source (`if (T0IF) { T0IF = 0; ... }`).
- **Instructions:** `NOP()`, `CLRWDT()` and `SLEEP()` are macros of the header.
- **EEPROM:** `#include <eeprom.h>`: `eeprom_init()` once (FMD requires it; it uses address 0xFF), then
  `eeprom_read(addr)` and `eeprom_write(addr, value)`. Wait ~100 ms after power-up before the first access.
- **Types:** `int` is 16 bits, `long` 32. 8-bit types (`uint8_t`) give the smallest and fastest code.
- **Constants** in `const` arrays live in program memory (as RETLW tables).
- **Not supported:** calls through function pointers *with arguments* (SDCC's pic14 back-end loses them; the build
  stops with an error that says so; pointers to functions without arguments work), and `float` (not tested, and
  large for 1K words).



The code size is printed after each build (`build/app.hex: 73 code words (7.1% of ROM)`). The link map is in
`build/build/app.pic14.map`.

## Building

**FT60: Build** runs `make` in the Linux machine. Compiler errors and warnings go to the *Problems* panel and are
underlined in the code. The toolchain:

![A syntax error: the missing semicolon on line 13 is reported at the next token, line 14](images/build-error.png)

1. **SDCC** (pic14 back-end, 4.6) compiles each C file to assembly, for a device description of the FT60F01X.
2. **Optimisation passes** over the whole program: removal of dead instructions and of bank switches the chip
   doesn't need, sharing of RAM between functions that never run at the same time, constant-table and switch
   rewrites, smaller start-up code.
3. **gputils** assembles and links.
4. **fmdconv** turns the PIC14 instruction words into FMD's encoding (the FT60F01X runs PIC14 semantics with its own
   opcode numbers).

On the project's test suite the result needs about 93% of the code size and 75% of the RAM of FMD's own compiler,
at the same speed.

**FT60: Disassemble** shows the program as FMD instructions with their Microchip names.
**FT60: Run in Simulator** runs it on the instruction-set simulator (core, Timer0, interrupts, EEPROM; not the other
peripherals).

## Programmers

| Programmer | Choose in Connect Programmer | Status |
|---|---|---|
| WCH-LinkE / WCH-LinkE-Mini (stock firmware, DAP mode) | WCH-LinkE | tested on silicon |
| DAPLink (e.g. LCSC/LCKFB) | DAPLink | tested on silicon |
| CMSIS-DAP probe with a push-pull nRST | CMSIS-DAP with push-pull nRST | simulation only |
| ESP32-S3 with the fmdprog sketch | fmdprog firmware | tested on silicon |
| Arduino Nano with the fmdprog sketch | fmdprog firmware | supported |
| CH32X033 programmer board | fmdprog firmware | board not built yet |

**FT60: Programmer Connections** draws each one's wiring, with the resistors, and lists the steps. In short:

![WCH-LinkE wiring](images/connections-wch-linke.png)

![DAPLink wiring](images/connections-daplink.png)

- **WCH-LinkE:** TX → pin 1 (powers the chip), RST → 10 kΩ → pin 1 (senses VDD), SWDIO → 220 Ω → pin 3,
  SWCLK → pin 5, GND → pin 8. Switch the probe to DAP mode once (hold ModeS while plugging it in). The browser asks
  for the probe and then for its serial port.
- **DAPLink:** DIO → pin 1, CLK → pin 5, RST → 220 Ω → pin 3, 10 kΩ from pin 3 to pin 1, GND → pin 8. Plug the
  DAPLink in with RST disconnected, then connect RST (otherwise it starts its bootloader).
- **fmdprog firmware:** CLK, DAT and VDD pins of the board to pins 5, 3 and 1, GND to pin 8.

Only one program can use a programmer: close Keil, MounRiver, WCH-LinkUtility, OpenOCD, pyOCD, the Arduino serial
monitor and other tabs of this page first.

## The Programmer page

**FT60: Programmer** shows everything the chip tells about itself, and writes it:

![The Programmer page](images/programmer.png)

- **Read chip** enters programming mode and reads, without writing anything:
  - the **device ID** (word 0x201F) and the **core word** (0x2016; FMD's own programmer accepts it when its high
    byte is 01 or 10),
  - the **configuration words** UCFG0–3, decoded: code protection, PA3 as reset or input, power-up timer, watchdog,
    clock output on PA4, port read mode, low-voltage reset,
  - the **ID / calibration area** 0x2010–0x201F (factory calibration: the programmer never erases or writes it),
  - whether the flash is **blank**, and the IDE checksum kept in the configuration words.
- **Check wiring** powers the chip, enters programming mode and checks the ID; for the WCH-LinkE it also measures
  the power cycle through TX.
- **Build and write** erases the flash and configuration words, writes `build/app.hex` and reads everything back.
- **Read EEPROM** shows all 256 bytes; **Read flash** saves the chip's program to `build/readback.hex`.

The **Chip** view in the FT60 sidebar shows the last reading.

The configuration words come from the HEX file when it has them; otherwise the defaults of FMD's IDE are used
(watchdog off, no code protection, PA3 as input, low-voltage reset off), with the IDE checksum filled in.

## Terminal

Every terminal is a **bash** login shell in the same Linux machine: `make`, `ft60cc`, `python3`, the tools in
`/opt/ft60cc/tools` (`fmddis.py`, `fmdsim.py`, `fmdconv.py`) and the SDK in `/opt/ft60cc/sdk/ft60f01x`. The project is
at `/workspace`. Linux has no network.

## Files in and out

- **FT60: Download Firmware** saves `build/app.hex`, for any FT60F01X programmer (it is in FMD's encoding).
- Right-click a file in the explorer: **FT60: Download File**; a folder: **FT60: Upload Files**.
- **FT60: Export Workspace** saves the whole project as a `.tar.gz`.

## Troubleshooting

| Symptom | What to check |
|---|---|
| The chip does not answer (ID all 3FFF or 0000) | The wiring (**Programmer Connections**), the 100 nF capacitor, pin 1 orientation. WCH-LinkE: is it in DAP mode (blue LED)? Is RST on pin 1 through 10 kΩ? |
| DAPLink shows up as a drive called MAINTENANCE | It started its bootloader because RST was held low at power-up: unplug it, disconnect RST, plug it in, reconnect RST. |
| The browser's device list is empty | Chrome or Edge on a desktop; close other programs that hold the probe; for the WCH-LinkE, DAP mode. |
| Verify fails | Supply: the probe must be able to power the chip (a few mA); nothing heavy on PA0/PA1 during programming. |
| An LED on PA0 or PA1 flickers while programming | Normal: those are the programming lines. |
| The build says a function pointer has parameters | SDCC's pic14 back-end can't pass arguments through function pointers: pass them in global variables. |
| Linux does not start | The browser needs JSPI (Chrome/Edge 137+). On a slow connection the first start downloads ~25 MB. |

## Privacy and licenses

Everything runs in your browser: the compiler, your files and the programmer. Nothing is sent anywhere. The site
itself is static files.

The environment is open source under the MIT License: <https://github.com/titusjose/ft60-open-toolchain>. It is built
with VSCodium (MIT), unkernel (MIT and GPL-2.0), SDCC and gputils (GPL; their source is at sdcc.sourceforge.net and
gputils.sourceforge.net), Python and Alpine Linux. It is not affiliated with FMD (Fremont Micro Devices) or WCH;
product names are trademarks of their owners. No FMD software or files are included: the chip's encoding and
programming protocol were worked out for interoperability, and the repository's `docs/PROVENANCE.md` explains how.
