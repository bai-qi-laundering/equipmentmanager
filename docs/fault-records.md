# 故障紀錄 API

設備的故障與維修都存在 NAS 資料表 `equipment_repairs`。每一筆是一列 JSON，掛在該機台底下。公司大腦（companybrain）用 `GET /api/layout` 的 `positions[].repairs[]` 讀這些紀錄，並用每筆的 `vendor` 字串對設備商名稱。沒有 `type` 的舊紀錄一律當成維修，請不要改寫那些舊 JSON。

費用（`cost`）只供人看。這支 API 不會把金額記入損益，也不會改機台的「正常／維修中／停用」，也不會在平面地圖加上或改變紅色「!異常」標記。

公開網址（經過閘道，需要管理員金鑰）：

`https://fileserver.tailbb066f.ts.net:8443`

## 欄位

| 畫面 | JSON | 必填 | 說明 |
| --- | --- | --- | --- |
| 識別碼 | `id` | 是 | UUID v4。新增用 `POST` 時必須是這個格式。舊資料若不是 UUID，仍可用同一個 id 呼叫 `PUT`／`DELETE`。 |
| 日期 | `date` | 是 | `YYYY-MM-DD`。不能晚於今天（台灣日期）。畫面預設今天。 |
| 機台 | 網址上的設備編號 | 是 | 例如 N5 是 `N5-01`。放在路徑，不放在 JSON。 |
| 故障描述 | `issue` | 是 | 故障或維修在做什麼。最多 4000 字。 |
| 回報人 | `reporter` | 否 | 最多 200 字。故障畫面會把同一個名字也寫進 `recorder`，讓舊程式仍讀得到人。 |
| 狀態 | `status` | 故障要填 | `待修`、`處理中`、`已修復`。省略時，畫面把故障當成 `待修`。待處理筆數只算 `待修` 和 `處理中`。 |
| 維修廠商 | `vendor` | 否 | 最多 4000 字。companybrain 用這個名字對設備商。請照實填，不要改欄位名稱。 |
| 處理說明／更換零件 | `parts` | 否 | 字串，可空字串。最多 4000 字。 |
| 費用 | `cost` | 否 | 大於等於 0 的數字，或 `null`（未知）。單位看 `currency`。不計入損益。 |
| 幣別 | `currency` | 建議 | `"TWD"`。 |
| 備註 | `notes` | 否 | 字串，可空字串。最多 4000 字。 |
| 記錄人 | `recorder` | 是（可空字串） | 維修紀錄的記錄人。故障若只填回報人，請把回報人同時放進這裡。必須是字串。 |
| 類型 | `type` | 故障要填 | `"故障"` 或 `"維修"`。沒有這個欄位＝維修。 |
| 建立時間 | `createdAt` | 是 | ISO-8601，例如 `2026-12-13T02:30:00.000Z`。修改時請沿用原來的值。 |
| 更新時間 | `updatedAt` | 修改時要填 | ISO-8601。新增可以不帶。 |

`POST` 會存下送來的 JSON，但會拿掉 `photos`。照片只靠下面的上傳端點附加，避免重試或舊客戶端把已經掛上的照片清掉。同一個 `id` 再送一次、其餘內容完全相同，回 `200`（可安全重試，也不會清掉照片）。內容不同回 `409`，`error` 是 `repair_id_conflict`。

## 授權

和新增維修相同。

- 管理員金鑰：`Authorization: Bearer <64 位十六進位>`。這把金鑰是 NAS `API_ACCESS_KEYS` 的其中一把，也就是網址 `#access=` 那把。LINE bot 與 companybrain 都走下面的 `/api/repairs/...`。
- 已掃管理 QR、且 NAS 核可可編輯的手機：改走 `/api/editor-repairs/...`，`Authorization` 放該手機的 device token。沒有編輯權限會回 `403`。

沒有金鑰呼叫 `/api/repairs/...` 時，閘道回 `401`。

## 端點

### 讀取

`GET /api/layout`

```json
{
  "syncVersion": 2,
  "repairVersion": 1,
  "positions": [
    {
      "id": "N5-01",
      "name": "N5",
      "status": "正常",
      "notes": "",
      "repairs": []
    }
  ]
}
```

