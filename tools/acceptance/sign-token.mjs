import { randomUUID } from "node:crypto";
import { importPKCS8, SignJWT } from "jose";

export function requireConsent(args) {
  if (!args.includes("--i-understand-cost")) throw new Error("需要 --i-understand-cost。");
}

export async function signingKey(env) {
  const pem = env.HARNESS_TOKEN_PRIVATE_KEY;
  if (!pem?.trim()) throw new Error("缺少測試私鑰。");
  return importPKCS8(pem.replace(/\\n/g, "\n").trim(), "ES256");
}

export function signToken(key, sub = randomUUID(), overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    aud: "fanta-arduino-compile", sub, jti: randomUUID(), iat: now, exp: now + 600, ...overrides,
  }).setProtectedHeader({ alg: "ES256" }).sign(key);
}

if (import.meta.main) {
  try {
    requireConsent(process.argv.slice(2));
    await signToken(await signingKey(process.env), process.env.ACCEPTANCE_SUB || randomUUID());
    console.log("測試權杖簽發成功。");
  } catch {
    console.error("簽發失敗。請檢查費用確認旗標與測試私鑰設定。");
    process.exitCode = 1;
  }
}
