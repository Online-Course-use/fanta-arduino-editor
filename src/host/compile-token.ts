import type { CompileToken, HostMessage } from "./protocol.js";
import type { HostBridge } from "./types.js";

// Accept a numeric JWT exp (seconds) as well as a JavaScript timestamp (milliseconds).
function expiryMs(token: CompileToken) {
  return token.expiresAt < 1e11 ? token.expiresAt * 1000 : token.expiresAt;
}

export function tokenRequests(send: (requestId: string) => void) {
  let cached: CompileToken | undefined;
  let pending: {
    id: string; promise: Promise<CompileToken>; resolve: (token: CompileToken) => void;
    reject: (reason: Error) => void; timer: ReturnType<typeof setTimeout>;
  } | undefined;
  function fail(message: string) {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.reject(new Error(message));
    pending = undefined;
  }
  return {
    get() {
      if (cached && expiryMs(cached) > Date.now() + 60_000) return Promise.resolve({ ...cached });
      if (pending) return pending.promise.then(token => ({ ...token }));
      const id = crypto.randomUUID();
      let resolve!: (value: CompileToken) => void;
      let reject!: (reason: Error) => void;
      const promise = new Promise<CompileToken>((ok, fail) => { resolve = ok; reject = fail; });
      const timer = setTimeout(() => fail("等待編譯權杖逾時。"), 10_000);
      pending = { id, promise, resolve, reject, timer };
      try { send(id); } catch { fail("無法向平台取得編譯權杖。"); }
      return promise.then(token => ({ ...token }));
    },
    reply(p: Extract<HostMessage, { type: "COMPILE_TOKEN" }>["payload"]) {
      if (!pending || pending.id !== p.requestId) return;
      if (!p.ok) return fail(p.message);
      if (expiryMs(p) <= Date.now()) return fail("編譯權杖已過期。");
      cached = { token: p.token, expiresAt: p.expiresAt };
      clearTimeout(pending.timer);
      pending.resolve(cached);
      pending = undefined;
    },
    rejectReply(id: string | undefined, message: string) {
      if (id && pending?.id === id) fail(message);
    },
    invalidate() { cached = undefined; },
    reset() {
      cached = undefined;
      fail("草稿已重新載入，請再試一次。");
    },
  };
}

// Keep the shared HostBridge interface unchanged. compile() passes refresh=true
// only after a TOKEN_EXPIRED response from the server.
export const tokenInvalidators = new WeakMap<HostBridge, () => void>();
export function createCompileTokenProvider(bridge: HostBridge) {
  return async ({ refresh, signal }: { refresh: boolean; signal?: AbortSignal }) => {
    signal?.throwIfAborted();
    if (refresh) tokenInvalidators.get(bridge)?.();
    const { token } = await bridge.compileToken();
    signal?.throwIfAborted();
    return token;
  };
}
