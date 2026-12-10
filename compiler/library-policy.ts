import catalog from "../src/libraries/catalog.json" with { type: "json" };
import { CompileProblem } from "./problem.js";
import { parseSketchLibraries } from "./sketch-yaml.js";

// The editor's generated catalog is built from compiler/image/libraries.txt.
const versions = new Map(catalog.map(({ name, version }) => [name.toLowerCase(), version]));

export function readAvailableLibraries(source: string, language: string | null) {
  const english = /^en\b/i.test(language ?? "");
  const unavailable: string[] = [];
  const libraries = parseSketchLibraries(source, entry => unavailable.push(entry));
  for (const { name, version } of libraries) {
    const available = versions.get(name.toLowerCase());
    if (version === available) continue;
    const pin = `${name} (${version})`;
    unavailable.push(available ? pin + (english ? ` [available: ${available}]` : `［可用版本：${available}］`) : pin);
  }
  if (unavailable.length) {
    const message = english ? "Libraries unavailable in this environment: " : "此環境未提供下列函式庫或版本：";
    throw new CompileProblem("LIBRARY_NOT_AVAILABLE", message + unavailable.join(english ? ", " : "、"));
  }
  return libraries;
}
