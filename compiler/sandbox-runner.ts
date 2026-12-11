import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { APIError, Sandbox, StreamError, type Session } from "@vercel/sandbox";
import { CompileProblem } from "./problem.js";
import {
  compileArgs, COMPILE_TIMEOUT_MS, MAX_CLI_OUTPUT_BYTES, MAX_HEX_BYTES,
  sandboxPaths, type CompileRunner, type RunnerCommandOutput,
} from "./runner.js";

const ARDUINO_HOST = "downloads.arduino.cc";
const ARDUINO_PROBE_URL = "https://" + ARDUINO_HOST + "/";
const DIRECT_PROBE_URL = "https://1.1.1.1/";
const COMPILER_LAUNCHER = "/usr/local/bin/arduino-sandbox";
const launcherFailures = new Map([
  [125, "SANDBOX_GUARD_REJECTED"],
  [126, "SANDBOX_EXEC_DENIED"],
  [127, "SANDBOX_LAUNCHER_UNAVAILABLE"],
]);
const CLEANUP_MS = 4_000;
// Provisional connection-failure codes. Narrow this list after observing deny-all in M0.
const NO_CONNECTION = new Set([5, 6, 7, 28, 35, 56, 97]);

interface SandboxCommand {
  cmd: string;
  args: string[];
  sudo?: boolean;
  env?: Record<string, string>;
  timeoutMs: number;
  signal: AbortSignal;
  stdout?: Writable;
  stderr?: Writable;
}
type SandboxSession = Pick<Session, "networkPolicy" | "writeFiles" | "readFile"> & {
  runCommand(command: SandboxCommand): Promise<{ exitCode: number }>;
};
type ActiveSandboxSession = SandboxSession & Pick<Session, "stop">;
type CreatedSandbox = Pick<Sandbox, "delete"> & { currentSession(): ActiveSandboxSession };
type SandboxProvider = {
  create(options: NonNullable<Parameters<typeof Sandbox.create>[0]>): Promise<CreatedSandbox>;
  get(options: Parameters<typeof Sandbox.get>[0]): Promise<Pick<Sandbox, "delete">>;
};

const sdk: SandboxProvider = {
  create: (options) => Sandbox.create(options),
  get: (options) => Sandbox.get(options),
};

function sandboxProblems(error: unknown): CompileProblem {
  if (error instanceof CompileProblem) return error;
  if (error instanceof APIError) {
    const payload = error.json as { code?: unknown; error?: { code?: unknown } } | undefined;
    const code = payload?.error?.code ?? payload?.code;
    if (error.response.status === 408 || error.response.status === 504 || code === "timeout" || code === "session_timeout") {
      return new CompileProblem("TIMEOUT");
    }
    if (error.response.status === 429 || error.response.status === 503 || code === "image_not_ready" ||
        code === "capacity_exceeded" || code === "rate_limited") {
      return new CompileProblem("BUSY");
    }
  }
  if ((error instanceof StreamError && error.code === "session_timeout") ||
      (error instanceof Error && error.name === "TimeoutError")) {
    return new CompileProblem("TIMEOUT");
  }
  return new CompileProblem("INTERNAL_ERROR");
}

async function probe(session: SandboxSession, url: string, signal: AbortSignal, timeoutSeconds: number, direct = false) {
  const seconds = String(timeoutSeconds);
  const options = ["--disable", "--silent", "--head", "--output", "/dev/null", "--connect-timeout", seconds, "--max-time", seconds];
  if (direct) options.push("--noproxy", "*");
  let summary = "";
  const stdout = new Writable({ write(chunk, _encoding, done) {
    if (summary.length < 96) summary += chunk.toString().slice(0, 96);
    done();
  } });
  const { exitCode } = await session.runCommand({ cmd: "curl", args: [...options, "--write-out",
    "%{time_connect}|%{num_connects}|%{remote_ip}", url], timeoutMs: timeoutSeconds * 1000 + 2000, signal, stdout });
  // A TLS or proxy error alone does not establish that no peer was reached.
  const noPeer = [5, 6, 7, 28].includes(exitCode) && /^0\.0+\|0\|$/.test(summary);
  return { exitCode, noPeer };
}

type CompilerIdentity = { uid: number; sudo: boolean };

