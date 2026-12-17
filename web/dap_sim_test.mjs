// Runs web/dap.mjs (CMSIS-DAP engine) + web/fmdprog.mjs against a fake CMSIS-DAP probe
// (tests/prog_sim/fake_dap.py) that drives the pin-level FT60F01X model. Needs tests/prog_sim/target_sim
// (built by tests/prog_sim/test_prog.py). Usage: node web/dap_sim_test.mjs
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Programmer, readIhex } from "./fmdprog.mjs";
import { dapTransport } from "./dap.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function fakeProbe(vdd, dat, size, count, ...args) {
  const p = spawn("python", [path.join(root, "tests/prog_sim/fake_dap_server.py"), vdd, dat, String(size), String(count), ...args]);
  let buf = "", err = "";
  const waiters = [];
  const drain = () => {   // hand complete lines to waiting readers (a line can arrive before its read() call)
    for (let i; waiters.length && (i = buf.indexOf("\n")) >= 0;) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); waiters.shift()(l); }
  };
  p.stdout.on("data", (d) => { buf += d; drain(); });
  p.stderr.on("data", (d) => { err += d; });
  const exit = new Promise((r) => p.on("close", (c) => r(c)));
  return {
    kind: "usb", size, name: "fake probe", delayWorks: true,   // simulated time: DAP_Delay "waits"
    async write(d) { p.stdin.write(Buffer.from(d).toString("hex") + "\n"); },
    read() { const pr = new Promise((r) => waiters.push((l) => r(Uint8Array.from(Buffer.from(l, "hex"))))); drain(); return pr; },
    async close() {},
    async finish() { p.stdin.end(); return [await exit, err]; },
  };
}

let fails = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : "  " + detail}`); if (!ok) fails++; };
const pattern = (i) => (i * 0x1235 + 0x0101) & 0x3fff;

for (const [vdd, dat, size, count, ...extra] of [["swdio", "nreset", 64, 1], ["swdio", "nreset", 512, 4], ["nreset", "swdio", 64, 1],
    ["swdio", "nreset", 64, 4, "noexec", "keywin=5000"]]) {    // no DAP_ExecuteCommands (WCH-LinkE)
  const tag = `[${vdd}/${dat} ${size}B x${count}${extra.length ? " no-exec" : ""}]`;
  {
    const dev = fakeProbe(vdd, dat, size, count, ...extra);
    const t = await dapTransport(dev, { vdd, dat });
    const p = await Programmer.open(t);
    check(`${tag} identify`, (await p.run("?", true)).startsWith("fmdprog-dap"));
    await p.enter();
    const ws = await p.readWords(32);
    check(`${tag} read 32 words`, ws.every((w, i) => w === pattern(i)), ws.slice(0, 4).join(","));
    const id = await p.readArea(0x2010, 16);
    check(`${tag} read ID area`, id[6] === 0x0101, id.map((x) => x.toString(16)).join());
    const ee = await p.readEeprom(0, 32);
    check(`${tag} read EEPROM`, ee.every((x, i) => x === ((i * 7 + 1) & 0xff)), ee.slice(0, 4).join(","));
    await p.leave(); await t.close();
    const [rc, err] = await dev.finish();
    check(`${tag} no protocol errors`, rc === 0, err);
  }
  {
    const hex = readIhex(readFileSync(path.join(root, "examples/blink/out/blink.hex")));
    const flash = new Map([...hex].filter(([a]) => a < 0x400));
    const dev = fakeProbe(vdd, dat, size, count, "blank", ...extra);
    const t = await dapTransport(dev, { vdd, dat });
    const p = await Programmer.open(t);
    const rep = await p.write(flash, [0x0fd6, 0x00fb, 0x05f3, 0x05ff]);
    check(`${tag} write blink.hex (${rep.words} words) + verify`, rep.flashOk && rep.ucfgOk, JSON.stringify(rep));
    await t.close();
    const [rc, err] = await dev.finish();
    check(`${tag} no protocol errors, calibration untouched`, rc === 0, err);
  }
}
console.log(fails ? `${fails} FAILURES` : "ALL PASS");
process.exit(fails ? 1 : 0);
