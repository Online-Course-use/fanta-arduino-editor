import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { checkTagList, diagnosticSummary, missingTag } from "../../.github/workflows/missing-tag.mjs";

const repo = "vcr.vercel.com/fanta-online-course/fanta-arduino-editor/arduino-avr";
const image = repo + ":1.0.0";
const fixture = fileURLToPath(new URL("./fixtures/vcr-404.err", import.meta.url));
const cli = fileURLToPath(new URL("../../.github/workflows/missing-tag.mjs", import.meta.url));
const vcr404 = readFileSync(fixture, "utf8").replace(/\r?\n$/, "");

function exitCode(path, target) {
  const result = spawnSync(process.execPath, [cli, path], {
    env: { ...process.env, IMAGE: target },
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  expect(result.stderr).toBe("");
  return result.status;
}

it("checks the original Actions fixture against the workflow IMAGE at the CLI", () => {
  expect(exitCode(fixture, image)).toBe(0);
  expect(exitCode(fixture, repo + ":1.0.1")).toBe(1);
});

it("rejects the captured 404 at the CLI when only the registry error code changes", () => {
  const original = readFileSync(fixture, "utf8");
  const changed = original.replace("not_found", "other");
  expect(changed).not.toBe(original);
  const dir = mkdtempSync(join(tmpdir(), "vcr-missing-tag-"));
  const path = join(dir, "changed.err");
  try {
    writeFileSync(path, changed);
    expect(exitCode(path, image)).toBe(1);
  } finally {
    rmSync(path, { force: true });
    rmdirSync(dir);
  }
});

it.each([
  ["FATA[0000] reading manifest 1.0.0 in " + repo + ": manifest unknown", true],
  ['level=fatal msg="reading manifest 1.0.0 in ' + repo + ': name unknown: repository name not known to registry"', true],
  ["FATA[0000] reading manifest 1.0.0: manifest unknown", false],
  ['level=fatal msg="reading manifest: name unknown: repository name not known to registry"', false],
  ["manifest unknown: internal error", false],
  ["reading manifest 1.0.1 in " + repo + ": manifest unknown", false],
  ["reading manifest 1.0.0 in other/repo: name unknown", false],
  ["reading manifest: denied", false],
  ["reading manifest: unauthorized", false],
  ["reading manifest: timeout", false],
  ['level=fatal msg="denied: manifest unknown"', false],
  ["manifest unknown\nrequest timed out", false],
])("classifies registry diagnostics %s", (message, expected) => {
  expect(missingTag(message, image)).toBe(expected);
});

it("accepts the VCR stderr captured in Actions, including a normal terminating newline", () => {
  expect(missingTag(vcr404, image)).toBe(true);
  expect(missingTag(vcr404 + "\r\n", image)).toBe(true);
});

it.each([
  ["403 denied", vcr404.replace("404", "403").replace("not_found", "denied")],
  ["401", vcr404.replace("404", "401")],
  ["403", vcr404.replace("404", "403")],
  ["429", vcr404.replace("404", "429")],
  ["503", vcr404.replace("404", "503")],
  ["unauthorized code", vcr404.replace("not_found", "unauthorized")],
  ["different code", vcr404.replace("not_found", "other")],
  ["missing code", vcr404.replace("code", "message")],
  ["another manifest tag", vcr404.replace("manifest 1.0.0", "manifest 1.0.1")],
  ["another manifest repository", vcr404.replace("in " + repo, "in " + repo + "-other")],
  ["another quoted image", vcr404.replace("docker://" + image, "docker://" + image + "-other")],
  ["multiple lines", vcr404 + "\nadditional error"],
  ["leading empty line", "\n" + vcr404],
  ["extra trailing line", vcr404 + "\n\n"],
  ["timed out", vcr404 + " timed out"],
  ["legacy message for another tag", "reading manifest 1.0.1: manifest unknown"],
  ["legacy message for another repository", "reading manifest 1.0.0 in other/repo: name unknown"],
  ["legacy message with server error", "HTTP 500: reading manifest 1.0.0: manifest unknown"],
])("rejects %s", (_, message) => {
  expect(missingTag(message, image)).toBe(false);
});

it("requires the workflow image for target verification", () => {
  expect(missingTag(vcr404)).toBe(false);
});

it.each([
  ["Authorization: Bearer example.value.here", "HTTP status=unknown error code=unknown"],
  ["StatusCode: 403 Authorization: Basic example-value", "HTTP status=403 error code=unknown"],
  [String.raw`StatusCode: 401, \"{\\\"code\\\":\\\"unauthorized\\\",\\\"token\\\":\\\"example\\\"}\"`, "HTTP status=401 error code=unauthorized"],
  ['StatusCode: 4030, {"code":"not_found/extra"}', "HTTP status=unknown error code=unknown"],
  ['{"code":"' + "a".repeat(41) + '"}', "HTTP status=unknown error code=unknown"],
  [vcr404, "HTTP status=404 error code=not_found"],
])("summarizes registry failures using only bounded fields", (stderr, expected) => {
  expect(diagnosticSummary(stderr)).toBe(expected);
});

it.each([
  [{ Repository: repo, Tags: [] }, "absent"],
  [{ Repository: repo, Tags: ["1.0.1", "latest"] }, "absent"],
  [{ Repository: repo, Tags: ["latest", "1.0.0"] }, "exists"],
  [{ Repository: "other/repo", Tags: [] }, "unconfirmed"],
  [{ Repository: repo, Tags: null }, "unconfirmed"],
  [{ Repository: repo, Tags: [7] }, "unconfirmed"],
])("checks successful list-tags output against the exact repository and tag", (list, decision) => {
  expect(checkTagList(true, JSON.stringify(list), "", image)).toBe(decision);
});

const emptyRepo = 'listing tags in ' + repo + ': StatusCode: 404, {"error":{"code":"name_unknown"}}';
it.each([
  [emptyRepo, "absent"],
  [emptyRepo.replace("name_unknown", "not_found"), "absent"],
  [emptyRepo.replace("name_unknown", "other"), "unconfirmed"],
  [emptyRepo.replace(repo, "other/repo"), "unconfirmed"],
  [emptyRepo.replace("404", "503"), "unconfirmed"],
  [emptyRepo + " denied", "unconfirmed"],
  [emptyRepo + "\nsecond diagnostic", "unconfirmed"],
  [emptyRepo.replace('"code"', '"message"'), "unconfirmed"],
  [emptyRepo + " StatusCode: 400", "unconfirmed"],
  ["", "unconfirmed"],
])("requires a structured repository 404 on list-tags failure", (stderr, decision) => {
  expect(checkTagList(false, JSON.stringify({ Repository: repo, Tags: [] }), stderr, image)).toBe(decision);
});

it("stops on malformed list JSON even if stderr indicates 404", () => {
  expect(checkTagList(true, "{", emptyRepo, image)).toBe("unconfirmed");
});

it("applies list decisions at the CLI without emitting captured diagnostics", () => {
  const dir = mkdtempSync(join(tmpdir(), "vcr-list-tags-"));
  const out = join(dir, "tags.json");
  const err = join(dir, "stderr");
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
    env: { ...process.env, IMAGE: image }, encoding: "utf8",
  });
  try {
    writeFileSync(out, JSON.stringify({ Repository: repo, Tags: ["1.0.0"] }));
    writeFileSync(err, "");
    const present = run("--check-list", out, err, "0");
    expect(present.status).toBe(1);
    expect(present.stderr.trim()).toBe("Tag already exists");
    writeFileSync(err, "StatusCode: 403 Authorization: Bearer example-value");
    expect(run("--summary", err).stderr.trim()).toBe("HTTP status=403 error code=unknown");
    const denied = run("--check-list", out, err, "1");
    expect(denied.status).toBe(1);
    expect(denied.stderr.trim()).toBe("HTTP status=403 error code=unknown");
    writeFileSync(err, emptyRepo);
    expect(run("--check-list", out, err, "1").status).toBe(0);
  } finally {
    rmSync(out, { force: true });
    rmSync(err, { force: true });
    rmdirSync(dir);
  }
});
