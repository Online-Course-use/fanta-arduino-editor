import { readFile } from "node:fs/promises";
import { cli, createClient, sketch } from "./common.mjs";

export async function cachePreflight(options) {
  const client = await createClient(options);
  const source = await readFile(new URL("../../compiler/image/Blink/Blink.ino", import.meta.url), "utf8");
  const blink = sketch(0, source);
  const token = await client.token();
  const first = await client.send(blink, token);
  const second = await client.send(blink, token);
  const pass = first.code === "OK" && first.cache === "miss" &&
    second.code === "CACHE_HIT" && second.cache === "hit";
  return { suite: "cache-preflight", verdict: pass ? "PASS" : "FAIL",
    first: { code: first.code, cache: first.cache }, second: { code: second.code, cache: second.cache } };
}

if (import.meta.main) await cli(cachePreflight);
