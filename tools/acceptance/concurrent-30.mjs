import { cli, createClient, row, sketch } from "./common.mjs";

export async function concurrent(options) {
  const client = await createClient(options);
  const requests = await Promise.all(Array.from({ length: 30 }, async (_, index) => ({
    body: sketch(index), token: await client.token(),
  })));
  const rows = await Promise.all(requests.map(async ({ body, token }, index) =>
    row(index + 1, await client.send(body, token))));
  return { suite: "concurrent", verdict: rows.every(r => r.pass) ? "PASS" : "FAIL", rows };
}

if (import.meta.main) await cli(concurrent);
