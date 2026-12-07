import { expect, it, vi } from "vitest";
import { getBoard } from "../../boards/index.js";
import { createMonitor, createPortManager } from "../../src/serial/index.js";
import { TestPort } from "./test-port.js";
import { TestSerial } from "./test-serial.js";

async function setup(port = new TestPort()) {
  const ports = createPortManager(new TestSerial([port]), [getBoard("uno-r3")!]);
  await ports.choose();
  const monitor = createMonitor(ports);
  const state = vi.fn();
  monitor.onState(state);
  return { port, ports, monitor, state };
}

it("跨 chunk UTF-8 解碼、四種行尾、取消訂閱與鮑率重開", async () => {
  const writes: string[] = [];
  const port = new TestPort(undefined, undefined, bytes => { writes.push(new TextDecoder().decode(bytes)); });
  const open = vi.spyOn(port, "open");
  const { monitor } = await setup(port);
  const data = vi.fn();
  const off = monitor.onData(data);
  await monitor.start(9600);
  const text = new TextEncoder().encode("光線\r\n");
  port.receive(...text.slice(0, 1));
  port.receive(...text.slice(1, 4));
  port.receive(...text.slice(4));
  await vi.waitFor(() => expect(data.mock.calls.map(([s]) => s).join("")).toBe("光線\r\n"));
  for (const ending of ["none", "nl", "cr", "nlcr"] as const) await monitor.send("好", ending);
  expect(writes).toEqual(["好", "好\n", "好\r", "好\r\n"]);
  await monitor.setBaud(115200);
  expect(open).toHaveBeenLastCalledWith({ baudRate: 115200, bufferSize: 4096 });
  await monitor.setBaud(115200);
  expect(port.openCount).toBe(2);
  off();
  await monitor.stop();
  expect(port.closeCount).toBe(2);
});

it("上傳等待監控關埠，release 恢復原鮑率；暫停時可更改下次鮑率或停止", async () => {
  const { ports, monitor, port, state } = await setup();
  const open = vi.spyOn(port, "open");
  await monitor.start(19200);
  const upload = await ports.acquire("upload");
  expect(state).toHaveBeenLastCalledWith("paused", undefined);
  expect(port.readable).toBeNull();
  await expect(monitor.send("x", "none")).rejects.toMatchObject({ messageKey: "serial.monitorStopped" });
  await upload.release();
  expect(open).toHaveBeenLastCalledWith({ baudRate: 19200, bufferSize: 4096 });
  expect(state).toHaveBeenLastCalledWith("running", undefined);
  const second = await ports.acquire("upload");
  await monitor.setBaud(115200);
  await second.release();
  expect(open).toHaveBeenLastCalledWith({ baudRate: 115200, bufferSize: 4096 });
  const third = await ports.acquire("upload");
  await monitor.stop();
  await third.release();
  expect(port.openCount).toBe(3);
  expect(port.readable).toBeNull();
});

it("連續兩個上傳交接完成後才重開監控", async () => {
  const { port, ports, monitor, state } = await setup();
  await monitor.start(9600);
  const first = await ports.acquire("upload");
  const releasing = first.release();
  const second = await ports.acquire("upload");
  await releasing;
  expect(port.openCount).toBe(1);
  await second.release();
  expect(port.openCount).toBe(2);
  expect(state).toHaveBeenLastCalledWith("running", undefined);
  await monitor.stop();
});

it("埠佔用、讀取錯誤與拔線都有可翻譯的狀態，且可重試", async () => {
  const { port, monitor, ports, state } = await setup();
  await port.open();
  await expect(monitor.start(9600)).rejects.toMatchObject({ messageKey: "serial.portBusy" });
  expect(port.closeCount).toBe(0);
  expect(state).toHaveBeenLastCalledWith("error", "serial.portBusy");
  await port.close();
  await monitor.start(9600);
  port.controller!.error(new Error("stream lost"));
  await vi.waitFor(() => expect(state).toHaveBeenLastCalledWith("error", "serial.ioError"));
  await monitor.start(9600);
  port.disconnect();
  expect(ports.current()).toBeNull();
  await vi.waitFor(() => expect(port.readable).toBeNull());
  expect(state).toHaveBeenLastCalledWith("error", "serial.disconnected");
});

it("等待 open 時按停止，不會顯示運作中或留下串流", async () => {
  const { port, monitor, state } = await setup();
  let allowOpen!: () => void;
  const gate = new Promise<void>(resolve => { allowOpen = resolve; });
  const original = port.open.bind(port);
  const opening = vi.spyOn(port, "open").mockImplementationOnce(async () => { await gate; await original(); });
  const starting = monitor.start(9600);
  await vi.waitFor(() => expect(opening).toHaveBeenCalledOnce());
  const stopping = monitor.stop();
  allowOpen();
  await Promise.all([starting, stopping]);
  expect(port.readable).toBeNull();
  expect(state.mock.calls.flat()).not.toContain("running");
});

it("恢復時埠被其他程式佔用會顯示錯誤，釋放後可重試", async () => {
  const { port, ports, monitor, state } = await setup();
  await monitor.start(9600);
  const upload = await ports.acquire("upload");
  await port.open();
  await upload.release();
  expect(state).toHaveBeenLastCalledWith("error", "serial.portBusy");
  expect(port.readable).not.toBeNull();
  await port.close();
  await monitor.start(9600);
  expect(state).toHaveBeenLastCalledWith("running", undefined);
  await monitor.stop();
});

it("releaseAll 在監控中或上傳搶占中釋放，隱藏後不自動重開", async () => {
  const { port, ports, monitor, state } = await setup();
  await monitor.start(9600);
  await ports.releaseAll();
  expect(port.readable).toBeNull();
  expect(state).toHaveBeenLastCalledWith("stopped", undefined);
  await monitor.start(9600);
  const upload = await ports.acquire("upload");
  await ports.releaseAll();
  await upload.release();
  expect(port.openCount).toBe(2);
  expect(port.readable).toBeNull();
});
