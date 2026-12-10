import { COMPILE_ERROR_HTTP_STATUS } from "../../shared/compile-contract.js";
import { locale, t } from "../i18n/index.js";
import type {
  CompileArtifact, CompileDiagnostic, CompileErrorCode,
  CompileFailure, CompileRequest, CompileResponse,
} from "../../shared/compile-contract.js";

type TokenProvider = (options: { refresh: boolean; signal?: AbortSignal }) => Promise<string>;

interface CompileOptions {
  getToken: TokenProvider;
  signal?: AbortSignal;
  onBusy?: (retryInMs: number) => void;
  retry?: boolean;
}

const busyBackoffMs = [500, 1000];
const timeoutMessage = "編譯時間過長，請再試一次。";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSize(value: unknown): boolean {
  return Array.isArray(value) && value.length === 2 && value.every(isCount);
}

function isDiagnostic(value: unknown): value is CompileDiagnostic {
  return isRecord(value) && typeof value.file === "string" &&
    isCount(value.line) && isCount(value.column) && typeof value.message === "string" &&
    (value.severity === "error" || value.severity === "warning" || value.severity === "note");
}

function isArtifact(value: unknown): value is CompileArtifact {
  return isRecord(value) && typeof value.name === "string" &&
    (value.address === null || isCount(value.address)) &&
    (value.encoding === "utf8" || value.encoding === "base64") && typeof value.data === "string";
}

function isErrorCode(value: unknown): value is CompileErrorCode {
  return typeof value === "string" && Object.hasOwn(COMPILE_ERROR_HTTP_STATUS, value);
}

export function isCompileResponse(value: unknown, status: number): value is CompileResponse {
  if (!isRecord(value) || typeof value.log !== "string") return false;
  if (value.status === "success") {
    return status === 200 && typeof value.cached === "boolean" &&
      typeof value.uploader === "string" && typeof value.chip === "string" &&
      Array.isArray(value.files) && value.files.every(isArtifact) &&
      isRecord(value.size) && isSize(value.size.flash) && isSize(value.size.ram) &&
      Array.isArray(value.warnings) && value.warnings.every(isDiagnostic);
  }

  if (
    value.status !== "error" || !isErrorCode(value.code) ||
    COMPILE_ERROR_HTTP_STATUS[value.code] !== status || typeof value.message !== "string" ||
    !Array.isArray(value.errors) || !value.errors.every(isDiagnostic)
  ) return false;

  if (value.code === "RATE_LIMITED") return isCount(value.retryAfterSeconds);
  if (value.code === "BUSY") return value.retryAfterSeconds === undefined || isCount(value.retryAfterSeconds);
  return value.retryAfterSeconds === undefined &&
    (value.code !== "COMPILE_ERROR" || value.errors.length > 0);
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function readResponse(response: Response, signal?: AbortSignal): Promise<CompileResponse> {
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    signal?.throwIfAborted();
    if (response.status === 503) return { status: "error", code: "BUSY", message: "", errors: [], log: "" };
    if (response.status === 413 || response.status === 504) {
      const tooLarge = response.status === 413;
      return {
        status: "error",
        code: tooLarge ? "TOO_LARGE" : "TIMEOUT",
        message: tooLarge
          ? "編譯請求超過上限。草稿檔案（含檔名）最多 1 MB，請縮小後再試。"
          : timeoutMessage,
        errors: [],
        log: "",
      };
    }
    throw new Error("編譯服務回應格式不正確，請再試一次。");
  }
  signal?.throwIfAborted();
  if (!isCompileResponse(result, response.status)) {
    // A gateway can send its own JSON or HTML while the sandbox service is unavailable.
    if (response.status === 503) return { status: "error", code: "BUSY", message: "", errors: [], log: "" };
    throw new Error("編譯服務回應格式不正確，請再試一次。");
  }
  return result;
}

export async function compile(
  request: CompileRequest,
  { getToken, signal, onBusy, retry = true }: CompileOptions,
): Promise<CompileResponse> {
  signal?.throwIfAborted();
  let token = await getToken({ refresh: false, signal });
  let refreshed = false;
  let busyRetries = 0;
  const body = JSON.stringify(request);

  for (;;) {
    signal?.throwIfAborted();
    let response: Response;
    try {
      response = await fetch("/api/compile", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Accept-Language": locale() },
        body,
        cache: "no-store",
        redirect: "error",
        signal,
      });
    } catch {
      signal?.throwIfAborted();
      throw new Error("無法連上編譯服務，請檢查網路後再試一次。");
    }

    const result = await readResponse(response, signal);
    if (result.status === "error" && result.code === "BUSY") {
      const header = response.headers.get("retry-after");
      const seconds = result.retryAfterSeconds ?? (header && /^\d{1,8}$/.test(header) ? Number(header) : undefined);
      const delay = seconds === undefined ? busyBackoffMs[busyRetries] : seconds * 1000;
      if (retry && busyRetries < busyBackoffMs.length && delay <= 60_000) {
        busyRetries++;
        onBusy?.(delay);
        await wait(delay, signal);
        continue;
      }
      result.retryAfterSeconds = seconds ?? 2;
      result.message = compileFailureMessage(result);
    }
    if (retry && result.status === "error" && result.code === "TOKEN_EXPIRED" && !refreshed) {
      refreshed = true;
      token = await getToken({ refresh: true, signal });
      continue;
    }
    return result;
  }
}

export function compileFailureMessage(failure: CompileFailure): string {
  switch (failure.code) {
    case "RATE_LIMITED":
      return t("compile.rate", { seconds: failure.retryAfterSeconds });
    case "BUSY":
      return (locale() === "en" ? "Compiler busy. " : "編譯繁忙。") +
        t("compile.rate", { seconds: failure.retryAfterSeconds ?? 2 });
    case "TIMEOUT":
      return timeoutMessage;
    default:
      return failure.message;
  }
}
