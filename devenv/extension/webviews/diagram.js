// SVG drawings: the SOP-8 package (with selectable pins, for the wizard) and a programmer wired to it.
import { SOP8 } from "./boards.js";

const NS = "http://www.w3.org/2000/svg";
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// near-black wires (ground) would vanish on a dark theme: draw them in the text colour
const wireColor = (c) => (/^#(1a202c|000|000000)$/i.test(c) ? "currentColor" : c);

/** Chip geometry for an SOP-8 whose body's left edge is at x0, first pin row at y0. */
export function chipGeometry(x0, y0, pitch = 56) {
  const body = { x: x0, y: y0 - 34, w: 110, h: pitch * 3 + 68 };
  const pins = {};
  for (const p of SOP8) {
    const i = p.side === "L" ? p.pin - 1 : 8 - p.pin;
    const y = y0 + i * pitch;
    pins[p.pin] = p.side === "L" ? { ...p, y, x: x0 - 22, tip: x0 - 22 } : { ...p, y, x: x0 + body.w + 22, tip: x0 + body.w + 22 };
  }
  return { body, pins };
}

/** The package as SVG markup. opts: {x0, y0, highlight: {pin: colour}, labels: {pin: text}, clickable: Set(pin)} */
export function chipSvg({ x0, y0, highlight = {}, labels = {}, clickable = new Set(), title = "FT60F011A-RB" }) {
  const { body, pins } = chipGeometry(x0, y0);
  let s = `<rect x="${body.x}" y="${body.y}" width="${body.w}" height="${body.h}" rx="6" fill="#2d3748" stroke="#4a5568"/>
<circle cx="${body.x + 16}" cy="${body.y + 16}" r="5" fill="#718096"/>
<text x="${body.x + body.w / 2}" y="${body.y + body.h / 2 - 6}" text-anchor="middle" font-size="12" font-weight="600" style="fill:#e2e8f0">${esc(title)}</text>
<text x="${body.x + body.w / 2}" y="${body.y + body.h / 2 + 12}" text-anchor="middle" font-size="11" style="fill:#a0aec0">SOP-8</text>`;
  for (const p of Object.values(pins)) {
    const left = p.side === "L";
    const x1 = left ? body.x : body.x + body.w;
    const hl = highlight[p.pin];
    const cls = clickable.has(p.pin) ? ` class="pin" data-pin="${p.pin}" style="cursor:pointer"` : "";
    s += `<g${cls}>
<rect x="${left ? p.tip : x1}" y="${p.y - 7}" width="22" height="14" rx="2" fill="${hl ?? "#a0aec0"}" stroke="${hl ? "#fff" : "none"}"/>
<text x="${left ? body.x + 10 : x1 - 10}" y="${p.y + 4}" font-size="11" text-anchor="${left ? "start" : "end"}" style="fill:#e2e8f0">${p.pin}</text>
<text x="${left ? p.tip - 6 : p.tip + 6}" y="${p.y - 10}" font-size="12" font-weight="600" text-anchor="${left ? "end" : "start"}">${esc(p.name)}</text>
${p.alt ? `<text x="${left ? p.tip - 6 : p.tip + 6}" y="${p.y + 20}" font-size="10" class="muted" text-anchor="${left ? "end" : "start"}">${esc(p.alt)}</text>` : ""}
${labels[p.pin] ? `<text x="${left ? p.tip - 6 : p.tip + 6}" y="${p.y + 4}" font-size="11" font-weight="600" text-anchor="${left ? "end" : "start"}" style="fill:${hl ?? "currentColor"}" dx="${left ? -40 : 40}">${esc(labels[p.pin])}</text>` : ""}
</g>`;
  }
  return s;
}

function resistor(x, y, label, vertical = false) {
  if (vertical) {
    return `<rect x="${x - 6}" y="${y - 18}" width="12" height="36" rx="2" fill="var(--vscode-editor-background)" stroke="currentColor" stroke-width="1.5"/>
<text x="${x - 10}" y="${y + 4}" font-size="11" text-anchor="end">${esc(label)}</text>`;
  }
  return `<rect x="${x - 18}" y="${y - 6}" width="36" height="12" rx="2" fill="var(--vscode-editor-background)" stroke="currentColor" stroke-width="1.5"/>
<text x="${x}" y="${y - 10}" font-size="11" text-anchor="middle">${esc(label)}</text>`;
}
function capacitor(x, y, label) {
  return `<rect x="${x - 6}" y="${y - 10}" width="12" height="20" fill="var(--vscode-editor-background)" stroke="none"/>
<path d="M${x - 4} ${y - 10}V${y + 10}M${x + 4} ${y - 10}V${y + 10}" stroke="currentColor" stroke-width="2"/>
<text x="${x}" y="${y - 14}" font-size="11" text-anchor="middle">${esc(label)}</text>`;
}

/** A programmer (box with its header pins) wired to the chip. Returns SVG markup with its own viewBox. */
export function wiringSvg(prog) {
  const PX = 20, PW = 150, PY = 70, PP = 34;
  const used = new Set(prog.wires.map((w) => w.from));
  // a name can appear twice on a header (GND): wires use its first row
  const pinY = {};
  prog.pins.forEach((n, i) => { if (!(n in pinY)) pinY[n] = PY + i * PP; });
  const x0 = 520, y0 = 110;
  const { body, pins } = chipGeometry(x0, y0);
  const bottom = Math.max(body.y + body.h, PY + prog.pins.length * PP) + 30;
  let s = "";
  // programmer
  s += `<rect x="${PX}" y="${PY - 34}" width="${PW}" height="${prog.pins.length * PP + 20}" rx="6" fill="none" stroke="currentColor" stroke-opacity=".5"/>
<text x="${PX + 10}" y="${PY - 16}" font-size="12" font-weight="600">${esc(prog.name.split(" (")[0].split(" with ")[0])}</text>`;
  prog.pins.forEach((n, i) => {
    const y = PY + i * PP, on = used.has(n) && pinY[n] === y;
    s += `<rect x="${PX + PW - 12}" y="${y - 6}" width="12" height="12" rx="2" fill="${on ? "#ecc94b" : "#718096"}"/>
<text x="${PX + PW - 18}" y="${y + 4}" font-size="12" text-anchor="end" ${on ? 'font-weight="600"' : 'class="muted"'}>${esc(n)}</text>`;
  });
  // wires
  let lane = 0, under = 0;
  const parts = [];
  const perPin = {};
  // wires with a part first, so a plain wire to the same pin takes the straight line and the part's wire runs
  // just below it, joining at the pin (otherwise the part would seem to sit on both wires)
  const sorted = [...prog.wires].sort((a, b) => (a.to === b.to ? (a.via ? 1 : 0) - (b.via ? 1 : 0) : pinY[a.from] - pinY[b.from]));
  for (const w of sorted) {
    const c = wireColor(w.color);
    const y1 = pinY[w.from], p = pins[w.to];
    const sx = PX + PW;
    const k = (perPin[w.to] = (perPin[w.to] ?? -1) + 1);
    let d;
    if (p.side === "L") {
      const lx = 210 + lane++ * 26;
      const yy = p.y + k * 20, jx = p.tip - 14;
      d = k ? `M${sx} ${y1}H${lx}V${yy}H${jx}V${p.y}H${p.tip}` : `M${sx} ${y1}H${lx}V${p.y}H${p.tip}`;
      if (w.via) parts.push(resistor(lx + (jx - lx) / 2 + (lane % 2 ? -18 : 18), yy, w.via.value));
    } else {
      const lx = 210 + lane++ * 26, ly = bottom + under * 22, rx = body.x + body.w + 60 + under * 22;
      under++;
      d = `M${sx} ${y1}H${lx}V${ly}H${rx}V${p.y}H${p.tip}`;
      if (w.via) parts.push(resistor(lx + 120, ly, w.via.value));
    }
    s += `<path d="${d}" fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round"/>`;
    s += `<circle cx="${p.tip}" cy="${p.y}" r="3.5" fill="${c}"/>`;
  }
  // parts between chip pins
  let top = body.y - 26;
  for (const e of prog.extra ?? []) {
    const a = pins[e.from], b = pins[e.to];
    if (a.side === b.side) {
      // beside the pin labels, joined to both pins' wires (same nets) with junction dots
      const x = a.side === "L" ? a.tip - 58 : a.tip + 58;
      s += `<path d="M${a.tip} ${a.y}H${x}V${b.y}H${b.tip}" fill="none" stroke="currentColor" stroke-width="1.5"/>
<circle cx="${x}" cy="${a.y}" r="3" fill="currentColor"/><circle cx="${x}" cy="${b.y}" r="3" fill="currentColor"/>`;
      parts.push(e.part === "resistor" ? resistor(x, (a.y + b.y) / 2, e.value, true) : capacitor(x, (a.y + b.y) / 2, e.value));
    } else {
      const xa = a.side === "L" ? a.tip + 10 : a.tip - 10, xb = b.side === "L" ? b.tip + 10 : b.tip - 10;
      s += `<path d="M${xa} ${a.y}V${top}H${xb}V${b.y}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="${e.part === "capacitor" ? "0" : "0"}"/>`;
      parts.push(e.part === "resistor" ? resistor((xa + xb) / 2, top, e.value) : capacitor((xa + xb) / 2, top, e.value));
      top -= 24;
    }
  }
  s += parts.join("");
  s += chipSvg({ x0, y0, highlight: Object.fromEntries(prog.wires.map((w) => [w.to, "#ecc94b"])) });
  const h = bottom + under * 22 + 20, wdt = body.x + body.w + 80 + under * 22;
  return `<svg xmlns="${NS}" viewBox="0 ${Math.min(0, top - 30)} ${Math.max(wdt, 760)} ${h - Math.min(0, top - 30)}" width="100%" style="max-width:900px;color:var(--vscode-foreground)" role="img" aria-label="${esc(prog.name)} wiring">${s}</svg>`;
}
