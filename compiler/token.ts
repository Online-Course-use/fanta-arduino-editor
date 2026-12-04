import { errors, importSPKI, jwtVerify } from "jose";
import { CompileProblem } from "./problem.js";

const AUDIENCE = "fanta-arduino-compile";
const MAX_TOKEN_LENGTH = 4096;
let configuredKey: { pem: string; key: Awaited<ReturnType<typeof importSPKI>> } | undefined;

export async function verifyCompileToken(authorization: string | null, pem: string | undefined): Promise<string> {
  const token = authorization?.match(/^Bearer ([A-Za-z0-9_.-]+)$/i)?.[1];
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    throw new CompileProblem("INVALID_TOKEN");
  }
  if (!pem) {
    throw new CompileProblem("INTERNAL_ERROR");
  }

  if (configuredKey?.pem !== pem) {
    try {
      configuredKey = { pem, key: await importSPKI(pem.replace(/\\n/g, "\n").trim(), "ES256") };
    } catch {
      throw new CompileProblem("INTERNAL_ERROR");
    }
  }

  try {
    const { payload } = await jwtVerify(token, configuredKey.key, {
      algorithms: ["ES256"],
      audience: AUDIENCE,
      requiredClaims: ["exp", "sub", "jti"],
    });
    if (!payload.sub?.trim() || !payload.jti?.trim()) {
      throw new CompileProblem("INVALID_TOKEN");
    }
    return payload.sub;
  } catch (error) {
    throw new CompileProblem(error instanceof errors.JWTExpired ? "TOKEN_EXPIRED" : "INVALID_TOKEN");
  }
}
