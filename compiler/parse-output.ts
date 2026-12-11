import type { CompileDiagnostic, CompileResponse } from "../shared/compile-contract.js";
import { CompileProblem } from "./problem.js";
import { checkLibraryBoard } from "./library-policy.js";
import { MAX_HEX_BYTES, type RunnerInput, type RunnerOutput } from "./runner.js";

const MAX_LOG_BYTES = 256 * 1024;
const MAX_DIAGNOSTICS = 512;
const MAX_DIAGNOSTIC_BYTES = 256 * 1024;
const MAX_DIAGNOSTIC_MESSAGE_CHARS = 1000;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function cleanPath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function cachedSketchRoot(build: unknown, output: RunnerOutput): string | undefined {
  if (typeof build !== "string") return;
  const path = cleanPath(build);
  const root = cleanPath(output.paths.cache) + "/sketches/";
  if (path.startsWith(root) && /^[a-f0-9]{32}$/i.test(path.slice(root.length))) return path + "/sketch";
}

function diagnosticPath(raw: string, input: RunnerInput, output: RunnerOutput, cachedRoot?: string): string | undefined {
  const path = cleanPath(raw);
  const home = cleanPath(output.paths.sketch);
  for (const { path: name } of input.files) {
    if (path === name || path === cleanPath(home + "/" + name) ||
        (cachedRoot && path === cleanPath(cachedRoot + "/" + name))) return name;
  }

  for (const root of output.paths.libraries) {
    const prefix = cleanPath(root) + "/";
    if (!path.startsWith(prefix)) continue;
    const relative = path.slice(prefix.length);
    const parts = relative.split("/");
    if (parts.length >= 2 && parts.every((part) => /^[A-Za-z0-9_][A-Za-z0-9_. -]{0,127}$/.test(part))) {
      return "libraries/" + relative;
    }
  }
}

