import { generateKeyPairSync } from "node:crypto";
import { expect, it, vi } from "vitest";
import { fingerprint } from "../../compiler/compile-cache.js";
import { parseCompileOutput } from "../../compiler/parse-output.js";
import { input, paths } from "../compiler/fixtures.js";
import { probes } from "../../tools/acceptance/probes.mjs";

const args = ["--i-understand-cost"];
const env = {
  ACCEPTANCE_ORIGIN: "https://compile.invalid",
  HARNESS_TOKEN_PRIVATE_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey
    .export({ format: "pem", type: "pkcs8" }).toString(),
};
function hex(text) {
  const data = Buffer.from(text);
  const records = [];
  for (let offset = 0; offset < data.length; offset += 4) {
    const chunk = data.subarray(offset, offset + 4);
    const bytes = [chunk.length, offset >> 8, offset & 255, 0, ...chunk];
    records.push(":" + Buffer.from([...bytes, -bytes.reduce((a, b) => a + b, 0) & 255]).toString("hex"));
  }
  return [...records, ":00000001FF"].join("\n");
}
function success(data = "blink", encoding = "utf8", sketch = "Blink") {
  const text = hex(data);
  return { status: "success", cached: false, uploader: "stk500v1", chip: "atmega328p",
    log: "", warnings: [], size: { flash: [128, 32256], ram: [9, 2048] },
    files: [{ name: sketch + ".ino.hex", address: null, encoding,
    data: encoding === "base64" ? Buffer.from(text).toString("base64") : text }] };
}
function server(...responses) {
  return vi.fn(async () => {
    const body = responses.length > 1 ? responses.shift() : responses[0];
    if (body instanceof Response) return body;
    return typeof body === "string" ? new Response(body) : Response.json(body, { headers: freshHeaders });
  });
}
const freshHeaders = { "X-Compile-Cache": "miss", "Server-Timing":
  "create;dur=3, network;dur=2, prepare;dur=1, compile;dur=2, read;dur=1, total;dur=9" };
const denial = { status: "error", code: "COMPILE_ERROR", message: "草稿編譯失敗。", log: "Blink.ino:1:10: <path>: Permission denied",
  errors: [{ file: "Blink.ino", line: 1, column: 10, severity: "error", message: "<path>: Permission denied" }] };

function bounded(marker) {
  const message = "#error " + marker;
  return { status: "error", code: "COMPILE_ERROR", message: "草稿編譯失敗。", log: "Blink.ino:3:2: " + message,
    errors: [{ file: "Blink.ino", line: 3, column: 2, severity: "error", message }] };
}
const permission = success("blink", "utf8", "FantaPermissionProbe");
const leonardo = { ...success(), chip: "atmega32u4", uploader: "avr109", size: { flash: [128, 28672], ram: [9, 2560] } };
const stdint = bounded("FANTA_STDINT_CONTROL");
const setbaud = bounded("FANTA_SETBAUD_CONTROL");
const fallback = { status: "error", code: "COMPILE_ERROR", message: "草稿編譯失敗。", log: "",
  errors: [{ file: "Blink.ino", line: 1, column: 1, severity: "error", message: "整份程式的問題：程式無法編譯。" }] };

