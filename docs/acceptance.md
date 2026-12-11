# Arduino 教室編譯驗收

2026-12-11，映像 **1.0.2** 在 Preview 通過 probes 8/8 與一般 Blink 新編譯。Preview 未配置 Redis，快取與限流在 Production 驗收。正式部署 `5f7yx6kcc`（提交 `9bb623f`）的 cache-preflight 為 PASS（`miss` → `hit`）、probes 8/8 PASS、attacks 30/30 PASS。[逐列結果與 1.0.1 異常紀錄](安全檢查.md)

從專案根目錄使用 Node.js 24 執行。下列本機測試使用記憶體內的假伺服器。

```powershell
npx vitest run tests/acceptance
npm run typecheck
```

## 編譯端點與簽章

實測前先確認目標部署與本次費用已獲授權。在目前程序的環境中設定下列變數。

| 變數 | 用途 |
|---|---|
| `ACCEPTANCE_COMPILE_URL` | 完整的 HTTPS 編譯端點，路徑為 `/api/compile`。本機回送位址也支援 HTTP。 |
| `ACCEPTANCE_ORIGIN` | probes 使用的編輯器部署來源，只含通訊協定與主機。 |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | 受保護的 Preview 使用的自動化驗收憑證，由程序環境提供。 |
| `HARNESS_TOKEN_PRIVATE_KEY` | 與該測試部署公鑰配對的 ES256 PKCS#8 測試私鑰，由環境提供。 |
| `ACCEPTANCE_SUB` | 選填，單獨測試簽章時指定的 sub。 |

所有會送出編譯請求的驗收腳本都需要明確的 `--i-understand-cost`。缺少旗標或目標網址會在送出前結束。工具直接在記憶體使用權杖。以下指令可單獨確認簽章設定，只輸出簽發狀態。

```powershell
node tools/acceptance/sign-token.mjs --i-understand-cost
```

## Blink 與 Redis 快取

對已配置 Redis 的編輯器部署執行下列指令。工具用一份加上隨機註解的 Uno R3 Blink 連續編譯兩次。兩次都須取得有效 HEX，第一次為 `OK` 且 `X-Compile-Cache` 為 `miss`，第二次為 `CACHE_HIT` 且標頭為 `hit`。

```powershell
node tools/acceptance/cache-preflight.mjs --i-understand-cost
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

M5 版共 30 個請求。前 19 個驗證權杖、來源、請求大小、JSON、板子、檔名與 YAML 政策。最後 11 個使用同一個新 sub 與不同草稿並行送出，讓慢速編譯不會延遲下一次送件。恰好十份須回 200 OK、一份須回 429 RATE_LIMITED，且 `retryAfterSeconds` 必須為正整數並與 `Retry-After` 相等。批次內的限流回應排在表末，實際送達順序由服務端決定。

工具檢查回應欄位，也會解碼 base64 及 Intel HEX 資料記錄，依記憶體位址比對常見的帳號檔、OIDC、JWT 與 Upstash 標記。可在本機對已取得的編譯回應 JSON 做相同檢查，只輸出分類。

```powershell
node tools/acceptance/inspect.mjs response.json
```

`NO_MATCH` 表示在該回應中沒有命中已知樣式。M5 版 API 案例全部符合時，此組標示 `PASS`。映像檔權限與 Sandbox 外連的證據由 probes 另外檢查。[M5 安全檢查表](安全檢查.md)

## 編譯回應與草稿設定對照

`probes.mjs` 需要 `--i-understand-cost`、測試私鑰及明確設定的 `ACCEPTANCE_ORIGIN`。此變數只填部署的來源，例如 `https://compile.example.invalid`。L1 版向該來源的 `/api/compile` 送出九次請求，遇到重新導向即停止該次請求。

```powershell
node tools/acceptance/probes.mjs --i-understand-cost
```

前兩份草稿比對公開測試標頭與附加 profile 的韌體。第三份要求受保護標頭回報權限拒絕，第四份驗證同一工作階段的外連檢查，第五份讀取權限證明標頭。第六到八份使用公開 AVR 系統標頭，核對草稿診斷及整份程式的預設診斷。第九份在 Leonardo 上全新編譯 Blink，確認 HEX、晶片 `atmega32u4`、上傳器 `avr109` 及 28672 位元組的程式容量，通過時回報 `LEONARDO_BLINK_OK`。未知板子仍由 attacks 第 11 列檢查 `UNKNOWN_BOARD`。[逐列檢查表](安全檢查.md)

## 產出報告

```powershell
node tools/acceptance/report.mjs timing.json concurrent.json attacks.json
```

指令將繁中 Markdown 寫到標準輸出，可貼入平台的驗證報告。也可只傳入已執行的結果檔，缺少的組別會標示「未提供結果」。各連線腳本以 0 表示 PASS，以 1 表示 FAIL、PARTIAL 或無法執行。請在 PowerShell 用 `$LASTEXITCODE` 讀取結束碼。
