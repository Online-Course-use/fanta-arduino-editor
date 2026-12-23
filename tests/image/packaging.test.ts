import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { avrPackage } from "../../src/boards/package.js";

const project = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, project), "utf8").replace(/\r\n/g, "\n");

const dockerfile = read("compiler/image/Dockerfile");
const cliConfig = read("compiler/image/arduino-cli.yaml");
const wrapper = read("compiler/image/arduino-cli");
const launcher = read("compiler/image/arduino-sandbox");
const smoke = read("compiler/image/smoke.sh");
const libraries = read("compiler/image/libraries.txt").trim().split("\n").map((row) => row.split("|"));
const release = read(".github/workflows/image.yml");
const ci = read(".github/workflows/ci.yml");

function keysUnder(source: string, key: string): string[] {
  const lines = source.split("\n");
  const start = lines.indexOf(key + ":");
  expect(start).toBeGreaterThanOrEqual(0);
  const keys: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line) continue;
    if (/^\S/.test(line)) break;
    const child = /^ {2}([\w-]+):/.exec(line);
    if (child) keys.push(child[1]);
  }
  return keys;
}

describe("Arduino AVR image", () => {
  it("ships a restricted compiler launcher and checks its effective permissions", () => {
    expect(dockerfile).toContain('org.opencontainers.image.version="1.1.1"');
    expect(dockerfile).toContain("chown root:root /etc; chmod 0755 /etc");
    expect(dockerfile).toContain("chmod 0400 /etc/fanta-image-check/FantaPrivateFixture.h");
    expect(dockerfile).toContain("chmod 0444 /etc/fanta-image-check/FantaPublicFixture.h");
    expect(dockerfile).toContain("/usr/local/share/arduino-avr/offline-proof/FantaOfflineFixture.h");
    expect(read("compiler/image/.dockerignore")).toContain("!arduino-sandbox");
    expect(dockerfile).toContain("COPY --chmod=0755 arduino-sandbox /usr/local/bin/arduino-sandbox");
    expect(dockerfile).toContain("USER root\nRUN /usr/local/bin/arduino-sandbox --check-permissions\nUSER 1000:1000");
    expect(dockerfile).toContain("install -d -m 0755 /work/out");
    expect(launcher).toContain("--reuid=1000 --regid=1000 --clear-groups --bounding-set=-all");
    expect(launcher).toContain('--inh-caps=-all --ambient-caps=-all --no-new-privs -- "$@"');
    expect(launcher).toContain("/usr/bin/env -i");
    expect(wrapper).toContain("[ ! -r /etc/fanta-image-check/FantaPrivateFixture.h ] || exit 125");
    expect(smoke).toContain("NoNewPrivs:");
    expect(smoke).toContain("CapEff:");
    expect(dockerfile).toContain("/usr/local/share/arduino-avr/permission-proof/FantaPermissionFixture.h");
    expect(smoke).toContain('test ! -w "$path"');
    expect(smoke).toContain('test ! -r "$fixture/FantaPrivateFixture.h"');
    expect(smoke).toContain("FantaPrivateFixture) reason='Permission denied'");
    expect(smoke).toContain("FantaOfflineFixture) reason='No such file or directory'");
    expect(smoke).toContain("#include <FantaPublicFixture.h>");
  });
  it("pins the Linux amd64 base, Arduino CLI checksum and AVR version", () => {
    expect(dockerfile).toMatch(/^FROM --platform=linux\/amd64 .+@sha256:[a-f0-9]{64}$/m);
    expect(dockerfile).toContain("ARDUINO_CLI_VERSION=1.5.1");
    expect(dockerfile).toContain("ARDUINO_CLI_SHA256=28a8e119c498a25607821c36cb2dc49e8463941b261a0d99091baa7bc692dd2b");
    expect(dockerfile).toContain("ARDUINO_AVR_VERSION=1.8.8");
    expect(dockerfile).toContain("ARDUINO_AVR_VERSION=" + avrPackage.version + " ");
    expect(avrPackage.boards.filter(board => board.verified).map(board => board.id)).toEqual(["uno-r3", "leonardo"]);
    expect(dockerfile).toContain("sha256sum --check --strict");
    expect(dockerfile.indexOf("sha256sum --check")).toBeLessThan(dockerfile.indexOf("tar -xzf"));
    expect(dockerfile).toContain('core install "arduino:avr@$ARDUINO_AVR_VERSION"');
  });

  it("pins every library and smoke-compiles a sketch for each manifest entry", () => {
    const catalog = JSON.parse(read("src/libraries/catalog.json")) as { name: string; version: string; header: string }[];
    expect(libraries.length).toBeGreaterThan(0);
    expect(catalog.map(({ name, version, header }) => [name, version, header])).toEqual(libraries);
    for (const [, , header] of libraries) {
      expect(smoke).toContain(header + ")");
    }
    expect(dockerfile).toContain('lib install --no-deps "$library@$version"');
    expect(smoke).toMatch(/^set -eu$/m);
    expect(smoke).toMatch(/^done < \/usr\/local\/share\/arduino-avr\/libraries\.txt$/m);
    expect(smoke).not.toMatch(/\|\|\s*true/);
    expect(smoke).toContain("example \"$header\"");
    expect(smoke).toContain('! -s "$out/$sketch.ino.hex"');
    expect(smoke).toContain('grep -Eq "error:.*$library');
    expect(smoke).toContain("uno:Keyboard.h|uno:Mouse.h|nano:Keyboard.h|nano:Mouse.h) expect_rejection=true");
    expect(smoke).toContain('cat "$failures" >&2');
  });

  it("sets runtime paths explicitly and keeps the indexes and warm core available to a non-root user", () => {
    const users = Array.from(dockerfile.matchAll(/^USER\s+([^\n]+)$/gm), (line) => line[1]);
    expect(users.at(-1)).toBe("1000:1000");
    expect(dockerfile).toMatch(/^WORKDIR \/work$/m);
    expect(dockerfile).toContain("-o 1000 -g 1000 /work");
    expect(dockerfile).not.toMatch(/^\s*(?:ENTRYPOINT|CMD)\b/m);
    expect(wrapper).toContain('--config-file /usr/local/share/arduino-avr/arduino-cli.yaml "$@"');
    expect(cliConfig).toMatch(/directories:\n  data: \/work\/toolchain\n  downloads: \/work\/downloads\n  user: \/work\/sketchbook/);
    expect(cliConfig).toMatch(/build_cache:\n  path: \/work\/cache/);
    expect(cliConfig).toMatch(/metrics:\n  enabled: false\nupdater:\n  enable_notification: false/);
    expect(dockerfile).toContain("core update-index");
    expect(dockerfile).toContain("lib update-index");
    expect(dockerfile + smoke).not.toContain("--build-path");
    for (const source of [dockerfile, smoke]) {
      expect(source).toContain('--fqbn "arduino:avr:$board"');
    }
    expect(dockerfile).toContain("for board in uno nano leonardo");
    // smoke.sh has two independent loops: the top-level Blink one and the library matrix.
    expect(smoke).toMatch(/^for board in uno nano leonardo; do$/m);
    const compileLibrary = /^compile_library\(\) \{\n([\s\S]*?)^\}/m.exec(smoke)?.[1];
    expect(compileLibrary).toMatch(/^ {2}for board in uno nano leonardo; do$/m);
    expect(dockerfile).toContain('--output-dir "/work/out/$board" /work/src/Blink');
    expect(dockerfile).toContain('| wc -l)" -eq 3');
    expect(dockerfile).toMatch(/rm -rf -- [^\n]*\/work\/cache\/sketches/);
    for (const source of [dockerfile, smoke]) expect(source).toContain("find /work/cache/cores -type f -name core.a");
    expect(smoke).toContain("--warnings all --verbose");
    expect(smoke).toContain('"$scratch/Pulse" >"$scratch/pulse.log"');
    expect(smoke).toContain('test "$(id -u)" = 1000');
    expect(smoke).toContain("test -w /work/sketchbook/libraries");
    expect(smoke).toContain("test -s /work/toolchain/package_index.json");
    expect(smoke).toContain("test -s /work/toolchain/library_index.json");
    expect(smoke).toContain("Using precompiled core:");
    expect(smoke).toContain("curl --version");
    expect(smoke).toContain('"$0" --observe-deny-all');
    expect(smoke).toContain("--write-out '%{time_connect}|%{num_connects}|%{remote_ip}'");
  });
});

