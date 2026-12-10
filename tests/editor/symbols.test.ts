import { expect, it } from "vitest";
import { createSymbolIndex, sketchSymbols, type SymbolQuery } from "../../src/editor/symbols.js";

const sketch = { path: "Blink.ino", content: "// Servo fake;\nServo arm;\nvoid loop() { flash(); }" };
const header = { path: "Led.h", content: "void flash();\nconst int red = 9, green = 6;" };
const helper = { path: "Led.cpp", content: "\n\nvoid flash() { digitalWrite(9, HIGH); }" };
const yaml = { path: "sketch.yaml", content: "profiles:\n  uno:\n    libraries:\n      - Servo (1.3.0)" };
function setup() {
  const index = createSymbolIndex();
  return (query: Partial<SymbolQuery>, files = [sketch, header, helper], changes = files) =>
    index({ id: 1, path: sketch.path, line: 3, action: "complete", word: "", ...query, changes, paths: files.map(f => f.path) });
}

it("suggests C++ keywords and Arduino calls, resolves Serial's inherited methods and retains overload signatures", () => {
  const ask = setup();
  for (const word of ["pinMode", "analogRead", "digitalWrite", "constexpr"]) {
    expect(ask({ word })).toContainEqual(expect.objectContaining({ name: word }));
  }
  expect(ask({ receiver: "Serial", word: "pri" }).map(s => s.name)).toEqual(expect.arrayContaining(["print", "println"]));
  const hover = ask({ action: "hover", receiver: "Serial", word: "begin" });
  expect(hover).toContainEqual(expect.objectContaining({ args: "(unsigned long baud)", owner: "HardwareSerial",
    file: "cores/arduino/HardwareSerial.h", line: expect.any(Number) }));
});

it("gates class and instance completions on the pinned library, including removal and older versions", () => {
  const ask = setup();
  expect(ask({ word: "Servo" })).not.toContainEqual(expect.objectContaining({ library: "Servo" }));
  const files = [sketch, header, helper, yaml];
  expect(ask({ word: "Servo" }, files)).toContainEqual(expect.objectContaining({ kind: "class", library: "Servo" }));
  expect(ask({ receiver: "arm", word: "att" }, files, []).map(s => s.name)).toEqual(["attach", "attached"]);
  expect(ask({ receiver: "arm", word: "att" }, files, [{ ...yaml, content: yaml.content.replace("1.3.0", "0.0.1") }])).toEqual([]);
  expect(ask({ receiver: "arm", word: "att" }, files, [yaml])).toHaveLength(2);
  expect(ask({ receiver: "arm", word: "att" }, [sketch], [])).toEqual([]);
});

it("finds cross-tab definitions ahead of prototypes and removes stale declarations", () => {
  const ask = setup();
  expect(ask({ action: "definition", word: "flash" })).toMatchObject([{ file: "Led.cpp", line: 3, column: 6 }]);
  expect(ask({ action: "definition", word: "green" })).toMatchObject([{ file: "Led.h", line: 2, column: 20 }]);
  expect(ask({ word: "fake" })).toEqual([]);
  expect(ask({ word: "flash" }, [sketch], [])).toEqual([]);
  expect(sketchSymbols("Sensors.cpp", "/*\nint fake;\n*/\nDHT sensor(3, DHT11);\nvoid sample(\n  int pin) {}"))
    .toEqual(expect.arrayContaining([expect.objectContaining({ name: "sensor", type: "DHT", kind: "variable", line: 4 }),
      expect.objectContaining({ name: "sample", kind: "function", line: 5 })]));
});
