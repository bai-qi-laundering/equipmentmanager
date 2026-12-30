/**
 * LINE 追蹤提醒：報修隔天未修復、每週未修復故障、每週叫貨未到貨
 * 貼到「百麒特處 LINE webhook」Apps Script 專案（新增一個檔案，例如「Reminders」）。
 *
 * 安裝：
 * 1. Apps Script 左邊「檔案」旁的 ＋ →「指令碼」，取名 Reminders，把這整份貼進去，儲存。
 * 2. 在 Code.gs 的 handleText_ 裡，「綁定報修通知」那一行下面加一行：
 *        if (String(text).trim() === '綁定辦公室通知') { bindOfficeNotify_(event); return; }
 * 3. 專案設定 →「在編輯器中顯示 appsscript.json」打勾，在 oauthScopes 裡加一行：
 *        "https://www.googleapis.com/auth/script.scriptapp"
 * 4. 上方函式選單選 setupReminderTriggers → 執行，照畫面授權。只要執行一次。
 * 5. 部署 → 管理部署 → 鉛筆 → 版本選「新版本」→ 部署（讓「綁定辦公室通知」生效）。
 * 6. 辦公室的人先把小助理加好友，再到維修群組或叫貨群組打「綁定辦公室通知」。
 *    工務沿用「綁定報修通知」的那個人。
 *
 * 會發生什麼（台北時間）：
 * - 每天 09:00：按過「報修」、到隔天還沒「已修復」的故障，私訊報修單給工務。每筆只補發一次，
 *   並在那筆故障的備註寫「隔天未修復，已再私訊報修單」。
 * - 每週一 09:00：所有未修復的故障（待修、處理中）私訊給辦公室和工務；
 *   「LINE叫貨」裡狀態還是「待到貨」的叫貨單私訊給辦公室。沒有的話也會說「目前沒有」。
 * - 想先看結果：函式選單選 previewWeeklyReports → 執行，只寫進「執行記錄」，不會傳出去。
 * - 每則私訊用掉 1 則 LINE 每月免費額度：每週約 3 則，加上隔天未修復的件數。
 */

var REMINDER_HOUR = 9;
var REMINDER_TEXT_LIMIT = 4500;

// ── 綁定辦公室：在維修群組或叫貨群組打「綁定辦公室通知」 ──
function bindOfficeNotify_(event) {
    var source = event.source || {}, userId = source.userId || '';
    var here = source.groupId || source.roomId || '';
    var allowed = [prop_('REPAIR_GROUP_ID'), prop_('STOCK_ORDER_GROUP_ID')].filter(function (id) { return id; });
    if (!here || allowed.indexOf(here) < 0) {
        if (!here) replyText_(event.replyToken, '請到維修群組或叫貨群組打「綁定辦公室通知」。');
        return;
    }
    var say = function (t) { replyForce_(event.replyToken, [{ type: 'text', text: t }]); };
    if (!userId) { say('⚠️ 讀不到你的 LINE 帳號，請把 LINE 更新後再打一次。'); return; }
    var friend = UrlFetchApp.fetch('https://api.line.me/v2/bot/profile/' + encodeURIComponent(userId), {
        headers: { Authorization: 'Bearer ' + prop_('LINE_CHANNEL_ACCESS_TOKEN') }, muteHttpExceptions: true
    });
    if (friend.getResponseCode() !== 200) { say('⚠️ 還不能私訊你。請先把小助理加為好友（沒有封鎖），再打一次「綁定辦公室通知」。'); return; }
    PropertiesService.getScriptProperties().setProperty('OFFICE_NOTIFY_USER_ID', userId);
    say('✅ 之後每週一早上，小助理會私訊 ' + (displayName_(source) || '你') + '：未修復的故障、叫貨未到貨。\n要換人，請新的人在維修群組或叫貨群組打「綁定辦公室通知」。');
}

// ── 只要執行一次：建立每天、每週的排程 ──
function setupReminderTriggers() {
    ScriptApp.getProjectTriggers().forEach(function (t) {
        var fn = t.getHandlerFunction();
        if (fn === 'dailyRepairReminder' || fn === 'weeklyOpenReports') ScriptApp.deleteTrigger(t);
    });
    ScriptApp.newTrigger('dailyRepairReminder').timeBased().everyDays(1).atHour(REMINDER_HOUR).inTimezone('Asia/Taipei').create();
    ScriptApp.newTrigger('weeklyOpenReports').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(REMINDER_HOUR).inTimezone('Asia/Taipei').create();
    console.log('已建立：每天 ' + REMINDER_HOUR + ' 點報修追蹤、每週一 ' + REMINDER_HOUR + ' 點未修復與叫貨報表。'
        + ' 工務：' + (prop_('REPAIR_NOTIFY_USER_ID') ? '已綁定' : '尚未綁定（在維修群組打「綁定報修通知」）')
        + '；辦公室：' + (prop_('OFFICE_NOTIFY_USER_ID') ? '已綁定' : '尚未綁定（在維修群組或叫貨群組打「綁定辦公室通知」）'));
}

