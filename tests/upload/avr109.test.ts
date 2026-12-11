import { afterEach, describe, expect, it, vi } from "vitest";
import { getBoard, listBoards } from "../../boards/index.js";
import type { CompileArtifact } from "../../shared/compile-contract.js";
import type { BootloaderRequest } from "../../src/serial/bootloader.js";
import { createMonitor, createPortManager } from "../../src/serial/index.js";
import { getUploader } from "../../src/upload/index.js";
import { TestPort } from "../serial/test-port.js";
import { TestSerial } from "../serial/test-serial.js";

const board = getBoard("leonardo")!;
const artifact: CompileArtifact = { name: "Blink.ino.hex", encoding: "utf8", address: null,
  data: ":02000000AABB99\n:01008000334C\n:00000001FF" };
const uploader = getUploader(board);
type Fault = "software" | "signature" | "verify" | "disconnect" | "silent" | "ack";

async function setup(fault?: Fault) {
  vi.useFakeTimers();
  const app = new TestPort(0x2341, 0x8036);
  const back = new TestPort(0x2341, 0x8036);
  const serial = new TestSerial([app]);
  const manager = createPortManager(serial, listBoards());
  await manager.choose();
  const flash = new Uint8Array(board.uploadOptions.maxBytes);
  const packets: number[][] = [];
  let address = 0;
  const boot = new TestPort(0x2341, 0x0036, bytes => {
    packets.push([...bytes]);
    const [cmd, high, low] = bytes;
    switch (cmd) {
      case 0x53: boot.receive(...new TextEncoder().encode(fault === "software" ? "UNKNOWN" : "CATERIN")); break;
      case 0x73: boot.receive(fault === "signature" ? 0 : 0x87, 0x95, 0x1e); break;
      case 0x65: flash.fill(0xff); boot.receive(fault === "ack" ? 0x3f : 0x0d); break;
      case 0x41: address = (high * 256 + low) * 2; boot.receive(13); break;
      case 0x42:
        if (fault === "disconnect") {
          boot.disconnect();
          serial.ports = [];
          serial.connection("disconnect", boot);
        } else if (fault !== "silent") {
          flash.set(bytes.subarray(4), address);
          boot.receive(13);
        }
        break;
      case 0x67: {
        const page = flash.slice(address, address + 128);
        if (fault === "verify") page[127] ^= 1;
        boot.receive(...page);
        break;
      }
      case 0x45: boot.receive(13); break;
      default: throw Error("Unexpected Caterina command " + cmd);
    }
  });
  const promptBootloader = vi.fn<(_request: BootloaderRequest) => void>();
  const warn = vi.fn();
  const progress = vi.fn();
  const context = { ports: manager, promptBootloader, warn, setCancelWait: vi.fn<(cancel: () => void) => void>() };
  function unplugApp() {
    app.disconnect();
    serial.ports = [];
    serial.connection("disconnect", app);
  }
  function connect(port: TestPort) {
    serial.ports = [port];
    serial.connection("connect", port);
  }
  const upload = () => uploader.upload(app, board, [artifact], progress, context);
  return { app, back, boot, manager, serial, promptBootloader, warn, progress, packets, flash, upload, unplugApp, connect, context };
}

