// FT60F01X (unkernel): the VS Code side of the Open FT60F01X Development Environment. It runs in VS Code's web worker
// extension host and talks to the page (which owns the Linux VM, the workspace and the programmer on WebUSB /
// WebHID / Web Serial) through the "fmd.host.*" workbench commands that app/bridge.js registers.
// Structure adapted from the PY32 Development Environment (same author, MIT).
const vscode = require("vscode");

const WS = "/workspace";
const host = (cmd, ...args) => vscode.commands.executeCommand("fmd.host." + cmd, ...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errMsg = (e) => String(e?.message ?? e).replace(/^Error:\s*/, "");
const cancelled = (e) => /abort|cancel|NotFoundError|No device selected|no probe chosen|No port selected/i.test(errMsg(e));
let extensionUri;

// ---- base64 (the bridge is a JSON channel) ----------------------------------------
function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---- state shared with the page ----------------------------------------------------
const state = {
  vm: { state: "booting", detail: "" },
  info: undefined,
  prog: { connected: false },
  chip: null,
  readyWaiters: [],
};
const onState = new vscode.EventEmitter();

function vmReady() {
  if (state.vm.state === "ready") return Promise.resolve();
  if (state.vm.state === "failed" || state.vm.state === "stopped") return Promise.reject(new Error(`Linux is not running: ${state.vm.detail}`));
  return new Promise((resolve, reject) => state.readyWaiters.push({ resolve, reject }));
}

function setVm(vm) {
  state.vm = { state: vm.state, detail: vm.detail || "" };
  if (vm.state === "ready") state.readyWaiters.splice(0).forEach((w) => w.resolve());
  if (vm.state === "failed" || vm.state === "stopped") state.readyWaiters.splice(0).forEach((w) => w.reject(new Error(vm.detail)));
  onState.fire();
}

// ---- file system: fmd:/workspace/... -> the page's workspace ---------------------------
function fsErr(e, uri) {
  const m = String(e && e.message ? e.message : e);
  if (/ENOENT/.test(m)) return vscode.FileSystemError.FileNotFound(uri);
  if (/EEXIST/.test(m)) return vscode.FileSystemError.FileExists(uri);
  if (/ENOTDIR/.test(m)) return vscode.FileSystemError.FileNotADirectory(uri);
  if (/EISDIR/.test(m)) return vscode.FileSystemError.FileIsADirectory(uri);
  if (/EACCES|EPERM|EROFS/.test(m)) return vscode.FileSystemError.NoPermissions(uri);
  return new vscode.FileSystemError(m);
}
const ftype = (t) => (t === "dir" ? vscode.FileType.Directory : t === "symlink" ? vscode.FileType.SymbolicLink : vscode.FileType.File);
const fmdUri = (p) => vscode.Uri.from({ scheme: "fmd", path: p });

class FmdFs {
  constructor() {
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeFile = this._emitter.event;
  }
  watch() {
    return new vscode.Disposable(() => {});
  }
  async stat(uri) {
    let s;
    try { s = await host("fs.stat", uri.path); } catch (e) { throw fsErr(e, uri); }
    if (!s) throw vscode.FileSystemError.FileNotFound(uri);
    return { type: ftype(s.type), ctime: s.ctime, mtime: s.mtime, size: s.size };
  }
  async readDirectory(uri) {
    try { return (await host("fs.readdir", uri.path)).map(([n, t]) => [n, ftype(t)]); } catch (e) { throw fsErr(e, uri); }
  }
  async createDirectory(uri) {
    try { await host("fs.mkdir", uri.path); } catch (e) { throw fsErr(e, uri); }
    this._fire(vscode.FileChangeType.Created, uri);
  }
  async readFile(uri) {
    try { return fromB64(await host("fs.readFile", uri.path)); } catch (e) { throw fsErr(e, uri); }
  }
  async writeFile(uri, content, options) {
    try { await host("fs.writeFile", uri.path, toB64(content), { create: options.create, overwrite: options.overwrite }); } catch (e) { throw fsErr(e, uri); }
    this._fire(vscode.FileChangeType.Changed, uri);
  }
  async delete(uri, options) {
    try { await host("fs.delete", uri.path, !!options.recursive); } catch (e) { throw fsErr(e, uri); }
    this._fire(vscode.FileChangeType.Deleted, uri);
  }
  async rename(oldUri, newUri, options) {
    try { await host("fs.rename", oldUri.path, newUri.path, !!options.overwrite); } catch (e) { throw fsErr(e, oldUri); }
    this._fire(vscode.FileChangeType.Deleted, oldUri);
    this._fire(vscode.FileChangeType.Created, newUri);
  }
  // quick open (proposed API fileSearchProvider, enabled by the page's product configuration)
  async provideFileSearchResults(query, options) {
    const files = await host("fs.listFiles");
    const q = (query.pattern || "").toLowerCase();
    const out = [];
    for (const p of files) {
      if (q && !fuzzy(p.toLowerCase(), q)) continue;
      out.push(fmdUri(p));
      if (options.maxResults && out.length >= options.maxResults) break;
    }
    return out;
  }
  _fire(type, uri) {
    this._emitter.fire([{ type, uri }]);
  }
  // changes made inside Linux (compiler output, the shell)
  guestChanged(ev) {
    const events = [];
    const add = (type, p) => p && events.push({ type, uri: fmdUri(p) });
    const parent = (p) => p.slice(0, p.lastIndexOf("/")) || "/";
    switch (ev.change) {
      case "create": case "mkdir": case "symlink":
        add(vscode.FileChangeType.Created, ev.path); add(vscode.FileChangeType.Changed, parent(ev.path)); break;
      case "remove":
        add(vscode.FileChangeType.Deleted, ev.path); add(vscode.FileChangeType.Changed, parent(ev.path)); break;
      case "rename":
        add(vscode.FileChangeType.Deleted, ev.path); add(vscode.FileChangeType.Created, ev.to);
        add(vscode.FileChangeType.Changed, parent(ev.path)); add(vscode.FileChangeType.Changed, parent(ev.to)); break;
      default:
        add(vscode.FileChangeType.Changed, ev.path);
    }
    if (events.length) this._emitter.fire(events);
  }
}

function fuzzy(s, q) {
  let i = 0;
  for (const ch of s) if (ch === q[i] && ++i === q.length) return true;
  return q.length === 0;
}

// ---- terminals: guest programs on a pty ---------------------------------------------------
const terms = new Map(); // host pty id -> GuestPty

class GuestPty {
  /** opts: {cmd?, title, keepOpen?, banner?, onOutput?(text), onExit?(code)} */
  constructor(opts) {
    this.opts = opts;
    this.writeEmitter = new vscode.EventEmitter();
    this.closeEmitter = new vscode.EventEmitter();
    this.onDidWrite = this.writeEmitter.event;
    this.onDidClose = this.closeEmitter.event;
    this.id = undefined;
    this.pending = [];
    this.ended = false;
  }
  async open(dims) {
    if (this.opts.banner) this.writeEmitter.fire(`\x1b[2m${this.opts.banner}\x1b[0m\r\n`);
    try {
      if (state.vm.state !== "ready") {
        this.writeEmitter.fire("\x1b[2mWaiting for Linux to boot…\x1b[0m\r\n");
        await vmReady();
      }
      this.id = await host("term.open", { cmd: this.opts.cmd, cols: dims?.columns ?? 100, rows: dims?.rows ?? 30, env: this.opts.env });
      terms.set(this.id, this);
      for (const d of this.pending.splice(0)) host("term.write", this.id, d);
    } catch (e) {
      this.writeEmitter.fire(`\x1b[31m${errMsg(e)}\x1b[0m\r\n`);
      this.exited(null);
    }
  }
  handleInput(data) {
    if (this.ended) { if (this.opts.keepOpen) this.closeEmitter.fire(); return; }
    if (this.id === undefined) this.pending.push(data);
    else host("term.write", this.id, data);
  }
  setDimensions(d) {
    if (this.id !== undefined) host("term.resize", this.id, d.columns, d.rows);
  }
  close() {
    if (this.id !== undefined && !this.ended) host("term.close", this.id);
  }
  interrupt() {
    if (this.id !== undefined && !this.ended) host("term.kill", this.id, "SIGINT");
  }
  data(text) {
    this.writeEmitter.fire(text);
    this.opts.onOutput?.(text);
  }
  exited(code) {
    if (this.ended) return;
    this.ended = true;
    terms.delete(this.id);
    Promise.resolve(this.opts.onExit?.(code)).catch(() => {}).finally(() => this.#finish(code));
  }
  #finish(code) {
    if (this.opts.keepOpen) {
      const ok = code === 0;
      this.writeEmitter.fire(`\r\n\x1b[${ok ? "32" : "31"}m${this.opts.title}: ${ok ? "done" : code === null ? "stopped" : "failed (exit " + code + ")"}\x1b[0m \x1b[2m(press any key to close)\x1b[0m\r\n`);
    } else {
      this.closeEmitter.fire(code ?? undefined);
    }
  }
}

function openShell(name = "bash") {
  const pty = new GuestPty({ title: name });
  const t = vscode.window.createTerminal({ name, pty, iconPath: new vscode.ThemeIcon("terminal-bash") });
  t.show();
  return t;
}

// ---- tasks: make in a terminal, with diagnostics -------------------------------------------
const diagnostics = vscode.languages.createDiagnosticCollection("fmd");
let current; // {terminal, pty, promise, title}

function cfg() {
  const c = vscode.workspace.getConfiguration("fmd");
  const makeArgs = c.get("makeArgs", "");
  return {
    kind: c.get("programmer.kind", "dap"),
    wiring: c.get("programmer.wiring", "swdio"),
    baud: c.get("programmer.baud", 115200),
    makeArgs,
    name: /(?:^|\s)NAME=(\S+)/.exec(makeArgs)?.[1] ?? "app",
  };
}
const hexPath = () => `${WS}/build/${cfg().name}.hex`;

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
/** SDCC messages: "src/main.c:12: error 20: Undefined identifier 'x'", "main.c:5: syntax error: token -> '}' ; column 1",
 *  "src/main.c:7: warning 112: function 'f' implicit declaration". */
function parseSdcc(text) {
  const byFile = new Map();
  const re = /^(.+?\.[ch]):(\d+):\s+(?:(error|warning)\s*\d*:\s*(.*)|(syntax error):?\s*(.*))$/;
  for (const raw of text.replace(ANSI, "").split(/\r?\n/)) {
    const m = re.exec(raw.trim());
    if (!m) continue;
    let [, file, line, sev, msg, syn, synMsg] = m;
    if (syn) { sev = "error"; msg = "syntax error " + (synMsg ?? ""); }
    if (file.startsWith("/")) { if (!file.startsWith(WS + "/")) continue; } // SDK headers in the image
    else file = WS + "/" + file.replace(/^\.\//, "");
    const col = /column (\d+)/.exec(msg)?.[1];
    const range = new vscode.Range(+line - 1, col ? +col - 1 : 0, +line - 1, col ? +col : 1000);
    const d = new vscode.Diagnostic(range, msg.trim(), sev === "warning" ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
    d.source = "sdcc";
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(d);
  }
  return byFile;
}

async function run(title, cmd, { diagnose = false } = {}) {
  await vscode.workspace.saveAll(false);
  if (current && !current.pty.ended) {
    const pick = await vscode.window.showWarningMessage(`"${current.title}" is still running.`, "Stop it", "Cancel");
    if (pick !== "Stop it") return false;
    current.pty.interrupt();
    await current.promise;
  }
  if (current) current.terminal.dispose();
  let out = "";
  let resolveDone;
  const promise = new Promise((r) => (resolveDone = r));
  const pty = new GuestPty({
    title,
    cmd: `printf '\\033[1;36m$ %s\\033[0m\\n' "${cmd.replace(/["\\$`]/g, "\\$&")}"; ${cmd}`,
    keepOpen: true,
    onOutput: (t) => { if (out.length < 4e6) out += t; },
    onExit: (code) => resolveDone(code),
  });
  const terminal = vscode.window.createTerminal({ name: `FT60: ${title}`, pty, iconPath: new vscode.ThemeIcon("tools") });
  current = { terminal, pty, promise, title };
  terminal.show(true);
  const code = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `FT60: ${title}…` }, () => promise);
  if (diagnose) {
    diagnostics.clear();
    for (const [file, ds] of parseSdcc(out)) diagnostics.set(fmdUri(file), ds);
  }
  return code === 0;
}

