import { createKernel, MemoryFs } from "unkernel";
import { Programmer, readIhex, flashWords, ucfgWords, webSerialTransport } from "./fmdprog.mjs";
import { requestDapTransport } from "./dap.mjs";

const $ = (id) => document.getElementById(id);
const log = (s) => { $("log").textContent += s + "\n"; $("log").scrollTop = 1e9; };
const hx4 = (a) => a.map((x) => x.toString(16).toUpperCase().padStart(4, "0")).join(" ");
const hx2 = (a) => a.map((x) => x.toString(16).toUpperCase().padStart(2, "0")).join(" ");

// examples/blink/main.c: ~1 Hz on PA2 from the Timer0 interrupt (verified on an FT60F011A-RB)
const BLINK = `/* Blink PA2 at ~1 Hz on an FT60F01X, timed by the Timer0 interrupt. Built with the open toolchain.
 * 16 MHz internal oscillator, 4 clocks per instruction -> 4 MHz instruction rate. Timer0 with the
 * 1:256 prescaler overflows every 256 * 256 = 65536 cycles = 16.384 ms; 31 overflows = 508 ms. */
#include <ft60f01x.h>

#define TICKS_PER_HALF_PERIOD 31

static volatile uint8_t ticks;

void isr(void) __interrupt(0)
{
    if (T0IF) {
        T0IF = 0;
        ticks++;
    }
}

void main(void)
{
    uint8_t start;

    OSCCON = 0x71;      /* internal oscillator, IRCF = 111: 16 MHz */
    TRISA = 0x00;       /* PORTA all outputs */
    PORTA = 0x00;
    OPTION = 0x07;      /* Timer0 on the instruction clock, prescaler 1:256 */
    T0IE = 1;
    GIE = 1;

    for (;;) {
        PA2 = !PA2;
        start = ticks;
        while ((uint8_t)(ticks - start) < TICKS_PER_HALF_PERIOD)
            ;
    }
}
`;
const SRC_KEY = "ft60cc.src.v2";         // v1 held an older blink that toggled far too fast
// carry over code saved under the key's old name (before the toolchain was renamed ft60cc)
if (localStorage.getItem(SRC_KEY) === null && localStorage.getItem("fmdcc.src.v2") !== null) {
  localStorage.setItem(SRC_KEY, localStorage.getItem("fmdcc.src.v2"));
  localStorage.removeItem("fmdcc.src.v2");
}
$("src").value = localStorage.getItem(SRC_KEY) ?? BLINK;
$("src").addEventListener("input", () => localStorage.setItem(SRC_KEY, $("src").value));
$("example").onclick = () => { if (confirm("Replace the editor contents with the blink example?")) {
  $("src").value = BLINK; localStorage.setItem(SRC_KEY, BLINK); } };

let vm, hexText = null, hexName = "", prog = null, port = null, busy = false;
const work = new MemoryFs();

function setHex(text, name) {
  hexText = text; hexName = name;
  const w = readIhex(text);
  $("hexinfo").textContent = `${name}: ${flashWords(w).size} words`;
  $("download").disabled = false;
  refresh();
}

function refresh() {
  const c = !!prog && !busy;
  $("ping").disabled = !c; $("eeread").disabled = !c; $("flash").disabled = !c || !hexText;
  $("connect").textContent = prog ? "Disconnect" : "Connect programmer";
  $("connect").disabled = busy;
  $("connectdap").disabled = busy || !!prog; $("dapwiring").disabled = busy || !!prog;
}

// run one programmer operation at a time; errors go to the log
async function withProg(what, fn) {
  if (busy) return;
  busy = true; refresh();
  const t0 = performance.now();
  try { await fn(); log(`${what}: done in ${((performance.now() - t0) / 1000).toFixed(1)} s`); }
  catch (e) {
    log(`${what} FAILED: ${e.message}`);
    try { await prog?.leave(); } catch {}
  }
  finally { busy = false; refresh(); }
}

async function boot() {
  const t0 = performance.now();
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
  if (r.exitCode === 0) setHex(work.readText("/app.hex"), "app.hex (compiled)");
  $("compile").disabled = false;
};

$("download").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([hexText], { type: "text/plain" }));
  a.download = hexName.startsWith("app.hex") ? "app.hex" : hexName; a.click();
};

