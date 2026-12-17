// What the webviews draw: the FT60F011A-RB package and every supported programmer's wiring.
// Source of truth for the wiring: docs/PROGRAMMER.md of the ft60-open-toolchain repository.

/** The repository: paths like programmer/firmware/fmdprog/fmdprog.ino in the texts below become links to it. */
export const REPO = "https://github.com/titusjose/ft60-open-toolchain";
export const repoUrl = (path) => `${REPO}/${/\.[a-z0-9]+$/i.test(path) ? "blob" : "tree"}/main/${path}`;

/** FT60F011A-RB, SOP-8. side: L (pins 1-4, top to bottom) or R (pins 8-5, top to bottom). */
export const SOP8 = [
  { pin: 1, name: "VDD", side: "L", kind: "power" },
  { pin: 2, name: "PA2", alt: "INT", side: "L", kind: "io" },
  { pin: 3, name: "PA1", alt: "ICSPDAT", side: "L", kind: "io", prog: true },
  { pin: 4, name: "PA3", alt: "MCLR", side: "L", kind: "input" },
  { pin: 8, name: "VSS", side: "R", kind: "ground" },
  { pin: 7, name: "PA4", alt: "CLKO", side: "R", kind: "io" },
  { pin: 6, name: "PA5", side: "R", kind: "io" },
  { pin: 5, name: "PA0", alt: "ICSPCLK", side: "R", kind: "io", prog: true },
];

/** What each port pin can do in a project (the wizard offers these). */
export const PIN_USE = {
  PA2: { bit: 2, out: true, pullup: true, note: "free I/O; the examples' LED pin" },
  PA4: { bit: 4, out: true, pullup: true, note: "free I/O (clock output only if UCFG0 FOSC0 = 1)" },
  PA5: { bit: 5, out: true, pullup: true, note: "free I/O" },
  PA0: { bit: 0, out: true, pullup: true, note: "ICSPCLK: the programmer's clock line. Usable, but an LED here flickers while programming, and a load can make programming fail" },
  PA1: { bit: 1, out: true, pullup: true, note: "ICSPDAT: the programmer's data line. Usable, but a load here (LED, button) can make programming fail" },
  PA3: { bit: 3, out: false, pullup: false, note: "input only, no internal pull-up: a button here needs a 10 k pull-up resistor to VDD" },
};

const R = (v) => ({ part: "resistor", value: v });
/**
 * Programmers. `pins`: the programmer's header in order (labels). `wires`: from a programmer pin to a chip pin,
 * optionally through a part. `extra`: parts between chip pins. `setting`: what to choose in the IDE.
 */
