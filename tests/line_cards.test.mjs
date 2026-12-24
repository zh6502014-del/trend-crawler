// The card kit and the replies that used to be walls of text. Run: node --test tests/line_cards.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { run, parseCommand, stockLead, compareLead, compareCard, explainCard, stockCard, twStockCard, todayCard, todaySections, weekCard, weekSections, topCard, smartListCard, flowsCard, flowsLead, flowsListCard,
  raiseCard, reportCard, temperatureCard, alertsCard, alertMenuCard, notifyCard, preferencesCard, quotaCard, statusCard, notesCard, noteCard, loginCard, helpCard, moreCard, datesCard, industryCard, FLAGS, SIGNALS } from "../supabase/functions/line-webhook/index.ts";
import { radarCard, valueCard, researchCard, myResearchCard } from "../supabase/functions/line-webhook/cards/research.ts";
import { T } from "../supabase/functions/line-webhook/ui.ts";
import { explain } from "../supabase/functions/line-webhook/ai.ts";

export const allText = (m) => { const out = []; const walk = (n) => { if (Array.isArray(n)) n.forEach(walk); else if (n && typeof n === "object") { if (n.type === "text" && typeof n.text === "string") out.push(n.text); Object.values(n).forEach(walk); } }; walk(m); return out.join("\n"); };
const us = { ticker: "NRXS", name: "Neuro Corp", sector: "Biotech", board: "main", rank: 8, score: 71.4, score_7d: 66, growth: 82, validated: 55, accessibility: 35, attention: 70, rev_yoy: 0.42, rs_6m: 0.18, mkt_cap: 4.2e8, dollar_vol: 3.1e6, as_of: "2026-12-23", flags: ["short_runway", "dilution"] };
const tw = { ...us, ticker: "2330", name: "台積電", sector: "半導體業", exchange: "TWSE", board: "tw_main", ym: "11511", price: 1050, rev_cum_yoy: 0.31, inst_5d: 0.04, inst_20d: 0.08, foreign_20d: 0.06, trust_20d: 0.01, pledge_ratio: 0.35, flags: ["inst_buy", "high_pledge"] };
const pts = Array.from({ length: 14 }, (_, i) => ({ as_of: `2026-12-${String(i + 5).padStart(2, "0")}`, score: 60 + i }));
const today = todaySections([us, { ...us, ticker: "ACOG", rank: 30, score: 60 }], [{ ...us, rank: 40, score: 60 }, { ...us, ticker: "ACOG", rank: 9, score: 61 }], { cur: [us], prev: [{ ...us, score: 60 }] }, { NRXS: { tags: ["insider_buy"] } }, [{ issuer: "Acme" }]);
const a = { clues: [{ title: "營收持續成長", detail: "營收年增 42.0%。" }], concerns: ["負債高"], gaps: ["缺營收年增"], next: "先核對現金。" };
const rep = { as_of: "2026-10-20", exit_day: "2026-10-27", horizon: 5, avg_ret: 0.01, spy_ret: 0.02, excess: -0.01, board_ret: 0.01, hit_rate: 0.5, rand_pct: 0.4 };
const bucket = (b) => ({ as_of: "2026-10-20", horizon: 5, bucket: b, n: 10, avg_ret: 0.01, bench_ret: 0.02, hit_rate: 0.5 });
const misses = [["2026-11-16", -0.03, 0.01], ["2026-11-17", -0.02, 0.02], ["2026-11-18", -0.02, 0.02], ["2026-11-19", -0.03, 0.01], ["2026-11-20", -0.02, 0.01], ["2026-11-30", 0.06, -0.07], ["2026-12-01", 0.05, -0.07], ["2026-12-02", 0.04, -0.06], ["2026-12-03", 0.05, -0.07], ["2026-12-04", 0.06, -0.07]]
  .map(([as_of, excess, spy_ret]) => ({ ...rep, as_of, excess, spy_ret, exit_day: "2026-12-11" }));