describe("CI workflows", () => {
  it("limits publishing to manual runs and grants OIDC only to the release workflow", () => {
    expect(keysUnder(release, "on")).toEqual(["workflow_dispatch"]);
    expect(keysUnder(release, "permissions")).toEqual(["contents"]);
    expect(release).toMatch(/^  contents: read$/m);
    const [build, publish] = release.split("\n  publish:\n");
    expect(build).not.toContain("id-token");
    expect(publish).toMatch(/^      id-token: write$/m);
    expect(publish).toContain("needs: build");
    expect(publish).toContain("if: github.ref == 'refs/heads/main'");
    expect(publish).toContain("environment: image-publish");
    expect(release).toMatch(/team: \$\{\{ vars\.VERCEL_TEAM_ID \}\}/);
    expect(release).toMatch(/VERCEL_TEAM_SLUG: \$\{\{ vars\.VERCEL_TEAM_SLUG \}\}/);
    expect(release).toContain("cancel-in-progress: false");

    expect(keysUnder(ci, "on")).toEqual(["push", "pull_request"]);
    expect(keysUnder(ci, "permissions")).toEqual(["contents"]);
    expect(ci).toMatch(/^  contents: read$/m);
    expect(ci).not.toMatch(/id-token:|vcr-action|skopeo|docker push/);
    expect(ci).toMatch(/run: npm ci\n.*run: npm run typecheck\n.*run: npm test\n.*run: npm run build/);
  });

  it("uses pinned actions and no workflow secrets or build-time credential mounts", () => {
    const actions = Array.from([release, ci].join("\n").matchAll(/\buses:\s+(\S+)/g), (match) => match[1]);
    expect(actions).toHaveLength(8);
    for (const action of actions) {
      expect(action).toMatch(/^[\w./-]+@[a-f0-9]{40}$/);
    }
    expect([release, ci].join("\n")).not.toMatch(/\$\{\{\s*secrets[.\[]/i);
    expect(release + dockerfile).not.toMatch(/--secret\b|--mount=type=secret/);
  });

  it("smokes the same rootfs offline and enforces sizes and tag checks before publishing", () => {
    expect(release).toContain("--platform linux/amd64");
    expect(release).toContain("compression=zstd");
    expect(release).toContain(".rootfs.diff_ids");
    expect(release).toContain(".RootFS.Layers");
    expect(release).toContain(".size <= 2000000000");
    expect(release).toContain('-le 15000000000');
    expect(release).toContain("--network none");
    expect(release).toContain("skopeo inspect");
    expect(release).toContain('if ! node .github/workflows/missing-tag.mjs "$probe"; then');
    expect(release).toContain('node .github/workflows/missing-tag.mjs --summary "$probe"');
    expect(release).not.toContain('head -c 4000 "$probe"');
    const list = 'skopeo list-tags --authfile "$authfile" "docker://${IMAGE%:*}" >"$tags" 2>"$list_err" || list_status=$?';
    const checkList = 'node .github/workflows/missing-tag.mjs --check-list "$tags" "$list_err" "$list_status"';
    expect(release.indexOf(list)).toBeGreaterThan(release.indexOf('missing-tag.mjs "$probe"'));
    expect(release.indexOf(checkList)).toBeGreaterThan(release.indexOf(list));
    expect(release.indexOf("skopeo copy")).toBeGreaterThan(release.indexOf(checkList));
    expect(release).toContain("skopeo copy --preserve-digests");
    expect(release.indexOf("--network none")).toBeLessThan(release.indexOf("vercel/vcr-action/login"));
    expect(release.indexOf("skopeo inspect")).toBeLessThan(release.indexOf("skopeo copy"));
    const verify = 'test "$(cat "$RUNNER_TEMP/vcr-digest")" = "$OCI_DIGEST"';
    expect(release.indexOf(verify)).toBeGreaterThan(release.indexOf("skopeo copy"));
    expect(release.indexOf(verify)).toBeLessThan(release.indexOf("Published:"));
    expect(release).toContain("artifact-ids: ${{ needs.build.outputs.artifact }}");
    expect(release).toContain("OCI_DIGEST: ${{ needs.build.outputs.digest }}");
  });
});
