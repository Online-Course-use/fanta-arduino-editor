import { createHash, randomUUID } from "node:crypto";
import type { CompileResponse, CompileSuccess, SketchFile } from "../shared/compile-contract.js";
import { CompileProblem } from "./problem.js";
import type { compileRedis } from "./redis.js";
import { compileArgs, sandboxPaths, type RunnerInput } from "./runner.js";

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function fingerprint(image: string, input: RunnerInput, options: Record<string, unknown>, files: SketchFile[]) {
  const args = compileArgs(input, sandboxPaths(input.sketch));
  const parts = [
    image, input.board.id, input.board.fqbn, input.board.uploader, input.sketch,
    Object.entries(options).sort(([a], [b]) => compare(a, b)), input.warnings, args,
    input.libraries.map(({ name, version }) => [name, version]).sort(([a], [b]) => compare(a, b)),
    files.map(({ path, content }) => [path, content]).sort(([a], [b]) => compare(a, b)),
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

const leaseMs = 12_000;
const resultSeconds = 30 * 24 * 60 * 60;
const recentErrorSeconds = 60;
const maxWaitMs = 100_000;

type SharedResult = CompileSuccess | Extract<CompileResponse, { code: "COMPILE_ERROR" }>;

export interface CompileCache {
  claim(key: string, owner: string): Promise<SharedResult | "owner" | "wait">;
  renew(key: string, owner: string): Promise<unknown>;
  finish(key: string, owner: string, result?: SharedResult): Promise<unknown>;
}

const claimScript = `
local result = redis.call('GET', KEYS[1])
if result then return result end
local recent = redis.call('GET', KEYS[2])
if recent then return recent end
if redis.call('EXISTS', KEYS[3]) == 1 then return 'wait' end
redis.call('SET', KEYS[3], ARGV[1], 'PX', ARGV[2])
return 'owner'
`;
const finishScript = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
if ARGV[2] ~= '' then redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) end
return redis.call('DEL', KEYS[2])
`;
const renewScript = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return 0
`;

export function redisCompileCache(redis: NonNullable<ReturnType<typeof compileRedis>>): CompileCache {
  // Keep the result, short-lived diagnostics and lease in one Redis cluster slot.
  const keys = (digest: string) => {
    const prefix = `arduino:compile:v1:{${digest}}`;
    return { result: prefix + ":result", recent: prefix + ":recent", lock: prefix + ":lock" };
  };
  return {
    claim(key, owner) {
      const { result, recent, lock } = keys(key);
      return redis().eval(claimScript, [result, recent, lock], [owner, leaseMs]);
    },
    renew: (key, owner) => redis().eval(renewScript, [keys(key).lock], [owner, leaseMs]),
    finish(key, owner, body) {
      const { result, recent, lock } = keys(key);
      const error = body?.status === "error";
      return redis().eval(finishScript, [error ? recent : result, lock],
        [owner, body ? JSON.stringify(body) : "", error ? recentErrorSeconds : resultSeconds]);
    },
  };
}

type CacheReply = { body: CompileResponse; cache: "hit" | "joined" | "miss" };

export async function cachedCompile(store: CompileCache | undefined, key: string,
  compile: () => Promise<CompileResponse>): Promise<CacheReply> {
  const owner = randomUUID();
  const start = Date.now();
  let joined = false;
  while (store) {
    const elapsed = Date.now() - start;
    if (elapsed >= maxWaitMs) throw new CompileProblem("BUSY");
    let claim;
    try {
      claim = await store.claim(key, owner);
    } catch {
      break; // Redis unavailable. Run once under the normal rate limiter.
    }
    if (claim === "wait") {
      joined = true;
      await new Promise(resolve => setTimeout(resolve, 350 + Math.random() * 400));
      continue;
    }
    if (claim !== "owner") {
      if (claim.status === "error") return { body: claim, cache: "joined" };
      return { body: { ...claim, cached: true }, cache: joined ? "joined" : "hit" };
    }

    const lease = store;
    const heartbeat = setInterval(() => { void lease.renew(key, owner).catch(() => {}); }, leaseMs / 3);
    let body: CompileResponse | undefined;
    try {
      body = await compile();
      return { body, cache: "miss" };
    } finally {
      clearInterval(heartbeat);
      // Only the current owner can publish or unlock, including after expiry or a timeout.
      const share = body?.status === "success" || body?.code === "COMPILE_ERROR" ? body : undefined;
      try { await lease.finish(key, owner, share); } catch { /* lease expires */ }
    }
  }
  return { body: await compile(), cache: "miss" };
}
