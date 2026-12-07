import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { MAX_SKETCH_BYTES, MAX_SKETCH_FILES } from "../../shared/sketch-rules.js";
import { inoToSketch, sketchToZip, zipToSketch } from "../../src/sketch/zip.js";
import { SketchError } from "../../src/sketch/model.js";

const code = strToU8("void setup() {}\r\nvoid loop() {}\r\n");
describe("Arduino 草稿匯入與儲存到電腦", () => {
  it("zip 內有與主檔同名的資料夾，完整保留每個分頁與 UTF-8 內容", () => {
    const s = { name: "zz_Blink", files: [
      { path: "zz_Blink.ino", content: "\ufeff// 測試\r\n" },
      { path: "課程.h", content: "#pragma once\n" },
      { path: "more.ino", content: "" }, { path: "sketch.yaml", content: "profiles:\n" },
    ] };
    const bytes = sketchToZip(s);
    expect(Object.keys(unzipSync(bytes))).toEqual(s.files.map(f => s.name + "/" + f.path));
    expect(zipToSketch(bytes)).toEqual(s);
  });
  it("讀取根目錄或含明確資料夾項目的 zip", () => {
    for (const bytes of [
      zipSync({ "zz_A.ino": code, "notes.txt": new Uint8Array() }, { level: 0 }),
      zipSync({ "zz_A": { "zz_A.ino": code, "notes.txt": new Uint8Array() } }),
    ]) {
      expect(zipToSketch(bytes)).toEqual({ name: "zz_A", files: [
        { path: "zz_A.ino", content: new TextDecoder().decode(code) }, { path: "notes.txt", content: "" },
      ] });
    }
  });
  it("Finder 壓縮資料夾的附加項目不會成為分頁或占用草稿額度", () => {
    const tabs = Object.fromEntries(Array.from({ length: MAX_SKETCH_FILES - 1 }, (_, i) => [i + ".h", code]));
    const files = { "zz_A.ino": code, ...tabs };
    const metadata = new Uint8Array(MAX_SKETCH_BYTES + 1);
    const bytes = zipSync({
      "__MACOSX": { "zz_A": { "._zz_A.ino": metadata } },
      ".DS_Store": code,
      "zz_A": { ".DS_Store": code, "._0.h": code, ...files },
    });
    expect(zipToSketch(bytes)).toEqual({
      name: "zz_A",
      files: Object.keys(files).map(path => ({ path, content: new TextDecoder().decode(code) })),
    });
  });
  it("保留自訂 ._ 分頁；編輯器儲存的同名配對亦可完整載回", () => {
    const files = [{ path: "zz_A.ino", content: "" }, { path: "._notes.txt", content: "學員分頁" }];
    expect(zipToSketch(zipSync({ "zz_A.ino": code, "._notes.txt": code })).files.map(f => f.path))
      .toEqual(["zz_A.ino", "._notes.txt"]);
    files.push({ path: "notes.txt", content: "另一份" });
    expect(zipToSketch(sketchToZip({ name: "zz_A", files })).files).toEqual(files);
  });
  it("先拒絕超過 4 MiB 的壓縮檔", () => {
    expect(() => zipToSketch(new Uint8Array(4 * 1024 * 1024 + 1))).toThrow(expect.objectContaining({ code: "TOO_LARGE" }));
  });
  it("Finder 壓縮根目錄檔案時，AppleDouble 檔不參與主檔判定", () => {
    const bytes = zipSync({ "._zz_A.ino": code, "zz_A.ino": code, ".DS_Store": code });
    expect(zipToSketch(bytes)).toEqual(inoToSketch("zz_A.ino", new TextDecoder().decode(code)));
  });
  it.each(["../out.h", "zz_A/../out.h", "C:/bad.h", "zz_A/nested/test.h", "zz_B/out.h",
    "zz_A/file.exe", "zz_A/NOTES.txt", "zz_A/bad\\file.h"])("拒絕無效項目 %s", path => {
    expect(() => zipToSketch(zipSync({ "zz_A/zz_A.ino": code, "zz_A/notes.txt": code, [path]: code }))).toThrow(SketchError);
  });
  it("超過檔數、解壓上限（含檔名）與損壞壓縮檔都拒絕", () => {
    const more = Object.fromEntries(Array.from({ length: MAX_SKETCH_FILES }, (_, i) => [i + ".h", code]));
    for (const bytes of [zipSync({ "zz_A.ino": code, ...more }), zipSync({ "zz_A.ino": new Uint8Array(MAX_SKETCH_BYTES) })]) {
      expect(() => zipToSketch(bytes)).toThrow(expect.objectContaining({ code: "TOO_LARGE" }));
    }
    expect(() => zipToSketch(new Uint8Array(10))).toThrow(SketchError);
    expect(() => zipToSketch(zipSync({ "zz_A.ino": [code, { os: 3, attrs: 0xa1ff0000 }] }))).toThrow(SketchError);
    expect(() => zipToSketch(zipSync({ "zz_A.ino": code, "zz_B.ino": code }))).toThrow(expect.objectContaining({ code: "AMBIGUOUS_MAIN" }));
  });
  it("單一 .ino 以合法檔名作為草稿名", () => {
    expect(inoToSketch("zz_A.ino", "")).toEqual({ name: "zz_A", files: [{ path: "zz_A.ino", content: "" }] });
    for (const name of ["主檔.ino", "bad name.ino", "CON.ino", "zz_A.cpp"]) {
      expect(() => inoToSketch(name, "")).toThrow(expect.objectContaining({ code: "INVALID_NAME" }));
    }
  });
});
