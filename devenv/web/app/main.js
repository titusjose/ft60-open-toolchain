// Page bootstrap: open the workspace, start VS Code (VSCodium's web client,
// served as static files next to this page; scripts/build.mjs makes it export
// create and URI) and boot Linux. No server is involved beyond static hosting.
import { create, URI, MenuRegistry, MenuId } from "../vscode/out/vs/code/browser/workbench/workbench.js";
import { arrangeMenus } from "./menus.js";
import { WorkspaceStore } from "./workspace-store.js";
import { Vm } from "./vm.js";
import { createBridge } from "./bridge.js";
import { ProgrammerHost } from "./programmer.js";

const config = window.FMD_CONFIG ?? {};
const pageBase = new URL(".", location.href); // where index.html is
const abs = (p) => new URL(p, pageBase);
export const APP_NAME = "Open FT60F01X Dev Environment";
const WINDOW_INDICATOR_MENU = 1; // VS Code's web API: Menu.StatusBarWindowIndicatorMenu
const toUri = (u) => URI.from({ scheme: u.protocol.slice(0, -1), authority: u.host, path: u.pathname.replace(/\/$/, "") });

const splash = document.getElementById("fmd-splash");
const splashMsg = (t) => splash && (splash.querySelector(".msg").textContent = t);

async function main() {
  splashMsg("Opening workspace…");
  const template = await (await fetch(abs("app/template.json"))).json();
  const examples = await (await fetch(abs("app/examples.json"))).json();
  const workspace = new WorkspaceStore();
  await workspace.open(template);
  addEventListener("pagehide", () => workspace.flush());
  await reopenLocalFolder(workspace);

  // ?image=URL, ?memory=MiB and ?cpus=N override config.js (for testing)
  const param = (k) => new URLSearchParams(location.search).get(k);
  const vm = new Vm({
    imageUrl: abs(param("image") ?? config.image ?? "images/fmd.erofs").href,
    workspace,
    memoryMiB: Number(param("memory") ?? config.memoryMiB) || 512,
    cpus: Number(param("cpus") ?? config.cpus) || 6,
  });
  const programmer = new ProgrammerHost();
  const bridge = createBridge({ vm, workspace, template, examples, programmer });
  addEventListener("pagehide", () => programmer.disconnect());
  // for the browser console: fmd.vm, fmd.workspace, fmd.programmer, fmd.call("fmd.host.info")
  globalThis.fmd = { vm, workspace, programmer, call: (id, ...args) => bridge.commands.find((c) => c.id === id).handler(...args) };

  splashMsg("Starting editor…");
  arrangeMenus(MenuRegistry, MenuId);
  await startWithPanelClosed();
  const extensionUri = toUri(abs("extensions/fmd/"));
  create(document.body, {
    productConfiguration: {
      nameShort: APP_NAME,
      nameLong: APP_NAME,
      applicationName: "fmd-devenv",
      dataFolderName: ".fmd-devenv",
      licenseName: "MIT",
      licenseUrl: abs("LICENSE.txt").href,
      documentationUrl: abs("docs/index.html").href, // Help > Documentation
      enableTelemetry: false,
      // Host the extension worker iframe on this origin (the default is
      // Microsoft's CDN, which cannot load workers from a self-hosted page).
      webEndpointUrlTemplate: "",
      // Webviews from this origin (the default is Microsoft's CDN, which a
      // cross-origin isolated page could not frame).
      webviewContentExternalBaseUrlTemplate: abs("vscode/out/vs/workbench/contrib/webview/browser/pre/").href,
      extensionEnabledApiProposals: { "tituslabs.ft60f01x-devenv": ["fileSearchProvider"] },
      // VSCodium has Open VSX built in; undefined turns the gallery off
      extensionsGallery: config.openVsx === false ? undefined : {
        serviceUrl: "https://open-vsx.org/vscode/gallery",
        itemUrl: "https://open-vsx.org/vscode/item",
        resourceUrlTemplate: "https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}",
        controlUrl: "",
        nlsBaseUrl: "",
        publisherUrl: "",
      },
    },
    // Links into this project's repository (Programmer Connections, About) open without VS Code's "open the
    // external website?" prompt. Only this repository: other links, e.g. in a project's Markdown, still ask.
    additionalTrustedDomains: ["https://github.com/titusjose/ft60-open-toolchain"],
    folderUri: URI.from({ scheme: "fmd", path: "/workspace" }),
    additionalBuiltinExtensions: [extensionUri],
    commands: [
      ...bridge.commands,
      // The window indicator's menu (bottom left): forwards to the extension.
      ...[
        ["fmd.page.welcome", "Welcome", "fmd.welcome"],
        ["fmd.page.projectWizard", "New Project Wizard…", "fmd.projectWizard"],
        ["fmd.page.programmer", "Programmer", "fmd.programmer"],
        ["fmd.page.connections", "Programmer Connections", "fmd.connections"],
        ["fmd.page.docs", "Documentation", "fmd.docs"],
        ["fmd.page.newProject", "New Project…", "fmd.newProject"],
        ["fmd.page.switchProject", "Switch Project…", "fmd.switchProject"],
        ["fmd.page.openFolder", "Open Local Folder as Project…", "fmd.openLocalFolder"],
        ["fmd.page.about", `About ${APP_NAME}`, "fmd.about"],
      ].map(([id, label, target]) => ({ id, label, menu: WINDOW_INDICATOR_MENU, handler: () => bridge.runCommand(target) })),
      // Help > About: VS Code's own dialog has no room for our credits, so the
      // command shows the FMD About (TITUSLabs, copyright, MIT license). The
      // workbench uses the last registration of a command id: this one.
      { id: "workbench.action.showAboutDialog", handler: () => bridge.runCommand("fmd.about") },
    ],
    windowIndicator: {
      label: `$(chip) ${APP_NAME}`, // VS Code truncates this label at 40 characters, icon code included
      tooltip: `${APP_NAME}: projects, programmer, documentation`,
    },
    configurationDefaults: {
      "workbench.colorTheme": "Default Dark Modern",
      "workbench.startupEditor": "none",
      "window.title": "${rootName}${separator}${activeEditorShort}${separator}" + APP_NAME,
      // open files in their own tabs (no preview tab that the next file replaces)
      "workbench.editor.enablePreview": false,
      "workbench.editor.enablePreviewFromQuickOpen": false,
      "workbench.editor.enablePreviewFromCodeNavigation": false,
      // the terminal panel's + opens a bash shell in the same Linux machine
      "terminal.integrated.defaultProfile.linux": "bash (FT60 Linux)",
      "terminal.integrated.defaultProfile.windows": "bash (FT60 Linux)",
      "terminal.integrated.defaultProfile.osx": "bash (FT60 Linux)",
      "files.autoSave": "afterDelay",
      "files.autoSaveDelay": 500,
      "files.exclude": { "**/build/build": true },
      "terminal.integrated.scrollback": 5000,
      "workbench.secondarySideBar.defaultVisibility": "hidden",
      "chat.disableAIFeatures": true,
      "security.workspace.trust.enabled": false,
    },
    defaultLayout: {
      force: false,
      editors: [{ uri: URI.from({ scheme: "fmd", path: "/workspace/src/main.c" }) }],
    },
    workspaceProvider: {
      trusted: true,
      workspace: { folderUri: URI.from({ scheme: "fmd", path: "/workspace" }) },
      open: async () => false,
    },
  });
  splash?.remove();

  vm.boot().catch((e) => console.error("[fmd] Linux failed to start:", e));
}

