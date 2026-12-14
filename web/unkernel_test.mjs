// Boots unkernel's Debian (aarch64, in WebAssembly) under Node, installs the arm64 toolchain bundle
// (toolchain/make_bundle.sh) and compiles examples/blink with it. The HEX must equal the native build.
import { createKernel, fetchDistro, nodeFs } from "unkernel";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const t0 = Date.now();
const secs = () => ((Date.now() - t0) / 1000).toFixed(1) + " s";
const vm = await createKernel({ distro: await fetchDistro("debian") });
await vm.mount("/host", nodeFs(root), { readOnly: true });
const sh = async (cmd) => {
  const r = await vm.exec("bash", ["-c", cmd]);
  if (r.exitCode !== 0) { console.error(`FAILED (${r.exitCode}): ${cmd}\n${r.stdout}${r.stderr}`); process.exit(1); }
  return r.stdout;
};
console.log("booted", secs());
await sh("sudo tar xzf /host/toolchain/out/ft60cc-arm64.tar.gz -C / --no-same-owner && sudo /opt/ft60cc/install.sh; python3 --version && gpasm --version | head -1 && /opt/sdcc/bin/sdcc --version | head -1").then((o) => console.log(o.trim()));
console.log("installed", secs());
await sh("mkdir -p $HOME/w && cp -a /opt/ft60cc/fmd/. $HOME/w/ && mkdir -p $HOME/w/examples && cp -a /host/examples/blink $HOME/w/examples/ && rm -rf $HOME/w/examples/blink/out");
const t1 = Date.now();
console.log((await sh("cd $HOME/w && PATH=/opt/sdcc/bin:$PATH bash scripts/ft60cc.sh -o examples/blink/out/blink examples/blink/main.c")).trim());
console.log(`compile ${((Date.now() - t1) / 1000).toFixed(1)} s`);
const guestHex = await sh("cat $HOME/w/examples/blink/out/blink.hex");
const hostHex = readFileSync(path.join(root, "examples/blink/out/blink.hex"), "utf8");
const same = guestHex.replace(/\r/g, "") === hostHex.replace(/\r/g, "");
console.log(same ? "HEX IDENTICAL to native build" : "HEX DIFFERS");
process.exit(same ? 0 : 1);
