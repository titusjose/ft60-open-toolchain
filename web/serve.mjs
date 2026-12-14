// Dev server for the web app: static files with Range support and the cross-origin isolation headers
// unkernel wants (SharedArrayBuffer, several CPUs). Serves:
//   /                     web/
//   /node_modules/...     web/node_modules (unkernel's entry, kernel wasm)
//   /assets/debian.erofs  unkernel's Debian image (fetched by `node fetch_assets.mjs`)
//   /assets/ft60cc-arm64.tar.gz   toolchain/out (toolchain/make_bundle.sh in the arm64 image)
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchDistro } from "unkernel";

const here = path.dirname(fileURLToPath(import.meta.url));
const distro = await fetchDistro("debian");
const types = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm",
  ".css": "text/css", ".json": "application/json" };
function resolve(url) {
  const p = decodeURIComponent(new URL(url, "http://x").pathname);
  if (p === "/assets/debian.erofs") return distro;
  if (p.startsWith("/assets/")) return path.join(here, "..", "toolchain", "out", path.basename(p));
  const f = path.normalize(path.join(here, p === "/" ? "index.html" : p));
  return f.startsWith(here) ? f : null;
}
createServer((req, res) => {
  const f = resolve(req.url);
  let st; try { st = f && statSync(f); } catch { st = null; }
  if (!st || !st.isFile()) { res.writeHead(404).end("not found"); return; }
  const h = { "Content-Type": types[path.extname(f)] ?? "application/octet-stream", "Accept-Ranges": "bytes",
    "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "no-cache" };
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  if (m) {
    const start = m[1] ? +m[1] : st.size - +m[2], end = m[1] && m[2] ? +m[2] : st.size - 1;
    res.writeHead(206, { ...h, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
    createReadStream(f, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...h, "Content-Length": st.size });
    createReadStream(f).pipe(res);
  }
}).listen(+(process.env.PORT ?? 8077), () => console.log(`http://localhost:${process.env.PORT ?? 8077}/`));
