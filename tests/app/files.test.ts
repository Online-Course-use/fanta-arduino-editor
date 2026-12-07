import { afterEach, expect, it, vi } from "vitest";
import { createFileActions } from "../../src/app/files.js";
import { createSketchStore, sketchToZip, zipToSketch, blankSketch, downloadBlob } from "../../src/sketch/index.js";
import { chooseFile, chooseInDialog } from "../../src/workbench/picker.js";

vi.mock("../../src/workbench/picker.js", () => ({ chooseFile: vi.fn(), chooseInDialog: vi.fn() }));
vi.mock("../../src/sketch/download.js", () => ({ downloadBlob: vi.fn() }));
afterEach(() => vi.resetAllMocks());
function setup() {
  const store = createSketchStore(blankSketch("Original"));
  return { store, files: createFileActions({} as HTMLElement, store, (sketch, reason) => store.replace(sketch, reason)) };
}

it("confirms a new sketch and restores the previous one", async () => {
  const { store, files } = setup();
  vi.mocked(chooseInDialog).mockResolvedValueOnce(null).mockResolvedValueOnce("ok");
  await files.new();
  expect(store.revision()).toBe(0);
  await files.new();
  expect(store.get()).toEqual(blankSketch());
  store.undoReplace();
  expect(store.get().name).toBe("Original");
});

it("imports .ino and .zip, preserves all tabs on download, and can download readonly", async () => {
  const { files, store } = setup();
  const contents = "void setup() {}\nvoid loop() {}";
  vi.mocked(chooseFile).mockResolvedValueOnce(new File([contents], "Blink.ino"));
  vi.mocked(chooseInDialog).mockResolvedValue("ok");
  await files.open();
  expect(store.get().files).toEqual([{ path: "Blink.ino", content: contents }]);
  store.addFile("pins.h");
  const sketch = store.get();
  const bytes = Uint8Array.from(sketchToZip(sketch));
  await files.new();
  vi.mocked(chooseFile).mockResolvedValueOnce(new File([bytes], "Blink.zip"));
  await files.open();
  expect(store.get()).toEqual(sketch);
  store.setReadonly(true);
  files.download();
  const [name, archive, mime] = vi.mocked(downloadBlob).mock.calls[0];
  expect([name, mime]).toEqual(["Blink.zip", "application/zip"]);
  expect(zipToSketch(archive as Uint8Array)).toEqual(sketch);
});

it("groups examples and confirms replacement only after one has loaded", async () => {
  const { files, store } = setup();
  vi.mocked(chooseInDialog).mockImplementation(async (_root, _title, _message, _signal, choices) => {
    if (!choices) return "ok";
    expect(new Set(choices.map(c => c.category)).size).toBeGreaterThan(1);
    return choices.find(c => c.name === "Blink")!.id;
  });
  await files.examples();
  expect(store.get().name).toBe("Blink");
  expect(store.canUndoReplace()).toBe(true);
});
it("drops a pending import if the platform has replaced the sketch", async () => {
  const { files, store } = setup();
  let finish!: (file: File) => void;
  vi.mocked(chooseFile).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const pending = files.open();
  files.cancel();
  store.replace(blankSketch("NewLesson"), "load");
  finish(new File(["old"], "Old.ino"));
  await pending;
  expect(chooseInDialog).not.toHaveBeenCalled();
  expect(store.get().name).toBe("NewLesson");
});
