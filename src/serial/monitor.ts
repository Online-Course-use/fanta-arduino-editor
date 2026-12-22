import { SerialError, usePort, type SerialErrorKey } from "./port-access.js";
import type { PortLease, PortManager } from "./port-manager.js";
import type { SerialPort } from "./types.js";

export const BAUD_RATES: readonly number[] = [
  300, 600, 750, 1200, 2400, 4800, 9600, 19200, 31250, 38400, 57600, 74880,
  115200, 230400, 250000, 460800, 500000, 921600, 1000000, 2000000,
];
export type LineEnding = "none" | "nl" | "cr" | "nlcr";
const endings = { none: "", nl: "\n", cr: "\r", nlcr: "\r\n" } as const;
export type MonitorState = "stopped" | "running" | "paused" | "error";
export interface MonitorSession {
  start(baud: number): Promise<void>;
  stop(): Promise<void>;
  send(text: string, ending: LineEnding): Promise<void>;
  setBaud(baud: number): Promise<void>;
  onData(listener: (text: string) => void): () => void;
  onState(listener: (s: MonitorState, detail?: string) => void): () => void;
}

function serialError(error: unknown, port?: SerialPort, opening = false): SerialError {
  if (error instanceof SerialError) return error;
  if (port?.connected === false || (error instanceof DOMException && error.name === "NotFoundError")) {
    return new SerialError("serial.disconnected");
  }
  if (opening && error instanceof DOMException && ["InvalidStateError", "NetworkError"].includes(error.name)) {
    return new SerialError("serial.portBusy");
  }
  return new SerialError("serial.ioError");
}

type Writer = WritableStreamDefaultWriter<Uint8Array>;

async function readPort(
  port: SerialPort, baudRate: number, signal: AbortSignal, assertDtr: boolean,
  running: (writer: Writer) => void, data: (text: string) => void,
) {
  try { await port.open({ baudRate, bufferSize: 4096 }); }
  catch (error) { throw serialError(error, port, true); }

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let writer: Writer | undefined;
  let cancelled: Promise<unknown> | undefined;
  function cancel() {
    cancelled ??= Promise.allSettled([reader?.cancel(), writer?.abort()]);
  }
  try {
    if (signal.aborted) return;
    if (assertDtr) await port.setSignals({ dataTerminalReady: true, requestToSend: false });
    if (signal.aborted) return;
    if (!port.readable || !port.writable) throw new SerialError("serial.disconnected");
    reader = port.readable.getReader();
    writer = port.writable.getWriter();
    signal.addEventListener("abort", cancel, { once: true });
    const decoder = new TextDecoder();
    running(writer);
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      data(decoder.decode(value, { stream: true }));
    }
    data(decoder.decode());
    if (!signal.aborted) throw serialError(undefined, port);
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    await cancelled;
    reader?.releaseLock();
    writer?.releaseLock();
    await port.close();
  }
}

