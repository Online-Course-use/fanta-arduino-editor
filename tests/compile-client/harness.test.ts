import { EventEmitter } from "node:events";
import { IncomingMessage } from "node:http";
import type { ServerResponse } from "node:http";
import { Socket } from "node:net";
import { exportPKCS8, generateKeyPair, jwtVerify } from "jose";
import type { Plugin, UserConfig, ViteDevServer } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTokenIssuer, handleHarnessRequest, harnessMiddleware, proxyCompileTo } from "../../harness/server.js";
import harnessConfig from "../../harness/vite.config.js";

const origin = "http://127.0.0.1:5777";
const deployed = "https://compile.example.invalid";
const configEnv = { mode: "test", command: "serve" } as const;
type Middleware = ReturnType<typeof harnessMiddleware>;

function request(path: string, init?: RequestInit): Request {
  return new Request(origin + path, { method: "POST", headers: { Origin: origin }, ...init });
}

function callMiddleware(
  middleware: Middleware,
  { path, host = "127.0.0.1:5777", body }: { path: string; host?: string; body?: string },
): Promise<{ status: number; body?: Buffer }> {
  const socket = new Socket();
  Object.defineProperty(socket, "localPort", { value: 5777 });
  const incoming = new IncomingMessage(socket);
  incoming.url = path;
  incoming.method = "POST";
  incoming.headers = { host, origin, "content-type": "application/json" };
  if (body !== undefined) incoming.push(Buffer.from(body));
  incoming.push(null);

  return new Promise((resolve, reject) => {
    const outgoing = Object.assign(new EventEmitter(), {
      statusCode: 200,
      destroyed: false,
      writableEnded: false,
      setHeader: vi.fn(),
      end(body?: Buffer) {
        this.writableEnded = true;
        resolve({ status: this.statusCode, body });
      },
    });
    middleware(incoming, outgoing as unknown as ServerResponse, () => reject(new Error("Route was not handled")));
  });
}