// ── 共用 ──
function reminderToday_(now) { return Utilities.formatDate(now || new Date(), 'Asia/Taipei', 'yyyy-MM-dd'); }
function reminderMd_(ymd) { return String(ymd || '').slice(5).replace('-', '/'); }
function reminderDays_(fromYmd, todayYmd) {
    var a = Date.parse(String(fromYmd).slice(0, 10) + 'T00:00:00Z'), b = Date.parse(todayYmd + 'T00:00:00Z');
    return isFinite(a) && isFinite(b) ? Math.max(0, Math.round((b - a) / 86400000)) : null;
}
function reminderLayout_() {
    var res = UrlFetchApp.fetch(equipmentBase_() + '/api/device-layout', {
        method: 'get', headers: { Authorization: 'Bearer ' + prop_('EQUIPMENT_DEVICE_TOKEN') }, muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) throw new Error('設備清單讀取失敗（' + res.getResponseCode() + '）');
    return JSON.parse(res.getContentText()).positions || [];
}
function isOpenFault_(r) {
    if (!r || r.type === '維修') return false;
    return r.status !== '已修復';
}
function reportedText_(notes) {
    return String(notes || '').replace(/不報修/g, '');
}
// 報修那一天：備註裡「MM/dd HH:mm 報修（…）」的日期；沒有就用故障日期。
function reportedOn_(r, today) {
    var m = /(\d{2})\/(\d{2}) \d{2}:\d{2} 報修（/.exec(reportedText_(r.notes));
    if (!m) return String(r.date || '').slice(0, 10);
    var year = Number(today.slice(0, 4));
    var ymd = year + '-' + m[1] + '-' + m[2];
    if (ymd > today) ymd = (year - 1) + '-' + m[1] + '-' + m[2];
    return ymd;
}
function noteValue_(notes, re) { var m = re.exec(String(notes || '')); return m ? m[1] : ''; }
function chunkLines_(title, lines) {
    var out = [], cur = title;
    lines.forEach(function (line) {
        if ((cur + '\n' + line).length > REMINDER_TEXT_LIMIT) { out.push(cur); cur = '（續）' + title; }
        cur += '\n' + line;
    });
    out.push(cur);
    return out.slice(0, 5).map(function (t) { return { type: 'text', text: t }; });
}
function pushTo_(to, messages, label) {
    if (!to) { console.log(label + '：尚未綁定，沒有傳。'); return false; }
    var ok = pushLine_(to, messages);
    console.log(label + '：' + (ok ? '已傳送' : '傳送失敗'));
    return ok;
}

// ── 每天：報修隔天還沒修好，再私訊一次報修單給工務 ──
function dailyRepairReminder() {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(30000)) return;
    try {
        var to = prop_('REPAIR_NOTIFY_USER_ID');
        if (!to) { console.log('工務尚未綁定（在維修群組打「綁定報修通知」），今天不補發報修單。'); return; }
        var today = reminderToday_();
        reminderLayout_().forEach(function (pos) {
            (pos.repairs || []).forEach(function (r) {
                if (!isOpenFault_(r)) return;
                var notes = String(r.notes || '');
                if (!/報修（/.test(reportedText_(notes)) || /隔天未修復/.test(notes)) return;
                var on = reportedOn_(r, today);
                if (!on || on >= today) return;
                var name = String(pos.name || pos.id), taker = noteValue_(notes, /接修（([^）]*)）/);
                var lines = [
                    '日期：' + String(r.date || '').replace(/-/g, '/'), '情形：' + r.issue,
                    '回報人：' + (r.reporter || ''), '報修人：' + noteValue_(reportedText_(notes), /報修（([^）]*)）/),
                    '報修日：' + reminderMd_(on) + '（' + reminderDays_(on, today) + ' 天前）',
                    '狀態：' + (r.status || '待修') + (taker ? '（' + taker + ' 接修）' : '')
                ];
                var card = repairCard_('⏰ 報修隔天仍未修復：' + name, lines, taker ? '修好後請到維修群組按「已修復」' : '請到維修群組按「接修」', []);
                var buttons = videoButtons_(r.videos);
                if (buttons.length) card.contents.footer = { type: 'box', layout: 'vertical', spacing: 'sm', contents: buttons };
                if (!pushTo_(to, [card], '補發報修單 ' + name)) return;
                repairNote_(r, '隔天未修復，已再私訊報修單');
                saveRepairRecord_(String(pos.id), r);
            });
        });
    } finally {
        lock.releaseLock();
    }
}

