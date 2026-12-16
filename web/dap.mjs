// CMSIS-DAP probes (DAPLink, WCH-LinkE in DAP mode) as the FMD programmer, in the browser: WebUSB for
// CMSIS-DAP v2 (bulk; WCH-LinkE, most DAPLinks), WebHID for v1. Port of tools/dapprog.py: same commands,
// same waveform, same wiring options (see that file and docs/PROGRAMMER.md). The transport it returns runs
// fmdprog engine scripts, so web/fmdprog.mjs's Programmer uses it like the WebSerial transport.
//
// Default wiring (open-drain nRESET):  SWCLK -> pin 5, SWDIO -> pin 1 (powers the chip), nRESET -> 220 R -> pin 3,
// 10 k pin 3 -> pin 1, GND -> pin 8.   Alternative ({vdd: "nreset", dat: "swdio"}): push-pull nRESET only.

export const VERSION = "fmdprog-dap 0.1";
const ID_INFO = 0x00, ID_CONNECT = 0x02, ID_DISCONNECT = 0x03, ID_DELAY = 0x09;
const ID_SWJ_PINS = 0x10, ID_SWJ_CLOCK = 0x11, ID_SWD_SEQUENCE = 0x1d, ID_EXECUTE = 0x7f;
const PIN = { swclk: 0x01, swdio: 0x02, tdi: 0x04, ntrst: 0x20, nreset: 0x80 };

// ---- raw devices: { kind, size, name, write(Uint8Array), read(): Promise<Uint8Array>, close() }
export const USB_FILTERS = [{ classCode: 0xff }];   // vendor-class interface: CMSIS-DAP v2

export async function webUsbDevice(dev) {
  await dev.open();
  if (dev.configuration === null) await dev.selectConfiguration(1);
  let intf = null;
  for (const i of dev.configuration.interfaces) {
    const a = i.alternates[0];
    if (a.interfaceClass === 0xff && a.endpoints.filter((e) => e.type === "bulk").length >= 2 &&
        (/CMSIS-DAP/.test(a.interfaceName ?? "") || /CMSIS-DAP/.test(dev.productName ?? ""))) { intf = i; break; }
  }
  if (!intf) { await dev.close(); throw new Error(`${dev.productName}: no CMSIS-DAP v2 interface (WCH-LinkE: switch it to DAP mode)`); }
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
    const sz = await this.infoInt(0xff);
    if (sz) this.size = this.dev.kind === "usb" ? Math.min(sz, 1024) : sz;
    this.count = Math.max(1, Math.min((await this.infoInt(0xfe)) || 1, 4));
    // Without DAP_ExecuteCommands (e.g. WCH-LinkE firmware) every command is its own USB packet: slower, and the
    // half-bit delays are left out because each round trip is already far longer than them.
    const r = await this.xfer([ID_EXECUTE, 1, ID_INFO, 0x04]);
    this.exec = r[0] === ID_EXECUTE;
  }
  async xfer(req) { await this.dev.write(Uint8Array.from(req)); return this.dev.read(); }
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
  async runSingle(cmds) {                   // one command per packet, up to `count` in flight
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
      if ((c.req[0] === ID_DELAY || c.req[0] === ID_SWD_SEQUENCE) && sub[1] !== 0) throw new Error(`DAP command ${c.req[0]} failed`);
      c.sink?.(sub);
      pos += c.n;
    }
  }
}

