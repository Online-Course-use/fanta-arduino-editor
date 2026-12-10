import { execFile } from "node:child_process";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { CompileProblem } from "./problem.js";
import {
  compileArgs, COMPILE_TIMEOUT_MS, MAX_CLI_OUTPUT_BYTES, MAX_HEX_BYTES,
  type CompileRunner, type RunnerCommandOutput, type RunnerPaths,
} from "./runner.js";

function invoke(cli: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number) {
  return new Promise<RunnerCommandOutput>((accept, reject) => {
    execFile(cli, args, {
      cwd, env, timeout, maxBuffer: MAX_CLI_OUTPUT_BYTES, encoding: "utf8", windowsHide: true,
    }, (error, stdout) => {
      if (!error) accept({ exitCode: 0, stdout });
      else if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") accept({ exitCode: 1, stdout: "", outputLimited: true });
      else if (error.killed && error.signal === "SIGTERM") reject(new CompileProblem("TIMEOUT"));
      else if (typeof error.code === "number") accept({ exitCode: error.code, stdout });
      else reject(new CompileProblem("INTERNAL_ERROR"));
    });
  });
}

async function readHex(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    if (size === 0 || size > MAX_HEX_BYTES) throw new CompileProblem("INTERNAL_ERROR");
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

function cliEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const allowed = new Set([
    "PATH", "SYSTEMROOT", "WINDIR", "PATHEXT", "COMSPEC", "TEMP", "TMP", "TMPDIR",
    "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "APPDATA",
    "ARDUINO_DIRECTORIES_DATA", "ARDUINO_DIRECTORIES_USER",
  ]);
  const base = Object.fromEntries(Object.entries(env).filter(([key]) => allowed.has(key.toUpperCase())));
  return {
    ...base,
    ARDUINO_LOCALE: "en",
    ARDUINO_UPDATER_ENABLE_NOTIFICATION: "false",
    ARDUINO_METRICS_ENABLED: "false",
    ARDUINO_NETWORK_PROXY: "http://127.0.0.1:1",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
  };
}

export function createLocalRunner(env: NodeJS.ProcessEnv): CompileRunner {
  return async (input) => {
    const cli = env.ARDUINO_CLI_PATH;
    if (env.NODE_ENV === "production" || Object.keys(env).some((key) => /^VERCEL(?:_|$)/i.test(key)) ||
        !cli || !isAbsolute(cli)) {
      throw new CompileProblem("INTERNAL_ERROR");
    }

    const tempRoot = resolve(tmpdir());
    const work = resolve(await mkdtemp(join(tempRoot, "fanta-arduino-compile-")));
    if (dirname(work) !== tempRoot) throw new CompileProblem("INTERNAL_ERROR");
    const sketchbook = env.ARDUINO_DIRECTORIES_USER ?? join(homedir(), "Documents", "Arduino");
    const paths: RunnerPaths = {
      sketch: join(work, "src", input.sketch),
      cache: join(work, "cache"),
      output: join(work, "out"),
      libraries: [join(sketchbook, "libraries")],
    };
    const childEnv = { ...cliEnvironment(env), ARDUINO_BUILD_CACHE_PATH: paths.cache };

    try {
      if (input.libraries.length) {
        const installed = await invoke(cli, ["lib", "list", "--json"], work, childEnv, 5_000);
        if (installed.outputLimited) return { ...installed, paths };
        if (installed.exitCode !== 0) throw new CompileProblem("INTERNAL_ERROR");
        const records: unknown = JSON.parse(installed.stdout).installed_libraries;
        const available = Array.isArray(records) ? records : [];
        if (!input.libraries.every(({ name, version }) =>
          available.some((item) => typeof item?.library?.name === "string" &&
            item.library.name.toLowerCase() === name.toLowerCase() && item.library.version === version))) {
          throw new CompileProblem("LIBRARY_NOT_FOUND");
        }
      }

      await Promise.all([paths.sketch, paths.output].map((path) => mkdir(path, { recursive: true })));
      for (const { path, content } of input.files) {
        if (path !== "sketch.yaml") await writeFile(join(paths.sketch, path), content, { flag: "wx" });
      }
      const result = await invoke(cli, compileArgs(input, paths), work, childEnv, COMPILE_TIMEOUT_MS);
      const hex = result.exitCode === 0 ? await readHex(join(paths.output, input.sketch + ".ino.hex")) : undefined;
      return { ...result, hex, paths };
    } finally {
      try {
        await rm(work, { recursive: true, force: true });
      } catch {
        console.warn("無法清理本機編譯暫存資料夾。");
      }
    }
  };
}
