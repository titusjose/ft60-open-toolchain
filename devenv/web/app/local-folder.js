// Two-way mirror between the workspace (a MemoryFs) and a folder on this
// computer, through the File System Access API (Chromium).
//
//   memory -> disk  every change the editor or the guest makes is queued and
//                   written to the folder (debounced)
//   disk -> memory  the folder is rescanned when FileSystemObserver reports a
//                   change (Chrome 129+), and every second otherwise; files
//                   whose size or modification time moved are read back
//
// `known` remembers each file's size and mtime as last synced, so neither
// side echoes the other's writes. When both sides changed the same file
// between two scans, the disk wins.
const IGNORE = new Set([".git", "node_modules", ".DS_Store", "Thumbs.db", ".venv", "__pycache__"]);
const POLL_MS = 1000;
const POLL_MS_OBSERVED = 5000;

const join = (dir, name) => (dir === "/" ? "/" + name : dir + "/" + name);
const parentOf = (p) => p.slice(0, p.lastIndexOf("/")) || "/";
const baseOf = (p) => p.slice(p.lastIndexOf("/") + 1);

function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export class LocalFolderSync {
  /** path -> {size, mtime} (files) | {dir: true} */
  known = new Map();
  #pending = new Set();
  #timer = 0;
  #writing = Promise.resolve();
  #scanning = false;
  #poll = 0;
  #observer;
  #stopped = false;

  constructor(store, handle) {
    this.store = store;
    this.root = handle;
    this.name = handle.name;
  }

  // ---- disk -> memory ---------------------------------------------------------------
  /** Every file and directory under the folder: path -> {kind, handle}. */
  async #walk() {
    const out = new Map();
    const walk = async (dir, path) => {
      for await (const [name, h] of dir.entries()) {
        if (IGNORE.has(name)) continue;
        const p = join(path, name);
        out.set(p, { kind: h.kind, handle: h });
        if (h.kind === "directory") await walk(h, p);
      }
    };
    await walk(this.root, "/");
    return out;
  }

  async importAll() {
    const entries = await this.#walk();
    for (const [p, e] of [...entries].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (e.kind === "directory") {
        this.store.fs.mkdirp(p);
        this.known.set(p, { dir: true });
      } else {
        const f = await e.handle.getFile();
        this.store.fs.writeFile(p, new Uint8Array(await f.arrayBuffer()));
        this.store.fs.setattr(p, { mtimeMs: f.lastModified }); // for make
        this.known.set(p, { size: f.size, mtime: f.lastModified });
      }
    }
  }

  start() {
    const tick = async () => {
      if (this.#stopped) return;
      if (document.visibilityState !== "hidden") await this.scan().catch((e) => console.warn("[local] scan:", e));
      this.#poll = setTimeout(tick, this.#observer ? POLL_MS_OBSERVED : POLL_MS);
    };
    if (typeof FileSystemObserver === "function") {
      try {
        // eslint-disable-next-line no-undef
        this.#observer = new FileSystemObserver(() => this.scan().catch(() => {}));
        this.#observer.observe(this.root, { recursive: true }).catch(() => (this.#observer = undefined));
      } catch {
        this.#observer = undefined;
      }
    }
    this.#poll = setTimeout(tick, POLL_MS);
  }

  stop() {
    this.#stopped = true;
    clearTimeout(this.#poll);
    clearTimeout(this.#timer);
    try {
      this.#observer?.disconnect();
    } catch {}
  }

  async scan() {
    if (this.#scanning || this.#stopped) return;
    this.#scanning = true;
    try {
      await this.#writing; // never read back a write that is still in flight
      const disk = await this.#walk();
      for (const [p, e] of disk) {
        if (this.#pending.has(p)) continue;
        if (e.kind === "directory") {
          if (!this.known.has(p)) {
            this.known.set(p, { dir: true });
            this.store.applyFromDisk({ type: "mkdir", path: p });
          }
          continue;
        }
        const f = await e.handle.getFile();
        const k = this.known.get(p);
        if (k && k.size === f.size && k.mtime === f.lastModified) continue;
        const data = new Uint8Array(await f.arrayBuffer());
        this.known.set(p, { size: f.size, mtime: f.lastModified });
        const mem = this.store.fs.stat(p);
        if (mem?.type === "file" && sameBytes(this.store.fs.readFile(p), data)) continue;
        this.store.applyFromDisk({ type: mem ? "write" : "create", path: p, data });
      }
      // deleted on disk
      for (const p of [...this.known.keys()].sort().reverse()) {
        if (disk.has(p) || this.#pending.has(p)) continue;
        this.known.delete(p);
        this.store.applyFromDisk({ type: "remove", path: p });
      }
    } finally {
      this.#scanning = false;
    }
  }

  // ---- memory -> disk ---------------------------------------------------------------
  queue(path) {
    this.#pending.add(path);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), 150);
  }

  flush() {
    clearTimeout(this.#timer);
    const paths = [...this.#pending];
    if (!paths.length) return this.#writing;
    this.#writing = this.#writing
      .then(() => this.#write(paths))
      .catch((e) => console.error("[local] write failed:", e))
      .finally(() => paths.forEach((p) => this.#pending.delete(p)));
    return this.#writing;
  }

  async #dirHandle(path, create) {
    let h = this.root;
    for (const part of path.split("/").filter(Boolean)) h = await h.getDirectoryHandle(part, { create });
    return h;
  }

  async #write(paths) {
    const fs = this.store.fs;
    const put = async (p) => {
      const a = fs.stat(p);
      if (!a || IGNORE.has(baseOf(p))) return;
      if (a.type === "dir") {
        await this.#dirHandle(p, true);
        this.known.set(p, { dir: true });
        for (const name of fs.list(p)) await put(join(p, name));
      } else if (a.type === "file") {
        const dir = await this.#dirHandle(parentOf(p), true);
        const fh = await dir.getFileHandle(baseOf(p), { create: true });
        const data = fs.readFile(p);
        const cur = await fh.getFile();
        const k = this.known.get(p);
        // unchanged since the last sync: nothing to write
        if (k && k.size === cur.size && k.mtime === cur.lastModified && cur.size === data.length &&
            sameBytes(new Uint8Array(await cur.arrayBuffer()), data)) return;
        const w = await fh.createWritable();
        await w.write(data);
        await w.close();
        const f = await fh.getFile();
        this.known.set(p, { size: f.size, mtime: f.lastModified });
      }
    };
    for (const p of paths.sort()) {
      if (fs.exists(p)) {
        await put(p);
      } else {
        try {
          const dir = await this.#dirHandle(parentOf(p), false);
          await dir.removeEntry(baseOf(p), { recursive: true });
        } catch (e) {
          if (e?.name !== "NotFoundError") throw e;
        }
        for (const k of [...this.known.keys()]) if (k === p || k.startsWith(p + "/")) this.known.delete(k);
      }
    }
  }
}
