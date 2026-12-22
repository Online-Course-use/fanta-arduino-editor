import { expect, it, vi } from "vitest";
import { getBoard } from "../../boards/index.js";
import type { CompileResponse, CompileSuccess, CompileWarnings } from "../../shared/compile-contract.js";
import { createBuildActions } from "../../src/app/build.js";
import { compile } from "../../src/compile/client.js";
import { setLocale } from "../../src/i18n/index.js";
import { createSketchStore } from "../../src/sketch/model.js";
import { editLibrary } from "../../src/sketch/library-profile.js";
import { findLibrary } from "../../src/libraries/index.js";
import { parseSketchLibraries } from "../../compiler/sketch-yaml.js";
import type { SerialPort } from "../../src/serial/types.js";
import { UploadError, type Uploader } from "../../src/upload/index.js";

const hex = { name: "Blink.ino.hex", encoding: "utf8", address: null, data: ":00000001FF" } as const;
const success: CompileSuccess = { status: "success", cached: false, uploader: "stk500v1", chip: "atmega328p",
  files: [hex, { ...hex, name: "Blink.ino.with_bootloader.hex" }], size: { flash: [18, 32256], ram: [2, 2048] },
  warnings: [], log: "" };
function setup() {
  const store = createSketchStore({ name: "Blink", files: [{ path: "Blink.ino", content: "void setup() {}" }] });
  const port = new EventTarget() as SerialPort;
  const lease = { owner: "upload" as const, port, release: vi.fn(async () => {}) };
  const uploader = { upload: vi.fn<Uploader["upload"]>().mockResolvedValue(undefined) };
  const services = {
    store, board: vi.fn(() => getBoard("uno-r3")!), canCompile: vi.fn(() => true), getToken: vi.fn(async () => "mock"),
    warnings: vi.fn((): CompileWarnings => "more"), compile: vi.fn<typeof compile>().mockResolvedValue(success),
    ensurePort: vi.fn(async () => port), ports: { acquire: vi.fn(async () => lease), current: vi.fn(() => port), withBootloader: vi.fn() },
    uploader, getUploader: vi.fn(() => uploader), download: vi.fn(),
    ui: { setBusy: vi.fn(), setMarkers: vi.fn(), revealLine: vi.fn(), report: vi.fn(), output: {
      show: vi.fn(), clear: vi.fn(), append: vi.fn(), setSizes: vi.fn(), setCancel: vi.fn(),
    } },
  };
  return { services, build: createBuildActions(services), lease };
}
it.each(["en", "zh-TW"] as const)("requests %s library errors and prints the affected pin in the output pane", async language => {
  const { services, build } = setup();
  const message = (language === "en" ? "Libraries unavailable: " : "此環境未提供：") + "Old Library (1.0.0)";
  const fetch = vi.fn(async () => Response.json({
    status: "error", code: "LIBRARY_NOT_AVAILABLE", message, errors: [], log: "",
  }, { status: 400 }));
  vi.stubGlobal("fetch", fetch);
  setLocale(language);
  services.compile.mockImplementation(compile);
  try {
    await build.verify();
    expect(fetch).toHaveBeenCalledWith("/api/compile", expect.objectContaining({
      headers: expect.objectContaining({ "Accept-Language": language }),
    }));
    expect(services.ui.output.append).toHaveBeenCalledWith(message, "error");
  } finally { setLocale("zh-TW"); vi.unstubAllGlobals(); }
});

