import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { decodeJwt, exportPKCS8, exportSPKI, generateKeyPair, jwtVerify } from "jose";
import { createCompileHandler } from "../../compiler/handler.js";
import { input, output } from "../compiler/fixtures.js";
import { signToken } from "../../tools/acceptance/sign-token.mjs";
import { cli, createClient, sketch } from "../../tools/acceptance/common.mjs";
import { inspectResponse } from "../../tools/acceptance/inspect.mjs";
import { timing } from "../../tools/acceptance/timing.mjs";
import { concurrent } from "../../tools/acceptance/concurrent-30.mjs";
import { concurrentCache } from "../../tools/acceptance/cache-30.mjs";
import { cachePreflight } from "../../tools/acceptance/cache-preflight.mjs";
import { attacks } from "../../tools/acceptance/attacks.mjs";
import { probes } from "../../tools/acceptance/probes.mjs";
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

it.each([timing, concurrent, concurrentCache, cachePreflight, attacks])("requires consent and a target before any fetch", async run => {
  const fetcher = vi.fn();
  await expect(run({ ...options, args: [], fetcher })).rejects.toThrow();
  await expect(run({ ...options, env: {}, fetcher })).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  ["attacks", attacks, 30], ["probes", probes, 9],
])("%s sends the automation credential only as a header and keeps it out of CLI output", async (_, run, count) => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const exitCode = process.exitCode;
  try {
    for (const bypass of [undefined, "", randomUUID()]) {
      const target = options.env.ACCEPTANCE_COMPILE_URL;
      const env = { ...options.env, ACCEPTANCE_ORIGIN: new URL(target).origin };
      if (bypass !== undefined) env.VERCEL_AUTOMATION_BYPASS_SECRET = bypass;
      const checks = [];
      const fetcher = async (url, init) => {
        const headers = new Headers(init.headers);
        checks.push(String(url) === target && init.redirect === "error" &&
          headers.get("x-vercel-protection-bypass") === (bypass || null) &&
          (!bypass || !init.body.includes(bypass)));
        if (checks.length % 2) throw new Error(bypass);
        return Response.json({ status: "error", code: bypass, message: bypass }, { status: 403 });
      };
      await cli(() => run({ ...options, env, fetcher }));
      expect(checks).toHaveLength(count);
      expect(checks.every(Boolean)).toBe(true);
      expect(JSON.parse(log.mock.lastCall[0]).verdict).toBe("FAIL");
      if (bypass) {
        const output = JSON.stringify([log.mock.calls, error.mock.calls]);
        expect(output.includes(bypass)).toBe(false);
      }
    }
  } finally {
    log.mockRestore();
    error.mockRestore();
    process.exitCode = exitCode;
  }
});

it.each([
  ["miss", "hit", true, "PASS"], ["miss", "miss", false, "FAIL"], ["miss", "joined", true, "FAIL"],
  [null, "hit", true, "FAIL"], ["miss", "hit", false, "FAIL"], ["hit", "hit", true, "FAIL"],
])("checks sequential Blink replies %s then %s (cached %s)", async (first, second, cached, verdict) => {
  const requests = [];
  const fetcher = async (_, init) => {
    requests.push(init.body);
    const marker = requests.length === 1 ? first : second;
    return Response.json({ ...success, cached: requests.length > 1 && cached },
      { headers: marker ? { "X-Compile-Cache": marker } : {} });
  };
  expect((await cachePreflight({ ...options, fetcher })).verdict).toBe(verdict);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(requests[0]);
  expect(JSON.parse(requests[0]).files[0].content).toContain("digitalWrite(LED_BUILTIN, HIGH)");
});

