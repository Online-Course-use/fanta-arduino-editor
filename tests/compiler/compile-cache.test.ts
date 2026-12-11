import { afterEach, expect, it, vi } from "vitest";
import { getBoard } from "../../boards/index.js";
import { cachedCompile, fingerprint, redisCompileCache, type CompileCache } from "../../compiler/compile-cache.js";
import { parseCompileOutput } from "../../compiler/parse-output.js";
import { compileRedis } from "../../compiler/redis.js";
import { compileArgs } from "../../compiler/runner.js";
import { input, output } from "./fixtures.js";

vi.mock("../../compiler/runner.js", { spy: true });
const success = parseCompileOutput(input, output);
if (success.status !== "success") throw new Error("Invalid test fixture");
const compileError = parseCompileOutput(input, { ...output, exitCode: 1 });
if (compileError.status !== "error" || compileError.code !== "COMPILE_ERROR") throw new Error("Invalid error fixture");
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("hashes every build input deterministically, including file names and sketch metadata", () => {
  const files = [...input.files, { path: "other.h", content: "#define PIN 1" }];
  const build = { ...input, files, libraries: [{ name: "Servo", version: "1.0.0" }] };
  const options = { cpu: "a", speed: "b" };
  const hash = fingerprint("image:1", build, options);
  expect(hash).toMatch(/^[a-f0-9]{64}$/);
  expect(fingerprint("image:1", { ...build, files: [...files].reverse() }, { speed: "b", cpu: "a" })).toBe(hash);
  const changed = [
    fingerprint("image:2", build, options),
    fingerprint("image:1", { ...build, board: { ...build.board, id: "different" } }, options),
    fingerprint("image:1", { ...build, board: getBoard("leonardo")! }, options),
    fingerprint("image:1", { ...build, board: { ...build.board, fqbn: "arduino:avr:leonardo" } }, options),
    fingerprint("image:1", build, { ...options, speed: "c" }),
    fingerprint("image:1", { ...build, warnings: "all" }, options),
    fingerprint("image:1", { ...build, libraries: [{ name: "Servo", version: "1.0.1" }] }, options),
    fingerprint("image:1", { ...build, files: [files[0], { ...files[1], content: "" }] }, options),
    fingerprint("image:1", { ...build, files: [files[0], { ...files[1], path: "notes.txt" }] }, options),
  ];
  vi.mocked(compileArgs).mockReturnValueOnce(["compile", "--changed"]);
  changed.push(fingerprint("image:1", build, options));
  expect(changed).not.toContain(hash);
});

function store() {
  return { claim: vi.fn<CompileCache["claim"]>(), renew: vi.fn().mockResolvedValue(1),
    finish: vi.fn().mockResolvedValue(1) };
}

it("serves a fresh miss during a Redis outage, including when publication fails", async () => {
  const cache = store();
  cache.claim.mockRejectedValueOnce(new Error()).mockResolvedValueOnce("owner");
  cache.finish.mockRejectedValueOnce(new Error());
  const run = vi.fn().mockResolvedValue(success);
  for (let i = 0; i < 2; i++) expect(await cachedCompile(cache, "key", run)).toEqual({ body: success, cache: "miss" });
  expect(run).toHaveBeenCalledTimes(2);
  expect(cache.finish).toHaveBeenCalledOnce();
});

it.each(["RATE_LIMITED", "BUSY", "TIMEOUT"])("releases the lease without publishing %s or exceptions", async code => {
  const cache = store();
  cache.claim.mockResolvedValue("owner");
  const run = vi.fn().mockResolvedValueOnce({ status: "error", code }).mockRejectedValueOnce(new Error("fixture"));
  await cachedCompile(cache, "key", run);
  await expect(cachedCompile(cache, "key", run)).rejects.toThrow("fixture");
  expect(cache.finish.mock.calls.map(call => call[2])).toEqual([undefined, undefined]);
});

it("elects a single successor after an abandoned lease expires", async () => {
  vi.useFakeTimers();
  const cache = store();
  const expiry = Date.now() + 42_000; // Owner renewed its lease before disappearing.
  let held = false, ready = false;
  cache.claim.mockImplementation(async () => {
    if (ready) return success;
    if (Date.now() < expiry || held) return "wait";
    held = true;
    return "owner";
  });
  cache.finish.mockImplementation(async () => { ready = true; });
  const run = vi.fn(async () => {
    await new Promise(resolve => setTimeout(resolve, 6_000));
    return success;
  });
  const waiting = Promise.all(Array.from({ length: 8 }, () => cachedCompile(cache, "key", run)));
  await vi.advanceTimersByTimeAsync(41_999);
  expect(run).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(9_000);
  const replies = await waiting;
  expect(replies.filter(r => r.cache === "joined")).toHaveLength(7);
  expect(run).toHaveBeenCalledOnce();
  expect(cache.renew).toHaveBeenCalledOnce();
  expect(cache.finish).toHaveBeenCalledExactlyOnceWith(...cache.renew.mock.calls[0], success);
});

it("bounds the wait for a live lease without charging the waiter", async () => {
  vi.useFakeTimers();
  const cache = store();
  cache.claim.mockResolvedValue("wait");
  const run = vi.fn();
  const check = expect(cachedCompile(cache, "key", run)).rejects.toMatchObject({ code: "BUSY" });
  await vi.advanceTimersByTimeAsync(101_000);
  await check;
  expect(run).not.toHaveBeenCalled();
});

it("publishes successes for 30 days and diagnostics for 60 seconds in separate keys under the same lease", async () => {
  const commands: string[][] = [];
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    const [command] = JSON.parse(String(init.body));
    commands.push(command);
    const result = commands.length === 1 ? "owner" : commands.length === 5 ? JSON.stringify(success)
      : commands.length === 7 ? JSON.stringify(compileError) : 1;
    return Response.json([{ result }]);
  });
  const redis = compileRedis({ KV_REST_API_URL: "https://example.invalid", KV_REST_API_TOKEN: "fixture" })!;
  const cache = redisCompileCache(redis);
  expect(await cache.claim("hash", "lease")).toBe("owner");
  await cache.renew("hash", "lease");
  await cache.finish("hash", "lease", success);
  await cache.finish("hash", "expired");
  expect(await cache.claim("hash", "other")).toEqual(success);
  await cache.finish("hash", "error-owner", compileError);
  expect(await cache.claim("hash", "waiter")).toEqual(compileError);
  const [, , , resultKey, recentKey, lockKey] = commands[0];
  expect(resultKey).toContain("{hash}");
  expect(lockKey).toContain("{hash}");
  expect(recentKey).toBe(resultKey.replace(/:result$/, ":recent"));
  expect(commands[1].slice(3, 5)).toEqual([lockKey, "lease"]);
  expect(commands[2].slice(3)).toEqual([resultKey, lockKey, "lease", JSON.stringify(success), 2_592_000]);
  expect(commands[3].slice(3, 7)).toEqual([resultKey, lockKey, "expired", ""]);
  expect(commands[4].at(-2)).toBe("other");
  expect(commands[5].slice(3)).toEqual([recentKey, lockKey, "error-owner", JSON.stringify(compileError), 60]);
});
