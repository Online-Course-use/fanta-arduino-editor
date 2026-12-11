import type { BoardConfig } from "../../boards/index.js";
import { UploadError } from "../upload/errors.js";
import type { Serial, SerialPort } from "./types.js";
import { matchesUsb } from "./boards.js";

export interface BootloaderRequest {
  board: BoardConfig;
  deadline: number;
  signal: AbortSignal;
  choose(): Promise<void>;
}
export type BootloaderPrompt = (request: BootloaderRequest) => void;

export function eventPort(event: Event): SerialPort | undefined {
  const port = (event as Event & { port?: SerialPort }).port ?? event.target;
  return port && "getInfo" in port ? port as SerialPort : undefined;
}

// Polls, connect notifications and the native chooser share one deadline.
export function waitForPort(serial: Serial, matches: (port: SerialPort) => boolean, signal: AbortSignal,
  timeout: number, prompt?: { board: BoardConfig; app: SerialPort; show: BootloaderPrompt }): Promise<SerialPort | null> {
  if (signal.aborted) return Promise.resolve(null);
  const session = new AbortController();
  const deadline = performance.now() + timeout;
  return new Promise((resolve, reject) => {
    let polling = false;
    let picking = false;
    const valid = (port: SerialPort) => port.connected !== false && matches(port);
    function finish(port: SerialPort | null) {
      if (session.signal.aborted) return;
      session.abort();
      clearInterval(poll);
      clearTimeout(expiry);
      clearTimeout(show);
      serial.removeEventListener("connect", scan);
      signal.removeEventListener("abort", abort);
      resolve(port);
    }
    function abort() { finish(null); }
    async function scan() {
      if (polling || picking || session.signal.aborted) return;
      polling = true;
      try {
        const visible = (await serial.getPorts()).filter(port => port.connected !== false);
        if (prompt && visible.includes(prompt.app)) return;
        const candidates = visible.filter(matches);
        if (!picking && candidates.length === 1 && performance.now() < deadline) finish(candidates[0]);
      } catch { /* A later poll or explicit grant can still succeed. */ }
      finally { polling = false; }
    }
    async function choose() {
      if (!prompt || session.signal.aborted || picking || performance.now() >= deadline) return;
      const filters = prompt.board.bootloaderUsb!.map(([vid, pid]) =>
        ({ usbVendorId: parseInt(vid, 16), usbProductId: parseInt(pid, 16) }));
      picking = true;
      try {
        const port = await serial.requestPort({ filters });
        if (performance.now() < deadline && valid(port)) finish(port);
      } catch { /* The user may retry the chooser until expiry. */ }
      finally { picking = false; }
    }
    const poll = setInterval(() => void scan(), 100);
    const expiry = setTimeout(() => finish(null), timeout);
    const show = prompt && setTimeout(() => {
      try { prompt.show({ board: prompt.board, deadline, signal: session.signal, choose }); }
      catch { reject(new UploadError("UPLOAD_INTERRUPTED")); finish(null); }
    }, 1000);
    serial.addEventListener("connect", scan);
    signal.addEventListener("abort", abort, { once: true });
    void scan();
  });
}

export async function transferViaBootloader(serial: Serial, app: SerialPort, board: BoardConfig,
  before: ReadonlySet<SerialPort>, signal: AbortSignal, prompt: BootloaderPrompt,
  transfer: (port: SerialPort, signal: AbortSignal) => Promise<void>) {
  const ids = board.bootloaderUsb;
  if (!ids?.length) throw new UploadError("UNSUPPORTED_UPLOADER");
  await touch1200(app);
  const isBoot = (port: SerialPort) => port !== app && !before.has(port) && matchesUsb(port, ids);
  const boot = await waitForPort(serial, isBoot, signal, 8000, { board, app, show: prompt });
  if (signal.aborted) throw new UploadError("UPLOAD_INTERRUPTED");
  if (!boot) throw new UploadError("BOOTLOADER_TIMEOUT");
  const unplug = new AbortController();
  const disconnected = (event: Event) => { if (eventPort(event) === boot) unplug.abort(); };
  serial.addEventListener("disconnect", disconnected);
  try { await transfer(boot, AbortSignal.any([signal, unplug.signal])); }
  finally { serial.removeEventListener("disconnect", disconnected); }
}

async function touch1200(port: SerialPort) {
  try {
    await port.open({ baudRate: 1200, bufferSize: 255 });
  } catch (error) {
    if (error instanceof DOMException && ["InvalidStateError", "NetworkError"].includes(error.name)) {
      throw new UploadError("PORT_IN_USE");
    }
    throw new UploadError("BOARD_NOT_FOUND");
  }
  try {
    await port.setSignals({ dataTerminalReady: false, requestToSend: false });
  } catch (error) {
    // A reset may remove the application handle before the control transfer returns.
    if (port.connected !== false) throw error;
  } finally {
    await port.close().catch(error => { if (port.connected !== false) throw error; });
  }
}