const caught = [5, 20].map((horizon) => ({ market: "tw", as_of: "2026-11-16", horizon, exit_day: "2026-11-23", n: 1900, board_n: 150, tail_n: 190, win_board: 19, win_gated: 90, lose_board: 13, lose_gated: 70, win_cut: 0.06 }));
export const samples = () => ({
  個股: stockCard(us, { tags: ["insider_cluster"] }, "https://x/", { n: 14, first: 60, sectorRank: [2, 30], drivers: "7 日變化來源：成長 +4.0" }), 台股個股: twStockCard(tw, { freshLogin: true, sectorRank: [1, 12] }),
  比較: compareCard(us, { ...us, ticker: "ACOG", name: "Alpha", score: 60, growth: 50 }), 解讀: explainCard(tw, true), 今日: todayCard(today, "資料截至 2026-12-23"), 週報: weekCard(weekSections([us], new Set(["NRXS"])), "週報", "資料截至 2026-12-23", "主榜 1 檔上升、0 檔下降"),
  榜單: topCard([us], "主榜前 10 名"), 大戶: smartListCard([{ ticker: "NRXS", score: 80, tags: ["insider_buy", "new_5pct"] }]), 法人: flowsCard(tw), 法人清單: flowsListCard([tw]), 產業: industryCard([["Biotech", 3]], 30), 募資: raiseCard([{ issuer: "Acme", target_amount: 5e4, max_amount: 1.2e6, filed_at: "2026-12-20", deadline: "2027-03-01" }]),
  成績單: reportCard([rep], [bucket("80+"), bucket("<60")], "SPY"), 完整成績單: reportCard(misses, [], "大盤", "台股", caught), 溫度: temperatureCard({ vix: [{ as_of: "2026-12-23", value: 17 }, { as_of: "2026-12-22", value: 18 }] }, new Date("2026-12-24T03:00:00Z")),
  提醒清單: alertsCard([{ ticker: "^VIX", metric: "level", op: ">", value: 30 }]), 設提醒: alertMenuCard("NRXS 提醒", "目前 71.4 分，主榜第 8 名", [["分數>76", "提醒 NRXS 分數>76"]], "提醒 NRXS 分數>76"), 通知: notifyCard({ digest_tw: false }), 設定: preferencesCard({ market: "tw" }),
  額度: quotaCard({ used: 34, limit: 200, cap: 100 }), 狀態: statusCard([{ status: "failed", error_code: "reply_http_500", updated_at: "2026-12-24T01:00:00Z" }], [{ status: "sent", sent_at: "2026-12-23T08:00:00Z" }]), 筆記: notesCard([{ ticker: "2330", note: "關注營收", updated_at: "2026-12-20" }]), 單則筆記: noteCard("2330", ""),
  登入: loginCard("https://x/#t", "2330"), 說明: helpCard(), 工具箱: moreCard("https://x", false, true), 日期: datesCard([], Date.parse("2026-12-24T03:00:00Z")),
  雷達: radarCard("台股", "優先研究", "priority", 1, [{ d: tw, a }]), 估值: valueCard([{ r: { ...tw, rel_val: 75 }, bucket: "priority" }], { priority: "優先研究" }, true), 研究: researchCard(tw, a, "風險待查"), 我的研究: myResearchCard("台股", [{ ticker: "2330", status: "watching", review_on: "2026-12-01", thesis: "先進封裝" }], { watching: "持續觀察" }, "2026-12-24"),
});

