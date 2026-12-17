// The menu bar, arranged for FT60F01X work: Build and Program menus, a File menu with the project commands, and a
// Help menu with this environment's welcome page, documentation and About. Items that do nothing useful here
// (other folders and workspaces, debugging, tasks, VS Code's own walkthroughs, videos and feedback links) are left
// out. scripts/build.mjs exports VS Code's MenuRegistry and MenuId for this.
//
// Call arrangeMenus() before create(): VS Code keeps registering menu items while it starts, so every
// registration is filtered, and the items registered so far are filtered once.

/** Commands and submenus (by title) to leave out, per menu. */
const DROP = {
  MenubarMainMenu: { submenus: /^(Selection|Go|Run)$/ },
  MenubarFileMenu: {
    commands: /^(workbench\.action\.(newWindow|files\.openFile|files\.openFolder|files\.openFolderViaWorkspace|files\.openFileFolder|openWorkspace|saveWorkspaceAs|duplicateWorkspaceInNewWindow|closeFolder|toggleConfirmBeforeClose)|addRootFolder)$/,
    submenus: /Recent|Share|New Window with Profile/,
  },
  MenubarHelpMenu: { commands: /./, submenus: /./ },     // replaced entirely, below
  MenubarTerminalMenu: { commands: /^workbench\.action\.(tasks\.|terminal\.(runActiveFile|runSelectedText|newInNewWindow))/ },
  MenubarViewMenu: { commands: /^(workbench\.panel\.chat|workbench\.view\.extension\.test|workbench\.view\.debug|workbench\.debug\.action\.toggleRepl|workbench\.view\.scm)$/ },
  MenubarEditMenu: { commands: /^editor\.emmet\./ },
};

const title = (t) => (typeof t === "string" ? t : t?.value ?? t?.original ?? "");

export function arrangeMenus(MenuRegistry, MenuId) {
  const ids = Object.fromEntries(Object.keys(DROP).map((k) => [k, MenuId[k]]));
  const dropped = (menu, item) => {
    const name = Object.keys(ids).find((k) => ids[k] === menu);
    const rule = name && DROP[name];
    if (!rule || item._ft60) return false;
    if (item.command) return !!rule.commands?.test(item.command.id);
    if (item.submenu) return !!rule.submenus?.test(title(item.title));
    return false;
  };
  const append = MenuRegistry.appendMenuItem.bind(MenuRegistry);
  // later registrations
  MenuRegistry.appendMenuItem = (menu, item) => (dropped(menu, item) ? { dispose() {} } : append(menu, item));
  // the ones made so far
  for (const menu of Object.values(ids)) {
    const keep = MenuRegistry.getMenuItems(menu).filter((item) => !dropped(menu, item));
    MenuRegistry._menuItems.delete(menu);
    for (const item of keep) append(menu, item);
  }

  const cmd = (id, label, group, order, extra = {}) => ({ command: { id, title: label }, group, order, _ft60: true, ...extra });
  const add = (menu, items) => { for (const i of items) append(menu, i); };

  // Build and Program menus, between View and Terminal (File 1, Edit 2, View 4, Terminal 7, Help 8)
  const build = new MenuId("FT60BuildMenu"), program = new MenuId("FT60ProgramMenu");
  append(MenuId.MenubarMainMenu, { submenu: build, title: { value: "Build", original: "Build", mnemonicTitle: "&&Build" }, order: 5, _ft60: true });
  append(MenuId.MenubarMainMenu, { submenu: program, title: { value: "Program", original: "Program", mnemonicTitle: "&&Program" }, order: 6, _ft60: true });
  add(build, [
    cmd("fmd.build", "&&Build", "1_build", 1),
    cmd("fmd.buildAndFlash", "Build and &&Flash", "1_build", 2),
    cmd("fmd.clean", "&&Clean", "1_build", 3),
    cmd("fmd.disassemble", "&&Disassemble", "2_inspect", 1),
    cmd("fmd.simulate", "Run in &&Simulator", "2_inspect", 2),
    cmd("fmd.downloadFirmware", "Download Firmware (.&&hex)", "3_out", 1),
  ]);
  add(program, [
    cmd("fmd.connectProgrammer", "&&Connect Programmer...", "1_connect", 1),
    cmd("fmd.disconnectProgrammer", "&&Disconnect Programmer", "1_connect", 2),
    cmd("fmd.flash", "&&Flash", "2_write", 1),
    cmd("fmd.buildAndFlash", "&&Build and Flash", "2_write", 2),
    cmd("fmd.programmer", "&&Programmer Page", "3_read", 1),
    cmd("fmd.readChip", "&&Read Chip", "3_read", 2),
    cmd("fmd.checkWiring", "Check &&Wiring", "3_read", 3),
    cmd("fmd.readEeprom", "Read &&EEPROM", "3_read", 4),
    cmd("fmd.readFlash", "Read Flash to File", "3_read", 5),
    cmd("fmd.connections", "Programmer Co&&nnections", "4_help", 1),
  ]);

  // File: the project commands first
  add(MenuId.MenubarFileMenu, [
    cmd("fmd.projectWizard", "New Project &&Wizard...", "0_project", 1),
    cmd("fmd.newProject", "New &&Project...", "0_project", 2),
    cmd("fmd.switchProject", "S&&witch Project...", "0_project", 3),
    cmd("fmd.openLocalFolder", "Open &&Local Folder as Project...", "0_project", 4),
    cmd("fmd.upload", "&&Upload Files...", "7_transfer", 1),
    cmd("fmd.exportWorkspace", "&&Export Workspace (.tar.gz)", "7_transfer", 2),
  ]);

  // View: the FT60 sidebar
  add(MenuId.MenubarViewMenu, [cmd("workbench.view.extension.fmd", "FT&&60 Sidebar", "3_sidebar", 0)]);

  // Help: this environment only
  add(MenuId.MenubarHelpMenu, [
    cmd("fmd.welcome", "&&Welcome", "1_welcome", 1),
    cmd("fmd.docs", "&&Documentation", "1_welcome", 2),
    cmd("fmd.connections", "Programmer &&Connections", "1_welcome", 3),
    cmd("workbench.action.showCommands", "Show All &&Commands", "2_reference", 1),
    cmd("workbench.action.keybindingsReference", "&&Keyboard Shortcuts Reference", "2_reference", 2),
    cmd("fmd.changelog", "C&&hangelog", "3_info", 1),
    cmd("workbench.action.openLicenseUrl", "View &&License", "3_info", 2),
    cmd("fmd.about", "&&About", "z_about", 1),
  ]);
}