const build = () => run("Build", `make ${cfg().makeArgs}`.trim(), { diagnose: true });

/** Write a text file in the workspace (creating its directory). */
async function writeWs(rel, text) {
  const p = `${WS}/${rel}`;
  const dir = p.slice(0, p.lastIndexOf("/"));
  if (!(await host("fs.stat", dir))) await host("fs.mkdir", dir);
  await host("fs.writeFile", p, toB64(new TextEncoder().encode(text)), { create: true, overwrite: true });
}

// ---- the programmer ------------------------------------------------------------------------------
const PROGRAMMER_CHOICES = [
  { kind: "dap", wiring: "uart", label: "$(plug) WCH-LinkE / WCH-LinkE-Mini", description: "CMSIS-DAP; TX powers the chip, data on SWDIO", conn: "wch-linke" },
  { kind: "dap", wiring: "swdio", label: "$(plug) DAPLink", description: "CMSIS-DAP, default wiring: SWDIO powers the chip, data on nRST", conn: "daplink" },
  { kind: "dap", wiring: "nreset", label: "$(plug) CMSIS-DAP with push-pull nRST", description: "nRST powers the chip, data on SWDIO", conn: "dap-pushpull" },
  { kind: "serial", label: "$(terminal) fmdprog firmware", description: "ESP32-S3, Arduino Nano or CH32X033 board, on a serial port", conn: "esp32s3" },
];

