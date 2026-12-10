import type { CompileDiagnostic } from "../../shared/compile-contract.js";
import { t } from "../i18n/index.js";
import type { createWorkbench } from "../workbench/index.js";

export function createLiveProblems(ui: Pick<ReturnType<typeof createWorkbench>, "output" | "setMarkers" | "revealLine">) {
  const list = document.createElement("section");
  const marked = new Set<string>();
  return (entries: CompileDiagnostic[]) => {
    for (const file of marked) ui.setMarkers(file, [], "live");
    marked.clear();
    list.remove();
    list.replaceChildren();
    if (!entries.length) return;
    list.setAttribute("aria-label", t("language.problems"));
    const groups = new Map<string, CompileDiagnostic[]>();
    for (const item of entries) {
      const group = groups.get(item.file) ?? [];
      group.push(item);
      groups.set(item.file, group);
      const row = document.createElement("button");
      row.type = "button";
      row.className = "log-" + (item.severity === "note" ? "info" : item.severity);
      row.textContent = item.file + ":" + item.line + ":" + item.column + " · " + item.message;
      row.onclick = () => ui.revealLine(item.file, item.line);
      list.append(row);
    }
    for (const [file, markers] of groups) { ui.setMarkers(file, markers, "live"); marked.add(file); }
    ui.output.node.querySelector('[role="log"]')?.append(list);
  };
}
