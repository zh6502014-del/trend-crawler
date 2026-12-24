// LINE chat bot for ONE person (the owner). Replies are free (reply messages are not counted in the LINE quota).
// Secrets (Supabase > Edge Functions > Secrets): LINE_CHANNEL_SECRET, LINE_CHANNEL_TOKEN, LINE_USER_ID, DASHBOARD_URL (optional).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. Deploy with JWT verification OFF (LINE has no JWT);
// the request is authenticated by the LINE signature instead.
import { resolveInput, nextSession, cleanName, sessionWithPreferences } from './assistant.ts';
import { research } from './research.ts';
import { reply, durableReply, systemStatus } from './delivery.ts';
import { explain } from './ai.ts';
import menuConfig from './menu.json' with { type: 'json' };
import { syncRichMenus } from './richmenu.ts';
export { MENU, MENU_TW, MENU_W, MENU_H, MENU_TAB_H, menuAreas } from './richmenu.ts';
const env = (k) => (typeof Deno !== "undefined" ? Deno.env.get(k) : process.env[k]) || "";

const TAGS = { insider_cluster: "內部人群買", insider_buy: "內部人買進", activist_13d: "13D 積極持有", new_5pct: "新增 5% 持有人" };
const FLAGS = { short_runway: "現金撐不久", deep_loss: "虧損嚴重", high_debt: "高負債", dilution: "稀釋", thin_volume: "成交量薄",
  micro_cap: "微型股", crowded: "擁擠", data_thin: "資料不足", high_pledge: "董監設質高", insider_selling: "內部人申報轉讓",
  stale_fundamentals: "基本面待更新", revenue_history_short: "營收歷史待補", stale_revenue: "營收月份過期" };
// Positive labels: shown as signals, never under 風險.
const SIGNALS = { inst_buy: "法人買超", trust_buy: "投信連買", rev_high: "營收創高", multi_signal: "多訊號共振" };
const splitFlags = (flags) => ({ signals: (flags || []).filter((f) => SIGNALS[f]).map((f) => SIGNALS[f]), risks: (flags || []).filter((f) => !SIGNALS[f]).map((f) => FLAGS[f] || f) });
const COLORS = { growth: "#2fbf8f", validated: "#6f86f2", accessibility: "#f2b44a", attention: "#ee6a7b" };

// ── formatting helpers ──────────────────────────────────────────────────────
export const usd = (n) => {
  if (n == null || isNaN(n)) return "—";
  const a = Math.abs(n);
  return (n < 0 ? "-" : "") + "$" + (a >= 1e9 ? (a / 1e9).toFixed(2) + "B" : a >= 1e6 ? (a / 1e6).toFixed(1) + "M" : a >= 1e3 ? (a / 1e3).toFixed(0) + "K" : a.toFixed(0));
};
export const spct = (n, d = 1) => (n == null || isNaN(n) ? "—" : (n > 0 ? "+" : "") + (n * 100).toFixed(d) + "%");
export const pct = (n, sign = true) => (n == null || isNaN(n) ? "—" : (sign && n > 0 ? "+" : "") + (n * 100).toFixed(0) + "%");
const num = (n, d = 1) => (n == null || isNaN(n) ? "—" : Number(n).toFixed(d));
// Taiwan dollars: 1.2 兆 / 350 億 / 980 萬
export const twd = (n) => {
  if (n == null || isNaN(n)) return "—";
  const a = Math.abs(n), sg = n < 0 ? "-" : "";
  return sg + (a >= 1e12 ? (a / 1e12).toFixed(2) + " 兆" : a >= 1e8 ? (a / 1e8).toFixed(a >= 1e10 ? 0 : 1) + " 億" : a >= 1e4 ? (a / 1e4).toFixed(0) + " 萬" : a.toFixed(0));
};

// ── markets: US tickers are letters, Taiwan codes are 4–6 digits (+ optional letter) ──
export const isTw = (t) => /^\d{4,6}[A-Z]?$/.test(String(t || "").toUpperCase());
const MK = {
  us: { view: "latest_board", scores: "scores", ent: "entities", main: "main", label: "美股", report: "report_card", bench: "SPY" },
  tw: { view: "tw_latest_board", scores: "tw_scores", ent: "tw_entities", main: "tw_main", label: "台股", report: "tw_report_card", bench: "大盤" },
};
export const mk = (tw) => (tw ? MK.tw : MK.us);
const EXCH = { TWSE: "上市", TPEx: "上櫃", TPEX: "上櫃" };

// ── data freshness: how many US trading days behind is the data? (weekdays only; holidays are not modelled) ──
export function dataAge(asOf, now = new Date(), tw = false) {
  const m = String(asOf || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return { label: "資料日期未知", stale: true, lag: null };
  const d0 = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const ref = new Date(now.getTime() - (tw ? 8 : 5) * 3600000); // US: roughly Eastern time; TW: Taipei (+8h) minus a 16:00 cut-over
  const d1 = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  let lag = 0;
  for (let t = d0 + 86400000; t <= d1; t += 86400000) { const w = new Date(t).getUTCDay(); if (w !== 0 && w !== 6) lag++; }
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  return lag >= 2
    ? { label: `資料截至 ${day}（已落後 ${lag} 個交易日，可能休市或爬蟲沒跑）`, stale: true, lag }
    : { label: `資料截至 ${day}`, stale: false, lag };
}

// ── quick replies (buttons under the last message) ──
// 市場情緒指標的提醒（數值來自 macro_series，沒有股票代號）
const MACRO = { "^VIX": { id: "vix", name: "VIX", alias: "VIX", opts: [">25", ">30"], tw: false },
  "^TWVIX": { id: "tw_vix", name: "台灣 VIX", alias: "台灣VIX", opts: [">20", ">25"], tw: true },
  "^FNG": { id: "crypto_fng", name: "加密貨幣恐慌貪婪", alias: "FNG", opts: ["<25", ">75"], tw: false } };
const MACRO_ALIAS = "台灣\\s*VIX|台指\\s*VIX|TWVIX|加密貨幣恐慌貪婪|加密恐慌貪婪|恐慌貪婪|FNG|VIX";
export const macroTicker = (s) => {
  const x = String(s).replace(/\s+/g, "").toUpperCase();
  if (/^(台灣|台指)VIX$|^TWVIX$/.test(x)) return "^TWVIX";
  return /VIX$/.test(x) ? "^VIX" : "^FNG";
};
const isMacroTicker = (t) => Object.prototype.hasOwnProperty.call(MACRO, t);
const qr = (label, text) => ({ type: "action", action: { type: "message", label: String(label).slice(0, 20), text } });
export const withQuick = (msgs, items) => {
  if (!msgs.length || !items.length) return msgs;
  const out = msgs.slice();
  out[out.length - 1] = { ...out[out.length - 1], quickReply: { items: items.slice(0, 13) } };
  return out;
};
const MAIN_QUICK = [qr("今日", "今日"), qr("榜單", "榜單"), qr("自選", "自選"), qr("週報", "週報"), qr("大戶", "大戶"), qr("台股", "台股"), qr("更多功能", "更多功能")];
const TW_QUICK = [qr("台股今日", "台股今日"), qr("台股榜單", "台股"), qr("自選", "自選"), qr("台股週報", "台股週報"), qr("台股法人", "台股法人"), qr("台股成績單", "台股成績單"), qr("美股榜單", "榜單")];
// rich menu cells, left→right, top→bottom. The image (docs/richmenu.png) is drawn by scripts/make_richmenu.py in the same order.
const TICK = "(?:[A-Za-z][A-Za-z.\\-]{0,5}|\\d{4,6}[A-Za-z]?)";
// words that start a command, for "did you mean" suggestions
const COMMAND_WORDS = ["今日", "榜單", "自選", "週報", "大戶", "台股", "台股今日", "台股週報", "募資", "成績單", "提醒清單", "額度", "重要日期", "通知設定", "產業", "比較", "說明", "更多功能", "市場溫度"];

// ── name / alias lookup (stock names in the DB are mostly English; common Chinese names go here) ──
export const ALIASES = {
  "輝達": "NVDA", "英偉達": "NVDA", "特斯拉": "TSLA", "蘋果": "AAPL", "微軟": "MSFT", "谷歌": "GOOGL", "亞馬遜": "AMZN",
  "超微": "AMD", "英特爾": "INTC", "網飛": "NFLX", "帕蘭泰爾": "PLTR", "台積電adr": "TSM", "美光": "MU", "高通": "QCOM",
};
export const cleanQuery = (q) => String(q || "").normalize("NFKC").replace(/[*%,()\\]/g, "").trim().slice(0, 30);

// ── command parsing ─────────────────────────────────────────────────────────
export function parseCommand(raw) {
  let t = String(raw || "").normalize("NFKC").trim().replace(/^\$(?=[A-Za-z])/, "");
  if (!t) return { cmd: "help" };
  const low = t.toLowerCase();
  if (/^(說明|help|\?|指令|選單)$/.test(low)) return { cmd: "help" };
  if (/^(個股解讀|解讀)$/.test(t)) return { cmd: 'explainhelp' };
  if (/^(筆記|我的筆記|筆記列表)$/.test(t)) return { cmd: 'notes', q: '' };
  if (/^(設定選單|setup menu)$/.test(low)) return { cmd: "menu" };
  if (/^(更多功能|功能|工具|more)$/.test(low)) return { cmd: "more" };
  if (/^(市場溫度|市場情緒|恐慌指數|溫度)$/.test(t)) return { cmd: "temp" };
  // Taiwan: 台股 / 台股 2 / 台股今日 / 台股週報 / 台股成績單 / 台股產業 半導體 / 台股 2330
  const twm = t.match(/^(?:台股|tw)(?![a-z])\s*(.*)$/i);
  if (twm) {
    const rest = twm[1].trim();
    const pgm = rest.match(/^(?:榜單|主榜|前十)?\s*(?:第)?\s*(\d{1,2})?\s*(?:頁)?$/);
    if (pgm) return { cmd: "top", tw: true, page: Math.min(15, Math.max(1, Number(pgm[1] || 1))) };
    if (/^(今日|今天)$/.test(rest)) return { cmd: "today", tw: true };
    if (/^(週報|周報|本週)$/.test(rest)) return { cmd: "week", tw: true };
    if (/^(成績單|成績)$/.test(rest)) return { cmd: "report", tw: true };
    if (/^(法人|大戶|三大法人)$/.test(rest)) return { cmd: "smart", tw: true };
    const ind = rest.match(/^產業\s*(.*)$/);
    if (ind) return { cmd: "industry", tw: true, q: ind[1].trim() };
    const inner = parseCommand(rest);
    if (inner.cmd !== "unknown" && inner.cmd !== "help") return inner;
    return { cmd: "unknown", text: t };
  }
  const dm = t.match(/^(儀表板|dashboard|網頁)\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))?$/i);
  if (dm) return { cmd: "dash", ...(dm[2] ? { ticker: dm[2].toUpperCase() } : {}) };
  const pg = low.match(/^(榜單|前十|top|top10|主榜)\s*(?:第)?\s*(\d{1,2})?\s*(?:頁)?$/);
  if (pg) return { cmd: "top", page: Math.min(15, Math.max(1, Number(pg[2] || 1))) };
  if (/^(下一頁|next|更多)$/.test(low)) return { cmd: "top", page: 2 };
  if (/^(自選|我的自選|watch|watchlist)$/.test(low)) return { cmd: "watch" };
  if (/^(大戶|內部人|smart)$/.test(low)) return { cmd: "smart" };
  let sm = t.match(/^(大戶|內部人|smart)\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))$/i);
  if (sm) return { cmd: "smart", ticker: sm[2].toUpperCase() };
  if (/^(募資|regcf|reg cf)$/.test(low)) return { cmd: "raise" };
  if (/^(成績單|成績|report)$/.test(low)) return { cmd: "report" };
  if (/^(提醒清單|提醒列表|我的提醒|alerts)$/.test(low)) return { cmd: "alerts" };
  if (/^(額度|用量|quota)$/.test(low)) return { cmd: "quota" };
  if (/^(重要日期|日期|日程|行事曆|calendar)$/.test(low)) return { cmd: "dates" };
  if (/^(通知設定|推播設定|通知|推播)$/.test(low)) return { cmd: "notify" };
  const nm = t.match(/^(開啟|打開|關閉)\s*(台股|美股)\s*(?:每日)?(?:通知|推播|摘要)$/);
  if (nm) return { cmd: "setnotify", tw: nm[2] === "台股", on: nm[1] !== "關閉" };
  if (/^(今日|今天|today)$/.test(low)) return { cmd: "today" };
  if (/^(週報|周報|本週|week|weekly)$/.test(low)) return { cmd: "week" };
  // 市場情緒提醒：VIX、台灣 VIX、加密貨幣恐慌貪婪（ticker 以 ^ 開頭，metric 固定 level）
  let m = t.match(new RegExp(`^(刪提醒|刪除提醒|取消提醒)\\s*(${MACRO_ALIAS})$`, "i"));
  if (m) return { cmd: "delalert", ticker: macroTicker(m[2]) };
  m = t.match(new RegExp(`^(提醒|alert)\\s*(${MACRO_ALIAS})\\s*(?:讀數|level)?\\s*(>=|<=|>|<)\\s*(\\d+(?:\\.\\d+)?)$`, "i"));
  if (m) return { cmd: "alert", ticker: macroTicker(m[2]), metric: "level", op: m[3], value: Number(m[4]) };
  m = t.match(new RegExp(`^(提醒|alert)\\s*(${MACRO_ALIAS})$`, "i"));
  if (m) return { cmd: "alertmenu", ticker: macroTicker(m[2]) };
  m = t.match(/^(刪提醒|刪除提醒|取消提醒)\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))$/);
  if (m) return { cmd: "delalert", ticker: m[2].toUpperCase() };
  m = t.match(/^(提醒|alert)\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))\s*(分數|排名|score|rank)\s*(>=|<=|>|<)\s*(\d+(?:\.\d+)?)$/i);
  if (m) return { cmd: "alert", ticker: m[2].toUpperCase(), metric: /分數|score/i.test(m[3]) ? "score" : "rank", op: m[4], value: Number(m[5]) };
  m = t.match(/^(提醒|alert)\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))$/i);
  if (m) return { cmd: "alertmenu", ticker: m[2].toUpperCase() };
  // one or several tickers: 加 NRXS ACOG、TSLA
  m = t.match(new RegExp(`^(加|新增|add|刪|刪除|移除|del|remove)\\s*(${TICK}(?:\\s*[,，、\\s]\\s*${TICK}){0,9})$`, "i"));
  if (m) {
    const tickers = [...new Set(m[2].split(/[\s,，、]+/).filter(Boolean).map((x) => x.toUpperCase()))];
    return { cmd: /^(加|新增|add)$/i.test(m[1]) ? "add" : "del", ticker: tickers[0], tickers };
  }
  m = t.match(/^(筆記|note)\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))\s*([\s\S]*)$/i);
  if (m) return { cmd: "note", ticker: m[2].toUpperCase(), text: m[3].trim() };
  m = t.match(/^(產業|industry)\s*(.*)$/i);
  if (m) return { cmd: "industry", q: m[2].trim() };
  m = t.match(/^(?:比較|比|compare)\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))\s*(?:和|跟|與|vs\.?|,|，|\s)\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))$/i)
    || t.match(/^((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))\s*(?:vs\.?|比|對)\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))$/i);
  if (m) return { cmd: "compare", a: m[1].toUpperCase(), b: m[2].toUpperCase() };
  m = t.match(/^(?:把|將)?\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))\s*(?:加入?|新增)(?:到)?(?:我的)?自選(?:清單)?$/);
  if (m) return { cmd: "add", ticker: m[1].toUpperCase() };
  m = t.match(/^(?:把|將)?\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))\s*(?:移出|移除|刪除|刪掉|拿掉)(?:自選)?(?:清單)?$/);
  if (m) return { cmd: "del", ticker: m[1].toUpperCase() };
  m = t.match(/^(?:查|看|看看|stock)?\s*((?:[A-Za-z][A-Za-z.\-]{0,5}|\d{4,6}[A-Za-z]?))\s*(?:怎麼樣|如何|好嗎|呢|嗎|分數|卡片|[?？])?$/i);
  if (m) return { cmd: "stock", ticker: m[1].toUpperCase(), raw: m[1] };
  return { cmd: "unknown", text: t };
}

