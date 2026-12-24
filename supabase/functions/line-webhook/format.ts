// Numbers, dates, markets and Chinese labels. No LINE objects here.
export const TAGS = { insider_cluster: "內部人群買", insider_buy: "內部人買進", activist_13d: "13D 積極持有", new_5pct: "新增 5% 持有人" };
// Shown to raise the chance of a big fall (crawler/tags.py keeps the record). The only tags that get a colour.
export const RISK_TAGS = ["overheated", "weakening", "short_runway", "deep_loss"];
export const FLAGS = { overheated: "過熱", weakening: "轉弱", short_runway: "現金撐不久", deep_loss: "虧損嚴重", high_debt: "高負債", dilution: "稀釋", thin_volume: "成交量薄",
  micro_cap: "微型股", crowded: "擁擠", data_thin: "資料不足", high_pledge: "董監設質高", insider_selling: "內部人申報轉讓",
  stale_fundamentals: "基本面待更新", revenue_history_short: "營收歷史待補", stale_revenue: "營收月份過期" };
// Neutral facts: shown in grey, never under 大跌風險.
export const SIGNALS = { inst_buy: "法人買超", trust_buy: "投信連買", rev_high: "營收創高", multi_signal: "多訊號共振" };
export const splitFlags = (flags) => {
  const f = flags || [], name = (x) => FLAGS[x] || SIGNALS[x] || x;
  return { high: f.filter((x) => RISK_TAGS.includes(x)).map(name), signals: f.filter((x) => SIGNALS[x]).map(name), risks: f.filter((x) => !SIGNALS[x] && !RISK_TAGS.includes(x)).map(name) };
};
export const tagNames = (tags) => (tags || []).map((t) => TAGS[t] || t);

export const usd = (n) => {
  if (n == null || isNaN(n)) return "—";
  const a = Math.abs(n);
  return (n < 0 ? "-" : "") + "$" + (a >= 1e9 ? (a / 1e9).toFixed(2) + "B" : a >= 1e6 ? (a / 1e6).toFixed(1) + "M" : a >= 1e3 ? (a / 1e3).toFixed(0) + "K" : a.toFixed(0));
};
export const spct = (n, d = 1) => (n == null || isNaN(n) ? "—" : (n > 0 ? "+" : "") + (n * 100).toFixed(d) + "%");
export const pct = (n, sign = true) => (n == null || isNaN(n) ? "—" : (sign && n > 0 ? "+" : "") + (n * 100).toFixed(0) + "%");
export const num = (n, d = 1) => (n == null || isNaN(n) ? "—" : Number(n).toFixed(d));
// Taiwan dollars: 1.2 兆 / 350 億 / 980 萬
export const twd = (n) => {
  if (n == null || isNaN(n)) return "—";
  const a = Math.abs(n), sg = n < 0 ? "-" : "";
  return sg + (a >= 1e12 ? (a / 1e12).toFixed(2) + " 兆" : a >= 1e8 ? (a / 1e8).toFixed(a >= 1e10 ? 0 : 1) + " 億" : a >= 1e4 ? (a / 1e4).toFixed(0) + " 萬" : a.toFixed(0));
};

// ── markets: US tickers are letters, Taiwan codes are 4–6 digits (+ optional letter) ──
export const isTw = (t) => /^\d{4,6}[A-Z]?$/.test(String(t || "").toUpperCase());
const MK = {
  us: { view: "latest_board", scores: "scores", ent: "entities", main: "main", tenure: "board_tenure", label: "美股", report: "report_card", bench: "SPY" },
  tw: { view: "tw_latest_board", scores: "tw_scores", ent: "tw_entities", main: "tw_main", tenure: "tw_board_tenure", label: "台股", report: "tw_report_card", bench: "大盤" },
};
export const mk = (tw) => (tw ? MK.tw : MK.us);
export const EXCH = { TWSE: "上市", TPEx: "上櫃", TPEX: "上櫃" };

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

export const pctFine = (v) => (v == null || !isFinite(v) ? "—" : (v > 0 ? "+" : "") + (v * 100).toFixed(1) + "%");
export const daysLeft = (d, now = Date.now()) => {
  const n = Math.ceil((Date.parse(d) - now) / 86400000);
  return isNaN(n) ? "" : n < 0 ? "（已截止）" : n === 0 ? "（今天）" : `（剩 ${n} 天）`;
};

// Why did the score move? score = 100 × geomean(成長, 驗證, 進場) × (1 − 0.6 × 擁擠), so the move splits exactly into

const DAY = 86400000;
export const ymd = (t) => new Date(t).toISOString().slice(0, 10);
export const diffDays = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY);
export const taipeiDay = (now = Date.now()) => ymd(Number(now) + 8 * 3600000);
// 12/24 11:18 in Taipei, from a UTC timestamp
export const taipeiTime = (iso) => { const t = Date.parse(iso); if (isNaN(t)) return "時間未知"; const x = new Date(t + 8 * 3600000).toISOString(); return `${Number(x.slice(5, 7))}/${Number(x.slice(8, 10))} ${x.slice(11, 16)}`; };
export const md = (d) => `${Number(String(d).slice(5, 7))}/${Number(String(d).slice(8, 10))}`;

// ── time on the main board (views board_tenure / tw_board_tenure) ──
export const LEFT_WHY = { no_data: "當天沒有評分資料", data: "財報或營收資料不足", price: "股價低於門檻", volume: "成交值低於門檻", cap_low: "市值低於門檻", cap_high: "市值超過上限", score: "分數下降", outranked: "名次被其他股票擠下", other: "原因不明" };
const DRIVER = { growth: "成長", validated: "驗證", accessibility: "進場", attention: "擁擠上升" };
/** One line for the stock card, or null when there is no row or it belongs to another day's board. */
export function tenureText(x, s) {
  if (!x || String(x.as_of).slice(0, 10) !== String(s.as_of).slice(0, 10) || x.on_board !== /main$/.test(s.board || "")) return null;
  const run = `${x.capped ? "至少 " : ""}${x.days} 個交易日`;
  if (x.on_board) return `連續在榜 ${run}（${md(x.since)} 起）`;
  const why = (LEFT_WHY[x.reason] || LEFT_WHY.other) + (x.reason === "score" && DRIVER[x.driver] ? `，主要是${DRIVER[x.driver]}` : "");
  return `${md(x.left_on)} 離開主榜：${why}（之前連續在榜 ${run}）`;
}
