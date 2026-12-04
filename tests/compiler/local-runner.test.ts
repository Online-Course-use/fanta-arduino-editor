import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { createLocalRunner } from "../../compiler/local-runner.js";
import { parseCompileOutput } from "../../compiler/parse-output.js";
import { input } from "./fixtures.js";

describe.skipIf(!process.env.ARDUINO_CLI_PATH)("installed arduino-cli", () => {
  const runner = createLocalRunner({ ...process.env, NODE_ENV: "test" });

  it("compiles Blink to the application HEX and reports flash and RAM", async () => {
    const output = await runner(input);
    expect(output.exitCode).toBe(0);
    const response = parseCompileOutput(input, output);
    expect(response).toMatchObject({
      status: "success", files: [{ name: "Blink.ino.hex" }],
      size: { flash: [expect.any(Number), 32256], ram: [expect.any(Number), 2048] },
    });
  }, 80_000);

  it("reuses the first core across different sketches and warning levels", async () => {
    const work = await mkdtemp(join(tmpdir(), "fanta-core-reuse-"));
    const cache = join(work, "cache");
    const cli = process.env.ARDUINO_CLI_PATH!;
    const env = {
      ...process.env, ARDUINO_BUILD_CACHE_PATH: cache, ARDUINO_LOCALE: "en",
      ARDUINO_UPDATER_ENABLE_NOTIFICATION: "false", ARDUINO_METRICS_ENABLED: "false",
      ARDUINO_NETWORK_PROXY: "http://127.0.0.1:1",
    };
    try {
      for (const [name, warnings, delay] of [["First", "default", 11], ["Second", "all", 17]] as const) {
        const sketch = join(work, name);
        const output = join(work, "out", name);
        await mkdir(sketch);
        await writeFile(join(sketch, name + ".ino"), `void setup() {}\nvoid loop() { delay(${delay}); }`);
        const { stdout, stderr } = await promisify(execFile)(cli, [
          "compile", "--fqbn", input.board.fqbn, "--warnings", warnings, "--verbose", "--output-dir", output, sketch,
        ], { env, timeout: 60_000, windowsHide: true });
        expect((await readFile(join(output, name + ".ino.hex"), "utf8")).trimEnd()).toMatch(/:00000001FF$/);
        if (name === "Second") {
          const cached = (stdout + stderr).split(/\r?\n/).find(line => line.includes("Using precompiled core:"));
          expect(cached?.replaceAll("\\", "/")).toContain(join(cache, "cores").replaceAll("\\", "/") + "/");
        }
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }, 130_000);

  it("reports a submitted header by name and keeps the real CLI build directory private", async () => {
    const broken = { ...input, files: [
      { path: "Blink.ino", content: '#include "Pins.h"\nvoid setup() {}\nvoid loop() {}' },
      { path: "Pins.h", content: "#error PIN_CONFIGURATION_MISSING\n" },
    ] };
    const output = await runner(broken);
    const buildPath = JSON.parse(output.stdout).builder_result.build_path;
    expect(typeof buildPath).toBe("string");
    const response = parseCompileOutput(broken, output);
    expect(response).toMatchObject({
      status: "error", errors: [expect.objectContaining({ file: "Pins.h", line: 1 })],
    });
    const work = dirname(dirname(output.paths.sketch));
    expect(buildPath.replaceAll("\\", "/").toLowerCase()).toContain(work.replaceAll("\\", "/").toLowerCase() + "/cache/sketches/");
    expect(JSON.stringify(response)).not.toContain("fanta-arduino-compile-");
    expect(existsSync(work)).toBe(false);
  }, 80_000);

  it("returns the exact line for a missing semicolon", async () => {
    const broken = {
      ...input,
      files: [{ path: "Blink.ino", content: "void setup() {}\nvoid loop() {\n  delay(100)\n}\n" }],
    };
    const output = await runner(broken);
    expect(output.exitCode).not.toBe(0);
    const response = parseCompileOutput(broken, output);
    expect(response).toMatchObject({
      status: "error", code: "COMPILE_ERROR",
      errors: [expect.objectContaining({ file: "Blink.ino", line: 4, message: "expected ';' before '}' token" })],
    });
  }, 80_000);
});
