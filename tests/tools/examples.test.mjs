import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildExamples } from "../../tools/examples/build-examples.mjs";

it("只讀指定分類、保留編譯所需的分頁，產生可重現資料", async () => {
  const root = await mkdtemp(join(tmpdir(), "zz_arduino_examples_"));
  try {
    for (const relative of ["01.Basics/Blink", "03.Analog/AnalogWriteMega", "04.Communication/MultiSerial",
      "09.USB/Keyboard", "10.StarterKit_BasicKit/p13_TouchSensorLamp", "11.ArduinoISP/ArduinoISP", "libraries/Test"]) {
      const folder = join(root, relative);
      await mkdir(folder, { recursive: true });
      const name = relative.split("/")[1];
      await writeFile(join(folder, name + ".ino"), "// code");
    }
    await writeFile(join(root, "01.Basics/Blink/part.h"), "// header");
    await writeFile(join(root, "01.Basics/Blink/layout.png"), "");
    const output = join(root, "generated");
    await buildExamples(root, output);
    const manifest = await readFile(join(output, "index.json"), "utf8");
    expect(JSON.parse(manifest)).toEqual([{ id: "01.Basics/Blink", category: "01.Basics", name: "Blink" }]);
    const [sketch] = JSON.parse(await readFile(join(output, "01.Basics.json"), "utf8"));
    expect(sketch.files.map(f => f.path)).toEqual(["Blink.ino", "part.h"]);
    await buildExamples(root, output);
    expect(await readFile(join(output, "index.json"), "utf8")).toBe(manifest);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