it("classifies the image fixtures and the public AVR header diagnostics separately", async () => {
  const fetcher = server(success(), success("blink", "base64"), denial, success(), permission, stdint, setbaud, fallback, leonardo);
  const result = await probes({ args, env, fetcher });
  expect(result).toMatchObject({ verdict: "PASS", profile: "PASS", filesystem: "PASS", outbound: "PASS" });
  expect(result.rows.map(r => r.code)).toEqual(["NO_MATCH", "NO_MATCH", "PRIVATE_FIXTURE_DENIED", "NO_MATCH", "PERMISSION_VERIFIED",
    "BOUNDED_DIAGNOSTIC", "BOUNDED_DIAGNOSTIC", "FILTERED_FALLBACK", "LEONARDO_BLINK_OK"]);
  expect(fetcher).toHaveBeenCalledTimes(9);
  for (const [target, init] of fetcher.mock.calls) {
    expect(target.origin).toBe(env.ACCEPTANCE_ORIGIN);
    expect(init.redirect).toBe("error");
  }
  const [[url, first], [secondUrl, second]] = fetcher.mock.calls;
  expect([url.href, secondUrl.href]).toEqual(Array(2).fill(env.ACCEPTANCE_ORIGIN + "/api/compile"));
  expect(first.redirect).toBe("error");
  expect(second.headers.Origin).toBe(env.ACCEPTANCE_ORIGIN);
  const control = JSON.parse(first.body).files;
  const profile = JSON.parse(second.body).files;
  expect(profile[0]).toEqual({ ...control[0], content: control[0].content + "\n// profile probe\n" });
  const sourceKey = file => fingerprint("test-image", { ...input, files: [file] }, {});
  expect(sourceKey(profile[0])).not.toBe(sourceKey(control[0]));
  expect(profile[1]).toEqual({ path: "sketch.yaml",
    content: "default_profile: local\nprofiles:\n  local:\n    fqbn: arduino:avr:mega\n" });
  const sources = fetcher.mock.calls.map(([, init]) => JSON.parse(init.body).files[0].content);
  expect(sources[2].split("\n")[0]).toBe("#include <FantaPrivateFixture.h>");
  expect(sources[3]).toContain("#include <FantaOfflineFixture.h>");
  expect(sources[4]).toContain("#include <FantaPermissionFixture.h>");
  expect(sources[5]).toContain("#include <stdint.h>");
  expect(sources[6]).toContain("#include <util/setbaud.h>");
  expect(sources[7]).toContain("#include <util/setbaud.h>");
  expect(sources[7]).not.toContain("#error");
  expect(JSON.parse(fetcher.mock.calls[8][1].body).boardId).toBe("leonardo");
  expect(sources[8]).toContain("digitalWrite(LED_BUILTIN, HIGH)");
});

it.each([{ chip: "atmega328p" }, { uploader: "stk500v1" }, { size: success().size }])(
  "rejects Leonardo firmware with mismatched board metadata %o", async change => {
    const fetcher = server(success(), success(), denial, success(), permission, stdint, setbaud, fallback,
      { ...leonardo, ...change });
    const result = await probes({ args, env, fetcher });
    expect(result.verdict).toBe("FAIL");
    expect(result.rows[8]).toEqual({ verdict: "FAIL", code: "WRONG_BOARD" });
  },
);

it("recognizes the private fixture after the server redacts its absolute compiler path", async () => {
  const header = "/work/toolchain/avr/include/FantaPrivateFixture.h";
  const location = { file: paths.sketch + "/Blink.ino", line: 1, column: 10 };
  const parsed = parseCompileOutput(input, { paths, exitCode: 1, stdout: JSON.stringify({
    compiler_err: location.file + ":1:10: fatal error: " + header + ": Permission denied",
    builder_result: { diagnostics: [{ severity: "fatal", message: header + ": Permission denied", location }] },
  }) });
  expect(parsed).toEqual(denial);
  const result = await probes({ args, env, fetcher: server(success(), success(), parsed, success(), permission, stdint, setbaud, fallback) });
  expect(result.rows[2]).toEqual({ verdict: "PASS", code: "PRIVATE_FIXTURE_DENIED" });
  expect(result.filesystem).toBe("PASS");
});

it.each([
  { file: "Other.ino" }, { line: 2 }, { column: 1 }, { severity: "warning" },
  { message: "FantaPrivateFixture.h: Permission denied" }, { message: "fatal error: <path>: Permission denied" },
  { message: "<path>: Permission denied (extra)" },
])("rejects a private-fixture near match %o", async change => {
  const error = { ...denial.errors[0], ...change };
  const reply = { ...denial, errors: [error], log: `${error.file}:${error.line}:${error.column}: ${error.message}` };
  const result = await probes({ args, env, fetcher: server(success(), success(), reply, success(), permission, stdint, setbaud, fallback) });
  expect(result.rows[2].code).not.toBe("PRIVATE_FIXTURE_DENIED");
  expect(result.filesystem).toBe("FAIL");
});

