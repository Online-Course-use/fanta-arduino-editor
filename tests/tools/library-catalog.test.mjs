import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";

it("generates catalog and a matching offline smoke case from one new manifest row", () => {
  const dir = mkdtempSync(join(tmpdir(), "arduino-catalog-"));
  try {
    for (const part of ["tools/libraries", "compiler/image", "src/libraries"]) mkdirSync(join(dir, part), { recursive: true });
    const script = "tools/libraries/generate.mjs";
    for (const p of [script, "compiler/image/smoke.sh"]) copyFileSync(new URL("../../" + p, import.meta.url), join(dir, p));
    const index = join(dir, "index.json");
    writeFileSync(index, JSON.stringify({ libraries: [{ name: "Example", version: "1.2.0", sentence: "An example." }] }));
    writeFileSync(join(dir, "compiler/image/libraries.txt"), "Example|1.2.0|Example.h\n");
    const generate = (...args) => execFileSync(process.execPath, [join(dir, script), "--index", index, ...args], { cwd: dir });
    generate("--zh", "Example=示範", "--smoke", "Example.h=void setup() {} void loop() {}");
    const read = name => readFileSync(join(dir, name), "utf8");
    const catalog = read("src/libraries/catalog.json");
    expect(JSON.parse(catalog)[0]).toMatchObject({ name: "Example", version: "1.2.0", description: { "zh-TW": "示範" } });
    const smoke = read("compiler/image/smoke.sh");
    expect(smoke.replace(/\r\n/g, "\n")).toContain("    Example.h)\n      cat <<'INO'\nvoid setup() {} void loop() {}\nINO");
    generate("--zh", "Example=示範", "--smoke", "Example.h=void setup() {} void loop() {}");
    generate();
    expect(read("src/libraries/catalog.json")).toBe(catalog);
    expect(read("compiler/image/smoke.sh")).toBe(smoke);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
