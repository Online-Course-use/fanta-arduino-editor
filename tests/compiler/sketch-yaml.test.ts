import { expect, it } from "vitest";
import { parseSketchLibraries } from "../../compiler/sketch-yaml.js";

it("accepts locked Arduino scalar dependencies with comments and indentless lists", () => {
  const yaml = [
    "# dependencies only", "profiles:", "  uno:", "    libraries:",
    "    - Servo (1.3.0) # pinned", "    - 'Adafruit NeoPixel (1.15.6)'",
    "    - \"LiquidCrystal I2C (1.1.2)\"",
  ].join("\n");
  expect(parseSketchLibraries(yaml)).toEqual([
    { name: "Servo", version: "1.3.0" },
    { name: "Adafruit NeoPixel", version: "1.15.6" },
    { name: "LiquidCrystal I2C", version: "1.1.2" },
  ]);
});

it("accepts two-part versions and the dependency key and ignores other metadata keys", () => {
  const yaml = [
    "profiles:", "  uno:", "    libraries:",
    "      - dependency: Servo (1.3)",
    "      - dependency: \"Adafruit NeoPixel (1.15.6)\"",
    "      - dir: external-files", "        checksum: unused",
    "    platform_index_url: https://example.invalid/index.json",
    "custom_key: |", "  ignored metadata text",
  ].join("\n");
  expect(parseSketchLibraries(yaml)).toEqual([
    { name: "Servo", version: "1.3" }, { name: "Adafruit NeoPixel", version: "1.15.6" },
  ]);
});

it.each([
  "libraries:\n - Servo",
  "libraries:\n - dependency: -Servo (1.2)",
  "libraries:\n - dependency: Servo (latest)",
  "libraries:\n - dependency: Ser\tvo (1.2)",
  "libraries:\n - dependency: Servo (1.2)\u0000",
  "libraries:\n - Servo (latest)",
  "libraries:\n - --other (1.2.3)",
  "libraries:\n - Servo (1.2.3)\n - servo (2.0.0)",
  "libraries: [Servo]",
  "libraries:\n - *reference",
  "field: &label something",
  "field: !tag something",
])("rejects unsupported or unlocked YAML", (yaml) => {
  expect(() => parseSketchLibraries(yaml)).toThrow(expect.objectContaining({ code: "INVALID_SKETCH" }));
});

it("caps YAML size, mapping depth and the number of library definitions", () => {
  expect(() => parseSketchLibraries("#" + "a".repeat(16 * 1024))).toThrow(expect.objectContaining({ code: "TOO_LARGE" }));
  const nested = Array.from({ length: 9 }, (_, i) => " ".repeat(i) + "field:").join("\n");
  expect(() => parseSketchLibraries(nested)).toThrow(expect.objectContaining({ code: "INVALID_SKETCH" }));
  const entries = ["libraries:", ...Array.from({ length: 21 }, (_, i) => " - Library" + i + " (1.0.0)")].join("\n");
  expect(() => parseSketchLibraries(entries)).toThrow(expect.objectContaining({ code: "INVALID_SKETCH" }));
});
