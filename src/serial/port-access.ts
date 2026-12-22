import type { PortLease } from "./port-manager.js";
import type { SerialPort } from "./types.js";

export type SerialErrorKey = "serial.unsupported" | "serial.noPort" | "serial.permissionDenied" |
  "serial.portBusy" | "serial.uploading" | "serial.disconnected" | "serial.monitorStopped" | "serial.ioError" | "serial.invalidBaud";

export class SerialError extends Error {
  constructor(readonly messageKey: SerialErrorKey) {
    super(messageKey);
    this.name = "SerialError";
  }
}

type Owner = PortLease["owner"];
export type ReleaseReason = "released" | "paused" | "disconnected" | "releaseAll";

const byPort = new WeakMap<SerialPort, PortAccess>();
const byLease = new WeakMap<PortLease, PortAccess>();

// A lease reserves a closed port. Its I/O owner opens it at the required baud
// and finishes closing its streams before the reservation can be reassigned.
export class PortAccess {
  readonly controller = new AbortController();
  private operation?: Promise<unknown>;

  constructor(readonly lease: PortLease) {
    byPort.set(lease.port, this);
    byLease.set(lease, this);
  }

  async run<T>(op: (port: SerialPort, signal: AbortSignal) => Promise<T>) {
    if (this.controller.signal.aborted) throw new SerialError("serial.noPort");
    if (this.operation) throw new SerialError("serial.portBusy");
    const result = op(this.lease.port, this.controller.signal);
    this.operation = result;
    try { return await result; }
    finally { this.operation = undefined; }
  }

  async close(reason: ReleaseReason) {
    this.controller.abort(reason);
    await this.operation?.catch(() => {});
    if (byPort.get(this.lease.port) === this) byPort.delete(this.lease.port);
  }
}

export function usePort<T>(
  target: PortLease | SerialPort, owner: Owner,
  op: (port: SerialPort, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const lease = "port" in target ? target : undefined;
  const port = "port" in target ? target.port : target;
  const access = lease ? byLease.get(lease) : byPort.get(port);
  if ((lease && lease.owner !== owner) || (access && access.lease.owner !== owner)) {
    return Promise.reject(new SerialError("serial.portBusy"));
  }
  return access ? access.run(op) : op(port, new AbortController().signal);
}
