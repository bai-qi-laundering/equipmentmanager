/**
 * LINE 故障照片 — 貼到現有 Apps Script 專案
 *
 * 這份檔案不要整份覆蓋你的專案。請照下面做：
 *
 * 1. 不要新增或修改 prop_、replyText_、displayName_、seenEvent_、markEvent_、doPost。
 *    LINE channel access token 仍只放在指令碼屬性，用 prop_('LINE_CHANNEL_ACCESS_TOKEN') 讀取。
 *    不要把 token 寫進程式，也不要寫進日誌。
 * 2. 指令碼屬性要有 EQUIPMENT_DEVICE_TOKEN（可編輯的 device token，跟現在回報故障同一把）。
 *    公開網址若不是預設值，再加 EQUIPMENT_API_BASE（不要結尾斜線）。
 *    預設是 https://fileserver.tailbb066f.ts.net:8443
 * 3. 刪掉舊的 handleEvent_，改貼本檔從 scoreMachine_ 開始到檔尾的函式。
 *    你的 doPost 只要繼續對每個 event 呼叫 handleEvent_ 即可。
 * 4. handleOtherText_(event, text) 與 handlePostback_(event) 是空殼。
 *    把你原本的「特處」文字處理貼進 handleOtherText_，把取消／postback 貼進 handlePostback_。
 *    若這兩個名字你已經有了，刪掉本檔最後的空殼，保留你的版本。
 *    失敗時請 throw，成功路徑若原本沒有 markEvent_(event)，請在你貼上的程式最後補上，避免 LINE 一直重送。
 * 5. 部署：Apps Script「部署」→「管理部署」→ 鉛筆 → 版本選「新版本」→ 部署。
 *    網頁應用程式必須以「我」的身分執行，且 doPost 的網址就是 LINE webhook。
 * 6. 機台判斷與 server/line-fault-match.mjs 相同。若你原本的對機器比較準，可以留著你的判斷，
 *    但成功 POST 之後一定要呼叫 rememberFault_(scope, equipmentId, repairId)，
 *    scope 用 faultScope_(event.source)。否則照片對不到這一筆。
 *
 * 行為：
 * - 文字以「故障」開頭：建立待修故障，回 ✅ 已記錄故障（待修）。同一則 webhook 重試會沿用同一個維修 id。
 * - 圖片是分開的事件。同一人、同一個群組或聊天室，10 分鐘內最近一筆故障會收到這些照片。
 * - 先傳照片、10 分鐘內再傳故障文字：照片先靜默暫存，故障建立後再掛上。
 * - 群組裡對不到這個人的照片（沒有 userId，或 10 分鐘內沒有他的故障、也不是先傳照片）：不回覆。
 * - 多選照片是 message.imageSet {id,index,total}，可能同時進來。只用 LockService 保護快取的讀改寫，
 *   下載與上傳不佔著鎖。同一組只回一次，例如 ✅ 已加入照片 5 張。不會每張都回。
 * - 單張沒有 imageSet：回 ✅ 已加入照片 1 張。
 * - 來源鍵 line-<messageId>，NAS 重送不會變成第二張。一筆最多 30 張。
 */

var FAULT_WINDOW_MS = 10 * 60 * 1000;
var FAULT_SET_WAIT_MS = 8000;

