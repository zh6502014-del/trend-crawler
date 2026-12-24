// What changed: 今日、週報.
import { num, tagNames } from '../format.ts';
import { T, toneOf, note, txt, heading, row, card, page } from '../ui.ts';

/** [{label, short, tone, text, items: [{ticker?, title?, value?, sub?, color?}]}] */
export function todaySections(cur, prev, watchRows, smart, raises) {
  const c = new Map(cur.map((r) => [r.ticker, r])), p = new Map(prev.map((r) => [r.ticker, r]));
  const out = [];
  const add = (label, short, tone, items, text) => { if (items.length) out.push({ label, short: `${items.length} 檔${short}`, tone, items, text: items.map(text).join("、") }); };
  if (prev.length) {
    add("新進前 20 名", "新進", T.up, cur.filter((r) => r.rank <= 20 && !(p.get(r.ticker)?.rank <= 20)).sort((a, b) => a.rank - b.rank).slice(0, 8)
      .map((r) => ({ ticker: r.ticker, value: `第 ${r.rank} 名` })), (x) => `${x.ticker}（${x.value}）`);
    add("掉出前 20 名", "掉出", T.down, prev.filter((r) => r.rank <= 20 && !(c.get(r.ticker)?.rank <= 20)).slice(0, 8)
      .map((r) => ({ ticker: r.ticker, value: c.has(r.ticker) ? `第 ${c.get(r.ticker).rank} 名` : "離開主榜" })), (x) => x.ticker);
    const up = (r) => r.score - p.get(r.ticker).score;
    add("分數大幅上升", "大升", T.up, cur.filter((r) => p.get(r.ticker) && up(r) >= 8).sort((a, b) => up(b) - up(a)).slice(0, 5)
      .map((r) => ({ ticker: r.ticker, value: `+${up(r).toFixed(0)}`, color: T.up, sub: `${num(p.get(r.ticker).score, 0)} → ${num(r.score, 0)}` })), (x) => `${x.ticker} ${x.value}`);
  }
  add("前 20 名的大戶動向", "有大戶動向", T.accent, cur.filter((r) => r.rank <= 20 && smart[r.ticker]).slice(0, 6)
    .map((r) => ({ ticker: r.ticker, sub: tagNames(smart[r.ticker].tags).join("、") })), (x) => `${x.ticker}（${x.sub}）`);
  const mine = [];
  for (const r of watchRows.cur) {
    const q = watchRows.prev.find((x) => x.ticker === r.ticker);
    if (q && q.score != null && r.score != null && Math.abs(r.score - q.score) >= 5) mine.push({ ticker: r.ticker, value: `${q.score.toFixed(0)} → ${r.score.toFixed(0)}`, color: toneOf(r.score - q.score) });
    else if (q && q.board !== r.board) mine.push({ ticker: r.ticker, value: /main$/.test(r.board) ? "進入主榜" : "掉出主榜" });
  }
  if (mine.length) out.unshift({ label: "自選異動", short: `自選 ${mine.length} 檔有變化`, tone: T.warn, items: mine, text: mine.map((x) => `${x.ticker} ${x.value}`).join("、") });
  add("新的 Reg CF 募資", "新募資", T.accent, raises.slice(0, 6).map((r) => ({ title: r.issuer || "?" })), (x) => x.title);
  return out;
}

export function todayCard(sections, head, tw = false, names = {}) {
  const title = tw ? "台股今日變化" : "今日變化", lead = sections.length ? sections.slice(0, 3).map((x) => x.short).join("、") : "沒有明顯變化";
  return card(`${title}：${lead}`, page({ title, sub: head, lead, body: [
    ...sections.flatMap((x) => [heading(x.label, x.tone), ...x.items.map((i) => row({ title: i.title || i.ticker + (names[i.ticker] ? "  " + names[i.ticker] : ""), sub: i.sub, value: i.value, color: i.color, tap: i.ticker }))]),
    sections.length && note("點一列看個股。")] }));
}

export function weekSections(rows, watch) {
  const ch = rows.filter((r) => r.score_7d != null && r.score != null).map((r) => ({ ...r, d: r.score - r.score_7d }));
  const up = [...ch].sort((a, b) => b.d - a.d).slice(0, 5).filter((r) => r.d > 0);
  const down = [...ch].sort((a, b) => a.d - b.d).slice(0, 3).filter((r) => r.d < 0);
  const w = ch.filter((r) => watch.has(r.ticker)).sort((a, b) => b.d - a.d);
  return [["自選 7 日", w, T.warn], ["7 日漲最多", up, T.up], ["7 日跌最多", down, T.down]].filter(([, l]) => l.length)
    .map(([title, items, tone]) => ({ title, tone, items: items.map((r) => ({ ticker: r.ticker, name: r.name, d: r.d, from: r.score_7d, to: r.score })) }));
}
export function weekLead(rows) {
  const d = rows.filter((r) => r.score_7d != null && r.score != null).map((r) => r.score - r.score_7d);
  return d.length ? `主榜 ${d.filter((x) => x > 0.05).length} 檔上升、${d.filter((x) => x < -0.05).length} 檔下降` : null;
}
export function weekCard(sections, title, age, lead = null, tw = false) {
  return card(`${title}${lead ? "：" + lead : ""}`, page({ title, sub: `分數和 7 天前比 · ${age}`, lead, body: [
    ...sections.flatMap((s) => [heading(s.title, s.tone), ...s.items.map((r) => row({ title: r.ticker + (tw && r.name ? "  " + r.name : ""), value: `${r.d >= 0 ? "+" : ""}${r.d.toFixed(1)}`, hint: `${num(r.from, 0)}→${num(r.to, 0)}`, color: toneOf(r.d), tap: r.ticker }))]),
    note("點一列看個股。")] }));
}
