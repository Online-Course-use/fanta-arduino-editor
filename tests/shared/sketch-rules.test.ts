import { describe, expect, it } from "vitest";
import { validateSketch } from "../../shared/sketch-rules.js";

const main = { path: "Blink.ino", content: "void setup() {} void loop() {}" };
const invalid = { ok: false, code: "INVALID_SKETCH" };
const tooLarge = { ok: false, code: "TOO_LARGE" };

describe("validateSketch", () => {
  it("accepts the main file, all permitted extensions and one sketch.yaml", () => {
    const extras = ["Helper.ino", "pins.h", "pins.hpp", "pins.c", "pins.cpp", "notes.txt", "sketch.yaml"];
    expect(validateSketch("Blink", [main, ...extras.map((path) => ({ path, content: "" }))])).toEqual({ ok: true });
  });

  it.each(["firmware.hex", "README", ".ino", "other.yaml", "Sketch.yaml", "sketch.yml"])(
    "rejects disallowed extension or metadata path %j",
    (path) => {
      expect(validateSketch("Blink", [main, { path, content: "" }])).toMatchObject(invalid);
    },
  );

  it("rejects duplicate metadata", () => {
    const metadata = { path: "sketch.yaml", content: "" };
    expect(validateSketch("Blink", [main, metadata, metadata])).toMatchObject(invalid);
  });

  it.each([
    "../pins.h",
    "pins..backup.h",
    "lib/pins.h",
    "lib\\pins.h",
    "/pins.h",
    "\\pins.h",
    "C:\\pins.h",
    "C:pins.h",
    "\\\\server\\share\\pins.h",
    "pins.h:stream.txt",
    "pins\u0000.h",
    "pins\u0009.h",
    "pins\u007f.h",
    "pins\u0085.h",
    "pins\u202e.h",
    "pins\u200d.h",
    "pins\ud800.h",
    "pins\udc00.h",
    "pins\u2028.h",
    "pins\u2029.h",
    " pins.h",
    "\u00a0pins.h",
    "-pins.h",
    "pins?.h",
    "pins<.h",
    "pins>.h",
    "pins|.h",
    "pins*.h",
    'pins".h',
  ])("rejects unsafe paths %j", (path) => {
    expect(validateSketch("Blink", [main, { path, content: "" }])).toMatchObject(invalid);
  });

  it.each(["CON.h", "prn.txt", "AUX.cpp", "nul.extra.h", "COM1.ino", "lpt9.h", "COM¹.h", "LPT².cpp", "CON .txt", "CONIN$.txt", "CONOUT$.h"])(
    "rejects Windows device names %j",
    (path) => {
      expect(validateSketch("Blink", [main, { path, content: "" }])).toMatchObject(invalid);
    },
  );

  it("accepts flat names that are distinct and do not equal Windows device names", () => {
    const extras = ["pins-v1.h", "pins.v2.h", "console.cpp", "com10.h", "Café.h", "my notes.txt"];
    expect(validateSketch("Blink", [main, ...extras.map((path) => ({ path, content: "" }))])).toEqual({ ok: true });
  });

  it.each(["Pins.h", "pins.h"])("rejects duplicate names %j", (duplicate) => {
    expect(validateSketch("Blink", [main, { path: "Pins.h", content: "" }, { path: duplicate, content: "" }])).toMatchObject(invalid);
  });

  it("rejects names that are equal after NFC normalization and lowercasing", () => {
    const files = [main, { path: "Café.h", content: "" }, { path: "CAFE\u0301.h", content: "" }];
    expect(validateSketch("Blink", files)).toMatchObject(invalid);
  });

  it.each(["a".repeat(126) + ".h", "閃".repeat(42) + ".h", "🙂".repeat(31) + "aa.h"])(
    "accepts a filename of exactly 128 UTF-8 bytes: %j",
    (path) => {
      expect(validateSketch("Blink", [main, { path, content: "" }])).toEqual({ ok: true });
    },
  );

  it.each(["a".repeat(127) + ".h", "閃".repeat(42) + "a.h"])(
    "rejects a filename of 129 UTF-8 bytes: %j",
    (path) => {
      expect(validateSketch("Blink", [main, { path, content: "" }])).toMatchObject(invalid);
    },
  );

  it.each(["A", "9", "Blink_v2.1-test", "A".repeat(63)])("accepts valid sketch name %j", (sketch) => {
    expect(validateSketch(sketch, [{ path: sketch + ".ino", content: "" }])).toEqual({ ok: true });
  });

  it.each(["", "_Blink", ".Blink", "Blink/Two", "Blink Two", "閃爍", "Blink\n", "Blink..Two", "Blink.", "CON", "A".repeat(64)])(
    "rejects invalid sketch name %j",
    (sketch) => {
      expect(validateSketch(sketch, [{ path: sketch + ".ino", content: "" }])).toMatchObject(invalid);
    },
  );

  it.each(["blink.ino", "Other.ino", "Blink.cpp"])("requires an exact main filename with .ino: %j", (path) => {
    expect(validateSketch("Blink", [{ path, content: "" }])).toMatchObject(invalid);
  });

  it("requires at least the main file", () => {
    expect(validateSketch("Blink", [])).toMatchObject(invalid);
  });

  it("reports malformed input as INVALID_SKETCH", () => {
    expect(validateSketch(null, [main])).toMatchObject(invalid);
    expect(validateSketch("Blink", {})).toMatchObject(invalid);
    expect(validateSketch("Blink", [main, null])).toMatchObject(invalid);
    expect(validateSketch("Blink", [main, { path: 1, content: "" }])).toMatchObject(invalid);
    expect(validateSketch("Blink", [main, { path: "pins.h", content: 1 }])).toMatchObject(invalid);
  });

  it("accepts 20 files and rejects 21 files, counting the main and metadata files", () => {
    const extras = Array.from({ length: 18 }, (_, index) => ({ path: "note-" + index + ".txt", content: "" }));
    const files = [main, ...extras, { path: "sketch.yaml", content: "" }];

    expect(validateSketch("Blink", files)).toEqual({ ok: true });
    expect(validateSketch("Blink", [...files, { path: "extra.txt", content: "" }])).toMatchObject(tooLarge);
  });

  it("accepts exactly 1 MB of ASCII, including the filename, and rejects one extra byte", () => {
    const content = "a".repeat(1_048_576 - "Blink.ino".length);
    expect(validateSketch("Blink", [{ ...main, content }])).toEqual({ ok: true });
    expect(validateSketch("Blink", [{ ...main, content: content + "a" }])).toMatchObject(tooLarge);
  });

  it("sums the UTF-8 bytes of filenames and contents across files, including metadata", () => {
    const files = [
      { ...main, content: "閃".repeat(349_515) }, // 9 + 1,048,545 bytes
      { path: "sketch.yaml", content: "🙂" }, // 11 + 4 bytes
      { path: "閃.txt", content: "" }, // 7 bytes
    ];

    expect(validateSketch("Blink", files)).toEqual({ ok: true });
    files[2].content = "a";
    expect(validateSketch("Blink", files)).toMatchObject(tooLarge);
  });
});
