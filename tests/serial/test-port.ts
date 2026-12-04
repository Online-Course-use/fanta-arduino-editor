import type { SerialPort } from "../../src/serial/types.js";

export class TestPort extends EventTarget implements SerialPort {
  connected = true;
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  openCount = 0;
  closeCount = 0;
  signals: { dataTerminalReady: boolean; requestToSend: boolean }[] = [];

  constructor(
    private readonly usbVendorId = 0x2341,
    private readonly usbProductId = 0x0043,
    private readonly onWrite: (bytes: Uint8Array) => void | Promise<void> = () => {},
  ) { super(); }

  getInfo() {
    return { usbVendorId: this.usbVendorId, usbProductId: this.usbProductId };
  }

  async open() {
    if (this.readable) throw new DOMException("Busy", "InvalidStateError");
    this.openCount++;
    this.readable = new ReadableStream({ start: controller => { this.controller = controller; } });
    this.writable = new WritableStream({ write: this.onWrite });
  }

  async setSignals(signals: { dataTerminalReady: boolean; requestToSend: boolean }) {
    this.signals.push(signals);
  }

  async close() {
    this.closeCount++;
    if (this.readable?.locked || this.writable?.locked) throw new Error("Serial streams are still locked");
    this.readable = null;
    this.writable = null;
  }

  receive(...bytes: number[]) {
    this.controller?.enqueue(Uint8Array.from(bytes));
  }

  disconnect() {
    this.connected = false;
    this.dispatchEvent(new Event("disconnect"));
  }
}
