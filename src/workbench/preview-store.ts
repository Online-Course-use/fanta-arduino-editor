import type { Sketch, SketchStore } from "../sketch/types.js";
import { validateSketch } from "../../shared/sketch-rules.js";
import type { MessageKey } from "../i18n/index.js";

class PreviewError extends Error {
  constructor(readonly messageKey: MessageKey) { super(messageKey); }
}

export function createPreviewStore(): SketchStore {
  let sketch: Sketch = { name: "sketch", files: [{ path: "sketch.ino",
    content: "void setup() {\n  // put your setup code here, to run once:\n\n}\n\nvoid loop() {\n  // put your main code here, to run repeatedly:\n\n}\n",
  }] };
  let previous: Sketch | undefined;
  let revision = 0;
  let locked = false;
  const listeners = new Set<(s: Sketch) => void>();
  function publish() { for (const fn of listeners) fn(sketch); }
  function writable() { if (locked) throw new PreviewError("sketch.readonly"); }
  function check(next: Sketch) {
    const result = validateSketch(next.name, next.files);
    if (!result.ok) throw new PreviewError(result.code === "TOO_LARGE" ? "sketch.tooLarge" : "sketch.invalid");
  }
  function commit(next: Sketch) {
    sketch = next;
    revision++;
    publish();
  }
  function edit(next: Sketch) { writable(); check(next); commit(next); }
  function file(path: string) {
    const found = sketch.files.find(f => f.path === path);
    if (!found) throw new PreviewError("sketch.invalid");
    return found;
  }
  return {
    get: () => sketch,
    revision: () => revision,
    readonly: () => locked,
    setReadonly(value) { locked = value; publish(); },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    updateFiles(files) { edit({ ...sketch, files: structuredClone(files) }); },
    setContent(path, content) {
      writable();
      if (file(path).content === content) return;
      edit({ ...sketch, files: sketch.files.map(f => f.path === path ? { path, content } : f) });
    },
    addFile(path) { edit({ ...sketch, files: [...sketch.files, { path, content: "" }] }); },
    renameFile(from, to) {
      file(from);
      const main = from === sketch.name + ".ino";
      if (main && !to.endsWith(".ino")) throw new PreviewError("sketch.invalid");
      edit({ name: main ? to.slice(0, -4) : sketch.name,
        files: sketch.files.map(f => f.path === from ? { ...f, path: to } : f) });
    },
    removeFile(path) { file(path); edit({ ...sketch, files: sketch.files.filter(f => f.path !== path) }); },
    replace(next, reason) {
      if (reason !== "load") writable();
      check(next);
      previous = reason === "load" ? undefined : sketch;
      commit(structuredClone(next));
    },
    canUndoReplace: () => !!previous && !locked,
    undoReplace() {
      writable();
      if (!previous) return;
      const next = previous;
      previous = undefined;
      commit(next);
    },
  };
}
