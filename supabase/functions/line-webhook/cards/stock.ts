// Single-stock cards: 個股、比較、解讀.
import { usd, twd, pct, spct, num, EXCH, splitFlags, tagNames } from '../format.ts';
import { T, toneOf, txt, note, rule, cells, stack, metric, meter, chipBlock, card, page, linkButton, webButton } from '../ui.ts';
import { dateLine, change7, arrow } from './shared.ts';
import { deepLink } from '../db.ts';

const PILLARS = [["成長", "growth", T.up], ["驗證", "validated", T.validated], ["進場", "accessibility", T.warn]];
// log-terms: Δscore = L × (Δln成長 + Δln驗證 + Δln進場)/3 + L × Δln(1 − 0.6 × 擁擠), L = logarithmic mean of old and new.
// pts: oldest → newest rows with score and the four pillars (0–100). Compares the newest row with the latest row at least
// `days` calendar days older. Returns null when it cannot be done honestly (missing data, zero pillar, formula mismatch).
export const CROWD_WEIGHT = 0.6;   // crawler/config.py CROWD_WEIGHT
const PILLAR_FLOOR = 2;            // crawler/config.py FLOOR (0.02) on the 0–100 scale; the score clips each pillar to it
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


/** What stands out, in words. States the scores; never says buy or sell. */
export function stockLead(s) {
  const has = PILLARS.filter(([, k]) => s[k] != null && isFinite(s[k]));
  const names = (l) => l.map(([n]) => n).join("、");
  const strong = has.filter(([, k]) => s[k] >= 60), weak = has.filter(([, k]) => s[k] < 40);
  const bits = [];
  if (strong.length) bits.push(`${names(strong)}較強`);
  if (weak.length) bits.push(`${names(weak)}偏弱`);
  if (s.attention != null && s.attention >= 60) bits.push("已經很多人關注");
  if (!bits.length && has.length) bits.push("各面向都在中間，沒有特別突出");
  const { high, risks } = splitFlags(s.flags);
  if (high.length) bits.push(`大跌風險較高（${high.join("、")}）`);
  if (risks.length) bits.push(`有 ${risks.length} 項要查證`);
  return bits.join("，") || null;
}
const scoreHead = (s, title, sub, main) => { const d = arrow(change7(s)); return cells([
  stack([txt(title, { size: "xl", weight: "bold" }), ...(sub ? [txt(sub, { size: "xs", color: T.muted })] : [])], { flex: 5 }),
  stack([txt(num(s.score), { size: "xxl", weight: "bold", align: "end" }), txt((main ? "主榜 #" : "觀察 #") + s.rank, { size: "xs", align: "end", color: T.muted }),
    ...(d ? [txt("7 日 " + d, { size: "xs", align: "end", color: toneOf(change7(s)) })] : [])], { flex: 3 }),
], { spacing: "md", margin: "none" }); };
const pillars = (s) => [...PILLARS.map(([n, k, c]) => meter(n, s[k], c, num(s[k], 0))), meter("擁擠", s.attention, T.down, num(s.attention, 0))];
const trend = (s, x) => (x.spark ? [x.spark, note(`近 ${x.n} 日分數 ${num(x.first, 0)} → ${num(s.score, 0)}`, { margin: "sm" })] : []);
const HOW = "擁擠越高，總分扣越多。分數是和同市場的股票相比，不代表會漲。";

function stockPages(s, { title, sub, main, key, numbers, signals, signalTitle, high, risks, tw }, extra, foot) {
  const lead = stockLead(s);
  const front = page({ body: [scoreHead(s, title, sub, main), lead && txt(lead, { weight: "bold", margin: "md" }), extra.tenure && note(extra.tenure, { margin: "sm" }), ...trend(s, extra), rule(), ...pillars(s), rule(), ...key,
    ...chipBlock("大跌風險較高", high, T.warn), ...chipBlock(signalTitle, signals, T.body), ...chipBlock("其他要查證", risks, T.body), dateLine(s.as_of, tw)], foot });
  const back = page({ title: "詳細數字", sub: title, body: [...numbers, ...(extra.sectorRank ? [metric("產業內排名", `第 ${extra.sectorRank[0]} / ${extra.sectorRank[1]}`)] : []),
    rule(), ...(extra.drivers ? [note(extra.drivers, { color: T.body })] : []), note(HOW)] });
  return [front, back];
}
const footer = (s, extra, url) => (extra.freshLogin ? [webButton(s.ticker)] : url ? [linkButton(url, "在儀表板開啟")] : null);
const tone = (v) => ({ color: toneOf(v) });

