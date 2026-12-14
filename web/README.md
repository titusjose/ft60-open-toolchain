# ft60cc web app

The open FT60F01X toolchain running in **unkernel** (Linux compiled to WebAssembly, aarch64 Debian user space),
plus flashing over **WebSerial** through the open programmer (programmer/firmware).

| File | What |
| --- | --- |
| `index.html`, `app.mjs` | The page: editor, Compile (in unkernel), Download .hex, Connect / Read chip / Write chip |
| `fmdprog.mjs` | Programmer host: a port of `tools/fmdprog.py` (same sequences and safety rules) + WebSerial transport + Intel HEX reader |
| `serve.mjs` | Dev server: Range requests + cross-origin isolation headers, serves the Debian image and the toolchain bundle |
| `unkernel_test.mjs` | Headless proof: boots unkernel's Debian under Node, installs the bundle, compiles `examples/blink`, compares with the native HEX |
| `prog_sim_test.mjs` | `fmdprog.mjs` against the pin-level FT60F01X model (tests/prog_sim), like `tests/prog_sim/test_prog.py` |

```sh
docker buildx build --platform linux/arm64 -t ft60cc:arm64 --load toolchain     # cross-compiled, minutes
docker run --rm --platform linux/arm64 -v "$PWD:/work" -v "$PWD/toolchain/out:/out" ft60cc:arm64 \
    bash /work/toolchain/make_bundle.sh                                              # toolchain/out/ft60cc-arm64.tar.gz
cd web && npm install
node unkernel_test.mjs      # HEX IDENTICAL to native build  (install ~85 s once, compile ~8 s)
node prog_sim_test.mjs      # needs tests/prog_sim/target_sim (python tests/prog_sim/test_prog.py builds it)
node serve.mjs              # http://localhost:8077/  (Chrome/Edge for WebSerial)
```

The guest runs commands as `user` (passwordless sudo) and has no network in this page: the bundle goes in
through a `MemoryFs` mount and `opt/ft60cc/install.sh` installs it offline.
