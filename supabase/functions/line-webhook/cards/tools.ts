// Tools and settings: 說明、工具箱、重要日期、提醒、通知、筆記、設定、額度、狀態、網頁登入.
import { taipeiDay, taipeiTime, diffDays } from '../format.ts';
import { MACRO, isMacroTicker } from '../commands.ts';
import { T, txt, note, rule, cells, stack, heading, row, metric, meter, tiles, card, page, linkButton, mainButton, webButton } from '../ui.ts';

const HELP = [
  ["查股票", [["個股卡片", "NRXS 或 2330"], ["用名稱找", "輝達、台積電"], ["兩檔並排", "比較 NRXS ACOG"], ["評分重點", "解讀 2330"]], [["個股解讀", "個股解讀"]]],
  ["每天看", [["翻頁", "榜單 2、台股 2"], ["看產業", "台股產業 半導體"]], [["美股今日", "今日"], ["台股今日", "台股今日"], ["美股週報", "週報"], ["台股週報", "台股週報"], ["美股大戶", "大戶"], ["台股法人", "台股法人"]]],
  ["自選與提醒", [["加自選（可多檔）", "加 NRXS 2330"], ["移除", "刪 NRXS"], ["寫筆記", "筆記 2330 內容"], ["股票提醒", "提醒 NRXS 分數>70"], ["情緒提醒", "提醒 VIX>30"], ["刪提醒", "刪提醒 NRXS"]], [["提醒清單", "提醒清單"], ["通知設定", "通知設定"]]],
  ["研究與設定", [["研究單檔", "研究 2330"], ["預設市場", "預設台股"], ["重設對話", "新話題"]], [["研究雷達", "研究雷達"], ["我的研究", "我的研究"], ["重要日期", "重要日期"], ["市場溫度", "市場溫度"], ["我的設定", "我的設定"], ["系統狀態", "系統狀態"]]],
];
export function helpCard() {
  return card("使用說明：查股票、每天看、自選與提醒、研究與設定", HELP.map(([title, examples, taps], i) => page({ title, sub: `使用說明 ${i + 1} / ${HELP.length} · 查詢都免費`, body: [rule(),
    ...examples.map(([what, how]) => cells([txt(what, { size: "xs", flex: 4, color: T.muted }), txt(how, { flex: 6 })], { margin: "md" })), txt("直接點", { size: "xs", color: T.muted, margin: "lg" }), ...tiles(taps)] })));
}

// 選單上已經有的（今日、榜單、自選、解讀、筆記）不重複放。
export function moreCard(dash, oneTime = false, tw = false) {
  const group = (title, list) => [heading(title), ...tiles(list)];
  return card("更多功能", page({ title: `${tw ? "台股" : "美股"}工具箱`, body: [
    ...group("看市場", [["每週變化", tw ? "台股週報" : "美股 週報"], [tw ? "法人動向" : "大戶動向", tw ? "台股法人" : "美股 大戶"],
      ["產業分布", tw ? "台股產業" : "產業"], ["成績單", tw ? "台股成績單" : "成績單"], ["市場溫度", "市場溫度"], tw ? ["成長估值", "台股成長估值"] : ["未上市募資", "募資"]]),
    ...group("做研究", [["研究雷達", tw ? "台股研究雷達" : "美股研究雷達"], ["我的研究", tw ? "台股我的研究" : "美股我的研究"], ["重要日期", "重要日期"], ["記住這檔", "記住這檔"]]),
    ...group("提醒與設定", [["提醒清單", "提醒清單"], ["通知設定", "通知設定"], ["我的設定", "我的設定"], ["推播額度", "額度"], ["系統狀態", "系統狀態"], ["使用說明", "說明"]]),
    oneTime && note("儀表板按鈕免登入，1 小時內有效、只能用一次。")], foot: dash ? [webButton()] : null }));
}

