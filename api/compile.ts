import { waitUntil } from "@vercel/functions";
import { handleCompile } from "../compiler/handler.js";

// @vercel/functions 3.12.1 silently skips registration outside a request context.
const contextKey = Symbol.for("@vercel/request-context");
const runtime = globalThis as typeof globalThis & {
  [contextKey]?: { get?(): { waitUntil?: unknown } | undefined };
};

export default {
  fetch(request: Request) {
    const canDefer = typeof runtime[contextKey]?.get?.()?.waitUntil === "function";
    return handleCompile(request, canDefer ? waitUntil : undefined);
  },
};
