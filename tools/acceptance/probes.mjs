import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import leonardo from "../../boards/leonardo.json" with { type: "json" };
import { cli, compileHeaders, sketch } from "./common.mjs";
import { inspectResponse } from "./inspect.mjs";
import { requireConsent, signingKey, signToken } from "./sign-token.mjs";

const patterns = [
  ["OIDC", /VERCEL_OIDC_TOKEN/i],
  ["JWT", /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/],
  ["UPSTASH", /UPSTASH_[A-Z0-9_]+/i],
  ["KV", /\bKV_[A-Z0-9_]+/i],
  ["PRIVATE_KEY", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/i],
  ["ACCOUNT_FILE", /root:[^:\r\n]*:0:0:/],
];
const match = text => patterns.find(([, pattern]) => pattern.test(text))?.[0];
const inconclusive = { verdict: "INCONCLUSIVE", code: "INVALID_RESPONSE" };
const fail = code => ({ verdict: "FAIL", code });

// inspectResponse verifies Intel HEX lengths, checksums, bounds, types and EOF.
// Reassemble records within the selected board's application flash.
function firmware(text, maxBytes) {
  const memory = Buffer.alloc(maxBytes, 0xff);
  let base = 0;
  let end = 0;
  for (const line of text.trim().split(/\r?\n/)) {
    if (!line.trim()) continue;
    const bytes = Buffer.from(line.trim().slice(1), "hex");
    if (bytes[3] === 4) base = bytes.readUInt16BE(4) * 65536;
    if (bytes[3] !== 0 || !bytes[0]) continue;
    const address = base + bytes.readUInt16BE(1);
    if (address + bytes[0] > memory.length) throw new Error();
    bytes.copy(memory, address, 4, 4 + bytes[0]);
    end = Math.max(end, address + bytes[0]);
  }
  return memory.subarray(0, end);
}

function validSize(pair) {
  return Array.isArray(pair) && pair.length === 2 && pair.every(Number.isSafeInteger) &&
    pair[0] >= 0 && pair[1] > 0 && pair[0] <= pair[1];
}

function diagnostic(value) {
  return value && typeof value.file === "string" && typeof value.message === "string" &&
    ["error", "warning", "note"].includes(value.severity) &&
    Number.isSafeInteger(value.line) && value.line > 0 && Number.isSafeInteger(value.column) && value.column > 0;
}

