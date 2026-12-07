import type { CompileDiagnostic } from "../../shared/compile-contract.js";

export type Marker = Pick<CompileDiagnostic, "line" | "column" | "message" | "severity">;

export function markerRange(marker: Marker, model: { getLineCount(): number; getLineMaxColumn(line: number): number }) {
  const startLineNumber = Math.min(model.getLineCount(), Math.max(1, marker.line || 1));
  const last = model.getLineMaxColumn(startLineNumber);
  const startColumn = Math.min(last, Math.max(1, marker.column || 1));
  return { startLineNumber, endLineNumber: startLineNumber, startColumn, endColumn: Math.min(last, startColumn + 1) };
}

export function fileLanguage(path: string) {
  return /\.(ino|cpp|c|hpp|h)$/.test(path) ? "cpp" : "plaintext";
}
