import { exportSPKI, generateKeyPair, SignJWT } from "jose";
import { expect, it } from "vitest";
import { createTokenVerifier, TOKEN_AUDIENCE } from "../../src/host/token.js";

it("只接受由指定公鑰驗證、帶有效 exp 與編輯器 aud 的 ES256 權杖", async () => {
  const keys = await generateKeyPair("ES256", { extractable: true });
  const verify = createTokenVerifier((await exportSPKI(keys.publicKey)).replace(/\n/g, "\\n"));
  async function sign(aud: string, exp?: number, key = keys.privateKey) {
    const jwt = new SignJWT({}).setProtectedHeader({ alg: "ES256" }).setAudience(aud);
    if (exp !== undefined) jwt.setExpirationTime(exp);
    return jwt.sign(key);
  }
  const future = Math.floor(Date.now() / 1000) + 600;
  expect(await verify(await sign(TOKEN_AUDIENCE, future))).toBe("valid");
  expect(await verify(await sign(TOKEN_AUDIENCE, 1))).toBe("expired");
  expect(await verify(await sign("fanta-arduino-compile", future))).toBe("invalid");
  expect(await verify(await sign(TOKEN_AUDIENCE))).toBe("invalid");
  expect(await verify(await sign(TOKEN_AUDIENCE, future, (await generateKeyPair("ES256")).privateKey))).toBe("invalid");
});
