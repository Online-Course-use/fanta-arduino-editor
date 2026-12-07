import type { SaveState } from "./types.js";

export const PROTOCOL_VERSION = "1.3";
export const CLASSWORK = "classwork";
export interface CompileToken { token: string; expiresAt: number }

type Load = { requestId: string; token: string; project_type: "classwork"; project: ArrayBuffer | null;
  readonly: boolean; preserveView?: boolean };
type Snapshot = { requestId: string; project_type: "classwork"; reason: "manual" | "autosave" | "submit" };
type TokenReply = { requestId: string } & ({ ok: true } & CompileToken | { ok: false; message: string });

type Payloads = {
  LOAD_PROJECT: Load;
  REQUEST_SNAPSHOT: Snapshot;
  SET_READONLY: { readonly: boolean };
  SET_VISIBLE: { visible: boolean };
  SAVE_STATE: SaveState;
  COMPILE_TOKEN: TokenReply;
};
export type HostMessage = {
  [K in keyof Payloads]: { protocolVersion: string; type: K; payload: Payloads[K] }
}[keyof Payloads];

export type ProtocolErrorCode = "INVALID_MESSAGE" | "PROTOCOL_MISMATCH" | "LOAD_FAILED" | "INVALID_TOKEN" |
  "SNAPSHOT_FAILED" | "EDITOR_CRASHED";

export function envelope<T extends string, P>(type: T, payload: P) {
  return { protocolVersion: PROTOCOL_VERSION, type, payload };
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

type ParseResult = { kind: "foreign" } | { kind: "ok"; message: HostMessage } |
  { kind: "error"; code: ProtocolErrorCode; message: string; requestId?: string };

export function parseHostMessage(data: unknown): ParseResult {
  if (!record(data) || !("protocolVersion" in data)) return { kind: "foreign" };
  const p = data.payload;
  const requestId = record(p) && nonempty(p.requestId) ? p.requestId : undefined;
  const invalid: ParseResult = { kind: "error", code: "INVALID_MESSAGE", message: "平台訊息格式不正確。", requestId };
  if (typeof data.protocolVersion !== "string" || typeof data.type !== "string") return invalid;
  if (data.protocolVersion.split(".")[0] !== PROTOCOL_VERSION.split(".")[0]) {
    return { kind: "error", code: "PROTOCOL_MISMATCH", message: "平台與編輯器的協定版本不相容。", requestId };
  }
  if (!record(p)) return invalid;
  switch (data.type) {
    case "LOAD_PROJECT":
      if (!requestId || p.project_type !== CLASSWORK || !nonempty(p.token) ||
          (p.project !== null && !(p.project instanceof ArrayBuffer)) || typeof p.readonly !== "boolean" ||
          (p.preserveView !== undefined && typeof p.preserveView !== "boolean")) return invalid;
      break;
    case "REQUEST_SNAPSHOT":
      if (!requestId || p.project_type !== CLASSWORK || typeof p.reason !== "string" ||
          !["manual", "autosave", "submit"].includes(p.reason)) return invalid;
      break;
    case "SET_READONLY":
      if ("requestId" in p || typeof p.readonly !== "boolean") return invalid;
      break;
    case "SET_VISIBLE":
      if ("requestId" in p || typeof p.visible !== "boolean") return invalid;
      break;
    case "SAVE_STATE":
      if ("requestId" in p || typeof p.state !== "string" || !["dirty", "saving", "saved", "error", "disabled"].includes(p.state) ||
          (p.at !== undefined && typeof p.at !== "string") ||
          (p.message !== undefined && typeof p.message !== "string")) return invalid;
      break;
    case "COMPILE_TOKEN":
      if (!requestId || (p.ok !== true && p.ok !== false)) return invalid;
      if (p.ok && (!nonempty(p.token) || typeof p.expiresAt !== "number" || !Number.isSafeInteger(p.expiresAt))) return invalid;
      if (!p.ok && !nonempty(p.message)) return invalid;
      break;
    default:
      return invalid;
  }
  return { kind: "ok", message: data as HostMessage };
}