afterEach(() => vi.useRealTimers());
describe("Leonardo 上傳與連接埠接手", () => {
  it("已授權時自動接手，先全部寫再全部驗，使用新程式埠與原鮑率恢復監控", async () => {
    const s = await setup();
    const monitor = createMonitor(s.manager);
    const states = vi.fn();
    monitor.onState(states);
    await monitor.start(19200);
    const open = vi.spyOn(s.back, "open");
    const pending = s.upload();
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    await vi.advanceTimersByTimeAsync(500);
    s.connect(s.boot);
    await vi.advanceTimersByTimeAsync(10);
    s.connect(s.back);
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    const first = [0xaa, 0xbb, ...Array<number>(126).fill(0xff)];
    const second = [0x33, ...Array<number>(127).fill(0xff)];
    expect(s.packets).toEqual([[83], [115], [101], [65, 0, 0], [66, 0, 128, 70, ...first],
      [65, 0, 64], [66, 0, 128, 70, ...second], [65, 0, 0], [103, 0, 128, 70], [65, 0, 64], [103, 0, 128, 70], [69]]);
    expect(s.progress.mock.calls).toEqual([[1, 2, "write"], [2, 2, "write"], [1, 2, "verify"], [2, 2, "verify"]]);
    expect(s.promptBootloader).not.toHaveBeenCalled();
    expect(s.manager.current()).toBe(s.back);
    expect(s.app.signals.map(value => value.dataTerminalReady)).toEqual([true, false]);
    expect(s.back.signals[0].dataTerminalReady).toBe(true);
    expect(open).toHaveBeenCalledWith({ baudRate: 19200, bufferSize: 4096 });
    expect(states.mock.calls.map(([state]) => state)).toEqual(["running", "paused", "running"]);
    expect(s.warn).not.toHaveBeenCalled();
    expect(s.boot.readable).toBeNull();
    await monitor.stop();
  });

  it("第一次沒權限時滿一秒才提示，點擊當下才用板子清單過濾選擇器", async () => {
    const s = await setup();
    const pending = s.upload();
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    await vi.advanceTimersByTimeAsync(849);
    expect(s.promptBootloader).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    const [request] = s.promptBootloader.mock.calls[0];
    expect(s.serial.requestPort).toHaveBeenCalledTimes(1);
    s.serial.requestPort.mockResolvedValueOnce(s.boot);
    const chosen = request.choose();
    expect(s.serial.requestPort).toHaveBeenLastCalledWith({ filters: [
      { usbVendorId: 0x2341, usbProductId: 0x0036 }, { usbVendorId: 0x2a03, usbProductId: 0x0036 },
    ] });
    await chosen;
    expect(request.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(30);
    s.connect(s.back);
    await pending;
    expect(s.manager.current()).toBe(s.back);
  });

  it("未授權逾時會提示雙按 RESET，捨棄晚到的選擇並等候程式埠回來", async () => {
    const s = await setup();
    const pending = expect(s.upload()).rejects.toMatchObject({ code: "BOOTLOADER_TIMEOUT", message: expect.stringContaining("RESET") });
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    await vi.advanceTimersByTimeAsync(900);
    let grant!: (port: TestPort) => void;
    s.serial.requestPort.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
    const [request] = s.promptBootloader.mock.calls[0];
    const click = request.choose();
    await vi.advanceTimersByTimeAsync(7050);
    expect(request.signal.aborted).toBe(true);
    grant(s.boot);
    await click;
    s.connect(s.back);
    await pending;
    expect(s.boot.openCount).toBe(0);
    expect(s.manager.current()).toBe(s.back);
  });

  it.each([
    ["software", "BOARD_NOT_FOUND", 0x53], ["signature", "CHIP_MISMATCH", 0x73],
    ["verify", "VERIFY_FAILED", 0x67], ["disconnect", "UPLOAD_INTERRUPTED", 0x42],
    ["silent", "UPLOAD_INTERRUPTED", 0x42], ["ack", "UPLOAD_INTERRUPTED", 0x65],
  ] as const)("遇到 %s 保留錯誤，等十秒仍未復原就提示再上傳", async (fault, code, last) => {
    const s = await setup(fault);
    const failure = expect(s.upload()).rejects.toMatchObject({ code });
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    s.connect(s.boot);
    await vi.advanceTimersByTimeAsync(9900);
    expect(s.warn).toHaveBeenCalledExactlyOnceWith("等待板子回到程式模式");
    // The silent bootloader also consumes its command timeout before recovery starts.
    await vi.advanceTimersByTimeAsync(2000);
    await failure;
    expect(s.packets.at(-1)?.[0]).toBe(last);
    if (fault === "signature" || fault === "software") expect(s.packets.map(([cmd]) => cmd)).not.toContain(0x65);
    expect(s.boot.readable).toBeNull();
    expect(s.manager.current()).toBeNull();
    expect(s.warn.mock.calls).toEqual([["等待板子回到程式模式"], [expect.stringContaining("上傳失敗，請再按一次上傳")]]);
  });

  it.each([["verify", "VERIFY_FAILED"], ["disconnect", "UPLOAD_INTERRUPTED"]] as const)(
    "%s 後程式埠在第 8.4 秒回來，恢復監控並保留原始錯誤", async (fault, code) => {
      const s = await setup(fault);
      const monitor = createMonitor(s.manager);
      const state = vi.fn();
      monitor.onState(state);
      await monitor.start(19200);
      const failure = expect(s.upload()).rejects.toMatchObject({ code });
      await vi.advanceTimersByTimeAsync(150);
      s.unplugApp();
      s.connect(s.boot);
      await vi.advanceTimersByTimeAsync(8400);
      expect(state).toHaveBeenLastCalledWith("paused", undefined);
      expect(s.warn).toHaveBeenCalledExactlyOnceWith("等待板子回到程式模式");
      s.connect(s.back);
      await failure;
      expect(s.manager.current()).toBe(s.back);
      expect(state).toHaveBeenLastCalledWith("running", undefined);
      expect(s.warn).toHaveBeenCalledExactlyOnceWith("等待板子回到程式模式");
      await monitor.stop();
    });

  it.each(["按鈕", "工作階段"] as const)("%s 取消等待會立即釋放租約，之後由 connect 選回程式埠", async source => {
    const s = await setup("verify");
    const cancelJob = new AbortController();
    const monitor = createMonitor(s.manager);
    const states = vi.fn();
    monitor.onState(states);
    await monitor.start(19200);
    const failure = expect(uploader.upload(s.app, board, [artifact], s.progress,
      { ...s.context, signal: cancelJob.signal })).rejects.toMatchObject({ code: "VERIFY_FAILED" });
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    s.connect(s.boot);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.warn).toHaveBeenCalledExactlyOnceWith("等待板子回到程式模式");
    const [[cancelWait]] = s.context.setCancelWait.mock.calls;
    if (source === "按鈕") cancelWait();
    else cancelJob.abort();
    await failure; // No clock advance and no application port yet.
    expect(s.manager.current()).toBeNull();
    expect(states).toHaveBeenLastCalledWith("stopped", undefined);
    expect(vi.getTimerCount()).toBe(0);
    const polls = s.serial.getPorts.mock.calls.length;
    s.connect(s.back);
    expect(s.manager.current()).toBe(s.back);
    const next = await s.manager.acquire("upload");
    expect(next.port).toBe(s.back);
    await next.release();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.serial.getPorts).toHaveBeenCalledTimes(polls);
    expect(s.warn).toHaveBeenCalledTimes(1);
  });

  it("取消時已接到的 connect 能跨過外部持有的租約交接", async () => {
    const s = await setup("verify");
    const lease = await s.manager.acquire("upload");
    const failure = expect(uploader.upload(lease, board, [artifact], s.progress, s.context))
      .rejects.toMatchObject({ code: "VERIFY_FAILED" });
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    s.connect(s.boot);
    await vi.advanceTimersByTimeAsync(1);
    s.context.setCancelWait.mock.calls[0][0]();
    s.connect(s.back);
    await failure;
    await lease.release();
    expect(s.manager.current()).toBe(s.back);
    expect(s.warn).toHaveBeenCalledExactlyOnceWith("等待板子回到程式模式");
  });

  it("取消交接時有兩個同型程式埠，不會任意選一個", async () => {
    const s = await setup("verify");
    const lease = await s.manager.acquire("upload");
    const failure = expect(uploader.upload(lease, board, [artifact], s.progress, s.context))
      .rejects.toMatchObject({ code: "VERIFY_FAILED" });
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    s.connect(s.boot);
    await vi.advanceTimersByTimeAsync(1);
    s.context.setCancelWait.mock.calls[0][0]();
    const other = new TestPort(0x2341, 0x8036);
    s.serial.ports = [s.back, other];
    s.serial.connection("connect", s.back);
    s.serial.connection("connect", other);
    await failure;
    expect(s.manager.current()).toBeNull();
    other.disconnect();
    s.serial.connection("disconnect", other);
    expect(s.manager.current()).toBe(s.back);
    await lease.release();
  });

  it("寫入與驗證成功時仍等五秒，缺少程式埠只提示重選", async () => {
    const s = await setup();
    const uploaded = s.upload();
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    s.connect(s.boot);
    await vi.advanceTimersByTimeAsync(4900);
    expect(s.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await uploaded;
    expect(s.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("請重新選擇連接埠"));
    expect(s.context.setCancelWait).toHaveBeenCalledOnce();
    expect(s.manager.current()).toBeNull();
  });

  it("傳輸中按取消會停止後續寫入並關閉 bootloader", async () => {
    const s = await setup();
    const cancel = new AbortController();
    const failure = expect(uploader.upload(s.app, board, [artifact], () => cancel.abort(),
      { ...s.context, signal: cancel.signal })).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    s.connect(s.boot);
    await failure;
    expect(s.packets.filter(([command]) => command === 0x42)).toHaveLength(1);
    expect(s.packets.some(([command]) => command === 0x67)).toBe(false);
    expect(s.boot.readable).toBeNull();
    expect(s.context.setCancelWait).not.toHaveBeenCalled();
  });

  it("成功上傳後可略過程式埠等候，保留成功結果並於 connect 時自動選回", async () => {
    const s = await setup();
    const uploaded = s.upload();
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    s.connect(s.boot);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.packets.at(-1)).toEqual([0x45]);
    s.context.setCancelWait.mock.calls[0][0]();
    await uploaded;
    expect(s.warn).not.toHaveBeenCalled();
    expect(s.manager.current()).toBeNull();
    s.connect(s.back);
    expect(s.manager.current()).toBe(s.back);
  });

  it("另一塊已連接的 bootloader 或仍存在的程式埠不會觸發自動寫入", async () => {
    const s = await setup();
    const other = new TestPort(0x2341, 0x0036);
    s.serial.ports = [s.app, other];
    const pending = s.upload();
    await vi.advanceTimersByTimeAsync(150);
    s.serial.ports = [s.app, other, s.boot];
    s.serial.connection("connect", s.boot);
    await vi.advanceTimersByTimeAsync(150);
    expect(s.boot.openCount).toBe(0);
    s.unplugApp();
    s.serial.ports = [other];
    await vi.advanceTimersByTimeAsync(150);
    expect(other.openCount).toBe(0);
    s.serial.ports = [other, s.boot];
    await vi.advanceTimersByTimeAsync(150);
    s.connect(s.back);
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(other.openCount).toBe(0);
    expect(s.boot.openCount).toBe(1);
  });

  it("切換工作階段會撤銷等候中的選擇器，晚到的授權不能重新開埠", async () => {
    const s = await setup();
    const monitor = createMonitor(s.manager);
    const states = vi.fn();
    monitor.onState(states);
    await monitor.start(9600);
    const failed = expect(s.upload()).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    await vi.advanceTimersByTimeAsync(900);
    const [request] = s.promptBootloader.mock.calls[0];
    let grant!: (port: TestPort) => void;
    s.serial.requestPort.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
    const click = request.choose();
    await s.manager.releaseAll();
    await failed;
    grant(s.boot);
    await click;
    expect(request.signal.aborted).toBe(true);
    expect(s.boot.openCount).toBe(0);
    expect(s.manager.current()).toBeNull();
    expect(s.warn).not.toHaveBeenCalled();
    expect(states.mock.calls.map(([state]) => state)).toEqual(["running", "paused", "stopped"]);
    await monitor.stop();
  });

  it("草稿工作階段改變時關閉提示與停止傳輸，仍交回已授權的程式埠", async () => {
    const s = await setup();
    const cancel = new AbortController();
    const failure = expect(uploader.upload(s.app, board, [artifact], s.progress,
      { ...s.context, signal: cancel.signal })).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    await vi.advanceTimersByTimeAsync(900);
    const [request] = s.promptBootloader.mock.calls[0];
    cancel.abort();
    await failure;
    expect(s.manager.current()).toBeNull();
    expect(s.warn).not.toHaveBeenCalled();
    expect(s.context.setCancelWait).not.toHaveBeenCalled();
    s.connect(s.back);
    expect(request.signal.aborted).toBe(true);
    expect(s.manager.current()).toBe(s.back);
    expect(s.packets).toEqual([]);
  });

  it("在 28672 位元組邊界驗證最後一頁與大端序 word address", async () => {
    const s = await setup();
    const file = { ...artifact, data: ":016FFF002A67\n:00000001FF" };
    const pending = uploader.upload(s.app, board, [file], s.progress, s.context);
    await vi.advanceTimersByTimeAsync(150);
    s.unplugApp();
    s.connect(s.boot);
    await vi.advanceTimersByTimeAsync(200);
    s.connect(s.back);
    await pending;
    expect(s.flash.at(-1)).toBe(0x2a);
    expect(s.packets.slice(-3)).toEqual([[65, 0x37, 0xc0], [103, 0, 128, 70], [69]]);
    expect(s.progress).toHaveBeenLastCalledWith(224, 224, "verify");
  });

  it("超容量與非 .ino.hex 產物在敲擊前拒絕", async () => {
    const s = await setup();
    for (const [invalid, code] of [[{ ...artifact, data: ":01700000018E\n:00000001FF" }, "TOO_LARGE"],
      [{ ...artifact, name: "Blink.ino.with_bootloader.hex" }, "INVALID_ARTIFACT"]] as const) {
      await expect(uploader.upload(s.app, board, [invalid], s.progress, s.context)).rejects.toMatchObject({ code });
    }
    expect(s.app.openCount).toBe(0);
  });
});
