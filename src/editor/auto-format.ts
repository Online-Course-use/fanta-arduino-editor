import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import "monaco-editor/esm/vs/editor/contrib/contextmenu/browser/contextmenu.js";
import { onLocaleChange, t } from "../i18n/index.js";
import FormatWorker from "./format-worker.ts?worker";
import type { FormatRequest, FormatReply } from "./format-worker.js";

const formatTimeoutMs = 30_000;

export function registerAutoFormat(editor: monaco.editor.IStandaloneCodeEditor,
  activePath: () => string, report: (error: Error) => void) {
  let worker: Worker | undefined;
  let sequence = 0;
  let pending: { id: number; model: monaco.editor.ITextModel; version: number; timer: ReturnType<typeof setTimeout> } | undefined;
  const readonly = () => editor.getOption(monaco.editor.EditorOption.readOnly);
  const failed = () => report(new Error(t("format.failed")));

  function cancel() {
    clearTimeout(pending?.timer);
    pending = undefined;
  }
  function closeWorker() {
    cancel();
    worker?.terminate();
    worker = undefined;
  }
  function startWorker() {
    const instance = new FormatWorker();
    instance.onerror = instance.onmessageerror = () => {
      if (worker !== instance) return;
      const notify = !!pending;
      closeWorker();
      if (notify) failed();
    };
    instance.onmessage = ({ data }: MessageEvent<FormatReply>) => {
      if (!pending || data.id !== pending.id) return;
      const { model, version } = pending;
      cancel();
      if (editor.getModel() !== model || model.getVersionId() !== version || readonly()) return;
      if (data.text === undefined) { failed(); return; }
      if (data.text === model.getValue()) return;
      const selections = editor.getSelections();
      editor.pushUndoStop();
      editor.executeEdits("arduino.autoFormat", [{ range: model.getFullModelRange(), text: data.text }], selections ?? undefined);
      editor.pushUndoStop();
    };
    return instance;
  }
  function run() {
    const model = editor.getModel();
    if (!model || model.getLanguageId() !== "cpp" || readonly()) return;
    const version = model.getVersionId();
    if (pending?.model === model && pending.version === version) return;
    cancel();
    try {
      worker ??= startWorker();
      const id = ++sequence;
      const timer = setTimeout(() => {
        if (pending?.id !== id) return;
        closeWorker();
        failed();
      }, formatTimeoutMs);
      pending = { id, model, version, timer };
      worker.postMessage({ id, path: activePath(), source: model.getValue() } satisfies FormatRequest);
    } catch {
      closeWorker();
      failed();
    }
  }
  const action = () => editor.addAction({
    id: "arduino.autoFormat", label: t("cmd.format"), precondition: "!editorReadonly && editorLangId == cpp",
    contextMenuGroupId: "1_modification", contextMenuOrder: 1.3, run,
  });
  let menuItem = action();
  const offLocale = onLocaleChange(() => { menuItem.dispose(); menuItem = action(); });
  return {
    run,
    cancel,
    dispose() { offLocale(); menuItem.dispose(); closeWorker(); },
  };
}