// ---- engine: fmdprog_core.h's script language on DAP pin commands. Returns a line transport.
export async function dapTransport(dev, { vdd = "swdio", dat = "nreset" } = {}) {
  if (!(vdd in PIN) || !["nreset", "swdio"].includes(dat) || vdd === dat || vdd === "swclk") throw new Error(`unsupported wiring ${vdd}/${dat}`);
  const dap = new Dap(dev); await dap.init();
  const mask = { clk: PIN.swclk, dat: PIN[dat], vdd: PIN[vdd] }, datOd = dat === "nreset";
  let half = 5, lsb = true, out = 0, cmds = [], group = null, ngroups = 0;
  const replies = [];
  const add = (req, n, sink) => cmds.push({ req, n, sink, group });
  const pins = (lv) => {
    let sel = 0;
    for (const [role, level] of Object.entries(lv)) { sel |= mask[role]; out = level ? out | mask[role] : out & ~mask[role]; }
    // bit 6 (not a pin; ignored) keeps the value from being exactly 0x80, which WCH-LinkE firmware turns into an ARM
    // software reset over SWD (see tools/dapprog.py _pins)
    add([ID_SWJ_PINS, (out & sel) | 0x40, sel, 0, 0, 0, 0], 2);
  };
  const delay = (us) => { while (us > 0) { const n = Math.min(us, 0xffff); add([ID_DELAY, n & 0xff, n >> 8], 2); us -= n; } };
  const sample = (bits) => add([ID_SWJ_PINS, 0, 0, 0, 0, 0, 0], 2, (r) => bits.push(r[1] & mask.dat ? 1 : 0));
  const flush = async () => { const c = cmds; cmds = []; if (c.length) await dap.run(c); };
  const clock = async () => {
    const hz = Math.max(1000, Math.floor(500000 / Math.max(1, half)));
    const r = await dap.xfer([ID_SWJ_CLOCK, hz & 0xff, (hz >> 8) & 0xff, (hz >> 16) & 0xff, hz >>> 24]);
    if (r[0] !== ID_SWJ_CLOCK || r[1] !== 0) throw new Error("DAP_SWJ_Clock failed");
  };
  const halfDelay = () => { if (dap.exec) delay(half); };
  const sendBits = (v, n, atomicFirst = false) => {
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
  const power = (on) => { if (!on) pins({ dat: 0, clk: 0 }); pins({ vdd: on ? 1 : 0 }); };

  async function script(s) {
    const reply = ["OK"]; let i = 0;
    const num = (re) => { const m = re.exec(s.slice(i)); i += m[0].length; return m[0]; };
    const dec = () => parseInt(num(/^\d*/) || "0", 10);
    const hexv = () => parseInt(num(/^[0-9a-fA-F]*/) || "0", 16);
    const comma = () => { if (s[i] === ",") i++; };
    try {
      while (i < s.length) {
        const c = s[i++];
        if (c === "P") power(s[i++] === "1");
        else if (c === "U") delay(dec());
        else if (c === "M") { const ms = dec(); if (ms <= 60) delay(ms * 1000); else { await flush(); await new Promise((r) => setTimeout(r, ms)); } }
        else if (c === "K") { const n = dec(); comma(); sendBits(hexv(), n); }
        else if (c === "A") {
          const off = dec(); comma(); const gap = dec(); comma(); const key = hexv();
          await flush();
          if (dap.exec) {
            group = ++ngroups;                    // glitch, gap and the first key bit go out in one packet
            pins({ dat: 0, clk: 0 }); pins({ vdd: 0 }); delay(off); pins({ vdd: 1 }); delay(gap);
            sendBits(key, 16, true);
          } else {
            // one command per packet (see tools/dapprog.py): key bit 0 set up before the glitch; off time and
            // key gap are one USB round trip each
            pins({ dat: key & 1, clk: 0 }); pins({ vdd: 0 }); if (off > 1000) delay(off);
            pins({ vdd: 1 }); if (gap > 1000) delay(gap);
            pins({ clk: 1 }); pins({ clk: 0 });
            sendBits(key >> 1, 15);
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

  const r = await dap.xfer([ID_CONNECT, 1]);
  if (r[0] !== ID_CONNECT || r[1] !== 1) throw new Error("DAP_Connect(SWD) failed");
  await clock();
  pins({ clk: 0, dat: 0 }); pins({ vdd: 0 }); await flush();

  return {
    name: dev.name,
    async writeLine(s) { for (const l of s.split(/[\r\n]+/)) if (l.trim()) replies.push(await script(l.trim())); },
    async readLine() { if (!replies.length) throw new Error("no reply"); return replies.shift(); },
    async drain() {},
    async close() {
      try { pins({ clk: 0, dat: 0 }); pins({ vdd: 0 }); await flush(); await dap.xfer([ID_DISCONNECT]); }
      finally { await dev.close(); }
    },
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
