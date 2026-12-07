import type { BoardConfig } from "../../boards/index.js";
import type { CompileArtifact } from "../../shared/compile-contract.js";
import { validateSketch } from "../../shared/sketch-rules.js";
import { SerialLink } from "../serial/serial-link.js";
import { usePort } from "../serial/port-access.js";
import type { PortLease } from "../serial/port-manager.js";
import type { SerialPort } from "../serial/types.js";
import { UploadError } from "./errors.js";
import { parseIntelHex } from "./intel-hex.js";
import { sync, writeAndVerify } from "./stk500v1.js";
import type { Progress } from "./stk500v1.js";

export { UploadError } from "./errors.js";
export type { Progress } from "./stk500v1.js";

export interface Uploader {
  upload(port: SerialPort | PortLease, board: BoardConfig, files: readonly CompileArtifact[], onProgress: Progress): Promise<void>;
}

function parseArtifact(files: readonly CompileArtifact[], maxBytes: number): Uint8Array {
  const suffix = ".ino.hex";
  const candidates = files.filter(({ name }) => {
    if (!name.endsWith(suffix)) return false;
    const sketch = name.slice(0, -suffix.length);
    return validateSketch(sketch, [{ path: sketch + ".ino", content: "" }]).ok;
  });
  const [artifact] = candidates;
  if (candidates.length !== 1 || (artifact.address !== null && artifact.address !== 0)) {
    throw new UploadError("INVALID_ARTIFACT");
  }

  let hex = artifact.data;
  if (artifact.encoding === "base64") {
    try {
      hex = atob(hex);
    } catch {
      throw new UploadError("BAD_HEX");
    }
  }
  return parseIntelHex(hex, maxBytes);
}

const stk500v1: Uploader = {
  async upload(target, board, files, onProgress) {
    const image = parseArtifact(files, board.uploadOptions.maxBytes);
    await usePort(target, "upload", async (port, signal) => {
      const link = new SerialLink(port);
      const interrupt = () => link.interrupt();
      signal.addEventListener("abort", interrupt, { once: true });
      try {
        await link.open(board.uploadOptions.baud);
        await link.resetUno();
        await sync(link);
        await writeAndVerify(link, image, board.uploadOptions, onProgress);
      } catch (error) {
        if (error instanceof UploadError) throw error;
        throw new UploadError("UPLOAD_INTERRUPTED");
      } finally {
        signal.removeEventListener("abort", interrupt);
        await link.close();
      }
    });
  },
};

export function getUploader(board: BoardConfig): Uploader {
  if (board.uploader === "stk500v1") return stk500v1;
  throw new UploadError("UNSUPPORTED_UPLOADER");
}