// ── important dates: research-card review dates + the Taiwan monthly-revenue deadline ──
// Listed Taiwan companies must publish last month's revenue by the 10th. US earnings dates are not in this
// project's free data, so the card says so instead of guessing.
export function nextRevenueDeadline(todayStr) {
  const [y, m, d] = todayStr.split("-").map(Number);
  const mk = (yy, mm) => `${yy}-${String(mm).padStart(2, "0")}-10`;
  if (d <= 10) return mk(y, m);
  return m === 12 ? mk(y + 1, 1) : mk(y, m + 1);
}
export function datesModel(cards, now = Date.now()) {
  const today = taipeiDay(now);
  const rows = (cards || []).filter((c) => c.review_on && c.status !== "rejected")
    .map((c) => ({ ticker: c.ticker, date: String(c.review_on).slice(0, 10), next: c.next_step ? String(c.next_step).replace(/\s+/g, " ").slice(0, 30) : "", left: diffDays(today, String(c.review_on).slice(0, 10)) }))
    .sort((a, b) => a.left - b.left);
  const deadline = nextRevenueDeadline(today);
  const groups = [["研究卡已逾期複查", T.down, rows.filter((r) => r.left < 0)], ["7 天內要複查", T.warn, rows.filter((r) => r.left >= 0 && r.left <= 7)], ["30 天內要複查", T.accent, rows.filter((r) => r.left > 7 && r.left <= 30)]]
    .filter(([, , l]) => l.length).map(([title, tone, items]) => ({ title, tone, items: items.slice(0, 8) }));
  return { today, deadline, toDeadline: diffDays(today, deadline), groups, hasCards: rows.length > 0 };
}
const leftText = (n) => (n < 0 ? `已逾期 ${-n} 天` : n === 0 ? "今天" : `${n} 天後`);
const EMPTY_DATES = (m) => (m.hasCards ? "30 天內沒有要複查的研究卡。" : "研究卡還沒有設複查日。在儀表板的研究卡填「複查日」就會列在這裡。");
export function datesCard(cards, now = Date.now()) {
  const m = datesModel(cards, now), left = m.toDeadline === 0 ? "今天" : `${m.toDeadline} 天後`;
  const n = m.groups.filter((g) => g.tone !== T.accent).reduce((a, g) => a + g.items.length, 0);
  return card("重要日期", page({ title: "重要日期", sub: `台北時間 ${m.today}`, lead: n ? `${n} 張研究卡該複查了` : `下一個日期：台股月營收，${left}`, body: [
    heading("台股月營收"), row({ title: "下一個公布期限", sub: "上市櫃公司每月 10 日前公布上月營收", value: m.deadline, hint: left, hintColor: m.toDeadline <= 3 ? T.warn : T.muted }),
    ...m.groups.flatMap((g) => [heading(g.title, g.tone), ...g.items.map((r) => row({ title: r.ticker, sub: r.next ? "下一步：" + r.next : "", value: leftText(r.left), color: g.tone === T.accent ? T.ink : g.tone, hint: r.date, tap: r.ticker }))]),
    ...(m.groups.length ? [] : [heading("研究卡複查"), txt(EMPTY_DATES(m), { color: T.body })]),
    rule(), note("美股財報日沒有免費、穩定的來源，這裡不列。")] }));
}

// ── alerts ──
export const conditionText = (r) => `${r.metric === "score" ? "分數" : r.metric === "level" ? "讀數" : "排名"} ${r.op} ${r.value}`;
const alertName = (t) => (isMacroTicker(t) ? MACRO[t].name : t);
export function alertsCard(rows) {
  const open = rows.filter((r) => !r.fired_at).length;
  return card(`我的提醒：${open} 則待觸發`, page({ title: "我的提醒", sub: `${open} 則待觸發，上限 20 則`, body: [
    ...rows.map((r) => row({ title: alertName(r.ticker), sub: conditionText(r), value: r.fired_at ? "已觸發" : "待觸發", color: r.fired_at ? T.muted : T.warn, tap: isMacroTicker(r.ticker) ? `提醒 ${MACRO[r.ticker].alias}` : r.ticker })),
    rule(), note("收盤更新後判斷，成立時放進下一次每日摘要，只通知一次。"), note("刪除請傳「刪提醒 代號」，例如「刪提醒 VIX」。", { margin: "sm" })] }));
}
/** options: [[label, command], …] */
export function alertMenuCard(title, now, options, example) {
  return card(`${title}：${now}`, page({ title, lead: now, body: [txt("點一個條件就設定好", { size: "xs", color: T.muted, margin: "lg" }), ...tiles(options), note(`也可以自己輸入，例如：${example}`)] }));
}

