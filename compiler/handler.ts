import { getBoard } from "../boards/index.js";
import {
  COMPILE_ERROR_HTTP_STATUS,
  type CompileFailure,
  type CompileResponse,
  type CompileWarnings,
  type SketchFile,
} from "../shared/compile-contract.js";
import { validateSketch } from "../shared/sketch-rules.js";
import { cachedCompile, fingerprint, redisCompileCache, type CompileCache } from "./compile-cache.js";
import { createLocalRunner } from "./local-runner.js";
import { readAvailableLibraries } from "./library-policy.js";
import { parseCompileOutput } from "./parse-output.js";
import { CompileProblem } from "./problem.js";
import { configuredRateLimiter, type CompileRateLimiter } from "./rate-limit.js";
import { compileRedis } from "./redis.js";
import type { CompileRunner, DeferCleanup } from "./runner.js";
import { createSandboxRunner } from "./sandbox-runner.js";
import { verifyCompileToken } from "./token.js";
import { CompileTiming } from "./timing.js";

export const MAX_COMPILE_BODY_BYTES = 4 * 1024 * 1024;
const warningLevels = new Set(["none", "default", "more", "all"]);
const requestKeys = new Set(["boardId", "boardOptions", "warnings", "sketch", "files"]);

async function readBody(request: Request): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) throw new CompileProblem("INVALID_SKETCH");
    if (Number(length) > MAX_COMPILE_BODY_BYTES) throw new CompileProblem("TOO_LARGE");
  }

  const reader = request.body?.getReader();
  if (!reader) throw new CompileProblem("INVALID_SKETCH");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = Buffer.allocUnsafe(8 * 1024);
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const end = bytes + value.byteLength;
      if (end > MAX_COMPILE_BODY_BYTES) throw new CompileProblem("TOO_LARGE");
      if (end > buffer.byteLength) {
        const capacity = Math.min(MAX_COMPILE_BODY_BYTES, Math.max(end, buffer.byteLength * 2));
        const next = Buffer.allocUnsafe(capacity);
        buffer.copy(next, 0, 0, bytes);
        buffer = next;
      }
      buffer.set(value, bytes);
      bytes = end;
    }
    return JSON.parse(decoder.decode(buffer.subarray(0, bytes))) as unknown;
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof CompileProblem) throw error;
    throw new CompileProblem("INVALID_SKETCH");
  } finally {
    reader.releaseLock();
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateOrigin(request: Request, allowed: string | undefined): void {
  const origin = request.headers.get("origin");
  if (!origin || origin === "null") throw new CompileProblem("FORBIDDEN_ORIGIN");
  if (origin === new URL(request.url).origin) return;
  if (allowed?.split(",").some((entry) => entry.trim() === origin && /^https?:\/\//.test(origin))) return;
  throw new CompileProblem("FORBIDDEN_ORIGIN");
}

function reply(body: CompileResponse, cache?: string): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (cache && (body.status === "success" || body.code === "COMPILE_ERROR")) headers.set("X-Compile-Cache", cache);
  if (body.status === "error" && body.retryAfterSeconds !== undefined) {
    headers.set("Retry-After", String(body.retryAfterSeconds));
  }
  if (body.status === "error" && body.code === "METHOD_NOT_ALLOWED") headers.set("Allow", "POST");
  const status = body.status === "success" ? 200 : COMPILE_ERROR_HTTP_STATUS[body.code];
  return Response.json(body, { status, headers });
}

function errorReply(error: CompileProblem): Response {
  const body: CompileFailure = { status: "error", code: error.code, message: error.message, errors: [], log: "" };
  if (body.code === "BUSY") body.retryAfterSeconds = 2;
  return reply(body);
}

export function createCompileHandler({
  env,
  limit,
  run,
  cache,
}: {
  env: NodeJS.ProcessEnv;
  limit: CompileRateLimiter;
  run: CompileRunner;
  cache?: { image: string; store: CompileCache };
}): (request: Request, deferCleanup?: DeferCleanup) => Promise<Response> {
  const handle = async (request: Request, timing: CompileTiming, deferCleanup?: DeferCleanup) => {
    if (request.method !== "POST") return errorReply(new CompileProblem("METHOD_NOT_ALLOWED"));

    try {
      const sub = await verifyCompileToken(request.headers.get("authorization"), env.VITE_TOKEN_PUBLIC_KEY);
      validateOrigin(request, env.COMPILE_ALLOWED_ORIGINS);

      const body = await readBody(request);
      if (
        !record(body) || Object.keys(body).some((key) => !requestKeys.has(key)) ||
        typeof body.boardId !== "string" || typeof body.sketch !== "string" ||
        !record(body.boardOptions) || Object.keys(body.boardOptions).length !== 0 ||
        typeof body.warnings !== "string" || !warningLevels.has(body.warnings)
      ) {
        throw new CompileProblem("INVALID_SKETCH");
      }

      const validation = validateSketch(body.sketch, body.files);
      if (!validation.ok) throw new CompileProblem(validation.code, validation.message);
      const board = getBoard(body.boardId);
      if (!board?.verified) throw new CompileProblem("UNKNOWN_BOARD");

      // validateSketch has checked each entry. Copy the protocol fields only.
      const files = (body.files as SketchFile[]).map(({ path, content }) => ({ path, content }));
      const metadata = files.find((file) => file.path === "sketch.yaml");
      const language = request.headers.get("Accept-Language");
      const libraries = metadata ? readAvailableLibraries(metadata.content, language, board) : [];
      const input = {
        sketch: body.sketch,
        board,
        warnings: body.warnings as CompileWarnings,
        files: files.filter((file) => file.path !== "sketch.yaml"),
        libraries,
      };

      const key = cache ? fingerprint(cache.image, input, body.boardOptions) : "";
      const result = await cachedCompile(cache?.store, key, async () => {
        let refund: (() => Promise<void>) | undefined;
        const retryAfterSeconds = await limit(sub, (release) => { refund = release; });
        if (retryAfterSeconds !== null) {
          return {
            status: "error", code: "RATE_LIMITED", message: "編譯次數已達上限，請稍後再試。",
            retryAfterSeconds, errors: [], log: "",
          };
        }
        try {
          return parseCompileOutput(input, await run(input, timing, deferCleanup), language);
        } catch (error) {
          if (error instanceof CompileProblem && error.code === "BUSY") {
            await refund?.().catch(() => {}); // Redis reservations also expire after one minute.
          }
          throw error;
        }
      });
      return reply(result.body, result.cache);
    } catch (error) {
      return errorReply(error instanceof CompileProblem ? error : new CompileProblem("INTERNAL_ERROR"));
    }
  };

  return async (request, deferCleanup) => {
    const timing = new CompileTiming();
    const response = await handle(request, timing, deferCleanup);
    const value = timing.header();
    // COMPILE_ERROR is an HTTP 200 response under the compile contract.
    if (response.ok) response.headers.set("Server-Timing", value);
    console.log(value);
    return response;
  };
}

let defaultHandler: ReturnType<typeof createCompileHandler> | undefined;

function configureHandler() {
  const redis = compileRedis(process.env);
  const mode = process.env.COMPILE_RUNNER ?? "sandbox";
  const image = process.env.SANDBOX_IMAGE;
  return createCompileHandler({
    env: process.env,
    limit: configuredRateLimiter(process.env, redis),
    cache: redis && image && mode === "sandbox" ? { image, store: redisCompileCache(redis) } : undefined,
    run: (input, timing, deferCleanup) => {
      if (mode === "local") return createLocalRunner(process.env)(input);
      if (mode === "sandbox") return createSandboxRunner(image)(input, timing, deferCleanup);
      throw new CompileProblem("INTERNAL_ERROR");
    },
  });
}

export function handleCompile(request: Request, deferCleanup?: DeferCleanup): Promise<Response> {
  defaultHandler ??= configureHandler();
  return defaultHandler(request, deferCleanup);
}
