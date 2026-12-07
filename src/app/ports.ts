import type { BoardConfig } from "../../boards/index.js";
import { t } from "../i18n/index.js";
import type { PortManager } from "../serial/port-manager.js";
import type { SerialPort } from "../serial/types.js";

export function createBoardSelection(ports: PortManager, board: BoardConfig,
  confirm: (signal: AbortSignal) => Promise<string | null>,
  display: (name: string, port: string | null) => void) {
  function refresh() {
    const port = ports.current();
    if (!port) { display(board.name, null); return; }
    const { usbVendorId, usbProductId } = port.getInfo();
    const usb = [usbVendorId, usbProductId].map(id => id?.toString(16).toUpperCase().padStart(4, "0"));
    const guess = ports.identify(port);
    const name = guess.certain ? board.name : [guess.boardId ? board.name : "", t("serial.unconfirmed")].filter(Boolean).join(" · ");
    display(name, usb.every(Boolean) ? "USB " + usb.join(":") : t("serial.unknownPort"));
  }
  async function ensure(signal: AbortSignal, choose = false): Promise<SerialPort | null> {
    if (signal.aborted) return null;
    if (!ports.supported()) throw new Error(t("serial.unsupported"));
    const current = ports.current();
    const port = choose || !current ? await ports.choose() : current;
    if (signal.aborted || ports.current() !== port) return null;
    if (!ports.identify(port).certain) {
      const id = await confirm(signal);
      if (signal.aborted || !id || ports.current() !== port) return null;
      ports.rememberBoard(port, id);
    }
    refresh();
    return port;
  }
  const off = ports.subscribe(refresh);
  refresh();
  return { ensure, refresh, dispose: off };
}