`positions[].repairs` 是該機台的故障與維修，照建立順序。每筆就是當初存入的 JSON，含 `vendor`。機台狀態仍在 `positions[].status`，與故障狀態無關。

### 新增

`POST /api/repairs/:equipmentId`

手機編輯：`POST /api/editor-repairs/:equipmentId`

成功：`200 {"ok":true,"id":"<id>","repairVersion":1}`

機台不存在：`404 {"error":"equipment_not_found"}`

格式不對：`400 {"error":"invalid_repair"}`

### 修改

`PUT /api/repairs/:equipmentId/:id`

手機編輯：`PUT /api/editor-repairs/:equipmentId/:id`

用整份 JSON 取代該筆的文字欄位。路徑上的 id 必須等於 JSON 的 `id`。這不會搬到別台機器。請帶上原來的 `createdAt`、`vendor`、`parts`、`notes`、`recorder`、`cost`、`currency`，再改要改的欄位，並加上 `updatedAt`。JSON 裡的 `photos` 會被忽略；伺服器保留這筆已經掛上的照片。companybrain 現在的修改請求沒有 `photos`，因此不會把照片清掉。

成功：`200 {"ok":true,"id":"<id>","repairVersion":1,"repair":{...存進去的內容，含伺服器保留的 photos...}}`

同一份內容再送一次也是 `200`。

找不到該筆：`404 {"error":"repair_not_found"}`

找不到機台：`404 {"error":"equipment_not_found"}`

id 對不上或格式不對：`400 {"error":"invalid_repair"}`

### 刪除

`DELETE /api/repairs/:equipmentId/:id`

手機編輯：`DELETE /api/editor-repairs/:equipmentId/:id`

不用 body。

刪掉了：`200 {"ok":true,"id":"<id>","deleted":true,"repairVersion":1}`

該筆已經不在：`200 {"ok":true,"id":"<id>","deleted":false,"repairVersion":1}`（可安全重試，不會被當成機台不存在）

找不到機台：`404 {"error":"equipment_not_found"}`

id 格式不對：`400 {"error":"invalid_repair"}`

## 範例：故障 N5 皮帶斷掉

N5 的設備編號是 `N5-01`。下面這筆是「待修、皮帶斷掉、回報人王小明」。

```http
POST /api/repairs/N5-01
Authorization: Bearer <64位管理員金鑰>
Content-Type: application/json
```

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "date": "2026-12-13",
  "issue": "皮帶斷掉",
  "parts": "",
  "notes": "",
  "cost": null,
  "currency": "TWD",
  "vendor": "",
  "recorder": "王小明",
  "reporter": "王小明",
  "type": "故障",
  "status": "待修",
  "createdAt": "2026-12-13T02:30:00.000Z"
}
```

改成已修復、並寫上換了皮帶（`id` 與 `createdAt` 維持原值）：

```http
PUT /api/repairs/N5-01/550e8400-e29b-41d4-a716-446655440000
Authorization: Bearer <64位管理員金鑰>
Content-Type: application/json
```

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "date": "2026-12-13",
  "issue": "皮帶斷掉",
  "parts": "已更換皮帶",
  "notes": "",
  "cost": null,
  "currency": "TWD",
  "vendor": "",
  "recorder": "王小明",
  "reporter": "王小明",
  "type": "故障",
  "status": "已修復",
  "createdAt": "2026-12-13T02:30:00.000Z",
  "updatedAt": "2026-12-13T06:00:00.000Z"
}
```

刪除：

```http
DELETE /api/repairs/N5-01/550e8400-e29b-41d4-a716-446655440000
Authorization: Bearer <64位管理員金鑰>
```

## 故障照片

一筆故障可以有多張照片，上限 30 張。沒有 `photos` 的舊紀錄照舊可讀。`GET /api/layout` 的每一筆維修／故障若有照片，會帶上完整的 `photos` 陣列（每一張都有，不是只有第一張）：

