import { generateKeyPairSync } from "node:crypto";
import { expect, it, vi } from "vitest";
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
function success(data = "blink", encoding = "utf8") {
  const text = hex(data);
  return { status: "success", cached: false, uploader: "stk500v1", chip: "atmega328p",
    log: "", warnings: [], size: { flash: [128, 32256], ram: [9, 2048] },
    files: [{ name: "Blink.ino.hex", address: null, encoding,
    data: encoding === "base64" ? Buffer.from(text).toString("base64") : text }] };
}
function server(...responses) {
  return vi.fn(async () => {
    const body = responses.length > 1 ? responses.shift() : responses[0];
    return typeof body === "string" ? new Response(body) : Response.json(body);
  });
}

it("sends only the control and local profile to the specified origin", async () => {
  const fetcher = server(success(), success("blink", "base64"));
  const result = await probes({ args, env, fetcher });
  expect(result).toEqual({ verdict: "INCONCLUSIVE", profile: "PASS", filesystem: "INCONCLUSIVE",
    outbound: "INCONCLUSIVE", rows: Array(2).fill({ verdict: "PASS", code: "NO_MATCH" }) });
  const [[url, first], [secondUrl, second]] = fetcher.mock.calls;
  expect([url.href, secondUrl.href]).toEqual(Array(2).fill(env.ACCEPTANCE_ORIGIN + "/api/compile"));
  expect(first.redirect).toBe("error");
  expect(second.headers.Origin).toBe(env.ACCEPTANCE_ORIGIN);
  const control = JSON.parse(first.body).files;
  const profile = JSON.parse(second.body).files;
  expect(profile[0]).toEqual(control[0]);
  expect(profile[1].content).toContain("default_profile: local");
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
  expect(result.verdict).toBe("INCONCLUSIVE");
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

it.each([[[], env.ACCEPTANCE_ORIGIN], [args, undefined], [args, "http://example.invalid"],
  [args, "https://example.invalid/redirect"]])("requires consent and a valid explicit origin", async (flags, origin) => {
  const fetcher = server(success());
  await expect(probes({ args: flags, env: { ...env, ACCEPTANCE_ORIGIN: origin }, fetcher })).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
