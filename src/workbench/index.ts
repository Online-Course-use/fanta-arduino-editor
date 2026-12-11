import { createCodeEditor } from "../editor/index.js";
import { fileLanguage } from "../editor/diagnostics.js";
import { isMessageKey, locale, onLocaleChange, t } from "../i18n/index.js";
import type { SettingsStore } from "../settings/index.js";
import type { ReplaceReason, Sketch, SketchStore } from "../sketch/types.js";
import type { SaveState } from "../host/types.js";
import { enabled, shortcutCommand, type Callbacks, type Command } from "./commands.js";
import { accessible, button, element, label, translate } from "./dom.js";
import { createMenubar } from "./menubar.js";
import { createOutput } from "./output.js";
import { bindPanelSplitter } from "./panel-splitter.js";
import { createSearch } from "./search.js";
import { createDialogs } from "./dialogs.js";
import { createManagers } from "./managers.js";


export function createWorkbench(root: HTMLElement, store: SketchStore, settings: SettingsStore, callbacks: Callbacks = {}) {
  const output = createOutput();
  const dialogs = createDialogs(settings);
  const toolbar = element("div", "toolbar");
  toolbar.setAttribute("role", "group");
  accessible(toolbar, "view.toolbar");
  const tool = (cmd: Command, glyph: string) => button(`cmd.${cmd}`, () => run(cmd), glyph);
  const verify = tool("verify", "check");
  const upload = tool("upload", "arrow-right");
  const boardSelect = element("button", "board-select");
  accessible(boardSelect, "cmd.board");
  boardSelect.setAttribute("aria-haspopup", "dialog");
  boardSelect.onclick = () => run("board");
  const spacer = element("span", "spacer");
  const plotter = tool("plotter", "graph-line");
  toolbar.append(verify, upload, boardSelect, spacer, plotter, tool("monitor", "debug-console"));

  const workspace = element("div", "workspace");
  const rail = element("nav", "activity");
  accessible(rail, "view.sidebar");
  const sidebar = element("aside", "sidebar");
  const sidebarHeading = element("h2", "pane-heading");
  const files = element("div", "file-list");
  const managers = createManagers(store, report, settings.currentBoard);
  files.id = "sketch-files";
  managers.boards.id = "boards-manager";
  managers.panel.id = "library-manager";
  sidebar.append(sidebarHeading, files, managers.boards, managers.panel);
  type Panel = "files" | "boards" | "libraries";
  let panel: Panel = "files";
  const panels = (["files", "boards", "libraries"] as const).map((name, i) => {
    const control = button(`view.${name}`, () => { panel = name; refreshPanel(); }, ["files", "circuit-board", "library"][i]);
    control.setAttribute("aria-controls", [files.id, managers.boards.id, managers.panel.id][i]);
    rail.append(control);
    return { name, control };
  });
  rail.append(button("cmd.find", () => run("find"), "search"));
  rail.append(element("span", "spacer"), tool("settings", "settings-gear"));
  function refreshPanel() {
    label(sidebarHeading, `view.${panel}`);
    files.hidden = panel !== "files";
    managers.boards.hidden = panel !== "boards";
    managers.panel.hidden = panel !== "libraries";
    if (panel === "boards") managers.refreshBoard();
    if (panel === "libraries") managers.refresh(true);
    for (const { name, control } of panels) control.setAttribute("aria-pressed", String(panel === name));
  }

  const center = element("div", "center");
  const strip = element("div", "tab-strip");
  const tabs = element("div", "tabs");
  tabs.setAttribute("role", "tablist");
  accessible(tabs, "view.tabs");
  const edits = (["add", "rename", "remove"] as const).map((action, index) =>
    button(`sketch.${action}`, () => editFile(action), ["add", "edit", "trash"][index]));
  strip.append(tabs, ...edits);
  const editorPanel = element("div", "code-pane");
  editorPanel.id = "code-pane";
  editorPanel.setAttribute("role", "tabpanel");
  const editing = element("div", "editing");
  editing.append(editorPanel);
  const stack = element("div", "pane-stack");
  const divider = element("div", "panel-divider");
  output.node.id = "output-panel";
  divider.setAttribute("aria-controls", output.node.id);
  stack.append(editing, divider, output.node);
  center.append(strip, stack);
  workspace.append(rail, sidebar, center);

  const status = element("footer", "status");
  const cursor = element("span");
  const locked = label(element("span"), "status.readonly");
  const connection = element("span");
  const save = element("span");
  save.setAttribute("role", "status");
  status.append(cursor, locked, element("span", "spacer"), connection, save);
  const menu = createMenubar(run, available);
  root.classList.add("workbench");
  root.replaceChildren(menu.bar, toolbar, workspace, status, dialogs.dialog);
  const disposeSplitter = bindPanelSplitter(stack, divider, settings);
  let active = store.get().name + ".ino";
  let board = settings.currentBoard().name;
  let port: string | null = null;
  let saveState: SaveState = { state: "disabled" };
  let position = { line: 1, column: 1 };
  function refreshCursor() { cursor.textContent = t("status.cursor", position); }
  const editor = createCodeEditor(editorPanel, settings.get(), (path, content) => {
    try { store.setContent(path, content); }
    catch (error) { report(error); refreshSketch(); }
  }, (line, column) => { position = { line, column }; refreshCursor(); }, select, report);

  const search = createSearch(editor.find, editor.replace, editor.focus);
  editing.prepend(search.node);

  function report(error: unknown) {
    const key = error instanceof Error && "messageKey" in error ? error.messageKey : null;
    const message = isMessageKey(key) ? t(key) : error instanceof Error ? error.message : String(error);
    output.show("output");
    output.append(message, "error");
    return message;
  }
  let busy = false;
  function available(command: Command) {
    if (command === "format" && fileLanguage(active) !== "cpp") return false;
    return !(busy && ["verify", "upload", "export", "board", "selectBoard", "choosePort"].includes(command)) &&
      enabled(command, store.readonly(), store.canUndoReplace());
  }
  function run(command: Command) {
    if (!available(command)) return;
    const callback = callbacks[command];
    if (callback) {
      try { Promise.resolve(callback()).catch(report); } catch (error) { report(error); }
      return;
    }
    switch (command) {
      case "plotter": output.openPlotter(); break;
      case "settings": dialogs.settings(); break;
      case "about": dialogs.about(import.meta.env.VITE_SOURCE_URL || "https://github.com/Online-Course-use/fanta-arduino-editor"); break;
      case "board": dialogs.board(board, port, () => run("choosePort")); break;
      case "restore": replaceView(() => store.undoReplace(), { preserveView: false }); break;
      case "undo": case "redo": editor.run(command); break;
      case "comment": editor.run("editor.action.commentLine"); break;
      case "format": editor.format(); break;
      case "find": case "replace": search.open(command === "replace", editor.selectedText()); break;
      default: output.append(t("cmd.unavailable", { action: t(`cmd.${command}`) })); break;
    }
  }

  function editFile(action: "add" | "rename" | "remove") {
    const source = active;
    dialogs.file(action, source, value => {
      try {
        if (action === "remove") store.removeFile(source);
        else {
          if (action === "add") store.addFile(value);
          else store.renameFile(source, value);
          select(value);
        }
        return undefined;
      } catch (error) {
        return report(error);
      }
    });
  }

  function select(path: string) {
    if (!store.get().files.some(f => f.path === path)) return;
    active = path;
    refreshSketch();
  }
  function refreshStatus() {
    boardSelect.textContent = board + "  ▾";
    connection.textContent = board + " · " + (port ?? t("status.noPort"));
    save.textContent = t(`save.${saveState.state}`);
    save.title = [saveState.at, saveState.message].filter(Boolean).join(" · ");
    save.dataset.state = saveState.state;
    locked.hidden = !store.readonly();
    refreshCursor();
  }
  function focusTab() {
    tabs.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
  }
  tabs.onkeydown = event => {
    const paths = store.get().files.map(f => f.path);
    const index = paths.indexOf(active);
    let next: string;
    switch (event.key) {
      case "ArrowLeft": next = paths[(index + paths.length - 1) % paths.length]; break;
      case "ArrowRight": next = paths[(index + 1) % paths.length]; break;
      case "Home": next = paths[0]; break;
      case "End": next = paths[paths.length - 1]; break;
      default: return;
    }
    event.preventDefault();
    select(next);
    focusTab();
  };
  let lastFiles = "";
  function refreshSketch(load?: { preserveView: boolean }) {
    const sketch = store.get();
    if (load?.preserveView === false || !sketch.files.some(f => f.path === active)) active = sketch.name + ".ino";
    editor.sync(sketch.files, active, store.readonly(), load);
    const structure = JSON.stringify(sketch.files.map(f => f.path));
    if (lastFiles !== structure) {
      lastFiles = structure;
      tabs.replaceChildren();
      files.replaceChildren();
      for (const [index, { path }] of sketch.files.entries()) {
        const tab = element("button");
        tab.id = "file-tab-" + index;
        tab.textContent = path;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", editorPanel.id);
        tab.onclick = () => select(path);
        tabs.append(tab);
        const file = element("button");
        file.textContent = path;
        file.onclick = () => select(path);
        files.append(file);
      }
    }
    for (const [index, { path }] of sketch.files.entries()) {
      const tab = tabs.children[index] as HTMLButtonElement;
      tab.tabIndex = path === active ? 0 : -1;
      tab.setAttribute("aria-selected", String(active === path));
      files.children[index].setAttribute("aria-current", String(active === path));
      if (active === path) editorPanel.setAttribute("aria-labelledby", tab.id);
    }
    edits.forEach((btn, index) => { btn.disabled = store.readonly() || (index === 2 && active === sketch.name + ".ino"); });
    if (store.readonly()) search.setReplace(false);
    if (panel === "libraries") managers.refresh();
    menu.refresh();
    refreshStatus();
  }

  function refreshLocale() {
    document.documentElement.lang = locale();
    document.title = t("app.title");
    translate(root);
    divider.title = [t("view.output"), t("cmd.monitor"), t("cmd.plotter")].join(" / ");
    divider.setAttribute("aria-label", divider.title);
    refreshPanel();
    refreshStatus();
    output.refresh();
    search.refresh();
    configure();
  }
  let editorLanguage = locale();
  let appearance = settings.get();
  function configure() {
    const next = settings.get();
    if (appearance.boardId !== next.boardId) {
      board = settings.currentBoard().name;
      managers.refresh();
      refreshStatus();
    }
    if (root.dataset.theme !== next.theme) root.dataset.theme = next.theme;
    // A locale change also updates Monaco's textbox label.
    if (appearance.theme !== next.theme || appearance.fontSize !== next.fontSize || editorLanguage !== locale())
      editor.configure(next);
    appearance = next;
    editorLanguage = locale();
  }
  // Capture shortcuts before Monaco consumes the key. Leave form controls their native editing shortcuts.
  function keydown(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented || root.querySelector("dialog[open]")) return;
    if (event.target !== document.body && !root.contains(event.target as Node)) return;
    const cmd = shortcutCommand(event);
    if (!cmd) return;
    if (event.target instanceof HTMLInputElement && !["save", "verify", "upload", "find", "replace"].includes(cmd)) return;
    event.preventDefault();
    event.stopPropagation();
    run(cmd);
  }
  let loading = false;
  function replaceView(change: () => void, options: { preserveView: boolean }) {
    loading = true;
    try { change(); }
    finally { loading = false; }
    refreshSketch(options);
  }
  const offSketch = store.subscribe(() => { if (!loading) refreshSketch(); });
  const offLocale = onLocaleChange(refreshLocale);
  const offSettings = settings.subscribe(configure);
  document.addEventListener("keydown", keydown, true);
  refreshSketch();
  refreshLocale();
  return {
    output, setMarkers: editor.setMarkers, report,
    setBusy(value: boolean) {
      busy = value;
      verify.disabled = upload.disabled = boardSelect.disabled = busy;
      menu.refresh();
    },
    notice(key: "host.authorized") {
      const notice = label(element("strong"), key);
      notice.setAttribute("role", "alert");
      status.prepend(notice);
    },
    load(sketch: Sketch, options: { preserveView: boolean }) {
      replaceView(() => store.replace(sketch, "load"), options);
      if (dialogs.dialog.open) dialogs.dialog.close();
    },
    replace(sketch: Sketch, reason: Exclude<ReplaceReason, "load">) {
      replaceView(() => store.replace(sketch, reason), { preserveView: false });
    },
    revealLine(path: string, line: number) { select(path); editor.revealLine(path, line); },
    setSaveState(state: SaveState) { saveState = state; refreshStatus(); },
    setBoardPort(name: string, portName: string | null) { board = name; port = portName; refreshStatus(); },
    setReadonly(value: boolean) { store.setReadonly(value); },
    dispose() {
      disposeSplitter(); offSettings(); offLocale(); offSketch();
      menu.dispose(); editor.dispose();
      document.removeEventListener("keydown", keydown, true);
      root.replaceChildren();
    },
  };
}
