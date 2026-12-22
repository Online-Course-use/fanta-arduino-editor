import { afterEach, expect, it, vi } from "vitest";
import { getBoard } from "../../boards/index.js";
import { createPortManager } from "../../src/serial/port-manager.js";
import { TestPort } from "./test-port.js";
import { TestSerial } from "./test-serial.js";

const board = getBoard("uno-r3")!;
afterEach(() => vi.unstubAllGlobals());

it("選擇器在點擊的呼叫堆疊內啟動；取消或不授權會保留原埠", async () => {
  const port = new TestPort();
  const serial = new TestSerial([port]);
  const ports = createPortManager(serial, [board]);
  const result = ports.choose();
  expect(serial.requestPort).toHaveBeenCalledTimes(1);
  expect(await result).toBe(port);
  for (const [reason, messageKey] of [["SecurityError", "serial.permissionDenied"], ["NotFoundError", "serial.noPort"]]) {
    serial.requestPort.mockRejectedValueOnce(new DOMException("", reason));
    await expect(ports.choose()).rejects.toMatchObject({ messageKey });
    expect(ports.current()).toBe(port);
  }
  const missing = createPortManager(undefined, [board]);
  expect(missing.supported()).toBe(false);
  expect(await missing.restore()).toBeNull();
  await expect(missing.choose()).rejects.toMatchObject({ messageKey: "serial.unsupported" });
});

it("官方 VID/PID 自動辨識；CH340 選擇會跨 manager 以 VID/PID 記住", async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) });
  const official = new TestPort();
  const ch340 = new TestPort(0x1a86, 0x7523);
  const serial = new TestSerial([official, ch340]);
  const ports = createPortManager(serial, [board]);
  expect(ports.identify(official)).toEqual({ boardId: board.id, certain: true });
  expect(ports.identify(ch340).certain).toBe(false);
  expect(await ports.restore()).toBe(official);
  ports.rememberBoard(ch340, board.id);
  official.disconnect();
  expect(ports.current()).toBeNull();
  const again = new TestPort(0x1a86, 0x7523);
  serial.ports = [official, again, new TestPort(1, 2)];
  const fresh = createPortManager(serial, [board]);
  expect(fresh.identify(again)).toEqual({ boardId: board.id, certain: true });
  expect(await fresh.restore()).toBe(again);
  expect(store.size).toBe(1);
  const ambiguous = createPortManager(new TestSerial([again, new TestPort()]), [board]);
  expect(await ambiguous.restore()).toBeNull();
});

it("重複 acquire 互斥；舊 lease 的 release 不會結束新持有者", async () => {
  const port = new TestPort();
  const serial = new TestSerial([port]);
  const ports = createPortManager(serial, [board]);
  const listener = vi.fn();
  ports.subscribe(listener);
  serial.connection("connect", port);
  await ports.choose();
  const monitor = await ports.acquire("monitor");
  await expect(ports.acquire("monitor")).rejects.toMatchObject({ messageKey: "serial.portBusy" });
  const upload = await ports.acquire("upload");
  await monitor.release();
  await expect(ports.acquire("upload")).rejects.toMatchObject({ messageKey: "serial.portBusy" });
  await expect(ports.acquire("monitor")).rejects.toMatchObject({ messageKey: "serial.uploading" });
  await upload.release();
  expect(listener.mock.calls.map(([e]) => e.type)).toEqual([
    "connected", "chosen", "lease", "monitor-paused", "released", "lease", "released", "monitor-resumed",
  ]);
  const active = await ports.acquire("upload");
  serial.connection("disconnect", port);
  expect(ports.current()).toBeNull();
  await active.release();
  expect(listener.mock.calls.some(([e]) => e.type === "disconnected")).toBe(true);
});

it("隱藏時使尚未完成的選擇與還原失效", async () => {
  const port = new TestPort();
  const serial = new TestSerial([port]);
  const ports = createPortManager(serial, [board]);
  const chosen = ports.choose();
  await ports.releaseAll();
  await expect(chosen).rejects.toMatchObject({ messageKey: "serial.noPort" });
  expect(ports.current()).toBeNull();
  const restored = ports.restore();
  await ports.releaseAll();
  expect(await restored).toBeNull();
});