function apiBase_() {
  return String(prop_('EQUIPMENT_API_BASE') || 'https://fileserver.tailbb066f.ts.net:8443').replace(/\/$/, '');
}
function faultCache_() { return CacheService.getScriptCache(); }
function faultKey_(parts) {
  return parts.map(function (part) { return String(part || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80); }).join('_').slice(0, 220);
}
function readJson_(key) {
  var raw = faultCache_().get(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (error) { return null; }
}
function writeJson_(key, value) { faultCache_().put(key, JSON.stringify(value), 600); }
function withFaultLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function taipeiToday_() { return Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd'); }

function faultScope_(source) {
  var user = String(source && source.userId || '');
  if (!user) return '';
  return faultKey_([source.groupId || source.roomId || 'direct', user]);
}
function recentFault_(scope) {
  var row = readJson_(faultKey_(['recent', scope]));
  if (!row || Date.now() - Number(row.at || 0) > FAULT_WINDOW_MS) return null;
  return row;
}
function rememberFault_(scope, equipmentId, repairId) {
  if (!scope) return;
  withFaultLock_(function () {
    writeJson_(faultKey_(['recent', scope]), { equipmentId: equipmentId, repairId: repairId, at: Date.now() });
  });
}
function bufferImage_(scope, item) {
  withFaultLock_(function () {
    var key = faultKey_(['pending', scope]);
    var row = readJson_(key) || { items: [] };
    var items = (row.items || []).filter(function (entry) {
      return entry && entry.id !== item.id && Date.now() - Number(entry.at || 0) <= FAULT_WINDOW_MS;
    });
    items.push(item);
    writeJson_(key, { items: items.slice(-30) });
  });
}
function takePending_(scope) {
  return withFaultLock_(function () {
    var key = faultKey_(['pending', scope]);
    var row = readJson_(key) || { items: [] };
    var fresh = (row.items || []).filter(function (entry) { return entry && Date.now() - Number(entry.at || 0) <= FAULT_WINDOW_MS; });
    faultCache_().remove(key);
    return fresh;
  });
}
function restorePending_(scope, items) {
  if (!items.length) return;
  withFaultLock_(function () {
    var key = faultKey_(['pending', scope]);
    var row = readJson_(key) || { items: [] };
    var seen = {};
    var merged = (row.items || []).concat(items).filter(function (entry) {
      if (!entry || seen[entry.id]) return false;
      seen[entry.id] = true;
      return true;
    });
    writeJson_(key, { items: merged.slice(-30) });
  });
}
function recordSet_(setId, index, total) {
  return withFaultLock_(function () {
    var key = faultKey_(['set', setId]);
    var state = readJson_(key) || { count: 0, total: Number(total) || 0, seen: {}, replied: false };
    var mark = String(index);
    if (!state.seen[mark]) { state.seen[mark] = true; state.count++; }
    if (total) state.total = Number(total);
    writeJson_(key, state);
    return state;
  });
}
function readSet_(setId) { return readJson_(faultKey_(['set', setId])); }
function claimSetReply_(setId) {
  return withFaultLock_(function () {
    var key = faultKey_(['set', setId]);
    var state = readJson_(key);
    if (!state || state.replied) return null;
    state.replied = true;
    writeJson_(key, state);
    return state;
  });
}

function hasTag_(text, tag) {
  return new RegExp('(?:^|[^\\d])#' + tag.slice(1) + '(?!\\d)').test(text);
}
function scoreMachine_(text, machine) {
  var name = String(machine && machine.name || '').trim();
  var id = String(machine && machine.id || '').trim();
  var score = 0;
  if (name && text.indexOf(name) >= 0) score += name.length >= 5 ? 100 + name.length : 20 + name.length;
  else {
    var bare = name.replace(/\s*#\d+.*$/, '').trim();
    if (bare && bare !== name && bare.length >= 2 && text.indexOf(bare) >= 0) score += bare.length >= 4 ? 40 + bare.length : 12 + bare.length;
  }
  (name.match(/#\d+/g) || []).forEach(function (tag) { if (hasTag_(text, tag)) score += 80; });
  if (id && text.indexOf(id) >= 0) score += 60;
  return score;
}
function pickMachine_(text, machines) {
  var ranked = (machines || []).map(function (machine) { return { machine: machine, score: scoreMachine_(text, machine) }; })
    .filter(function (row) { return row.score > 0; })
    .sort(function (a, b) { return b.score - a.score || String(b.machine.name || '').length - String(a.machine.name || '').length; });
  if (!ranked.length) return { status: 'none', options: [] };
  if (ranked.length > 1 && ranked[0].score - ranked[1].score <= 15) return { status: 'ambiguous', options: ranked.slice(0, 4).map(function (row) { return row.machine; }) };
  return { status: 'one', machine: ranked[0].machine, options: [ranked[0].machine] };
}
function parseFaultDate_(text, today) {
  var iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso && Number(iso[2]) >= 1 && Number(iso[2]) <= 12 && Number(iso[3]) >= 1 && Number(iso[3]) <= 31) {
    var date = iso[1] + '-' + iso[2] + '-' + iso[3];
    return { date: date > today ? today : date, raw: iso[0] };
  }
  var md = /(^|[^\d])(\d{1,2})\/(\d{1,2})(?!\d)/.exec(text);
  if (md && Number(md[2]) >= 1 && Number(md[2]) <= 12 && Number(md[3]) >= 1 && Number(md[3]) <= 31) {
    var year = Number(String(today).slice(0, 4));
    var month = ('0' + md[2]).slice(-2), day = ('0' + md[3]).slice(-2);
    var picked = year + '-' + month + '-' + day;
    if (picked > today) picked = (year - 1) + '-' + month + '-' + day;
    return { date: picked, raw: md[2] + '/' + md[3] };
  }
  return { date: today, raw: '' };
}
function faultIssue_(text, machine, dateRaw) {
  var rest = String(text || '').replace(/^\s*故障\s*/, '');
  var name = String(machine && machine.name || '');
  if (dateRaw) rest = rest.replace(dateRaw, ' ');
  if (name && rest.indexOf(name) >= 0) rest = rest.replace(name, ' ');
  else {
    var bare = name.replace(/\s*#\d+.*$/, '').trim();
    if (bare && bare.length >= 4 && rest.indexOf(bare) >= 0) rest = rest.replace(bare, ' ');
  }
  (name.match(/#\d+/g) || []).forEach(function (tag) { rest = rest.replace(tag, ' '); });
  if (machine && machine.id) rest = rest.replace(machine.id, ' ');
  rest = rest.replace(/\s+/g, ' ').trim();
  return rest || '（LINE 回報）';
}
function parseFaultText_(text, machines, today) {
  var picked = pickMachine_(text, machines);
  var when = parseFaultDate_(text, today);
  if (picked.status !== 'one') return { status: picked.status, options: picked.options, date: when.date };
  return { status: 'one', machine: picked.machine, date: when.date, issue: faultIssue_(text, picked.machine, when.raw) };
}

function equipmentLayout_() {
  var res = UrlFetchApp.fetch(apiBase_() + '/api/device-layout', {
    method: 'get',
    headers: { Authorization: 'Bearer ' + prop_('EQUIPMENT_DEVICE_TOKEN') },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('layout ' + res.getResponseCode());
  var body = JSON.parse(res.getContentText() || '{}');
  return Array.isArray(body.positions) ? body.positions : [];
}
function postFault_(equipmentId, record) {
  var res = UrlFetchApp.fetch(apiBase_() + '/api/editor-repairs/' + encodeURIComponent(equipmentId), {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(record),
    headers: { Authorization: 'Bearer ' + prop_('EQUIPMENT_DEVICE_TOKEN') },
    muteHttpExceptions: true
  });
  return res.getResponseCode();
}
function lineImage_(messageId) {
  var res = UrlFetchApp.fetch('https://api-data.line.me/v2/bot/message/' + encodeURIComponent(messageId) + '/content', {
    method: 'get',
    headers: { Authorization: 'Bearer ' + prop_('LINE_CHANNEL_ACCESS_TOKEN') },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('line image ' + res.getResponseCode());
  var type = String((res.getHeaders()['Content-Type'] || res.getHeaders()['content-type'] || 'image/jpeg')).split(';')[0];
  return { bytes: res.getContent(), type: type };
}
function uploadFaultPhoto_(equipmentId, repairId, messageId, bytes, type, byName) {
  var res = UrlFetchApp.fetch(apiBase_() + '/api/editor-repairs/' + encodeURIComponent(equipmentId) + '/' + encodeURIComponent(repairId) + '/photos', {
    method: 'post',
    contentType: type || 'image/jpeg',
    payload: bytes,
    headers: {
      Authorization: 'Bearer ' + prop_('EQUIPMENT_DEVICE_TOKEN'),
      'X-Photo-Source': 'line-' + messageId,
      'X-Photo-By': encodeURIComponent(byName || '')
    },
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  var body = {};
  try { body = JSON.parse(res.getContentText() || '{}'); } catch (error) {}
  if (code === 200 && body.ok) return body;
  var failure = new Error('upload ' + code + ' ' + (body.error || ''));
  failure.code = code;
  failure.detail = body.error || '';
  throw failure;
}
function replyForSet_(replyToken, setId, index, total, wait) {
  var state = readSet_(setId) || { count: 0, total: Number(total) || 0 };
  var wanted = Number(total || state.total || 0);
  if (wanted && Number(index) !== wanted && state.count < wanted) return;
  var started = Date.now();
  while (wait && wanted && state.count < wanted && Date.now() - started < FAULT_SET_WAIT_MS) {
    Utilities.sleep(400);
    state = readSet_(setId) || state;
  }
  var claimed = claimSetReply_(setId);
  if (claimed) replyText_(replyToken, '✅ 已加入照片 ' + claimed.count + ' 張');
}
function attachPending_(event, scope, equipmentId, repairId) {
  var items = takePending_(scope);
  var failed = [];
  var singles = 0;
  var sets = {};
  var full = false;
  items.forEach(function (item) {
    try {
      var image = lineImage_(item.id);
      uploadFaultPhoto_(equipmentId, repairId, item.id, image.bytes, image.type, displayName_(event.source || {}));
      if (item.setId) {
        recordSet_(item.setId, item.index || 1, item.total || 0);
        sets[item.setId] = { total: Number(item.total) || (sets[item.setId] && sets[item.setId].total) || 0 };
      } else singles++;
    } catch (error) {
      if (error.detail === 'repair_photo_limit') full = true;
      else failed.push(item);
    }
  });
  Object.keys(sets).forEach(function (setId) {
    var total = sets[setId].total || (readSet_(setId) || {}).count || 1;
    replyForSet_(event.replyToken, setId, total, total, true);
  });
  if (singles) replyText_(event.replyToken, '✅ 已加入照片 ' + singles + ' 張');
  if (full && !singles && !Object.keys(sets).length) replyText_(event.replyToken, '這筆故障的照片已滿（30 張）');
  if (failed.length) { restorePending_(scope, failed); throw new Error('pending photos'); }
}

function handleFaultImage_(event) {
  var message = event.message || {};
  var source = event.source || {};
  var scope = faultScope_(source);
  if (!scope) { markEvent_(event); return; }
  var set = message.imageSet || null;
  var recent = recentFault_(scope);
  if (!recent) {
    bufferImage_(scope, { id: message.id, setId: set && set.id || '', index: set ? Number(set.index) : 0, total: set ? Number(set.total) : 0, at: Date.now() });
    markEvent_(event);
    return;
  }
  try {
    var image = lineImage_(message.id);
    uploadFaultPhoto_(recent.equipmentId, recent.repairId, message.id, image.bytes, image.type, displayName_(source));
  } catch (error) {
    if (error.detail === 'repair_photo_limit') { replyText_(event.replyToken, '這筆故障的照片已滿（30 張）'); markEvent_(event); return; }
    return;
  }
  if (!set || !set.id) replyText_(event.replyToken, '✅ 已加入照片 1 張');
  else { recordSet_(set.id, set.index, set.total); replyForSet_(event.replyToken, set.id, set.index, set.total, true); }
  markEvent_(event);
}
function handleFaultText_(event, text) {
  var source = event.source || {};
  var scope = faultScope_(source);
  var draftKey = faultKey_(['draft', event.webhookEventId]);
  var draft = readJson_(draftKey);
  if (!draft) {
    var parsed = parseFaultText_(text, equipmentLayout_(), taipeiToday_());
    if (parsed.status === 'none') { replyText_(event.replyToken, '找不到這台機器，請用機台上的名稱再傳一次，例如：故障 N5 摺疊有問題'); markEvent_(event); return; }
    if (parsed.status === 'ambiguous') { replyText_(event.replyToken, '請再指定一台機器：' + parsed.options.map(function (machine) { return machine.name; }).join('、')); markEvent_(event); return; }
    draft = {
      equipmentId: parsed.machine.id,
      record: {
        id: Utilities.getUuid().toLowerCase(),
        type: '故障', status: '待修', date: parsed.date, issue: parsed.issue,
        reporter: displayName_(source), recorder: displayName_(source),
        parts: '', notes: 'LINE 回報', vendor: '', cost: null, currency: 'TWD',
        createdAt: new Date().toISOString()
      }
    };
    writeJson_(draftKey, draft);
  }
  var code = postFault_(draft.equipmentId, draft.record);
  if (code !== 200) {
    if (code === 409) { replyText_(event.replyToken, '這則故障沒有寫入，請換一種說法再傳一次'); markEvent_(event); }
    return;
  }
  if (scope) rememberFault_(scope, draft.equipmentId, draft.record.id);
  var ackedKey = faultKey_(['acked', event.webhookEventId]);
  if (!readJson_(ackedKey)) { replyText_(event.replyToken, '✅ 已記錄故障（待修）'); writeJson_(ackedKey, { at: Date.now() }); }
  if (scope) attachPending_(event, scope, draft.equipmentId, draft.record.id);
  markEvent_(event);
}

function handleEvent_(event) {
  if (!event || seenEvent_(event)) return;
  if (event.type === 'postback') { handlePostback_(event); return; }
  if (event.type !== 'message' || !event.message) return;
  if (event.message.type === 'image') { handleFaultImage_(event); return; }
  if (event.message.type !== 'text') return;
  var text = String(event.message.text || '').trim();
  if (text.indexOf('故障') === 0) { handleFaultText_(event, text); return; }
  handleOtherText_(event, text);
}

// 若你已經有這兩個函式，刪掉下面兩段，保留你原本的特處與取消／postback。
function handleOtherText_(event, text) {}
function handlePostback_(event) {}
