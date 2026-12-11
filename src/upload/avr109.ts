import type { BoardConfig } from "../../boards/index.js";
import { SerialLink } from "../serial/serial-link.js";
import type { SerialPort } from "../serial/types.js";
import { UploadError } from "./errors.js";
import type { Progress } from "./stk500v1.js";

export async function programCaterina(port: SerialPort, signal: AbortSignal, board: BoardConfig,
  image: Uint8Array, progress: Progress): Promise<void> {
  const { pageSize, maxBytes, signature, baud } = board.uploadOptions;
  const pages = Math.ceil(image.length / pageSize);
  if (pages * pageSize > maxBytes) throw new UploadError("TOO_LARGE");
  const flashBlock = [pageSize >> 8, pageSize & 0xff, 0x46];
  const padded = new Uint8Array(pages * pageSize).fill(0xff);
  padded.set(image);
  const link = new SerialLink(port);
  const interrupt = () => link.interrupt();
  async function command(bytes: number[], count: number, timeout = 1500) {
    const timer = setTimeout(interrupt, timeout);
    try {
      await link.write(bytes);
      return await link.read(count, timeout);
    } finally { clearTimeout(timer); }
  }
  async function acknowledge(bytes: number[], timeout?: number) {
    if ((await command(bytes, 1, timeout))[0] !== 0x0d) throw new UploadError("UPLOAD_INTERRUPTED");
  }
  function address(byteOffset: number) {
    const word = byteOffset / 2;
    return acknowledge([0x41, word >> 8, word & 0xff]);
  }
  signal.throwIfAborted();
  signal.addEventListener("abort", interrupt, { once: true });
  try {
    await link.open(baud);
    if (new TextDecoder().decode(await command([0x53], 7)) !== "CATERIN") throw new UploadError("BOARD_NOT_FOUND");
    const chip = await command([0x73], 3);
    const actual = Array.from(chip.reverse(), byte => byte.toString(16).padStart(2, "0")).join("");
    if (actual !== signature.toLowerCase()) throw new UploadError("CHIP_MISMATCH");
    await acknowledge([0x65], 5000); // Chip erase. Only after both identity checks.
    for (let i = 0; i < pages; i++) {
      const start = i * pageSize;
      await address(start);
      await acknowledge([0x42, ...flashBlock, ...padded.subarray(start, start + pageSize)]);
      progress(i + 1, pages, "write");
    }
    for (let i = 0; i < pages; i++) {
      const start = i * pageSize;
      await address(start);
      const bytes = await command([0x67, ...flashBlock], pageSize);
      if (bytes.some((byte, offset) => byte !== padded[start + offset])) throw new UploadError("VERIFY_FAILED");
      progress(i + 1, pages, "verify");
    }
    await acknowledge([0x45]);
  } catch (error) {
    if (error instanceof UploadError) throw error;
    throw new UploadError("UPLOAD_INTERRUPTED");
  } finally {
    signal.removeEventListener("abort", interrupt);
    await link.close();
  }
}
