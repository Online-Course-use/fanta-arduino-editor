import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { decodeJwt, exportPKCS8, exportSPKI, generateKeyPair, jwtVerify } from "jose";
import { createCompileHandler } from "../../compiler/handler.js";
import { output } from "../compiler/fixtures.js";
import { signToken } from "../../tools/acceptance/sign-token.mjs";
import { createClient } from "../../tools/acceptance/common.mjs";
import { inspectResponse } from "../../tools/acceptance/inspect.mjs";
import { timing } from "../../tools/acceptance/timing.mjs";
import { concurrent } from "../../tools/acceptance/concurrent-30.mjs";
import { concurrentCache } from "../../tools/acceptance/cache-30.mjs";
import { attacks } from "../../tools/acceptance/attacks.mjs";
import { report } from "../../tools/acceptance/report.mjs";

const hex = ":0100000001FE\n:00000001FF";
const success = { status: "success", cached: false, files: [{ name: "Blink.ino.hex", encoding: "utf8", data: hex }] };
let keys, options, pub;
beforeAll(async () => {
  keys = await generateKeyPair("ES256", { extractable: true });
  pub = await exportSPKI(keys.publicKey);
  options = { args: ["--i-understand-cost"], env: {
    ACCEPTANCE_COMPILE_URL: "https://fake.invalid/api/compile",
    HARNESS_TOKEN_PRIVATE_KEY: await exportPKCS8(keys.privateKey),
  } };
});
afterEach(() => vi.unstubAllGlobals());

it("signs a ten-minute compile token for the requested subject", async () => {
  const { payload } = await jwtVerify(await signToken(keys.privateKey, "class-test"), keys.publicKey,
    { algorithms: ["ES256"], audience: "fanta-arduino-compile" });
  expect(payload.sub).toBe("class-test");
  expect(payload.jti).toBeTruthy();
  expect(payload.exp - payload.iat).toBe(600);
});

