import { afterEach, expect, it, vi } from "vitest";
import { createSettings } from "../../src/settings/index.js";
import { createSketchStore } from "../../src/sketch/model.js";
import { createWorkbench } from "../../src/workbench/index.js";

const editor = vi.hoisted(() => ({ sync: vi.fn(), revealLine: vi.fn(), configure: vi.fn(), format: vi.fn(), dispose: vi.fn() }));
vi.mock("../../src/editor/index.js", () => ({ createCodeEditor: () => editor }));

import { mockDocument, TestElement } from "./dom.js";

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("routes Auto Format from Tools only for an editable code tab", () => {
  const controls = mockDocument();
  const store = createSketchStore({ name: "Blink", files: [
    { path: "Blink.ino", content: "void setup(){}" }, { path: "notes.txt", content: "class notes" },
  ] });
  const bench = createWorkbench(new TestElement() as unknown as HTMLElement, store, createSettings());
  try {
    const item = controls.find(n => n.dataset.command === "format") as TestElement & { onclick(): void };
    const click = () => item.onclick();
    click();
    expect(editor.format).toHaveBeenCalledTimes(1);
    bench.revealLine("notes.txt", 1);
    click();
    bench.revealLine("Blink.ino", 1);
    store.setReadonly(true);
    click();
    expect(editor.format).toHaveBeenCalledTimes(1);
    store.setReadonly(false);
    click();
    expect(editor.format).toHaveBeenCalledTimes(2);
  } finally { bench.dispose(); }
});

it("does not reconfigure Monaco when only panel height or warnings change", () => {
  mockDocument();
  const settings = createSettings();
  const bench = createWorkbench(new TestElement() as unknown as HTMLElement, createSketchStore(), settings);
  try {
    editor.configure.mockClear();
    settings.update({ panelHeight: 290 });
    settings.update({ warnings: "all" });
    expect(editor.configure).not.toHaveBeenCalled();
    settings.update({ theme: "dark" });
    settings.update({ fontSize: 18 });
    settings.update({ panelHeight: 350 });
    expect(editor.configure).toHaveBeenCalledTimes(2);
  } finally { bench.dispose(); }
});

it("shows the saved board and updates the toolbar and status bar when the board changes", () => {
  const controls = mockDocument();
  const settings = createSettings({ getItem: () => '{"boardId":"leonardo"}', setItem: vi.fn() });
  const root = new TestElement();
  const bench = createWorkbench(root as unknown as HTMLElement, createSketchStore(), settings);
  try {
    const button = controls.find(node => node.dataset.accessible === "cmd.board")!;
    const status = root.children[3];
    for (const name of ["Arduino Leonardo", "Arduino Uno R3"]) {
      expect(button.textContent).toContain(name);
      expect(status.children.some(node => node.textContent.startsWith(name))).toBe(true);
      if (name === "Arduino Leonardo") settings.update({ boardId: "uno-r3" });
    }
  } finally { bench.dispose(); }
});

it("suspends workbench shortcuts while a picker dialog is open and resumes them on close", () => {
  mockDocument();
  vi.stubGlobal("HTMLInputElement", class extends TestElement {});
  const keyListeners = vi.spyOn(document, "addEventListener");
  const root = new TestElement();
  const picker = document.createElement("dialog");
  const query = vi.fn((selector: string) => selector === "dialog[open]" && picker.open ? picker : null);
  Object.assign(root, { querySelector: query });
  const callbacks = { upload: vi.fn(), verify: vi.fn(), open: vi.fn() };
  const bench = createWorkbench(root as unknown as HTMLElement, createSketchStore(), createSettings(), callbacks);
  root.append(picker as unknown as TestElement);
  try {
    const keydown = keyListeners.mock.calls.find(([event]) => event === "keydown")![1] as (e: KeyboardEvent) => void;
    for (const open of [true, false]) {
      picker.open = open;
      for (const key of ["u", "r", "o"]) {
        const event = Object.assign(new Event("keydown", { cancelable: true }), { key, ctrlKey: true });
        Object.defineProperty(event, "target", { value: document.body });
        keydown(event as KeyboardEvent);
        expect(event.defaultPrevented).toBe(!open);
      }
      for (const command of Object.values(callbacks)) expect(command).toHaveBeenCalledTimes(open ? 0 : 1);
    }
    expect(query).toHaveBeenCalledWith("dialog[open]");
  } finally { bench.dispose(); keyListeners.mockRestore(); }
});

it("loads through SketchStore once per request, selects the expected tab and observes direct readonly changes", () => {
  const controls = mockDocument();
  const sketch = { name: "Blink", files: [
    { path: "Blink.ino", content: "void setup() {}" }, { path: "pins.h", content: "// pins" },
  ] };
  const store = createSketchStore(sketch);
  const bench = createWorkbench(new TestElement() as unknown as HTMLElement, store, createSettings());
  try {
    bench.revealLine("pins.h", 1);
    editor.sync.mockClear();
    const update = { ...sketch, files: sketch.files.map(f => ({ ...f, content: f.content + "\n" })) };
    bench.load(update, { preserveView: true });
    expect(store.get()).toEqual(update);
    expect(store.canUndoReplace()).toBe(false);
    expect(editor.sync).toHaveBeenCalledExactlyOnceWith(update.files, "pins.h", false, { preserveView: true });

    const add = controls.find(node => node.dataset.accessible === "sketch.add")!;
    const lock = controls.find(node => node.dataset.label === "status.readonly")!;
    store.setReadonly(true);
    expect(editor.sync).toHaveBeenLastCalledWith(update.files, "pins.h", true, undefined);
    expect([add.disabled, lock.hidden]).toEqual([true, false]);
    expect(() => bench.load({ ...update, files: [] }, { preserveView: false })).toThrow();
    store.setReadonly(false);
    expect(editor.sync).toHaveBeenLastCalledWith(update.files, "pins.h", false, undefined);
    expect([add.disabled, lock.hidden]).toEqual([false, true]);

    bench.load(update, { preserveView: false });
    expect(editor.sync).toHaveBeenLastCalledWith(update.files, "Blink.ino", false, { preserveView: false });
    bench.revealLine("pins.h", 1);
    bench.load({ ...update, files: [update.files[0]] }, { preserveView: true });
    expect(editor.sync).toHaveBeenLastCalledWith([update.files[0]], "Blink.ino", false, { preserveView: true });
  } finally { bench.dispose(); }
});
