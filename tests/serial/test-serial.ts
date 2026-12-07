import { vi } from "vitest";
import type { Serial, SerialPort } from "../../src/serial/types.js";

export class TestSerial extends EventTarget implements Serial {
  constructor(public ports: SerialPort[]) { super(); }
  getPorts = vi.fn(async () => this.ports);
  requestPort = vi.fn(async () => this.ports[0]);
  connection(type: "connect" | "disconnect", port: SerialPort) {
    this.dispatchEvent(Object.assign(new Event(type), { port }));
  }
}
