import { exportSPKI, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createCompileHandler, MAX_COMPILE_BODY_BYTES } from "../../compiler/handler.js";
import { CompileProblem } from "../../compiler/problem.js";
import type { CompileCache } from "../../compiler/compile-cache.js";
import { createCompileRateLimiter } from "../../compiler/rate-limit.js";
import endpoint from "../../api/compile.js";
import { input, output } from "../compiler/fixtures.js";

// Keeps the unverified board check independent of when the Nano is released.
vi.mock("../../boards/nano.json", async original => {
  const { default: data } = await original<{ default: object }>();
  return { default: { ...data, verified: false } };
});

const origin = "https://editor.example.invalid";
const url = origin + "/api/compile";
const validBody = { boardId: "uno-r3", boardOptions: {}, warnings: "default", sketch: "Blink", files: input.files };
let keyPair: Awaited<ReturnType<typeof generateKeyPair>>;
let pem: string;
let validToken: string;

async function token(audience = "fanta-arduino-compile", expiration: string | number = "10m", claims = { sub: "student", jti: "request" }) {
  return new SignJWT(claims).setProtectedHeader({ alg: "ES256" }).setAudience(audience)
    .setExpirationTime(expiration).sign(keyPair.privateKey);
}

beforeAll(async () => {
  keyPair = await generateKeyPair("ES256");
  pem = (await exportSPKI(keyPair.publicKey)).replace(/\n/g, "\\n");
  validToken = await token();
});

function request(body = JSON.stringify(validBody), headers: Record<string, string> = {}) {
  return new Request(url, {
    method: "POST", body,
    headers: { Origin: origin, Authorization: "Bearer " + validToken, ...headers },
  });
}

function setup() {
  const run = vi.fn().mockResolvedValue(output);
  const limit = vi.fn().mockResolvedValue(null);
  const handle = createCompileHandler({
    env: { VITE_TOKEN_PUBLIC_KEY: pem, COMPILE_ALLOWED_ORIGINS: "https://extra.example.invalid" },
    run, limit,
  });
  return { run, limit, handle };
}

