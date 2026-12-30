/* 趨勢爬蟲 dashboard. Plain JS, no build step.
   Libraries (all MIT): supabase-js, Tabulator, Chart.js. Everything from the database goes through esc()
   before it touches innerHTML, because company names come from third-party sources. */
(() => {
  'use strict';

  const Research = window.Research;
  const CFG = window.APP_CONFIG || {};
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ── formatting ──────────────────────────────────────────────────────────
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const nf = (v, d = 0) => (isNum(v) ? v.toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
  const compact = (v) => {
    if (!isNum(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return (v / 1e3).toFixed(0) + 'K';
    return v.toFixed(0);
  };
  const usd = (v) => (isNum(v) ? (v < 0 ? '−$' : '$') + compact(Math.abs(v)) : '—');
  const pct = (v, d = 0) => (isNum(v) ? (v * 100).toFixed(d) + '%' : '—');
  const spct = (v, d = 0) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v * 100).toFixed(d) + '%' : '—');
  const tone = (v) => (!isNum(v) || v === 0 ? '' : v > 0 ? 'up' : 'down');
  const clamp = (v) => Math.max(0, Math.min(100, isNum(v) ? v : 0));
  const safeUrl = (u) => {
    if (!u) return null;
    try {
      const x = new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u);
      return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null;
    } catch { return null; }
  };
  const daysSince = (isoDate) => Math.floor((Date.now() - new Date(isoDate + 'T00:00:00Z').getTime()) / 86400000);
  const todayStr = () => new Date().toISOString().slice(0, 10);
  const daysUntil = (iso) => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(todayStr() + 'T00:00:00Z')) / 86400000);
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  };

  const MOBILE = matchMedia('(max-width: 720px)');
  const EXCH = { TWSE: '上市', TPEx: '上櫃', TPEX: '上櫃' };

  const FLAGS = {
    revenue_history_short: { label: '營收歷史待補', tone: '', help: '尚未取得可比較的連續六個月營收；缺漏不代表零成長。' },
    stale_revenue: { label: '營收月份過期', tone: '', help: '最近營收月份較舊，請核對資料來源。' },
    overheated: { label: '過熱', tone: 'risk', help: '近 1 個月漲了 25% 以上。這類股票波動大，之後可能續漲，也比較常大跌。' },
    weakening: { label: '轉弱', tone: 'risk', help: '近 1 個月跌了 10% 以上，而且離近一年高點 30% 以上。' },
    short_runway: { label: '現金跑道短', tone: 'risk', help: '最近一季淨利為負，若虧損持續，以現有現金估計撐不到一年。' },
    deep_loss: { label: '虧損深', tone: 'risk', help: '淨利率遠低於零，每賺一塊錢營收就虧很多。' },
    high_debt: { label: '負債高', tone: '', help: '負債權益比偏高，景氣或利率變差時更脆弱。' },
    dilution: { label: '股本稀釋', tone: '', help: '流通股數比約半年前增加不少，既有股東的比例被攤薄。' },
    thin_volume: { label: '成交薄', tone: '', help: '日均成交額偏低，小額也可能買貴、賣不掉。' },
    micro_cap: { label: '市值極小', tone: '', help: '市值很小，價格波動與資訊落差都會放大。' },
    crowded: { label: '已擁擠', tone: '', help: 'Hacker News 提及與成交額都偏高，已經有不少人注意到，資訊落差變小。' },
    inst_buy: { label: '法人買超', tone: '', help: '只提供上櫃股。近 20 日三大法人（外資、投信、自營商）合計買超，占同期成交量 10% 以上（約前四分之一），而且最近 5 日仍在買。' },
    trust_buy: { label: '投信連買', tone: '', help: '只提供上櫃股。投信（國內基金）連續 3 個交易日以上淨買超，算到最新一個交易日。只是資料標示，不影響分數；單日買賣超可能受基金調整持股影響。' },
    rev_high: { label: '營收創高', tone: '', help: '最新公布的月營收，高於前 11 個月中任何一個月（創 12 個月新高）。只是資料標示，不影響分數。' },
    multi_signal: { label: '多訊號共振', tone: '', help: '成長、驗證兩個支柱各 70 分以上，加上「營收創高」「法人買超」，四項中亮了至少三項。上市股沒有法人資料，要前三項全亮。只是資料標示，不影響分數。' },
    high_pledge: { label: '董監設質高', tone: '', help: '董事與監察人持股中，已質押的比例達 30% 以上；股價下跌時可能被迫補繳或賣股。' },
    insider_selling: { label: '內部人申報轉讓', tone: '', help: '內部人申報預定轉讓（可能是賣出、贈與或信託），股數達已發行股數 0.2% 以上。' },
    data_thin: { label: '資料不足', tone: '', help: '季度財報不足四季或缺毛利率（金融業看淨利率），這個分數可信度較低。' },
    stale_fundamentals: { label: '基本面待更新', tone: '', help: '基本面已超過例行更新期限；更新失敗或仍在排隊，請查看來源日期。' },
  };
  const RISK = new Set(['overheated', 'weakening', 'short_runway', 'deep_loss', 'high_debt', 'dilution']);

  const state = {
    sb: null, started: false, loading: false, controlsWired: false, runs: [], loadErrors: {}, rows: [], raises: [], run: null,
    watch: new Map(), tab: 'main', tq: '', tsector: '', tmin: 0, tgrow: false, ttpex: false, tinst: false, reportLoaded: {}, q: '', sector: '', minScore: 0, hideRisk: false, rq: '', ropen: true,
    maxCap: 0, minStreak: 0, onlyNew: false, smartOnly: false, watchOnly: false, portal: '', soon: false, view: 'all', saved: [],
    stockTable: null, raiseTable: null, stockReady: false, raiseReady: false,
    charts: [], current: null, lastFocus: null, reportRequest: 0, loginPending: false,
  };
  const filterKey = 'trend-crawler.filters.v1';
  const textFilters = ['q', 'sector', 'rq', 'portal', 'tq', 'tsector', 'view'];
  const boolFilters = ['hideRisk', 'ropen', 'onlyNew', 'smartOnly', 'watchOnly', 'soon', 'tgrow', 'ttpex', 'tinst'];
  const numberFilters = { minScore: 80, maxCap: Number.MAX_SAFE_INTEGER, minStreak: 100, tmin: 60 };
  const tabs = ['research', 'main', 'watch', 'raise', 'heat', 'report', 'tw', 'twwatch', 'twheat', 'twreport', 'twresearch', 'macro'];
  const isTaiwan = () => state.tab.startsWith('tw');
  function saveFilters() {
    store.set(filterKey, Object.fromEntries(['tab', ...textFilters, ...boolFilters, ...Object.keys(numberFilters)].map((k) => [k, state[k]])));
    renderFilterToggle();
  }
  function restoreFilters() {
    const s = store.get(filterKey) || {};
    for (const key of textFilters) if (typeof s[key] === 'string') state[key] = s[key];
    for (const key of boolFilters) if (typeof s[key] === 'boolean') state[key] = s[key];
    for (const [key, max] of Object.entries(numberFilters)) if (isNum(s[key])) state[key] = Math.max(0, Math.min(max, s[key]));
    if (tabs.includes(s.tab)) state.tab = s.tab;
  }

  function syncFilters() {
    for (const [id, key] of Object.entries({ 'f-q': 'q', 'f-sector': 'sector', 'f-min': 'minScore', 'r-q': 'rq', 'r-portal': 'portal', 't-q': 'tq', 't-sector': 'tsector', 't-min': 'tmin' })) $('#' + id).value = state[key];
    for (const [id, key] of Object.entries({ 'f-risk': 'hideRisk', 'f-smart': 'smartOnly', 'f-watch': 'watchOnly', 'r-open': 'ropen', 'r-soon': 'soon', 't-grow': 'tgrow', 't-inst': 'tinst', 't-tpex': 'ttpex' })) $('#' + id).checked = state[key];
    $('#f-min-out').textContent = state.minScore;
    $('#t-min-out').textContent = state.tmin;
  }

  function renderFilterToggle() {
    const keys = isTaiwan() ? ['tsector', 'tmin', 'tgrow', 'tinst', 'ttpex'] : state.tab === 'raise'
      ? ['portal', 'ropen', 'soon'] : ['sector', 'minScore', 'hideRisk', 'maxCap', 'minStreak', 'onlyNew', 'smartOnly', 'watchOnly'];
    const n = keys.filter((k) => state[k]).length;
    const open = $('#filter-toggle').getAttribute('aria-expanded') === 'true';
    $('#filter-toggle').textContent = `${open ? '收合' : '展開'}篩選${n ? `（${n}）` : ''}`;
  }

  // ── small UI helpers ────────────────────────────────────────────────────
  function showNotice(html) {
    const n = $('#notice');
    n.innerHTML = html;
    n.hidden = false;
  }
  const hideNotice = () => { $('#notice').hidden = true; };

  function explain(e) {
    const m = String(e?.message || e);
    if (/relation .* does not exist|schema cache|Could not find the table/i.test(m)) return '資料表還不存在。先到 Supabase 的 SQL Editor 執行 supabase/schema.sql。';
    if (/permission denied|row-level security|42501/i.test(m)) return '沒有讀取權限。確認已執行 schema.sql；私有模式下也要先登入。';
    if (/Invalid API key|JWT/i.test(m)) return 'API key 不正確。確認 config.js 放的是 anon key，不是 service_role key。';
    if (/Failed to fetch|NetworkError/i.test(m)) return '連不上 Supabase。確認 config.js 的 SUPABASE_URL，以及網路連線。';
    return '';
  }

  function showError(e, title = '讀不到資料') {
    const hint = explain(e);
    showNotice(`<h2>${esc(title)}</h2>${hint ? `<p>${esc(hint)}</p>` : ''}<pre>${esc(e?.message || e)}</pre>`);
  }

  // ── boot & auth ─────────────────────────────────────────────────────────
  async function boot() {
    const ready = window.supabase && window.Tabulator && window.Chart && Research && window.LineAuth;
    if (!ready) { showNotice('<h2>程式庫載入失敗</h2><p>無法從 CDN 載入 Supabase、Tabulator 或 Chart.js。請檢查網路，或是否被廣告攔截器擋下。</p>'); return; }
    if (!CFG.SUPABASE_URL || /YOUR-PROJECT/.test(CFG.SUPABASE_URL) || !CFG.SUPABASE_ANON_KEY || /YOUR-ANON/.test(CFG.SUPABASE_ANON_KEY)) {
      showNotice('<h2>還沒設定連線</h2><p>打開 <b>docs/config.js</b>，填入 Supabase 的 Project URL 與 anon key（Project Settings → API）。</p>');
      return;
    }
    const lineLogin = window.LineAuth.read(location, history);
    state.sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);

    $('#signout').addEventListener('click', async () => { await state.sb.auth.signOut(); location.reload(); });
    $('#login-form').addEventListener('submit', onLogin);
    $('#reload').addEventListener('click', () => start(true));
    restoreFilters();

    if (lineLogin) {
      showNotice('<h2>正在從 LINE 登入…</h2><p>不需要輸入 Email，請稍候。</p>');
      const result = await window.LineAuth.signIn(state.sb.auth, lineLogin);
      if (result.ok) return start();
      showNotice(result.reason === 'expired'
        ? '<h2>請從 LINE 重新開啟</h2><p>這則連結已使用或過期。回到 LINE，點卡片上的「開啟網頁」，或傳送「儀表板」，再點最新回覆的「直接開啟」。不需要到信箱驗證。</p>'
        : '<h2>暫時無法登入</h2><p>請確認網路後，回到 LINE 傳送「儀表板」，再點最新的登入連結。</p>');
      return;
    }

    if (!CFG.REQUIRE_LOGIN) return start();

    state.sb.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN') start();
      if (event === 'SIGNED_OUT') location.reload();
    });
    state.sb.auth.getSession().then(({ data, error }) => {
      if (error) showError(error, '無法讀取登入狀態');
      if (data?.session) start(); else $('#login').hidden = false;
    }).catch((e) => { $('#login').hidden = false; showError(e, '無法讀取登入狀態'); });
  }

  async function onLogin(ev) {
    ev.preventDefault();
    if (state.loginPending) return;
    const email = $('#login-email').value.trim();
    const msg = $('#login-msg');
    const button = $('#login-form button');
    state.loginPending = true;
    button.disabled = true;
    $('#login-form').setAttribute('aria-busy', 'true');
    msg.textContent = '寄送中…';
    try {
      const redirect = new URL(location.origin + location.pathname);
      const ticker = new URLSearchParams(location.search).get('t');
      if (ticker && /^[A-Za-z0-9.\-]{1,8}$/.test(ticker)) redirect.searchParams.set('t', ticker);
      const { error } = await state.sb.auth.signInWithOtp({
        email, options: { shouldCreateUser: false, emailRedirectTo: redirect.href },
      });
      if (error) throw error;
      msg.textContent = '已寄出。到信箱點開連結就會回到這個頁面。';
    } catch {
      msg.textContent = '寄送失敗，請確認網路連線後重試。若仍無法寄出，請確認 Email 正確，並請管理員確認帳號已受邀。';
    } finally {
      state.loginPending = false;
      button.disabled = false;
      $('#login-form').removeAttribute('aria-busy');
    }
  }

  // ── data ────────────────────────────────────────────────────────────────
  async function pageAll(make) {
    const size = 1000;
    const out = [];
    for (let from = 0; ; from += size) {
      const { data, error } = await make(from, from + size - 1);
      if (error) throw error;
      out.push(...data);
      if (data.length < size) return out;
    }
  }

  async function loadBoard(sb) {
    globalThis.Macro?.invalidate();
    // A publication may change while pages are loading. Retry instead of mixing batches.
    for (let attempt = 0; attempt < 3; attempt++) {
      const rows = await pageAll((a, b) => sb.from('latest_board').select('*')
        .order('board').order('rank').order('ticker').range(a, b));
      const current = await sb.from('latest_board').select('batch_id').limit(1);
      if (current.error) throw current.error;
      const id = current.data?.[0]?.batch_id;
      if ((!rows.length && !current.data?.length) ||
          (rows.length && rows.every((r) => r.batch_id === id))) return rows;
    }
    throw new Error('榜單正在更新，請稍後重新載入');
  }

  async function start(force = false) {
    if (state.loading || (state.started && !force)) return;
    state.loading = true;
    state.reportRequest++;
    state.repChart?.destroy(); state.repChart = null;
    state.started = true;
    $('#reload').disabled = true;
    $('#reload').hidden = false;
    $('#login').hidden = true;
    hideNotice();
    if (CFG.REQUIRE_LOGIN) $('#signout').hidden = false;
    $('#app').hidden = false;
    closeDrawer();
    state.stockTable?.destroy(); state.raiseTable?.destroy(); state.twTable?.destroy();
    state.stockTable = state.raiseTable = state.twTable = null;
    state.stockReady = state.raiseReady = state.twReady = false;
    state.usQ = null;
    $('#tbl-stock').innerHTML = '<p class="muted" style="padding:28px">載入中…</p>';

    try {
      const sb = state.sb;
      const results = await Promise.allSettled([
        loadBoard(sb),
        pageAll((a, b) => sb.from('latest_fundraises').select('*').order('filed_at', { ascending: false }).order('cik').range(a, b)),
        (async () => {
          const r = await sb.from('crawl_runs').select('status,started_at,finished_at,as_of,errors,stats')
            .order('started_at', { ascending: false }).order('id', { ascending: false }).limit(30);
          if (r.error) throw r.error;
          return r.data || [];
        })(),
      ]);
      state.loadErrors = {};
      const [rows, raises, runs] = results.map((r, i) => {
        if (r.status === 'fulfilled') return r.value;
        state.loadErrors[['股票榜單', '募資資料', '執行狀態'][i]] = r.reason?.message || String(r.reason);
        return [];
      });
      state.rows = rows; state.raises = raises; state.runs = runs; state.run = runs[0] || null;
      try {
        const sm = await pageAll((a, b) => sb.from('smart_money').select('*').gt('score', 0).range(a, b));
        const by = new Map(sm.map((x) => [x.ticker, x]));
        rows.forEach((r) => { r.smart = by.get(r.ticker) || null; r.smart_score = r.smart ? r.smart.score : 0; });
      } catch (e) {
        state.loadErrors['大戶動向'] = e?.message || String(e);
        rows.forEach((r) => { r.smart = null; r.smart_score = 0; });
      }
      try {
        const w = await pageAll((a, b) => sb.from('user_watch').select('ticker,note').range(a, b));
        state.watch = new Map(w.map((x) => [x.ticker, x.note || '']));
      } catch (e) { state.watch = new Map(); state.loadErrors['自選清單'] = e?.message || String(e); }
      try {
        state.tw = await pageAll((a, b) => sb.from('tw_latest_board').select('*').order('rank').range(a, b));
      } catch (e) { state.tw = []; state.loadErrors['台股榜單'] = e?.message || String(e); }
      try {   // stand-in list while the Taiwan main board is rebuilt
        const r = await sb.from('tw_interim_board').select('*').order('rank').limit(200);
        if (r.error) throw r.error;
        state.twInterim = (r.data || []).filter((x) => daysSince(x.as_of) <= 14);
      } catch { state.twInterim = []; /* optional */ }
      const tenure = await Promise.allSettled([loadTenure(sb, 'board_tenure', rows), loadTenure(sb, 'tw_board_tenure', state.tw)]);
      try { const rows = await pageAll((a, b) => sb.from('tag_card').select('*').order('as_of').order('market').order('tag').range(a, b)); state.tagRecords = { us: rows.filter((r) => r.market === 'us'), tw: rows.filter((r) => r.market === 'tw') }; } catch { state.tagRecords = null; /* optional */ }
      tenure.forEach((r, i) => { if (r.status === 'rejected') state.loadErrors[i ? '台股在榜天數' : '美股在榜天數'] = r.reason?.message || String(r.reason); });
    } catch (e) {
      state.started = false;
      $('#app').hidden = true;
      showError(e);
      return;
    } finally {
      state.loading = false;
      $('#reload').disabled = false;
    }

    state.sourceFresh = true;
    renderStatus();
    renderQuality();
    fillSectors();
    fillPortals();
    renderViews();
    if (!state.controlsWired) { wireControls(); state.controlsWired = true; }
    const sectors = [...new Set((state.tw || []).map((r) => r.sector).filter(Boolean))].sort();
    $('#t-sector').innerHTML = '<option value="">全部產業</option>' + sectors.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
    if (!sectors.includes(state.tsector)) state.tsector = '';
    syncFilters();
    buildStockTable();
    setTab(state.tab);
  }

  function renderStatus() {
    const pill = $('#status');
    const banner = $('#banner');
    const tw = isTaiwan();
    const rows = tw ? state.tw || [] : state.rows;
    const asOf = rows[0]?.as_of;
    const run = tw ? state.runs.find((r) => r.stats?.tw || r.errors?.tw) : state.run;
    const runStatus = tw ? run?.stats?.tw?.status || (run?.errors?.tw ? 'failed' : null) : run?.status;
    const msgs = Object.entries(state.loadErrors).filter(([k]) => tw
      ? ['台股榜單', '執行狀態'].includes(k) : k !== '台股榜單')
      .map(([k, v]) => `${k}載入失敗：${v}。可按「重新載入」重試。`);
    let level = '';

    if (!asOf && !state.loadErrors[tw ? '台股榜單' : '股票榜單']) {
      msgs.push(tw ? '台股榜單重新累積中：2026-12-24 刪除了授權不明的舊資料，要等開放資料存滿 60 個交易日的股價，才會重新計分；主榜還需要連續 6 個月的月營收。'
        : '尚未有完整發布的美股榜單。請執行一次資料更新；首次載入所需時間依價格來源與股票數量而定。');
      level = 'warn';
    } else if (asOf) {
      const age = daysSince(asOf);
      const published = rows[0]?.published_at;
      const rel = published ? new Intl.RelativeTimeFormat('zh-TW', { numeric: 'auto' }).format(-Math.round((Date.now() - new Date(published)) / 3600000), 'hour') : '';
      $('#status-text').innerHTML = `${tw ? '台股' : '美股'}<span class="wide">資料日期</span> ${esc(asOf)}${rel ? ' · ' + esc(rel) + '更新' : ''}`;
      const stale = age > (CFG.STALE_AFTER_DAYS ?? 4);
      pill.className = 'pill' + (stale ? (age > 2 * (CFG.STALE_AFTER_DAYS ?? 4) ? ' bad' : ' warn') : '');
      pill.hidden = false;
      if (stale) { msgs.push(`資料已經 ${age} 天沒有更新。到 GitHub 的 Actions 頁籤看 daily-crawl 有沒有失敗。`); level = age > 2 * (CFG.STALE_AFTER_DAYS ?? 4) ? 'bad' : 'warn'; }
    }
    if (!tw && rows.some((r) => r.scoring_version === 'legacy-unverified')) {
      msgs.push('目前顯示舊版美股榜單，尚未通過新版完整批次驗證；首批資料重建成功後會自動切換。請以來源日期與缺漏提示判讀。');
      level = level || 'warn';
    }
    if (run && (runStatus === 'partial' || runStatus === 'failed')) {
      const errs = run.errors ? Object.entries(run.errors).filter(([k]) => !tw || k === 'tw').map(([k, v]) => `${k}：${v}`).join('；') : '';
      msgs.push(`最近一次${tw ? '台股' : ''}執行${runStatus === 'failed' ? '失敗' : '只有部分成功'}。${errs}`);
      level = runStatus === 'failed' ? 'bad' : level || 'warn';
    }
    if (msgs.length) {
      banner.className = 'banner' + (level === 'bad' ? ' bad' : '');
      banner.innerHTML = msgs.map(esc).join('<br>');
      banner.hidden = false;
    } else banner.hidden = true;
    if (!asOf) pill.hidden = true;
    const publicRun = state.runs.find((r) => r.stats?.public);
    const formRun = state.runs.find((r) => r.stats?.formc);
    const health = publicRun?.stats?.public || {};
    const overdue = state.rows.filter((r) => (r.flags || []).includes('stale_fundamentals')).length;
    const dated = state.rows.map((r) => r.fundamentals_fetched_at
      ? Math.max(0, Math.floor((Date.now() - new Date(r.fundamentals_fetched_at)) / 86400000))
      : r.fundamentals_age_days).filter(isNum);
    const age = dated.length ? `最久 ${Math.max(...dated)} 天前` : '日期未知';
    const hnUnknown = state.rows.filter((r) => !isNum(r.hn_mentions)).length;
    const statusText = (s) => ({ ok: '成功', partial: '部分成功', failed: '失敗' }[s] || '尚無紀錄');
    const sources = tw ? [
      ['台股行情', `證交所／櫃買中心 · ${asOf || '尚無榜單'}`],
      ['營收與法人', '證交所／櫃買中心公開資料；各項資料可能有不同更新時間'],
    ] : [
      ['價格', asOf ? `${state.rows[0].price_source || '來源未記錄'} · ${asOf}` : '尚無完整榜單'],
      ['基本面', `${age} · ${overdue} 檔待更新${health.fundamentals?.expired ? ` · ${health.fundamentals.expired} 檔過期排除` : ''}`],
      ['Hacker News', `${hnUnknown} 檔無資料${health.attention?.failed ? ` · ${health.attention.failed} 檔查詢失敗` : ''}`],
      ['SEC 募資', `${statusText(formRun?.stats?.formc?.status)}${formRun?.finished_at ? ' · ' + new Date(formRun.finished_at).toLocaleString('zh-TW') : ''}`],
    ];
    const problem = Object.keys(state.loadErrors).length > 0 || ['partial', 'failed'].includes(runStatus);
    $('#source-brief').textContent = rows.length ? ` · 評分 ${nf(rows.length)} 檔${problem ? ' · 有來源需要注意' : ''}` : '';
    if (state.sourceFresh) { $('#source-details').open = problem && !MOBILE.matches; state.sourceFresh = false; }
    $('#source-status').innerHTML = sources.map(([name, value]) => `<div><b>${esc(name)}</b><span>${esc(value)}</span></div>`).join('');
  }

  function renderQuality() {
    const rows = state.rows;
    const n = rows.length;
    if (!n) { $('#quality').textContent = ''; return; }
    const noGm = rows.filter((r) => !isNum(r.sector === '金融與保險' ? r.profit_margin : r.gross_margin)).length;
    const thin = rows.filter((r) => (r.flags || []).includes('data_thin')).length;
    $('#quality').textContent = `共評分 ${nf(n)} 檔；${nf(noGm)} 檔（${Math.round((noGm / n) * 100)}%）缺少評分所需利潤率（金融業採淨利率，其餘採毛利率），${nf(thin)} 檔被標為資料不足，這些分數可信度較低。擁擠度目前只含 Hacker News 與成交額，沒有分析師與法人資料。`;
  }

  function fillPortals() {
    const sel = $('#r-portal');
    const portals = [...new Set(state.raises.map((r) => r.portal).filter(Boolean))].sort();
    sel.innerHTML = '<option value="">全部平台</option>' + portals.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
    sel.value = state.portal;
  }

  // ── quick views (built-in + saved in this browser) ──────────────────────
  const BASE = { q: '', sector: '', minScore: 0, hideRisk: false, maxCap: 0, minStreak: 0, onlyNew: false, smartOnly: false, watchOnly: false };
  const PRESETS = [
    { id: 'all', label: '全部', f: {} },
    { id: 'streak', label: '連續 3 季以上成長', f: { minStreak: 3 } },
    { id: 'small', label: '小型且低風險', f: { maxCap: 5e8, hideRisk: true } },
    { id: 'new', label: '近 7 天新進榜', f: { onlyNew: true } },
    { id: 'smart', label: '大戶進場', f: { smartOnly: true } },
  ];

  function applyView(id, f) {
    Object.assign(state, BASE, f);
    state.view = id;
    $('#f-q').value = state.q;
    $('#f-sector').value = state.sector;
    $('#f-min').value = state.minScore;
    $('#f-min-out').textContent = state.minScore;
    $('#f-risk').checked = state.hideRisk;
    $('#f-smart').checked = state.smartOnly;
    $('#f-watch').checked = state.watchOnly;
    renderViews();
    applyFilters();
  }

  function renderViews() {
    const box = $('#views');
    state.saved = store.get('tc_views') || [];
    const hasHistory = state.rows.some((r) => isNum(r.score_7d));
    const presets = PRESETS.filter((p) => p.id !== 'new' || hasHistory);
    const btn = (id, label, extra = '') => `<button type="button" class="vbtn" data-view="${esc(id)}" aria-pressed="${state.view === id}">${esc(label)}</button>${extra}`;
    const extras = [];
    if (state.maxCap) extras.push('市值低於 $' + compact(state.maxCap));
    if (state.minStreak) extras.push('連續季增至少 ' + state.minStreak + ' 季');
    box.innerHTML =
      presets.map((p) => btn(p.id, p.label)).join('') +
      state.saved.map((v, i) => btn('s' + i, v.label, `<button type="button" class="vdel" data-del="${i}" aria-label="刪除視圖 ${esc(v.label)}">✕</button>`)).join('') +
      '<div class="save-view"><label for="view-name">條件組名稱</label><input id="view-name" type="text" maxlength="20" placeholder="例如：穩定成長股" aria-describedby="view-help"><button type="button" class="vbtn" id="view-save">儲存目前條件</button><span id="view-help" class="vnote">替目前篩選命名，只存在此瀏覽器。</span></div><span id="view-msg" class="vnote" role="status"></span>' +
      (extras.length ? `<span class="vnote">額外條件：${esc(extras.join('、'))}</span>` : '');
  }

  function wireViews() {
    $('#views').addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.view) {
        const id = t.dataset.view;
        const p = PRESETS.find((x) => x.id === id);
        const s = id[0] === 's' ? state.saved[+id.slice(1)] : null;
        if (p) applyView(id, p.f); else if (s) applyView(id, s.f);
      } else if (t.dataset.del !== undefined) {
        const list = store.get('tc_views') || [];
        list.splice(+t.dataset.del, 1);
        store.set('tc_views', list);
        state.view = 'all';
        renderViews();
      } else if (t.id === 'view-save') {
        const name = $('#view-name').value.trim();
        if (!name) { $('#view-msg').textContent = '請先輸入條件組名稱。'; $('#view-name').focus(); return; }
        const list = store.get('tc_views') || [];
        list.push({ label: name, f: { q: state.q, sector: state.sector, minScore: state.minScore, hideRisk: state.hideRisk, maxCap: state.maxCap, minStreak: state.minStreak, onlyNew: state.onlyNew, smartOnly: state.smartOnly, watchOnly: state.watchOnly } });
        if (!store.set('tc_views', list.slice(-8))) {
          $('#view-msg').textContent = '儲存失敗：目前瀏覽器無法儲存條件，請檢查儲存空間或隱私設定後重試。';
          return;
        }
        state.view = 's' + (Math.min(list.length, 8) - 1);
        renderViews();
        saveFilters();
        $('#view-msg').textContent = `已儲存「${name}」，點同名按鈕即可套用。`;
      }
    });
  }

  function fillSectors() {
    const sel = $('#f-sector');
    sel.innerHTML = '<option value="">全部產業</option>';
    const sectors = [...new Set(state.rows.map((r) => r.sector).filter(Boolean))].sort();
    sel.hidden = !sectors.length;
    sel.insertAdjacentHTML('beforeend', sectors.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join(''));
    if (!sectors.includes(state.sector)) state.sector = '';
  }

  // ── controls ────────────────────────────────────────────────────────────
  function wireControls() {
    $('#filter-toggle').addEventListener('click', () => {
      const open = $('#filter-toggle').getAttribute('aria-expanded') !== 'true';
      $('#filter-toggle').setAttribute('aria-expanded', String(open));
      $('#app').classList.toggle('filters-open', open);
      renderFilterToggle();
    });
    const tabs = $$('#tabs-us button');
    tabs.forEach((b, i) => {
      b.addEventListener('click', () => setTab(b.dataset.tab));
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        next.focus(); setTab(next.dataset.tab);
      });
    });
    $$('#market button').forEach((b) => b.addEventListener('click', () => setMarket(b.dataset.market)));
    $$('#tabs-tw button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
    $('#t-q').addEventListener('input', (e) => { state.tq = e.target.value; applyTwFilters(); });
    $('#t-sector').addEventListener('change', (e) => { state.tsector = e.target.value; applyTwFilters(); });
    $('#t-min').addEventListener('input', (e) => { state.tmin = +e.target.value; $('#t-min-out').textContent = e.target.value; applyTwFilters(); });
    $('#t-grow').addEventListener('change', (e) => { state.tgrow = e.target.checked; applyTwFilters(); });
    $('#t-inst').addEventListener('change', (e) => { state.tinst = e.target.checked; applyTwFilters(); });
    $('#t-tpex').addEventListener('change', (e) => { state.ttpex = e.target.checked; applyTwFilters(); });
    wireViews();
    $('#r-portal').addEventListener('change', (e) => { state.portal = e.target.value; applyFilters(); });
    $('#r-soon').addEventListener('change', (e) => { state.soon = e.target.checked; applyFilters(); });
    $('#f-q').addEventListener('input', (e) => { state.q = e.target.value; applyFilters(); });
    $('#f-sector').addEventListener('change', (e) => { state.sector = e.target.value; applyFilters(); });
    $('#f-min').addEventListener('input', (e) => { state.minScore = +e.target.value; $('#f-min-out').textContent = e.target.value; applyFilters(); });
    $('#f-risk').addEventListener('change', (e) => { state.hideRisk = e.target.checked; applyFilters(); });
    $('#f-smart').addEventListener('change', (e) => { state.smartOnly = e.target.checked; applyFilters(); });
    $('#f-watch').addEventListener('change', (e) => { state.watchOnly = e.target.checked; applyFilters(); });
    $('#r-q').addEventListener('input', (e) => { state.rq = e.target.value; applyFilters(); });
    $('#r-open').addEventListener('change', (e) => { state.ropen = e.target.checked; applyFilters(); });

    $('#drawer-close').addEventListener('click', closeDrawer);
    $('#scrim').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', () => {
      const h = tableHeight();
      if (state.stockReady) state.stockTable.setHeight(h);
      if (state.raiseReady) state.raiseTable.setHeight(h);
      if (state.twReady) state.twTable.setHeight(h);
    });
    // Column widths differ between phone and desktop, so rebuild when the layout crosses the breakpoint.
    MOBILE.addEventListener('change', () => {
      state.stockTable?.destroy(); state.twTable?.destroy();
      state.stockTable = state.twTable = null;
      state.stockReady = state.twReady = false;
      buildStockTable();
      if (['tw', 'twwatch'].includes(state.tab)) buildTwTable();
    });
  }

  function setMarket(m) {
    state.market = m;
    $$('#market button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.market === m)));
    $('#tabs-us').hidden = m !== 'us';
    $('#tabs-tw').hidden = m !== 'tw';
    const twTabs = ['tw', 'twwatch', 'twheat', 'twreport', 'twresearch'];
    if (m === 'macro') { if (!twTabs.includes(state.tab) && state.tab !== 'macro') state.lastUs = state.tab; setTab('macro'); return; }
    if (m === 'tw') { if (!twTabs.includes(state.tab) && state.tab !== 'macro') state.lastUs = state.tab; setTab(state.twTab || 'tw'); } else setTab(state.lastUs || 'main');
  }

  function setTab(tab) {
    state.tab = tab;
    state.reportRequest++;
    state.repChart?.destroy(); state.repChart = null;
    const market = tab === 'macro' ? 'macro' : isTaiwan() ? 'tw' : 'us';
    state.market = market;
    if (tab !== 'macro') globalThis.Macro?.destroy();
    $$('#market button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.market === market)));
    $('#tabs-us').hidden = market !== 'us';
    $('#tabs-tw').hidden = market !== 'tw';
    saveFilters();
    renderStatus();
    $$('#tabs-us button, #tabs-tw button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    const picked = $('#tabs-us:not([hidden]) [aria-selected="true"], #tabs-tw:not([hidden]) [aria-selected="true"]');
    if (picked) picked.parentElement.scrollLeft = picked.offsetLeft - (picked.parentElement.clientWidth - picked.offsetWidth) / 2;
    if (['tw', 'twwatch', 'twheat', 'twreport', 'twresearch'].includes(tab)) state.twTab = tab;
    const research = tab === 'research' || tab === 'twresearch';
    $('#research').hidden = !research;
    const macro = tab === 'macro';
    $('#macro').hidden = !macro;
    $('#source-details').hidden = macro;
    const rep = research || macro || ['report', 'heat', 'twreport', 'twheat'].includes(tab);
    $('#filter-toggle').hidden = rep;
    const raise = tab === 'raise';
    const tw = tab === 'tw' || tab === 'twwatch';
    $('#report').hidden = !(tab === 'report' || tab === 'twreport');
    $('#heat').hidden = tab !== 'heat' && tab !== 'twheat';
    $('.board').hidden = rep;
    $('#count').hidden = rep;
    const finder = tw && !(state.tw || []).length && !state.loadErrors['台股榜單'];
    $('#tw-finder').hidden = !finder;
    const interim = tab === 'tw' && !state.loadErrors['台股榜單'] && !(state.tw || []).some((r) => r.board === 'tw_main') && (state.twInterim || []).length > 0;
    $('#tw-interim').hidden = !interim;
    if (interim) renderTwInterim();
    if (rep) {
      ['#filters-stock', '#filters-raise', '#views', '#quality', '#legend-stock', '#legend-raise', '#legend-tw', '#tbl-tw', '#filters-tw'].forEach((q) => { $(q).hidden = true; });
      if (macro) { $('#banner').hidden = true; $('#status').hidden = true; globalThis.Macro?.render($('#macro'), state.sb); return; }
      if (research) {
        const twMarket = tab === 'twresearch';
        state.refreshResearch = Research.renderRadar($('#research'), twMarket ? state.tw || [] : state.rows, twMarket ? 'tw' : 'us', d => {
          (twMarket ? openTwStock : openStock)(d);
          const editor = $('.research-editor'); if (editor) editor.open = true;
        }, state.loadErrors[twMarket ? '台股榜單' : '股票榜單'], state.sb);
        return;
      }
      if (tab === 'report') loadReport(false); else if (tab === 'twreport') loadReport(true); else renderHeat(tab === 'twheat');
      return;
    }
    $('#tbl-tw').hidden = !tw;
    $('#filters-tw').hidden = !tw;
    $('#legend-tw').hidden = !tw;
    if (tw) {
      ['#tbl-stock', '#tbl-raise', '#filters-stock', '#filters-raise', '#views', '#quality', '#legend-stock', '#legend-raise'].forEach((q) => { $(q).hidden = true; });
      $('#count').hidden = false;
      if (state.usQ == null) state.usQ = $('#quality').textContent;
      if (finder) {   // nothing to list yet
        ['.board', '#filters-tw', '#filter-toggle', '#legend-tw', '#count'].forEach((q) => { $(q).hidden = true; });
        renderTwFinder();
        return;
      }
      $('#quality').hidden = false;
      const n = (state.tw || []).length;
      $('#quality').textContent = `共評分 ${nf(n)} 檔（上市＋上櫃）。驗證採實際連續月營收年增，歷史不足另行標記；台股缺毛利率與現金流趨勢。資料來自證交所與櫃買中心。`;
      buildTwTable();
      return;
    }
    $('#tbl-stock').hidden = raise;
    $('#tbl-raise').hidden = !raise;
    $('#filters-stock').hidden = raise;
    $('#filters-raise').hidden = !raise;
    $('#views').hidden = raise;
    $('#quality').hidden = raise;
    if (state.usQ != null) $('#quality').textContent = state.usQ;
    $('#legend-stock').hidden = raise;
    $('#legend-raise').hidden = !raise;
    $('#count').hidden = false;
    // Tabulator builds asynchronously: only touch a table once its 'tableBuilt' event has fired.
    if (raise) { buildRaiseTable(); if (state.raiseReady) state.raiseTable.redraw(true); }
    else if (state.stockReady) state.stockTable.redraw(true);
    applyFilters();
  }

  // ── pillar heatmap ──────────────────────────────────────────────────────
  function renderHeat(tw = false) {
    const src = tw ? state.tw || [] : state.rows;
    const top = src.filter((r) => r.board === (tw ? 'tw_main' : 'main')).sort((a, b) => a.rank - b.rank).slice(0, 40);
    const cols = [['growth', '成長'], ['validated', '驗證'], ['accessibility', '進場'], ['cool', '冷門度'], ...(tw ? [] : [['smart_score', '大戶']])];
    const val = (d, k) => (k === 'cool' ? (isNum(d.attention) ? 100 - d.attention : null) : d[k]);
    const cell = (v) => (isNum(v)
      ? `<td style="background:color-mix(in srgb, var(--valid) ${Math.round(clamp(v) * 0.85)}%, transparent)">${Math.round(v)}</td>`
      : '<td class="muted">—</td>');
    const rows = top.map((d) => `<tr data-t="${esc(d.ticker)}" tabindex="0"><th>${nf(d.rank)}</th><th class="l"><b>${esc(d.ticker)}</b> <span class="muted">${esc((d.name || '').slice(0, 22))}</span></th>${cols.map(([k]) => cell(val(d, k))).join('')}<td><b>${nf(d.score, 1)}</b></td></tr>`).join('');
    $('#heat-body').innerHTML = `<h3>前 40 名的四個面向</h3><p class="muted">顏色越深，這一項越強。「冷門度」是擁擠的反面，越高代表越少人注意。點任一列看詳情。</p>
      <div class="heat-scroll"><table class="heat"><thead><tr><th>#</th><th class="l">股票</th>${cols.map(([, l]) => `<th>${l}</th>`).join('')}<th>總分</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    $$('#heat-body tbody tr').forEach((tr) => {
      const open = () => { const d = src.find((r) => r.ticker === tr.dataset.t); if (d) (tw ? openTwStock(d) : openStock(d)); };
      tr.addEventListener('click', open);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    });
  }

  // ── report card ─────────────────────────────────────────────────────────
  const pct1 = (v) => (isNum(v) ? (v > 0 ? '+' : '') + (v * 100).toFixed(1) + '%' : '—');
  // Assumed round-trip cost when a whole list is bought and later sold. Taiwan: 0.1425% fee x 2 + 0.3% tax, no discount.
  // US: an allowance for bid-ask spread, not a measured number. Keep in step with ROUND_TRIP in the LINE webhook.
  const ROUND_TRIP = { tw: 0.00585, us: 0.002 };
  // How many lists do not overlap in time (each starts on or after the previous one's exit day).
  function independentRuns(rows) {
    let end = '', n = 0;
    rows.filter((x) => x.exit_day).map((x) => [String(x.as_of), String(x.exit_day)]).sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .forEach(([from, to]) => { if (from >= end) { n += 1; end = to; } });
    return n;
  }
  // When does the list miss? 5-day results split by what the benchmark did, plus the worst list weeks. After costs.
  // Keep in step with conditionsModel in the LINE webhook (cards/report.ts).
  function conditionsModel(rows, cost) {
    const r = rows.filter((x) => Number(x.horizon) === 5 && x.excess != null).map((x) => ({ day: String(x.as_of).slice(0, 10), net: Number(x.excess) - cost, bench: Number(x.spy_ret) }));
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    const side = (a) => (a.length ? { n: a.length, net: mean(a.map((x) => x.net)), win: a.filter((x) => x.net > 0).length / a.length } : null);
    const weeks = new Map();
    for (const x of r) {
      const d = new Date(x.day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      const k = d.toISOString().slice(0, 10);
      weeks.set(k, [...(weeks.get(k) || []), x]);
    }
    const all = [...weeks.values()].map((a) => { const days = a.map((x) => x.day).sort(); return { from: days[0], to: days[days.length - 1], n: a.length, net: mean(a.map((x) => x.net)), bench: mean(a.map((x) => x.bench)) }; });
    return { up: side(r.filter((x) => x.bench >= 0)), down: side(r.filter((x) => x.bench < 0)), weeks: all.length,
      lost: all.filter((w) => w.net < 0).length, worst: all.filter((w) => w.net < 0).sort((a, b) => a.net - b.net).slice(0, 3) };
  }
  function conditionsLead(m, bn) {
    if (!m.up || !m.down || m.up.n < 5 || m.down.n < 5) return '漲跌兩種行情的樣本還不夠';
    if (m.down.net > 0 && m.up.net < 0) return `${bn}跌的時候贏，漲的時候輸`;
    if (m.up.net > 0 && m.down.net < 0) return `${bn}漲的時候贏，跌的時候輸`;
    return m.up.net > 0 ? '漲跌兩種行情都贏' : '漲跌兩種行情都輸';
  }
  function captureModel(rows, h) {
    const r = rows.filter((x) => Number(x.horizon) === h);
    const sum = (k) => r.reduce((s, x) => s + Number(x[k]), 0);
    if (!r.length || !sum('tail_n') || !sum('board_n')) return null;
    const missed = sum('tail_n') - sum('win_board'), chance = sum('board_n') / sum('n');
    return { h, dates: r.length, runs: independentRuns(r), win: sum('win_board') / sum('tail_n'), lose: sum('lose_board') / sum('tail_n'), chance, cut: sum('win_cut') / r.length,
      gated: missed ? sum('win_gated') / missed : 0 };
  }
  function captureLead(c) {
    const gap = (c.win - c.lose) / c.chance;
    return Math.abs(gap) < 0.1 ? '大漲股和大跌股抓到的差不多' : gap > 0 ? '抓到的大漲股比大跌股多' : '踩到的大跌股比大漲股多';
  }
  const share = (v) => (v * 100).toFixed(1) + '%';
  function reportExtras(rows, capture, bn, cost) {
    const line = (label, v, cls = '') => `<div class="rc-line"><span>${label}</span><span class="${cls}">${v}</span></div>`;
    const m = conditionsModel(rows, cost), cls = (v) => (v >= 0 ? 'up' : 'down');
    const side = (label, s) => (s ? line(`${label}（${s.n} 份）`, `${pct1(s.net)}，${Math.round(s.win * 100)}% 有贏`, cls(s.net)) : line(label, '—'));
    const when = `<div class="rc-card" id="rc-when"><h4>什麼時候失準</h4><p><b>${conditionsLead(m, bn)}</b></p>
      ${side(`${bn}漲`, m.up)}${side(`${bn}跌`, m.down)}
      ${m.worst.length ? `<p class="muted">輸最多的週（共 ${m.weeks} 週，${m.lost} 週輸）</p>${m.worst.map((w) => line(`${mdDay(w.from)}–${mdDay(w.to)}，${bn} ${pct1(w.bench)}`, pct1(w.net), 'down')).join('')}` : ''}
      <details><summary>怎麼算</summary><ul><li>用買進後 5 個交易日、扣成本後，和${bn}的差距。漲跌是看同一段持有期間，事前不會知道。</li><li>相鄰榜單的持有期間重疊，份數不等於獨立樣本。</li></ul></details></div>`;
    const caps = [5, 20].map((h) => captureModel(capture || [], h)).filter(Boolean);
    const cap = caps.length ? caps.map((c) => `<div class="rc-card rc-capture"><h4>有沒有抓到大漲股：${c.h} 個交易日 ${c.runs < 12 ? '<span class="rc-tag few">樣本太少</span>' : ''}</h4><p><b>${captureLead(c)}</b></p>
      ${line('大漲股有進主榜', share(c.win))}${line('大跌股有進主榜', share(c.lose))}${line('亂選會是', share(c.chance))}
      ${line('漏掉的大漲股', share(1 - c.win))}
      <details><summary>怎麼算</summary><ul><li>大漲股：當天所有評分股票中，之後 ${c.h} 個交易日報酬最高的 10%（平均要 ${pct1(c.cut)} 以上）；大跌股是最低的 10%。</li>
      <li>漏掉的大漲股裡，${Math.round(c.gated * 100)}% 本來就在門檻外（股價、成交值、市值或資料不足），其餘是分數不夠。</li><li>波動大的股票容易同時大漲和大跌，所以兩邊要一起看。${c.dates} 份榜單，期間不重疊的只有 ${c.runs} 份。</li></ul></details></div>`).join('')
      : '<div class="rc-card rc-capture"><h4>有沒有抓到大漲股</h4><p class="muted">還沒有資料，下一次每日更新後會出現。</p></div>';
    return `<div class="rc-grid" id="rc-extras">${when}${cap}</div>`;
  }
  async function loadReport(tw = false) {
    const bn = tw ? '加權指數' : 'SPY';
    const key = tw ? 'tw' : 'us';
    const box = $('#report-body');
    const request = ++state.reportRequest;
    box.innerHTML = '<p class="muted" role="status">載入中…</p>';
    let rows = [];
    try {
      rows = await pageAll((a, b) => state.sb.from(tw ? 'tw_report_card' : 'report_card').select('*').order('as_of', { ascending: false }).range(a, b));
    } catch (e) { rows = null; }
    let capture = [];
    try { capture = await pageAll((a, b) => state.sb.from('capture_card').select('*').eq('market', key).order('as_of', { ascending: false }).order('horizon').range(a, b)); } catch { /* optional block */ }
    if (request !== state.reportRequest) return;
    state.reportLoaded[key] = true;
    if (rows === null) { box.innerHTML = '<p class="muted" role="status">成績單載入失敗，請按「重新載入」重試。若持續失敗，請聯絡管理員確認資料來源。</p>'; return; }
    if (!rows.length) {
      box.innerHTML = `<h3>歷史成績單</h3><p class="muted">還在累積中。每天收盤後記錄主榜前 20 名，滿 5 個與 20 個交易日後，這裡會顯示它們的平均報酬、對比 ${bn} 的超額報酬，以及打敗 ${bn} 的比例。第一筆大約要等一週。</p>`;
      return;
    }
    const cards = [5, 20].map((hz) => {
      const r = rows.filter((x) => x.horizon === hz);
      if (!r.length) return `<div class="rc-card"><h4>${hz} 個交易日後</h4><p class="muted">尚無足夠資料</p></div>`;
      const avg = (k) => r.reduce((s, x) => s + Number(x[k]), 0) / r.length;
      const win = r.filter((x) => Number(x.excess) > 0).length / r.length;
      const runs = independentRuns(r);
      const net = avg('excess') - ROUND_TRIP[key];
      const rnd = r.filter((x) => x.rand_pct != null);
      const mean = (k) => { const v = r.filter((x) => x[k] != null).map((x) => Number(x[k])); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };
      const few = runs < 12;
      const line = (label, v, strong) => `<div class="rc-line${strong ? ' strong' : ''}"><span>${label}</span><span>${v}</span></div>`;
      return `<div class="rc-card"><h4>買進後 ${hz} 個交易日 <span class="rc-tag${few ? ' few' : ''}">${few ? '樣本太少' : runs + ' 份不重疊'}</span></h4>
        <div class="rc-big ${net >= 0 ? 'up' : 'down'}">${pct1(net)}</div>
        <div class="muted">扣成本後，平均${net >= 0 ? '贏' : '輸'}${bn}</div>
        ${line('前 20 名', pct1(avg('avg_ret')), true)}
        ${mean('board_ret') != null ? line('整個主榜', pct1(mean('board_ret'))) : ''}
        ${line(bn, pct1(avg('spy_ret')))}
        ${rnd.length ? line('贏過亂選', Math.round(mean('rand_pct') * 100) + '%') : ''}
        <details><summary>更多數字</summary><ul>
        <li>成本假設來回 ${(ROUND_TRIP[key] * 100).toFixed(tw ? 3 : 1)}%${tw ? '，手續費無折扣' : '，粗估價差'}；未扣成本為 ${pct1(avg('excess'))}</li>
        ${rnd.length ? '<li>亂選：同一天從主榜隨機抽 20 檔，抽 1,000 次；50% 等於沒有選股能力</li>' : ''}
        <li>${r.length} 份榜單${runs ? `，期間不重疊的只有 ${runs} 份` : ''}；其中 ${Math.round(win * 100)}% 贏過${bn}</li>
        ${mean('top10_ret') != null ? `<li>前 10 名平均 ${pct1(mean('top10_ret'))}</li>` : ''}
        <li>平均每份榜單有 ${Math.round(avg('hit_rate') * 100)}% 的股票贏過${bn}</li></ul></details></div>`;
    }).join('');
    const recent = rows.filter((x) => x.horizon === 20).concat(rows.filter((x) => x.horizon === 5)).slice(0, 40);
    const tr = recent.map((x) => `<tr><td>${esc(x.as_of)}</td><td>${x.horizon} 日</td><td>${pct1(Number(x.avg_ret))}</td><td>${pct1(Number(x.spy_ret))}</td><td class="${Number(x.excess) >= 0 ? 'up' : 'down'}">${pct1(Number(x.excess))}</td><td>${Math.round(Number(x.hit_rate) * 100)}%</td><td>${esc(x.best)} ${pct1(Number(x.best_ret))}<br><span class="muted">${esc(x.worst)} ${pct1(Number(x.worst_ret))}</span></td></tr>`).join('');
    box.innerHTML = `<h3>歷史成績單</h3><p class="muted">每天主榜前 20 名在之後的表現。這是即時紀錄，不是回測：榜單當天就存下，之後不改。樣本少時請別當成結論。</p>
      <div class="rc-grid">${cards}</div>
      ${reportExtras(rows, capture, bn, ROUND_TRIP[key])}
      <div class="chart-wrap"><canvas id="rc-chart"></canvas></div>
      <div class="heat-scroll"><table class="mini rc-table"><thead><tr><th>榜單日</th><th>期間</th><th>平均報酬</th><th>${bn}</th><th>超額</th><th>勝率</th><th>最佳 / 最差</th></tr></thead><tbody>${tr}</tbody></table></div>`;
    const r20 = rows.filter((x) => x.horizon === 20).slice().reverse();
    const use = r20.length >= 3 ? r20 : rows.filter((x) => x.horizon === 5).slice().reverse();
    if (state.repChart) state.repChart.destroy();
    state.repChart = new Chart($('#rc-chart'), {
      type: 'bar',
      data: { labels: use.map((x) => x.as_of.slice(5)), datasets: [{ label: `超額報酬（${use === r20 ? 20 : 5} 日）`, data: use.map((x) => Number(x.excess) * 100), backgroundColor: use.map((x) => (Number(x.excess) >= 0 ? 'rgba(52,168,120,.75)' : 'rgba(214,84,84,.75)')) }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false }, ticks: { color: css('--muted'), maxTicksLimit: 8, maxRotation: 0 } }, y: { grid: { color: css('--hair') }, ticks: { color: css('--muted'), callback: (v) => v + '%' } } } },
    });
  }

  const tableHeight = () => Math.max(480, window.innerHeight - (MOBILE.matches ? 150 : 330));

  function applyFilters() {
    saveFilters();
    if (isTaiwan()) { applyTwFilters(); return; }
    if (['report', 'heat', 'macro'].includes(state.tab)) return;
    if (state.tab === 'raise') {
      if (!state.raiseReady) return;
      const q = state.rq.trim().toLowerCase();
      const today = todayStr();
      state.raiseTable.setFilter((d) =>
        (!q || (d.issuer || '').toLowerCase().includes(q) || (d.portal || '').toLowerCase().includes(q)) &&
        (!state.portal || d.portal === state.portal) &&
        (!state.ropen || (d.deadline && d.deadline >= today)) &&
        (!state.soon || (d.deadline && d.deadline >= today && daysUntil(d.deadline) <= 14)));
      $('#count').textContent = `顯示 ${state.raiseTable.getDataCount('active')} 筆，共 ${state.raises.length} 筆`;
      return;
    }
    if (!state.stockReady) return;
    const q = state.q.trim().toLowerCase();
    state.stockTable.setFilter((d) =>
      d.board === state.tab &&
      (!q || d.ticker.toLowerCase().includes(q) || (d.name || '').toLowerCase().includes(q)) &&
      (!state.sector || d.sector === state.sector) &&
      (d.score ?? 0) >= state.minScore &&
      (!state.hideRisk || !(d.flags || []).some((f) => RISK.has(f))) &&
      (!state.maxCap || (isNum(d.mkt_cap) && d.mkt_cap <= state.maxCap)) &&
      (!state.minStreak || (d.rev_streak ?? 0) >= state.minStreak) &&
      (!state.onlyNew || (isNum(d.rank_7d) === false && isNum(d.score_7d) === false)) &&
      (!state.smartOnly || d.smart_score > 0) &&
      (!state.watchOnly || state.watch.has(d.ticker)));
    const total = state.rows.filter((r) => r.board === state.tab).length;
    $('#count').textContent = `顯示 ${state.stockTable.getDataCount('active')} 檔，共 ${total} 檔`;
  }

  // ── big-money signals ───────────────────────────────────────────────────
  const SMART = {
    insider_cluster: { label: '內部人群買', tone: '', help: '近 30 天有兩位以上的高層或董事在公開市場買進自家股票。' },
    insider_buy: { label: '內部人買進', tone: '', help: '近 30 天有內部人在公開市場買進，金額不小。' },
    activist_13d: { label: '13D 積極持有', tone: '', help: '近 90 天有人申報 Schedule 13D：持股超過 5%，而且可能想影響公司決策。' },
    new_5pct: { label: '新增 5% 持有人', tone: '', help: '近 90 天有人申報 Schedule 13G：被動持股超過 5%。' },
  };
  // One rule for colour: amber dot = needs attention. Every other tag is plain grey text; red and green stay for up and down.
  const tag = (f) => `<span class="tag ${f.tone === 'risk' ? 'risk' : ''}" title="${esc(f.help)}">${esc(f.label)}</span>`;
  const smartChips = (d) => {
    const t = (d.smart?.tags || []).filter((x) => SMART[x]);
    return t.length ? `<div class="tags">${t.map((x) => tag(SMART[x])).join('')}</div>` : '';
  };

  // ── stock table ─────────────────────────────────────────────────────────
  function glyph(d) {
    const vals = [d.growth, d.validated, d.accessibility, d.attention];
    const names = ['成長', '驗證', '進場', '擁擠'];
    const bars = vals.map((v, i) => {
      const h = Math.max(2, Math.round((clamp(v) / 100) * 28));
      return `<rect class="bar g${i}" x="${i * 8}" y="${30 - h}" width="5" height="${h}" rx="1.5"/>`;
    }).join('');
    const label = names.map((n, i) => `${n} ${nf(vals[i], 0)}`).join('，');
    return `<svg class="glyph" viewBox="0 0 29 30" width="29" height="30" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>${bars}</svg>`;
  }

  const TAG_TIP = '琥珀色圓點：過去這類股票之後 10 個交易日大跌的比例較高。灰字：只是事實，沒有好壞之分。';
  const riskTags = (d) => (d.flags || []).filter((x) => FLAGS[x]?.tone === 'risk');
  // Risks first, then plain facts; at most two so the column stays on one line. Nothing to say → leave it empty.
  function chips(flags, max = 2) {
    const all = (flags || []).filter((x) => FLAGS[x]);
    const f = [...all.filter((x) => FLAGS[x].tone === 'risk'), ...all.filter((x) => FLAGS[x].tone !== 'risk')];
    if (!f.length) return '';
    const rest = f.length > max ? `<span class="tag" title="${esc(f.slice(max).map((x) => FLAGS[x].label).join('、'))}">+${f.length - max}</span>` : '';
    return `<div class="tags">${f.slice(0, max).map((x) => tag(FLAGS[x])).join('')}${rest}</div>`;
  }

  // Phone rows have no room for metric columns, so the two that explain the score sit under the name.
  const nameCell = (d, sub) => `<div class="cell-name"><b>${esc(d.ticker)}${riskTags(d).length ? `<i class="m-risk tag risk">${esc(FLAGS[riskTags(d)[0]].label)}</i>` : ''}</b><span>${esc(sub)}</span><span class="m-sub">營收 <i class="${tone(d.rev_yoy)}">${spct(d.rev_yoy)}</i>　強度 <i class="${tone(d.rs_6m)}">${spct(d.rs_6m)}</i></span></div>`;
  // ── time on the main board (board_tenure / tw_board_tenure): facts from saved boards, not a score input ──
  const LEFT_WHY = { no_data: '當天沒有評分資料', data: '財報或營收資料不足', price: '股價低於門檻', volume: '成交值低於門檻', cap_low: '市值低於門檻', cap_high: '市值超過上限', score: '分數下降', outranked: '名次被其他股票擠下', other: '原因不明' };
  const DRIVER = { growth: '成長', validated: '驗證', accessibility: '進場', attention: '擁擠上升' };
  const mdDay = (d) => `${Number(String(d).slice(5, 7))}/${Number(String(d).slice(8, 10))}`;
  const leftWhy = (x) => (LEFT_WHY[x.reason] || LEFT_WHY.other) + (x.reason === 'score' && DRIVER[x.driver] ? `，主要是${DRIVER[x.driver]}` : '');
  const tenureOf = (d) => (d.tenure && d.tenure.on_board === /main$/.test(d.board || '') ? d.tenure : null);
  const tenureSort = (d) => { const x = tenureOf(d); return !x ? -999 : x.on_board ? x.days : -x.days_off; };
  function tenureCell(d) {
    const x = tenureOf(d);
    if (!x) return '<span class="muted">—</span>';
    if (x.on_board) return `<span title="${esc(`${mdDay(x.since)} 起；近 20 個交易日在榜 ${x.days_20} 日`)}">${x.capped ? '≥ ' : ''}${nf(x.days)} 天</span>`;
    return `<span class="muted" title="${esc(leftWhy(x))}">${mdDay(x.left_on)} 離榜</span>`;
  }
  function tenureSection(d) {
    const x = tenureOf(d);
    if (!x) return '';
    const facts = x.on_board
      ? [['連續在榜', `${x.capped ? '至少 ' : ''}${nf(x.days)} 個交易日`], [x.capped ? '有紀錄起' : '進榜日', x.since], ['近 20 個交易日在榜', `${nf(x.days_20)} 日`]]
      : [['離開主榜', x.left_on], ['離榜原因', leftWhy(x)], ['離榜前連續在榜', `${x.capped ? '至少 ' : ''}${nf(x.days)} 個交易日`],
        ['最後名次', `第 ${nf(x.last_rank)} 名`], ['離榜當天分數', isNum(x.left_score) ? `${nf(x.last_score, 1)} → ${nf(x.left_score, 1)}` : '—']];
    return `<div class="d-section" id="tenure"><h3>在榜紀錄</h3><dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      <p class="chart-note">以有產生榜單的交易日計算。${x.on_board ? '在榜久只代表條件持續符合，不代表會漲。' : '原因由當天的門檻與分數推得；離榜不等於賣出訊號。'}不計入分數。</p></div>`;
  }
  // Optional: before the migration is run, or on a failure, the column simply shows a dash.
  async function loadTenure(sb, view, rows) {
    const list = await pageAll((a, b) => sb.from(view).select('*').order('ticker').range(a, b));
    const by = new Map(list.map((x) => [x.ticker, x]));
    rows.forEach((r) => { const x = by.get(r.ticker); r.tenure = x && x.as_of === r.as_of ? x : null; });
  }
  const tenureColumn = () => ({ title: '在榜', field: 'tenure', width: 100, hozAlign: 'right', headerHozAlign: 'right', headerSortStartingDir: 'desc', responsive: 4,
    headerTooltip: '連續在主榜的交易日數；觀察清單則顯示最近 10 個交易日內離榜的日期', sorter: (_a, _b, x, y) => tenureSort(x.getData()) - tenureSort(y.getData()), formatter: (c) => tenureCell(c.getData()) });
  const starCell = (t) => (state.watch.has(t) ? '<span class="star on" title="已加入自選">★</span>' : '<span class="star" title="未加入自選">☆</span>');

  function buildStockTable() {
    if (state.stockTable) return;
    const m = MOBILE.matches;
    const t = new Tabulator('#tbl-stock', {
      data: state.rows,
      index: 'ticker',
      layout: 'fitColumns',
      height: tableHeight(),
      responsiveLayout: 'hide',
      placeholder: state.rows.length ? '沒有符合條件的股票' : '還沒有資料',
      initialSort: [{ column: 'score', dir: 'desc' }],
      rowFormatter(row) {
        const el = row.getElement();
        el.tabIndex = 0;
        el.setAttribute('role', 'button');
        el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openStock(row.getData()); } };
      },
      columns: [
        { title: '#', field: 'rank', width: m ? 44 : 60, hozAlign: 'right', headerHozAlign: 'right', headerSort: !m, sorter: 'number', responsive: 0 },
        { title: '股票', field: 'ticker', minWidth: m ? 130 : 170, widthGrow: 3, headerSort: !m, sorter: 'string', responsive: 0,
          formatter: (c) => { const d = c.getData(); return nameCell(d, d.name || ''); } },
        { title: '分數', field: 'score', width: m ? 88 : 116, sorter: 'number', responsive: 0,
          formatter: (c) => {
            const d = c.getData();
            const diff = isNum(d.score_7d) ? d.score - d.score_7d : null;
            const delta = diff !== null && Math.abs(diff) >= 0.5
              ? `<span class="delta ${diff > 0 ? 'up' : 'down'}" title="與約 7 天前相比">${diff > 0 ? '+' : '−'}${Math.abs(diff).toFixed(1)}</span>` : '';
            return `<div class="cell-score"><b>${nf(d.score, 1)}</b>${delta}</div>`;
          } },
        { title: '結構', field: 'growth', width: m ? 56 : 68, headerSort: false, responsive: 1, formatter: (c) => glyph(c.getData()) },
        { title: '營收年增', field: 'rev_yoy', width: 108, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 2,
          formatter: (c) => `<span class="${tone(c.getValue())}">${spct(c.getValue())}</span>` },
        { title: '6 個月強度', field: 'rs_6m', width: 122, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 3,
          headerTooltip: '6 個月報酬減去 SPY 的 6 個月報酬',
          formatter: (c) => `<span class="${tone(c.getValue())}">${spct(c.getValue())}</span>` },
        { title: '市值', field: 'mkt_cap', width: 96, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 5, formatter: (c) => usd(c.getValue()) },
        { title: '日成交額', field: 'dollar_vol', width: 110, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 5,
          headerTooltip: '20 日平均成交金額', formatter: (c) => usd(c.getValue()) },
        tenureColumn(),
        { title: '自選', field: 'ticker', width: 60, headerSort: false, hozAlign: 'center', headerHozAlign: 'center', responsive: 4, formatter: (c) => starCell(c.getValue()) },
        { title: '產業', field: 'sector', width: 116, responsive: 6, formatter: (c) => esc(c.getValue() || '—') },
        { title: '大戶', field: 'smart_score', width: 138, sorter: 'number', responsive: 4,
          headerTooltip: '內部人買進（Form 4）與新增 5% 持有人（13D/13G），資料來自 SEC，分數 0 到 100',
          formatter: (c) => smartChips(c.getData()) },
        { title: '標籤', field: 'flags', headerTooltip: TAG_TIP, minWidth: 170, widthGrow: 2, headerSort: false, responsive: 3, formatter: (c) => chips(c.getValue()) },
      ],
    });
    t.on('tableBuilt', () => { state.stockReady = true; applyFilters(); openFromLink(); });
    t.on('rowClick', (_e, row) => openStock(row.getData()));
    state.stockTable = t;
  }

  // ── Taiwan table ────────────────────────────────────────────────────────
  const twd = (v) => {
    if (!isNum(v)) return '—';
    const a = Math.abs(v);
    return (v < 0 ? '−NT$' : 'NT$') + (a >= 1e12 ? nf(a / 1e12, 2) + ' 兆' : a >= 1e8 ? nf(a / 1e8, a >= 1e10 ? 0 : 1) + ' 億' : a >= 1e4 ? nf(a / 1e4) + ' 萬' : nf(a));
  };
  function buildTwTable() {
    const board = state.tab === 'twwatch' ? 'tw_watch' : 'tw_main';
    const rows = (state.tw || []).filter((r) => r.board === board);
    if (state.twTable) {
      if (state.twBoard !== board) state.twTable.setData(rows);
      state.twBoard = board;
      state.twTable.redraw(true); applyTwFilters(); return;
    }
    state.twBoard = board;
    const m = MOBILE.matches;
    state.twTable = new Tabulator('#tbl-tw', {
      data: rows,
      index: 'ticker',
      layout: 'fitColumns',
      height: tableHeight(),
      responsiveLayout: 'hide',
      placeholder: '台股還沒有資料',
      rowFormatter(row) {
        const el = row.getElement();
        el.tabIndex = 0;
        el.setAttribute('role', 'button');
        el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTwStock(row.getData()); } };
      },
      initialSort: [{ column: 'score', dir: 'desc' }],
      columns: [
        { title: '#', field: 'rank', width: m ? 44 : 60, hozAlign: 'right', headerHozAlign: 'right', headerSort: !m, sorter: 'number', responsive: 0 },
        { title: '股票', field: 'ticker', minWidth: m ? 130 : 150, widthGrow: 3, headerSort: !m, responsive: 0,
          formatter: (c) => { const d = c.getData(); return nameCell(d, [d.name, EXCH[d.exchange] || d.exchange].filter(Boolean).join(' · ')); } },
        { title: '分數', field: 'score', width: m ? 88 : 116, sorter: 'number', responsive: 0,
          formatter: (c) => {
            const d = c.getData();
            const diff = isNum(d.score_7d) ? d.score - d.score_7d : null;
            const delta = diff !== null && Math.abs(diff) >= 0.5
              ? `<span class="delta ${diff > 0 ? 'up' : 'down'}">${diff > 0 ? '+' : '−'}${Math.abs(diff).toFixed(1)}</span>` : '';
            return `<div class="cell-score"><b>${nf(d.score, 1)}</b>${delta}</div>`;
          } },
        { title: '結構', field: 'growth', width: m ? 56 : 68, headerSort: false, responsive: 1, formatter: (c) => glyph(c.getData()) },
        { title: '營收年增', field: 'rev_yoy', width: 108, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 2,
          formatter: (c) => `<span class="${tone(c.getValue())}">${spct(c.getValue())}</span>` },
        { title: '累計年增', field: 'rev_cum_yoy', width: 108, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 5,
          formatter: (c) => `<span class="${tone(c.getValue())}">${spct(c.getValue())}</span>` },
        { title: '6 個月強度', field: 'rs_6m', width: 122, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 3,
          headerTooltip: '6 個月報酬減去加權指數的 6 個月報酬',
          formatter: (c) => `<span class="${tone(c.getValue())}">${spct(c.getValue())}</span>` },
        { title: '法人 20 日', field: 'inst_20d', width: 110, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 3,
          headerTooltip: '只有上櫃股有資料。近 20 日三大法人合計買賣超，占同期成交量的比例；正數是買超',
          formatter: (c) => `<span class="${tone(c.getValue())}">${spct(c.getValue(), 1)}</span>` },
        { title: '相對估值', field: 'rel_val', width: 104, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 4,
          headerTooltip: '「成長加便宜」在全市場的百分位（0–100，越高越有利）：近 12 月營收的市值比越低、近 3 個月營收年增越高，分數越高。回測只有微弱訊號，是同業相對位置，不是目標價，也不計入分數。',
          formatter: (c) => isNum(c.getValue()) ? `${Math.round(c.getValue())}` : '—' },
        { title: '市值', field: 'mkt_cap', width: 124, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 4, formatter: (c) => twd(c.getValue()) },
        { title: '日成交值', field: 'dollar_vol', width: 124, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number', responsive: 5,
          headerTooltip: '20 日平均成交值', formatter: (c) => twd(c.getValue()) },
        tenureColumn(),
        { title: '自選', field: 'ticker', width: 60, headerSort: false, hozAlign: 'center', headerHozAlign: 'center', responsive: 4, formatter: (c) => starCell(c.getValue()) },
        { title: '產業', field: 'sector', width: 116, responsive: 6, formatter: (c) => esc(c.getValue() || '—') },
        { title: '標籤', field: 'flags', headerTooltip: TAG_TIP, minWidth: 180, widthGrow: 2, headerSort: false, responsive: 3, formatter: (c) => chips(c.getValue()) },
      ],
    });
    state.twTable.on('rowClick', (_e, row) => openTwStock(row.getData()));
    state.twTable.on('tableBuilt', () => { state.twReady = true; applyTwFilters(); });
  }

  // ── TradingView chart (official embed, display only: its numbers never enter the score or the database) ──
  // TradingView does not allow TWSE symbols on other sites (checked 2026-12-24), so listed stocks get a link plus the financials
  // widget, which does work for them. Its symbol-info, profile and heatmap widgets silently show US data for Taiwan: do not use.
  const isTw = (d) => /^\d/.test(d.ticker);
  const tvSymbol = (d) => (isTw(d) ? `${d.exchange === 'TWSE' ? 'TWSE' : 'TPEX'}:${d.ticker}` : d.ticker.replace('-', '.'));
  const tvAllowed = (d) => !isTw(d) || d.exchange !== 'TWSE';
  function tvSection(d) {
    const url = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSymbol(d))}`;
    const link = `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">在 TradingView 開啟</a>`;
    const chart = tvAllowed(d)
      ? `<div class="d-section"><h3>K 線圖</h3><div id="tv-box" class="tv-box"><p class="chart-note">載入中…</p></div><p class="chart-note">TradingView 提供，延遲約 15 分鐘，只供參考，不計入分數。${link}</p></div>`
      : `<div class="d-section"><h3>K 線圖</h3><p class="chart-note">TradingView 不開放上市股票的走勢圖嵌入其他網站。${link}</p></div>`;
    return chart + (isTw(d) ? '<div class="d-section"><h3>財務數據</h3><div id="tv-fin" class="tv-box fin"><p class="chart-note">載入中…</p></div><p class="chart-note">TradingView 提供，營收是近 12 個月合計，不是月營收。只供參考，不計入分數。</p></div>' : '');
  }
  function embedTv(box, kind, cfg) {   // loads when scrolled into view; the attribution line is required by TradingView
    if (!box) return;
    const load = () => {
      if (!box.isConnected || box.dataset.on) return;
      box.dataset.on = '1';
      box.innerHTML = `<div class="tradingview-widget-container"><div class="tradingview-widget-container__widget"></div>
        <div class="tradingview-widget-copyright"><a href="https://www.tradingview.com/" rel="noopener nofollow" target="_blank"><span class="blue-text">在 TradingView 上追蹤所有市場</span></a></div></div>`;
      const s = document.createElement('script');
      s.src = `https://s3.tradingview.com/external-embedding/embed-widget-${kind}.js`;
      s.async = true;
      s.textContent = JSON.stringify({ locale: 'zh_TW', support_host: 'https://www.tradingview.com', [kind === 'advanced-chart' ? 'theme' : 'colorTheme']: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', ...cfg });
      s.onerror = () => { box.innerHTML = '<p class="chart-note">TradingView 載入失敗，請稍後再試。</p>'; };
      box.firstElementChild.append(s);
    };
    if (!('IntersectionObserver' in window)) { load(); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); load(); } }, { rootMargin: '200px' });
    io.observe(box);
  }
  function mountTv(d) {
    embedTv($('#tv-box'), 'advanced-chart', { symbol: tvSymbol(d), interval: 'D', autosize: true, style: '1', timezone: isTw(d) ? 'Asia/Taipei' : 'America/New_York', hide_side_toolbar: true, allow_symbol_change: false });
    embedTv($('#tv-fin'), 'financials', { symbol: tvSymbol(d), displayMode: 'regular', isTransparent: false, width: '100%', height: '100%' });
  }

  // While the Taiwan board is being rebuilt there is no list to click, so offer a lookup by code or name.
  function renderTwInterim() {
    const host = $('#tw-interim');
    const rows = state.twInterim, first = rows[0];
    const list = state.interimAll ? rows : rows.slice(0, 20);
    const mom = rows.some((r) => isNum(r.ret_20d));
    const ym = String(first.ym || '').replace(/^(\d+)(\d{2})$/, (_, y, mo) => `${+y < 1911 ? +y + 1911 : y} 年 ${+mo} 月`);
    host.innerHTML = `<h2>台股暫行榜 <span class="chip">暫行・未驗證</span></h2>
      <p class="muted">只看營收成長：${esc(ym)}營收年增與今年累計年增，各占一半，兩項都要是正數。先用與主榜相同的股價、成交值、市值門檻篩過。${mom ? '近 20 日漲跌只供參考，不影響排名。' : '目前股價天數不足，看不出股價強弱。'}沒有回測過，也不計入成績單；正式主榜恢復後會自動撤下。</p>
      <p class="chart-note">股價日期 ${esc(first.as_of)}・已累積 ${nf(first.price_days)} 個交易日・資料來源：證交所、櫃買中心開放資料</p>
      <div class="interim-wrap"><table class="interim"><thead><tr><th scope="col">#</th><th scope="col">股票</th><th scope="col">當月年增</th><th scope="col">累計年增</th>${mom ? '<th scope="col">近 20 日</th>' : ''}<th scope="col" class="wide">日均成交值</th><th scope="col" class="wide">市值</th></tr></thead><tbody>${list.map((r) => `<tr>
        <td>${nf(r.rank)}</td><td><button type="button" class="interim-name" data-t="${esc(r.ticker)}"><b>${esc(r.ticker)}</b> ${esc(r.name || '')}<span class="muted">${esc([EXCH[r.exchange], r.sector].filter(Boolean).join('・'))}</span></button></td>
        <td>${spct(r.rev_yoy)}</td><td>${spct(r.rev_cum_yoy)}</td>${mom ? `<td class="${tone(r.ret_20d)}">${spct(r.ret_20d, 1)}</td>` : ''}<td class="wide">${twd(r.dollar_vol)}</td><td class="wide">${twd(r.mkt_cap)}</td></tr>`).join('')}</tbody></table></div>
      ${rows.length > 20 ? `<button type="button" class="btn ghost" id="interim-more" aria-expanded="${!!state.interimAll}">${state.interimAll ? '只看前 20 名' : `顯示全部 ${rows.length} 檔`}</button>` : ''}`;
    host.onclick = (e) => {
      if (e.target.closest('#interim-more')) { state.interimAll = !state.interimAll; renderTwInterim(); $('#interim-more').focus(); return; }
      const b = e.target.closest('[data-t]');
      if (b) openTwChart(rows.find((r) => r.ticker === b.dataset.t));
    };
  }

  async function renderTwFinder() {
    const host = $('#tw-finder');
    if (host.dataset.on) return;
    host.dataset.on = '1';
    host.innerHTML = `<h2>查個股</h2><p class="muted">榜單重新累積期間，可以先用代號或公司名稱查個股的走勢圖與財務數據。</p>
      <input id="tw-find-q" class="field glass" type="search" placeholder="例：6488 或 環球晶" aria-label="查台股代號或公司">
      <div id="tw-find-list" class="find-list" role="status"></div>
      <h2 class="tw-list-h">台股漲跌清單</h2><p class="muted">TradingView 提供，含上市、上櫃與 ETF，延遲報價。點欄位標題可以排序，左上角可換成概要或技術指標。這不是本站的評分榜單。</p>
      <div id="tw-screener" class="tv-box list"><p class="chart-note">載入中…</p></div>`;
    embedTv($('#tw-screener'), 'screener', { market: 'taiwan', defaultColumn: 'performance', defaultScreen: 'most_capitalized', showToolbar: true, isTransparent: false, width: '100%', height: '100%' });
    const list = $('#tw-find-list');
    let all;
    const show = () => {
      if (!all) return;
      const q = $('#tw-find-q').value.trim().toLowerCase();
      const hit = !q ? [] : all.filter((r) => r.ticker.toLowerCase().startsWith(q) || (r.name || '').toLowerCase().includes(q)).slice(0, 12);
      list.innerHTML = hit.map((r) => `<button type="button" class="btn ghost" data-t="${esc(r.ticker)}">${esc(r.ticker)} ${esc(r.name || '')}<span class="muted"> ${esc(EXCH[r.exchange] || '')}</span></button>`).join('')
        || (q ? '<p class="muted">找不到符合的股票。</p>' : '');
    };
    $('#tw-find-q').addEventListener('input', show);
    list.addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (b) openTwChart(all.find((r) => r.ticker === b.dataset.t)); });
    try { all = await pageAll((a, b) => state.sb.from('tw_entities').select('ticker,name,sector,exchange').order('ticker').range(a, b)); show(); }
    catch (e) { host.dataset.on = ''; list.innerHTML = `<p class="muted">股票清單載入失敗：${esc(e?.message || e)}</p>`; }
  }
  function openTwChart(d) {
    destroyCharts();
    state.current = d.ticker;
    $('#drawer-body').innerHTML = `<div class="d-head"><h2 id="drawer-title">${esc(d.ticker)}</h2>
        <p class="muted">${esc([d.name, EXCH[d.exchange] || d.exchange, d.sector].filter(Boolean).join(' · '))}</p></div>
      ${tvSection(d)}
      <div class="d-section"><h3>我的筆記</h3><div id="watch-box"></div></div>`;
    showDrawer();
    renderWatch(d);
    mountTv(d);
  }

  function openTwStock(d) {
    destroyCharts();
    state.current = d.ticker;
    const diff = isNum(d.score_7d) ? d.score - d.score_7d : null;
    const f = (d.flags || []).filter((x) => FLAGS[x]);
    const yahoo = `https://tw.stock.yahoo.com/quote/${encodeURIComponent(d.ticker)}`;
    const mops = `https://mops.twse.com.tw/mops/web/t05st10_ifrs`;
    const boardName = d.board === 'tw_main' ? '主榜' : '觀察清單';
    $('#drawer-body').innerHTML = `
      <div class="d-head">
        <h2 id="drawer-title">${esc(d.ticker)}</h2>
        <p class="muted">${esc([d.name, EXCH[d.exchange] || d.exchange, d.sector].filter(Boolean).join(' · '))}</p>
        <div class="d-links"><a href="${esc(yahoo)}" target="_blank" rel="noopener noreferrer">Yahoo 股市</a><a href="${esc(mops)}" target="_blank" rel="noopener noreferrer">公開資訊觀測站</a></div>
      </div>
      <div class="d-score">
        <span class="big">${nf(d.score, 1)}</span>
        <span class="meta">${boardName}第 ${nf(d.rank)} 名${diff !== null ? `，比約 7 天前${diff >= 0 ? '高' : '低'} ${Math.abs(diff).toFixed(1)}` : ''}</span>
      </div>
      ${flagSections(f, true).risk}
      <div class="d-section radar-wrap"><div class="radar-box"><canvas id="radar" role="img" aria-label="四個面向雷達圖"></canvas></div><p class="chart-note">藍色是這檔，灰色是台股主榜的中位數。冷門度是擁擠的反面。</p></div>
      ${pillar(0, '成長', d.growth, `最新單月營收年增 ${spct(d.rev_yoy)}，6 個月相對強度 ${spct(d.rs_6m)}（相對加權指數）。`, beats(d.growth))}
      ${pillar(1, '驗證', d.validated, d.scoring_version === 'tw-revenue-v3' ? `實際連續 ${nf(d.revenue_streak_months)} 個月營收年增為正；已取得 ${nf(d.revenue_months)} 個月連續歷史。近三個月合計年增 ${spct(d.rev_3m_yoy, 1)}，比前三個月${isNum(d.rev_accel) ? '變化 ' + (d.rev_accel * 100).toFixed(1) + ' 個百分點' : '尚無法比較'}。` : '舊版僅使用單月與累計年增作代理，尚不能判斷連續成長；請等待新版爬蟲更新。')}
      ${pillar(2, '進場', d.accessibility, `市值 ${twd(d.mkt_cap)}，20 日平均成交值 ${twd(d.dollar_vol)}，股價 NT$${nf(d.price, 2)}。`)}
      ${pillar(3, '擁擠', d.attention, `只看 20 日平均成交值 ${twd(d.dollar_vol)}。這一項越高，總分被扣得越多。`, isNum(d.attention) ? `比約 ${Math.round(clamp(d.attention))}% 的股票更擁擠。` : '')}
      ${tenureSection(d)}
      <div class="d-section" id="research-card"></div>
      <div class="d-section"><h3>我的筆記</h3><div id="watch-box"></div></div>
      <div class="d-section"><h3>法人與內部人</h3>
        <dl class="facts">
          ${d.exchange === 'TWSE' ? '' : `<div><dt>三大法人 5 日</dt><dd class="${tone(d.inst_5d)}">${spct(d.inst_5d, 1)}</dd></div>
          <div><dt>三大法人 20 日</dt><dd class="${tone(d.inst_20d)}">${spct(d.inst_20d, 1)}</dd></div>
          <div><dt>外資 20 日</dt><dd class="${tone(d.foreign_20d)}">${spct(d.foreign_20d, 1)}</dd></div>
          <div><dt>投信 20 日</dt><dd class="${tone(d.trust_20d)}">${spct(d.trust_20d, 1)}</dd></div>`}
          <div><dt>相對估值（成長加便宜）</dt><dd>${isNum(d.rel_val) ? Math.round(d.rel_val) + ' / 100' : '—'}</dd></div>
          <div><dt>市值對近 12 月營收</dt><dd>${isNum(d.ps) ? nf(d.ps, 1) + ' 倍' : '—'}</dd></div>
          <div><dt>董監設質比例</dt><dd>${isNum(d.pledge_ratio) ? spct(d.pledge_ratio, 0).replace('+', '') : '—'}</dd></div>
        </dl>
        <p class="chart-note">${d.exchange === 'TWSE' ? '上市股的三大法人資料沒有開放授權，所以不顯示。' : '法人欄位是買賣超股數除以同期成交股數，正數代表買超，只是參考線索，不計入分數。'}</p>
      </div>
      ${flagSections(f, true).rest}
      ${tvSection(d)}
      <div class="d-section"><h3>分數走勢</h3><div id="chart-score" class="chart-box"><p class="chart-note">載入中…</p></div></div>
      <div class="d-section"><h3 id="price-heading">近半年股價</h3><div id="chart-price" class="chart-box"><p class="chart-note">載入中…</p></div></div>
      <div class="d-section"><h3>成交量</h3><div id="volume-box"><p class="chart-note">載入中…</p></div></div>
      <div class="d-section"><h3>資料來源</h3>
        <p class="chart-note">股價、成交值與營收：證交所與櫃買中心的開放資料，每天累積。取得日期不等於當時公告日期；不直接用於無前視偏誤回測。市值是收盤價乘以發行股數。</p>
        <p class="chart-note">營收月份 ${esc(d.revenue_as_of?.slice(0,7) || '待更新')} · 歷史最近取得 ${esc(d.revenue_observed_at?.slice(0,10) || '未記錄')} · 評分版本 ${esc(d.scoring_version || '舊版代理指標')}</p>
      </div>
      <div class="d-section"><h3>其他數字</h3>
        <dl class="facts">
          <div><dt>近 1 個月</dt><dd class="${tone(d.ret_1m)}">${spct(d.ret_1m, 1)}</dd></div>
          <div><dt>近 3 個月</dt><dd class="${tone(d.ret_3m)}">${spct(d.ret_3m, 1)}</dd></div>
          <div><dt>近 6 個月</dt><dd class="${tone(d.ret_6m)}">${spct(d.ret_6m, 1)}</dd></div>
          <div><dt>距 52 週高點</dt><dd>${spct(d.dist_high, 1)}</dd></div>
          <div><dt>產業</dt><dd>${esc(d.sector || '—')}</dd></div>
        </dl>
      </div>`;
    Research.mountCard($('#research-card'), d, d.board?.startsWith('tw') ? 'tw' : 'us', state.sb);
    showDrawer();
    drawRadar(d);
    renderWatch(d);
    mountTv(d);
    loadStockCharts(d.ticker, TW_CHARTS).catch((e) => {
      if (state.current !== d.ticker) return;
      for (const id of ['#chart-score', '#chart-price', '#volume-box']) $(id).innerHTML = `<p class="chart-note">圖表載入失敗：${esc(e?.message || e)}</p>`;
    });
  }

  function applyTwFilters() {
    if (!isTaiwan()) return;
    saveFilters();
    if (!state.twReady) return;
    const q = state.tq.trim().toLowerCase();
    state.twTable.setFilter((d) =>
      (!q || d.ticker.toLowerCase().includes(q) || (d.name || '').toLowerCase().includes(q)) &&
      (!state.tsector || d.sector === state.tsector) &&
      (d.score ?? 0) >= state.tmin &&
      (!state.tgrow || (d.rev_yoy ?? -1) >= 0.3) &&
      (!state.tinst || (d.flags || []).includes('inst_buy')) &&
      (!state.ttpex || d.exchange === 'TPEx'));
    const total = (state.tw || []).filter((r) => r.board === state.twBoard).length;
    $('#count').textContent = `顯示 ${state.twTable.getDataCount('active')} 檔，共 ${total} 檔`;
  }

  // ── Reg CF table ────────────────────────────────────────────────────────
  const growthOf = (d) => (isNum(d.revenue) && isNum(d.revenue_prior) && d.revenue_prior > 0 ? d.revenue / d.revenue_prior - 1 : null);

  function buildRaiseTable() {
    if (state.raiseTable) return;
    const t = new Tabulator('#tbl-raise', {
      data: state.raises,
      index: 'accession',
      layout: 'fitColumns',
      height: tableHeight(),
      responsiveLayout: 'hide',
      placeholder: state.raises.length ? '沒有符合條件的募資案' : '還沒有 Form C 資料',
      initialSort: [{ column: 'filed_at', dir: 'desc' }],
      rowFormatter(row) {
        const el = row.getElement();
        el.tabIndex = 0;
        el.setAttribute('role', 'button');
        el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRaise(row.getData()); } };
      },
      columns: [
        { title: '公司', field: 'issuer', minWidth: 190, widthGrow: 3, sorter: 'string', responsive: 0,
          formatter: (c) => { const d = c.getData(); return `<div class="cell-name"><b>${esc(d.issuer || '')}</b><span>${esc(d.portal || '')}</span></div>`; } },
        { title: '狀態', field: 'deadline', width: 128, sorter: 'string', responsive: 0,
          formatter: (c) => {
            const dl = c.getValue();
            if (!dl) return '<span class="chip">未載明截止日</span>';
            if (dl < todayStr()) return '<span class="chip">已截止</span>';
            const left = daysUntil(dl);
            return `<span class="chip ${left <= 7 ? 'warn' : ''}" title="募資中">剩 ${nf(left)} 天</span>`;
          } },
        { title: '申報日', field: 'filed_at', width: 108, sorter: 'string', responsive: 3 },
        { title: '募資額', field: 'target_amount', width: 150, sorter: 'number', hozAlign: 'right', headerHozAlign: 'right', responsive: 2,
          headerTooltip: '目標金額至上限金額',
          formatter: (c) => { const d = c.getData(); return isNum(d.max_amount) && d.max_amount !== d.target_amount ? `${usd(d.target_amount)} 至 ${usd(d.max_amount)}` : usd(d.target_amount); } },
        { title: '營收', field: 'revenue', width: 130, sorter: 'number', hozAlign: 'right', headerHozAlign: 'right', responsive: 1,
          formatter: (c) => { const g = growthOf(c.getData()); return `${usd(c.getValue())}${g === null ? '' : ` <span class="${tone(g)}">${spct(g)}</span>`}`; } },
        { title: '淨利', field: 'net_income', width: 100, sorter: 'number', hozAlign: 'right', headerHozAlign: 'right', responsive: 4,
          formatter: (c) => `<span class="${tone(c.getValue())}">${usd(c.getValue())}</span>` },
        { title: '現金', field: 'cash', width: 96, sorter: 'number', hozAlign: 'right', headerHozAlign: 'right', responsive: 5, formatter: (c) => usd(c.getValue()) },
        { title: '證券', field: 'security_type', minWidth: 120, widthGrow: 1, sorter: 'string', responsive: 6, formatter: (c) => esc(c.getValue() || '—') },
      ],
    });
    t.on('tableBuilt', () => { state.raiseReady = true; applyFilters(); });
    t.on('rowClick', (_e, row) => openRaise(row.getData()));
    state.raiseTable = t;
  }

  // ── drawer ──────────────────────────────────────────────────────────────
  function showDrawer() {
    const dr = $('#drawer');
    state.lastFocus = document.activeElement;
    $('#scrim').hidden = false;
    dr.inert = false;
    dr.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => { $('#scrim').classList.add('show'); dr.classList.add('open'); });
    $('#drawer-close').focus();
  }

  function closeDrawer() {
    const dr = $('#drawer');
    if (!dr.classList.contains('open')) return;
    dr.classList.remove('open');
    $('#scrim').classList.remove('show');
    dr.setAttribute('aria-hidden', 'true');
    dr.inert = true;
    state.current = null;
    destroyCharts();
    setTimeout(() => { if (!dr.classList.contains('open')) $('#scrim').hidden = true; }, 240);
    state.lastFocus?.focus?.();
    if (['research', 'twresearch'].includes(state.tab)) state.refreshResearch?.();
  }

  function onKey(e) {
    const dr = $('#drawer');
    if (!dr.classList.contains('open')) return;
    if (e.key === 'Escape') { closeDrawer(); return; }
    if (e.key === 'Tab') {  // keep focus inside the drawer while it is open
      const f = $$('a[href],button,input,textarea,select,summary,[tabindex]', dr)
        .filter((el) => !el.disabled && el.tabIndex >= 0 && !el.closest('[hidden],[inert]') && el.getClientRects().length);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }

  const destroyCharts = () => { state.charts.forEach((c) => c.destroy()); state.charts = []; };
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  function pillar(i, label, val, text, why = '') {
    return `<div class="pillar"><div class="pillar-top"><i class="sw g${i}"></i><b>${label}</b><span class="val">${nf(val, 0)}</span></div>
      <div class="meter g${i}"><i style="width:${clamp(val)}%"></i></div><p>${text}</p>${why ? `<p class="why">${why}</p>` : ''}</div>`;
  }
  // The record behind a tag (tag_card): each day compares the tagged names with that day's whole board. Null while thin.
  const TAG_MIN_DAYS = 20;
  function tagRecord(rows, name) {
    const base = new Map(rows.filter((r) => r.tag === 'all' && r.n).map((r) => [r.as_of, r.drops / r.n]));
    const mine = rows.filter((r) => r.tag === name && r.n && base.has(r.as_of));
    if (mine.length < TAG_MIN_DAYS) return null;
    const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
    return { days: mine.length, rate: mean(mine.map((r) => r.drops / r.n)), base: mean(mine.map((r) => base.get(r.as_of))) };
  }
  const tagRecordText = (r) => (r ? `過去 ${r.days} 份榜單，貼上後 10 個交易日內曾跌 10% 以上的比例：${pct0(r.rate)}（主榜平均 ${pct0(r.base)}）。` : '');
  const pct0 = (v) => `${Math.round(v * 100)}%`;
  function flagSections(f, tw) {
    const rec = state.tagRecords?.[tw ? 'tw' : 'us'] || [];
    const list = (xs, withRecord) => `<ul class="flag-list">${xs.map((x) => `<li>${tag(FLAGS[x])}<span>${esc(FLAGS[x].help)}${withRecord ? esc(tagRecordText(tagRecord(rec, x))) : ''}</span></li>`).join('')}</ul>`;
    const risk = f.filter((x) => FLAGS[x].tone === 'risk'), rest = f.filter((x) => FLAGS[x].tone !== 'risk');
    return {
      risk: risk.length ? `<div class="d-section" id="tags"><h3>大跌風險較高</h3>${list(risk, true)}<p class="chart-note">這是過去的比例，不是預測，也不是賣出訊號。</p></div>` : '',
      rest: rest.length ? `<div class="d-section" id="tags-rest"><h3>其他標籤</h3>${list(rest, true)}</div>` : '',
    };
  }
  const beats = (v) => (isNum(v) ? `在今天被評分的股票裡，約贏過 ${Math.round(clamp(v))}% 的同類。` : '');

  // Deep link from the LINE bot: index.html#t=NRXS (or ?t=NRXS, used by the one-time sign-in link, whose tokens
  // arrive in the hash) opens that stock's drawer once the table is ready.
  function openFromLink() {
    const m = /(?:^|[#&])t=([A-Za-z0-9.\-]{1,8})/.exec(location.hash || '') || /(?:^|[?&])t=([A-Za-z0-9.\-]{1,8})/.exec(location.search || '');
    if (!m || state.linkDone) return;
    state.linkDone = true;
    const t = m[1].toUpperCase();
    let d = (state.rows || []).find((r) => r.ticker === t);
    if (d) { setTab(d.board === 'watch' ? 'watch' : 'main'); openStock(d); return; }
    if (/^\d/.test(t)) {
      d = (state.tw || []).find((r) => r.ticker === t);
      if (d) { setTab(d.board === 'tw_watch' ? 'twwatch' : 'tw'); openTwStock(d); }
    }
  }

  function openStock(d) {
    destroyCharts();
    state.current = d.ticker;
    const diff = isNum(d.score_7d) ? d.score - d.score_7d : null;
    const f = (d.flags || []).filter((x) => FLAGS[x]);
    const yahoo = `https://finance.yahoo.com/quote/${encodeURIComponent(d.ticker)}`;
    const sec = `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(d.ticker)}&type=10-&dateb=&owner=include&count=40`;
    const boardName = d.board === 'main' ? '主榜' : '觀察清單';
    const financial = d.sector === '金融與保險';
    const margin = financial ? d.profit_margin : d.gross_margin;
    const marginLabel = financial ? '淨利率' : '毛利率';

    $('#drawer-body').innerHTML = `
      <div class="d-head">
        <h2 id="drawer-title">${esc(d.ticker)}</h2>
        <p class="muted">${esc(d.name || '')}${d.industry ? '，' + esc(d.industry) : ''}</p>
        <div class="d-links">
          <a href="${esc(yahoo)}" target="_blank" rel="noopener noreferrer">Yahoo Finance</a>
          <a href="${esc(sec)}" target="_blank" rel="noopener noreferrer">SEC 申報</a>
        </div>
      </div>
      <div class="d-score">
        <span class="big">${nf(d.score, 1)}</span>
        <span class="meta">${boardName}第 ${nf(d.rank)} 名${diff !== null ? `，比約 7 天前${diff >= 0 ? '高' : '低'} ${Math.abs(diff).toFixed(1)}` : ''}</span>
      </div>
      ${flagSections(f, false).risk}
      <div class="d-section radar-wrap"><div class="radar-box"><canvas id="radar" role="img" aria-label="四個面向雷達圖"></canvas></div><p class="chart-note">藍色是這檔，灰色是主榜的中位數。冷門度是擁擠的反面。</p></div>
      ${pillar(0, '成長', d.growth, `營收年增 ${spct(d.rev_yoy)}，6 個月相對強度 ${spct(d.rs_6m)}（相對 SPY）。`, beats(d.growth))}
      ${pillar(1, '驗證', d.validated, `連續 ${nf(d.rev_streak)} 季營收季增，${marginLabel} ${pct(margin)}。${financial ? '金融業以淨利率衡量獲利能力。' : ''}`, isNum(margin) ? '' : `目前缺少${marginLabel}資料，請留意資料完整度。`)}
      ${pillar(2, '進場', d.accessibility, `市值 ${usd(d.mkt_cap)}，20 日平均成交額 ${usd(d.dollar_vol)}，股價 $${nf(d.price, 2)}。`)}
      ${pillar(3, '擁擠', d.attention, `Hacker News 近 30 天 ${isNum(d.hn_mentions) ? nf(d.hn_mentions) + ' 則' : '沒有資料'}，20 日平均成交額 ${usd(d.dollar_vol)}。這一項越高，總分被扣得越多。`, isNum(d.attention) ? `比約 ${Math.round(clamp(d.attention))}% 的股票更擁擠。目前沒有分析師與法人資料。` : '')}
      ${tenureSection(d)}
      <div class="d-section" id="research-card"></div>
      <div class="d-section"><h3>我的筆記</h3><div id="watch-box"></div></div>
      <div class="d-section"><h3>大戶動向</h3><div id="smart-box"><p class="chart-note">載入中…</p></div></div>
      ${flagSections(f, false).rest}
      ${tvSection(d)}
      <div class="d-section"><h3>分數走勢</h3><div id="chart-score" class="chart-box"><p class="chart-note">載入中…</p></div></div>
      <div class="d-section"><h3 id="price-heading">近半年股價</h3><div id="chart-price" class="chart-box"><p class="chart-note">載入中…</p></div></div>
      <div class="d-section"><h3>成交量</h3><div id="volume-box"><p class="chart-note">載入中…</p></div></div>
      <div class="d-section"><h3>資料來源</h3>
        <p class="chart-note">營收、毛利、淨利、現金與流通股數：SEC EDGAR 的公開財報資料（以最近一次申報為準，通常比實際晚一到三個月）。股價與成交額：Massive 的收盤資料。市值是股價乘以最近申報封面上的股數，所以可能與市場報價略有差距。點上方「SEC 申報」可以對照原文。</p>
      </div>
      <div class="d-section"><h3>其他數字</h3>
        <dl class="facts">
          <div><dt>近 1 個月</dt><dd class="${tone(d.ret_1m)}">${spct(d.ret_1m, 1)}</dd></div>
          <div><dt>近 3 個月</dt><dd class="${tone(d.ret_3m)}">${spct(d.ret_3m, 1)}</dd></div>
          <div><dt>近 6 個月</dt><dd class="${tone(d.ret_6m)}">${spct(d.ret_6m, 1)}</dd></div>
          <div><dt>距 52 週高點</dt><dd>${spct(d.dist_high, 1)}</dd></div>
          <div><dt>現金可撐（虧損中才有）</dt><dd>${isNum(d.runway_months) ? nf(d.runway_months, 0) + ' 個月' : '—'}</dd></div>
          <div><dt>產業</dt><dd>${esc(d.sector || '—')}</dd></div>
          <div><dt>基本面取得日期</dt><dd>${esc(d.fundamentals_fetched_at?.slice(0, 10) || '未記錄')}</dd></div>
          <div><dt>評分版本</dt><dd>${esc(d.scoring_version || '未記錄')}</dd></div>
        </dl>
      </div>`;
    Research.mountCard($('#research-card'), d, d.board?.startsWith('tw') ? 'tw' : 'us', state.sb);
    showDrawer();
    drawRadar(d);
    renderWatch(d);
    loadSmart(d);
    mountTv(d);
    loadStockCharts(d.ticker).catch((e) => {
      if (state.current !== d.ticker) return;
      for (const id of ['#chart-score', '#chart-price', '#volume-box']) $(id).innerHTML = `<p class="chart-note">圖表載入失敗：${esc(e?.message || e)}</p>`;
    });
  }

  function renderWatch(d) {
    const box = $('#watch-box');
    const on = state.watch.has(d.ticker);
    box.innerHTML = `<button type="button" class="btn-star" id="w-toggle" aria-pressed="${on}">${on ? '★ 已加入自選' : '☆ 加入自選'}</button>
      <textarea id="w-note" class="field glass" rows="3" maxlength="1000" placeholder="記下你為什麼關注它（只有你看得到）"${on ? '' : ' hidden'}>${esc(state.watch.get(d.ticker) || '')}</textarea>
      <p class="chart-note" id="w-msg"></p>`;
    const msg = (t) => { const m = $('#w-msg'); if (m) m.textContent = t; };
    const refresh = () => { if (state.stockReady) state.stockTable.redraw(true); if (state.twReady) state.twTable.redraw(true); };
    const save = async (note) => {
      const { error } = await state.sb.from('user_watch').upsert({ ticker: d.ticker, note, updated_at: new Date().toISOString() }, { onConflict: 'user_id,ticker' });
      if (error) { msg(/user_watch|schema cache|does not exist/i.test(error.message) ? '自選功能的資料表還不存在，請先執行最新的 schema.sql。' : /row-level|null value|JWT/i.test(error.message) ? '請先登入才能使用自選與筆記。' : '儲存失敗：' + error.message); return false; }
      return true;
    };
    $('#w-toggle').addEventListener('click', async () => {
      if (state.watch.has(d.ticker)) {
        const { error } = await state.sb.from('user_watch').delete().eq('ticker', d.ticker);
        if (error) { msg('移除失敗：' + error.message); return; }
        state.watch.delete(d.ticker);
      } else {
        if (!(await save(''))) return;
        state.watch.set(d.ticker, '');
      }
      renderWatch(d); refresh(); if (state.watchOnly) applyFilters();
    });
    const ta = $('#w-note');
    ta.addEventListener('blur', async () => {
      if (!state.watch.has(d.ticker) || ta.value === state.watch.get(d.ticker)) return;
      if (await save(ta.value)) { state.watch.set(d.ticker, ta.value); msg('已儲存'); }
    });
  }

  function drawRadar(d) {
    const cv = $('#radar');
    if (!cv || typeof Chart === 'undefined') return;
    const med = (k) => {
      const tw = String(d.board || '').startsWith('tw');
      const v = (tw ? state.tw : state.rows).filter((r) => r.board === (tw ? 'tw_main' : 'main') && isNum(r[k])).map((r) => r[k]).sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length / 2)] : 0;
    };
    const cool = (x) => (isNum(x) ? 100 - x : 0);
    state.charts.push(new Chart(cv, {
      type: 'radar',
      data: {
        labels: ['成長', '驗證', '進場', '冷門度'],
        datasets: [
          { label: d.ticker, data: [d.growth, d.validated, d.accessibility, cool(d.attention)], borderColor: '#4766ea', backgroundColor: 'rgba(71,102,234,.25)' },
          { label: '主榜中位數', data: [med('growth'), med('validated'), med('accessibility'), cool(med('attention'))], borderColor: '#9ca3af', backgroundColor: 'rgba(156,163,175,.12)', borderDash: [4, 4] },
        ],
      },
      options: { responsive: true, maintainAspectRatio: false, animation: false, scales: { r: { min: 0, max: 100, ticks: { display: false, stepSize: 25 }, grid: { color: css('--hair') }, angleLines: { color: css('--hair') }, pointLabels: { color: css('--muted'), font: { size: 12 } } } }, plugins: { legend: { position: 'bottom', labels: { color: css('--muted'), boxWidth: 12, boxHeight: 8 } } } },
    }));
  }

  async function loadSmart(d) {
    const box = $('#smart-box');
    const sm = d.smart;
    let trades = [], holders = [];
    try {
      const [t, h] = await Promise.all([
        state.sb.from('insider_trades').select('filed_at,owner,title,code,shares,price,value').eq('ticker', d.ticker).order('filed_at', { ascending: false }).limit(10),
        state.sb.from('holder_filings').select('filed_at,form_type,holder,pct').eq('ticker', d.ticker).order('filed_at', { ascending: false }).limit(5),
      ]);
      trades = t.data || []; holders = h.data || [];
    } catch (e) { /* tables not created yet */ }
    if (state.current !== d.ticker) return;
    if (!sm && !trades.length && !holders.length) {
      box.innerHTML = '<p class="chart-note">近期沒有偵測到內部人買進或新增 5% 持有人。資料來自 SEC 的 Form 4 與 13D/13G，只涵蓋已評分的公司。</p>';
      return;
    }
    const tags = (sm?.tags || []).filter((x) => SMART[x]);
    const head = tags.length
      ? `<ul class="flag-list">${tags.map((x) => `<li>${tag(SMART[x])}<span>${esc(SMART[x].help)}</span></li>`).join('')}</ul>`
      : '<p class="chart-note">沒有達到訊號門檻，以下是近期申報。</p>';
    const tr = trades.length
      ? `<table class="mini"><thead><tr><th>申報日</th><th>人員</th><th>買/賣</th><th>金額</th></tr></thead><tbody>${trades.map((x) =>
          `<tr><td>${esc(x.filed_at)}</td><td>${esc(x.owner || '')}${x.title ? `<br><span class="muted">${esc(x.title)}</span>` : ''}</td><td class="${x.code === 'P' ? 'up' : 'down'}">${x.code === 'P' ? '買進' : '賣出'}</td><td>${isNum(x.value) ? usd(x.value) : '—'}</td></tr>`).join('')}</tbody></table>`
      : '';
    const hd = holders.length
      ? `<table class="mini"><thead><tr><th>申報日</th><th>持有人</th><th>表單</th><th>持股</th></tr></thead><tbody>${holders.map((x) =>
          `<tr><td>${esc(x.filed_at)}</td><td>${esc(x.holder || '—')}</td><td>${esc(x.form_type)}</td><td>${isNum(x.pct) ? nf(x.pct, 1) + '%' : '—'}</td></tr>`).join('')}</tbody></table>`
      : '';
    box.innerHTML = head + tr + hd + '<p class="chart-note">內部人買賣是公開申報，不等於看好；多人同時買進比單人買進更有參考價值。</p>';
  }

  const US_CHARTS = { scores: 'scores', prices: 'price_series', lot: 1, unit: '股', note: '只會保存分數前 250 名的走勢。' };
  const TW_CHARTS = { scores: 'tw_scores', prices: 'tw_price_series', lot: 1000, unit: '張', note: '只保存主榜與分數前 400 名的走勢。' };
  const VOLUME_DAYS = 20;
  // Points are [day, close, volume in shares]. Rows saved before volume was added have no third value.
  // avg[i] is the mean of the 20 sessions BEFORE day i, so a spike does not dilute its own yardstick.
  function volumeStats(series, lot = 1) {
    const vol = (series || []).map((p) => (isNum(p[2]) ? p[2] / lot : null));
    const avg = vol.map((_, i) => {
      const w = i < VOLUME_DAYS ? [] : vol.slice(i - VOLUME_DAYS, i);
      return w.length && w.every(isNum) ? w.reduce((a, b) => a + b, 0) / VOLUME_DAYS : null;
    });
    const last = vol.length ? vol[vol.length - 1] : null;
    const base = avg.length ? avg[avg.length - 1] : null;
    return { vol, avg, last, base, ratio: isNum(last) && base > 0 ? last / base : null };
  }
  const bigNum = (v) => (!isNum(v) ? '—' : v >= 1e8 ? nf(v / 1e8, 2) + ' 億' : v >= 1e5 ? nf(v / 1e4, 1) + ' 萬' : nf(v));
  function drawVolume(series, src, scales) {
    const box = $('#volume-box');
    const v = volumeStats(series, src.lot);
    if (!v.vol.some(isNum)) {
      box.innerHTML = `<p class="chart-note">${series?.length ? '還沒有成交量，下一次每日更新後會出現。' : '沒有成交量走勢。'}${esc(src.note)}</p>`;
      return;
    }
    const qty = (x) => (isNum(x) ? `${bigNum(x)} ${src.unit}` : '—');
    box.innerHTML = `<dl class="facts">
        <div><dt>${esc(series[series.length - 1][0])} 成交量</dt><dd>${qty(v.last)}</dd></div>
        <div><dt>前 ${VOLUME_DAYS} 日平均</dt><dd>${qty(v.base)}</dd></div>
        <div><dt>是平均的幾倍</dt><dd>${isNum(v.ratio) ? nf(v.ratio, 2) + ' 倍' : '—'}</dd></div>
      </dl>
      <div class="chart-box volume"><canvas aria-label="成交量走勢圖" role="img"></canvas></div>
      <p class="chart-note">柱子是每日成交量，線是前 ${VOLUME_DAYS} 個交易日的平均（不含當天）。量大只代表交易變多，不分買賣方向，也不計入分數。</p>`;
    state.charts.push(new Chart($('canvas', box), {
      data: {
        labels: series.map((p) => p[0]),
        datasets: [
          { type: 'line', label: `前 ${VOLUME_DAYS} 日平均`, data: v.avg, borderColor: css('--access'), borderWidth: 2, pointRadius: 0, tension: 0.15 },
          { type: 'bar', label: '成交量', data: v.vol, backgroundColor: css('--muted') + '99', barPercentage: 1, categoryPercentage: 0.8 },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false }, scales,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}：${qty(c.parsed.y)}` } } },
      },
    }));
  }

  async function loadStockCharts(ticker, src = US_CHARTS) {
    const sb = state.sb;
    const [hist, px] = await Promise.all([
      sb.from(src.scores).select('as_of,score,growth,validated,accessibility,attention').eq('ticker', ticker).order('as_of', { ascending: false }).limit(600),
      sb.from(src.prices).select('series,updated_at').eq('ticker', ticker).maybeSingle(),
    ]);
    if (state.current !== ticker) return;  // the user already opened something else

    const muted = css('--muted'), hair = css('--hair');
    const baseScales = (extra = {}) => ({
      x: { grid: { display: false }, ticks: { color: muted, maxTicksLimit: 5, maxRotation: 0 } },
      y: { grid: { color: hair }, ticks: { color: muted }, ...extra },
    });

    const sbox = $('#chart-score');
    const h = [...(hist.data || [])].reverse();
    if (hist.error) sbox.innerHTML = `<p class="chart-note">${esc(hist.error.message)}</p>`;
    else if (h.length < 2) sbox.innerHTML = `<p class="chart-note">歷史資料還在累積，目前只有 ${h.length} 天。</p>`;
    else {
      sbox.innerHTML = '<canvas aria-label="分數走勢圖" role="img"></canvas>';
      const line = (label, key, color, w, dash) => ({ label, data: h.map((r) => r[key]), borderColor: color, borderWidth: w, borderDash: dash || [], pointRadius: 0, tension: 0.25 });
      state.charts.push(new Chart($('canvas', sbox), {
        type: 'line',
        data: {
          labels: h.map((r) => r.as_of),
          datasets: [
            line('分數', 'score', css('--ink'), 2.6),
            line('成長', 'growth', css('--growth'), 1.2),
            line('驗證', 'validated', css('--valid'), 1.2),
            line('進場', 'accessibility', css('--access'), 1.2),
            line('擁擠', 'attention', css('--crowd'), 1.2, [4, 3]),
          ],
        },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false,
          interaction: { mode: 'index', intersect: false },
          scales: baseScales({ min: 0, max: 100 }),
          plugins: { legend: { position: 'bottom', labels: { color: muted, boxWidth: 10, boxHeight: 10, usePointStyle: true } } },
        },
      }));
    }

    const sameWidth = (axis) => { axis.width = 64; };  // price and volume share one time axis, so line their plots up
    const pbox = $('#chart-price');
    const series = px.data?.series;
    if (series?.length) $('#price-heading').textContent = `近半年股價（截至 ${series[series.length - 1][0]}）`;
    if (px.error) pbox.innerHTML = `<p class="chart-note">${esc(px.error.message)}</p>`;
    else if (!series || series.length < 2) pbox.innerHTML = `<p class="chart-note">沒有價格走勢。${esc(src.note)}</p>`;
    else {
      pbox.innerHTML = '<canvas aria-label="股價走勢圖" role="img"></canvas>';
      state.charts.push(new Chart($('canvas', pbox), {
        type: 'line',
        data: { labels: series.map((p) => p[0]), datasets: [{ label: '收盤價', data: series.map((p) => p[1]), borderColor: css('--valid'), backgroundColor: css('--valid') + '22', borderWidth: 2, pointRadius: 0, fill: true, tension: 0.15 }] },
        options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false }, scales: baseScales({ afterFit: sameWidth }), plugins: { legend: { display: false } } },
      }));
    }
    if (px.error) $('#volume-box').innerHTML = `<p class="chart-note">${esc(px.error.message)}</p>`;
    else {
      const scales = baseScales({ beginAtZero: true, afterFit: sameWidth });
      Object.assign(scales.y.ticks, { maxTicksLimit: 4, callback: bigNum });
      drawVolume(series, src, scales);
    }
  }

  // Form C has no industry field, so the yardstick is the main board's median (listed small caps), not "same industry".
  function compareBox(d, g, margin) {
    const med = (arr) => { const v = arr.filter(isNum).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
    const main = state.rows.filter((r) => r.board === 'main');
    const mg = med(main.map((r) => r.rev_yoy));
    if (!main.length || (g === null && margin === null)) return '';
    return `<div class="compare"><b>和上市小型股比一比</b>
      <p>營收成長：這家 ${g === null ? '—' : spct(g)}，主榜中位數 ${mg === null ? '—' : spct(mg)}。${g !== null && mg !== null ? (g > mg ? '高於' : '低於') + '主榜中位數。' : ''}</p>
      <p class="chart-note">主榜是已評分的美國上市小型股。Form C 沒有產業欄位，所以這裡不是同產業比較，只當作成長速度的參考線。</p></div>`;
  }

  async function loadProgress(d) {
    const box = $('#progress-box');
    let u = [];
    try {
      const r = await state.sb.from('fundraise_updates').select('filed_at,form_type,raised').eq('cik', d.cik).order('filed_at', { ascending: false }).limit(3);
      u = r.data || [];
    } catch (e) { /* table not created yet */ }
    if (state.current !== d.accession || !box) return;
    const last = u.find((x) => isNum(Number(x.raised)) && x.raised !== null);
    if (!last) {
      box.innerHTML = '<p class="chart-note">還沒有看到這家公司的進度更新（Form C-U）。公司在募資過程中達到里程碑時才會申報，沒有申報不代表沒有進展。</p>';
      return;
    }
    const goal = isNum(d.max_amount) && d.max_amount > 0 ? d.max_amount : d.target_amount;
    const target = d.target_amount;
    const p = isNum(goal) && goal > 0 ? Math.min(100, (Number(last.raised) / goal) * 100) : null;
    box.innerHTML = `<p>已募得約 <b>${usd(Number(last.raised))}</b>（${esc(last.filed_at)} 的 ${esc(last.form_type)}）${isNum(target) && Number(last.raised) >= target ? '，已超過目標金額' : ''}。</p>
      ${p === null ? '' : `<div class="meter g0"><i style="width:${p.toFixed(0)}%"></i></div><p class="chart-note">約達上限金額的 ${p.toFixed(0)}%。進度只到最近一次申報當天，之後可能已有變化。</p>`}`;
  }

  function openRaise(d) {
    destroyCharts();
    state.current = d.accession;
    const g = growthOf(d);
    const margin = isNum(d.revenue) && d.revenue > 0 && isNum(d.net_income) ? d.net_income / d.revenue : null;
    const months = isNum(d.cash) && isNum(d.net_income) && d.net_income < 0 ? d.cash / (-d.net_income / 12) : null;
    const web = safeUrl(d.website);
    const filing = safeUrl(d.filing_url);
    const open = d.deadline && d.deadline >= todayStr();
    const left = d.deadline ? Math.round((new Date(d.deadline) - new Date(todayStr())) / 86400000) : null;

    $('#drawer-body').innerHTML = `
      <div class="d-head">
        <h2 id="drawer-title">${esc(d.issuer || '')}</h2>
        <p class="muted">${esc(d.portal ? '募資平台：' + d.portal : '募資平台未載明')}</p>
        <div class="d-links">
          ${filing ? `<a href="${esc(filing)}" target="_blank" rel="noopener noreferrer">SEC 申報原文</a>` : ''}
          ${web ? `<a href="${esc(web)}" target="_blank" rel="noopener noreferrer">公司網站</a>` : ''}
        </div>
      </div>
      <div class="d-score">
        <span class="chip">${open ? '募資中' : d.deadline ? '已截止' : '未載明截止日'}</span>
        <span class="meta">${esc(d.form_type || 'C')} 申報於 ${esc(d.filed_at || '—')}${d.deadline ? '，截止 ' + esc(d.deadline) : ''}${left === null ? '' : open ? `，還剩 ${left} 天` : ''}</span>
      </div>
      <div class="d-section"><h3>募資進度</h3><div id="progress-box"><p class="chart-note">載入中…</p></div></div>
      <div class="d-section"><h3>這一輪</h3>
        <dl class="facts">
          <div><dt>目標金額</dt><dd>${usd(d.target_amount)}</dd></div>
          <div><dt>上限金額</dt><dd>${usd(d.max_amount)}</dd></div>
          <div><dt>證券類型</dt><dd>${esc(d.security_type || '—')}</dd></div>
          <div><dt>每單位價格</dt><dd>${isNum(d.price) ? '$' + nf(d.price, 2) : '—'}</dd></div>
        </dl>
      </div>
      <div class="d-section"><h3>公司自己申報的財務（最近一個完整會計年度）</h3>
        <dl class="facts">
          <div><dt>營收</dt><dd>${usd(d.revenue)}${g === null ? '' : ` <span class="${tone(g)}">${spct(g)}</span>`}</dd></div>
          <div><dt>淨利</dt><dd class="${tone(d.net_income)}">${usd(d.net_income)}${margin === null ? '' : `（${pct(margin)}）`}</dd></div>
          <div><dt>現金</dt><dd>${usd(d.cash)}</dd></div>
          <div><dt>總資產</dt><dd>${usd(d.total_assets)}</dd></div>
          <div><dt>長期負債</dt><dd>${usd(d.debt)}</dd></div>
          <div><dt>員工數</dt><dd>${nf(d.employees)}</dd></div>
          <div><dt>以去年虧損粗估現金可撐</dt><dd>${months === null ? '—' : nf(months, 0) + ' 個月'}</dd></div>
        </dl>
        ${compareBox(d, g, margin)}
        <p class="chart-note">這些數字由公司自行申報。財報的查核程度依募資金額而定：小額募資可由公司主管自行認證，金額較大才需要會計師核閱或查核。投資前請讀完整申報與募資平台頁面。</p>
      </div>`;
    showDrawer();
    loadProgress(d);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