async function connectProgrammer(preset) {
  let choice = preset;
  if (!choice) {
    const c = cfg();
    const used = vscode.workspace.getConfiguration("fmd").inspect("programmer.kind")?.globalValue !== undefined;
    const items = PROGRAMMER_CHOICES.map((x) => ({ ...x, detail: used && x.kind === c.kind && (x.kind === "serial" || x.wiring === c.wiring) ? "last used" : undefined }));
    items.sort((a, b) => (b.detail ? 1 : 0) - (a.detail ? 1 : 0));
    items.push({ label: "", kind: vscode.QuickPickItemKind.Separator }, { label: "$(type-hierarchy) How do I wire it?", id: "wiring" });
    const pick = await vscode.window.showQuickPick(items, { title: "Connect a programmer", placeHolder: "Which programmer is wired to the chip?" });
    if (!pick) return false;
    if (pick.id === "wiring") { openConnections(); return false; }
    choice = pick;
  }
  try {
    const st = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Connecting the programmer… (choose it in the browser's dialog)" }, () =>
      host("prog.connect", { kind: choice.kind, wiring: choice.wiring, baud: cfg().baud }));
    state.prog = st;
    onState.fire();
    const conf = vscode.workspace.getConfiguration("fmd");
    await conf.update("programmer.kind", choice.kind, vscode.ConfigurationTarget.Global);
    if (choice.wiring) await conf.update("programmer.wiring", choice.wiring, vscode.ConfigurationTarget.Global);
    vscode.window.setStatusBarMessage(`$(plug) ${st.label} connected`, 5000);
    return true;
  } catch (e) {
    if (!cancelled(e)) {
      const pick = await vscode.window.showErrorMessage(`Programmer: ${errMsg(e)}`, "Show wiring", "Retry");
      if (pick === "Show wiring") openConnections(choice.conn);
      if (pick === "Retry") return connectProgrammer(choice);
    }
    return false;
  }
}

async function ensureProgrammer() {
  if (state.prog?.connected) return true;
  return connectProgrammer();
}

async function flash({ buildFirst = false } = {}) {
  if (buildFirst && !(await build())) return false;
  const p = hexPath();
  if (!(await host("fs.stat", p))) {
    const pick = await vscode.window.showInformationMessage(`No ${p.slice(WS.length + 1)} yet. Build first?`, "Build and Flash");
    if (pick !== "Build and Flash" || !(await build())) return false;
  }
  if (!(await ensureProgrammer())) return false;
  try {
    const rep = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Writing the chip", cancellable: false }, (progress) => {
      progressSink = (m) => progress.report({ message: m });
      return host("prog.write", p);
    });
    progressSink = null;
    panelPost(programmerPanel, { type: "log", text: `wrote ${rep.words} words in ${rep.ms} ms: flash ${rep.flashOk ? "OK" : "FAILED"}, UCFG ${rep.ucfgOk ? "OK" : "FAILED"}` });
    if (rep.flashOk && rep.ucfgOk) {
      vscode.window.showInformationMessage(`Flashed ${rep.words} words and verified (${(rep.ms / 1000).toFixed(1)} s). The chip runs the program once the programmer releases it.`);
      return true;
    }
    vscode.window.showErrorMessage(`Verify failed: flash ${rep.flashOk ? "OK" : `bad at ${(rep.flashBad ?? []).slice(0, 6).map((a) => "0x" + a.toString(16)).join(" ")}`}, UCFG ${rep.ucfgOk ? "OK" : "read " + (rep.ucfgRead ?? []).map((x) => x.toString(16)).join(" ")}. Check the wiring and supply.`);
  } catch (e) {
    progressSink = null;
    const pick = await vscode.window.showErrorMessage(`Flash: ${errMsg(e)}`, "Check Wiring", "Show wiring");
    if (pick === "Check Wiring") vscode.commands.executeCommand("fmd.checkWiring");
    if (pick === "Show wiring") openConnections();
  }
  return false;
}
let progressSink = null;

async function readChip({ quiet = false } = {}) {
  if (!(await ensureProgrammer())) return null;
  try {
    const chip = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: "Reading the chip…" }, () => host("prog.readChip"));
    state.chip = chip;
    onState.fire();
    panelPost(programmerPanel, { type: "chip", chip });
    if (!chip.answered && !quiet) {
      const pick = await vscode.window.showWarningMessage("The chip did not answer (ID area all 3FFF or 0000): programming mode was not entered.", "Show wiring");
      if (pick) openConnections();
    }
    return chip;
  } catch (e) {
    if (!quiet) vscode.window.showErrorMessage(`Read chip: ${errMsg(e)}`);
    panelPost(programmerPanel, { type: "error", text: errMsg(e) });
    return null;
  }
}

// ---- webviews ------------------------------------------------------------------------------
function webviewHtml(webview, script, title) {
  const uri = (f) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "webviews", f)).toString(true);
  const origin = new URL(uri(script)).origin;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${origin} data:; style-src ${origin} 'unsafe-inline'; script-src ${origin};">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${uri("common.css")}"><title>${title}</title></head>
