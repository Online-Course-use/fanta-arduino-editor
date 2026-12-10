import type { BoardConfig } from "../boards/index.js";
import type { CompileWarnings, SketchFile } from "../shared/compile-contract.js";
import type { CompileTiming } from "./timing.js";

export interface LibraryVersion {
  name: string;
  version: string;
}

export interface RunnerInput {
  sketch: string;
  files: readonly SketchFile[];
  board: BoardConfig;
  warnings: CompileWarnings;
  libraries: readonly LibraryVersion[];
}

export interface RunnerPaths {
  sketch: string;
  cache: string;
  output: string;
  libraries: readonly string[];
}

export interface RunnerCommandOutput {
  exitCode: number;
  stdout: string;
  outputLimited?: true;
}

export function sandboxPaths(sketch: string): RunnerPaths {
  return {
    sketch: "/work/src/" + sketch, cache: "/work/cache", output: "/work/out",
    libraries: ["/work/sketchbook/libraries"],
  };
}

export interface RunnerOutput extends RunnerCommandOutput {
  hex?: string;
  paths: RunnerPaths;
}

export type DeferCleanup = (work: Promise<void>) => void;
export type CompileRunner = (input: RunnerInput, timing?: CompileTiming, deferCleanup?: DeferCleanup) => Promise<RunnerOutput>;

export const COMPILE_TIMEOUT_MS = 60_000;
export const MAX_CLI_OUTPUT_BYTES = 4 * 1024 * 1024;
export const MAX_HEX_BYTES = 512 * 1024;

export function compileArgs(input: RunnerInput, paths: RunnerPaths): string[] {
  return [
    "compile", "--fqbn", input.board.fqbn, "--json", "--warnings", input.warnings,
    "--output-dir", paths.output, paths.sketch,
  ];
}
