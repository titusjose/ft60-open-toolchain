// Cloudflare Pages runs this for /images/* only (_routes.json). Pages takes no
// file over 25 MiB and the Linux image is larger, so scripts/pages.mjs uploads
// it in parts; this answers requests for the whole image, byte ranges
// included (Linux reads the image a piece at a time).
import { IMAGE, SIZE, PART } from "./image.js"; // written by scripts/pages.mjs

const HEADERS = {
  "Content-Type": "application/octet-stream",
  "Accept-Ranges": "bytes",
  "Cache-Control": "public, max-age=31536000, immutable, no-transform", // the name has a hash of the content
  ETag: `"${IMAGE.split("/").pop()}"`,
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== `/${IMAGE}`) return env.ASSETS.fetch(request);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });

    let start = 0, end = SIZE - 1, status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") ?? "");
    const ifRange = request.headers.get("If-Range");
    if (range && (range[1] || range[2]) && (!ifRange || ifRange === HEADERS.ETag)) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(Number(range[2]), end);
      } else start = Math.max(0, SIZE - Number(range[2]));
      if (start > end) return new Response(null, { status: 416, headers: { ...HEADERS, "Content-Range": `bytes */${SIZE}` } });
      status = 206;
    } else if (request.headers.get("If-None-Match") === HEADERS.ETag) {
      return new Response(null, { status: 304, headers: HEADERS });
    }
    const headers = { ...HEADERS, "Content-Length": String(end - start + 1) };
    if (status === 206) headers["Content-Range"] = `bytes ${start}-${end}/${SIZE}`;
    if (request.method === "HEAD") return new Response(null, { status, headers });

    const part = async (n) => {
      const r = await env.ASSETS.fetch(new URL(`/${IMAGE}.parts/${String(n).padStart(3, "0")}`, url));
      if (!r.ok) throw new Error(`image part ${n}: HTTP ${r.status}`);
      const at = n * PART;
      return new Uint8Array(await r.arrayBuffer()).subarray(Math.max(0, start - at), Math.min(PART, end + 1 - at));
    };
    const first = Math.floor(start / PART), last = Math.floor(end / PART);
    if (first === last) return new Response(await part(first), { status, headers });
    const { readable, writable } = new FixedLengthStream(end - start + 1);
    (async () => {
      const w = writable.getWriter();
      for (let n = first; n <= last; n++) await w.write(await part(n));
      await w.close();
    })().catch((e) => writable.abort(e).catch(() => {}));
    return new Response(readable, { status, headers });
  },
};
