// The project wizard's data and generated code (node --test scripts/test-wizard.mjs).
// With FMD_COMPILE set to a command that compiles a C file (it gets: -o <out> <file.c>), every generated
// program is also built with the real toolchain, e.g. on Windows with WSL:
//   FMD_COMPILE="wsl -d Ubuntu-24.04 -- bash /mnt/c/.../scripts/ft60cc.sh" npm test
// or in the toolchain image: FMD_COMPILE="docker run --rm -v $PWD/..:/work -w /work ft60cc bash scripts/ft60cc.sh"
import test from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { KINDS, DEFAULT_PINS, validate, generate } = await import("../extension/webviews/codegen.js");
const { PROGRAMMERS, SOP8, PIN_USE } = await import("../extension/webviews/boards.js");

const OUT_PINS = Object.keys(PIN_USE).filter((p) => PIN_USE[p].out);

/** Every kind with the default pins, plus each output pin for the LED and a few multi-pin variants. */
function cases() {
  const out = [];
  for (const k of KINDS) {
    const base = {};
    for (const r of k.roles) if (!r.optional && DEFAULT_PINS[r.id]) base[r.id] = DEFAULT_PINS[r.id];
    if (k.id === "chaser") base.led3 = DEFAULT_PINS.led3;
    const opts = Object.fromEntries((k.options ?? []).map((o) => [o.id, o.default]));
    out.push({ kind: k.id, pins: base, opts });
    for (const o of k.options ?? []) for (const v of o.values) out.push({ kind: k.id, pins: base, opts: { ...opts, [o.id]: v } });
    if (k.roles.some((r) => r.id === "led")) for (const p of OUT_PINS) if (p !== base.button) out.push({ kind: k.id, pins: { ...base, led: p }, opts });
  }
  out.push({ kind: "button", pins: { led: "PA2", button: "PA3" }, opts: {} });
  out.push({ kind: "chaser", pins: { led1: "PA2", led2: "PA4" }, opts: { ms: 100 } });
  out.push({ kind: "chaser", pins: { led1: "PA2", led2: "PA4", led3: "PA5", led4: "PA1" }, opts: { ms: 400 } });
  return out;
}

test("boards: the SOP-8 has 8 distinct pins and every wire goes to a pin of it", () => {
  assert.deepEqual(SOP8.map((p) => p.pin).sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
  for (const p of PROGRAMMERS) {
    for (const w of p.wires) {
      assert.ok(p.pins.includes(w.from), `${p.id}: ${w.from} is not one of its pins`);
      assert.ok(SOP8.some((s) => s.pin === w.to), `${p.id}: no chip pin ${w.to}`);
    }
    const to = p.wires.map((w) => w.to);
    for (const need of [3, 5, 8]) assert.ok(to.includes(need), `${p.id}: nothing on chip pin ${need}`);
    assert.ok(to.includes(1), `${p.id}: nothing powers pin 1`);
  }
});

test("validate: errors and warnings", () => {
  assert.equal(validate("blink", { led: "PA2" })[0].length, 0);
  assert.match(validate("blink", { led: "PA3" })[0][0], /input-only/);
  assert.match(validate("button", { led: "PA2", button: "PA2" })[0][0], /used twice/);
  assert.match(validate("button", { led: "PA2", button: "PA3" })[1][0], /pull-up/);
  assert.match(validate("blink", { led: "PA0" })[1][0], /programming line/);
  assert.match(validate("chaser", { led1: "PA2" })[0][0], /LED 2/);
});

test("generate: every case gives a main.c that sets the chosen pins up", () => {
  for (const c of cases()) {
    const [errors] = validate(c.kind, c.pins);
    assert.equal(errors.length, 0, `${c.kind} ${JSON.stringify(c.pins)}: ${errors}`);
    const src = generate(c.kind, c.pins, c.opts);
    assert.match(src, /#include <ft60f01x.h>/);
    assert.match(src, /void main\(void\)/);
    assert.match(src, /TRISA = 0x[0-9A-F]{2}/);
    const tris = parseInt(/TRISA = 0x([0-9A-F]{2})/.exec(src)[1], 16);
    for (const [role, pin] of Object.entries(c.pins)) {
      const out = !role.startsWith("button");
      assert.equal(!(tris & (1 << PIN_USE[pin].bit)), out, `${c.kind}: ${pin} should be an ${out ? "output" : "input"}`);
    }
  }
});

test("generate: the default projects build with the real toolchain", { skip: !process.env.FMD_COMPILE && "set FMD_COMPILE to build them" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "fmd-wizard-"));
  const winToWsl = (p) => (process.env.FMD_COMPILE.includes("wsl") ? p.replace(/^([A-Za-z]):\\/, (_, d) => `/mnt/${d.toLowerCase()}/`).replace(/\\/g, "/") : p);
  let n = 0;
  for (const c of cases()) {
    const name = `${c.kind}_${n++}`;
    const file = join(dir, name + ".c");
    writeFileSync(file, generate(c.kind, c.pins, c.opts));
    let log;
    try {
      log = execSync(`${process.env.FMD_COMPILE} -o ${winToWsl(join(dir, "out", name))} ${winToWsl(file)} 2>&1`, { encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      assert.fail(`${name} (${c.kind} ${JSON.stringify(c.pins)} ${JSON.stringify(c.opts)}) did not build:\n${e.stdout}${e.stderr}`);
    }
    assert.doesNotMatch(log, /warning/i, `${name} (${c.kind} ${JSON.stringify(c.pins)}): the compiler warns:\n${log}`);
    assert.ok(existsSync(join(dir, "out", name + ".hex")), `${name}: no HEX\n${log}`);
    assert.ok(readFileSync(join(dir, "out", name + ".hex"), "utf8").includes(":00000001FF"));
  }
});
