import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { requireConsent, signingKey, signToken } from "./sign-token.mjs";
import { inspectResponse } from "./inspect.mjs";

export const apiCodes = new Set(["COMPILE_ERROR", "INVALID_SKETCH", "UNKNOWN_BOARD", "LIBRARY_NOT_FOUND", "LIBRARY_NOT_AVAILABLE",
  "TOKEN_EXPIRED", "INVALID_TOKEN", "FORBIDDEN_ORIGIN", "METHOD_NOT_ALLOWED", "TOO_LARGE",
  "RATE_LIMITED", "INTERNAL_ERROR", "BUSY", "TIMEOUT"]);

export function sketch(index, source = `void setup() {}\nvoid loop() { delay(${index + 1}); }\n`) {
  const name = "Blink";
  const content = `// ${randomUUID()}\n${source}`;
  return { boardId: "uno-r3", boardOptions: {}, warnings: "default", sketch: name,
    files: [{ path: name + ".ino", content }] };
}

export function compileHeaders(env, bearer, origin) {
  const headers = { "Content-Type": "application/json" };
  if (bearer) headers.Authorization = "Bearer " + bearer;
  if (origin !== null) headers.Origin = origin;
  const bypass = env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
  if (bypass) headers["x-vercel-protection-bypass"] = bypass;
  return headers;
}

export async function createClient({
  args = process.argv.slice(2), env = process.env, fetcher = fetch, clock = () => performance.now(),
} = {}) {
  requireConsent(args);
  const url = new URL(env.ACCEPTANCE_COMPILE_URL);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash || url.pathname !== "/api/compile") {
    throw new Error("編譯端點格式不符。");
  }
  const key = await signingKey(env);
  function token(sub, overrides) { return signToken(key, sub, overrides); }

  async function send(body, bearer, origin = url.origin) {
    const headers = compileHeaders(env, bearer, origin);
    const payload = typeof body === "string" ? body : JSON.stringify(body);
    let status = 0;
    let code = "REQUEST_FAILED";
    let retrySeconds = null;
    let retryHeader = null;
    let cache = null;
    let durationMs;
    const start = clock();
    try {
      const response = await fetcher(url, { method: "POST", headers, body: payload,
        redirect: "error", signal: AbortSignal.timeout(120_000) });
      status = response.status;
      const marker = response.headers?.get("X-Compile-Cache");
      if (["hit", "joined", "miss"].includes(marker)) cache = marker;
      const raw = await response.text();
      durationMs = clock() - start;
      code = "INVALID_RESPONSE";
      const result = JSON.parse(raw);
      const issue = inspectResponse(result);
      if (issue) code = issue;
      else if (result?.status === "error" && apiCodes.has(result.code)) code = result.code;
      else if (status === 200 && result?.status === "success" &&
               Array.isArray(result.files) && result.files.some(f => f.name === body.sketch + ".ino.hex") &&
               typeof result.cached === "boolean") code = result.cached ? "CACHE_HIT" : "OK";
      if (code === "RATE_LIMITED") {
        const value = response.headers.get("retry-after");
        if (Number.isSafeInteger(result.retryAfterSeconds)) retrySeconds = result.retryAfterSeconds;
        if (value && /^\d{1,8}$/.test(value)) retryHeader = Number(value);
      }
    } catch {
      // Neither transport errors nor upstream bodies are safe to print.
    }
    return { status, code, durationMs: durationMs ?? clock() - start, retrySeconds, retryHeader, cache };
  }
  return { send, token };
}

export function row(index, reply, pass = reply.code === "OK") {
  return { index, status: reply.status, code: reply.code, ms: reply.durationMs, pass };
}

export async function cli(run) {
  try {
    const result = await run();
    console.log(JSON.stringify(result));
    if (result.verdict !== "PASS") process.exitCode = 1;
  } catch {
    console.error("驗收無法開始或完成。請檢查 --i-understand-cost、目標網址與測試私鑰。");
    process.exitCode = 1;
  }
}