async function prepareCompiler(session: SandboxSession, sketchPath: string, signal: AbortSignal): Promise<CompilerIdentity> {
  let identity = "";
  let exitCode: number;
  try {
    const result = await session.runCommand({
      cmd: COMPILER_LAUNCHER, args: ["prepare", sketchPath], timeoutMs: 5_000, signal,
      stdout: new Writable({ write(chunk, _encoding, done) {
        identity += chunk.toString();
        done();
      } }),
    });
    exitCode = result.exitCode;
  } catch (error) {
    console.warn("SANDBOX_PREPARE_COMMAND_FAILED", { phase: "prepare", exitCode: null, uid: null, sudo: false });
    const problem = sandboxProblems(error);
    throw problem.code === "TIMEOUT" ? problem : new CompileProblem("BUSY");
  }
  const credentials = /^(0|[1-9]\d{0,9})\n(\d+(?: \d+)*)$/.exec(identity.trim());
  if (exitCode !== 0 || !credentials) {
    const reason = exitCode === 0 ? "SANDBOX_PREPARE_INVALID_IDENTITY" : "SANDBOX_PREPARE_EXIT";
    console.warn(reason, { phase: "prepare", exitCode, uid: credentials ? Number(credentials[1]) : null, sudo: false });
    throw new CompileProblem("BUSY");
  }
  // A different user or extra groups need SDK elevation to perform the fixed drop.
  const uid = Number(credentials[1]);
  return { uid, sudo: uid !== 0 && !(uid === 1000 && credentials[2] === "1000") };
}

async function runCli(session: SandboxSession, args: string[], timeoutMs: number, signal: AbortSignal, proofDirs: string[], identity: CompilerIdentity):
  Promise<RunnerCommandOutput> {
  const limited = new AbortController();
  const commandSignal = AbortSignal.any([signal, limited.signal]);
  const stdout: Buffer[] = [];
  let bytes = 0;
  const capture = (chunks?: Buffer[]) => new Writable({
    write(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_CLI_OUTPUT_BYTES) limited.abort();
      else chunks?.push(chunk);
      callback();
    },
  });

  const started = performance.now();
  try {
    const { exitCode } = await session.runCommand({
      cmd: COMPILER_LAUNCHER, args, sudo: identity.sudo, env: proofDirs.length ? { CPLUS_INCLUDE_PATH: proofDirs.join(":") } : {},
      timeoutMs, signal: commandSignal,
      stdout: capture(stdout), stderr: capture(),
    });
    if (!limited.signal.aborted) {
      if (exitCode === 137) {
        throw new CompileProblem(performance.now() - started >= timeoutMs ? "TIMEOUT" : "BUSY");
      }
      if (exitCode === 124) throw new CompileProblem("TIMEOUT");
      // Launcher guard, missing executable, or setpriv setup failure.
      const reason = launcherFailures.get(exitCode);
      if (reason) {
        console.warn(reason, { phase: "compile", exitCode, uid: identity.uid, sudo: identity.sudo });
        throw new CompileProblem("BUSY");
      }
      return {
        exitCode,
        stdout: Buffer.concat(stdout).toString("utf8"),
      };
    }
  } catch (error) {
    if (!limited.signal.aborted) throw error;
  }
  return { exitCode: 1, stdout: "", outputLimited: true };
}