<body><div id="app"></div><script type="module" src="${uri(script)}"></script></body></html>`;
}

function openPanel(type, title, script, onMessage) {
  const panel = vscode.window.createWebviewPanel(type, title, vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [extensionUri] });
  panel.iconPath = vscode.Uri.joinPath(extensionUri, "media", "chip-tab.svg");
  panel.webview.html = webviewHtml(panel.webview, script, title);
  panel.webview.onDidReceiveMessage(async (m) => {
    if (m.type === "command") return vscode.commands.executeCommand(m.id);
    if (m.type === "open" && /^https:\/\/github\.com\/titusjose\/ft60-open-toolchain\//.test(m.url)) return vscode.env.openExternal(vscode.Uri.parse(m.url));
    try { await onMessage(m, panel); } catch (e) { console.error("[fmd]", e); }
  });
  return panel;
}
const panelPost = (panel, msg) => panel?.webview.postMessage(msg);

let programmerPanel;
async function hexInfo() {
  const s = await host("fs.stat", hexPath()).catch(() => null);
  return { path: hexPath().slice(WS.length + 1), exists: !!s, when: s ? new Date(s.mtime).toLocaleString() : null };
}
async function programmerPost() {
  if (!programmerPanel) return;
  const c = cfg();
  const hostLog = await host("prog.log").catch(() => []);
  panelPost(programmerPanel, { type: "state", prog: state.prog, settings: { kind: c.kind, wiring: c.kind === "dap" ? c.wiring : null }, hex: await hexInfo(), hostLog });
}
function openProgrammer() {
  if (programmerPanel) return programmerPanel.reveal();
  programmerPanel = openPanel("fmd.programmer", "Programmer", "programmer.js", async (m) => {
    const busy = (text) => panelPost(programmerPanel, { type: "busy", text });
    const guard = async (label, fn) => {
      busy(label);
      try { await fn(); } catch (e) { if (!cancelled(e)) panelPost(programmerPanel, { type: "error", text: errMsg(e) }); }
      finally { busy(""); programmerPost(); }
    };
    switch (m.type) {
      case "ready":
        programmerPost();
        if (state.chip) panelPost(programmerPanel, { type: "chip", chip: state.chip });
        break;
      case "connect": {
        const choice = PROGRAMMER_CHOICES.find((x) => x.kind === m.kind && (m.kind === "serial" || x.wiring === m.wiring));
        await guard("connecting…", async () => { if (await connectProgrammer(choice)) panelPost(programmerPanel, { type: "log", text: `connected: ${state.prog.label}` }); });
        break;
      }
      case "disconnect":
        await guard("disconnecting…", () => vscode.commands.executeCommand("fmd.disconnectProgrammer"));
        break;
      case "readChip":
        await guard("reading the chip…", async () => {
          const c = await readChip({ quiet: true });
          if (c) panelPost(programmerPanel, { type: "log", text: `read chip: ${c.answered ? "answered" : "NO ANSWER"}, DEVID ${c.devId}, UCFG ${c.ucfg.join(" ")} (${c.ms} ms)` });
        });
        break;
      case "check":
        await guard("checking the wiring…", async () => {
          const r = await host("prog.check");
          panelPost(programmerPanel, { type: "log", text: `wiring check: ${r.ok ? "PASS" : "FAIL"}${r.cycleMs !== undefined ? `, VDD before ${r.vddBefore}, power cycle ${r.cycleMs} ms` : ""}; ID ${r.idArea.join(" ")}` });
        });
        break;
      case "readEeprom":
        await guard("reading the EEPROM…", async () => panelPost(programmerPanel, { type: "eeprom", bytes: await host("prog.readEeprom", 0, 256) }));
        break;
      case "readFlash":
        await guard("reading the flash…", () => vscode.commands.executeCommand("fmd.readFlash"));
        break;
      case "flash":
        await guard(m.build ? "building and writing…" : "writing…", () => flash({ buildFirst: m.build }));
        break;
      case "copy":
        await vscode.env.clipboard.writeText(m.text);
        vscode.window.setStatusBarMessage("Chip information copied", 3000);
        break;
    }
  });
  programmerPanel.onDidDispose(() => (programmerPanel = undefined));
}

let connectionsPanel;
let connectionsReady = false, connectionsWanted = null;   // a programmer to show once the page has loaded
function openConnections(id) {
  if (connectionsPanel) {
    connectionsPanel.reveal();
    if (id) {
      if (connectionsReady) panelPost(connectionsPanel, { type: "show", id });
      else connectionsWanted = id;
    }
    return;
  }
  connectionsReady = false;
  connectionsWanted = id ?? null;
  connectionsPanel = openPanel("fmd.connections", "Programmer Connections", "connections.js", async (m) => {
    if (m.type === "ready") {
      connectionsReady = true;
      if (connectionsWanted) panelPost(connectionsPanel, { type: "show", id: connectionsWanted });
      connectionsWanted = null;
    } else if (m.type === "use") {
      const choice = PROGRAMMER_CHOICES.find((x) => x.kind === m.setting.kind && (m.setting.kind === "serial" || x.wiring === m.setting.wiring));
      await connectProgrammer(choice);
    }
  });
  connectionsPanel.onDidDispose(() => (connectionsPanel = undefined));
}

let welcomePanel;
function welcomePost() {
  if (!welcomePanel) return;
  const st = state.info?.storage;
  panelPost(welcomePanel, {
    type: "state", vm: state.vm, prog: state.prog,
    project: st?.mode === "local" ? `folder "${st.folder}"` : `"${st?.project ?? "Browser"}" (in this browser)`,
    version: vscode.extensions.getExtension("tituslabs.ft60f01x-devenv")?.packageJSON?.version ?? "",
    showOnStart: vscode.workspace.getConfiguration("fmd").get("showWelcome", true),
  });
}
function openWelcome() {
  if (welcomePanel) return welcomePanel.reveal();
  welcomePanel = openPanel("fmd.welcome", "Welcome", "welcome.js", async (m) => {
    if (m.type === "ready") welcomePost();
    else if (m.type === "connections") openConnections(m.id);
    else if (m.type === "showOnStart") await vscode.workspace.getConfiguration("fmd").update("showWelcome", !!m.value, vscode.ConfigurationTarget.Global);
  });
  welcomePanel.onDidDispose(() => (welcomePanel = undefined));
}

let wizardPanel;
function projectWizard() {
  if (wizardPanel) return wizardPanel.reveal();
  wizardPanel = openPanel("fmd.wizard", "New FT60F01X Project", "wizard.js", async (m, panel) => {
    if (m.type === "ready") {
      panel.webview.postMessage({ type: "init", projects: await host("projects.list") });
    } else if (m.type === "create") {
      try {
        await vscode.workspace.saveAll(false);
        const r = await host("projects.create", { name: m.name, where: m.where, files: m.files });
        panel.dispose();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await refreshWorkspace();
        await openMain();
        const pick = await vscode.window.showInformationMessage(`${r.folder ? `Project folder "${r.folder}"` : `Project "${m.name}"`} is ready.`, "Build", "Build and Flash", "Show Wiring");
        if (pick === "Build") vscode.commands.executeCommand("fmd.build");
        else if (pick === "Build and Flash") vscode.commands.executeCommand("fmd.buildAndFlash");
        else if (pick === "Show Wiring") openConnections();
      } catch (e) {
        panel.webview.postMessage({ type: "failed", message: cancelled(e) ? "Cancelled: no folder was chosen." : errMsg(e) });
        await refreshWorkspace();
      }
    }
  });
  wizardPanel.onDidDispose(() => (wizardPanel = undefined));
}

let docsPanel;
/** FT60: Documentation / Show Changelog: the site's docs/ page, in an editor tab. */
async function openDocs(section = "") {
  const base = (await host("info")).docsUrl;
  const kind = vscode.window.activeColorTheme.kind;
  const light = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
  const url = `${base}?embedded=1&theme=${light ? "light" : "dark"}&v=${Date.now()}#${section}`;
  const nonce = crypto.randomUUID();
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-src ${new URL(base).origin};">
<style>html,body{margin:0;padding:0;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100vh;display:block}</style><title>Documentation</title></head>
<body><iframe src="${url}" title="Open FT60F01X Development Environment documentation"></iframe>
<script nonce="${nonce}">
  const host = acquireVsCodeApi();
  // shortcuts typed in the documentation (docs.js sends them): VS Code listens on this window;
  // links to other sites: the editor opens them in a browser tab
  addEventListener("message", ({ data, source }) => {
    if (source !== document.querySelector("iframe").contentWindow) return;
    if (data?.type === "fmd-open" && typeof data.url === "string") return host.postMessage({ type: "open", url: data.url });
    if (data?.type !== "fmd-key") return;
    const e = new KeyboardEvent("keydown", { ...data, bubbles: true, cancelable: true });
    Object.defineProperty(e, "keyCode", { value: data.keyCode });
    dispatchEvent(e);
  });
