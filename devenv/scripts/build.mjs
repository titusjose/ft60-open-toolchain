// Assemble the static site in dist/:
//
//   dist/index.html, config.js, app/       the page (web/)
//   dist/app/lib/                          the browser programmer (../web/fmdprog.mjs, ../web/dap.mjs)
//   dist/app/template.json                 the starter project (template/)
//   dist/app/examples.json                 the examples (../examples/*/main.c, listed in examples.json)
//   dist/vscode/                           VS Code for the browser (vendor/vscodium, MIT)
//   dist/unkernel/                         the unkernel SDK + kernel (node_modules/unkernel/dist)
//   dist/extensions/fmd/                  the FMD extension (extension/)
//   dist/docs/                             the documentation (docs/, CHANGELOG.md; scripts/docs.mjs)
//   dist/images/fmd.erofs                  the Linux image (npm run image; kept between builds)
//   dist/_headers, dist/vercel.json        COOP/COEP headers for static hosts
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDocs } from "./docs.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const r = (...p) => join(root, ...p);

// does nothing when the pinned version is there already
execFileSync(process.execPath, [r("scripts/fetch-vscode.mjs")], { stdio: "inherit" });
if (!existsSync(r("node_modules/unkernel/dist/web.mjs"))) {
  throw new Error("node_modules/unkernel is missing: run `npm install` first");
}

// Clean everything but the Linux image (built separately, slowly).
await mkdir(dist, { recursive: true });
for (const name of await readdir(dist)) {
  if (name !== "images") await rm(join(dist, name), { recursive: true, force: true });
}

