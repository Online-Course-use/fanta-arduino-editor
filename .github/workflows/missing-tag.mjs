import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const imagePattern = /^(\S+\/[^/:\s]+):([\w.-]+)$/;
const unsafeDiagnostic = /[\r\n\u2028\u2029]|denied|unauthorized|timeout|timed\s+out/i;
const blockingStatus = /\b(?:401|403|429|5\d\d)\b/;
// The VCR error object may be truncated after its code.
const registry404 = /^StatusCode:\s*404,\s*"?\{\s*"error"\s*:\s*\{\s*"code"\s*:\s*"([a-z_]{1,40})"\s*[,}]/;

function normalize(stderr) {
  // Quotes in the registry body are escaped by both skopeo and logrus.
  return stderr.replace(/\r?\n$/, "").replace(/\\(?:\\\\)?"/g, '"');
}

export function diagnosticSummary(stderr) {
  const text = normalize(stderr);
  const status = /\bStatusCode:\s*([0-9]{3})\b/.exec(text)?.[1] ?? "unknown";
  const code = /"code"\s*:\s*"([a-z_]{1,40})"/.exec(text)?.[1] ?? "unknown";
  return "HTTP status=" + status + " error code=" + code;
}

export function missingTag(stderr, image) {
  const line = normalize(stderr);
  const target = imagePattern.exec(image ?? "");
  if (!target || unsafeDiagnostic.test(line)) return false;
  for (const ref of line.matchAll(/docker:\/\/([^"\s]+)/g)) {
    if (ref[1] !== image) return false;
  }

  const parts = line.split(/\breading manifest\b/i);
  if (parts.length !== 2) return false;
  const manifest = /^ ([^\s:]+) in (\S+): (.+)$/.exec(parts[1].trimEnd());
  if (!manifest || manifest[1] !== target[2] || manifest[2] !== target[1]) return false;
  const detail = manifest[3];
  if (blockingStatus.test(parts[0].replaceAll("docker://" + image, "") + " " + detail)) return false;

  const legacy = /^(?:manifest unknown|name unknown)(?:: [^"\r\n]+)?[.]?"?$/i;
  if (legacy.test(detail.replace(/^StatusCode: 404[:,] "?/i, ""))) return true;
  return registry404.exec(detail)?.[1] === "not_found";
}

export function checkTagList(succeeded, output, stderr, image) {
  const target = imagePattern.exec(image ?? "");
  if (!target) return "unconfirmed";
  const [, repo, tag] = target;
  if (succeeded) {
    try {
      const list = JSON.parse(output);
      if (list?.Repository !== repo || !Array.isArray(list.Tags) ||
          !list.Tags.every(item => typeof item === "string" && /^[\w][\w.-]{0,127}$/.test(item))) {
        return "unconfirmed";
      }
      return list.Tags.includes(tag) ? "exists" : "absent";
    } catch {
      return "unconfirmed";
    }
  }

  const line = normalize(stderr);
  if (unsafeDiagnostic.test(line) || blockingStatus.test(line.replaceAll(repo, ""))) return "unconfirmed";
  for (const ref of line.matchAll(/docker:\/\/([^"\s]+)/g)) {
    if (ref[1] !== repo) return "unconfirmed";
  }
  const namedRepo = /\blisting tags in (\S+): /i.exec(line)?.[1];
  if (namedRepo && namedRepo !== repo) return "unconfirmed";
  const statuses = [...line.matchAll(/\bStatusCode:/gi)];
  if (statuses.length !== 1 || [...line.matchAll(/"code"\s*:/g)].length !== 1) return "unconfirmed";
  const code = registry404.exec(line.slice(statuses[0].index))?.[1];
  return code === "not_found" || code === "name_unknown" ? "absent" : "unconfirmed";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, ...args] = process.argv.slice(2);
  const read = path => readFileSync(path, "utf8");
  try {
    if (mode === "--summary") {
      console.error(diagnosticSummary(read(args[0])));
    } else if (mode === "--check-list") {
      const [outPath, errPath, status] = args;
      if (!/^(?:0|[1-9]\d{0,2})$/.test(status)) throw new Error();
      const stderr = read(errPath);
      const decision = checkTagList(status === "0", status === "0" ? read(outPath) : "", stderr, process.env.IMAGE);
      if (decision !== "absent") {
        console.error(decision === "exists" ? "Tag already exists" : diagnosticSummary(stderr));
        process.exitCode = 1;
      }
    } else {
      process.exitCode = missingTag(read(mode), process.env.IMAGE) ? 0 : 1;
    }
  } catch {
    console.error("HTTP status=unknown error code=unknown");
    process.exitCode = 1;
  }
}