</script></body></html>`;
  if (docsPanel) {
    docsPanel.webview.html = html;
    return docsPanel.reveal();
  }
  docsPanel = vscode.window.createWebviewPanel("fmd.docs", "FT60 Documentation", vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
  docsPanel.iconPath = vscode.Uri.joinPath(extensionUri, "media", "chip-tab.svg");
  docsPanel.webview.html = html;
  // links from the documentation: https only; VS Code asks before opening a site that is not trusted
  docsPanel.webview.onDidReceiveMessage((m) => {
    if (m?.type === "open" && /^https:\/\//.test(m.url)) vscode.env.openExternal(vscode.Uri.parse(m.url));
  });
  docsPanel.onDidDispose(() => (docsPanel = undefined));
}

// ---- projects -----------------------------------------------------------------------------------
async function openLocalFolder() {
  try {
    await vscode.workspace.saveAll(false);
    const r = await host("storage.openFolder");
    await refreshWorkspace();
    if (r.empty) {
      const p = await vscode.window.showInformationMessage(`"${r.name}" is empty. Add the starter project to it?`, "Add Starter Project", "Keep Empty");
      if (p === "Add Starter Project") await host("storage.addTemplate");
    }
    vscode.window.showInformationMessage(`FT60: the project is now the local folder "${r.name}". Changes on disk show up here, and builds write to it.`);
  } catch (e) {
    if (!cancelled(e)) vscode.window.showErrorMessage(`FT60: could not open the folder: ${errMsg(e)}`);
  }
}

async function refreshWorkspace() {
  state.info = await host("info");
  onState.fire();
  fsProvider?._emitter.fire([
    { type: vscode.FileChangeType.Changed, uri: fmdUri(WS) },
    { type: vscode.FileChangeType.Changed, uri: fmdUri(WS + "/.vscode/settings.json") },
  ]);
  await vscode.commands.executeCommand("workbench.files.action.refreshFilesExplorer");
}
let fsProvider;

async function newProject() {
  const examples = await host("projects.examples");
  const items = [
    { label: "$(wand) Project wizard…", description: "choose what to make, then click the pins on a drawing of the chip", id: "wizard" },
    { label: "$(file-code) Starter project", description: "blink on PA2 with the Timer0 interrupt", id: "starter" },
    { label: "Examples", kind: vscode.QuickPickItemKind.Separator },
    ...Object.entries(examples).map(([id, e]) => ({ label: `$(library) ${e.title}`, description: e.pins, detail: e.summary, example: id })),
  ];
  const kind = await vscode.window.showQuickPick(items, { title: "New FT60F01X project", matchOnDetail: true });
  if (!kind) return;
  if (kind.id === "wizard") return projectWizard();
  const local = state.info?.storage?.mode === "local";
  const where = await vscode.window.showQuickPick(
    [
      { label: "$(browser) In this browser", description: "kept in its storage; switch between projects with FT60: Switch Project", id: "browser" },
      { label: "$(folder) In a folder on this computer…", description: "an empty folder; git, other editors and agents can use it", id: "folder" },
    ].sort((a) => (local && a.id === "folder" ? -1 : 0)),
    { title: "Where should the project live?" },
  );
  if (!where) return;
  let name = kind.example ? examples[kind.example].title : "Blink";
  if (where.id === "browser") {
    const existing = await host("projects.list");
    name = await vscode.window.showInputBox({
      title: "Project name",
      value: uniqueName(name.replace(/[^\w .()-]/g, ""), existing),
      validateInput: (v) => (/^[\w][\w .()-]{0,63}$/.test(v) ? undefined : "Letters, digits, spaces, . ( ) - _ (up to 64)"),
    });
    if (!name) return;
    if (existing.includes(name)) {
      const ok = await vscode.window.showWarningMessage(`Replace the browser project "${name}"?`, { modal: true }, "Replace");
      if (ok !== "Replace") return;
    }
  }
  await vscode.workspace.saveAll(false);
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  try {
    const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Creating ${name}…` }, () =>
      host("projects.create", { name, where: where.id, example: kind.example }));
    await refreshWorkspace();
    await openMain();
    vscode.window.setStatusBarMessage(`$(check) ${r.folder ? `Project folder "${r.folder}"` : `Browser project "${name}"`}`, 6000);
  } catch (e) {
    if (!cancelled(e)) vscode.window.showErrorMessage(`FT60: ${errMsg(e)}`);
    await refreshWorkspace();
  }
}

function uniqueName(base, existing) {
  if (!existing.includes(base)) return base;
  for (let i = 2; ; i++) if (!existing.includes(`${base} ${i}`)) return `${base} ${i}`;
}

async function switchProject() {
  const projects = await host("projects.list");
  const st = state.info?.storage;
  const items = projects.map((n) => ({ label: `$(browser) ${n}`, name: n, description: st?.mode === "browser" && st.project === n ? "open" : "" }));
  items.push({ label: "", kind: vscode.QuickPickItemKind.Separator });
  items.push({ label: "$(add) New project…", id: "new" }, { label: "$(folder) Open a local folder…", id: "folder" });
  const pick = await vscode.window.showQuickPick(items, { title: "Switch project" });
  if (!pick) return;
  if (pick.id === "new") return newProject();
  if (pick.id === "folder") return openLocalFolder();
  await vscode.workspace.saveAll(false);
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await host("projects.switch", pick.name);
  diagnostics.clear();
  await refreshWorkspace();
  await openMain();
}