// ── 每週：未修復故障（辦公室＋工務）、叫貨未到貨（辦公室） ──
function openFaultLines_(positions, today) {
    var rows = [];
    positions.forEach(function (pos) {
        (pos.repairs || []).forEach(function (r) {
            if (!isOpenFault_(r)) return;
            var notes = String(r.notes || ''), reported = /報修（/.test(reportedText_(notes));
            var taker = noteValue_(notes, /接修（([^）]*)）/);
            var days = reminderDays_(r.date, today);
            rows.push({ date: String(r.date || ''), text: String(pos.name || pos.id) + '｜' + reminderMd_(r.date) + ' 起' + (days === null ? '' : ' ' + days + ' 天')
                + '｜' + (r.status || '待修') + (taker ? '（' + taker + ' 接修）' : reported ? '（已報修）' : '（未報修）')
                + '｜' + String(r.issue || '').replace(/\s+/g, ' ').slice(0, 80) });
        });
    });
    rows.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return rows.map(function (row, i) { return (i + 1) + '. ' + row.text; });
}
function pendingOrderLines_(today) {
    var sh = stockBook_().getSheetByName(STOCK_ORDER_SHEET);
    if (!sh || sh.getLastRow() < 2) return [];
    var values = sh.getRange(2, 1, sh.getLastRow() - 1, STOCK_ORDER_HEADERS.length).getValues();
    return values.filter(function (o) { return String(o[7]).trim() === '待到貨'; }).map(function (o) {
        var when = o[1] instanceof Date ? Utilities.formatDate(o[1], 'Asia/Taipei', 'yyyy-MM-dd') : String(o[1] || '').slice(0, 10).replace(/\//g, '-');
        var days = reminderDays_(when, today);
        return { when: when, text: String(o[2]) + ' ' + String(o[5] || o[4]) + '｜' + reminderMd_(when) + ' 叫貨' + (days === null ? '' : '（' + days + ' 天）')
            + '｜叫貨人 ' + String(o[6] || '') + '｜單號 ' + String(o[0]) };
    }).sort(function (a, b) { return a.when < b.when ? -1 : a.when > b.when ? 1 : 0; })
      .map(function (row, i) { return (i + 1) + '. ' + row.text; });
}
function weeklyMessages_(today) {
    var faults = openFaultLines_(reminderLayout_(), today);
    var orders = pendingOrderLines_(today);
    var md = reminderMd_(today);
    return {
        faults: faults.length
            ? chunkLines_('📋 每週未修復故障（' + md + '）共 ' + faults.length + ' 筆', faults.concat(['', '修好後請到維修群組按「已修復」，或到設備網頁改狀態。']))
            : [{ type: 'text', text: '📋 每週未修復故障（' + md + '）\n目前沒有未修復的故障 ✅' }],
        orders: orders.length
            ? chunkLines_('📦 每週叫貨未到貨（' + md + '）共 ' + orders.length + ' 筆', orders.concat(['', '貨到了請在叫貨群組按「已到貨」；不叫了請按「取消叫貨」。']))
            : [{ type: 'text', text: '📦 每週叫貨未到貨（' + md + '）\n目前沒有待到貨的叫貨 ✅' }]
    };
}
function weeklyOpenReports() {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(30000)) return;
    try {
        var msg = weeklyMessages_(reminderToday_());
        var office = prop_('OFFICE_NOTIFY_USER_ID'), works = prop_('REPAIR_NOTIFY_USER_ID');
        if (office) pushTo_(office, msg.faults.slice(0, 3).concat(msg.orders.slice(0, 2)), '辦公室週報');
        else console.log('辦公室尚未綁定（在維修群組或叫貨群組打「綁定辦公室通知」），沒有傳。');
        if (works && works !== office) pushTo_(works, msg.faults, '工務週報');
        else if (!works) console.log('工務尚未綁定（在維修群組打「綁定報修通知」），沒有傳。');
    } finally {
        lock.releaseLock();
    }
}
// 先看內容：只寫進執行記錄，不會傳出去。
function previewWeeklyReports() {
    var msg = weeklyMessages_(reminderToday_());
    msg.faults.concat(msg.orders).forEach(function (m) { console.log(m.text); });
}
