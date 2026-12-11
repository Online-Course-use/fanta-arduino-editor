import type { CompileSuccess } from "../../shared/compile-contract.js";
import { t, type MessageKey } from "../i18n/index.js";
import { accessible, button, element, label } from "./dom.js";
import type { SerialPanel } from "./monitor.js";

export function createOutput() {
  const node = element("section", "output");
  accessible(node, "view.output");
  const head = element("header", "pane-heading");
  const sizes = element("span", "sizes");
  const log = element("div", "output-log");
  log.setAttribute("role", "log");
  log.tabIndex = 0;
  let usage: CompileSuccess["size"] | null = null;
  function refresh() {
    sizes.textContent = usage ? (["flash", "ram"] as const).map(kind => {
      const [used, capacity] = usage![kind];
      return t(`view.${kind}`, { used, capacity });
    }).join("   ·   ") : "";
  }
  function clear() {
    log.replaceChildren();
    usage = null;
    refresh();
  }
  let monitorPanel: SerialPanel | undefined;
  let openMonitor: (() => void) | undefined;
  const outputTab = button("view.output", () => show("output"));
  const monitorTab = button("cmd.monitor", () => openMonitor?.());
  const plotterTab = button("cmd.plotter", openPlotter);
  const clearButton = button("view.clear", clear, "clear-all");
  let cancel: (() => void) | null = null;
  const cancelButton = button("compile.cancel", () => cancel?.());
  cancelButton.hidden = true;
  plotterTab.hidden = monitorTab.hidden = true;
  function openPlotter() {
    show("plotter");
    monitorPanel?.open();
  }
  function show(tab: "output" | "monitor" | "plotter") {
    const serialView = monitorPanel && tab !== "output" ? tab : null;
    if (monitorPanel) {
      monitorPanel.hidden = serialView === null;
      monitorPanel.setView(serialView);
    }
    sizes.hidden = clearButton.hidden = log.hidden = serialView !== null;
    outputTab.setAttribute("aria-pressed", String(serialView === null));
    monitorTab.setAttribute("aria-pressed", String(serialView === "monitor"));
    plotterTab.setAttribute("aria-pressed", String(serialView === "plotter"));
  }
  head.append(outputTab, monitorTab, plotterTab, sizes, cancelButton, clearButton);
  show("output");
  node.append(head, log);
  return { node, refresh, clear, show, openPlotter,
    installMonitor(panel: SerialPanel, open: () => void) {
      monitorPanel = panel;
      panel.id = "serial-panel";
      monitorTab.setAttribute("aria-controls", panel.id);
      plotterTab.setAttribute("aria-controls", panel.id);
      openMonitor = open;
      node.append(panel);
      plotterTab.hidden = monitorTab.hidden = false;
      show("output");
    },
    setCancel(action: (() => void) | null, labelKey: MessageKey = "compile.cancel") {
      cancel = action;
      label(cancelButton, labelKey);
      cancelButton.hidden = !action;
    },
    append(text: string, kind: "info" | "error" | "warning" = "info", onSelect?: () => void) {
      const row = onSelect ? element("button") : element("div");
      row.className = "log-" + kind;
      row.textContent = text;
      if (onSelect) row.onclick = onSelect;
      log.append(row);
      log.scrollTop = log.scrollHeight;
    },
    setSizes(size: CompileSuccess["size"] | null) { usage = size; refresh(); },
  };
}
