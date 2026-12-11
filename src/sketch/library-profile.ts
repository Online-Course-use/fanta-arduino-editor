import { listBoards, profileForBoard } from "../../boards/index.js";
import { uno } from "../boards/package.js";
import { t } from "../i18n/index.js";
import { findLibrary, type Library } from "../libraries/index.js";
import type { SketchFile } from "./types.js";

function invalid(): never { throw new Error(t("library.yamlError")); }
interface Field { key: string; value: string; line: number; end: number; indent: number }
interface Pin { name: string; version: string; line: number }
const unquote = (s: string) => s.replace(/^(['"])(.*)\1$/, "$2");

// Locate just the block mappings we edit. Keep the original text of all other
// fields, including comments, block scalar contents, and unrelated profiles.
export function readProfile(source: string, selected?: string, board = uno) {
  if (new TextEncoder().encode(source).length > 16 * 1024) invalid();
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const tokens = lines.map(line => {
    const content = line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|(?:^|\s)#.*$/g,
      match => match.trimStart().startsWith("#") ? "" : match).trimEnd();
    return { indent: content.length - content.trimStart().length, data: content.trimStart() };
  });
  function fields(start: number, end: number): Field[] {
    const result: Field[] = [];
    let indent: number | undefined;
    for (let i = start; i < end; i++) {
      const row = tokens[i];
      if (!row.data) continue;
      indent ??= row.indent;
      if (row.indent > indent || row.data.startsWith("- ")) continue;
      const m = /^([^:[\]{}&*!|>]+?):(?:\s+(.*)|$)/.exec(row.data);
      if (!m || row.indent !== indent || /^\s*\t/.test(lines[i])) invalid();
      if (result.length) result[result.length - 1].end = i;
      const key = unquote(m[1].trim());
      // The compiler recognizes only plain structural keys.
      if ((key === "libraries" || key === "profiles") && key !== m[1].trim()) invalid();
      if (result.some(field => field.key === key)) invalid();
      result.push({ key, value: m[2] ?? "", indent, line: i, end });
    }
    return result;
  }
  const root = fields(0, lines.length);
  if (root.length && root[0].indent !== 0) invalid();
  const profiles = root.find(f => f.key === "profiles");
  function children(field?: Field) {
    if (!field) return [];
    if (field.value && field.value !== "{}") invalid();
    return fields(field.line + 1, field.end);
  }
  const groups = children(profiles);
  const defaultName = unquote(root.find(f => f.key === "default_profile")?.value ?? "");
  const boardName = board.fqbn.split(":")[2];
  const named = profileForBoard(groups.map(group => group.key), board);
  const compatible = groups.filter(group => {
    const target = children(group).find(f => f.key === "fqbn");
    const fqbn = target && unquote(target.value).split(":").slice(0, 3).join(":");
    const model = listBoards().find(b => profileForBoard([group.key], b))
      ?? listBoards().find(b => b.fqbn === fqbn);
    // Before board selection, Uno projects could use custom profiles for any FQBN.
    return model ? model.id === board.id : !fqbn || board.id === uno.id;
  });
  const profile = groups.find(f => f.key === selected) ?? groups.find(f => f.key === named) ?? compatible.find(f => f.key === defaultName)
    ?? compatible.find(f => f.key === boardName) ?? compatible[0];
  const profileName = profile?.key ?? boardName;
  const settings = children(profile);
  const list = settings.find(f => f.key === "libraries");
  const legacy = root.find(f => f.key === "libraries");

  function entries(field?: Field) {
    const pins: Pin[] = [];
    const local: string[] = [];
    if (!field) return { pins, local };
    if (field.value && field.value !== "[]") invalid();
    let directoryIndent: number | undefined;
    for (let i = field.line + 1; i < field.end; i++) {
      const { data, indent } = tokens[i];
      if (!data) continue;
      if (directoryIndent !== undefined && indent > directoryIndent) continue;
      directoryIndent = undefined;
      if (!data.startsWith("- ") || indent < field.indent || field.value) invalid();
      const value = data.slice(2).trim();
      if (value.startsWith("dir: ")) {
        local.push(unquote(value.slice(5).trim()));
        directoryIndent = indent;
        continue;
      }
      const spec = unquote(value.replace(/^dependency:\s+/, ""));
      const pin = /^(.+?) \(([^()]+)\)$/.exec(spec);
      if (!pin) invalid();
      pins.push({ name: pin[1], version: pin[2], line: i });
    }
    return { pins, local };
  }
  const current = entries(list);
  const old = entries(legacy);
  const pins = [...current.pins, ...old.pins];
  function expand(output: string[], field: Field) {
    if (field.value) output[field.line] = output[field.line].replace(/:\s*(?:\[\]|\{\})/, ":").trimEnd();
  }
  function insert(library: Library) {
    const pending: Library[] = [];
    const seen = new Set<string>();
    function add(lib: Library) {
      if (lib.builtin || seen.has(lib.name)) return;
      seen.add(lib.name);
      for (const name of lib.dependencies) add(findLibrary(name) ?? invalid());
      if (pins.some(pin => pin.name.toLowerCase() === lib.name.toLowerCase() && pin.version !== lib.version))
        throw new Error(t("library.conflict", { name: lib.name }));
      if (!pins.some(pin => pin.name.toLowerCase() === lib.name.toLowerCase())) pending.push(lib);
    }
    add(library);
    if (!pending.length) return source;
    // The size limit applies to the document. Only legacy profiles share version pins.
    const all = [...old.pins, ...groups.flatMap(g => entries(children(g).find(f => f.key === "libraries")).pins)];
    if (all.length + pending.length > 20) invalid();
    if (!named && profile) {
      for (const lib of pending) {
        if (all.some(pin => pin.name.toLowerCase() === lib.name.toLowerCase() && pin.version !== lib.version))
          throw new Error(t("library.conflict", { name: lib.name }));
      }
    }

    const block: string[] = [];
    const output = lines.slice();
    let at = 0;
    let itemIndent = 6;
    if (list) {
      expand(output, list);
      at = list.line + 1;
      itemIndent = tokens.slice(at, list.end).find(row => row.data)?.indent ?? list.indent + 2;
    } else {
      if (!profile) {
        if (profiles) expand(output, profiles);
        else block.push("profiles:");
        if (groups.some(g => g.key === profileName)) invalid();
        const indent = groups[0]?.indent ?? 2;
        block.push(" ".repeat(indent) + profileName + ":", " ".repeat(indent + 2) + "fqbn: " + board.fqbn);
        at = profiles ? profiles.line + 1 : lines.findIndex(line => line.trim() && !line.trimStart().startsWith("#"));
        if (at < 0) at = lines.length - (lines.at(-1) === "" ? 1 : 0);
      } else {
        expand(output, profile);
        at = profile.line + 1;
      }
      const indent = settings[0]?.indent ?? (profile?.indent ?? groups[0]?.indent ?? 2) + 2;
      block.push(" ".repeat(indent) + "libraries:");
      itemIndent = indent + 2;
    }
    for (const lib of pending) block.push(" ".repeat(itemIndent) + "- " + lib.name + " (" + lib.version + ")");
    output.splice(at, 0, ...block);
    const next = output.join(eol);
    if (new TextEncoder().encode(next).length > 16 * 1024) invalid();
    return next;
  }
  function remove(name: string) {
    if (pins.some(p => findLibrary(p.name)?.dependencies.includes(name))) throw new Error(t("library.required"));
    const indices = new Set(pins.filter(p => p.name.toLowerCase() === name.toLowerCase()).map(p => p.line));
    const output = lines.slice();
    // Leave an explicit empty list when its last scalar is removed.
    for (const [field, group] of [[list, current], [legacy, old]] as const) {
      if (field && group.pins.length && !group.local.length && group.pins.every(p => indices.has(p.line))) {
        output[field.line] = output[field.line].replace(":", ": []");
      }
    }
    return output.filter((_, i) => !indices.has(i)).join(eol);
  }
  const editableProfiles = named ? [named] : compatible.map(group => group.key);
  return { pins, local: [...current.local, ...old.local], profiles: groups.map(g => g.key), editableProfiles, profileName, insert, remove };
}

export function editLibrary(files: SketchFile[], main: string, lib: Library, install: boolean, include: boolean, profile?: string, board = uno): SketchFile[] {
  if (lib.builtin) return files;
  const yaml = files.find(f => f.path === "sketch.yaml");
  const project = readProfile(yaml?.content ?? "", profile, board);
  const content = install ? project.insert(lib) : project.remove(lib.name);
  const next = files.map(f => {
    if (f === yaml) return { ...f, content };
    if (f.path !== main || !install || !include) return f;
    const includes = /^\s*#\s*include\s*[<"]([^>"]+)[>"]/gm;
    if ([...f.content.matchAll(includes)].some(m => m[1] === lib.header)) return f;
    const eol = f.content.includes("\r\n") ? "\r\n" : "\n";
    return { ...f, content: f.content.replace(/^\uFEFF?/, bom => bom + "#include <" + lib.header + ">" + eol) };
  });
  if (!yaml && content) next.push({ path: "sketch.yaml", content });
  return next;
}
