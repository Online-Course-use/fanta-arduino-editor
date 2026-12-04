import { Readable } from "node:stream";
import { APIError, type NetworkPolicy } from "@vercel/sandbox";
import { afterEach, expect, it, vi } from "vitest";
import { parseCompileOutput } from "../../compiler/parse-output.js";
import { COMPILE_TIMEOUT_MS, MAX_CLI_OUTPUT_BYTES, MAX_HEX_BYTES } from "../../compiler/runner.js";
import { createSandboxRunner } from "../../compiler/sandbox-runner.js";
import { hex, input, output } from "./fixtures.js";

type Provider = NonNullable<Parameters<typeof createSandboxRunner>[1]>;
type Session = ReturnType<Awaited<ReturnType<Provider["create"]>>["currentSession"]>;
type Invocation = Parameters<Session["runCommand"]>[0];

afterEach(() => vi.restoreAllMocks());

function fakeSession(probeExitCodes: number[], stalePolicy = false) {
  const order: string[] = [];
  const probeResults = [...probeExitCodes];
  let policy: NetworkPolicy | undefined = stalePolicy ? "allow-all" : undefined;
  const runCommand = vi.fn(async ({ cmd, args, stdout }: Invocation) => {
    if (cmd === "curl") {
      order.push(args.at(-1)?.includes("arduino") ? "curl:arduino" : "curl:ip");
      return { exitCode: probeResults.shift() ?? 127 };
    }
    order.push(cmd === "arduino-cli" ? args[0] : cmd);
    if (args[0] === "compile") stdout?.write(output.stdout);
    return { exitCode: 0 };
  });
  const session = {
    runCommand,
    get networkPolicy() { return policy; },
    update: vi.fn(async ({ networkPolicy }: { networkPolicy?: NetworkPolicy }) => {
      order.push("deny");
      if (!stalePolicy) policy = networkPolicy;
    }),
    writeFiles: vi.fn(async () => { order.push("write"); }),
    readFile: vi.fn(async () => { order.push("read"); return Readable.from([hex]); }),
    stop: vi.fn(async () => { order.push("stop"); return {} as Awaited<ReturnType<Session["stop"]>>; }),
  };
  const dispose = vi.fn(async () => { order.push("delete"); });
  const currentSession = vi.fn(() => session);
  const provider = {
    create: vi.fn<Provider["create"]>(async ({ networkPolicy }) => {
      if (!stalePolicy) policy = networkPolicy;
      return { currentSession, delete: dispose };
    }),
    get: vi.fn<Provider["get"]>().mockResolvedValue({ delete: dispose }),
  };
  return { provider, order, session, currentSession, dispose };
}

const libraries = [{ name: "Servo", version: "1.3.0" }];
const withLibraries = { ...input, libraries };

it("pins operations to the original deny-all session before writing files", async () => {
  const { provider, order, session, currentSession } = fakeSession([7, 35]);
  const result = await createSandboxRunner("arduino-avr:test", provider)(input);
  expect(result).toMatchObject({ exitCode: 0, stdout: output.stdout, hex });
  expect(provider.create).toHaveBeenCalledWith(expect.objectContaining({
    name: expect.stringMatching(/^compile-[a-f0-9-]{36}$/),
    image: "arduino-avr:test", region: "hnd1", resources: { vcpus: 1 },
    persistent: false, timeout: 90_000, networkPolicy: "deny-all",
  }));
  expect(provider.create.mock.calls[0][0]).not.toHaveProperty("env");
  expect(currentSession).toHaveBeenCalledOnce();
  expect(order).toEqual(["curl:arduino", "curl:ip", "mkdir", "write", "compile", "read", "stop", "delete"]);
  expect(session.readFile).toHaveBeenCalledWith({ path: "/work/out/Blink.ino.hex" }, expect.anything());
  expect(session.runCommand).toHaveBeenCalledWith(expect.objectContaining({
    cmd: "arduino-cli", timeoutMs: COMPILE_TIMEOUT_MS,
    env: expect.objectContaining({ ARDUINO_LOCALE: "en" }),
  }));
  expect(session.runCommand.mock.calls[1][0].args).toEqual(expect.arrayContaining(["--noproxy", "*", "https://1.1.1.1/"]));
});

