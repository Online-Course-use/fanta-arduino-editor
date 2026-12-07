import index from "./examples/index.json";
import { checkSketch, SketchError } from "./model.js";
import type { Sketch } from "./types.js";

export interface ExampleEntry { id: string; category: string; name: string }
const categories = import.meta.glob<Sketch[]>("./examples/[0-9]*.json", { import: "default" });

export function listExamples(): ExampleEntry[] {
  return index.map(entry => ({ ...entry }));
}

export async function loadExample(id: string): Promise<Sketch> {
  const entry = index.find(item => item.id === id);
  if (!entry) throw new SketchError("UNKNOWN_EXAMPLE", "找不到範例。");
  const group = await categories["./examples/" + entry.category + ".json"]();
  const sketch = group.find(s => s.name === entry.name);
  if (!sketch) throw new SketchError("UNKNOWN_EXAMPLE", "找不到範例。");
  return structuredClone(checkSketch(sketch));
}
