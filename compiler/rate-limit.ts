import { createHash } from "node:crypto";
import { Redis } from "@upstash/redis";

const LIMIT = 10;
const WINDOW_MS = 60_000;
const MAX_LOCAL_SUBJECTS = 4096;
const REDIS_TIMEOUT_MS = 750;

const increment = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

type RedisCounter = (key: string) => Promise<[count: number, ttlMs: number]>;
export type CompileRateLimiter = (subject: string) => Promise<number | null>;

export function createCompileRateLimiter(redis?: RedisCounter, clock = Date.now): CompileRateLimiter {
  const local = new Map<string, { count: number; expiresAt: number }>();
  let warned = false;

  return async (subject) => {
    const key = "arduino:compile:rate:" + createHash("sha256").update(subject).digest("hex");

    if (redis) {
      try {
        const [count, ttl] = await redis(key);
        if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(ttl) || ttl < 0 || ttl > WINDOW_MS) {
          throw new Error("Invalid Redis counter");
        }
        warned = false;
        return count > LIMIT ? Math.max(1, Math.ceil(ttl / 1000)) : null;
      } catch {
        if (!warned) {
          console.warn("編譯限流無法使用 Redis，暫以實體記憶體限流。");
          warned = true;
        }
      }
    }

    const now = clock();
    const entry = local.get(key);
    if (entry && entry.expiresAt > now) {
      entry.count += 1;
      return entry.count > LIMIT ? Math.ceil((entry.expiresAt - now) / 1000) : null;
    }

    if (!entry && local.size >= MAX_LOCAL_SUBJECTS) {
      for (const [subjectKey, window] of local) {
        if (window.expiresAt <= now) local.delete(subjectKey);
      }
      if (local.size >= MAX_LOCAL_SUBJECTS) return WINDOW_MS / 1000;
    }

    local.set(key, { count: 1, expiresAt: now + WINDOW_MS });
    return null;
  };
}

export function configuredRateLimiter(env: NodeJS.ProcessEnv): CompileRateLimiter {
  const hasUpstash = env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN;
  const url = hasUpstash ? env.UPSTASH_REDIS_REST_URL : env.KV_REST_API_URL;
  const token = hasUpstash ? env.UPSTASH_REDIS_REST_TOKEN : env.KV_REST_API_TOKEN;
  if (!url || !token) {
    if (env.VERCEL) console.warn("編譯限流未設定 Redis，暫以實體記憶體限流。");
    return createCompileRateLimiter();
  }

  let redis: Redis | undefined;
  return createCompileRateLimiter(async (key) => {
    redis ??= new Redis({ url, token, retry: false, signal: () => AbortSignal.timeout(REDIS_TIMEOUT_MS) });
    return redis.eval<[number], [number, number]>(increment, [key], [WINDOW_MS]);
  });
}
