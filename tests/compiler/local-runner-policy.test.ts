import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, expect, it, vi } from "vitest";
import { createLocalRunner } from "../../compiler/local-runner.js";
import { parseCompileOutput } from "../../compiler/parse-output.js";
import { MAX_CLI_OUTPUT_BYTES } from "../../compiler/runner.js";
import { input } from "./fixtures.js";

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));

const cli = fileURLToPath(import.meta.url);
beforeEach(() => {
  execFile.mockReset();
});

it.each([{ NODE_ENV: "production" }, { VERCEL: "1" }, { VERCEL_ENV: "preview" }])(
  "never starts a child process in %j",
  async (env) => {
    expect(existsSync(cli)).toBe(true);
    execFile.mockImplementation((_cli, _args, _options, done) => done(null, ""));
    await expect(createLocalRunner({ ...env, ARDUINO_CLI_PATH: cli })(input))
      .rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(execFile).not.toHaveBeenCalled();
  },
);

it("starts an offline child for local dev with filtered environment and sketch files", async () => {
  execFile.mockImplementation((file, args, options, done) => {
    expect(file).toBe(cli);
    expect(args[0]).toBe("compile");
    expect(args).not.toContain("--build-path");
    expect(args).toContain("--output-dir");
    expect(options.env.ARDUINO_BUILD_CACHE_PATH).toBe(join(options.cwd, "cache"));
    const sketch = args.at(-1);
    expect(existsSync(join(sketch, "Blink.ino"))).toBe(true);
    expect(existsSync(join(sketch, "sketch.yaml"))).toBe(false);
    expect(options.env).toMatchObject({
      PATH: "example-path", ARDUINO_LOCALE: "en",
      ARDUINO_NETWORK_PROXY: "http://127.0.0.1:1",
    });
    expect(options.env).not.toHaveProperty("UPSTASH_REDIS_REST_TOKEN");
    expect(options.env).not.toHaveProperty("UNRELATED_VARIABLE");
    expect(options.maxBuffer).toBe(MAX_CLI_OUTPUT_BYTES);
    done(Object.assign(new Error("fixture compile failure"), { code: 1 }), "{}");
  });
  const runner = createLocalRunner({
    NODE_ENV: "development", ARDUINO_CLI_PATH: cli, PATH: "example-path",
    UPSTASH_REDIS_REST_TOKEN: "test-placeholder", UNRELATED_VARIABLE: "test-placeholder",
  });
  await expect(runner({
    ...input, files: [...input.files, { path: "sketch.yaml", content: "default_profile: test" }],
  })).resolves.toMatchObject({ exitCode: 1 });
  expect(execFile).toHaveBeenCalledOnce();
  expect(existsSync(execFile.mock.calls[0][2].cwd)).toBe(false);
});

it("maps a child terminated by maxBuffer to a whole-program compile error", async () => {
  execFile.mockImplementation((_file, _args, _options, done) => {
    done(Object.assign(new Error("fixture overflow"), {
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true, signal: "SIGTERM",
    }), "");
  });
  const result = await createLocalRunner({ ARDUINO_CLI_PATH: cli })(input);
  expect(parseCompileOutput(input, result)).toMatchObject({
    status: "error", code: "COMPILE_ERROR", message: "編譯訊息過多",
    errors: [{ file: "Blink.ino", line: 1, message: "整份程式的問題：編譯訊息過多" }],
  });
});