await cp(r("web"), dist, { recursive: true });
// the repository's browser programmer, shared with web/ (the standalone page)
await mkdir(join(dist, "app/lib"), { recursive: true });
for (const f of ["fmdprog.mjs", "dap.mjs"]) await cp(r("../web", f), join(dist, "app/lib", f));
await cp(r("vendor/vscodium"), join(dist, "vscode"), {
  recursive: true,
  filter: (src) => !src.endsWith(".build.json"),
});
await cp(r("licenses"), join(dist, "vscode/licenses"), { recursive: true });
// VS Code's entry script starts the editor by itself, from settings in a <meta>
// tag. This page has to start it, to add its own commands (app/main.js): export
// the function instead of calling it, and the URI class that it expects.
{
  const file = join(dist, "vscode/out/vs/code/browser/workbench/workbench.js");
  const js = await readFile(file, "utf8");
  const boot = /\(function\(\)\{[\w$.]+\.getElementById\("vscode-startup-fallback"\)(?:(?!\}\)\(\);export\{)[\s\S])*\}\)\(\);export\{[^}]*\};/;
  const start = boot.exec(js)?.[0];
  const create = /([\w$]+)\([\w$]+\.document\.body,\{\.\.\.[\w$]+,/.exec(start ?? "")?.[1];
  const uri = /folderUri:([\w$]+)\.revive\(/.exec(js.slice(0, js.indexOf(start)).slice(-9000))?.[1];
  // The menu registry and the menu ids, so the page can arrange the menu bar (app/menus.js)
  const menuRegistry = /([\w$]+)=new class\{constructor\(\)\{this\._commands=new Map;this\._menuItems=new Map/.exec(js)?.[1];
  const menuId = /([\w$]+)\.appendMenuItem\(([\w$]+)\.MenubarMainMenu,\{submenu:\2\.MenubarFileMenu/.exec(js);
  if (!menuRegistry || !menuId || menuId[1] !== menuRegistry) {
    throw new Error("VS Code's menu registry has changed: update the menu patch in scripts/build.mjs");
  }
  if (!create || !uri || start.length > 2000) {
    throw new Error("VS Code's entry script has changed: update the patch in scripts/build.mjs");
  }
  // The list of built-in extensions is part of the script: list the ones that
  // are here (fetch-vscode.mjs leaves some out and replaces others).
  const at = js.indexOf('[{extensionPath:"');
  let end = at, depth = 0;
  for (let quote = ""; at >= 0; end++) {
    const c = js[end];
    if (c === "\\") end++;
    else if (quote) quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if ((c === "]" || c === "}") && --depth === 0) break;
  }
  if (at < 0 || !/^\[\{extensionPath:"[\s\S]*extensionPath:"theme-defaults"/.test(js.slice(at, end))) {
    throw new Error("VS Code's list of built-in extensions has changed: update the patch in scripts/build.mjs");
  }
  const list = [];
  for (const e of (await readdir(join(dist, "vscode/extensions"))).sort()) {
    const json = async (f) => JSON.parse(await readFile(join(dist, "vscode/extensions", e, f), "utf8").catch(() => "null"));
    list.push({ extensionPath: e, packageJSON: await json("package.json"), packageNLS: (await json("package.nls.json")) ?? undefined });
  }
  await writeFile(file, js
    .replace(start, () => `export{${create} as create,${uri} as URI,${menuRegistry} as MenuRegistry,${menuId[2]} as MenuId};`)
    .replace(js.slice(at, end + 1), () => JSON.stringify(list))
    .replace(/\n\/\/# sourceMappingURL=.*/, ""));
}
// Hosts skip folders called node_modules when uploading (Cloudflare's wrangler
// does): use another name for the editor's, in the scripts that load from it.
{
  await rename(join(dist, "vscode/node_modules"), join(dist, "vscode/modules"));
  const out = join(dist, "vscode/out");
  let patched = 0;
  for (const f of await readdir(out, { recursive: true })) {
    if (!f.endsWith(".js")) continue;
    const js = await readFile(join(out, f), "utf8");
    if (!js.includes('"vs/../../node_modules"')) continue;
    await writeFile(join(out, f), js.replaceAll('"vs/../../node_modules"', '"vs/../../modules"'));
    patched++;
  }
  if (patched < 2) throw new Error("VS Code's path to node_modules has changed: update the patch in scripts/build.mjs");
}
// VS Code only lets a webview (the project wizard, the documentation,
// Markdown previews) run on a subdomain named after a hash of the page's
// origin, which a single static site does not have. Accept the page's own
// origin as well, and update the script's hash in the CSP.
{
  const file = join(dist, "vscode/out/vs/workbench/contrib/webview/browser/pre/index.html");
  const html = await readFile(file, "utf8");
  const script = /<script[^>]*type="module"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  const sha = (t) => "sha256-" + createHash("sha256").update(t).digest("base64");
  const check = "if (hostname === parentOriginHash ||";
  if (!script?.includes(check) || !html.includes(sha(script))) {
    throw new Error("VS Code's webview page has changed: update the patch in scripts/build.mjs");
  }
  const patched = script.replace(check, "if (parentOrigin === location.origin || hostname === parentOriginHash ||");
  await writeFile(file, html.replace(sha(script), () => sha(patched)).replace(script, () => patched));
}
// The browser entry of unkernel, its chunks and the kernel. The GL/Vulkan
// renderers are only fetched when a guest uses them: not needed here.
const ukSkip = /(cli|node)\.(mjs|d\.mts)$|\.d\.mts$|virgl\.(mjs|wasm)$|kwvk-naga\.wasm$/;
await cp(r("node_modules/unkernel/dist"), join(dist, "unkernel"), {
  recursive: true,
  filter: (src) => !ukSkip.test(src),
});
for (const f of ["LICENSE", "LICENSE-MIT", "THIRD-PARTY.md"]) {
  if (existsSync(r("node_modules/unkernel", f))) await cp(r("node_modules/unkernel", f), join(dist, "unkernel", f));
}
await cp(r("extension"), join(dist, "extensions/fmd"), { recursive: true });
await cp(r("../LICENSE"), join(dist, "LICENSE.txt"));
await cp(r("../LICENSE"), join(dist, "extensions/fmd/LICENSE"));

const docs = await buildDocs(root, dist);
console.log(`docs: ${docs.commands} commands, ${docs.images} images`);

// The starter project as {path: text}.
const template = {};
async function walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p);
    else template["/" + relative(r("template"), p).split(sep).join("/")] = await readFile(p, "utf8");
  }
}
await walk(r("template"));
await writeFile(join(dist, "app/template.json"), JSON.stringify(template));

// The examples as {id: {title, summary, pins, files: {name: text}}}, from the repository's examples/.
{
  const list = JSON.parse(await readFile(r("examples.json"), "utf8"));
  const out = {};
  for (const [id, e] of Object.entries(list)) {
    const dir = r("../examples", id);
    const files = {};
    for (const f of await readdir(dir)) if (/\.(c|h)$/.test(f)) files[f] = await readFile(join(dir, f), "utf8");
    if (!files["main.c"]) throw new Error(`examples.json: ../examples/${id}/main.c is missing`);
    out[id] = { ...e, files };
  }
  await writeFile(join(dist, "app/examples.json"), JSON.stringify(out));
}

// Cross-origin isolation (lets the Linux VM use several CPUs). Netlify and
// Cloudflare Pages read _headers; Vercel reads vercel.json.
const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};
await writeFile(join(dist, "_headers"), "/*\n" + Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`).join("\n") + "\n");
await writeFile(
  join(dist, "vercel.json"),
  JSON.stringify({ headers: [{ source: "/(.*)", headers: Object.entries(headers).map(([key, value]) => ({ key, value })) }] }, null, 2),
);

// Pre-compressed copies (.br) of the text and wasm files, which
// scripts/serve.mjs sends to browsers that accept brotli (CDNs such as
// Netlify, Vercel and Cloudflare compress on their own). The Linux image
// is not: it is compressed inside (erofs) and read with range requests.
if (!process.argv.includes("--no-compress")) {
  const { brotliCompress, constants } = await import("node:zlib");
  const { promisify } = await import("node:util");
  const br = promisify(brotliCompress);
  const compressible = /\.(js|mjs|css|html|json|wasm|svg|map|txt|md)$/;
  const files = [];
  const walkAll = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "images") await walkAll(p);
      } else if (compressible.test(e.name) && (await stat(p)).size >= 1024) files.push(p);
    }
  };
  await walkAll(dist);
  let before = 0, after = 0;
  const queue = [...files];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let f; (f = queue.shift()); ) {
      const data = await readFile(f);
      const out = await br(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
      before += data.length;
      after += out.length;
      await writeFile(f + ".br", out);
    }
  }));
  console.log(`brotli: ${files.length} files, ${(before / 1048576).toFixed(1)} MiB -> ${(after / 1048576).toFixed(1)} MiB`);
}

const img = join(dist, "images/fmd.erofs");
if (existsSync(img)) {
  console.log(`dist/ ready (Linux image ${((await stat(img)).size / 1048576).toFixed(0)} MiB)`);
} else {
  console.warn("dist/ ready, but dist/images/fmd.erofs is missing: run `npm run image` (needs Docker)");
}