test("every reply is a card in the shared style, valid for LINE, with no raw codes", () => {
  for (const [name, m] of Object.entries(samples())) {
    assert.equal(m.type, "flex", name);
    assert.ok(m.altText.length > 3 && m.altText.length <= 400, name);
    const pages = m.contents.type === "carousel" ? m.contents.contents : [m.contents];
    assert.ok(pages.length <= 12 && Buffer.byteLength(JSON.stringify(m.contents)) < 50000, name);
    for (const p of pages) { assert.ok(Buffer.byteLength(JSON.stringify(p)) < 30000, name); assert.ok(p.body.contents.length, name); }
    const walk = (n) => {
      if (Array.isArray(n)) { n.forEach((x) => assert.ok(x && typeof x === "object", `${name}: hole in contents`)); return n.forEach(walk); }
      if (!n || typeof n !== "object") return;
      if (n.type === "text" && "wrap" in n) assert.ok(n.text.trim(), `${name}: empty text`);
      if (n.type === "message") { assert.ok(n.label.length <= 20, `${name}: ${n.label}`); assert.ok(n.text, name); }
      Object.values(n).forEach((v) => typeof v === "object" && walk(v));
    };
    walk(m);
    const t = allText(m);
    assert.doesNotMatch(t, /undefined|NaN|null|\[object/, name);
    if (name !== "狀態") assert.doesNotMatch(t, /\b[a-z]+_[a-z_0-9]+\b/, name);
  }
});

test("leads state what stands out and never overclaim", () => {
  assert.equal(stockLead(us), "成長較強，進場偏弱，已經很多人關注，大跌風險較高（現金撐不久），有 1 項要查證");
  assert.equal(stockLead({ growth: 50, validated: 50, accessibility: 50, attention: 50 }), "各面向都在中間，沒有特別突出");
  assert.equal(stockLead({ flags: [] }), null);
  assert.equal(compareLead(us, { ...us, ticker: "B", score: 71 }), "兩檔分數差不多");
  assert.equal(compareLead({ ...us, ticker: "B", score: 60, growth: 50 }, us), "NRXS 高 11.4 分，主要是成長較強");
  assert.equal(flowsLead({ inst_5d: 0.02, inst_20d: -0.03 }), "近 5 日由賣轉買");
  assert.equal(flowsLead({ inst_20d: 0.001 }), "法人近 20 日幾乎沒有動作");
  for (const m of Object.values(samples())) assert.doesNotMatch(allText(m).replace(/內部人[^\n]*買|買超|買進後|買賣|買進建議|買進、|法人[^\n]*/g, ""), /建議買|可以買|該買|必漲/);
});

test("今日 shows one tappable row per stock, own watchlist first, Taiwan codes with names", async () => {
  assert.equal(today[0].label, "自選異動");
  assert.match(allText(todayCard(today, "x")), /新進前 20 名\nNRXS\n第 8 名\n掉出前 20 名\nACOG\n第 30 名/);
  assert.match(allText(todayCard([{ label: "新進前 20 名", short: "1 檔新進", items: [{ ticker: "2330", value: "第 3 名" }] }], "x", true, { 2330: "台積電" })), /2330  台積電\n第 3 名/);
});

test("解讀 without AI uses Chinese labels and says what it cannot know", async () => {
  const out = await explain({ cmd: "explain", ticker: "NRXS" }, { get: async () => [us] }, {});
  const t = allText(out[0]);
  assert.match(t, /現金撐不久/); assert.match(t, /無法判斷分數變動的原因/); assert.doesNotMatch(t, /short_runway/);
  assert.deepEqual(out[0].quickReply.items.map((i) => i.action.text), ["NRXS", "研究 NRXS"]);
});

test("額度 keeps the reserve out of what is left; errors stay plain text", async () => {
  assert.match(allText(quotaCard({ used: 34, limit: 200, cap: 100 })), /還能推播 66 則/);
  assert.match(allText(quotaCard({ used: 90, limit: 100, cap: 100 })), /還能推播 0 則/);
  assert.equal((await run(parseCommand("額度"), {}, { quota: async () => "查額度失敗" }))[0].text, "查額度失敗");
});

test("one palette for the bot and the daily push; layout only lives in ui.ts and cards", () => {
  const dir = new URL("../supabase/functions/line-webhook/", import.meta.url);
  const files = ["handlers.ts", "index.ts", "research.ts", "ai.ts", "delivery.ts", "ui.ts", ...fs.readdirSync(new URL("cards/", dir)).map((f) => "cards/" + f)];
  for (const f of files) assert.doesNotMatch(fs.readFileSync(new URL(f, dir), "utf8"), /#[0-9a-f]{6}/i, `${f}: use theme.json`);
  assert.doesNotMatch(fs.readFileSync(new URL("handlers.ts", dir), "utf8"), /type: ?["'](text|box|bubble)["']/);
  assert.ok(Object.keys(FLAGS).every((k) => !(k in SIGNALS)));
});

test("report card says when the list misses and how many big winners it caught", () => {
  const t = allText(samples().完整成績單);
  assert.match(t, /大盤跌的時候贏，漲的時候輸/);
  assert.match(t, /大盤漲（5 份）\n-3\.0%，0% 贏/);
  assert.match(t, /輸最多的週（2 週中 1 週輸）\n11\/16–11\/20/);
  assert.match(t, /抓到的大漲股比大跌股多/);
  assert.match(t, /大漲股有進主榜\n10\.0%\n大跌股有進主榜\n6\.8%\n亂選會是\n7\.9%/);
  assert.match(t, /約 53% 本來就在門檻外/);
  assert.doesNotMatch(allText(samples().成績單), /有沒有抓到大漲股/);   // no capture rows yet: the page is left out
});

test("only 大跌風險 is coloured on the stock card; other tags are neutral", () => {
  const m = twStockCard({ ticker: "2330", name: "台積電", board: "tw_main", rank: 1, score: 70, as_of: "2026-12-24", flags: ["inst_buy", "multi_signal", "overheated", "high_pledge"] });
  const colour = {};
  (function walk(x) { if (!x || typeof x !== "object") return; if (x.type === "text") colour[x.text] = x.color; Object.values(x).forEach(walk); })(m);
  assert.match(allText(m), /大跌風險較高\n過熱[\s\S]*訊號\n法人買超\n多訊號共振[\s\S]*其他要查證\n董監設質高/);
  assert.equal(colour["過熱"], T.warn);
  for (const x of ["法人買超", "多訊號共振", "董監設質高"]) assert.equal(colour[x], T.body);
});
