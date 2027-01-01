/* 智慧收尾用量 → 設備看板。
 * 只讀取智慧收尾的資料，不寫入 NAS，也不改智慧收尾的讀數。
 * 警示標準和 resourceusage 網頁的 ALERT_RULES、小助理週報 UsageReport.gs 的 USAGE_RULES 相同；要改時三邊一起改。
 */
(function () {
'use strict';
var USAGE_API = 'https://script.google.com/macros/s/AKfycbwG9LD9FeEgm8CH2zum0XYQRRqj9X1Hgf3CfBsj5rdUb_mH1RkI9gq-g4WmpnLTZMJ3vQ/exec';
var USAGE_FIRST_MONTH = '2026-09';
var USAGE_RULES = {
    peak: { gas: [61, 66], boiler: 0.83, soft: [9.5, 13.5], meng: 15 },     // 週日、週一
    normal: { gas: [69, 73], boiler: 0.93, soft: [9, 15.5], meng: 15.8 },   // 週二～週六
    water: [25, 35], tank: [3, 18], piece: [0.65, 1.5], total: [0.75, 1.35],
    lowPieces: 15000, lowRelax: 1.1, weekUp: 10                             // 每千件比前一週多 10% 以上就提醒
};
var USAGE_MACHINES = [
    { key: 'B_ICC平燙機用量', name: 'ICC 平燙機', must: true }, { key: 'B_TF-30K用量', name: 'TF-30K', must: true },
    { key: 'B_TB-30K用量', name: 'TB-30K', must: false }, { key: 'B_TB-60K用量', name: 'TB-60K', must: true },
    { key: 'B_TB-80K用量', name: 'TB-80K', must: true }, { key: 'B_撐開機用量', name: '撐開機', must: true }
];
var USAGE_METERS = [['gas1', '瓦斯1'], ['gas2', '瓦斯2'], ['boiler1', '蒸氣高燃鍋爐'], ['boiler2', '蒸氣鍋爐2'], ['water', '大支自來水'],
    ['water_s', '小支自來水'], ['soft', '大支軟水 A'], ['tank', '小支軟水 A/B'], ['meng', '錳砂']];

// ── 日期 ──
function usageAdd_(ymd, days) { return new Date(Date.parse(ymd + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10); }
function usageWday_(ymd) { return new Date(ymd + 'T00:00:00Z').getUTCDay(); }
function usageMd_(ymd) { return Number(ymd.slice(5, 7)) + '/' + Number(ymd.slice(8)); }
function usageMdw_(ymd) { return usageMd_(ymd) + '（' + '日一二三四五六'[usageWday_(ymd)] + '）'; }
function usagePrevMonth_(month) { return usageAdd_(month + '-01', -1).slice(0, 7); }

// ── 算一天的用量和警示，規則和網頁總表一樣 ──
function usageText_(data, key) {
    var v = data[key];
    v = v === undefined || v === null ? '' : String(v).trim().replace(/^'/, '');
    return v.indexOf('跑位') >= 0 ? '' : v;
}
function usageNum_(data, key) { var v = parseFloat(usageText_(data, key)); return isNaN(v) ? null : v; }
function usageMins_(data, key) {
    var s = usageText_(data, key).replace(/：/g, ':');
    if (!s) return null;
    if (s.indexOf('.') >= 0) s = s.replace('.', ':');
    var p = s.split(':'), m = parseInt(p[1], 10) || 0;
    return (parseInt(p[0], 10) || 0) * 60 + (m >= 60 ? Math.round(m * 0.6) : m); // 60 以上當成小數，和網頁一樣
}
function usagePieces_(data, key) {
    var s = usageText_(data, key);
    if (s === '' || s === '-') return null;
    var icc = /平:([\d.]+)[\s\S]*枕:([\d.]+)/.exec(s);
    if (icc) return Number(icc[1]) + Number(icc[2]);
    return isFinite(Number(s)) ? Number(s) : null;
}
function usageTank_(data, side, i) {
    var cs = usageText_(data, 'soft_ab_' + side + '_' + i), ns = usageText_(data, 'soft_ab_' + side + '_' + (i + 1));
    var sw = usageText_(data, 'soft_ab_swap_' + side + '_' + (i + 1));
    if (cs === '' || ns === '') return null;
    var c = Number(cs), n = Number(ns);
    if (!(c >= 0 && c <= 12 && n >= 0 && n <= 12)) return null;
    var use = c - n;
    if (sw !== '') {
        var times = Number(sw);
        if (times < 0 || times % 1 !== 0) return null;
        use += times * 12;
        if (use < 0) return null;
    } else if (use < 0) use += 12;
    return Math.round(use * 100) / 100;
}
function usageMedian_(list) {
    var a = list.slice().sort(function (x, y) { return x - y; }), k = a.length >> 1;
    return a.length % 2 ? a[k] : (a[k - 1] + a[k]) / 2;
}
function usageTotal_(data, i) {
    var sum = 0;
    for (var k = 0; k < USAGE_MACHINES.length; k++) {
        var n = usagePieces_(data, USAGE_MACHINES[k].key + '_' + i);
        if (n === null && USAGE_MACHINES[k].must) return null;
        sum += n || 0;
    }
    return sum;
}
// 前 8 個同類型日子的中間值（週日、一比週日、一），只看當月和上個月；不到 4 天就不比較
function usageUsual_(months, ymd, pick) {
    var first = usagePrevMonth_(ymd.slice(0, 7)) + '-01', peak = usageWday_(ymd) <= 1, list = [];
    for (var d = usageAdd_(ymd, -1); d >= first && list.length < 8; d = usageAdd_(d, -1)) {
        if ((usageWday_(d) <= 1) !== peak) continue;
        var n = pick(months[d.slice(0, 7)] || {}, Number(d.slice(8)) - 1);
        if (n !== null) list.push(n);
    }
    return list.length < 4 ? null : usageMedian_(list);
}
function usageDay_(months, ymd) {
    var data = months[ymd.slice(0, 7)] || {}, i = Number(ymd.slice(8)) - 1;
    var peak = usageWday_(ymd) <= 1, rule = peak ? USAGE_RULES.peak : USAGE_RULES.normal;
    var day = { date: ymd, use: {}, machines: {}, missing: [], alerts: [] }, use = day.use;
    var add = function (item, level, text) { day.alerts.push({ date: ymd, item: item, level: level, text: text }); };
    var diff = function (id) {
        var a = usageNum_(data, i === 0 ? id + '_prev' : id + '_' + (i - 1)), b = usageNum_(data, id + '_' + i);
        return a === null || b === null ? null : b - a;
    };
    use.gas1 = diff('gas1'); use.gas2 = diff('gas2'); use.water = diff('water_l'); use.water_s = diff('water_s'); use.soft = diff('soft_a'); use.meng = diff('meng');
    var s = usageMins_(data, 'boiler1_s_' + i), e = usageMins_(data, 'boiler1_e_' + i);
    use.boiler1 = s === null || e === null ? null : e - s;
    var parts = ['low', 'mid', 'high'].map(function (k) { return usageMins_(data, 'boiler2_' + k + '_' + i); });
    use.boiler2 = parts.indexOf(null) >= 0 ? null : parts[0] + parts[1] + parts[2];
    var a = usageTank_(data, 'a', i), b = usageTank_(data, 'b', i);
    use.tank = a === null || b === null ? null : Math.round((a + b) * 100) / 100;

    USAGE_METERS.forEach(function (m) {
        if (use[m[0]] === null) day.missing.push(m[1]);
        else if (use[m[0]] < 0) { add(m[1], 'red', '讀數比前一次小，可能抄錯'); use[m[0]] = null; }
    });
    USAGE_MACHINES.forEach(function (m) {
        day.machines[m.name] = usagePieces_(data, m.key + '_' + i);
        if (day.machines[m.name] === null && m.must) day.missing.push(m.name + ' 件數');
    });
    day.pieces = usageTotal_(data, i);
    use.gas = use.gas1 === null || use.gas2 === null ? null : use.gas1 + use.gas2;
    use.boiler = use.boiler1 === null || use.boiler2 === null ? null : (use.boiler1 + use.boiler2) / 60;

    var W = USAGE_RULES.water, T = USAGE_RULES.tank;
    if (use.water !== null && use.water > W[0]) {
        var red = use.water > W[1];
        add('大支自來水', red ? 'red' : 'yellow', '用了 ' + +use.water.toFixed(2) + '，超過 ' + W[red ? 1 : 0]);
    }
    if (use.tank !== null && use.tank < T[0]) add('小支軟水 A/B', 'yellow', '用了 ' + use.tank + ' 升，低於 ' + T[0]);
    if (use.tank !== null && use.tank > T[1]) add('小支軟水 A/B', 'yellow', '用了 ' + use.tank + ' 升，超過 ' + T[1]);

    if (day.pieces) {
        var k = day.pieces / 1000, relax = day.pieces < USAGE_RULES.lowPieces ? USAGE_RULES.lowRelax : 1;
        if (use.gas !== null) {
            var g = use.gas / k, gy = rule.gas[0] * relax, gr = rule.gas[1] * relax;
            if (g > gy) add('瓦斯', g > gr ? 'red' : 'yellow', '每千件 ' + g.toFixed(1) + '，超過 ' + (g > gr ? gr : gy).toFixed(1));
        }
        if (use.boiler !== null && use.boiler / k > rule.boiler * relax) add('鍋爐', 'yellow', '每千件 ' + (use.boiler / k).toFixed(2) + ' 小時，超過 ' + (rule.boiler * relax).toFixed(2));
        if (use.soft !== null) {
            var w = use.soft / k;
            if (w < rule.soft[0]) add('大支軟水 A', 'yellow', '每千件 ' + w.toFixed(1) + '，低於 ' + rule.soft[0] + '，請確認讀數');
            if (w > rule.soft[1]) add('大支軟水 A', 'yellow', '每千件 ' + w.toFixed(1) + '，超過 ' + rule.soft[1]);
        }
        if (use.meng !== null && use.meng / k > rule.meng) add('錳砂', 'yellow', '每千件 ' + (use.meng / k).toFixed(1) + '，超過 ' + rule.meng);
    }
    var check = function (name, n, pick, lim) {
        var usual = n === null ? null : usageUsual_(months, ymd, pick);
        if (!usual) return;
        var r = n / usual;
        if (r >= lim[0] && r <= lim[1]) return;
        add(name, 'yellow', usageComma_(n) + ' 件，比平常' + (r < 1 ? '少' : '多') + ' ' + Math.round(Math.abs(r - 1) * 100) + '%');
    };
    USAGE_MACHINES.forEach(function (m) { check(m.name + ' 件數', day.machines[m.name], function (x, j) { return usagePieces_(x, m.key + '_' + j); }, USAGE_RULES.piece); });
    check('總件數', day.pieces, usageTotal_, USAGE_RULES.total);
    return day;
}
function usageComma_(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

// ── 設備編號 → 智慧收尾的項目 ──
var PIECES = { 'ICC-01': 'ICC 平燙機', '30K-01': 'TF-30K', '60K-01': 'TB-60K', '80K-01': 'TB-80K', 'SMF-01': '撐開機' };
var CARDS = {
    'MANG-01': { title: '錳砂用量', main: 'meng', items: ['錳砂'], limit: 'meng' },
    'WATER-01': { title: '大支自來水', main: 'water', items: ['大支自來水', '小支自來水', '大支軟水 A', '小支軟水 A/B'],
        rows: [['大支自來水', 'water', ''], ['小支自來水', 'water_s', ''], ['大支軟水 A', 'soft', ''], ['小支軟水 A/B', 'tank', ' 升']] },
    'BOILER-01': { title: '蒸氣高燃鍋爐運轉', main: 'boiler1', hours: true, items: ['鍋爐', '蒸氣高燃鍋爐'], limit: 'boiler' },
    'BOILER-02': { title: '蒸氣鍋爐2 運轉', main: 'boiler2', hours: true, items: ['鍋爐', '蒸氣鍋爐2'], limit: 'boiler' },
    ALL: { title: '瓦斯1＋瓦斯2', main: 'gas', items: ['瓦斯', '瓦斯1', '瓦斯2'], rows: [['瓦斯1', 'gas1', ''], ['瓦斯2', 'gas2', '']], limit: 'gas' },
    TOTAL: { title: '全廠總件數', main: 'pieces', items: ['總件數'] }
};
Object.keys(PIECES).forEach(function (id) { CARDS[id] = { title: PIECES[id] + ' 件數', main: 'machine', machine: PIECES[id], items: [PIECES[id] + ' 件數'] }; });

// ── 讀資料：打開有用量的設備時才讀，10 分鐘內不重讀 ──
var TTL = 10 * 60000, RETRY = 60000;
var state = { days: null, months: null, at: 0, failedAt: 0, loading: null };
function today() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
function changed() { window.dispatchEvent(new Event('usage-cards-updated')); renderOverview(); }
function fetchMonth(month) {
    return fetch(USAGE_API + '?month=' + month, { signal: AbortSignal.timeout(30000) }).then(function (r) {
        if (!r.ok) throw Error('HTTP ' + r.status);
        return r.json();
    }).then(function (d) { if (!d || typeof d !== 'object' || Array.isArray(d) || d.error) throw Error('bad_data'); return d; });
}
function load(force) {
    var now = Date.now();
    if (state.loading || (!force && (now - state.at < TTL || now - state.failedAt < RETRY))) return;
    var end = today(), list = [], last = end.slice(0, 7);
    for (var m = usagePrevMonth_(usageAdd_(end, -14).slice(0, 7)); m <= last; m = usageAdd_(m + '-28', 7).slice(0, 7)) if (m >= USAGE_FIRST_MONTH) list.push(m);
    state.loading = Promise.all(list.map(fetchMonth)).then(function (data) {
        var months = {}, days = [];
        list.forEach(function (m, i) { months[m] = data[i]; });
        for (var i = 20; i >= 0; i--) { var d = usageAdd_(end, -i); if (months[d.slice(0, 7)]) days.push(usageDay_(months, d)); }
        state.days = days; state.months = months; state.at = Date.now(); state.failedAt = 0;
    }).catch(function (e) { console.warn('usage load failed', e); state.failedAt = Date.now(); })
        .then(function () { state.loading = null; changed(); });
}

// ── 畫面 ──
function value(c, d) { return c.main === 'machine' ? d.machines[c.machine] : c.main === 'pieces' ? d.pieces : d.use[c.main]; }
function alertsOf(c, d) { return d.alerts.filter(function (a) { return c.items.indexOf(a.item) >= 0; }); }
function level(list) { return list.some(function (a) { return a.level === 'red'; }) ? 'red' : list.length ? 'yellow' : ''; }
function num(c, v) { return v === null || v === undefined ? '未填' : c.hours ? (v / 60).toFixed(1) + ' 小時' : usageComma_(v) + (c.main === 'machine' || c.main === 'pieces' ? ' 件' : ''); }
function short(c, v) { return v === null || v === undefined ? '—' : c.hours ? (v / 60).toFixed(1) : v >= 1000 ? (v / 1000).toFixed(1) + '千' : String(Math.round(v)); }
function row(a, b, lv) { return '<div class="usage-row"' + (lv ? ' data-level="' + lv + '"' : '') + '><span>' + a + '</span><b>' + b + '</b></div>'; }
function shell(inner) { return '<section class="dash-card usage-card"><h3>用量 <small>智慧收尾</small></h3>' + inner + '</section>'; }
function body(c) {
    if (!state.days) return state.failedAt && !state.loading
        ? '<p class="usage-note">用量讀取失敗。<button type="button" class="dash-mini" data-usage-retry>再試一次</button></p>'
        : '<p class="usage-note">正在讀取用量…</p>';
    var days = state.days, k = days.length - 1;
    while (k >= 0 && value(c, days[k]) === null && !alertsOf(c, days[k]).length) k--;
    if (k < 0) return '<p class="usage-note">近 3 週沒有資料</p>';
    var d = days[k], v = value(c, d), list = alertsOf(c, d), lv = level(list), week = days.slice(Math.max(0, k - 6), k + 1), out = '';
    out += '<div class="usage-top"><span>' + usageMdw_(d.date) + c.title + '</span><em data-level="' + (lv || 'ok') + '">' + (lv === 'red' ? '異常' : lv ? '要注意' : '正常') + '</em></div>';
    out += '<div class="usage-num">' + num(c, v) + '</div>';
    list.forEach(function (a) { out += '<p class="usage-alert" data-level="' + a.level + '">' + (c.items.length > 1 ? a.item + '：' : '') + a.text + '</p>'; });
    if (c.main === 'machine' || c.main === 'pieces') {
        var key = c.machine && USAGE_MACHINES.filter(function (m) { return m.name === c.machine; })[0].key;
        var usual = usageUsual_(state.months, d.date, c.machine ? function (x, j) { return usagePieces_(x, key + '_' + j); } : usageTotal_);
        var p = usual && v !== null ? Math.round((v / usual - 1) * 100) : null;
        out += row('和平常比', p === null ? '資料不足' : p === 0 ? '差不多' : (p > 0 ? '多 ' : '少 ') + Math.abs(p) + '%');
        out += row('近 7 天合計', usageComma_(week.reduce(function (s, x) { return s + (value(c, x) || 0); }, 0)) + ' 件');
    }
    (c.rows || []).forEach(function (r) {
        var x = d.use[r[1]], own = level(d.alerts.filter(function (a) { return a.item === r[0]; }));
        out += row(r[0], x === null ? '未填' : (r[1] === 'tank' ? x.toFixed(1) : usageComma_(x)) + r[2], own);
    });
    if (c.limit && d.pieces) {
        var rule = usageWday_(d.date) <= 1 ? USAGE_RULES.peak : USAGE_RULES.normal, relax = d.pieces < USAGE_RULES.lowPieces ? USAGE_RULES.lowRelax : 1, per = d.use[c.limit];
        if (per !== null) {
            var max = c.limit === 'gas' ? rule.gas[0] * relax : c.limit === 'boiler' ? rule.boiler * relax : rule.meng, n = c.limit === 'boiler' ? 2 : 1;
            out += row('每千件' + (c.limit === 'boiler' ? '（兩台合計）' : ''), (per / d.pieces * 1000).toFixed(n) + '（標準 ' + +max.toFixed(n) + ' 以下）');
        }
    }
    var top = Math.max.apply(null, week.map(function (x) { return value(c, x) || 0; })) || 1;
    out += '<div class="usage-bars" role="img" aria-label="近 7 天：' + week.map(function (x) { return usageMd_(x.date) + ' ' + num(c, value(c, x)); }).join('、') + '">' + week.map(function (x) {
        var y = value(c, x), mine = c.main === 'water' ? x.alerts.filter(function (a) { return a.item === '大支自來水'; }) : alertsOf(c, x);
        return '<div><span>' + short(c, y) + '</span><i data-level="' + level(mine) + '" style="height:' + Math.max(2, Math.round((y || 0) / top * 54)) + 'px"></i><span>' + usageMd_(x.date) + '</span></div>';
    }).join('') + '</div>';
    if (state.failedAt > state.at) out += '<p class="usage-note">最新資料讀取失敗，這是之前讀到的數字。</p>';
    return out;
}
function card(id) {
    if (!Object.prototype.hasOwnProperty.call(CARDS, id) || id === 'ALL' || id === 'TOTAL') return '';
    load();
    return shell(body(CARDS[id]));
}
var dialog = null;
function renderOverview() {
    if (!dialog || !dialog.open) return;
    dialog.querySelector('div').innerHTML = shell(body(CARDS.TOTAL)) + (state.days ? shell(body(CARDS.ALL)) : '');
}
function openOverview() {
    if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.id = 'usageOverview';
        dialog.setAttribute('aria-labelledby', 'usageOverviewTitle');
        dialog.innerHTML = '<header><b id="usageOverviewTitle">全廠用量</b><button type="button">關閉 ×</button></header><div></div>';
        dialog.querySelector('button').onclick = function () { dialog.close(); };
        document.body.appendChild(dialog);
    }
    if (!dialog.open) dialog.showModal();
    load();
    renderOverview();
}
var css = document.createElement('style');
css.textContent = `
.usage-top{display:flex;justify-content:space-between;align-items:center;gap:8px;color:#94a3b8;font-size:12px}
.usage-top em{font-style:normal;white-space:nowrap;padding:2px 8px;border-radius:6px;background:#14432a;color:#a7f3c0}
.usage-top em[data-level=yellow],.usage-alert[data-level=yellow]{background:#4d3a08;color:#fde68a}
.usage-top em[data-level=red],.usage-alert[data-level=red]{background:#5b1620;color:#fecdd3}
.usage-num{font-size:25px;font-weight:700;color:#f8fafc;font-variant-numeric:tabular-nums}
.usage-alert{margin:4px 0;padding:5px 8px;border-radius:6px;font-size:13px;line-height:1.45}
.usage-row{display:flex;justify-content:space-between;gap:8px;padding:5px 0;border-top:1px solid rgba(56,189,248,.18);font-size:13px}
.usage-row span{color:#94a3b8}.usage-row b{text-align:right;font-weight:600;color:#e0f2fe}
.usage-row[data-level=yellow] b{color:#fbbf24}.usage-row[data-level=red] b{color:#fb7185}
.usage-bars{display:flex;align-items:flex-end;gap:4px;margin-top:8px}
.usage-bars div{flex:1;min-width:0;text-align:center}.usage-bars span{display:block;color:#a9c0d6;font-size:11px;white-space:nowrap}
.usage-bars i{display:block;max-width:24px;margin:2px auto 3px;border-radius:4px 4px 0 0;background:#338ced}
.usage-bars i[data-level=yellow]{background:#fbb315}.usage-bars i[data-level=red]{background:#dc3c3d}
.usage-note{margin:4px 0;color:#a9c0d6;font-size:13px}
#usageOverviewBtn{min-height:36px;padding:6px 12px;border:1px solid #3b82a8;border-radius:10px;background:#0b2a44;color:#e0f2fe;font-weight:700;cursor:pointer}
#usageOverview{width:min(440px,calc(100vw - 24px));max-height:90dvh;overflow:auto;box-sizing:border-box;border:1px solid #577c9b;border-radius:16px;background:#071421;color:#e2e8f0;padding:14px}
#usageOverview::backdrop{background:#000b}
#usageOverview header{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;font-size:18px}
#usageOverview header button{min-height:44px;padding:6px 12px;border:1px solid #577c9b;border-radius:10px;background:#0b2a44;color:#fff;font-size:16px}
#usageOverview .usage-card+.usage-card{margin-top:10px}#usageOverview h3{display:none}
@media(max-width:520px){.usage-top,.usage-row,.usage-alert,.usage-note{font-size:16px}.usage-bars span{font-size:12px}#usageOverviewBtn{min-height:44px;font-size:16px}}`;
document.head.appendChild(css);
document.addEventListener('click', function (e) {
    if (!e.target.closest) return;
    if (e.target.closest('#usageOverviewBtn')) openOverview();
    if (e.target.closest('[data-usage-retry]')) { load(true); changed(); }
});
window.usageCards = { card: card, _calc: { usageDay_: usageDay_ } };
})();
