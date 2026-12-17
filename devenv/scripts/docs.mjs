// Build dist/docs/index.html, the documentation the app opens (FMD:
// Documentation) and that any browser can read:
//
//   docs/guide.md        the guide (headings become the sidebar)
//   docs/commands.json   what each command is for and how to use it, by group
//   docs/images/         screenshots
//   CHANGELOG.md         the changelog
//
// Titles, shortcuts and settings come from extension/package.json. The build
// fails when a command has no entry here, or an entry has no command.
import { cp, mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Marked } from "marked";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const slug = (s) => s.toLowerCase().replace(/<[^>]+>|&\w+;/g, "").replace(/[^\w]+/g, "-").replace(/^-|-$/g, "");

export async function buildDocs(root, dist) {
  const read = (p) => readFile(join(root, p), "utf8");
  const manifest = JSON.parse(await read("extension/package.json"));
  const { commands, keybindings, menus, configuration } = manifest.contributes;
  const groups = JSON.parse(await read("docs/commands.json"));

  const hidden = new Set((menus.commandPalette ?? []).filter((m) => m.when === "false").map((m) => m.command));
  const documented = new Map(groups.flatMap((g) => g.commands.map((c) => [c.id, c])));
  const missing = commands.filter((c) => !documented.has(c.command) && !hidden.has(c.command)).map((c) => c.command);
  const unknown = [...documented.keys()].filter((id) => !commands.some((c) => c.command === id));
  if (missing.length || unknown.length) {
    throw new Error(`docs/commands.json is out of date.${missing.length ? ` Not documented: ${missing.join(", ")}.` : ""}${unknown.length ? ` No such command: ${unknown.join(", ")}.` : ""}`);
  }

  const toc = [];
  // width and height keep the page from jumping while screenshots load
  const images = new Map();
  // (git keeps no empty folders: docs/images may be missing)
  for (const f of await readdir(join(root, "docs/images")).catch(() => [])) {
    const png = await readFile(join(root, "docs/images", f));
    images.set(f, { w: png.readUInt32BE(16), h: png.readUInt32BE(20) });
  }
  const render = (text, { prefix = "", level = 3 } = {}) => {
    const md = new Marked({
      renderer: {
        heading({ tokens, depth }) {
          const html = this.parser.parseInline(tokens);
          const id = prefix + slug(html);
          if (depth <= level && depth > 1) toc.push({ id, html: html.replace(/<[^>]+>/g, ""), depth });
          return `<h${depth} id="${id}">${html}</h${depth}>\n`;
        },
        // links to other sites open in a new tab: they refuse to be shown inside the app's frame
        link({ href, title, tokens }) {
          const text = this.parser.parseInline(tokens);
          const ext = /^https?:\/\//.test(href);
          return `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ""}${ext ? ' target="_blank" rel="noopener"' : ""}>${text}</a>`;
        },
        image({ href, text }) {
          const size = images.get(href.replace("images/", ""));
          if (!size) throw new Error(`docs: no image ${href}`);
          return `<a class="shot" href="${esc(href)}" target="_blank"><img src="${esc(href)}" alt="${esc(text)}" width="${size.w}" height="${size.h}" loading="lazy"></a>`;
        },
        table(t) {
          const row = (cells, tag) => `<tr>${cells.map((c) => `<${tag}>${this.parser.parseInline(c.tokens)}</${tag}>`).join("")}</tr>`;
          return `<div class="scroll"><table><thead>${row(t.header, "th")}</thead><tbody>${t.rows.map((r) => row(r, "td")).join("")}</tbody></table></div>`;
        },
      },
    });
    return md.parse(text);
  };
  const inline = (s) => new Marked().parseInline(s);

  const guide = render(await read("docs/guide.md"));

  toc.push({ id: "commands", html: "Command reference", depth: 2 });
  const keyOf = (id) => (keybindings ?? []).filter((k) => k.command === id).map((k) => k.key.split("+").map((x) => `<kbd>${esc(x.length === 1 ? x.toUpperCase() : x[0].toUpperCase() + x.slice(1))}</kbd>`).join("+")).join(" or ");
  let ref = `<h2 id="commands">Command reference</h2>
<p>Open the command palette with <kbd>F1</kbd> or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> and type <b>FT60</b> to see every command. The most used ones are also in the FT60 sidebar and the status bar.</p>
<p><label class="filter">Find a command <input type="search" id="filter" autocomplete="off"></label> <span id="count" role="status"></span></p>`;
  for (const g of groups) {
    const gid = "commands-" + slug(g.title);
    toc.push({ id: gid, html: esc(g.title), depth: 3 });
    ref += `<section class="cmdgroup"><h3 id="${gid}">${esc(g.title)}</h3>`;
    for (const c of g.commands) {
      const m = commands.find((x) => x.command === c.id);
      const keys = keyOf(c.id);
      ref += `<article class="cmd" id="${esc(c.id)}"><h4>FT60: ${esc(m.title)}</h4>
<p>${inline(c.use)}</p>
${c.how?.length ? `<ol>${c.how.map((s) => `<li>${inline(s)}</li>`).join("")}</ol>` : ""}
${c.note ? `<p class="hint">${inline(c.note)}</p>` : ""}
<p class="meta">${[keys && `Shortcut: ${keys}`, c.where && `Also in: ${inline(c.where)}`].filter(Boolean).join(" · ")}</p></article>`;
    }
    ref += "</section>";
  }

  toc.push({ id: "settings", html: "Settings", depth: 2 });
  const props = Object.entries(configuration.properties);
  const settings = `<h2 id="settings">Settings</h2>
<p>Open <b>Settings</b> with <kbd>Ctrl</kbd>+<kbd>,</kbd> and search for <b>fmd</b> (the settings' prefix). A project keeps its own in <code>.vscode/settings.json</code>.</p>
<div class="scroll"><table><thead><tr><th>Setting</th><th>Default</th><th>What it does</th></tr></thead><tbody>${props
    .map(([k, v]) => `<tr><td><code>${esc(k)}</code></td><td><code>${esc(JSON.stringify(v.default))}</code></td><td>${esc(v.description)}</td></tr>`)
    .join("")}</tbody></table></div>`;

  toc.push({ id: "changelog", html: "Changelog", depth: 2 });
  const log = (await read("CHANGELOG.md")).replace(/^# .*\n/, "").replace(/^## /gm, "### ").replace(/^### (Added|Changed|Fixed|Removed)/gm, "#### $1");
  const changelog = `<h2 id="changelog">Changelog</h2>${render(log, { prefix: "v-", level: 0 })}`;

  const nav = toc.map((t) => `<li class="d${t.depth}"><a href="#${t.id}">${t.html}</a></li>`).join("");
  const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open FT60F01X Development Environment: documentation</title>
<link rel="stylesheet" href="docs.css">
<script>
  const q = new URLSearchParams(location.search);
  if (q.get("theme")) document.documentElement.dataset.theme = q.get("theme");
  if (q.has("embedded")) document.documentElement.classList.add("embedded");
</script>
</head>
<body>
<a class="skip" href="#top">Skip to content</a>
<nav aria-label="Contents"><p class="brand"><b>Open FT60F01X Development Environment</b><br>Version ${esc(manifest.version)}</p><ul>${nav}</ul></nav>
<main id="top">
${guide}
${ref}
${settings}
${changelog}
<footer>By TITUSLabs. MIT License. Not affiliated with FMD or WCH.</footer>
</main>
<script src="docs.js"></script>
</body>
</html>
`;
  const out = join(dist, "docs");
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "index.html"), page);
  for (const f of ["docs.css", "docs.js", "images"]) await cp(join(root, "docs", f), join(out, f), { recursive: true }).catch((e) => { if (f !== "images") throw e; });
  return { commands: documented.size, images: images.size };
}
