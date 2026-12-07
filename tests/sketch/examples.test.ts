import { expect, it } from "vitest";
import { listExamples, loadExample } from "../../src/sketch/examples.js";
import { sketchToZip, zipToSketch } from "../../src/sketch/zip.js";

it("可載入索引中的所有草稿，包含 Blink 與 toneMelody 的標頭", async () => {
  const entries = listExamples();
  expect(entries).toContainEqual({ id: "01.Basics/Blink", name: "Blink", category: "01.Basics" });
  for (const entry of entries) {
    const sketch = await loadExample(entry.id);
    expect(zipToSketch(sketchToZip(sketch))).toEqual(sketch);
  }
  expect((await loadExample("02.Digital/toneMelody")).files.map(f => f.path)).toContain("pitches.h");
  await expect(loadExample("../other")).rejects.toThrow();
});
