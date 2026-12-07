import { Inflate, zipSync } from "fflate";
import { MAX_SKETCH_BYTES, MAX_SKETCH_FILES, MAX_FILENAME_BYTES } from "../../shared/sketch-rules.js";
import { checkSketch, SketchError } from "./model.js";
import type { Sketch } from "./types.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const MAX_ARCHIVE_BYTES = 4 * 1024 * 1024;
const sketchTabComment = "fanta-arduino-editor:sketch-tab";

export function inoToSketch(fileName: string, text: string): Sketch {
  const name = fileName.slice(0, -4);
  if (!fileName.endsWith(".ino") || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(name)) {
    throw new SketchError("INVALID_NAME", "請將 .ino 主檔改為合法草稿名稱後再開啟。");
  }
  try {
    return checkSketch({ name, files: [{ path: fileName, content: text }] });
  } catch (error) {
    if (error instanceof SketchError && error.code === "INVALID_SKETCH") {
      throw new SketchError("INVALID_NAME", "請將 .ino 主檔改為合法草稿名稱後再開啟。");
    }
    throw error;
  }
}

export function sketchToZip(s: Sketch): Uint8Array {
  checkSketch(s);
  return zipSync(Object.fromEntries(s.files.map(({ path, content }) => [
    s.name + "/" + path, path.startsWith("._")
      ? [encoder.encode(content), { comment: sketchTabComment }]
      : encoder.encode(content),
  ])));
}

function invalid(): never {
  throw new SketchError("INVALID_ZIP", "無法開啟此草稿壓縮檔，請檢查檔案與目錄結構。");
}
function tooLarge(): never {
  throw new SketchError("TOO_LARGE", "草稿最多 20 個檔案，解壓後含檔名最多 1 MB。");
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let crc = -1;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ -1) >>> 0;
}

interface Entry {
  path: string;
  compressed: Uint8Array;
  method: number;
  size: number;
  crc: number;
}

// Read the central directory first. fflate's unzip filter does not expose the
// entry type, encryption flags or CRC. Validate these before accepting files.
function directory(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  let end = bytes.length - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < min || u32(end + 4) !== 0 || u16(end + 8) !== u16(end + 10)) invalid();
  const count = u16(end + 10);
  const start = u32(end + 16);
  if (start + u32(end + 12) !== end) invalid();
  let at = start;
  const records: { full: string; path: string; tab: boolean; mode: number; entry: Entry }[] = [];
  const names = new Set<string>();
  for (let index = 0; index < count; index++) {
    if (at + 46 > end || u32(at) !== 0x02014b50) invalid();
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const crc = u32(at + 16);
    const packed = u32(at + 20);
    const size = u32(at + 24);
    const nameBytes = u16(at + 28);
    const mode = (u32(at + 38) >>> 28) & 15;
    const local = u32(at + 42);
    const commentAt = at + 46 + nameBytes + u16(at + 30);
    const after = commentAt + u16(at + 32);
    if (after > end || u16(at + 34) || (flags & ~0x080e) || ![0, 8].includes(method) ||
        ![0, 4, 8].includes(mode)) invalid();
    const full = decoder.decode(bytes.subarray(at + 46, at + 46 + nameBytes));
    if (local + 30 > start || u32(local) !== 0x04034b50 || u16(local + 6) !== flags ||
        u16(local + 8) !== method || u16(local + 26) !== nameBytes) invalid();
    const dataAt = local + 30 + nameBytes + u16(local + 28);
    if (dataAt + packed > start ||
        decoder.decode(bytes.subarray(local + 30, local + 30 + nameBytes)) !== full) invalid();
    at = after;
    const parts = full.split("/");
    if (full.startsWith("/") || /[:\\]/.test(full) || parts.includes("..") || parts.includes(".")) invalid();
    const path = parts[parts.length - 1];
    if (full.startsWith("__MACOSX/") || path === ".DS_Store") continue;
    if (nameBytes > MAX_FILENAME_BYTES + 64 + 2 || parts.length > 2) invalid();
    const tab = path.startsWith("._") && after - commentAt === sketchTabComment.length &&
      bytes.subarray(commentAt, after).every((byte, i) => byte === sketchTabComment.charCodeAt(i));
    names.add(full);
    records.push({ full, path, mode, tab, entry: { path, size, method, crc, compressed: bytes.subarray(dataAt, dataAt + packed) } });
  }
  if (at !== end) invalid();
  let total = 0;
  let folder: string | undefined;
  let explicitFolder = false;
  const entries: Entry[] = [];
  for (const { full, path, mode, tab, entry } of records) {
    const prefix = full.slice(0, full.length - path.length);
    if (!tab && path.startsWith("._") && names.has(prefix + path.slice(2))) continue;
    const parent = prefix.slice(0, -1);
    if (folder !== undefined && parent !== folder) invalid();
    folder = parent;

    if (path === "") {
      if (!folder || explicitFolder || entry.size || mode === 8) invalid();
      explicitFolder = true;
    } else {
      if (mode === 4 || (entry.method === 0 && entry.size !== entry.compressed.length)) invalid();
      total += encoder.encode(path).length + entry.size;
      if (entries.length >= MAX_SKETCH_FILES || total > MAX_SKETCH_BYTES) tooLarge();
      entries.push(entry);
    }
  }
  if (!entries.length) invalid();
  return { folder, entries };
}

function unpack(entry: Entry): string {
  let output = entry.compressed;
  if (entry.method === 8) {
    output = new Uint8Array(entry.size);
    let offset = 0;
    // Bound each inflate step even when the advertised length is incorrect.
    const inflate = new Inflate(chunk => {
      if (offset + chunk.length > entry.size) invalid();
      output.set(chunk, offset);
      offset += chunk.length;
    });
    if (!entry.compressed.length) invalid();
    for (let i = 0; i < entry.compressed.length; i += 1024) {
      const end = Math.min(i + 1024, entry.compressed.length);
      inflate.push(entry.compressed.subarray(i, end), end === entry.compressed.length);
    }
    if (offset !== entry.size) invalid();
  }
  if (crc32(output) !== entry.crc) invalid();
  return decoder.decode(output);
}

export function zipToSketch(bytes: Uint8Array): Sketch {
  if (bytes.byteLength > MAX_ARCHIVE_BYTES) throw new SketchError("TOO_LARGE", "草稿壓縮檔最多 4 MB。");
  try {
    const { folder, entries } = directory(bytes);
    const mainFiles = entries.filter(entry => entry.path.endsWith(".ino"));
    if (!folder && mainFiles.length > 1) {
      throw new SketchError("AMBIGUOUS_MAIN", "請把檔案放入與主檔同名的資料夾，再壓縮開啟。");
    }
    const name = folder || mainFiles[0]?.path.slice(0, -4) || "";
    checkSketch({ name, files: entries.map(({ path }) => ({ path, content: "" })) });
    return checkSketch({ name, files: entries.map(entry => ({ path: entry.path, content: unpack(entry) })) });
  } catch (error) {
    if (error instanceof SketchError) throw error;
    return invalid();
  }
}
