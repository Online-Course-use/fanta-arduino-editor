import { exportPKCS8, generateKeyPair, jwtVerify } from "jose";
import { expect, it, vi } from "vitest";
import { createTokenIssuer, handleHarnessRequest } from "../../harness/server.js";
import { createHarnessConfig } from "../../harness/vite.config.js";

it("測試父頁從同一個 Vite 根目錄開啟編輯器，允許其本機來源", () => {
  const config = createHarnessConfig("test");
  expect(config.server?.host).toBe("127.0.0.1");
  expect(config.define?.["import.meta.env.VITE_ALLOWED_ORIGINS"]).toContain("http://127.0.0.1:5173");
  expect(config.root).toBe(config.envDir);
});

it("兩種本機端點只簽發各自 audience，回傳到期時間與禁止快取標頭", async () => {
  const origin = "http://127.0.0.1:5173";
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  const pem = await exportPKCS8(privateKey);
  const routes = {
    issueToken: createTokenIssuer(pem), issueEmbedToken: createTokenIssuer(pem, "fanta-arduino-editor"), compile: vi.fn(),
  };
  for (const [path, audience] of [["/api/harness-embed-token", "fanta-arduino-editor"], ["/api/harness-token", "fanta-arduino-compile"]]) {
    const req = (source: string) => new Request(origin + path, { method: "POST", headers: { Origin: source } });
    expect((await handleHarnessRequest(req("https://other.invalid"), routes)).status).toBe(403);
    const response = await handleHarnessRequest(req(origin), routes);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { token, expiresAt } = await response.json() as { token: string; expiresAt: number };
    const { payload } = await jwtVerify(token, publicKey, { algorithms: ["ES256"], audience });
    expect(expiresAt).toBe(payload.exp! * 1000);
    expect(payload.exp! - payload.iat!).toBe(600);
  }
});