function firstDiagnosticLine(message: unknown): string | undefined {
  if (typeof message !== "string") return;
  // Bound the text before path redaction, which can rescan candidate paths.
  const prefix = message.slice(0, MAX_DIAGNOSTIC_MESSAGE_CHARS);
  const firstLine = prefix.split(/[\r\n\u2028\u2029]/, 1)[0];
  return firstLine
    .replace(/(["'\x60])(?:[a-z]:[\\/]|[\\/]{2}|\/)[^"'\x60\r\n]*\1/gi, "$1<path>$1")
    .replace(/(^|[\s([<{=:])(?:[a-z]:[\\/]|[\\/]{2}|\/(?=[^\s/]))(?:[^"'<>|,;:()\r\n]*?\.[A-Za-z0-9_+-]+(?=$|[\s:)\]>,;])|[^\s"'<>|,;:()[\]]+)/gi, "$1<path>")
    .replace(/\p{Cc}/gu, "")
    .trim() || undefined;
}

function wholeProgramMessage(output: Record<string, unknown> | undefined): string {
  for (const value of [output?.compiler_err, output?.error]) {
    if (typeof value !== "string") continue;
    const section = /\b(text|data) section exceeds available space in board\b/i.exec(value);
    if (section) return section[1].toLowerCase() + " section exceeds available space in board";
    const reference = /\bundefined reference to ['\x60]([A-Za-z_~](?:[A-Za-z0-9_()*&,<>~ \t]|::){0,119})['\x60]/i.exec(value);
    if (reference && reference[1].length <= 120) return "undefined reference to '" + reference[1] + "'";
  }
  return "程式無法編譯。";
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function diagnosticSeverity(value: unknown): CompileDiagnostic["severity"] | undefined {
  const severity = typeof value === "string" ? value.toLowerCase() : undefined;
  if (severity === "fatal") return "error";
  if (severity === "error" || severity === "warning" || severity === "note") return severity;
}

function diagnostic(
  entry: Record<string, unknown>, severity: CompileDiagnostic["severity"], input: RunnerInput, output: RunnerOutput,
  cachedRoot?: string,
): CompileDiagnostic | undefined {
  const locations = Array.isArray(entry.locations) ? entry.locations.map(record) : [];
  const location = record(entry.location) ?? locations.find((item) => item?.type === "primary") ?? locations[0] ?? entry;
  const rawFile = location.file ?? location.path;
  const rawPath = typeof rawFile === "string" ? rawFile : record(rawFile)?.path;
  if (typeof rawPath !== "string") return;
  const file = diagnosticPath(rawPath, input, output, cachedRoot);
  const line = positiveInteger(location.line);
  if (!file || !line) return;
  const column = positiveInteger(location.column ?? location.col) ?? 1;
  const message = firstDiagnosticLine(entry.message);
  return message ? { file, line, column, severity, message } : undefined;
}

function size(sections: unknown, ...names: string[]): [number, number] {
  const section = Array.isArray(sections) ? sections.map(record).find((value) =>
    typeof value?.name === "string" && names.includes(value.name.toLowerCase())) : undefined;
  const capacity = positiveInteger(section?.max_size);
  const used = section?.size;
  if (!capacity || typeof used !== "number" || !Number.isSafeInteger(used) || used < 0 || used > capacity) {
    throw new CompileProblem("INTERNAL_ERROR");
  }
  return [used, capacity];
}

function structuredOutput(stdout: string): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(stdout));
  } catch {
    return undefined;
  }
}

export function truncateUtf8(value: string, maxBytes: number): string {
  const bytes = Buffer.from(value, "utf8");
  return bytes.length <= maxBytes ? value :
    new TextDecoder("utf-8").decode(bytes.subarray(0, maxBytes), { stream: true });
}

function diagnosticLog(entries: CompileDiagnostic[]): string {
  return truncateUtf8(entries.map(({ file, line, column, message }) =>
    file + ":" + line + ":" + column + ": " + message).join("\n"), MAX_LOG_BYTES);
}

function collectDiagnostics(entries: unknown[], input: RunnerInput, output: RunnerOutput, cachedRoot?: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  let bytes = 2; // Array brackets, with one byte per entry reserved for its separator.
  for (const errorsFirst of [true, false]) {
    for (const value of entries) {
      const entry = record(value);
      if (!entry) continue;
      const severity = diagnosticSeverity(entry.severity);
      if (!severity || (severity === "error") !== errorsFirst) continue;
      const safe = diagnostic(entry, severity, input, output, cachedRoot);
      if (!safe) continue;
      const next = bytes + Buffer.byteLength(JSON.stringify(safe), "utf8") + 1;
      if (next > MAX_DIAGNOSTIC_BYTES) return diagnostics;
      diagnostics.push(safe);
      bytes = next;
      if (diagnostics.length === MAX_DIAGNOSTICS) return diagnostics;
    }
  }
  return diagnostics;
}

export function parseCompileOutput(input: RunnerInput, output: RunnerOutput, language: string | null = null): CompileResponse {
  const compiler = structuredOutput(output.stdout);
  const builder = record(compiler?.builder_result);
  // The CLI resolves active #includes, including ones without a sketch.yaml pin.
  if (Array.isArray(builder?.used_libraries)) {
    for (const library of builder.used_libraries) {
      const name = record(library)?.name;
      if (typeof name === "string") checkLibraryBoard(name, input.board, language);
    }
  }
  const entries = Array.isArray(builder?.diagnostics) ? builder.diagnostics : [];
  const diagnostics = collectDiagnostics(entries, input, output, cachedSketchRoot(builder?.build_path, output));

  if (output.exitCode !== 0 || output.outputLimited) {
    const errors = diagnostics.filter((item) => item.severity === "error");
    const [first, ...remaining] = errors;
    const message = output.outputLimited ? "編譯訊息過多" : wholeProgramMessage(compiler);
    const fallback: CompileDiagnostic = {
      file: input.sketch + ".ino", line: 1, column: 1, severity: "error",
      message: "整份程式的問題：" + message,
    };
    return {
      status: "error", code: "COMPILE_ERROR",
      message: output.outputLimited ? message : "草稿編譯失敗。",
      errors: [first ?? fallback, ...remaining],
      log: diagnosticLog(diagnostics),
    };
  }

  const hex = output.hex;
  const lines = hex?.trimEnd().split(/\r?\n/);
  if (!hex || Buffer.byteLength(hex) > MAX_HEX_BYTES || !lines?.length ||
      lines.at(-1)?.toUpperCase() !== ":00000001FF" ||
      !lines.every((line) => /^:(?:[0-9a-f]{2}){5,260}$/i.test(line))) {
    throw new CompileProblem("INTERNAL_ERROR");
  }

  return {
    status: "success", cached: false,
    uploader: input.board.uploader, chip: input.board.chip,
    files: [{ name: input.sketch + ".ino.hex", address: null, encoding: "utf8", data: hex }],
    size: {
      flash: size(builder?.executable_sections_size, "text", "flash"),
      ram: size(builder?.executable_sections_size, "data", "ram"),
    },
    warnings: diagnostics.filter((item) => item.severity === "warning"),
    log: diagnosticLog(diagnostics),
  };
}
