import { getBoard } from "../../boards/index.js";
import type { RunnerInput, RunnerOutput } from "../../compiler/runner.js";
import blinkResult from "./fixtures/arduino-cli-1.5.1/blink.json" with { type: "json" };

const board = getBoard("uno-r3");
if (!board) throw new Error("Uno R3 fixture is unavailable");

export const blink = [
  "void setup() { pinMode(LED_BUILTIN, OUTPUT); }",
  "void loop() {",
  "  digitalWrite(LED_BUILTIN, HIGH);",
  "  delay(100);",
  "  digitalWrite(LED_BUILTIN, LOW);",
  "  delay(100);",
  "}",
].join("\n");

export const input: RunnerInput = {
  board, sketch: "Blink", warnings: "default", libraries: [],
  files: [{ path: "Blink.ino", content: blink }],
};

export const hex = blinkResult.hex;
export const paths = {
  sketch: "/work/src/Blink", cache: "/work/cache", output: "/work/out", libraries: ["/work/sketchbook/libraries"],
};
export const output: RunnerOutput = {
  exitCode: blinkResult.exitCode, hex, paths, stdout: JSON.stringify(blinkResult.stdout),
};
