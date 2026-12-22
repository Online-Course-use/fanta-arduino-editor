import type { CompileErrorCode } from "./compile-contract.js";

export const MAX_SKETCH_BYTES = 1024 * 1024;
export const MAX_SKETCH_FILES = 20;
export const MAX_FILENAME_BYTES = 128;

export const sketchNamePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const invalidFileCharacters = /[<>:"/\\|?*\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const invalidFileStart = /^[\s-]/u;
const windowsDeviceName = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)$/i;
const allowedExtensions = new Set([".ino", ".h", ".hpp", ".c", ".cpp", ".txt"]);

// Node.js 24 and browsers provide this global. Only declare the API used here.
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
const utf8 = new TextEncoder();

export type SketchValidationResult =
  | { ok: true }
  | { ok: false; code: Extract<CompileErrorCode, "INVALID_SKETCH" | "TOO_LARGE">; message: string };

function isAllowedPath(path: string): boolean {
  if (path.includes("..") || invalidFileCharacters.test(path) || invalidFileStart.test(path)) {
    return false;
  }

  const extensionStart = path.lastIndexOf(".");
  const firstDot = path.indexOf(".");
  if (extensionStart <= 0 || windowsDeviceName.test(path.slice(0, firstDot).trimEnd())) {
    return false;
  }

  return path === "sketch.yaml" || allowedExtensions.has(path.slice(extensionStart));
}

export function validateSketch(sketch: unknown, files: unknown): SketchValidationResult {
  if (typeof sketch !== "string" || !sketchNamePattern.test(sketch) || !isAllowedPath(sketch + ".ino")) {
    return { ok: false, code: "INVALID_SKETCH", message: "草稿名稱無效。" };
  }

  if (!Array.isArray(files)) {
    return { ok: false, code: "INVALID_SKETCH", message: "草稿檔案清單無效。" };
  }

  if (files.length > MAX_SKETCH_FILES) {
    return { ok: false, code: "TOO_LARGE", message: "草稿最多可包含 20 個檔案。" };
  }

  const mainFile = sketch + ".ino";
  const sketchFiles: readonly unknown[] = files;
  const names = new Set<string>();
  let hasMainFile = false;
  let bytes = 0;

  for (const file of sketchFiles) {
    if (
      typeof file !== "object" || file === null ||
      !("path" in file) || typeof file.path !== "string" ||
      !("content" in file) || typeof file.content !== "string" ||
      file.path.length > MAX_FILENAME_BYTES || !isAllowedPath(file.path)
    ) {
      return { ok: false, code: "INVALID_SKETCH", message: "草稿包含無效的檔案。" };
    }

    const filenameBytes = utf8.encode(file.path).byteLength;
    if (filenameBytes > MAX_FILENAME_BYTES) {
      return { ok: false, code: "INVALID_SKETCH", message: "草稿檔名不得超過 128 個 UTF-8 位元組。" };
    }

    const name = file.path.normalize("NFC").toLowerCase();
    if (names.has(name)) {
      return { ok: false, code: "INVALID_SKETCH", message: "草稿包含重複的檔名。" };
    }
    names.add(name);
    hasMainFile ||= file.path === mainFile;
    bytes += filenameBytes;

    // 每個 UTF-16 code unit 至少佔一個 UTF-8 位元組，先排除明顯超限的內容。
    if (file.content.length > MAX_SKETCH_BYTES - bytes) {
      return { ok: false, code: "TOO_LARGE", message: "草稿檔案總大小不得超過 1 MB。" };
    }
    bytes += utf8.encode(file.content).byteLength;
    if (bytes > MAX_SKETCH_BYTES) {
      return { ok: false, code: "TOO_LARGE", message: "草稿檔案總大小不得超過 1 MB。" };
    }
  }

  if (!hasMainFile) {
    return { ok: false, code: "INVALID_SKETCH", message: "缺少與草稿同名的 .ino 主檔。" };
  }

  return { ok: true };
}
