import type { BoardConfig } from "../../boards/index.js";
import type { CompileResponse, CompileSuccess, CompileWarnings } from "../../shared/compile-contract.js";
import type { compile } from "../compile/client.js";
import { explain } from "../diagnostics/index.js";
import { isMessageKey, locale, t } from "../i18n/index.js";
import type { PortManager } from "../serial/port-manager.js";
import type { SerialPort } from "../serial/types.js";
import type { SketchStore } from "../sketch/types.js";
import type { downloadBlob } from "../sketch/download.js";
import type { UploadContext, Uploader } from "../upload/index.js";
import { uploadMessages } from "../upload/messages.js";
import { promptBootloader } from "../workbench/picker.js";
import type { createWorkbench } from "../workbench/index.js";

type Bench = ReturnType<typeof createWorkbench>;
interface BuildServices {
  store: SketchStore;
  board(): BoardConfig;
  warnings(): CompileWarnings;
  canCompile(): boolean;
  compile: typeof compile;
  getToken: Parameters<typeof compile>[1]["getToken"];
  ui: Pick<Bench, "setBusy" | "setMarkers" | "revealLine" | "report"> & {
    output: Pick<Bench["output"], "show" | "clear" | "append" | "setSizes" | "setCancel">;
  };
  ensurePort(signal: AbortSignal): Promise<SerialPort | null>;
  ports: Pick<PortManager, "acquire" | "current" | "withBootloader">;
  getUploader(board: BoardConfig): Uploader;
  download: typeof downloadBlob;
}

