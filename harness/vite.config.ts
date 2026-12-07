import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, normalizePath } from "vite";
import type { UserConfig } from "vite";
import { createTokenIssuer, harnessMiddleware, proxyCompileTo } from "./server.js";
import type { CompileHandler } from "./server.js";

const project = fileURLToPath(new URL("..", import.meta.url));
const handlerUrl = "/@fs/" + normalizePath(fileURLToPath(new URL("../compiler/handler.ts", import.meta.url)));

export function createHarnessConfig(mode: string): UserConfig {
  const env = loadEnv(mode, project, "");
  const deployedOrigin = env.HARNESS_COMPILE_ORIGIN?.trim();
  const proxy = deployedOrigin ? proxyCompileTo(deployedOrigin) : undefined;
  return {
    root: project,
    envDir: project,
    define: {
      "import.meta.env.VITE_ALLOWED_ORIGINS": JSON.stringify(
        [env.VITE_ALLOWED_ORIGINS, "http://127.0.0.1:5173"].filter(Boolean).join(","),
      ),
    },
    server: { host: "127.0.0.1", port: 5173, strictPort: true, cors: false, fs: { allow: [project] } },
    plugins: [{
      name: "local-harness-api",
      apply: "serve",
      configureServer(server) {
        const issueToken = createTokenIssuer(env.HARNESS_TOKEN_PRIVATE_KEY);
        const issueEmbedToken = createTokenIssuer(env.HARNESS_TOKEN_PRIVATE_KEY, "fanta-arduino-editor");
        const compile: CompileHandler = proxy ?? (async (request) => {
          if (env.COMPILE_RUNNER !== "local") throw new Error("Set COMPILE_RUNNER=local");
          for (const key of ["COMPILE_RUNNER", "ARDUINO_CLI_PATH", "VITE_TOKEN_PUBLIC_KEY"]) {
            if (env[key] !== undefined) process.env[key] ??= env[key];
          }
          const module = await server.ssrLoadModule(handlerUrl);
          return module.handleCompile(request) as Promise<Response>;
        });
        const routes = harnessMiddleware({ issueToken, issueEmbedToken, compile });
        server.middlewares.use((request, response, next) => {
          if (request.url === "/") {
            response.writeHead(302, { Location: "/harness/" }).end();
            return;
          }
          routes(request, response, next);
        });
      },
    }],
  };
}

export default defineConfig(({ mode }) => createHarnessConfig(mode));
