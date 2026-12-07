import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const destination = fileURLToPath(new URL("../../src/sketch/examples/", import.meta.url));
const categories = [
  "01.Basics", "02.Digital", "03.Analog", "04.Communication", "05.Control",
  "06.Sensors", "07.Display", "08.Strings", "10.StarterKit_BasicKit",
];
const excluded = new Set([
  "03.Analog/AnalogWriteMega", // Mega PWM pins
  "04.Communication/MultiSerial", "04.Communication/SerialPassthrough", // Serial1
  "10.StarterKit_BasicKit/p13_TouchSensorLamp", // CapacitiveSensor is not in the Uno image
]);

async function directories(path) {
  return (await readdir(path, { withFileTypes: true })).filter(entry => entry.isDirectory())
    .map(entry => entry.name).sort();
}

export async function buildExamples(source, output = destination) {
  const available = await directories(source);
  const index = [];
  const groups = new Map();
  for (const category of categories.filter(name => available.includes(name))) {
    const sketches = [];
    for (const name of await directories(join(source, category))) {
      const id = category + "/" + name;
      if (excluded.has(id)) continue;
      const folder = join(source, category, name);
      const paths = (await readdir(folder, { withFileTypes: true }))
        .filter(entry => entry.isFile() && /\.(?:ino|h|hpp|c|cpp)$/.test(entry.name))
        .map(entry => entry.name).sort();
      if (!paths.includes(name + ".ino")) continue;
      const files = [];
      for (const path of paths) files.push({ path, content: await readFile(join(folder, path), "utf8") });
      sketches.push({ name, files });
      index.push({ id, category, name });
    }
    if (sketches.length) groups.set(category, sketches);
  }
  if (!index.length) throw new Error("找不到 Arduino IDE 內建範例，請指定 Examples 目錄。");
  await mkdir(output, { recursive: true });
  for (const [category, sketches] of groups) {
    await writeFile(join(output, category + ".json"), JSON.stringify(sketches, null, 2) + "\n");
  }
  await writeFile(join(output, "index.json"), JSON.stringify(index, null, 2) + "\n");
  return index;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const source = process.argv[2] || process.env.ARDUINO_EXAMPLES_DIR;
  if (!source) throw new Error("Usage: node tools/examples/build-examples.mjs <Arduino IDE Examples directory>");
  const index = await buildExamples(source);
  console.log(`使用 ${basename(source)} 產生 ${index.length} 份 Uno 範例。`);
}
