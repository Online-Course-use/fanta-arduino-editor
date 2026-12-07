import { expect, it } from "vitest";
import { fileLanguage, markerRange } from "../../src/editor/diagnostics.js";

it("uses C++ tokenization for Arduino sources and headers", () => {
  for (const file of ["Blink.ino", "motor.cpp", "pins.h", "config.hpp", "code.c"]) expect(fileLanguage(file)).toBe("cpp");
  expect(fileLanguage("notes.txt")).toBe("plaintext");
  expect(fileLanguage("sketch.yaml")).toBe("plaintext");
});

it("maps diagnostics to one-based Monaco ranges and clamps past the end of a file", () => {
  const model = { getLineCount: () => 3, getLineMaxColumn: (line: number) => line === 3 ? 1 : 10 };
  const marker = { line: 2, column: 3, message: "expected ';'", severity: "error" } as const;
  expect(markerRange(marker, model)).toEqual({ startLineNumber: 2, endLineNumber: 2, startColumn: 3, endColumn: 4 });
  expect(markerRange({ ...marker, line: 8, column: 0 }, model)).toEqual({
    startLineNumber: 3, endLineNumber: 3, startColumn: 1, endColumn: 1,
  });
});
