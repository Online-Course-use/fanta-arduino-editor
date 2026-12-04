import { expect, it } from "vitest";
import { parseCompileOutput, truncateUtf8 } from "../../compiler/parse-output.js";
import { input, output, paths } from "./fixtures.js";
import arity from "./fixtures/arduino-cli-1.5.1/arity.json" with { type: "json" };
import flash from "./fixtures/arduino-cli-1.5.1/flash.json" with { type: "json" };
import link from "./fixtures/arduino-cli-1.5.1/link.json" with { type: "json" };
import linkFunction from "./fixtures/arduino-cli-1.5.1/link-function.json" with { type: "json" };
import linkMethod from "./fixtures/arduino-cli-1.5.1/link-method.json" with { type: "json" };
import brace from "./fixtures/arduino-cli-1.5.1/missing-brace.json" with { type: "json" };
import header from "./fixtures/arduino-cli-1.5.1/missing-header.json" with { type: "json" };
import ram from "./fixtures/arduino-cli-1.5.1/ram.json" with { type: "json" };
import redefinition from "./fixtures/arduino-cli-1.5.1/redefinition.json" with { type: "json" };
import typeError from "./fixtures/arduino-cli-1.5.1/type-error.json" with { type: "json" };
import undeclared from "./fixtures/arduino-cli-1.5.1/undeclared.json" with { type: "json" };
import warning from "./fixtures/arduino-cli-1.5.1/warning.json" with { type: "json" };

it.each([
  { fixture: header, line: 1, message: "M0FixtureMissingHeader.h: No such file or directory" },
  { fixture: undeclared, line: 1, message: "'led' was not declared in this scope" },
  { fixture: typeError, line: 2, message: "conversion from 'int' to non-scalar type 'Label' requested" },
  { fixture: arity, line: 1, message: "too few arguments to function 'void digitalWrite(uint8_t, uint8_t)'" },
  { fixture: redefinition, line: 2, message: "redefinition of 'void setup()'" },
  { fixture: brace, line: 3, message: "expected '}' at end of input" },
])("keeps the first line of a real CLI diagnostic: $message", ({ fixture, line, message }) => {
  const response = parseCompileOutput(input, { ...output, exitCode: fixture.exitCode, stdout: JSON.stringify(fixture.stdout) });
  expect(response).toMatchObject({
    status: "error", code: "COMPILE_ERROR",
    errors: [expect.objectContaining({ file: "Blink.ino", line, severity: "error", message })],
  });
  expect(response.log).toContain(message);
  expect(response.log).not.toContain("\n ");
});

it.each([
  { fixture: link, message: "undefined reference to 'loop'" },
  { fixture: linkFunction, message: "undefined reference to 'showValue()'" },
  { fixture: linkMethod, message: "undefined reference to 'Display::show(int)'" },
  { fixture: ram, message: "data section exceeds available space in board" },
  { fixture: flash, message: "text section exceeds available space in board" },
])("reports a real CLI whole-program error: $message", ({ fixture, message }) => {
  const response = parseCompileOutput(input, { ...output, exitCode: fixture.exitCode, stdout: JSON.stringify(fixture.stdout) });
  expect(response).toMatchObject({
    status: "error", code: "COMPILE_ERROR",
    errors: [{ file: "Blink.ino", line: 1, column: 1, message: "整份程式的問題：" + message }],
  });
});

const longestSignature = "A" + "::A".repeat(39);
it.each([
  { signature: "Display::show(const Panel<int>&, char*, unsigned long)", accepted: true },
  { signature: "Display::~Display()", accepted: true },
  { signature: longestSignature + "()", accepted: true },
  { signature: longestSignature + "(x)", accepted: false },
  { signature: "Display::show(file/path)", accepted: false },
])("allows only C++ signature characters and at most 120 characters: $signature", ({ signature, accepted }) => {
  const stdout = { ...linkMethod.stdout, compiler_err: "undefined reference to \x60" + signature + "'" };
  const response = parseCompileOutput(input, { ...output, exitCode: linkMethod.exitCode, stdout: JSON.stringify(stdout) });
  const message = accepted ? "undefined reference to '" + signature + "'" : "程式無法編譯。";
  expect(response).toMatchObject({ status: "error", errors: [{ message: "整份程式的問題：" + message }] });
});

