import { Readable } from "node:stream";
import { exportSPKI, generateKeyPair, SignJWT } from "jose";
import { APIError, type NetworkPolicy } from "@vercel/sandbox";
import { afterEach, expect, it, vi } from "vitest";
import { parseCompileOutput } from "../../compiler/parse-output.js";
import { createCompileHandler } from "../../compiler/handler.js";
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

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it.each([
  { scenario: "success", phases: ["create", "install", "network", "prepare", "compile", "read", "cleanup"] },
  { scenario: "compile error", phases: ["create", "network", "prepare", "compile", "cleanup"] },
  { scenario: "create failure", phases: ["create", "cleanup"] },
  { scenario: "create timeout", phases: ["create", "cleanup"] },
].flatMap(test => [false, true].map(background => ({ ...test, background }))))(
  "reports attempted phases on $scenario (background cleanup: $background)", async ({ scenario, phases, background }) => {
  const withLibrary = scenario === "success";
  const { provider, session, dispose } = fakeSession(withLibrary ? [0, 28, 7] : [28, 7]);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const token = await new SignJWT({}).setProtectedHeader({ alg: "ES256" })
    .setAudience("fanta-arduino-compile").setSubject("private-sub").setJti("private-id")
    .setExpirationTime("10m").sign(privateKey);
  let elapsed = 0;
  vi.spyOn(performance, "now").mockImplementation(() => elapsed);
  const create = provider.create.getMockImplementation()!;
  provider.create.mockImplementation(async options => {
    elapsed += 5;
    if (scenario === "create failure") throw new Error("private SDK diagnostic");
    if (scenario === "create timeout") throw new DOMException("private timeout", "TimeoutError");
    return create(options);
  });
  const runCommand = session.runCommand.getMockImplementation()!;
  session.runCommand.mockImplementation(async command => {
    elapsed += 2;
    if (scenario === "compile error" && command.args[0] === "compile") return { exitCode: 1 };
    return runCommand(command);
  });
  const update = session.update.getMockImplementation()!;
  session.update.mockImplementation(async options => { elapsed += 7; return update(options); });
  session.writeFiles.mockImplementation(async () => { elapsed += 11; });
  const stop = session.stop.getMockImplementation()!;
  session.stop.mockImplementation(async () => { elapsed += 13; return stop(); });
  const deleting = gate();
  const release = gate();
  dispose.mockImplementation(async () => {
    deleting.resolve();
    await release.promise;
    elapsed += 31;
  });
  const waitUntil = vi.fn<(task: Promise<void>) => void>();
  session.readFile.mockImplementation(async () => { elapsed += 3; return Readable.from([hex]); });
  const handle = createCompileHandler({
    env: { VITE_TOKEN_PUBLIC_KEY: await exportSPKI(publicKey) },
    limit: async () => null,
    run: createSandboxRunner("private-image", provider),
  });
  const files = [...input.files];
  if (withLibrary) files.push({ path: "sketch.yaml", content: "libraries:\n  - Servo (1.3.0)" });
  const origin = "https://example.invalid";
  let returned = false;
  const pending = handle(new Request(origin + "/api/compile", {
    method: "POST", headers: { authorization: "Bearer " + token, origin },
    body: JSON.stringify({ sketch: input.sketch, boardId: input.board.id, boardOptions: {}, warnings: "default", files }),
  }), background ? waitUntil : undefined).then(response => {
    returned = true;
    return response;
  });
  await deleting.promise;
  if (!background) {
    expect(returned).toBe(false);
    release.resolve();
  }
  const response = await pending;
  const header = response.headers.get("Server-Timing");
  const expectedMs: Record<string, number> = {
    create: 5, install: 4, network: withLibrary ? 11 : 4, prepare: 13, compile: 2, read: 3,
    cleanup: scenario.startsWith("create ") ? 31 : 44, total: elapsed,
  };
  const visible = phases.filter(name => !background || name !== "cleanup");
  const timing = [...visible, "total"].map(name => name + ";dur=" + expectedMs[name]).join(", ");
  const reachedCompile = scenario === "success" || scenario === "compile error";
  expect(header).toBe(reachedCompile ? timing : null);
  expect(log.mock.calls).toEqual(reachedCompile ? [[28, 7, 4], [timing]] : [[timing]]);
  if (background) {
    expect(waitUntil).toHaveBeenCalledTimes(1);
    release.resolve();
    await waitUntil.mock.calls[0][0];
    expect(elapsed).toBe(expectedMs.total + 31);
  }
  expect(dispose).toHaveBeenCalledOnce();
  const body = await response.json();
  if (scenario === "success") expect(body.status).toBe("success");
  else if (scenario === "compile error") expect(body.code).toBe("COMPILE_ERROR");
  else expect(body.code).toBe(scenario === "create timeout" ? "TIMEOUT" : "INTERNAL_ERROR");
});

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
  for (const [probe] of session.runCommand.mock.calls.slice(0, 2)) {
    expect(probe.timeoutMs).toBe(3000);
    expect(probe.args[probe.args.indexOf("--connect-timeout") + 1]).toBe("1");
    expect(probe.args[probe.args.indexOf("--max-time") + 1]).toBe("1");
  }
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
  const [online] = session.runCommand.mock.calls[0];
  expect(online.timeoutMs).toBe(5000);
  expect(online.args[online.args.indexOf("--connect-timeout") + 1]).toBe("3");
  expect(online.args[online.args.indexOf("--max-time") + 1]).toBe("3");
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