// ── flex builders ───────────────────────────────────────────────────────────
const txt = (text, o = {}) => ({ type: "text", text: String(text), wrap: true, size: "sm", ...o });
const bar = (label, value, color) => ({
  type: "box", layout: "horizontal", spacing: "md", margin: "sm", alignItems: "center", contents: [
    txt(label, { size: "xs", flex: 2, color: "#8a93a6" }),
    { type: "box", layout: "vertical", flex: 6, height: "6px", backgroundColor: "#2a3142", cornerRadius: "3px", contents: [
      { type: "box", layout: "vertical", width: Math.max(2, Math.min(100, Math.round(value || 0))) + "%", height: "6px", backgroundColor: color, cornerRadius: "3px", contents: [{ type: "filler" }] },
    ] },
    txt(num(value, 0), { size: "xs", flex: 1, align: "end", weight: "bold", color: "#eef1f8" }),
  ],
});
const bubble = (body, footer) => ({
  type: "bubble", size: "mega",
  styles: { body: { backgroundColor: "#141a28" }, footer: { backgroundColor: "#141a28" } },
  body: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents: body },
  ...(footer ? { footer: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "12px", contents: footer } } : {}),
});
const flex = (altText, contents) => ({ type: "flex", altText: String(altText).slice(0, 380), contents });
const link = (url, label) => ({ type: "button", style: "primary", height: "sm", color: "#4f6cf0", action: { type: "uri", label, uri: url } });
const dashboardButton = (ticker = '', label = '開啟網頁') => ({ type: 'button', style: 'primary', height: 'sm', color: '#4f6cf0',
  action: { type: 'message', label, text: '儀表板' + (ticker ? ' ' + ticker : '') } });
const tapRow = (left, mid, right, tapText) => ({
  type: "box", layout: "horizontal", paddingAll: "6px", spacing: "sm", action: { type: "message", label: String(tapText).slice(0, 20), text: tapText },
  contents: [txt(left, { flex: 1, color: "#8a93a6", size: "xs" }), txt(mid, { flex: 4, weight: "bold", color: "#eef1f8" }), txt(right, { flex: 2, align: "end", color: "#eef1f8" })],
});

const dataLine = (asOf, tw = false) => { const a = dataAge(asOf, new Date(), tw); return txt(a.label, { size: "xs", color: a.stale ? "#ee6a7b" : "#8a93a6", margin: "md" }); };

// ── readable card helpers: titled sections, aligned columns, green/red numbers ──
const UP = "#2fbf8f", DOWN = "#ee6a7b", MUTE = "#8a93a6", FG = "#eef1f8", WARN = "#f2b44a", RULE = "#2a3142";
const signColor = (v) => (v == null || !isFinite(v) || Number(v) === 0 ? FG : Number(v) > 0 ? UP : DOWN);
const rule = () => ({ type: "separator", margin: "md", color: RULE });
const cells = (arr, o = {}) => ({ type: "box", layout: "horizontal", spacing: "sm", margin: "sm", contents: arr, ...o });
const colCell = (t, o = {}) => txt(t, { size: "xs", flex: 2, align: "end", color: FG, ...o });
const noteTxt = (t, o = {}) => txt(t, { size: "xxs", color: MUTE, margin: "md", ...o });
const titleBlock = (title, subtitle) => [txt(title, { size: "lg", weight: "bold", color: FG }), ...(subtitle ? [txt(subtitle, { size: "xs", color: MUTE })] : [])];
const sectionHead = (t, color = FG) => txt(t, { size: "sm", weight: "bold", color, margin: "lg" });
const tapBox = (contents, text) => ({ type: "box", layout: "horizontal", spacing: "sm", margin: "sm", action: { type: "message", label: String(text).slice(0, 20), text }, contents });
const footBtn = (label, text) => ({ type: "button", style: "secondary", height: "sm", margin: "sm", action: { type: "message", label: String(label).slice(0, 20), text } });

// Two facts per line keeps a stock card within about one phone screen.
const fact = (label, value, o = {}) => ({ type: "box", layout: "vertical", flex: 1, contents: [txt(label, { size: "xxs", color: MUTE }), txt(value, { size: "sm", weight: "bold", color: FG, ...o })] });
const facts = (list) => {
  const out = [];
  for (let i = 0; i < list.length; i += 2) out.push(cells([fact(...list[i]), list[i + 1] ? fact(...list[i + 1]) : { type: "filler" }], { margin: "md" }));
  return out;
};
// Coloured labels, three per line.
const chipRows = (labels, color) => {
  const out = [];
  for (let i = 0; i < labels.length; i += 3) out.push(cells(labels.slice(i, i + 3).map((l) => ({ type: "box", layout: "vertical", flex: 0, paddingStart: "8px", paddingEnd: "8px", paddingTop: "3px", paddingBottom: "3px",
    cornerRadius: "6px", backgroundColor: "#222b40", contents: [txt(l, { size: "xs", color, wrap: false })] })), i ? {} : { margin: "md" }));
  return out;
};
const flagBlock = (title, labels, color) => (labels.length ? [txt(title, { size: "xxs", color: MUTE, margin: "lg" }), ...chipRows(labels, color)] : []);
const deltaText = (d) => (d == null || !isFinite(d) || Math.abs(d) < 0.05 ? "" : (d > 0 ? "▲ " : "▼ ") + Math.abs(d).toFixed(1));
const delta7 = (r) => (r.score_7d != null && r.score != null ? r.score - r.score_7d : null);
const scoreHead = (s, title, sub, main) => { const d = deltaText(delta7(s)); return { type: "box", layout: "horizontal", spacing: "md", contents: [
  { type: "box", layout: "vertical", flex: 5, contents: [txt(title, { size: "xl", weight: "bold", color: FG }), ...(sub ? [txt(sub, { size: "xs", color: MUTE })] : [])] },
  { type: "box", layout: "vertical", flex: 3, contents: [txt(num(s.score), { size: "xxl", weight: "bold", align: "end", color: FG }),
    txt((main ? "主榜 #" : "觀察 #") + s.rank, { size: "xs", align: "end", color: MUTE }),
    ...(d ? [txt("7 日 " + d, { size: "xs", align: "end", color: signColor(delta7(s)) })] : [])] },
] }; };
const pillars = (s) => [bar("成長", s.growth, COLORS.growth), bar("驗證", s.validated, COLORS.validated), bar("進場", s.accessibility, COLORS.accessibility), bar("擁擠", s.attention, COLORS.attention),
  txt("擁擠越高，總分扣越多", { size: "xxs", color: MUTE })];
const trend = (s, extra) => [
  ...(extra.spark ? [extra.spark, txt(`近 ${extra.n} 日分數 ${num(extra.first, 0)} → ${num(s.score, 0)}`, { size: "xxs", color: MUTE })] : []),
  ...(extra.drivers ? [txt(extra.drivers, { size: "xs", color: MUTE })] : [])];

export function deepLink(base, ticker) { return base ? base.replace(/\/?$/, "/") + "#t=" + encodeURIComponent(ticker) : ""; }

export function stockCard(s, smart, dash, extra = {}) {
  const tags = (smart && smart.tags || []).map((t) => TAGS[t] || t);
  const { signals, risks } = splitFlags(s.flags);
  const body = [
    scoreHead(s, s.ticker, [s.name, s.sector].filter(Boolean).join(" · "), s.board === "main"),
    ...trend(s, extra), rule(), ...pillars(s), rule(),
    ...facts([["營收年增", pct(s.rev_yoy), { color: signColor(s.rev_yoy) }], ["6 個月強度", pct(s.rs_6m), { color: signColor(s.rs_6m) }],
      ["市值", usd(s.mkt_cap)], ["日成交額", usd(s.dollar_vol)],
      ...(extra.sectorRank ? [["產業內排名", `第 ${extra.sectorRank[0]} / ${extra.sectorRank[1]}`]] : [])]),
    ...flagBlock("大戶與訊號", [...tags, ...signals], UP), ...flagBlock("風險與資料", risks, DOWN),
    dataLine(s.as_of),
  ];
  const url = extra.url || deepLink(dash, s.ticker);
  return flex(`${s.ticker} 分數 ${num(s.score)}`, bubble(body, extra.freshLogin ? [dashboardButton(s.ticker)] : url ? [link(url, "在儀表板開啟")] : null));
}

export const daysLeft = (d, now = Date.now()) => {
  const n = Math.ceil((Date.parse(d) - now) / 86400000);
  return isNaN(n) ? "" : n < 0 ? "（已截止）" : n === 0 ? "（今天）" : `（剩 ${n} 天）`;
};

// Why did the score move? score = 100 × geomean(成長, 驗證, 進場) × (1 − 0.6 × 擁擠), so the move splits exactly into
// log-terms: Δscore = L × (Δln成長 + Δln驗證 + Δln進場)/3 + L × Δln(1 − 0.6 × 擁擠), L = logarithmic mean of old and new.
// pts: oldest → newest rows with score and the four pillars (0–100). Compares the newest row with the latest row at least
// `days` calendar days older. Returns null when it cannot be done honestly (missing data, zero pillar, formula mismatch).
export const CROWD_WEIGHT = 0.6;   // crawler/config.py CROWD_WEIGHT
const PILLAR_FLOOR = 2;            // crawler/config.py FLOOR (0.02) on the 0–100 scale; the score clips each pillar to it
// Report card: top-20 lists and score buckets, with sample sizes and honest caveats.
const BUCKET_ORDER = ["80+", "70-79", "60-69", "<60"];
// Assumed round trip when a whole list is bought and later sold; keep in step with ROUND_TRIP in docs/app.js.
export const ROUND_TRIP = { tw: 0.00585, us: 0.002 };
const pctFine = (v) => (v == null || !isFinite(v) ? "—" : (v > 0 ? "+" : "") + (v * 100).toFixed(1) + "%");
// lists that do not overlap in time: each starts on or after the previous one's exit day
export function independentRuns(rows) {
  let end = "", n = 0;
  const spans = (rows || []).filter((r) => r.exit_day).map((r) => [String(r.as_of).slice(0, 10), String(r.exit_day).slice(0, 10)]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const [from, to] of spans) if (from >= end) { n += 1; end = to; }
  return n;
}
const checkLine = (H) => [`扣成本後超額 ${pctFine(H.top.net)}`, H.top.rand != null ? `贏過 ${Math.round(H.top.rand * 100)}% 亂選組合` : null, H.runs ? `不重疊榜單 ${H.runs} 份` : null].filter(Boolean).join("・");
const costNote = (tw) => `扣成本：假設每份榜單買進、到期全賣，來回 ${tw ? "0.585%（手續費無折扣＋證交稅）" : "0.2%（粗估價差）"}。亂選組合：同一天從主榜隨機抽相同檔數，50% 等於沒有選股能力。`;
export function reportModel(rows, buckets, cost = 0) {
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const finite = (v) => v != null && isFinite(v);
  const horizons = [], cautions = [];
  for (const h of [20, 5]) {
    const rs = (rows || []).filter((r) => Number(r.horizon) === h);
    const bs = (buckets || []).filter((r) => Number(r.horizon) === h);
    if (!rs.length && !bs.length) continue;
    const dates = new Set([...rs.map((r) => String(r.as_of).slice(0, 10)), ...bs.map((r) => String(r.as_of).slice(0, 10))]).size;
    const benchAvg = mean(rs.map((r) => Number(r.spy_ret)).filter(finite));
    const H = { h, dates, short: dates < 20, benchAvg, top: null, buckets: [], runs: independentRuns(rs) };
    if (rs.length) {
      H.top = { avg: mean(rs.map((r) => Number(r.avg_ret)).filter(finite)), exc: mean(rs.map((r) => Number(r.excess)).filter(finite)), hit: mean(rs.map((r) => Number(r.hit_rate)).filter(finite)),
        rand: mean(rs.filter((r) => r.rand_pct != null).map((r) => Number(r.rand_pct)).filter(finite)) };
      H.top.net = H.top.exc == null ? null : H.top.exc - cost;
    }
    const byBucket = new Map();
    for (const r of bs) {
      const n = Number(r.n) || 0;
      if (!n) continue;
      const b = byBucket.get(r.bucket) || { n: 0, ret: 0, bench: 0, hit: 0, days: 0 };
      b.n += n; b.ret += n * Number(r.avg_ret); b.bench += n * Number(r.bench_ret); b.hit += n * Number(r.hit_rate); b.days += 1;
      byBucket.set(r.bucket, b);
    }
    for (const name of BUCKET_ORDER) {
      const b = byBucket.get(name);
      if (!b) continue;
      const avg = b.ret / b.n, ben = b.bench / b.n;
      H.buckets.push({ name, avg, exc: avg - ben, hit: b.hit / b.n, days: b.days, n: b.n, few: b.n < 30 });
    }
    horizons.push(H);
    if (finite(benchAvg) && Math.abs(benchAvg) >= (h === 20 ? 0.03 : 0.015)) cautions.push({ h, benchAvg, bullish: benchAvg > 0 });
  }
  return { horizons, cautions };
}
const REPORT_NOTE = "相鄰日的榜單高度重疊，同一檔會重複計入，獨立樣本比「筆數」少很多；高分組沒有明顯勝過低分組時，不代表分數沒用，也不代表有用，只是還看不出來。";
const cautionText = (c, bench) => `${c.h} 日後：${bench}同期平均 ${pct(c.benchAvg)}，這段期間行情${c.bullish ? "偏多" : "偏空"}，各組都容易被大盤帶著走，看「超額」比看「平均」準。`;