describe("compile endpoint", () => {
  it("shares a cache hit across edits to an inactive profile and misses for changed active pins", async () => {
    const results = new Map<string, NonNullable<Parameters<CompileCache["finish"]>[2]>>();
    const run = vi.fn().mockResolvedValue(output);
    const handle = createCompileHandler({ env: { VITE_TOKEN_PUBLIC_KEY: pem }, limit: async () => null, run,
      cache: { image: "fixture", store: { async claim(key) { return results.get(key) ?? "owner"; }, async renew() {},
        async finish(key, _id, result) { if (result) results.set(key, result); } } } });
    const submit = (active: string, other: string) => handle(request(JSON.stringify({ ...validBody,
      files: [...input.files, { path: "sketch.yaml", content:
        `profiles:\n  uno:\n    libraries:\n      - ${active}\n  leonardo:\n    libraries:\n      - ${other}` }] })));
    expect((await submit("Servo (1.3.0)", "Keyboard (1.0.7)")).headers.get("X-Compile-Cache")).toBe("miss");
    expect((await submit("Servo (1.3.0)", "Mouse (1.0.1)")).headers.get("X-Compile-Cache")).toBe("hit");
    expect((await submit("Stepper (1.1.3)", "Mouse (1.0.1)")).headers.get("X-Compile-Cache")).toBe("miss");
    expect(run.mock.calls.map(([job]) => job.libraries.map((lib: { name: string }) => lib.name))).toEqual([["Servo"], ["Stepper"]]);
  });

  it.each(["Keyboard", "Mouse"])("explains an unpinned %s include on Uno without exposing CLI paths", async name => {
    const { handle, run } = setup();
    const stdout = JSON.parse(output.stdout);
    stdout.builder_result.used_libraries = [{ name, install_dir: "/private/toolchain" }];
    run.mockResolvedValue({ ...output, stdout: JSON.stringify(stdout) });
    const reply = await handle(request(JSON.stringify({ ...validBody,
      files: [{ path: "Blink.ino", content: `#include <${name}.h>\nvoid setup() {}\nvoid loop() {}` }] })));
    expect(reply.status).toBe(400);
    expect(await reply.json()).toMatchObject({ code: "LIBRARY_NOT_AVAILABLE",
      message: `${name} 只支援 Leonardo，請在工具 → 開發板改選 Leonardo。`, log: "", errors: [] });
  });

  it.each(["success", "owner failure", "compile error"])("coalesces 30 students across handlers on %s", async scenario => {
    const failFirst = scenario === "owner failure";
    const callers = new Set<string>();
    let release!: () => void;
    const allClaimed = new Promise<void>(resolve => { release = resolve; });
    let owner: string | undefined;
    let result: Parameters<CompileCache["finish"]>[2];
    const store: CompileCache = {
      async claim(key, id) {
        expect(key).toMatch(/^[a-f0-9]{64}$/);
        callers.add(id);
        if (callers.size === 30) release();
        if (result) return result;
        if (owner) return "wait";
        owner = id;
        return "owner";
      },
      async renew() {},
      async finish(_key, id, body) {
        expect(id).toBe(owner);
        owner = undefined;
        result = body;
      },
    };
    const limit = vi.fn().mockResolvedValue(null);
    let first = true;
    const run = vi.fn(async () => {
      await allClaimed;
      if (failFirst && first) { first = false; throw new CompileProblem("INTERNAL_ERROR"); }
      if (scenario === "compile error") return { ...output, exitCode: 1, hex: undefined };
      return output;
    });
    const env = { VITE_TOKEN_PUBLIC_KEY: pem };
    const handler = () => createCompileHandler({ env, run, limit, cache: { store, image: "fixture-v1" } });
    const subjects = Array.from({ length: 30 }, (_, i) => "fixture-student-" + i);
    const requests = await Promise.all(subjects.map(async sub =>
      request(undefined, { Authorization: "Bearer " + await token(undefined, undefined, { sub, jti: "test" }) })));
    const replies = await Promise.all(requests.map(req => handler()(req)));
    const markers = replies.map(response => response.headers.get("X-Compile-Cache"));
    expect(markers.filter(m => m === "miss")).toHaveLength(1);
    expect(markers.filter(m => m === "joined")).toHaveLength(failFirst ? 28 : 29);
    expect(replies.filter(r => r.status === 500)).toHaveLength(failFirst ? 1 : 0);
    const hit = await handler()(request());
    if (scenario === "compile error") {
      expect(result).toMatchObject({ status: "error", code: "COMPILE_ERROR", errors: [expect.anything()] });
      expect(hit.headers.get("X-Compile-Cache")).toBe("joined");
      for (const reply of [...replies, hit]) {
        expect(reply.status).toBe(200);
        expect(await reply.json()).toEqual(result);
      }
    } else {
      expect(hit.headers.get("X-Compile-Cache")).toBe("hit");
      expect(await hit.json()).toEqual({ ...result, cached: true });
    }
    expect(JSON.stringify(result)).not.toContain("fixture-student-");
    expect(run).toHaveBeenCalledTimes(failFirst ? 2 : 1);
    expect(limit).toHaveBeenCalledTimes(run.mock.calls.length);
  });

  it("refunds BUSY before retrying the last remaining slot", async () => {
    const limit = createCompileRateLimiter();
    for (let i = 0; i < 9; i++) await limit("student");
    const run = vi.fn().mockRejectedValueOnce(new CompileProblem("BUSY")).mockResolvedValue(output);
    const handle = createCompileHandler({ env: { VITE_TOKEN_PUBLIC_KEY: pem }, run, limit });
    const busy = await handle(request());
    expect(busy.status).toBe(503);
    expect(busy.headers.get("Retry-After")).toBe("2");
    expect(await busy.json()).toMatchObject({ code: "BUSY", retryAfterSeconds: 2 });
    expect((await handle(request())).status).toBe(200);
    expect((await handle(request())).status).toBe(429);
  });

  it.each(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"])("rejects %s with the same method guard", async (method) => {
    const response = await endpoint.fetch(new Request(url, { method }));
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(response.headers.has("Server-Timing")).toBe(false);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  });

  it("authenticates before parsing the body or checking the origin", async () => {
    const { handle, run, limit } = setup();
    const response = await handle(request("invalid JSON", { Authorization: "", Origin: "null" }));
    expect(response.status).toBe(401);
    expect(response.headers.has("Server-Timing")).toBe(false);
    expect(await response.json()).toMatchObject({ code: "INVALID_TOKEN" });
    expect(run).not.toHaveBeenCalled();
    expect(limit).not.toHaveBeenCalled();
  });

  it("accepts only signed compile tokens with exp, sub and jti", async () => {
    const { handle } = setup();
    const expired = await token("fanta-arduino-compile", Math.floor(Date.now() / 1000) - 60);
    const wrongAudience = await token("fanta-arduino-editor");
    const invalidClaims = await token("fanta-arduino-compile", "10m", { sub: "student", jti: "" });
    for (const [value, code] of [[expired, "TOKEN_EXPIRED"], [wrongAudience, "INVALID_TOKEN"], [invalidClaims, "INVALID_TOKEN"]]) {
      const response = await handle(request(undefined, { Authorization: "Bearer " + value }));
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code });
    }
  });

  const validExpiration = Math.floor(Date.now() / 1000) + 600;
  it.each([
    { sub: "subject", jti: "request" },
    { exp: validExpiration, jti: "request" },
    { exp: validExpiration, sub: "subject" },
    { exp: validExpiration, sub: "  ", jti: "request" },
    { exp: validExpiration, sub: "subject", jti: "  " },
  ])("rejects missing and blank JWT claims %j", async (claims: JWTPayload) => {
    const { handle, limit } = setup();
    const signed = await new SignJWT(claims).setProtectedHeader({ alg: "ES256" })
      .setAudience("fanta-arduino-compile").sign(keyPair.privateKey);
    const response = await handle(request(undefined, { Authorization: "Bearer " + signed }));
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "INVALID_TOKEN" });
    expect(limit).not.toHaveBeenCalled();
  });

  it("rejects a null Origin even for an opaque request URL", async () => {
    const { handle, run } = setup();
    const opaque = new Request("data:application/json,opaque", {
      method: "POST", body: JSON.stringify(validBody),
      headers: { Authorization: "Bearer " + validToken, Origin: "null" },
    });
    const response = await handle(opaque);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    expect(run).not.toHaveBeenCalled();
  });

  it("requires an allowed origin and accepts an explicitly allowed origin", async () => {
    const { handle, run } = setup();
    const absent = new Request(url, {
      method: "POST", body: JSON.stringify(validBody), headers: { Authorization: "Bearer " + validToken },
    });
    for (const value of [absent, request(undefined, { Origin: "https://wrong.example.invalid" })]) {
      const response = await handle(value);
      expect(response.status).toBe(403);
      expect(response.headers.has("Server-Timing")).toBe(false);
      expect(await response.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    }
    expect(run).not.toHaveBeenCalled();
    const response = await handle(request(undefined, { Origin: "https://extra.example.invalid" }));
    expect(response.status).toBe(200);
  });

  it.each([
    "{",
    "null",
    JSON.stringify({ ...validBody, files: [null] }),
    JSON.stringify({ ...validBody, warnings: [] }),
    JSON.stringify({ ...validBody, boardOptions: { cpu: "other" } }),
    JSON.stringify({ ...validBody, fqbn: "not-accepted" }),
  ])("rejects malformed request data", async (body) => {
    const { handle, limit } = setup();
    const response = await handle(request(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_SKETCH" });
    expect(limit).not.toHaveBeenCalled();
  });

  it.each(["constructor", "nano"])("rejects unknown or unverified board ID %s without compiling", async boardId => {
    const { handle, run } = setup();
    const response = await handle(request(JSON.stringify({ ...validBody, boardId })));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "UNKNOWN_BOARD" });
    expect(run).not.toHaveBeenCalled();
  });

  it("checks declared size and counts actual stream bytes before parsing", async () => {
    const { handle, run } = setup();
    expect(MAX_COMPILE_BODY_BYTES).toBe(4 * 1024 * 1024);
    const declared = await handle(request("x", { "Content-Length": String(MAX_COMPILE_BODY_BYTES + 1) }));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_COMPILE_BODY_BYTES + 1));
        controller.close();
      },
    });
    const streamed = new Request(url, {
      method: "POST", headers: { Origin: origin, Authorization: "Bearer " + validToken, "Content-Length": "1" },
      body: stream, ...{ duplex: "half" },
    });
    for (const response of [declared, await handle(streamed)]) {
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({ code: "TOO_LARGE" });
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("extracts locked libraries without forwarding the metadata or its unrelated fields", async () => {
    const { handle, run, limit } = setup();
    const metadata = [
      "default_profile: uno", "profiles:", "  uno:", "    platforms:",
      "      - platform: arduino:avr", "        platform_index_url: https://example.invalid/metadata.json",
      "    libraries:", "      - Servo (1.3.0)",
    ].join("\n");
    const response = await handle(request(JSON.stringify({
      ...validBody, files: [...validBody.files, { path: "sketch.yaml", content: metadata }],
    })));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      status: "success", files: [{ name: "Blink.ino.hex", encoding: "utf8" }], chip: "atmega328p",
    });
    expect(limit).toHaveBeenCalledWith("student", expect.any(Function));
    expect(run).toHaveBeenCalledWith({
      ...input, libraries: [{ name: "Servo", version: "1.3.0" }],
    }, expect.anything(), undefined);
  });

  it("returns the same wait in Retry-After and the rate-limit body", async () => {
    const { handle, run, limit } = setup();
    limit.mockResolvedValue(37);
    const response = await handle(request());
    expect(response.status).toBe(429);
    expect(response.headers.has("Server-Timing")).toBe(false);
    expect(response.headers.get("retry-after")).toBe("37");
    expect(await response.json()).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 37, errors: [] });
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["zh-TW", "en-US"])("rejects unavailable declarations in %s before touching cache, quota or runner", async language => {
    const store = { claim: vi.fn(), renew: vi.fn(), finish: vi.fn() };
    const run = vi.fn(), limit = vi.fn();
    const handle = createCompileHandler({ env: { VITE_TOKEN_PUBLIC_KEY: pem }, run, limit, cache: { image: "test", store } });
    const content = [
      "profiles:", "  uno:", "    libraries:", "      - DHT sensor library (1.4.70)",
      "      - Other Library (1.0.0)", "      - dir: external", "      - Servo (1.3.0)",
    ].join("\n");
    const body = { ...validBody, files: [...validBody.files, { path: "sketch.yaml", content }] };
    const response = await handle(request(JSON.stringify(body), { "Accept-Language": language }));
    expect(response.status).toBe(400);
    const error = await response.json();
    expect(error).toMatchObject({ code: "LIBRARY_NOT_AVAILABLE", errors: [], log: "" });
    expect(error.message).toContain(language === "zh-TW" ? "此環境未提供" : "Libraries unavailable");
    for (const entry of ["DHT sensor library (1.4.70)", "1.4.7", "Other Library (1.0.0)", "dir: external"]) {
      expect(error.message).toContain(entry);
    }
    expect(error.message).not.toContain("Servo");
    expect(store.claim).not.toHaveBeenCalled();
    expect(limit).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("maps known failures and never returns unexpected exception text", async () => {
    const { handle, run } = setup();
    run.mockRejectedValueOnce(new CompileProblem("TIMEOUT")).mockRejectedValueOnce(new Error("PRIVATE_SYNTHETIC_MARKER"));
    const timeout = await handle(request());
    const failure = await handle(request());
    expect(timeout.status).toBe(504);
    expect(failure.status).toBe(500);
    expect(await failure.text()).not.toContain("PRIVATE_SYNTHETIC_MARKER");
  });
});
