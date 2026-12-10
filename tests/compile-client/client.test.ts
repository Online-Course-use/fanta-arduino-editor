import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompileRequest, CompileSuccess } from "../../shared/compile-contract.js";
import { compile, compileFailureMessage, isCompileResponse } from "../../src/compile/client.js";

const request: CompileRequest = {
  boardId: "uno-r3", boardOptions: {}, warnings: "default",
  sketch: "Blink", files: [{ path: "Blink.ino", content: "void setup() {}" }],
};
const success: CompileSuccess = {
  status: "success", cached: false, uploader: "stk500v1", chip: "atmega328p",
  files: [{ name: "Blink.ino.hex", address: null, encoding: "utf8", data: ":00000001FF" }],
  size: { flash: [100, 32256], ram: [4, 2048] }, warnings: [], log: "",
};

function failure(code: string, status: number, rest: Record<string, unknown> = {}): Response {
  return Response.json({ status: "error", code, message: "原因", errors: [], log: "", ...rest }, { status });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("compile client", () => {
  it("returns background BUSY and expired-token responses after one attempt each", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(failure("BUSY", 503, { retryAfterSeconds: 2 }))
      .mockResolvedValueOnce(failure("TOKEN_EXPIRED", 401));
    vi.stubGlobal("fetch", fetch);
    const getToken = vi.fn(async () => "fixture");
    for (const code of ["BUSY", "TOKEN_EXPIRED"]) {
      await expect(compile(request, { getToken, retry: false })).resolves.toMatchObject({ code });
    }
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(getToken).not.toHaveBeenCalledWith(expect.objectContaining({ refresh: true }));
  });
  it("sends the compile token and request to the same-origin endpoint, refreshing once on expiry", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(failure("TOKEN_EXPIRED", 401))
      .mockResolvedValueOnce(Response.json(success));
    vi.stubGlobal("fetch", fetch);
    const getToken = vi.fn(async ({ refresh }: { refresh: boolean }) => refresh ? "replacement" : "original");

    await expect(compile(request, { getToken })).resolves.toEqual(success);
    expect(getToken.mock.calls.map(([options]) => options.refresh)).toEqual([false, true]);
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method, init.headers.Authorization, JSON.parse(init.body)]))
      .toEqual([
        ["/api/compile", "POST", "Bearer original", request],
        ["/api/compile", "POST", "Bearer replacement", request],
      ]);
  });

  it("does not refresh a second time or refresh invalid tokens", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(failure("TOKEN_EXPIRED", 401))
      .mockResolvedValueOnce(failure("TOKEN_EXPIRED", 401))
      .mockResolvedValueOnce(failure("INVALID_TOKEN", 401));
    vi.stubGlobal("fetch", fetch);
    const getToken = vi.fn(async () => "token");

    await expect(compile(request, { getToken })).resolves.toMatchObject({ code: "TOKEN_EXPIRED" });
    expect(getToken).toHaveBeenCalledTimes(2);
    await expect(compile(request, { getToken })).resolves.toMatchObject({ code: "INVALID_TOKEN" });
    expect(getToken).toHaveBeenCalledTimes(3);
  });

  it("backs off 500 then 1000 ms on 503 and stops after two retries", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => failure("BUSY", 503));
    vi.stubGlobal("fetch", fetch);
    const onBusy = vi.fn();
    const compiling = compile(request, { getToken: async () => "token", onBusy });

    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(499);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(501);
    await expect(compiling).resolves.toMatchObject({ code: "BUSY" });
    expect(onBusy.mock.calls).toEqual([[500], [1000]]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("cancels a pending busy retry without another request", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => new Response("temporary upstream error", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    const cancelled = expect(compile(request, { getToken: async () => "token", signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });

    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await cancelled;
    await vi.runAllTimersAsync();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reads 429 seconds from the body and surfaces timeout without retrying", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(failure("RATE_LIMITED", 429, { retryAfterSeconds: 42 }))
      .mockResolvedValueOnce(failure("TIMEOUT", 504));
    vi.stubGlobal("fetch", fetch);
    const opts = { getToken: async () => "token" };
    const limited = await compile(request, opts);
    const timeout = await compile(request, opts);
    expect(limited.status === "error" && compileFailureMessage(limited)).toContain("42 秒");
    expect(timeout.status === "error" && compileFailureMessage(timeout)).toBe("編譯時間過長，請再試一次。");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    [413, "TOO_LARGE", "草稿檔案（含檔名）最多 1 MB"],
    [504, "TIMEOUT", "編譯時間過長，請再試一次。"],
  ])("turns a non-JSON HTTP %i response into %s with an explanatory message", async (status, errorCode, message) => {
    const fetch = vi.fn(async () => new Response("<html>Gateway error</html>", { status }));
    vi.stubGlobal("fetch", fetch);

    const result = await compile(request, { getToken: async () => "token" });
    expect(result).toMatchObject({ status: "error", code: errorCode, errors: [], log: "" });
    expect(result.status === "error" && compileFailureMessage(result)).toContain(message);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves compiler diagnostics and rejects inconsistent or malformed contracts", async () => {
    const error = { file: "Blink.ino", line: 7, column: 2, severity: "error", message: "expected ';'" };
    const fetch = vi.fn()
      .mockResolvedValueOnce(failure("COMPILE_ERROR", 200, { errors: [error] }))
      .mockResolvedValueOnce(failure("RATE_LIMITED", 429))
      .mockResolvedValueOnce(new Response("oops", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const opts = { getToken: async () => "token" };
    await expect(compile(request, opts)).resolves.toMatchObject({ code: "COMPILE_ERROR", errors: [error] });
    await expect(compile(request, opts)).rejects.toThrow("回應格式不正確");
    await expect(compile(request, opts)).rejects.toThrow("回應格式不正確");
    expect(isCompileResponse({ ...success, size: { ram: [1, 2] } }, 200)).toBe(false);
    expect(isCompileResponse({ ...success, files: [{ ...success.files[0], encoding: "unknown" }] }, 200)).toBe(false);
    expect(isCompileResponse({ status: "error", code: "BUSY", message: "", log: "", errors: [] }, 500)).toBe(false);
    expect(isCompileResponse({ status: "error", code: "COMPILE_ERROR", message: "", log: "", errors: [] }, 200)).toBe(false);
  });
});
