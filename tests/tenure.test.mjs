// 在榜天數 on the LINE stock card. Run: node --test tests/tenure.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { run } from "../supabase/functions/line-webhook/index.ts";
import { tenureText, LEFT_WHY } from "../supabase/functions/line-webhook/format.ts";
import { allText } from "./line_cards.test.mjs";

const s = { ticker: "2330", name: "台積電", board: "tw_main", as_of: "2026-12-24", rank: 3, score: 60, growth: 50, validated: 50, accessibility: 50, attention: 50, flags: [] };
const on = { ticker: "2330", as_of: "2026-12-24", on_board: true, days: 12, since: "2026-12-09", capped: false };
const off = { ...on, on_board: false, days: 9, left_on: "2026-12-22", reason: "score", driver: "growth" };

test("one line for being on or having left the board", () => {
  assert.equal(tenureText(on, s), "連續在榜 12 個交易日（12/9 起）");
  assert.equal(tenureText({ ...on, capped: true }, s), "連續在榜 至少 12 個交易日（12/9 起）");
  const w = { ...s, board: "tw_watch" };
  assert.equal(tenureText(off, w), "12/22 離開主榜：分數下降，主要是成長（之前連續在榜 9 個交易日）");
  assert.match(tenureText({ ...off, reason: "volume" }, w), /成交值低於門檻（/);
  for (const r of Object.keys(LEFT_WHY)) assert.doesNotMatch(tenureText({ ...off, reason: r, driver: null }, w), /undefined|null/);
});
test("nothing is shown when the row is missing, from another day or contradicts the board", () => {
  assert.equal(tenureText(undefined, s), null);
  assert.equal(tenureText({ ...on, as_of: "2026-12-23" }, s), null);
  assert.equal(tenureText(off, s), null);
});
test("stock reply carries the line, and still works without the view", async () => {
  const db = (view) => ({ ownerId: async () => "u", send: async () => {}, get: async (p) => {
    if (p.startsWith("tw_latest_board?ticker=eq.2330")) return [s];
    if (p.startsWith("tw_board_tenure")) return view();
    return [];
  } });
  assert.match(allText(await run({ cmd: "stock", ticker: "2330" }, db(() => [on]), {})), /連續在榜 12 個交易日/);
  assert.doesNotMatch(allText(await run({ cmd: "stock", ticker: "2330" }, db(() => { throw new Error("db 404"); }), {})), /在榜/);
});
