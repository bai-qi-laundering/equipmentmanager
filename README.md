# 百麒洗滌廠設備管理

V25 / 同步 R4。正式頁預設是 3D 廠區，手機也一樣；可切回固定設備平面地圖。手機及滑鼠可拖曳、縮放。3D 位置沿用 NAS 已儲存的 x、z、旋轉，架高設備用 `level`。地圖與 3D 都疊加「異常、查檢逾期、今日查檢、停用」標記。

## 權限與資料

GitHub Pages 提供前端，公開閘道轉送 API，NAS PostgreSQL 儲存設備、查檢及照片。

- 管理端：以既有 `#access=...` 金鑰啟用，可修改設備、排程、提醒偏好、維修及異常處理結果。
- 員工端：掃一次性 QR Code 時管理密碼留白，可讀共用資料、新增查檢、上傳照片，不能改設備、排程及維修。相同紀錄重送不新增第二筆。
- 手機編輯端：辦公室產生 QR Code 時可自訂至少 6 碼管理密碼。手機掃碼時填對密碼，NAS 即授予該裝置編輯權限，之後直接使用；手機只儲存可撤銷的裝置 token，不保存管理密碼，也不取得全域管理金鑰。設備卡與設定頁的額外管理授權按鈕已移除。
- 新維修紀錄改存 `equipment_repairs`，每筆獨立 ID，可安全重試；啟動時將舊備註內的維修紀錄依 ID 複製進資料表，原備註及廠商資料保留。
- 查檢保留預期版本與 409 衝突檢查；照片上傳前壓縮，列表讀縮圖、點開讀大圖。本機草稿與待傳資料保留，恢復網路後補傳。
- 員工成功提交清潔紀錄後，由後端同一交易更新設備上次清潔日期，不需給員工設備編輯權限。

設備地圖每 15 秒、查檢每 30 秒於前景嘗試刷新；編輯中不打斷。開啟中的網頁可暫存離線填寫，但目前不提供離線重新啟動整個網站的資源快取。

## NAS 更新

此更新方式不需要 NAS 安裝 Git，也不要求專案目錄是 Git checkout。將以下內容放入 DSM 更新任務：

```sh
set -eu
PATH=/usr/local/bin:/usr/bin:/bin:/var/packages/ContainerManager/target/usr/bin:$PATH
export PATH
cd /volume1/docker/equipment-manager
exec > update-system.log 2>&1
date
curl -fL --connect-timeout 20 --max-time 120 https://raw.githubusercontent.com/bai-qi-laundering/equipmentmanager/main/update-system.sh -o update-system.sh.download
mv update-system.sh.download update-system.sh
sh update-system.sh
```

腳本下載固定的零件備品版本提交 `a5830e85ccb0ba814dcb7c60932b37ce319e4e4e`，所有程式下載及語法檢查成功後，先備份含照片的完整資料庫及舊程式，再更新 API 和公開閘道。下載失敗不替換程式；不重建資料庫服務。原有 `docker-compose.yml`、`.env`、`public-api.env` 及 `data/postgres` 保留。

推播設定優先沿用執行中 API 容器的金鑰，即使原先直接寫在 Compose 也保留，避免既有手機訂閱失效。僅在沒有任何金鑰時才產生新的金鑰。設定存於僅 NAS 可讀的 `equipment-push.env`，透過 `docker-compose.update.yml` 套用；日後也請使用本更新腳本重建 API，避免遺漏這份 overlay。首次沒有管理員授權碼時會沿用既有公開存取金鑰。

執行日誌：`update-system.log`。成功時會印出健康檢查及「更新完成」。資料庫／舊程式備份位於 `backups/update-日期時間/`。請勿將私密設定檔或備份上傳 GitHub，不要執行 `docker compose down -v`。

健康檢查：`https://fileserver.tailbb066f.ts.net:8443/api/health` 應包含 `deviceWriteVersion:1`、`repairVersion:1`、`partsVersion:1`（零件備品）。`reminders.enabled:true` 代表 NAS 提醒工作已啟用，仍需組長的有效訂閱才能收到通知。GitHub 更新不會自動更新 NAS。

## 自動提醒

共用排程規則在 `server/inspection-rules.mjs`，前端及 NAS 使用相同清單、週期與到期日計算。NAS 每分鐘檢查一次，依台灣時間及提前 0／1／3 天設定彙總已逾期／即將到期項目，只傳給註冊姓名為「簡通延」的有效裝置，每台每天一則。停用設備不列入；未設定首次到期日的項目不會自行猜測日期。

