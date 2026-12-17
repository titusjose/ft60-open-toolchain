// FT60: Programmer: connect a programmer, read what the chip tells about itself (ID area, configuration words,
// EEPROM, flash) and write the project's HEX. The extension does the work (fmd.host.prog.* on the page).
const vscode = acquireVsCodeApi();
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const app = document.getElementById("app");
const st = { prog: null, chip: null, eeprom: null, busy: "", log: [], error: "", hex: null, settings: { kind: "dap", wiring: "swdio" } };
const KINDS = [
  { kind: "dap", wiring: "uart", label: "WCH-LinkE (CMSIS-DAP, TX powers the chip)" },
  { kind: "dap", wiring: "swdio", label: "DAPLink (CMSIS-DAP, default wiring)" },
  { kind: "dap", wiring: "nreset", label: "CMSIS-DAP with push-pull nRST" },
  { kind: "serial", wiring: null, label: "fmdprog firmware (ESP32-S3, Nano, CH32X033) on a serial port" },
];
const keyOf = (k) => `${k.kind}/${k.wiring ?? ""}`;
const send = (type, extra = {}) => vscode.postMessage({ type, ...extra });

function hexdump(bytes) {
  let s = "      " + [...Array(16).keys()].map((i) => i.toString(16).toUpperCase().padStart(2, " ")).join(" ") + "\n";
  for (let a = 0; a < bytes.length; a += 16) {
    const row = bytes.slice(a, a + 16);
    s += a.toString(16).toUpperCase().padStart(4, "0") + "  " + row.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ").padEnd(48) +
      "  " + row.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("") + "\n";
  }
  return s;
}

function chipCard(c) {
  if (!c) return `<p class="muted">Not read yet. <b>Read chip</b> enters programming mode and reads the ID area, the configuration words and the first flash words. It writes nothing.</p>`;
  const id = c.idArea;
  return `
<p>${c.answered ? `<span class="ok">● The chip answered</span>` : `<span class="bad">● No valid answer</span> (all 3FFF or 0000 means programming mode was not entered: check the wiring)`}
 <span class="muted">· ${c.ms} ms · ${esc(c.programmer?.label)}</span></p>
<table>
<tr><th>Device ID (0x201F)</th><td class="mono">${esc(c.devId)}</td></tr>
<tr><th>Core / family word (0x2016)</th><td class="mono">${esc(c.coreWord)} <span class="muted">(FMD's programmer accepts high byte 01 or 10)</span></td></tr>
<tr><th>Flash</th><td>${c.blank ? "blank (all 3FFF)" : `programmed <span class="muted mono">${esc(c.firstWords.slice(0, 8).join(" "))}…</span>`}</td></tr>
<tr><th>IDE checksum</th><td class="mono">${esc(c.checksum)} <span class="muted">(kept in bits 11..8 of UCFG0-3)</span></td></tr>
${c.vddSense !== null && c.vddSense !== undefined ? `<tr><th>VDD (seen on RST)</th><td>${c.vddSense ? "on" : "off"}</td></tr>` : ""}
</table>
<h3>Configuration (UCFG0-3 at 0x2000)</h3>
<p class="mono">${c.ucfg.map((w, i) => `UCFG${i} = ${esc(w)}`).join(" · ")}</p>
<table>${c.ucfgDecoded.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>
<h3>ID / calibration area (0x2010-0x201F, read-only)</h3>
<p class="mono">${id.slice(0, 8).join(" ")}<br>${id.slice(8).join(" ")}</p>
<p class="muted">Factory calibration lives here: the programmer never erases or writes it.</p>
<p class="row"><button class="secondary" id="copy">Copy as text</button></p>`;
}

