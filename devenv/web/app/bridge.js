// The bridge between the FMD VS Code extension (which runs in VS Code's web
// worker extension host) and this page, which owns the Linux VM, the
// workspace and the browser APIs that need the page (WebUSB, Web Serial,
// downloads, file pickers). The page registers workbench commands
// ("fmd.host.*", IWorkbenchConstructionOptions.commands); the extension
// calls them with vscode.commands.executeCommand. Arguments and results
// cross a JSON channel, so bytes travel as base64. Events from the page
// (terminal output, files the guest changed, device state) reach the
// extension through a long-poll command.

const b64 = {
  enc(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  },
  dec(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  },
};

class EventQueue {
  #q = [];
  #waiters = [];
  push(ev) {
    // Coalesce terminal output so a chatty build does not flood the channel.
    const last = this.#q[this.#q.length - 1];
    if (ev.type === "term-data" && last?.type === "term-data" && last.id === ev.id && last.data.length < 65536) last.data += ev.data;
    else this.#q.push(ev);
    const w = this.#waiters.shift();
    if (w) queueMicrotask(w);
  }
  async take(timeoutMs = 20000) {
    if (!this.#q.length) {
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          this.#waiters = this.#waiters.filter((x) => x !== done);
          resolve();
        }, timeoutMs);
        const done = () => (clearTimeout(t), resolve());
        this.#waiters.push(done);
      });
    }
    const out = this.#q;
    this.#q = [];
    return out;
  }
}

/** Run `fn` from a real click when the browser refuses it without one (WebUSB/Web Serial choosers). */
function withGesture(fn, label) {
  return fn().catch((e) => {
    if (!(e?.name === "SecurityError" || /gesture|activation/i.test(String(e?.message)))) throw e;
    return new Promise((resolve, reject) => {
      const box = document.createElement("div");
      box.className = "fmd-gesture";
      box.innerHTML = `<div><p></p><button class="go"></button> <button class="cancel">Cancel</button></div>`;
      box.querySelector("p").textContent = "The browser needs a click to open its device chooser.";
      box.querySelector(".go").textContent = label;
      document.body.append(box);
      box.querySelector(".go").onclick = () => {
        box.remove();
        fn().then(resolve, reject);
      };
      box.querySelector(".cancel").onclick = () => {
        box.remove();
        reject(new Error("cancelled"));
      };
    });
  });
}

function download(name, bytes, type = "application/octet-stream") {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function pickFiles() {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement("input"), { type: "file", multiple: true });
    input.onchange = async () => {
      const files = await Promise.all([...input.files].map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
      resolve(files);
    };
    input.oncancel = () => resolve([]);
    input.click();
  });
}

const errText = (e) => (e?.message ? e.message : String(e));
const fsError = (e) => {
  const code = e?.code || (/no such|not found|ENOENT/i.test(errText(e)) ? "ENOENT" : /exists|EEXIST/i.test(errText(e)) ? "EEXIST" : /not empty|ENOTEMPTY/i.test(errText(e)) ? "ENOTEMPTY" : "EIO");
  const err = new Error(`${code}: ${errText(e)}`);
  err.name = code;
  return err;
};

