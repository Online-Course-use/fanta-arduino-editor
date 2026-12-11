import catalog from "../src/libraries/catalog.json" with { type: "json" };
import { getBoard, type BoardConfig } from "../boards/index.js";
import { CompileProblem } from "./problem.js";
import { parseSketchLibraries } from "./sketch-yaml.js";

// The editor's generated catalog is built from compiler/image/libraries.txt.
const byName = new Map(catalog.map(lib => [lib.name.toLowerCase(), lib]));

export function checkLibraryBoard(name: string, board: BoardConfig, language: string | null) {
  const lib = byName.get(name.toLowerCase());
  if (!lib?.boards || lib.boards.includes(board.id)) return;
  const models = lib.boards.map(id => getBoard(id)!.name.replace(/^Arduino /, "")).join(", ");
  const message = /^en\b/i.test(language ?? "")
    ? `${lib.name} supports only ${models}. Select ${models} in Tools → Board.`
    : `${lib.name} 只支援 ${models}，請在工具 → 開發板改選 ${models}。`;
  throw new CompileProblem("LIBRARY_NOT_AVAILABLE", message);
}

export function readAvailableLibraries(source: string, language: string | null, board: BoardConfig) {
  const english = /^en\b/i.test(language ?? "");
  const unavailable: string[] = [];
  const libraries = parseSketchLibraries(source, entry => unavailable.push(entry), board);
  for (const { name, version } of libraries) {
    checkLibraryBoard(name, board, language);
    const available = byName.get(name.toLowerCase())?.version;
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
