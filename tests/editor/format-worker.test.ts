import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import type { FormatRequest } from "../../src/editor/format-worker.js";

// Feed the installed WASM to the browser binding without needing a server.
vi.mock("@wasm-fmt/clang-format/vite", async () => {
  const { default: init, format } = await import("@wasm-fmt/clang-format/web");
  const bytes = readFileSync(createRequire(import.meta.url).resolve("@wasm-fmt/clang-format/wasm"));
  return { default: vi.fn(() => init(bytes)), format: vi.fn(format) };
});

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

async function openWorker() {
  vi.resetModules();
  const host = { postMessage: vi.fn(), onmessage: undefined as undefined | ((event: { data: FormatRequest }) => Promise<void>) };
  vi.stubGlobal("self", host);
  await import("../../src/editor/format-worker.js");
  return { send: (data: FormatRequest) => host.onmessage!({ data }), reply: host.postMessage };
}

const sketches = [
  { path: "Blink.ino", filename: "Blink.cpp",
    input: "#include <Wire.h>\n#include <Arduino.h>\nvoid setup(){pinMode(LED_BUILTIN,OUTPUT);}\nvoid loop(){if(digitalRead(2))digitalWrite(LED_BUILTIN,HIGH);else digitalWrite(LED_BUILTIN,LOW);}\n",
    output: `#include <Wire.h>
#include <Arduino.h>
void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
}
void loop() {
  if (digitalRead(2)) digitalWrite(LED_BUILTIN, HIGH);
  else digitalWrite(LED_BUILTIN, LOW);
}
` },
  { path: "Sensor.h", filename: "Sensor.h",
    input: "#pragma once\nclass Sensor{public:explicit Sensor(int pin):pin_(pin){} int read() const;private:int pin_;};\n",
    output: `#pragma once
class Sensor {
public:
  explicit Sensor(int pin) : pin_(pin) {}
  int read() const;
private:
  int pin_;
};
` },
  { path: "Sensor.cpp", filename: "Sensor.cpp",
    input: '#include "Sensor.h"\nint Sensor::read() const{switch(pin_){case 0:return analogRead(A0);default:{int sample=analogRead(pin_);return sample*2;}}}\n',
    output: `#include "Sensor.h"
int Sensor::read() const {
  switch (pin_) {
    case 0: return analogRead(A0);
    default:
      {
        int sample = analogRead(pin_);
        return sample * 2;
      }
  }
}
` },
];

it("formats three Arduino files with the installed WASM and pinned IDE configuration", async () => {
  const { send, reply } = await openWorker();
  const { default: init, format } = await import("@wasm-fmt/clang-format/vite");
  expect(init).not.toHaveBeenCalled();
  for (const [id, { path, filename, input, output }] of sketches.entries()) {
    await send({ id, path, source: input });
    expect(format).toHaveBeenLastCalledWith(input, filename, expect.stringContaining("Language: Cpp"));
    expect(reply).toHaveBeenLastCalledWith({ id, text: output });
    await send({ id, path, source: output });
    expect(reply).toHaveBeenLastCalledWith({ id, text: output });
  }
  expect(init).toHaveBeenCalledTimes(1);
});

it("can initialize the formatter again following an asset load failure", async () => {
  const { send, reply } = await openWorker();
  const { default: init } = await import("@wasm-fmt/clang-format/vite");
  vi.mocked(init).mockRejectedValueOnce(new Error("offline"));
  const { path, input: source, output } = sketches[0];
  await send({ id: 1, path, source });
  expect(reply).toHaveBeenLastCalledWith({ id: 1 });
  await send({ id: 2, path, source });
  expect(reply).toHaveBeenLastCalledWith({ id: 2, text: output });
});