function render() {
  const p = st.prog;
  const connected = p?.connected;
  const sel = keyOf(st.settings);
  app.innerHTML = `
<h1>Programmer</h1>
<p class="muted">Read the chip's ID and configuration, look at its EEPROM, and write your program. Wiring: <a id="wiring">Programmer Connections</a>.</p>
<div class="card">
  <div class="row">
    ${connected
      ? `<span class="ok">●</span> <b>${esc(p.label)}</b>${p.wiring ? ` <span class="badge">wiring ${esc(p.wiring)}</span>` : ""}
         ${p.probe ? `<span class="muted">${p.probe.exec ? "batched commands" : "one command per packet"}${p.probe.delayOk === false ? ", host-timed delays" : ""}</span>` : ""}
         <button class="secondary" id="disconnect">Disconnect</button>`
      : `<select id="kind">${KINDS.map((k) => `<option value="${keyOf(k)}" ${keyOf(k) === sel ? "selected" : ""}>${esc(k.label)}</option>`).join("")}</select>
         <button id="connect">Connect…</button>`}
    ${st.busy ? `<span class="muted">⏳ ${esc(st.busy)}</span>` : ""}
  </div>
  ${!connected ? `<p class="muted" style="margin-bottom:0">The browser asks which device to use (Chrome or Edge). For the WCH-LinkE it asks twice: the probe, then its serial port.</p>` : ""}
  ${st.error ? `<p class="bad">${esc(st.error)}</p>` : ""}
</div>
<h2>Chip</h2>
<div class="row"><button id="read" ${!connected || st.busy ? "disabled" : ""}>Read chip</button>
<button class="secondary" id="check" ${!connected || st.busy ? "disabled" : ""}>Check wiring</button></div>
<div class="card" style="margin-top:10px">${chipCard(st.chip)}</div>
<h2>Write the program</h2>
<p>Erases flash and configuration (never the calibration area), writes <span class="mono">${esc(st.hex?.path ?? "build/app.hex")}</span> and reads everything back to verify.
${st.hex ? (st.hex.exists ? `<span class="muted">(built ${esc(st.hex.when)})</span>` : `<span class="warn">Not built yet.</span>`) : ""}</p>
<div class="row"><button id="flash" ${!connected || st.busy ? "disabled" : ""}>Build and write</button>
<button class="secondary" id="flashOnly" ${!connected || st.busy || !st.hex?.exists ? "disabled" : ""}>Write without building</button>
<button class="secondary" id="readFlash" ${!connected || st.busy ? "disabled" : ""}>Read flash to build/readback.hex</button></div>
<h2>EEPROM (256 bytes)</h2>
<div class="row"><button class="secondary" id="ee" ${!connected || st.busy ? "disabled" : ""}>Read EEPROM</button>
<span class="muted">Address 0xFF is used by eeprom_init().</span></div>
${st.eeprom ? `<div class="card hexdump" style="margin-top:10px">${esc(hexdump(st.eeprom))}</div>` : ""}
<h2>Log</h2>
<div class="log">${esc(st.log.slice(-40).join("\n")) || "—"}</div>
<h3>Programmer log (connection steps and the commands sent)</h3>
<div class="log">${esc((st.hostLog ?? []).slice(-60).join("\n")) || "—"}</div>`;
  const on = (id, f) => { const e = document.getElementById(id); if (e) e.onclick = f; };
  on("wiring", () => send("command", { id: "fmd.connections" }));
  on("connect", () => { const [kind, wiring] = document.getElementById("kind").value.split("/"); st.error = ""; send("connect", { kind, wiring: wiring || undefined }); });
  on("disconnect", () => send("disconnect"));
  on("read", () => send("readChip"));
  on("check", () => send("check"));
  on("flash", () => send("flash", { build: true }));
  on("flashOnly", () => send("flash", { build: false }));
  on("readFlash", () => send("readFlash"));
  on("ee", () => send("readEeprom"));
  on("copy", () => send("copy", { text: chipText(st.chip) }));
}

function chipText(c) {
  return [
    `Device ID (0x201F): ${c.devId}`, `Core word (0x2016): ${c.coreWord}`, `UCFG0-3: ${c.ucfg.join(" ")}`,
    ...c.ucfgDecoded.map(([k, v]) => `  ${k}: ${v}`), `ID area 0x2010: ${c.idArea.join(" ")}`, `Flash: ${c.blank ? "blank" : "programmed"}`,
  ].join("\n");
}

addEventListener("message", ({ data: m }) => {
  if (m.type === "state") { st.prog = m.prog; if (m.settings) st.settings = m.settings; if (m.hex) st.hex = m.hex; if (m.hostLog) st.hostLog = m.hostLog; }
  else if (m.type === "busy") st.busy = m.text;
  else if (m.type === "chip") { st.chip = m.chip; st.error = ""; }
  else if (m.type === "eeprom") st.eeprom = m.bytes;
  else if (m.type === "log") st.log.push(m.text);
  else if (m.type === "error") { st.error = m.text; st.log.push("error: " + m.text); }
  render();
});
render();
send("ready");
