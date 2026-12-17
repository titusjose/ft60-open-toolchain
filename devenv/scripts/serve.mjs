// A plain static file server for dist/ (no application logic), with the
// headers the app wants: COOP/COEP for cross-origin isolation (several Linux
// CPUs), HTTP range requests (the Linux image is read lazily) and the right
// MIME types. Any static host with the same headers works the same way.
//
//   node scripts/serve.mjs [--port 8080] [--host 127.0.0.1] [--no-isolation]
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join, extname, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const port = Number(opt("--port", process.env.PORT || 8080));
const hostname = opt("--host", "127.0.0.1");
const isolate = !args.includes("--no-isolation");
const root = join(dirname(fileURLToPath(import.meta.url)), "..", opt("--dir", "dist"));

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  let path = normalize(join(root, decodeURIComponent(url.pathname)));
  if (!path.startsWith(root)) return void res.writeHead(403).end();
  let st = await stat(path).catch(() => undefined);
  if (st?.isDirectory()) {
    path = join(path, "index.html");
    st = await stat(path).catch(() => undefined);
  }
  const h = {
    "Content-Type": types[extname(path)] || "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (isolate) {
    h["Cross-Origin-Opener-Policy"] = "same-origin";
    h["Cross-Origin-Embedder-Policy"] = "require-corp";
  }
  if (!st?.isFile()) return void res.writeHead(404, h).end("not found");
  h["Last-Modified"] = st.mtime.toUTCString();
  h["ETag"] = `"${st.size.toString(16)}-${st.mtimeMs.toString(16)}"`;
  if (req.headers["if-none-match"] === h.ETag) return void res.writeHead(304, h).end();

  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (range) {
    let start = range[1] === "" ? st.size - Number(range[2]) : Number(range[1]);
    let end = range[1] === "" || range[2] === "" ? st.size - 1 : Math.min(Number(range[2]), st.size - 1);
    if (start > end || start >= st.size) {
      return void res.writeHead(416, { ...h, "Content-Range": `bytes */${st.size}` }).end();
    }
    res.writeHead(206, { ...h, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
    if (req.method === "HEAD") return void res.end();
    return void createReadStream(path, { start, end }).pipe(res);
  }
  // A pre-compressed copy (scripts/build.mjs) for browsers that take brotli.
  h["Vary"] = "Accept-Encoding";
  if (/\bbr\b/.test(req.headers["accept-encoding"] || "")) {
    const brSt = await stat(path + ".br").catch(() => undefined);
    if (brSt?.isFile()) {
      res.writeHead(200, { ...h, "Content-Encoding": "br", "Content-Length": brSt.size });
      if (req.method === "HEAD") return void res.end();
      return void createReadStream(path + ".br").pipe(res);
    }
  }
  res.writeHead(200, { ...h, "Content-Length": st.size });
  if (req.method === "HEAD") return void res.end();
  createReadStream(path).pipe(res);
}).listen(port, hostname, () => {
  console.log(`FMD Development Environment: http://${hostname === "0.0.0.0" ? "localhost" : hostname}:${port}/  (serving ${root}${isolate ? ", cross-origin isolated" : ""})`);
});
