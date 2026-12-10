import init, { format } from "@wasm-fmt/clang-format/vite";
import style from "./arduino.clang-format?raw";

export interface FormatRequest { id: number; path: string; source: string }
export interface FormatReply { id: number; text?: string }

let ready: ReturnType<typeof init> | undefined;
self.onmessage = async ({ data }: MessageEvent<FormatRequest>) => {
  const { id, path, source } = data;
  try {
    await (ready ??= init());
    const text = format(source, path.replace(/\.ino$/, ".cpp"), style);
    self.postMessage({ id, text } satisfies FormatReply);
  } catch {
    ready = undefined;
    self.postMessage({ id } satisfies FormatReply);
  }
};