export function reportSummary(rows, buckets, bench, pre = "") {
  const tw = pre === "台股", m = reportModel(rows, buckets, ROUND_TRIP[tw ? "tw" : "us"]);
  if (!m.horizons.length) return `${pre}成績單還沒有資料，要累積 5 個交易日以上。`;
  const lines = [];
  for (const H of m.horizons) {
    lines.push(`【${H.h} 日後】樣本 ${H.dates} 個榜單日${H.short ? "（樣本短）" : ""}`);
    if (H.top) lines.push(`前 20 名　平均 ${pct(H.top.avg)}　${bench} ${pct(H.benchAvg)}　超額 ${pct(H.top.exc)}　勝率 ${pct(H.top.hit, false)}`, checkLine(H));
    for (const b of H.buckets) lines.push(`分數 ${b.name}　平均 ${pct(b.avg)}　超額 ${pct(b.exc)}　勝率 ${pct(b.hit, false)}　${b.days} 日 ${b.n} 筆${b.few ? "（太少）" : ""}`);
    lines.push("");
  }
  const note = [costNote(tw), REPORT_NOTE, ...m.cautions.map((c) => cautionText(c, bench))];
  return `${pre}成績單：分數級距（主榜，每日收盤價）\n` + lines.join("\n").trimEnd() + "\n\n提醒：" + note.join("\n");
}

export function reportCard(rows, buckets, bench, pre = "") {
  const tw = pre === "台股", m = reportModel(rows, buckets, ROUND_TRIP[tw ? "tw" : "us"]);
  if (!m.horizons.length) return { type: "text", text: `${pre}成績單還沒有資料，要累積 5 個交易日以上。` };
  const body = titleBlock(`${pre}成績單`, `主榜分數級距，每日收盤價，基準 ${bench}`);
  for (const H of m.horizons) {
    body.push(rule(), cells([txt(`${H.h} 日後`, { size: "md", weight: "bold", color: FG, flex: 2 }),
      txt(`${H.dates} 個榜單日${H.short ? "・樣本短" : ""}`, { size: "xs", align: "end", flex: 4, color: H.short ? WARN : MUTE })], { margin: "none" }));
    body.push(cells([txt("組別", { size: "xxs", flex: 3, color: MUTE }), ...["平均", "超額", "勝率", "筆數"].map((t) => colCell(t, { size: "xxs", color: MUTE }))]));
    if (H.top) body.push(cells([txt("前 20 名", { size: "xs", flex: 3, weight: "bold", color: FG }), colCell(pct(H.top.avg), { color: signColor(H.top.avg) }), colCell(pct(H.top.exc), { color: signColor(H.top.exc) }), colCell(pct(H.top.hit, false)), colCell("—", { color: MUTE })]));
    for (const b of H.buckets) body.push(cells([txt(`分數 ${b.name}`, { size: "xs", flex: 3, color: FG }), colCell(pct(b.avg), { color: signColor(b.avg) }), colCell(pct(b.exc), { color: signColor(b.exc) }), colCell(pct(b.hit, false)), colCell(String(b.n), { color: b.few ? WARN : MUTE })]));
    if (H.top) body.push(noteTxt(checkLine(H), { margin: "sm", color: FG, wrap: true }), noteTxt(`${bench} 同期平均 ${pct(H.benchAvg)}`, { margin: "sm" }));
  }
  body.push(rule(), noteTxt("橘色筆數＝樣本太少（不到 30 筆），別當結論。", { margin: "none" }));
  m.cautions.forEach((c) => body.push(noteTxt(cautionText(c, bench))));
  body.push(noteTxt(costNote(tw)), noteTxt(REPORT_NOTE));
  return flex(`${pre}成績單`, bubble(body));
}

export function scoreDrivers(pts, days = 7, crowd = CROWD_WEIGHT) {
  if (!pts || pts.length < 2) return null;
  const cur = pts[pts.length - 1], cut = Date.parse(String(cur.as_of).slice(0, 10)) - days * 86400000;
  let old = null;
  for (const p of pts) if (Date.parse(String(p.as_of).slice(0, 10)) <= cut) old = p;
  if (!old) return null;
  const pillars = [["成長", "growth"], ["驗證", "validated"], ["進場", "accessibility"]];
  const vals = (r) => ({ g: pillars.map(([, k]) => Math.max(Number(r[k]), PILLAR_FLOOR)), c: 1 - crowd * Number(r.attention) / 100, s: Number(r.score) });
  const a = vals(old), b = vals(cur);
  if ([...a.g, ...b.g, a.c, b.c, a.s, b.s].some((x) => !Number.isFinite(x) || x <= 0)) return null;
  const delta = b.s - a.s;
  const L = Math.abs(delta) < 1e-9 ? a.s : delta / Math.log(b.s / a.s);
  const parts = pillars.map(([label], i) => ({ label, pts: L * Math.log(b.g[i] / a.g[i]) / 3 }));
  parts.push({ label: "擁擠", pts: L * Math.log(b.c / a.c) });
  const sum = parts.reduce((x, p) => x + p.pts, 0);
  if (Math.abs(sum - delta) > 1.5) return null; // stored scores do not follow the formula (e.g. a scoring change): say nothing
  return { delta, from: String(old.as_of).slice(0, 10), parts };
}
export function driversText(d) {
  if (!d || Math.abs(d.delta) < 1) return null;
  const top = d.parts.filter((p) => Math.abs(p.pts) >= 0.5).sort((x, y) => Math.abs(y.pts) - Math.abs(x.pts)).slice(0, 3);
  if (!top.length) return null;
  return `7 日變化來源：` + top.map((p) => `${p.label} ${p.pts >= 0 ? "+" : "−"}${Math.abs(p.pts).toFixed(1)}`).join("、");
}

// last N scores as a tiny bar sparkline (flex boxes, oldest → newest)
export function sparkline(points) {
  if (!points || points.length < 2) return null;
  const v = points.map((p) => Number(p.score)), lo = Math.min(...v), hi = Math.max(...v), span = Math.max(hi - lo, 1);
  const bars = v.map((x, i) => ({
    type: "box", layout: "vertical", flex: 1, justifyContent: "flex-end", height: "34px", margin: i ? "2px" : "none",
    contents: [{ type: "box", layout: "vertical", height: Math.round(6 + 28 * (x - lo) / span) + "px", backgroundColor: i === v.length - 1 ? "#4f6cf0" : "#3a4258", cornerRadius: "2px", contents: [{ type: "filler" }] }],
  }));
  return { type: "box", layout: "horizontal", margin: "sm", contents: bars };
}

const fmtCmp = (label, v, tw = false) => (v == null ? "—" : label === "營收年增" || label === "6 個月強度" ? pct(v) : label === "市值" ? (tw ? twd(v) : usd(v)) : label === "排名" ? "#" + v : num(v, label === "分數" ? 1 : 0));
export function compareCard(A, B, tw = false) {
  const line = (label, f, hi = true) => {
    const a = f(A), b = f(B);
    const win = a == null || b == null || a === b ? 0 : ((a > b) === hi ? 1 : 2);
    return { type: "box", layout: "horizontal", margin: "sm", contents: [
      txt(label, { color: "#8a93a6", flex: 3, size: "xs" }),
      txt(fmtCmp(label, a, tw), { flex: 3, align: "end", weight: win === 1 ? "bold" : "regular", color: win === 1 ? "#2fbf8f" : "#eef1f8" }),
      txt(fmtCmp(label, b, tw), { flex: 3, align: "end", weight: win === 2 ? "bold" : "regular", color: win === 2 ? "#2fbf8f" : "#eef1f8" }),
    ] };
  };
  const body = [
    { type: "box", layout: "horizontal", contents: [txt("項目", { flex: 3, size: "xs", color: MUTE }), txt(A.ticker, { flex: 3, align: "end", weight: "bold", size: "lg", color: "#eef1f8" }), txt(B.ticker, { flex: 3, align: "end", weight: "bold", size: "lg", color: "#eef1f8" })] },
    { type: "separator", margin: "md", color: "#2a3142" },
    line("分數", (r) => r.score), line("排名", (r) => (r.board === "main" || r.board === "tw_main" ? r.rank : null), false),
    line("成長", (r) => r.growth), line("驗證", (r) => r.validated), line("進場", (r) => r.accessibility), line("擁擠", (r) => r.attention, false),
    line("營收年增", (r) => r.rev_yoy), line("6 個月強度", (r) => r.rs_6m), line("市值", (r) => r.mkt_cap, false),
  ];
  if (A.as_of) body.push(dataLine(A.as_of, tw));
  return flex(`${A.ticker} vs ${B.ticker}`, bubble(body));
}

// Taiwan stock card: monthly revenue instead of quarterly, NT$, 上市/上櫃, no smart-money layer
export function twStockCard(s, extra = {}) {
  const { signals, risks } = splitFlags(s.flags);
  const color = (v) => ({ color: signColor(v) });
  const body = [
    scoreHead(s, s.ticker + "  " + (s.name || ""), ["台股", EXCH[s.exchange] || s.exchange, s.sector].filter(Boolean).join(" · "), s.board === "tw_main"),
    ...trend(s, extra), rule(), ...pillars(s), rule(),
    ...facts([["月營收年增" + (s.ym ? `（${s.ym}）` : ""), pct(s.rev_yoy), color(s.rev_yoy)], ["累計營收年增", pct(s.rev_cum_yoy), color(s.rev_cum_yoy)],
      ["6 個月強度（對大盤）", pct(s.rs_6m), color(s.rs_6m)], ["股價", s.price != null ? "NT$ " + num(s.price, 2) : "—"],
      ["市值", twd(s.mkt_cap)], ["日成交值", twd(s.dollar_vol)],
      ...(s.inst_20d != null ? [["三大法人 20 日（佔量）", spct(s.inst_20d), color(s.inst_20d)]] : []),
      ...(s.foreign_20d != null || s.trust_20d != null ? [["外資／投信 20 日", spct(s.foreign_20d) + "／" + spct(s.trust_20d)]] : []),
      ...(s.pledge_ratio != null ? [["董監設質", (s.pledge_ratio * 100).toFixed(0) + "%", s.pledge_ratio >= 0.3 ? { color: DOWN } : {}]] : []),
      ...(extra.sectorRank ? [["產業內排名", `第 ${extra.sectorRank[0]} / ${extra.sectorRank[1]}`]] : [])]),
    ...flagBlock("訊號", signals, UP), ...flagBlock("風險與資料", risks, DOWN),
    dataLine(s.as_of, true),
  ];
  return flex(`${s.ticker} ${s.name || ""} 分數 ${num(s.score)}`, bubble(body, extra.freshLogin ? [dashboardButton(s.ticker)] : extra.url ? [link(extra.url, "在儀表板開啟")] : null));
}

export function topCard(rows, title) {
  const tw = String(rows[0]?.board || "").startsWith("tw");
  const body = [...titleBlock(title, "點一列看詳細 · 右側為分數與 7 日變化")];
  rows.forEach((r) => {
    const d = deltaText(delta7(r));
    const sub = [tw ? "" : (r.name || "").slice(0, 24), r.rev_yoy != null ? "營收 " + pct(r.rev_yoy) : ""].filter(Boolean).join(" · ");
    body.push(rule(), tapBox([txt(String(r.rank ?? "—"), { flex: 1, size: "sm", color: MUTE }),
      { type: "box", layout: "vertical", flex: 6, contents: [txt(tw ? `${r.ticker}  ${(r.name || "").slice(0, 10)}` : r.ticker, { weight: "bold", color: FG }),
        ...(sub ? [txt(sub, { size: "xxs", color: MUTE, wrap: false })] : [])] },
      { type: "box", layout: "vertical", flex: 3, contents: [txt(num(r.score), { weight: "bold", align: "end", color: FG }), ...(d ? [txt(d, { size: "xxs", align: "end", color: signColor(delta7(r)) })] : [])] },
    ], r.ticker));
  });
  if (rows[0] && rows[0].as_of) body.push(dataLine(rows[0].as_of, tw));
  return flex(title, bubble(body));
}

