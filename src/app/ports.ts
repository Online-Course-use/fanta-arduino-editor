import type { BoardConfig } from "../../boards/index.js";
import { t } from "../i18n/index.js";
import { uploadMessages } from "../upload/messages.js";
import { matchesBoard } from "../serial/boards.js";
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
  // Chosen with no port connected; it goes to the next identified port and is then spent.
  let pending: BoardConfig | null = null;
  const settled = new WeakSet<SerialPort>();
  const isOfficial = (port: SerialPort) => boards.some(board => matchesBoard(port, board));
  // Boards sharing a chip and uploader also share USB adapters, so a remembered adapter cannot tell them apart.
  const interchangeable = (a: BoardConfig, b: BoardConfig) => a.chip === b.chip && a.uploader === b.uploader;
  function remember(port: SerialPort, id: string) {
    settled.add(port);
    ports.rememberBoard(port, id);
  }
  function selectIdentified(port: SerialPort, id: string | null) {
    let board = boards.find(item => item.id === id);
    if (!board) return;
    const choice = pending;
    pending = null;
    if (!isOfficial(port)) {
      if (choice && interchangeable(choice, board)) {
        board = choice;
        remember(port, board.id);
      } else if (!settled.has(port)) {
        // Saved memory is shared by identical adapters. Give this port its own copy before another one changes it.
        remember(port, board.id);
      }
    }
    if (board.id === options.current().id) return;
    options.select(board.id);
    options.announce?.(uploadMessages.boardSwitched(board.name));
  }
  function choose(id: string) {
    const board = boards.find(item => item.id === id);
    if (!board) return;
    const port = ports.current();
    pending = port ? null : board;
    if (port && !isOfficial(port)) {
      const guess = ports.identify(port);
      const known = guess.certain && boards.find(item => item.id === guess.boardId);
      if (known && interchangeable(known, board)) remember(port, id);
    }
    if (options.current().id !== id) options.select(id);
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
    if (guess.certain) selectIdentified(port, guess.boardId);
    else {
      const id = await options.confirm(signal, boards);
      if (signal.aborted || !boards.some(board => board.id === id) || !id || ports.current() !== port) return null;
      pending = null;
      remember(port, id);
      if (options.current().id !== id) options.select(id);
    }
    refresh();
    return port;
  }
  const off = ports.subscribe(event => {
    if (event.type === "chosen" && event.port) {
      const guess = ports.identify(event.port);
      if (guess.certain) selectIdentified(event.port, guess.boardId);
    }
    refresh();
  });
  refresh();
  return { ensure, choose, refresh, dispose: off };
}
