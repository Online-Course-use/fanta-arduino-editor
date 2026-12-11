import { profileForBoard, type BoardConfig } from "../boards/index.js";
import { CompileProblem } from "./problem.js";
import type { LibraryVersion } from "./runner.js";

const MAX_YAML_BYTES = 16 * 1024;
const MAX_YAML_DEPTH = 8;
const MAX_LIBRARIES = 20;
const librarySpec = /^([A-Za-z0-9][A-Za-z0-9 _.-]{0,63}) \(([0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?)\)$/;
const quotedScalar = /"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g;

function invalidYaml(): never {
  throw new CompileProblem("INVALID_SKETCH", "sketch.yaml 的格式或函式庫版本無效。");
}

function parseLibrary(value: string): LibraryVersion | undefined {
  if (value.startsWith('"')) {
    try {
      value = JSON.parse(value) as string;
    } catch {
      invalidYaml();
    }
  } else if (value.startsWith("'") && value.endsWith("'")) {
    value = value.slice(1, -1);
  }
  // Imported AVR profiles may pin core libraries. The bundled core supplies their versions.
  if (/^(?:Wire|SPI|EEPROM|SoftwareSerial) \([^()\s]+\)$/i.test(value)) return undefined;
  const match = librarySpec.exec(value);
  if (!match || match[1] !== match[1].trimEnd() || match[2].length > 40) invalidYaml();
  return { name: match[1], version: match[2] };
}

// Read block mappings and scalar library items in the Arduino CLI profile format.
export function parseSketchLibraries(source: string, onUnsupported?: (entry: string) => void, board?: BoardConfig): LibraryVersion[] {
  if (Buffer.byteLength(source, "utf8") > MAX_YAML_BYTES) {
    throw new CompileProblem("TOO_LARGE", "sketch.yaml 超過 16 KB。");
  }

  const profiles: string[] = [];
  const declarations: { profile?: string; item: string }[] = [];
  const parents: { indent: number; key: string }[] = [];

  for (const rawLine of source.split(/\r?\n/)) {
    if (/\p{Cc}/u.test(rawLine)) invalidYaml();
    const masked = rawLine.replace(quotedScalar, (value) => "x".repeat(value.length));
    const comment = /(?:^|\s)#/.exec(masked);
    const line = (comment ? rawLine.slice(0, comment.index) : rawLine).trimEnd();
    if (!line) continue;
    const syntax = masked.slice(0, line.length);
    if (/(?:^|[\s:[{,])(?:[&*!]|<<\s*:)/.test(syntax)) invalidYaml();

    const indent = line.length - line.trimStart().length;
    if (indent > 32 || /^ *$/.test(line.slice(0, indent)) === false) invalidYaml();
    const data = line.slice(indent);
    if (indent === 0 && (data === "---" || data === "...")) invalidYaml();
    const sequence = data.startsWith("- ");

    while (parents.length) {
      const parent = parents.at(-1)!;
      if (parent.indent < indent || (sequence && parent.indent === indent)) break;
      parents.pop();
    }
    const libraryList =
      (parents.length === 1 && parents[0].key === "libraries") ||
      (parents.length === 3 && parents[0].key === "profiles" && parents[2].key === "libraries");

    if (libraryList && sequence) {
      declarations.push({ profile: parents.length === 3 ? parents[1].key : undefined, item: data.slice(2).trim() });
      if (declarations.length > MAX_LIBRARIES) invalidYaml();
      continue;
    }

    if (sequence) continue;
    const mapping = /^([^:]+):(?:\s+(.*)|$)/.exec(data);
    if (!mapping || (parents.length === 0 && indent !== 0)) {
      if (libraryList) invalidYaml();
      continue;
    }
    let key = mapping[1].trim();
    if (parents.length === 1 && parents[0].key === "profiles") {
      key = key.replace(/^(['"])(.*)\1$/, "$2");
      profiles.push(key);
    }
    const value = (mapping[2] ?? "").trim();
    const isLibraryKey = key === "libraries" &&
      (parents.length === 0 || (parents.length === 2 && parents[0].key === "profiles"));
    if (isLibraryKey && value && value !== "[]") invalidYaml();
    if (key === "profiles" && parents.length === 0 && value && value !== "{}") invalidYaml();
    if (!value) {
      if (parents.length >= MAX_YAML_DEPTH) invalidYaml();
      parents.push({ indent, key });
    }
  }

  const selected = board && profileForBoard(profiles, board);
  const libraries = new Map<string, LibraryVersion>();
  for (const { profile, item } of declarations) {
    if (selected !== undefined && profile !== undefined && profile !== selected) continue;
    const mapping = /^([A-Za-z_][A-Za-z0-9_ -]*):(?:\s+(.*)|$)/.exec(item);
    if (mapping && mapping[1].trimEnd() !== "dependency") {
      onUnsupported?.(item);
      continue;
    }
    const library = parseLibrary(mapping ? (mapping[2] ?? "").trim() : item);
    if (!library) continue;
    const key = library.name.toLowerCase();
    const previous = libraries.get(key);
    if (previous && previous.version !== library.version) invalidYaml();
    libraries.set(key, library);
  }
  return [...libraries.values()];
}