export function stockCard(s, smart, dash, extra = {}) {
  const { high, signals, risks } = splitFlags(s.flags);
  return card(`${s.ticker} 分數 ${num(s.score)}`, stockPages(s, {
    title: s.ticker, sub: [s.name, s.sector].filter(Boolean).join(" · "), main: s.board === "main",
    key: [metric("營收年增", pct(s.rev_yoy), tone(s.rev_yoy)), metric("6 個月強度（對 SPY）", pct(s.rs_6m), tone(s.rs_6m))],
    numbers: [metric("市值", usd(s.mkt_cap)), metric("日成交額", usd(s.dollar_vol))],
    signals: [...tagNames(smart && smart.tags), ...signals], signalTitle: "大戶與訊號", high, risks, tw: false,
  }, extra, footer(s, extra, extra.url || deepLink(dash, s.ticker))));
}

// Taiwan: monthly revenue instead of quarterly, NT$, 上市/上櫃, 法人 instead of smart money
export function twStockCard(s, extra = {}) {
  const { high, signals, risks } = splitFlags(s.flags);
  const opt = (v, ...m) => (v != null ? [metric(...m)] : []);
  return card(`${s.ticker} ${s.name || ""} 分數 ${num(s.score)}`, stockPages(s, {
    title: s.ticker + "  " + (s.name || ""), sub: ["台股", EXCH[s.exchange] || s.exchange, s.sector].filter(Boolean).join(" · "), main: s.board === "tw_main",
    key: [metric("月營收年增" + (s.ym ? `（${s.ym}）` : ""), pct(s.rev_yoy), tone(s.rev_yoy)), metric("6 個月強度（對大盤）", pct(s.rs_6m), tone(s.rs_6m)),
      ...opt(s.inst_20d, "三大法人 20 日（佔量）", spct(s.inst_20d), tone(s.inst_20d))],
    numbers: [metric("股價", s.price != null ? "NT$ " + num(s.price, 2) : "—"), metric("累計營收年增", pct(s.rev_cum_yoy), tone(s.rev_cum_yoy)), metric("市值", twd(s.mkt_cap)), metric("日成交值", twd(s.dollar_vol)),
      ...opt(s.foreign_20d, "外資 20 日", spct(s.foreign_20d), tone(s.foreign_20d)), ...opt(s.trust_20d, "投信 20 日", spct(s.trust_20d), tone(s.trust_20d)),
      ...opt(s.pledge_ratio, "董監設質", ((s.pledge_ratio || 0) * 100).toFixed(0) + "%", s.pledge_ratio >= 0.3 ? { color: T.down } : {})],
    signals, signalTitle: "訊號", high, risks, tw: true,
  }, extra, footer(s, extra, extra.url)));
}

