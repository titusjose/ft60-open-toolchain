import { createKernel, MemoryFs } from "unkernel";
import { Programmer, readIhex, flashWords, ucfgWords, webSerialTransport } from "./fmdprog.mjs";

const $ = (id) => document.getElementById(id);
const log = (s) => { $("log").textContent += s + "\n"; $("log").scrollTop = 1e9; };
const BLINK = `#include <ft60f01x.h>

/* PA2 toggles about every 0.1 s at the default 16 MHz/2 clock. */
static void delay(unsigned int n) { while (n--) { __asm nop __endasm; } }

void main(void) {
    TRISA = 0xFB;            /* PA2 output */
    for (;;) {
        PA2 = !PA2;
        delay(20000);
    }
}
`;
$("src").value = localStorage.getItem("fmdcc.src") ?? BLINK;
$("src").addEventListener("input", () => localStorage.setItem("fmdcc.src", $("src").value));

let vm, work, hexText = null, prog = null;

async function boot() {
  const t0 = performance.now();
  work = new MemoryFs();
  vm = await createKernel({ distro: "assets/debian.erofs", mounts: { "/work": work } });
  $("vmstatus").textContent = "installing toolchain…";
  const r = await vm.exec("bash", ["-c",
    "set -e; sudo tar xzf /work/.bundle.tgz -C / --no-same-owner && sudo /opt/ft60cc/install.sh; " +
    "mkdir -p ~/w && cp -a /opt/ft60cc/fmd/. ~/w/ && rm /work/.bundle.tgz"]);
  if (r.exitCode !== 0) throw new Error(r.stderr || r.stdout);
  $("vmstatus").textContent = `ready (${((performance.now() - t0) / 1000).toFixed(0)} s)`;
  $("compile").disabled = false;
}

async function preloadBundle() {
  // The guest has no network in this page, so the bundle goes in through the mount.
  const b = new Uint8Array(await (await fetch("assets/ft60cc-arm64.tar.gz")).arrayBuffer());
  work.writeFile("/.bundle.tgz", b);
}

$("compile").onclick = async () => {
  $("compile").disabled = true;
  const t0 = performance.now();
  work.writeFile("/main.c", $("src").value);
  const r = await vm.exec("bash", ["-c",
    "cd ~/w && rm -rf out && mkdir -p src && cp /work/main.c src/main.c && " +
    "PATH=/opt/sdcc/bin:$PATH bash scripts/ft60cc.sh -o out/app src/main.c && cp out/app.hex /work/app.hex"]);
  log(`$ ft60cc main.c   (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  log((r.stdout + r.stderr).trim());
  if (r.exitCode === 0) {
    hexText = work.readText("/app.hex");
    $("download").disabled = false;
    $("flash").disabled = !prog;
  }
  $("compile").disabled = false;
};

$("download").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([hexText], { type: "text/plain" }));
  a.download = "app.hex"; a.click();
};

$("connect").onclick = async () => {
  if (!("serial" in navigator)) { log("WebSerial is not available in this browser (use Chrome or Edge)."); return; }
  const port = await navigator.serial.requestPort();
  prog = await Programmer.open(await webSerialTransport(port));
  log("programmer: " + await prog.run("?", true));
  $("ping").disabled = false; $("flash").disabled = !hexText;
};

$("ping").onclick = async () => {
  await prog.enter();
  const ws = await prog.readWords(8), cf = await prog.readConfig(4), id = await prog.readArea(0x2010, 16);
  await prog.leave();
  const hx = (a) => a.map((x) => x.toString(16).toUpperCase().padStart(4, "0")).join(" ");
  log("flash 0000: " + hx(ws)); log("UCFG  2000: " + hx(cf)); log("ID    2010: " + hx(id));
  if (ws.every((x) => x === 0x3fff)) log("flash reads 3FFF: blank chip, or not in programming mode (check the ID row)");
};

$("flash").onclick = async () => {
  if (!$("experimental").checked) { log("Tick 'allow write' first: the write sequence follows FMD's driver but is not yet confirmed on silicon."); return; }
  const w = readIhex(hexText);
  const rep = await prog.write(flashWords(w), ucfgWords(w), { progress: log });
  log(rep.flashOk && rep.ucfgOk ? "verify OK" : "VERIFY FAILED: " + JSON.stringify(rep));
};

preloadBundle().then(boot).catch((e) => { $("vmstatus").textContent = "failed: " + e.message; log(String(e.stack || e)); });
