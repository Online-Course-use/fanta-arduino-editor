import { afterEach, expect, it, vi } from "vitest";
import type { MonitorSession, MonitorState } from "../../src/serial/monitor.js";
import { createLineBuffer, createMonitorPanel } from "../../src/workbench/monitor.js";
import { mockDocument } from "./dom.js";

afterEach(() => vi.unstubAllGlobals());

it("joins partial data and split CRLF, timestamps lines and trims to the last 10,000", () => {
  const log = createLineBuffer();
  log.append("序", "01");
  log.append("列\r", "02");
  log.append("\n埠\r第三行\n", "03");
  expect(log.format(true)).toBe("[01] 序列\n[03] 埠\n[03] 第三行\n");
  log.append(Array.from({ length: 10_005 }, (_, i) => i).join("\n"), "04");
  const lines = log.format(false).split("\n");
  expect(lines).toHaveLength(10_000);
  expect([lines[0], lines.at(-1)]).toEqual(["5", "10004"]);
  log.clear();
  expect(log.format(true)).toBe("");
});

it("bounds a continuous stream with no newlines, including a chunk much larger than the buffer", () => {
  const buffer = createLineBuffer(3);
  const row = "x".repeat(4096);
  buffer.append(row.repeat(512) + "last", "01");
  expect(buffer.end).toBe(513);
  expect(buffer.end - buffer.first).toBe(3);
  expect(buffer.format(false)).toBe([row, row, "last"].join("\n"));
  for (let i = 0; i < 5000; i++) buffer.append("a".repeat(5), "02");
  expect(buffer.end - buffer.first).toBe(3);
  expect(buffer.format(false).split("\n").map(text => text.length)).toEqual([4096, 4096, 428]);
});

it("wraps at Unicode character boundaries and accepts a real CRLF at exactly 4096 characters", () => {
  const buffer = createLineBuffer();
  const line = "序".repeat(4095) + "🙂";
  buffer.append(line.slice(0, 4095), "01");
  buffer.append("🙂", "02");
  buffer.append("🙂", "03");
  expect(buffer.format(true)).toBe("[01] " + line + "\n[03] 🙂");
  buffer.clear();
  buffer.append(line + "\r", "04");
  buffer.append("\nnext", "05");
  expect(buffer.format(true)).toBe("[04] " + line + "\n[05] next");
});

it("evicts by total UTF-16 length even when far below the DOM row limit", () => {
  const buffer = createLineBuffer(10_000, 20_000);
  const line = "🙂".repeat(2000);
  buffer.append((line + "\r\n").repeat(20) + "tail", "01");
  expect(buffer.format(false)).toBe((line + "\n").repeat(4) + "tail");
  buffer.append("a".repeat(4000), "02");
  expect(buffer.format(false).length).toBeLessThanOrEqual(20_000);
  expect(buffer.format(false)).toBe((line + "\n").repeat(3) + "tail" + "a".repeat(4000));
  buffer.clear();
  buffer.append("again", "03");
  expect(buffer.format(false)).toBe("again");
});

it("batches received data into one frame, sends the chosen ending, and disables input while paused", async () => {
  const controls = mockDocument();
  let frame!: () => void;
  const schedule = vi.fn(fn => { frame = fn; return 1; });
  vi.stubGlobal("requestAnimationFrame", schedule);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  let data!: (s: string) => void;
  let state!: (s: MonitorState) => void;
  const session = {
    start: vi.fn(), stop: vi.fn(), send: vi.fn(), setBaud: vi.fn(),
    onState(fn) { state = fn; return () => {}; }, onData(fn) { data = fn; return () => {}; },
  } satisfies MonitorSession;
  const start = vi.fn(async () => { state("running"); });
  const panel = createMonitorPanel(session, [9600, 115200], 9600, start, vi.fn());
  // After the controls mount, each log row only needs its own textContent.
  // Avoid constructing a full TestElement with a Vitest spy for each of the 10,000 rows.
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag, options) =>
    tag === "span" ? { textContent: "" } as HTMLSpanElement : createElement(tag, options));
  const input = controls.find(c => c.dataset.accessible === "serial.input")!;
  const ending = controls.find(c => c.dataset.accessible === "serial.ending")!;
  const baud = controls.find(c => c.dataset.accessible === "serial.baud")!;
  const send = controls.find(c => c.dataset.label === "serial.send")!;
  const log = panel.panel.children[1];
  panel.open();
  expect(start).toHaveBeenCalledWith(9600);
  await Promise.resolve();
  expect(input.disabled).toBe(false);
  data("first\r");
  data("\nsecond");
  expect(schedule).toHaveBeenCalledTimes(1);
  frame();
  const rows = () => Array.from(log.children, node => node.textContent).join("");
  expect(rows()).toBe("first\nsecond");
  const first = log.children[0];
  const partial = log.children[1];
  data(" line\nthird");
  frame();
  expect(rows()).toBe("first\nsecond line\nthird");
  expect(log.children[0]).toBe(first);
  expect(log.children[1]).toBe(partial);
  data("\n" + "new\n".repeat(9998));
  frame();
  expect(log.children).toHaveLength(10_000);
  expect(log.children[0]).toBe(partial);
  input.value = "hello";
  ending.value = "nlcr";
  expect(send).toHaveProperty("type", "button");
  send.dispatchEvent(new Event("click"));
  expect(session.send).toHaveBeenCalledExactlyOnceWith("hello", "nlcr");
  await Promise.resolve();
  expect(input.value).toBe("");
  for (const control of [input, ending]) {
    input.value = "下一行";
    ending.value = "cr";
    session.send.mockClear();
    const enter = (isComposing: boolean) => Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter", isComposing });
    expect(control.dispatchEvent(enter(true))).toBe(true);
    expect(session.send).not.toHaveBeenCalled();
    expect(control.dispatchEvent(enter(false))).toBe(false);
    send.dispatchEvent(new Event("click"));
    expect(session.send).toHaveBeenCalledExactlyOnceWith("下一行", "cr");
    await Promise.resolve();
    expect(input.value).toBe("");
  }
  state("paused");
  send.dispatchEvent(new Event("click"));
  expect(session.send).toHaveBeenCalledTimes(1);
  expect(input.disabled).toBe(true);
  expect(baud.disabled).toBe(true);
  expect(controls.some(c => c.textContent.includes("暫停"))).toBe(true);
  state("running");
  expect(input.disabled).toBe(false);
  panel.dispose();
});
