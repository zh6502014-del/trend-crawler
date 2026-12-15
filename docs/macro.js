/* 市場情緒與黃金分頁：恐慌指數、全球主要股市（GDP 前五大）、黃金與匯率，全部在同一頁。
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
    tw_vix: { short: '台灣 VIX', title: '台灣 VIX（臺指選擇權波動率指數）', kind: 'risk', color: '#e8921c', dec: 2 },
    crypto_fng: { short: '加密貨幣恐慌貪婪', title: '加密貨幣恐慌貪婪指數', kind: 'risk', color: '#14b08b', dec: 0, min: 0, max: 100, refs: [[25, '25'], [75, '75']], refNote: '0 = 極度恐慌、100 = 極度貪婪；衡量的是加密貨幣市場，不是股市。虛線 25、75 只是參考。' },
    idx_tw: { short: '台灣 加權指數', title: '台灣 加權指數', kind: 'price', color: '#d9487d', dec: 2, flag: '台', tw: true, dash: true },
    idx_us: { short: '美國 S&P 500', title: '美國 S&P 500', kind: 'price', color: '#4d6ef0', dec: 2, flag: '美' },
    idx_cn: { short: '中國 上證綜合', title: '中國 上證綜合', kind: 'price', color: '#e5465c', dec: 2, flag: '中' },
    idx_de: { short: '德國 DAX', title: '德國 DAX', kind: 'price', color: '#e8921c', dec: 2, flag: '德' },
    idx_jp: { short: '日本 日經 225', title: '日本 日經 225', kind: 'price', color: '#14b08b', dec: 2, flag: '日' },
    idx_in: { short: '印度 Nifty 50', title: '印度 Nifty 50', kind: 'price', color: '#9b6bd6', dec: 2, flag: '印' },
    gold_usd: { short: '國際金價', title: '國際金價（美元／盎司）', kind: 'price', color: '#c9a227', dec: 2, prefix: '$' },
    usdtwd: { short: '美元兌台幣', title: '美元兌新台幣', kind: 'price', color: '#4d6ef0', dec: 3 },
    gold_twd_qian: { short: '台幣金價（每台錢）', title: '台幣金價（每台錢，換算）', kind: 'price', color: '#a86f1a', dec: 0, prefix: 'NT$', tw: true },
  };
  const SECTIONS = [
    { id: 'fear', title: '① 恐慌與情緒', ids: ['vix', 'tw_vix', 'crypto_fng'] },
    { id: 'world', title: '② 全球主要股市（名目 GDP 前五大經濟體＋台灣）', ids: ['idx_tw', 'idx_us', 'idx_cn', 'idx_de', 'idx_jp', 'idx_in'], compare: true },
    { id: 'gold', title: '③ 黃金與匯率', ids: ['gold_usd', 'usdtwd', 'gold_twd_qian'], gold: true },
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
  const fmt = (def, v) => (num(v) ? (def.prefix || '') + nf(v, def.dec) : '—');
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
  function card(id, rows, status) {
    const def = DEFS[id];
    if (!rows?.length) {
      const off = String(status?.last_error || '').startsWith('未啟用');
      return `<div class="mc-card empty"><div class="mc-name">${esc(def.short)}</div><div class="mc-val">—</div><div class="mc-sub muted">${off ? '來源未啟用（見下方「資料來源與狀態」）' : '尚無資料'}</div></div>`;
    }
    const last = rows[rows.length - 1]; const ch = changeOf(rows);
    const stale = daysSince(last.as_of) > STALE_DAYS;
    const high = Math.max(...rows.map((r) => r.value)); const pctl = percentile(rows, last.value);
    let tag = ''; let tagCls = '';
    if (id === 'vix') [tag, tagCls] = vixZone(last.value);
    else if (id === 'crypto_fng') { tag = fngCn(last.label); tagCls = last.value < 45 ? 'warn' : ''; }
    let sub;
    if (def.kind === 'price' && def.flag) sub = `距${rows.length >= 700 ? '近三年' : `近 ${rows.length} 個交易日`}高點 ${spct(last.value / high - 1)}`;
    else if (pctl != null) sub = `近 ${rows.length >= 700 ? '3 年' : rows.length + ' 個交易日'}第 ${pctl} 百分位`;
    else sub = '歷史累積中';
    if (id === 'tw_vix' && rows.length < 250) sub = `${pctl != null ? `目前 ${rows.length} 筆中第 ${pctl} 百分位` : '歷史累積中'}（每天累積）`;
    const dir = !ch || !ch.abs ? '' : ch.abs > 0 ? 'upd' : 'dnd';
    const tone = def.kind === 'risk' ? (ch && ch.abs > 0 ? 'risk-up' : 'risk-dn') : (def.tw ? (ch && ch.abs > 0 ? 'tw-up' : ch && ch.abs < 0 ? 'tw-down' : '') : (ch && ch.abs > 0 ? 'up' : ch && ch.abs < 0 ? 'down' : ''));
    const chg = ch ? `<span class="mc-chg ${tone}" data-dir="${dir}">${ch.abs > 0 ? '▲' : ch.abs < 0 ? '▼' : '—'} ${nf(Math.abs(ch.abs), def.dec)}${ch.pct != null ? `（${spct(ch.pct, 2)}）` : ''}</span>` : '';
    const extra = id === 'gold_twd_qian' ? `<div class="mc-sub muted">約 NT$${nf(last.value / QIAN, 0)}／公克</div>` : '';
    return `<div class="mc-card${stale ? ' stale' : ''}" data-id="${esc(id)}">
      <div class="mc-name">${def.flag ? `<i class="mc-flag">${esc(def.flag)}</i>` : ''}${esc(def.short)}${tag ? `<b class="mc-tag ${esc(tagCls)}">${esc(tag)}</b>` : ''}</div>
      <div class="mc-row"><div class="mc-val">${esc(fmt(def, last.value))}</div>${spark(rows, def.color)}</div>
      <div>${chg}</div>
      <div class="mc-sub muted">${esc(sub)}</div>${extra}
      <div class="mc-date muted">${esc(last.as_of)}${stale ? ' · <b class="warn-text">資料偏舊</b>' : ''}</div></div>`;
  }
  const QIAN = 3.75;

  function chartBox(id, rows) {
    const def = DEFS[id];
    return `<figure class="mc-chart-card"><figcaption>${esc(def.title)}</figcaption>
      ${rows?.length ? `<div class="mc-chart"><canvas data-chart="${esc(id)}" role="img" aria-label="${esc(def.title)}走勢圖"></canvas></div>`
        : '<div class="mc-chart empty muted">尚無資料。請先在 Supabase 執行遷移，再手動執行一次 macro-crawl。</div>'}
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
      <p class="muted mc-foot">來源皆為免費，僅供個人研究，可能延遲或有誤，不是投資建議。VIX、美元兌台幣、S&amp;P 500、日經 225 優先取自聯準會聖路易分行 FRED（VIX 版權屬 CBOE，標普屬 S&amp;P Dow Jones Indices，日經屬日本經濟新聞社）；台灣 VIX 來自臺灣期貨交易所（編製公式由 CBOE／S&amp;P 授權），頁面只提供近三個月，之後每天累積；加權指數是本專案每天存的證交所收盤資料；加密貨幣恐慌貪婪來自 <a href="https://alternative.me/crypto/fear-and-greed-index/" target="_blank" rel="noopener">alternative.me</a>。國際金價取自 <a href="https://gold-api.com" target="_blank" rel="noopener">gold-api.com</a> 的現貨價（每天抓一次，從開始抓的那天起累積，來源不保證正確）；上證、DAX、Nifty 只有 Yahoo Finance 可抓，預設不啟用（見 README）。台幣金價是「國際金價 × 匯率 ÷ 31.1035 × 3.75」的理論換算，不含銀樓或銀行加價。各市場收盤日與時區不同，請看每張卡片上的資料日期。<br>顏色：台灣項目（加權指數、台幣金價）用台灣慣例「紅漲綠跌」；其他用國際慣例「綠漲紅跌」；恐慌類讀數不用漲跌色。</p></details>`;
  }

  function summaryLine(series) {
    const last = (id) => series[id]?.[series[id].length - 1];
    const parts = [];
    const v = last('vix'); if (v) parts.push(`VIX ${nf(v.value, 1)}（${vixZone(v.value)[0]}）`);
    const t = last('tw_vix'); if (t) parts.push(`台灣 VIX ${nf(t.value, 1)}`);
    const f = last('crypto_fng'); if (f) parts.push(`加密貨幣 ${fngCn(f.label) || nf(f.value, 0)} ${nf(f.value, 0)}`);
    const g = last('gold_twd_qian'); if (g) parts.push(`台幣金價 NT$${nf(g.value, 0)}／錢`);
    const x = last('usdtwd'); if (x) parts.push(`美元兌台幣 ${nf(x.value, 3)}`);
    return parts.length ? `<p class="mc-today"><b>今日讀數</b>　${parts.map(esc).join('　｜　')}</p>` : '';
  }

  function draw() {
    if (!host || !cache || host.hidden) return;
    destroy();
    const { series, status } = cache;
    const rangeBar = `<div class="macro-bar"><div class="seg glass" role="tablist" aria-label="時間範圍">${RANGES.map(([k, l]) => `<button role="tab" data-range="${k}" aria-selected="${k === range}">${l}</button>`).join('')}</div><span class="muted">時間範圍套用到下方所有圖表</span></div>`;
    const sections = SECTIONS.map((sec) => {
      const cards = sec.ids.map((id) => card(id, series[id], status[id])).join('');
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
    host.innerHTML = `<div class="macro-head"><h2>市場情緒與黃金</h2>${rangeBar}</div>${summaryLine(series)}${sections}${buildStatus(status, series)}`;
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

  function drawCharts(series) {
    if (typeof Chart === 'undefined') return;
    host.querySelectorAll('canvas[data-chart]').forEach((cv) => {
      const id = cv.dataset.chart;
      if (id === 'compare') {
        const per = Object.fromEntries(SECTIONS[1].ids.map((k) => [k, inRange(series[k] || [], range)]));
        const labels = [...new Set(Object.values(per).flatMap((r) => r.map((x) => x.as_of)))].sort();
        const { options, muted } = baseOptions(null);
        options.plugins.legend = { display: true, labels: { color: muted, boxWidth: 12 } };
        options.plugins.tooltip = { callbacks: { label: (c) => `${c.dataset.label}：${num(c.parsed.y) ? c.parsed.y.toFixed(1) : '—'}` } };
        options.scales.y.ticks.callback = (v) => v;
        const datasets = SECTIONS[1].ids.filter((k) => per[k].length).map((k) => {
          const m = new Map(per[k].map((x) => [x.as_of, x.value])); const base = per[k][0].value;
          return { label: DEFS[k].short, data: labels.map((d) => (m.has(d) ? (m.get(d) / base) * 100 : null)), borderColor: DEFS[k].color, backgroundColor: DEFS[k].color, borderWidth: DEFS[k].dash ? 3 : 2, borderDash: DEFS[k].dash ? [6, 4] : [], pointRadius: 0, pointHitRadius: 8, tension: 0.1, spanGaps: true };
        });
        charts.push(new Chart(cv, { type: 'line', data: { labels, datasets }, options, plugins: [refPlugin] }));
        return;
      }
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

  globalThis.Macro = { render, destroy, invalidate, _t: { fmt, inRange, percentile, changeOf, vixZone, fngCn, goldSplit, spct, RANGES, DEFS, SECTIONS } };
})();
