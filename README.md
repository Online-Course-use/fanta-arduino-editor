# 營隊程式碼編輯器

這是營隊學習平台 Arduino 教室使用的程式碼編輯器。M0 骨架提供 TypeScript、Vite、編譯 API 共用契約、草稿輸入檢查與 Arduino Uno R3 設定。

目前支援 Arduino Uno R3 與 Leonardo。Arduino Nano 的程式已備好，尚未[實板測試](docs/nano-實板測試.md)，學生看不到。擴充板子時，請參閱[新增開發板檢查清單](docs/新增開發板.md)。

## 本機開發

使用 Node.js 24 與 npm。在倉庫根目錄執行以下指令。

```sh
npm ci
npm run dev
```

開啟 Vite 印出的本機網址。需要設定嵌入與編譯環境時，參考 [.env.example](.env.example) 的變數說明。`npm run harness` 會在第二批加入 `harness/vite.config.ts` 後啟動測試用父頁。

## 編譯執行器

本機執行器（`COMPILE_RUNNER=local`）只能編譯自己信任的程式。它直接使用本機 arduino-cli，額外函式庫須已安裝指定版本。Windows 上逾時會結束 arduino-cli 本身，其啟動的編譯器子程序可能繼續執行並鎖住暫存資料夾。

M0 的 Sandbox 函式庫索引隨映像檔更新。更新索引及可用的函式庫版本時，請重建映像檔。編譯請求的 JSON 本體上限為 4 MB。

編譯診斷仍可能帶出 Sandbox 內其他檔案的單一識別字，因此隔離環境須維持無機密。

## 驗證

```sh
npm run typecheck
npx vitest run tests/shared
npm run build
```

`npm test` 可執行整套測試。正式前端產物輸出到 `dist/`。

`package.json` 的 `overrides` 將 zod 固定在 4.6.7，修補 Sandbox SDK 的間接相依套件所受的 GHSA-mrhx-c7xc-m3w5 記憶體耗盡問題。

授權與移植來源見 [NOTICE.md](NOTICE.md)。