async function deleteProject() {
  const projects = await host("projects.list");
  const pick = await vscode.window.showQuickPick(projects, { title: "Delete a browser project" });
  if (!pick) return;
  const ok = await vscode.window.showWarningMessage(`Delete the browser project "${pick}" and all its files? This cannot be undone.`, { modal: true }, "Delete");
  if (ok !== "Delete") return;
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await host("projects.delete", pick);
  await refreshWorkspace();
  await openMain();
}

async function openMain() {
  const main = fmdUri(`${WS}/src/main.c`);
  if (await host("fs.stat", main.path).catch(() => null)) await vscode.window.showTextDocument(main, { preview: false });
}

async function about() {
  const version = vscode.extensions.getExtension("tituslabs.ft60f01x-devenv")?.packageJSON?.version ?? "";
  const pick = await vscode.window.showInformationMessage(
    `Open FT60F01X Development Environment ${version}`,
    {
      modal: true,
      detail: [
        "An open toolchain and programmer for FMD FT60F01X microcontrollers, in the browser. By TITUSLabs.",
        `Released under the MIT License. Not affiliated with FMD (Fremont Micro Devices) or WCH.`,
        "",
        "Built with VSCodium (the open-source VS Code, MIT), unkernel (Linux in WebAssembly, MIT/GPL-2.0), SDCC (GPL), gputils (GPL), Python and Alpine Linux.",
      ].join("\n"),
    },
    "View License",
    "Changelog",
  );
  if (pick === "Changelog") return openDocs("changelog");
  if (pick === "View License" && state.info?.licenseUrl) vscode.env.openExternal(vscode.Uri.parse(state.info.licenseUrl));
}

// ---- UI: status bar and sidebar ------------------------------------------------------------
function statusBar(context) {
  const item = (id, name, prio) => { const i = vscode.window.createStatusBarItem(id, vscode.StatusBarAlignment.Left, prio); i.name = name; return i; };
  const storeItem = item("fmd.storage", "FT60 Project", 101);
  const vmItem = item("fmd.vm", "FT60 Linux", 100);
  vmItem.command = "fmd.info";
  const progItem = item("fmd.prog", "FT60 Programmer", 98);
  const buildItem = item("fmd.buildBtn", "FT60 Build", 97);
  buildItem.text = "$(tools) Build";
  buildItem.command = "fmd.build";
  buildItem.tooltip = "FT60: Build (Ctrl+Shift+B)";
  const flashItem = item("fmd.flashBtn", "FT60 Flash", 96);
  flashItem.text = "$(zap) Flash";
  flashItem.command = "fmd.flash";
  flashItem.tooltip = "FT60: Flash (Ctrl+Alt+U)";

  const update = () => {
    const s = state.vm.state;
    vmItem.text = s === "ready" ? "$(vm-active) Linux" : s === "booting" ? "$(loading~spin) Linux" : "$(vm-outline) Linux";
    vmItem.tooltip = `unkernel: ${s}${state.vm.detail ? " — " + state.vm.detail : ""}`;
    vmItem.backgroundColor = s === "failed" || s === "stopped" ? new vscode.ThemeColor("statusBarItem.errorBackground") : undefined;
    if (state.prog?.connected) {
      progItem.text = `$(plug) ${state.prog.label}${state.prog.busy ? " $(loading~spin)" : ""}`;
      progItem.tooltip = "Programmer connected (click for the Programmer page)";
      progItem.command = "fmd.programmer";
    } else {
      progItem.text = "$(debug-disconnect) No programmer";
      progItem.tooltip = "Connect a programmer (CMSIS-DAP probe or fmdprog firmware)";
      progItem.command = "fmd.connectProgrammer";
    }
    const st = state.info?.storage;
    if (st?.mode === "local") {
      storeItem.text = `$(folder-opened) ${st.folder}`;
      storeItem.tooltip = "The project is a folder on this computer (click to switch project)";
    } else {
      storeItem.text = `$(browser) ${st?.project ?? "Browser"}`;
      storeItem.tooltip = "A project kept in this browser (click to switch project, create one, or open a local folder)";
    }
    storeItem.command = "fmd.switchProject";
    for (const i of [storeItem, vmItem, progItem, buildItem, flashItem]) i.show();
  };
  context.subscriptions.push(storeItem, vmItem, progItem, buildItem, flashItem, onState.event(update));
  update();
}

class ActionsView {
  constructor() {
    this._e = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._e.event;
    onState.event(() => this._e.fire());
  }
  getTreeItem(x) { return x; }
  getChildren() {
    const item = (label, command, icon, description) => {
      const t = new vscode.TreeItem(label);
      t.command = { command, title: label };
      t.iconPath = new vscode.ThemeIcon(icon);
      if (description) t.description = description;
      return t;
    };
    const p = state.prog;
    return [
      item("Welcome", "fmd.welcome", "home"),
      item("Linux", "fmd.info", state.vm.state === "ready" ? "vm-active" : "vm-outline", state.vm.state),
      item("Build", "fmd.build", "tools", "Ctrl+Shift+B"),
      item("Flash", "fmd.flash", "zap", "Ctrl+Alt+U"),
      item("Build and flash", "fmd.buildAndFlash", "rocket", "F5"),
      item(p?.connected ? "Programmer" : "Connect programmer…", p?.connected ? "fmd.programmer" : "fmd.connectProgrammer", "plug", p?.connected ? p.label : undefined),
      item("Programmer page", "fmd.programmer", "circuit-board", "ID, config, EEPROM"),
      item("Programmer connections", "fmd.connections", "type-hierarchy", "wiring diagrams"),
      item("Read chip", "fmd.readChip", "search"),
      item("Read EEPROM", "fmd.readEeprom", "database"),
      item("Disassemble", "fmd.disassemble", "list-flat"),
      item("Run in simulator", "fmd.simulate", "debug-alt"),
      item("Clean", "fmd.clean", "trash"),
      item("New project wizard…", "fmd.projectWizard", "wand", "pick pins"),
      item("New project…", "fmd.newProject", "new-folder", "starter or example"),
      item("Switch project…", "fmd.switchProject", "repo", state.info?.storage?.mode === "local" ? state.info.storage.folder : state.info?.storage?.project),
      item("bash terminal", "fmd.newTerminal", "terminal-bash"),
      state.info?.storage?.mode === "local"
        ? item("Project folder", "fmd.useBrowserStorage", "folder-opened", state.info.storage.folder)
        : item("Open local folder…", "fmd.openLocalFolder", "folder", "for git/agents"),
      item("Download firmware", "fmd.downloadFirmware", "cloud-download"),
      item("Export workspace", "fmd.exportWorkspace", "archive"),
      item("Documentation", "fmd.docs", "book"),
      item("About", "fmd.about", "info"),
    ];
  }
}

