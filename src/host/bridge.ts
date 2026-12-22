import { sketchToZip, zipToSketch } from "../sketch/zip.js";
import { allowedParentOrigin } from "./config.js";
import { tokenInvalidators, tokenRequests } from "./compile-token.js";
import { CLASSWORK, envelope, parseHostMessage, PROTOCOL_VERSION } from "./protocol.js";
import type { ProtocolErrorCode } from "./protocol.js";
import { createTokenVerifier } from "./token.js";
import type { HostBridge, HostHandlers } from "./types.js";
import { version } from "../../package.json";

type ParentPort = Pick<Window, "postMessage">;
interface Connection {
  parent: ParentPort;
  origin: string;
  verify: ReturnType<typeof createTokenVerifier>;
  listen: (receive: (event: Pick<MessageEvent, "source" | "origin" | "data">) => void) => void;
}

export function connectHost(handlers: HostHandlers, { parent, origin, verify, listen }: Connection): HostBridge {
  let loaded = false;
  let readonly = true;
  let generation = 0;
  let lastChange = -Infinity;
  let trailing: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();

  function post(type: string, payload: object, transfer: Transferable[] = []) {
    parent.postMessage(envelope(type, payload), { targetOrigin: origin, transfer });
  }
  function fail(code: ProtocolErrorCode, message: string, requestId?: string) {
    post("ERROR", { code, message, ...(requestId ? { requestId } : {}) });
  }
  function cancelChange() {
    clearTimeout(trailing);
    trailing = undefined;
  }
  function sendChange() {
    trailing = undefined;
    lastChange = Date.now();
    post("PROJECT_CHANGED", { changedAt: new Date(lastChange).toISOString() });
  }
  const tokens = tokenRequests(requestId => post("REQUEST_COMPILE_TOKEN", { requestId }));

  handlers.setReadonly(true);
  listen(event => {
    if (event.source !== parent || event.origin !== origin) return;
    const parsed = parseHostMessage(event.data);
    if (parsed.kind === "foreign") return;
    if (parsed.kind === "error") {
      tokens.rejectReply(parsed.requestId, parsed.message);
      fail(parsed.code, parsed.message, parsed.requestId);
      return;
    }
    const msg = parsed.message;
    if (msg.type === "COMPILE_TOKEN") return tokens.reply(msg.payload);
    if (msg.type === "LOAD_PROJECT") {
      generation++;
      loaded = false;
      // A refresh of the same sketch must not break a compile that is waiting for its token.
      if (!msg.payload.preserveView) tokens.reset();
      cancelChange();
      lastChange = -Infinity;
    }
    const mine = generation;
    // Keep reads and controls in wire order while ES256 verification is pending.
    queue = queue.then(async () => {
      switch (msg.type) {
        case "LOAD_PROJECT": {
          const { requestId, token, project, preserveView = false } = msg.payload;
          if (mine !== generation) return fail("LOAD_FAILED", "草稿載入已被取代。", requestId);
          const verdict = await verify(token);
          if (mine !== generation) return fail("LOAD_FAILED", "草稿載入已被取代。", requestId);
          if (verdict !== "valid") {
            readonly = true;
            tokens.reset();
            handlers.loadProject(null, { readonly, preserveView: false });
            return fail("INVALID_TOKEN", verdict === "expired" ? "嵌入權杖已過期。" : "嵌入權杖無效。", requestId);
          }
          try {
            const sketch = project === null ? null : zipToSketch(new Uint8Array(project));
            readonly = msg.payload.readonly;
            handlers.loadProject(sketch, { readonly, preserveView });
          } catch {
            readonly = true;
            tokens.reset();
            handlers.loadProject(null, { readonly, preserveView: false });
            return fail("LOAD_FAILED", "無法載入草稿。", requestId);
          }
          loaded = true;
          post("PROJECT_LOADED", { requestId, project_type: CLASSWORK });
          break;
        }
        case "REQUEST_SNAPSHOT": {
          const { requestId } = msg.payload;
          if (!loaded) return fail("SNAPSHOT_FAILED", "尚未載入草稿。", requestId);
          const project = Uint8Array.from(sketchToZip(handlers.snapshot())).buffer;
          // The snapshot already contains this edit. Report it first so the host does not count it as newer.
          if (trailing !== undefined) { cancelChange(); sendChange(); }
          post("SNAPSHOT_RESULT", { requestId, project_type: CLASSWORK, project, sizeBytes: project.byteLength, ok: true }, [project]);
          break;
        }
        case "SET_READONLY":
          if (loaded) {
            readonly = msg.payload.readonly;
            if (readonly) cancelChange();
            handlers.setReadonly(readonly);
          }
          break;
        case "SAVE_STATE": handlers.saveState(msg.payload); break;
        case "SET_VISIBLE": handlers.setVisible(msg.payload.visible); break;
      }
    }).catch(() => {
      if (msg.type === "LOAD_PROJECT") fail("LOAD_FAILED", "無法載入草稿。", msg.payload.requestId);
      else if (msg.type === "REQUEST_SNAPSHOT") fail("SNAPSHOT_FAILED", "無法取得草稿。", msg.payload.requestId);
      else fail("EDITOR_CRASHED", "程式碼編輯器無法處理平台訊息。");
    });
  });

  const bridge: HostBridge = {
    embedded: true,
    parentOriginRejected: false,
    notifyChanged() {
      if (!loaded || readonly) return;
      const wait = lastChange + 1000 - Date.now();
      if (wait <= 0) { cancelChange(); sendChange(); }
      else trailing ??= setTimeout(sendChange, wait);
    },
    requestSave() {
      if (loaded && !readonly) post("REQUEST_SAVE", {});
    },
    async compileToken() {
      if (!loaded) await queue; // A refresh may be in progress.
      if (!loaded) throw new Error("尚未載入平台草稿。");
      return tokens.get();
    },
  };
  tokenInvalidators.set(bridge, tokens.invalidate);
  post("READY", { protocolVersion: PROTOCOL_VERSION, editorVersion: version });
  return bridge;
}

export function startHost(handlers: HostHandlers): HostBridge {
  const embedded = window.parent !== window;
  const origin = embedded && allowedParentOrigin(location.ancestorOrigins, document.referrer,
    import.meta.env.VITE_ALLOWED_ORIGINS ?? "");
  if (!origin) {
    if (embedded) handlers.setReadonly(true);
    return {
      embedded, parentOriginRejected: embedded, notifyChanged() {}, requestSave() {},
      async compileToken() { throw new Error("請從授權的平台開啟程式碼編輯器。"); },
    };
  }
  return connectHost(handlers, {
    parent: window.parent, origin, verify: createTokenVerifier(import.meta.env.VITE_TOKEN_PUBLIC_KEY ?? ""),
    listen: receive => window.addEventListener("message", receive),
  });
}