```json
"photos": [
  {
    "id": "6f1c2c3e-7b1a-4c2d-8e3f-111111111111",
    "url": "https://fileserver.tailbb066f.ts.net:8443/api/repair-photos/6f1c2c3e-7b1a-4c2d-8e3f-111111111111/image?access=<64位十六進位>",
    "thumbnailUrl": "https://fileserver.tailbb066f.ts.net:8443/api/repair-photos/6f1c2c3e-7b1a-4c2d-8e3f-111111111111/thumbnail?access=<64位十六進位>",
    "createdAt": "2026-12-15T01:02:03.000Z",
    "by": "王小明"
  }
]
```

`url` 與 `thumbnailUrl` 是絕對網址。`access` 是這張照片自己的 256-bit 權杖，不是管理員金鑰，也不是 UUID。LINE 與 AI 問答把這個網址貼出去之後，手機 Safari 不用帶 `Authorization` 就能打開。閘道只在查詢字串的 `access` 是 64 位十六進位時，才放行 `GET /api/repair-photos/:id/image` 與 `.../thumbnail`；權杖不符回 `404`。網頁裡已登入的裝置也可以走 `GET /api/device-repair-photos/:id/image|thumbnail`（要 device token，不必帶 access）。

照片位元組存在 Postgres 資料表 `repair_photos`（`image` 與 `thumbnail` 都是 BYTEA），和查檢照片同一種做法。資料在既有的 `./data/postgres` 磁碟區。`backup-nas.sh` 的 `pg_dump` 會一起備份。API 容器沒有可寫的檔案磁碟，更新腳本也不會改 `docker-compose.yml`，所以不要另外掛目錄。

### 上傳

`POST /api/repairs/:equipmentId/:repairId/photos`

手機編輯：`POST /api/editor-repairs/:equipmentId/:repairId/photos`（要可編輯的 device token；只讀裝置回 `403`）

可以是一張原始圖片（`Content-Type: image/jpeg`、`image/png`、`image/webp` 或 HEIC），或 `multipart/form-data` 欄位 `file`（可重複，最多 8 張）。HEIC 會先轉成 JPEG。選用標頭：`X-Photo-Id`（UUID v4，不帶就由伺服器產生）、`X-Photo-Source`（例如 `line-<messageId>`，同一筆維修重送不會變成第二張）、`X-Photo-By`（可先 `encodeURIComponent`）。multipart 也可用欄位 `id`、`sourceKey`、`by`。

限制：

| 項目 | 值 |
| --- | --- |
| 單張上傳上限 | 25 MiB（26214400 bytes）。超過回 `413 {"error":"photo_too_large","limitBytes":26214400}`。沒超過就不會因為檔案大被拒絕。 |
| 一次請求 | 最多 8 張。閘道對這條 POST 的 body 上限是 25 MiB × 8 + 1 MiB。其他 API 仍是 2 MB。 |
| 一筆紀錄 | 最多 30 張。超過回 `409 {"error":"repair_photo_limit","limit":30}`。重送同一張（相同 id 或 source key）回 `200`，不計入新張數。 |
| 存檔 | 套用 EXIF 方向後，最長邊 2000 像素以內、JPEG 品質 80、去掉 EXIF。縮圖最長邊 480、品質 70。 |

成功：`200 {"ok":true,"repairPhotoVersion":1,"photos":[...這一筆全部...],"added":[...這次新加上的...]}`

同時上傳會依這筆維修排隊，並用資料列鎖更新 `photos`，不會互相蓋掉。刪除該筆維修時一併刪掉 `repair_photos`。

網頁上傳前會先把最長邊縮到 2000、JPEG 0.8。手機解不開的 HEIC 會把原檔送上（仍受 25 MB 限制），由 NAS 轉換。

## 故障與維修影片

故障和維修紀錄都可以有影片，每筆最多 5 支，每支上限 50 MiB。`GET /api/layout` 的紀錄若有影片，會帶上 `videos` 陣列：

```json
"videos": [{"id": "…", "url": "…/api/repair-videos/<id>/video?access=…", "watchUrl": "…/api/repair-videos/<id>/watch?access=…", "type": "video/mp4", "size": 1234567, "createdAt": "…", "by": "王小明"}]
```

`url` 是影片本身（支援 Range，iPhone 才能播放）；`watchUrl` 是可以直接貼到 LINE 的播放頁。兩個網址都一定要帶正確的 `access`，拿到網址的人就能看。

