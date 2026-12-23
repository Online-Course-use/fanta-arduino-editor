import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBuildActions } from "../../src/app/build.js";
import { createBoardSelection } from "../../src/app/ports.js";
import { createSketchStore } from "../../src/sketch/model.js";
import { getUploader } from "../../src/upload/index.js";
import { CMD } from "../../src/upload/stk500v1.js";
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

describe("a USB adapter shared by Uno and Nano", () => {
  const uno = getBoard("uno-r3")!;
  const leonardo = getBoard("leonardo")!;
  const nano = { ...getBoard("nano")!, verified: true };
  const withNano = [uno, leonardo, nano];
  const key = "fanta.serial.board.1a86:7523";
  const { signal } = new AbortController();
  let saved: Map<string, string>;
  beforeEach(() => {
    saved = new Map([[key, "uno-r3"]]);
    vi.stubGlobal("localStorage", { getItem: (name: string) => saved.get(name) ?? null,
      setItem: (name: string, value: string) => { saved.set(name, value); } });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  function setup(boards = withNano, port = new TestPort(0x1a86, 0x7523), initial = uno) {
    const serial = new TestSerial([port]);
    const ports = createPortManager(serial, boards);
    let current = initial;
    const select = vi.fn((id: string) => { current = boards.find(board => board.id === id)!; });
    const confirm = vi.fn(async (): Promise<string | null> => null);
    const announce = vi.fn(), display = vi.fn();
    const selection = createBoardSelection(ports, { boards, current: () => current, select, confirm, display, announce });
    return { port, serial, ports, selection, select, confirm, announce, display, current: () => current.id };
  }

  it("(a) keeps a Nano chosen while an adapter remembered as Uno is connected", async () => {
    const s = setup();
    expect(await s.selection.ensure(signal)).toBe(s.port);
    expect(s.current()).toBe("uno-r3");
    s.selection.choose("nano");
    expect(saved.get(key)).toBe("nano");
    await s.selection.ensure(signal);
    expect(s.current()).toBe("nano");
    expect(s.confirm).not.toHaveBeenCalled();
    expect(s.announce).not.toHaveBeenCalled();
    s.selection.choose("uno-r3");
    await s.selection.ensure(signal);
    expect([s.current(), saved.get(key)]).toEqual(["uno-r3", "uno-r3"]);
    // The next visit starts from the updated memory.
    s.selection.choose("nano");
    const next = setup();
    await next.ports.restore();
    expect(next.current()).toBe("nano");
  });

  it.each(["ensure", "connect"])("(b) keeps a Nano chosen before the adapter arrives through %s", async how => {
    const s = setup();
    s.selection.choose("nano");
    expect(saved.get(key)).toBe("uno-r3");
    if (how === "connect") {
      s.serial.connection("connect", s.port);
      expect(s.ports.current()).toBe(s.port);
      expect([s.current(), saved.get(key)]).toEqual(["nano", "nano"]);
    }
    await s.selection.ensure(signal);
    expect([s.current(), saved.get(key)]).toEqual(["nano", "nano"]);
    expect(s.select).toHaveBeenCalledExactlyOnceWith("nano");
    expect(s.announce).not.toHaveBeenCalled();
    expect(s.display).toHaveBeenLastCalledWith("Arduino Nano", "USB 1A86:7523");
  });

  it("(c) ignores the Nano and still switches back to the remembered Uno while the Nano is hidden", async () => {
    const s = setup([uno, leonardo]);
    await s.selection.ensure(signal);
    s.selection.choose("nano");
    expect(s.select).not.toHaveBeenCalled();
    s.selection.choose("leonardo");
    expect([s.current(), saved.get(key)]).toEqual(["leonardo", "uno-r3"]);
    await s.selection.ensure(signal);
    expect([s.current(), saved.get(key)]).toEqual(["uno-r3", "uno-r3"]);
    expect(s.announce).toHaveBeenCalledOnce();
  });

  it("still follows the memory when the current board was not the user's choice", async () => {
    const s = setup(withNano, undefined, nano);
    await s.selection.ensure(signal);
    expect([s.current(), saved.get(key)]).toEqual(["uno-r3", "uno-r3"]);
    expect(s.announce).toHaveBeenCalledOnce();
  });

  it("switches for an official board and then forgets the user's choice", async () => {
    const s = setup();
    s.selection.choose("nano");
    const official = new TestPort(0x2341, 0x0043);
    s.serial.connection("connect", official);
    expect(s.current()).toBe("uno-r3");
    expect([...saved]).toEqual([[key, "uno-r3"]]);
    s.selection.choose("nano");
    await s.selection.ensure(signal);
    expect(s.current()).toBe("uno-r3");
    expect([...saved]).toEqual([[key, "uno-r3"]]);
    // The choice is spent, so an adapter remembered as Nano switches the board again.
    saved.set(key, "nano");
    s.serial.connection("connect", s.port);
    expect([s.current(), saved.get(key)]).toEqual(["nano", "nano"]);
    // Another adapter's memory switches it back.
    const ft232 = "fanta.serial.board.0403:6001";
    saved.set(ft232, "uno-r3");
    s.serial.connection("connect", new TestPort(0x0403, 0x6001));
    expect([s.current(), saved.get(ft232)]).toEqual(["uno-r3", "uno-r3"]);
  });

  it("counts the confirmation dialog as the user's choice", async () => {
    saved.clear();
    const s = setup();
    s.confirm.mockResolvedValue("nano");
    await s.selection.ensure(signal);
    expect([s.current(), saved.get(key)]).toEqual(["nano", "nano"]);
    // The confirmation belongs to that port only; another adapter follows its own memory.
    const ft232 = "fanta.serial.board.0403:6001";
    saved.set(ft232, "uno-r3");
    s.serial.ports = [new TestPort(0x0403, 0x6001)];
    await s.selection.ensure(signal, true);
    expect([s.current(), saved.get(ft232), saved.get(key)]).toEqual(["uno-r3", "uno-r3", "nano"]);
    expect(s.announce).toHaveBeenCalledOnce();
  });

  it.each(["confirmed", "remembered from an earlier visit"])(
    "keeps Uno A and Nano B apart on identical adapters when A was %s", async how => {
      if (how === "confirmed") saved.clear();
      const s = setup();
      s.confirm.mockResolvedValue("uno-r3");
      const a = s.port, b = new TestPort(0x1a86, 0x7523);
      const use = async (port: TestPort) => {
        s.serial.ports = [port];
        expect(await s.selection.ensure(signal, true)).toBe(port);
      };
      await use(a);
      expect(s.current()).toBe("uno-r3");
      await use(b);
      s.selection.choose("nano");
      expect(s.announce).not.toHaveBeenCalled();
      const memory = [...saved];
      expect(memory).toEqual([[key, "nano"]]);
      for (const [port, id] of [[a, "uno-r3"], [b, "nano"], [a, "uno-r3"], [b, "nano"]] as const) {
        s.announce.mockClear();
        await use(port);
        expect(s.current()).toBe(id);
        expect(s.announce).toHaveBeenCalledOnce();
        // Identifying the same port again changes neither port's memory.
        await s.selection.ensure(signal);
        s.serial.connection("connect", port);
        await use(port);
        expect(s.current()).toBe(id);
        expect([s.ports.identify(a).boardId, s.ports.identify(b).boardId]).toEqual(["uno-r3", "nano"]);
        expect([...saved]).toEqual(memory);
        expect(s.announce).toHaveBeenCalledOnce();
      }
      expect(s.confirm).toHaveBeenCalledTimes(how === "confirmed" ? 1 : 0);
    });

  it.each(["nano", "uno-r3"])("spends %s chosen without a port on the first adapter only", async id => {
    const other = id === "nano" ? "uno-r3" : "nano";
    const ft232 = "fanta.serial.board.0403:6001";
    saved.set(ft232, other);
    const s = setup();
    s.selection.choose(id);
    s.serial.connection("connect", s.port);
    expect([s.current(), saved.get(key)]).toEqual([id, id]);
    s.serial.connection("connect", new TestPort(0x0403, 0x6001));
    expect([s.current(), saved.get(ft232)]).toEqual([other, other]);
    expect(s.announce).toHaveBeenCalledOnce();
  });

  it("confirms the board, then compiles and uploads as Nano", async () => {
    saved.clear();
    const flash = new Uint8Array(nano.uploadOptions.maxBytes);
    let address = 0;
    const port: TestPort = new TestPort(0x1a86, 0x7523, packet => {
      let data: number[] = [];
      if (packet[0] === CMD.READ_SIGN) data = [0x1e, 0x95, 0x0f];
      if (packet[0] === CMD.LOAD_ADDRESS) address = (packet[1] | packet[2] << 8) * 2;
      if (packet[0] === CMD.PROG_PAGE) flash.set(packet.slice(4, -1), address);
      if (packet[0] === CMD.READ_PAGE) data = [...flash.slice(address, address + 128)];
      port.receive(0x14, ...data, 0x10);
    });
    const s = setup(withNano, port);
    s.confirm.mockResolvedValue("nano");
    const compile = vi.fn(async () => ({ status: "success" as const, cached: false, uploader: nano.uploader, chip: nano.chip,
      files: [{ name: "Blink.ino.hex", encoding: "utf8" as const, address: null, data: ":02000000AABB99\n:00000001FF" }],
      size: { flash: [2, 30720] as [number, number], ram: [0, 2048] as [number, number] }, warnings: [], log: "" }));
    const report = vi.fn();
    const append = vi.fn();
    const build = createBuildActions({
      store: createSketchStore({ name: "Blink", files: [{ path: "Blink.ino", content: "" }] }),
      board: () => withNano.find(board => board.id === s.current())!, warnings: () => "default", canCompile: () => true,
      compile, getToken: async () => "mock", ensurePort: jobSignal => s.selection.ensure(jobSignal), ports: s.ports,
      getUploader, download: vi.fn(),
      ui: { setBusy: vi.fn(), setMarkers: vi.fn(), revealLine: vi.fn(), report, output: {
        show: vi.fn(), clear: vi.fn(), append, setSizes: vi.fn(), setCancel: vi.fn() } },
    });
    await build.upload();
    expect(report).not.toHaveBeenCalled();
    expect(s.confirm).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), withNano);
    expect(compile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ boardId: "nano" }), expect.anything());
    expect([...flash.slice(0, 3)]).toEqual([0xaa, 0xbb, 0xff]);
    expect(port.baudRates).toEqual([115200]);
    expect(port.readable).toBeNull();
    await build.upload();
    expect(s.confirm).toHaveBeenCalledOnce();
    expect(port.baudRates).toEqual([115200, 115200]);
  });
});