it.each([timing, concurrent, concurrentCache, attacks])("requires consent and a target before any fetch", async run => {
  const fetcher = vi.fn();
  await expect(run({ ...options, args: [], fetcher })).rejects.toThrow();
  await expect(run({ ...options, env: {}, fetcher })).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([[30, 1, "PASS"], [4, 2, "FAIL"], [3, 0, "FAIL"]])("checks one miss for %i identical requests", async (count, misses, verdict) => {
  const gate = Promise.withResolvers();
  const subjects = new Set(), programs = new Set();
  const fetcher = async (_, init) => {
    subjects.add(decodeJwt(init.headers.Authorization.slice(7)).sub);
    programs.add(init.body);
    const index = subjects.size;
    if (index === count) gate.resolve();
    await gate.promise;
    return Response.json({ ...success, cached: index > misses }, {
      headers: { "X-Compile-Cache": index <= misses ? "miss" : index % 2 ? "joined" : "hit" },
    });
  };
  const env = { ...options.env };
  if (count !== 30) env.ACCEPTANCE_COUNT = String(count);
  const result = await concurrentCache({ ...options, env, fetcher });
  expect(result).toMatchObject({ verdict, count, counts: { miss: misses, failed: 0 } });
  expect(programs.size).toBe(1);
});

it("rejects a remote HTTP endpoint while accepting HTTP on IPv4 loopback", async () => {
  const fetcher = vi.fn();
  const clientFor = url => createClient({
    ...options, env: { ...options.env, ACCEPTANCE_COMPILE_URL: url }, fetcher,
  });
  await expect(clientFor("http://fake.invalid/api/compile")).rejects.toThrow("編譯端點格式不符");
  await expect(clientFor("http://127.0.0.1/api/compile")).resolves.toHaveProperty("send");
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  [15000, 8000, false, "PASS"], [15001, 8000, false, "FAIL"],
  [15000, 8001, false, "FAIL"], [100, 100, true, "FAIL"],
])("measures full bodies and applies cold/p95/cache thresholds", async (cold, p95, cached, verdict) => {
  let tick = 0, index = 0;
  const subjects = new Set(), programs = new Set();
  const fetcher = vi.fn(async (_, init) => {
    const token = init.headers.Authorization.slice(7);
    subjects.add(decodeJwt(token).sub);
    programs.add(JSON.parse(init.body).files[0].content);
    const latency = index === 0 ? cold : index === 19 ? p95 : index === 20 ? p95 + 5 : 10;
    index++;
    return { status: 200, text: async () => {
      tick += latency;
      return JSON.stringify({ ...success, cached, log: "ok" });
    } };
  });
  const result = await timing({ ...options, fetcher, clock: () => tick });
  expect(result.verdict).toBe(verdict);
  expect(result.metrics).toEqual({ first: cold, p50: 10, p95, max: p95 + 5 });
  expect(subjects.size).toBe(21);
  expect(programs.size).toBe(21);
  expect(report([result])).toContain("後續 20 次");
});

it.each([false, true])("starts all 30 requests before the first response and sanitizes failures", async fail => {
  const gate = Promise.withResolvers();
  const subjects = new Set(), programs = new Set();
  let echoedToken;
  const fetcher = vi.fn(async (_, init) => {
    const token = init.headers.Authorization.slice(7);
    subjects.add(decodeJwt(token).sub);
    programs.add(init.body);
    const last = subjects.size === 30;
    if (last) gate.resolve();
    await gate.promise;
    if (last && fail) {
      echoedToken = token;
      return Response.json({ ...success, log: token });
    }
    return Response.json(success);
  });
  const result = await concurrent({ ...options, fetcher });
  expect(result.rows).toHaveLength(30);
  expect(result.verdict).toBe(fail ? "FAIL" : "PASS");
  expect(programs.size).toBe(30);
  if (fail) {
    expect(result.rows[29].code).toBe("SENSITIVE_MATCH");
    expect(JSON.stringify(result) + report([result])).not.toContain(echoedToken);
  }
});

it.each(["normal", "missing retry header", "wrong HTTP status"])("checks the API contract with an in-memory server: %s", async scenario => {
  const counts = new Map();
  const handle = createCompileHandler({
    env: { VITE_TOKEN_PUBLIC_KEY: pub },
    run: async () => ({ ...output, hex }),
    limit: async sub => {
      const count = (counts.get(sub) ?? 0) + 1;
      counts.set(sub, count);
      return count > 10 ? 7 : null;
    },
  });
  const fetcher = async (url, init) => {
    const res = await handle(new Request(url, init));
    if (scenario === "missing retry header" && res.status === 429) res.headers.delete("Retry-After");
    if (scenario === "wrong HTTP status" && !init.headers.Authorization) {
      return new Response(res.body, { status: 403, headers: res.headers });
    }
    return res;
  };
  const result = await attacks({ ...options, fetcher });
  const wrongStatus = scenario === "wrong HTTP status";
  expect(result.rows[0]).toMatchObject({ status: wrongStatus ? 403 : 401, code: "INVALID_TOKEN", pass: !wrongStatus });
  expect(result.rows.slice(1, -1).every(r => r.pass)).toBe(true);
  expect(result.rows.at(-1)).toMatchObject({ status: 429, code: "RATE_LIMITED", pass: scenario !== "missing retry header" });
  expect(result.verdict).toBe(scenario === "normal" ? "PARTIAL" : "FAIL");
  expect(report([result])).toContain("尚待獨立驗證");
  if (scenario === "normal") {
    expect(report([{ ...result, verdict: "PASS" }])).toContain("結果為 PARTIAL。");
    expect(() => report([{ ...result, rows: result.rows.slice(0, -1) }])).toThrow("驗收結果格式錯誤");
  }
});

it("detects the Vercel OIDC variable name without needing a credential value", () => {
  expect(inspectResponse({ log: "VERCEL_OIDC_TOKEN" })).toBe("SENSITIVE_MATCH");
});

it("inspects cross-record binary data inside base64 Intel HEX, without returning the contents", () => {
  function record(offset, text) {
    const data = Buffer.from(text);
    const bytes = [data.length, 0, offset, 0, ...data];
    return ":" + Buffer.from([...bytes, -bytes.reduce((sum, b) => sum + b, 0) & 255]).toString("hex");
  }
  const lines = [record(0, "UPST"), record(4, "ASH_TEST"), ":00000001FF"].join("\n");
  const data = Buffer.from(lines).toString("base64");
  expect(inspectResponse({ files: [{ name: "Blink.ino.hex", encoding: "base64", data }] })).toBe("SENSITIVE_MATCH");
  expect(inspectResponse({ files: [{ name: "Blink.ino.hex", encoding: "utf8", data: ":bad" }] })).toBe("INVALID_RESPONSE");
});