class ChipView {
  constructor() {
    this._e = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._e.event;
    onState.event(() => this._e.fire());
  }
  getTreeItem(x) { return x; }
  getChildren(el) {
    if (el) return el.kids ?? [];
    const c = state.chip;
    if (!state.prog?.connected && !c) return [];
    const val = (label, value, icon, tip) => {
      const t = new vscode.TreeItem(label);
      t.description = String(value);
      t.tooltip = tip ?? `${label}: ${value}`;
      t.iconPath = new vscode.ThemeIcon(icon);
      t.contextValue = "fmdvalue";
      t.value = String(value);
      return t;
    };
    const out = [val("Programmer", state.prog?.connected ? state.prog.label + (state.prog.wiring ? ` (${state.prog.wiring})` : "") : "not connected", "plug")];
    if (!c) {
      const t = new vscode.TreeItem("Read chip");
      t.command = { command: "fmd.readChip", title: "Read chip" };
      t.iconPath = new vscode.ThemeIcon("search");
      return [...out, t];
    }
    out.push(
      val("Answered", c.answered ? "yes" : "no: check the wiring", c.answered ? "pass" : "error"),
      val("Device ID", c.devId, "symbol-number", "word 0x201F of the ID area"),
      val("Core word", c.coreWord, "symbol-number", "word 0x2016: FMD's programmer accepts high byte 01 or 10"),
      val("Flash", c.blank ? "blank" : "programmed", "file-binary"),
      val("UCFG0-3", c.ucfg.join(" "), "settings-gear"),
    );
    const cfgNode = new vscode.TreeItem("Configuration", vscode.TreeItemCollapsibleState.Expanded);
    cfgNode.iconPath = new vscode.ThemeIcon("list-tree");
    cfgNode.kids = c.ucfgDecoded.map(([k, v]) => val(k, v, "circle-small"));
    const idNode = new vscode.TreeItem("ID area 0x2010-0x201F", vscode.TreeItemCollapsibleState.Collapsed);
    idNode.iconPath = new vscode.ThemeIcon("key");
    idNode.kids = c.idArea.map((w, i) => val(`0x${(0x2010 + i).toString(16).toUpperCase()}`, w, "circle-small"));
    out.push(cfgNode, idNode);
    return out;
  }
}

function hexdump(bytes) {
  const lines = ["       " + [...Array(16).keys()].map((i) => i.toString(16).toUpperCase().padStart(2, "0")).join(" ")];
  for (let a = 0; a < bytes.length; a += 16) {
    const row = bytes.slice(a, a + 16);
    lines.push(`0x${a.toString(16).toUpperCase().padStart(2, "0")}:  ${row.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ")}  ${row.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("")}`);
  }
  return lines.join("\n");
}

// ---- events from the page --------------------------------------------------------------------
async function pump(fs, disposed) {
  let failures = 0;
  while (!disposed.value) {
    let evs;
    try {
      evs = await host("events", 20000);
      failures = 0;
    } catch (e) {
      if (++failures > 3) console.error("[fmd] event channel:", e);
      await sleep(Math.min(5000, 250 * failures));
      continue;
    }
    for (const ev of evs || []) {
      switch (ev.type) {
        case "term-data": terms.get(ev.id)?.data(ev.data); break;
        case "term-exit": terms.get(ev.id)?.exited(ev.code); break;
        case "fs":
          if (ev.change === "reset") { refreshWorkspace().catch(() => {}); break; }
          fs.guestChanged(ev);
          if (ev.change === "remove") diagnostics.delete(fmdUri(ev.path));
          if (ev.path === hexPath()) programmerPost();
          break;
        case "command": vscode.commands.executeCommand(ev.id); break;
        case "vm": setVm(ev); welcomePost(); break;
        case "programmer":
          state.prog = ev.state;
          onState.fire();
          programmerPost();
          welcomePost();
          break;
        case "prog-progress":
          progressSink?.(ev.message);
          panelPost(programmerPanel, { type: "log", text: ev.message });
          break;
      }
    }
  }
}

