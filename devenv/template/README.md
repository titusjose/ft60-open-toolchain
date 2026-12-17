# FT60F01X project

| File | What |
|---|---|
| `src/main.c` | the program (C, SDCC dialect) |
| `Makefile` | `make` builds `build/app.hex`; `make dis` disassembles it, `make sim` simulates it |
| `.vscode/settings.json` | this project's settings (programmer, wiring) |

- **Build:** `Ctrl+Shift+B`, the **Build** button in the status bar, or `make` in the terminal.
- **Flash:** connect a programmer (**FT60: Connect Programmer**), then `Ctrl+Alt+U`. `F5` builds and flashes.
- **Wiring:** **FT60: Programmer Connections** shows how to wire each supported programmer.
- **Chip header:** `#include <ft60f01x.h>` gives every register and bit by its datasheet name (`PORTA`, `TRISA`,
  `PA2`, `T0IF`...). `#include <eeprom.h>` gives `eeprom_init/read/write`.

The FT60F011A-RB (SOP-8): 1 VDD, 2 PA2, 3 PA1/ICSPDAT, 4 PA3 (input only), 5 PA0/ICSPCLK, 6 PA5, 7 PA4, 8 GND.
