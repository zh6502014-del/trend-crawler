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
    otc_sh_dealer: { short: '自營商', color: '#b08d1e', dec: 1, suffix: '%' },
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
  // ask = 這張圖回答什麼問題；hint = 高低代表什麼；zones = [上限, 名稱, 語氣]，圖上直接畫成色帶
  const PLAIN = {
    vix: { ask: '美股投資人有多緊張？', name: 'VIX 恐慌指數', hint: '越高越緊張', zones: [[15, '平靜', 'calm'], [20, '正常', 'calm'], [30, '緊張', 'warn'], [Infinity, '恐慌', 'bad']], view: [10, 34] },
    tw_vol: { ask: '台股最近震盪大嗎？', name: '台股波動度', hint: '越高震盪越大', zones: [[20, '平穩', 'calm'], [30, '正常', 'calm'], [40, '波動大', 'warn'], [Infinity, '很大', 'bad']], view: [10, 45] },
    crypto_fng: { ask: '加密貨幣市場偏恐慌還是貪婪？', name: '加密貨幣恐慌貪婪指數', hint: '越低越恐慌、越高越貪婪', zones: [[25, '極度恐慌', 'bad'], [46, '恐慌', 'warn'], [54, '中立', 'calm'], [75, '貪婪', 'warn'], [Infinity, '極度貪婪', 'bad']], incl: true },
    us_fsi: { ask: '美國金融體系有壓力嗎？', name: '美國金融壓力指數（每週）', hint: '0 是正常，越高壓力越大', zones: [[0, '低於正常', 'calm'], [Infinity, '高於正常', 'warn']], view: [-1, 0.4], prev: '比上週', noPct: true },
    tw_turnover: { ask: '台股成交熱絡嗎？', name: '上市成交金額', hint: '柱子越高，買賣越熱絡' },
    tw_breadth: { ask: '多數股票是強是弱？', name: '站上 60 日均線的股票比例', hint: '越高代表越多股票偏強', zones: [[40, '偏弱', 'bad'], [60, '各半', 'warn'], [Infinity, '偏強', 'calm']] },
    tw_retail_m: { ask: '台股成交有多少來自散戶？', name: '散戶成交佔比（每月官方）', hint: '越高代表散戶比重越大', prev: '比上個月', minPoints: 5 },
    tw_margin: { ask: '借錢買股票的人變多了嗎？', name: '上市融資餘額', hint: '越高代表借錢買的張數越多', minSpan: 0.06 },
    otc_sh_foreign: { ask: '上櫃股票是誰在交易？', name: '上櫃外資佔比', hint: '每根柱子合計約 100%，看各顏色的寬窄變化' },
    otc_daytrade: { ask: '短線當沖多不多？', name: '上櫃當沖佔比', hint: '越高代表短線交易越多' },
    tmf_ls: { ask: '期貨散戶偏多還是偏空？', name: '微台散戶多空比（推估）', hint: '0 以上偏多、0 以下偏空' },
    tx_foreign: { ask: '外資期貨偏多還是偏空？', name: '外資台指期淨部位', hint: '0 以上淨多單、0 以下淨空單' },
    gold_usd: { ask: '黃金變貴還是變便宜？', name: '國際金價（美元／盎司）', hint: '越高代表黃金越貴', minSpan: 0.03 },
    usdtwd: { ask: '台幣變強還是變弱？', name: '1 美元換多少台幣', hint: '越高代表台幣越弱', minSpan: 0.02 },
    gold_twd_qian: { ask: '用台幣買黃金要多少錢？', name: '台幣金價（每台錢，換算）', hint: '同時受國際金價與匯率影響', minSpan: 0.03 },
  };
  for (const [k, v] of Object.entries(PLAIN)) Object.assign(DEFS[k], v);
  // 由外到內排列。真正由計算連在一起的只有兩組：台股波動度來自加權指數；台幣金價＝國際金價 × 匯率。其餘是閱讀順序，不代表因果。
  const SECTIONS = [
    { id: 'fear', step: '外部氣氛', title: '① 國際市場緊張嗎？', lead: '先看外面的氣氛。VIX 上升時股市多半下跌，所以放在最前面；加密貨幣和股市的連動很低，只當旁證。', ids: ['vix', 'us_fsi', 'crypto_fng'] },
    { id: 'world', step: '股市反應', title: '② 股市怎麼反應？', lead: '氣氛反映到指數上。台股波動度由加權指數算出來，所以放在一起。', ids: ['idx_us', 'idx_jp', 'idx_tw'], extra: ['tw_vol'], compare: true },
    { id: 'flow', step: '台股內部', title: '③ 台股裡面發生什麼事？（參考用，不計分）', lead: '指數只說漲跌；這裡看有多少人參與、是誰在買賣。', groups: [
      ['熱不熱、廣不廣（前三項就是「短線有沒有過熱」的判斷依據）', ['tw_turnover', 'otc_daytrade', 'tw_margin', 'tw_breadth']], ['誰在買賣：外資與散戶', ['otc_sh_foreign', 'tx_foreign', 'tw_retail_m', 'tmf_ls']]] },
    { id: 'gold', step: '黃金與台幣', title: '④ 黃金與台幣', lead: '前兩張相乘就是第三張：國際金價 × 匯率 ＝ 台幣金價。', ids: ['gold_usd', 'usdtwd', 'gold_twd_qian'], gold: true },
  ];
  for (const x of SECTIONS) x.ids ||= x.groups.flatMap((g) => g[1]);
  const ALL_IDS = SECTIONS.flatMap((s) => [...s.ids, ...(s.extra || [])]);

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
  const MIN_POINTS = 10; // 點太少時不畫圖：幾天的小波動會被看成趨勢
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

  const zoneOf = (def, v) => { const i = (def.zones || []).findIndex((z) => (def.incl ? v <= z[0] : v < z[0])); return i < 0 ? null : { i, name: def.zones[i][1], tone: def.zones[i][2] }; };
  const md = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;
  // 期間怎麼稱呼：資料比所選範圍短時，照實說從哪天開始
  function periodName(rows, key) {
    const r = RANGES.find((x) => x[0] === key); const days = r[2] || 1096;
    const have = rows.length ? (Date.parse(rows[rows.length - 1].as_of) - Date.parse(rows[0].as_of)) / 86400000 : 0;
    return have >= days - 12 ? { text: `這 ${r[1]}`, short: false } : { text: ` ${md(rows[0].as_of)} 以來`, short: true };
  }
  // 「第幾百分位」的白話版
  function rarity(rows, v) {
    if (rows.length < 60) return '';
    const years = (Date.parse(rows[rows.length - 1].as_of) - Date.parse(rows[0].as_of)) / 31557600000;
    const span = years > 2.8 ? '過去 3 年' : years > 0.9 ? `過去 ${nf(years, 1)} 年` : `過去 ${Math.round(years * 12)} 個月`;
    const higher = Math.round((rows.filter((r) => r.value > v).length / rows.length) * 100);
    const lower = Math.round((rows.filter((r) => r.value < v).length / rows.length) * 100);
    return higher >= lower ? `${span}有 ${higher}% 的時間比現在高` : `${span}有 ${lower}% 的時間比現在低`;
  }
  // 圖表下的一句話：只描述位置與變化，不預測
  function takeaway(id, all, key) {
    const def = DEFS[id]; const rows = inRange(all, key); if (rows.length < 2) return '';
    const v = rows[rows.length - 1].value; const vals = rows.map((r) => r.value);
    const hi = Math.max(...vals); const lo = Math.min(...vals); const per = periodName(rows, key).text;
    const pos = hi === lo ? '沒有變化' : v === hi ? `是${per}的最高點` : v === lo ? `是${per}的最低點`
      : (v - lo) / (hi - lo) >= 0.8 ? `接近${per}的高點` : (v - lo) / (hi - lo) <= 0.2 ? `接近${per}的低點` : `位於${per}的中間`;
    if (def.kind === 'price') {
      const ch = v / rows[0].value - 1; const flat = Math.abs(ch) < 0.0005;
      const move = flat ? `${per}幾乎沒變` : id === 'usdtwd' ? `${per}美元${ch > 0 ? '升值' : '貶值'} ${nf(Math.abs(ch) * 100, 1)}%，台幣相對變${ch > 0 ? '弱' : '強'}` : `${per}${ch > 0 ? '上漲' : '下跌'} ${nf(Math.abs(ch) * 100, 1)}%`;
      return `${move.trim()}；現在${pos}。`;
    }
    const rare = rarity(all, v);
    return `現在${pos}${rare ? `；${rare}` : ''}。`;
  }
  // 多國比較：只放歷史夠長的，並從同一天起算；不然起點不同，線的高低沒有意義
  function compareSet(series, ids, key) {
    const per = ids.map((k) => [k, inRange(series[k] || [], key)]).filter(([, r]) => r.length > 1);
    if (!per.length) return { start: null, lines: [], left: [] };
    const first = per.map(([, r]) => r[0].as_of).sort()[0];
    const limit = new Date(Date.parse(first) + 10 * 86400000).toISOString().slice(0, 10);
    const ok = per.filter(([, r]) => r[0].as_of <= limit); const left = per.filter(([, r]) => r[0].as_of > limit).map(([k, r]) => ({ id: k, from: r[0].as_of }));
    const start = ok.map(([, r]) => r[0].as_of).sort().pop();
    const lines = ok.map(([k, r]) => {
      const base = r.filter((x) => x.as_of <= start).pop();
      const pts = [{ as_of: start, value: 0 }, ...r.filter((x) => x.as_of > start).map((x) => ({ as_of: x.as_of, value: (x.value / base.value - 1) * 100 }))];
      return { id: k, pts, last: pts[pts.length - 1].value };
    });
    return { start, lines, left };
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
      out.push({ id: 'stress', meters: ['vix', 'tw_vol'].filter((k) => last(k)), q: '市場緊張嗎？', a: [word(us, '美股'), word(tw, '台股')].filter(Boolean).join('、'), tone, why });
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
      out.push({ id: 'breadth', meters: ['tw_breadth'], q: '大多數股票是強是弱？', a, tone: b >= 60 ? 'calm' : b >= 40 ? 'warn' : 'bad', why: w });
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
  // 溫度計：每一段等寬，指針落在哪一段就是現在的狀態
  function meter(id, v) {
    const def = DEFS[id]; const z = zoneOf(def, v); if (!z) return '';
    const lo0 = def.min ?? def.view?.[0] ?? 0; const hi0 = def.max ?? def.view?.[1] ?? 100; const n = def.zones.length;
    const lo = z.i ? def.zones[z.i - 1][0] : lo0; const hi = z.i < n - 1 ? def.zones[z.i][0] : Math.max(hi0, lo + 1);
    const pos = ((z.i + Math.min(0.96, Math.max(0.04, (v - lo) / (hi - lo)))) / n) * 100;
    return `<div class="mc-meter" role="img" aria-label="${esc(`${def.short} ${fmt(def, v)}，屬於${z.name}`)}"><div class="mc-meter-h"><span>${esc(def.short)}</span><b>${esc(fmt(def, v))}</b></div>
      <div class="mc-meter-bar">${def.zones.map((q, i) => `<i class="${q[2]}${i === z.i ? ' on' : ''}"></i>`).join('')}<em style="left:${pos.toFixed(1)}%"></em></div>
      <div class="mc-meter-l">${def.zones.map((q, i) => `<span${i === z.i ? ' class="on"' : ''}>${esc(q[1])}</span>`).join('')}</div></div>`;
  }
  function readingPanel(series) {
    const r = readings(series);
    if (!r.length) return '';
    return `<details class="mc-read" id="macro-read"><summary>判斷依據：緊張、強弱、過熱是怎麼看的</summary>
      <div class="mc-read-grid">${r.map((x) => `<div class="mc-read-item ${esc(x.tone)}"><div class="mc-read-q">${esc(x.q)}</div><div class="mc-read-a">${esc(x.a)}</div>${(x.meters || []).map((k) => meter(k, series[k][series[k].length - 1].value)).join('')}<ul>${x.why.map((y) => `<li>${esc(y)}</li>`).join('')}</ul></div>`).join('')}</div>
      <p class="mc-note muted">VIX 的分界是常見慣例，其餘是本專案訂的參考值，沒有驗證過能預測漲跌，不是買賣訊號。</p></details>`;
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
  const QIAN = 3.75;
  const minPoints = (def) => def.minPoints || MIN_POINTS;
  const drawable = (id, rows) => (rows?.length || 0) >= minPoints(DEFS[id]);
  const waiting = (status) => String(status?.last_error || '').match(/累積中：?(.*)$/);

  function change(id, rows) {
    const def = DEFS[id]; const ch = changeOf(rows); if (!ch) return '';
    const up = ch.abs > 0; const dn = ch.abs < 0;
    const tone = def.kind !== 'price' ? 'flat' : def.tw ? (up ? 'tw-up' : dn ? 'tw-down' : '') : (up ? 'up' : dn ? 'down' : '');
    const unit = def.suffix === '%' ? ' 個百分點' : id === 'tx_foreign' ? ' 口' : ch.pct != null && !def.noPct ? `（${spct(ch.pct, 2)}）` : '';
    return `<span class="mc-chg ${tone}" data-dir="${up ? 'upd' : dn ? 'dnd' : ''}">${def.prev || '比前一次'} ${up ? '▲' : dn ? '▼' : '—'} ${nf(Math.abs(ch.abs), def.dec)}${unit}</span>`;
  }
  function dateLine(id, rows) {
    const last = rows[rows.length - 1]; const stale = daysSince(last.as_of) > (DEFS[id].stale || STALE_DAYS);
    return { stale, html: `<span class="mc-date muted">${esc(id === 'tw_retail_m' ? last.as_of.slice(0, 7) + ' 整月' : last.as_of)}${stale ? ' · <b class="warn-text">資料偏舊</b>' : ''}</span>` };
  }

  // 小卡：沒有走勢圖的指標（指數、歷史還太短、還沒有資料）
  function tile(id, rows, status, series = {}) {
    const def = DEFS[id]; const name = `${def.flag ? `<i class="mc-flag">${esc(def.flag)}</i>` : ''}${esc(def.name || def.short)}`;
    if (!rows?.length) {
      const w = waiting(status); const err = String(status?.last_error || '');
      const why = w ? `歷史累積中${w[1] ? `：${w[1]}` : ''}` : err.includes('等待') ? '等待隔天公布的成交總額' : err.startsWith('未啟用') ? '來源未啟用（見下方「資料來源與狀態」）' : '尚無資料';
      return `<div class="mc-card empty" id="mc-${esc(id)}"><div class="mc-name">${name}</div><div class="mc-val">—</div><div class="mc-sub muted">${esc(why)}</div></div>`;
    }
    const last = rows[rows.length - 1]; const d = dateLine(id, rows);
    let sub = def.kind === 'flow' ? flowSub(id, rows, series) : '';
    if (def.flag) sub = `距${rows.length >= 700 ? '近三年' : `近 ${rows.length} 個交易日`}高點 ${spct(last.value / Math.max(...rows.map((r) => r.value)) - 1)}`;
    const grow = !def.flag ? `<div class="mc-sub muted">歷史累積中：目前 ${rows.length} ${id === 'tw_retail_m' ? '個月' : '天'}，滿 ${minPoints(def)} ${id === 'tw_retail_m' ? '個月' : '天'}後畫圖</div>` : '';
    return `<div class="mc-card${d.stale ? ' stale' : ''}" id="mc-${esc(id)}" data-id="${esc(id)}"><div class="mc-name">${name}</div>
      <div class="mc-row"><div class="mc-val">${esc(fmt(def, last.value))}</div>${def.flag ? spark(rows, def.color) : ''}</div>
      <div>${change(id, rows)}</div>${sub ? `<div class="mc-sub">${esc(sub)}</div>` : ''}${grow}${d.html}</div>`;
  }

  // 圖卡：問題 → 現在的數字與狀態 → 一句話 → 圖 → 說明（收合）
  function chartBox(id, all, series) {
    const def = DEFS[id]; const last = all[all.length - 1]; const rows = inRange(all, range); const d = dateLine(id, all);
    const z = zoneOf(def, last.value); const label = id === 'crypto_fng' ? fngCn(last.label) || z?.name : z?.name;
    const say = [def.kind === 'flow' ? flowSub(id, all, series) : '', takeaway(id, all, range)].filter(Boolean).join('。').replace('。。', '。');
    const per = periodName(rows, range);
    const key = def.chart === 'shares' ? `<div class="mc-key">${SHARES.map(([k, l]) => `<span><i style="background:${DEFS[k].color}"></i>${l}</span>`).join('')}</div>`
      : def.chart === 'monthly' ? `<div class="mc-key"><span><i style="background:${def.color}"></i>散戶</span><span><i style="background:${DEFS.tw_foreign_m.color}"></i>外資</span></div>`
      : def.chart === 'turnover' && all.length > AVG_DAYS ? '<div class="mc-key"><span><i class="bar"></i>每日成交</span><span><i class="avg"></i>前 20 日平均</span></div>' : '';
    const recent = all.slice(-5).reverse().map((r) => `<tr><td>${esc(r.as_of)}</td><td>${esc(fmt(def, r.value))}</td></tr>`).join('');
    return `<figure class="mc-chart-card${d.stale ? ' stale' : ''}" id="mc-${esc(id)}" data-id="${esc(id)}">
      <figcaption>${esc(def.ask)}<small>${esc(def.name)}</small></figcaption>
      <div class="mc-now"><span class="mc-val">${esc(fmt(def, last.value))}</span>${label ? `<b class="mc-tag ${esc(z?.tone || '')}">${esc(label)}</b>` : ''}${change(id, all)}</div>
      <p class="mc-say">${esc(say)}</p>
      ${key}<div class="mc-chart"><canvas data-chart="${esc(id)}" role="img" aria-label="${esc(`${def.name}走勢圖。${say}`)}"></canvas></div>
      <div class="mc-foot-row"><span class="mc-hint">${esc(def.hint)}</span>${per.short ? `<span class="muted">資料從 ${esc(md(rows[0].as_of))} 開始累積</span>` : ''}${d.html}</div>
      <details class="mc-more"><summary>說明與最近數字</summary>${def.refNote ? `<p>${esc(def.refNote)}</p>` : ''}${id === 'gold_twd_qian' ? `<p>約 NT$${nf(last.value / QIAN, 0)}／公克。</p>` : ''}<table><tbody>${recent}</tbody></table></details></figure>`;
  }
  const SHARES = [['otc_sh_foreign', '外資'], ['otc_sh_trust', '投信'], ['otc_sh_dealer', '自營商'], ['otc_sh_other', '其他']];

  function compareBox(series, ids) {
    const c = compareSet(series, ids, range); const nm = (k) => DEFS[k].short.split(' ')[0];
    if (!c.lines.length) return '<figure class="mc-chart-card mc-wide"><div class="mc-chart empty muted">尚無資料</div></figure>';
    const sorted = [...c.lines].sort((a, b) => b.last - a.last);
    const say = `${md(c.start)} 到現在：${sorted.map((l) => `${nm(l.id)} ${spct(l.last / 100)}`).join('、')}。`;
    const left = c.left.map((x) => `${nm(x.id)}的資料從 ${md(x.from)} 才開始，還不能放進這個期間比較`).join('；');
    return `<figure class="mc-chart-card mc-wide"><figcaption>同一天出發，各漲跌多少？<small>以期間起點為 0%</small></figcaption>
      <p class="mc-say">${esc(say)}</p>${left ? `<p class="mc-left">${esc(left)}。${range !== '1m' ? '<button type="button" data-range="1m">改看 1 個月，三地一起比</button>' : ''}</p>` : ''}
      <div class="mc-chart tall"><canvas data-chart="compare" role="img" aria-label="${esc('美日台股市漲跌比較圖。' + say)}"></canvas></div>
      <div class="mc-foot-row"><span class="mc-hint">線在 0% 上面＝比起點高；線越高，這段期間漲越多</span></div></figure>`;
  }

  function buildStatus(status, series) {
    const lines = ALL_IDS.map((id) => {
      const s = status[id]; const rows = series[id] || [];
      const off = String(s?.last_error || '').startsWith('未啟用');
      const bad = off ? '' : s?.last_error;
      const state = off ? `<span class="warn-text">${esc(s.last_error)}</span>` : bad ? `<span class="bad-text">最近一次失敗：${esc(bad)}</span>` : s?.last_ok_at ? '正常' : rows.length ? '正常' : '<span class="warn-text">尚未抓取</span>';
      return { bad: !!bad || (off && !waiting(s) && !String(s.last_error).includes('等待')) || (!rows.length && !waiting(s)), html: `<div><b>${esc(DEFS[id].short)}</b><span>${esc(s?.source || '—')} · 最新 ${esc(s?.latest_as_of || rows[rows.length - 1]?.as_of || '—')}</span><span>${state}</span></div>` };
    });
    const anyBad = lines.some((l) => l.bad);
    return `<details class="macro-sources"${anyBad ? ' open' : ''}><summary>資料來源與狀態${anyBad ? '（有來源需要注意）' : ''}</summary>
      <div class="source-status">${lines.map((l) => l.html).join('')}</div>
      <p class="muted mc-foot">來源皆為免費，僅供個人研究，可能延遲或有誤，不是投資建議。VIX、美元兌台幣、S&amp;P 500、日經 225 優先取自聯準會聖路易分行 FRED（VIX 版權屬 CBOE，標普屬 S&amp;P Dow Jones Indices，日經屬日本經濟新聞社）；加權指數是本專案每天存的收盤資料，台股波動度由它計算；上市成交金額與融資來自臺灣證券交易所開放資料；上櫃佔比與當沖來自櫃買中心開放資料；每月佔比來自金管會開放資料；期貨部位來自臺灣期貨交易所開放資料（以上依政府資料開放授權條款使用）；美國金融壓力指數來自 Federal Reserve Bank of St. Louis, STLFSI4, retrieved from FRED；加密貨幣恐慌貪婪來自 <a href="https://alternative.me/crypto/fear-and-greed-index/" target="_blank" rel="noopener">alternative.me</a>。國際金價取自 <a href="https://gold-api.com" target="_blank" rel="noopener">gold-api.com</a> 的現貨價（每天抓一次，從開始抓的那天起累積，來源不保證正確）。台幣金價是「國際金價 × 匯率 ÷ 31.1035 × 3.75」的理論換算，不含銀樓或銀行加價。各市場收盤日與時區不同，請看每張卡片上的資料日期。<br>顏色：台灣項目（加權指數、台幣金價）用台灣慣例「紅漲綠跌」；其他用國際慣例「綠漲紅跌」；恐慌類讀數不用漲跌色。<br>This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.</p></details>`;
  }

  // ── 最上方的摘要：先講重點，再列出全部指標 ──
  // 每個指標一個短狀態；沒有分界的指標只寫變化，不硬下判斷
  function stateOf(id, all, key) {
    const def = DEFS[id]; if (!all?.length) return { text: '累積中', tone: 'none' };
    const last = all[all.length - 1]; const z = zoneOf(def, last.value);
    if (z) return { text: id === 'crypto_fng' ? fngCn(last.label) || z.name : z.name, tone: z.tone };
    if (def.kind === 'price') { const r = inRange(all, key); return { text: r.length > 1 ? `${spct(last.value / r[0].value - 1)}${periodName(r, key).short ? `（${md(r[0].as_of)} 起）` : ''}` : '累積中', tone: '' }; }
    if (id === 'tmf_ls') return { text: last.value > 0 ? '偏多' : last.value < 0 ? '偏空' : '相當', tone: '' };
    if (id === 'tx_foreign') return { text: last.value < 0 ? '淨空單' : '淨多單', tone: '' };
    if (id === 'tw_retail_m') return { text: `${+last.as_of.slice(5, 7)} 月資料`, tone: '' };
    const ch = changeOf(all); if (!ch) return { text: '累積中', tone: 'none' };
    const amt = def.suffix === '%' ? `${nf(Math.abs(ch.abs), def.dec)} 點` : `${nf(Math.abs(ch.pct) * 100, 1)}%`;
    return { text: `${ch.abs > 0 ? '▲' : ch.abs < 0 ? '▼' : '—'} ${amt}`, tone: '' };
  }
  function summary(series, key) {
    const has = (k) => series[k]?.length; const last = (k) => series[k][series[k].length - 1]; const r = Object.fromEntries(readings(series).map((x) => [x.id, x])); const say = [];
    if (r.stress) say.push(['fear', '氣氛', `${r.stress.a}。`]);
    const c = compareSet(series, SECTIONS.find((x) => x.compare).ids, key); const nm = (k) => DEFS[k].short.split(' ')[0];
    if (c.lines.length) {
      const own = c.left.map((x) => { const a = series[x.id]; const from = inRange(a, key)[0]; return `${nm(x.id)}只有 ${md(from.as_of)} 起的資料，${spct(last(x.id).value / from.value - 1)}`; });
      say.push(['world', '股市', `${md(c.start)} 到現在，${c.lines.map((l) => `${nm(l.id)} ${spct(l.last / 100)}`).join('、')}${own.length ? `；${own.join('；')}` : ''}。`]);
    }
    const f = []; if (has('tw_turnover')) f.push(`成交 ${fmt(DEFS.tw_turnover, last('tw_turnover').value)}，${takeaway('tw_turnover', series.tw_turnover, key).replace(/^現在/, '').split('；')[0].replace(/。$/, '')}`);
    if (r.breadth) f.push(r.breadth.a); if (r.heat) f.push(r.heat.tone === 'none' ? '短線有沒有過熱，歷史還不夠判斷' : `短線${r.heat.a}`);
    if (f.length) say.push(['flow', '台股', `${f.join('；')}。`]);
    const g = []; for (const [k, w] of [['gold_twd_qian', '台幣金價'], ['usdtwd', '美元兌台幣']]) if ((series[k]?.length || 0) > 1) { const a = inRange(series[k], key); g.push(`${w}${periodName(a, key).text} ${spct(last(k).value / a[0].value - 1)}`); }
    if (g.length) say.push(['gold', '黃金與台幣', `${g.join('；')}。`]);
    // 值得留意：落在警戒分區的指標，以及太久沒更新的資料
    const alert = ALL_IDS.filter((k) => has(k)).flatMap((k) => { const z = zoneOf(DEFS[k], last(k).value); const st = stateOf(k, series[k], key); return z && z.tone !== 'calm' ? [{ id: k, tone: z.tone, text: `${DEFS[k].short} ${fmt(DEFS[k], last(k).value)}（${st.text}）` }] : []; });
    const old = ALL_IDS.filter((k) => has(k) && daysSince(last(k).as_of) > (DEFS[k].stale || STALE_DAYS)).map((k) => ({ id: k, tone: 'none', text: `${DEFS[k].short}停在 ${last(k).as_of.slice(0, k === 'tw_retail_m' ? 7 : 10)}` }));
    return { say, alert: [...alert, ...old] };
  }
  function summaryPanel(series) {
    const s = summary(series, range); const days = ALL_IDS.flatMap((k) => (series[k]?.length ? [series[k][series[k].length - 1].as_of] : [])).sort(); if (!days.length) return '';
    const jump = (id, inner, cls) => `<a href="#mc-${esc(id)}" data-jump="mc-${esc(id)}" class="${cls}">${inner}</a>`;
    const cols = SECTIONS.map((x, i) => `<div class="mc-sum-col"><a class="mc-sum-h" href="#macro-${x.id}" data-jump="macro-${x.id}">${i + 1}　${esc(x.step)}</a>${[...x.ids, ...(x.extra || [])].map((id) => { const a = series[id]; const st = stateOf(id, a, range);
      return jump(id, `<span>${esc(DEFS[id].short)}</span><b>${a?.length ? esc(fmt(DEFS[id], a[a.length - 1].value)) : '—'}</b><em class="${esc(st.tone)}">${esc(st.text)}</em>`, 'mc-sum-row'); }).join('')}</div>`).join('');
    return `<section class="mc-sum" id="macro-summary" aria-label="全部指標摘要"><h3>重點摘要<small>最新資料 ${esc(days[days.length - 1])} · 帶正負號的 % 是所選期間的漲跌，▲▼ 是比前一次 · 點任一項看圖</small></h3>
      <dl class="mc-sum-say">${s.say.map(([, w, t]) => `<div><dt>${esc(w)}</dt><dd>${esc(t)}</dd></div>`).join('')}${s.alert.length ? `<div class="mc-sum-alert"><dt>值得留意</dt><dd>${s.alert.map((a) => jump(a.id, esc(a.text), a.tone)).join('')}</dd></div>` : ''}</dl>
      <div class="mc-sum-grid">${cols}</div></section>`;
  }

  function draw() {
    if (!host || !cache || host.hidden) return;
    destroy();
    const { series, status } = cache;
    const rangeBar = `<div class="macro-bar"><div class="seg glass" role="tablist" aria-label="時間範圍">${RANGES.map(([k, l]) => `<button role="tab" data-range="${k}" aria-selected="${k === range}">${l}</button>`).join('')}</div><span class="muted">時間範圍套用到下方所有圖表</span></div>`;
    const sections = SECTIONS.map((sec) => {
      const block = (ids, eq) => {
        const big = ids.filter((id) => drawable(id, series[id])); const small = ids.filter((id) => !big.includes(id));
        const charts = big.length ? `<div class="mc-charts${eq && big.length === 3 ? ' eq' : ''}">${big.map((id) => chartBox(id, series[id], series)).join('')}</div>` : '';
        const tiles = small.length ? `<div class="mc-cards">${small.map((id) => tile(id, series[id], status[id], series)).join('')}</div>` : '';
        return charts + tiles;
      };
      let body;
      if (sec.compare) {
        const vol = sec.extra.filter((id) => drawable(id, series[id])); const wait = sec.extra.filter((id) => !vol.includes(id));
        body = `<div class="mc-cards">${[...sec.ids, ...wait].map((id) => tile(id, series[id], status[id], series)).join('')}</div>${compareBox(series, sec.ids)}${vol.length ? block(vol) : ''}`;
      } else if (sec.groups) body = sec.groups.map(([name, ids]) => `<h4 class="mc-h4">${esc(name)}</h4>${block(ids)}`).join('');
      else body = block(sec.ids, sec.gold);
      let split = '';
      if (sec.gold) {
        const sp = goldSplit(inRange(series.gold_twd_qian || [], range), series.gold_usd || []);
        if (sp) split = `<p class="mc-split">所選期間（${esc(sp.from)} → ${esc(sp.to)}）：台幣金價 <b>${spct(sp.total)}</b> ＝ 國際金價 <b>${spct(sp.gold)}</b>、美元兌台幣 <b>${spct(sp.fx)}</b>。</p>`;
      }
      return `<section class="mc-section" id="macro-${sec.id}"><h3>${esc(sec.title)}</h3><p class="mc-lead">${esc(sec.lead)}</p>${split}${body}</section>`;
    }).join('');
    host.innerHTML = `<div class="macro-head"><h2>市場情緒與黃金</h2>${rangeBar}</div>${summaryPanel(series)}${readingPanel(series)}${sections}${buildStatus(status, series)}`;
    host.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => { range = b.dataset.range; draw(); }));
    host.querySelectorAll('[data-jump]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); document.getElementById(a.dataset.jump)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); }));
    drawCharts(series);
  }

  const css = (name, fb) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb;
  const theme = () => ({ ink: css('--ink', '#222'), muted: css('--muted', '#888'), line: css('--valid', '#4766ea'), surface: css('--chart-surface', '#fff'), calm: css('--growth', '#12a883'), warn: css('--access', '#df8a14'), bad: css('--crowd', '#de4259') });
  const FONT = '12px -apple-system, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
  const shortDate = (l) => (range === '1y' || range === '3y' ? `${l.slice(0, 4)}/${+l.slice(5, 7)}` : md(l));

  function baseOptions(t, right = 12) {
    return {
      responsive: true, maintainAspectRatio: false, animation: false, layout: { padding: { right, top: 4 } },
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { maxTicksLimit: 5, maxRotation: 0, color: t.muted, autoSkipPadding: 20, callback(value) { return shortDate(String(this.getLabelForValue(value))); } }, grid: { display: false }, border: { color: 'rgba(128,128,128,.3)' } },
        y: { ticks: { color: t.muted, maxTicksLimit: 5 }, grid: { color: 'rgba(128,128,128,.14)' }, border: { display: false } },
      },
    };
  }

  // 分區色帶：現在所在的那一段比較深，名稱寫在右邊，不壓到線
  const zonePlugin = {
    id: 'zones',
    beforeDatasetsDraw(chart, _a, o) {
      if (!o.zones) return; const { ctx, chartArea: a, scales: { y } } = chart; let lo = -Infinity;
      ctx.save(); ctx.font = FONT; ctx.textBaseline = 'middle';
      o.zones.forEach(([hi, name, tone], i) => {
        const top = Math.max(a.top, y.getPixelForValue(Math.min(hi, y.max))); const bot = Math.min(a.bottom, y.getPixelForValue(Math.max(lo, y.min))); lo = hi;
        if (bot - top < 1) return; const on = i === o.now;
        ctx.globalAlpha = on ? 0.24 : 0.08; ctx.fillStyle = o.t[tone]; ctx.fillRect(a.left, top, a.right - a.left, bot - top);
        ctx.globalAlpha = 1; if (bot - top < 13) return;
        ctx.fillStyle = on ? o.t.ink : o.t.muted; ctx.font = on ? `600 ${FONT}` : FONT; ctx.fillText(name, a.right + 8, (top + bot) / 2);
      });
      ctx.restore();
    },
  };
  // 標出最高、最低與現在；價格類另外畫「期初」線
  const marksPlugin = {
    id: 'marks',
    beforeDatasetsDraw(chart, _a, o) {
      if (o.base == null) return; const { ctx, chartArea: a, scales: { y } } = chart; const py = y.getPixelForValue(o.base);
      ctx.save(); ctx.setLineDash([6, 4]); ctx.strokeStyle = o.t.muted; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(a.left, py); ctx.lineTo(a.right, py); ctx.stroke();
      ctx.font = FONT; ctx.fillStyle = o.t.muted; ctx.textBaseline = 'middle'; ctx.fillText('期初', a.right + 8, py); ctx.restore();
    },
    afterDatasetsDraw(chart, _a, o) {
      const pts = chart.getDatasetMeta(0).data; const v = o.vals; if (!v?.length) return; const { ctx, chartArea: a } = chart; const n = v.length - 1;
      const dot = (p, r) => { ctx.beginPath(); ctx.arc(p.x, p.y, r + 2, 0, 7); ctx.fillStyle = o.t.surface; ctx.fill(); ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fillStyle = o.t.line; ctx.fill(); };
      ctx.save(); ctx.font = FONT;
      const hi = v.indexOf(Math.max(...v)); const lo = v.indexOf(Math.min(...v));
      if (hi !== lo) [[hi, '最高', -1], [lo, '最低', 1]].forEach(([i, word, dir]) => {
        if (i === n) return; const p = pts[i]; dot(p, 3);
        const text = `${word} ${o.fmt(v[i])}（${md(o.dates[i])}）`; const w = ctx.measureText(text).width;
        const x = Math.min(Math.max(p.x - w / 2, a.left + 2), a.right - w - 2); let y = p.y + dir * 12; y = Math.min(Math.max(y, a.top + 8), a.bottom - 7);
        ctx.textBaseline = 'middle'; ctx.lineWidth = 3; ctx.lineJoin = 'round'; ctx.strokeStyle = o.t.surface; ctx.strokeText(text, x, y); ctx.fillStyle = o.t.ink; ctx.fillText(text, x, y);
      });
      dot(pts[n], 5); ctx.restore();
    },
  };
  // 比較圖：名稱與漲跌直接寫在線的尾端
  const endPlugin = {
    id: 'ends',
    afterDatasetsDraw(chart, _a, o) {
      const { ctx, chartArea: a } = chart; const L = chart.data.datasets.map((d, i) => { const m = chart.getDatasetMeta(i).data; let k = d.data.length - 1; while (k > 0 && d.data[k] == null) k -= 1; return { p: m[k], y: m[k].y, text: d.endText, color: d.borderColor }; }).sort((p, q) => p.y - q.y);
      for (let i = 1; i < L.length; i += 1) L[i].y = Math.max(L[i].y, L[i - 1].y + 17);
      const over = L.length ? L[L.length - 1].y - (a.bottom - 6) : 0; if (over > 0) L.forEach((l) => { l.y -= over; });
      ctx.save(); ctx.font = `600 ${FONT}`; ctx.textBaseline = 'middle';
      L.forEach((l) => {
        ctx.beginPath(); ctx.arc(l.p.x, l.p.y, 6, 0, 7); ctx.fillStyle = o.t.surface; ctx.fill(); ctx.beginPath(); ctx.arc(l.p.x, l.p.y, 4, 0, 7); ctx.fillStyle = l.color; ctx.fill();
        ctx.fillRect(a.right + 10, l.y - 5, 4, 10); ctx.fillStyle = o.t.ink; ctx.fillText(l.text, a.right + 19, l.y);
      });
      ctx.restore();
    },
  };
  const tip = (label) => ({ displayColors: false, callbacks: { label } });

  function drawFlow(cv, id, series, t) {
    const def = DEFS[id]; const all = series[id] || []; const rows = inRange(all, id === 'tw_retail_m' && !['1y', '3y'].includes(range) ? '1y' : range);
    const options = baseOptions(t); const labels = rows.map((r) => r.as_of);
    const line = (k, data) => ({ label: DEFS[k].short, data, borderColor: DEFS[k].color, backgroundColor: DEFS[k].color, borderWidth: 2, pointRadius: 3, spanGaps: false });
    const pick = (k) => { const m = new Map((series[k] || []).map((r) => [r.as_of, r.value])); return labels.map((d) => m.get(d) ?? null); };
    const lastOn = (c) => rows.map((_, i) => (i === rows.length - 1 ? c : c + '66'));   // 最新一根最深
    let datasets; let type = 'bar'; const bar = { maxBarThickness: 24, borderRadius: 4 };
    if (def.chart === 'turnover') {
      const avg = priorAvg(all).slice(all.length - rows.length);
      datasets = [{ type: 'line', label: '前 20 日平均', data: avg, borderColor: t.warn, borderWidth: 2, pointRadius: 0 }, { ...bar, label: '成交金額', data: rows.map((r) => r.value), backgroundColor: lastOn(t.line) }];
      options.scales.y.beginAtZero = true;
    } else if (def.chart === 'shares') {
      datasets = SHARES.map(([k, l]) => ({ label: l, data: pick(k), backgroundColor: DEFS[k].color, borderColor: t.surface, borderWidth: { top: 2 }, categoryPercentage: 0.9, barPercentage: 0.9, maxBarThickness: 24 }));
      options.scales.x.stacked = true; options.scales.y.stacked = true; options.scales.y.max = 100;
    } else if (def.chart === 'monthly') {
      type = 'line'; const months = [];                     // 補上沒有資料的月份，線才不會跨過去
      for (let d = new Date(labels[0] + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= labels[labels.length - 1]; d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 10));
      labels.splice(0, labels.length, ...months);
      datasets = [{ ...line('tw_retail_m', pick('tw_retail_m')), label: '散戶' }, line('tw_foreign_m', pick('tw_foreign_m'))];
      options.scales.x.ticks.callback = function (v) { const l = String(this.getLabelForValue(v)); return `${l.slice(0, 4)}/${+l.slice(5, 7)}`; };
    } else {
      datasets = [{ ...bar, label: def.short, data: rows.map((r) => r.value), backgroundColor: lastOn(t.line) }];
    }
    options.plugins.tooltip = { callbacks: { label: (c) => `${c.dataset.label}：${fmt(def, c.parsed.y)}` } };
    charts.push(new Chart(cv, { type, data: { labels, datasets }, options }));
  }

  function drawCompare(cv, series, t) {
    const c = compareSet(series, SECTIONS.find((x) => x.compare).ids, range); if (!c.lines.length) return;
    const labels = [...new Set(c.lines.flatMap((l) => l.pts.map((x) => x.as_of)))].sort();
    const options = baseOptions(t, 96); const sign = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${nf(Math.abs(v), 0)}%`;
    options.scales.y.ticks.callback = sign; options.scales.y.grid.color = (g) => (g.tick.value === 0 ? 'rgba(128,128,128,.7)' : 'rgba(128,128,128,.14)');
    options.plugins.tooltip = { callbacks: { label: (x) => `${x.dataset.label}：${spct(x.parsed.y / 100)}` } }; options.plugins.ends = { t };
    const datasets = c.lines.map((l) => { const m = new Map(l.pts.map((x) => [x.as_of, x.value])); const col = DEFS[l.id].color;
      return { label: DEFS[l.id].short, endText: `${DEFS[l.id].short.split(' ')[0]} ${spct(l.last / 100)}`, data: labels.map((d) => m.get(d) ?? null), borderColor: col, backgroundColor: col, borderWidth: 2, pointRadius: 0, pointHitRadius: 8, spanGaps: true }; });
    charts.push(new Chart(cv, { type: 'line', data: { labels, datasets }, options, plugins: [endPlugin] }));
  }

  function drawLine(cv, id, series, t) {
    const def = DEFS[id]; const rows = inRange(series[id] || [], range); const v = rows.map((r) => r.value); const z = zoneOf(def, v[v.length - 1]);
    const options = baseOptions(t, def.zones ? 66 : def.kind === 'price' ? 40 : 12); const y = options.scales.y;
    const hi = Math.max(...v); const lo = Math.min(...v);
    if (def.zones) {
      const cuts = def.zones.slice(0, -1).map((q) => q[0]);
      if (num(def.min)) { y.min = def.min; y.max = def.max; } else if (def.view) { const pad = (def.view[1] - def.view[0]) * 0.08; y.min = Math.min(def.view[0], lo - pad); y.max = Math.max(def.view[1], hi + pad); }
      y.afterBuildTicks = (ax) => { ax.ticks = [...(num(def.min) ? [def.min, def.max] : []), ...cuts].sort((a, b) => a - b).map((value) => ({ value })); };   // 刻度只留分界
      y.ticks.autoSkip = false; y.grid.display = false;
    } else {
      const span = Math.max(hi - lo, Math.abs(hi) * (def.minSpan || 0)) || 1; const mid = (hi + lo) / 2;   // 變動很小時不放大成大起大落
      y.min = mid - span * 0.68; y.max = mid + span * 0.68; y.ticks.includeBounds = false;
      y.ticks.callback = (q) => (def.prefix || '') + nf(q, span < 5 ? 1 : 0) + (def.suffix === '%' ? '%' : '');
    }
    options.plugins.zones = { zones: def.zones, now: z?.i, t };
    options.plugins.marks = { vals: v, dates: rows.map((r) => r.as_of), base: def.kind === 'price' ? v[0] : null, fmt: (q) => nf(q, Math.abs(q) >= 1000 ? 0 : Math.min(def.dec, Math.abs(q) < 1 ? 2 : 1)), t };
    options.plugins.tooltip = tip((c) => { const r = rows[c.dataIndex]; const cn = id === 'crypto_fng' ? fngCn(r?.label) : zoneOf(def, c.parsed.y)?.name; return `${fmt(def, c.parsed.y)}${cn ? '・' + cn : ''}`; });
    charts.push(new Chart(cv, { type: 'line', data: { labels: rows.map((r) => r.as_of), datasets: [{ data: v, borderColor: t.line, backgroundColor: t.line, borderWidth: 2, pointRadius: 0, pointHitRadius: 8 }] }, options, plugins: [zonePlugin, marksPlugin] }));
  }

  function drawCharts(series) {
    if (typeof Chart === 'undefined') return;
    const t = theme();
    host.querySelectorAll('canvas[data-chart]').forEach((cv) => {
      const id = cv.dataset.chart;
      if (id === 'compare') drawCompare(cv, series, t); else if (DEFS[id].chart) drawFlow(cv, id, series, t); else drawLine(cv, id, series, t);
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

  globalThis.Macro = { render, destroy, invalidate, _t: { volZone, fmt, inRange, percentile, changeOf, vixZone, fngCn, goldSplit, spct, priorAvg, flowSub, readings, zoneOf, periodName, rarity, takeaway, compareSet, stateOf, summary, RANGES, DEFS, SECTIONS } };
})();