it("installs only locked libraries and probes after deny-all before writing sketch files", async () => {
  const { provider, order, session } = fakeSession([0, 28, 7]);
  await createSandboxRunner("arduino-avr:test", provider)({
    ...withLibraries, files: [...input.files, { path: "sketch.yaml", content: "default_profile: another" }],
  });
  expect(provider.create).toHaveBeenCalledWith(expect.objectContaining({
    networkPolicy: { allow: ["downloads.arduino.cc"] },
  }));
  expect(session.update).toHaveBeenCalledWith({ networkPolicy: "deny-all" }, expect.anything());
  expect(session.runCommand).toHaveBeenCalledWith(expect.objectContaining({
    cmd: "arduino-cli", args: ["lib", "install", "--no-deps", "Servo@1.3.0"],
  }));
  expect(order).toEqual(["curl:arduino", "lib", "deny", "curl:arduino", "curl:ip", "mkdir", "write", "compile", "read", "stop", "delete"]);
  expect(session.writeFiles).toHaveBeenCalledWith([{ path: "/work/src/Blink/Blink.ino", content: input.files[0].content }], expect.anything());
});

it("requires the Arduino probe to succeed before running library installation", async () => {
  const { provider, order, session } = fakeSession([7, 7, 7]);
  await expect(createSandboxRunner("image", provider)(withLibraries)).rejects.toMatchObject({ code: "BUSY" });
  expect(order).toEqual(["curl:arduino", "stop", "delete"]);
  expect(session.writeFiles).not.toHaveBeenCalled();
});

it.each([input, withLibraries])("refuses to write if session policy readback does not say deny-all", async (request) => {
  const { provider, order, session } = fakeSession([0, 7, 7], true);
  await expect(createSandboxRunner("image", provider)(request)).rejects.toMatchObject({ code: "BUSY" });
  expect(order).not.toContain("curl:ip");
  expect(session.writeFiles).not.toHaveBeenCalled();
  expect(order.slice(-2)).toEqual(["stop", "delete"]);
});

it.each([[0, 7], [7, 0], [7, 127]])("refuses to write on ambiguous offline probes %j %j", async (first, second) => {
  const { provider, order, session } = fakeSession([0, first, second]);
  await expect(createSandboxRunner("image", provider)(withLibraries)).rejects.toMatchObject({ code: "BUSY" });
  expect(session.writeFiles).not.toHaveBeenCalled();
  expect(order).toEqual(["curl:arduino", "lib", "deny", "curl:arduino", "curl:ip", "stop", "delete"]);
});

it.each([
  ["Error installing Servo: Library 'Servo@99.0.0' not found", "LIBRARY_NOT_FOUND"],
  ["Error installing M0FixtureMissingLibrary: Library 'M0FixtureMissingLibrary@99.0.0' not found", "LIBRARY_NOT_FOUND"],
  ["Error installing Servo: Can't download library: Download failed: connection timed out", "BUSY"],
  ["failed to load library index", "BUSY"],
])("classifies library installation errors", async (message, code) => {
  const { provider, session, order } = fakeSession([]);
  session.runCommand.mockResolvedValueOnce({ exitCode: 0 }).mockImplementationOnce(async ({ stderr }) => {
    stderr?.write(message);
    return { exitCode: 1 };
  });
  await expect(createSandboxRunner("image", provider)(withLibraries)).rejects.toMatchObject({ code });
  expect(session.writeFiles).not.toHaveBeenCalled();
  expect(order.slice(-2)).toEqual(["stop", "delete"]);
});

it("attempts deletion even if stopping fails and preserves results", async () => {
  const { provider, session, dispose } = fakeSession([7, 7]);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  session.stop.mockRejectedValueOnce(new Error("private fixture marker"));
  await expect(createSandboxRunner("image", provider)(input)).resolves.toMatchObject({ exitCode: 0 });
  expect(dispose).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledWith("無法停止編譯 Sandbox。");
});

