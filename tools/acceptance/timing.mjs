import { cli, createClient, row, sketch } from "./common.mjs";

export async function timing(options) {
  const client = await createClient(options);
  const rows = [];
  for (let index = 1; index <= 21; index++) {
    rows.push(row(index, await client.send(sketch(index), await client.token())));
  }
  const warm = rows.slice(1).map(r => r.ms).sort((a, b) => a - b);
  const metrics = { first: rows[0].ms, p50: warm[9], p95: warm[18], max: warm[19] };
  const pass = rows.every(r => r.pass) && metrics.first <= 15_000 && metrics.p95 <= 8000;
  return { suite: "timing", verdict: pass ? "PASS" : "FAIL", metrics, rows };
}

if (import.meta.main) await cli(timing);
