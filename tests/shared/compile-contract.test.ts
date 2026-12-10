import { expect, expectTypeOf, it } from "vitest";
import { COMPILE_ERROR_HTTP_STATUS, type CompileDiagnostic, type CompileFailure } from "../../shared/compile-contract.js";

it("maps every compile error code to its HTTP status", () => {
  expect(COMPILE_ERROR_HTTP_STATUS).toEqual({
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
  });
});

it("requires a rate limit delay and allows an optional busy delay", () => {
  type RateLimitFailure = Extract<CompileFailure, { code: "RATE_LIMITED" }>;
  type BusyFailure = Extract<CompileFailure, { code: "BUSY" }>;
  type OtherFailure = Exclude<CompileFailure, RateLimitFailure | BusyFailure>;

  expectTypeOf<CompileFailure["message"]>().toEqualTypeOf<string>();
  expectTypeOf<RateLimitFailure["retryAfterSeconds"]>().toEqualTypeOf<number>();
  expectTypeOf<BusyFailure["retryAfterSeconds"]>().toEqualTypeOf<number | undefined>();
  expectTypeOf<OtherFailure["retryAfterSeconds"]>().toEqualTypeOf<undefined>();
});

it("requires a diagnostic for compile errors and permits empty diagnostics for other errors", () => {
  type CompileError = Extract<CompileFailure, { code: "COMPILE_ERROR" }>;
  type OtherFailure = Exclude<CompileFailure, CompileError>;

  expectTypeOf<CompileError["errors"]>().toMatchTypeOf<[CompileDiagnostic, ...CompileDiagnostic[]]>();
  expectTypeOf<[]>().toMatchTypeOf<OtherFailure["errors"]>();
});