it.each(["en", "zh-TW"] as const)("shows the server's rate and BUSY retry delays in %s output", async (language) => {
  const { services, build } = setup();
  setLocale(language);
  vi.useFakeTimers();
  const failure = (code: string, seconds: number) => Response.json({
    status: "error", code, retryAfterSeconds: seconds, errors: [], log: "", message: "server message",
  }, { status: code === "BUSY" ? 503 : 429 });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(failure("RATE_LIMITED", 17))
    .mockImplementation(async () => failure("BUSY", 3)));
  services.compile.mockImplementation(compile);
  try {
    await build.verify();
    expect(services.ui.output.append).toHaveBeenCalledWith(language === "en" ? "Try again in 17 seconds." : "請等 17 秒再試。", "error");
    const busy = build.verify();
    await vi.advanceTimersByTimeAsync(6_001);
    await busy;
    expect(services.ui.output.append).toHaveBeenCalledWith(expect.stringContaining("3000"));
    expect(services.ui.output.append).toHaveBeenCalledWith(language === "en"
      ? "Compiler busy. Try again in 3 seconds." : "編譯繁忙。請等 3 秒再試。", "error");
  } finally { setLocale("zh-TW"); vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it.each(["verify", "upload"] as const)("sends the sketch profile on %s", async action => {
  const { services, build } = setup();
  services.store.updateFiles(editLibrary(services.store.get().files, "Blink.ino", findLibrary("DHT sensor library")!, true, true));
  await build[action]();
  const yaml = services.compile.mock.calls[0][0].files.find(file => file.path === "sketch.yaml")!;
  expect(parseSketchLibraries(yaml.content).map(lib => lib.name)).toEqual(["Adafruit Unified Sensor", "DHT sensor library"]);
});

it("chooses a port in the click, compiles with platform token and warnings, then releases the upload lease", async () => {
  const { services: s, build, lease } = setup();
  s.uploader.upload.mockImplementation(async (_lease, _board, _files, progress) => { progress(1, 1, "verify"); });
  const done = build.upload();
  expect(s.ensurePort).toHaveBeenCalledOnce();
  expect(s.compile).not.toHaveBeenCalled();
  await done;
  expect(s.compile).toHaveBeenCalledWith({ boardId: "uno-r3", boardOptions: {}, warnings: "more",
    sketch: "Blink", files: s.store.get().files }, expect.objectContaining({ getToken: s.getToken }));
  expect(s.ports.acquire).toHaveBeenCalledWith("upload");
  expect(s.uploader.upload).toHaveBeenCalledWith(lease, s.board(), [hex], expect.any(Function), expect.objectContaining({ ports: s.ports }));
  expect(lease.release).toHaveBeenCalledOnce();
  expect(s.ui.output.setSizes).toHaveBeenCalledWith(success.size);
  expect(s.ui.setBusy.mock.calls).toEqual([[true], [false]]);
});
it("reports unavailable compilation synchronously without asking for a port or starting an upload", async () => {
  const { services: s, build } = setup();
  s.canCompile.mockReturnValue(false);
  const done = build.upload();
  expect(s.ui.report).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("平台") }));
  expect(s.ensurePort).not.toHaveBeenCalled();
  await done;
  expect(s.compile).not.toHaveBeenCalled();
  expect(s.ports.acquire).not.toHaveBeenCalled();
});
it("reuses the successful artifact offline and verifies again after sketch or warning changes", async () => {
  const { services: s, build } = setup();
  await build.verify();
  s.canCompile.mockReturnValue(false);
  await build.verify();
  await build.upload();
  await build.export();
  expect(s.compile).toHaveBeenCalledOnce();
  expect(s.download).toHaveBeenCalledWith(hex.name, hex.data, "application/octet-stream");
  s.store.setContent("Blink.ino", "changed");
  s.ensurePort.mockClear();
  await build.upload();
  expect(s.ensurePort).not.toHaveBeenCalled();
  await build.export();
  expect(s.download).toHaveBeenCalledTimes(1);
  expect(s.ui.report).toHaveBeenCalledWith(expect.any(Error));
  s.canCompile.mockReturnValue(true);
  await build.export();
  s.warnings.mockReturnValue("all");
  await build.export();
  expect(s.compile).toHaveBeenCalledTimes(3);
  expect(s.download).toHaveBeenCalledTimes(3);
});
it("a port identified during the upload click invalidates the Uno build and compiles for Leonardo", async () => {
  const { services: s, build } = setup();
  await build.verify();
  const leonardo = getBoard("leonardo")!;
  s.ensurePort.mockImplementationOnce(async () => {
    s.board.mockReturnValue(leonardo);
    build.changed();
    return s.ports.current();
  });
  s.compile.mockResolvedValue({ ...success, chip: leonardo.chip, uploader: leonardo.uploader });
  await build.upload();
  expect(s.compile.mock.calls.map(([request]) => request.boardId)).toEqual(["uno-r3", "leonardo"]);
  expect(s.getUploader).toHaveBeenCalledExactlyOnceWith(leonardo);
  expect(s.uploader.upload).toHaveBeenCalledOnce();
  s.board.mockReturnValue(getBoard("uno-r3")!);
  s.canCompile.mockReturnValue(false);
  await build.upload();
  expect(s.uploader.upload).toHaveBeenCalledOnce();
});

