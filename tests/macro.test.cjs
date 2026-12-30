const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load() {
  const sandbox = { globalThis: null, console, Date, Math, Number, String, Map, Set, Object, Array, document: { documentElement: {} }, getComputedStyle: () => ({ getPropertyValue: () => '#888' }) };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs/macro.js'), 'utf8'), sandbox);
  return sandbox.Macro._t;
}
const rows = (vals, start = '2026-12-01') => vals.map((v, i) => ({ as_of: new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10), value: v, label: '' }));

test('VIX zones follow the common 15 / 20 / 30 rule of thumb', () => {
  const t = load();
  assert.deepEqual([t.vixZone(12)[0], t.vixZone(17)[0], t.vixZone(25)[0], t.vixZone(35)[0]], ['平靜', '正常', '緊張', '恐慌']);
});

test('the crypto fear-greed label is shown in Chinese and unknown labels are kept as text', () => {
  const t = load();
  assert.equal(t.fngCn('Extreme Fear'), '極度恐慌');
  assert.equal(t.fngCn('greed'), '貪婪');
  assert.equal(t.fngCn('Mystery'), 'Mystery');
  assert.equal(t.fngCn(null), '');
});

test('range filter counts back from the series latest date, not from today', () => {
  const t = load();
  const r = rows(Array.from({ length: 100 }, (_, i) => i), '2026-01-01');
  const out = t.inRange(r, '1m');
  assert.equal(out[out.length - 1].as_of, r[99].as_of);
  assert.ok(out.length >= 31 && out.length <= 33);
  assert.equal(t.inRange(r, '3y').length, 100);
});

test('day change and percentile', () => {
  const t = load();
  const ch = t.changeOf(rows([10, 11]));
  assert.equal(ch.abs, 1); assert.ok(Math.abs(ch.pct - 0.1) < 1e-9);
  assert.equal(t.changeOf(rows([10])), null);
  assert.equal(t.percentile(rows([1, 2, 3]), 3), null);
  assert.equal(t.percentile(rows(Array.from({ length: 100 }, (_, i) => i + 1)), 50), 50);
});

test('gold in TWD splits exactly into international gold and exchange rate', () => {
  const t = load();
  const usd = rows([4000, 4200]);
  const twd = rows([4000 * 32, 4200 * 33]);
  const s = t.goldSplit(twd, usd);
  assert.ok(Math.abs(s.total - (4200 * 33) / (4000 * 32) + 1) < 1e-9);
  assert.ok(Math.abs(s.gold - 0.05) < 1e-9);
  assert.ok(Math.abs((1 + s.gold) * (1 + s.fx) - (1 + s.total)) < 1e-12);
  assert.equal(t.goldSplit(twd.slice(0, 1), usd), null);
  assert.equal(t.goldSplit(twd, []), null);
});

test('every section id has a definition, the US, Japan and Taiwan indices are present, and the disabled ones are gone', () => {
  const t = load();
  for (const sec of t.SECTIONS) for (const id of sec.ids) assert.ok(t.DEFS[id], id);
  const ids = t.SECTIONS.find((s) => s.compare).ids;
  assert.equal(ids.length, 3);
  for (const id of ['idx_us', 'idx_jp', 'idx_tw']) assert.ok(ids.includes(id), id);
  for (const id of ['idx_cn', 'idx_de', 'idx_in']) assert.ok(!t.DEFS[id], id);
});

test('Taiwan items use the Taiwan colour convention, everything else the international one', () => {
  const t = load();
  const tw = Object.keys(t.DEFS).filter((k) => t.DEFS[k].tw).sort();
  assert.deepEqual(tw, ['gold_twd_qian', 'idx_tw']);
  assert.ok(!t.DEFS.usdtwd.tw && !t.DEFS.gold_usd.tw);
});

test('turnover is compared with the 20 days before it, not including itself', () => {
  const t = load();
  const r = rows([...Array(20).fill(100), 200]);
  const avg = t.priorAvg(r);
  assert.equal(avg[19], null); assert.equal(avg[20], 100);
  assert.match(t.flowSub('tw_turnover', r, {}), /2\.00 倍/);
  assert.equal(t.flowSub('tw_turnover', r.slice(0, 5), {}), null);
});

test('flow cards never call the remainder retail and state the direction as an estimate', () => {
  const t = load(); const one = (v) => rows([v]);
  const sub = t.flowSub('otc_sh_foreign', one(35.5), { otc_sh_trust: one(7.6), otc_sh_dealer: one(1.3), otc_sh_other: one(55.6) });
  assert.match(sub, /其他 55\.6%/); assert.doesNotMatch(sub, /散戶/);
  assert.match(t.flowSub('tw_retail_m', one(45.11), { tw_foreign_m: one(41.88) }), /國內法人 13\.0%/);
  assert.match(t.flowSub('tmf_ls', one(-3), {}), /偏空（推估）/);
});

