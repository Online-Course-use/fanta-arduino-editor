import { UploadError } from "../upload/errors.js";
import type { SerialPort } from "./types.js";

export class SerialReadTimeout extends Error {
  constructor() {
    super("讀取序列埠逾時。");
    this.name = "SerialReadTimeout";
  }
}

// After these errors Web Serial replaces port.readable and the port stays usable.
const RECOVERABLE_READ_ERRORS = ["FramingError", "ParityError", "BreakError", "BufferOverrunError"];

interface PendingRead {
  count: number;
  resolve: (bytes: Uint8Array) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

// Based on the camp Arduino extension's AGPL-3.0-only SerialLink.
export class SerialLink {
  private readonly stopped = new AbortController();
  private readonly buffer: number[] = [];
  private readonly pending = new Set<PendingRead>();
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private writer?: WritableStreamDefaultWriter<Uint8Array>;
  private opened = false;
  private closing?: Promise<boolean>;

  constructor(private readonly port: SerialPort) {}

  async open(baudRate: number): Promise<void> {
    const { port } = this;
    const disconnected = () => port.connected === false;
    if (disconnected()) throw new UploadError("BOARD_NOT_FOUND");
    try {
      await port.open({ baudRate, bufferSize: 4096 });
    } catch (error) {
      if (disconnected() || (error instanceof DOMException && error.name === "NotFoundError")) {
        throw new UploadError("BOARD_NOT_FOUND");
      }
      if (error instanceof DOMException && ["NetworkError", "InvalidStateError"].includes(error.name)) {
        throw new UploadError("PORT_IN_USE");
      }
      throw new UploadError("BOARD_NOT_FOUND");
    }
    this.opened = true;
    port.addEventListener("disconnect", this.onDisconnect);
    if (!port.readable || !port.writable || disconnected()) {
      throw new UploadError("UPLOAD_INTERRUPTED");
    }
    this.writer = port.writable.getWriter();
    void this.pump(port.readable);
  }

  async resetUno(): Promise<void> {
    for (const [asserted, settleMs] of [[false, 250], [true, 50]] as const) {
      await this.whileConnected(() => this.port.setSignals({
        dataTerminalReady: asserted,
        requestToSend: asserted,
      }));
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await this.whileConnected(() => new Promise<void>(resolve => {
          timer = setTimeout(resolve, settleMs);
        }));
      } finally {
        clearTimeout(timer);
      }
    }
  }

  clear(): void {
    this.buffer.length = 0;
  }

  async write(bytes: readonly number[]): Promise<void> {
    await this.whileConnected(() => this.writer!.write(Uint8Array.from(bytes)));
  }

  async read(count: number, timeoutMs: number): Promise<Uint8Array> {
    const { signal } = this.stopped;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const pending: PendingRead = {
        count, resolve, reject,
        timer: setTimeout(() => {
          this.pending.delete(pending);
          reject(new SerialReadTimeout());
          this.flushReads();
        }, timeoutMs),
      };
      this.pending.add(pending);
      this.flushReads();
    });
  }

  /** Never rejects. Resolves to false if the port could not be closed. */
  close(): Promise<boolean> {
    this.closing ??= this.release();
    return this.closing;
  }

  interrupt(): void {
    this.stop();
  }

  private readonly onDisconnect = () => {
    this.stop();
  };

  private async pump(first: ReadableStream<Uint8Array>): Promise<void> {
    try {
      let stream: ReadableStream<Uint8Array> | null = first;
      while (stream && !this.stopped.signal.aborted) stream = await this.receive(stream);
    } finally {
      this.stop();
    }
  }

  // Reads until the stream ends. Returns its replacement if the port can keep receiving.
  private async receive(stream: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array> | null> {
    const reader = this.reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done || this.stopped.signal.aborted) return null;
        for (const byte of value) this.buffer.push(byte);
        this.flushReads();
      }
    } catch (error) {
      // The stream can fail before the browser dispatches a disconnect event.
      if (!(error instanceof DOMException) || !RECOVERABLE_READ_ERRORS.includes(error.name) ||
        this.stopped.signal.aborted || this.port.connected === false) return null;
      const next = this.port.readable; // Still the locked, failed stream if there is no replacement.
      if (!next || next.locked) return null;
      reader.releaseLock();
      return next;
    }
  }

  private flushReads(): void {
    for (const pending of this.pending) {
      if (this.buffer.length < pending.count) return;
      this.pending.delete(pending);
      clearTimeout(pending.timer);
      pending.resolve(Uint8Array.from(this.buffer.splice(0, pending.count)));
    }
  }

  private stop(): void {
    const error = new UploadError("UPLOAD_INTERRUPTED");
    this.stopped.abort(error);
    this.clear();
    for (const pending of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private async whileConnected<T>(operation: () => Promise<T>): Promise<T> {
    const { signal } = this.stopped;
    signal.throwIfAborted();
    let onAbort: () => void = () => {};
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([operation(), aborted]);
    } catch {
      this.stop();
      throw signal.reason;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private async release(): Promise<boolean> {
    const interrupted = this.stopped.signal.aborted;
    this.stop();
    this.port.removeEventListener("disconnect", this.onDisconnect);
    await Promise.allSettled([this.reader?.cancel(), interrupted ? this.writer?.abort() : undefined]);
    this.reader?.releaseLock();
    this.writer?.releaseLock();
    if (!this.opened) return true;
    return this.port.close().then(() => true, () => false);
  }
}
