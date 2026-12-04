// Inspect existing responses in memory. Return only a classification.
import { readFile } from "node:fs/promises";

const sensitive = /VERCEL_OIDC_TOKEN|UPSTASH_[A-Z_]+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|root:[^:\r\n]*:0:0:/i;

function hexImage(text) {
  const memory = Buffer.alloc(32256, 0xff);
  let base = 0;
  let end = 0;
  let eof = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (eof || !/^:(?:[0-9a-f]{2}){5,260}$/i.test(line)) throw new Error();
    const bytes = Buffer.from(line.slice(1), "hex");
    const length = bytes[0];
    const address = bytes.readUInt16BE(1);
    if (bytes.length !== 5 + length || bytes.reduce((a, b) => a + b, 0) % 256 !== 0) throw new Error();
    switch (bytes[3]) {
      case 0:
        if (base + address + length > memory.length) throw new Error();
        bytes.copy(memory, base + address, 4, 4 + length);
        end = Math.max(end, base + address + length);
        break;
      case 1:
        if (length || address) throw new Error();
        eof = true;
        break;
      case 4:
        if (length !== 2 || address) throw new Error();
        base = bytes.readUInt16BE(4) * 65536;
        break;
      default: throw new Error();
    }
  }
  if (!end || !eof) throw new Error();
  return memory.toString("latin1", 0, end);
}

export function inspectResponse(body) {
  if (sensitive.test(JSON.stringify(body))) return "SENSITIVE_MATCH";
  try {
    for (const file of body?.files ?? []) {
      if (typeof file.data !== "string" || typeof file.name !== "string") return "INVALID_RESPONSE";
      let text = file.data;
      if (file.encoding === "base64") text = atob(text);
      else if (file.encoding !== "utf8") return "INVALID_RESPONSE";
      if (sensitive.test(text)) return "SENSITIVE_MATCH";
      if (file.name.endsWith(".hex") && sensitive.test(hexImage(text))) return "SENSITIVE_MATCH";
    }
  } catch {
    return "INVALID_RESPONSE";
  }
  return null;
}

if (import.meta.main) {
  try {
    const raw = await readFile(process.argv[2], "utf8");
    const body = JSON.parse(raw.replace(/^\uFEFF/, ""));
    if (!body || !["error", "success"].includes(body.status)) throw new Error();
    const finding = inspectResponse(body);
    console.log(finding ?? "NO_MATCH");
    if (finding) process.exitCode = 1;
  } catch {
    console.error("INVALID_RESPONSE");
    process.exitCode = 1;
  }
}
