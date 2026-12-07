import { expect, it, vi } from "vitest";
import { createBoardSelection } from "../../src/app/ports.js";
import { getBoard } from "../../boards/index.js";
import type { PortManager } from "../../src/serial/port-manager.js";
import type { SerialPort } from "../../src/serial/types.js";

it("asks for an uncertain CH340 once, displays its USB IDs and observes unplug", async () => {
  const port = Object.assign(new EventTarget(), { getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }) }) as SerialPort;
  let current: SerialPort | null = null;
  let certain = false;
  let emit!: () => void;
  const ports = { supported: () => true, current: () => current, choose: vi.fn(async () => { current = port; return port; }),
    identify: () => ({ boardId: "uno-r3", certain }), rememberBoard: vi.fn(() => { certain = true; }),
    subscribe(fn) { emit = () => fn({ type: "disconnected", port }); return () => {}; },
    restore: vi.fn(), acquire: vi.fn(), releaseAll: vi.fn(),
  } satisfies PortManager;
  const confirm = vi.fn(async () => "uno-r3");
  const display = vi.fn();
  const board = getBoard("uno-r3")!;
  const selection = createBoardSelection(ports, board, confirm, display);
  const pending = selection.ensure(new AbortController().signal);
  expect(ports.choose).toHaveBeenCalledOnce();
  expect(await pending).toBe(port);
  expect(ports.rememberBoard).toHaveBeenCalledWith(port, board.id);
  await selection.ensure(new AbortController().signal);
  expect(confirm).toHaveBeenCalledOnce();
  expect(display).toHaveBeenLastCalledWith(board.name, "USB 1A86:7523");
  current = null;
  emit();
  expect(display).toHaveBeenLastCalledWith(board.name, null);
});
