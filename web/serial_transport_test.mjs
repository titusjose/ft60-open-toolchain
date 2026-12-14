// webSerialTransport against a fake WebSerial port that behaves like the ESP32 sketch: it prints its boot
// banner a moment after the port opens (USB-UART boards reset on open), answers with "\r\n" line ends,
// and can be told to stay silent (lost reply -> timeout error instead of a hang).
import { Programmer, webSerialTransport } from "./fmdprog.mjs";

function fakePort({ bannerMs = 300, silent = false } = {}) {
  let ctrl;
  const readable = new ReadableStream({ start(c) { ctrl = c; } });
  const enc = new TextEncoder(), dec = new TextDecoder();
  const send = (s) => { try { ctrl.enqueue(enc.encode(s)); } catch {} };   // ignore sends after close
  let line = "";
  const writable = new WritableStream({
    write(chunk) {
      line += dec.decode(chunk);
      let i;
      while ((i = line.indexOf("\n")) >= 0) {
        const cmd = line.slice(0, i); line = line.slice(i + 1);
        if (silent) continue;
        const reply = cmd === "?" ? "OK fmdprog 0.2" : cmd.startsWith("R") ? "OK 5A" : "OK";
        setTimeout(() => send(reply + "\r\n"), 5);
      }
    },
  });
  return {
    async open() { setTimeout(() => send("garbage\x00\r\nfmdprog 0.2 ready\r\n"), bannerMs); },
    readable, writable, async close() {},
  };
}

let fails = 0;
const check = (name, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : "  " + d}`); if (!ok) fails++; };

{
  const t = await webSerialTransport(fakePort());
  const p = await Programmer.open(t, { settleMs: 600 });
  check("banner and boot noise dropped, identify", (await p.run("?", true)) === "fmdprog 0.2");
  check("read reply parsed (\\r\\n line ends)", (await p.run("R0C")).join() === "90");
  await t.close();
}
{
  const t = await webSerialTransport(fakePort({ bannerMs: 50 }));
  const p = await Programmer.open(t);                     // no settle: banner arrives before the reply
  check("banner before a reply is skipped", (await p.run("?", true)) === "fmdprog 0.2");
  await t.close();
}
{
  const t = await webSerialTransport(fakePort({ silent: true, bannerMs: 60000 }), { timeoutMs: 400 });
  let err = "";
  try { await Programmer.open(t); } catch (e) { err = e.message; }
  check("silent programmer -> timeout error, no hang", /no reply/.test(err), err);
  await t.close();
}
console.log(fails ? `${fails} FAILURES` : "ALL PASS");
process.exit(fails ? 1 : 0);
