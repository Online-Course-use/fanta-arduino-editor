import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { getBoard } from "../../boards/index.js";
import { checkLibraryBoard, readAvailableLibraries } from "../../compiler/library-policy.js";
import catalog from "../../src/libraries/catalog.json" with { type: "json" };
import { findLibrary } from "../../src/libraries/index.js";
import { readProfile } from "../../src/sketch/library-profile.js";

const uno = getBoard("uno-r3")!;
const leonardo = getBoard("leonardo")!;
const nano = getBoard("nano")!;

it("admits precisely the image manifest pins from the build-time catalog", () => {
  const source = readFileSync(new URL("../../compiler/image/libraries.txt", import.meta.url), "utf8");
  const manifest = source.trimEnd().split(/\r?\n/).map(line => {
    const [name, version] = line.split("|");
    return { name, version };
  });
  expect(catalog.map(({ name, version }) => ({ name, version }))).toEqual(manifest);
  for (const pin of manifest) {
    expect(readAvailableLibraries(`libraries:\n  - ${pin.name} (${pin.version})`, null, leonardo)).toEqual([pin]);
  }
});

it("identifies the two Leonardo-only libraries in the catalog", () => {
  expect(catalog.filter(lib => lib.boards).map(lib => [lib.name, lib.boards])).toEqual([
    ["Keyboard", ["leonardo"]], ["Mouse", ["leonardo"]],
  ]);
  for (const name of ["Keyboard", "Mouse"]) expect(findLibrary(name)?.description["zh-TW"]).toContain("只支援 Leonardo");
  expect(findLibrary("Servo")?.boards).toBeUndefined();
});

it("refuses only the Leonardo libraries on Nano", () => {
  for (const { name, version, boards } of catalog) {
    const read = () => readAvailableLibraries(`libraries:\n  - ${name} (${version})`, null, nano);
    if (boards) expect(read, name).toThrow(expect.objectContaining({ code: "LIBRARY_NOT_AVAILABLE" }));
    else expect(read(), name).toEqual([{ name, version }]);
  }
  expect(() => checkLibraryBoard("Keyboard", nano, null)).toThrow("Keyboard 只支援 Leonardo");
  expect(() => checkLibraryBoard("Mouse", nano, "en")).toThrow("Mouse supports only Leonardo");
});

it("accepts the manager's generated DHT profile and dependency, and needs no pins for core libraries", () => {
  const profile = readProfile("");
  expect(readAvailableLibraries(profile.insert(findLibrary("DHT sensor library")!), "en", uno)).toEqual([
    { name: "Adafruit Unified Sensor", version: "1.1.15" }, { name: "DHT sensor library", version: "1.4.7" },
  ]);
  for (const name of ["Wire", "SPI", "EEPROM", "SoftwareSerial"]) {
    expect(readAvailableLibraries(profile.insert(findLibrary(name)!), null, uno)).toEqual([]);
  }
});

it("ignores imported AVR core pins of any version while validating the other libraries", () => {
  const yaml = [
    "profiles:", "  uno:", "    libraries:", "      - Wire (1.0)", "      - SPI (9.9.9)",
    "      - EEPROM (1.0.0+ide.3)", "      - dependency: 'SoftwareSerial (2.0.0-beta.1)'",
    "      - wire (2.0)", "      - Servo (1.3.0)",
  ].join("\n");
  expect(readAvailableLibraries(yaml, null, uno)).toEqual([{ name: "Servo", version: "1.3.0" }]);
  expect(() => readAvailableLibraries(yaml.replace("Servo (1.3.0)", "WireExtra (9.9.9)"), null, uno))
    .toThrow(expect.objectContaining({ code: "LIBRARY_NOT_AVAILABLE" }));
});

it("uses board ID before the Uno alias, keeps root pins, and honors an empty board profile", () => {
  const yaml = "libraries:\n- Servo (1.3.0)\nprofiles:\n  uno:\n    libraries:\n    - Mouse (1.0.1)\n  uno-r3: {}\n  leonardo:\n    libraries:\n    - Keyboard (1.0.7)";
  expect(readAvailableLibraries(yaml, null, uno).map(lib => lib.name)).toEqual(["Servo"]);
  expect(readAvailableLibraries(yaml, null, leonardo).map(lib => lib.name)).toEqual(["Servo", "Keyboard"]);
  expect(() => readAvailableLibraries(yaml.replace("  uno-r3: {}\n", ""), null, uno)).toThrow("Mouse 只支援 Leonardo");
});

it("unions legacy custom profiles when no board profile is present", () => {
  const yaml = "profiles:\n  first:\n    libraries:\n    - Servo (1.3.0)\n  next:\n    libraries:\n    - Mouse (1.0.1)";
  expect(readAvailableLibraries(yaml, null, leonardo).map(lib => lib.name)).toEqual(["Servo", "Mouse"]);
  expect(() => readAvailableLibraries(yaml, "en", uno)).toThrow("Select Leonardo in Tools → Board.");
});
