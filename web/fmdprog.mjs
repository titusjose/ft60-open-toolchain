// fmdprog.mjs: host side of the open FMD FT60F01X programmer, for browsers (WebSerial), VSCodium and Node.
// A line-for-line port of tools/fmdprog.py: sequences, area table and safety rules must stay identical.
// Protocol sources: docs/PROGRAMMER.md (FMD's own driver, disassembled). Confirmed on silicon 2026-12-14
// (FT60F011A-RB, ESP32-S3 programmer): entry, reads, erase, write, verify, EEPROM read.

export const ENTER = "P0;M100;P1;M20;A10,22,1CA3;M80";
export const AREAS = {           // name: [read mode, write mode, base]
  flash: [0x20, 0x30, 0x0000],
  ucfg: [0x21, 0x31, 0x2000],
  fcfg: [0x25, 0x35, 0x2010],    // factory calibration / IDs: never erase or write
  a2020: [0x26, 0x36, 0x2020],
  a2030: [0x29, 0x39, 0x2030],
  a2040: [0x22, 0x32, 0x2040],
  a2050: [0x2a, 0x3a, 0x2050],
};
export const ERASABLE = new Set([0x30, 0x31, 0x32]);
export const T_ERASE_MS = 50;
export const T_PROG = "M2;U5";
export const DEFAULT_UCFG = [0x00d6, 0x00fb, 0x00f3, 0x00ff];
const MAX_LINE = 250;
const h2 = (v) => v.toString(16).toUpperCase().padStart(2, "0");

export const prep = (x) => `W0A,24;W09,1A;W08,${h2(x)};X06`;

export function areaOf(addr) {
  for (const [name, [rd, wr, base]] of Object.entries(AREAS))
    if (addr >= base && addr < base + (name === "flash" ? 0x400 : 0x10)) return { name, rd, wr, base };
  throw new Error(`address 0x${addr.toString(16)} is not in a known area`);
}

// transport: { writeLine(str): Promise, readLine(): Promise<string> }
export class Programmer {
  constructor(transport, { log = null } = {}) { this.t = transport; this.log = log; }

  // settleMs: boards that reset when the port opens (Arduino, ESP32 dev boards with a USB-UART chip)
  // need about 2 s before they listen; the Python tool waits the same.
  static async open(transport, { halfUs = 5, log = null, settleMs = 0 } = {}) {
    const p = new Programmer(transport, { log });
    if (settleMs) { await new Promise((r) => setTimeout(r, settleMs)); await transport.drain?.(); }
    await p.run(`T${halfUs}`);
    return p;
  }

  async run(script, raw = false) {
    this.log?.(">> " + script);
    await this.t.writeLine(script);
    let resp = (await this.t.readLine()).trim();
    while (resp.startsWith("fmdprog") && resp.endsWith("ready")) resp = (await this.t.readLine()).trim();
    this.log?.("<< " + resp);
    if (!resp.startsWith("OK")) throw new Error(`programmer: ${resp || "no reply"} (script: ${script.slice(0, 60)})`);
    if (raw) return resp.slice(2).trim();
    return resp.split(/\s+/).slice(1).map((x) => parseInt(x, 16));
  }

  async runSteps(steps) {
    const out = [];
    let line = "";
    for (const st of steps) {
      if (line && line.length + 1 + st.length > MAX_LINE) { out.push(...(await this.run(line))); line = ""; }
      line = line ? `${line};${st}` : st;
    }
    if (line) out.push(...(await this.run(line)));
    return out;
  }

  enter() { return this.run(ENTER); }
  leave() { return this.run("P0"); }

  async readWords(n, start = 0) {
    await this.run(`W0A,20;X04;I${start}`);
    return this.runSteps(Array(n).fill("Q"));
  }

  async readArea(addr, n) {
    const a = areaOf(addr);
    if (a.name === "flash") return this.readWords(n, addr);
    await this.run(`X04;W0A,56;W0A,${h2(a.rd)};X04;I${addr - a.base}`);
    return this.runSteps(Array(n).fill("Q"));
  }

  readConfig(n = 8) { return this.readArea(0x2000, n); }

  // [VEN] 0x0800E068: mode(0x23); per byte: wr09(addr); cmd01; read 0C (8 bits)
  async readEeprom(start = 0, n = 256) {
    await this.run("W0A,23");
    return this.runSteps(Array.from({ length: n }, (_, i) => `W09,${h2((start + i) & 0xff)};X01;R0C`));
  }

  async erase(mode = 0x30) {
    if (!ERASABLE.has(mode)) throw new Error(`refusing to erase with mode 0x${mode.toString(16)}`);
    await this.run(`W0A,20;${prep(8)};X04;W0A,${h2(mode)};X02;M${T_ERASE_MS};X07`);
  }

  async programArea(addr, words) {
    const a = areaOf(addr);
    if (a.name === "fcfg") throw new Error("refusing to write the factory calibration area");
    await this.run(`X04;W0A,56;W0A,20;${prep(0)};X04;I${addr - a.base}`);
    await this.runSteps(words.map((w) =>
      `W0A,${h2(a.wr)};W09,${h2((w >> 7) & 0x7f)};W08,${h2(w & 0x7f)};X01;X06;${T_PROG};X07;X05`));
  }

