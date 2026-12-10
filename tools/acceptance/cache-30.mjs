import { cli, createClient, sketch } from "./common.mjs";

// ACCEPTANCE_COMPILE_URL, HARNESS_TOKEN_PRIVATE_KEY, optional ACCEPTANCE_COUNT (default 30).
// node tools/acceptance/cache-30.mjs --i-understand-cost
export async function concurrentCache(options = {}) {
  const env = options.env ?? process.env;
  const count = Number(env.ACCEPTANCE_COUNT ?? 30);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error("測試人數必須是正整數。");
  const client = await createClient(options);
  const tokens = await Promise.all(Array.from({ length: count }, () => client.token()));
  const body = sketch(0); // New per invocation, identical across all students in this run.
  const replies = await Promise.all(tokens.map(token => client.send(body, token)));
  const counts = { miss: 0, joined: 0, hit: 0, failed: 0 };
  for (const { code, cache } of replies) {
    if (code === "OK" && cache === "miss") counts.miss++;
    else if (code === "CACHE_HIT" && (cache === "hit" || cache === "joined")) counts[cache]++;
    else counts.failed++;
  }
  const pass = counts.miss === 1 && counts.failed === 0;
  return { suite: "concurrent-cache", verdict: pass ? "PASS" : "FAIL", count, counts };
}

if (import.meta.main) await cli(concurrentCache);