export function createBridge({ vm, workspace, template, examples, programmer }) {
  const events = new EventQueue();
  const WS = "/workspace";
  const rel = (p) => {
    const s = String(p || "/");
    if (s === WS || s === WS + "/") return "/";
    return s.startsWith(WS + "/") ? s.slice(WS.length) : s;
  };

  vm.addEventListener("state", (e) => events.push({ type: "vm", ...e.detail }));
  programmer.onChange((st) => events.push({ type: "programmer", state: st }));
  workspace.onChange((c) => events.push({ type: "fs", change: c.type, origin: c.origin, path: WS + c.path, to: c.to && WS + c.to }));

  const fsOp = (fn) => (...args) => {
    try {
      return fn(...args);
    } catch (e) {
      throw fsError(e);
    }
  };

  const handlers = {
    // state
    "fmd.host.info": () => ({ ...vm.info(), programmer: programmer.state(), workspace: WS, storage: workspace.info(), licenseUrl: new URL("LICENSE.txt", location.href).href, docsUrl: new URL("docs/index.html", location.href).href }),
    "fmd.host.events": (timeoutMs) => events.take(timeoutMs),

    // workspace file system (paths are guest paths under /workspace)
    "fmd.host.fs.stat": fsOp((p) => workspace.stat(rel(p)) ?? null),
    "fmd.host.fs.readdir": fsOp((p) => workspace.readdir(rel(p))),
    "fmd.host.fs.readFile": fsOp((p) => b64.enc(workspace.readFile(rel(p)))),
    "fmd.host.fs.writeFile": fsOp((p, data, opts = {}) => {
      const r = rel(p);
      const st = workspace.stat(r);
      if (!st && !opts.create) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
      if (st && opts.create && !opts.overwrite) throw Object.assign(new Error("file exists"), { code: "EEXIST" });
      workspace.writeFile(r, b64.dec(data));
    }),
    "fmd.host.fs.mkdir": fsOp((p) => workspace.mkdir(rel(p))),
    "fmd.host.fs.delete": fsOp((p, recursive) => workspace.delete(rel(p), !!recursive)),
    "fmd.host.fs.rename": fsOp((from, to, overwrite) => {
      if (!overwrite && workspace.stat(rel(to))) throw Object.assign(new Error("file exists"), { code: "EEXIST" });
      workspace.rename(rel(from), rel(to));
    }),
    "fmd.host.fs.listFiles": fsOp(() => workspace.listFiles("/").map((p) => WS + p)),

    // terminals (programs on a pty in the guest)
    "fmd.host.term.open": async (opts = {}) => {
      const id = await vm.openTerminal(
        opts,
        (data) => events.push({ type: "term-data", id, data }),
        (code) => events.push({ type: "term-exit", id, code }),
      );
      return id;
    },
    "fmd.host.term.write": (id, data) => vm.writeTerminal(id, data),
    "fmd.host.term.resize": (id, cols, rows) => vm.resizeTerminal(id, cols, rows),
    "fmd.host.term.kill": (id, signal) => vm.killTerminal(id, signal),
    "fmd.host.term.close": (id) => vm.closeTerminal(id),
    "fmd.host.exec": async (cmd, opts) => {
      const r = await vm.exec(cmd, opts);
      return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode };
    },

    // the programmer (on the page: WebUSB, WebHID, Web Serial; choosers need a click)
    "fmd.host.prog.state": () => programmer.state(),
    "fmd.host.prog.connect": (opts) => withGesture(() => programmer.connect(opts), "Choose the programmer"),
    "fmd.host.prog.disconnect": () => programmer.disconnect(),
    "fmd.host.prog.readChip": () => programmer.readChip(),
    "fmd.host.prog.check": () => programmer.check(),
    "fmd.host.prog.readEeprom": (start, n) => programmer.readEeprom(start, n),
    "fmd.host.prog.readFlash": () => programmer.readFlash(),
    "fmd.host.prog.write": fsOp((p) => {
      const text = new TextDecoder().decode(workspace.readFile(rel(p)));
      return programmer.writeHex(text, (m) => events.push({ type: "prog-progress", message: m }));
    }),
    "fmd.host.prog.log": () => programmer.log.slice(-200),

    // files in and out of the browser
    "fmd.host.download": fsOp((p) => {
      const r = rel(p);
      download(r.split("/").pop(), workspace.readFile(r));
    }),
    "fmd.host.exportWorkspace": async () => {
      const r = await vm.k.exec("tar", ["-czf", "-", "--exclude=./build", "."], { cwd: WS, encoding: "buffer" });
      if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr));
      download(`fmd-workspace-${new Date().toISOString().slice(0, 10)}.tar.gz`, r.stdout, "application/gzip");
    },
    "fmd.host.importFiles": async (destDir) => {
      const files = await withGesture(async () => {
        if (!navigator.userActivation?.isActive) throw Object.assign(new Error("needs a gesture"), { name: "SecurityError" });
        return pickFiles();
      }, "Choose files to upload");
      const dir = rel(destDir || WS);
      for (const f of files) workspace.writeFile((dir === "/" ? "" : dir) + "/" + f.name, f.data);
      return files.map((f) => f.name);
    },
    // where the project lives: this browser, or a folder on this computer
    "fmd.host.storage.openFolder": () =>
      withGesture(async () => {
        if (typeof showDirectoryPicker !== "function") throw new Error("This browser cannot open local folders (File System Access API): use Chrome or Edge.");
        const handle = await showDirectoryPicker({ id: "fmd-project", mode: "readwrite" });
        return workspace.useLocalFolder(handle);
      }, "Choose a project folder"),
    "fmd.host.storage.useBrowser": () => workspace.useBrowserStorage(),
    "fmd.host.projects.list": () => workspace.listProjects(),
    "fmd.host.projects.switch": (name) => workspace.switchProject(name),
    "fmd.host.projects.delete": (name) => workspace.deleteProject(name),
    /**
     * A new project: the starter, or an example (examples.json: {name: {title, files}}). The wizard passes
     * `files` ({path: text}), which replace the starter's src/. opts: {name, where: "browser"|"folder",
     * example?, files?, settings?}.
     */
    "fmd.host.projects.examples": () => Object.fromEntries(Object.entries(examples).map(([k, v]) => [k, { title: v.title, summary: v.summary, pins: v.pins }])),
    "fmd.host.projects.create": async (opts) => {
      const files = {};
      for (const [p, c] of Object.entries(template)) {
        if ((opts.example || opts.files) && p.startsWith("/src/")) continue;
        files[p] = c;
      }
      if (opts.example) {
        const ex = examples[opts.example];
        if (!ex) throw new Error(`no example "${opts.example}"`);
        for (const [p, c] of Object.entries(ex.files)) files["/src/" + p] = c;
        files["/README.md"] = `# ${opts.name}\n\nFrom the example **${ex.title}**: ${ex.summary}\n\n` + String(template["/README.md"] ?? "");
      }
      Object.assign(files, opts.files);
      if (opts.settings) files["/.vscode/settings.json"] = JSON.stringify(opts.settings, null, 2) + "\n";
      let folder = null;
      if (opts.where === "folder") {
        const r = await withGesture(async () => {
          if (typeof showDirectoryPicker !== "function") throw new Error("This browser cannot open local folders: use Chrome or Edge.");
          return workspace.useLocalFolder(await showDirectoryPicker({ id: "fmd-project", mode: "readwrite" }));
        }, "Choose a folder for the new project");
        folder = r.name;
        if (!r.empty) throw new Error(`"${r.name}" is not empty: choose an empty folder for a new project (it is open now, unchanged).`);
        await workspace.loadTemplate(files);
      } else {
        await workspace.createProject(opts.name, files);
      }
      return { ...workspace.info(), folder };
    },
    "fmd.host.storage.addTemplate": () => workspace.loadTemplate(template),
    "fmd.host.resetWorkspace": async () => {
      await workspace.loadTemplate(template, { clear: true });
      return true;
    },
  };

  return {
    events,
    /** Run a command of the extension (it arrives through the event channel). */
    runCommand: (id) => events.push({ type: "command", id }),
    commands: Object.entries(handlers).map(([id, handler]) => ({ id, handler })),
  };
}
