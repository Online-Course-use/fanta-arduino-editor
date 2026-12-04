import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, normalizePath } from "vite";
import type { UserConfig } from "vite";
import { createTokenIssuer, harnessMiddleware, proxyCompileTo } from "./server.js";
import type { CompileHandler } from "./server.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const project = fileURLToPath(new URL("..", import.meta.url));
const handlerUrl = "/@fs/" + normalizePath(fileURLToPath(new URL("../compiler/handler.ts", import.meta.url)));

export function createHarnessConfig(mode: string): UserConfig {
  const env = loadEnv(mode, project, "");
  const deployedOrigin = env.HARNESS_COMPILE_ORIGIN?.trim();
  const proxy = deployedOrigin ? proxyCompileTo(deployedOrigin) : undefined;
  return {
    root,
    envDir: project,
    server: { host: "127.0.0.1", cors: false, fs: { allow: [project] } },
    plugins: [{
      name: "local-harness-api",
      apply: "serve",
      configureServer(server) {
        const issueToken = createTokenIssuer(env.HARNESS_TOKEN_PRIVATE_KEY);
        const compile: CompileHandler = proxy ?? (async (request) => {
          if (env.COMPILE_RUNNER !== "local") throw new Error("Set COMPILE_RUNNER=local");
          for (const key of ["COMPILE_RUNNER", "ARDUINO_CLI_PATH", "VITE_TOKEN_PUBLIC_KEY"]) {
            if (env[key] !== undefined) process.env[key] ??= env[key];
          }
          const module = await server.ssrLoadModule(handlerUrl);
          return module.handleCompile(request) as Promise<Response>;
        });
        server.middlewares.use(harnessMiddleware({ issueToken, compile }));
      },
    }],
  };
}

export default defineConfig(({ mode }) => createHarnessConfig(mode));