export const PROGRAMMERS = [
  {
    id: "wch-linke",
    name: "WCH-LinkE / WCH-LinkE-Mini",
    status: "Tested on silicon (2026-12-17): every hardware test passes.",
    setting: { kind: "dap", wiring: "uart", label: "CMSIS-DAP probe, wiring \"WCH-LinkE (TX power)\"" },
    pins: ["3V3", "SWDIO", "SWCLK", "RST", "TX", "RX", "GND", "5V"],
    pinsNote: "Pin names as printed on the probe; their order on your board may differ.",
    wires: [
      { from: "TX", to: 1, color: "#e53e3e", why: "powers the chip: TX idles high; a 0x00 byte at 1200 baud is the power cycle" },
      { from: "RST", to: 1, via: R("10 kΩ"), color: "#dd6b20", why: "senses VDD (never driven)" },
      { from: "SWDIO", to: 3, via: R("220 Ω"), color: "#3182ce", why: "ICSPDAT, data" },
      { from: "SWCLK", to: 5, color: "#38a169", why: "ICSPCLK, clock" },
      { from: "GND", to: 8, color: "#1a202c", why: "ground" },
    ],
    extra: [{ part: "capacitor", value: "100 nF", from: 1, to: 8, why: "decoupling, close to the chip" }],
    steps: [
      "Switch the probe to DAP mode once: hold ModeS while plugging it in (or WCH-LinkUtility → Active WCH-Link mode → DAP). The blue LED stays on when it is idle in DAP mode.",
      "Wire it as shown. With only female-female jumpers, put the chip on a breadboard (or an SOP-8 adapter) and make the 10 kΩ and 220 Ω joints there.",
      "Connect: FT60: Connect Programmer → WCH-LinkE. The browser asks twice: for the probe (USB) and for its serial port (the TX pin).",
    ],
    notes: [
      "The chip is powered whenever the probe is plugged in (TX idles high).",
      "Close MounRiver, WCH-LinkUtility, OpenOCD or pyOCD first: they hold the probe.",
    ],
  },
  {
    id: "daplink",
    name: "DAPLink (CMSIS-DAP, e.g. LCSC/LCKFB)",
    status: "Tested on silicon (2026-12-17): every hardware test passes.",
    setting: { kind: "dap", wiring: "swdio", label: "CMSIS-DAP probe, wiring \"DAPLink default\"" },
    pins: ["RST", "5V", "DIO", "CLK", "SWO", "RXD", "TXD", "GND", "GND", "3V3"],
    pinsNote: "The LCKFB board's header order. Other DAPLinks name them SWDIO, SWCLK, nRST.",
    wires: [
      { from: "DIO", to: 1, color: "#e53e3e", why: "powers the chip (a few mA)" },
      { from: "RST", to: 3, via: R("220 Ω"), color: "#3182ce", why: "ICSPDAT, data (open-drain nRST, read back)" },
      { from: "CLK", to: 5, color: "#38a169", why: "ICSPCLK, clock" },
      { from: "GND", to: 8, color: "#1a202c", why: "ground" },
    ],
    extra: [
      { part: "resistor", value: "10 kΩ", from: 3, to: 1, why: "data pull-up, to the chip's own VDD (not the probe's 3V3)" },
      { part: "capacitor", value: "100 nF", from: 1, to: 8, why: "decoupling, close to the chip" },
    ],
    steps: [
      "Plug the DAPLink into USB with its RST wire disconnected, then connect RST. (This wiring holds RST low; at power-up that starts the DAPLink's bootloader, a MAINTENANCE drive, instead of the probe.)",
      "Connect: FT60: Connect Programmer → DAPLink.",
    ],
    notes: [
      "3V3 and 5V stay unconnected.",
      "While a program runs, PA1 is often driven low by it; that is normal outside programming mode.",
    ],
  },
  {
    id: "dap-pushpull",
    name: "CMSIS-DAP probe with a push-pull nRST",
    status: "Supported by the software and tested in simulation only.",
    setting: { kind: "dap", wiring: "nreset", label: "CMSIS-DAP probe, wiring \"push-pull nRST\"" },
    pins: ["nRST", "SWDIO", "SWCLK", "GND"],
    wires: [
      { from: "nRST", to: 1, color: "#e53e3e", why: "powers the chip" },
      { from: "SWDIO", to: 3, via: R("220 Ω"), color: "#3182ce", why: "ICSPDAT, data" },
      { from: "SWCLK", to: 5, color: "#38a169", why: "ICSPCLK, clock" },
      { from: "GND", to: 8, color: "#1a202c", why: "ground" },
    ],
    extra: [{ part: "capacitor", value: "100 nF", from: 1, to: 8, why: "decoupling" }],
    steps: ["Only for probes whose nRST pin drives high and low (not open-drain). If unsure, use the DAPLink wiring."],
    notes: [],
  },
  {
    id: "esp32s3",
    name: "ESP32-S3 with the fmdprog sketch",
    status: "Tested on silicon (2026-12-14): every hardware test passes.",
    setting: { kind: "serial", label: "fmdprog firmware (serial port)" },
    pins: ["GPIO4", "GPIO5", "GPIO6", "GND", "3V3"],
    wires: [
      { from: "GPIO6", to: 1, color: "#e53e3e", why: "powers the chip (3.3 V)" },
      { from: "GPIO5", to: 3, color: "#3182ce", why: "ICSPDAT, data" },
      { from: "GPIO4", to: 5, color: "#38a169", why: "ICSPCLK, clock" },
      { from: "GND", to: 8, color: "#1a202c", why: "ground" },
    ],
    extra: [{ part: "capacitor", value: "100 nF", from: 1, to: 8, why: "decoupling" }],
    steps: [
      "Flash programmer/firmware/fmdprog/fmdprog.ino to the ESP32-S3 with the Arduino IDE (download the whole programmer/firmware/fmdprog folder: the sketch needs fmdprog_core.h next to it).",
      "Connect: FT60: Connect Programmer → fmdprog firmware, and pick its serial port.",
    ],
    notes: ["3.3 V: the chip's low-voltage reset (UCFG) must be set below 3.3 V."],
  },
  {
    id: "nano",
    name: "Arduino Nano with the fmdprog sketch",
    status: "Supported (same engine as the ESP32-S3); 5 V.",
    setting: { kind: "serial", label: "fmdprog firmware (serial port)" },
    pins: ["D2", "D3", "D4", "GND", "5V"],
    wires: [
      { from: "D4", to: 1, color: "#e53e3e", why: "powers the chip (5 V)" },
      { from: "D3", to: 3, color: "#3182ce", why: "ICSPDAT, data" },
      { from: "D2", to: 5, color: "#38a169", why: "ICSPCLK, clock" },
      { from: "GND", to: 8, color: "#1a202c", why: "ground" },
    ],
    extra: [{ part: "capacitor", value: "100 nF", from: 1, to: 8, why: "decoupling" }],
    steps: [
      "Flash programmer/firmware/fmdprog/fmdprog.ino to the Nano with the Arduino IDE (download the whole programmer/firmware/fmdprog folder: the sketch needs fmdprog_core.h next to it).",
      "Connect: FT60: Connect Programmer → fmdprog firmware. The Nano resets when the port opens; the IDE waits 2 s for it.",
    ],
    notes: [],
  },
  {
    id: "ch32x033",
    name: "CH32X033 programmer board",
    status: "Design: the firmware builds, the board has not been made yet.",
    setting: { kind: "serial", label: "fmdprog firmware (serial port)" },
    pins: ["1 TGT_VDD", "2 GND", "3 TGT_CLK", "4 TGT_DAT", "5 TGT_CLKO"],
    pinsNote: "Header J2 of the board in docs/PROGRAMMER.md.",
    wires: [
      { from: "1 TGT_VDD", to: 1, color: "#e53e3e", why: "switched 5 V (P-MOSFET), fast discharge for the entry glitch" },
      { from: "4 TGT_DAT", to: 3, color: "#3182ce", why: "ICSPDAT, data (100 Ω on the board)" },
      { from: "3 TGT_CLK", to: 5, color: "#38a169", why: "ICSPCLK, clock (100 Ω on the board)" },
      { from: "2 GND", to: 8, color: "#1a202c", why: "ground" },
    ],
    extra: [],
    steps: [
      "Build and flash the firmware in programmer/firmware/ch32x033 (its build.py; the board design is in docs/PROGRAMMER.md).",
      "Connect: FT60: Connect Programmer → fmdprog firmware (a USB CDC serial port).",
    ],
    notes: ["TGT_CLKO is reserved for oscillator calibration and stays unconnected."],
  },
];