export function createMonitor(ports: PortManager): MonitorSession {
  const dataListeners = new Set<(text: string) => void>();
  const stateListeners = new Set<(s: MonitorState, detail?: string) => void>();
  let state: MonitorState = "stopped";
  let detail: SerialErrorKey | undefined;
  let baud = 9600;
  let wanted = false;
  let intent = 0;
  let selected: SerialPort | null = null;
  let lease: PortLease | undefined;
  let reading: { stop: AbortController; done: Promise<void> } | undefined;
  let writer: Writer | undefined;
  let queue = Promise.resolve();
  function serialize(job: () => Promise<void>) {
    const result = queue.then(job);
    queue = result.catch(() => {});
    return result;
  }
  function notify(next: MonitorState, key?: SerialErrorKey) {
    // Every newly opened reader begins a fresh stream, including baud-rate changes.
    if (next !== "running" && next === state && detail === key) return;
    state = next;
    detail = key;
    for (const listener of stateListeners) listener(next, key);
  }
  function publish(text: string) {
    if (text) for (const listener of dataListeners) listener(text);
  }
  function cancelIntent() {
    intent++;
    wanted = false;
    selected = null;
    writer = undefined;
  }
  async function close() {
    const previous = lease;
    const connection = reading;
    lease = undefined;
    reading = undefined;
    writer = undefined;
    connection?.stop.abort();
    await connection?.done.catch(() => {});
    await previous?.release();
  }
  async function open(ticket: number, resuming = false) {
    if (!wanted || ticket !== intent) return;
    try {
      const next = await ports.acquire("monitor");
      if (!wanted || ticket !== intent) { await next.release(); return; }
      lease = next;
      selected = next.port;
      await new Promise<void>((ready, failed) => {
        const stop = new AbortController();
        let reservation: AbortSignal | undefined;
        const done = usePort(next, "monitor", (port, signal) => {
          reservation = signal;
          const leonardo = ports.identify(port).boardId === "leonardo";
          return readPort(port, baud, AbortSignal.any([signal, stop.signal]), leonardo, stream => {
            if (wanted && ticket === intent) {
              writer = stream;
              notify("running");
            }
            ready();
          }, publish);
        });
        reading = { stop, done };
        void done.then(() => ready(), async error => {
          // Only the current session can publish a transport fault. A concurrent
          // pause, stop or unplug already published its own state.
          if (lease !== next || !wanted || ticket !== intent || reservation?.aborted ||
              (!reservation && state === "paused")) { ready(); return; }
          const failure = serialError(error, next.port);
          cancelIntent();
          notify("error", failure.messageKey);
          await close();
          failed(failure);
        });
      });
    } catch (error) {
      const failure = serialError(error, selected ?? undefined);
      if (resuming && ["serial.portBusy", "serial.uploading"].includes(failure.messageKey) && state === "paused" && wanted) return;
      if (wanted && ticket === intent) {
        cancelIntent();
        notify("error", failure.messageKey);
      }
      throw failure;
    }
  }
  function validBaud(rate: number) {
    if (!BAUD_RATES.includes(rate)) throw new SerialError("serial.invalidBaud");
  }
  async function changeBaud(rate: number) {
    validBaud(rate);
    if (rate === baud) return;
    baud = rate;
    if (!wanted || state === "paused") return;
    const ticket = intent;
    await close();
    if (!paused()) await open(ticket);
  }
  function paused() { return state === "paused"; }

  ports.subscribe(event => {
    if (event.type === "released" && event.owner === undefined) {
      if (wanted) { cancelIntent(); notify("stopped"); }
      return;
    }
    if (!wanted) return;
    if (state === "paused" && event.type === "monitor-resumed" && event.port === ports.current()) {
      const ticket = intent;
      return serialize(() => open(ticket, true)).catch(() => { /* open publishes the error */ });
    }
    if (selected !== event.port) return;
    switch (event.type) {
      case "disconnected":
        cancelIntent();
        notify("error", "serial.disconnected");
        break;
      case "monitor-paused":
        writer = undefined;
        notify("paused");
        break;
    }
  });

  return {
    async start(rate) {
      validBaud(rate);
      if (wanted) return serialize(() => changeBaud(rate));
      wanted = true;
      selected = ports.current();
      baud = rate;
      const ticket = ++intent;
      return serialize(() => open(ticket));
    },
    stop() {
      cancelIntent();
      notify("stopped");
      return serialize(close);
    },
    setBaud(rate) { return serialize(() => changeBaud(rate)); },
    async send(text, ending) {
      const stream = writer;
      if (state !== "running" || !stream) throw new SerialError("serial.monitorStopped");
      try { await stream.write(new TextEncoder().encode(text + endings[ending])); }
      catch (error) {
        const failure = serialError(error, selected ?? undefined);
        if (writer === stream) {
          cancelIntent();
          notify("error", failure.messageKey);
          await serialize(close);
        }
        throw failure;
      }
    },
    onData(listener) {
      dataListeners.add(listener);
      return () => { dataListeners.delete(listener); };
    },
    onState(listener) {
      stateListeners.add(listener);
      return () => { stateListeners.delete(listener); };
    },
  };
}
