import { describe, expect, it, vi } from "vitest";
import { blankSketch, createSketchStore, SketchError } from "../../src/sketch/model.js";

describe("草稿模型", () => {
  it("改主檔名稱同步變更草稿名稱，檢查失敗保留原狀", () => {
    const store = createSketchStore(blankSketch("zz_Blink"));
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.addFile("notes.txt");
    store.setContent("notes.txt", "內容");
    store.renameFile("zz_Blink.ino", "zz_Example.ino");
    const current = store.get();
    expect(current.name).toBe("zz_Example");
    for (const action of [
      () => store.removeFile("zz_Example.ino"), () => store.renameFile("zz_Example.ino", "test.cpp"),
      () => store.addFile("NOTES.txt"), () => store.addFile("../bad.h"), () => store.setContent("absent.txt", ""),
      () => store.renameFile("notes.txt", "zz_Example.ino"),
    ]) expect(action).toThrow(SketchError);
    expect(store.get()).toEqual(current);
    expect(store.revision()).toBe(3);
    expect(listener).toHaveBeenCalledTimes(3);
    current.files[0].content = "changed";
    expect(store.get().files[0].content).not.toBe("changed");
    off();
    store.removeFile("notes.txt");
    expect(listener).toHaveBeenCalledTimes(3);
    expect(store.get().files).toHaveLength(1);
  });

  it.each(["new", "open", "example"] as const)("%s 可還原，再按一次換回新內容，平台載入清除還原紀錄", reason => {
    const store = createSketchStore();
    const original = store.get();
    store.replace(blankSketch("zz_Second"), reason);
    store.setContent("zz_Second.ino", "after");
    store.undoReplace();
    expect(store.get()).toEqual(original);
    store.undoReplace();
    expect(store.get().files[0].content).toBe("after");
    expect(() => store.renameFile("zz_Second.ino", "閃爍.ino")).toThrow(expect.objectContaining({ code: "INVALID_NAME" }));
    store.replace(blankSketch("zz_Third"), reason);
    store.replace(blankSketch("zz_Classwork"), "load");
    store.undoReplace();
    expect(store.get().name).toBe("zz_Classwork");
  });

  it("唯讀切換時送出目前草稿，只有內容變動才增加 revision", () => {
    const store = createSketchStore();
    const loaded = blankSketch("zz_Loaded");
    const listener = vi.fn(() => store.readonly());
    store.subscribe(listener);
    store.replace(loaded, "load");
    const revision = store.revision();
    store.setReadonly(true);
    store.setReadonly(true);
    store.setReadonly(false);
    expect(listener.mock.results.map(r => r.value)).toEqual([false, true, false]);
    expect(listener).toHaveBeenLastCalledWith(loaded);
    expect(store.revision()).toBe(revision);
  });
  it("唯讀拒絕編輯、使用者取代及還原，仍可接受平台載入", () => {
    const store = createSketchStore();
    store.replace(blankSketch("zz_Camp"), "open");
    store.setReadonly(true);
    for (const action of [
      () => store.setContent("zz_Camp.ino", ""), () => store.addFile("more.h"),
      () => store.removeFile("zz_Camp.ino"), () => store.renameFile("zz_Camp.ino", "zz_B.ino"),
      () => store.replace(blankSketch(), "new"), () => store.undoReplace(),
    ]) expect(action).toThrow(expect.objectContaining({ code: "READONLY", messageKey: "sketch.readonly" }));
    store.replace(blankSketch("zz_Next"), "load");
    expect(store.readonly()).toBe(true);
    expect(store.get().name).toBe("zz_Next");
  });
});