it.each([[1000, "BUSY"], [COMPILE_TIMEOUT_MS, "TIMEOUT"]])("classifies exit 137 after %d ms as %s", async (elapsed, code) => {
  let time = 0;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  const { provider, session, order } = fakeSession([]);
  session.runCommand.mockResolvedValueOnce({ exitCode: 7 }).mockResolvedValueOnce({ exitCode: 7 })
    .mockResolvedValueOnce({ exitCode: 0 }).mockImplementationOnce(async () => {
      time = elapsed as number;
      return { exitCode: 137 };
    });
  await expect(createSandboxRunner("image", provider)(input)).rejects.toMatchObject({ code });
  expect(order.slice(-2)).toEqual(["stop", "delete"]);
});

it("cleans up after an unexpected operation failure", async () => {
  const { provider, session, order } = fakeSession([7, 7]);
  session.writeFiles.mockRejectedValueOnce(new Error("write failed"));
  await expect(createSandboxRunner("image", provider)(input)).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
  expect(order.slice(-2)).toEqual(["stop", "delete"]);
});

it("combines stdout and stderr sizes, aborts the command and reports COMPILE_ERROR", async () => {
  const { provider, session, order } = fakeSession([]);
  let commandSignal: AbortSignal | undefined;
  session.runCommand.mockResolvedValueOnce({ exitCode: 7 }).mockResolvedValueOnce({ exitCode: 7 })
    .mockResolvedValueOnce({ exitCode: 0 }).mockImplementationOnce(async ({ stdout, stderr, signal }) => {
      commandSignal = signal;
      stdout?.write(Buffer.alloc(MAX_CLI_OUTPUT_BYTES));
      expect(signal.aborted).toBe(false);
      stderr?.write(Buffer.from("x"));
      throw new Error("fixture command ended");
    });
  const result = await createSandboxRunner("image", provider)(input);
  expect(commandSignal?.aborted).toBe(true);
  expect(parseCompileOutput(input, result)).toMatchObject({ code: "COMPILE_ERROR", message: "編譯訊息過多" });
  expect(session.readFile).not.toHaveBeenCalled();
  expect(order.slice(-2)).toEqual(["stop", "delete"]);
});

it("rejects an oversized HEX stream and cleans up", async () => {
  const { provider, session, order } = fakeSession([7, 7]);
  session.readFile.mockResolvedValueOnce(Readable.from([Buffer.alloc(MAX_HEX_BYTES + 1)]));
  await expect(createSandboxRunner("image", provider)(input)).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
  expect(order.slice(-2)).toEqual(["stop", "delete"]);
});

it("maps the overall abort to TIMEOUT and looks up a possibly created Sandbox by name without resume", async () => {
  const controller = new AbortController();
  const realTimeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => ms === 90_000 ? controller.signal : realTimeout(ms));
  const { provider, dispose } = fakeSession([]);
  provider.create.mockImplementationOnce(async () => {
    controller.abort();
    throw new Error("fixture create aborted");
  });
  await expect(createSandboxRunner("image", provider)(input)).rejects.toMatchObject({ code: "TIMEOUT" });
  expect(provider.get).toHaveBeenCalledExactlyOnceWith({
    name: provider.create.mock.calls[0][0].name, resume: false, signal: expect.any(AbortSignal),
  });
  expect(provider.get.mock.calls[0][0].signal?.aborted).toBe(false);
  expect(dispose).toHaveBeenCalledOnce();
});

it.each([
  { status: 429, code: "rate_limited", expected: "BUSY" },
  { status: 503, code: "capacity_exceeded", expected: "BUSY" },
  { status: 409, code: "image_not_ready", expected: "BUSY" },
  { status: 504, code: "timeout", expected: "TIMEOUT" },
])("maps SDK errors without returning their raw payload", async ({ status, code, expected }) => {
  const { provider } = fakeSession([]);
  provider.create.mockRejectedValue(new APIError(new Response(null, { status }), { json: { error: { code } } }));
  await expect(createSandboxRunner("image", provider)(input)).rejects.toMatchObject({ code: expected });
});