it("refuses a compiler artifact for another chip or uploader before acquiring the physical port", async () => {
  const { services: s, build } = setup();
  s.board.mockReturnValue(getBoard("leonardo")!);
  await build.upload();
  expect(s.ports.acquire).not.toHaveBeenCalled();
  expect(s.ui.report).toHaveBeenCalledWith(expect.any(Error));
});

it("reports compiler diagnostics, markers and jumps, and stops the upload", async () => {
  const { services: s, build } = setup();
  const diag = { file: "Blink.ino", line: 3, column: 2, severity: "error", message: "'led' was not declared in this scope" } as const;
  s.compile.mockResolvedValue({ status: "error", code: "COMPILE_ERROR", errors: [diag], message: "", log: "" });
  await build.upload();
  expect(s.ports.acquire).not.toHaveBeenCalled();
  expect(s.ui.setMarkers).toHaveBeenCalledWith("Blink.ino", [diag]);
  const row = s.ui.output.append.mock.calls.find(([text]) => text.includes(diag.message))!;
  row[2]();
  expect(s.ui.revealLine).toHaveBeenCalledWith("Blink.ino", 3);
  expect(s.ui.output.append).toHaveBeenCalledWith(expect.stringContaining("名稱尚未宣告"), "error");
});
it("suppresses stale results after a change and ignores overlapping requests", async () => {
  const { services: s, build } = setup();
  let finish!: (value: CompileResponse) => void;
  s.compile.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const pending = build.verify();
  await build.upload();
  expect(s.ensurePort).not.toHaveBeenCalled();
  s.store.setContent("Blink.ino", "// newer");
  build.changed();
  expect(s.compile.mock.calls[0][1].signal?.aborted).toBe(true);
  finish(success);
  await pending;
  expect(s.ui.output.setSizes).not.toHaveBeenCalled();
  expect(s.ui.setBusy).toHaveBeenLastCalledWith(false);
});
it("finishes a job on the version it started from when the host refreshes the sketch", async () => {
  const { services: s, build } = setup();
  const files = s.store.get().files;
  let finish!: (value: CompileResponse) => void;
  s.compile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = build.upload();
  await vi.waitFor(() => expect(s.compile).toHaveBeenCalledOnce());
  for (const content of ["// newer", "// newest"]) {
    build.refresh();
    s.store.replace({ name: "Blink", files: [{ path: "Blink.ino", content }] }, "load");
  }
  s.ui.setMarkers.mockClear();
  finish(success);
  await pending;
  expect(s.compile.mock.calls[0][0].files).toEqual(files);
  expect(s.uploader.upload).toHaveBeenCalledOnce();
  expect(s.ui.setMarkers).not.toHaveBeenCalled();
  expect(s.ui.output.append.mock.calls.filter(([text]) => text.includes("按下當時的版本"))).toHaveLength(1);
  // The finished artifact belongs to the older text and must not be reused.
  await build.upload();
  expect(s.compile).toHaveBeenCalledTimes(2);
});
it("says why a job stopped when the view switches to another sketch", async () => {
  const { services: s, build } = setup();
  s.compile.mockImplementationOnce(() => new Promise(() => {}));
  const pending = build.verify();
  build.cancel("compile.stopped");
  await pending;
  expect(s.ui.output.append).toHaveBeenLastCalledWith(expect.stringContaining("畫面已切換"), "warning");
});
it("cancels verification and never uploads after a disconnect or lease mismatch", async () => {
  const { services: s, build, lease } = setup();
  let reply!: (result: CompileResponse) => void;
  s.compile.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  const pending = build.verify();
  expect(s.ui.output.setCancel).toHaveBeenCalledWith(expect.any(Function), "compile.cancel");
  s.ui.output.setCancel.mock.calls[0][0]();
  await pending;
  expect(s.ui.setBusy).toHaveBeenLastCalledWith(false);
  reply(success);
  expect(s.ui.output.setSizes).not.toHaveBeenCalled();
  s.ports.acquire.mockResolvedValueOnce({ ...lease, port: new EventTarget() as SerialPort });
  await build.upload();
  expect(s.uploader.upload).not.toHaveBeenCalled();
  expect(lease.release).toHaveBeenCalledOnce();
  s.ports.current.mockReturnValue(new EventTarget() as SerialPort);
  await build.upload();
  expect(s.ports.acquire).toHaveBeenCalledTimes(1);
});
it("cancels an upload through its signal and reports the upload outcome", async () => {
  const { services: s, build, lease } = setup();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  s.uploader.upload.mockImplementation(async (_lease, _board, _files, _progress, context) => {
    const signal = context!.signal!;
    await new Promise<void>(resolve => {
      signal.addEventListener("abort", () => resolve(), { once: true });
      entered();
    });
  });
  const done = build.upload();
  await started;
  expect(s.ui.output.setCancel.mock.lastCall).toEqual([expect.any(Function), "upload.cancel"]);
  s.ui.output.setCancel.mock.lastCall![0]();
  await done;
  expect(lease.release).toHaveBeenCalledOnce();
  expect(s.ui.output.append).toHaveBeenCalledWith("已取消上傳。");
  expect(s.ui.output.append).not.toHaveBeenCalledWith("上傳完成。");
  expect(s.ui.output.setCancel).toHaveBeenLastCalledWith(null);
});

