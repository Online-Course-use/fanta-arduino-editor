import { Redis } from "@upstash/redis";

// Construct lazily so bad configuration follows the same fallback as an outage.
export function compileRedis(env: NodeJS.ProcessEnv) {
  const upstash = env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN;
  const url = upstash ? env.UPSTASH_REDIS_REST_URL : env.KV_REST_API_URL;
  const token = upstash ? env.UPSTASH_REDIS_REST_TOKEN : env.KV_REST_API_TOKEN;
  if (!url || !token) return undefined;
  let redis: Redis | undefined;
  return () => redis ??= new Redis({ url, token, retry: false, signal: () => AbortSignal.timeout(750) });
}
