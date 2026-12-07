import type { CompileSuccess } from "../../shared/compile-contract.js";
import { t } from "../i18n/index.js";
import { accessible, button, element } from "./dom.js";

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
  let monitorPanel: HTMLElement | undefined;
  let openMonitor: (() => void) | undefined;
  const outputTab = button("view.output", () => show("output"));
  const monitorTab = button("cmd.monitor", () => openMonitor?.());
  const clearButton = button("view.clear", clear, "clear-all");
  let cancel: (() => void) | null = null;
  const cancelButton = button("compile.cancel", () => cancel?.());
  cancelButton.hidden = true;
  monitorTab.hidden = true;
  function show(tab: "output" | "monitor") {
    const viewingMonitor = tab === "monitor" && !!monitorPanel;
    if (monitorPanel) monitorPanel.hidden = !viewingMonitor;
    sizes.hidden = clearButton.hidden = log.hidden = viewingMonitor;
    outputTab.setAttribute("aria-pressed", String(!viewingMonitor));
    monitorTab.setAttribute("aria-pressed", String(viewingMonitor));
  }
  head.append(outputTab, monitorTab, sizes, cancelButton, clearButton);
  show("output");
  node.append(head, log);
  return { node, refresh, clear, show,
    installMonitor(panel: HTMLElement, open: () => void) {
      monitorPanel = panel;
      openMonitor = open;
      node.append(panel);
      monitorTab.hidden = false;
      show("output");
    },
    setCancel(action: (() => void) | null) { cancel = action; cancelButton.hidden = !action; },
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