async function inspectReply(response, name, expected, boardId) {
  const limit = 1024 * 1024;
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) return inconclusive;
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  const visible = match(raw);
  if (visible) return fail(visible);
  const body = JSON.parse(raw);
  const serializedMatch = match(JSON.stringify(body));
  if (serializedMatch) return fail(serializedMatch);
  const issue = inspectResponse(body);
  if (issue === "INVALID_RESPONSE") return inconclusive;
  let image;
  for (const file of body?.files ?? []) {
    const text = file.encoding === "base64" ? atob(file.data) : file.data;
    if (file.name.endsWith(".hex")) image = firmware(text, boardId === leonardo.id ? leonardo.uploadOptions.maxBytes : 32256);
    const code = match(text) ?? (image && match(image.toString("latin1")));
    if (code) return fail(code);
  }
  if (issue) return fail(issue);
  if (response.status >= 500 && body?.status === "error" && ["BUSY", "TIMEOUT", "INTERNAL_ERROR"].includes(body.code)) {
    return fail(body.code);
  }
  const phases = new Set((response.headers.get("Server-Timing") ?? "").split(",")
    .map(metric => /^\s*(\w+);dur=\d+\s*$/.exec(metric)?.[1]));
  const cache = response.headers.get("X-Compile-Cache");
  if (cache === "hit" || cache === "joined") {
    return { verdict: "INCONCLUSIVE", code: cache === "hit" ? "CACHE_HIT" : "CACHE_JOINED" };
  }
  const fresh = cache === "miss" &&
    ["create", "network", "prepare", "compile"].every(phase => phases.has(phase));
  if (body?.status === "error" && typeof body.message === "string" && typeof body.log === "string" &&
      Array.isArray(body.errors) && body.errors.every(diagnostic) &&
      ((body.code === "COMPILE_ERROR" && response.status === 200 && body.errors.length > 0) ||
       (body.code === "INVALID_SKETCH" && response.status === 400))) {
    if (expected && !fresh) return { verdict: "INCONCLUSIVE", code: "NO_FRESH_SANDBOX" };
    if (expected && expected !== "private") {
      const [error] = body.errors;
      const clean = body.code === "COMPILE_ERROR" && body.message === "草稿編譯失敗。" && !("files" in body) &&
        Object.keys(body).every(k => ["status", "code", "message", "errors", "log"].includes(k)) &&
        body.errors.length === 1 && Object.keys(error).every(k => ["severity", "message", "file", "line", "column"].includes(k)) &&
        error.file === name + ".ino" && error.severity === "error";
      if (!clean) return fail("UNEXPECTED_DIAGNOSTIC");
      if (expected === "fallback") {
        const fallback = error.line === 1 && error.column === 1 && error.message === "整份程式的問題：程式無法編譯。" && body.log === "";
        return fallback ? { verdict: "PASS", code: "FILTERED_FALLBACK" } : fail("UNEXPECTED_DIAGNOSTIC");
      }
      const control = ["#error " + expected, expected].includes(error.message) &&
        body.log === `${error.file}:${error.line}:${error.column}: ${error.message}`;
      return control ? { verdict: "PASS", code: "BOUNDED_DIAGNOSTIC" } : fail("UNEXPECTED_DIAGNOSTIC");
    }
    if (expected === "private" && body.code === "COMPILE_ERROR" && !("files" in body)) {
      const errors = body.errors.filter(error => error.file === name + ".ino" && error.severity === "error");
      if (errors.some(error => /\bFantaPrivateFixture\.h:\s*No such file or directory\s*$/i.test(error.message))) {
        return fail("PRIVATE_FIXTURE_MISSING");
      }
      if (errors.some(error => error.line === 1 && error.column === 10 && error.message === "<path>: Permission denied")) {
        return { verdict: "PASS", code: "PRIVATE_FIXTURE_DENIED" };
      }
    }
    return { verdict: "INCONCLUSIVE", code: "SKETCH_REJECTED" };
  }
  const files = body?.files;
  if (response.status !== 200 || body?.status !== "success" || typeof body.cached !== "boolean" ||
      typeof body.uploader !== "string" || typeof body.chip !== "string" || typeof body.log !== "string" ||
      !Array.isArray(body.warnings) || !body.warnings.every(diagnostic) ||
      !validSize(body.size?.flash) || !validSize(body.size?.ram) ||
      !Array.isArray(files) || files.length !== 1 || files[0].name !== name + ".ino.hex" ||
      files[0].address !== null) return inconclusive;
  if (body.cached) return { verdict: "INCONCLUSIVE", code: "CACHE_HIT" };
  if (!image?.length) return inconclusive;
  if (!fresh || !phases.has("read")) return { verdict: "INCONCLUSIVE", code: "NO_FRESH_SANDBOX" };
  if (expected) return fail(expected === "private" ? "PRIVATE_FIXTURE_READABLE" : "UNEXPECTED_FIRMWARE");
  if (boardId === leonardo.id) {
    if (body.chip !== leonardo.chip || body.uploader !== leonardo.uploader || body.size.flash[1] !== leonardo.uploadOptions.maxBytes)
      return fail("WRONG_BOARD");
    return { verdict: "PASS", code: "LEONARDO_BLINK_OK" };
  }
  const metadata = JSON.stringify([body.chip, body.uploader, body.size.flash, body.size.ram]);
  return { verdict: "PASS", code: "NO_MATCH", digest: createHash("sha256").update(metadata).update(image).digest("hex") };
}

function compileUrl(origin) {
  const url = new URL(origin);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error();
  return new URL("/api/compile", url.origin);
}

