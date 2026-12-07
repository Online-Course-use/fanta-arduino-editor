import { MAX_SKETCH_BYTES } from "../../shared/sketch-rules.js";
import { blankSketch, downloadBlob, inoToSketch, listExamples, loadExample, sketchToZip, zipToSketch } from "../sketch/index.js";
import type { Sketch, SketchStore } from "../sketch/types.js";
import { t } from "../i18n/index.js";
import { chooseFile, chooseInDialog } from "../workbench/picker.js";

export function createFileActions(root: HTMLElement, store: SketchStore,
  replace: (sketch: Sketch, reason: "new" | "open" | "example") => void) {
  let pending: AbortController | undefined;
  async function change(reason: "new" | "open" | "example") {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    const signal = request.signal;
    const revision = store.revision();
    const current = () => !signal.aborted && !store.readonly() && store.revision() === revision;
    const title = reason === "example" ? "cmd.examples" : `cmd.${reason}` as const;
    try {
      let sketch: Sketch;
      if (reason === "open") {
        const file = await chooseFile(root, signal);
        if (!file || !current()) return;
        if (/\.ino$/i.test(file.name)) {
          if (file.size > MAX_SKETCH_BYTES) throw new Error(t("sketch.tooLarge"));
          const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await file.arrayBuffer());
          sketch = inoToSketch(file.name, text);
        } else if (/\.zip$/i.test(file.name)) {
          // Match zipToSketch's input limit before allocating a buffer for the local file.
          if (file.size > 4 * 1024 * 1024) throw new Error(t("sketch.archiveSize"));
          sketch = zipToSketch(new Uint8Array(await file.arrayBuffer()));
        } else throw new Error(t("sketch.fileType"));
      } else if (reason === "example") {
        const id = await chooseInDialog(root, title, "sketch.exampleChoice", signal, listExamples());
        if (!id || !current()) return;
        sketch = await loadExample(id);
      } else sketch = blankSketch();
      if (current() && await chooseInDialog(root, title, "sketch.replacePrompt", signal) && current()) replace(sketch, reason);
    } finally { if (pending === request) pending = undefined; }
  }
  function download() {
    const sketch = store.get();
    downloadBlob(sketch.name + ".zip", sketchToZip(sketch), "application/zip");
  }
  return { new: () => change("new"), open: () => change("open"), examples: () => change("example"),
    download, cancel() { pending?.abort(); } };
}
