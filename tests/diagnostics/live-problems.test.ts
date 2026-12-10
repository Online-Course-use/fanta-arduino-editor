import { afterEach, expect, it, vi } from "vitest";
import { createLiveProblems } from "../../src/diagnostics/live-problems.js";
import { liveDiagnosticsCheckbox } from "../../src/settings/live-diagnostics.js";
import { createSettings } from "../../src/settings/index.js";

afterEach(() => vi.unstubAllGlobals());

it("renders clickable problems, clears only live markers and preserves manual output", () => {
  class Node {
    children: Node[] = [];
    parent?: Node;
    onclick?: () => void;
    textContent = "";
    setAttribute() {}
    append(node: Node) { node.parent = this; this.children.push(node); }
    replaceChildren() { this.children = []; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
  }
  vi.stubGlobal("document", { createElement: () => new Node() });
  const log = new Node(), manual = new Node();
  log.append(manual);
  const ui = { output: { node: { querySelector: () => log } }, setMarkers: vi.fn(), revealLine: vi.fn() };
  const show = createLiveProblems(ui as unknown as Parameters<typeof createLiveProblems>[0]);
  const issue = { file: "lib.h", line: 3, column: 2, message: "missing ;", severity: "error" } as const;
  show([issue]);
  expect(ui.setMarkers).toHaveBeenCalledWith("lib.h", [issue], "live");
  const row = log.children[1].children[0];
  expect(row.textContent).toContain("lib.h:3:2");
  row.onclick?.();
  expect(ui.revealLine).toHaveBeenCalledWith("lib.h", 3);
  show([]);
  expect(log.children).toEqual([manual]);
  expect(ui.setMarkers).toHaveBeenLastCalledWith("lib.h", [], "live");
});

it("persists the opt-in checkbox when its native change event fires", () => {
  vi.stubGlobal("document", { createElement: () => ({}) });
  const settings = createSettings({ getItem: () => null, setItem() {} });
  const input = liveDiagnosticsCheckbox(settings);
  expect(input.checked).toBe(false);
  input.checked = true;
  input.onchange!(new Event("change"));
  expect(settings.get().liveDiagnostics).toBe(true);
});
