import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import "monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/esm/vs/editor/contrib/gotoSymbol/browser/goToCommands.js";
import "monaco-editor/esm/vs/editor/contrib/gotoSymbol/browser/link/goToDefinitionAtPosition.js";
import SymbolWorker from "./symbol-worker.ts?worker";
import type { SymbolInfo, SymbolQuery, SymbolRequest } from "./symbols.js";
import { findLibrary } from "../libraries/index.js";
import { isMessageKey, locale, t } from "../i18n/index.js";

type Model = monaco.editor.ITextModel;
type Position = monaco.Position;
const signature = (symbol: SymbolInfo) =>
  (symbol.type ? symbol.type + " " : "") + (symbol.owner ? symbol.owner + "::" : "") + symbol.name + (symbol.args ?? "");

export function registerSketchLanguage(editor: monaco.editor.IStandaloneCodeEditor,
  models: ReadonlyMap<string, { model: Model }>, select?: (path: string) => void) {
  let worker: Worker | undefined;
  let sequence = 0;
  const sent = new Map<string, { model: Model; version: number }>();
  const pending = new Map<number, (symbols: SymbolInfo[]) => void>();
  const files = () => [...models.entries()];
  const pathOf = (model: Model) => files().find(([, entry]) => entry.model === model)?.[0];
  function closeWorker() {
    worker?.terminate();
    worker = undefined;
    sent.clear();
    for (const resolve of pending.values()) resolve([]);
    pending.clear();
  }
  async function lookup(action: SymbolQuery["action"], model: Model, pos: Position, token: monaco.CancellationToken) {
    const path = pathOf(model);
    if (!path || token.isCancellationRequested) return [];
    if (!worker) {
      worker = new SymbolWorker();
      worker.onmessage = ({ data }: MessageEvent<{ id: number; symbols: SymbolInfo[] }>) => {
        pending.get(data.id)?.(data.symbols);
        pending.delete(data.id);
      };
      worker.onerror = closeWorker;
    }
    const fragment = action === "complete" ? model.getWordUntilPosition(pos) : model.getWordAtPosition(pos);
    const prefix = model.getLineContent(pos.lineNumber).slice(0, (fragment?.startColumn ?? pos.column) - 1);
    const receiver = /(\w+)\s*(?:\.|->|::)\s*$/.exec(prefix)?.[1];
    const paths = [...models.keys()];
    for (const old of sent.keys()) if (!models.has(old)) sent.delete(old);
    const changes: SymbolRequest["changes"] = [];
    for (const [file, { model: current }] of models) {
      const previous = sent.get(file);
      const version = current.getVersionId();
      if (previous?.model === current && previous.version === version) continue;
      changes.push({ path: file, content: current.getValue() });
      sent.set(file, { model: current, version });
    }
    const id = ++sequence;
    const response = new Promise<SymbolInfo[]>(resolve => pending.set(id, resolve));
    const cancellation = token.onCancellationRequested(() => { pending.get(id)?.([]); pending.delete(id); });
    try {
      worker.postMessage({ id, action, path, line: pos.lineNumber, word: fragment?.word ?? "", receiver, paths, changes } satisfies SymbolRequest);
      return await response;
    } finally { cancellation.dispose(); pending.delete(id); }
  }
  const kinds = monaco.languages.CompletionItemKind;
  const kind: Record<string, monaco.languages.CompletionItemKind> = {
    class: kinds.Class, function: kinds.Function, keyword: kinds.Keyword, macro: kinds.Constant,
    typedef: kinds.TypeParameter, enumerator: kinds.EnumMember, variable: kinds.Variable,
  };
  const describe = (s: Parameters<typeof signature>[0]) => {
    const library = s.library && findLibrary(s.library);
    const helpKey = "language.help." + (s.owner ? s.owner + "." : "") + s.name;
    return s.library && isMessageKey(helpKey) ? t(helpKey) : library ? library.description[locale()]
      : s.library ? t("language.core") : t("language.sketch");
  };
  const registrations = [
    monaco.languages.registerCompletionItemProvider("cpp", {
      triggerCharacters: [".", ">", ":"],
      async provideCompletionItems(model, pos, _context, token) {
        const { startColumn } = model.getWordUntilPosition(pos);
        const range = new monaco.Range(pos.lineNumber, startColumn, pos.lineNumber, pos.column);
        const symbols = await lookup("complete", model, pos, token);
        return { suggestions: symbols.map(s => ({ label: s.name, insertText: s.name, detail: signature(s),
          documentation: describe(s),
          kind: s.owner && s.kind === "function" ? kinds.Method : kind[s.kind] ?? kinds.Text, range })) };
      },
    }),
    monaco.languages.registerDefinitionProvider("cpp", {
      async provideDefinition(model, pos, token) {
        const [s] = await lookup("definition", model, pos, token);
        const target = s && models.get(s.file)?.model;
        if (!target || !s.column) return null;
        return { uri: target.uri, range: new monaco.Range(s.line, s.column, s.line, s.column + s.name.length) };
      },
    }),
    monaco.languages.registerHoverProvider("cpp", {
      async provideHover(model, pos, token) {
        const matches = await lookup("hover", model, pos, token);
        if (!matches.length) return null;
        const first = matches[0];
        const detail = describe(first);
        const signatures = [...new Set(matches.map(signature))].join("\n");
        return { contents: [{ value: '~~~cpp\n' + signatures + '\n~~~' },
          { value: detail + "\n\n" + (first.library ?? t("language.sketch")) + " · " + first.file + ":" + first.line }] };
      },
    }),
    monaco.editor.registerEditorOpener({ openCodeEditor(source, uri, location) {
      if (source !== editor || !select) return false;
      const file = files().find(([, entry]) => entry.model.uri.toString() === uri.toString());
      if (!file) return false;
      select(file[0]);
      if (location) {
        const pos = "startLineNumber" in location
          ? { lineNumber: location.startLineNumber, column: location.startColumn } : location;
        editor.setPosition(pos);
        editor.revealPositionInCenterIfOutsideViewport(pos);
      }
      editor.focus();
      return true;
    } }),
  ];
  return () => { closeWorker(); for (const registration of registrations) registration.dispose(); };
}