// 說明：可直接點的指令做成按鈕，需要自己打字的放範例。altText／純文字版沿用 helpText()。
const HELP = [
  ["查股票", [["個股卡片", "NRXS 或 2330"], ["用名稱找", "輝達、台積電"], ["兩檔並排", "比較 NRXS ACOG"], ["評分重點", "解讀 2330"]], [["個股解讀", "個股解讀"]]],
  ["每天看", [["翻頁", "榜單 2、台股 2"], ["看產業", "台股產業 半導體"]], [["美股今日", "今日"], ["台股今日", "台股今日"], ["美股週報", "週報"], ["台股週報", "台股週報"], ["美股大戶", "大戶"], ["台股法人", "台股法人"]]],
  ["自選與提醒", [["加自選（可多檔）", "加 NRXS 2330"], ["移除", "刪 NRXS"], ["寫筆記", "筆記 2330 內容"], ["股票提醒", "提醒 NRXS 分數>70"], ["情緒提醒", "提醒 VIX>30"], ["刪提醒", "刪提醒 NRXS"]], [["提醒清單", "提醒清單"], ["通知設定", "通知設定"]]],
  ["研究與設定", [["研究單檔", "研究 2330"], ["預設市場", "預設台股"], ["重設對話", "新話題"]], [["研究雷達", "研究雷達"], ["我的研究", "我的研究"], ["重要日期", "重要日期"], ["市場溫度", "市場溫度"], ["我的設定", "我的設定"], ["系統狀態", "系統狀態"]]],
];
const chipBtn = (label, text) => ({ type: "box", layout: "vertical", flex: 1, paddingAll: "10px", cornerRadius: "8px", backgroundColor: "#222b40",
  action: { type: "message", label: String(label).slice(0, 20), text }, contents: [txt(label, { size: "sm", align: "center", color: FG, wrap: false })] });
const chipGrid = (list) => {
  const out = [];
  for (let i = 0; i < list.length; i += 2) out.push(cells([chipBtn(...list[i]), list[i + 1] ? chipBtn(...list[i + 1]) : { type: "filler" }]));
  return out;
};
export function helpCard() {
  const pages = HELP.map(([title, examples, taps], i) => bubble([...titleBlock(title, `使用說明 ${i + 1} / ${HELP.length} · 查詢都免費`), rule(),
    ...examples.map(([what, how]) => cells([txt(what, { size: "xs", flex: 4, color: MUTE }), txt(how, { size: "sm", flex: 6, color: FG })], { margin: "md" })),
    txt("直接點", { size: "xxs", color: MUTE, margin: "lg" }), ...chipGrid(taps)]));
  return flex("使用說明：查股票、每天看、自選與提醒、研究與設定", { type: "carousel", contents: pages });
}

export function helpText() {
  return [
    "指令（回覆都免費，不占推播額度）",
    "",
    "【查股票】",
    "NRXS 或 $NRXS　個股卡片",
    "輝達／apple　用名稱找",
    "比較 NRXS ACOG　兩檔並排（台股也可）",
    "",
    "【每天看】",
    "今日　比前一個交易日的變化",
    "榜單（榜單 2 翻頁）　主榜排名",
    "週報　7 日分數漲跌",
    "大戶　內部人與大股東訊號",
    "",
    "【自選與提醒】",
    "自選　自選股現況",
    "加 NRXS 2330／刪 NRXS　可一次多檔",
    "筆記 NRXS 內容　寫筆記",
    "筆記 NRXS　讀筆記；搜尋筆記 關鍵字",
    "解讀 NRXS　資料解讀；新話題　重設上下文",
    "提醒 NRXS　點選條件設提醒",
    "提醒 VIX>30／提醒 台灣VIX>25／提醒 FNG<25　市場情緒讀數提醒",
    "提醒清單／刪提醒 NRXS",
    "重要日期　研究卡複查日與台股營收公告期限",
    "市場溫度　VIX、台灣 VIX、恐慌貪婪、美元兌台幣、國際金價最新讀數",
    "通知設定／關閉台股通知／開啟美股通知　每日摘要開關",
    "",
    "【台股】",
    "2330／台積電　台股個股卡片",
    "台股（台股 2 翻頁）・台股今日・台股週報",
    "台股法人・台股成績單・台股產業 半導體",
    "",
    "【其他】",
    "研究雷達・台股成長估值・我的研究",
    "預設台股／美股・記住這檔・我的設定・清除偏好",
    "系統狀態　查看回覆與推播異常",
    "更多功能　募資、成績單、產業、額度、儀表板",
    "設定選單　重建底部圖文選單",
  ].join("\n");
}

// "did you mean": command words that share characters with the input, best first
export function suggest(text, words = COMMAND_WORDS) {
  const t = String(text || "").normalize("NFKC").trim().toLowerCase();
  if (!t) return [];
  const scored = words.map((w) => {
    const chars = [...w].filter((c) => t.includes(c)).length;
    const hit = w.includes(t) || t.includes(w) ? 10 : 0;
    return { w, s: hit + chars / w.length };
  }).filter((x) => x.s >= 0.5).sort((a, b) => b.s - a.s);
  return scored.slice(0, 4).map((x) => x.w);
}

// ── important dates: research-card review dates + the Taiwan monthly-revenue deadline ──
// Listed Taiwan companies must publish last month's revenue by the 10th. US earnings dates are not in this
// project's free data, so the card says so instead of guessing.
const DAY = 86400000;
const ymd = (t) => new Date(t).toISOString().slice(0, 10);
export function nextRevenueDeadline(todayStr) {
  const [y, m, d] = todayStr.split("-").map(Number);
  const mk = (yy, mm) => `${yy}-${String(mm).padStart(2, "0")}-10`;
  if (d <= 10) return mk(y, m);
  return m === 12 ? mk(y + 1, 1) : mk(y, m + 1);
}
const diffDays = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY);
export function datesModel(cards, now = Date.now()) {
  const today = ymd(now + 8 * 3600000); // Taipei date
  const rows = (cards || []).filter((c) => c.review_on && c.status !== "rejected")
    .map((c) => ({ ticker: c.ticker, date: String(c.review_on).slice(0, 10), next: c.next_step ? String(c.next_step).replace(/\s+/g, " ").slice(0, 30) : "", left: diffDays(today, String(c.review_on).slice(0, 10)) }))
    .sort((a, b) => a.left - b.left);
  const deadline = nextRevenueDeadline(today);
  const groups = [["研究卡已逾期複查", DOWN, rows.filter((r) => r.left < 0)], ["7 天內要複查", WARN, rows.filter((r) => r.left >= 0 && r.left <= 7)], ["30 天內要複查", FG, rows.filter((r) => r.left > 7 && r.left <= 30)]]
    .filter(([, , l]) => l.length).map(([title, tone, items]) => ({ title, tone, items: items.slice(0, 8) }));
  return { today, deadline, toDeadline: diffDays(today, deadline), groups, hasCards: rows.length > 0 };
}
const leftText = (n) => (n < 0 ? `已逾期 ${-n} 天` : n === 0 ? "今天" : `${n} 天後`);
const EMPTY_DATES = (m) => (m.hasCards ? "30 天內沒有要複查的研究卡。" : "研究卡還沒有設複查日。在儀表板的研究卡填「複查日」就會列在這裡。");
const US_EARNINGS_NOTE = "美股財報日沒有免費、穩定的資料來源，這裡不列；請看券商或公司公告。";
export function importantDates(cards, now = Date.now()) {
  const m = datesModel(cards, now);
  const out = [`重要日期（台北時間 ${m.today}）`, "", `台股月營收：上市櫃公司須在每月 10 日前公布上月營收，下一個期限 ${m.deadline}（${m.toDeadline === 0 ? "今天" : m.toDeadline + " 天後"}）。`];
  for (const g of m.groups) out.push("", g.title, ...g.items.map((r) => `${r.ticker}　${r.date}（${leftText(r.left)}）${r.next ? "　下一步：" + r.next : ""}`));
  if (!m.groups.length) out.push("", EMPTY_DATES(m));
  out.push("", US_EARNINGS_NOTE);
  return out.join("\n");
}
export function datesCard(cards, now = Date.now()) {
  const m = datesModel(cards, now);
  const body = titleBlock("重要日期", `台北時間 ${m.today}`);
  body.push(sectionHead("台股月營收"), cells([txt("下一個公布期限", { size: "sm", flex: 3, color: MUTE }), txt(`${m.deadline}`, { size: "sm", flex: 3, align: "end", weight: "bold", color: FG }),
    txt(m.toDeadline === 0 ? "今天" : `${m.toDeadline} 天後`, { size: "sm", flex: 2, align: "end", color: m.toDeadline <= 3 ? WARN : FG })]),
    noteTxt("上市櫃公司須在每月 10 日前公布上月營收。", { margin: "sm" }));
  for (const g of m.groups) {
    body.push(sectionHead(g.title, g.tone));
    g.items.forEach((r) => {
      body.push(tapBox([txt(r.ticker, { size: "sm", weight: "bold", flex: 3, color: FG }), colCell(r.date, { size: "xs", flex: 3, color: MUTE }), colCell(leftText(r.left), { size: "sm", flex: 3, color: g.tone })], r.ticker));
      if (r.next) body.push(txt("下一步：" + r.next, { size: "xxs", color: MUTE }));
    });
  }
  if (!m.groups.length) body.push(sectionHead("研究卡複查"), txt(EMPTY_DATES(m), { color: FG }));
  body.push(rule(), noteTxt(US_EARNINGS_NOTE, { margin: "none" }));
  return flex("重要日期", bubble(body));
}

// 市場溫度：把 macro_series 各序列最新兩筆整理成一則文字（rows = {series_id: [最新, 前一筆]}）
const TEMP_SERIES = [["vix", "VIX", 1], ["tw_vix", "台灣 VIX", 1], ["crypto_fng", "加密貨幣恐慌貪婪", 0], ["usdtwd", "美元兌台幣", 2], ["gold_usd", "國際金價（美元／盎司）", 1]];
const FNG_CN = { "extreme fear": "極度恐慌", fear: "恐慌", neutral: "中立", greed: "貪婪", "extreme greed": "極度貪婪" };
export function temperatureText(rows, now = new Date()) {
  const today = new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const lines = [];
  for (const [id, name, dec] of TEMP_SERIES) {
    const r = (rows[id] || [])[0];
    if (!r || !Number.isFinite(Number(r.value))) continue;
    const day = String(r.as_of).slice(0, 10), val = Number(r.value);
    const prev = (rows[id] || [])[1];
    const diff = prev && Number.isFinite(Number(prev.value)) ? val - Number(prev.value) : null;
    const lab = id === "crypto_fng" && r.label ? `（${FNG_CN[String(r.label).toLowerCase()] || r.label}）` : "";
    const chg = diff === null || Math.abs(diff) < 10 ** -dec / 2 ? "" : `　較前一筆 ${diff > 0 ? "+" : ""}${diff.toFixed(dec)}`;
    const old = (Date.parse(today) - Date.parse(day)) / 86400000 > 7 ? "　資料較舊" : "";
    lines.push(`${name} ${val.toFixed(dec)}${lab}　${day.slice(5)}${chg}${old}`);
  }
  if (!lines.length) return "還沒有市場情緒資料。每日更新後才會出現。";
  return ["市場溫度", ...lines, "", "來源：FRED、臺灣期交所、alternative.me、gold-api.com（不保證正確）。圖表在儀表板的「市場情緒」分頁；設定警示請點下方按鈕。"].join("\n");
}

// 選單上已經有的（今日、榜單、自選、解讀、筆記）不重複放。
export function moreCard(dash, oneTime = false, tw = false) {
  const group = (title, list) => [sectionHead(title, "#8ea5ff"), ...chipGrid(list)];
  const body = [
    ...titleBlock(`${tw ? '台股' : '美股'}工具箱`),
    ...group("看市場", [["每週變化", tw ? "台股週報" : "美股 週報"], [tw ? "法人動向" : "大戶動向", tw ? "台股法人" : "美股 大戶"],
      ["產業分布", tw ? "台股產業" : "產業"], ["成績單", tw ? "台股成績單" : "成績單"], ["市場溫度", "市場溫度"], tw ? ["成長估值", "台股成長估值"] : ["未上市募資", "募資"]]),
    ...group("做研究", [["研究雷達", tw ? "台股研究雷達" : "美股研究雷達"], ["我的研究", tw ? "台股我的研究" : "美股我的研究"], ["重要日期", "重要日期"], ["記住這檔", "記住這檔"]]),
    ...group("提醒與設定", [["提醒清單", "提醒清單"], ["通知設定", "通知設定"], ["我的設定", "我的設定"], ["推播額度", "額度"], ["系統狀態", "系統狀態"], ["使用說明", "說明"]]),
    ...(oneTime ? [txt("儀表板按鈕免登入，1 小時內有效、只能用一次。", { size: "xxs", color: "#8a93a6", margin: "md" })] : []),
  ];
  return flex("更多功能", bubble(body, dash ? [dashboardButton()] : null));
}

