import { afterEach, describe, expect, it, vi } from "vitest";
import { getBoard } from "../../boards/index.js";
import { BoardPorts, isCh340, SerialLink, SerialReadTimeout } from "../../src/serial/index.js";
import { TestPort } from "./test-port.js";

afterEach(() => { vi.useRealTimers(); });

describe("Web Serial", () => {
  it("finds the five official pairs and only remembers a manually chosen CH340 port", async () => {
    const official = [
      new TestPort(0x2341, 0x0043), new TestPort(0x2341, 0x0001), new TestPort(0x2a03, 0x0043),
      new TestPort(0x2341, 0x0243), new TestPort(0x2341, 0x006a),
    ];
    const ch340 = new TestPort(0x1a86, 0x7523);
    const otherCh340 = new TestPort(0x1a86, 0x7523);
    const serial = Object.assign(new EventTarget(), {
      getPorts: async () => [...official, ch340, otherCh340, new TestPort(0x1234, 0x0043)],
      requestPort: async () => ch340,
    });
    const board = getBoard("uno-r3")!;
    const ports = new BoardPorts(serial);

    expect(isCh340(ch340)).toBe(true);
    expect(await ports.authorized(board)).toEqual(official);
    ports.remember(ch340, board);
    official[0].disconnect();
    expect(await ports.authorized(board)).toEqual([...official.slice(1), ch340]);
  });

  it("toggles Uno DTR in order and reads across chunks", async () => {
    vi.useFakeTimers();
    const port = new TestPort();
    const link = new SerialLink(port);
    await link.open(115200);

    const resetting = link.resetUno();
    await vi.advanceTimersByTimeAsync(249);
    expect(port.signals).toEqual([{ dataTerminalReady: false, requestToSend: false }]);
    await vi.advanceTimersByTimeAsync(51);
    await resetting;
    expect(port.signals[1]).toEqual({ dataTerminalReady: true, requestToSend: true });

    const read = link.read(3, 1000);
    port.receive(1);
    port.receive(2, 3, 4);
    expect(await read).toEqual(Uint8Array.of(1, 2, 3));
    expect(await link.read(1, 1000)).toEqual(Uint8Array.of(4));
    await link.close();
    expect(port.readable).toBeNull();
  });

  it("rejects every waiting read immediately on disconnect, even with an open stream", async () => {
    vi.useFakeTimers();
    const port = new TestPort();
    const link = new SerialLink(port);
    await link.open(115200);
    const first = expect(link.read(3, 60_000)).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
    const second = expect(link.read(1, 60_000)).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });

    port.disconnect();
    await Promise.all([first, second]);
    expect(vi.getTimerCount()).toBe(0);
    await Promise.all([link.close(), link.close()]);
    expect(port.closeCount).toBe(1);
  });

  it("distinguishes timeout from a stream failure and clears timeouts on release", async () => {
    vi.useFakeTimers();
    const port = new TestPort();
    const link = new SerialLink(port);
    await link.open(115200);

    const timeout = expect(link.read(1, 100)).rejects.toBeInstanceOf(SerialReadTimeout);
    await vi.advanceTimersByTimeAsync(100);
    await timeout;
    const read = expect(link.read(1, 60_000)).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
    port.controller?.error(new Error("device gone"));
    await read;
    await link.close();
    expect(port.readable).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["FramingError", "ParityError", "BreakError", "BufferOverrunError"])(
    "keeps receiving on the replacement stream after %s and closes cleanly", async name => {
      const port = new TestPort();
      const link = new SerialLink(port);
      await link.open(115200);
      const first = port.readable!;
      const read = link.read(2, 1000);
      for (const byte of [7, 8]) {
        port.failRead(name);
        await vi.waitFor(() => expect(port.readable!.locked).toBe(true));
        port.receive(byte);
      }
      expect(await read).toEqual(Uint8Array.of(7, 8));
      expect(first.locked).toBe(false);
      expect(await link.close()).toBe(true);
      expect(port.readable).toBeNull();
      expect(port.closeCount).toBe(1);
    });

  it.each(["NetworkError", "UnknownError"])("stops at once after %s", async name => {
    const port = new TestPort();
    const link = new SerialLink(port);
    await link.open(115200);
    const read = expect(link.read(1, 60_000)).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
    port.failRead(name);
    await read;
    expect(await link.close()).toBe(true);
  });

  it.each(["interrupted", "unplugged", "closing", "no replacement"])(
    "does not take a new stream after a recoverable error when %s", async reason => {
      const port = new TestPort();
      const link = new SerialLink(port);
      await link.open(115200);
      const read = expect(link.read(1, 60_000)).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
      let closing: Promise<boolean> | undefined;
      if (reason === "no replacement") port.controller!.error(new DOMException("", "FramingError"));
      else {
        port.failRead("FramingError");
        if (reason === "interrupted") link.interrupt();
        if (reason === "unplugged") port.connected = false;
        if (reason === "closing") closing = link.close();
      }
      const replacement = port.readable!;
      const getReader = vi.spyOn(replacement, "getReader");
      await read;
      expect(getReader).not.toHaveBeenCalled();
      expect(await (closing ?? link.close())).toBe(true);
      expect(port.readable).toBeNull();
    });

  it("reports a port that could not be closed", async () => {
    const port = new TestPort();
    const link = new SerialLink(port);
    await link.open(115200);
    vi.spyOn(port, "close").mockRejectedValue(new Error("stuck"));
    expect(await link.close()).toBe(false);
  });

  it("distinguishes an absent port and does not close a port held by another owner", async () => {
    const missing = new TestPort();
    missing.disconnect();
    await expect(new SerialLink(missing).open(115200)).rejects.toMatchObject({ code: "BOARD_NOT_FOUND" });

    const occupied = new TestPort();
    await occupied.open();
    const link = new SerialLink(occupied);
    await expect(link.open(115200)).rejects.toMatchObject({ code: "PORT_IN_USE" });
    await link.close();
    expect(occupied.closeCount).toBe(0);
    await occupied.close();
  });
});