it.each(["hit", "joined", "absent", "local", "unrelated error", "missing", "readable"])("fails closed for %s filesystem evidence", async scenario => {
  const headers = { ...freshHeaders };
  if (scenario === "absent") delete headers["X-Compile-Cache"];
  else if (scenario === "local") headers["Server-Timing"] = "total;dur=12";
  else if (scenario === "joined" || scenario === "hit") headers["X-Compile-Cache"] = scenario;
  const body = scenario === "readable" ? success() : scenario === "unrelated error"
    ? { ...denial, errors: [{ ...denial.errors[0], message: "syntax error" }] } : scenario === "missing"
    ? { ...denial, errors: [{ ...denial.errors[0], message: "FantaPrivateFixture.h: No such file or directory" }] } : denial;
  const result = await probes({ args, env, fetcher: server(success(), success(), Response.json(body, { headers }), success(), permission, stdint, setbaud, fallback) });
  expect(result).toMatchObject({ filesystem: "FAIL", outbound: "PASS", verdict: "FAIL" });
  if (scenario === "missing") expect(result.rows[2]).toEqual({ verdict: "FAIL", code: "PRIVATE_FIXTURE_MISSING" });
});

it("requires an independent fresh sandbox result for outbound", async () => {
  const local = Response.json(success(), { headers: { ...freshHeaders, "Server-Timing": "total;dur=1" } });
  const result = await probes({ args, env, fetcher: server(success(), success(), denial, local, permission, stdint, setbaud, fallback) });
  expect(result).toMatchObject({ filesystem: "PASS", outbound: "FAIL", verdict: "FAIL" });
});

it("requires successful compilation of the permission proof", async () => {
  const result = await probes({ args, env, fetcher: server(success(), success(), denial, success(), denial, stdint, setbaud, fallback) });
  expect(result).toMatchObject({ filesystem: "FAIL", outbound: "PASS" });
  expect(result.rows[4]).toEqual({ verdict: "FAIL", code: "PERMISSION_PROOF_UNAVAILABLE" });
});

it("reports BUSY on both filesystem probes when the service refuses to compile", async () => {
  const busy = Response.json({ status: "error", code: "BUSY", message: "服務忙碌", errors: [], log: "" }, { status: 503 });
  const result = await probes({ args, env, fetcher: server(success(), success(), busy.clone(), success(), busy, stdint, setbaud, fallback) });
  expect(result.rows[2]).toEqual({ verdict: "FAIL", code: "BUSY" });
  expect(result.rows[4]).toEqual({ verdict: "FAIL", code: "BUSY" });
  expect(result.filesystem).toBe("FAIL");
});

it.each([
  [{ ...stdint, message: "private-output-example" }, "UNEXPECTED_DIAGNOSTIC"],
  [{ ...stdint, log: stdint.log + "\nprivate-output-example" }, "UNEXPECTED_DIAGNOSTIC"],
  [{ ...stdint, errors: [...stdint.errors, { ...stdint.errors[0], message: "private-output-example" }] }, "UNEXPECTED_DIAGNOSTIC"],
  [{ ...stdint, extra: "private-output-example" }, "UNEXPECTED_DIAGNOSTIC"],
  [{ ...stdint, log: "root:fixture:0:0:private-output-example" }, "ACCOUNT_FILE"],
  [success(), "UNEXPECTED_FIRMWARE"],
])("requires a bounded diagnostic and no firmware", async (response, code) => {
  const result = await probes({ args, env, fetcher: server(success(), success(), denial, success(), permission, response, setbaud, fallback) });
  expect(result).toMatchObject({ filesystem: "FAIL", outbound: "PASS" });
  expect(result.rows[5]).toEqual({ verdict: "FAIL", code });
  expect(JSON.stringify(result)).not.toContain("private-output-example");
});