test('the reading panel states both markets, names a narrow rally, and refuses to judge heat without history', () => {
  const t = load(); const n = (k, v) => rows(Array(k).fill(v));
  const base = { vix: n(30, 17.4), tw_vol: rows([...Array(50).fill(25), 44.2]), tw_breadth: n(30, 23), idx_tw: rows([...Array(59).fill(100), 90]), tw_turnover: n(17, 7000), tw_margin: n(2, 850), otc_daytrade: n(17, 50) };
  const get = (s) => Object.fromEntries(t.readings(s).map((x) => [x.id, x]));
  const r = get(base);
  assert.equal(r.stress.a, '美股正常、台股緊張'); assert.equal(r.stress.tone, 'bad');
  assert.equal(r.breadth.a, '指數和多數股票都偏弱');
  assert.equal(r.heat.a, '歷史還不夠，先不判斷'); assert.match(r.heat.why[0], /再累積 4 個交易日/);
  assert.match(get({ ...base, idx_tw: rows([...Array(59).fill(100), 110]) }).breadth.a, /集中在少數股票/);
  const hot = get({ tw_turnover: rows([...Array(20).fill(100), 140]), tw_margin: rows([...Array(20).fill(800), 860]), otc_daytrade: rows([...Array(25).fill(45), 50]) });
  assert.equal(hot.heat.a, '偏熱'); assert.equal(hot.stress, undefined);
  assert.equal(t.readings({}).length, 0);
});

test('the comparison starts every market on the same day and leaves out one whose history is too short', () => {
  const t = load(); const long = rows(Array.from({ length: 200 }, (_, i) => 100 + i), '2026-06-01'); const last = long[199].as_of;
  const tw = rows([50, 55, 60], new Date(Date.parse(last) - 2 * 86400000).toISOString().slice(0, 10));
  const c = t.compareSet({ idx_us: long, idx_jp: long.slice(3), idx_tw: tw }, ['idx_us', 'idx_jp', 'idx_tw'], '3y');
  assert.deepEqual([...c.lines.map((l) => l.id)], ['idx_us', 'idx_jp']); assert.equal(c.left[0].id, 'idx_tw');
  assert.equal(c.start, long[3].as_of);
  for (const l of c.lines) { assert.equal(l.pts[0].value, 0); assert.equal(l.pts[0].as_of, c.start); assert.ok(Math.abs(l.last - (299 / 103 - 1) * 100) < 1e-9); }
});

test('plain-language chart sentences state position and rarity, and name the real start when history is short', () => {
  const t = load();
  assert.equal(t.takeaway('gold_usd', rows([100, 104, 110], '2026-12-01'), '6m'), '12/1 以來上漲 10.0%；現在是 12/1 以來的最高點。');
  assert.match(t.takeaway('usdtwd', rows([30, 33], '2026-12-01'), '6m'), /美元升值 10\.0%，台幣相對變弱/);
  const s = t.takeaway('vix', rows([...Array(99).fill(20), 10], '2026-01-01'), '3m');
  assert.match(s, /這 3 個月的最低點/); assert.match(s, /99% 的時間比現在高/);
  assert.equal(t.takeaway('vix', rows([10]), '3m'), '');
});

test('zone boundaries match the VIX rule and the crypto source labels, and dependent series sit together', () => {
  const t = load();
  for (const v of [12, 15, 17, 20, 25, 30, 35]) assert.equal(t.zoneOf(t.DEFS.vix, v).name, t.vixZone(v)[0]);
  assert.deepEqual([25, 26, 46, 47, 54, 55, 75, 76].map((v) => t.zoneOf(t.DEFS.crypto_fng, v).name), ['極度恐慌', '恐慌', '恐慌', '中立', '中立', '貪婪', '貪婪', '極度貪婪']);
  assert.ok(t.SECTIONS.find((s) => s.compare).extra.includes('tw_vol'));
  const gold = t.SECTIONS.find((s) => s.gold).ids; assert.equal(gold[2], 'gold_twd_qian');
});

test('the summary covers every group, flags warning zones, and gives a short-history market its own start date', () => {
  const t = load(); const today = new Date(Date.now() - 86400000).toISOString().slice(0, 10); const ending = (v) => rows(v, new Date(Date.parse(today) - (v.length - 1) * 86400000).toISOString().slice(0, 10));
  const s = t.summary({ vix: ending(Array(200).fill(17)), crypto_fng: ending(Array(200).fill(12)), idx_us: ending([...Array(199).fill(100), 110]), idx_tw: ending([100, 97, 95]), tw_turnover: ending([5000, 4000]), usdtwd: ending([...Array(199).fill(30), 33]) }, '6m');
  assert.deepEqual([...s.say.map((x) => x[0])], ['fear', 'world', 'flow', 'gold']);
  assert.match(s.say[1][2], /美國 \+10\.0%；台灣只有 .* 起的資料，−5\.0%/);
  assert.deepEqual([...s.alert.map((a) => a.id)], ['crypto_fng']);
  assert.equal(t.stateOf('tw_vol', undefined, '6m').text, '累積中');
  assert.equal(t.summary({}, '6m').say.length, 0);
});
