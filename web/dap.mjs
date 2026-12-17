// CMSIS-DAP probes (DAPLink, WCH-LinkE in DAP mode) as the FMD programmer, in the browser: WebUSB for
// CMSIS-DAP v2 (bulk; WCH-LinkE, most DAPLinks), WebHID for v1. Port of tools/dapprog.py: same commands,
// same waveform, same wiring options (see that file and docs/PROGRAMMER.md). The transport it returns runs
// fmdprog engine scripts, so web/fmdprog.mjs's Programmer uses it like the WebSerial transport.
//
// Default wiring (open-drain nRESET):  SWCLK -> pin 5, SWDIO -> pin 1 (powers the chip), nRESET -> 220 R -> pin 3,
// 10 k pin 3 -> pin 1, GND -> pin 8.   Alternative ({vdd: "nreset", dat: "swdio"}): push-pull nRESET only.
// WCH-LinkE on its stock firmware ({vdd: "uart", dat: "swdio", uart}): TX -> pin 1 (TX idles high and powers the
// chip; a 0x00 byte at 1200 baud is the power cycle), RST -> 10 k -> pin 1 (only senses VDD), SWDIO -> 220 R ->
// pin 3, SWCLK -> pin 5, GND -> pin 8. `uart` is an open serial port: { write(Uint8Array), close() }.

export const VERSION = "fmdprog-dap 0.1";
const ID_INFO = 0x00, ID_CONNECT = 0x02, ID_DISCONNECT = 0x03, ID_DELAY = 0x09;
const ID_SWJ_PINS = 0x10, ID_SWJ_CLOCK = 0x11, ID_SWJ_SEQUENCE = 0x12, ID_SWD_SEQUENCE = 0x1d, ID_EXECUTE = 0x7f;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hexb = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join(" ");
function spin(us) { const end = performance.now() + us / 1000; while (performance.now() < end) {} }
const PIN = { swclk: 0x01, swdio: 0x02, tdi: 0x04, ntrst: 0x20, nreset: 0x80 };

// ---- raw devices: { kind, size, name, write(Uint8Array), read(): Promise<Uint8Array>, close() }
export const USB_FILTERS = [{ classCode: 0xff }];   // vendor-class interface: CMSIS-DAP v2

export async function webUsbDevice(dev) {
  await dev.open();
  if (dev.configuration === null) await dev.selectConfiguration(1);
  // A vendor-class interface with bulk IN and OUT. Prefer one named CMSIS-DAP; but Chrome on Windows often reports
  // no interface names (the WCH-LinkE's is "WCH CMSIS-DAP", its product just "WCH-Link"), so take the first
  // vendor-class bulk interface otherwise. The DAP_Info exchange in Dap.init() confirms it speaks CMSIS-DAP.
  const bulk = (i) => { const a = i.alternates[0]; const e = a.endpoints.filter((x) => x.type === "bulk");
    return a.interfaceClass === 0xff && e.some((x) => x.direction === "in") && e.some((x) => x.direction === "out"); };
  const cands = dev.configuration.interfaces.filter(bulk);
  const intf = cands.find((i) => /CMSIS-DAP/i.test(i.alternates[0].interfaceName ?? "")) ?? cands[0] ?? null;
  if (!intf) { await dev.close(); throw new Error(`${dev.productName}: no CMSIS-DAP v2 (vendor-class bulk) interface. WCH-LinkE: switch it to DAP mode (WinUSB)`); }
  await dev.claimInterface(intf.interfaceNumber);
  const eps = intf.alternates[0].endpoints.filter((e) => e.type === "bulk");
  const out = eps.find((e) => e.direction === "out"), inp = eps.find((e) => e.direction === "in");
  return {
    kind: "usb", size: out.packetSize, name: `${dev.productName} (CMSIS-DAP v2)`,
    async write(d) { await dev.transferOut(out.endpointNumber, d); },
    async read() {
      const r = await dev.transferIn(inp.endpointNumber, Math.max(1024, inp.packetSize));
      return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    },
    async close() { try { await dev.releaseInterface(intf.interfaceNumber); } catch {} await dev.close(); },
  };
}

