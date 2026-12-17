# Open FT60F01X Development Environment

A static web app for developing firmware for FMD **FT60F01X** microcontrollers (FT60F010A/011A/012A/013A; main
target the SOP-8 FT60F011A-RB), with no backend:

- **Editor:** VSCodium's web client (the open-source, MIT build of VS Code), hosted as static files.
- **Toolchain:** the repository's open compiler, *ft60cc* (SDCC 4.6 pic14 + the optimisation passes + gputils 1.5.2 +
  the FMD re-encoder), running on real Linux compiled to WebAssembly ([unkernel](https://unkernel.dev)), inside the page.
- **Programmer:** on the page, with the repository's browser programmer (`../web/fmdprog.mjs`, `../web/dap.mjs`):
  CMSIS-DAP probes (WCH-LinkE, DAPLink) over WebUSB/WebHID, the fmdprog firmware over Web Serial.
- **Storage:** projects live in IndexedDB (mounted in Linux at `/workspace`) or in a local folder (File System Access).

```
┌──────────────────────────── browser tab ─────────────────────────────┐
│ VSCodium web client (workbench)        page: app/main.js             │
│  └ extension host (web worker)          ├ WorkspaceStore (MemoryFs +  │
│     └ FMD extension   ── fmd.host.* ──▶ │   IndexedDB / local folder) │
│        file system, terminals, Build,   ├ Vm (unkernel) ── /workspace │
│        Flash, Programmer page, wizard,  │   make → ft60cc → app.hex    │
│        connections, welcome, docs       └ ProgrammerHost: WebUSB,     │
│                                             WebHID, Web Serial        │
└───────────────────────────────────────────────────────────────────────┘
       static files only: index.html, vscode/, unkernel/, images/fmd.erofs
```

## Quick start

Requirements: Node 22+, and Docker (only to build the Linux image).

```sh
cd devenv
npm install
npm run image     # dist/images/fmd.erofs (Docker; SDCC and gputils are cross-compiled, ~10 min the first time)
npm start         # fetches VSCodium, assembles dist/, serves http://127.0.0.1:8080/
```

Open it in **Chrome or Edge 137+** (unkernel needs JSPI; WebUSB, WebHID and Web Serial are Chromium-only). The user
guide is in the app (**FT60: Documentation**) and at `/docs/`; its source is `docs/guide.md`.

## Layout

| Path | What |
|---|---|
| `web/` | The page: `app/main.js` (start-up), `app/bridge.js` (the `fmd.host.*` commands), `app/vm.js` (unkernel), `app/programmer.js` (the programmer on WebUSB/WebHID/Web Serial), `app/workspace-store.js` |
| `extension/` | The VS Code extension (`extension.js`) and its webviews (`webviews/`: programmer page, wizard + code generator, connections, welcome, shared pin and wiring data in `boards.js`) |
| `image/` | The Linux image: Alpine aarch64 + static SDCC/gputils + Python + `/opt/ft60cc` (scripts, tools, SDK, prebuilt runtime) + `fmd-pyserver` |
| `template/` | The starter project (blink) |
| `examples.json` | Which of `../examples/*` the app offers, with titles |
| `docs/` | The guide and the command reference (`commands.json`; every command needs an entry or the build stops) |
| `scripts/` | `build.mjs` (dist/), `fetch-vscode.mjs` (the pinned editor), `docs.mjs`, `serve.mjs`, `pages.mjs` + `pages-worker.js` (Cloudflare Pages), `test-wizard.mjs` |

## Build speed in the browser

Python is slow on unkernel's emulated CPU: starting it and importing `re`/`argparse` takes ~3–10 s. A build would
start Python a dozen times (~49 s for blink). So:

1. `tools/fmdpasses.py` runs every optimisation pass in one process (also used on the desktop).
2. `fmd-pyserver` (started at boot) imports everything once and forks a ready copy per request; `fmdpy` is its client
   (`FMD_PYTHON=fmdpy` in the image's profile). `ft60cc.sh` falls back to `python3` when it isn't running.
3. The runtime library is prebuilt (`FMD_RTLIB`).

A blink build then takes ~5 s. The image build checks that a build through `fmdpy` gives the same HEX as `python3`.

## Tests

```sh
npm test                                   # wizard data and generated code
FMD_COMPILE="wsl -d Ubuntu-24.04 -- bash /mnt/c/.../scripts/ft60cc.sh" npm test   # + build every variant, no warnings
node ../web/dap_sim_test.mjs               # the browser programmer against the simulated probe and chip
```

## Deploying

`.github/workflows/devenv.yml` (repository root) builds every push and publishes `main` to the Cloudflare Pages
project `ft60dev` (or the variable `FMD_PAGES_PROJECT`), once the repository has the secrets
`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (permission Account > Cloudflare Pages > Edit, this account
only). Only the publish step gets them, only for pushes to main; logs mask them. By
hand: `npm run build -- --no-compress && npm run pages && npx wrangler pages deploy dist-pages --project-name ft60dev`.

## Licenses

MIT (the repository's `LICENSE`). The site redistributes VSCodium (MIT), unkernel (MIT and GPL-2.0), and in the
Linux image SDCC and gputils (GPL; built from their upstream source releases by `image/Dockerfile`), Python and
Alpine Linux packages under their own licenses. Structure and page code adapted from the PY32 Development
Environment (same author, MIT).
