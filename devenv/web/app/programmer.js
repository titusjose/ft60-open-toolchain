// The FT60F01X programmer, on the page (WebUSB, WebHID and Web Serial need the page, not the extension's worker).
// It reuses the repository's browser programmer: lib/fmdprog.mjs (sequences, HEX reader, checksum) and
// lib/dap.mjs (CMSIS-DAP probes), copied in by scripts/build.mjs from ../web/.
//
// Kinds of programmer:
//   serial  the fmdprog firmware (ESP32-S3, Arduino Nano, CH32X033) on a serial port (Web Serial)
//   dap     an unmodified CMSIS-DAP probe; wiring "swdio" (DAPLink default), "nreset" or "uart" (WCH-LinkE)
import { Programmer, readIhex, flashWords, ucfgWords, webSerialTransport } from "./lib/fmdprog.mjs";
import { webUsbDevice, webHidDevice, dapTransport, uartFromSerialPort, USB_FILTERS } from "./lib/dap.mjs";

/** A button on the page; resolves when it is clicked (a fresh user gesture for the browser's device dialogs). */
function askClick(text, label) {
  return new Promise((resolve, reject) => {
    const box = document.createElement("div");
    box.className = "fmd-gesture";
    box.innerHTML = `<div><p></p><button class="go"></button> <button class="cancel">Cancel</button></div>`;
    box.querySelector("p").textContent = text;
    box.querySelector(".go").textContent = label;
    document.body.append(box);
    box.querySelector(".go").onclick = () => { box.remove(); resolve(); };
    box.querySelector(".cancel").onclick = () => { box.remove(); reject(new Error("cancelled")); };
  });
}
const gestureError = (e) => e?.name === "SecurityError" || /gesture|activation/i.test(String(e?.message));

const hx = (v, n = 4) => v.toString(16).toUpperCase().padStart(n, "0");
const WIRINGS = { swdio: ["swdio", "nreset"], nreset: ["nreset", "swdio"], uart: ["uart", "swdio"] };
const PROBE_VENDORS = [0x1a86, 0x0d28, 0x2e8a, 0xc251, 0x1fc9, 0x03eb, 0x2a86, 0x6666];

/** What the configuration words mean (docs/FMD-ISA.md, datasheet 2.1.25). */
export function decodeUcfg(u) {
  const [u0, u1, u2] = u;
  // only the ends of the LVRS range are in our notes (0011 = 2.0 V ... 1001 = 4.1 V): show the code itself
  const lvrs = { 3: "2.0 V", 9: "4.1 V" }[u2 & 0xf] ?? `LVRS code ${(u2 & 0xf).toString(2).padStart(4, "0")} (see the datasheet)`;
  return [
    ["Code protection", u0 & 0x40 ? "off (flash readable)" : "ON (flash reads back as 0)"],
    ["PA3 / MCLR", u0 & 0x20 ? "MCLR reset input" : "PA3 is an input pin"],
    ["Power-up timer", u0 & 0x10 ? "off" : "on"],
    ["Watchdog", u0 & 0x08 ? "on (always)" : "off (software can enable it)"],
    ["PA4 clock out", u0 & 0x01 ? "Fosc/4 on PA4" : "PA4 is an I/O pin"],
    ["Port read", u1 & 0x04 ? "reads the pin" : "reads the latch"],
    ["Low-voltage reset", (u1 & 3) === 0 ? `on, ${lvrs}` : "off"],
  ];
}

export class ProgrammerHost {
  /** @type {Programmer | null} */ prog = null;
  transport = null;
  kind = null;
  label = "";
  wiring = null;
  busy = false;
  log = [];
  #listeners = new Set();

  onChange(fn) { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }
  #changed() { for (const fn of this.#listeners) fn(this.state()); }
  #log(s) { this.log.push(`${new Date().toLocaleTimeString()} ${s}`); if (this.log.length > 400) this.log.shift(); }

  state() {
    return {
      connected: !!this.prog, kind: this.kind, label: this.label, wiring: this.wiring, busy: this.busy,
      probe: this.transport?.probe ?? null,
      support: { serial: "serial" in navigator, usb: "usb" in navigator, hid: "hid" in navigator },
    };
  }

