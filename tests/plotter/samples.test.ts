import { expect, it } from "vitest";
import { createSamples } from "../../src/plotter/samples.js";

it("frames CR, LF and split CRLF; aligns named traces and positional values without inventing zeroes", () => {
  const data = createSamples();
  expect(data.append("光:1.5\ttemp: ")).toBe(false);
  data.append("-2e1\r");
  data.append("\ntemp:+.5,光:2\n光:0\r3 4\n");
  expect(data.traces.map(t => t.name ?? t.position)).toEqual(["光", "temp", 0, 1]);
  expect(data.snapshot()).toEqual([[1, 2, 3, 4], [1.5, 2, 0, null], [-20, 0.5, null, null],
    [null, null, null, 3], [null, null, null, 4]]);
});

it("drops invalid, oversized and repeated-label rows without modifying existing data", () => {
  const data = createSamples();
  data.append("note:Boot\nA:1 bad\nA:1 A:2\nNaN\n0x10\n1e999\n");
  data.append("5".repeat(100_000));
  data.append("6\n2\n");
  expect(data.snapshot()).toEqual([[1], [2]]);
  for (let n = 0; n < 80; n++) data.append("label" + n + ":1\n");
  expect(data.traces.length).toBe(16);
  expect(data.snapshot()[0]).toHaveLength(16);
});

it("keeps the newest rows on resize, preserves sample numbers and bounds a burst", () => {
  const data = createSamples();
  const burst = (from: number, count: number) => Array.from({ length: count }, (_, i) => (from + i) + "\n").join("");
  data.append(burst(1, 2000));
  expect(data.snapshot()[1]).toEqual(Array.from({ length: 50 }, (_, i) => 1951 + i));
  data.setCapacity(100);
  data.append(burst(2001, 80));
  expect(data.snapshot()[0]).toEqual(data.snapshot()[1]);
  expect(data.snapshot()[1][0]).toBe(1981);
  data.setCapacity(50);
  data.setCapacity(-1);
  expect(data.capacity).toBe(50);
  expect(data.snapshot()[1].at(-1)).toBe(2080);
  expect(data.snapshot()[1][0]).toBe(2031);
});

it("pauses and clears at row boundaries and discards fragments from closed ports", () => {
  const data = createSamples();
  data.append("1\n2");
  data.setPaused(true);
  data.append("0\n3");
  data.setPaused(false);
  data.append("0\n4\n5");
  expect(data.snapshot()[1]).toEqual([1, 4]);
  data.clear();
  data.append("0\n6\n7");
  expect(data.snapshot()).toEqual([[1], [6]]);
  data.resetInput();
  data.append("8\n");
  expect(data.snapshot()).toEqual([[1, 2], [6, 8]]);
});
