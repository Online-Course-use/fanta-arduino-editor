import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { it } from "vitest";

const require = createRequire(import.meta.url);
const project = new URL("../../", import.meta.url);

it("loads the emitted boards and shared modules in native Node ESM", ({ onTestFinished }) => {
  const tempRoot = resolve(tmpdir());
  const output = resolve(mkdtempSync(join(tempRoot, "fanta-arduino-esm-")));
  if (dirname(output) !== tempRoot) {
    throw new Error("The test output must be directly inside the temporary directory");
  }
  onTestFinished(() => rmSync(output, { recursive: true, force: true }));
  writeFileSync(join(output, "package.json"), '{"type":"module"}\n');

  execFileSync(process.execPath, [
    require.resolve("typescript/bin/tsc"),
    "-p", "tsconfig.shared.json",
    "--noEmit", "false",
    "--outDir", output,
  ], { cwd: project, timeout: 10_000 });

  execFileSync(process.execPath, [
    "--input-type=module",
    "--eval",
    `
      import assert from "node:assert/strict";
      import { getBoard } from "./boards/index.js";
      import { COMPILE_ERROR_HTTP_STATUS } from "./shared/compile-contract.js";
      import { validateSketch } from "./shared/sketch-rules.js";

      assert.equal(getBoard("uno-r3")?.fqbn, "arduino:avr:uno");
      assert.equal(COMPILE_ERROR_HTTP_STATUS.RATE_LIMITED, 429);
      assert.deepEqual(validateSketch("Blink", [{ path: "Blink.ino", content: "" }]), { ok: true });
    `,
  ], { cwd: output, timeout: 5_000 });
}, 20_000);
