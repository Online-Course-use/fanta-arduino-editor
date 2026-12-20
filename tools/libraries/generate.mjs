import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  index: { type: "string" }, zh: { type: "string", multiple: true, default: [] },
  smoke: { type: "string", multiple: true, default: [] },
} });
const data = process.platform === "win32" ? join(process.env.LOCALAPPDATA, "Arduino15")
  : process.platform === "darwin" ? join(homedir(), "Library/Arduino15") : join(homedir(), ".arduino15");
const index = JSON.parse(readFileSync(values.index ?? join(data, "library_index.json"), "utf8")).libraries;
const root = new URL("../../", import.meta.url);
const target = new URL("src/libraries/catalog.json", root);
const previous = existsSync(target) ? JSON.parse(readFileSync(target, "utf8")) : [];
const translations = new Map(previous.map(lib => [lib.name, lib.description["zh-TW"]]));
const boardRestrictions = new Map(previous.filter(lib => lib.boards).map(lib => [lib.name, lib.boards]));
for (const arg of values.zh) {
  const split = arg.indexOf("=");
  if (split < 1) throw Error("Expected --zh 'Library name=繁中說明'");
  translations.set(arg.slice(0, split), arg.slice(split + 1).trim());
}
// Dependencies the official index omits although the library headers include them directly.
const extraDependencies = { MCUFRIEND_kbv: ["Adafruit GFX Library"] };
const manifest = readFileSync(new URL("compiler/image/libraries.txt", root), "utf8");
const catalog = manifest.trimEnd().split(/\r?\n/).map(row => {
  const fields = row.split("|");
  const [name, version, header] = fields;
  if (fields.length !== 3 || !/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/.test(name) ||
      !/^\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9.-]+)?$/.test(version) ||
      !/^[\w./-]+\.h(?:pp)?$/.test(header)) throw Error("Invalid lockfile row: " + row);
  const release = index.find(entry => entry.name === name && entry.version === version);
  if (!release?.sentence) throw Error("Update the Arduino library index for " + name + " " + version);
  const zh = translations.get(name);
  if (!zh) throw Error("Supply --zh '" + name + "=繁中說明'");
  return { name, version, header, description: { en: release.sentence.trim(), "zh-TW": zh },
    dependencies: [...new Set([...(release.dependencies ?? []).map(dep => dep.name), ...(extraDependencies[name] ?? [])])],
    ...(boardRestrictions.has(name) ? { boards: boardRestrictions.get(name) } : {}) };
});
const names = new Set(catalog.map(lib => lib.name));
if (names.size !== catalog.length) throw Error("Duplicate entry in libraries.txt");
for (const lib of catalog) {
  for (const dep of lib.dependencies) {
    if (!names.has(dep) && !["Wire", "SPI", "EEPROM", "SoftwareSerial"].includes(dep))
      throw Error(lib.name + " requires an unavailable library: " + dep);
  }
}
// A new header also needs a maintainer-authored smoke sketch for the image workflow.
// Add that case only when explicitly supplied for a header with no existing case.
const smokeFile = new URL("compiler/image/smoke.sh", root);
const original = readFileSync(smokeFile, "utf8");
const newline = original.includes("\r\n") ? "\r\n" : "\n";
let smoke = original;
const missing = new Set(catalog.map(lib => lib.header).filter(header => !smoke.split(/\r?\n/).includes("    " + header + ")")));
for (const arg of values.smoke) {
  const split = arg.indexOf("=");
  const header = arg.slice(0, split);
  const code = arg.slice(split + 1).trim();
  if (!catalog.some(lib => lib.header === header) || !code || /[\r\n\0]/.test(code) || code === "INO")
    throw Error("Expected --smoke 'NewHeader.h=single-line Arduino sketch'");
  const block = ["    " + header + ")", "      cat <<'INO'", code, "INO", "      ;;", ""].join(newline);
  if (smoke.includes(block)) continue;
  if (!missing.delete(header)) throw Error("A smoke sketch already exists for " + header);
  const marker = "    *) printf 'No smoke sketch";
  if (!smoke.includes(marker)) throw Error("Cannot locate the smoke-test switch");
  smoke = smoke.replace(marker, () => block + marker);
}
if (missing.size) throw Error("Supply --smoke for " + [...missing].join(", "));
writeFileSync(target, JSON.stringify(catalog, null, 2) + "\n");
if (original !== smoke) writeFileSync(smokeFile, smoke);