export function temperatureCard(rows, now = new Date()) {
  const today = new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const body = titleBlock("市場溫度", "最新讀數與前一筆比較");
  let n = 0;
  for (const [id, name, dec] of TEMP_SERIES) {
    const [r, prev] = rows[id] || [];
    if (!r || !Number.isFinite(Number(r.value))) continue;
    n++;
    const day = String(r.as_of).slice(0, 10), val = Number(r.value);
    const diff = prev && Number.isFinite(Number(prev.value)) ? val - Number(prev.value) : null;
    const chg = diff === null || Math.abs(diff) < 10 ** -dec / 2 ? "持平" : (diff > 0 ? "▲ " : "▼ ") + Math.abs(diff).toFixed(dec);
    const lab = id === "crypto_fng" && r.label ? FNG_CN[String(r.label).toLowerCase()] || r.label : "";
    const old = (Date.parse(today) - Date.parse(day)) / 86400000 > 7;
    body.push(rule(), cells([
      { type: "box", layout: "vertical", flex: 7, contents: [txt(name, { size: "sm", color: FG }), txt(day.slice(5) + (old ? " · 資料較舊" : ""), { size: "xxs", color: old ? WARN : MUTE })] },
      { type: "box", layout: "vertical", flex: 4, contents: [txt(val.toFixed(dec) + (lab ? " " + lab : ""), { weight: "bold", align: "end", color: FG }), txt(diff === null ? "—" : chg, { size: "xxs", align: "end", color: MUTE })] },
    ]));
  }
  if (!n) return { type: "text", text: temperatureText({}) };
  body.push(rule(), noteTxt("來源：FRED、臺灣期交所、alternative.me、gold-api.com，不保證正確。圖表在儀表板的「市場情緒」分頁。"));
  return flex("市場溫度", bubble(body));
}

// ── data access (Supabase REST, service role) ───────────────────────────────
function makeDb(fetchFn) {
  const base = env("SUPABASE_URL").replace(/\/$/, ""), key = env("SUPABASE_SERVICE_ROLE_KEY");
  const h = { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" };
  const sig = () => (typeof AbortSignal !== "undefined" && AbortSignal.timeout ? { signal: AbortSignal.timeout(7500) } : {});
  const get = async (path) => {
    const r = await fetchFn(base + "/rest/v1/" + path, { headers: h, ...sig() });
    if (!r.ok) throw new Error("db " + r.status + " " + (await r.text()).slice(0, 200));
    return r.json();
  };
  const send = async (method, path, body, prefer) => {
    const r = await fetchFn(base + "/rest/v1/" + path, { method, headers: { ...h, Prefer: prefer || "return=minimal" }, body: body ? JSON.stringify(body) : undefined, ...sig() });
    if (!r.ok) throw new Error("db " + r.status + " " + (await r.text()).slice(0, 200));
  };
  let uid = env("OWNER_UID") || null;
  const ownerId = async () => {
    if (uid) return uid;
    const r = await fetchFn(base + "/auth/v1/admin/users?per_page=2", { headers: h, ...sig() });
    if (!r.ok) throw new Error("auth " + r.status);
    const users = (await r.json()).users || [];
    if (users.length !== 1) throw new Error("Set OWNER_UID when the dashboard does not have exactly one user");
    uid = users[0].id;
    email = users[0].email || null;
    return uid;
  };
  // One-time sign-in link for the dashboard (Supabase admin generate_link): no email is sent, the link logs the
  // owner straight in. Single use, expires with the project's OTP expiry (default 1 hour). Only ever sent to the owner.
  let email = null;
  const magicLink = async (redirectTo) => {
    await ownerId();
    if (!email) {
      const r = await fetchFn(base + "/auth/v1/admin/users/" + encodeURIComponent(uid), { headers: h, ...sig() });
      if (!r.ok) return null;
      const data = await r.json(), u = data.user || data;
      email = (u && u.email) || null;
    }
    if (!email) return null;
    const r = await fetchFn(base + "/auth/v1/admin/generate_link", {
      method: "POST", headers: h, body: JSON.stringify({ type: "magiclink", email, redirect_to: redirectTo }), ...sig(),
    });
    if (!r.ok) { console.error("generate_link", r.status); return null; }
    const j = await r.json();
    return dashboardLoginUrl(redirectTo, j);
  };
  const rpc = async (name, body) => {
    const r = await fetchFn(base + '/rest/v1/rpc/' + name, { method: 'POST', headers: h, body: JSON.stringify(body), ...sig() });
    if (!r.ok) throw new Error('rpc ' + name + ' ' + r.status);
    return r.json();
  };
  return { get, send, ownerId, magicLink, rpc };
}

// ── pure summaries (exported for tests) ─────────────────────────────────────
export function todaySections(cur, prev, watchRows, smart, raises) {
  const c = new Map(cur.map((r) => [r.ticker, r])), p = new Map(prev.map((r) => [r.ticker, r]));
  const out = [];
  if (prev.length) {
    const entered = cur.filter((r) => r.rank <= 20 && !(p.get(r.ticker) && p.get(r.ticker).rank <= 20)).sort((a, b) => a.rank - b.rank);
    if (entered.length) out.push({ label: "新進前 20 名", tone: UP, text: entered.slice(0, 8).map((r) => `${r.ticker}（第${r.rank}名）`).join("、") });
    const left = prev.filter((r) => r.rank <= 20 && !(c.get(r.ticker) && c.get(r.ticker).rank <= 20)).map((r) => r.ticker);
    if (left.length) out.push({ label: "掉出前 20 名", tone: DOWN, text: left.slice(0, 8).join("、") });
    const jumps = cur.filter((r) => p.get(r.ticker) && r.score - p.get(r.ticker).score >= 8).sort((a, b) => (b.score - p.get(b.ticker).score) - (a.score - p.get(a.ticker).score)).slice(0, 5);
    if (jumps.length) out.push({ label: "分數大幅上升", tone: UP, text: jumps.map((r) => `${r.ticker} +${(r.score - p.get(r.ticker).score).toFixed(0)}`).join("、") });
  }
  const big = cur.filter((r) => r.rank <= 20 && smart[r.ticker]).slice(0, 6);
  if (big.length) out.push({ label: "前 20 名的大戶動向", tone: FG, text: big.map((r) => `${r.ticker}（${(smart[r.ticker].tags || []).map((t) => TAGS[t] || t).join("/")}）`).join("、") });
  const wl = [];
  for (const r of watchRows.cur) {
    const q = watchRows.prev.find((x) => x.ticker === r.ticker);
    if (q && q.score != null && r.score != null && Math.abs(r.score - q.score) >= 5) wl.push(`${r.ticker} ${q.score.toFixed(0)}→${r.score.toFixed(0)}`);
    else if (q && q.board !== r.board) wl.push(`${r.ticker} ${/main$/.test(r.board) ? "進入主榜" : "掉出主榜"}`);
  }
  if (wl.length) out.push({ label: "自選異動", tone: WARN, text: wl.join("、") });
  if (raises.length) out.push({ label: "新的 Reg CF 募資", tone: FG, text: raises.slice(0, 6).map((r) => r.issuer || "?").join("、") });
  return out;
}
export const todaySummary = (...a) => todaySections(...a).map((x) => `${x.label}：${x.text}`);

export function todayCard(sections, head, tw = false) {
  const body = titleBlock(tw ? "台股今日變化" : "今日變化", head);
  if (!sections.length) body.push(rule(), txt("沒有明顯變化。", { color: FG, margin: "md" }));
  sections.forEach((x) => body.push(sectionHead(x.label, x.tone), txt(x.text, { color: FG })));
  return flex(tw ? "台股今日變化" : "今日變化", bubble(body));
}

export function weekSections(rows, watch) {
  const ch = rows.filter((r) => r.score_7d != null && r.score != null).map((r) => ({ ...r, d: r.score - r.score_7d }));
  const up = [...ch].sort((a, b) => b.d - a.d).slice(0, 5).filter((r) => r.d > 0);
  const down = [...ch].sort((a, b) => a.d - b.d).slice(0, 3).filter((r) => r.d < 0);
  const w = ch.filter((r) => watch.has(r.ticker)).sort((a, b) => b.d - a.d);
  return [["7 日漲最多", up], ["7 日跌最多", down], ["自選 7 日", w]].filter(([, l]) => l.length)
    .map(([title, items]) => ({ title, items: items.map((r) => ({ ticker: r.ticker, d: r.d, from: r.score_7d, to: r.score })) }));
}
const weekItemText = (r) => `${r.ticker} ${r.d >= 0 ? "+" : ""}${r.d.toFixed(1)}（${num(r.from, 0)}→${num(r.to, 0)}）`;
export function weekSummary(rows, watch) {
  return weekSections(rows, watch).map((s) => s.title + "：\n" + s.items.map(weekItemText).join("\n"));
}
export function weekCard(sections, head, age) {
  const body = titleBlock(head, age);
  sections.forEach((sec) => {
    body.push(sectionHead(sec.title, sec.title === "7 日跌最多" ? DOWN : sec.title === "7 日漲最多" ? UP : FG));
    sec.items.forEach((r) => body.push(tapBox([txt(r.ticker, { size: "sm", weight: "bold", flex: 3, color: FG }),
      colCell(`${r.d >= 0 ? "+" : ""}${r.d.toFixed(1)}`, { size: "sm", color: signColor(r.d) }), colCell(`${num(r.from, 0)}→${num(r.to, 0)}`, { color: MUTE })], r.ticker)));
  });
  body.push(noteTxt("點一列看個股卡片。"));
  return flex(head, bubble(body));
}

// name search: alias table first, then company-name substring; returns messages, or null when nothing matches
export async function findByName(db, q) {
  const key = cleanQuery(q).toLowerCase();
  if (key.length < 2) return null;
  const pick = (rows) => rows.length === 1
    ? run({ cmd: "stock", ticker: rows[0].ticker, noFallback: true }, db, {})
    : withQuick([topCard(rows, `「${key}」符合 ${rows.length} 檔`)], rows.map((r) => qr(r.ticker + " " + (r.name || "").slice(0, 8), r.ticker)));
  if (/[\u3400-\u9fff]/.test(key) && !ALIASES[key]) { // Chinese: Taiwan names are Chinese, so look there first
    const tw = await db.get(`tw_latest_board?name=ilike.*${encodeURIComponent(key)}*&order=score.desc&limit=5`).catch(() => []);
    if (tw.length) return pick(tw);
  }
  if (ALIASES[key]) return run({ cmd: "stock", ticker: ALIASES[key], noFallback: true }, db, {});
  const rows = await db.get(`latest_board?name=ilike.*${encodeURIComponent(key)}*&order=rank.asc&limit=5`);
  if (!rows.length) return null;
  if (rows.length === 1) return run({ cmd: "stock", ticker: rows[0].ticker, noFallback: true }, db, {});
  return withQuick([topCard(rows, `「${key}」符合 ${rows.length} 檔`)], rows.map((r) => qr(r.ticker, r.ticker)));
}

// ── command handlers → array of LINE message objects ────────────────────────
// dashboard URL that signs the owner in without email; falls back to the plain URL
export function dashboardLoginUrl(target, result) {
  // A fragment isn't sent to GitHub Pages or followed by HTTP-only link previews.
  // The dashboard exchanges it directly with Supabase, avoiding redirect/hash loss.
  const token = result.hashed_token || result.properties?.hashed_token;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,256}$/.test(token)) return null;
  const url = new URL(target);
  if (url.protocol !== 'https:') return null;
  url.hash = new URLSearchParams({ line_token: token, type: 'email' }).toString();
  return url.href;
}

export async function dashLink(db, dash, ticker) {
  if (!dash) return { url: "", oneTime: false };
  const plain = ticker ? deepLink(dash, ticker) : dash;
  if (!db.magicLink) return { url: plain, oneTime: false };
  try {
    const target = dash.replace(/\/?$/, "/") + (ticker ? "?t=" + encodeURIComponent(ticker) : "");
    const url = await db.magicLink(target);
    return url ? { url, oneTime: true } : { url: plain, oneTime: false };
  } catch (_) { return { url: plain, oneTime: false }; }
}

// Taiwan "big money": 三大法人 net buying (share of traded volume) and director pledging
async function twFlows(cmd, db) {
  const enc = encodeURIComponent;
  if (cmd.ticker) {
    const r = (await db.get(`tw_latest_board?ticker=eq.${enc(cmd.ticker)}&limit=1`))[0];
    if (!r) return [{ type: "text", text: `找不到 ${cmd.ticker}。` }];
    if (r.inst_20d == null && r.pledge_ratio == null) return withQuick([{ type: "text", text: `${r.ticker} ${r.name || ""} 還沒有法人資料。` }], [qr(r.ticker, r.ticker)]);
    const lines = [`${r.ticker} ${r.name || ""}　法人動向（買賣超佔成交量）`,
      `三大法人　5 日 ${spct(r.inst_5d)}　20 日 ${spct(r.inst_20d)}`,
      `外資 20 日 ${spct(r.foreign_20d)}　投信 20 日 ${spct(r.trust_20d)}`,
      ...(r.pledge_ratio != null ? [`董監設質 ${(r.pledge_ratio * 100).toFixed(0)}%${r.pledge_ratio >= 0.3 ? "（偏高）" : ""}`] : []),
      ...((r.flags || []).includes("insider_selling") ? ["內部人近期申報轉讓持股"] : []),
      "參考線索，不計入分數。"];
    return withQuick([{ type: "text", text: lines.join("\n") }], [qr(r.ticker, r.ticker), qr("台股法人", "台股法人")]);
  }
  const rows = await db.get("tw_latest_board?board=eq.tw_main&inst_20d=gt.0&order=inst_20d.desc&limit=10&select=ticker,name,inst_20d,foreign_20d,trust_20d,as_of,board").catch(() => []);
  if (!rows.length) return withQuick([{ type: "text", text: "台股主榜目前沒有法人買超資料。" }], TW_QUICK);
  const body = [txt("台股主榜　三大法人 20 日買超", { weight: "bold", color: "#eef1f8" }), txt("買超佔成交量，參考線索，不計入分數", { size: "xs", color: "#8a93a6" })];
  rows.forEach((r) => body.push(tapRow(spct(r.inst_20d), r.ticker + "  " + (r.name || "").slice(0, 8), "外 " + spct(r.foreign_20d, 0) + " 投 " + spct(r.trust_20d, 0), r.ticker)));
  body.push(dataLine(rows[0].as_of, true));
  return withQuick([flex("台股法人買超", bubble(body))], TW_QUICK);
}