export async function webHidDevice(dev, { timeoutMs = 3000 } = {}) {
  if (!dev.opened) await dev.open();
  const queue = [], waiters = [];
  const onReport = (e) => {
    const d = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength);
    if (waiters.length) waiters.shift()(d); else queue.push(d);
  };
  dev.addEventListener("inputreport", onReport);
  return {
    kind: "hid", size: 64, name: `${dev.productName} (CMSIS-DAP v1 HID)`,
    async write(d) { const b = new Uint8Array(64); b.set(d); await dev.sendReport(0, b); },
    read() {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error("probe did not answer (HID)")), timeoutMs);
        waiters.push((d) => { clearTimeout(t); res(d); });
      });
    },
    async close() { dev.removeEventListener("inputreport", onReport); await dev.close(); },
  };
}

// ---- CMSIS-DAP layer
class Dap {
  constructor(dev) { this.dev = dev; this.size = dev.size; this.count = 1; }
  async init() {
    // Resynchronise: a reply left in the probe by an earlier session (a page reloaded or a connection given up
    // between a command and its reply) would put every answer one command behind. Ask for the packet size
    // (DAP_Info 0xFF: "00 02 <size LE>") and skip older replies until that answer comes.
    await this.dev.write(Uint8Array.of(ID_INFO, 0xff));
    let sz = 0;
    for (let skipped = 0; ; skipped++) {
      const r = await this.dev.read();
      if (r[0] === ID_INFO && r[1] === 2) { sz = r[2] | (r[3] << 8); break; }
      if (skipped >= 16) throw new Error("the probe's replies do not match its commands: unplug the probe and plug it in again");
    }
    if (sz) this.size = this.dev.kind === "usb" ? Math.min(sz, 1024) : sz;
    this.count = Math.max(1, Math.min((await this.infoInt(0xfe)) || 1, 4));
    // Without DAP_ExecuteCommands (e.g. WCH-LinkE firmware) every command is its own USB packet: slower, and the
    // half-bit delays are left out because each round trip is already far longer than them.
    const r = await this.xfer([ID_EXECUTE, 1, ID_INFO, 0x04]);
    this.exec = r[0] === ID_EXECUTE;
    // DAP_Delay must really wait: WCH-LinkE firmware answers it at once (tools/dapprog.py). Time a 20 ms delay; if
    // it doesn't wait, the host waits instead.
    const t0 = performance.now();
    const d = await this.xfer([ID_DELAY, 0x20, 0x4e]);
    this.delayOk = d[0] === ID_DELAY && performance.now() - t0 > 15;
    if (this.dev.delayWorks !== undefined) this.delayOk = this.dev.delayWorks;   // simulated probes
  }
  async xfer(req) {
    await this.dev.write(Uint8Array.from(req));
    const r = await this.dev.read();
    // the last exchanges, for error messages
    (this.trace ??= []).push(`${hexb(req)} -> ${hexb(r.subarray(0, 8))}`);
    if (this.trace.length > 12) this.trace.shift();
    return r;
  }
  async infoInt(id) {
    const r = await this.xfer([ID_INFO, id]);
    if (r[0] !== ID_INFO || !r[1]) return 0;
    let v = 0; for (let i = r[1] - 1; i >= 0; i--) v = v * 256 + r[2 + i];
    return v;
  }
  // cmds: [{req: number[], n: response length, sink?: (Uint8Array) => void, group?: number}]
  async run(cmds) {
    if (!this.exec) return this.runSingle(cmds);
    const packets = []; let cur = [], q = 2, s = 2;
    for (let i = 0; i < cmds.length;) {
      const g = cmds[i].group; let j = i + 1;
      while (g != null && j < cmds.length && cmds[j].group === g) j++;
      const chunk = cmds.slice(i, j);
      const cq = chunk.reduce((a, c) => a + c.req.length, 0), cs = chunk.reduce((a, c) => a + c.n, 0);
      if (cq + 2 > this.size || cs + 2 > this.size) throw new Error(`command group of ${cq} bytes does not fit a ${this.size}-byte packet`);
      if (cur.length && (q + cq > this.size || s + cs > this.size || cur.length + chunk.length > 255)) { packets.push(cur); cur = []; q = 2; s = 2; }
      cur.push(...chunk); q += cq; s += cs; i = j;
    }
    if (cur.length) packets.push(cur);
    const inflight = [];
    for (let k = 0; k < packets.length; k++) {
      const pkt = packets[k];
      await this.dev.write(Uint8Array.from([ID_EXECUTE, pkt.length, ...pkt.flatMap((c) => c.req)]));
      inflight.push(pkt);
      if (inflight.length >= this.count || k === packets.length - 1)
        while (inflight.length) this.check(inflight.shift(), await this.dev.read());
    }
  }
  async runSingle(cmds) {
    // One command per packet. Replies are collected while the commands are written back to back (~120 us per
    // command on a WCH-LinkE instead of ~175 us), which matters for the entry key.
    if (this.dev.kind === "usb" && cmds.length > 1) {
      const replies = [];
      const reader = (async () => { for (let k = 0; k < cmds.length; k++) replies.push(await this.dev.read()); })();
      let failed = null;
      reader.catch((e) => { failed = e; });
      for (const c of cmds) { if (failed) break; await this.dev.write(Uint8Array.from(c.req)); }
      await Promise.race([reader, sleep(10000).then(() => { throw new Error(`probe answered ${replies.length} of ${cmds.length} commands`); })]);
      cmds.forEach((c, k) => { const r = replies[k], x = new Uint8Array(r.length + 2); x[0] = ID_EXECUTE; x[1] = 1; x.set(r, 2); this.check([c], x); });
      return;
    }
    const inflight = [];
    for (let k = 0; k < cmds.length; k++) {
      await this.dev.write(Uint8Array.from(cmds[k].req));
      inflight.push(cmds[k]);
      if (inflight.length >= this.count || k === cmds.length - 1)
        while (inflight.length) {
          const r = await this.dev.read(), x = new Uint8Array(r.length + 2);
          x[0] = ID_EXECUTE; x[1] = 1; x.set(r, 2);
          this.check([inflight.shift()], x);
        }
    }
  }
  check(pkt, r) {
    if (r[0] !== ID_EXECUTE || r[1] !== pkt.length) throw new Error(`probe executed ${r[1]} of ${pkt.length} commands`);
    let pos = 2;
    for (const c of pkt) {
      const sub = r.subarray(pos, pos + c.n);
      if (sub.length < c.n || sub[0] !== c.req[0]) throw new Error(`bad response to DAP command ${c.req[0]}`);
      if ([ID_DELAY, ID_SWD_SEQUENCE, ID_SWJ_SEQUENCE].includes(c.req[0]) && sub[1] !== 0) throw new Error(`DAP command ${c.req[0]} failed`);
      c.sink?.(sub);
      pos += c.n;
    }
  }
}