上傳：`POST /api/repairs/:equipmentId/:repairId/videos`，手機編輯走 `/api/editor-repairs/...`。body 是一支 MP4／MOV 原始檔；標頭與照片相同（`X-Photo-Id`、`X-Photo-Source`、`X-Photo-By`）。成功回 `200 {"ok":true,"repairVideoVersion":1,"videos":[...],"added":[...]}`。

| 狀況 | 回應 |
| --- | --- |
| 超過 50 MiB | `413 video_too_large` |
| 不是影片，或檔案不完整 | `400 invalid_video` |
| 已有 5 支 | `409 repair_video_limit` |

影片原檔存在 Postgres 的 `repair_videos`（API 啟動時自動建立），不轉檔。`PUT` 不會清掉影片，刪除紀錄時一併刪除。`backup-nas.sh` 和更新前的備份都包含影片，備份檔會跟著變大，請留意 NAS 空間。更新完成後 `/api/health` 會有 `repairVideoVersion: 1`，LINE 小助理看到後才開始收影片。

## AI 問答（百麒大腦，這次不改那個專案）

「AI 問答」不在這個專案。它在 [companybrain](https://github.com/bai-qi-laundering/companybrain)：

- 網頁 `POST /api/ai/question`（`backend/app.mjs`）呼叫 `answerQuestion`（`backend/assistant.mjs`）。目前證據只有公司紀錄、待辦與單位，沒有讀設備故障。
- LINE 回覆在 `backend/line.mjs` 的 `handle`。它先用 `stripTextUrls` 拿掉答案裡的網址，再只為公司紀錄附件補上 `查看照片：` 開頭的一行。`cleanLineReply` 只保留符合 `^查看照片：https?://` 的那幾行，其他網址都會被刪掉。

這次上線後，`GET /api/layout` 的 `positions[].repairs[].photos[]` 會有每一張照片的 `url`。`readLayout`（`backend/equipment-repairs.mjs`）會保留完整的 repair 物件，所以 `machine.repairs[].photos` 會在。`publicFromRemote` 只複製固定欄位，目前會丟掉 `photos`。

百麒大腦要另做這些事，才會在回答故障時列出全部照片：

1. 回答機台、故障或維修問題時，用現有的設備客戶端讀 layout，把該筆 `repair.photos` 的每一個 `url` 放進證據。
2. 請模型列出全部連結，不要只留第一張。
3. LINE 必須在 `stripTextUrls` 之後，每一張各加一行 `查看照片：` + url。寫在答案正文裡的網址會被清掉。
4. 若維修頁要顯示照片，`publicFromRemote` 要一併複製 `photos`。

`answerQuestion` 目前拿不到設備客戶端，`app.mjs` 得把設備連線傳進去。這不是小改，所以留在百麒大腦，不放進這次 PR。

## NAS 部署

網頁（`index.html`）合併到 `main` 後由 GitHub Pages 更新。API 在 NAS 上，GitHub 更新不會自動換 NAS 程式。

不需要新的資料庫遷移指令，也不要新增 Docker volume 或環境變數。API 啟動時會自行建立 `repair_photos`。照片跟其他資料一起在 `./data/postgres`。只有公開網址不是 `https://fileserver.tailbb066f.ts.net:8443` 時，才要在 API 環境加 `PUBLIC_BASE_URL`（不要結尾斜線）。

NAS 更新腳本預設下載的是舊的固定提交。這次合併之後，在 DSM 上：

```sh
cd /volume1/docker/equipment-manager
export EQUIPMENT_UPDATE_REF='<合併後 main 的完整 40 碼 SHA>'
sh update-system.sh
```

不要執行 `docker compose down -v`。腳本會下載 `server/server.js`、`server/repair-photos.mjs`、`server/package.json`、`server/package-lock.json` 與 `public-gateway.mjs`，備份資料庫，再重建 API 與閘道。更新完成後，`https://fileserver.tailbb066f.ts.net:8443/api/health` 應有 `repairVersion: 1` 和 `repairPhotoVersion: 1`。

LINE 貼上步驟在 `docs/line-fault-photos.gs` 檔首。
