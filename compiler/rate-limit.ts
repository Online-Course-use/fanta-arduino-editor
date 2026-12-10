import { createHash, randomUUID } from "node:crypto";
import { compileRedis } from "./redis.js";

const LIMIT = 10;
const WINDOW_MS = 60_000;
const MAX_LOCAL_SUBJECTS = 4096;
// One member per admitted compile. A late BUSY refund cannot touch a newer window.
const reserve = `
local count = redis.call('SCARD', KEYS[1])
if count >= tonumber(ARGV[3]) then return {count + 1, redis.call('PTTL', KEYS[1])} end
redis.call('SADD', KEYS[1], ARGV[2])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count + 1, ttl}
`;

type Refund = () => Promise<void>;
type RedisCounter = (key: string) => Promise<[count: number, ttlMs: number, refund?: Refund]>;
export type CompileRateLimiter = (subject: string, onReserved?: (refund: Refund) => void) => Promise<number | null>;

export function createCompileRateLimiter(redis?: RedisCounter, clock = Date.now): CompileRateLimiter {
  const local = new Map<string, { count: number; expiresAt: number }>();
  let warned = false;

  return async (subject, onReserved) => {
    const key = "arduino:compile:rate:v2:" + createHash("sha256").update(subject).digest("hex");

    if (redis) {
      try {
        const [count, ttl, refund] = await redis(key);
        if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(ttl) || ttl < 0 || ttl > WINDOW_MS) {
          throw new Error("Invalid Redis counter");
        }
        warned = false;
        if (count <= LIMIT && refund) onReserved?.(refund);
        return count > LIMIT ? Math.max(1, Math.ceil(ttl / 1000)) : null;
      } catch {
        if (!warned) {
          console.warn("編譯限流無法使用 Redis，暫以實體記憶體限流。");
          warned = true;
        }
      }
    }

    const now = clock();
    let entry = local.get(key);
    if (entry && entry.expiresAt > now) {
      if (entry.count >= LIMIT) return Math.ceil((entry.expiresAt - now) / 1000);
    } else {
      if (!entry && local.size >= MAX_LOCAL_SUBJECTS) {
        for (const [subjectKey, window] of local) {
          if (window.expiresAt <= now) local.delete(subjectKey);
        }
        if (local.size >= MAX_LOCAL_SUBJECTS) return WINDOW_MS / 1000;
      }
      entry = { count: 0, expiresAt: now + WINDOW_MS };
      local.set(key, entry);
    }
    entry.count++;
    const window = entry;
    let refunded = false;
    onReserved?.(async () => {
      if (!refunded) window.count--;
      refunded = true;
    });
    return null;
  };
}

export function configuredRateLimiter(env: NodeJS.ProcessEnv, redis = compileRedis(env)): CompileRateLimiter {
  if (!redis) {
    if (env.VERCEL) console.warn("編譯限流未設定 Redis，暫以實體記憶體限流。");
    return createCompileRateLimiter();
  }

  return createCompileRateLimiter(async (key) => {
    const member = randomUUID();
    const client = redis();
    const [count, ttl] = await client.eval<[number, string, number], [number, number]>(
      reserve, [key], [WINDOW_MS, member, LIMIT]);
    return [count, ttl, async () => { await client.srem(key, member); }];
  });
}
