import indexData from "./api-index.json";
import { readProfile } from "../sketch/library-profile.js";

export interface SymbolInfo {
  name: string;
  kind: string;
  file: string;
  line: number;
  column?: number;
  args?: string;
  type?: string;
  owner?: string;
  bases?: string[];
  library?: string;
  prototype?: boolean;
}
export interface SymbolQuery {
  action: "complete" | "definition" | "hover";
  path: string;
  line: number;
  word: string;
  receiver?: string;
}
export interface SymbolRequest extends SymbolQuery {
  id: number;
  paths: string[];
  changes: { path: string; content: string }[];
}

const keywords = ("alignas alignof and and_eq asm auto bitand bitor bool break case catch char char16_t char32_t class " +
  "compl const constexpr const_cast continue decltype default delete do double dynamic_cast else enum explicit export " +
  "extern false float for friend goto if inline int long mutable namespace new noexcept not not_eq nullptr operator or " +
  "or_eq private protected public register reinterpret_cast return short signed sizeof static static_assert static_cast " +
  "struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void " +
  "volatile wchar_t while xor xor_eq").split(" ");
const nonTypes = new Set(["return", "case", "goto", "else", "delete", "new", "throw", "using", "break", "continue"]);
const api: Record<string, { version: string; symbols: SymbolInfo[] }> = indexData;
const grouped = new Map(Object.entries(api).map(([name, group]) =>
  [name.toLowerCase(), group.symbols.map(symbol => ({ ...symbol, library: name }))]));

// A lightweight declaration index for sketches. Mask strings and comments without moving locations.
export function sketchSymbols(file: string, source: string): SymbolInfo[] {
  const masked = source.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"(?:\\.|[^"\\\r\n])*"?|'(?:\\.|[^'\\\r\n])*'?/g,
    token => token.replace(/[^\r\n]/g, " "));
  const found: SymbolInfo[] = [];
  const lines = masked.split(/\r\n?|\n/);
  for (const [i, text] of lines.entries()) {
    if (/^\s*#/.test(text)) continue;
    const pattern = /(?:^|[;{},(])\s*(?:(?:const|static|constexpr|extern|volatile|inline|unsigned|signed|long)\s+)*([A-Za-z_]\w*(?:::\w+)*)[ \t*&]+([A-Za-z_]\w*)\s*(?=[(=;,\[){]|$)/g;
    for (const match of text.matchAll(pattern)) {
      const [, type, name] = match;
      if (nonTypes.has(type)) continue;
      const end = match.index! + match[0].trimEnd().length;
      let tail = text.slice(end).trimStart();
      if (tail.startsWith("(") && !tail.includes(")")) {
        tail += " " + lines.slice(i + 1, i + 9).join(" ").slice(0, 800);
      }
      const params = /^\(([^()]*)\)/.exec(tail);
      // A constructor initializer (Servo/DHT etc.) still declares a variable.
      const isFunction = tail.startsWith("(") && (!params || !params[1].trim() ||
        /^(?:const\s+)?(?:void|bool|char|int|long|short|unsigned|float|double|byte|size_t|u?int\d+_t)\b|^\w+\s+[*&]?\w+/.test(params[1]) ||
        tail.slice(params[0].length).trimStart().startsWith("{"));
      found.push({ name, type, file, line: i + 1, column: end - name.length + 1,
        kind: isFunction ? "function" : "variable", args: isFunction ? params?.[0] : undefined,
        prototype: isFunction && !!params && tail.slice(params[0].length).trimStart().startsWith(";") });
      if (!isFunction && /^(?:[^{;()}]*);/.test(text.slice(end))) {
        const rest = text.slice(end).split(";", 1)[0];
        for (const extra of rest.matchAll(/,\s*[*&]?\s*([A-Za-z_]\w*)\s*(?=[=,\[]|$)/g)) {
          found.push({ name: extra[1], type, file, line: i + 1,
            column: end + extra.index! + extra[0].trimEnd().length - extra[1].length + 1, kind: "variable" });
        }
      }
    }
  }
  return found;
}

function installed(source: string) {
  const names = new Set(["arduino avr"]);
  try {
    const base = readProfile(source);
    for (const profile of base.profiles.length ? base.profiles : [undefined]) {
      for (const pin of (profile ? readProfile(source, profile) : base).pins) {
        const key = pin.name.toLowerCase();
        const group = grouped.get(key);
        if (group?.length && api[group[0].library].version === pin.version) names.add(key);
      }
    }
  } catch { /* Keep core and sketch symbols while the YAML is being edited. */ }
  return [...names].flatMap(name => grouped.get(name) ?? []);
}

export function createSymbolIndex() {
  const files = new Map<string, SymbolInfo[]>();
  let external = installed("");
  return (query: SymbolRequest) => {
    for (const path of files.keys()) if (!query.paths.includes(path)) files.delete(path);
    if (!query.paths.includes("sketch.yaml")) external = grouped.get("arduino avr")!;
    for (const file of query.changes) {
      if (file.path === "sketch.yaml") external = installed(file.content);
      else if (/\.(?:ino|c|cpp|h|hpp)$/i.test(file.path)) files.set(file.path, sketchSymbols(file.path, file.content));
    }
    const local = [...files.values()].flat();
    const nearest = (name: string) => local.filter(s => s.name === name).sort((a, b) =>
      Number(b.file === query.path) - Number(a.file === query.path) ||
      Number(b.line <= query.line) - Number(a.line <= query.line) || Math.abs(a.line - query.line) - Math.abs(b.line - query.line));
    if (query.action === "definition") {
      const matches = query.receiver ? [] : nearest(query.word);
      const target = matches.find(s => !s.prototype) ?? matches[0];
      return target ? [target] : [];
    }
    let candidates: SymbolInfo[];
    if (query.receiver) {
      const receiver = query.receiver;
      const type = nearest(receiver)[0]?.type ?? external.find(s => !s.owner && s.kind === "variable" && s.name === receiver)?.type ?? receiver;
      const owners = new Set([type]);
      for (const owner of owners) {
        for (const symbol of external) {
          if (symbol.kind === "class" && symbol.name === owner) for (const base of symbol.bases ?? []) owners.add(base);
        }
      }
      candidates = external.filter(symbol => symbol.kind !== "constructor" && symbol.owner && owners.has(symbol.owner));
    } else {
      candidates = [...local, ...external.filter(symbol => !symbol.owner ||
        (query.action === "hover" && symbol.kind === "constructor" && symbol.name === query.word))];
      if (query.action === "complete") {
        candidates.push(...keywords.map(name => ({ name, kind: "keyword", file: "", line: 0 })));
      }
    }
    if (query.action === "hover") return candidates.filter(symbol => symbol.name === query.word).slice(0, 8);
    const prefix = query.word.toLowerCase();
    const seen = new Set<string>();
    return candidates.filter(symbol => {
      if (seen.has(symbol.name) || !symbol.name.toLowerCase().startsWith(prefix)) return false;
      seen.add(symbol.name);
      return true;
    });
  };
}