組長需從 iPhone 主畫面 App 允許通知並完成一次性 QR 註冊，再按「傳送測試通知」。LINE 發訊未加入；此版使用 Web Push。API 必須持續運作；暫時失敗會重試，推播服務接受通知不等於裝置保證響鈴。

更新腳本透過專用 overlay 啟用 `INSPECTION_PUSH_ENABLED=true`，並沿用 `VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`、`VAPID_SUBJECT` 及 `PUSH_ADMIN_TOKEN`。已有 VAPID 金鑰不可隨意更換，否則舊訂閱需重新註冊。

## 完整備份

網頁「匯出查檢備份」是文字紀錄及照片索引，不含照片檔案。完整備份請在 NAS 執行：

```sh
sh /volume1/docker/equipment-manager/backup-nas.sh
```

檔案存於 `backups/equipment-日期時間.dump`，包含資料庫內的照片、查檢、設備、維修、裝置註冊。請另備份 NAS 的 `.env`、`public-api.env` 及 Compose 設定至受保護位置；不要上傳 GitHub。資料庫備份應另複製至其他磁碟或備份系統。可用 `pg_restore --list` 檢查 dump；還原前先備份目前資料，並在獨立資料庫演練。

## 地圖

正式頁預設為 3D 廠區。設備用目前這份設備清單，位置用 NAS 平面配置已存的 x、z、旋轉；二樓或架高用每台設備的 `level`（以及原本的高度）換算進場景。畫面上沒有感測器數值，狀態旁顯示的是既有的上次清潔與下次查檢。狀態燈沿用正常、維修中、停用，以及異常、查檢逾期、今日查檢。點設備仍開啟原本的資料卡、查檢清單與維修紀錄。

3D 操作（V20）：單指／左鍵拖曳旋轉，雙指或右鍵平移，捏合或滾輪縮放。右下角（手機在分類列上方）有指北針（點一下轉回正北）、左右轉 45°、抬高／壓低視角、放大縮小、自動環繞、單指平移切換、回到全景。電腦也可用方向鍵旋轉／俯仰、`+`／`-` 縮放、`0` 回全景，雙擊空白處回全景。點設備時鏡頭平滑飛到該設備並開啟資料卡；標籤會自動避開重疊，優先顯示異常、逾期與今日查檢。異常、維修、查檢逾期的設備底部光圈會脈動（電腦版）。

擺放模式（V21，需管理權限）：按 3D 控制盤上的手掌按鈕進入。直接拖曳設備（或它的標籤）到實際位置；點一下選取後可用「⟲ 15°／⟳ 15°／轉 90°」調整方向（電腦也可按 Q／E），「復原」或 Ctrl+Z 撤銷，Esc 或「完成」離開。放開約 1 秒後自動寫回 NAS 的 `x`、`z`、`rotation_y`，沿用版本號衝突檢查；只有移動過的設備會寫入位置。NAS 連不上時位置先存在此裝置，恢復後按「同步資料」補傳。平面插畫地圖的位置不受影響。

設備看板（V23 半頁面板）：點任一設備（3D、平面地圖、分類清單、搜尋）會從右側滑出半頁看板（手機為全螢幕，由下往上滑入），3D 地圖保持顯示並把選到的設備移到面板旁邊；顯示設備圖片、目前狀態、下次查檢、上次清潔、近 90 天查檢結果比例、近 12 週查檢／異常趨勢、設備資料、清潔與保養進度、最近查檢排程、維修紀錄筆數與金額。數字全部來自既有的查檢紀錄與 NAS 設備資料，沒有感測器數值。看板內「開啟查檢清單」直接進入該機台查檢，「編輯資料・維修紀錄」開啟原本的資料卡。設備圖片使用 `assets/` 內的圖檔與 `equipment-atlas-v6.png`；烘乾機為 `assets/dryer-pfx120.png`（SOLAR PFX-120）。35kg（W35-01）為現場實拍 `assets/washer-eco35b.png`，50kg（W50-01）為 `assets/washer-iwe50.png`，直式洗衣機與 N5 上方的洗衣機（WASH-EXTRA-01，同為 NEO-100）為 `assets/washer-neo100.png`。廁所目前沒有圖片。

