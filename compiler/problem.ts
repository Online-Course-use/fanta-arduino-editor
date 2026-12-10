import type { CompileErrorCode } from "../shared/compile-contract.js";

type ProblemCode = Exclude<CompileErrorCode, "COMPILE_ERROR" | "RATE_LIMITED">;

const messages: Record<ProblemCode, string> = {
  INVALID_SKETCH: "草稿格式無效。",
  UNKNOWN_BOARD: "找不到指定的開發板。",
  LIBRARY_NOT_FOUND: "找不到指定版本的函式庫。",
  LIBRARY_NOT_AVAILABLE: "此環境未提供指定的函式庫版本。",
  TOKEN_EXPIRED: "編譯權杖已過期。",
  INVALID_TOKEN: "編譯權杖無效。",
  FORBIDDEN_ORIGIN: "此來源無法使用編譯服務。",
  METHOD_NOT_ALLOWED: "編譯服務只接受 POST。",
  TOO_LARGE: "草稿或請求超過大小上限。",
  INTERNAL_ERROR: "編譯服務暫時無法使用，請稍後再試。",
  BUSY: "編譯繁忙，請稍後再試。",
  TIMEOUT: "編譯時間過長，請再試一次。",
};

export class CompileProblem extends Error {
  constructor(readonly code: ProblemCode, message = messages[code]) {
    super(message);
  }
}
