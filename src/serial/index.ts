import type { BoardConfig } from "../../boards/index.js";
import type { Serial, SerialPort } from "./types.js";

export type { Serial, SerialPort } from "./types.js";
export { SerialLink, SerialReadTimeout } from "./serial-link.js";

export function getWebSerial(): Serial | undefined {
  return typeof navigator === "undefined"
    ? undefined
    : (navigator as Navigator & { serial?: Serial }).serial;
}

function usbPair(port: SerialPort): [number | undefined, number | undefined] {
  const { usbVendorId, usbProductId } = port.getInfo();
  return [usbVendorId, usbProductId];
}

export function matchesBoard(port: SerialPort, board: BoardConfig): boolean {
  const [vendor, product] = usbPair(port);
  return board.usb.some(([vid, pid]) =>
    Number.parseInt(vid, 16) === vendor && Number.parseInt(pid, 16) === product);
}

export function isCh340(port: SerialPort): boolean {
  const [vendor, product] = usbPair(port);
  return vendor === 0x1a86 && product === 0x7523;
}

export class BoardPorts {
  private readonly selectedBoards = new WeakMap<SerialPort, string>();

  constructor(private readonly serial: Serial) {}

  matches(port: SerialPort, board: BoardConfig): boolean {
    return matchesBoard(port, board) || this.selectedBoards.get(port) === board.id;
  }

  remember(port: SerialPort, board: BoardConfig): void {
    this.selectedBoards.set(port, board.id);
  }

  async authorized(board: BoardConfig): Promise<SerialPort[]> {
    const ports = await this.serial.getPorts();
    return ports.filter(port => port.connected !== false && this.matches(port, board));
  }
}