// ---- engine: fmdprog_core.h's script language on DAP pin commands. Returns a line transport.
export async function dapTransport(dev, { vdd = "swdio", dat = "nreset", uart = null } = {}) {
  if (vdd === "uart") {
    if (dat !== "swdio") throw new Error('wiring "uart" needs DAT on SWDIO');
    if (!uart) throw new Error('wiring "uart" needs the probe\'s serial port');
  } else if (!(vdd in PIN) || !["nreset", "swdio"].includes(dat) || vdd === dat || vdd === "swclk") throw new Error(`unsupported wiring ${vdd}/${dat}`);
  const dap = new Dap(dev); await dap.init();
  const mask = { clk: PIN.swclk, dat: PIN[dat], vdd: vdd === "uart" ? 0 : PIN[vdd] }, datOd = dat === "nreset";
  // DAT on SWDIO without DAP_ExecuteCommands: the key and every write go out as DAP_SWJ_Sequence (up to 64 bits per
  // command; per bit SWDIO = bit, CLK low, CLK high, LSB first)
  const seqWrite = dat === "swdio" && (uart !== null || !dap.exec);
  let half = 5, lsb = true, out = 0, cmds = [], group = null, ngroups = 0, vddOn = true;
  const replies = [];
  const add = (req, n, sink) => cmds.push({ req, n, sink, group });
  const pins = (lv) => {
    if (uart) { lv = { ...lv }; delete lv.vdd; if (!Object.keys(lv).length) return; }
    let sel = 0;
    for (const [role, level] of Object.entries(lv)) { sel |= mask[role]; out = level ? out | mask[role] : out & ~mask[role]; }
    // bit 6 (not a pin; ignored) keeps the value from being exactly 0x80, which WCH-LinkE firmware turns into an ARM
    // software reset over SWD (see tools/dapprog.py _pins)
    add([ID_SWJ_PINS, (out & sel) | 0x40, sel, 0, 0, 0, 0], 2);
  };
  const delay = async (us) => {
    if (!dap.delayOk) { await flush(); if (us >= 4000) await sleep(us / 1000); else spin(us); return; }
    while (us > 0) { const n = Math.min(us, 0xffff); add([ID_DELAY, n & 0xff, n >> 8], 2); us -= n; }
  };
  const sample = (bits) => add([ID_SWJ_PINS, 0, 0, 0, 0, 0, 0], 2, (r) => bits.push(r[1] & mask.dat ? 1 : 0));
  const flush = async () => { const c = cmds; cmds = []; if (c.length) await dap.run(c); };
  const clock = async () => {
    const hz = Math.max(1000, Math.floor(500000 / Math.max(1, half)));
    const r = await dap.xfer([ID_SWJ_CLOCK, hz & 0xff, (hz >> 8) & 0xff, (hz >> 16) & 0xff, hz >>> 24]);
    if (r[0] !== ID_SWJ_CLOCK || r[1] !== 0) throw new Error("DAP_SWJ_Clock failed");
  };
  const halfDelay = () => { if (dap.exec) for (let us = half; us > 0; us -= 0xffff) { const k = Math.min(us, 0xffff); add([ID_DELAY, k & 0xff, k >> 8], 2); } };
  const sendBits = (v, n, atomicFirst = false) => {
    if (seqWrite) {
      for (let k = 0; k < n; k += 64) {
        const m = Math.min(64, n - k), bytes = [];
        for (let b = 0; b < m; b += 8) {
          let byte = 0;
          for (let j = 0; j < 8 && b + j < m; j++) byte |= (Math.floor(v / 2 ** (k + b + j)) & 1) << j;
          bytes.push(byte);
        }
        add([ID_SWJ_SEQUENCE, m, ...bytes], 2);
      }
      pins({ clk: 0 });
      return;
    }
    if (!dap.exec) {
      // two commands per bit: "CLK low + next data" (probes set SWCLK before the other pins), then "CLK high"
      for (let i = 0; i < n; i++) { pins({ clk: 0, dat: Math.floor(v / 2 ** i) & 1 }); pins({ clk: 1 }); }
      pins({ clk: 0 });
      return;
    }
    for (let i = 0; i < n; i++) {
      pins({ dat: Math.floor(v / 2 ** i) & 1 }); halfDelay();
      pins({ clk: 1 });
      if (atomicFirst && i === 0) group = null;
      halfDelay(); pins({ clk: 0 });
    }
  };
  const recvByte = () => {
    const bits = [];
    if (datOd) {
      pins({ dat: 1 }); pins({ clk: 1 }); halfDelay();
      for (let k = 0; k < 8; k++) { pins({ clk: 0 }); halfDelay(); sample(bits); pins({ clk: 1 }); halfDelay(); }
    } else {
      pins({ dat: 0 });
      add([ID_SWD_SEQUENCE, 1, 0x80 | 9], 4, (r) => { const v = r[2] | (r[3] << 8); for (let k = 0; k < 8; k++) bits.push((v >> (k + 1)) & 1); });
    }
    pins({ clk: 0 }); pins({ dat: 0 });
    return bits;
  };
  const opRead = (op) => {
    sendBits(op & 0x1f, 5);
    const bits = recvByte();
    return () => {
      if (bits.length !== 8) throw new Error("read bits missing");
      return bits.reduce((a, b, i) => a | (b << (lsb ? i : 7 - i)), 0);
    };
  };
  const sense = async () => {             // VDD seen on nRESET (wiring "uart")
    let v = 0;
    add([ID_SWJ_PINS, 0, 0, 0, 0, 0, 0], 2, (r) => { v = (r[1] >> 7) & 1; });
    await flush();
    return v;
  };
  const uartCycle = async () => {         // power-cycle with a 0x00 byte on TX; returns when VDD is back
    pins({ dat: 0, clk: 0 }); await flush();          // nothing may back-power the chip while it is off
    // poll while the byte is still going out: a write may only finish after the ~7.5 ms pulse is over
    const sent = uart.write(Uint8Array.of(0));
    let t0 = performance.now();
    while (await sense()) if (performance.now() - t0 > 100) throw new Error("VDD (seen on nRESET) never went low: wire TX to pin 1 and RST to pin 1");
    t0 = performance.now();
    while (!(await sense())) if (performance.now() - t0 > 100) throw new Error("VDD (seen on nRESET) did not come back after the TX pulse");
    await sent;
    vddOn = true;
  };
  const power = async (on) => {
    if (uart) {
      if (!on) { pins({ dat: 0, clk: 0 }); vddOn = false; } else if (!vddOn) await uartCycle();
      return;
    }
    if (!on) pins({ dat: 0, clk: 0 });
    pins({ vdd: on ? 1 : 0 });
  };
  const entryOnce = async (off, gap, key) => {
    // one command per packet: key bit 0 (1 = DAT released) set up before the glitch on open-drain wiring; off time
    // and key gap are a USB round trip each (silicon enters with 10 us-20 ms off and 5 us-5 ms gap)
    const preset = datOd;
    pins({ dat: preset ? key & 1 : 0, clk: 0 }); pins({ vdd: 0 });
    if (off > 1000) await delay(off);
    pins({ vdd: 1 });
    if (gap > 1000) await delay(gap);
    if (seqWrite) sendBits(key, 16);
    else { if (!preset) pins({ dat: key & 1 }); pins({ clk: 1 }); sendBits(key >> 1, 15); }
    await flush();
  };

  async function script(s) {
    const reply = ["OK"]; let i = 0;
    const num = (re) => { const m = re.exec(s.slice(i)); i += m[0].length; return m[0]; };
    const dec = () => parseInt(num(/^\d*/) || "0", 10);
    const hexv = () => parseInt(num(/^[0-9a-fA-F]*/) || "0", 16);
    const comma = () => { if (s[i] === ",") i++; };
    try {
      while (i < s.length) {
        const c = s[i++];
        if (c === "P") await power(s[i++] === "1");
        else if (c === "U") await delay(dec());
        else if (c === "M") { const ms = dec(); if (ms <= 60) await delay(ms * 1000); else { await flush(); await sleep(ms); } }
        else if (c === "K") { const n = dec(); comma(); sendBits(hexv(), n); }
        else if (c === "A") {
          const off = dec(); comma(); const gap = dec(); comma(); const key = hexv();
          await flush();
          if (uart) {
            await uartCycle();                    // returns right after VDD is back
            sendBits(key, 16);                    // one DAP_SWJ_Sequence
          } else if (dap.exec) {
            group = ++ngroups;                    // glitch, gap and the first key bit go out in one packet
            pins({ dat: 0, clk: 0 }); pins({ vdd: 0 }); await delay(off); pins({ vdd: 1 }); await delay(gap);
            sendBits(key, 16, true);
          } else {
            // Without DAP_ExecuteCommands a chip whose program starts quickly is sometimes gone before the key
            // ends: check ID word 0x2016 (FMD's check: high byte 0x01 or 0x10) and retry (tools/dapprog.py)
            let ok = false;
            for (let t = 0; t < 8 && !ok; t++) {
              await entryOnce(off, gap, key);
              const r = (await script("X04;W0A,56;W0A,25;X04;I6;Q")).split(" ");
              ok = r.length === 2 && [0x01, 0x10].includes(parseInt(r[1], 16) >> 8);
            }
            if (!ok) throw new Error("no answer to the entry key after 8 power cycles");
          }
        }
        else if (c === "X") sendBits(hexv() & 0x1f, 5);
        else if (c === "W") { const op = hexv(); comma(); const d = hexv(); sendBits((op & 0x1f) | (d << 5), 14); }
        else if (c === "R") { const f = opRead(hexv()); reply.push(() => f().toString(16).toUpperCase().padStart(2, "0")); }
        else if (c === "Q") {
          const hi = opRead(0x0d), lo = opRead(0x0c); sendBits(0x05, 5);
          reply.push(() => (((hi() & 0x7f) << 7) | (lo() & 0x7f)).toString(16).toUpperCase().padStart(4, "0"));
        }
        else if (c === "I") { for (let n = dec(); n > 0; n--) sendBits(0x05, 5); }
        else if (c === "T") { half = dec(); await flush(); await clock(); }
        else if (c === "B") lsb = s[i++] === "l";
        else if (c === "?") reply.push(`${VERSION} (${dev.name})`);
        else if (c === "E") i++;
        else if (c === ";" || c === " ") {}
        else { cmds = []; return `ERR bad step '${c}'`; }
      }
      await flush();
    } catch (e) { cmds = []; group = null; return `ERR ${e.message}`; }
    return reply.map((x) => (typeof x === "string" ? x : x())).join(" ");
  }

  let r = await dap.xfer([ID_CONNECT, 1]);
  if (r[0] !== ID_CONNECT || r[1] !== 1) {
    // a probe left in a JTAG/odd state by another tool: disconnect, then connect once more
    await dap.xfer([ID_DISCONNECT]);
    r = await dap.xfer([ID_CONNECT, 1]);
  }
  if (r[0] !== ID_CONNECT || r[1] !== 1) {
    throw new Error(`DAP_Connect(SWD) failed: the probe answered ${hexb(r.subarray(0, 4))} (want 02 01). Last exchanges: ${dap.trace.join(" | ")}`);
  }
  await clock();
  // wiring "uart": nRESET only senses VDD, release it (an earlier session may have left it low); 0xC0, not 0x80
  if (uart) add([ID_SWJ_PINS, 0xc0, 0x80, 0, 0, 0, 0], 2);
  pins({ clk: 0, dat: 0 }); pins({ vdd: 0 }); await flush();

  return {
    name: dev.name,
    probe: { exec: dap.exec, delayOk: dap.delayOk, packet: dap.size, count: dap.count, wiring: { vdd, dat } },
    /** wiring "uart": VDD seen on nRESET, and one TX power cycle (for a wiring check) */
    async senseVdd() { return uart ? sense() : null; },
    async powerCycle() { if (uart) { const t = performance.now(); await uartCycle(); return performance.now() - t; } return null; },
    async writeLine(s) { for (const l of s.split(/[\r\n]+/)) if (l.trim()) replies.push(await script(l.trim())); },
    async readLine() { if (!replies.length) throw new Error("no reply"); return replies.shift(); },
    async drain() {},
    async close() {
      try { pins({ clk: 0, dat: 0 }); pins({ vdd: 0 }); await flush(); if (!uart) await dap.xfer([ID_DISCONNECT]); }   // (WCH-LinkE: Disconnect would touch nRESET)
      finally { await dev.close(); if (uart) await uart.close(); }
    },
  };
}

// The probe's own serial port (WCH-LinkE: same USB device), opened at 1200 baud for wiring "uart". `port` is a Web
// Serial SerialPort.
export async function uartFromSerialPort(port) {
  await port.open({ baudRate: 1200 });
  const w = port.writable.getWriter();
  return {
    async write(d) { await w.write(d); },
    async close() { try { w.releaseLock(); } catch {} try { await port.close(); } catch {} },
  };
}

// Ask the user for a probe: WebUSB first (v2), WebHID if the browser has no WebUSB device to offer.
export async function requestDapTransport(opts = {}) {
  if ("usb" in navigator) {
    try {
      const dev = await navigator.usb.requestDevice({ filters: USB_FILTERS });
      return dapTransport(await webUsbDevice(dev), opts);
    } catch (e) { if (e.name !== "NotFoundError") throw e; }   // NotFoundError: picker cancelled / empty
  }
  if ("hid" in navigator) {
    const [dev] = await navigator.hid.requestDevice({ filters: [] });
    if (dev) return dapTransport(await webHidDevice(dev), opts);
  }
  throw new Error("no probe selected (WebUSB/WebHID need Chrome or Edge)");
}
