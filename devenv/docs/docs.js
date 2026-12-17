// The documentation page: the command filter and the sidebar's current section.
const filter = document.getElementById("filter");
const cmds = [...document.querySelectorAll(".cmd")];
filter.addEventListener("input", () => {
  const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
  let n = 0;
  for (const c of cmds) {
    const text = c.textContent.toLowerCase();
    c.hidden = !words.every((w) => text.includes(w));
    if (!c.hidden) n++;
  }
  for (const g of document.querySelectorAll(".cmdgroup")) g.hidden = !g.querySelector(".cmd:not([hidden])");
  document.getElementById("count").textContent = words.length ? (n ? `${n} found` : "No command matches. Try another word.") : "";
});

const links = new Map([...document.querySelectorAll("nav a")].map((a) => [a.hash.slice(1), a]));
const heads = [...links.keys()].map((id) => document.getElementById(id)).filter(Boolean);
let queued = false;
function mark() {
  queued = false;
  let cur = heads[0];
  for (const h of heads) if (h.offsetParent && h.getBoundingClientRect().top < 120) cur = h;
  for (const a of links.values()) a.removeAttribute("aria-current");
  const a = links.get(cur?.id);
  if (!a) return;
  a.setAttribute("aria-current", "true");
  const nav = a.closest("nav");
  const r = a.getBoundingClientRect(), n = nav.getBoundingClientRect();
  if (r.top < n.top || r.bottom > n.bottom) nav.scrollTop += r.top - n.top - n.height / 2;
}
addEventListener("scroll", () => {
  if (!queued) requestAnimationFrame(mark);
  queued = true;
}, { passive: true });
mark();

// Inside the app: hand VS Code its shortcuts (F1, Ctrl+Shift+B, ...), which
// would otherwise stop at this frame, and links to other sites, which the
// editor opens in a browser tab (they refuse to be shown in this frame).
if (document.documentElement.classList.contains("embedded")) {
  addEventListener("click", (e) => {
    const a = e.target.closest?.("a[href]");
    if (!a || !/^https?:/.test(a.href) || new URL(a.href).origin === location.origin) return;
    e.preventDefault();
    parent.postMessage({ type: "fmd-open", url: a.href }, "*");
  });
  addEventListener("keydown", (e) => {
    const own = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && "acvxz".includes(e.key.toLowerCase());
    if (own || !(e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key))) return;
    e.preventDefault();
    const { key, code, keyCode, shiftKey, altKey, ctrlKey, metaKey, repeat } = e;
    parent.postMessage({ type: "fmd-key", key, code, keyCode, shiftKey, altKey, ctrlKey, metaKey, repeat }, "*");
  });
}
