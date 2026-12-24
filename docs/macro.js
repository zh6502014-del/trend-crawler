/* 市場情緒與黃金分頁：恐慌指數、主要股市指數（美、日、台）、黃金與匯率，全部在同一頁。
   純前端，沿用 Chart.js；資料來自 macro_series / macro_status。所有來自資料庫的文字都經過 esc()。 */
(() => {
  'use strict';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const nf = (v, d) => (num(v) ? v.toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
  const RANGES = [['1m', '1 個月', 31], ['3m', '3 個月', 92], ['6m', '6 個月', 183], ['1y', '1 年', 366], ['3y', '3 年', null]];
  const STALE_DAYS = 6;
  const FNG_CN = { 'extreme fear': '極度恐慌', fear: '恐慌', neutral: '中立', greed: '貪婪', 'extreme greed': '極度貪婪' };

  // kind: risk = 數字越高越恐慌（不用漲紅跌綠的語意）；price = 一般價格（沿用專案漲跌色）
  const DEFS = {
    vix: { short: 'VIX', title: 'VIX 恐慌指數（美股）', kind: 'risk', color: '#e5465c', dec: 2, refs: [[20, '20'], [30, '30']], refNote: '虛線 20、30 是常見的經驗分界（20 以上轉緊張、30 以上偏恐慌），不是官方標準。' },
    tw_vol: { short: '台股波動度', title: '台股波動度（加權指數最近 20 個交易日，年化 %）', kind: 'risk', color: '#e8921c', dec: 1, refNote: '用加權指數每天的漲跌幅算出來的實際波動，不是市場預期；越高代表最近漲跌越劇烈。' },
    crypto_fng: { short: '加密貨幣恐慌貪婪', title: '加密貨幣恐慌貪婪指數', kind: 'risk', color: '#14b08b', dec: 0, min: 0, max: 100, refs: [[25, '25'], [75, '75']], refNote: '0 = 極度恐慌、100 = 極度貪婪；衡量的是加密貨幣市場，不是股市。虛線 25、75 只是參考。' },
    // kind: flow = 只描述狀態，漲跌不上色
    tw_turnover: { short: '大盤成交金額', title: '上市成交金額（億元）', kind: 'flow', color: '#7c8aa5', dec: 0, suffix: ' 億', chart: 'turnover', refNote: '柱子是每日成交金額，線是前 20 個交易日的平均（不含當天）。' },
    tw_breadth: { short: '站上 60 日均線的股票', title: '收盤價高於 60 日均線的股票比例', kind: 'flow', color: '#14b08b', dec: 1, suffix: '%', min: 0, max: 100, refs: [[50, '50%']], refNote: '上市與上櫃普通股。比例低但指數還在高檔，代表上漲只靠少數股票。用本專案的收盤價計算，未調整除權息。' },
    otc_sh_foreign: { short: '上櫃外資佔比', title: '誰在交易：上櫃成交金額佔比（每日估算）', kind: 'flow', color: '#4d6ef0', dec: 1, suffix: '%', chart: 'shares', refNote: '只有上櫃：上市的每日三大法人資料沒有開放授權，所以不抓。佔比＝（買進＋賣出）÷ 2 ÷ 上櫃成交金額。「其他」不等於散戶，還包含一般公司與造市交易。' },
    otc_sh_trust: { short: '投信', color: '#14b08b', dec: 1, suffix: '%' },
    otc_sh_dealer: { short: '自營商', color: '#c9a227', dec: 1, suffix: '%' },
    otc_sh_other: { short: '其他（含散戶）', color: '#a3acbd', dec: 1, suffix: '%' },
    tw_retail_m: { short: '散戶成交佔比（每月官方）', title: '散戶與外資成交佔比（每月官方）', kind: 'flow', color: '#d9487d', dec: 1, suffix: '%', chart: 'monthly', stale: 100, refNote: '證交所公布的自然人與外資成交金額比重。每月一筆，公布時間較晚；沒有點的月份是還沒有資料。' },
    tw_foreign_m: { short: '外資', color: '#4d6ef0', dec: 1, suffix: '%' },
    otc_daytrade: { short: '上櫃當沖佔比', title: '上櫃當沖佔成交金額比例', kind: 'flow', color: '#e8921c', dec: 1, suffix: '%', refNote: '越高代表短線交易越多。只有上櫃：上市的每日統計沒有開放授權。' },
    tw_margin: { short: '融資餘額', title: '上市融資餘額（萬張）', kind: 'flow', color: '#a86f1a', dec: 1, suffix: ' 萬張', refNote: '借錢買進、還沒還的張數，由各股票加總，不是金額。來源沒有標日期，資料日可能差一個交易日。' },
    tmf_ls: { short: '微台散戶多空比', title: '微台散戶多空比（推估）', kind: 'flow', color: '#8a63d2', dec: 1, suffix: '%', chart: 'bars', refNote: '微型臺指期貨全市場未平倉扣掉三大法人後，（多單 − 空單）÷ 全市場未平倉。正數偏多、負數偏空。常被當反指標，但沒有找到嚴謹驗證。' },
    tx_foreign: { short: '外資台指期淨部位', title: '外資臺股期貨未平倉淨口數', kind: 'flow', color: '#4d6ef0', dec: 0, suffix: ' 口', chart: 'bars', refNote: '負數是淨空單。外資常用空單替手上的股票避險，所以淨空單多不等於看壞。' },
    us_fsi: { short: '美國金融壓力指數', title: '美國金融壓力指數（每週）', kind: 'risk', color: '#8a63d2', dec: 2, refs: [[0, '0 = 正常']], stale: 21, refNote: '聖路易聯邦準備銀行編製（STLFSI4，取自 FRED）。0 是正常水準，越高代表金融市場資金與信用壓力越大。' },
    idx_tw: { short: '台灣 加權指數', title: '台灣 加權指數', kind: 'price', color: '#d9487d', dec: 2, flag: '台', tw: true, dash: true },
    idx_us: { short: '美國 S&P 500', title: '美國 S&P 500', kind: 'price', color: '#4d6ef0', dec: 2, flag: '美' },
    idx_jp: { short: '日本 日經 225', title: '日本 日經 225', kind: 'price', color: '#14b08b', dec: 2, flag: '日' },
    gold_usd: { short: '國際金價', title: '國際金價（美元／盎司）', kind: 'price', color: '#c9a227', dec: 2, prefix: '$' },
    usdtwd: { short: '美元兌台幣', title: '美元兌新台幣', kind: 'price', color: '#4d6ef0', dec: 3 },
    gold_twd_qian: { short: '台幣金價（每台錢）', title: '台幣金價（每台錢，換算）', kind: 'price', color: '#a86f1a', dec: 0, prefix: 'NT$', tw: true },
  };
  const SECTIONS = [
    { id: 'fear', title: '① 恐慌與情緒', ids: ['vix', 'tw_vol', 'crypto_fng', 'us_fsi'] },
    { id: 'flow', title: '② 台股成交與參與者（參考用，不計分）', ids: ['tw_turnover', 'tw_breadth', 'tw_retail_m', 'tw_margin', 'otc_sh_foreign', 'otc_daytrade', 'tmf_ls', 'tx_foreign'] },
    { id: 'world', title: '③ 主要股市指數（美、日、台）', ids: ['idx_tw', 'idx_us', 'idx_jp'], compare: true },
    { id: 'gold', title: '④ 黃金與匯率', ids: ['gold_usd', 'usdtwd', 'gold_twd_qian'], gold: true },
  ];
  const ALL_IDS = SECTIONS.flatMap((s) => s.ids);

  let range = '6m';
  let cache = null;
  let charts = [];
  let token = 0;
  let host = null;
  let sbRef = null;

  function destroy() { charts.forEach((c) => { try { c.destroy(); } catch { /* 已被移除 */ } }); charts = []; }
  function invalidate() { cache = null; }

  // ── 純函式（可單獨測試）────────────────────────────────────────────────
  const fmt = (def, v) => (num(v) ? (def.prefix || '') + nf(v, def.dec) + (def.suffix || '') : '—');
  const AVG_DAYS = 20;
  const MIN_POINTS = 5; // 每天累積的序列，點太少時不畫圖
  // 每一天之前 20 個交易日的平均（不含當天）；不足 20 天為 null
  const priorAvg = (rows) => rows.map((_, i) => (i < AVG_DAYS ? null : rows.slice(i - AVG_DAYS, i).reduce((a, r) => a + r.value, 0) / AVG_DAYS));
  function flowSub(id, rows, series) {
    const last = rows[rows.length - 1];
    const at = (k) => (series[k] || []).find((r) => r.as_of === last.as_of)?.value;
    if (id === 'tw_turnover') { const a = priorAvg(rows)[rows.length - 1]; return a ? `前 20 日平均的 ${nf(last.value / a, 2)} 倍` : null; }
    if (id === 'otc_sh_foreign') return `投信 ${fmt(DEFS.otc_sh_trust, at('otc_sh_trust'))}、自營商 ${fmt(DEFS.otc_sh_dealer, at('otc_sh_dealer'))}、其他 ${fmt(DEFS.otc_sh_other, at('otc_sh_other'))}`;
    if (id === 'tw_retail_m') { const f = at('tw_foreign_m'); return num(f) ? `外資 ${nf(f, 1)}%、國內法人 ${nf(100 - f - last.value, 1)}%` : null; }
    if (id === 'tmf_ls') return last.value > 0 ? '散戶偏多（推估）' : last.value < 0 ? '散戶偏空（推估）' : '多空相當';
    if (id === 'tx_foreign') return last.value < 0 ? '淨空單（可能是避險）' : '淨多單';
    return null;
  }
  const daysSince = (iso) => Math.floor((Date.now() - Date.parse(iso + 'T00:00:00Z')) / 86400000);
  const sinceDate = (rows, days) => {
    if (!days || !rows.length) return '';
    const last = Date.parse(rows[rows.length - 1].as_of + 'T00:00:00Z');
    return new Date(last - days * 86400000).toISOString().slice(0, 10);
  };
  const inRange = (rows, key) => {
    const days = RANGES.find((r) => r[0] === key)?.[2];
    const from = sinceDate(rows, days);
    return from ? rows.filter((r) => r.as_of >= from) : rows;
  };
  const percentile = (rows, v) => (rows.length < 20 ? null : Math.round((rows.filter((r) => r.value <= v).length / rows.length) * 100));
  const changeOf = (rows) => {
    if (rows.length < 2) return null;
    const a = rows[rows.length - 2].value; const b = rows[rows.length - 1].value;
    return { abs: b - a, pct: a ? b / a - 1 : null };
  };
  const volZone = (v) => (v < 20 ? ['平穩', 'calm'] : v < 30 ? ['正常', 'calm'] : v < 40 ? ['波動大', 'warn'] : ['波動很大', 'bad']);   // 約為 2026 年自己的四分位
  const vixZone = (v) => (v < 15 ? ['平靜', 'calm'] : v < 20 ? ['正常', 'calm'] : v < 30 ? ['緊張', 'warn'] : ['恐慌', 'bad']);
  const fngCn = (label) => FNG_CN[String(label || '').toLowerCase()] || (label ? String(label) : '');
  const spct = (v, d = 1) => (num(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v * 100).toFixed(d) + '%' : '—');
  // 台幣金價的變動 = 國際金價變動 × 匯率變動；用台幣金價自己的兩端日期，國際金價取同日，匯率效果由兩者的比值得出。
  function goldSplit(twd, usd) {
    if (twd.length < 2) return null;
    const byDay = new Map(usd.map((r) => [r.as_of, r.value]));
    const a = twd[0]; const b = twd[twd.length - 1];
    const ga = byDay.get(a.as_of); const gb = byDay.get(b.as_of);
    if (!num(ga) || !num(gb) || !a.value || !ga) return null;
    const total = b.value / a.value - 1; const gold = gb / ga - 1;
    return { total, gold, fx: (1 + total) / (1 + gold) - 1, from: a.as_of, to: b.as_of };
  }

  // ── 白話判讀 ─────────────────────────────────────────────────────────────
  // 三個問題，各給一句結論與依據。分界是參考值（VIX 用慣例；其他是本專案訂的），沒有驗證過能預測漲跌。
  // 歷史不夠就說不夠，不硬下結論。
  function readings(series) {
    const all = (k) => series[k] || []; const last = (k) => all(k)[all(k).length - 1]; const out = [];
    const rank = { calm: 0, warn: 1, bad: 2 };

    // 1. 市場緊張嗎：VIX、台股波動度、金融壓力
    const why = []; let us = null; let tw = null;
    if (last('vix')) { const [z, c] = vixZone(last('vix').value); us = c; why.push(`VIX ${nf(last('vix').value, 1)}，屬於「${z}」（20 以上緊張、30 以上恐慌）`); }
    if (last('tw_vol')) {
      const v = last('tw_vol').value; const [z, c] = volZone(v); tw = c;
      const top = all('tw_vol').slice(-60).reduce((m, r) => (r.value > m.value ? r : m));
      why.push(`台股波動度 ${nf(v, 1)}，屬於「${z}」（30 以上算大、40 以上很大）${top.value > v * 1.1 ? `；已低於近期高點 ${nf(top.value, 1)}（${top.as_of.slice(5)}）` : ''}`);
    }
    if (last('us_fsi')) why.push(`美國金融壓力 ${nf(last('us_fsi').value, 2)}，${last('us_fsi').value > 0 ? '高於' : '低於'}正常水準 0`);
    if (us || tw) {
      const word = (c, m) => (c ? `${m}${{ calm: '正常', warn: '有點緊張', bad: '緊張' }[c]}` : '');
      const tone = [us, tw].filter(Boolean).sort((a, b) => rank[b] - rank[a])[0];
      out.push({ id: 'stress', q: '市場緊張嗎？', a: [word(us, '美股'), word(tw, '台股')].filter(Boolean).join('、'), tone, why });
    }

    // 2. 大多數股票是強是弱：均線比例 + 指數相對自己的 60 日平均
    const b = last('tw_breadth')?.value; const idx = all('idx_tw');
    if (num(b)) {
      const avg = idx.length >= 60 ? idx.slice(-60).reduce((s, r) => s + r.value, 0) / 60 : null;
      const up = avg ? idx[idx.length - 1].value > avg : null;
      const a = b >= 60 ? '多數股票偏強' : b >= 40 ? '強弱各半' : up ? '指數強，但多數股票偏弱：漲勢集中在少數股票' : up === false ? '指數和多數股票都偏弱' : '多數股票偏弱';
      const w = [`${nf(b, 0)}% 的股票站上 60 日均線（60% 以上偏強、40% 以下偏弱）`];
      if (avg) w.push(`加權指數${up ? '高於' : '低於'}自己的 60 日平均 ${nf(Math.abs(idx[idx.length - 1].value / avg - 1) * 100, 1)}%`);
      const old = all('tw_breadth').slice(-21)[0]; if (all('tw_breadth').length > 20) w.push(`20 個交易日前是 ${nf(old.value, 0)}%，${b > old.value + 3 ? '正在改善' : b < old.value - 3 ? '正在轉弱' : '變化不大'}`);
      out.push({ id: 'breadth', q: '大多數股票是強是弱？', a, tone: b >= 60 ? 'calm' : b >= 40 ? 'warn' : 'bad', why: w });
    }

    // 3. 有沒有過熱：量、融資、當沖，三項至少要有兩項能判斷
    const t = all('tw_turnover'); const mg = all('tw_margin'); const dt = all('otc_daytrade'); const w3 = []; let hot = 0; let n = 0;
    const add = (ok, isHot, text, need) => { if (ok) { n += 1; hot += isHot ? 1 : 0; w3.push(text); } else w3.push(need); };
    const ta = t.length ? priorAvg(t)[t.length - 1] : null; const tr = ta ? t[t.length - 1].value / ta : null;
    add(tr != null, tr >= 1.3, `成交金額是前 20 日平均的 ${nf(tr, 2)} 倍（1.3 倍以上算放大）`, `成交金額：再累積 ${Math.max(1, 21 - t.length)} 個交易日才能比較`);
    const mr = mg.length > 20 ? mg[mg.length - 1].value / mg[mg.length - 21].value - 1 : null;
    add(mr != null, mr >= 0.05, `融資 20 個交易日變化 ${spct(mr)}（增加 5% 以上算偏熱）`, `融資：再累積 ${Math.max(1, 21 - mg.length)} 個交易日才能比較`);
    const dp = dt.length >= 20 ? percentile(dt, dt[dt.length - 1].value) : null;
    add(dp != null, dp >= 80, `上櫃當沖佔比 ${dt.length ? nf(dt[dt.length - 1].value, 1) : ''}%，在近 ${dt.length} 個交易日的第 ${dp} 百分位（80 以上算偏熱）`, `上櫃當沖：再累積 ${Math.max(1, 20 - dt.length)} 個交易日才能比較`);
    if (t.length || mg.length || dt.length) {
      out.push({ id: 'heat', q: '短線有沒有過熱？', a: n < 2 ? '歷史還不夠，先不判斷' : hot >= 2 ? '偏熱' : hot === 1 ? '有一項偏熱' : '沒有過熱', tone: n < 2 ? 'none' : ['calm', 'warn', 'bad', 'bad'][hot], why: w3 });
    }
    return out;
  }
  function readingPanel(series) {
    const r = readings(series);
    if (!r.length) return '';
    return `<section class="mc-read" id="macro-read"><h3>現在怎麼看</h3>
      <div class="mc-read-grid">${r.map((x) => `<div class="mc-read-item ${esc(x.tone)}"><div class="mc-read-q">${esc(x.q)}</div><div class="mc-read-a">${esc(x.a)}</div><ul>${x.why.map((y) => `<li>${esc(y)}</li>`).join('')}</ul></div>`).join('')}</div>
      <p class="mc-note muted">先看前兩題；其他指標只用來補充。VIX 的分界是常見慣例，其餘是本專案訂的參考值，沒有驗證過能預測漲跌，不是買賣訊號。</p></section>`;
  }

  function spark(rows, color) {
    const v = rows.slice(-30).map((r) => r.value);
    if (v.length < 3) return '';
    const lo = Math.min(...v); const hi = Math.max(...v); const w = 96; const h = 28;
    const pts = v.map((x, i) => `${((i / (v.length - 1)) * w).toFixed(1)},${(h - 2 - (hi === lo ? (h - 4) / 2 : ((x - lo) / (hi - lo)) * (h - 4))).toFixed(1)}`).join(' ');
    return `<svg class="mc-spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" points="${pts}"/></svg>`;
  }

  // ── 載入 ───────────────────────────────────────────────────────────────
  async function load(sb) {
    if (cache && Date.now() - cache.at < 120000) return cache;
    const from = new Date(Date.now() - 1130 * 86400000).toISOString().slice(0, 10);
    const rows = [];
    for (let a = 0; ; a += 1000) {
      const { data, error } = await sb.from('macro_series').select('series_id,as_of,value,label').gte('as_of', from)
        .order('series_id').order('as_of').range(a, a + 999);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 1000) break;
    }
    const series = {};
    for (const r of rows) {
      const v = Number(r.value);
      if (!num(v)) continue;
      (series[r.series_id] ||= []).push({ as_of: String(r.as_of).slice(0, 10), value: v, label: r.label || '' });
    }
    let status = {};
    try {
      const r = await sb.from('macro_status').select('*');
      if (!r.error) status = Object.fromEntries((r.data || []).map((x) => [x.series_id, x]));
    } catch { /* 狀態表是輔助資訊，讀不到不影響圖表 */ }
    cache = { at: Date.now(), series, status };
    return cache;
  }

  // ── 畫面 ───────────────────────────────────────────────────────────────
  function card(id, rows, status, series = {}) {
    const def = DEFS[id];
    if (!rows?.length) {
      const off = String(status?.last_error || '').startsWith('未啟用');
      return `<div class="mc-card empty"><div class="mc-name">${esc(def.short)}</div><div class="mc-val">—</div><div class="mc-sub muted">${off ? (String(status.last_error).includes('累積中') ? '重新累積中' : String(status.last_error).includes('等待') ? '等待隔天公布的成交總額' : '來源未啟用（見下方「資料來源與狀態」）') : '尚無資料'}</div></div>`;
    }
    const last = rows[rows.length - 1]; const ch = changeOf(rows);
    const stale = daysSince(last.as_of) > (def.stale || STALE_DAYS);
    const high = Math.max(...rows.map((r) => r.value)); const pctl = percentile(rows, last.value);
    let tag = ''; let tagCls = '';
    if (id === 'vix') [tag, tagCls] = vixZone(last.value);
    else if (id === 'tw_vol') [tag, tagCls] = volZone(last.value);
    else if (id === 'crypto_fng') { tag = fngCn(last.label); tagCls = last.value < 45 ? 'warn' : ''; }
    let sub;
    if (def.kind === 'price' && def.flag) sub = `距${rows.length >= 700 ? '近三年' : `近 ${rows.length} 個交易日`}高點 ${spct(last.value / high - 1)}`;
    else if (pctl != null) sub = `近 ${rows.length >= 700 ? '3 年' : rows.length + ' 個交易日'}第 ${pctl} 百分位`;
    else sub = '歷史累積中';
    if (def.kind === 'flow') sub = flowSub(id, rows, series) || sub;
    const dir = !ch || !ch.abs ? '' : ch.abs > 0 ? 'upd' : 'dnd';
    const tone = def.kind === 'flow' ? 'flat' : def.kind === 'risk' ? (ch && ch.abs > 0 ? 'risk-up' : 'risk-dn') : (def.tw ? (ch && ch.abs > 0 ? 'tw-up' : ch && ch.abs < 0 ? 'tw-down' : '') : (ch && ch.abs > 0 ? 'up' : ch && ch.abs < 0 ? 'down' : ''));
    const chg = ch ? `<span class="mc-chg ${tone}" data-dir="${dir}">${ch.abs > 0 ? '▲' : ch.abs < 0 ? '▼' : '—'} ${nf(Math.abs(ch.abs), def.dec)}${def.suffix === '%' ? ' 個百分點' : id === 'tx_foreign' ? ' 口' : ch.pct != null ? `（${spct(ch.pct, 2)}）` : ''}</span>` : '';
    const extra = id === 'gold_twd_qian' ? `<div class="mc-sub muted">約 NT$${nf(last.value / QIAN, 0)}／公克</div>` : '';
    return `<div class="mc-card${stale ? ' stale' : ''}" data-id="${esc(id)}">
      <div class="mc-name">${def.flag ? `<i class="mc-flag">${esc(def.flag)}</i>` : ''}${esc(def.short)}${tag ? `<b class="mc-tag ${esc(tagCls)}">${esc(tag)}</b>` : ''}</div>
      <div class="mc-row"><div class="mc-val">${esc(fmt(def, last.value))}</div>${spark(rows, def.color)}</div>
      <div>${chg}</div>
      <div class="mc-sub muted">${esc(sub)}</div>${extra}
      <div class="mc-date muted">${esc(id === 'tw_retail_m' ? last.as_of.slice(0, 7) + ' 整月' : last.as_of)}${stale ? ' · <b class="warn-text">資料偏舊</b>' : ''}</div></div>`;
  }
  const QIAN = 3.75;

  function chartBox(id, rows) {
    const def = DEFS[id];
    return `<figure class="mc-chart-card"><figcaption>${esc(def.title)}</figcaption>
      ${rows?.length && !(def.kind === 'flow' && rows.length < MIN_POINTS) ? `<div class="mc-chart"><canvas data-chart="${esc(id)}" role="img" aria-label="${esc(def.title)}走勢圖"></canvas></div>`
        : rows?.length ? `<div class="mc-chart empty muted">歷史累積中：目前 ${rows.length} 天，滿 ${MIN_POINTS} 天後畫圖</div>`
        : '<div class="mc-chart empty muted">還沒有資料，等下一次自動更新（每天 23:30）。</div>'}
      ${def.refNote ? `<p class="mc-note muted">${esc(def.refNote)}</p>` : ''}</figure>`;
  }

  function buildStatus(status, series) {
    const lines = ALL_IDS.map((id) => {
      const s = status[id]; const rows = series[id] || [];
      const off = String(s?.last_error || '').startsWith('未啟用');
      const bad = off ? '' : s?.last_error;
      const state = off ? `<span class="warn-text">${esc(s.last_error)}</span>` : bad ? `<span class="bad-text">最近一次失敗：${esc(bad)}</span>` : s?.last_ok_at ? '正常' : rows.length ? '正常' : '<span class="warn-text">尚未抓取</span>';
      return { bad: !!bad || off || (!rows.length), html: `<div><b>${esc(DEFS[id].short)}</b><span>${esc(s?.source || '—')} · 最新 ${esc(s?.latest_as_of || rows[rows.length - 1]?.as_of || '—')}</span><span>${state}</span></div>` };
    });
    const anyBad = lines.some((l) => l.bad);
    return `<details class="macro-sources"${anyBad ? ' open' : ''}><summary>資料來源與狀態${anyBad ? '（有來源需要注意）' : ''}</summary>
      <div class="source-status">${lines.map((l) => l.html).join('')}</div>
      <p class="muted mc-foot">來源皆為免費，僅供個人研究，可能延遲或有誤，不是投資建議。VIX、美元兌台幣、S&amp;P 500、日經 225 優先取自聯準會聖路易分行 FRED（VIX 版權屬 CBOE，標普屬 S&amp;P Dow Jones Indices，日經屬日本經濟新聞社）；加權指數是本專案每天存的收盤資料，台股波動度由它計算；上市成交金額與融資來自臺灣證券交易所開放資料；上櫃佔比與當沖來自櫃買中心開放資料；每月佔比來自金管會開放資料；期貨部位來自臺灣期貨交易所開放資料（以上依政府資料開放授權條款使用）；美國金融壓力指數來自 Federal Reserve Bank of St. Louis, STLFSI4, retrieved from FRED；加密貨幣恐慌貪婪來自 <a href="https://alternative.me/crypto/fear-and-greed-index/" target="_blank" rel="noopener">alternative.me</a>。國際金價取自 <a href="https://gold-api.com" target="_blank" rel="noopener">gold-api.com</a> 的現貨價（每天抓一次，從開始抓的那天起累積，來源不保證正確）。台幣金價是「國際金價 × 匯率 ÷ 31.1035 × 3.75」的理論換算，不含銀樓或銀行加價。各市場收盤日與時區不同，請看每張卡片上的資料日期。<br>顏色：台灣項目（加權指數、台幣金價）用台灣慣例「紅漲綠跌」；其他用國際慣例「綠漲紅跌」；恐慌類讀數不用漲跌色。<br>This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.</p></details>`;
  }

  function summaryLine(series) {
    const last = (id) => series[id]?.[series[id].length - 1];
    const parts = [];
    const v = last('vix'); if (v) parts.push(`VIX ${nf(v.value, 1)}（${vixZone(v.value)[0]}）`);
    const t = last('tw_vol'); if (t) parts.push(`台股波動度 ${nf(t.value, 1)}（${volZone(t.value)[0]}）`);
    const f = last('crypto_fng'); if (f) parts.push(`加密貨幣 ${fngCn(f.label) || nf(f.value, 0)} ${nf(f.value, 0)}`);
    const g = last('gold_twd_qian'); if (g) parts.push(`台幣金價 NT$${nf(g.value, 0)}／錢`);
    const x = last('usdtwd'); if (x) parts.push(`美元兌台幣 ${nf(x.value, 3)}`);
    return parts.length ? `<p class="mc-today"><b>今日讀數</b>${parts.map((x) => `<span>${esc(x)}</span>`).join('')}</p>` : '';
  }

  function draw() {
    if (!host || !cache || host.hidden) return;
    destroy();
    const { series, status } = cache;
    const rangeBar = `<div class="macro-bar"><div class="seg glass" role="tablist" aria-label="時間範圍">${RANGES.map(([k, l]) => `<button role="tab" data-range="${k}" aria-selected="${k === range}">${l}</button>`).join('')}</div><span class="muted">時間範圍套用到下方所有圖表</span></div>`;
    const sections = SECTIONS.map((sec) => {
      const cards = sec.ids.map((id) => card(id, series[id], status[id], series)).join('');
      let body;
      if (sec.compare) {
        const any = sec.ids.some((id) => series[id]?.length);
        body = `<figure class="mc-chart-card wide"><figcaption>主要指數同基期比較（期間起點 = 100，虛線為台灣）</figcaption>${any ? '<div class="mc-chart tall"><canvas data-chart="compare" role="img" aria-label="主要指數同基期比較圖"></canvas></div>' : '<div class="mc-chart empty muted">尚無資料</div>'}<p class="mc-note muted">各國指數點數不能直接比較，所以全部換算成「所選期間起點 = 100」。各市場休市日不同，缺的日期以前一個交易日連線。五大名單依 IMF 2026 名目 GDP 預測，第 4、5 名順序各來源不一致；台灣加權指數另外加入對照。</p></figure>`;
      } else {
        body = `<div class="mc-charts">${sec.ids.map((id) => chartBox(id, series[id])).join('')}</div>`;
      }
      let split = '';
      if (sec.gold) {
        const sp = goldSplit(inRange(series.gold_twd_qian || [], range), series.gold_usd || []);
        if (sp) split = `<p class="mc-split">所選期間（${esc(sp.from)} → ${esc(sp.to)}）：台幣金價 <b>${spct(sp.total)}</b> ＝ 國際金價 <b>${spct(sp.gold)}</b>、美元兌台幣 <b>${spct(sp.fx)}</b>。</p>`;
      }
      return `<section class="mc-section" id="macro-${sec.id}"><h3>${esc(sec.title)}</h3><div class="mc-cards">${cards}</div>${split}${body}</section>`;
    }).join('');
    host.innerHTML = `<div class="macro-head"><h2>市場情緒與黃金</h2>${rangeBar}</div>${readingPanel(series)}${summaryLine(series)}${sections}${buildStatus(status, series)}`;
    host.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => { range = b.dataset.range; draw(); }));
    drawCharts(series);
  }

  function baseOptions(def) {
    const muted = getComputedStyle(document.documentElement).getPropertyValue('--muted').trim() || '#888';
    return { muted, options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false }, refLines: { lines: def?.refs || [], color: muted } },
      scales: {
        x: { ticks: { maxTicksLimit: 5, maxRotation: 0, color: muted, autoSkipPadding: 16,
          callback(value) { const l = String(this.getLabelForValue(value)); return range === '1y' || range === '3y' ? l.slice(2, 7) : l.slice(5); } }, grid: { display: false } },
        y: { ticks: { color: muted }, grid: { color: 'rgba(128,128,128,.15)' }, ...(def && num(def.min) ? { min: def.min, max: def.max } : {}) },
      },
    } };
  }
  const refPlugin = {
    id: 'refLines',
    afterDatasetsDraw(chart, _a, opts) {
      const y = chart.scales.y; const area = chart.chartArea; const ctx = chart.ctx;
      (opts.lines || []).forEach(([v, text]) => {
        if (v < y.min || v > y.max) return;
        const py = y.getPixelForValue(v);
        ctx.save(); ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(128,128,128,.6)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(area.left, py); ctx.lineTo(area.right, py); ctx.stroke();
        ctx.setLineDash([]); ctx.fillStyle = opts.color; ctx.font = '11px sans-serif'; ctx.textAlign = 'right';
        ctx.fillText(text, area.right - 4, py - 4); ctx.restore();
      });
    },
  };

  function drawFlow(cv, id, series) {
    const def = DEFS[id]; const all = series[id] || []; const rows = inRange(all, id === 'tw_retail_m' && !['1y', '3y'].includes(range) ? '1y' : range);
    const { options, muted } = baseOptions(null); const labels = rows.map((r) => r.as_of);
    const legend = { display: true, labels: { color: muted, boxWidth: 12 } };
    const line = (k, data) => ({ label: DEFS[k].short, data, borderColor: DEFS[k].color, backgroundColor: DEFS[k].color, borderWidth: 2, pointRadius: 3, spanGaps: false });
    const pick = (k) => { const m = new Map((series[k] || []).map((r) => [r.as_of, r.value])); return labels.map((d) => m.get(d) ?? null); };
    let datasets; let type = 'bar';
    if (def.chart === 'turnover') {
      const avg = priorAvg(all).slice(all.length - rows.length);
      datasets = [{ type: 'line', label: '前 20 日平均', data: avg, borderColor: '#e8921c', borderWidth: 2, pointRadius: 0 }, { label: '成交金額', data: rows.map((r) => r.value), backgroundColor: def.color + 'aa' }];
      options.scales.y.beginAtZero = true;
    } else if (def.chart === 'shares') {
      datasets = ['otc_sh_foreign', 'otc_sh_trust', 'otc_sh_dealer', 'otc_sh_other'].map((k) => ({ label: k === 'otc_sh_foreign' ? '外資' : DEFS[k].short, data: pick(k), backgroundColor: DEFS[k].color, categoryPercentage: 0.9, barPercentage: 1 }));
      options.scales.x.stacked = true; options.scales.y.stacked = true; options.scales.y.max = 100; options.plugins.legend = legend;
    } else if (def.chart === 'monthly') {
      type = 'line'; const months = [];                     // 補上沒有資料的月份，線才不會跨過去
      for (let d = new Date(labels[0] + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= labels[labels.length - 1]; d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 10));
      labels.splice(0, labels.length, ...months);
      datasets = [{ ...line('tw_retail_m', pick('tw_retail_m')), label: '散戶' }, line('tw_foreign_m', pick('tw_foreign_m'))];
      options.scales.x.ticks.callback = function (v) { return String(this.getLabelForValue(v)).slice(2, 7); }; options.plugins.legend = legend;
    } else {
      datasets = [{ label: def.short, data: rows.map((r) => r.value), backgroundColor: def.color + 'cc' }];
    }
    options.plugins.tooltip = { callbacks: { label: (c) => `${c.dataset.label}：${fmt(def, c.parsed.y)}` } };
    charts.push(new Chart(cv, { type, data: { labels, datasets }, options }));
  }

  function drawCharts(series) {
    const worldIds = SECTIONS.find((x) => x.compare).ids;
    if (typeof Chart === 'undefined') return;
    host.querySelectorAll('canvas[data-chart]').forEach((cv) => {
      const id = cv.dataset.chart;
      if (id === 'compare') {
        const per = Object.fromEntries(worldIds.map((k) => [k, inRange(series[k] || [], range)]));
        const labels = [...new Set(Object.values(per).flatMap((r) => r.map((x) => x.as_of)))].sort();
        const { options, muted } = baseOptions(null);
        options.plugins.legend = { display: true, labels: { color: muted, boxWidth: 12 } };
        options.plugins.tooltip = { callbacks: { label: (c) => `${c.dataset.label}：${num(c.parsed.y) ? c.parsed.y.toFixed(1) : '—'}` } };
        options.scales.y.ticks.callback = (v) => v;
        const datasets = worldIds.filter((k) => per[k].length).map((k) => {
          const m = new Map(per[k].map((x) => [x.as_of, x.value])); const base = per[k][0].value;
          return { label: DEFS[k].short, data: labels.map((d) => (m.has(d) ? (m.get(d) / base) * 100 : null)), borderColor: DEFS[k].color, backgroundColor: DEFS[k].color, borderWidth: DEFS[k].dash ? 3 : 2, borderDash: DEFS[k].dash ? [6, 4] : [], pointRadius: 0, pointHitRadius: 8, tension: 0.1, spanGaps: true };
        });
        charts.push(new Chart(cv, { type: 'line', data: { labels, datasets }, options, plugins: [refPlugin] }));
        return;
      }
      if (DEFS[id].chart) { drawFlow(cv, id, series); return; }
      const def = DEFS[id]; const rows = inRange(series[id] || [], range);
      const { options } = baseOptions(def);
      options.plugins.tooltip = { callbacks: { label: (c) => {
        const r = rows[c.dataIndex]; const cn = id === 'crypto_fng' ? fngCn(r?.label) : '';
        return `${fmt(def, c.parsed.y)}${cn ? '・' + cn : ''}`;
      } } };
      charts.push(new Chart(cv, {
        type: 'line',
        data: { labels: rows.map((r) => r.as_of), datasets: [{ data: rows.map((r) => r.value), borderColor: def.color, backgroundColor: def.color + '22', borderWidth: 2, pointRadius: 0, pointHitRadius: 8, tension: 0.1, fill: def.kind === 'risk' ? 'start' : false }] },
        options, plugins: [refPlugin],
      }));
    });
  }

  async function render(container, sb) {
    host = container; sbRef = sb || sbRef;
    const mine = ++token;
    destroy();
    if (!cache) host.innerHTML = '<p class="muted" role="status">載入中…</p>';
    try {
      await load(sbRef);
    } catch (e) {
      if (mine !== token) return;
      host.innerHTML = `<h2>市場情緒與黃金</h2><p class="muted" role="status">讀不到市場資料：${esc(e?.message || e)}。第一次使用請先在 Supabase 執行 <code>supabase/migrations/20261215_macro_series.sql</code>，再到 GitHub Actions 手動執行一次 macro-crawl。</p>`;
      return;
    }
    if (mine !== token) return;
    draw();
  }

  globalThis.Macro = { render, destroy, invalidate, _t: { volZone, fmt, inRange, percentile, changeOf, vixZone, fngCn, goldSplit, spct, priorAvg, flowSub, readings, RANGES, DEFS, SECTIONS } };
})();
