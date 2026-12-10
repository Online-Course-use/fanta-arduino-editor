import { afterEach, expect, it, vi } from "vitest";
import type { editor as Monaco } from "monaco-editor/esm/vs/editor/editor.api.js";
import { registerAutoFormat } from "../../src/editor/auto-format.js";
import type { FormatReply, FormatRequest } from "../../src/editor/format-worker.js";
import { setLocale, t } from "../../src/i18n/index.js";

vi.mock("monaco-editor/esm/vs/editor/editor.api.js", () => ({ editor: { EditorOption: { readOnly: 1 } } }));
vi.mock("monaco-editor/esm/vs/editor/contrib/contextmenu/browser/contextmenu.js", () => ({}));
const workers: MockWorker[] = [];
class MockWorker {
  constructor() { workers.push(this); }
  postMessage = vi.fn<(request: FormatRequest) => void>();
  onmessage!: (event: { data: FormatReply }) => void;
  onerror!: () => void;
  terminate = vi.fn();
  reply(text?: string) {
    this.onmessage({ data: { id: this.postMessage.mock.lastCall![0].id, text } });
  }
}
vi.mock("../../src/editor/format-worker.ts?worker", () => ({ get default() { return MockWorker; } }));

const original = "int x=1;";
const formatted = "int x = 1;";
function setup() {
  const model = {
    getValue: () => original, getLanguageId: vi.fn(() => "cpp"), getVersionId: vi.fn(() => 1),
    getFullModelRange: () => ({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 9 }),
  };
  const editor = {
    getModel: vi.fn(() => model), getOption: vi.fn(() => false),
    getSelections: () => [{ selectionStartLineNumber: 1, selectionStartColumn: 3, positionLineNumber: 1, positionColumn: 3 }],
    pushUndoStop: vi.fn(), executeEdits: vi.fn(),
    addAction: vi.fn((_action: Monaco.IActionDescriptor) => ({ dispose: vi.fn() })),
  };
  const report = vi.fn();
  const formatter = registerAutoFormat(editor as unknown as Monaco.IStandaloneCodeEditor, () => "Demo.ino", report);
  return { model, editor, report, formatter };
}
afterEach(() => { vi.useRealTimers(); workers.length = 0; setLocale("zh-TW"); });

it("loads on first use and applies one undoable edit with the current selection", () => {
  const { editor, model, formatter } = setup();
  try {
    expect(workers).toHaveLength(0);
    setLocale("en");
    const action = editor.addAction.mock.lastCall![0];
    expect(action).toMatchObject({ label: "Auto Format", precondition: "!editorReadonly && editorLangId == cpp",
      contextMenuGroupId: "1_modification" });
    action.run(editor as unknown as Monaco.IStandaloneCodeEditor);
    formatter.run();
    const [worker] = workers;
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 1, path: "Demo.ino", source: original });
    worker.reply(formatted);
    expect(editor.executeEdits).toHaveBeenCalledExactlyOnceWith("arduino.autoFormat",
      [{ range: model.getFullModelRange(), text: formatted }], editor.getSelections());
    const [before, after] = editor.pushUndoStop.mock.invocationCallOrder;
    expect(before).toBeLessThan(editor.executeEdits.mock.invocationCallOrder[0]);
    expect(after).toBeGreaterThan(editor.executeEdits.mock.invocationCallOrder[0]);
    formatter.run();
    worker.reply(original);
    expect(editor.executeEdits).toHaveBeenCalledTimes(1);
    expect(workers).toHaveLength(1);
  } finally { formatter.dispose(); }
});

it("skips readonly and non-code files and ignores replies after edits, tab switches or disposal", () => {
  const { model, editor, report, formatter } = setup();
  editor.getOption.mockReturnValue(true);
  formatter.run();
  editor.getOption.mockReturnValue(false);
  model.getLanguageId.mockReturnValue("plaintext");
  formatter.run();
  expect(workers).toHaveLength(0);
  model.getLanguageId.mockReturnValue("cpp");
  formatter.run();
  const [worker] = workers;
  model.getVersionId.mockReturnValue(2);
  worker.reply(formatted);
  formatter.run();
  editor.getModel.mockReturnValueOnce({ ...model });
  worker.reply(formatted);
  formatter.run();
  editor.getOption.mockReturnValueOnce(true);
  worker.reply(formatted);
  formatter.run();
  formatter.cancel();
  worker.reply(formatted);
  formatter.run();
  formatter.dispose();
  worker.reply(formatted);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(editor.executeEdits).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});

it.each(["en", "zh-TW"] as const)("reports failures in %s and allows a new attempt", language => {
  setLocale(language);
  const { editor, report, formatter } = setup();
  try {
    formatter.run();
    workers[0].reply();
    expect(report).toHaveBeenCalledWith(new Error(t("format.failed")));
    formatter.run();
    workers[0].onerror();
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(editor.executeEdits).not.toHaveBeenCalled();
    formatter.run();
    workers[1].reply(formatted);
    expect(editor.executeEdits).toHaveBeenCalledOnce();
  } finally { formatter.dispose(); }
});

it.each(["en", "zh-TW"] as const)("times out once in %s and retries the same version with a fresh worker", language => {
  vi.useFakeTimers();
  setLocale(language);
  const { editor, report, formatter } = setup();
  try {
    formatter.run();
    const [stalled] = workers;
    vi.advanceTimersByTime(29_999);
    formatter.run();
    expect(stalled.postMessage).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(stalled.terminate).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledExactlyOnceWith(new Error(t("format.failed")));
    formatter.run();
    expect(workers).toHaveLength(2);
    stalled.reply(formatted);
    expect(editor.executeEdits).not.toHaveBeenCalled();
    workers[1].reply(formatted);
    expect(editor.executeEdits).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(30_000);
    expect(report).toHaveBeenCalledOnce();
    expect(workers[1].terminate).not.toHaveBeenCalled();
  } finally { formatter.dispose(); }
});

it("restarts the deadline for a newer request and ignores the earlier reply", () => {
  vi.useFakeTimers();
  const { model, report, formatter } = setup();
  try {
    formatter.run();
    const [worker] = workers;
    const first = worker.postMessage.mock.calls[0][0];
    vi.advanceTimersByTime(20_000);
    model.getVersionId.mockReturnValue(2);
    formatter.run();
    worker.onmessage({ data: { id: first.id, text: formatted } });
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(29_999);
    expect(worker.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledOnce();
  } finally { formatter.dispose(); }
});

it.each(["cancel", "dispose"] as const)("clears the pending timeout on %s", action => {
  vi.useFakeTimers();
  const { formatter, report } = setup();
  formatter.run();
  expect(vi.getTimerCount()).toBe(1);
  formatter[action]();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(30_000);
  expect(report).not.toHaveBeenCalled();
  if (action === "cancel") {
    expect(workers[0].terminate).not.toHaveBeenCalled();
    formatter.dispose();
  }
});
