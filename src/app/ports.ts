import type { BoardConfig } from "../../boards/index.js";
import { t } from "../i18n/index.js";
import { uploadMessages } from "../upload/messages.js";
import type { PortManager } from "../serial/port-manager.js";
import type { SerialPort } from "../serial/types.js";

interface SelectionOptions {
  boards: readonly BoardConfig[];
  current(): BoardConfig;
  select(boardId: string): void;
  confirm(signal: AbortSignal, boards: readonly BoardConfig[]): Promise<string | null>;
  display(name: string, port: string | null): void;
  announce?(message: string): void;
}

export function createBoardSelection(ports: PortManager, options: SelectionOptions) {
  const { display, boards } = options;
  function selectIdentified(id: string | null) {
    if (!id || id === options.current().id) return;
    const board = boards.find(item => item.id === id);
    if (!board) return;
    options.select(id);
    options.announce?.(uploadMessages.boardSwitched(board.name));
  }
  function refresh() {
    const board = options.current();
    const port = ports.current();
    if (!port) { display(board.name, null); return; }
    const { usbVendorId, usbProductId } = port.getInfo();
    const usb = [usbVendorId, usbProductId].map(id => id?.toString(16).toUpperCase().padStart(4, "0"));
    const guess = ports.identify(port);
    const name = guess.certain ? board.name : board.name + " · " + t("serial.unconfirmed");
    display(name, usb.every(Boolean) ? "USB " + usb.join(":") : t("serial.unknownPort"));
  }
  async function ensure(signal: AbortSignal, choose = false): Promise<SerialPort | null> {
    if (signal.aborted) return null;
    if (!ports.supported()) throw new Error(t("serial.unsupported"));
    const current = ports.current();
    const port = choose || !current ? await ports.choose() : current;
    if (signal.aborted || ports.current() !== port) return null;
    const guess = ports.identify(port);
    if (guess.certain) selectIdentified(guess.boardId);
    else {
      const id = await options.confirm(signal, boards);
      if (signal.aborted || !boards.some(board => board.id === id) || !id || ports.current() !== port) return null;
      ports.rememberBoard(port, id);
      if (options.current().id !== id) options.select(id);
    }
    refresh();
    return port;
  }
  const off = ports.subscribe(event => {
    if (event.type === "chosen" && event.port) {
      const guess = ports.identify(event.port);
      if (guess.certain) selectIdentified(guess.boardId);
    }
    refresh();
  });
  refresh();
  return { ensure, refresh, dispose: off };
}
