import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n/index.js";
import { createSketchStore } from "../../src/sketch/model.js";
import { createManagers } from "../../src/workbench/managers.js";
import { getBoard } from "../../boards/index.js";
import { mockDocument, type TestElement } from "./dom.js";

afterEach(() => { setLocale("zh-TW"); vi.unstubAllGlobals(); });

it("updates HID library availability and writes the selected board's profile", () => {
  mockDocument();
  const store = createSketchStore();
  let model = getBoard("uno-r3")!;
  const manager = createManagers(store, vi.fn(), () => model);
  const results = manager.panel.children[4];
  const card = () => Array.from(results.children).find(c => c.children[0].textContent === "Keyboard")!;
  const action = () => Array.from(card().children).at(-1) as HTMLButtonElement;
  manager.refresh();
  expect(action().disabled).toBe(true);
  expect(card().children[1].textContent).toContain("目前開發板不適用");
  expect(card().children[2].textContent).toContain("只支援 Leonardo");
  model = getBoard("leonardo")!;
  setLocale("en");
  manager.refresh();
  expect(action().disabled).toBe(false);
  expect(Array.from(card().children).some(n => n.textContent === "Supported boards: Leonardo")).toBe(true);
  action().onclick!(new Event("click") as PointerEvent);
  expect(store.get().files.find(f => f.path === "sketch.yaml")?.content).toContain("  leonardo:\n    fqbn: arduino:avr:leonardo");
  model = getBoard("uno-r3")!;
  manager.refresh();
  expect(action().disabled).toBe(true);
});

it("searches descriptions, installs dependencies, protects built-ins and shows unavailable pins", () => {
  mockDocument();
  const store = createSketchStore();
  const yaml = "profiles:\n  uno:\n    libraries:\n      - Old Display (0.4)\n";
  store.addFile("sketch.yaml");
  store.setContent("sketch.yaml", yaml);
  const manager = createManagers(store, vi.fn());
  const off = store.subscribe(() => manager.refresh());
  manager.refresh(true);
  const [search, , includeLabel, , results] = [...manager.panel.children] as HTMLElement[];
  const cards = () => Array.from(results.children);
  const named = (name: string) => cards().find(card => card.children[0].textContent === name)!;
  const action = (name: string) => Array.from(named(name).children).at(-1) as HTMLButtonElement;
  const input = search as HTMLInputElement;
  expect(cards()).toHaveLength(17);
  expect(named("Old Display (0.4)").children[1].textContent).toBe("此環境未提供");
  expect(named("Wire").children.length).toBe(4);
  expect(named("Wire").children[1].textContent).toContain("內建");
  input.value = "濕度";
  input.oninput!(new Event("input") as InputEvent);
  expect(cards()).toHaveLength(1);
  (includeLabel.children[0] as HTMLInputElement).checked = true;
  action("DHT sensor library").onclick!(new Event("click") as PointerEvent);
  expect(store.get().files[0].content).toMatch(/^#include <DHT.h>/);
  input.value = "";
  input.oninput!(new Event("input") as InputEvent);
  expect(action("Adafruit Unified Sensor").disabled).toBe(true);
  action("DHT sensor library").onclick!(new Event("click") as PointerEvent);
  expect(action("Adafruit Unified Sensor").disabled).toBe(false);
  store.setReadonly(true);
  expect(action("Servo").disabled).toBe(true);
  setLocale("en");
  manager.refresh(true);
  manager.refreshBoard();
  const board = (manager.boards as unknown as TestElement).children[0];
  expect(board.children.map(node => node.textContent)).toEqual([
    "Arduino AVR Boards", "Installed · 1.8.8", "Arduino Uno R3", "Arduino Leonardo",
  ]);
  expect(named("Old Display (0.4)").children[1].textContent).toBe("Unavailable in this environment");
  off();
});
