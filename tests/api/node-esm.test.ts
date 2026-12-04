import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

const require = createRequire(import.meta.url);
const project = new URL("../../", import.meta.url);

it("loads the compiled API entry in native Node ESM", ({ onTestFinished }) => {
  // This output stays beside installed dependencies so native ESM can resolve them.
  const root = fileURLToPath(new URL("node_modules", project));
  const output = resolve(mkdtempSync(join(root, ".fanta-node-api-")));
  if (dirname(output) !== resolve(root)) throw new Error("Unexpected test output location");
  onTestFinished(() => rmSync(output, { recursive: true, force: true }));
  writeFileSync(join(output, "package.json"), '{"type":"module"}\n');
  execFileSync(process.execPath, [
    require.resolve("typescript/bin/tsc"),
    "-p", "tsconfig.server.json", "--noEmit", "false", "--outDir", output,
  ], { cwd: project, timeout: 60_000 });
  execFileSync(process.execPath, [
    "--input-type=module", "--eval",
    [
      'import assert from "node:assert/strict";',
      'import endpoint from "./api/compile.js";',
      'for (const method of ["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]) {',
      '  const reply = await endpoint.fetch(new Request("https://example.invalid/api/compile", { method }));',
      '  assert.equal(reply.status, 405);',
      '  assert.equal(reply.headers.get("allow"), "POST");',
      '}',
    ].join("\n"),
  ], { cwd: output, timeout: 60_000 });
}, 150_000);
