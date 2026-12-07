import type { BoardConfig } from "../../boards/index.js";
import { matchesBoard } from "./boards.js";
import type { Serial, SerialPort } from "./types.js";

export type { Serial, SerialPort } from "./types.js";
export { SerialLink, SerialReadTimeout } from "./serial-link.js";
export { matchesBoard, isCh340 } from "./boards.js";
export { createPortManager, SerialError, type PortManager, type PortLease, type PortEvent, type BoardGuess } from "./port-manager.js";
export { createMonitor, BAUD_RATES, type MonitorSession, type LineEnding } from "./monitor.js";

export function getWebSerial(): Serial | undefined {
  return typeof navigator === "undefined"
    ? undefined
    : (navigator as Navigator & { serial?: Serial }).serial;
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