it("offers the output cancel button during recovery and reports the original upload failure immediately", async () => {
  const { services: s, build, lease } = setup();
  let ready!: () => void;
  const waiting = new Promise<void>(resolve => { ready = resolve; });
  s.uploader.upload.mockImplementation(async (_target, _board, _files, _progress, context) => {
    expect(s.ui.output.setCancel.mock.lastCall).toEqual([expect.any(Function), "upload.cancel"]);
    context!.warn!("等待板子回到程式模式");
    await new Promise<void>(skip => { context!.setCancelWait!(skip); ready(); });
    expect(context!.signal!.aborted).toBe(false);
    throw new UploadError("VERIFY_FAILED");
  });
  const done = build.upload();
  await waiting;
  expect(s.ui.output.append).toHaveBeenCalledWith("等待板子回到程式模式", "warning");
  expect(s.ui.output.setCancel.mock.lastCall).toEqual([expect.any(Function), "upload.skipWait"]);
  s.ui.output.setCancel.mock.lastCall![0]();
  await done;
  expect(s.ui.report).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("讀回比對失敗") }));
  expect(lease.release).toHaveBeenCalledOnce();
  expect(s.ui.setBusy).toHaveBeenLastCalledWith(false);
  expect(s.ui.output.setCancel).toHaveBeenLastCalledWith(null);
});

it("releases on a failed transfer and retries without compiling again", async () => {
  const { services: s, build, lease } = setup();
  s.uploader.upload.mockRejectedValueOnce(new UploadError("CHIP_MISMATCH"));
  await build.upload();
  expect(s.ui.report).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("晶片簽章") }));
  expect(lease.release).toHaveBeenCalledOnce();
  await build.upload();
  expect(s.compile).toHaveBeenCalledOnce();
  expect(s.uploader.upload).toHaveBeenCalledTimes(2);
});
