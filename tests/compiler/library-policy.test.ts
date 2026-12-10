import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readAvailableLibraries } from "../../compiler/library-policy.js";
import catalog from "../../src/libraries/catalog.json" with { type: "json" };
import { findLibrary } from "../../src/libraries/index.js";
import { readProfile } from "../../src/sketch/library-profile.js";

it("admits precisely the image manifest pins from the build-time catalog", () => {
  const source = readFileSync(new URL("../../compiler/image/libraries.txt", import.meta.url), "utf8");
  const manifest = source.trimEnd().split(/\r?\n/).map(line => {
    const [name, version] = line.split("|");
    return { name, version };
  });
  expect(catalog.map(({ name, version }) => ({ name, version }))).toEqual(manifest);
  for (const pin of manifest) {
    expect(readAvailableLibraries(`libraries:\n  - ${pin.name} (${pin.version})`, null)).toEqual([pin]);
  }
});

it("accepts the manager's generated DHT profile and dependency, and needs no pins for core libraries", () => {
  const profile = readProfile("");
  expect(readAvailableLibraries(profile.insert(findLibrary("DHT sensor library")!), "en")).toEqual([
    { name: "Adafruit Unified Sensor", version: "1.1.15" }, { name: "DHT sensor library", version: "1.4.7" },
  ]);
  for (const name of ["Wire", "SPI", "EEPROM", "SoftwareSerial"]) {
    expect(readAvailableLibraries(profile.insert(findLibrary(name)!), null)).toEqual([]);
  }
});

it("ignores imported AVR core pins of any version while validating the other libraries", () => {
  const yaml = [
    "profiles:", "  uno:", "    libraries:", "      - Wire (1.0)", "      - SPI (9.9.9)",
    "      - EEPROM (1.0.0+ide.3)", "      - dependency: 'SoftwareSerial (2.0.0-beta.1)'",
    "      - wire (2.0)", "      - Servo (1.3.0)",
  ].join("\n");
  expect(readAvailableLibraries(yaml, null)).toEqual([{ name: "Servo", version: "1.3.0" }]);
  expect(() => readAvailableLibraries(yaml.replace("Servo (1.3.0)", "WireExtra (9.9.9)"), null))
    .toThrow(expect.objectContaining({ code: "LIBRARY_NOT_AVAILABLE" }));
});