$("openhex").onclick = () => $("hexfile").click();
$("hexfile").onchange = async () => {
  const f = $("hexfile").files[0];
  if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes.length > 1 && bytes[1] === 0);
  setHex(new TextDecoder(utf16 ? "utf-16le" : "latin1").decode(bytes), f.name);   // FMD IDE HEX is UTF-16
  log(`opened ${f.name}`);
  $("hexfile").value = "";
};

$("connect").onclick = async () => {
  if (prog) {
    try { await prog.t.close(); } catch {}
    prog = null; port = null; log("disconnected"); refresh(); return;
  }
  if (!("serial" in navigator)) { log("WebSerial is not available in this browser (use Chrome or Edge)."); return; }
  try { port = await navigator.serial.requestPort(); } catch { return; }     // user cancelled the picker
  busy = true; refresh();
  try {
    log("connecting (waiting 2 s: many boards reset when the port opens)…");
    const t = await webSerialTransport(port);
    try { prog = await Programmer.open(t, { settleMs: 2000 }); }
    catch (e) { await t.close().catch(() => {}); throw e; }
    log("programmer: " + await prog.run("?", true));
  } catch (e) {
    log(`connect FAILED: ${e.message}. Close other programs using the port (Arduino serial monitor, fmdprog.py).`);
    prog = null;
  } finally { busy = false; refresh(); }
};

$("connectdap").onclick = async () => {
  if (prog) return;
  if (!("usb" in navigator) && !("hid" in navigator)) { log("WebUSB/WebHID are not available in this browser (use Chrome or Edge)."); return; }
  const [vdd, dat] = $("dapwiring").value.split("/");
  busy = true; refresh();
  try {
    const t = await requestDapTransport({ vdd, dat });
    try { prog = await Programmer.open(t); }
    catch (e) { await t.close().catch(() => {}); throw e; }
    log("programmer: " + await prog.run("?", true) + `  [wiring: VDD on ${vdd}, DAT on ${dat}]`);
  } catch (e) {
    log(`CMSIS-DAP connect FAILED: ${e.message}. WCH-LinkE: switch it to DAP mode (hold ModeS while plugging in). ` +
        "Close Keil, MounRiver, WCH-LinkUtility, OpenOCD and fmdprog.py, which hold the probe.");
    prog = null;
  } finally { busy = false; refresh(); }
};

$("ping").onclick = () => withProg("read chip", async () => {
  await prog.enter();
  const ws = await prog.readWords(8), cf = await prog.readConfig(4), id = await prog.readArea(0x2010, 16);
  await prog.leave();
  log("flash 0000: " + hx4(ws)); log("UCFG  2000: " + hx4(cf)); log("ID    2010: " + hx4(id.slice(0, 8)));
  log("      2018: " + hx4(id.slice(8)));
  if (id.every((x) => x === 0)) log("all 0000: the chip does not answer. Check wiring (pin 5 clock, pin 3 data, pin 1 VDD, pin 8 GND).");
  else if (ws.every((x) => x === 0x3fff)) log("flash reads 3FFF: blank (erased) chip");
});

$("eeread").onclick = () => withProg("read EEPROM", async () => {
  await prog.enter();
  const ee = await prog.readEeprom(0, 256);
  await prog.leave();
  for (let i = 0; i < 256; i += 16) log(`EE ${i.toString(16).toUpperCase().padStart(2, "0")}: ` + hx2(ee.slice(i, i + 16)));
});

$("flash").onclick = () => {
  const w = readIhex(hexText);
  const flash = flashWords(w), ucfg = ucfgWords(w);
  if (!flash.size) { log("the HEX file has no program words"); return; }
  if (!confirm(`Erase the chip and write ${hexName} (${flash.size} words)?\nThe EEPROM and the factory calibration are kept.`)) return;
  return withProg("write chip", async () => {
    log(`writing ${hexName}: ${flash.size} words, UCFG ${hx4(ucfg)}`);
    const rep = await prog.write(flash, ucfg, { progress: (s) => log("  " + s) });
    if (rep.flashOk && rep.ucfgOk) log("verify OK: unplug the programmer (or keep it) and power the chip");
    else log(`VERIFY FAILED: flash bad at ${rep.flashBad?.slice(0, 8).map((a) => "0x" + a.toString(16)).join(" ")}; UCFG read ${hx4(rep.ucfgRead ?? [])}`);
  });
};

refresh();
preloadBundle().then(boot).catch((e) => { $("vmstatus").textContent = "failed: " + e.message; log(String(e.stack || e)); });
