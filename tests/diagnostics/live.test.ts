import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CompileDiagnostic, CompileResponse } from "../../shared/compile-contract.js";
import type { compile } from "../../src/compile/client.js";
import { createLiveDiagnostics } from "../../src/diagnostics/live.js";
import { createSettings } from "../../src/settings/index.js";
import { createSketchStore } from "../../src/sketch/model.js";

const diagnostic: CompileDiagnostic = { file: "Blink.ino", line: 2, column: 1, message: "syntax", severity: "error" };
const failed: CompileResponse = { status: "error", code: "COMPILE_ERROR", message: "syntax", log: "", errors: [diagnostic] };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
function setup() {
  const settings = createSettings({ getItem: () => null, setItem() {} });
  const store = createSketchStore({ name: "Blink", files: [{ path: "Blink.ino", content: "" }] });
  const publish = vi.fn(), run = vi.fn<typeof compile>().mockResolvedValue(failed);
  const live = createLiveDiagnostics({ settings, store, getToken: async () => "fixture", canCompile: () => true,
    boardId: () => settings.get().boardId, publish, run });
  function edit(content: string) { store.setContent("Blink.ino", content); live.changed(); }
  return { settings, store, live, publish, run, edit };
}

it("discards a pending check and diagnoses the same sketch for the newly selected board", async () => {
  const { settings, live, publish, run } = setup();
  let finish!: (response: CompileResponse) => void;
  run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  settings.update({ liveDiagnostics: true });
  await vi.advanceTimersByTimeAsync(3000);
  settings.update({ boardId: "leonardo" });
  expect(run.mock.calls[0][1].signal?.aborted).toBe(true);
  finish(failed);
  await vi.advanceTimersByTimeAsync(3000);
  expect(run.mock.calls.map(([body]) => body.boardId)).toEqual(["uno-r3", "leonardo"]);
  expect(publish).toHaveBeenCalledTimes(1);
  live.dispose();
});

it("defaults off, debounces for three seconds, skips identical content and does not repeat failures", async () => {
  const { settings, live, publish, run, edit } = setup();
  edit("int x");
  await vi.advanceTimersByTimeAsync(4000);
  expect(run).not.toHaveBeenCalled();
  settings.update({ liveDiagnostics: true });
  await vi.advanceTimersByTimeAsync(2000);
  edit("int y");
  await vi.advanceTimersByTimeAsync(2999);
  expect(run).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ files: [{ path: "Blink.ino", content: "int y" }] }),
    expect.objectContaining({ retry: false }));
  expect(publish).toHaveBeenLastCalledWith([diagnostic]);
  live.changed();
  await vi.advanceTimersByTimeAsync(3000);
  expect(run).toHaveBeenCalledTimes(1);
  run.mockRejectedValueOnce(new Error("offline"));
  edit("int z"); await vi.advanceTimersByTimeAsync(60_000);
  expect(run).toHaveBeenCalledTimes(2);
  live.dispose();
});

it("cancels a stale response before manual verification and ignores it after manual completion", async () => {
  const { settings, live, publish, run, edit } = setup();
  let finish!: (result: CompileResponse) => void;
  run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  settings.update({ liveDiagnostics: true });
  edit("invalid");
  await vi.advanceTimersByTimeAsync(3000);
  await live.manual(async () => {
    expect(run.mock.calls[0][1].signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(4000);
  });
  finish(failed);
  await vi.advanceTimersByTimeAsync(4000);
  expect(publish).not.toHaveBeenCalledWith([diagnostic]);
  expect(run).toHaveBeenCalledTimes(1);
  edit("changed"); settings.update({ liveDiagnostics: false });
  await vi.advanceTimersByTimeAsync(3000);
  expect(run).toHaveBeenCalledTimes(1);
  live.dispose();
});

it("honors server backoff on a new edit and suspends checks for readonly sketches", async () => {
  const { settings, live, run, store, edit } = setup();
  run.mockResolvedValueOnce({ status: "error", code: "RATE_LIMITED", message: "", errors: [], log: "", retryAfterSeconds: 17 });
  settings.update({ liveDiagnostics: true });
  await vi.advanceTimersByTimeAsync(3000);
  edit("new"); await vi.advanceTimersByTimeAsync(16_999);
  expect(run).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(run).toHaveBeenCalledTimes(2);
  store.setReadonly(true); live.changed();
  await vi.advanceTimersByTimeAsync(3000);
  expect(run).toHaveBeenCalledTimes(2);
  live.dispose();
});

it("retains the last markers while typing, during a failed check and until a newer diagnostic result arrives", async () => {
  const { settings, live, run, publish, edit } = setup();
  settings.update({ liveDiagnostics: true });
  await vi.advanceTimersByTimeAsync(3000);
  expect(publish.mock.calls).toEqual([[[diagnostic]]]);
  publish.mockClear();

  let finish!: (result: CompileResponse) => void;
  run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  edit("first correction");
  await vi.advanceTimersByTimeAsync(3000);
  edit("second correction");
  expect(run.mock.calls[1][1].signal?.aborted).toBe(true);
  finish({ ...failed, errors: [{ ...diagnostic, message: "stale" }] });
  run.mockRejectedValueOnce(new Error("offline"));
  await vi.advanceTimersByTimeAsync(3000);
  run.mockResolvedValueOnce({ status: "error", code: "BUSY", log: "", message: "", errors: [] });
  edit("third correction");
  await vi.advanceTimersByTimeAsync(3000);
  expect(publish).not.toHaveBeenCalled();

  const next = { ...diagnostic, line: 8 };
  run.mockResolvedValueOnce({ ...failed, errors: [next] });
  edit("different error");
  await vi.advanceTimersByTimeAsync(3000);
  expect(publish.mock.calls).toEqual([[[next]]]);
  run.mockResolvedValueOnce({ status: "success", cached: false, uploader: "avr", chip: "atmega328p",
    warnings: [], files: [], log: "", size: { flash: [0, 32256], ram: [0, 2048] } });
  edit("fixed");
  await vi.advanceTimersByTimeAsync(3000);
  expect(publish.mock.calls).toEqual([[[next]], [[]]]);
  live.dispose();
});

it.each(["reset", "manual", "disable", "dispose"] as const)("clears retained diagnostics on %s", async action => {
  const { settings, live, publish, edit } = setup();
  settings.update({ liveDiagnostics: true });
  await vi.advanceTimersByTimeAsync(3000);
  edit("typing");
  if (action === "disable") settings.update({ liveDiagnostics: false });
  else if (action === "manual") await live.manual(async () => {});
  else live[action]();
  await vi.advanceTimersByTimeAsync(3000);
  expect(publish.mock.calls).toEqual([[[diagnostic]], [[]]]);
  live.dispose();
});
