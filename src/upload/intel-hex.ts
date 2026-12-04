import { UploadError } from "./errors.js";

// Based on the camp Arduino extension's AGPL-3.0-only Intel HEX parser.
export function parseIntelHex(text: string, maxBytes: number): Uint8Array {
  const chunks: { start: number; bytes: number[] }[] = [];
  let base = 0;
  let size = 0;
  let sawEof = false;

  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const invalid = (reason: string) =>
      new UploadError("BAD_HEX", `上傳產物第 ${index + 1} 行${reason}。`);

    if (sawEof) throw invalid("出現在結尾記錄後");
    if (!/^:(?:[0-9a-f]{2}){5,260}$/i.test(line)) throw invalid("格式不正確");

    const bytes = line.slice(1).match(/../g)!.map(byte => Number.parseInt(byte, 16));
    const [length, high, low, type] = bytes;
    if (bytes.length !== length + 5) throw invalid("長度不符");
    if ((bytes.reduce((sum, byte) => sum + byte, 0) & 0xff) !== 0) {
      throw invalid("檢查碼錯誤");
    }

    const address = (high << 8) | low;
    const data = bytes.slice(4, -1);
    switch (type) {
      case 0x00: {
        if (length === 0) break;
        const start = base + address;
        size = Math.max(size, start + length);
        if (size > maxBytes) {
          throw new UploadError("TOO_LARGE", `上傳產物超過所選板子的 ${maxBytes} 位元組上限。`);
        }
        chunks.push({ start, bytes: data });
        break;
      }
      case 0x01:
        if (address !== 0 || length !== 0) throw invalid("的結尾記錄不正確");
        sawEof = true;
        break;
      case 0x04:
        if (address !== 0 || length !== 2) throw invalid("的延伸線性位址不正確");
        base = ((data[0] << 8) | data[1]) * 0x10000;
        break;
      default:
        throw invalid("含有不支援的記錄類型");
    }
  }

  if (!sawEof) throw new UploadError("BAD_HEX", "上傳產物缺少 Intel HEX 結尾記錄。");
  if (size === 0) throw new UploadError("BAD_HEX", "上傳產物沒有程式資料。");

  const image = new Uint8Array(size).fill(0xff);
  for (const { start, bytes } of chunks) image.set(bytes, start);
  return image;
}
