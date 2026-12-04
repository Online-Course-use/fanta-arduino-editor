# Arduino 教室 M0 驗收

從專案根目錄使用 Node.js 24 執行。自動測試只使用記憶體內的假伺服器。

```powershell
npx vitest run tests/acceptance
npm run typecheck
```

## 編譯端點與簽章

實測前先確認目標部署與本次費用已獲授權。在目前程序的環境中設定下列變數。

| 變數 | 用途 |
|---|---|
| `ACCEPTANCE_COMPILE_URL` | 完整的 HTTPS 編譯端點，路徑為 `/api/compile`。本機回送位址也支援 HTTP。 |
| `HARNESS_TOKEN_PRIVATE_KEY` | 與該測試部署公鑰配對的 ES256 PKCS#8 測試私鑰，由環境提供。 |
| `ACCEPTANCE_SUB` | 選填，單獨測試簽章時指定的 sub。 |

三個會送出編譯請求的腳本都需要明確的 `--i-understand-cost`。缺少旗標或目標網址會在送出前結束。工具直接在記憶體使用權杖。以下指令可單獨確認簽章設定，只輸出簽發狀態。

```powershell
node tools/acceptance/sign-token.mjs --i-understand-cost
```

## 速度與並發

部署完成後或端點已閒置至少 30 分鐘，先執行 timing。請記下部署時間或閒置起訖，以及部署使用的 runner。腳本無法從編譯回應判定先前是否閒置或 Sandbox 的實體身分。

```powershell
node tools/acceptance/timing.mjs --i-understand-cost | Set-Content -Encoding utf8 timing.json
node tools/acceptance/concurrent-30.mjs --i-understand-cost | Set-Content -Encoding utf8 concurrent.json
```

計時涵蓋送出請求到讀完回應本體，單位為毫秒。首次須 ≤15 秒，其後 20 次連續編譯的 p95 須 ≤8 秒。p50、p95 取排序後第 10、19 筆，最大值取第 20 筆。每次使用不同草稿內容及 sub。快取命中、請求失敗與編譯錯誤都會使速度驗收失敗。

並發腳本先備妥 30 個使用不同 sub 的權杖，再同時送出 30 份不同的草稿。報告依送出序號列出每份耗時、HTTP 狀態與結果碼，30 份都成功才通過。

## API 防護與資料檢查

```powershell
node tools/acceptance/attacks.mjs --i-understand-cost | Set-Content -Encoding utf8 attacks.json
```

共 24 個請求。前 13 個驗證權杖、來源、請求大小、JSON、板子、檔名與含本機 profile 的草稿。最後 11 個使用同一個新 sub 依序送出。前十個應成功，第十一個應回 HTTP 429，且 `retryAfterSeconds` 必須為正整數並與 `Retry-After` 相等。若前十次耗時跨過限流視窗，請用逐筆耗時解讀該次結果。

工具檢查回應欄位，也會解碼 base64 及 Intel HEX 資料記錄，依記憶體位址比對常見的帳號檔、OIDC、JWT 與 Upstash 標記。可在本機對已取得的編譯回應 JSON 做相同檢查，只輸出分類。

```powershell
node tools/acceptance/inspect.mjs response.json
```

`NO_MATCH` 表示在該回應中沒有命中已知樣式。系統檔、環境、執行期憑證、metadata 的存取隔離與外連 canary 都尚待獨立驗證。API 案例全數符合時，此組仍標示 `PARTIAL`；任一案例不符則標示 `FAIL`。

## 編譯回應與草稿設定對照

`probes.mjs` 需要 `--i-understand-cost`、測試私鑰及明確設定的 `ACCEPTANCE_ORIGIN`。此變數只填部署的來源，例如 `https://compile.example.invalid`。腳本會向該來源的 `/api/compile` 送出兩次請求，遇到重新導向即停止該次請求。

```powershell
node tools/acceptance/probes.mjs --i-understand-cost
```

兩份草稿的程式碼相同，第二份另附指定其他板子的本機 profile。腳本檢查回應文字及解碼後的 Intel HEX，並比較韌體、晶片、上傳器與記憶體用量。兩次有效且未命中編譯快取、比對結果相同時，`profile` 為 `PASS`。命中已知機密樣式、兩份產物不同，或只有附 profile 的草稿發生編譯或格式錯誤時，整組為 `FAIL`。輸出只含判定與樣式或結果代號。回應無法解析、HEX 無效、命中快取或請求失敗時，該項為 `INCONCLUSIVE`。

這兩份草稿只使用提交的程式碼和本機 profile。主機檔案、執行期憑證與外連隔離的判定維持 `INCONCLUSIVE`。若另有授權測試的 canary 紀錄，請由管理者核對該次測試時段與請求識別後另行記錄。這份結果可獨立附在驗收報告。

## 產出報告

```powershell
node tools/acceptance/report.mjs timing.json concurrent.json attacks.json
```

指令將繁中 Markdown 寫到標準輸出，可貼入平台的驗證報告。也可只傳入已執行的結果檔，缺少的組別會標示「未提供結果」。各連線腳本以 0 表示 PASS，以 1 表示 FAIL、PARTIAL 或無法執行。請在 PowerShell 用 `$LASTEXITCODE` 讀取結束碼。
