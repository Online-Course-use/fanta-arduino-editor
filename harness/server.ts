import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { decodeJwt, importPKCS8, SignJWT } from "jose";

const tokenPath = "/api/harness-token";
const embedPath = "/api/harness-embed-token";
const compilePath = "/api/compile";

export type CompileHandler = (request: Request) => Promise<Response>;

export function createTokenIssuer(
  pem: string | undefined, audience: "fanta-arduino-compile" | "fanta-arduino-editor" = "fanta-arduino-compile",
): () => Promise<string> {
  let key: ReturnType<typeof importPKCS8> | undefined;
  return async () => {
    if (!pem?.trim()) throw new Error("Missing harness signing key");
    key ??= importPKCS8(pem.replace(/\\n/g, "\n").trim(), "ES256");
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: "ES256" })
      .setAudience(audience)
      .setSubject(randomUUID())
      .setJti(randomUUID())
      .setIssuedAt(now)
      .setExpirationTime(now + 600)
      .sign(await key);
  };
}

export function proxyCompileTo(deployedOrigin: string): CompileHandler {
  const target = new URL(deployedOrigin);
  if (target.protocol !== "https:" || target.username || target.password || target.href !== target.origin + "/") {
    throw new Error("The deployed compile target must be an HTTPS origin");
  }
  const endpoint = new URL(compilePath, target);

  return async (request) => {
    const headers = new Headers(request.headers);
    headers.set("Origin", target.origin);
    const init = {
      method: "POST",
      headers,
      body: request.body,
      signal: request.signal,
      duplex: "half",
      redirect: "error",
    } as const;
    return fetch(endpoint, init);
  };
}

interface HarnessRoutes {
  issueToken: () => Promise<string>;
  issueEmbedToken?: () => Promise<string>;
  compile: CompileHandler;
}

export async function handleHarnessRequest(request: Request, routes: HarnessRoutes): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (
    url.protocol !== "http:" || url.hostname !== "127.0.0.1" ||
    origin !== url.origin || (fetchSite !== null && fetchSite !== "same-origin")
  ) {
    return Response.json({ message: "只接受來自本機測試頁的請求。" }, { status: 403 });
  }
  if (request.method !== "POST") {
    return Response.json({ message: "此端點只接受 POST。" }, { status: 405, headers: { Allow: "POST" } });
  }

  if (url.pathname === tokenPath || url.pathname === embedPath) {
    try {
      const issue = url.pathname === embedPath ? routes.issueEmbedToken : routes.issueToken;
      if (!issue) throw new Error("Missing token issuer");
      const token = await issue();
      const expiresAt = decodeJwt(token).exp! * 1000;
      return Response.json({ token, expiresAt }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return Response.json({ message: "無法簽發測試權杖，請檢查本機測試私鑰設定。" }, { status: 500 });
    }
  }

  if (url.pathname !== compilePath) return new Response(null, { status: 404 });
  try {
    return await routes.compile(request);
  } catch {
    return Response.json(
      { status: "error", code: "INTERNAL_ERROR", message: "測試頁無法連上編譯服務，請檢查設定後再試。", errors: [], log: "" },
      { status: 500 },
    );
  }
}

const forwardedRequestHeaders = ["origin", "sec-fetch-site", "authorization", "content-type", "content-length"];
const forwardedResponseHeaders = ["content-type", "retry-after", "allow"];

export function harnessMiddleware(routes: HarnessRoutes) {
  return (incoming: IncomingMessage, outgoing: ServerResponse, next: () => void): void => {
    const path = (incoming.url ?? "").split("?", 1)[0];
    if (path !== tokenPath && path !== embedPath && path !== compilePath) {
      next();
      return;
    }

    outgoing.setHeader("Cache-Control", "no-store");
    const port = incoming.socket.localPort;
    const host = `127.0.0.1${port === 80 ? "" : `:${port}`}`;
    if (incoming.headers.host !== host) {
      outgoing.statusCode = 403;
      outgoing.end();
      incoming.resume();
      return;
    }

    const abort = new AbortController();
    outgoing.once("close", () => {
      if (!outgoing.writableEnded) abort.abort();
    });
    void (async () => {
      const headers = new Headers();
      for (const key of forwardedRequestHeaders) {
        const value = incoming.headers[key];
        if (typeof value === "string") headers.set(key, value);
      }
      const method = incoming.method ?? "GET";
      const init = {
        method,
        headers,
        body: method === "POST" && path === compilePath
          ? Readable.toWeb(incoming) as ReadableStream<Uint8Array>
          : null,
        duplex: "half",
        signal: abort.signal,
      };
      const request = new Request(`http://${host}${path}`, init);
      const response = await handleHarnessRequest(request, routes);
      const body = Buffer.from(await response.arrayBuffer());
      if (abort.signal.aborted) return;
      outgoing.statusCode = response.status;
      for (const key of forwardedResponseHeaders) {
        const value = response.headers.get(key);
        if (value !== null) outgoing.setHeader(key, value);
      }
      outgoing.end(body);
    })().catch(() => {
      if (!outgoing.destroyed) {
        outgoing.statusCode = 500;
        outgoing.end();
      }
    }).finally(() => incoming.resume());
  };
}