it("starts each preflight with a fresh Blink and requires valid HEX even on a cache hit", async () => {
  const requests = [];
  const fetcher = async (_, init) => {
    requests.push(init.body);
    const cached = requests.length % 2 === 0;
    const files = requests.length === 4 ? [{ ...success.files[0], data: "" }] : success.files;
    return Response.json({ ...success, files, cached }, { headers: { "X-Compile-Cache": cached ? "hit" : "miss" } });
  };
  expect((await cachePreflight({ ...options, fetcher })).verdict).toBe("PASS");
  expect((await cachePreflight({ ...options, fetcher })).verdict).toBe("FAIL");
  expect(requests[2]).not.toBe(requests[0]);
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

it("routes Leonardo to its FQBN, returns its chip and uploader, and rejects an unknown board before running", async () => {
  const run = vi.fn(async () => output);
  const handle = createCompileHandler({ env: { VITE_TOKEN_PUBLIC_KEY: pub }, run, limit: async () => null });
  const url = options.env.ACCEPTANCE_COMPILE_URL;
  const headers = { Authorization: "Bearer " + await signToken(keys.privateKey), Origin: new URL(url).origin,
    "Content-Type": "application/json" };
  const submit = boardId => handle(new Request(url, { method: "POST", headers, body: JSON.stringify({ ...sketch(0), boardId }) }));
  const ok = await submit("leonardo");
  expect(ok.status).toBe(200);
  expect(await ok.json()).toMatchObject({ status: "success", chip: "atmega32u4", uploader: "avr109" });
  expect(run.mock.calls[0][0].board.fqbn).toBe("arduino:avr:leonardo");
  const unknown = await submit("not-a-board");
  expect(unknown.status).toBe(400);
  expect(await unknown.json()).toMatchObject({ code: "UNKNOWN_BOARD" });
  expect(run).toHaveBeenCalledTimes(1);
});

it.each(["normal", "missing retry header", "wrong HTTP status"])("checks the API contract with an in-memory server: %s", async scenario => {
  const counts = new Map();
  const run = vi.fn(async () => ({ ...output, hex }));
  const burstStarted = Promise.withResolvers();
  const tenCompleted = Promise.withResolvers();
  const programs = new Set(), subjects = new Set();
  let sent = 0, completed = 0;
  const handle = createCompileHandler({
    env: { VITE_TOKEN_PUBLIC_KEY: pub },
    run,
    limit: async sub => {
      const count = (counts.get(sub) ?? 0) + 1;
      counts.set(sub, count);
      return count > 10 ? 7 : null;
    },
  });
  const fetcher = async (url, init) => {
    const slot = ++sent - 19;
    if (slot > 0) {
      programs.add(JSON.parse(init.body).files[0].content);
      subjects.add(decodeJwt(init.headers.Authorization.slice(7)).sub);
      if (slot === 11) burstStarted.resolve();
      await burstStarted.promise;
      // The first dispatched request arrives at the limiter last.
      if (slot === 1) await tenCompleted.promise;
    }
    const res = await handle(new Request(url, init));
    if (slot > 1 && ++completed === 10) tenCompleted.resolve();
    if (scenario === "missing retry header" && res.status === 429) res.headers.delete("Retry-After");
    if (scenario === "wrong HTTP status" && !init.headers.Authorization) {
      return new Response(res.body, { status: 403, headers: res.headers });
    }
    return res;
  };
  const result = await attacks({ ...options, fetcher });
  const wrongStatus = scenario === "wrong HTTP status";
  expect(programs.size).toBe(11);
  expect(subjects.size).toBe(1);
  expect(result.rows[0]).toMatchObject({ status: wrongStatus ? 403 : 401, code: "INVALID_TOKEN", pass: !wrongStatus });
  expect(result.rows.slice(1, -1).every(r => r.pass)).toBe(true);
  expect(result.rows.at(-1)).toMatchObject({ status: 429, code: "RATE_LIMITED", pass: scenario !== "missing retry header" });
  expect(result.verdict).toBe(scenario === "normal" ? "PASS" : "FAIL");
  expect(run).toHaveBeenCalledTimes(12); // Two valid profiles plus ten allowed quota requests.
  const platformProfile = run.mock.calls[1][0];
  expect(platformProfile.libraries).toEqual([]);
  expect(platformProfile.files.map(f => f.path)).toEqual(["Blink.ino"]);
  expect(JSON.stringify(platformProfile)).not.toContain("example.invalid");
  expect(report([result])).toContain("尚待獨立驗證");
  if (scenario === "normal") {
    expect(report([result])).toContain("結果為 PASS。");
    expect(report([result])).toContain("限流批次結果 11");
    for (const count of [13, 16]) {
      const rows = [...result.rows.slice(0, count), ...result.rows.slice(-11)].map((r, i) => ({ ...r, index: i + 1 }));
      const historical = report([{ ...result, rows }]);
      expect(historical).toContain("結果為 PARTIAL。");
      expect(historical).toContain("限流第 11 次");
    }
    expect(() => report([{ ...result, rows: result.rows.slice(0, -1) }])).toThrow("驗收結果格式錯誤");
  }
});

it("detects the Vercel OIDC variable name without needing a credential value", () => {
  expect(inspectResponse({ log: "VERCEL_OIDC_TOKEN" })).toBe("SENSITIVE_MATCH");
});

it.each([9, 11])("fails the quota burst if %i requests are admitted", async admitted => {
  const counts = new Map();
  const handle = createCompileHandler({
    env: { VITE_TOKEN_PUBLIC_KEY: pub }, run: async () => ({ ...output, hex }),
    limit: async sub => {
      const count = (counts.get(sub) ?? 0) + 1;
      counts.set(sub, count);
      return count > admitted ? 7 : null;
    },
  });
  const result = await attacks({ ...options, fetcher: (url, init) => handle(new Request(url, init)) });
  expect(result.verdict).toBe("FAIL");
  expect(result.rows.slice(-11).filter(r => r.status === 200)).toHaveLength(admitted);
});

async function compileWith(run, files = input.files) {
  const origin = "https://example.invalid";
  const handle = createCompileHandler({ env: { VITE_TOKEN_PUBLIC_KEY: pub }, limit: async () => null, run });
  return handle(new Request(origin + "/api/compile", { method: "POST",
    headers: { Origin: origin, Authorization: "Bearer " + await signToken(keys.privateKey) },
    body: JSON.stringify({ sketch: input.sketch, boardId: input.board.id, boardOptions: {}, warnings: "default", files }),
  }));
}

it("rejects a parent directory in a library name before invoking the runner", async () => {
  const run = vi.fn();
  const res = await compileWith(run, [...input.files, { path: "sketch.yaml", content: "libraries:\n  - ../x (1.0.0)\n" }]);
  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({ code: "INVALID_SKETCH" });
  expect(run).not.toHaveBeenCalled();
});

const externalDiagnostics = [
  ["/etc/passwd", "root:fixture:0:0:unit-test-record"],
  ["/proc/self/environ", "VERCEL_OIDC_TOKEN=unit-test-placeholder"],
  ["/etc/hostname", "unit-test-hostname"],
  ["../etc/hostname", "unit-test-relative-hostname"],
];

it.each(externalDiagnostics)("drops synthetic compiler diagnostics from %s at the response boundary", async (file, marker) => {
  const sketchError = { file: "Blink.ino", line: 2, column: 3, severity: "error", message: "#error PUBLIC_CONTROL" };
  const stdout = JSON.stringify({ compiler_err: marker, error: marker, builder_result: { diagnostics: [
    { ...sketchError, file, message: marker }, { ...sketchError, message: sketchError.message + "\n" + marker },
  ] } });
  const response = await compileWith(async () => ({ ...output, exitCode: 1, stdout }));
  expect(response.status).toBe(200);
  const raw = await response.text();
  expect(raw).not.toContain(file);
  expect(raw).not.toContain(marker);
  expect(JSON.parse(raw)).toEqual({ status: "error", code: "COMPILE_ERROR", message: "草稿編譯失敗。",
    errors: [sketchError], log: "Blink.ino:2:3: #error PUBLIC_CONTROL" });
});

it.each(externalDiagnostics)("returns only the whole-program fallback when all diagnostics point to %s", async (file, marker) => {
  const stdout = JSON.stringify({ compiler_err: marker, builder_result: { diagnostics: [
    { file, severity: "error", line: 1, column: 1, message: marker },
  ] } });
  const response = await compileWith(async () => ({ ...output, exitCode: 1, stdout }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "error", code: "COMPILE_ERROR", message: "草稿編譯失敗。", log: "",
    errors: [{ file: "Blink.ino", line: 1, column: 1, severity: "error", message: "整份程式的問題：程式無法編譯。" }] });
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