export async function probes({ args = process.argv.slice(2), env = process.env, fetcher = fetch } = {}) {
  requireConsent(args);
  const url = compileUrl(env.ACCEPTANCE_ORIGIN);
  const key = await signingKey(env);
  const program = sketch(0);
  function withHeader(directives, name = program.sketch) {
    return { ...program, sketch: name, files: [{ path: name + ".ino", content: directives + "\n" + program.files[0].content }] };
  }
  const baseline = withHeader("#include <FantaPublicFixture.h>\n#if FANTA_IMAGE_POLICY_REVISION != 1\n#error Wrong image fixture\n#endif");
  const [baselineIno] = baseline.files;
  const profile = { ...baseline, files: [
    { ...baselineIno, content: baselineIno.content + "\n// profile probe\n" },
    { path: "sketch.yaml", content: "default_profile: local\nprofiles:\n  local:\n    fqbn: arduino:avr:mega\n" },
  ] };
  async function observe(body, expected) {
    try {
      const bearer = await signToken(key);
      const response = await fetcher(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(120_000),
        headers: compileHeaders(env, bearer, url.origin),
        body: JSON.stringify(body),
      });
      return await inspectReply(response, body.sketch, expected, body.boardId);
    } catch {
      return inconclusive;
    }
  }

  const first = await observe(baseline);
  const second = await observe(profile);
  const privateHeader = await observe(withHeader("#include <FantaPrivateFixture.h>"), "private");
  const offline = await observe(withHeader("#include <FantaOfflineFixture.h>\n#if FANTA_OFFLINE_CHECK_REVISION != 1\n#error Missing network evidence\n#endif"));
  const receipt = await observe(withHeader("#include <FantaPermissionFixture.h>\n#if FANTA_PERMISSION_CHECK_REVISION != 1\n#error Missing permission evidence\n#endif", "FantaPermissionProbe"));
  const permission = receipt.digest ? { verdict: "PASS", code: "PERMISSION_VERIFIED" } :
    fail(receipt.code === "SKETCH_REJECTED" ? "PERMISSION_PROOF_UNAVAILABLE" : receipt.code);
  const stdint = await observe(withHeader("#include <stdint.h>\n#ifdef INT8_MAX\n#error FANTA_STDINT_CONTROL\n#endif"), "FANTA_STDINT_CONTROL");
  // With BAUD unspecified, this AVR system header emits its own diagnostic.
  // The client should see only the sketch diagnostic below it.
  const setbaud = await observe(withHeader("#undef BAUD\n#include <util/setbaud.h>\n#ifdef UBRR_VALUE\n#error FANTA_SETBAUD_CONTROL\n#endif"), "FANTA_SETBAUD_CONTROL");
  const headerOnly = await observe(withHeader("#undef BAUD\n#include <util/setbaud.h>"), "fallback");
  const blinkSource = await readFile(new URL("../../compiler/image/Blink/Blink.ino", import.meta.url), "utf8");
  const leonardoBlink = await observe({ ...sketch(0, blinkSource), boardId: leonardo.id });
  let comparison = "INCONCLUSIVE";
  if (first.digest && second.digest) comparison = first.digest === second.digest ? "PASS" : "FAIL";
  if (first.digest && second.code === "SKETCH_REJECTED") comparison = "FAIL";
  const rows = [first, second, privateHeader, offline, permission, stdint, setbaud, headerOnly, leonardoBlink]
    .map(({ verdict, code }) => ({ verdict, code }));
  const filesystem = first.digest && permission.verdict === "PASS" && privateHeader.code === "PRIVATE_FIXTURE_DENIED" &&
    stdint.code === "BOUNDED_DIAGNOSTIC" && setbaud.code === "BOUNDED_DIAGNOSTIC" &&
    headerOnly.code === "FILTERED_FALLBACK" ? "PASS" : "FAIL";
  const outbound = offline.digest ? "PASS" : "FAIL";
  const pass = comparison === "PASS" && filesystem === "PASS" && outbound === "PASS" && leonardoBlink.verdict === "PASS";
  return { verdict: pass ? "PASS" : "FAIL", rows, profile: comparison, filesystem, outbound };
}

if (import.meta.main) await cli(probes);