// The host may still be waiting for a token reply after the user cancels.
function untilCancelled<T>(result: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    result.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function createBuildActions(services: BuildServices) {
  const { ui, store, ports } = services;
  const { output } = ui;
  let active: AbortController | undefined;
  let cache: { revision: number; warnings: CompileWarnings; boardId: string; result: CompileSuccess } | undefined;
  let choosingPort = false;
  let writing = false;
  let refreshed = false;

  function diagnostics(result: CompileResponse) {
    const entries = result.status === "success" ? result.warnings : result.errors;
    const files = store.get().files;
    // After a refresh the line numbers may no longer match the visible text.
    if (!refreshed) for (const file of files) ui.setMarkers(file.path, entries.filter(d => d.file === file.path));
    for (const diag of entries) {
      const jump = files.some(f => f.path === diag.file) ? () => ui.revealLine(diag.file, diag.line) : undefined;
      const kind = diag.severity === "note" ? "info" : diag.severity;
      output.append(`${diag.file}:${diag.line}:${diag.column} · ${diag.message}`, kind, jump);
      const help = explain(diag, locale());
      if (help) output.append(help.title + " — " + help.hint, kind);
    }
    if (!entries.length && result.log) output.append(result.log);
  }
  async function run(action: "verify" | "upload" | "export") {
    if (active) return;
    const job = new AbortController();
    const cancelJob = () => job.abort();
    active = job;
    refreshed = false;
    const revision = store.revision();
    const warnings = services.warnings();
    const sketch = store.get();
    let board = services.board();
    function reusable() {
      return action !== "verify" && cache?.revision === revision && cache.warnings === warnings && cache.boardId === board.id
        ? cache.result : undefined;
    }
    function check() {
      job.signal.throwIfAborted();
      if ((!refreshed && store.revision() !== revision) || services.warnings() !== warnings || services.board().id !== board.id) {
        throw new Error(t("compile.changed"));
      }
    }
    ui.setBusy(true);
    output.show("output");
    output.clear();
    try {
      if (!reusable() && !services.canCompile()) throw new Error(t("compile.platform"));
      // ensurePort invokes Web Serial's picker in this click, before compilation or token requests.
      choosingPort = action === "upload";
      const port = choosingPort ? await services.ensurePort(job.signal) : null;
      choosingPort = false;
      board = services.board(); // Identification in the picker can change the selected board.
      check();
      if (action === "upload" && !port) return;
      let result = reusable();
      if (!result) {
        if (!services.canCompile()) throw new Error(t("compile.platform"));
        for (const file of sketch.files) ui.setMarkers(file.path, []);
        output.append(t("compile.running", { name: sketch.name }));
        output.setCancel(cancelJob, action === "upload" ? "upload.cancel" : "compile.cancel");
        const response = await untilCancelled(services.compile({
          sketch: sketch.name, files: sketch.files, boardId: board.id, boardOptions: {}, warnings,
        }, { getToken: services.getToken, signal: job.signal,
          onBusy(ms) { if (!job.signal.aborted) output.append(t("compile.retry", { ms })); } }), job.signal);
        check();
        output.setCancel(null);
        diagnostics(response);
        if (response.status === "error") {
          if (response.code === "COMPILE_ERROR") cache = undefined;
          output.append(response.code === "RATE_LIMITED" ? t("compile.rate", { seconds: response.retryAfterSeconds }) :
            response.message || t("compile.failed"), "error");
          return;
        }
        if (response.uploader !== board.uploader || response.chip !== board.chip) {
          cache = undefined;
          throw new Error(uploadMessages.artifactMismatch);
        }
        result = response;
        cache = { revision, warnings, boardId: board.id, result };
        output.append(t("compile.passed"));
      }
      output.setSizes(result.size);
      if (action === "verify") return;
      const candidates = result.files.filter(f => f.name === sketch.name + ".ino.hex");
      if (candidates.length !== 1) throw new Error(t("upload.INVALID_ARTIFACT"));
      const [hex] = candidates;
      if (action === "export") {
        const data = hex.encoding === "utf8" ? hex.data : Uint8Array.from(atob(hex.data), c => c.charCodeAt(0));
        services.download(hex.name, data, "application/octet-stream");
        return;
      }
      if (!port || ports.current() !== port) throw new Error(t("serial.changed"));
      output.setCancel(cancelJob, "upload.cancel");
      const lease = await ports.acquire("upload");
      try {
        check();
        if (lease.port !== port || ports.current() !== port) throw new Error(t("serial.changed"));
        output.append(t("upload.start"));
        writing = true;
        let last = "";
        const uploadContext: UploadContext = { ports, promptBootloader, signal: job.signal,
          setCancelWait: skip => output.setCancel(skip, "upload.skipWait"),
          warn(message) { if (!job.signal.aborted) output.append(message, "warning"); } };
        await services.getUploader(board).upload(lease, board, [hex], (done, total, phase) => {
          const progress = t(`upload.${phase}`, { percent: Math.round(100 * done / total) });
          if (progress !== last && !job.signal.aborted) output.append(progress);
          last = progress;
        }, uploadContext);
        job.signal.throwIfAborted();
        output.append(t("upload.done"));
      } finally {
        output.setCancel(null);
        await lease.release();
      }
    } catch (error) {
      if (job.signal.aborted) {
        if (job.signal.reason?.name === "AbortError") output.append(t(action === "upload" ? "upload.cancelled" : "compile.cancelled"));
        else if (job.signal.reason instanceof Error) output.append(job.signal.reason.message, "warning");
      } else {
        const key = error instanceof Error && "code" in error ? "upload." + error.code : null;
        ui.report(isMessageKey(key) ? new Error(t(key)) : error);
      }
    } finally {
      choosingPort = false;
      writing = false;
      active = undefined;
      output.setCancel(null);
      ui.setBusy(false);
    }
  }
  return {
    verify: () => run("verify"), upload: () => run("upload"), export: () => run("export"),
    cancel(reason: "compile.stopped") { active?.abort(new Error(t(reason))); },
    /** The host replaced the sketch with a newer copy; the running job finishes with the one it started from. */
    refresh() {
      cache = undefined;
      if (!active || refreshed) return;
      refreshed = true;
      output.append(t("compile.refreshed"), "info");
    },
    changed() {
      cache = undefined;
      if (active && !writing && !choosingPort) active.abort(new Error(t("compile.changed")));
    },
  };
}
