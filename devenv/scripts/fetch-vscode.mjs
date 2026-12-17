// Get VS Code for the browser into vendor/vscodium: the web client out of
// VSCodium's "reh-web" release, which is the open-source VS Code under the MIT
// license. (Microsoft's own web build may not be hosted by others.)
//
// That release has most built-in extensions as Node code only. The ones worth
// having here (Markdown preview, JSON and settings checks, image preview) come
// from Open VSX, where VS Code's built-in extensions are published with browser
// code, under the same license.
//
// Everything is pinned, with its SHA-256, in scripts/vscodium.json. To move
// to another one, change both there (the checksum is the release's .sha256
// file), run `npm run fetch:vscode` and `npm run build`, and try the app:
// build.mjs patches this code and stops if it no longer recognises it.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pin = JSON.parse(await readFile(join(root, "scripts/vscodium.json"), "utf8"));
const vendor = join(root, "vendor");
const dest = join(vendor, "vscodium");
const stamp = join(dest, ".build.json");

if (existsSync(stamp) && !process.argv.includes("--force") && (await readFile(stamp, "utf8")) === JSON.stringify(pin, null, 2)) {
  console.log(`VSCodium ${pin.version} is already in vendor/vscodium`);
  process.exit(0);
}

async function download(url, sha256) {
  console.log(`Downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sha = createHash("sha256").update(buf).digest("hex");
  if (sha !== sha256) throw new Error(`${url}: SHA-256 is ${sha}, expected ${sha256}`);
  return buf;
}
/** The files of a zip archive (a .vsix): [path, bytes]. */
function* unzip(zip) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip file");
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), nameLen = zip.readUInt16LE(at + 28);
    const path = zip.toString("utf8", at + 46, at + 46 + nameLen), local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    if (!path.endsWith("/")) yield [path, method === 8 ? inflateRawSync(data) : data];
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
}

const buf = await download(`https://github.com/VSCodium/vscodium/releases/download/${pin.version}/vscodium-reh-web-linux-x64-${pin.version}.tar.gz`, pin.sha256);

const tmp = join(vendor, "vscodium.tmp");
await rm(tmp, { recursive: true, force: true });
await mkdir(tmp, { recursive: true });
await writeFile(join(tmp, "release.tgz"), buf);
// only the folders the browser needs (this also skips the Linux symlinks in bin/ and node_modules/.bin)
execFileSync("tar", ["-xzf", "release.tgz", "./out", "./extensions", "./node_modules"], { cwd: tmp, stdio: "inherit" });

// The client's share of it: no server code, no Node-only extensions.
await rm(dest, { recursive: true, force: true });
const CLIENT_MODULES = ["@vscode/iconv-lite-umd", "@vscode/tree-sitter-wasm", "@vscode/vscode-languagedetection", "@xterm", "jschardet", "katex", "tas-client", "vscode-oniguruma", "vscode-textmate"];
const serverOnly = /^(server-.*\.js|bootstrap-fork\.js)$|^vs\/sessions(\/|$)|(^|\/)node(\/|$)/;
await cp(join(tmp, "out"), join(dest, "out"), {
  recursive: true,
  filter: (src) => !serverOnly.test(relative(join(tmp, "out"), src).split(sep).join("/")),
});
for (const m of CLIENT_MODULES) await cp(join(tmp, "node_modules", m), join(dest, "node_modules", m), { recursive: true });
for (const e of await readdir(join(tmp, "extensions"))) {
  const dir = join(tmp, "extensions", e);
  if (!existsSync(join(dir, "package.json"))) continue;
  const { main, browser } = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  const runs = browser && [browser, browser + ".js"].some((f) => existsSync(join(dir, f)));
  if ((main || browser) && !runs) continue; // no browser code
  await cp(dir, join(dest, "extensions", e), {
    recursive: true,
    filter: (src) => !/^(node_modules|dist\/node|server\/dist\/node)$/.test(relative(dir, src).split(sep).join("/")),
  });
}
for (const [e, { version, sha256 }] of Object.entries(pin.extensions)) {
  const vsix = await download(`https://open-vsx.org/api/vscode/${e}/${version}/file/vscode.${e}-${version}.vsix`, sha256);
  for (const [path, data] of unzip(vsix)) {
    const file = /^extension\/(.+)$/.exec(path)?.[1];
    if (!file || file.includes("..") || /\.map$|(^|\/)dist\/node\//.test(file)) continue;
    await mkdir(dirname(join(dest, "extensions", e, file)), { recursive: true });
    await writeFile(join(dest, "extensions", e, file), data);
  }
}
await rm(tmp, { recursive: true, force: true });
await writeFile(stamp, JSON.stringify(pin, null, 2));
console.log(`VSCodium ${pin.version} -> vendor/vscodium`);
