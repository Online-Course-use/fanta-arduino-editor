import type { BoardConfig } from "../../boards/index.js";
import { SerialReadTimeout } from "../serial/serial-link.js";
import { UploadError } from "./errors.js";

export const CMD = {
  GET_SYNC: 0x30,
  ENTER_PROGMODE: 0x50,
  LEAVE_PROGMODE: 0x51,
  LOAD_ADDRESS: 0x55,
  PROG_PAGE: 0x64,
  READ_PAGE: 0x74,
  READ_SIGN: 0x75,
  CRC_EOP: 0x20,
} as const;

const INSYNC = 0x14;
const OK = 0x10;
const FLASH = 0x46;

export interface Transport {
  clear(): void;
  write(bytes: readonly number[]): Promise<void>;
  read(count: number, timeoutMs: number): Promise<Uint8Array>;
}

export type Progress = (done: number, total: number, phase: "write" | "verify") => void;

// Based on the camp Arduino extension's AGPL-3.0-only STK500v1 implementation.
async function command(
  transport: Transport,
  bytes: readonly number[],
  dataLength = 0,
  timeoutMs = 1000,
): Promise<Uint8Array> {
  transport.clear();
  await transport.write([...bytes, CMD.CRC_EOP]);
  const response = await transport.read(dataLength + 2, timeoutMs);
  if (
    response.length !== dataLength + 2 ||
    response[0] !== INSYNC || response[dataLength + 1] !== OK
  ) {
    throw new UploadError("UPLOAD_INTERRUPTED");
  }
  return response.slice(1, -1);
}

export async function sync(
  transport: Transport,
  { attempts = 12, waitMs = 250 } = {},
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    transport.clear();
    await transport.write([CMD.GET_SYNC, CMD.CRC_EOP]);
    try {
      const response = await transport.read(2, waitMs);
      if (response[0] === INSYNC && response[1] === OK) return;
    } catch (error) {
      if (!(error instanceof SerialReadTimeout)) throw error;
    }
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new UploadError("BOARD_NOT_FOUND");
}

export async function writeAndVerify(
  transport: Transport,
  image: Uint8Array,
  { pageSize, maxBytes, signature }: BoardConfig["uploadOptions"],
  onProgress?: Progress,
): Promise<void> {
  const pages = Math.ceil(image.length / pageSize);
  if (pages * pageSize > maxBytes) throw new UploadError("TOO_LARGE");

  const pageAt = (index: number) => {
    const start = index * pageSize;
    const page = new Uint8Array(pageSize).fill(0xff);
    page.set(image.subarray(start, start + pageSize));
    return page;
  };
  const loadAddress = (index: number) => {
    const wordAddress = index * pageSize / 2;
    return command(transport, [CMD.LOAD_ADDRESS, wordAddress & 0xff, (wordAddress >> 8) & 0xff]);
  };
  const pageCommand = [(pageSize >> 8) & 0xff, pageSize & 0xff, FLASH];

  await command(transport, [CMD.ENTER_PROGMODE]);
  let verified = false;
  try {
    const chip = await command(transport, [CMD.READ_SIGN], 3);
    const actual = Array.from(chip, byte => byte.toString(16).padStart(2, "0")).join("");
    if (actual !== signature.toLowerCase()) throw new UploadError("CHIP_MISMATCH");

    for (let index = 0; index < pages; index++) {
      await loadAddress(index);
      await command(transport, [CMD.PROG_PAGE, ...pageCommand, ...pageAt(index)], 0, 2000);
      onProgress?.(index + 1, pages, "write");
    }
    for (let index = 0; index < pages; index++) {
      await loadAddress(index);
      const actualPage = await command(transport, [CMD.READ_PAGE, ...pageCommand], pageSize, 2000);
      const expectedPage = pageAt(index);
      if (actualPage.some((byte, offset) => byte !== expectedPage[offset])) {
        throw new UploadError("VERIFY_FAILED", `讀回比對失敗（第 ${index + 1} 頁），請再按上傳。`);
      }
      onProgress?.(index + 1, pages, "verify");
    }
    verified = true;
  } finally {
    try {
      await command(transport, [CMD.LEAVE_PROGMODE]);
    } catch (error) {
      // Keep the original chip, write or read-back error if the board has stopped responding.
      if (verified) throw error;
    }
  }
}
