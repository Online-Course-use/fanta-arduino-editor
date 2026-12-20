import { expect, it, vi } from "vitest";
import { getBoard } from "../../boards/index.js";
import { parseSketchLibraries } from "../../compiler/sketch-yaml.js";
import { findLibrary } from "../../src/libraries/index.js";
import { editLibrary, readProfile } from "../../src/sketch/library-profile.js";
import { blankSketch, createSketchStore } from "../../src/sketch/model.js";

const servo = findLibrary("Servo")!;
const dht = findLibrary("DHT sensor library")!;
const main = { path: "Blink.ino", content: "void setup() {}" };

it("keeps the default custom profile in older Uno sketches", () => {
  const source = "default_profile: class\nprofiles:\n  other: {}\n  class:\n    fqbn: arduino:avr:mega\n";
  expect(readProfile(source).profileName).toBe("class");
});

it("keeps an Uno board-ID profile without an FQBN intact when adding a Leonardo library", () => {
  const yaml = "profiles:\n  uno-r3: {}\n";
  const leonardo = getBoard("leonardo")!;
  const edited = readProfile(yaml, undefined, leonardo).insert(findLibrary("Mouse")!);
  expect(edited).toContain("  uno-r3: {}");
  expect(parseSketchLibraries(edited, undefined, getBoard("uno-r3"))).toEqual([]);
  expect(parseSketchLibraries(edited, undefined, leonardo)).toEqual([{ name: "Mouse", version: "1.0.1" }]);
});

it("adds a Leonardo profile without changing the Uno profile or its pins", () => {
  const leonardo = getBoard("leonardo")!;
  const keyboard = findLibrary("Keyboard")!;
  const unoYaml = readProfile("").insert(servo);
  const files = editLibrary([main, { path: "sketch.yaml", content: unoYaml }], main.path,
    keyboard, true, true, undefined, leonardo);
  expect(files[0].content).toContain("#include <Keyboard.h>");
  expect(files[1].content).toContain("  leonardo:\n    fqbn: arduino:avr:leonardo");
  expect(files[1].content).toContain(unoYaml.slice("profiles:\n".length));
  const profile = readProfile(files[1].content, undefined, leonardo);
  expect(profile.profileName).toBe("leonardo");
  expect(profile.pins.map(p => p.name)).toEqual(["Keyboard"]);
  expect(readProfile(files[1].content).pins.map(p => p.name)).toEqual(["Servo"]);
});

it("pins dependencies once and optionally inserts only the requested header", () => {
  const files = editLibrary([main], main.path, dht, true, false);
  expect(files[0]).toEqual(main);
  expect(files[1].content).toMatch(/^profiles:\n  uno:\n    fqbn: arduino:avr:uno\n    libraries:/);
  expect(parseSketchLibraries(files[1].content)).toEqual([
    { name: "Adafruit Unified Sensor", version: "1.1.15" }, { name: dht.name, version: dht.version },
  ]);
  const included = editLibrary(files, main.path, dht, true, true);
  expect(included[0].content).toBe("#include <DHT.h>\n" + main.content);
  expect(editLibrary(included, main.path, dht, true, true)).toEqual(included);
  expect(() => readProfile(files[1].content).remove("Adafruit Unified Sensor")).toThrow();
  const removed = editLibrary(included, main.path, dht, false, false);
  expect(removed[0]).toEqual(included[0]);
  expect(parseSketchLibraries(removed[1].content)).toHaveLength(1);
});

it("preserves comments, indentless lists, unknown entries, other profiles and block scalars", () => {
  const source = ["# project", "default_profile: class", "profiles:", "  spare:", "    libraries: []",
    "  class:", "    libraries: # keep", "    - dependency: 'Old Library (1.0)' # old",
    "    - dir: external", "      checksum: other", "    port: COM2", "notes: |", "  profiles:", ""].join("\r\n");
  const profile = readProfile(source);
  expect(profile.profileName).toBe("class");
  expect(profile.local).toEqual(["external"]);
  const installed = profile.insert(servo);
  expect(installed).toBe(source.replace("    - dependency:", "    - Servo (1.3.0)\r\n    - dependency:"));
  expect(parseSketchLibraries(installed)).toHaveLength(2);
  expect(readProfile(installed).remove("Servo")).toBe(source);
});

it.each(["", "profiles: {} # legacy\n", "profiles:\n    uno: {} # empty",
  "profiles:\n  uno:\n    port: COM2\n", "profiles:\n  uno:\n    libraries: [] # empty",
  "libraries:\n- Old (1.0)\n"])("writes a profile compatible with the compiler for %j", source => {
  const withServo = readProfile(source).insert(servo);
  expect(parseSketchLibraries(withServo)).toContainEqual({ name: servo.name, version: servo.version });
  const removed = readProfile(withServo).remove(servo.name);
  expect(parseSketchLibraries(removed)).toEqual(parseSketchLibraries(source));
  expect(readProfile(removed).insert(servo)).toBe(withServo);
});

it("keeps independent board pins and enforces the document declaration limit", () => {
  const multi = "profiles:\n  uno: {}\n  old:\n    libraries:\n    - servo (0.1)";
  expect(readProfile(multi).insert(servo)).toContain("Servo (1.3.0)");
  const full = "libraries:\n" + Array.from({ length: 20 }, (_, i) => "- Old" + i + " (1.0)").join("\n");
  expect(() => readProfile(full).insert(servo)).toThrow();
  expect(() => readProfile("profiles: [not-a-profile]")).toThrow();
});

it.each(["leonardo", "uno-r3"])("creates a new sketch with the current board profile (%s)", id => {
  const board = getBoard(id)!;
  const yaml = blankSketch("Blink", board).files.find(file => file.path === "sketch.yaml")!.content;
  expect(yaml).toContain("fqbn: " + board.fqbn);
  expect(readProfile(yaml, undefined, board).profileName).toBe(board.fqbn.split(":")[2]);
});
it("updates YAML and source in one revision and preserves the snapshot on a rejected edit", () => {
  const store = createSketchStore({ name: "Blink", files: [main] });
  const notify = vi.fn();
  store.subscribe(notify);
  const next = editLibrary([main], main.path, servo, true, true);
  store.updateFiles(next);
  expect(notify).toHaveBeenCalledTimes(1);
  store.setReadonly(true);
  expect(() => store.updateFiles([main])).toThrow();
  store.setReadonly(false);
  expect(() => store.updateFiles([])).toThrow();
  expect(store.get().files).toEqual(next);
});

it("accepts the upstream 3.0.0-Release version and pins MCUFRIEND_kbv with its GFX and BusIO dependencies", () => {
  const tft = findLibrary("MCUFRIEND_kbv")!;
  expect(tft.version).toBe("3.0.0-Release");
  const files = editLibrary([main], main.path, tft, true, false);
  expect(parseSketchLibraries(files[1].content)).toEqual([
    { name: "Adafruit BusIO", version: "1.17.4" },
    { name: "Adafruit GFX Library", version: "2.0.1" },
    { name: "MCUFRIEND_kbv", version: "3.0.0-Release" },
  ]);
  const yaml = "profiles:\n  uno:\n    fqbn: arduino:avr:uno\n    libraries:\n      - MCUFRIEND_kbv (3.0.0-Release)\n";
  expect(parseSketchLibraries(yaml)).toEqual([{ name: "MCUFRIEND_kbv", version: "3.0.0-Release" }]);
});
