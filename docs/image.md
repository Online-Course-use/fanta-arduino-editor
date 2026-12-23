# Arduino AVR 映像檔

映像檔供程式碼編輯器的 Sandbox 執行器使用，平台為 linux/amd64。映像內的 Arduino CLI 會讀取固定設定，套件和索引在 /work/toolchain，函式庫在 /work/sketchbook/libraries，核心快取在 /work/cache。編譯身分為 UID/GID 1000，工作目錄是 /work。[Arduino CLI 設定](https://docs.arduino.cc/arduino-cli/configuration)

## 相容性

**1.1.1 待發布。** Blink 預熱與離線編譯矩陣納入 Arduino Nano（`arduino:avr:nano`），Nano 與 Uno 一樣不支援 Keyboard、Mouse。預裝函式庫沿用 1.1.0 的清單。沒有 1.1.1 時 Nano 仍可編譯，只是核心未預熱，首次較慢。Nano 尚未[實板測試](nano-實板測試.md)，目前不開放給學生。

**1.1.0** 預裝函式庫新增 Adafruit BusIO 1.17.4、Adafruit GFX Library 2.0.1、MCUFRIEND_kbv 3.0.0-Release，Uno R3 與 Leonardo 都已用 arduino-cli 實編通過。順序：先發布並核准 1.1.0 映像、把 `SANDBOX_IMAGE` 切到新映像，再部署含新清單的編輯器；順序相反時，學生安裝這三個套件後會因舊映像缺少標頭而編譯失敗。

**1.0.3 已於 2026-12-14 上線。** 同一映像支援 Uno R3 與 Leonardo，建置時用兩塊板子的 FQBN 各編一次 Blink，保留各自的 `core.a`。新增 Keyboard 1.0.7 與 Mouse 1.0.1，兩者只支援 Leonardo。映像維持 1.0.2 的啟動介面、編譯身分與目錄，沿用現行 Sandbox runner。[Arduino AVR 1.8.8 板子資料](https://github.com/arduino/ArduinoCore-avr/blob/1.8.8/boards.txt) · [Keyboard](https://github.com/arduino-libraries/Keyboard/releases/tag/1.0.7) · [Mouse](https://github.com/arduino-libraries/Mouse/releases/tag/1.0.1)

Production 先以 `cy1u7yxtx`（`26501e8`）切換 1.0.3，cache-preflight PASS（`miss` → `hit`）。目前正式部署 **`o4rt2ewlv`**（PR #6，`e1429f0`）沿用 1.0.3，修正平台 iframe 的表單操作。PR #7（`019fe07`）修正 probes 工具後，在 Production 重跑 9/9 PASS。不同映像參照各自使用獨立的編譯快取。[逐列驗收結果](安全檢查.md)

| 編輯器程式／runner | SANDBOX_IMAGE | 學生端症狀與原因 |
| --- | --- | --- |
| 新 | 1.0.1 | 舊映像缺少啟動程式，prepare 失敗，一般編譯也會回 503 BUSY。 |
| 舊 | 1.0.2 | 若預設身分或掛載權限不符，新包裝腳本以 125 結束。舊 runner 將它當成學生的 COMPILE_ERROR，顯示「整份程式的問題：程式無法編譯。」並寫入 `:recent` 約 60 秒。 |
| L1 程式 | 1.0.2 | Uno 正常。Leonardo 核心未預熱，首次編譯較慢，可能逾時。函式庫白名單會放行 Keyboard 與 Mouse，但草稿引入其中任一標頭時，舊映像會因找不到標頭而回 `COMPILE_ERROR`。 |
| L1 前的正式程式 | 1.0.3 | Uno 正常。舊程式的板子清單只有 Uno，Leonardo 請求會在啟動 Sandbox 前回 `400 UNKNOWN_BOARD`。 |

**切換門檻。** 編輯器 Vercel 專案使用 Pro，未連接 GitHub，由 CLI 部署。先記下正在服務的部署代號與映像，再於 Preview 設定候選 `SANDBOX_IMAGE`，核對編譯公鑰與 Sandbox runner 設定。1.0.3 的門檻是同一個受保護的 Preview 第 3、5 列通過、一般 Uno Blink 新編譯成功，並取得 probes 第 9 列 `PASS LEONARDO_BLINK_OK`。1.0.2 的 Preview 已通過 probes 8/8 並產生 Blink HEX。當時 Redis 的 Secret 無法複製至 Preview，快取與限流改在 Production 驗收。[環境設定與驗收步驟](安全檢查.md)

Preview 通過後，先將 Production 的 `SANDBOX_IMAGE` 設為相同的完整映像參照，再在乾淨的 checkout（`git status` 沒有變更，HEAD 為驗過的提交）用 CLI 部署同一提交，讓 L1 程式與 1.0.3 映像在同一次部署生效。核對 Ready 狀態、正式網域所指的部署代號、提交與映像。若曾暫停 **Auto-assign Custom Production Domains**，在核對後恢復。1.0.2 的 Production 已通過快取 `miss` → `hit`、probes 8/8 與 attacks 30/30。[正式驗收結果](安全檢查.md)

**Production 回退。** 若一般 Blink 持續回 503 BUSY，且 Runtime Logs 出現身分、掛載或啟動失敗原因碼，暫停自動指派並在營隊平台以 `ARDUINO_ENABLED=false` 重新部署暫停公告。在 **Instant Rollback** 依原因選取部署。

- 僅 `o4rt2ewlv` 本身出問題時，選 `cy1u7yxtx`（同映像 1.0.3）。這會帶回正式平台 iframe 的表單問題，影響選板確認、檔案操作及序列埠送出。
- 映像 1.0.3 出問題時，選 `5f7yx6kcc`（L1 前程式＋1.0.2）。Uno R3 可用，學生會失去 Leonardo 支援。

核對正式網域、提交及映像，在下次建置前將 Production 的 `SANDBOX_IMAGE` 對齊退回版本。安全配對重新驗收並核對 Production 後，再恢復自動指派並開放教室。[原因碼與檢查表](安全檢查.md) · [Vercel Instant Rollback](https://vercel.com/docs/instant-rollback)

## 升版與發布

SDK 4.0.0 的 `Session.runCommand` 接受布林值 `sudo`，預設為 false，沒有任意 UID 參數。`Session.writeFiles` 以預設身分寫檔。自訂映像文件說明了 `WORKDIR` 及啟動方式，未保證 `runCommand` 繼承 Dockerfile 的 `USER`。[Vercel 自訂映像](https://vercel.com/docs/sandbox/concepts/images#custom-images) · [Vercel 的 sudo 行為](https://vercel.com/changelog/sandbox-now-supports-sudo-and-installing-rpm-packages)

映像預建 `/work/src`（1777）及編譯身分持有的 `/work/out`。每個暫用 Sandbox 只有一份草稿。SDK 預設身分建立該草稿子目錄，來源檔為 0444。runner 在同一個 session 取得預設 UID 及群組。root 由固定啟動程式經 setpriv 切到 1000:1000 並清除附加群組。單一群組 1000 的 UID 1000 保持原身分。其他 UID 或帶額外群組時，只對固定啟動程式要求 SDK sudo，再執行相同降權。兩條路徑都在啟動編譯器或權限檢查前設定 no-new-privs、移除可繼承與 ambient capabilities，並重建最小環境。

1. 更新 Dockerfile 的基底 digest、Arduino CLI 版本與 Linux 64-bit SHA-256、AVR 核心版本，或更新 libraries.txt 的預裝函式庫版本。檢查函式庫範例仍能編譯。函式庫索引隨映像檔一併更新。 [Arduino CLI 發布檔](https://github.com/arduino/arduino-cli/releases/tag/v1.5.1) · [Arduino AVR 核心](https://github.com/arduino/ArduinoCore-avr/releases)
2. 選用新的 X.Y.Z 版號。執行介面或目錄的破壞性變更升 X，工具鏈、核心或預裝函式庫版本的變更升 Y，索引與修補更新升 Z。每個發布標籤只對應一份映像。M4 的編譯指紋要納入完整映像參照中的版號或 digest，升版後會產生新的指紋。
3. 設定儲存庫的 GitHub Actions Variables `VERCEL_TEAM_SLUG`、`VERCEL_TEAM_ID`，並建立名為 `image-publish` 的 GitHub Environment。在該環境設定 Required reviewers、啟用 Prevent self-review，並將可部署分支限定為 `main`。VCR 的 GitHub OIDC 政策須信任該儲存庫的發布環境。登入使用團隊 ID，映像名稱使用團隊 slug。 [VCR 登入 Action 的參數](https://github.com/vercel/vcr-action/tree/v1/login)
4. 在 Actions 選擇 `main`，手動執行 **Publish Arduino AVR image** 並輸入新版本。build 工作核對 Docker 測試映像與 zstd OCI 映像的根檔案系統，在無網路容器內確認 Uno、Nano、Leonardo 三塊板子的 Blink 都產生 HEX 並命中核心快取。逐一編譯預裝函式庫的最小草稿，Keyboard 與 Mouse 必須在 Leonardo 成功、在 Uno 與 Nano 出現對應的編譯錯誤。其餘預裝函式庫須在三板均成功。失敗項目會按板子列出並停止發布。環境核准後，publish 工作依 artifact ID 取得同一次建置的 OCI，核對 manifest digest，再以 OIDC 登入並發布。 [Docker 多重匯出](https://docs.docker.com/build/exporters/) · [Skopeo digest 選項](https://github.com/containers/skopeo/blob/v1.13.3/docs/skopeo-copy.1.md) · [上傳 Action](https://github.com/actions/upload-artifact/releases/tag/v4.6.2) · [下載 Action](https://github.com/actions/download-artifact/releases/tag/v4.3.0)
5. 從工作流程摘要取得完整的映像標籤與 digest，供 SANDBOX_IMAGE 設定及升版紀錄使用。發布路徑格式為 vcr.vercel.com/<team-slug>/fanta-arduino-editor/arduino-avr:<版本>。發布工作序列化，同 tag 已存在或無法確認其不存在時停止。請用這個工作流程管理發布標籤，避免其他寫入途徑與同一 tag 的檢查競速。

## 確認映像檔大小

Actions 摘要會列出最大壓縮層的位元組數、壓縮映像總量及 OCI digest。驗證門檻採十進位，每個壓縮層至多 2,000,000,000 位元組，壓縮層加上設定檔及 manifest 的總量至多 15,000,000,000 位元組。

想在發布前單獨核對尺寸，可在已有 Docker Buildx 與 jq 的 Linux 環境匯出相同的 OCI 格式。以下命令只匯出本機目錄。 [Docker OCI 匯出設定](https://docs.docker.com/build/exporters/oci-docker/)

~~~sh
oci="$(mktemp -d)"
docker buildx build --platform linux/amd64 --provenance=false --sbom=false \
  --output "type=oci,tar=false,dest=$oci,oci-mediatypes=true,compression=zstd,compression-level=3,force-compression=true" \
  compiler/image
digest="$(jq -er '.manifests[0].digest' "$oci/index.json")"
manifest="$oci/blobs/sha256/$(printf '%s' "$digest" | cut -d: -f2)"
largest="$(jq -r '[.layers[].size] | max' "$manifest")"
payload="$(jq -r '[.layers[].size, .config.size] | add' "$manifest")"
printf 'largest layer: %s bytes\n' "$largest"
printf 'total: %s bytes\n' "$((payload + $(wc -c < "$manifest")))"
~~~

每次升版的 Sandbox 預設 UID、掛載權限與外連探測結果，請記錄在該次 Preview 驗收紀錄中。
