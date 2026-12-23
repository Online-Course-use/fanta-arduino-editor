# Arduino Nano 實板測試

尚未測試。Nano 目前 `verified: false`，學生看不到，編譯服務也會拒絕。

## 準備

- ATmega328P 的 Nano 兩塊：新 bootloader、舊 bootloader 各一。其中至少一塊用 CH340。
- 一塊 Uno R3，做回歸。
- 桌面版 Chrome 或 Edge。

先用桌面版 Arduino IDE 確認每塊 Nano 的 bootloader：在「工具 → 處理器」分別選「ATmega328P」和「ATmega328P (Old Bootloader)」上傳 Blink。舊 bootloader 那塊必須只有後者成功；網頁能傳上這塊，才代表真的走過 57600。新的那塊只有前者成功。

產品沒有測試開關。測試時在本機或 Preview 暫時把 `boards/nano.json` 改成 `"verified": true`。**這個修改不可直接部署到正式站。**

本機做法：依 [.env.example](../.env.example) 設定 `.env.local`（`COMPILE_RUNNER=local`、`ARDUINO_CLI_PATH`、測試用金鑰，`HARNESS_COMPILE_ORIGIN` 留空），執行 `npm run harness`，開啟 `http://127.0.0.1:5173/`。

## 測試

新、舊 bootloader 兩塊都要做第 1–4 項。

- [ ] 1. **選板**：接上 Nano，確認板型時選 Nano。
- [ ] 2. **Blink**：上傳成功，燈會閃。改閃爍間隔再傳一次。
- [ ] 3. **序列埠**：上傳下面的草稿，開序列埠監控，鮑率選 9600，送出 `hello`。應收到 `hello`。
- [ ] 4. **拔線重試**：上傳中拔線，畫面顯示中斷；插回後再上傳成功。
- [ ] 5. **原本記成 Uno 的瀏覽器**：先用 CH340 的板子確認成 Uno。改插 CH340 Nano，在選單改選 Nano，不會跳回 Uno，上傳成功。重新整理後仍是 Nano。
- [ ] 6. **Uno 回歸**：改選 Uno R3，Blink 上傳成功；再做一次第 3 項。

第 3、6 項用的草稿：

```cpp
void setup() {
  Serial.begin(9600);
}

void loop() {
  if (Serial.available()) Serial.write(Serial.read());
}
```

記下日期、瀏覽器、板子（bootloader 與 USB 晶片）和結果。

## 通過後開放

1. `boards/nano.json` 改成 `"verified": true`。
2. 更新列舉已驗證板子的測試：`tests/shared/boards.test.ts`、`tests/image/packaging.test.ts`、`tests/workbench/managers.test.ts`。
3. 跑 `npx vitest run` 與 `npm run build`，全部通過。
4. 更新 [README](../README.md)、[映像說明](image.md) 和本頁的狀態。
5. 照[映像說明](image.md)的流程發布與部署。
