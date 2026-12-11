import type { CompileDiagnostic, CompileRequest } from "../../shared/compile-contract.js";
import { compile } from "../compile/client.js";
import type { SettingsStore } from "../settings/index.js";
import type { SketchStore } from "../sketch/types.js";

interface Services {
  store: SketchStore;
  settings: SettingsStore;
  boardId(): string;
  getToken: Parameters<typeof compile>[1]["getToken"];
  canCompile(): boolean;
  publish(diagnostics: CompileDiagnostic[]): void;
  run?: typeof compile;
}

export function createLiveDiagnostics({ store, settings, boardId, getToken, canCompile, publish, run = compile }: Services) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;
  let previousBody = "";
  let previousDiagnostics: CompileDiagnostic[] = [];
  let hasProblems = false;
  let backoffUntil = 0;
  let manualJobs = 0;
  let editedDuringManual = false;
  let disposed = false;
  let lastSettings = settings.get();
  const enabled = () => !disposed && !manualJobs && settings.get().liveDiagnostics && !store.readonly() && canCompile();

  function cancel() {
    clearTimeout(timer);
    if (request) previousBody = "";
    request?.abort();
    request = undefined;
  }
  function clearProblems() {
    if (hasProblems) publish([]);
    hasProblems = false;
  }

  async function check() {
    if (!enabled()) return;
    const { name, files } = store.get();
    const revision = store.revision();
    const body: CompileRequest = { sketch: name, files, boardId: boardId(), boardOptions: {}, warnings: settings.get().warnings };
    const serialized = JSON.stringify(body);
    if (serialized === previousBody) {
      if (!hasProblems && previousDiagnostics.length) { publish(previousDiagnostics); hasProblems = true; }
      return;
    }
    previousBody = serialized;
    previousDiagnostics = [];
    const job = new AbortController();
    request = job;
    try {
      const result = await run(body, { getToken, signal: job.signal, retry: false });
      if (job.signal.aborted || !enabled() || store.revision() !== revision || body.boardId !== boardId()) return;
      if (result.status === "success") previousDiagnostics = result.warnings;
      else if (result.code === "COMPILE_ERROR") previousDiagnostics = result.errors;
      else {
        if (result.retryAfterSeconds) backoffUntil = Date.now() + result.retryAfterSeconds * 1000;
        return;
      }
      if (hasProblems || previousDiagnostics.length) publish(previousDiagnostics);
      hasProblems = previousDiagnostics.length > 0;
    } catch { /* A background transport or token failure waits for a new edit. */ }
    finally { if (request === job) request = undefined; }
  }

  function changed() {
    cancel();
    if (manualJobs) editedDuringManual = true;
    if (enabled()) timer = setTimeout(() => { void check(); }, Math.max(3000, backoffUntil - Date.now()));
  }
  const unsubscribe = settings.subscribe(next => {
    const boardChanged = next.boardId !== lastSettings.boardId;
    const relevant = boardChanged || next.liveDiagnostics !== lastSettings.liveDiagnostics || next.warnings !== lastSettings.warnings;
    lastSettings = next;
    if (relevant) {
      previousBody = "";
      if (!next.liveDiagnostics || boardChanged) clearProblems();
      changed();
    }
  });
  return {
    changed,
    reset() { cancel(); clearProblems(); previousBody = ""; editedDuringManual = false; },
    async manual(action: () => Promise<void>) {
      manualJobs++;
      cancel();
      clearProblems();
      try { await action(); }
      finally {
        manualJobs--;
        if (!manualJobs && editedDuringManual) { editedDuringManual = false; changed(); }
      }
    },
    dispose() { disposed = true; unsubscribe(); cancel(); clearProblems(); },
  };
}
