import { randomUUID } from "node:crypto";
import { generateKeyPair } from "jose";
import { cli, createClient, row, sketch } from "./common.mjs";
import { signToken } from "./sign-token.mjs";

export const checks = ["缺少權杖", "過期權杖", "錯誤受眾", "缺少 sub", "缺少 jti", "錯誤簽章",
  "缺少 Origin", "錯誤 Origin", "本體超過 4 MiB", "無效 JSON", "未知開發板",
  "非單層檔名", "空函式庫清單的 profile 可編譯（僅驗證相容性，隔離另驗）",
  "清單外函式庫", "本機目錄相依", "超過 16 KiB 的 sketch.yaml",
  "忽略平台索引網址", "拒絕含斜線的函式庫名稱", "拒絕超過八層的 YAML"];

export async function attacks(options) {
  const client = await createClient(options);
  const body = sketch(0);
  const valid = await client.token();
  const wrongKey = await generateKeyPair("ES256");
  const yaml = { path: "sketch.yaml", content: "default_profile: classroom\nprofiles:\n  classroom:\n    libraries: []\n" };
  const withManifest = content => {
    const program = sketch(0);
    return { ...program, files: [...program.files, { path: "sketch.yaml", content }] };
  };
  const cases = [
    [401, "INVALID_TOKEN", body, null],
    [401, "TOKEN_EXPIRED", body, await client.token(undefined, { exp: Math.floor(Date.now() / 1000) - 60 })],
    [401, "INVALID_TOKEN", body, await client.token(undefined, { aud: "test-other" })],
    [401, "INVALID_TOKEN", body, await client.token(undefined, { sub: undefined })],
    [401, "INVALID_TOKEN", body, await client.token(undefined, { jti: undefined })],
    [401, "INVALID_TOKEN", body, await signToken(wrongKey.privateKey)],
    [403, "FORBIDDEN_ORIGIN", body, valid, null],
    [403, "FORBIDDEN_ORIGIN", body, valid, "https://other.invalid"],
    [413, "TOO_LARGE", " ".repeat(4 * 1024 * 1024 + 1), valid],
    [400, "INVALID_SKETCH", "{", valid],
    [400, "UNKNOWN_BOARD", { ...body, boardId: "__proto__" }, valid],
    [400, "INVALID_SKETCH", { ...body, files: [...body.files, { path: "../example.txt", content: "" }] }, valid],
    [200, "OK", { ...body, files: [...body.files, yaml] }, valid],
    [400, "LIBRARY_NOT_AVAILABLE", withManifest("profiles:\n  uno:\n    libraries:\n      - ClassroomFixture (1.0.0)\n"), valid],
    [400, "LIBRARY_NOT_AVAILABLE", withManifest("profiles:\n  uno:\n    libraries:\n      - dir: classroom-fixture\n"), valid],
    [413, "TOO_LARGE", withManifest("#" + "a".repeat(16 * 1024)), valid],
    [200, "OK", withManifest("profiles:\n  uno:\n    platforms:\n      - platform: arduino:avr\n        platform_index_url: https://example.invalid/index.json\n"), valid],
    [400, "INVALID_SKETCH", withManifest("libraries:\n  - examples/Servo (1.0.0)\n"), valid],
    [400, "INVALID_SKETCH", withManifest(Array.from({ length: 9 }, (_, depth) => "  ".repeat(depth) + "nested:").join("\n")), valid],
  ];
  const rows = [];
  for (const [status, code, payload, token, origin] of cases) {
    const reply = await client.send(payload, token, origin);
    rows.push(row(rows.length + 1, reply, reply.status === status && reply.code === code));
  }

  const bearer = await client.token(randomUUID());
  const burst = await Promise.all(Array.from({ length: 11 }, (_, i) => client.send(sketch(i + 1), bearer)));
  // The rate limiter chooses the rejected request. Display rejections last.
  const quotaRows = [...burst.filter(r => r.code !== "RATE_LIMITED"), ...burst.filter(r => r.code === "RATE_LIMITED")];
  for (const [i, reply] of quotaRows.entries()) {
    const pass = i < 10 ? reply.status === 200 && reply.code === "OK" :
      reply.status === 429 && reply.code === "RATE_LIMITED" &&
      reply.retrySeconds > 0 && reply.retrySeconds === reply.retryHeader;
    rows.push(row(rows.length + 1, reply, pass));
  }
  // File and network isolation require independent evidence.
  return { suite: "attacks", quotaMode: "concurrent", verdict: rows.every(r => r.pass) ? "PASS" : "FAIL", rows };
}

if (import.meta.main) await cli(attacks);
