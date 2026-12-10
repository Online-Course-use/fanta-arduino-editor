import { afterEach, expect, it, vi } from "vitest";
import { configuredRateLimiter, createCompileRateLimiter } from "../../compiler/rate-limit.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("limits a subject to ten requests per minute and resets after the window", async () => {
  let now = 0;
  const limit = createCompileRateLimiter(undefined, () => now);
  expect(await Promise.all(Array.from({ length: 10 }, () => limit("a")))).toEqual(Array(10).fill(null));
  now = 5_100;
  expect(await limit("a")).toBe(55);
  expect(await limit("b")).toBeNull();
  now = 60_000;
  expect(await limit("a")).toBeNull();
});

it("uses Redis counts and rounds remaining seconds up", async () => {
  const counter = vi.fn().mockResolvedValueOnce([10, 60_000]).mockResolvedValueOnce([11, 1001]);
  const limit = createCompileRateLimiter(counter);
  expect(await limit("private pseudonym")).toBeNull();
  expect(await limit("private pseudonym")).toBe(2);
  expect(counter).toHaveBeenCalledWith(expect.stringMatching(/^arduino:compile:rate:v2:[a-f0-9]{64}$/));
});

it("falls back to a local limit and emits a single fixed warning per outage", async () => {
  const counter = vi.fn().mockRejectedValue(new Error("private exception"));
  const limit = createCompileRateLimiter(counter);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (let i = 0; i < 10; i += 1) expect(await limit("private pseudonym")).toBeNull();
    expect(await limit("private pseudonym")).toBe(60);
    expect(warn).toHaveBeenCalledExactlyOnceWith("編譯限流無法使用 Redis，暫以實體記憶體限流。");
  } finally {
    warn.mockRestore();
  }
});

it("refunds only the admitted Redis member, even after a different request was admitted", async () => {
  const commands: string[][] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const [command] = JSON.parse(String(init.body));
    commands.push(command);
    return Response.json([{ result: command[0] === "eval" ? [1, 60_000] : 1 }]);
  });
  const limit = configuredRateLimiter({ KV_REST_API_URL: "https://example.invalid", KV_REST_API_TOKEN: "fixture" });
  let refund!: () => Promise<void>;
  await limit("fixture", release => { refund = release; });
  await limit("fixture");
  await refund();
  const [, , , key, , reservation] = commands[0];
  expect(commands[1][5]).not.toBe(reservation);
  expect(commands[2]).toEqual(["srem", key, reservation]);
});

it("accepts Marketplace variables and sends one atomic Lua command with expiry", async () => {
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => Response.json([{ result: [11, 1250] }]));
  vi.stubGlobal("fetch", fetch);
  const limit = configuredRateLimiter({
    KV_REST_API_URL: "https://redis.example.invalid", KV_REST_API_TOKEN: "fixture-token",
  });
  await expect(limit("fixture-subject")).resolves.toBe(2);
  expect(fetch).toHaveBeenCalledOnce();
  const [url, options] = fetch.mock.calls[0];
  const [[command, script, keyCount, key, ttl]] = JSON.parse(String(options.body));
  expect(url).toMatch(/^https:\/\/redis\.example\.invalid/);
  expect(String(command).toLowerCase()).toBe("eval");
  expect(script).toMatch(/redis\.call\('PEXPIRE', KEYS\[1\], ARGV\[1\]\)/);
  expect(String(keyCount)).toBe("1");
  expect(key).toMatch(/^arduino:compile:rate:v2:[a-f0-9]{64}$/);
  expect(String(ttl)).toBe("60000");
});

it("passes a fresh 750 ms timeout signal to Redis and falls back on abort", async () => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
  const fetch = vi.fn(async (_url: string, options: RequestInit) => {
    controller.abort(new DOMException("fixture timeout", "TimeoutError"));
    throw options.signal?.reason ?? new Error("fixture missing signal");
  });
  vi.stubGlobal("fetch", fetch);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const limit = configuredRateLimiter({
    UPSTASH_REDIS_REST_URL: "https://redis.example.invalid",
    UPSTASH_REDIS_REST_TOKEN: "fixture-token",
  });
  await expect(limit("fixture-subject")).resolves.toBeNull();
  expect(timeout).toHaveBeenCalledWith(750);
  expect(fetch.mock.calls[0][1].signal).toBe(controller.signal);
  expect(warn).toHaveBeenCalledOnce();
});

it("warns once when Redis settings are missing in Vercel", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const limit = configuredRateLimiter({ VERCEL: "1", KV_REST_API_URL: "https://redis.example.invalid" });
  await limit("a");
  await limit("b");
  expect(warn).toHaveBeenCalledExactlyOnceWith("編譯限流未設定 Redis，暫以實體記憶體限流。");
});

it("uses memory without warning when Redis settings are missing locally", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const limit = configuredRateLimiter({});
  await expect(limit("fixture-subject")).resolves.toBeNull();
  expect(warn).not.toHaveBeenCalled();
});

it("bounds the local counter without evicting live entries", async () => {
  let now = 0;
  const limit = createCompileRateLimiter(undefined, () => now);
  for (let i = 0; i < 4096; i += 1) await limit(String(i));
  expect(await limit("extra")).toBe(60);
  expect(await limit("0")).toBeNull();
  now = 60_000;
  expect(await limit("extra")).toBeNull();
});