  /**
   * Connect. opts: {kind: "serial"|"dap", wiring?: "swdio"|"nreset"|"uart", baud?}. Opens the browser's device
   * chooser, so it must run from a click (the bridge asks for one when needed).
   */
  async connect({ kind = "dap", wiring = "swdio", baud = 115200 } = {}) {
    await this.disconnect();
    if (kind === "serial") {
      if (!("serial" in navigator)) throw new Error("Web Serial is not available: use Chrome or Edge");
      const port = await navigator.serial.requestPort();
      const t = await webSerialTransport(port, { baud });
      try { this.prog = await Programmer.open(t, { settleMs: 2000, log: (s) => this.#log(s) }); }
      catch (e) { await t.close().catch(() => {}); throw e; }
      const info = port.getInfo?.() ?? {};
      this.label = `fmdprog firmware${info.usbVendorId ? ` (USB ${hx(info.usbVendorId)}:${hx(info.usbProductId)})` : ""}`;
      this.transport = t;
    } else {
      const [vdd, dat] = WIRINGS[wiring] ?? WIRINGS.swdio;
      this.#log(`connecting a CMSIS-DAP probe, wiring ${wiring}: choose the probe`);
      const raw = await this.#requestProbe(wiring === "uart");
      this.#log(`probe: ${raw.dev.name}`);
      let uart = null;
      if (vdd === "uart") {
        try {
          const port = await this.#probeSerialPort(raw.usb);
          this.#log(`serial port: ${JSON.stringify(port.getInfo?.() ?? {})}, opening at 1200 baud`);
          uart = await uartFromSerialPort(port);
        } catch (e) {
          this.#log(`serial port: ${e.name ?? ""} ${e.message}`);
          await raw.dev.close().catch(() => {});
          throw e;
        }
      }
      let t;
      try { t = await dapTransport(raw.dev, { vdd, dat, uart }); }
      catch (e) {
        this.#log(`probe set-up: ${e.message}`);
        await raw.dev.close().catch(() => {});
        await uart?.close().catch(() => {});
        throw e;
      }
      this.#log(`probe ready: ${JSON.stringify(t.probe)}`);
      try { this.prog = await Programmer.open(t, { log: (s) => this.#log(s) }); }
      catch (e) { await t.close().catch(() => {}); throw e; }
      this.label = raw.dev.name;
      this.transport = t;
    }
    this.kind = kind;
    this.wiring = kind === "dap" ? wiring : null;
    this.#log(`connected: ${this.label}${this.wiring ? `, wiring ${this.wiring}` : ""}`);
    this.#changed();
    return this.state();
  }

  async #requestProbe(needUsb) {
    if ("usb" in navigator) {
      try {
        const dev = await navigator.usb.requestDevice({ filters: [...USB_FILTERS, ...PROBE_VENDORS.map((vendorId) => ({ vendorId }))] });
        return { dev: await webUsbDevice(dev), usb: dev };
      } catch (e) {
        if (e.name !== "NotFoundError") throw e;
        if (needUsb) throw new Error("no probe chosen");
      }
    }
    if ("hid" in navigator) {
      const [dev] = await navigator.hid.requestDevice({ filters: [] });
      if (dev) return { dev: await webHidDevice(dev), usb: null };
    }
    throw new Error("no probe chosen (WebUSB/WebHID need Chrome or Edge)");
  }

  /** The probe's own serial port (WCH-LinkE: the same USB device), for wiring "uart". */
  async #probeSerialPort(usb) {
    if (!("serial" in navigator)) throw new Error("Web Serial is not available: use Chrome or Edge");
    const match = (p) => { const i = p.getInfo(); return usb && i.usbVendorId === usb.vendorId && i.usbProductId === usb.productId; };
    const known = (await navigator.serial.getPorts()).filter(match);
    if (known.length === 1) return known[0];
    const filters = usb ? [{ usbVendorId: usb.vendorId, usbProductId: usb.productId }] : [];
    const ask = async (f) => {
      try {
        return await navigator.serial.requestPort({ filters: f });
      } catch (e) {
        // Picking the probe took longer than the browser's click window, so it refuses a second dialog: ask for
        // a new click for this one only (the probe stays open)
        if (!gestureError(e)) throw e;
        this.#log("the browser needs a new click for the serial port dialog");
        await askClick("The WCH-LinkE also needs its serial port (its TX pin powers the chip). Click to choose it: the port of the same WCH-Link device (on Windows a COM port).", "Choose the WCH-LinkE's serial port");
        return navigator.serial.requestPort({ filters: f });
      }
    };
    try {
      return await ask(filters);
    } catch (e) {
      if (e.name !== "NotFoundError" || !filters.length) throw e;
      // Nothing chosen: the list was empty (on Windows the browser may not see the port's USB IDs) or the dialog
      // was closed. Offer every serial port.
      this.#log("no port matched the probe's USB IDs (or none was chosen): offering every serial port");
      await askClick("No serial port was chosen. The browser may not have matched the WCH-LinkE's port to the probe: choose it from all serial ports (the WCH-Link's COM port, the one the Python tools use).", "Show all serial ports");
      return navigator.serial.requestPort({ filters: [] });
    }
  }

  async disconnect() {
    const t = this.transport;
    this.prog = null; this.transport = null; this.kind = null; this.label = ""; this.wiring = null;
    if (t) { await t.close().catch((e) => this.#log(`close: ${e.message}`)); this.#log("disconnected"); }
    this.#changed();
  }

  async #with(fn) {
    if (!this.prog) throw new Error("No programmer connected: connect one first (FT60: Connect Programmer)");
    if (this.busy) throw new Error("The programmer is busy");
    this.busy = true; this.#changed();
    try { return await fn(this.prog); }
    catch (e) { this.#log(`error: ${e.message}`); throw e; }
    finally {
      this.busy = false; this.#changed();
      await this.prog?.leave().catch(() => {});
    }
  }

  /** Everything the chip tells about itself (read-only). */
  readChip() {
    return this.#with(async (p) => {
      const t0 = performance.now();
      await p.enter();
      const id = await p.readArea(0x2010, 16);
      const known = [0x01, 0x10].includes(id[6] >> 8);
      const ucfg = await p.readConfig(4);
      const head = await p.readWords(16);
      const sense = this.transport?.senseVdd ? await this.transport.senseVdd() : null;
      return {
        answered: known,
        idArea: id.map((w) => hx(w)),
        devId: hx(id[15]),
        coreWord: hx(id[6]),
        ucfg: ucfg.map((w) => hx(w)),
        ucfgDecoded: decodeUcfg(ucfg.map((w) => w & 0xff)),
        checksum: hx(ucfg.reduce((a, w, i) => a | (((w >> 8) & 0xf) << (12 - 4 * i)), 0)),
        blank: head.every((w) => w === 0x3fff),
        firstWords: head.map((w) => hx(w)),
        vddSense: sense,
        ms: Math.round(performance.now() - t0),
        programmer: this.state(),
      };
    });
  }

  readEeprom(start = 0, n = 256) {
    return this.#with(async (p) => { await p.enter(); return p.readEeprom(start, n); });
  }

  /** The whole flash (1K words) as an Intel HEX text, FMD encoding. */
  readFlash(n = 0x400) {
    return this.#with(async (p) => { await p.enter(); return toIhex(await p.readWords(n)); });
  }

  /** Erase, write and verify a HEX file (text). progress(message) is called along the way. */
  writeHex(text, progress = () => {}) {
    return this.#with(async (p) => {
      const w = readIhex(text);
      const flash = flashWords(w), ucfg = ucfgWords(w);
      if (!flash.size) throw new Error("the HEX file has no code");
      const t0 = performance.now();
      progress(`writing ${flash.size} words, UCFG ${ucfg.map((x) => hx(x)).join(" ")}`);
      const rep = await p.write(flash, ucfg, { progress });
      return { ...rep, ms: Math.round(performance.now() - t0) };
    });
  }

  /** TX power cycle and VDD sense (WCH-LinkE wiring), else a plain entry + ID check. */
  check() {
    return this.#with(async (p) => {
      const out = {};
      if (this.transport?.senseVdd && this.wiring === "uart") {
        out.vddBefore = await this.transport.senseVdd();
        out.cycleMs = Math.round(await this.transport.powerCycle());
      }
      await p.enter();
      const id = await p.readArea(0x2010, 16);
      out.idArea = id.map((w) => hx(w));
      out.ok = [0x01, 0x10].includes(id[6] >> 8);
      return out;
    });
  }
}

function toIhex(words) {
  const lines = [];
  for (let a = 0; a < words.length; a += 8) {
    const chunk = words.slice(a, a + 8);
    const bytes = [chunk.length * 2, ((a * 2) >> 8) & 0xff, (a * 2) & 0xff, 0];
    for (const w of chunk) bytes.push(w & 0xff, w >> 8);
    const sum = (-bytes.reduce((s, b) => s + b, 0)) & 0xff;
    lines.push(":" + [...bytes, sum].map((b) => hx(b, 2)).join(""));
  }
  lines.push(":00000001FF");
  return lines.join("\n") + "\n";
}
