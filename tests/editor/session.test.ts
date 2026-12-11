import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  editor: { defineTheme: vi.fn(), create: vi.fn(), createModel: vi.fn(), setModelMarkers: vi.fn() },
  MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
}));
vi.mock("monaco-editor/esm/vs/editor/editor.api.js", () => api);
vi.mock("../../src/editor/language.js", () => ({ registerSketchLanguage: () => () => {} }));
vi.mock("../../src/editor/auto-format.js", () => ({
  registerAutoFormat: () => ({ cancel: vi.fn(), run: vi.fn(), dispose: vi.fn() }),
}));
vi.mock("monaco-editor/esm/vs/editor/editor.worker.js?worker", () => ({ default: class Worker {} }));
vi.mock("monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution.js", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/browser/coreCommands.js", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/contrib/toggleTabFocusMode/browser/toggleTabFocusMode.js", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/contrib/wordOperations/browser/wordOperations.js", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/contrib/comment/browser/comment.js", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching.js", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/contrib/hover/browser/hoverContribution.js", () => ({}));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

const files = [{ path: "Blink.ino", content: "void setup() {}" }, { path: "pins.h", content: "int led;" }];
const initialView = { lineNumber: 1, column: 1, scrollTop: 0, scrollLeft: 0 };

async function openEditor() {
  vi.stubGlobal("self", {});
  const { createCodeEditor } = await import("../../src/editor/index.js");
  let view = { ...initialView };
  let change = () => {};
  const normalize = (text: string) => text.replace(/\r\n?/g, "\n");
  function model(source: string) {
    let content = normalize(source);
    const instance = {
      getValue: () => content,
      setValue: vi.fn((next: string) => {
        content = normalize(next);
        if (active === instance) { view = { ...initialView }; change(); }
      }),
      getLineCount: () => 4, getLineMaxColumn: () => 8, updateOptions: vi.fn(), dispose: vi.fn(),
    };
    return instance;
  }
  let active: ReturnType<typeof model> | null = null;
  const surface = {
    onDidChangeModelContent(fn: () => void) { change = fn; return { dispose: vi.fn() }; },
    onDidChangeCursorPosition: () => ({ dispose: vi.fn() }), updateOptions: vi.fn(),
    saveViewState: () => ({ ...view }),
    restoreViewState: vi.fn((next: typeof view | null) => { if (next) view = { ...next }; }),
    dispose: vi.fn(),
    setModel(next: ReturnType<typeof model> | null) { active = next; view = { ...initialView }; },
    getPosition: () => view,
    setPosition: vi.fn((pos: { lineNumber: number; column: number }) => { view = { ...view, ...pos }; }),
    revealPositionInCenter: vi.fn(), focus: vi.fn(),
  };
  api.editor.create.mockReturnValue(surface);
  api.editor.createModel.mockImplementation(model);
  const edits = vi.fn<(path: string, text: string) => void>();
  const editor = createCodeEditor({} as HTMLElement,
    { boardId: "uno-r3", theme: "dark", fontSize: 17, warnings: "all", language: "en" }, edits, vi.fn());
  return { editor, surface, edits, active: () => active,
    models: () => api.editor.createModel.mock.results.map(result => result.value as ReturnType<typeof model>) };
}

it("keeps models across tab switches, applies diagnostics to inactive files and updates readonly views", async () => {
  const { editor, surface, edits, models, active } = await openEditor();
  editor.sync(files, "Blink.ino", false);
  const [main, header] = models();
  editor.setMarkers("pins.h", [{ line: 2, column: 5, severity: "warning", message: "unused" }]);
  expect(api.editor.setModelMarkers).toHaveBeenCalledWith(header, "compile", [{
    startLineNumber: 2, endLineNumber: 2, startColumn: 5, endColumn: 6, severity: 4, message: "unused",
  }]);
  editor.revealLine("pins.h", 100);
  expect(active()).toBe(header);
  expect(surface.setPosition).toHaveBeenCalledWith({ lineNumber: 4, column: 1 });
  header.setValue("int pin;");
  expect(edits).toHaveBeenCalledWith("pins.h", "int pin;");
  edits.mockClear();
  editor.sync(files, "Blink.ino", true);
  expect(surface.updateOptions).toHaveBeenCalledWith({ readOnly: true });
  expect(header.getValue()).toBe("int led;");
  expect(api.editor.createModel).toHaveBeenCalledTimes(2);
  expect(edits).not.toHaveBeenCalled();
  editor.sync([files[0]], "Blink.ino", true);
  expect(header.dispose).toHaveBeenCalledOnce();
  editor.dispose();
  expect(main.dispose).toHaveBeenCalledOnce();
});

it("keeps exact source text across readonly changes, other tab edits and synchronous store echoes", async () => {
  const { editor, edits, models } = await openEditor();
  const mixed = { path: "Blink.ino", content: "a\r\nb\nc\rd" };
  let sketch = [mixed, files[1]];
  editor.sync(sketch, mixed.path, false);
  const [main, header] = models();
  expect(main.getValue()).toBe("a\nb\nc\nd");
  editor.setMarkers(mixed.path, [{ line: 2, column: 1, severity: "error", message: "diagnostic" }]);
  editor.sync(sketch, "pins.h", true);
  editor.sync(sketch, "pins.h", false);
  edits.mockImplementation((path, content) => {
    sketch = sketch.map(file => file.path === path ? { path, content } : file);
    editor.sync(sketch, path, false);
  });
  header.setValue("// user edit");
  expect(edits).toHaveBeenCalledOnce();
  expect(header.setValue).toHaveBeenCalledTimes(1);
  expect(main.setValue).not.toHaveBeenCalled();
  expect(api.editor.setModelMarkers).toHaveBeenCalledTimes(1);

  const updated = { ...mixed, content: "new\r\nlines\n" };
  sketch = [updated, sketch[1]];
  editor.sync(sketch, mixed.path, false);
  editor.sync(sketch, mixed.path, true);
  expect(main.setValue).toHaveBeenCalledExactlyOnceWith(updated.content);
  expect(edits).toHaveBeenCalledTimes(1);
  editor.dispose();
});

it("preserves active and background tab views across updates, then resets both on a fresh load", async () => {
  const { editor, surface, edits, models } = await openEditor();
  editor.sync(files, "Blink.ino", false);
  const mainView = { lineNumber: 2, column: 4, scrollTop: 30, scrollLeft: 2 };
  const headerView = { lineNumber: 3, column: 5, scrollTop: 60, scrollLeft: 4 };
  surface.restoreViewState(mainView);
  editor.sync(files, "pins.h", false);
  surface.restoreViewState(headerView);

  const updated = files.map(file => ({ ...file, content: file.content + "\n// updated" }));
  editor.sync(updated, "pins.h", false, { preserveView: true });
  expect(surface.saveViewState()).toEqual(headerView);
  editor.sync(updated, "Blink.ino", false);
  expect(surface.saveViewState()).toEqual(mainView);
  editor.sync(updated, "pins.h", false);
  expect(surface.saveViewState()).toEqual(headerView);

  const previousModels = models();
  editor.sync(updated, "Blink.ino", false, { preserveView: false });
  expect(surface.saveViewState()).toEqual(initialView);
  editor.sync(updated, "pins.h", false);
  expect(surface.saveViewState()).toEqual(initialView);
  for (const model of previousModels) expect(model.dispose).toHaveBeenCalledOnce();
  expect(edits).not.toHaveBeenCalled();
  editor.dispose();
});
