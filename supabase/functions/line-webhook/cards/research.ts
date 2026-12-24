// 研究雷達、成長估值、我的研究、研究單檔.
import { taipeiDay } from '../format.ts';
import { T, txt, note, rule, row, metric, chipBlock, define, stack, cells, card, page } from '../ui.ts';
import { nameOf } from './shared.ts';

const TONE = { priority: T.up, risk: T.down, incomplete: T.warn, observe: T.accent };

export function radarCard(prefix, label, category, total, shown) {
  return card(`${prefix}研究雷達：${label} ${total} 檔`, page({ title: `${prefix}研究雷達`, sub: "範圍：主榜前 500 檔", lead: total ? `${label} ${total} 檔${total > shown.length ? `，先列 ${shown.length} 檔` : ""}` : `目前沒有「${label}」的股票`, body: [
    ...shown.map(({ d, a }) => row({ title: nameOf(d), sub: [...a.clues.map((c) => c.title), ...a.concerns, ...a.gaps].slice(0, 3).join("、") || "待觀察", tap: "研究 " + d.ticker })),
    rule(), note(category === "priority" ? "至少兩項線索，而且沒有已標記的風險或資料缺口。門檻還沒用報酬驗證過。" : "分類門檻還沒用報酬驗證過。"), note("下方按鈕可切換其他分類。", { margin: "sm" })] }));
}
export function valueCard(rows, labels, hasData) {
  return card("台股成長估值", page({ title: "台股成長估值", sub: "主榜中成長與相對估值都 ≥60，便宜的排前面", lead: rows.length ? `${rows.length} 檔符合` : hasData ? "目前沒有符合門檻的股票" : "目前缺少相對估值資料，待更新後再試", body: [
    ...rows.map(({ r, bucket }) => row({ title: nameOf(r), sub: `成長 ${r.growth.toFixed(0)} · ${labels[bucket]}`, value: r.rel_val.toFixed(0), hint: "相對估值", tap: "研究 " + r.ticker })),
    rule(), note("相對估值是和這批股票相比，不是絕對低估，也不是合理股價。")] }));
}
export function researchCard(d, a, label) {
  return card(`${d.ticker} ${label}`, page({ title: nameOf(d), sub: `研究重點 · 資料截至 ${d.as_of || "未知"}`, lead: label, body: [
    rule(), ...(a.clues.length ? a.clues.flatMap((c) => define(c.title, c.detail)) : [note("目前沒有達到門檻的線索。")]),
    ...chipBlock("風險", a.concerns, T.down), ...chipBlock("資料缺口", a.gaps, T.warn), rule(), ...define("下一步", a.next), note("研究線索不代表買進建議。")] }));
}
export function myResearchCard(prefix, rows, statuses, now = taipeiDay()) {
  const due = rows.filter((r) => r.status !== "rejected" && r.review_on && r.review_on <= now).length;
  return card(`${prefix}我的研究 ${rows.length} 張`, page({ title: `${prefix}我的研究`, sub: `最近要驗證的 ${rows.length} 張 · 點一張開啟`, lead: due ? `${due} 張已到驗證日期` : "沒有到期的研究", body:
    rows.flatMap((r) => { const late = r.status !== "rejected" && r.review_on && r.review_on <= now; return [rule(), stack([
      cells([txt(r.ticker, { weight: "bold", flex: 3 }), txt(statuses[r.status] || "研究中", { size: "xs", flex: 3, align: "end", color: T.muted })], { margin: "none" }),
      ...(r.review_on ? [txt(`${late ? "已到驗證日期" : "驗證日期"} ${r.review_on}`, { size: "xs", color: late ? T.warn : T.muted })] : []),
      txt(String(r.thesis || "尚未填寫論點").slice(0, 160), { size: "xs", color: T.body, maxLines: 3 }),
    ], { margin: "lg", action: { type: "message", label: r.ticker, text: "儀表板 " + r.ticker } })]; }) }));
}
