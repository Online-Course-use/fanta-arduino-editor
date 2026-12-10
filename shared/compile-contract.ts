export interface SketchFile {
  path: string;
  content: string;
}

export type CompileWarnings = "none" | "default" | "more" | "all";

export interface CompileRequest {
  boardId: string;
  boardOptions: Record<string, string>;
  warnings: CompileWarnings;
  sketch: string;
  files: SketchFile[];
}

export interface CompileArtifact {
  name: string;
  address: number | null;
  encoding: "utf8" | "base64";
  data: string;
}

export interface CompileDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "note";
  message: string;
}

export interface CompileSuccess {
  status: "success";
  cached: boolean;
  uploader: string;
  chip: string;
  files: CompileArtifact[];
  size: {
    flash: [used: number, capacity: number];
    ram: [used: number, capacity: number];
  };
  warnings: CompileDiagnostic[];
  log: string;
}

export const COMPILE_ERROR_HTTP_STATUS = {
  COMPILE_ERROR: 200,
  INVALID_SKETCH: 400,
  UNKNOWN_BOARD: 400,
  LIBRARY_NOT_FOUND: 400,
  LIBRARY_NOT_AVAILABLE: 400,
  TOKEN_EXPIRED: 401,
  INVALID_TOKEN: 401,
  FORBIDDEN_ORIGIN: 403,
  METHOD_NOT_ALLOWED: 405,
  TOO_LARGE: 413,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  BUSY: 503,
  TIMEOUT: 504,
} as const;

export type CompileErrorCode = keyof typeof COMPILE_ERROR_HTTP_STATUS;

interface CompileFailureDetails {
  status: "error";
  message: string;
  errors: CompileDiagnostic[];
  log: string;
}

export type CompileFailure = CompileFailureDetails & (
  | {
      code: "COMPILE_ERROR";
      errors: [CompileDiagnostic, ...CompileDiagnostic[]];
      retryAfterSeconds?: never;
    }
  | {
      code: "RATE_LIMITED";
      /** Send the same number of seconds in the HTTP Retry-After header. */
      retryAfterSeconds: number;
    }
  | {
      code: "BUSY";
      retryAfterSeconds?: number;
    }
  | {
      code: Exclude<CompileErrorCode, "COMPILE_ERROR" | "RATE_LIMITED" | "BUSY">;
      retryAfterSeconds?: never;
    }
);

export type CompileResponse = CompileSuccess | CompileFailure;
