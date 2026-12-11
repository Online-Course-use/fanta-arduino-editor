import type { BoardConfig } from "../../boards/index.js";
import type { SerialPort } from "./types.js";

export function matchesBoard(port: SerialPort, board: BoardConfig): boolean {
  return matchesUsb(port, board.usb);
}

export function matchesUsb(port: SerialPort, ids: BoardConfig["usb"]): boolean {
  const { usbVendorId, usbProductId } = port.getInfo();
  return ids.some(([vid, pid]) =>
    Number.parseInt(vid, 16) === usbVendorId && Number.parseInt(pid, 16) === usbProductId);
}

export function isCh340(port: SerialPort): boolean {
  const { usbVendorId, usbProductId } = port.getInfo();
  return usbVendorId === 0x1a86 && usbProductId === 0x7523;
}
