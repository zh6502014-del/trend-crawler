// 成績單: how the past top-20 lists did afterwards.
import { pctFine, md } from '../format.ts';
import { T, toneOf, txt, note, rule, cells, metric, hero, define, card, page, say } from '../ui.ts';

// Report card: top-20 lists and score buckets, with sample sizes and honest caveats.
const BUCKET_ORDER = ["80+", "70-79", "60-69", "<60"];
// Assumed round trip when a whole list is bought and later sold; keep in step with ROUND_TRIP in docs/app.js.
export const ROUND_TRIP = { tw: 0.00585, us: 0.002 };
// lists that do not overlap in time: each starts on or after the previous one's exit day
export function independentRuns(rows) {
  let end = "", n = 0;
  const spans = (rows || []).filter((r) => r.exit_day).map((r) => [String(r.as_of).slice(0, 10), String(r.exit_day).slice(0, 10)]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const [from, to] of spans) if (from >= end) { n += 1; end = to; }
  return n;
}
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
        board: mean(rs.filter((r) => r.board_ret != null).map((r) => Number(r.board_ret)).filter(finite)),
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
const ENOUGH_RUNS = 12;   // non-overlapping lists before a comparison is worth much
/** One plain sentence, from the horizon with the most non-overlapping lists. Never sounds surer than the sample allows. */
export function reportVerdict(horizons, bench) {
  const hs = horizons.filter((H) => H.top && H.top.net != null);
  if (!hs.length) return "還沒有前 20 名的資料";
  const main = hs.reduce((a, H) => (H.runs > a.runs ? H : a));
  let text;
  if (hs.some((H) => (H.top.net > 0) !== (main.top.net > 0))) text = "持有天數不同，結果相反，看不出方向";
  else if (main.top.net > 0) text = `前 20 名目前${main.top.avg < 0 ? "跌得比" + bench + "少" : "贏過" + bench}`;
  else text = `前 20 名目前沒有贏過${bench}`;
  return text + (main.runs < ENOUGH_RUNS ? "，但樣本太少，還不能當結論" : "");
}

export function reportCard(rows, buckets, bench, pre = "") {
  const tw = pre === "台股", m = reportModel(rows, buckets, ROUND_TRIP[tw ? "tw" : "us"]);
  if (!m.horizons.length) return say(`${pre}成績單還沒有資料，要累積 5 個交易日以上。`)[0];
  const hs = [...m.horizons].sort((a, b) => a.h - b.h), verdict = reportVerdict(hs, bench);
  const days = (rows || []).map((r) => String(r.as_of).slice(0, 10)).sort();
  const front = [];
  for (const H of hs) {
    if (!H.top) continue;
    const few = H.runs < ENOUGH_RUNS;
    front.push(rule(), cells([txt(`買進後 ${H.h} 個交易日`, { weight: "bold", flex: 3 }), txt(few ? "樣本太少" : `${H.runs} 份不重疊`, { size: "xs", align: "end", flex: 2, color: few ? T.warn : T.muted })], { margin: "lg" }),
      ...hero(pctFine(H.top.net), `扣成本後，平均${H.top.net >= 0 ? "贏" : "輸"}${bench}`, toneOf(H.top.net)),
      metric("前 20 名", pctFine(H.top.avg), { strong: true }), ...(H.top.board != null ? [metric("整個主榜", pctFine(H.top.board), { strong: false })] : []), metric(bench, pctFine(H.benchAvg), { strong: false }),
      ...(H.top.rand != null ? [metric("贏過亂選", `${Math.round(H.top.rand * 100)}%`, { strong: false })] : []));
  }
  const graded = hs.filter((H) => H.buckets.length > 1);   // one bucket is just the whole board
  const grades = graded.flatMap((H) => [rule(), txt(`買進後 ${H.h} 個交易日`, { weight: "bold", margin: "lg" }),
    ...H.buckets.map((b) => cells([txt(`${b.name} 分`, { flex: 3 }), txt(pctFine(b.exc), { flex: 2, align: "end", weight: "bold", color: toneOf(b.exc) }), txt(`${b.n} 筆`, { size: "xs", flex: 2, align: "end", color: b.few ? T.warn : T.muted })], { margin: "md" }))]);
  const help = [
    ...define("扣成本後", `前 20 名減去${bench}，再扣掉買賣成本。假設每份榜單買進、到期全賣，來回成本 ${tw ? "0.585%（手續費無折扣＋證交稅）" : "0.2%（粗估價差）"}。`),
    ...(hs.some((H) => H.top?.rand != null) ? define("贏過亂選", "同一天從主榜隨機抽 20 檔，抽 1,000 次。50% 等於沒有選股能力。") : []),
    ...define("樣本多少", hs.map((H) => `${H.h} 日：${H.dates} 份榜單${H.runs ? `，期間不重疊的只有 ${H.runs} 份` : ""}`).join("\n") + `\n不重疊的滿 ${ENOUGH_RUNS} 份再看比較可靠。`),
    ...(m.cautions.length ? define("這段期間的行情", [...m.cautions].reverse().map((c) => `${c.h} 日：${bench}平均 ${pctFine(c.benchAvg)}，行情${c.bullish ? "偏多" : "偏空"}`).join("\n") + `\n所以要看和${bench}的差距，不要只看漲跌。`) : []),
  ];
  return card(`${pre}成績單：${verdict}`,
    page({ title: `${pre}成績單`, sub: days.length ? `主榜前 20 名 · 榜單日 ${md(days[0])}–${md(days[days.length - 1])}` : null, lead: verdict, body: front }),
    grades.length ? page({ title: "分數越高越好嗎", sub: `各分數區間贏${bench}多少（未扣成本）`, body: [...grades, note("橘色＝不到 30 筆，別當結論。同一檔會在相鄰日重複計入。")] }) : null,
    page({ title: "怎麼看這張表", body: help }));
}
