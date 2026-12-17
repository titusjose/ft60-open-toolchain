// FT60: Programmer Connections: how to wire each supported programmer to the FT60F011A-RB, drawn.
import { PROGRAMMERS, SOP8, repoUrl } from "./boards.js";
import { wiringSvg } from "./diagram.js";

const vscode = acquireVsCodeApi();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const app = document.getElementById("app");
// repository paths in the texts (programmer/..., docs/*.md, examples/...) become links to the file on GitHub
const linked = (t) => esc(t).replace(/\b((?:programmer|examples|tools|sdk)\/[\w./-]*[\w/]|docs\/[\w.-]+\.md)/g,
  (p) => `<a data-url="${esc(repoUrl(p.replace(/\/$/, "")))}" title="Open on GitHub">${p}</a>`);
let current = vscode.getState()?.id ?? PROGRAMMERS[0].id;

function render() {
  const p = PROGRAMMERS.find((x) => x.id === current) ?? PROGRAMMERS[0];
  vscode.setState({ id: p.id });
  const pinName = (n) => { const q = SOP8.find((x) => x.pin === n); return `${n} (${q.name}${q.alt ? "/" + q.alt : ""})`; };
  app.innerHTML = `
<h1>Programmer connections</h1>
<p class="muted">How to wire each supported programmer to the FT60F011A-RB (SOP-8). Four wires plus, for some probes, one or two resistors.
Pin 1 of the chip is next to the dot (or notch) on its body.</p>
<div class="tabs">${PROGRAMMERS.map((x) => `<button data-id="${x.id}" class="${x.id === p.id ? "on" : ""}">${esc(x.name.split(" (")[0])}</button>`).join("")}</div>
<h2 style="margin-top:0">${esc(p.name)}</h2>
<p><span class="badge">${esc(p.status)}</span></p>
<div class="card" style="padding:10px">${wiringSvg(p)}</div>
${p.pinsNote ? `<p class="muted">${linked(p.pinsNote)}</p>` : ""}
<h3>Connections</h3>
<table><thead><tr><th>Programmer pin</th><th>Through</th><th>Chip pin</th><th>What it does</th></tr></thead><tbody>
${p.wires.map((w) => `<tr><td class="mono"><span style="color:${w.color === "#1a202c" ? "inherit" : w.color}">■</span> ${esc(w.from)}</td><td>${w.via ? esc(w.via.value) + " resistor" : "wire"}</td><td>${esc(pinName(w.to))}</td><td class="muted">${esc(w.why)}</td></tr>`).join("")}
${(p.extra ?? []).map((e) => `<tr><td class="muted">(on the board)</td><td>${esc(e.value)} ${e.part}</td><td>${esc(pinName(e.from))} to ${esc(pinName(e.to))}</td><td class="muted">${esc(e.why)}</td></tr>`).join("")}
</tbody></table>
<h3>Steps</h3>
<ol class="steps">${p.steps.map((s) => `<li>${linked(s)}</li>`).join("")}</ol>
${p.notes.length ? `<h3>Notes</h3><ul>${p.notes.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : ""}
<p class="row" style="margin-top:16px">
  <button id="use">Use this programmer and connect</button>
  <button id="prog" class="secondary">Open the Programmer page</button>
  <span class="muted">In the IDE: ${esc(p.setting.label)}</span>
</p>`;
  app.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => { current = b.dataset.id; render(); }));
  app.querySelectorAll("a[data-url]").forEach((e) => (e.onclick = (ev) => { ev.preventDefault(); vscode.postMessage({ type: "open", url: e.dataset.url }); }));
  document.getElementById("use").onclick = () => vscode.postMessage({ type: "use", setting: p.setting });
  document.getElementById("prog").onclick = () => vscode.postMessage({ type: "command", id: "fmd.programmer" });
}

addEventListener("message", ({ data }) => {
  if (data?.type === "show" && PROGRAMMERS.some((x) => x.id === data.id)) { current = data.id; render(); }
});
render();
vscode.postMessage({ type: "ready" });
