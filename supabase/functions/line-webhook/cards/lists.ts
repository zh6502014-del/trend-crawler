// Lists of stocks: 榜單、自選、大戶、法人、產業、募資.
import { pct, spct, num, usd, tagNames, daysLeft } from '../format.ts';
import { T, toneOf, txt, note, rule, cells, row, metric, chipBlock, card, page } from '../ui.ts';
import { dateLine, change7, arrow, nameOf } from './shared.ts';

const NOT_SCORED = "參考線索，不計入分數";

export function topCard(rows, title) {
  const tw = String(rows[0]?.board || "").startsWith("tw");
  return card(title, page({ title, sub: "右邊是分數與 7 日變化 · 點一列看個股", body: [
    ...rows.map((r) => { const d = arrow(change7(r)); return row({ lead: String(r.rank ?? "—"), title: tw ? nameOf(r) : r.ticker,
      sub: [tw ? "" : (r.name || "").slice(0, 24), r.rev_yoy != null ? "營收 " + pct(r.rev_yoy) : ""].filter(Boolean).join(" · "),
      value: num(r.score), hint: d, hintColor: toneOf(change7(r)), tap: r.ticker }); }),
    rows[0]?.as_of && dateLine(rows[0].as_of, tw)] }));
}

export function smartListCard(rows) {
  return card(`大戶訊號 ${rows.length} 檔`, page({ title: "大戶訊號", sub: `內部人與大股東申報 · ${NOT_SCORED}`, body:
    rows.map((r) => row({ title: r.ticker, sub: tagNames(r.tags).join("、"), value: num(r.score, 0), hint: "訊號分數", tap: r.ticker })) }));
}
export function smartCard(r) {
  return card(`${r.ticker} 大戶訊號：${tagNames(r.tags).join("、")}`, page({ title: `${r.ticker} 大戶訊號`, sub: NOT_SCORED, body: [
    ...chipBlock("最近的申報", tagNames(r.tags), T.body), metric("訊號分數", num(r.score, 0))] }));
}

/** 法人 for one Taiwan stock. */
export function flowsLead(r) {
  const a = r.inst_5d, b = r.inst_20d;
  if (b == null) return "沒有法人買賣超資料（只提供上櫃股）";
  if (a != null && a * b < 0) return a > 0 ? "近 5 日由賣轉買" : "近 5 日由買轉賣";
  return Math.abs(b) < 0.005 ? "法人近 20 日幾乎沒有動作" : `法人近 20 日${b > 0 ? "買超" : "賣超"}`;
}
export function flowsCard(r) {
  const line = (label, v, o = {}) => (v != null ? metric(label, spct(v), { color: toneOf(v), ...o }) : null);
  return card(`${r.ticker} ${r.name || ""} 法人動向：${flowsLead(r)}`, page({ title: `${nameOf(r)} 法人動向`, sub: "買賣超佔成交量", lead: flowsLead(r), body: [
    rule(), line("三大法人 5 日", r.inst_5d, { strong: true }), line("三大法人 20 日", r.inst_20d, { strong: true }), line("外資 20 日", r.foreign_20d), line("投信 20 日", r.trust_20d),
    r.pledge_ratio != null && metric("董監設質", (r.pledge_ratio * 100).toFixed(0) + "%" + (r.pledge_ratio >= 0.3 ? "（偏高）" : ""), r.pledge_ratio >= 0.3 ? { color: T.down } : {}),
    (r.flags || []).includes("insider_selling") && note("內部人近期申報轉讓持股。", { color: T.warn }),
    r.as_of && dateLine(r.as_of, true), note(NOT_SCORED + "。", { margin: "sm" })] }));
}
export function flowsListCard(rows) {
  return card("台股法人買超", page({ title: "台股法人買超", sub: `上櫃主榜 · 三大法人 20 日買超佔成交量 · ${NOT_SCORED}`, body: [
    ...rows.map((r) => row({ title: nameOf(r, 8), sub: `外資 ${spct(r.foreign_20d)} · 投信 ${spct(r.trust_20d)}`, value: spct(r.inst_20d), color: toneOf(r.inst_20d), tap: r.ticker })),
    dateLine(rows[0].as_of, true)] }));
}

export function industryCard(list, total, pre = "") {
  return card(`${pre}主榜產業分布`, page({ title: `${pre}主榜產業分布`, sub: "點一列看該產業前 5 名", body: [
    ...list.map(([k, v]) => cells([txt(k, { flex: 6 }), txt(`${v} 檔`, { flex: 2, align: "end", weight: "bold" })], { margin: "md", action: { type: "message", label: k.slice(0, 20), text: `${pre}產業 ${k}` } })),
    total > list.length && note(`只列檔數最多的 ${list.length} 個，其他請輸入「${pre}產業 關鍵字」。`)] }));
}

export function raiseCard(rows) {
  return card("最近的 Reg CF 募資", page({ title: "最近的 Reg CF 募資", sub: "申報不等於正在募資，請以平台頁面為準", body:
    rows.flatMap((r) => [rule(), txt(r.issuer || String(r.cik), { weight: "bold", margin: "lg" }), metric("目標", usd(r.target_amount)), metric("上限", usd(r.max_amount)),
      note(`申報 ${r.filed_at}${r.deadline ? "　截止 " + r.deadline + daysLeft(r.deadline) : ""}`, { margin: "sm" })]) }));
}
