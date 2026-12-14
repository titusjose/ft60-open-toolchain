// Runs web/fmdprog.mjs against the pin-level FT60F01X model (tests/prog_sim/target_sim, built by
// tests/prog_sim/test_prog.py) through WSL. Same checks as the Python host test.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Programmer, readIhex } from "./fmdprog.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wslRoot = "/mnt/" + root[0].toLowerCase() + root.slice(2).replace(/\\/g, "/");
function sim(...args) {
  const p = spawn("wsl", ["-d", "Ubuntu-24.04", "--cd", wslRoot, "--", "tests/prog_sim/target_sim", ...args],
    { env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
  let buf = "", err = "", waiters = [];
  p.stdout.on("data", (d) => { buf += d; while (waiters.length && buf.includes("\n")) { const i = buf.indexOf("\n"); const l = buf.slice(0, i); buf = buf.slice(i + 1); waiters.shift()(l); } });
  p.stderr.on("data", (d) => { err += d; });
  const exit = new Promise((r) => p.on("close", (c) => r(c)));
  return {
    writeLine: async (s) => { p.stdin.write(s + "\n"); },
    readLine: () => new Promise((r) => { const i = buf.indexOf("\n"); if (i >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); r(l); } else waiters.push(r); }),
    close: async () => { p.stdin.end(); return [await exit, err]; },
  };
}
let fails = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : "  " + detail}`); if (!ok) fails++; };
const pattern = (i) => (i * 0x1235 + 0x0101) & 0x3fff;

{
  const t = sim(); const p = await Programmer.open(t);
  check("identify", (await p.run("?", true)).startsWith("fmdprog"));
  await p.enter();
  const ws = await p.readWords(64);
  check("read 64 words", ws.every((w, i) => w === pattern(i)), ws.slice(0, 4).join(","));
  const cf = await p.readConfig(4);
  check("read UCFG", cf.join() === [0x0fd6, 0x00fb, 0x05f3, 0x05ff].join(), cf.map((x) => x.toString(16)).join());
  const ee = await p.readEeprom();
  check("read EEPROM (256 bytes)", ee.length === 256 && ee.every((x, i) => x === ((i * 7 + 1) & 0xff)), ee.slice(0, 4).join(","));
  await p.leave();
  const [rc, err] = await t.close();
  check("no protocol errors", rc === 0, err);
}
{
  const hex = readIhex(readFileSync(path.join(root, "examples/blink/out/blink.hex")));
  const flash = new Map([...hex].filter(([a]) => a < 0x400));
  const t = sim("blank"); const p = await Programmer.open(t);
  const rep = await p.write(flash, [0x0fd6, 0x00fb, 0x05f3, 0x05ff]);
  check(`write blink.hex (${rep.words} words) + verify`, rep.flashOk && rep.ucfgOk, JSON.stringify(rep));
  const [rc, err] = await t.close();
  check("no protocol errors, calibration untouched", rc === 0, err);
}
{
  const t = sim(); const p = await Programmer.open(t);
  let refused = false; try { await p.erase(0x3f); } catch { refused = true; }
  check("refuses chip erase 0x3F", refused);
  await t.close();
}
console.log(fails ? `${fails} FAILURES` : "ALL PASS");
process.exit(fails ? 1 : 0);
