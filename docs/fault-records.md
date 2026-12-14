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

`POST` 會把送來的 JSON 原樣存起來。同一個 `id` 再送一次、內容完全相同，回 `200`（可安全重試）。內容不同回 `409`，`error` 是 `repair_id_conflict`。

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

用整份 JSON 取代該筆。路徑上的 id 必須等於 JSON 的 `id`。這不會搬到別台機器。請帶上原來的 `createdAt`、`vendor`、`parts`、`notes`、`recorder`、`cost`、`currency`，再改要改的欄位，並加上 `updatedAt`。

成功：`200 {"ok":true,"id":"<id>","repairVersion":1,"repair":{...送出的內容...}}`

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

## NAS 部署

網頁（`index.html`）合併到 `main` 後由 GitHub Pages 更新。API 在 NAS 上，GitHub 更新不會自動換 NAS 程式。

資料表不用遷移。`equipment_repairs.data` 本來就是 JSON，新欄位直接寫進同一筆。健康檢查仍是 `repairVersion: 1`。

NAS 更新腳本預設下載的是舊的固定提交。這次合併之後，在 DSM 排程裡、`sh update-system.sh` 之前加上合併後 `main` 的完整 SHA（40 碼）：

```sh
export EQUIPMENT_UPDATE_REF='<main 的完整提交 SHA>'
```

腳本會下載 `server/server.js` 與 `public-gateway.mjs`（閘道要放行 `DELETE`，手機編輯要放行對應的 `PUT`／`DELETE`）。不要執行 `docker compose down -v`。更新完成後，`https://fileserver.tailbb066f.ts.net:8443/api/health` 仍應有 `repairVersion: 1`。
