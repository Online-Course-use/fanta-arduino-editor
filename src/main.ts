import "./styles/workbench.css";
import { listBoards } from "../boards/index.js";
import { compile } from "./compile/client.js";
import { createLiveDiagnostics } from "./diagnostics/live.js";
import { createLiveProblems } from "./diagnostics/live-problems.js";
import { createCompileTokenProvider, startHost } from "./host/index.js";
import { onLocaleChange, t } from "./i18n/index.js";
import { BAUD_RATES, createMonitor, createPortManager, getWebSerial } from "./serial/index.js";
import { createSettings } from "./settings/index.js";
import { blankSketch, createSketchStore, downloadBlob } from "./sketch/index.js";
import { getUploader } from "./upload/index.js";
import type { Callbacks } from "./workbench/commands.js";
import { createWorkbench } from "./workbench/index.js";
import { createMonitorPanel } from "./workbench/monitor.js";
import { chooseInDialog } from "./workbench/picker.js";
import { createBuildActions } from "./app/build.js";
import { createFileActions } from "./app/files.js";
import { connectPlatform } from "./app/platform.js";
import { createBoardSelection } from "./app/ports.js";

function start(root: HTMLElement) {
  const settings = createSettings();
  const currentBoard = settings.currentBoard;
  const boards = listBoards();
  const newSketch = () => blankSketch("Sketch", currentBoard());
  const store = createSketchStore(newSketch());
  const callbacks: Callbacks = {};
  const ui = createWorkbench(root, store, settings, callbacks);
  const files = createFileActions(root, store, (sketch, reason) => ui.replace(reason === "new" ? newSketch() : sketch, reason));
  const ports = createPortManager(getWebSerial(), boards);
  const monitor = createMonitor(ports);
  function selectBoard(boardId: string) {
    if (boardId !== currentBoard().id) settings.update({ boardId });
  }
  const selection = createBoardSelection(ports, {
    boards, current: currentBoard, select: selectBoard,
    confirm: (signal, choices) => chooseInDialog(root, "cmd.board", "serial.confirmBoard", signal, choices),
    display: ui.setBoardPort,
    announce: message => ui.output.append(message),
  });
  let shown = true;
  let session = new AbortController();
  function stop() {
    session.abort();
    live.reset();
    files.cancel();
    build.cancel("compile.stopped");
    void ports.releaseAll().catch(ui.report);
  }
  function visible(value: boolean) {
    if (!value) stop();
    else if (session.signal.aborted) session = new AbortController();
  }
  const platform = connectPlatform(store, ui, handlers => startHost({ ...handlers,
    loadProject: (sketch, options) => handlers.loadProject(sketch ?? newSketch(), options),
  }), {
    beforeLoad(refresh) {
      live.reset();
      files.cancel();
      // The host reloads a watched student's sketch every few seconds. Keep the running job and its output.
      if (refresh) { build.refresh(); return; }
      build.cancel("compile.stopped");
      session.abort();
      if (shown) session = new AbortController();
      ui.output.clear();
    },
    changed() { build.changed(); live.changed(); },
    visible(value) { shown = value; visible(value); },
    download: files.download,
  });
  const allowed = () => !platform.bridge.parentOriginRejected && !session.signal.aborted;
  const getToken = createCompileTokenProvider(platform.bridge);
  const live = createLiveDiagnostics({
    store, settings, boardId: () => currentBoard().id, getToken,
    canCompile: () => platform.bridge.embedded && allowed(),
    publish: createLiveProblems(ui),
  });
  function ensure(signal: AbortSignal, choose = false) {
    if (!allowed()) throw new Error(t("host.authorized"));
    return selection.ensure(AbortSignal.any([signal, session.signal]), choose);
  }
  const build = createBuildActions({
    board: currentBoard, store, ui, ports, compile, warnings: () => settings.get().warnings,
    canCompile: () => platform.bridge.embedded && !platform.bridge.parentOriginRejected,
    getToken, getUploader, download: downloadBlob,
    ensurePort: ensure,
  });
  let lastBoardId = currentBoard().id;
  const offBoard = settings.subscribe(({ boardId }) => {
    if (boardId !== lastBoardId) {
      lastBoardId = boardId;
      build.changed();
      selection.refresh();
    }
  });
  const panel = createMonitorPanel(monitor, BAUD_RATES, currentBoard().monitorBaud, async baud => {
    const signal = session.signal;
    if (await ensure(signal) && !signal.aborted) await monitor.start(baud);
  }, ui.report);
  function openMonitor() { ui.output.show("monitor"); panel.open(); }
  ui.output.installMonitor(panel.panel, openMonitor);
  Object.assign(callbacks, { new: files.new, open: files.open, examples: files.examples,
    download: files.download, save: platform.save, verify: () => live.manual(build.verify),
    upload: () => live.manual(build.upload), export: () => live.manual(build.export),
    monitor: openMonitor, choosePort: async () => { await ensure(session.signal, true); },
    selectBoard: async () => {
      const current = currentBoard();
      const id = await chooseInDialog(root, "cmd.selectBoard", "serial.selectBoard", session.signal,
        [current, ...boards.filter(board => board.id !== current.id)]);
      if (id) selection.choose(id);
    } });
  const offLocale = onLocaleChange(selection.refresh);
  if (allowed() && ports.supported()) void ports.restore().catch(ui.report);
  window.addEventListener("pagehide", stop);
  function resume() { if (shown) visible(true); }
  window.addEventListener("pageshow", resume);
  return () => {
    stop();
    live.dispose();
    window.removeEventListener("pagehide", stop);
    window.removeEventListener("pageshow", resume);
    platform.dispose(); offLocale(); offBoard(); selection.dispose(); panel.dispose(); ui.dispose();
  };
}

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  const dispose = start(root);
  import.meta.hot?.dispose(dispose);
}
