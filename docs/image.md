# Arduino AVR 映像檔

映像檔供程式碼編輯器的 Sandbox 執行器使用，平台為 linux/amd64。映像內的 Arduino CLI 會讀取固定設定，套件和索引在 /work/toolchain，函式庫在 /work/sketchbook/libraries，核心快取在 /work/cache。執行使用 UID/GID 1000，工作目錄是 /work。Sandbox 只需執行 PATH 上的 arduino-cli。 [Arduino CLI 設定](https://docs.arduino.cc/arduino-cli/configuration)

## 升版與發布

M5 的權限修正使用 1.0.1。請先在驗收環境部署相符的映像與 runner，完成檔案與外連檢查後再切換 Production。[1.0.1 發布及安全檢查](安全檢查.md)

後續映像可預先建立 UID 1000 可寫的 `/work/src` 與 `/work/out`。Sandbox SDK 4.0.0 的 `Session.writeFiles` 將檔案以 tar 傳到遠端解壓，客戶端沒有建立父目錄的步驟。省略執行期的 `mkdir` 前，還需確認新草稿子目錄 `/work/src/<草稿名>` 的建立行為。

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

Sandbox 的實際 UID、網路策略、VCR 容量及 hnd1 啟動時間留待 M0 遠端驗收。
