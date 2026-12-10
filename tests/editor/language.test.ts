import { expect, it, vi } from "vitest";
import type * as Monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import { registerSketchLanguage } from "../../src/editor/language.js";
import { createSymbolIndex, type SymbolRequest } from "../../src/editor/symbols.js";

const api = vi.hoisted(() => {
  const registration = () => ({ dispose: vi.fn() });
  return {
    Range: class { constructor(readonly startLineNumber: number, readonly startColumn: number,
      readonly endLineNumber: number, readonly endColumn: number) {} },
    editor: { registerEditorOpener: vi.fn((_o: Monaco.editor.ICodeEditorOpener) => registration()) },
    languages: { CompletionItemKind: {},
      registerDefinitionProvider: vi.fn((_id: string, _p: Monaco.languages.DefinitionProvider) => registration()),
      registerHoverProvider: vi.fn((_id: string, _p: Monaco.languages.HoverProvider) => registration()),
      registerCompletionItemProvider: vi.fn((_id: string, _p: Monaco.languages.CompletionItemProvider) => registration()),
    },
  };
});
vi.mock("monaco-editor/esm/vs/editor/editor.api.js", () => api);
vi.mock("monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController.js", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/contrib/gotoSymbol/browser/goToCommands.js", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/contrib/gotoSymbol/browser/link/goToDefinitionAtPosition.js", () => ({}));
const requests: SymbolRequest[] = [];
vi.mock("../../src/editor/symbol-worker.ts?worker", () => ({
  default: class {
    lookup = createSymbolIndex();
    onmessage!: (event: unknown) => void;
    postMessage(query: SymbolRequest) {
      requests.push(query);
      this.onmessage({ data: { id: query.id, symbols: this.lookup(query) } });
    }
    terminate() {}
  },
}));

it("opens the actual cross-tab model at the definition and sends only changed files to the worker", async () => {
  function model(path: string, text: string) {
    return { uri: { toString: () => path }, getVersionId: () => 1, getValue: () => text,
      getLineContent: () => text, getWordAtPosition: () => ({ startColumn: 1, word: "flash" }) } as unknown as Monaco.editor.ITextModel;
  }
  const sketch = model("Blink.ino", "flash();");
  const helper = model("Led.cpp", "void flash() {}");
  const models = new Map([["Blink.ino", { model: sketch }], ["Led.cpp", { model: helper }]]);
  const editor = { setPosition: vi.fn(), revealPositionInCenterIfOutsideViewport: vi.fn(), focus: vi.fn() };
  const source = editor as unknown as Monaco.editor.IStandaloneCodeEditor;
  const select = vi.fn();
  const dispose = registerSketchLanguage(source, models, select);
  expect(requests).toHaveLength(0);
  const definition = api.languages.registerDefinitionProvider.mock.lastCall![1];
  const pos = { lineNumber: 1, column: 2 } as Monaco.Position;
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
  const location = await definition.provideDefinition(sketch, pos, token) as Monaco.languages.Location;
  expect(location.uri).toBe(helper.uri);
  expect(requests[0].changes).toHaveLength(2);
  await definition.provideDefinition(sketch, pos, token);
  expect(requests[1].changes).toEqual([]);
  const opener = api.editor.registerEditorOpener.mock.lastCall![0];
  expect(opener.openCodeEditor(source, location.uri, location.range)).toBe(true);
  expect(select).toHaveBeenCalledWith("Led.cpp");
  expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 1, column: 6 });
  dispose();
});
