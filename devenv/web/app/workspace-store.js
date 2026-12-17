// The project workspace: an unkernel MemoryFs, mounted in the guest at
// /workspace over 9p and served to VS Code through the bridge. Its files
// come from, and go back to, one of two places:
//
//   "browser"  IndexedDB (the default): survives reloads, stays in the browser
//   "local"    a folder on this computer (File System Access API), mirrored
//              both ways: what the editor or the compiler writes lands on
//              disk, and what other programs (an AI agent, git, another
//              editor) change on disk shows up here within about a second
import { MemoryFs } from "../unkernel/web.mjs";
import { LocalFolderSync } from "./local-folder.js";

const DB_NAME = "fmd-workspace";
const STORE = "entries";
const META = "meta";
const DEFAULT_PROJECT = "My Project";
const SEP = "|";
export const validProjectName = (n) => typeof n === "string" && /^[\w][\w .()-]{0,63}$/.test(n) && !n.includes(SEP);

function idb(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
export const norm = (p) => {
  const parts = [];
  for (const s of String(p).split("/")) {
    if (!s || s === ".") continue;
    if (s === "..") parts.pop();
    else parts.push(s);
  }
  return "/" + parts.join("/");
};

export class WorkspaceStore {
  /** @type {MemoryFs} */
  fs = new MemoryFs();
  mode = "browser";
  /** The browser project in use (IndexedDB keys are "<project>|<path>"). */
  project = DEFAULT_PROJECT;
  /** @type {LocalFolderSync | undefined} */
  local;
  #db;
  #dirty = new Set();
  #timer = 0;
  #listeners = new Set();
  #flushing = Promise.resolve();

  async open(template) {
    this.#db = await new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 2);
      r.onupgradeneeded = () => {
        for (const s of [STORE, META]) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    this.template = template;
    await this.#migrate();
    this.project = (await this.#meta("project")) ?? DEFAULT_PROJECT;
    const seeded = await this.#loadFromDb();
    if (!seeded && template) await this.loadTemplate(template);

    // Changes the guest makes (compiler output, the shell).
    this.fs.onChange((c) => {
      this.#markDirty(c.path);
      if (c.to) this.#markDirty(c.to);
      this.#emit({ ...c, origin: "guest" });
    });
    return { seeded };
  }

  #key(path) {
    return this.project + SEP + path;
  }
  #range(project = this.project) {
    return IDBKeyRange.bound(project + SEP, project + SEP + "\uffff");
  }
  async #meta(key, value) {
    const tx = this.#db.transaction(META, value === undefined ? "readonly" : "readwrite");
    if (value === undefined) return idb(tx.objectStore(META).get(key));
    if (value === null) tx.objectStore(META).delete(key);
    else tx.objectStore(META).put(value, key);
    await txDone(tx);
  }
  /** Before projects: keys were bare paths. They become the default project. */
  async #migrate() {
    const tx = this.#db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const keys = await idb(store.getAllKeys());
    for (const k of keys) {
      if (typeof k !== "string" || !k.startsWith("/")) continue;
      const v = await idb(store.get(k));
      store.put(v, DEFAULT_PROJECT + SEP + k);
      store.delete(k);
    }
    await txDone(tx);
  }

  async #loadFromDb() {
    const tx = this.#db.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const range = this.#range();
    const [rawKeys, values] = await Promise.all([idb(store.getAllKeys(range)), idb(store.getAll(range))]);
    const keys = rawKeys.map((k) => k.slice(this.project.length + SEP.length));
    const entries = keys.map((k, i) => [k, values[i]]).sort((a, b) => a[0].localeCompare(b[0]));
    for (const [path, e] of entries) {
      if (path === "/") continue;
      if (e.type === "dir") this.fs.mkdirp(path, { mode: e.mode });
      else if (e.type === "link") this.fs.writeLink(path, e.target);
      else {
        this.fs.writeFile(path, e.data ?? new Uint8Array(), { mode: e.mode });
        // make compares file times: restore them, or an edit made before a
        // reload would look no newer than the old build. Records from before
        // times were kept have none: they get old ones, with the build output
        // older than the sources, so that the next build compiles them once.
        this.fs.setattr(path, { mtimeMs: e.mtime ?? (path.startsWith("/Build/") ? 1e11 : 2e11) });
      }
    }
    return keys.length > 0;
  }

  /** Write the template's files ({path: string|Uint8Array}); `clear` empties the workspace first. */
  async loadTemplate(template = this.template, { clear = false } = {}) {
    if (clear) {
      for (const name of this.fs.list("/")) {
        this.fs.rm("/" + name, { recursive: true, force: true });
        this.#markDirty("/" + name);
      }
      if (this.mode === "browser") await this.#clearDb();
    }
    for (const [path, content] of Object.entries(template)) {
      const p = norm(path);
      this.fs.writeFile(p, content, { mode: /\.(sh|py)$/.test(p) ? 0o755 : 0o644 });
      this.#markDirty(p);
    }
    this.#emit({ type: "reset", path: "/", origin: "host" });
    await this.flush();
  }

  /** Call `fn` for changes the editor did not make itself ({type, path, to, origin}). */
  onChange(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }
  #emit(c) {
    for (const l of this.#listeners) l(c);
  }

  // ---- where the files live -------------------------------------------------------
  info() {
    return { mode: this.mode, folder: this.local?.name ?? null, project: this.project };
  }

  // ---- several projects in the browser -------------------------------------------------
  async listProjects() {
    const tx = this.#db.transaction(STORE, "readonly");
    const keys = await idb(tx.objectStore(STORE).getAllKeys());
    const names = new Set([this.project]);
    for (const k of keys) if (typeof k === "string" && k.includes(SEP)) names.add(k.slice(0, k.indexOf(SEP)));
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  /** Open another browser project (it is created empty if it does not exist). */
  async switchProject(name) {
    if (!validProjectName(name)) throw new Error(`invalid project name "${name}"`);
    if (this.mode === "local") await this.useBrowserStorage({ load: false });
    await this.flush();
    this.#clearMemory();
    this.project = name;
    await this.#meta("project", name);
    await this.#loadFromDb();
    this.#emit({ type: "reset", path: "/", origin: "host" });
  }

  /** A new browser project with these files ({path: text|bytes}); replaces one of the same name. */
  async createProject(name, files) {
    if (!validProjectName(name)) throw new Error(`invalid project name "${name}"`);
    if (this.mode === "local") await this.useBrowserStorage({ load: false });
    await this.flush();
    this.#clearMemory();
    this.project = name;
    await this.#meta("project", name);
    await this.#clearDb();
    await this.loadTemplate(files);
  }

  async deleteProject(name) {
    const tx = this.#db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(this.#range(name));
    await txDone(tx);
    if (name === this.project && this.mode === "browser") {
      const rest = (await this.listProjects()).filter((n) => n !== name);
      if (rest.length) await this.switchProject(rest[0]);
      else await this.createProject(DEFAULT_PROJECT, this.template);
    }
  }

  /** The folder handle remembered from an earlier visit, if any. */
  async savedFolder() {
    const tx = this.#db.transaction(META, "readonly");
    return (await idb(tx.objectStore(META).get("folder"))) ?? null;
  }
  async #saveFolder(handle) {
    const tx = this.#db.transaction(META, "readwrite");
    if (handle) tx.objectStore(META).put(handle, "folder");
    else tx.objectStore(META).delete("folder");
    await txDone(tx);
  }

  /** Mirror a local folder (a FileSystemDirectoryHandle with readwrite permission). */
  async useLocalFolder(handle) {
    await this.flush();
    this.local?.stop();
    this.#clearMemory();
    const sync = new LocalFolderSync(this, handle);
    await sync.importAll();
    this.local = sync;
    this.mode = "local";
    await this.#saveFolder(handle);
    sync.start();
    this.#emit({ type: "reset", path: "/", origin: "host" });
    return { name: handle.name, empty: this.fs.list("/").length === 0 };
  }

  /** Back to the project kept in this browser. */
  async useBrowserStorage({ load = true } = {}) {
    if (this.local) await this.local.flush();
    this.local?.stop();
    this.local = undefined;
    this.mode = "browser";
    await this.#saveFolder(null);
    this.#clearMemory();
    if (!load) return;
    if (!(await this.#loadFromDb())) await this.loadTemplate(this.template);
    this.#emit({ type: "reset", path: "/", origin: "host" });
  }

  #clearMemory() {
    clearTimeout(this.#timer);
    this.#dirty.clear();
    for (const name of this.fs.list("/")) this.fs.rm("/" + name, { recursive: true, force: true });
  }

  // ---- applied from the local folder (no echo back to it) ----------------------------
  applyFromDisk(change) {
    const p = norm(change.path);
    if (change.type === "remove") {
      if (!this.fs.exists(p)) return;
      this.fs.rm(p, { recursive: true, force: true });
    } else if (change.type === "mkdir") {
      if (this.fs.exists(p)) return;
      this.fs.mkdirp(p);
    } else {
      this.fs.writeFile(p, change.data);
    }
    this.#emit({ type: change.type, path: p, origin: "disk" });
  }

  // ---- operations for the editor (VS Code's FileSystemProvider) --------------------------
  stat(path) {
    const a = this.fs.stat(norm(path));
    if (!a) return undefined;
    return { type: a.type, size: a.size ?? 0, mtime: Math.floor(a.mtimeMs ?? Date.now()), ctime: Math.floor(a.ctimeMs ?? a.mtimeMs ?? Date.now()), mode: a.mode };
  }
  readdir(path) {
    return this.fs.readdir(norm(path)).filter((e) => e.name !== "." && e.name !== "..").map((e) => [e.name, e.type]);
  }
  readFile(path) {
    return this.fs.readFile(norm(path));
  }
  writeFile(path, data) {
    const p = norm(path);
    const old = this.fs.stat(p);
    this.fs.writeFile(p, data, old?.mode ? { mode: old.mode } : undefined);
    this.#markDirty(p);
  }
  mkdir(path) {
    const p = norm(path);
    this.fs.mkdirp(p);
    this.#markDirty(p);
  }
  delete(path, recursive) {
    const p = norm(path);
    this.fs.rm(p, { recursive, force: false });
    this.#markDirty(p);
  }
  rename(from, to) {
    const f = norm(from), t = norm(to);
    this.fs.move(f, t);
    this.#markDirty(f);
    this.#markDirty(t);
  }
  /** Every file below `dir` (paths), for quick open. */
  listFiles(dir = "/", max = 20000) {
    const out = [];
    const walk = (d) => {
      for (const [name, type] of this.readdir(d)) {
        if (out.length >= max) return;
        const p = d === "/" ? "/" + name : d + "/" + name;
        if (type === "dir") {
          if (name !== ".git" && name !== "node_modules") walk(p);
        } else if (type === "file") out.push(p);
      }
    };
    walk(norm(dir));
    return out;
  }

  // ---- persistence ------------------------------------------------------------------------
  #markDirty(path) {
    const p = norm(path);
    if (this.mode === "local") return this.local?.queue(p);
    this.#dirty.add(p);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), 400);
  }

  flush() {
    if (this.mode === "local") return this.local?.flush() ?? Promise.resolve();
    clearTimeout(this.#timer);
    const paths = [...this.#dirty];
    this.#dirty.clear();
    if (!paths.length || !this.#db) return this.#flushing;
    this.#flushing = this.#flushing.then(() => this.#write(paths)).catch((e) => console.error("[workspace] save failed", e));
    return this.#flushing;
  }

  async #write(paths) {
    const tx = this.#db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const put = (p) => {
      const a = this.fs.stat(p);
      if (!a) return;
      if (a.type === "dir") {
        store.put({ type: "dir", mode: a.mode }, this.#key(p));
        for (const name of this.fs.list(p)) put(p === "/" ? "/" + name : p + "/" + name);
      } else if (a.type === "symlink") {
        store.put({ type: "link", target: this.fs.readlink(p) }, this.#key(p));
      } else if (a.type === "file") {
        store.put({ type: "file", mode: a.mode, mtime: a.mtimeMs, data: this.fs.readFile(p) }, this.#key(p));
      }
    };
    for (const p of paths) {
      if (this.fs.exists(p)) put(p);
      else {
        store.delete(this.#key(p));
        store.delete(IDBKeyRange.bound(this.#key(p + "/"), this.#key(p + "/\uffff")));
      }
    }
    await txDone(tx);
  }

  async #clearDb() {
    const tx = this.#db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(this.#range());
    await txDone(tx);
  }
}