async function twStock(cmd, db, dash) {
  const enc = encodeURIComponent, t = cmd.ticker;
  const rows = await db.get(`tw_latest_board?ticker=eq.${enc(t)}&limit=1`);
  if (!rows.length) return [{ type: "text", text: `找不到 ${t}。只有已評分的台股查得到（上市櫃普通股，不含 ETF）。` }];
  const r = rows[0];
  const hist = await db.get(`tw_scores?ticker=eq.${enc(t)}&order=as_of.desc&limit=14&select=as_of,score,growth,validated,accessibility,attention`).catch(() => []);
  const pts = hist.slice().reverse();
  const extra = { spark: sparkline(pts), n: pts.length, first: pts[0] && pts[0].score, drivers: driversText(scoreDrivers(pts)) };
  if (r.sector && r.board === "tw_main") {
    const peers = await db.get(`tw_latest_board?board=eq.tw_main&sector=eq.${enc(r.sector)}&select=ticker&order=score.desc&limit=200`).catch(() => []);
    const i = peers.findIndex((p) => p.ticker === t);
    if (i >= 0) extra.sectorRank = [i + 1, peers.length];
  }
  let watching = null;
  try {
    const uid = await db.ownerId();
    watching = (await db.get(`user_watch?user_id=eq.${uid}&ticker=eq.${enc(t)}&select=ticker&limit=1`)).length > 0;
  } catch (_) { /* buttons still work */ }
  extra.freshLogin = !!dash;
  return withQuick([twStockCard(r, extra)], [
    watching ? qr("移出自選", "刪 " + t) : qr("加入自選", "加 " + t), qr("設提醒", "提醒 " + t), qr("法人動向", "大戶 " + t), qr("台股榜單", "台股"),
    qr('解讀', '解讀 ' + t), qr('筆記', '讀筆記 ' + t),
    ...(r.sector ? [qr(("同產業 " + r.sector).slice(0, 20), "台股產業 " + r.sector)] : []),
  ]);
}

