import { errors, importSPKI, jwtVerify } from "jose";

export const TOKEN_AUDIENCE = "fanta-arduino-editor";
export function createTokenVerifier(pem: string) {
  const key = importSPKI(pem.replace(/\\n/g, "\n").trim(), "ES256").catch(() => null);
  return async (token: string): Promise<"valid" | "invalid" | "expired"> => {
    const publicKey = await key;
    if (!publicKey) return "invalid";
    try {
      await jwtVerify(token, publicKey, { algorithms: ["ES256"], audience: TOKEN_AUDIENCE, requiredClaims: ["exp"] });
      return "valid";
    } catch (error) {
      return error instanceof errors.JWTExpired ? "expired" : "invalid";
    }
  };
}