async function readHex(session: SandboxSession, path: string, signal: AbortSignal): Promise<string> {
  const stream = await session.readFile({ path }, { signal });
  if (!stream) throw new CompileProblem("INTERNAL_ERROR");

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const data of stream) {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    total += chunk.byteLength;
    if (total > MAX_HEX_BYTES) throw new CompileProblem("INTERNAL_ERROR");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function isMissing(error: unknown): boolean {
  return error instanceof APIError && error.response.status === 404;
}

async function cleanUp(sandbox: CreatedSandbox, session: ActiveSandboxSession | undefined): Promise<void> {
  if (session) {
    try {
      await session.stop({ signal: AbortSignal.timeout(CLEANUP_MS) });
    } catch (error) {
      if (!isMissing(error)) console.warn("無法停止編譯 Sandbox。");
    }
  }
  try {
    await sandbox.delete({ signal: AbortSignal.timeout(CLEANUP_MS) });
  } catch (error) {
    if (!isMissing(error)) console.warn("無法刪除編譯 Sandbox。");
  }
}

async function recoverUnconfirmedSandbox(provider: SandboxProvider, name: string): Promise<void> {
  try {
    const signal = AbortSignal.timeout(CLEANUP_MS);
    const sandbox = await provider.get({ name, resume: false, signal });
    await sandbox.delete({ signal });
  } catch (error) {
    if (!isMissing(error)) console.warn("無法清理建立結果未確認的編譯 Sandbox。");
  }
}

export function createSandboxRunner(image: string | undefined, provider: SandboxProvider = sdk): CompileRunner {
  return async (input, timing, deferCleanup) => {
    if (!image) throw new CompileProblem("INTERNAL_ERROR");
    const paths = sandboxPaths(input.sketch);
    const name = "compile-" + randomUUID();
    // A late lock takeover shares the 120 s HTTP budget with its wait and cleanup.
    const timeout = Math.min(90_000, 105_000 - (timing?.elapsedMs() ?? 0));
    if (timeout <= 0) throw new CompileProblem("BUSY");
    const signal = AbortSignal.timeout(timeout);
    let sandbox: CreatedSandbox | undefined;
    let session: ActiveSandboxSession | undefined;

    try {
      timing?.begin("create");
      sandbox = await provider.create({
        name, image, region: "hnd1", resources: { vcpus: 1 }, persistent: false, timeout,
        networkPolicy: "deny-all",
        signal,
      });
      // Pin all sketch operations to the same session so the SDK cannot resume a new one.
      session = sandbox.currentSession();

      timing?.begin("network");
      if (session.networkPolicy !== "deny-all") throw new CompileProblem("BUSY");
      const probeStart = performance.now();
      const probes = await Promise.all([
        probe(session, ARDUINO_PROBE_URL, signal, 1),
        probe(session, DIRECT_PROBE_URL, signal, 1, true),
      ]);
      console.log(probes[0].exitCode, probes[1].exitCode, Math.round(performance.now() - probeStart));
      if (probes.some(({ exitCode }) => !NO_CONNECTION.has(exitCode))) throw new CompileProblem("BUSY");

      timing?.begin("prepare");
      const identity = await prepareCompiler(session, paths.sketch, signal);
      try {
        await session.writeFiles(input.files.filter(({ path }) => path !== "sketch.yaml").map(({ path, content }) => ({
          path: paths.sketch + "/" + path, content, mode: 0o444,
        })), { signal });
      } catch (error) {
        console.warn("SANDBOX_PREPARE_WRITE_FAILED", { phase: "prepare", exitCode: null, uid: identity.uid, sudo: false });
        throw error;
      }

      const proofDirs = [];
      if (probes.every(result => result.noPeer)) proofDirs.push("/usr/local/share/arduino-avr/offline-proof");
      if (input.sketch === "FantaPermissionProbe" && input.files.some(file =>
        file.path === "FantaPermissionProbe.ino" && file.content.startsWith("#include <FantaPermissionFixture.h>\n"))) {
        console.info("Sandbox default UID", identity.uid, { sudo: identity.sudo });
        try {
          const check = await session.runCommand({ cmd: COMPILER_LAUNCHER,
            args: ["--check-permissions"], sudo: identity.sudo, timeoutMs: 3000, signal });
          console.info("Sandbox permission check", check.exitCode);
          if (check.exitCode === 0) proofDirs.push("/usr/local/share/arduino-avr/permission-proof");
        } catch {
          // A missing checker or a timeout leaves the receipt unavailable. The CLI still runs.
          console.info("Sandbox permission check", "unavailable");
        }
      }
      timing?.begin("compile");
      const { exitCode, stdout, outputLimited } = await runCli(session, compileArgs(input, paths), COMPILE_TIMEOUT_MS, signal, proofDirs, identity);
      let hex: string | undefined;
      if (exitCode === 0) {
        timing?.begin("read");
        hex = await readHex(session, paths.output + "/" + input.sketch + ".ino.hex", signal);
      }
      return { exitCode, stdout, outputLimited, hex, paths };
    } catch (error) {
      if (signal.aborted) throw new CompileProblem(timeout < 90_000 ? "BUSY" : "TIMEOUT");
      throw sandboxProblems(error);
    } finally {
      if (deferCleanup) timing?.end();
      else timing?.begin("cleanup");
      const cleanup = (sandbox ? cleanUp(sandbox, session) : recoverUnconfirmedSandbox(provider, name))
        .catch(() => { console.warn("編譯 Sandbox 清理失敗。"); });
      if (deferCleanup) {
        try {
          deferCleanup(cleanup);
        } catch {
          console.warn("無法登記背景清理，改為等待 Sandbox 清理完成。");
          await cleanup;
        }
      } else {
        await cleanup;
        timing?.end();
      }
    }
  };
}
