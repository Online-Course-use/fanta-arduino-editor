import { sketchNamePattern, validateSketch } from "../../shared/sketch-rules.js";
import type { BoardConfig } from "../../boards/index.js";
import type { Sketch, SketchStore } from "./types.js";

const errorKeys = {
  INVALID_SKETCH: "sketch.invalid",
  TOO_LARGE: "sketch.tooLarge",
  READONLY: "sketch.readonly",
  FILE_NOT_FOUND: "sketch.fileNotFound",
  MAIN_FILE: "sketch.mainFile",
  INVALID_ZIP: "sketch.invalidZip",
  AMBIGUOUS_MAIN: "sketch.ambiguousMain",
  INVALID_NAME: "sketch.invalidName",
  UNKNOWN_EXAMPLE: "sketch.unknownExample",
} as const;

export class SketchError extends Error {
  readonly messageKey;
  constructor(readonly code: keyof typeof errorKeys, message: string) {
    super(message);
    this.name = "SketchError";
    this.messageKey = errorKeys[code];
  }
}

export function checkSketch(sketch: Sketch): Sketch {
  const result = validateSketch(sketch.name, sketch.files);
  if (!result.ok) throw new SketchError(result.code, result.message);
  return sketch;
}

export function blankSketch(name = "Sketch", board?: BoardConfig): Sketch {
  const content = "void setup() {\n  // put your setup code here, to run once:\n\n}\n\nvoid loop() {\n  // put your main code here, to run repeatedly:\n\n}\n";
  const files = [{ path: name + ".ino", content }];
  if (board) files.push({ path: "sketch.yaml",
    content: `profiles:\n  ${board.fqbn.split(":")[2]}:\n    fqbn: ${board.fqbn}\n    libraries: []\n` });
  return checkSketch({ name, files });
}

function copy(s: Sketch): Sketch {
  return { name: s.name, files: s.files.map(file => ({ ...file })) };
}

export function createSketchStore(initial = blankSketch()): SketchStore {
  let current = copy(checkSketch(initial));
  let previous: Sketch | undefined;
  let version = 0;
  let readonly = false;
  const listeners = new Set<(s: Sketch) => void>();
  function writable() {
    if (readonly) throw new SketchError("READONLY", "草稿為唯讀。");
  }
  function find(path: string) {
    const file = current.files.find(f => f.path === path);
    if (!file) throw new SketchError("FILE_NOT_FOUND", "找不到草稿檔案。");
    return file;
  }
  function notify(sketch: Sketch) {
    for (const listener of listeners) listener(copy(sketch));
  }
  function publish(next: Sketch) {
    current = next;
    version++;
    notify(next);
  }

  return {
    get: () => copy(current),
    revision: () => version,
    readonly: () => readonly,
    setReadonly(value) {
      if (readonly === value) return;
      readonly = value;
      notify(current);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setContent(path, content) {
      writable();
      const target = find(path);
      if (target.content === content) return;
      publish(checkSketch({ ...current, files: current.files.map(f => f === target ? { path, content } : f) }));
    },
    updateFiles(files) {
      writable();
      publish(copy(checkSketch({ ...current, files })));
    },
    addFile(path) {
      writable();
      publish(checkSketch({ ...current, files: [...current.files, { path, content: "" }] }));
    },
    renameFile(from, to) {
      writable();
      const target = find(from);
      if (from === to) return;
      const main = from === current.name + ".ino";
      if (main && !to.endsWith(".ino")) throw new SketchError("MAIN_FILE", "主檔須使用 .ino 副檔名。");
      if (main && !sketchNamePattern.test(to.slice(0, -4))) throw new SketchError("INVALID_NAME", "草稿名稱無效。");
      publish(checkSketch({
        name: main ? to.slice(0, -4) : current.name,
        files: current.files.map(f => f === target ? { ...f, path: to } : f),
      }));
    },
    removeFile(path) {
      writable();
      const target = find(path);
      if (path === current.name + ".ino") throw new SketchError("MAIN_FILE", "無法刪除主檔。");
      publish({ ...current, files: current.files.filter(f => f !== target) });
    },
    replace(next, reason) {
      if (reason !== "load") writable();
      const checked = copy(checkSketch(next));
      previous = reason === "load" ? undefined : current;
      publish(checked);
    },
    canUndoReplace: () => Boolean(previous) && !readonly,
    undoReplace() {
      writable();
      if (!previous) return;
      // Keep the replaced work, so running the command again brings it back.
      const next = previous;
      previous = current;
      publish(next);
    },
  };
}