// ── settings and status ──
export function notifyCard(p) {
  const state = (name, v) => row({ title: name, value: v === false ? "● 關閉" : "● 開啟", color: v === false ? T.muted : T.up });
  const flip = (name, v) => mainButton(`${v === false ? "開啟" : "關閉"}${name}通知`, `${v === false ? "開啟" : "關閉"}${name}通知`);
  return card("通知設定", page({ title: "通知設定", sub: "LINE 每日摘要", body: [state("美股", p.digest_us), state("台股", p.digest_tw), rule(),
    note("每個市場每天最多 1 則，收盤後有新內容才發。"), note("關閉時成立的提醒會保留，重新開啟後再通知。Telegram 不受影響。", { margin: "sm" })], foot: [flip("美股", p.digest_us), flip("台股", p.digest_tw)] }));
}
export function preferencesCard(p) {
  return card("我的設定", page({ title: "我的設定", sub: "隔 24 小時沒用，會從這裡開始", body: [metric("預設市場", p.market === "tw" ? "台股" : "美股"), metric("記住的股票", p.focus_ticker || "未設定"),
    rule(), note("只保存你設定的市場與股票，不保存對話，也不送給 AI。")] }));
}
// 20 messages of the plan stay unused, like LINE_RESERVE in crawler/digest.py
export function quotaCard({ used, limit, cap }) {
  const top = Math.min(cap, limit == null ? cap : Math.max(0, limit - 20)), left = Math.max(0, top - used);
  return card(`本月還能推播 ${left} 則`, page({ title: "推播額度", lead: `本月還能推播 ${left} 則`, body: [meter("已用", used / Math.max(1, top) * 100, T.button, `${used} / ${top}`),
    rule(), metric("LINE 方案額度", limit == null ? "依帳號方案" : `${limit} 則`), metric("自己設的上限", `${cap} 則`), note("查詢和回覆不計入額度。")] }));
}
const STATUS = { replied: "已回覆", retry: "回覆待重試", failed: "失敗，需確認", pending: "待送出", sent: "已送達 LINE", skipped: "額度限制，未發送", unknown: "額度暫時查不到", expired: "超過重試時間" };
export function statusCard(events, deliveries) {
  const line = (time, name, code, bad) => row({ title: name, sub: code || "", value: taipeiTime(time), color: bad ? T.warn : T.muted });
  return card("系統狀態", page({ title: "系統狀態", sub: "台北時間", lead: events.length ? `最近 7 天有 ${events.length === 5 ? "5 筆以上" : events.length + " 筆"}異常` : "最近 7 天沒有異常", body: [
    ...(events.length ? [heading("回覆異常", T.warn), ...events.map((r) => line(r.updated_at, STATUS[r.status] || r.status, r.error_code, true))] : []),
    heading("最近推播"), ...(deliveries.length ? deliveries.map((r) => line(r.attempted_at || r.sent_at, r.sent_at ? "已送達 LINE" : STATUS[r.status] || r.status, r.last_error, !r.sent_at)) : [note("還沒有推播紀錄。")]),
    rule(), note("送達 LINE 不代表已讀。")] }));
}

// ── notes ──
export function notesCard(rows, q = "") {
  return card(q ? `筆記：${q}` : "我的筆記", page({ title: q ? `筆記：${q}` : "我的筆記", sub: "最近 10 筆 · 點一則看全文", body: rows.flatMap((r) => [rule(), stack([
    cells([txt(r.ticker, { weight: "bold", flex: 4 }), txt(String(r.updated_at || "—").slice(0, 10), { flex: 3, size: "xs", align: "end", color: T.muted })], { margin: "none" }),
    txt(r.note.slice(0, 200), { size: "xs", color: T.body, maxLines: 3 })], { margin: "lg", action: { type: "message", label: r.ticker, text: "讀筆記 " + r.ticker } })]) }));
}
export function noteCard(ticker, text) {
  return card(`${ticker} 筆記`, page({ title: `${ticker} 筆記`, body: [txt(text || "還沒有記錄。", { margin: "lg", color: text ? T.ink : T.muted }), rule(), note(`輸入「筆記 ${ticker} 內容」會取代這則筆記。`)] }));
}

export function loginCard(url, ticker) {
  return card("開啟儀表板", page({ title: ticker ? `在儀表板開啟 ${ticker}` : "開啟儀表板", body: [note("點「直接開啟」就會登入，不用收信。連結 1 小時內有效、只能用一次。")], foot: [linkButton(url, "直接開啟"), webButton(ticker, "重新產生連結")] }));
}