export async function run(cmd, db, ctx) {
  const dash = env("DASHBOARD_URL");
  const enc = encodeURIComponent;
  switch (cmd.cmd) {
    case 'radar': case 'value': case 'researchcards': case 'researchstock':
      return research({...cmd,tw:cmd.ticker ? isTw(cmd.ticker) : cmd.tw}, db, ctx);
    case 'status': return systemStatus(db);
    case 'preferences': {
      const uid=await db.ownerId();
      const p=(await db.get(`line_preferences?user_id=eq.${uid}&limit=1`))[0] || {};
      return withQuick([{type:'text',text:`我的設定\n預設市場：${p.market==='tw'?'台股':'美股'}\n記住的股票：${p.focus_ticker || '未設定'}\n\n閒置超過 24 小時後使用這些偏好。只保存你明確設定的市場與股票，不保存完整對話，也不送給 AI。\n傳送「清除偏好」可清除設定。`}],[qr('預設台股','預設台股'),qr('預設美股','預設美股'),qr('清除偏好','清除偏好')]);
    }
    case 'setpreference': case 'remember': case 'forgetpreferences': {
      const uid=await db.ownerId();
      const p=(await db.get(`line_preferences?user_id=eq.${uid}&limit=1`))[0] || {};
      const market=cmd.cmd==='forgetpreferences'?'us':cmd.cmd==='remember'?(isTw(cmd.ticker)?'tw':'us'):(cmd.tw?'tw':'us');
      const focus=cmd.cmd==='forgetpreferences'?null:cmd.cmd==='remember'?cmd.ticker:p.focus_ticker || null;
      await db.send('POST','line_preferences?on_conflict=user_id',{user_id:uid,market,focus_ticker:focus,updated_at:ctx.eventTime || new Date().toISOString()},'resolution=merge-duplicates,return=minimal');
      return withQuick([{type:'text',text:cmd.cmd==='forgetpreferences'?'已清除個人偏好與目前對話選擇，自選、筆記及研究卡仍保留。':cmd.cmd==='remember'?`已記住 ${cmd.ticker}，下次對話可接續研究。`:`已設定預設${market==='tw'?'台股':'美股'}。`}],[qr('查看設定','我的設定')]);
    }
    case 'message': return withQuick([{ type: 'text', text: cmd.text }], (cmd.choices || []).map((x) => qr(x.label, x.text)));
    case 'reset': return withQuick([{ type: 'text', text: '已重設目前市場、股票與頁碼。' }], MAIN_QUICK);
    case 'explain': case 'explanation': return explain(cmd, db, ctx);
    case 'explainhelp': return withQuick([{ type: 'text', text: '想解讀哪一檔？\n輸入「解讀 2330」或「解讀 輝達」，也可以先查股票，再點「個股解讀」。\n目前提供評分重點、風險及資料缺口。' }], [qr('台積電', '解讀 2330'), qr('輝達', '解讀 輝達'), qr('我的自選', '自選')]);
    case 'notes': {
      const uid = await db.ownerId(), q = cleanName(cmd.q);
      const rows = await db.get(`user_watch?user_id=eq.${uid}&note=neq.&select=ticker,note,updated_at&order=updated_at.desc&limit=10${q ? '&note=ilike.*' + enc(q) + '*' : ''}`);
      if (!rows.length) return [{ type: 'text', text: q ? `沒有符合「${q}」的筆記。` : '還沒有筆記。例：筆記 2330 關注下次營收。' }];
      const body = titleBlock(q ? `筆記：${q}` : '我的筆記', '最近 10 筆 · 點一則看全文');
      rows.forEach((r) => body.push(rule(), { type: 'box', layout: 'vertical', margin: 'md', action: { type: 'message', label: r.ticker, text: '讀筆記 ' + r.ticker }, contents: [
        cells([txt(r.ticker, { weight: 'bold', flex: 4, color: FG }), colCell(String(r.updated_at || '').slice(0, 10), { flex: 3, size: 'xxs', color: MUTE })], { margin: 'none' }),
        txt(r.note.slice(0, 200), { size: 'xs', color: '#c3cadb', maxLines: 3 })] }));
      return withQuick([flex('我的筆記', bubble(body))], rows.map((r) => qr(r.ticker, '讀筆記 ' + r.ticker)));
    }
    case 'readnote': case 'clearnote': {
      const uid = await db.ownerId();
      const path = `user_watch?user_id=eq.${uid}&ticker=eq.${enc(cmd.ticker)}`;
      if (cmd.cmd === 'clearnote') {
        await db.send('PATCH', path, { note: '', updated_at: new Date().toISOString() });
        return [{ type: 'text', text: `已清除 ${cmd.ticker} 筆記。` }];
      }
      const row = (await db.get(path + '&select=note&limit=1'))[0];
      return withQuick([{ type: 'text', text: `${cmd.ticker} 筆記：\n${row?.note || '尚未記錄。'}\n\n輸入「筆記 ${cmd.ticker} 內容」可更新。` }], [qr('查看股票', cmd.ticker)]);
    }
    case "help": return withQuick([helpCard()], MAIN_QUICK);
    case "more": {
      return withQuick([moreCard(dash, false, cmd.tw)], cmd.tw ? TW_QUICK.slice(0, 5) : MAIN_QUICK.slice(0, 5));
    }
    case "temp": {
      const rows = {};
      await Promise.all(TEMP_SERIES.map(async ([id]) => {
        rows[id] = await db.get(`macro_series?series_id=eq.${id}&order=as_of.desc&limit=2&select=series_id,as_of,value,label`).catch(() => []);
      }));
      return withQuick([temperatureCard(rows)],
        [qr("設 VIX 提醒", "提醒 VIX"), qr("設台灣VIX提醒", "提醒 台灣VIX"), qr("設 FNG 提醒", "提醒 FNG"), qr("儀表板", "儀表板"), qr("今日", "今日")]);
    }
    case "dash": {
      const d = await dashLink(db, dash, cmd.ticker);
      if (!d.url) return [{ type: "text", text: "還沒設定 DASHBOARD_URL。" }];
      if (!d.oneTime) return withQuick([{ type: 'text', text: '暫時無法建立網頁登入連結。請稍後點「重新開啟網頁」，不需要先去信箱驗證。' }], [qr('重新開啟網頁', '儀表板' + (cmd.ticker ? ' ' + cmd.ticker : ''))]);
      return [flex("開啟儀表板", bubble([txt(cmd.ticker ? `在儀表板開啟 ${cmd.ticker}` : "開啟儀表板", { weight: "bold", color: "#eef1f8" }),
        txt('點下方按鈕直接登入，不用收信。請使用這則最新連結；過期或已使用時，點「重新開啟網頁」。', { size: 'xs', color: '#8a93a6' })], [link(d.url, '直接開啟'), dashboardButton(cmd.ticker, '重新開啟網頁')]))];
    }
    case "stock": {
      if (isTw(cmd.ticker)) return twStock(cmd, db, dash);
      const rows = await db.get(`latest_board?ticker=eq.${enc(cmd.ticker)}&limit=1`);
      if (!rows.length) {
        const found = cmd.noFallback ? null : await findByName(db, cmd.raw || cmd.ticker);
        return found || [{ type: "text", text: `找不到 ${cmd.ticker}。只有已評分的股票查得到。` }];
      }
      const [sm, hist] = await Promise.all([
        db.get(`smart_money?ticker=eq.${enc(cmd.ticker)}&limit=1`),
        db.get(`scores?ticker=eq.${enc(cmd.ticker)}&order=as_of.desc&limit=14&select=as_of,score,growth,validated,accessibility,attention`).catch(() => []),
      ]);
      const pts = hist.slice().reverse();
      const extra = { spark: sparkline(pts), n: pts.length, first: pts[0] && pts[0].score, drivers: driversText(scoreDrivers(pts)) };
      if (rows[0].sector && rows[0].board === "main") {
        const peers = await db.get(`latest_board?board=eq.main&sector=eq.${enc(rows[0].sector)}&select=ticker&order=score.desc&limit=200`).catch(() => []);
        const i = peers.findIndex((r) => r.ticker === cmd.ticker);
        if (i >= 0) extra.sectorRank = [i + 1, peers.length];
      }
      let watching = null;
      try {
        const uid = await db.ownerId();
        watching = (await db.get(`user_watch?user_id=eq.${uid}&ticker=eq.${enc(cmd.ticker)}&select=ticker&limit=1`)).length > 0;
      } catch (_) { /* buttons still work without knowing the watch state */ }
      const t = cmd.ticker;
      extra.freshLogin = !!dash;
      return withQuick([stockCard(rows[0], sm[0], dash, extra)], [
        watching ? qr("移出自選", "刪 " + t) : qr("加入自選", "加 " + t), qr("設提醒", "提醒 " + t), qr("大戶訊號", "大戶 " + t), qr("榜單", "榜單"), qr('解讀', '解讀 ' + t), qr('筆記', '讀筆記 ' + t),
      ]);
    }
    case "compare": {
      if (cmd.a === cmd.b) return [{ type: "text", text: "請給兩檔不同的股票。" }];
      const tw = isTw(cmd.a);
      if (tw !== isTw(cmd.b)) return [{ type: "text", text: "美股和台股的分數是各自市場內比出來的，不能直接比。請給同一個市場的兩檔。" }];
      const rows = await db.get(`${mk(tw).view}?ticker=in.(${enc(cmd.a)},${enc(cmd.b)})`);
      const A = rows.find((r) => r.ticker === cmd.a), B = rows.find((r) => r.ticker === cmd.b);
      if (!A || !B) return [{ type: "text", text: `找不到 ${!A ? cmd.a : cmd.b}。` }];
      return withQuick([compareCard(A, B, tw)], [qr(cmd.a, cmd.a), qr(cmd.b, cmd.b), tw ? qr("台股榜單", "台股") : qr("榜單", "榜單")]);
    }
    case "alertmenu": {
      if (isMacroTicker(cmd.ticker)) {
        const mc = MACRO[cmd.ticker];
        const last = (await db.get(`macro_series?series_id=eq.${mc.id}&order=as_of.desc&limit=1&select=as_of,value`).catch(() => []))[0];
        const now = last ? `${mc.name} 最新讀數 ${Number(last.value).toFixed(mc.id === "crypto_fng" ? 0 : 1)}（${String(last.as_of).slice(0, 10)}）。` : `${mc.name}　尚無資料。`;
        return withQuick([{ type: "text", text: `${now}\n點下方條件，或自己輸入，例如：提醒 ${mc.alias}${mc.opts[0]}` }],
          mc.opts.map((o) => qr(`${mc.name}${o}`, `提醒 ${mc.alias}${o}`)));
      }
      const tw = isTw(cmd.ticker);
      const rows = await db.get(`${mk(tw).view}?ticker=eq.${enc(cmd.ticker)}&limit=1`);
      if (!rows.length) return [{ type: "text", text: `找不到 ${cmd.ticker}，沒有可設定的條件。` }];
      const r = rows[0], t = cmd.ticker, sc = Math.round(r.score);
      const opts = [`分數>${sc + 5}`, `分數>${sc + 10}`, `分數<${Math.max(0, sc - 5)}`];
      if (r.rank > 10) opts.push("排名<=10");
      if (r.rank > 20) opts.push("排名<=20");
      return withQuick([{ type: "text", text: `${t} 目前分數 ${num(r.score)}、${tw ? "台股" : ""}${r.board === "main" || r.board === "tw_main" ? "主榜" : "觀察"}第 ${r.rank} 名。\n點下方條件，或自己輸入，例如：提醒 ${t} 分數>${sc + 5}` }],
        opts.map((o) => qr(o, `提醒 ${t} ${o}`)));
    }
    case "top": {
      const S = mk(cmd.tw), pg = cmd.page || 1, from = (pg - 1) * 10;
      const rows = await db.get(`${S.view}?board=eq.${S.main}&order=rank.asc&limit=10&offset=${from}`);
      const home = cmd.tw ? qr("台股榜單", "台股") : qr("榜單", "榜單");
      if (!rows.length) return withQuick([{ type: "text", text: "沒有更多了。" }], [home]);
      const more = rows.length === 10 && pg < 15 ? [qr("下一頁", (cmd.tw ? "台股 " : "榜單 ") + (pg + 1))] : [];
      const name = cmd.tw ? "台股主榜" : "主榜";
      return withQuick([topCard(rows, pg === 1 ? `${name}前 10 名` : `${name}第 ${from + 1}–${from + rows.length} 名`)], [...more, ...(cmd.tw ? TW_QUICK : MAIN_QUICK)]);
    }
    case "watch": {
      const uid = await db.ownerId();
      const w = await db.get(`user_watch?user_id=eq.${uid}&select=ticker,note`);
      if (!w.length) return withQuick([{ type: "text", text: "自選是空的。輸入「加 NRXS」開始，可一次加多檔：加 NRXS ACOG。" }], [qr("榜單", "榜單"), qr("今日", "今日")]);
      const usW = w.filter((x) => !isTw(x.ticker)), twW = w.filter((x) => isTw(x.ticker));
      const inList = (xs) => xs.map((x) => enc(x.ticker)).join(",");
      const [rows, twRows] = await Promise.all([
        usW.length ? db.get(`latest_board?ticker=in.(${inList(usW)})&order=score.desc`) : Promise.resolve([]),
        twW.length ? db.get(`tw_latest_board?ticker=in.(${inList(twW)})&order=score.desc`).catch(() => []) : Promise.resolve([]),
      ]);
      const have = new Set([...rows, ...twRows].map((r) => r.ticker));
      const missing = w.filter((x) => !have.has(x.ticker)).map((x) => x.ticker);
      const both = rows.length && twRows.length;
      const msgs = [];
      if (rows.length || !twRows.length) msgs.push(topCard(rows, (both ? "美股自選 " : "自選 ") + rows.length + " 檔"));
      if (twRows.length) msgs.push(topCard(twRows, (both ? "台股自選 " : "自選 ") + twRows.length + " 檔"));
      if (missing.length) msgs.push({ type: "text", text: "今天沒有評分資料：" + missing.join("、") });
      return withQuick(msgs, [qr("今日", "今日"), qr("週報", "週報"), qr("榜單", "榜單"), qr("更多功能", "更多功能")]);
    }
    case "add": case "del": case "note": {
      if (cmd.cmd === 'note' && !cmd.text) return run({ cmd: 'readnote', ticker: cmd.ticker }, db, ctx);
      if (cmd.cmd === 'note' && cmd.text.length > 2000) return [{ type: 'text', text: '筆記請控制在 2,000 字以內。' }];
      const uid = await db.ownerId();
      const list = cmd.tickers && cmd.tickers.length ? cmd.tickers : [cmd.ticker];
      if (cmd.cmd === "del") {
        await db.send("DELETE", `user_watch?user_id=eq.${uid}&ticker=in.(${list.map(enc).join(",")})`);
        return withQuick([{ type: "text", text: `已從自選移除 ${list.join("、")}。` }], [qr("自選", "自選")]);
      }
      if (cmd.cmd === "add" && list.length > 1) {
        const usL = list.filter((x) => !isTw(x)), twL = list.filter(isTw);
        const got = await Promise.all([
          usL.length ? db.get(`entities?ticker=in.(${usL.map(enc).join(",")})&select=ticker`) : Promise.resolve([]),
          twL.length ? db.get(`tw_entities?ticker=in.(${twL.map(enc).join(",")})&select=ticker`).catch(() => []) : Promise.resolve([]),
        ]);
        const ex = new Set(got.flat().map((r) => r.ticker));
        const ok = list.filter((x) => ex.has(x)), bad = list.filter((x) => !ex.has(x));
        const now = new Date().toISOString();
        if (ok.length) await db.send("POST", "user_watch?on_conflict=user_id,ticker", ok.map((x) => ({ user_id: uid, ticker: x, updated_at: now })), "resolution=merge-duplicates,return=minimal");
        return withQuick([{ type: "text", text: (ok.length ? `已加入自選：${ok.join("、")}。` : "沒有加入任何股票。") + (bad.length ? `\n找不到：${bad.join("、")}。` : "") }], [qr("自選", "自選")]);
      }
      const ex = await db.get(`${mk(isTw(cmd.ticker)).ent}?ticker=eq.${enc(cmd.ticker)}&select=ticker&limit=1`);
      if (!ex.length) return [{ type: "text", text: `找不到 ${cmd.ticker}，沒有加入。` }];
      const row = { user_id: uid, ticker: cmd.ticker, updated_at: new Date().toISOString() };
      if (cmd.cmd === "note") row.note = cmd.text;
      await db.send("POST", "user_watch?on_conflict=user_id,ticker", [row], "resolution=merge-duplicates,return=minimal");
      return withQuick([{ type: "text", text: cmd.cmd === "note" ? `已更新 ${cmd.ticker} 的筆記。` : `已加入自選：${cmd.ticker}。` }], [qr("自選", "自選"), qr("設提醒", "提醒 " + cmd.ticker)]);
    }
    case "smart": {
      if (cmd.tw || (cmd.ticker && isTw(cmd.ticker))) return twFlows(cmd, db);
      if (cmd.ticker) {
        const one = await db.get(`smart_money?ticker=eq.${enc(cmd.ticker)}&limit=1`);
        if (!one.length || !(one[0].tags || []).length) return withQuick([{ type: "text", text: `${cmd.ticker} 目前沒有大戶訊號。` }], [qr(cmd.ticker, cmd.ticker)]);
        return withQuick([{ type: "text", text: `${cmd.ticker} 大戶訊號（參考線索，不計入分數）\n` + one[0].tags.map((x) => TAGS[x] || x).join("、") + `\n訊號分數 ${num(one[0].score, 0)}` }], [qr(cmd.ticker, cmd.ticker)]);
      }
      const rows = await db.get("smart_money?score=gt.0&order=score.desc&limit=10");
      if (!rows.length) return [{ type: "text", text: "目前沒有大戶訊號。" }];
      const body = [txt("大戶訊號（參考線索，不計入分數）", { weight: "bold", color: "#eef1f8" })];
      rows.forEach((r) => body.push(tapRow(num(r.score, 0), r.ticker, (r.tags || []).map((t) => TAGS[t] || t).join("、"), r.ticker)));
      return [flex("大戶訊號", bubble(body))];
    }
    case "industry": {
      const S = mk(cmd.tw), pre = cmd.tw ? "台股" : "";
      if (!cmd.q) {
        const rows = await db.get(`${S.view}?board=eq.${S.main}&select=sector&limit=1000`);
        const c = {};
        rows.forEach((r) => { if (r.sector) c[r.sector] = (c[r.sector] || 0) + 1; });
        const all = Object.entries(c).sort((a, b) => b[1] - a[1]), list = all.slice(0, 24);
        if (!list.length) return [{ type: "text", text: `${pre}主榜目前沒有產業資料。` }];
        const body = titleBlock(`${pre}主榜產業分布`, "點一列看該產業前 5 名");
        list.forEach(([k, v]) => body.push(tapBox([txt(k, { size: "sm", flex: 6, color: FG }), colCell(`${v} 檔`, { size: "sm", flex: 2 })], `${pre}產業 ${k}`)));
        if (all.length > list.length) body.push(noteTxt(`只列檔數最多的 ${list.length} 個產業，其他請輸入「${pre}產業 關鍵字」。`));
        return [flex(`${pre}主榜產業分布`, bubble(body))];
      }
      const rows = await db.get(`${S.view}?board=eq.${S.main}&sector=ilike.*${enc(cmd.q)}*&order=rank.asc&limit=5`);
      if (!rows.length) return [{ type: "text", text: `${pre}主榜裡沒有符合「${cmd.q}」的產業。輸入「${pre}產業」看清單。` }];
      return [topCard(rows, rows[0].sector + " 前 5 名")];
    }
    case "raise": {
      const rows = await db.get("fundraises?order=filed_at.desc&limit=6");
      if (!rows.length) return [{ type: "text", text: "還沒有 Reg CF 資料。" }];
      const body = titleBlock("最近的 Reg CF 募資", "申報不等於正在募資，請以平台頁面為準");
      rows.forEach((r) => body.push(rule(), txt(r.issuer || String(r.cik), { weight: "bold", color: FG, margin: "md" }),
        cells([txt(`目標 ${usd(r.target_amount)}`, { size: "xs", flex: 1, color: FG }), txt(`上限 ${usd(r.max_amount)}`, { size: "xs", flex: 1, align: "end", color: FG })]),
        txt(`申報 ${r.filed_at}${r.deadline ? "　截止 " + r.deadline + daysLeft(r.deadline) : ""}`, { size: "xxs", color: MUTE })));
      return [flex("最近的 Reg CF 募資", bubble(body))];
    }
    case "report": {
      const S = mk(cmd.tw), pre = cmd.tw ? "台股" : "";
      const rows = await db.get(`${S.report}?order=as_of.desc,horizon.asc&limit=400`).catch(() => []);
      if (!rows.length) return [{ type: "text", text: `${pre}成績單還沒有資料，要累積 5 個交易日以上。` }];
      const buckets = await db.get(`score_bucket_card?market=eq.${cmd.tw ? "tw" : "us"}&order=as_of.desc&limit=3000`).catch(() => []);
      return [reportCard(rows, buckets, S.bench, pre)];
    }
    case "today": {
      const S = mk(cmd.tw);
      const dates = (await db.get(`${S.scores}?board=eq.${S.main}&rank=eq.1&select=as_of&order=as_of.desc&limit=2`)).map((r) => r.as_of);
      if (!dates.length) return [{ type: "text", text: "還沒有評分資料。" }];
      const cols = "ticker,board,rank,score";
      const [cur, prev] = await Promise.all([
        db.get(`${S.scores}?as_of=eq.${enc(dates[0])}&board=eq.${S.main}&select=${cols}&limit=1000`),
        dates[1] ? db.get(`${S.scores}?as_of=eq.${enc(dates[1])}&board=eq.${S.main}&select=${cols}&limit=1000`) : Promise.resolve([]),
      ]);
      const uid = await db.ownerId();
      const w = (await db.get(`user_watch?user_id=eq.${uid}&select=ticker`)).filter((x) => isTw(x.ticker) === !!cmd.tw);
      let wr = { cur: [], prev: [] };
      if (w.length) {
        const list = w.map((x) => enc(x.ticker)).join(",");
        wr = { cur: await db.get(`${S.scores}?as_of=eq.${enc(dates[0])}&ticker=in.(${list})&select=${cols}`),
               prev: dates[1] ? await db.get(`${S.scores}?as_of=eq.${enc(dates[1])}&ticker=in.(${list})&select=${cols}`) : [] };
      }
      const sm = {};
      let raises = [];
      if (!cmd.tw) { // smart money and Reg CF are US-only
        (await db.get("smart_money?score=gt.0&select=ticker,tags&limit=500")).forEach((r) => { sm[r.ticker] = r; });
        const since = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
        raises = await db.get(`fundraises?filed_at=gte.${since}&form_type=eq.C&select=issuer&limit=6`);
      }
      const secs = todaySections(cur, prev, wr, sm, raises);
      const head = `${dataAge(dates[0], new Date(), !!cmd.tw).label}${dates[1] ? "（對比 " + String(dates[1]).slice(0, 10) + "）" : ""}`;
      return withQuick([todayCard(secs, head, !!cmd.tw)],
        cmd.tw ? [qr("台股週報", "台股週報"), qr("自選", "自選"), qr("台股榜單", "台股"), qr("美股今日", "今日")] : [qr("週報", "週報"), qr("自選", "自選"), qr("榜單", "榜單"), qr("台股今日", "台股今日")]);
    }
    case "week": {
      const S = mk(cmd.tw);
      const rows = await db.get(`${S.view}?board=eq.${S.main}&select=ticker,score,score_7d,as_of&limit=1000`);
      const uid = await db.ownerId();
      const w = new Set((await db.get(`user_watch?user_id=eq.${uid}&select=ticker`)).map((x) => x.ticker).filter((t) => isTw(t) === !!cmd.tw));
      const secs = weekSections(rows, w);
      const age = dataAge(rows[0] && rows[0].as_of, new Date(), !!cmd.tw).label;
      const head = `${cmd.tw ? "台股" : ""}週報（主榜 7 日分數變化）`;
      return withQuick([secs.length ? weekCard(secs, head, age) : { type: "text", text: "還沒有 7 日前的資料可以比。" }],
        cmd.tw ? [qr("台股今日", "台股今日"), qr("自選", "自選"), qr("台股榜單", "台股"), qr("美股週報", "週報")] : [qr("今日", "今日"), qr("自選", "自選"), qr("榜單", "榜單"), qr("台股週報", "台股週報")]);
    }
    case "alert": {
      const uid = await db.ownerId();
      const macro = isMacroTicker(cmd.ticker);
      if (!macro) {
        const ex = await db.get(`${mk(isTw(cmd.ticker)).ent}?ticker=eq.${enc(cmd.ticker)}&select=ticker&limit=1`);
        if (!ex.length) return [{ type: "text", text: `找不到 ${cmd.ticker}，沒有設定。` }];
      }
      const mine = await db.get(`user_alerts?user_id=eq.${uid}&fired_at=is.null&select=id`);
      if (mine.length >= 20) return [{ type: "text", text: "未觸發的提醒已達 20 則上限，先刪一些。" }];
      const same = await db.get(`user_alerts?user_id=eq.${uid}&ticker=eq.${enc(cmd.ticker)}&metric=eq.${cmd.metric}&op=eq.${enc(cmd.op)}&value=eq.${cmd.value}&fired_at=is.null&select=id&limit=1`);
      if (same.length) return [{ type: 'text', text: '相同條件的提醒已存在。' }];
      await db.send("POST", "user_alerts", [{ user_id: uid, ticker: cmd.ticker, metric: cmd.metric, op: cmd.op, value: cmd.value }]);
      if (macro) {
        const mc = MACRO[cmd.ticker];
        return [{ type: "text", text: `已設定：${mc.name} 讀數${cmd.op}${cmd.value}。以每日收盤讀數判斷，成立時放進${mc.tw ? "台股" : "美股"}下一次摘要，只通知一次；非盤中即時提醒。` }];
      }
      return [{ type: "text", text: `已設定：${cmd.ticker} ${cmd.metric === "score" ? "分數" : "排名"}${cmd.op}${cmd.value}。以收盤後更新的分數判斷，條件成立時放進該市場下一次摘要，只通知一次；非盤中即時提醒。` }];
    }
    case "alerts": {
      const uid = await db.ownerId();
      const rows = await db.get(`user_alerts?user_id=eq.${uid}&order=created_at.asc&select=ticker,metric,op,value,fired_at`);
      if (!rows.length) return [{ type: "text", text: "沒有提醒。例：提醒 NRXS 分數>70" }];
      const body = titleBlock("我的提醒", `${rows.filter((r) => !r.fired_at).length} 則待觸發，上限 20 則`);
      rows.forEach((r) => body.push(tapBox([txt(isMacroTicker(r.ticker) ? MACRO[r.ticker].name : r.ticker, { size: "sm", weight: "bold", flex: 3, color: FG }), colCell(`${r.metric === "score" ? "分數" : r.metric === "level" ? "讀數" : "排名"} ${r.op} ${r.value}`, { size: "sm", flex: 4 }),
        colCell(r.fired_at ? "已觸發" : "待觸發", { flex: 3, color: r.fired_at ? MUTE : WARN })], isMacroTicker(r.ticker) ? `提醒 ${MACRO[r.ticker].alias}` : r.ticker)));
      body.push(noteTxt("條件以收盤後更新的分數判斷，成立時放進該市場下一次摘要，只通知一次。刪除請傳「刪提醒 代號」，VIX 類請傳「刪提醒 VIX」。"));
      return [flex("我的提醒", bubble(body))];
    }
    case "delalert": {
      const uid = await db.ownerId();
      await db.send("DELETE", `user_alerts?user_id=eq.${uid}&ticker=eq.${enc(cmd.ticker)}`);
      return [{ type: "text", text: `已刪除 ${isMacroTicker(cmd.ticker) ? MACRO[cmd.ticker].name : cmd.ticker} 的提醒。` }];
    }
    case "dates": {
      const uid = await db.ownerId();
      const cards = await db.get(`research_cards?user_id=eq.${uid}&review_on=not.is.null&status=neq.rejected&select=ticker,market,review_on,status,next_step&order=review_on.asc&limit=100`).catch(() => []);
      return [datesCard(cards)];
    }
    case "notify": {
      const uid = await db.ownerId();
      const p = (await db.get(`line_preferences?user_id=eq.${uid}&select=digest_us,digest_tw&limit=1`).catch(() => []))[0] || {};
      const state = (v) => txt(v === false ? "● 關閉" : "● 開啟", { size: "sm", flex: 2, align: "end", weight: "bold", color: v === false ? MUTE : UP });
      const body = [...titleBlock("通知設定", "LINE 每日摘要"),
        rule(), cells([txt("美股", { size: "md", flex: 3, color: FG }), state(p.digest_us)], { margin: "md" }), cells([txt("台股", { size: "md", flex: 3, color: FG }), state(p.digest_tw)]),
        rule(), noteTxt("每個市場每天最多 1 則，收盤資料更新後才發，沒有新內容就不發。推播固定一天一次，所以沒有另外設安靜時段。", { margin: "none" }),
        noteTxt("關閉期間成立的提醒會保留，重新開啟後的下一次摘要才通知。若有設定 Telegram，關閉 LINE 後仍會送到 Telegram。"),
        noteTxt("查詢和回覆不受影響。")];
      const foot = [footBtn(p.digest_us === false ? "開啟美股通知" : "關閉美股通知", (p.digest_us === false ? "開啟" : "關閉") + "美股通知"),
        footBtn(p.digest_tw === false ? "開啟台股通知" : "關閉台股通知", (p.digest_tw === false ? "開啟" : "關閉") + "台股通知")];
      return [flex("通知設定", bubble(body, foot))];
    }
    case "setnotify": {
      const uid = await db.ownerId();
      const col = cmd.tw ? "digest_tw" : "digest_us", name = cmd.tw ? "台股" : "美股";
      await db.send("POST", "line_preferences?on_conflict=user_id", { user_id: uid, [col]: cmd.on, updated_at: ctx.eventTime || new Date().toISOString() }, "resolution=merge-duplicates,return=minimal");
      return withQuick([{ type: "text", text: cmd.on ? `已開啟${name}每日摘要，下一次收盤資料更新後會推播。` : `已關閉${name}每日摘要（LINE）。成立的提醒會保留，重新開啟後再通知。` }], [qr("通知設定", "通知設定")]);
    }
    case "quota": return [{ type: "text", text: await ctx.quota() }];
    case "menu": return [{ type: "text", text: await ctx.setupMenu() }];
    default: {
      const found = cmd.cmd === "unknown" ? await findByName(db, cmd.text) : null;
      if (found) return found;
      const sug = suggest(cmd.text);
      return sug.length
        ? withQuick([{ type: "text", text: "看不懂「" + String(cmd.text || "").slice(0, 30) + "」。你是不是要：" }], sug.map((w) => qr(w, w)))
        : withQuick([{ type: "text", text: "看不懂「" + String(cmd.text || "").slice(0, 30) + "」。輸入股票代號，或點下方按鈕。" }], [...MAIN_QUICK.slice(0, 5), qr("說明", "說明")]);
    }
  }
}

