// FT60: New Project Wizard: pick what to make, click the pins on a drawing of the chip, name the project.
import { KINDS, DEFAULT_PINS, validate, generate } from "./codegen.js";
import { PIN_USE } from "./boards.js";
import { chipSvg } from "./diagram.js";

const vscode = acquireVsCodeApi();
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const app = document.getElementById("app");
const PIN_NUM = { PA0: 5, PA1: 3, PA2: 2, PA3: 4, PA4: 7, PA5: 6 };
const NUM_PIN = Object.fromEntries(Object.entries(PIN_NUM).map(([k, v]) => [v, k]));
const COLORS = ["#ecc94b", "#4299e1", "#48bb78", "#ed64a6"];
const st = { step: 1, kind: null, pins: {}, opts: {}, role: null, name: "", where: "browser", projects: [], error: "", creating: false };

function kindOf() { return KINDS.find((k) => k.id === st.kind); }

function pickKind(id) {
  st.kind = id;
  const k = kindOf();
  st.pins = {};
  for (const r of k.roles) if (!r.optional && DEFAULT_PINS[r.id]) st.pins[r.id] = DEFAULT_PINS[r.id];
  if (id === "chaser") st.pins.led3 = DEFAULT_PINS.led3;
  st.opts = Object.fromEntries((k.options ?? []).map((o) => [o.id, o.default]));
  st.role = k.roles[0].id;
  st.name = uniqueName(k.title.replace(/[^\w ]/g, "").replace(/\s+/g, " ").trim());
  st.step = 2;
}

function uniqueName(base) {
  if (!st.projects.includes(base)) return base;
  for (let i = 2; ; i++) if (!st.projects.includes(`${base} ${i}`)) return `${base} ${i}`;
}

function step1() {
  return `<h1>New FT60F01X project</h1>
<p class="muted">Step 1 of 3: what should the chip do? Every project builds with one click and runs on the FT60F011A-RB.</p>
<div class="grid">${KINDS.map((k) => `<div class="card pick ${st.kind === k.id ? "selected" : ""}" data-kind="${k.id}"><h3>${esc(k.title)}</h3><p class="muted">${esc(k.summary)}</p>
<p class="muted">Pins: ${k.roles.map((r) => esc(r.label) + (r.optional ? " (optional)" : "")).join(", ")}</p></div>`).join("")}</div>`;
}