  // Full write as `fmdprog.py write`: erase flash + UCFG, program, verify. Returns a report.
  async write(flash, ucfg, { verify = true, progress = null } = {}) {
    const n = Math.max(...flash.keys()) + 1;
    const img = Array.from({ length: n }, (_, k) => flash.get(k) ?? 0x3fff);
    await this.enter();
    await this.erase(0x30); progress?.("erased flash");
    await this.erase(0x31); progress?.("erased UCFG");
    await this.programArea(0, img); progress?.(`programmed ${flash.size} words`);
    await this.programArea(0x2000, ucfg); progress?.("programmed UCFG");
    const rep = { words: flash.size, ucfg, flashOk: null, ucfgOk: null };
    if (verify) {
      await this.leave(); await this.enter();
      const ws = await this.readWords(n);
      rep.flashBad = [...flash].filter(([k, v]) => ws[k] !== v).map(([k]) => k);
      rep.flashOk = rep.flashBad.length === 0;
      const cf = await this.readConfig(4);
      rep.ucfgOk = cf.every((x, i) => x === ucfg[i]);
      rep.ucfgRead = cf;
    }
    await this.leave();
    return rep;
  }
}

// Intel HEX (ASCII or the UTF-16LE files FMD's IDE writes) -> Map<wordAddress, word>
export function readIhex(data) {
  let text = typeof data === "string" ? data : null;
  if (text === null) {
    const b = data instanceof Uint8Array ? data : new Uint8Array(data);
    const utf16 = (b[0] === 0xff && b[1] === 0xfe) || (b.length > 1 && b[1] === 0);
    text = new TextDecoder(utf16 ? "utf-16le" : "latin1").decode(b);
  }
  const bytes = new Map();
  let upper = 0;
  // FMD's IDE writes several records on one line (no newline between them): split on ':'.
  for (const raw of text.split(":").slice(1)) {
    const hex = raw.replace(/[^0-9A-Fa-f]/g, "");
    if (hex.length < 10) continue;
    const rec = hex.match(/../g).map((x) => parseInt(x, 16));
    const [len, ah, al, type] = rec;
    if (type === 0) for (let i = 0; i < len; i++) bytes.set(upper + (ah << 8 | al) + i, rec[4 + i]);
    else if (type === 4) upper = (rec[4] << 8 | rec[5]) << 16;
    else if (type === 1) break;
  }
  const words = new Map();
  for (const [a, v] of bytes) if (!(a & 1)) words.set(a >> 1, v | ((bytes.get(a + 1) ?? 0) << 8));
  return words;
}

// FMD IDE "ROM Checksum" (see tools/fmdprog.py ide_checksum): byte sum of flash 0x000-0x3FC (blank 0x3FFF)
// + low bytes of UCFG0..2; stored one nibble per word in bits 11..8 of UCFG0..3.
export function ideChecksum(flash, ucfg) {
  let s = 0;
  for (let a = 0; a < 0x3fd; a++) { const v = flash.get(a) ?? 0x3fff; s += (v & 0xff) + (v >> 8); }
  for (let i = 0; i < 3; i++) s += ucfg[i] & 0xff;
  return s & 0xffff;
}
export function withChecksum(flash, ucfg) {
  const cs = ideChecksum(flash, ucfg);
  return ucfg.slice(0, 4).map((u, i) => (u & 0x30ff) | (((cs >> (12 - 4 * i)) & 0xf) << 8));
}

export const flashWords = (w) => new Map([...w].filter(([a]) => a < 0x400));
export function ucfgWords(w) {
  if ([0, 1, 2, 3].every((i) => w.has(0x2000 + i))) return [0, 1, 2, 3].map((i) => w.get(0x2000 + i) & 0x3fff);
  return withChecksum(flashWords(w), DEFAULT_UCFG);
}

// WebSerial transport (browser and VSCodium webviews). readLine gives up after timeoutMs so a lost reply
// (programmer reset, wrong port) surfaces as an error instead of a hang. The longest single script line
// (erase: 50 ms, a line of program steps: ~20 words x 2 ms) answers well within the default.
export async function webSerialTransport(port, { baud = 115200, timeoutMs = 5000 } = {}) {
  await port.open({ baudRate: baud });
  const writer = port.writable.getWriter();
  const reader = port.readable.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "", pending = null;
  const sleep = (ms) => new Promise((r) => setTimeout(() => r(null), ms));
  async function more(ms) {                       // one read, kept across timeouts so no data is lost
    pending ??= reader.read();
    const r = await Promise.race([pending, sleep(ms)]);
    if (r === null) return false;
    pending = null;
    if (r.done) throw new Error("serial port closed");
    buf += r.value;
    return true;
  }
  return {
    async writeLine(s) { await writer.write(new TextEncoder().encode(s + "\n")); },
    async readLine() {
      const t0 = Date.now();
      for (;;) {
        const i = buf.indexOf("\n");
        if (i >= 0) { const l = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1); return l; }
        const left = timeoutMs - (Date.now() - t0);
        if (left <= 0 || !(await more(left))) throw new Error(`no reply from the programmer within ${timeoutMs / 1000} s`);
      }
    },
    async drain() { while (await more(100)) ; buf = ""; },  // drop the boot banner and any noise
    async close() { try { await reader.cancel(); } catch {} reader.releaseLock(); writer.releaseLock(); await port.close(); },
  };
}
