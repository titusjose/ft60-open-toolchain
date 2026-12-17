// FT60: Welcome: what this is, and the first steps (create, build, wire, flash, read the chip).
import { PROGRAMMERS } from "./boards.js";
import { chipSvg } from "./diagram.js";

const vscode = acquireVsCodeApi();
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const app = document.getElementById("app");
const st = { vm: { state: "booting" }, prog: null, project: "", version: "", showOnStart: true };

function render() {
  const linux = st.vm.state === "ready" ? `<span class="ok">● ready</span>` : st.vm.state === "failed" || st.vm.state === "stopped" ? `<span class="bad">● ${esc(st.vm.state)}</span>` : `<span class="warn">● starting…</span>`;
  const prog = st.prog?.connected ? `<span class="ok">● ${esc(st.prog.label)}</span>` : `<span class="muted">● not connected</span>`;
  app.innerHTML = `
<div class="row" style="align-items:flex-start;gap:28px">
<div style="flex:1;min-width:320px">
  <h1>Open FT60F01X Development Environment</h1>
  <p class="muted">Version ${esc(st.version)} · open source (MIT) · runs entirely in this browser tab</p>
  <p>Write C for FMD's <b>FT60F01X</b> 8-bit microcontrollers (FT60F010A/011A/012A/013A; the SOP-8 FT60F011A-RB is the
  main target), build it with an open toolchain, and write it to the chip from the browser. Nothing is installed and
  nothing leaves your computer: the compiler runs on Linux compiled to WebAssembly inside this page.</p>
  <table>
  <tr><th>Linux (compiler)</th><td>${linux}</td></tr>
  <tr><th>Programmer</th><td>${prog}</td></tr>
  <tr><th>Project</th><td>${esc(st.project)}</td></tr>
  </table>
</div>
<svg viewBox="40 20 480 300" width="330" style="color:var(--vscode-foreground)">${chipSvg({ x0: 225, y0: 90 })}</svg>
</div>

<h2>Get started</h2>
<ol class="steps">
  <li><b>Make a project.</b> <a data-cmd="fmd.projectWizard">Open the project wizard</a>: choose an LED blink, a button, a breathing LED,
    a chaser, an EEPROM counter or a low-power blink, then click the pins on a drawing of the chip. Or start from an
    <a data-cmd="fmd.newProject">example</a>. The starter project (blink on PA2) is already open.</li>
  <li><b>Build.</b> <a data-cmd="fmd.build">Build</a> with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd>. Compiler errors appear in
    <i>Problems</i> and in the code. The result is <span class="mono">build/app.hex</span>.</li>
  <li><b>Wire a programmer.</b> <a data-cmd="fmd.connections">See the wiring</a> for your programmer: four wires, and for some probes
    one or two resistors.</li>
  <li><b>Connect it.</b> <a data-cmd="fmd.connectProgrammer">Connect the programmer</a>: the browser asks which device to use.</li>
  <li><b>Flash.</b> <a data-cmd="fmd.flash">Flash</a> with <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>U</kbd>, or press <kbd>F5</kbd> to build and flash.
    The <a data-cmd="fmd.programmer">Programmer page</a> also reads the chip's ID, configuration and EEPROM.</li>
</ol>

<h2>Supported programmers</h2>
<div class="grid">${PROGRAMMERS.map((p) => `<div class="card pick" data-conn="${p.id}"><h3>${esc(p.name)}</h3><p class="muted">${esc(p.status)}</p></div>`).join("")}</div>

<h2>Learn more</h2>
<div class="grid">
  <div class="card pick" data-cmd="fmd.docs"><h3>Documentation</h3><p class="muted">Every command, the toolchain, the chip, programming, troubleshooting.</p></div>
  <div class="card pick" data-cmd="fmd.newTerminal"><h3>Linux terminal</h3><p class="muted"><span class="mono">make</span>, <span class="mono">make dis</span>, <span class="mono">make sim</span>, <span class="mono">ft60cc</span>, python3: it is a real shell.</p></div>
  <div class="card pick" data-cmd="fmd.about"><h3>About</h3><p class="muted">Licenses, and what this is built from.</p></div>
</div>
<p style="margin-top:18px"><label><input type="checkbox" id="show" ${st.showOnStart ? "checked" : ""}> Show this page when the environment opens</label></p>`;
  app.querySelectorAll("[data-cmd]").forEach((e) => (e.onclick = (ev) => { ev.preventDefault(); vscode.postMessage({ type: "command", id: e.dataset.cmd }); }));
  app.querySelectorAll("[data-conn]").forEach((e) => (e.onclick = () => vscode.postMessage({ type: "connections", id: e.dataset.conn })));
  document.getElementById("show").onchange = (e) => vscode.postMessage({ type: "showOnStart", value: e.target.checked });
}

addEventListener("message", ({ data: m }) => {
  if (m.type === "state") Object.assign(st, m);
  render();
});
render();
vscode.postMessage({ type: "ready" });