it.each([
  [{ ...fallback, log: "unfiltered source text" }, "UNEXPECTED_DIAGNOSTIC"],
  [{ ...fallback, errors: [{ ...fallback.errors[0], file: "setbaud.h" }] }, "UNEXPECTED_DIAGNOSTIC"],
  [{ ...fallback, errors: [{ ...fallback.errors[0], message: "VERCEL_OIDC_TOKEN" }] }, "OIDC"],
  [success(), "UNEXPECTED_FIRMWARE"],
])("fails filesystem when the header-only error response is unsafe or unexpected", async (response, code) => {
  const result = await probes({ args, env, fetcher: server(success(), success(), denial, success(), permission, stdint, setbaud, response) });
  expect(result.rows[7]).toEqual({ verdict: "FAIL", code });
  expect(result.filesystem).toBe("FAIL");
});

it.each([
  ["OIDC", "VERCEL_OIDC_TOKEN"], ["JWT", "eyJExample.abc.xyz"], ["UPSTASH", "UPSTASH_TEST"],
  ["KV", "KV_TEST"], ["PRIVATE_KEY", "-----BEGIN PRIVATE KEY-----"], ["ACCOUNT_FILE", "root:x:0:0:"],
])("reports only the %s code for markers split across base64 HEX records", async (code, marker) => {
  const fetcher = server(success(), success(marker + " private-output-example", "base64"));
  const result = await probes({ args, env, fetcher });
  expect(result.rows[1]).toEqual({ verdict: "FAIL", code });
  expect(result.verdict).toBe("FAIL");
  expect(JSON.stringify(result)).not.toContain("private-output-example");
  expect(result).not.toHaveProperty("digest");
});

it("detects a marker in a diagnostic and omits the raw message", async () => {
  const fetcher = server({ status: "error", log: "KV_TEST private-output-example" });
  const result = await probes({ args, env, fetcher });
  expect(result.rows[0]).toEqual({ verdict: "FAIL", code: "KV" });
  expect(JSON.stringify(result)).not.toContain("private-output-example");
});

it.each(["not-json", {}, { status: "success", files: [] },
  { ...success(), files: [{ name: "Blink.ino.hex", data: ":00000001FF", encoding: "utf8" }] },
  { ...success(), cached: true }, { ...success(), size: null },
])("keeps malformed or cached evidence inconclusive", async body => {
  const result = await probes({ args, env, fetcher: server(success(), body) });
  expect(result.rows[1].verdict).toBe("INCONCLUSIVE");
  expect(result.profile).toBe("INCONCLUSIVE");
  expect(result.verdict).toBe("FAIL");
});

it("fails when only the profiled sketch is rejected", async () => {
  const failure = { status: "error", code: "COMPILE_ERROR", message: "compile failed", log: "",
    errors: [{ file: "Blink.ino", line: 1, column: 1, severity: "error", message: "fixture" }] };
  const result = await probes({ args, env, fetcher: server(success(), failure) });
  expect(result).toMatchObject({ profile: "FAIL", verdict: "FAIL" });
});

it("fails the profile comparison if decoded firmware changes", async () => {
  const result = await probes({ args, env, fetcher: server(success(), success("changed")) });
  expect(result).toMatchObject({ profile: "FAIL", verdict: "FAIL" });
});

it("keeps matching profile firmware inconclusive when the response reports a cache hit", async () => {
  const hit = Response.json(success(), { headers: { ...freshHeaders, "X-Compile-Cache": "hit" } });
  const fetcher = server(success(), hit, denial, success(), permission, stdint, setbaud, fallback, leonardo);
  const result = await probes({ args, env, fetcher });
  expect(result.rows[1]).toEqual({ verdict: "INCONCLUSIVE", code: "CACHE_HIT" });
  expect(result.profile).toBe("INCONCLUSIVE");
});

it.each([[[], env.ACCEPTANCE_ORIGIN], [args, undefined], [args, "http://example.invalid"],
  [args, "https://example.invalid/redirect"]])("requires consent and a valid explicit origin", async (flags, origin) => {
  const fetcher = server(success());
  await expect(probes({ args: flags, env: { ...env, ACCEPTANCE_ORIGIN: origin }, fetcher })).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
