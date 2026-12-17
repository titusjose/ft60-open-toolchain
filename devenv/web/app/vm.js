// The Linux machine: unkernel booting the fmd image (SDCC, gputils, python3 and the FMD toolchain), with the
// workspace mounted at /workspace. Terminals are ptys of guest programs. The programmer does not go through
// Linux: it runs on the page (programmer.js), where WebUSB, WebHID and Web Serial are.
import * as uk from "../unkernel/web.mjs";

const enc = new TextEncoder();

export class Vm extends EventTarget {
  /** @type {import("../unkernel/web.mjs").KernelHandle | undefined} */
  k;
  state = "off"; // off | booting | ready | failed | stopped
  detail = "";
  #terms = new Map();
  #nextTerm = 1;

  constructor({ imageUrl, workspace, memoryMiB, cpus, log = console.log }) {
    super();
    this.memoryMiB = memoryMiB;
    this.maxCpus = cpus;
    this.imageUrl = imageUrl;
    this.workspace = workspace;
    this.log = log;
  }

  #set(state, detail = "") {
    this.state = state;
    this.detail = detail;
    this.dispatchEvent(new CustomEvent("state", { detail: { state, detail } }));
  }

  info() {
    return {
      state: this.state,
      detail: this.detail,
      isolated: globalThis.crossOriginIsolated === true,
      cpus: this.k?.stats?.().cpus,
      image: this.imageUrl,
    };
  }

  async boot() {
    this.#set("booting", "checking browser support");
    const support = await uk.checkSupport();
    if (!support.ok) {
      this.#set("failed", support.problems.join("; "));
      throw new Error(support.problems.join("\n"));
    }
    const head = await fetch(this.imageUrl, { method: "HEAD" }).catch(() => undefined);
    if (!head?.ok) {
      const msg = `Linux image not found at ${this.imageUrl}. Build it with "npm run image" (see README).`;
      this.#set("failed", msg);
      throw new Error(msg);
    }
    const isolated = globalThis.crossOriginIsolated === true;
    // One CPU stays for the page; past 6 the guest gains little (unkernel docs).
    const cpus = isolated ? Math.max(1, Math.min(this.maxCpus, (navigator.hardwareConcurrency || 2) - 1)) : 1;
    const base = {
      distro: this.imageUrl,
      memoryMiB: this.memoryMiB,
      mounts: { "/workspace": this.workspace.fs },
      consoleSize: { cols: 120, rows: 30 },
      log: (...a) => this.log("[unkernel]", ...a),
      onProgress: (p) => this.#set("booting", p.stage + (p.loaded && p.total ? ` ${Math.round((100 * p.loaded) / p.total)}%` : "")),
    };
    const t0 = performance.now();
    try {
      // A worker keeps the editor responsive while the compiler runs; SMP needs a cross-origin isolated page.
      this.k = await uk.createKernel({ ...base, worker: true, cpus });
    } catch (e) {
      this.log("[vm] worker boot failed, booting on the page's thread:", e?.message ?? e);
      this.k = await uk.createKernel(base);
    }
    this.k.onOutput(() => {}); // keep the console drained
    this.k.exited.then((r) => this.#set("stopped", `kernel exited (${r.kind}${r.code != null ? " " + r.code : ""})`));
    // The first exec waits for the guest's terminal server and the mounts.
    const r = await this.k.exec("sh", ["-c", "mountpoint -q /workspace && echo ok"], { timeout: 120000 });
    if (!/ok/.test(r.stdout)) this.log("[vm] /workspace is not a mount point:", r.stdout, r.stderr);
    // Import the toolchain's Python passes once, in the background (fmd-pyserver): each build then forks a
    // ready copy instead of starting Python (~10 s per program on the emulated CPU).
    this.k.exec("sh", ["-c", "[ -x /usr/local/bin/fmd-pyserver ] && /usr/local/bin/fmd-pyserver --daemon"]).catch(() => {});
    this.#set("ready", `booted in ${((performance.now() - t0) / 1000).toFixed(1)} s on ${this.k.stats?.().cpus ?? 1} CPU(s)`);
  }

  // ---- programs -------------------------------------------------------------------
  async exec(cmd, { cwd = "/workspace", env } = {}) {
    if (!this.k) throw new Error("Linux is not running");
    return this.k.exec("sh", ["-lc", cmd], { cwd, env });
  }

  /**
   * Start a program on a pty. Output goes to `onData(string)`, the end to `onExit(code)`. Without `cmd`: an
   * interactive login shell.
   */
  async openTerminal({ cmd, cols = 100, rows = 30, cwd = "/workspace", env = {} }, onData, onExit) {
    if (!this.k) throw new Error("Linux is not running");
    const opts = { cols, rows, cwd, env: { FMD_IDE: "1", ...env } };
    let pty;
    if (cmd) pty = await this.k.spawn("/bin/sh", ["-lc", cmd], opts);
    else {
      try {
        pty = await this.k.spawn("/bin/bash", ["-l"], opts);
      } catch (e) {
        if (e?.guestCode !== "ENOENT") throw e;
        pty = await this.k.spawn("/bin/sh", ["-l"], opts);
      }
    }
    const id = this.#nextTerm++;
    this.#terms.set(id, pty);
    const dec = new TextDecoder();
    (async () => {
      try {
        const reader = pty.output.getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          onData(dec.decode(value, { stream: true }));
        }
      } catch {}
      let code = null;
      try {
        const end = await pty.ended;
        code = end?.code ?? pty.exitCode ?? null;
      } catch {}
      this.#terms.delete(id);
      onExit(code);
    })();
    return id;
  }
  writeTerminal(id, data) {
    return this.#terms.get(id)?.write(typeof data === "string" ? enc.encode(data) : data);
  }
  resizeTerminal(id, cols, rows) {
    this.#terms.get(id)?.resize(cols, rows);
  }
  killTerminal(id, signal = "SIGINT") {
    this.#terms.get(id)?.kill(signal);
  }
  closeTerminal(id) {
    const t = this.#terms.get(id);
    this.#terms.delete(id);
    return t?.close?.();
  }
}
