// What the owner typed → {cmd, …}. Also the words for "did you mean".
// 市場情緒指標的提醒（數值來自 macro_series，沒有股票代號）
export const MACRO = { "^VIX": { id: "vix", name: "VIX", alias: "VIX", opts: [">25", ">30"], tw: false },
  "^TWVIX": { id: "tw_vix", name: "台灣 VIX", alias: "台灣VIX", opts: [">20", ">25"], tw: true },
  "^FNG": { id: "crypto_fng", name: "加密貨幣恐慌貪婪", alias: "FNG", opts: ["<25", ">75"], tw: false } };
const MACRO_ALIAS = "台灣\\s*VIX|台指\\s*VIX|TWVIX|加密貨幣恐慌貪婪|加密恐慌貪婪|恐慌貪婪|FNG|VIX";
export const macroTicker = (s) => {
  const x = String(s).replace(/\s+/g, "").toUpperCase();
  if (/^(台灣|台指)VIX$|^TWVIX$/.test(x)) return "^TWVIX";
  return /VIX$/.test(x) ? "^VIX" : "^FNG";
};
export const isMacroTicker = (t) => Object.prototype.hasOwnProperty.call(MACRO, t);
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

