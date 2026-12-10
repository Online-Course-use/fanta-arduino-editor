import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";
import "monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution.js";
import "monaco-editor/esm/vs/editor/browser/coreCommands.js";
import "monaco-editor/esm/vs/editor/contrib/toggleTabFocusMode/browser/toggleTabFocusMode.js";
import "monaco-editor/esm/vs/editor/contrib/wordOperations/browser/wordOperations.js";
import "monaco-editor/esm/vs/editor/contrib/comment/browser/comment.js";
import "monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching.js";
import "monaco-editor/esm/vs/editor/contrib/hover/browser/hoverContribution.js";
import { fileLanguage, markerRange, type Marker } from "./diagnostics.js";
import { registerSketchLanguage } from "./language.js";
import { registerAutoFormat } from "./auto-format.js";
import type { SketchFile } from "../../shared/compile-contract.js";
import type { Settings } from "../settings/index.js";
import { t } from "../i18n/index.js";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
monaco.editor.defineTheme("camp-light", {
  base: "vs", inherit: true, rules: [], colors: {
    "editor.background": "#ffffff", "editorLineNumber.foreground": "#607578",
    "editor.lineHighlightBackground": "#f3f8f8",
  },
});
monaco.editor.defineTheme("camp-dark", {
  base: "vs-dark", inherit: true, rules: [], colors: {
    "editor.background": "#20272a", "editorLineNumber.foreground": "#a6b8bb",
    "editor.lineHighlightBackground": "#293437",
  },
});

export function createCodeEditor(container: HTMLElement, settings: Readonly<Settings>,
  onEdit: (path: string, content: string) => void, onCursor: (line: number, column: number) => void,
  onSelect?: (path: string) => void, onFormatError: (error: Error) => void = console.error) {
  const editor = monaco.editor.create(container, {
    model: null, automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false, wordBasedSuggestions: "off",
    autoIndent: "full", tabSize: 2, insertSpaces: true, detectIndentation: false,
    fontSize: settings.fontSize, theme: "camp-" + settings.theme, ariaLabel: t("view.editor"),
    contextmenu: true, padding: { top: 10 }, fixedOverflowWidgets: true, renderValidationDecorations: "on",
  });
  const models = new Map<string, { model: monaco.editor.ITextModel; syncedText: string }>();
  const views = new Map<string, monaco.editor.ICodeEditorViewState>();
  const disposeLanguage = registerSketchLanguage(editor, models, onSelect);
  let active = "";
  const formatter = registerAutoFormat(editor, () => active, onFormatError);
  let syncing = false;
  const changes = editor.onDidChangeModelContent(() => {
    const entry = models.get(active);
    if (syncing || !entry) return;
    // The store may synchronously publish this edit or restore its last accepted text.
    entry.syncedText = entry.model.getValue();
    onEdit(active, entry.syncedText);
  });
  const cursor = editor.onDidChangeCursorPosition(e => onCursor(e.position.lineNumber, e.position.column));
  function activate(path: string) {
    const model = models.get(path)?.model;
    if (!model || active === path) return;
    const previous = editor.saveViewState();
    if (active && previous) views.set(active, previous);
    active = path;
    editor.setModel(model);
    editor.restoreViewState(views.get(path) ?? null);
    const pos = editor.getPosition();
    if (pos) onCursor(pos.lineNumber, pos.column);
  }
  function disposeModels() {
    for (const { model } of models.values()) model.dispose();
    models.clear();
    views.clear();
    active = "";
  }
  function selectedText() {
    const selection = editor.getSelection();
    return selection ? editor.getModel()?.getValueInRange(selection) ?? "" : "";
  }
  function find(query: string, backward: boolean) {
    const model = editor.getModel();
    const selection = editor.getSelection();
    if (!model || !selection || !query) return false;
    const match = backward
      ? model.findPreviousMatch(query, selection.getStartPosition(), false, false, null, false)
      : model.findNextMatch(query, selection.getEndPosition(), false, false, null, false);
    if (!match) return false;
    editor.setSelection(match.range);
    editor.revealRangeInCenterIfOutsideViewport(match.range);
    return true;
  }
  return {
    selectedText, find, format: formatter.run,
    replace(query: string, replacement: string) {
      if (!query || editor.getOption(monaco.editor.EditorOption.readOnly)) return false;
      if (selectedText().toLowerCase() !== query.toLowerCase() && !find(query, false)) return false;
      editor.pushUndoStop();
      const changed = editor.executeEdits("replace", [{ range: editor.getSelection()!, text: replacement }]);
      editor.pushUndoStop();
      find(query, false);
      return changed;
    },
    sync(files: readonly SketchFile[], path: string, readonly: boolean, load?: { preserveView: boolean }) {
      if (readonly || load || path !== active) formatter.cancel();
      syncing = true;
      try {
        if (load?.preserveView === false) {
          editor.setModel(null);
          disposeModels();
        }
        editor.updateOptions({ readOnly: readonly });
        for (const file of files) {
          const entry = models.get(file.path);
          if (!entry) {
            const model = monaco.editor.createModel(file.content, fileLanguage(file.path));
            model.updateOptions({ tabSize: 2, insertSpaces: true });
            models.set(file.path, { model, syncedText: file.content });
          } else if (entry.syncedText !== file.content) {
            const view = load?.preserveView && active === file.path ? editor.saveViewState() : null;
            entry.model.setValue(file.content);
            entry.syncedText = file.content;
            if (view) editor.restoreViewState(view);
            monaco.editor.setModelMarkers(entry.model, "compile", []);
          }
        }
        activate(path);
        for (const [name, { model }] of models) {
          if (files.some(f => f.path === name)) continue;
          model.dispose();
          models.delete(name);
          views.delete(name);
        }
      } finally { syncing = false; }
    },
    configure(next: Readonly<Settings>) {
      editor.updateOptions({ theme: "camp-" + next.theme, fontSize: next.fontSize, ariaLabel: t("view.editor") });
    },
    setMarkers(path: string, markers: Marker[], owner: "compile" | "live" = "compile") {
      const model = models.get(path)?.model;
      if (!model) return;
      const levels = { error: monaco.MarkerSeverity.Error, warning: monaco.MarkerSeverity.Warning, note: monaco.MarkerSeverity.Info };
      monaco.editor.setModelMarkers(model, owner, markers.map(m => ({
        ...markerRange(m, model), message: m.message, severity: levels[m.severity],
      })));
    },
    revealLine(path: string, line: number) {
      const model = models.get(path)?.model;
      if (!model) return;
      activate(path);
      const position = { lineNumber: Math.min(model.getLineCount(), Math.max(1, line)), column: 1 };
      editor.setPosition(position);
      editor.revealPositionInCenter(position);
      editor.focus();
    },
    run(command: string) { editor.focus(); editor.trigger("workbench", command, undefined); },
    focus: () => editor.focus(),
    dispose() {
      formatter.dispose();
      disposeLanguage();
      changes.dispose();
      cursor.dispose();
      editor.dispose();
      disposeModels();
    },
  };
}