// ---- activation ----------------------------------------------------------------------------------
async function activate(context) {
  const fs = new FmdFs();
  fsProvider = fs;
  extensionUri = context.extensionUri;
  context.subscriptions.push(vscode.workspace.registerFileSystemProvider("fmd", fs, { isCaseSensitive: true }));
  try {
    context.subscriptions.push(vscode.workspace.registerFileSearchProvider("fmd", fs));
  } catch {
    // proposed API not enabled: quick open falls back to opened files
  }
  context.subscriptions.push(diagnostics);

  const disposed = { value: false };
  context.subscriptions.push({ dispose: () => (disposed.value = true) });
  try {
    state.info = await host("info");
    setVm(state.info);
    state.prog = state.info.programmer ?? state.prog;
  } catch (e) {
    setVm({ state: "failed", detail: "the page's bridge is missing: " + errMsg(e) });
  }
  pump(fs, disposed);

  statusBar(context);
  context.subscriptions.push(vscode.window.registerTreeDataProvider("fmd.actions", new ActionsView()));
  context.subscriptions.push(vscode.window.registerTreeDataProvider("fmd.chip", new ChipView()));
  context.subscriptions.push(
    vscode.window.registerTerminalProfileProvider("fmd.linux", {
      provideTerminalProfile: () => new vscode.TerminalProfile({ name: "bash", pty: new GuestPty({ title: "bash" }), iconPath: new vscode.ThemeIcon("terminal-bash") }),
    }),
  );

  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg("fmd.build", build);
  reg("fmd.clean", () => run("Clean", "make clean"));
  reg("fmd.flash", () => flash());
  reg("fmd.buildAndFlash", () => flash({ buildFirst: true }));
  reg("fmd.simulate", () => run("Simulate", `make ${cfg().makeArgs} sim`.replace(/\s+/g, " ")));
  reg("fmd.disassemble", async () => {
    if (!(await host("fs.stat", hexPath())) && !(await build())) return;
    await vmReady();
    const r = await host("exec", `python3 /opt/ft60cc/tools/fmddis.py ${hexPath()}`);
    if (r.exitCode !== 0) return vscode.window.showErrorMessage(`Disassemble: ${r.stderr || r.stdout}`);
    const doc = await vscode.workspace.openTextDocument({ language: "plaintext", content: `; ${hexPath().slice(WS.length + 1)}: FMD words and their Microchip (PIC14) names\n` + r.stdout });
    await vscode.window.showTextDocument(doc, { preview: false });
  });
  reg("fmd.connectProgrammer", () => connectProgrammer());
  reg("fmd.disconnectProgrammer", async () => {
    await host("prog.disconnect");
    state.prog = await host("prog.state");
    onState.fire();
    vscode.window.setStatusBarMessage("Programmer disconnected", 3000);
  });
  reg("fmd.programmer", openProgrammer);
  reg("fmd.connections", () => openConnections());
  reg("fmd.readChip", async () => {
    const c = await readChip();
    if (c?.answered) {
      vscode.commands.executeCommand("fmd.chip.focus");
      vscode.window.setStatusBarMessage(`$(search) Chip: DEVID ${c.devId}, UCFG ${c.ucfg.join(" ")}, flash ${c.blank ? "blank" : "programmed"}`, 8000);
    }
  });
  reg("fmd.checkWiring", async () => {
    if (!(await ensureProgrammer())) return;
    try {
      const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Checking the wiring…" }, () => host("prog.check"));
      const extra = r.cycleMs !== undefined ? ` TX power cycle: VDD seen ${r.vddBefore ? "on" : "OFF"} before, back after ${r.cycleMs} ms.` : "";
      if (r.ok) vscode.window.showInformationMessage(`Wiring OK: the chip entered programming mode and answered.${extra}`);
      else {
        const pick = await vscode.window.showErrorMessage(`The chip did not answer (ID ${r.idArea.slice(0, 4).join(" ")}…).${extra} Check the wiring.`, "Show wiring");
        if (pick) openConnections();
      }
    } catch (e) {
      vscode.window.showErrorMessage(`Check wiring: ${errMsg(e)}`);
    }
  });
  reg("fmd.readEeprom", async () => {
    if (!(await ensureProgrammer())) return;
    try {
      const bytes = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Reading the EEPROM…" }, () => host("prog.readEeprom", 0, 256));
      panelPost(programmerPanel, { type: "eeprom", bytes });
      const doc = await vscode.workspace.openTextDocument({ language: "plaintext", content: `; FT60F01X data EEPROM, read ${new Date().toLocaleString()}\n` + hexdump(bytes) + "\n" });
      await vscode.window.showTextDocument(doc, { preview: false });
    } catch (e) {
      vscode.window.showErrorMessage(`Read EEPROM: ${errMsg(e)}`);
    }
  });
  reg("fmd.readFlash", async () => {
    if (!(await ensureProgrammer())) return;
    try {
      const text = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Reading the flash (1K words)…" }, () => host("prog.readFlash"));
      await writeWs("build/readback.hex", text);
      await vscode.window.showTextDocument(fmdUri(`${WS}/build/readback.hex`), { preview: false });
    } catch (e) {
      vscode.window.showErrorMessage(`Read flash: ${errMsg(e)}`);
    }
  });
  reg("fmd.welcome", openWelcome);
  reg("fmd.newProject", newProject);
  reg("fmd.projectWizard", projectWizard);
  reg("fmd.docs", () => openDocs());
  reg("fmd.changelog", () => openDocs("changelog"));
  reg("fmd.docsInBrowser", async () => vscode.env.openExternal(vscode.Uri.parse((await host("info")).docsUrl)));
  reg("fmd.switchProject", switchProject);
  reg("fmd.deleteProject", deleteProject);
  reg("fmd.about", about);
  reg("fmd.copyValue", (item) => item?.value && vscode.env.clipboard.writeText(item.value));
  reg("fmd.openLocalFolder", openLocalFolder);
  reg("fmd.useBrowserStorage", async () => {
    const ok = await vscode.window.showWarningMessage("Switch back to the project kept in this browser? The local folder stays as it is on disk.", { modal: true }, "Switch");
    if (ok !== "Switch") return;
    await host("storage.useBrowser");
    await refreshWorkspace();
  });
  reg("fmd.newTerminal", () => openShell());
  reg("fmd.download", async (uri) => {
    uri = uri || vscode.window.activeTextEditor?.document.uri;
    if (!uri || uri.scheme !== "fmd") return vscode.window.showWarningMessage("Select a file in the explorer first.");
    await host("download", uri.path);
  });
  reg("fmd.downloadFirmware", async () => {
    if (!(await host("fs.stat", hexPath()))) {
      const pick = await vscode.window.showInformationMessage("No firmware yet. Build first?", "Build");
      if (pick !== "Build" || !(await build())) return;
    }
    await host("download", hexPath());
  });
  reg("fmd.upload", async (uri) => {
    const dir = uri?.scheme === "fmd" ? uri.path : WS;
    const names = await host("importFiles", dir);
    if (names?.length) vscode.window.setStatusBarMessage(`Uploaded ${names.length} file(s) to ${dir}`, 4000);
    vscode.commands.executeCommand("workbench.files.action.refreshFilesExplorer");
  });
  reg("fmd.exportWorkspace", async () => {
    await vmReady();
    await host("exportWorkspace");
  });
  reg("fmd.resetWorkspace", async () => {
    const ok = await vscode.window.showWarningMessage("Replace every file in the workspace with the starter project? This cannot be undone (export it first to keep a copy).", { modal: true }, "Reset");
    if (ok !== "Reset") return;
    await host("resetWorkspace");
    vscode.commands.executeCommand("workbench.files.action.refreshFilesExplorer");
  });
  reg("fmd.info", async () => {
    const info = await host("info");
    state.info = info;
    const p = info.programmer;
    const lines = [
      `Linux (unkernel): ${info.state}${info.detail ? " — " + info.detail : ""}`,
      `CPUs: ${info.cpus ?? "?"}  cross-origin isolated: ${info.isolated ? "yes" : "no (1 CPU)"}`,
      `Programmer: ${p?.connected ? p.label : "not connected"}   WebUSB: ${p?.support?.usb ? "yes" : "no"}   WebHID: ${p?.support?.hid ? "yes" : "no"}   Web Serial: ${p?.support?.serial ? "yes" : "no"}`,
      `Image: ${info.image}`,
    ];
    const pick = await vscode.window.showInformationMessage(lines.join("\n"), { modal: true }, "Toolchain versions");
    if (pick === "Toolchain versions") {
      const pty = new GuestPty({ title: "Info", cmd: "sdcc --version | head -1; gpasm -v; python3 --version; echo; ls /opt/ft60cc", keepOpen: true });
      vscode.window.createTerminal({ name: "FT60: Info", pty }).show();
    }
  });

  // main.c first, then the Welcome page in front of it. Not awaited: opening an fmd: file waits for this
  // activation to finish (onFileSystem:fmd), so awaiting it here would hang the workbench.
  const welcome = () => vscode.workspace.getConfiguration("fmd").get("showWelcome", true) && openWelcome();
  (vscode.window.visibleTextEditors.length ? Promise.resolve() : openMain()).catch(() => {}).finally(welcome);

  // No terminal at start: the panel stays closed until a build or Terminal > New Terminal opens it.
  vmReady().catch((e) => vscode.window.showErrorMessage(`FT60: Linux did not start: ${e.message}`));
}

function deactivate() {}

module.exports = { activate, deactivate };