// ── LINE plumbing ───────────────────────────────────────────────────────────
export async function verifySignature(body, signature, secret) {
  if (!secret || !signature) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  let bin = ""; mac.forEach((b) => (bin += String.fromCharCode(b)));
  const expect = btoa(bin);
  if (expect.length !== signature.length) return false;
  let diff = 0; for (let i = 0; i < expect.length; i++) diff |= expect.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

export const TIMEOUT_MS = 8000; // reply tokens last ~1 minute; answer within 8s or say so
const TIMEOUT = Symbol("timeout");
const WRITE_CMDS = new Set(["add", "del", "note", "clearnote", "alert", "delalert", "menu", "setnotify", "setpreference", "remember", "forgetpreferences"]);
export const timeoutText = (cmd) => WRITE_CMDS.has(cmd.cmd)
  ? "資料庫回應太慢（超過 8 秒）。這個操作可能已完成，請用「自選」、「我的筆記」、「提醒清單」或「我的設定」確認。"
  : "資料庫回應太慢（超過 8 秒），可能剛從休眠醒來。請再輸入一次。";
function withTimeout(p, ms) {
  p.catch(() => {}); // a late failure after the timeout must not become an unhandled rejection
  let t;
  const to = new Promise((res) => { t = setTimeout(() => res(TIMEOUT), ms); });
  return Promise.race([p, to]).finally(() => clearTimeout(t));
}

async function quotaText(fetchFn) {
  const h = { Authorization: "Bearer " + env("LINE_CHANNEL_TOKEN") };
  try {
    const [q, u] = await Promise.all([fetchFn("https://api.line.me/v2/bot/message/quota", { headers: h }), fetchFn("https://api.line.me/v2/bot/message/quota/consumption", { headers: h })]);
    if (!q.ok || !u.ok) return "查不到額度（" + q.status + "/" + u.status + "）。";
    const qj = await q.json(), uj = await u.json();
    return `本月推播用量：${uj.totalUsage} / ${qj.type === "limited" ? qj.value : "依帳號方案"}\n回覆訊息不計入。台、美股分時摘要；推播上限 ${env('LINE_MONTHLY_CAP') || '100'} 則。`;
  } catch (e) { return "查額度失敗：" + String(e).slice(0, 80); }
}

async function setupMenu(fetchFn) {
  const dash = env('DASHBOARD_URL');
  if (!dash) return '缺少 DASHBOARD_URL，無法取得選單圖片。';
  try {
    const images = {};
    for (const [key, market] of Object.entries(menuConfig.markets)) {
      const res = await fetchFn(dash.replace(/\/?$/, '/') + market.image + '?v=' + menuConfig.version,
        { signal: AbortSignal.timeout(7500) });
      if (!res.ok) throw new Error('找不到選單圖片（HTTP ' + res.status + '）');
      images[key] = new Uint8Array(await res.arrayBuffer());
    }
    await syncRichMenus(fetchFn, { token: env('LINE_CHANNEL_TOKEN'), owner: env('LINE_USER_ID'), images });
    return '研究助理選單已更新（美股／台股）。現在可直接點「個股解讀」與「我的筆記」。';
  } catch (error) { return '選單更新失敗：' + error.message; }
}

export async function handle(req, fetchFn = fetch) {
  if (req.method !== "POST") return new Response("ok");
  const body = await req.text();
  if (!(await verifySignature(body, req.headers.get("x-line-signature"), env("LINE_CHANNEL_SECRET")))) return new Response("bad signature", { status: 401 });
  const owner = env("LINE_USER_ID");
  let payload; try { payload = JSON.parse(body); } catch { return new Response("ok"); }
  const db = makeDb(fetchFn);
  let retryNeeded = false;
  for (const ev of payload.events || []) {
    if (!owner || ev.source?.userId !== owner || ev.source?.type !== 'user') continue;
    const menu = ev.type === 'postback' && /^menu=(us|tw)$/.exec(ev.postback?.data || '');
    if (!menu && (ev.type !== 'message' || ev.message?.type !== 'text')) continue;
    if (!ev.webhookEventId) continue;
    const attempt=crypto.randomUUID(), args={p_event_id:ev.webhookEventId,p_attempt:attempt};
    try {
      const claim=await db.rpc('begin_line_event',args);
      if (claim.action==='done') continue;
      if (claim.action==='busy') { retryNeeded=true; continue; }
      let out=claim.messages || [], executing={cmd:'unknown'}, issue=null, timedOut=false;
      if (claim.action==='execute') {
        const task=async()=>{
          const uid=await db.ownerId();
          const [sessions,prefs]=await Promise.all([
            db.get(`line_sessions?user_id=eq.${uid}&limit=1`),
            db.get(`line_preferences?user_id=eq.${uid}&limit=1`),
          ]);
          if (timedOut) return [];
          const session=sessionWithPreferences(sessions[0],prefs[0]);
          const cmd=menu?{cmd:'market',tw:menu[1]==='tw'}:await resolveInput(ev.message.text,parseCommand,db,session,ALIASES);
          if (timedOut) return [];
          executing=cmd;
          const eventTime=new Date(ev.timestamp || Date.now()).toISOString();
          const result=menu?[]:await run(cmd,db,{fetchFn,eventTime,
            setupMenu:()=>setupMenu(fetchFn),quota:()=>quotaText(fetchFn),
            waitUntil:typeof EdgeRuntime!=='undefined'?(p)=>EdgeRuntime.waitUntil(p):undefined});
          if (!timedOut) await db.send('POST','line_sessions?on_conflict=user_id',
            {user_id:uid,...nextSession(session,cmd),updated_at:eventTime},'resolution=merge-duplicates,return=minimal');
          return result;
        };
        try {
          out=await withTimeout(task(),TIMEOUT_MS);
          if (out===TIMEOUT) {timedOut=true;issue='operation_timeout';out=menu?[]:[{type:'text',text:timeoutText(executing)}];}
        } catch (_) {
          issue='operation_failed';
          out=menu?[]:[{type:'text',text:WRITE_CMDS.has(executing.cmd)?'操作中斷，可能已完成。請先查看自選、筆記、提醒清單或我的設定。':'查詢失敗，稍後再試。輸入「系統狀態」可查異常。'}];
        }
        const prepared=await db.rpc('prepare_line_reply',{...args,p_messages:durableReply(executing,out),p_error:issue});
        if (!prepared) {retryNeeded=true;continue;}
      } else if (claim.action!=='reply') throw new Error('invalid event claim');
      const result=out.length?await reply(fetchFn,env('LINE_CHANNEL_TOKEN'),ev.replyToken,out):{status:issue?'failed':'replied',error:issue};
      if (result.error || issue) console.error('line_event',JSON.stringify({event:ev.webhookEventId,code:result.error || issue}));
      const saved=await db.rpc('finish_line_reply',{...args,p_status:result.status,p_error:result.error});
      if (!saved || result.status==='retry') retryNeeded=true;
    } catch (_) {
      // Failed persistence must never acknowledge an event or re-run its operation.
      console.error('line_event',JSON.stringify({event:ev.webhookEventId,code:'event_storage_unavailable'}));
      retryNeeded=true;
    }
  }
  return new Response(retryNeeded?'retry pending':'ok',{status:retryNeeded?503:200});
}

if (typeof Deno !== "undefined" && Deno.serve) Deno.serve((req) => handle(req));
