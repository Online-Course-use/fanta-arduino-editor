import { expect, it, vi } from "vitest";
import { createBoardSelection } from "../../src/app/ports.js";
import { getBoard, listBoards } from "../../boards/index.js";
import type { PortManager } from "../../src/serial/port-manager.js";
import type { SerialPort } from "../../src/serial/types.js";
import { createPortManager } from "../../src/serial/port-manager.js";
import { TestPort } from "../serial/test-port.js";
import { TestSerial } from "../serial/test-serial.js";

it("switches to a known program port on connect and ignores bootloader IDs for board selection", async () => {
  const uno = getBoard("uno-r3")!;
  const leonardo = getBoard("leonardo")!;
  const boot = new TestPort(0x2341, 0x0036);
  const app = new TestPort(0x2341, 0x8036);
  const serial = new TestSerial([boot]);
  const ports = createPortManager(serial, listBoards());
  ports.rememberBoard(boot, "leonardo");
  expect(ports.identify(boot)).toEqual({ boardId: null, certain: false });
  expect(await ports.restore()).toBeNull();
  let current = uno;
  const select = vi.fn((id: string) => { current = getBoard(id)!; });
  const display = vi.fn(), confirm = vi.fn(), announce = vi.fn();
  const selection = createBoardSelection(ports, { boards: listBoards(), current: () => current, select, confirm, display, announce });
  serial.connection("connect", boot);
  expect(ports.current()).toBeNull();
  expect(announce).not.toHaveBeenCalled();
  serial.ports = [app];
  serial.connection("connect", app);
  expect(ports.current()).toBe(app);
  expect(select).toHaveBeenCalledExactlyOnceWith("leonardo");
  expect(display).toHaveBeenLastCalledWith(leonardo.name, "USB 2341:8036");
  await selection.ensure(new AbortController().signal);
  expect(confirm).not.toHaveBeenCalled();
  expect(announce.mock.calls).toEqual([["已依連接的板子切換為 " + leonardo.name]]);
  current = uno; // The user chose another board from the menu with this port still attached.
  await selection.ensure(new AbortController().signal);
  expect(current).toBe(leonardo);
  expect(announce).toHaveBeenCalledTimes(2);
  selection.refresh();
  await selection.ensure(new AbortController().signal);
  expect(announce).toHaveBeenCalledTimes(2);
  selection.dispose();
});

it("asks for an uncertain CH340 once, displays its USB IDs and observes unplug", async () => {
  const port = Object.assign(new EventTarget(), { getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }) }) as SerialPort;
  let current: SerialPort | null = null;
  let certain = false;
  let emit!: () => void;
  const ports = { supported: () => true, current: () => current, choose: vi.fn(async () => { current = port; return port; }),
    identify: () => ({ boardId: "uno-r3", certain }), rememberBoard: vi.fn(() => { certain = true; }),
    subscribe(fn) { emit = () => fn({ type: "disconnected", port }); return () => {}; },
    restore: vi.fn(), acquire: vi.fn(), releaseAll: vi.fn(), withBootloader: vi.fn(),
  } satisfies PortManager;
  const confirm = vi.fn(async () => "uno-r3");
  const display = vi.fn();
  const board = getBoard("uno-r3")!;
  let active = getBoard("leonardo")!;
  const announce = vi.fn();
  const select = vi.fn((id: string) => { active = getBoard(id)!; });
  const selection = createBoardSelection(ports, { boards: listBoards(), current: () => active, select, confirm, display, announce });
  const pending = selection.ensure(new AbortController().signal);
  expect(ports.choose).toHaveBeenCalledOnce();
  expect(await pending).toBe(port);
  expect(ports.rememberBoard).toHaveBeenCalledWith(port, board.id);
  await selection.ensure(new AbortController().signal);
  expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), listBoards());
  expect(select).toHaveBeenCalledExactlyOnceWith(board.id);
  expect(announce).not.toHaveBeenCalled();
  expect(display).toHaveBeenLastCalledWith(board.name, "USB 1A86:7523");
  current = null;
  emit();
  expect(display).toHaveBeenLastCalledWith(board.name, null);
});