零件備品（V24）：看板左下改為「匯總資料」（原查檢趨勢圖已移除），右下為「零件備品」。廁所與辦公室不顯示。清單只列「名稱＋庫存量」，點名稱展開料號、規格、每台用量、供應商、存放位置、備註；庫存為 0 以紅字標示。

- 資料存放：NAS 資料庫 `equipment_parts` 表（每台設備一份清單，含版本號，避免兩人同時修改互相覆蓋）。API：`GET /api/parts`、`PUT /api/parts/:設備編號`；QR 註冊且有編輯權限的手機走 `/api/editor-parts/:設備編號`。
- 維護方式：有管理權限時，看板「零件備品」右上角按「管理」（沒有資料時為「＋ 新增」），可逐筆新增、修改、刪除，按「儲存到 NAS」。
- 整批維護：同一視窗按「匯出全部設備 CSV」，用 Excel 編輯後按「匯入 CSV」。欄位：設備編號、設備名稱、名稱、庫存量、單位、料號、規格、每台用量、供應商、存放位置、備註。檔案中有列出的設備會以檔案內容為準，沒列出的設備不變；名稱空白的列會略過。UTF-8 或 Big5 編碼都可以。
- 庫存系統連動（V25）：零件的「料號」填庫存系統（Apps Script 庫存管理）的「物品編號」，例如 `A-1`，看板的庫存量就改由庫存系統帶入，旁邊標「庫存系統」；比對不分大小寫、忽略前後空白。查不到的料號維持手動填寫的數字。帶入的數字不會寫回 NAS，也不會改動庫存系統。
  - 庫存量＝該物品編號所有「入庫」減「出庫」，與庫存系統畫面上的剩餘庫存相同。NAS 每 60 秒最多向庫存系統取一次；庫存系統暫時連不上時沿用上一次取得的數字。
  - 庫存系統提供 `網頁應用程式網址?api=stock`（只回傳物品編號、品名、剩餘庫存）。網址只存在 NAS 的 `inventory.env`，不要放進 GitHub。
  - 設定方式：在 DSM 更新任務的 `sh update-system.sh` 前一行加上 `export EQUIPMENT_INVENTORY_URL='https://script.google.com/macros/s/…/exec'`（庫存系統網頁應用程式網址），執行一次更新即寫入 `inventory.env`；之後這行可留可刪。沒設定時一切照舊，庫存量維持手動。
  - 健康檢查會出現 `inventoryVersion:1` 與 `inventory.configured`、`inventory.ok`。
- 首次使用需在 NAS 執行一次系統更新（見上方「NAS 更新」），才會建立 `equipment_parts` 表與新 API；未更新前看板會顯示「NAS 尚未更新零件備品服務」。

「平面地圖」保留原本的插畫地圖與操作。手機預設也是 3D：降低解析度、不做即時陰影，沒有操作時停止繪製。three.js 若無法載入，會自動改顯示平面地圖。

`equipment-3d-preview.html` 與 `equipment-25d-playground.html` 仍是獨立試驗頁，不寫入 NAS，也不是正式頁。

## 開發驗證

```sh
cd server
npm ci
npm test
```

測試包含 PostgreSQL 相容引擎的 API 整合、閘道權限、重試去重、舊維修遷移、提醒對象及時間、DOM 操作與管理／員工介面。測試推播使用替身，不會發送真實訊息；DOM 測試不代替實機 iPhone 視覺、手勢與通知驗證。

免 Git 更新腳本的隔離測試：`python tests/test_nas_update.py`（不連 NAS、不執行真實 Docker、不下載網路檔案）。

## 掃碼時決定手機編輯權限

1. 電腦「通知設定」的管理員區輸入既有管理員授權碼，另在「這張 QR Code 的管理密碼」自訂至少 6 碼密碼，再產生一次性 QR Code。
2. 手機從主畫面 App 的通知設定輸入姓名；需要編輯設備的人填管理密碼，再掃碼。一般員工留白。
3. 密碼正確取得設備／維修／排程編輯權限，之後無須重輸；留白仍可提交查檢與照片。改變原手機權限請產生新碼、重新掃描。

管理密碼只在後端以加鹽雜湊保存，不放進 QR Code；每張碼 10 分鐘、一人一次，輸錯 5 次需重新產生管理註冊碼。新 NAS 健康檢查需有 `enrollmentEditVersion:1`。手機既有員工註冊不會自動升權；須重新掃一張有管理密碼的碼。手機修改操作每次都由 NAS 驗證裝置權限，修改瀏覽器的角色標記不能取得寫入權。