it("preserves a real warning and rewrites a trusted library location", () => {
  const diagnostic = warning.stdout.builder_result.diagnostics[0];
  const marker = "PRIVATE_WARNING_MARKER";
  const stdout = {
    compiler_out: marker,
    builder_result: {
      ...warning.stdout.builder_result,
      diagnostics: [
        { ...diagnostic, file: paths.libraries[0] + "/Servo/src/Servo.h", message: diagnostic.message + "\n" + marker },
        { ...diagnostic, file: "/outside-fixture/private.h", message: marker },
      ],
    },
  };
  const response = parseCompileOutput(input, { ...output, exitCode: warning.exitCode, stdout: JSON.stringify(stdout) });
  expect(response).toMatchObject({
    status: "success",
    warnings: [{
      file: "libraries/Servo/src/Servo.h", line: 1, column: 2, message: "#warning Fixture warning [-Wcpp]",
    }],
  });
  expect(response.log).not.toContain("/work");
  expect(JSON.stringify(response)).not.toContain(marker);
});

it("discards an untrusted location, subsequent source lines and unstructured output", () => {
  const marker = "PRIVATE_SYNTHETIC_MARKER";
  const path = "/outside-fixture/internal-config.h";
  const diagnostic = undeclared.stdout.builder_result.diagnostics[0];
  const response = parseCompileOutput(input, {
    ...output,
    exitCode: undeclared.exitCode,
    stdout: JSON.stringify({
      compiler_out: marker, compiler_err: marker + " " + path,
      builder_result: { diagnostics: [
        { ...diagnostic, file: path, message: marker },
        { ...diagnostic, message: diagnostic.message + "\n " + marker },
      ] },
    }),
  });
  expect(response).toMatchObject({
    status: "error", errors: [{ file: "Blink.ino", message: "'led' was not declared in this scope" }],
  });
  expect(JSON.stringify(response)).not.toContain(marker);
  expect(JSON.stringify(response)).not.toContain(path);
});

it.each([
  ["'C:\\Fixture Path\\internal.h'", "'<path>'"],
  ["/fixture path/internal.h:10", "<path>:10"],
  ["C:\\Fixture Path\\internal.h:10", "<path>:10"],
  ["'\\\\fixture\\share\\internal.h'", "'<path>'"],
])("redacts an absolute path while preserving surrounding first-line text", (absolute, redacted) => {
  const entry = header.stdout.builder_result.diagnostics[0];
  const response = parseCompileOutput(input, {
    ...output, exitCode: 1,
    stdout: JSON.stringify({ builder_result: {
      diagnostics: [{ ...entry, message: "could not read " + absolute + " during compilation\nraw source line" }],
    } }),
  });
  expect(response).toMatchObject({
    status: "error", errors: [{ message: "could not read " + redacted + " during compilation" }],
  });
  expect(JSON.stringify(response)).not.toContain("raw source line");
});

it("handles unstructured failure safely and validates the real Blink success metadata", () => {
  expect(parseCompileOutput(input, { ...output, stdout: "unstructured", exitCode: 1 })).toMatchObject({
    status: "error", code: "COMPILE_ERROR",
    errors: [{ file: "Blink.ino", line: 1, message: "整份程式的問題：程式無法編譯。" }],
  });
  expect(() => parseCompileOutput(input, { ...output, stdout: "{}" })).toThrow();
  expect(() => parseCompileOutput(input, { ...output, hex: ":123" })).toThrow();
  expect(parseCompileOutput(input, output)).toMatchObject({
    status: "success", size: { flash: [expect.any(Number), 32256], ram: [expect.any(Number), 2048] },
  });
});

function parseMessages(severity: "ERROR" | "WARNING", messages: string[]) {
  const diagnostics = messages.map((message, index) => ({
    file: "Blink.ino", line: index + 1, column: 1, severity, message,
  }));
  const stdout = JSON.stringify({
    builder_result: { ...warning.stdout.builder_result, diagnostics },
  });
  return parseCompileOutput(input, { ...output, stdout, exitCode: severity === "ERROR" ? 1 : 0 });
}