function step2() {
  const k = kindOf();
  const roleIdx = Object.fromEntries(k.roles.map((r, i) => [r.id, i]));
  const highlight = {}, labels = {};
  for (const [role, pin] of Object.entries(st.pins)) {
    if (!pin) continue;
    const n = PIN_NUM[pin];
    highlight[n] = COLORS[roleIdx[role] % COLORS.length];
    labels[n] = k.roles.find((r) => r.id === role)?.label;
  }
  const clickable = new Set(Object.values(PIN_NUM));
  const [errors, warnings] = validate(st.kind, st.pins);
  return `<h1>${esc(k.title)}</h1>
<p class="muted">Step 2 of 3: choose a signal, then click a pin of the chip. Pins 1 and 8 are the supply; pins 3 and 5 are also the programming lines.</p>
<div class="row" style="align-items:flex-start;gap:24px">
<div>
  <div class="row" style="flex-direction:column;align-items:stretch;gap:6px;min-width:220px">
  ${k.roles.map((r, i) => `<button class="${st.role === r.id ? "" : "secondary"}" data-role="${r.id}" style="text-align:left">
    <span style="color:${COLORS[i % COLORS.length]}">■</span> ${esc(r.label)}: <b>${esc(st.pins[r.id] ?? "—")}</b>${r.optional ? ' <span class="muted">(optional)</span>' : ""}</button>`).join("")}
  </div>
  ${k.roles.find((r) => r.id === st.role)?.optional && st.pins[st.role] ? `<p><a id="clear">Don't use ${esc(k.roles.find((r) => r.id === st.role).label)}</a></p>` : ""}
  ${(k.options ?? []).map((o) => `<p><label>${esc(o.label)}<br><select data-opt="${o.id}">${o.values.map((v, i) => `<option value="${v}" ${String(st.opts[o.id]) === String(v) ? "selected" : ""}>${esc(o.names?.[i] ?? v)}</option>`).join("")}</select></label></p>`).join("")}
</div>
<svg viewBox="40 20 480 300" width="480" style="max-width:100%;color:var(--vscode-foreground)" id="chip">${chipSvg({ x0: 225, y0: 90, highlight, labels, clickable })}</svg>
</div>
${errors.map((e) => `<p class="bad">${esc(e)}</p>`).join("")}
${warnings.map((w) => `<p class="warn">⚠ ${esc(w)}</p>`).join("")}
<h3>Wiring</h3>
<table><tbody>${k.roles.filter((r) => st.pins[r.id]).map((r) => {
    const p = st.pins[r.id];
    const how = r.out ? `LED + 1 kΩ resistor from ${p} (pin ${PIN_NUM[p]}) to GND (pin 8)` : `push button from ${p} (pin ${PIN_NUM[p]}) to GND (pin 8)${PIN_USE[p].pullup ? "" : ", 10 kΩ from it to VDD (pin 1)"}`;
    return `<tr><th>${esc(r.label)}</th><td>${esc(how)}</td></tr>`;
  }).join("")}
<tr><th>Supply</th><td>VDD pin 1, GND pin 8, 100 nF between them (the programmer can power the chip)</td></tr></tbody></table>
<p class="row" style="margin-top:14px"><button class="secondary" id="back">Back</button><button id="next" ${errors.length ? "disabled" : ""}>Next</button></p>`;
}

function step3() {
  const k = kindOf();
  const code = generate(st.kind, st.pins, st.opts);
  return `<h1>${esc(k.title)}</h1>
<p class="muted">Step 3 of 3: name the project and choose where it lives.</p>
<p><label>Project name<br><input type="text" id="name" value="${esc(st.name)}" size="40"></label></p>
<p><label><input type="radio" name="where" value="browser" ${st.where === "browser" ? "checked" : ""}> In this browser <span class="muted">(kept in its storage; switch with FT60: Switch Project)</span></label><br>
<label><input type="radio" name="where" value="folder" ${st.where === "folder" ? "checked" : ""}> In an empty folder on this computer <span class="muted">(git, other editors and agents can use it)</span></label></p>
${st.error ? `<p class="bad">${esc(st.error)}</p>` : ""}
<p class="row"><button class="secondary" id="back">Back</button><button id="create" ${st.creating ? "disabled" : ""}>${st.creating ? "Creating…" : "Create project"}</button></p>
<h3>src/main.c</h3>
<div class="card hexdump">${esc(code)}</div>`;
}

function render() {
  app.innerHTML = st.step === 1 ? step1() : st.step === 2 ? step2() : step3();
  app.querySelectorAll("[data-kind]").forEach((e) => (e.onclick = () => { pickKind(e.dataset.kind); render(); }));
  app.querySelectorAll("[data-role]").forEach((e) => (e.onclick = () => { st.role = e.dataset.role; render(); }));
  app.querySelectorAll("[data-opt]").forEach((e) => (e.onchange = () => { st.opts[e.dataset.opt] = e.value; }));
  app.querySelectorAll(".pin").forEach((e) => (e.onclick = () => {
    const pin = NUM_PIN[e.dataset.pin];
    if (!pin) return;
    for (const [r, p] of Object.entries(st.pins)) if (p === pin && r !== st.role) delete st.pins[r];
    st.pins[st.role] = pin;
    const k = kindOf(), i = k.roles.findIndex((r) => r.id === st.role);
    const next = k.roles.slice(i + 1).find((r) => !st.pins[r.id] && !r.optional);
    if (next) st.role = next.id;
    render();
  }));
  const on = (id, f) => { const e = document.getElementById(id); if (e) e.onclick = f; };
  on("back", () => { st.step--; st.error = ""; render(); });
  on("next", () => { st.step = 3; render(); });
  on("clear", () => { delete st.pins[st.role]; render(); });
  const name = document.getElementById("name");
  if (name) name.oninput = () => (st.name = name.value);
  app.querySelectorAll("input[name=where]").forEach((e) => (e.onchange = () => (st.where = e.value)));
  on("create", () => {
    if (!/^[\w][\w .()-]{0,63}$/.test(st.name)) { st.error = "Project name: letters, digits, spaces, . ( ) - _ (up to 64)."; return render(); }
    st.error = ""; st.creating = true; render();
    vscode.postMessage({ type: "create", name: st.name, where: st.where, kind: st.kind, pins: st.pins, opts: st.opts,
      files: { "/src/main.c": generate(st.kind, st.pins, st.opts) } });
  });
}

addEventListener("message", ({ data: m }) => {
  if (m.type === "init") { st.projects = m.projects ?? []; render(); }
  else if (m.type === "failed") { st.creating = false; st.error = m.message; render(); }
});
render();
vscode.postMessage({ type: "ready" });