/**
 * Every visit starts with the bottom panel closed. VS Code saves the panel's
 * state per workspace, so one left open (every build opens it) would come back
 * on the next load, with a new shell in it. The saved flag is reset before the
 * workbench reads it.
 */
async function startWithPanelClosed() {
  const done = (req) => new Promise((ok, fail) => ((req.onsuccess = () => ok(req.result)), (req.onerror = () => fail(req.error))));
  try {
    for (const { name } of await indexedDB.databases()) {
      if (!name?.startsWith("vscode-web-state-db-") || name.startsWith("vscode-web-state-db-global")) continue;
      const db = await done(indexedDB.open(name));
      try {
        if (!db.objectStoreNames.contains("ItemTable")) continue;
        const items = db.transaction("ItemTable", "readwrite").objectStore("ItemTable");
        if ((await done(items.get("workbench.panel.hidden"))) !== "false") continue;
        items.put("false", "workbench.editor.hidden"); // a maximized panel hides the editor
        await done(items.put("true", "workbench.panel.hidden"));
      } finally {
        db.close();
      }
    }
  } catch (e) {
    console.warn("[fmd] could not reset the panel:", e);
  }
}

/**
 * The project was in a local folder last time: open it again. Chrome keeps
 * the permission when the user chose "Allow on every visit"; otherwise it
 * must be asked for again, which takes a click.
 */
async function reopenLocalFolder(workspace) {
  const handle = await workspace.savedFolder().catch(() => null);
  if (!handle) return;
  try {
    let perm = await handle.queryPermission({ mode: "readwrite" });
    if (perm !== "granted") perm = await askToReopen(handle);
    if (perm === "granted") {
      splashMsg(`Opening ${handle.name}…`);
      await workspace.useLocalFolder(handle);
      return;
    }
  } catch (e) {
    console.warn("[fmd] could not reopen the local folder:", e);
  }
  await workspace.useBrowserStorage();
}

function askToReopen(handle) {
  return new Promise((resolve) => {
    const box = document.createElement("div");
    box.className = "fmd-gesture";
    box.innerHTML = `<div><p></p><button class="go"></button> <button class="cancel">Use browser storage</button></div>`;
    box.querySelector("p").textContent = `Last time this project was the local folder "${handle.name}".`;
    box.querySelector(".go").textContent = `Open "${handle.name}"`;
    document.body.append(box);
    box.querySelector(".go").onclick = async () => {
      box.remove();
      resolve(await handle.requestPermission({ mode: "readwrite" }).catch(() => "denied"));
    };
    box.querySelector(".cancel").onclick = () => {
      box.remove();
      resolve("denied");
    };
  });
}

main().catch((e) => {
  console.error(e);
  splashMsg("Failed to start: " + (e?.message ?? e));
});