it("keeps a successful response when deferred deletion fails", async () => {
  const { provider, dispose } = fakeSession([7, 7]);
  const release = gate();
  dispose.mockImplementation(async () => {
    await release.promise;
    throw new Error("private cleanup error");
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const waitUntil = vi.fn<(work: Promise<void>) => void>();
  await expect(createSandboxRunner("image", provider)(input, undefined, waitUntil))
    .resolves.toMatchObject({ exitCode: 0 });
  release.resolve();
  await expect(waitUntil.mock.calls[0][0]).resolves.toBeUndefined();
  expect(warn.mock.calls).toEqual([["無法刪除編譯 Sandbox。"]]);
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

it("registers cleanup for the created session when the deadline expires during preparation", async () => {
  const controller = new AbortController();
  const realTimeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => ms === 90_000 ? controller.signal : realTimeout(ms));
  const { provider, session, dispose } = fakeSession([7, 7]);
  session.writeFiles.mockImplementationOnce(async () => {
    controller.abort();
    throw controller.signal.reason;
  });
  const release = gate();
  dispose.mockImplementation(() => release.promise);
  const defer = vi.fn<(cleanup: Promise<void>) => void>();
  await expect(createSandboxRunner("image", provider)(input, undefined, defer)).rejects.toMatchObject({ code: "TIMEOUT" });
  expect(defer).toHaveBeenCalledOnce();
  release.resolve();
  await defer.mock.calls[0][0];
  expect(provider.get).not.toHaveBeenCalled();
  expect(session.stop).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
});

it("registers cleanup when installation returns early after exceeding the output limit", async () => {
  const { provider, session, dispose } = fakeSession([]);
  session.runCommand.mockResolvedValueOnce({ exitCode: 0 }).mockImplementationOnce(async ({ stdout }) => {
    stdout?.write(Buffer.alloc(MAX_CLI_OUTPUT_BYTES + 1));
    return { exitCode: 1 };
  });
  const release = gate();
  dispose.mockImplementation(() => release.promise);
  const defer = vi.fn<(cleanup: Promise<void>) => void>();
  await expect(createSandboxRunner("image", provider)(withLibraries, undefined, defer))
    .resolves.toMatchObject({ outputLimited: true, exitCode: 1 });
  expect(session.update).not.toHaveBeenCalled();
  expect(session.writeFiles).not.toHaveBeenCalled();
  expect(defer).toHaveBeenCalledOnce();
  release.resolve();
  await defer.mock.calls[0][0];
  expect(session.stop).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
});

it("waits for deletion before returning when registering deferred cleanup throws", async () => {
  const { provider, dispose } = fakeSession([7, 7]);
  const deleting = gate();
  const release = gate();
  dispose.mockImplementation(async () => { deleting.resolve(); await release.promise; });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const defer = vi.fn(() => { throw new Error("fixture registration failure"); });
  let returned = false;
  const pending = createSandboxRunner("image", provider)(input, undefined, defer).then(result => {
    returned = true;
    return result;
  });
  await deleting.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  try {
    expect(returned).toBe(false);
    expect(defer).toHaveBeenCalledOnce();
  } finally {
    release.resolve();
  }
  await expect(pending).resolves.toMatchObject({ exitCode: 0 });
  expect(dispose).toHaveBeenCalledOnce();
  expect(warn.mock.calls).toEqual([["無法登記背景清理，改為等待 Sandbox 清理完成。"]]);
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