it("redacts a 200 KiB diagnostic with repeated path candidates in under 200 ms", () => {
  const message = " /a".repeat(Math.ceil(200 * 1024 / 3));
  const started = performance.now();
  const response = parseMessages("ERROR", [message]);
  expect(performance.now() - started).toBeLessThan(200);
  expect(response).toMatchObject({
    status: "error", errors: [{ message: expect.stringContaining("<path>") }],
  });
  expect(response.log).not.toContain("/a");
});

it("keeps only the first 1000 characters of a long first line", () => {
  const leading = "a".repeat(1000);
  expect(parseMessages("ERROR", [leading + "discarded\nsource text"])).toMatchObject({
    status: "error", errors: [{ message: leading }],
  });
});

it.each(["ERROR", "WARNING"] as const)("keeps at most 512 short %s diagnostics", (severity) => {
  const response = parseMessages(severity, Array(600).fill("Short diagnostic"));
  const diagnostics = response.status === "error" ? response.errors : response.warnings;
  expect(diagnostics).toHaveLength(512);
  expect(diagnostics.at(-1)?.line).toBe(512);
});

it.each(["ERROR", "WARNING"] as const)("caps serialized UTF-8 bytes of %s diagnostics", (severity) => {
  const response = parseMessages(severity, Array(512).fill("測".repeat(1000)));
  const diagnostics = response.status === "error" ? response.errors : response.warnings;
  const bytes = Buffer.byteLength(JSON.stringify(diagnostics));
  expect(bytes).toBeGreaterThan(250 * 1024);
  expect(bytes).toBeLessThanOrEqual(256 * 1024);
  expect(Buffer.byteLength(response.log)).toBeLessThanOrEqual(256 * 1024);
  expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThan(1024 * 1024);
});

it.each(["Short warning", "測".repeat(1000)])("preserves a trailing compiler error before warning quotas are consumed", (message) => {
  const warnings = Array.from({ length: 512 }, (_, index) => ({
    file: "Blink.ino", line: index + 1, column: 1, severity: "WARNING", message,
  }));
  const finalError = { ...header.stdout.builder_result.diagnostics[0], line: 513 };
  const stdout = JSON.stringify({ builder_result: { diagnostics: [...warnings, finalError] } });
  const response = parseCompileOutput(input, { ...output, exitCode: 1, stdout });
  const error = "M0FixtureMissingHeader.h: No such file or directory";
  expect(response).toMatchObject({
    status: "error", errors: [{ file: "Blink.ino", line: 513, message: error }],
  });
  expect(response.log).toMatch(/^Blink\.ino:513:/);
});

it("maps submitted files in this build and drops unrelated cache paths", () => {
  const hash = "a".repeat(32);
  const root = paths.cache + "/sketches/" + hash;
  const pathsToReport = [
    root + "/sketch/Blink.ino",
    root + "/sketch/Generated.h",
    paths.cache + "/sketches/" + "b".repeat(32) + "/sketch/Blink.ino",
    root + "/core/Blink.ino",
  ];
  const diagnostics = pathsToReport.map((file, i) => ({
    file, line: i + 1, severity: "ERROR", message: "diagnostic " + i,
  }));
  const stdout = JSON.stringify({ builder_result: { build_path: root, diagnostics } });
  const response = parseCompileOutput(input, { ...output, exitCode: 1, stdout });
  expect(response).toMatchObject({ errors: [{ file: "Blink.ino", line: 1, message: "diagnostic 0" }] });
  expect(response.log).toBe("Blink.ino:1:1: diagnostic 0");
  expect(JSON.stringify(response)).not.toContain(root);
});

it("truncates UTF-8 bytes without splitting characters", () => {
  const prefix = "a".repeat(256 * 1024 - 2);
  expect(truncateUtf8(prefix + "閃", 256 * 1024)).toBe(prefix);
  expect(truncateUtf8(prefix + "é", 256 * 1024)).toBe(prefix + "é");
});
