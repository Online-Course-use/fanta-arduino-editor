import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function missingTag(stderr) {
  const line = stderr.trim();
  if (/[\r\n]|\b(?:denied|unauthorized|timeout|timed out)\b/i.test(line)) return false;
  return /(?:^|: )(?:manifest unknown|name unknown)(?:: [^"\r\n]+)?[.]?"?$/i.test(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = missingTag(readFileSync(process.argv[2], "utf8")) ? 0 : 1;
}