function configuredMiddleware(config: UserConfig, ssrLoadModule: ViteDevServer["ssrLoadModule"]): Middleware {
  const plugin = config.plugins?.[0] as Plugin | undefined;
  if (typeof plugin?.configureServer !== "function") throw new Error("Missing harness plugin");
  const use = vi.fn<(middleware: Middleware) => void>();
  const server = { ssrLoadModule, middlewares: { use } } as unknown as ViteDevServer;
  plugin.configureServer.call({
    meta: { rollupVersion: "test", rolldownVersion: "test", viteVersion: "test", watchMode: false },
    error: message => { throw new Error(typeof message === "string" ? message : message.message); },
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }, server);
  expect(use).toHaveBeenCalledTimes(1);
  return use.mock.calls[0][0];
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("harness routes without starting a server", () => {
  it("denies cross-origin or missing-origin calls before signing or compiling", async () => {
    const routes = { issueToken: vi.fn(), compile: vi.fn() };

    expect((await handleHarnessRequest(request("/api/harness-token", {
      headers: { Origin: "https://other.example.invalid" },
    }), routes)).status).toBe(403);
    expect((await handleHarnessRequest(request("/api/compile", {
      headers: { Origin: origin, "Sec-Fetch-Site": "cross-site" },
    }), routes)).status).toBe(403);
    expect((await handleHarnessRequest(request("/api/harness-token", { headers: {} }), routes)).status).toBe(403);
    expect((await handleHarnessRequest(request("/api/harness-token", { method: "GET" }), routes)).status).toBe(405);
    expect(routes.issueToken).not.toHaveBeenCalled();
    expect(routes.compile).not.toHaveBeenCalled();
  });

  it("denies a non-loopback URL even when the caller supplies its own same-origin header", async () => {
    const routes = { issueToken: vi.fn(), compile: vi.fn() };
    const other = "http://evil.invalid";
    const response = await handleHarnessRequest(new Request(other + "/api/harness-token", {
      method: "POST",
      headers: { Origin: other, "Sec-Fetch-Site": "same-origin" },
    }), routes);
    expect(response.status).toBe(403);
    expect(routes.issueToken).not.toHaveBeenCalled();
  });

  it.each(["evil.invalid:5777", "127.0.0.1:5778"])("rejects mismatched Host %s in middleware", async host => {
    const issueToken = vi.fn(async () => "test-token");
    const compile = vi.fn();
    const middleware = harnessMiddleware({ issueToken, compile });
    const response = await callMiddleware(middleware, { path: "/api/harness-token", host });
    expect(response.status).toBe(403);
    expect(issueToken).not.toHaveBeenCalled();
    expect(compile).not.toHaveBeenCalled();
  });

  it("signs ten-minute ES256 compile tokens with random subjects and IDs", async () => {
    const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
    const pem = (await exportPKCS8(privateKey)).replace(/\n/g, "\\n");
    const routes = { issueToken: createTokenIssuer(pem), compile: vi.fn() };

    const tokens = [];
    for (let i = 0; i < 2; i++) {
      const response = await handleHarnessRequest(request("/api/harness-token"), routes);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const { token } = await response.json() as { token: string };
      const { payload } = await jwtVerify(token, publicKey, {
        algorithms: ["ES256"], audience: "fanta-arduino-compile", requiredClaims: ["iat", "exp", "sub", "jti"],
      });
      expect(payload.exp! - payload.iat!).toBe(600);
      tokens.push(payload);
    }
    expect(tokens[0].sub).not.toBe(tokens[1].sub);
    expect(tokens[0].jti).not.toBe(tokens[1].jti);
  });

  it("passes the local same-origin compile request and body to an injected handler", async () => {
    const compile = vi.fn(async (incoming: Request) => {
      expect(incoming.headers.get("Origin")).toBe(origin);
      expect(incoming.headers.get("Authorization")).toBe("Bearer test");
      expect(await incoming.json()).toEqual({ sketch: "Blink" });
      return Response.json({ status: "success" });
    });
    const response = await handleHarnessRequest(request("/api/compile", {
      headers: { Origin: origin, Authorization: "Bearer test", "Content-Type": "application/json" },
      body: JSON.stringify({ sketch: "Blink" }),
    }), { issueToken: vi.fn(), compile });
    expect(response.status).toBe(200);
    expect(compile).toHaveBeenCalledTimes(1);
  });

  it("rewrites the proxy Origin and preserves the token and body without connecting anywhere", async () => {
    const fetch = vi.fn(async (url: URL, init: RequestInit) => {
      const forwarded = new Request(url, init);
      expect(forwarded.url).toBe(deployed + "/api/compile");
      expect(forwarded.headers.get("Origin")).toBe(deployed);
      expect(forwarded.headers.get("Authorization")).toBe("Bearer test");
      expect(forwarded.redirect).toBe("error");
      expect(await forwarded.json()).toEqual({ sketch: "Blink" });
      return Response.json({ status: "error", code: "RATE_LIMITED" }, {
        status: 429, headers: { "Retry-After": "4" },
      });
    });
    vi.stubGlobal("fetch", fetch);
    const compile = proxyCompileTo(deployed);
    const response = await handleHarnessRequest(request("/api/compile", {
      headers: { Origin: origin, Authorization: "Bearer test", "Content-Type": "application/json" },
      body: JSON.stringify({ sketch: "Blink" }),
    }), { issueToken: vi.fn(), compile });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("4");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("default harness Vite config without starting a server", () => {
  it("listens on IPv4 loopback and uses the local handler when the proxy origin is blank", async () => {
    vi.stubEnv("HARNESS_COMPILE_ORIGIN", "   ");
    vi.stubEnv("COMPILE_RUNNER", "local");
    const config = harnessConfig(configEnv);
    expect(config.server?.host).toBe("127.0.0.1");

    const handleCompile = vi.fn(async (incoming: Request) => {
      expect(incoming.headers.get("Origin")).toBe(origin);
      expect(await incoming.json()).toEqual({ sketch: "Blink" });
      return Response.json({ source: "local" });
    });
    const ssrLoadModule = vi.fn(async () => ({ handleCompile }));
    const middleware = configuredMiddleware(config, ssrLoadModule);
    const response = await callMiddleware(middleware, { path: "/api/compile", body: '{"sketch":"Blink"}' });
    expect(response.status).toBe(200);
    expect(response.body?.toString()).toBe('{"source":"local"}');
    expect(ssrLoadModule).toHaveBeenCalledWith(expect.stringContaining("/compiler/handler.ts"));
    expect(handleCompile).toHaveBeenCalledTimes(1);
  });

  it("uses the proxy when HARNESS_COMPILE_ORIGIN contains an HTTPS origin", async () => {
    vi.stubEnv("HARNESS_COMPILE_ORIGIN", " " + deployed + " ");
    vi.stubEnv("COMPILE_RUNNER", "local");
    const fetch = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.href).toBe(deployed + "/api/compile");
      expect(new Headers(init.headers).get("Origin")).toBe(deployed);
      return Response.json({ source: "proxy" });
    });
    vi.stubGlobal("fetch", fetch);
    const ssrLoadModule = vi.fn();
    const middleware = configuredMiddleware(harnessConfig(configEnv), ssrLoadModule);
    const response = await callMiddleware(middleware, { path: "/api/compile", body: '{"sketch":"Blink"}' });
    expect(response.status).toBe(200);
    expect(response.body?.toString()).toBe('{"source":"proxy"}');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(ssrLoadModule).not.toHaveBeenCalled();
  });

  it("rejects a non-HTTPS proxy origin when loading the default config", () => {
    vi.stubEnv("HARNESS_COMPILE_ORIGIN", "http://compile.example.invalid");
    expect(() => harnessConfig(configEnv)).toThrow("must be an HTTPS origin");
  });
});
