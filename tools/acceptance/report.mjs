import { readFile } from "node:fs/promises";
import { apiCodes } from "./common.mjs";
import { checks } from "./attacks.mjs";

const suites = {
  timing: { title: "編譯速度", count: 21 },
  concurrent: { title: "30 人同時編譯", count: 30 },
  attacks: { title: "API 防護與限流", count: checks.length + 11 },
};
const codes = new Set([...apiCodes, "OK", "CACHE_HIT", "REQUEST_FAILED", "INVALID_RESPONSE", "SENSITIVE_MATCH"]);
const ms = value => Number.isFinite(value) && value >= 0;
const seconds = value => (value / 1000).toFixed(3);

export function report(results) {
  const lines = ["# Arduino 教室 M0 驗收報告", ""];
  for (const [id, { title, count }] of Object.entries(suites)) {
    const matches = results.filter(result => result?.suite === id);
    lines.push("## " + title, "");
    if (!matches.length) { lines.push("未提供結果。", ""); continue; }
    const [{ rows, verdict, metrics }] = matches;
    const legacyAttacks = id === "attacks" && [24, 27].includes(rows?.length);
    if (matches.length !== 1 || !Array.isArray(rows) || (rows.length !== count && !legacyAttacks) ||
        !rows.every((r, i) => r?.index === i + 1 && ms(r.ms) && Number.isInteger(r.status) &&
          r.status >= 0 && r.status <= 599 && codes.has(r.code) && typeof r.pass === "boolean") ||
        !["PASS", "FAIL", "PARTIAL"].includes(verdict)) throw new Error("驗收結果格式錯誤。");
    if (id === "timing" && !["first", "p50", "p95", "max"].every(k => ms(metrics?.[k]))) {
      throw new Error("缺少時間統計。");
    }
    const failed = rows.some(r => !r.pass) || verdict === "FAIL";
    lines.push("結果為 " + (failed ? "FAIL" : legacyAttacks ? "PARTIAL" : verdict) + "。", "");
    if (id === "timing") lines.push(
      `首次 ${seconds(metrics.first)} 秒。後續 20 次 p50 ${seconds(metrics.p50)} 秒、p95 ${seconds(metrics.p95)} 秒、最大值 ${seconds(metrics.max)} 秒。`, "");
    lines.push("| 項目 | 秒數 | HTTP | 結果碼 | 判定 |", "|---|---:|---:|---|---|");
    const apiChecks = rows.length - 11;
    const concurrentQuota = matches[0].quotaMode === "concurrent" && !legacyAttacks;
    for (const r of rows) {
      const quotaIndex = r.index - apiChecks;
      const quotaLabel = concurrentQuota ? "限流批次結果 " + quotaIndex : "限流第 " + quotaIndex + " 次";
      const label = id !== "attacks" ? r.index : r.index <= apiChecks ? checks[r.index - 1] : quotaLabel;
      lines.push(`| ${label} | ${seconds(r.ms)} | ${r.status} | ${r.code} | ${r.pass ? "PASS" : "FAIL"} |`);
    }
    lines.push("");
  }
  lines.push("僅憑 API 案例，檔案與外連隔離尚待獨立驗證。請併讀同一部署的 probes 結果。");
  return lines.join("\n");
}

if (import.meta.main) {
  try {
    const paths = process.argv.slice(2);
    if (!paths.length) throw new Error();
    const results = await Promise.all(paths.map(async p => JSON.parse((await readFile(p, "utf8")).replace(/^\uFEFF/, ""))));
    console.log(report(results));
  } catch {
    console.error("請提供有效的 UTF-8 驗收結果 JSON 檔。");
    process.exitCode = 1;
  }
}
