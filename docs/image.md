# Arduino AVR 映像檔

映像檔供程式碼編輯器的 Sandbox 執行器使用，平台為 linux/amd64。映像內的 Arduino CLI 會讀取固定設定，套件和索引在 /work/toolchain，函式庫在 /work/sketchbook/libraries，核心快取在 /work/cache。編譯身分為 UID/GID 1000，工作目錄是 /work。[Arduino CLI 設定](https://docs.arduino.cc/arduino-cli/configuration)

## 相容性

上一組 Production 配對是舊 runner 與 1.0.1，本次候選配對是新 runner 與 1.0.2。新的映像參照會區分編譯快取。以下是需要啟動 Sandbox 時的錯配結果。

| Runner | SANDBOX_IMAGE | 學生端症狀與原因 |
| --- | --- | --- |
| 新 | 1.0.1 | 舊映像缺少啟動程式，prepare 失敗，一般編譯也會回 503 BUSY。 |
| 舊 | 1.0.2 | 若預設身分或掛載權限不符，新包裝腳本以 125 結束。舊 runner 將它當成學生的 COMPILE_ERROR，顯示「整份程式的問題：程式無法編譯。」並寫入 `:recent` 約 60 秒。 |

**切換門檻。** 由 Leader 確認 Vercel 方案並記下目前承接正式網域的 1.0.1 部署 ID、固定 URL、完整提交 SHA 與映像參照及 digest。合併前停用 **Auto-assign Custom Production Domains**。在編輯器 **Preview** 將 `SANDBOX_IMAGE` 設為已發布的完整 1.0.2 參照，其餘編譯設定與 Production 一致。核對 `VITE_TOKEN_PUBLIC_KEY` 對應驗收私鑰、`COMPILE_RUNNER` 未設或為 `sandbox`，以及 Redis 已設完整一組 `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` 或 `KV_REST_API_URL` / `KV_REST_API_TOKEN`。[安全檢查步驟](安全檢查.md)

啟用 **Protection Bypass for Automation**，將專案核發的密鑰以 `VERCEL_AUTOMATION_BYPASS_SECRET` 注入驗收程序環境。工具只在有值時將其放入 `x-vercel-protection-bypass` 標頭。部署候選 runner 後，在同一固定 Preview URL 依安全檢查步驟先確認一般 Blink 產生有效 HEX、同一草稿依序取得 `X-Compile-Cache: miss` 與 `hit`，並確認 probes 第 3、5 列都 PASS。[Preview 驗收指令](安全檢查.md) · [Vercel 自動化驗收憑證](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation)

三項都通過後，將 **Production** 的 `SANDBOX_IMAGE` 設成與 Preview 相同的完整參照。對剛驗收的 Preview 執行 **Promote to Production**，以 Production 環境變數重建，讓 runner 與映像設定在同一次部署生效。核對 Ready 狀態、提交、映像 digest 與承接正式網域的部署 ID 後，重新開啟 **Auto-assign Custom Production Domains**。[Vercel Preview 升版](https://vercel.com/docs/deployments/promote-preview-to-production)

**全站 BUSY 的回退。** 若一般 Blink 持續回 503 BUSY，且 Runtime Logs 出現檢查表中的身分、掛載或啟動失敗原因碼，停用自動指派，在營隊平台以 `ARDUINO_ENABLED=false` 重新部署暫停公告。Leader 依確認的方案回退。[原因碼與檢查表](安全檢查.md)

- **Pro** 在 **Instant Rollback** 選取記錄的 1.0.1 Production 部署 ID，重用舊 runner 與當時的映像設定。下次建置前核對專案的 Production 映像設定。[Vercel Instant Rollback](https://vercel.com/docs/instant-rollback)
- **Hobby** 先將 Production 的 `SANDBOX_IMAGE` 改回記錄的完整 1.0.1 參照，再 **Promote to Production** 記錄的 1.0.1 提交之 Preview。已升版的 Production 部署不能再次 Promote，若無可用 Preview，就用記錄的完整 SHA 建立 Preview 再 Promote。Hobby 的 Instant Rollback 只提供前一個曾承接正式網域的部署，從未承接該網域的 Staged 建置不具回退資格。[Vercel 部署狀態](https://vercel.com/docs/deployments/promoting-a-deployment) · [回退資格](https://vercel.com/docs/instant-rollback)

回退後核對正式網域、提交及 1.0.1 映像並維持自動指派關閉。1.0.1 曾可讀受保護標頭。待安全配對重新通過 Preview 驗收並核對升版後的 Production 部署，才恢復自動指派並重新開放教室。

## 升版與發布

SDK 4.0.0 的 `Session.runCommand` 接受布林值 `sudo`，預設為 false，沒有任意 UID 參數。`Session.writeFiles` 以預設身分寫檔。自訂映像文件說明了 `WORKDIR` 及啟動方式，未保證 `runCommand` 繼承 Dockerfile 的 `USER`。[Vercel 自訂映像](https://vercel.com/docs/sandbox/concepts/images#custom-images) · [Vercel 的 sudo 行為](https://vercel.com/changelog/sandbox-now-supports-sudo-and-installing-rpm-packages)

映像預建 `/work/src`（1777）及編譯身分持有的 `/work/out`。每個暫用 Sandbox 只有一份草稿。SDK 預設身分建立該草稿子目錄，來源檔為 0444。runner 在同一個 session 取得預設 UID 及群組。root 由固定啟動程式經 setpriv 切到 1000:1000 並清除附加群組。單一群組 1000 的 UID 1000 保持原身分。其他 UID 或帶額外群組時，只對固定啟動程式要求 SDK sudo，再執行相同降權。兩條路徑都在啟動編譯器或權限檢查前設定 no-new-privs、移除可繼承與 ambient capabilities，並重建最小環境。

1. 更新 Dockerfile 的基底 digest、Arduino CLI 版本與 Linux 64-bit SHA-256、AVR 核心版本，或更新 libraries.txt 的預裝函式庫版本。檢查函式庫範例仍能編譯。函式庫索引隨映像檔一併更新。 [Arduino CLI 發布檔](https://github.com/arduino/arduino-cli/releases/tag/v1.5.1) · [Arduino AVR 核心](https://github.com/arduino/ArduinoCore-avr/releases)
2. 選用新的 X.Y.Z 版號。執行介面或目錄的破壞性變更升 X，工具鏈、核心或預裝函式庫版本的變更升 Y，索引與修補更新升 Z。每個發布標籤只對應一份映像。M4 的編譯指紋要納入完整映像參照中的版號或 digest，升版後會產生新的指紋。
3. 設定儲存庫的 GitHub Actions Variables `VERCEL_TEAM_SLUG`、`VERCEL_TEAM_ID`，並建立名為 `image-publish` 的 GitHub Environment。在該環境設定 Required reviewers、啟用 Prevent self-review，並將可部署分支限定為 `main`。VCR 的 GitHub OIDC 政策須信任該儲存庫的發布環境。登入使用團隊 ID，映像名稱使用團隊 slug。 [VCR 登入 Action 的參數](https://github.com/vercel/vcr-action/tree/v1/login)
4. 在 Actions 選擇 `main`，手動執行 **Publish Arduino AVR image** 並輸入新版本。build 工作核對 Docker 測試映像與 zstd OCI 映像的根檔案系統，在無網路的容器內編譯 Blink 和十支函式庫範例。映像以 Blink 和 default 警告等級預熱，只保留核心快取；smoke 以另一份 Pulse 草稿與 all 警告等級核對命中。環境核准後，publish 工作依 artifact ID 取得同一次建置的 OCI，核對 manifest digest，再以 OIDC 登入並發布。 [Docker 多重匯出](https://docs.docker.com/build/exporters/) · [Skopeo digest 選項](https://github.com/containers/skopeo/blob/v1.13.3/docs/skopeo-copy.1.md) · [上傳 Action](https://github.com/actions/upload-artifact/releases/tag/v4.6.2) · [下載 Action](https://github.com/actions/download-artifact/releases/tag/v4.3.0)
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
