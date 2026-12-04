import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

const require = createRequire(import.meta.url);
const project = new URL("../../", import.meta.url);

it("loads boards, shared modules and the compile entry in Node ESM with require(esm) disabled", ({ onTestFinished }) => {
  const tempRoot = resolve(tmpdir());
  const output = resolve(mkdtempSync(join(tempRoot, "fanta-arduino-esm-")));
  if (dirname(output) !== tempRoot) {
    throw new Error("The test output must be directly inside the temporary directory");
  }
  onTestFinished(() => rmSync(output, { recursive: true, force: true }));
  writeFileSync(join(output, "package.json"), '{"type":"module"}\n');
  symlinkSync(fileURLToPath(new URL("node_modules/", project)), join(output, "node_modules"), "junction");

  execFileSync(process.execPath, [
    require.resolve("typescript/bin/tsc"),
    "-p", "tsconfig.server.json",
    "--noEmit", "false",
    "--outDir", output,
  ], { cwd: project, timeout: 60_000 });

  execFileSync(process.execPath, [
    "--no-experimental-require-module",
    "--input-type=module",
    "--eval",
    `
      import assert from "node:assert/strict";
      import compile from "./api/compile.js";
      import { getBoard } from "./boards/index.js";
      import { COMPILE_ERROR_HTTP_STATUS } from "./shared/compile-contract.js";
      import { validateSketch } from "./shared/sketch-rules.js";

      assert.equal(typeof compile.fetch, "function");
      assert.equal(getBoard("uno-r3")?.fqbn, "arduino:avr:uno");
      assert.equal(COMPILE_ERROR_HTTP_STATUS.RATE_LIMITED, 429);
      assert.deepEqual(validateSketch("Blink", [{ path: "Blink.ino", content: "" }]), { ok: true });
    `,
  ], { cwd: output, timeout: 60_000 });
}, 150_000);
