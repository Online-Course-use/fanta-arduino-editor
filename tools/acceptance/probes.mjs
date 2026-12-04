import { createHash } from "node:crypto";
import { cli, sketch } from "./common.mjs";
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
// Reassemble the validated Uno records for named findings and binary comparison.
function firmware(text) {
  const memory = Buffer.alloc(32256, 0xff);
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

async function inspectReply(response, name) {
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
    if (file.name.endsWith(".hex")) image = firmware(text);
    const code = match(text) ?? (image && match(image.toString("latin1")));
    if (code) return fail(code);
  }
  if (issue) return fail(issue);
  if (body?.status === "error" && typeof body.message === "string" && typeof body.log === "string" &&
      Array.isArray(body.errors) && body.errors.every(diagnostic) &&
      ((body.code === "COMPILE_ERROR" && response.status === 200 && body.errors.length > 0) ||
       (body.code === "INVALID_SKETCH" && response.status === 400))) {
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
  const baseline = sketch(0);
  const profile = { ...baseline, files: [...baseline.files, {
    path: "sketch.yaml", content: "default_profile: local\nprofiles:\n  local:\n    fqbn: arduino:avr:mega\n",
  }] };
  async function observe(body) {
    try {
      const bearer = await signToken(key);
      const response = await fetcher(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(120_000),
        headers: { "Content-Type": "application/json", Origin: url.origin, Authorization: "Bearer " + bearer },
        body: JSON.stringify(body),
      });
      return await inspectReply(response, body.sketch);
    } catch {
      return inconclusive;
    }
  }

  const first = await observe(baseline);
  const second = await observe(profile);
  let comparison = "INCONCLUSIVE";
  if (first.digest && second.digest) comparison = first.digest === second.digest ? "PASS" : "FAIL";
  if (first.digest && second.code === "SKETCH_REJECTED") comparison = "FAIL";
  const rows = [first, second].map(({ verdict, code }) => ({ verdict, code }));
  const failed = comparison === "FAIL" || rows.some(row => row.verdict === "FAIL");
  return { verdict: failed ? "FAIL" : "INCONCLUSIVE", rows, profile: comparison,
    filesystem: "INCONCLUSIVE", outbound: "INCONCLUSIVE" };
}

if (import.meta.main) await cli(probes);
