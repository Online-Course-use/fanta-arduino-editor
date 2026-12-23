import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getBoard } from "../../boards/index.js";
import type { CompileArtifact } from "../../shared/compile-contract.js";
import { SerialReadTimeout } from "../../src/serial/serial-link.js";
import { getUploader } from "../../src/upload/index.js";
import { parseIntelHex } from "../../src/upload/intel-hex.js";
import { CMD, sync, writeAndVerify } from "../../src/upload/stk500v1.js";
import { TestPort } from "../serial/test-port.js";
import { TestSerial } from "../serial/test-serial.js";
import { createMonitor, createPortManager } from "../../src/serial/index.js";

const board = getBoard("uno-r3")!;
const { maxBytes, pageSize } = board.uploadOptions;

function record(type: number, address: number, bytes: number[]): string {
  const body = [bytes.length, address >> 8, address & 0xff, type, ...bytes];
  const checksum = -body.reduce((sum, byte) => sum + byte, 0) & 0xff;
  return ":" + [...body, checksum].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

const eof = record(1, 0, []);
const hex = [record(0, 0, [0xaa, 0xbb]), record(0, pageSize, [0x2a]), eof].join("\n");
const artifact: CompileArtifact = { name: "Blink.ino.hex", address: null, encoding: "utf8", data: hex };

function simulateBootloader(options: {
  signature?: number[];
  disconnect?: boolean;
  corrupt?: boolean;
  failLeave?: boolean;
  /** The bootloader's baud rate; at any other rate it stays silent. */
  answersAt?: number;
  /** Called instead of answering; returns true once the packet has been dealt with. */
  intercept?: (port: TestPort) => boolean;
} = {}) {
  const packets: Uint8Array[] = [];
  const flash = new Uint8Array(maxBytes).fill(0xff);
  let signalsAtFirstSync: TestPort["signals"] | undefined;
  let address = 0;
  let inProgrammingMode = false;
  const port = new TestPort(0x2341, 0x0043, packet => {
    packets.push(packet);
    if (options.intercept?.(port)) return;
    if (options.answersAt !== undefined && port.baudRates.at(-1) !== options.answersAt) return;
    if (packet.at(-1) !== CMD.CRC_EOP) throw new Error("Missing end of packet");
    let data: number[] = [];
    switch (packet[0]) {
      case CMD.GET_SYNC:
        signalsAtFirstSync ??= [...port.signals];
        break;
      case CMD.ENTER_PROGMODE:
        inProgrammingMode = true;
        break;
      case CMD.READ_SIGN:
        if (!inProgrammingMode) throw new Error("Signature requested outside programming mode");
        data = options.signature ?? [0x1e, 0x95, 0x0f];
        break;
      case CMD.LOAD_ADDRESS:
        address = (packet[1] | packet[2] << 8) * 2;
        break;
      case CMD.PROG_PAGE:
      case CMD.READ_PAGE: {
        const size = packet[1] << 8 | packet[2];
        if (!inProgrammingMode || size !== pageSize || packet[3] !== 0x46) {
          throw new Error("Invalid flash page command");
        }
        if (packet[0] === CMD.PROG_PAGE) {
          if (options.disconnect && address === pageSize) {
            port.disconnect();
            return;
          }
          flash.set(packet.slice(4, -1), address);
        } else {
          data = Array.from(flash.slice(address, address + size));
          if (options.corrupt) data[0] ^= 1;
        }
        break;
      }
      case CMD.LEAVE_PROGMODE:
        if (options.failLeave) {
          port.receive(0x14, 0x11);
          return;
        }
        inProgrammingMode = false;
        break;
      default:
        throw new Error("Unexpected command");
    }
    port.receive(0x14, ...data, 0x10);
  });
  return {
    port,
    flash,
    commands: () => packets.map(packet => packet[0]),
    signalsAtFirstSync: () => signalsAtFirstSync,
  };
}

describe("Intel HEX", () => {
  it("fills gaps and supports extended linear addressing within the configured capacity", () => {
    const high = [record(4, 0, [0, 1]), record(0, 4, [0x77]), eof].join("\n");
    const image = parseIntelHex(high, 0x10005);
    expect(image).toHaveLength(0x10005);
    expect(image[0x10003]).toBe(0xff);
    expect(image[0x10004]).toBe(0x77);
  });

  it.each([
    ":02000000AABB00\n:00000001FF",
    ":02000000A?BB99\n:00000001FF",
    ":02000000AABB99",
    ":00000001FF",
    ":0100000400FB\n:00000001FF",
    ":00000001FF\n:02000000AABB99",
  ])("rejects malformed images (%s)", input => {
    expect(() => parseIntelHex(input, maxBytes)).toThrow(expect.objectContaining({ code: "BAD_HEX" }));
  });
});

describe("STK500v1 uploader through a simulated bootloader", () => {
  const uploader = getUploader(board);

  it("監控開著可直接上傳，完成後恢復；隱藏時會中斷上傳並釋放埠", async () => {
    const { port } = simulateBootloader();
    const ports = createPortManager(new TestSerial([port]), [board]);
    await ports.choose();
    const monitor = createMonitor(ports);
    await monitor.start(9600);
    const lease = await ports.acquire("upload");
    await uploader.upload(lease, board, [artifact], vi.fn());
    await lease.release();
    expect(port.openCount).toBe(3);
    expect(port.readable?.locked).toBe(true);
    const next = await ports.acquire("upload");
    const uploading = expect(uploader.upload(next.port, board, [artifact], vi.fn())).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
    await ports.releaseAll();
    await uploading;
    await next.release();
    expect(port.closeCount).toBe(4);
    expect(port.readable).toBeNull();
  });

  it("honors the upload button signal between Uno pages and closes the serial port", async () => {
    const { port, commands } = simulateBootloader();
    const ports = createPortManager(new TestSerial([port]), [board]);
    await ports.choose();
    const lease = await ports.acquire("upload");
    const cancel = new AbortController();
    try {
      await expect(uploader.upload(lease, board, [artifact], () => cancel.abort(),
        { ports, promptBootloader: vi.fn(), signal: cancel.signal })).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
    } finally { await lease.release(); }
    expect(commands().filter(cmd => cmd === CMD.PROG_PAGE)).toHaveLength(1);
    expect(commands()).not.toContain(CMD.READ_PAGE);
    expect(port.readable).toBeNull();
  });

  it("retries an unanswered sync and distinguishes a bootloader that never replies", async () => {
    const transport = {
      clear: vi.fn(),
      write: vi.fn(async () => {}),
      read: vi.fn(async () => { throw new SerialReadTimeout(); }),
    };
    await expect(sync(transport, { attempts: 2, waitMs: 5 })).rejects.toMatchObject({ code: "BOARD_NOT_FOUND" });
    expect(transport.write.mock.calls).toHaveLength(2);

    const read = vi.fn<() => Promise<Uint8Array>>()
      .mockRejectedValueOnce(new SerialReadTimeout())
      .mockResolvedValueOnce(Uint8Array.of(0x14, 0x10));
    await expect(sync({ ...transport, read }, { attempts: 2, waitMs: 5 })).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("syncs, reads signature, writes padded pages, reads them back, and closes", async () => {
    const { port, flash, commands, signalsAtFirstSync } = simulateBootloader();
    const progress = vi.fn();
    await uploader.upload(port, board, [artifact, { ...artifact, name: "Blink.ino.with_bootloader.hex" }], progress);

    const resetSignals = [
      { dataTerminalReady: false, requestToSend: false },
      { dataTerminalReady: true, requestToSend: true },
    ];
    expect(port.signals).toEqual(resetSignals);
    expect(signalsAtFirstSync()).toEqual(resetSignals);
    expect(commands()).toEqual([
      CMD.GET_SYNC, CMD.ENTER_PROGMODE, CMD.READ_SIGN,
      CMD.LOAD_ADDRESS, CMD.PROG_PAGE, CMD.LOAD_ADDRESS, CMD.PROG_PAGE,
      CMD.LOAD_ADDRESS, CMD.READ_PAGE, CMD.LOAD_ADDRESS, CMD.READ_PAGE, CMD.LEAVE_PROGMODE,
    ]);
    expect(flash.slice(0, pageSize * 2)).toEqual(
      Uint8Array.from([0xaa, 0xbb, ...new Array(pageSize - 2).fill(0xff), 0x2a, ...new Array(pageSize - 1).fill(0xff)]),
    );
    expect(progress.mock.calls).toEqual([[1, 2, "write"], [2, 2, "write"], [1, 2, "verify"], [2, 2, "verify"]]);
    expect(port.readable).toBeNull();
  });

  it("leaves programming mode and never writes a page if the chip signature differs", async () => {
    const { port, commands } = simulateBootloader({ signature: [0x1e, 0x94, 0x06] });
    await expect(uploader.upload(port, board, [artifact], vi.fn())).rejects.toMatchObject({ code: "CHIP_MISMATCH" });
    expect(commands()).toEqual([CMD.GET_SYNC, CMD.ENTER_PROGMODE, CMD.READ_SIGN, CMD.LEAVE_PROGMODE]);
    expect(port.readable).toBeNull();
  });

  it("releases the port on disconnect during the second write, and can retry the same artifact", async () => {
    const options = { disconnect: true };
    const { port, flash, commands } = simulateBootloader(options);
    await expect(uploader.upload(port, board, [artifact], vi.fn())).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
    expect(commands().filter(command => command === CMD.PROG_PAGE)).toHaveLength(2);
    expect(port.readable).toBeNull();

    options.disconnect = false;
    port.connected = true;
    await expect(uploader.upload(port, board, [artifact], vi.fn())).resolves.toBeUndefined();
    expect(flash[pageSize]).toBe(0x2a);
    expect(port.openCount).toBe(2);
    expect(port.closeCount).toBe(2);
  });

  it("reports read-back mismatch and still leaves programming mode and closes", async () => {
    const { port, commands } = simulateBootloader({ corrupt: true });
    await expect(uploader.upload(port, board, [artifact], vi.fn())).rejects.toMatchObject({ code: "VERIFY_FAILED" });
    expect(commands().at(-1)).toBe(CMD.LEAVE_PROGMODE);
    expect(port.readable).toBeNull();
  });

  it.each([
    { code: "CHIP_MISMATCH", faults: { signature: [0x1e, 0x94, 0x06] }, check: CMD.READ_SIGN },
    { code: "VERIFY_FAILED", faults: { corrupt: true }, check: CMD.READ_PAGE },
  ])("preserves $code when LEAVE_PROGMODE also fails", async ({ code, faults, check }) => {
    const { port, commands } = simulateBootloader({ ...faults, failLeave: true });

    await expect(uploader.upload(port, board, [artifact], vi.fn())).rejects.toMatchObject({ code });
    expect(commands().slice(-2)).toEqual([check, CMD.LEAVE_PROGMODE]);
    expect(port.closeCount).toBe(1);
    expect(port.readable).toBeNull();
    expect(port.writable).toBeNull();
  });

  it("reports failed LEAVE_PROGMODE after successful read-back and releases the port", async () => {
    const { port, commands } = simulateBootloader({ failLeave: true });
    const progress = vi.fn();
    await expect(uploader.upload(port, board, [artifact], progress)).rejects.toMatchObject({
      code: "UPLOAD_INTERRUPTED",
    });
    expect(progress).toHaveBeenLastCalledWith(2, 2, "verify");
    expect(commands().at(-1)).toBe(CMD.LEAVE_PROGMODE);
    expect(port.closeCount).toBe(1);
    expect(port.readable).toBeNull();
    expect(port.writable).toBeNull();
  });

  it.each([
    { imageSize: maxBytes + 1, capacity: maxBytes },
    { imageSize: pageSize + 1, capacity: 2 * pageSize - 1 },
  ])("rejects an image whose padded pages exceed $capacity bytes before any command", async ({ imageSize, capacity }) => {
    const transport = {
      clear: vi.fn(),
      write: vi.fn(async () => {}),
      read: vi.fn(async () => Uint8Array.of()),
    };
    await expect(writeAndVerify(transport, new Uint8Array(imageSize), {
      ...board.uploadOptions,
      maxBytes: capacity,
    })).rejects.toMatchObject({ code: "TOO_LARGE" });
    expect(transport.write).not.toHaveBeenCalled();
  });

  it("accepts exactly 32256 bytes and refuses one extra byte before opening the port", async () => {
    expect(maxBytes).toBe(32256);
    const { port, flash, commands } = simulateBootloader();
    const atLimit = { ...artifact, data: [record(0, maxBytes - 1, [0x28]), eof].join("\n") };
    await uploader.upload(port, board, [atLimit], vi.fn());
    expect(flash.at(-1)).toBe(0x28);
    expect(commands().filter(command => command === CMD.PROG_PAGE)).toHaveLength(maxBytes / pageSize);

    const oversized = { ...artifact, data: [record(0, maxBytes, [0x29]), eof].join("\n") };
    await expect(uploader.upload(port, board, [oversized], vi.fn())).rejects.toMatchObject({ code: "TOO_LARGE" });
    expect(port.openCount).toBe(1);
  });

  it.each(["Blink.ino.with_bootloader.hex", "Blink.hex", "../Blink.ino.hex"])(
    "does not open a port for disallowed artifact %s",
    async name => {
      const { port } = simulateBootloader();
      await expect(uploader.upload(port, board, [{ ...artifact, name }], vi.fn())).rejects.toMatchObject({ code: "INVALID_ARTIFACT" });
      expect(port.openCount).toBe(0);
    },
  );
});

describe("STK500v1 baud rate fallback", () => {
  const nano = { ...getBoard("nano")!, verified: true };
  const NEVER = 0;
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function start(options: Parameters<typeof simulateBootloader>[0], target = nano) {
    const sim = simulateBootloader(options);
    const cancel = new AbortController();
    const progress = vi.fn();
    const result = getUploader(target).upload(sim.port, target, [artifact], progress,
      { ports: createPortManager(undefined, []), promptBootloader: vi.fn(), signal: cancel.signal })
      .then(() => "ok", error => error.code);
    return { ...sim, cancel, progress, result };
  }
  const openedAt = (port: TestPort, bauds: number[]) => {
    expect(port.baudRates).toEqual(bauds);
    expect(port.closeCount).toBe(bauds.length);
    expect(port.readable).toBeNull();
  };

  it("opens the port once when the new bootloader answers", async () => {
    const run = start({ answersAt: 115200 });
    await vi.runAllTimersAsync();
    expect(await run.result).toBe("ok");
    openedAt(run.port, [115200]);
  });

  it("closes, resets and uploads at 57600 when nothing answers at 115200", async () => {
    const run = start({ answersAt: 57600 });
    const events: string[] = [];
    const { open, close, setSignals } = run.port;
    // The first attempt is already open: record what follows it.
    run.port.open = options => { events.push("open " + options!.baudRate); return open.call(run.port, options); };
    run.port.close = () => { events.push("close"); return close.call(run.port); };
    run.port.setSignals = signals => { events.push("reset " + signals.dataTerminalReady); return setSignals.call(run.port, signals); };
    await vi.runAllTimersAsync();
    expect(await run.result).toBe("ok");
    expect(events.slice(-5)).toEqual(["close", "open 57600", "reset false", "reset true", "close"]);
    openedAt(run.port, [115200, 57600]);
    expect(run.port.signals).toHaveLength(4);
    expect(run.flash[pageSize]).toBe(0x2a);
    expect(run.progress).toHaveBeenLastCalledWith(2, 2, "verify");
  });

  it("reports BOARD_NOT_FOUND after trying each rate once", async () => {
    const run = start({ answersAt: NEVER });
    await vi.runAllTimersAsync();
    expect(await run.result).toBe("BOARD_NOT_FOUND");
    openedAt(run.port, [115200, 57600]);
    expect(run.commands()).toEqual(new Array(24).fill(CMD.GET_SYNC));
  });

  it("tries a silent Uno only once", async () => {
    const run = start({ answersAt: NEVER }, board);
    await vi.runAllTimersAsync();
    expect(await run.result).toBe("BOARD_NOT_FOUND");
    openedAt(run.port, [115200]);
    expect(run.commands()).toEqual(new Array(12).fill(CMD.GET_SYNC));
  });

  it.each([
    { fault: "a different chip", options: { signature: [0x1e, 0x94, 0x06] }, code: "CHIP_MISMATCH" },
    { fault: "an unplug during writing", options: { disconnect: true }, code: "UPLOAD_INTERRUPTED" },
    { fault: "a failed read-back", options: { corrupt: true }, code: "VERIFY_FAILED" },
  ])("does not try another rate after $fault", async ({ options, code }) => {
    const run = start(options);
    await vi.runAllTimersAsync();
    expect(await run.result).toBe(code);
    openedAt(run.port, [115200]);
  });

  it.each([
    { name: "NetworkError", code: "PORT_IN_USE" },
    { name: "NotFoundError", code: "BOARD_NOT_FOUND" },
  ])("does not try another rate when opening fails with $name", async ({ name, code }) => {
    const { port, commands } = simulateBootloader();
    const open = vi.spyOn(port, "open").mockRejectedValue(new DOMException("", name));
    await expect(getUploader(nano).upload(port, nano, [artifact], vi.fn())).rejects.toMatchObject({ code });
    expect(open).toHaveBeenCalledOnce();
    expect(commands()).toEqual([]);
  });

  it("does not try another rate when the reset fails", async () => {
    const { port, commands } = simulateBootloader();
    vi.spyOn(port, "setSignals").mockRejectedValue(new DOMException("", "NetworkError"));
    await expect(getUploader(nano).upload(port, nano, [artifact], vi.fn())).rejects.toMatchObject({ code: "UPLOAD_INTERRUPTED" });
    openedAt(port, [115200]);
    expect(commands()).toEqual([]);
  });

  for (const stop of ["cancel", "unplug"] as const) {
    const act = (run: ReturnType<typeof start>) => { if (stop === "cancel") run.cancel.abort(); else run.port.disconnect(); };

    it.each([[1, [115200]], [2, [115200, 57600]]] as const)(
      `stops at once on ${stop} while waiting for a reply in attempt %i`, async (attempt, bauds) => {
        const run = start({ answersAt: NEVER });
        for (let i = 0; i < 1000 && run.commands().length < 12 * (attempt - 1) + 3; i++) await vi.advanceTimersByTimeAsync(10);
        expect(run.port.baudRates).toEqual([...bauds]);
        act(run);
        await vi.advanceTimersByTimeAsync(0); // No further waiting is needed.
        openedAt(run.port, [...bauds]);
        expect(await run.result).toBe("UPLOAD_INTERRUPTED");
        const sent = run.commands().length;
        await vi.runAllTimersAsync();
        expect(run.commands()).toHaveLength(sent);
        openedAt(run.port, [...bauds]);
      });

    it.each([
      { model: "Uno", target: board, bauds: [115200] },
      { model: "Nano", target: nano, bauds: [115200, 57600] },
    ])(`reports an interruption on ${stop} while $model closes its last attempt`, async ({ target, bauds }) => {
      const run = start({ answersAt: NEVER }, target);
      const close = run.port.close;
      run.port.close = async () => {
        await close.call(run.port);
        if (run.port.closeCount === bauds.length) act(run);
      };
      await vi.runAllTimersAsync();
      expect(await run.result).toBe("UPLOAD_INTERRUPTED");
      openedAt(run.port, bauds);
    });

    it(`does not reopen the port on ${stop} between attempts`, async () => {
      const run = start({ answersAt: 57600 });
      const close = run.port.close;
      run.port.close = async () => { await close.call(run.port); act(run); };
      await vi.runAllTimersAsync();
      expect(await run.result).toBe("UPLOAD_INTERRUPTED");
      openedAt(run.port, [115200]);
    });
  }

  it("falls back to 57600 when reading at 115200 only gives framing errors", async () => {
    const run = start({ answersAt: 57600, intercept: port => {
      if (port.baudRates.at(-1) !== 115200) return false;
      port.failRead("FramingError");
      return true;
    } });
    await vi.runAllTimersAsync();
    expect(await run.result).toBe("ok");
    openedAt(run.port, [115200, 57600]);
    expect(run.flash[pageSize]).toBe(0x2a);
  });

  it("recovers from one framing error at the same rate", async () => {
    let failed = false;
    const run = start({ intercept: port => {
      if (failed) return false;
      failed = true;
      port.failRead("FramingError");
      return true;
    } });
    await vi.runAllTimersAsync();
    expect(await run.result).toBe("ok");
    openedAt(run.port, [115200]);
    expect(run.commands().filter(command => command === CMD.GET_SYNC)).toHaveLength(2);
  });

  it("does not count a reply lost to a framing error as written", async () => {
    let packets = 0;
    const run = start({ intercept: port => {
      if (++packets !== 5) return false; // GET_SYNC, ENTER, READ_SIGN, LOAD_ADDRESS, PROG_PAGE
      port.failRead("FramingError");
      return true;
    } });
    await vi.runAllTimersAsync();
    expect(await run.result).toBe("UPLOAD_INTERRUPTED");
    expect(run.progress).not.toHaveBeenCalled();
    openedAt(run.port, [115200]);
  });

  it("stops at once on a NetworkError without trying another rate", async () => {
    const run = start({ intercept: port => { port.failRead("NetworkError"); return true; } });
    await vi.advanceTimersByTimeAsync(300); // Only the reset delay.
    expect(run.port.closeCount).toBe(1);
    expect(await run.result).toBe("UPLOAD_INTERRUPTED");
    await vi.runAllTimersAsync();
    openedAt(run.port, [115200]);
    expect(run.commands()).toEqual([CMD.GET_SYNC]);
  });

  it("does not reopen a port that failed to close", async () => {
    const run = start({ answersAt: 57600 });
    vi.spyOn(run.port, "close").mockRejectedValue(new DOMException("", "NetworkError"));
    await vi.runAllTimersAsync();
    expect(await run.result).toBe("UPLOAD_INTERRUPTED");
    expect(run.port.baudRates).toEqual([115200]);
  });

  it("keeps a finished upload successful when the port fails to close", async () => {
    const run = start({ answersAt: 115200 });
    vi.spyOn(run.port, "close").mockRejectedValue(new DOMException("", "NetworkError"));
    await vi.runAllTimersAsync();
    expect(await run.result).toBe("ok");
  });

  it("keeps the upload lease between attempts and then resumes the monitor", async () => {
    const { port } = simulateBootloader({ answersAt: 57600 });
    const ports = createPortManager(new TestSerial([port]), [nano]);
    await ports.choose();
    const monitor = createMonitor(ports);
    await monitor.start(9600);
    const events: string[] = [];
    ports.subscribe(event => { events.push(event.type); });
    const lease = await ports.acquire("upload");
    let refused: Promise<unknown> | undefined;
    const close = port.close;
    port.close = async () => {
      await close.call(port);
      refused ??= ports.acquire("monitor").catch(error => error.messageKey);
    };
    const uploading = getUploader(nano).upload(lease, nano, [artifact], () => { events.push("progress"); });
    await vi.runAllTimersAsync();
    await uploading;
    expect(await refused).toBe("serial.uploading");
    expect(events).toEqual(["monitor-paused", "released", "lease", ...new Array(4).fill("progress")]);
    await lease.release();
    expect(events.slice(-3)).toEqual(["released", "monitor-resumed", "lease"]);
    expect(port.baudRates).toEqual([9600, 115200, 57600, 9600]);
    await monitor.stop();
  });
});
