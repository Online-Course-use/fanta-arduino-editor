import type { BoardConfig } from "../../boards/index.js";
import { isCh340, matchesBoard } from "./boards.js";
import { PortAccess, SerialError, type ReleaseReason } from "./port-access.js";
import type { Serial, SerialPort } from "./types.js";

export { SerialError } from "./port-access.js";
export interface BoardGuess { boardId: string | null; certain: boolean }
export interface PortLease { port: SerialPort; owner: "monitor" | "upload"; release(): Promise<void> }
export interface PortEvent {
  type: "connected" | "disconnected" | "chosen" | "lease" | "released" | "monitor-paused" | "monitor-resumed";
  port?: SerialPort;
  owner?: string;
}
export interface PortManager {
  supported(): boolean;
  current(): SerialPort | null;
  choose(): Promise<SerialPort>;
  restore(): Promise<SerialPort | null>;
  identify(port: SerialPort): BoardGuess;
  rememberBoard(port: SerialPort, boardId: string): void;
  acquire(owner: "monitor" | "upload"): Promise<PortLease>;
  releaseAll(): Promise<void>;
  subscribe(listener: (e: PortEvent) => void): () => void;
}

function usbKey(port: SerialPort) {
  const { usbVendorId, usbProductId } = port.getInfo();
  return usbVendorId === undefined || usbProductId === undefined ? null :
    "fanta.serial.board." + [usbVendorId, usbProductId].map(id => id.toString(16).padStart(4, "0")).join(":");
}

export function createPortManager(serial: Serial | undefined, boards: readonly BoardConfig[]): PortManager {
  const listeners = new Set<(e: PortEvent) => void>();
  const remembered = new WeakMap<SerialPort, string>();
  let current: SerialPort | null = null;
  let active: PortAccess | undefined;
  let resume: SerialPort | null = null;
  let pendingUploads = 0;
  let generation = 0;
  let selection = 0;
  const handledDisconnects = new WeakSet<Event>();
  let queue = Promise.resolve();
  function serialize<T>(job: () => Promise<T>) {
    const result = queue.then(job);
    queue = result.then(() => {}, () => {});
    return result;
  }
  function emit(type: PortEvent["type"], port?: SerialPort, owner?: string) {
    return [...listeners].map(listener => listener({ type, port, owner }));
  }
  function identify(port: SerialPort): BoardGuess {
    const official = boards.find(board => matchesBoard(port, board));
    if (official) return { boardId: official.id, certain: true };
    let id = remembered.get(port);
    const key = usbKey(port);
    try { if (!id && key) id = localStorage.getItem(key) ?? undefined; } catch { /* session-only */ }
    if (id && boards.some(board => board.id === id)) return { boardId: id, certain: true };
    return { boardId: isCh340(port) ? boards.find(board => board.id === "uno-r3")?.id ?? null : null, certain: false };
  }
  async function releaseActive(reason: ReleaseReason) {
    if (!active) return;
    const { port, owner } = active.lease;
    await active.close(reason);
    active = undefined;
    emit("released", port, owner);
  }
  function releaseAll(reason: ReleaseReason = "releaseAll") {
    ++generation;
    ++selection;
    resume = null;
    const port = current ?? undefined;
    // No owner denotes the entire session, including a suspended monitor.
    emit("released", port);
    return serialize(() => releaseActive(reason));
  }
  function onDisconnect(event: Event) {
    if (handledDisconnects.has(event)) return;
    const port = eventPort(event);
    if (!port) return;
    handledDisconnects.add(event);
    if (port === current) {
      current.removeEventListener("disconnect", onDisconnect);
      current = null;
      emit("disconnected", port);
      void releaseAll("disconnected");
    } else if (event.currentTarget === serial) {
      emit("disconnected", port);
    }
  }
  function select(port: SerialPort) {
    if (port.connected === false) throw new SerialError("serial.disconnected");
    if (current !== port) {
      current?.removeEventListener("disconnect", onDisconnect);
      current = port;
      port.addEventListener("disconnect", onDisconnect);
      emit("chosen", port);
    }
    return port;
  }
  // Modern Web Serial dispatches a bubbling event on the port. Older
  // implementations provide SerialConnectionEvent.port on navigator.serial.
  function eventPort(event: Event): SerialPort | undefined {
    const port = (event as Event & { port?: SerialPort }).port ?? event.target;
    return port && "getInfo" in port ? port as SerialPort : undefined;
  }
  serial?.addEventListener("connect", event => {
    const port = eventPort(event);
    if (port) emit("connected", port);
  });
  serial?.addEventListener("disconnect", onDisconnect);

  return {
    supported: () => Boolean(serial),
    current: () => current,
    async choose() {
      if (!serial) throw new SerialError("serial.unsupported");
      const ticket = ++selection;
      let port: SerialPort;
      try {
        // Supplying VID/PID filters would hide other USB-to-serial adapters.
        port = await serial.requestPort();
      } catch (error) {
        const denied = error instanceof DOMException && ["SecurityError", "NotAllowedError"].includes(error.name);
        throw new SerialError(denied ? "serial.permissionDenied" : "serial.noPort");
      }
      if (selection !== ticket) throw new SerialError("serial.noPort");
      if (port !== current && current) {
        const closing = releaseAll();
        const switching = selection;
        await closing;
        if (selection !== switching) throw new SerialError("serial.noPort");
      }
      return select(port);
    },
    async restore() {
      if (!serial || current) return current;
      const ticket = selection;
      let permitted: SerialPort[];
      try { permitted = await serial.getPorts(); }
      catch { throw new SerialError("serial.permissionDenied"); }
      if (ticket !== selection || current) return current;
      const matches = permitted.filter(port => port.connected !== false && identify(port).certain);
      return matches.length === 1 ? select(matches[0]) : null;
    },
    identify,
    rememberBoard(port, boardId) {
      if (!boards.some(board => board.id === boardId)) return;
      remembered.set(port, boardId);
      const key = usbKey(port);
      try { if (key) localStorage.setItem(key, boardId); } catch { /* session-only */ }
    },
    async acquire(owner) {
      const ticket = generation;
      const port = current;
      if (owner === "upload") pendingUploads++;
      return serialize(async () => {
        if (owner === "upload") pendingUploads--;
        if (!serial) throw new SerialError("serial.unsupported");
        if (ticket !== generation || !port || port !== current || port.connected === false) throw new SerialError("serial.noPort");
        if (active) {
          if (owner !== "upload" || active.lease.owner !== "monitor") throw new SerialError("serial.portBusy");
          resume = port;
          emit("monitor-paused", port, "monitor");
          await releaseActive("paused");
          if (ticket !== generation) throw new SerialError("serial.noPort");
        }
        const lease: PortLease = {
          port, owner,
          async release() {
            const restart = await serialize(async () => {
              if (active?.lease !== lease) return false;
              await releaseActive("released");
              return owner === "upload" && resume === port && !pendingUploads;
            });
            if (restart && generation === ticket && current === port && !active && !pendingUploads) {
              await Promise.all(emit("monitor-resumed", port, "monitor"));
              if (!active && !pendingUploads) resume = null;
            }
          },
        };
        if (owner === "monitor") resume = null;
        active = new PortAccess(lease);
        emit("lease", port, owner);
        return lease;
      });
    },
    releaseAll: () => releaseAll(),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