export function compareLead(A, B) {
  const d = A.score - B.score;
  if (!isFinite(d)) return null;
  if (Math.abs(d) < 1) return "兩檔分數差不多";
  const [W, L] = d > 0 ? [A, B] : [B, A];
  const gaps = [...PILLARS.map(([n, k]) => [`${n}較強`, W[k] - L[k]]), ["比較不擁擠", L.attention - W.attention]].filter(([, g]) => isFinite(g)).sort((a, b) => b[1] - a[1]);
  return `${W.ticker} 高 ${Math.abs(d).toFixed(1)} 分` + (gaps[0] && gaps[0][1] >= 5 ? `，主要是${gaps[0][0]}` : "");
}
export function compareCard(A, B, tw = false) {
  const main = (r) => (r.board === "main" || r.board === "tw_main" ? r.rank : null);
  const n0 = (v) => num(v, 0);
  const line = (label, f, show, high = true) => {
    const a = f(A), b = f(B), win = a == null || b == null || a === b ? 0 : (a > b) === high ? 1 : 2;
    const c = (v, me) => txt(v == null ? "—" : show(v), { flex: 3, align: "end", weight: win === me ? "bold" : "regular", color: win === me ? T.up : T.ink });
    return cells([txt(label, { flex: 3, size: "xs", color: T.muted }), c(a, 1), c(b, 2)], { margin: "md" });
  };
  return card(`${A.ticker} vs ${B.ticker}`, page({ title: `${A.ticker} 和 ${B.ticker}`, sub: [A.name, B.name].filter(Boolean).join(" ／ "), lead: compareLead(A, B), body: [
    rule(), cells([txt("綠色較好", { flex: 3, size: "xs", color: T.muted }), txt(A.ticker, { flex: 3, align: "end", weight: "bold" }), txt(B.ticker, { flex: 3, align: "end", weight: "bold" })], { margin: "md" }),
    line("分數", (r) => r.score, (v) => num(v)), line("排名", main, (v) => "#" + v, false),
    ...PILLARS.map(([n, k]) => line(n, (r) => r[k], n0)), line("擁擠", (r) => r.attention, n0, false),
    line("營收年增", (r) => r.rev_yoy, (v) => pct(v)), line("6 個月強度", (r) => r.rs_6m, (v) => pct(v)),
    cells([txt("市值", { flex: 3, size: "xs", color: T.muted }), ...[A, B].map((r) => txt(tw ? twd(r.mkt_cap) : usd(r.mkt_cap), { flex: 3, align: "end" }))], { margin: "md" }),
    A.as_of && dateLine(A.as_of, tw)] }));
}

/** 解讀 without AI: the same facts as the card, read out in words. */
export function explainCard(r, tw = false, extraNote = null) {
  const { high, signals, risks } = splitFlags(r.flags), d = change7(r);
  const word = (v) => (v == null || !isFinite(v) ? "資料不足" : v >= 60 ? "較強" : v < 40 ? "偏弱" : "中等");
  const pillar = (n, k, what) => [cells([txt(n, { flex: 3, weight: "bold" }), txt(`${word(r[k])} ${num(r[k], 0)}`, { flex: 4, align: "end", weight: "bold", color: r[k] >= 60 ? T.up : r[k] < 40 ? T.down : T.ink })], { margin: "lg" }), txt(what, { size: "xs", color: T.muted, margin: "none" })];
  const crowd = r.attention == null ? "資料不足" : r.attention >= 60 ? "偏高" : r.attention < 40 ? "偏低" : "中等";
  return card(`${r.ticker} 解讀：${stockLead(r) || "資料不足"}`, page({ title: `${r.ticker} ${r.name || ""}`.trim(), sub: `評分解讀 · 分數 ${num(r.score)}`, lead: stockLead(r), body: [
    note(d == null ? "7 日變化資料不足" : `7 日變化 ${(d >= 0 ? "+" : "") + d.toFixed(1)}`, { margin: "sm" }), rule(),
    ...pillar("成長", "growth", tw ? "月營收年增與股價相對強度" : "營收成長與股價相對強度"), ...pillar("驗證", "validated", "成長有沒有持續、有沒有數字支持"), ...pillar("進場", "accessibility", "規模與成交量是否適合小資金"),
    cells([txt("擁擠", { flex: 3, weight: "bold" }), txt(`${crowd} ${num(r.attention, 0)}`, { flex: 4, align: "end", weight: "bold", color: r.attention >= 60 ? T.down : T.ink })], { margin: "lg" }), txt("越高代表越多人關注，總分會被扣", { size: "xs", color: T.muted, margin: "none" }),
    ...chipBlock("大跌風險較高", high, T.warn), ...chipBlock("訊號", signals, T.body), ...chipBlock("要查證", risks, T.body),
    dateLine(r.as_of, tw), note("只根據這份評分，無法判斷分數變動的原因，也不代表買賣建議。", { margin: "sm" }), extraNote && note(extraNote, { color: T.warn })] }));
}
