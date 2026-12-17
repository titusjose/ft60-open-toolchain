// Turn dist/ into dist-pages/, ready for Cloudflare Pages:
//
//   - the Linux image in 4 MiB parts, under a name with a hash of its content,
//     and _worker.js/ (pages-worker.js), which serves them as one file
//   - no .br files: Cloudflare compresses by itself
//
// Run it after `npm run build`. Try the result with Cloudflare's simulator:
//   npx wrangler pages dev dist-pages
import { createHash } from "node:crypto";
import { appendFile, cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist"), out = join(root, "dist-pages");
const PART = 4 * 1024 * 1024;

const image = await readFile(join(dist, "images/fmd.erofs")).catch(() => {
  throw new Error("dist/images/fmd.erofs is missing: run `npm run image`, then `npm run build`");
});
await rm(out, { recursive: true, force: true });
await cp(dist, out, {
  recursive: true,
  filter: (src) => !/\.br$|(^|[/\\])\.npmrc$|^images([/\\]|$)|^vercel\.json$/.test(relative(dist, src)),
});

const name = `images/fmd-${createHash("sha256").update(image).digest("hex").slice(0, 12)}.erofs`;
await mkdir(join(out, `${name}.parts`), { recursive: true });
for (let n = 0; n * PART < image.length; n++) {
  await writeFile(join(out, `${name}.parts`, String(n).padStart(3, "0")), image.subarray(n * PART, (n + 1) * PART));
}
const config = await readFile(join(out, "config.js"), "utf8");
if (!config.includes('image: "images/fmd.erofs"')) throw new Error("web/config.js: the image setting has changed; update scripts/pages.mjs");
await writeFile(join(out, "config.js"), config.replace('image: "images/fmd.erofs"', `image: "${name}"`));

await mkdir(join(out, "_worker.js"));
await cp(join(root, "scripts/pages-worker.js"), join(out, "_worker.js/index.js"));
await writeFile(join(out, "_worker.js/image.js"), `export const IMAGE = ${JSON.stringify(name)}, SIZE = ${image.length}, PART = ${PART};\n`);
await writeFile(join(out, "_routes.json"), JSON.stringify({ version: 1, include: ["/images/*"], exclude: [] }, null, 2));

// Browsers must ask for a newer version on every load (an unchanged file is not
// sent again). "private" matters: on a custom domain, Cloudflare replaces a
// shorter cache time with its own 4 hours, and people keep running old code.
// It has to go in the same /* block: a second one replaces the first.
await appendFile(join(out, "_headers"), "  Cache-Control: private, no-cache\n");

// Without this page, Pages answers a missing file with index.html and status 200.
await writeFile(join(out, "404.html"), "<!DOCTYPE html><title>Not found</title><p>Not found. <a href=\"/\">FMD Development Environment</a></p>\n");

// Cloudflare Pages' limits, and the names that wrangler leaves out of an upload
let files = 0;
for (const f of await readdir(out, { recursive: true })) {
  const st = await stat(join(out, f));
  if (!st.isFile()) continue;
  files++;
  if (f.split(sep).some((n) => ["node_modules", ".git", ".DS_Store", ".npmrc"].includes(n))) {
    throw new Error(`${f.split(sep).join("/")}: wrangler does not upload files with this name`);
  }
  if (st.size > 25 * 1024 * 1024) throw new Error(`${f.split(sep).join("/")} is over 25 MiB: Cloudflare Pages will not take it`);
}
if (files > 20000) throw new Error(`${files} files: Cloudflare Pages takes 20,000`);
console.log(`dist-pages/ ready: ${files} files, image ${name}`);
