// One case per command: read the data, hand it to a card, add quick replies. No layout here.
import { mk, isTw, num, dataAge, tenureText } from './format.ts';
import { ALIASES, MACRO, isMacroTicker, cleanQuery, suggest } from './commands.ts';
import { qr, withQuick, say, sparkline } from './ui.ts';
import { env, dashLink } from './db.ts';
import { cleanName } from './assistant.ts';
import { research } from './research.ts';
import { systemStatus } from './delivery.ts';
import { explain } from './ai.ts';
import { stockCard, twStockCard, compareCard, scoreDrivers, driversText } from './cards/stock.ts';
import { topCard, smartListCard, smartCard, flowsCard, flowsListCard, industryCard, raiseCard } from './cards/lists.ts';
import { todaySections, todayCard, weekSections, weekLead, weekCard } from './cards/changes.ts';
import { reportCard } from './cards/report.ts';
import { TEMP_SERIES, temperatureCard } from './cards/market.ts';
import { helpCard, moreCard, datesCard, alertsCard, alertMenuCard, notifyCard, preferencesCard, quotaCard, notesCard, noteCard, loginCard } from './cards/tools.ts';

const enc = encodeURIComponent;
const MAIN_QUICK = [qr("今日", "今日"), qr("榜單", "榜單"), qr("自選", "自選"), qr("週報", "週報"), qr("大戶", "大戶"), qr("台股", "台股"), qr("更多功能", "更多功能")];
const TW_QUICK = [qr("台股今日", "台股今日"), qr("台股榜單", "台股"), qr("自選", "自選"), qr("台股週報", "台股週報"), qr("台股法人", "台股法人"), qr("台股成績單", "台股成績單"), qr("美股榜單", "榜單")];

const TW_BUILDING = "台股榜單重新累積中。舊股價和月營收因授權不明已刪除，要等開放資料存滿 60 個交易日才會重新計分。";

// Extra line on the stock card. Never fatal: without the view the card is simply shown without it.
const tenureLine = async (db, r, tw) => tenureText((await db.get(`${mk(tw).tenure}?ticker=eq.${enc(r.ticker)}&limit=1`).catch(() => []))[0], r);

// name search: alias table first, then company-name substring; returns messages, or null when nothing matches
export async function findByName(db, q) {
  const key = cleanQuery(q).toLowerCase();
  if (key.length < 2) return null;
  const pick = (rows) => rows.length === 1
    ? run({ cmd: "stock", ticker: rows[0].ticker, noFallback: true }, db, {})
    : withQuick([topCard(rows, `「${key}」符合 ${rows.length} 檔`)], rows.map((r) => qr(r.ticker + " " + (r.name || "").slice(0, 8), r.ticker)));
  if (/[\u3400-\u9fff]/.test(key) && !ALIASES[key]) { // Chinese: Taiwan names are Chinese, so look there first
    const tw = await db.get(`tw_latest_board?name=ilike.*${encodeURIComponent(key)}*&order=score.desc&limit=5`).catch(() => []);
    if (tw.length) return pick(tw);
  }
  if (ALIASES[key]) return run({ cmd: "stock", ticker: ALIASES[key], noFallback: true }, db, {});
  const rows = await db.get(`latest_board?name=ilike.*${encodeURIComponent(key)}*&order=rank.asc&limit=5`);
  if (!rows.length) return null;
  if (rows.length === 1) return run({ cmd: "stock", ticker: rows[0].ticker, noFallback: true }, db, {});
  return withQuick([topCard(rows, `「${key}」符合 ${rows.length} 檔`)], rows.map((r) => qr(r.ticker, r.ticker)));
}

// Taiwan "big money": 三大法人 net buying (share of traded volume) and director pledging
async function twFlows(cmd, db) {
  if (cmd.ticker) {
    const r = (await db.get(`tw_latest_board?ticker=eq.${enc(cmd.ticker)}&limit=1`))[0];
    if (!r) return say(`找不到 ${cmd.ticker}。`);
    if (r.inst_20d == null && r.pledge_ratio == null) return say(`${r.ticker} ${r.name || ""} 還沒有法人資料。`, [[r.ticker, r.ticker]]);
    return withQuick([flowsCard(r)], [qr(r.ticker, r.ticker), qr("台股法人", "台股法人")]);
  }
  const rows = await db.get("tw_latest_board?board=eq.tw_main&inst_20d=gt.0&order=inst_20d.desc&limit=10&select=ticker,name,inst_20d,foreign_20d,trust_20d,as_of,board").catch(() => []);
  if (!rows.length) return withQuick(say("台股主榜目前沒有法人買超資料。"), TW_QUICK);
  return withQuick([flowsListCard(rows)], TW_QUICK);
}

async function twStock(cmd, db, dash) {
  const t = cmd.ticker;
  const rows = await db.get(`tw_latest_board?ticker=eq.${enc(t)}&limit=1`);
  if (!rows.length) return say(`找不到 ${t}。只有已評分的台股查得到（上市櫃普通股，不含 ETF）。`);
  const r = rows[0];
  const hist = await db.get(`tw_scores?ticker=eq.${enc(t)}&order=as_of.desc&limit=14&select=as_of,score,growth,validated,accessibility,attention`).catch(() => []);
  const pts = hist.slice().reverse();
  const extra = { spark: sparkline(pts), n: pts.length, first: pts[0] && pts[0].score, drivers: driversText(scoreDrivers(pts)) };
  extra.tenure = await tenureLine(db, r, true);
  if (r.sector && r.board === "tw_main") {
    const peers = await db.get(`tw_latest_board?board=eq.tw_main&sector=eq.${enc(r.sector)}&select=ticker&order=score.desc&limit=200`).catch(() => []);
    const i = peers.findIndex((p) => p.ticker === t);
    if (i >= 0) extra.sectorRank = [i + 1, peers.length];
  }
  let watching = null;
  try {
    const uid = await db.ownerId();
    watching = (await db.get(`user_watch?user_id=eq.${uid}&ticker=eq.${enc(t)}&select=ticker&limit=1`)).length > 0;
  } catch (_) { /* buttons still work */ }
  extra.freshLogin = !!dash;
  return withQuick([twStockCard(r, extra)], [
    watching ? qr("移出自選", "刪 " + t) : qr("加入自選", "加 " + t), qr("設提醒", "提醒 " + t), qr("法人動向", "大戶 " + t), qr("台股榜單", "台股"),
    qr('解讀', '解讀 ' + t), qr('筆記', '讀筆記 ' + t),
    ...(r.sector ? [qr(("同產業 " + r.sector).slice(0, 20), "台股產業 " + r.sector)] : []),
  ]);
}

export async function run(cmd, db, ctx) {
  const dash = env("DASHBOARD_URL");
  switch (cmd.cmd) {
    case 'radar': case 'value': case 'researchcards': case 'researchstock':
      return research({...cmd,tw:cmd.ticker ? isTw(cmd.ticker) : cmd.tw}, db, ctx);
    case 'status': return systemStatus(db);
    case 'preferences': {
      const uid = await db.ownerId();
      const p = (await db.get(`line_preferences?user_id=eq.${uid}&limit=1`))[0] || {};
      return withQuick([preferencesCard(p)], [qr('預設台股', '預設台股'), qr('預設美股', '預設美股'), qr('清除偏好', '清除偏好')]);
    }
    case 'setpreference': case 'remember': case 'forgetpreferences': {
      const uid=await db.ownerId();
      const p=(await db.get(`line_preferences?user_id=eq.${uid}&limit=1`))[0] || {};
      const market=cmd.cmd==='forgetpreferences'?'us':cmd.cmd==='remember'?(isTw(cmd.ticker)?'tw':'us'):(cmd.tw?'tw':'us');
      const focus=cmd.cmd==='forgetpreferences'?null:cmd.cmd==='remember'?cmd.ticker:p.focus_ticker || null;
      await db.send('POST','line_preferences?on_conflict=user_id',{user_id:uid,market,focus_ticker:focus,updated_at:ctx.eventTime || new Date().toISOString()},'resolution=merge-duplicates,return=minimal');
      return withQuick(say(cmd.cmd==='forgetpreferences'?'已清除個人偏好與目前對話選擇，自選、筆記及研究卡仍保留。':cmd.cmd==='remember'?`已記住 ${cmd.ticker}，下次對話可接續研究。`:`已設定預設${market==='tw'?'台股':'美股'}。`),[qr('查看設定','我的設定')]);
    }
    case 'message': return withQuick(say(cmd.text), (cmd.choices || []).map((x) => qr(x.label, x.text)));
    case 'reset': return withQuick(say('已重設目前市場、股票與頁碼。'), MAIN_QUICK);
    case 'explain': case 'explanation': return explain(cmd, db, ctx);
    case 'explainhelp': return withQuick(say('想解讀哪一檔？\n輸入「解讀 2330」或「解讀 輝達」，也可以先查股票，再點「個股解讀」。\n目前提供評分重點、風險及資料缺口。'), [qr('台積電', '解讀 2330'), qr('輝達', '解讀 輝達'), qr('我的自選', '自選')]);
    case 'notes': {
      const uid = await db.ownerId(), q = cleanName(cmd.q);
      const rows = await db.get(`user_watch?user_id=eq.${uid}&note=neq.&select=ticker,note,updated_at&order=updated_at.desc&limit=10${q ? '&note=ilike.*' + enc(q) + '*' : ''}`);
      if (!rows.length) return say(q ? `沒有符合「${q}」的筆記。` : '還沒有筆記。例：筆記 2330 關注下次營收。');
      return withQuick([notesCard(rows, q)], rows.map((r) => qr(r.ticker, '讀筆記 ' + r.ticker)));
    }
    case 'readnote': case 'clearnote': {
      const uid = await db.ownerId();
      const path = `user_watch?user_id=eq.${uid}&ticker=eq.${enc(cmd.ticker)}`;
      if (cmd.cmd === 'clearnote') {
        await db.send('PATCH', path, { note: '', updated_at: new Date().toISOString() });
        return say(`已清除 ${cmd.ticker} 筆記。`);
      }
      const row = (await db.get(path + '&select=note&limit=1'))[0];
      return withQuick([noteCard(cmd.ticker, row?.note)], [qr('查看股票', cmd.ticker)]);
    }
    case "help": return withQuick([helpCard()], MAIN_QUICK);
    case "more": {
      return withQuick([moreCard(dash, false, cmd.tw)], cmd.tw ? TW_QUICK.slice(0, 5) : MAIN_QUICK.slice(0, 5));
    }
    case "temp": {
      const rows = {};
      await Promise.all(TEMP_SERIES.map(async ([id]) => {
        rows[id] = await db.get(`macro_series?series_id=eq.${id}&order=as_of.desc&limit=2&select=series_id,as_of,value,label`).catch(() => []);
      }));
      return withQuick([temperatureCard(rows)],
        [qr("設 VIX 提醒", "提醒 VIX"), qr("設台股波動提醒", "提醒 台股波動"), qr("設 FNG 提醒", "提醒 FNG"), qr("儀表板", "儀表板"), qr("今日", "今日")]);
    }
    case "dash": {
      const d = await dashLink(db, dash, cmd.ticker);
      if (!d.url) return say("還沒設定 DASHBOARD_URL。");
      if (!d.oneTime) return withQuick(say('暫時無法建立網頁登入連結。請稍後點「重新開啟網頁」，不需要先去信箱驗證。'), [qr('重新開啟網頁', '儀表板' + (cmd.ticker ? ' ' + cmd.ticker : ''))]);
      return [loginCard(d.url, cmd.ticker)];
    }
    case "stock": {
      if (isTw(cmd.ticker)) return twStock(cmd, db, dash);
      const rows = await db.get(`latest_board?ticker=eq.${enc(cmd.ticker)}&limit=1`);
      if (!rows.length) {
        const found = cmd.noFallback ? null : await findByName(db, cmd.raw || cmd.ticker);
        return found || say(`找不到 ${cmd.ticker}。只有已評分的股票查得到。`);
      }
      const [sm, hist] = await Promise.all([
        db.get(`smart_money?ticker=eq.${enc(cmd.ticker)}&limit=1`),
        db.get(`scores?ticker=eq.${enc(cmd.ticker)}&order=as_of.desc&limit=14&select=as_of,score,growth,validated,accessibility,attention`).catch(() => []),
      ]);
      const pts = hist.slice().reverse();
      const extra = { spark: sparkline(pts), n: pts.length, first: pts[0] && pts[0].score, drivers: driversText(scoreDrivers(pts)) };
      extra.tenure = await tenureLine(db, rows[0], false);
      if (rows[0].sector && rows[0].board === "main") {
        const peers = await db.get(`latest_board?board=eq.main&sector=eq.${enc(rows[0].sector)}&select=ticker&order=score.desc&limit=200`).catch(() => []);
        const i = peers.findIndex((r) => r.ticker === cmd.ticker);
        if (i >= 0) extra.sectorRank = [i + 1, peers.length];
      }
      let watching = null;
      try {
        const uid = await db.ownerId();
        watching = (await db.get(`user_watch?user_id=eq.${uid}&ticker=eq.${enc(cmd.ticker)}&select=ticker&limit=1`)).length > 0;
      } catch (_) { /* buttons still work without knowing the watch state */ }
      const t = cmd.ticker;
      extra.freshLogin = !!dash;
      return withQuick([stockCard(rows[0], sm[0], dash, extra)], [
        watching ? qr("移出自選", "刪 " + t) : qr("加入自選", "加 " + t), qr("設提醒", "提醒 " + t), qr("大戶訊號", "大戶 " + t), qr("榜單", "榜單"), qr('解讀', '解讀 ' + t), qr('筆記', '讀筆記 ' + t),
      ]);
    }
    case "compare": {
      if (cmd.a === cmd.b) return say("請給兩檔不同的股票。");
      const tw = isTw(cmd.a);
      if (tw !== isTw(cmd.b)) return say("美股和台股的分數是各自市場內比出來的，不能直接比。請給同一個市場的兩檔。");
      const rows = await db.get(`${mk(tw).view}?ticker=in.(${enc(cmd.a)},${enc(cmd.b)})`);
      const A = rows.find((r) => r.ticker === cmd.a), B = rows.find((r) => r.ticker === cmd.b);
      if (!A || !B) return say(`找不到 ${!A ? cmd.a : cmd.b}。`);
      return withQuick([compareCard(A, B, tw)], [qr(cmd.a, cmd.a), qr(cmd.b, cmd.b), tw ? qr("台股榜單", "台股") : qr("榜單", "榜單")]);
    }
    case "alertmenu": {
      if (isMacroTicker(cmd.ticker)) {
        const mc = MACRO[cmd.ticker];
        const last = (await db.get(`macro_series?series_id=eq.${mc.id}&order=as_of.desc&limit=1&select=as_of,value`).catch(() => []))[0];
        const now = last ? `目前 ${Number(last.value).toFixed(mc.id === "crypto_fng" ? 0 : 1)}（${String(last.as_of).slice(0, 10)}）` : "還沒有讀數";
        const opts = mc.opts.map((o) => [`${mc.name}${o}`, `提醒 ${mc.alias}${o}`]);
        return withQuick([alertMenuCard(`${mc.name} 提醒`, now, opts, opts[0][1])], opts.map(([l, c]) => qr(l, c)));
      }
      const tw = isTw(cmd.ticker);
      const rows = await db.get(`${mk(tw).view}?ticker=eq.${enc(cmd.ticker)}&limit=1`);
      if (!rows.length) return say(`找不到 ${cmd.ticker}，沒有可設定的條件。`);
      const r = rows[0], t = cmd.ticker, sc = Math.round(r.score);
      const opts = [`分數>${sc + 5}`, `分數>${sc + 10}`, `分數<${Math.max(0, sc - 5)}`];
      if (r.rank > 10) opts.push("排名<=10");
      if (r.rank > 20) opts.push("排名<=20");
      const list = opts.map((o) => [o, `提醒 ${t} ${o}`]);
      const now = `目前 ${num(r.score)} 分，${tw ? "台股" : ""}${r.board === "main" || r.board === "tw_main" ? "主榜" : "觀察"}第 ${r.rank} 名`;
      return withQuick([alertMenuCard(`${t} 提醒`, now, list, list[0][1])], list.map(([l, c]) => qr(l, c)));
    }
    case "top": {
      const S = mk(cmd.tw), pg = cmd.page || 1, from = (pg - 1) * 10;
      const rows = await db.get(`${S.view}?board=eq.${S.main}&order=rank.asc&limit=10&offset=${from}`);
      const home = cmd.tw ? qr("台股榜單", "台股") : qr("榜單", "榜單");
      if (!rows.length && cmd.tw && pg === 1) return withQuick(say(TW_BUILDING), MAIN_QUICK);
      if (!rows.length) return withQuick(say("沒有更多了。"), [home]);
      const more = rows.length === 10 && pg < 15 ? [qr("下一頁", (cmd.tw ? "台股 " : "榜單 ") + (pg + 1))] : [];
      const name = cmd.tw ? "台股主榜" : "主榜";
      return withQuick([topCard(rows, pg === 1 ? `${name}前 10 名` : `${name}第 ${from + 1}–${from + rows.length} 名`)], [...more, ...(cmd.tw ? TW_QUICK : MAIN_QUICK)]);
    }
    case "watch": {
      const uid = await db.ownerId();
      const w = await db.get(`user_watch?user_id=eq.${uid}&select=ticker,note`);
      if (!w.length) return withQuick(say("自選是空的。輸入「加 NRXS」開始，可一次加多檔：加 NRXS ACOG。"), [qr("榜單", "榜單"), qr("今日", "今日")]);
      const usW = w.filter((x) => !isTw(x.ticker)), twW = w.filter((x) => isTw(x.ticker));
      const inList = (xs) => xs.map((x) => enc(x.ticker)).join(",");
      const [rows, twRows] = await Promise.all([
        usW.length ? db.get(`latest_board?ticker=in.(${inList(usW)})&order=score.desc`) : Promise.resolve([]),
        twW.length ? db.get(`tw_latest_board?ticker=in.(${inList(twW)})&order=score.desc`).catch(() => []) : Promise.resolve([]),
      ]);
      const have = new Set([...rows, ...twRows].map((r) => r.ticker));
      const missing = w.filter((x) => !have.has(x.ticker)).map((x) => x.ticker);
      const both = rows.length && twRows.length;
      const msgs = [];
      if (rows.length || !twRows.length) msgs.push(topCard(rows, (both ? "美股自選 " : "自選 ") + rows.length + " 檔"));
      if (twRows.length) msgs.push(topCard(twRows, (both ? "台股自選 " : "自選 ") + twRows.length + " 檔"));
      if (missing.length) msgs.push(...say("今天沒有評分資料：" + missing.join("、")));
      return withQuick(msgs, [qr("今日", "今日"), qr("週報", "週報"), qr("榜單", "榜單"), qr("更多功能", "更多功能")]);
    }
    case "add": case "del": case "note": {
      if (cmd.cmd === 'note' && !cmd.text) return run({ cmd: 'readnote', ticker: cmd.ticker }, db, ctx);
      if (cmd.cmd === 'note' && cmd.text.length > 2000) return say('筆記請控制在 2,000 字以內。');
      const uid = await db.ownerId();
      const list = cmd.tickers && cmd.tickers.length ? cmd.tickers : [cmd.ticker];
      if (cmd.cmd === "del") {
        await db.send("DELETE", `user_watch?user_id=eq.${uid}&ticker=in.(${list.map(enc).join(",")})`);
        return withQuick(say(`已從自選移除 ${list.join("、")}。`), [qr("自選", "自選")]);
      }
      if (cmd.cmd === "add" && list.length > 1) {
        const usL = list.filter((x) => !isTw(x)), twL = list.filter(isTw);
        const got = await Promise.all([
          usL.length ? db.get(`entities?ticker=in.(${usL.map(enc).join(",")})&select=ticker`) : Promise.resolve([]),
          twL.length ? db.get(`tw_entities?ticker=in.(${twL.map(enc).join(",")})&select=ticker`).catch(() => []) : Promise.resolve([]),
        ]);
        const ex = new Set(got.flat().map((r) => r.ticker));
        const ok = list.filter((x) => ex.has(x)), bad = list.filter((x) => !ex.has(x));
        const now = new Date().toISOString();
        if (ok.length) await db.send("POST", "user_watch?on_conflict=user_id,ticker", ok.map((x) => ({ user_id: uid, ticker: x, updated_at: now })), "resolution=merge-duplicates,return=minimal");
        return withQuick(say((ok.length ? `已加入自選：${ok.join("、")}。` : "沒有加入任何股票。") + (bad.length ? `\n找不到：${bad.join("、")}。` : "")), [qr("自選", "自選")]);
      }
      const ex = await db.get(`${mk(isTw(cmd.ticker)).ent}?ticker=eq.${enc(cmd.ticker)}&select=ticker&limit=1`);
      if (!ex.length) return say(`找不到 ${cmd.ticker}，沒有加入。`);
      const row = { user_id: uid, ticker: cmd.ticker, updated_at: new Date().toISOString() };
      if (cmd.cmd === "note") row.note = cmd.text;
      await db.send("POST", "user_watch?on_conflict=user_id,ticker", [row], "resolution=merge-duplicates,return=minimal");
      return withQuick(say(cmd.cmd === "note" ? `已更新 ${cmd.ticker} 的筆記。` : `已加入自選：${cmd.ticker}。`), [qr("自選", "自選"), qr("設提醒", "提醒 " + cmd.ticker)]);
    }
    case "smart": {
      if (cmd.tw || (cmd.ticker && isTw(cmd.ticker))) return twFlows(cmd, db);
      if (cmd.ticker) {
        const one = await db.get(`smart_money?ticker=eq.${enc(cmd.ticker)}&limit=1`);
        if (!one.length || !(one[0].tags || []).length) return withQuick(say(`${cmd.ticker} 目前沒有大戶訊號。`), [qr(cmd.ticker, cmd.ticker)]);
        return withQuick([smartCard(one[0])], [qr(cmd.ticker, cmd.ticker)]);
      }
      const rows = await db.get("smart_money?score=gt.0&order=score.desc&limit=10");
      if (!rows.length) return say("目前沒有大戶訊號。");
      return [smartListCard(rows)];
    }
    case "industry": {
      const S = mk(cmd.tw), pre = cmd.tw ? "台股" : "";
      if (!cmd.q) {
        const rows = await db.get(`${S.view}?board=eq.${S.main}&select=sector&limit=1000`);
        const c = {};
        rows.forEach((r) => { if (r.sector) c[r.sector] = (c[r.sector] || 0) + 1; });
        const all = Object.entries(c).sort((a, b) => b[1] - a[1]), list = all.slice(0, 24);
        if (!list.length) return say(`${pre}主榜目前沒有產業資料。`);
        return [industryCard(list, all.length, pre)];
      }
      const rows = await db.get(`${S.view}?board=eq.${S.main}&sector=ilike.*${enc(cmd.q)}*&order=rank.asc&limit=5`);
      if (!rows.length) return say(`${pre}主榜裡沒有符合「${cmd.q}」的產業。輸入「${pre}產業」看清單。`);
      return [topCard(rows, rows[0].sector + " 前 5 名")];
    }
    case "raise": {
      const rows = await db.get("fundraises?order=filed_at.desc&limit=6");
      if (!rows.length) return say("還沒有 Reg CF 資料。");
      return [raiseCard(rows)];
    }
    case "report": {
      const S = mk(cmd.tw), pre = cmd.tw ? "台股" : "";
      const rows = await db.get(`${S.report}?order=as_of.desc,horizon.asc&limit=400`).catch(() => []);
      if (!rows.length) return say(`${pre}成績單還沒有資料，要累積 5 個交易日以上。`);
      const mkt = cmd.tw ? "tw" : "us";
      const [buckets, capture] = await Promise.all([
        db.get(`score_bucket_card?market=eq.${mkt}&order=as_of.desc&limit=3000`).catch(() => []),
        db.get(`capture_card?market=eq.${mkt}&order=as_of.desc,horizon.asc&limit=400`).catch(() => []),
      ]);
      return [reportCard(rows, buckets, S.bench, pre, capture)];
    }
    case "today": {
      const S = mk(cmd.tw);
      const dates = (await db.get(`${S.scores}?board=eq.${S.main}&rank=eq.1&select=as_of&order=as_of.desc&limit=2`)).map((r) => r.as_of);
      if (!dates.length) return say("還沒有評分資料。");
      if (cmd.tw && !(await db.get(`${S.view}?select=as_of&limit=1`)).length) return withQuick(say(TW_BUILDING), MAIN_QUICK);
      const cols = "ticker,board,rank,score";
      const [cur, prev] = await Promise.all([
        db.get(`${S.scores}?as_of=eq.${enc(dates[0])}&board=eq.${S.main}&select=${cols}&limit=1000`),
        dates[1] ? db.get(`${S.scores}?as_of=eq.${enc(dates[1])}&board=eq.${S.main}&select=${cols}&limit=1000`) : Promise.resolve([]),
      ]);
      const uid = await db.ownerId();
      const w = (await db.get(`user_watch?user_id=eq.${uid}&select=ticker`)).filter((x) => isTw(x.ticker) === !!cmd.tw);
      let wr = { cur: [], prev: [] };
      if (w.length) {
        const list = w.map((x) => enc(x.ticker)).join(",");
        wr = { cur: await db.get(`${S.scores}?as_of=eq.${enc(dates[0])}&ticker=in.(${list})&select=${cols}`),
               prev: dates[1] ? await db.get(`${S.scores}?as_of=eq.${enc(dates[1])}&ticker=in.(${list})&select=${cols}`) : [] };
      }
      const sm = {};
      let raises = [];
      if (!cmd.tw) { // smart money and Reg CF are US-only
        (await db.get("smart_money?score=gt.0&select=ticker,tags&limit=500")).forEach((r) => { sm[r.ticker] = r; });
        const since = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
        raises = await db.get(`fundraises?filed_at=gte.${since}&form_type=eq.C&select=issuer&limit=6`);
      }
      const secs = todaySections(cur, prev, wr, sm, raises);
      const head = `${dataAge(dates[0], new Date(), !!cmd.tw).label}${dates[1] ? "（對比 " + String(dates[1]).slice(0, 10) + "）" : ""}`;
      const names = {};
      if (cmd.tw) {   // Taiwan codes mean little without the company name
        const codes = [...new Set(secs.flatMap((x) => x.items.map((i) => i.ticker)).filter(Boolean))];
        if (codes.length) (await db.get(`tw_entities?ticker=in.(${codes.map(enc).join(",")})&select=ticker,name`).catch(() => [])).forEach((r) => { names[r.ticker] = r.name || ""; });
      }
      return withQuick([todayCard(secs, head, !!cmd.tw, names)],
        cmd.tw ? [qr("台股週報", "台股週報"), qr("自選", "自選"), qr("台股榜單", "台股"), qr("美股今日", "今日")] : [qr("週報", "週報"), qr("自選", "自選"), qr("榜單", "榜單"), qr("台股今日", "台股今日")]);
    }
    case "week": {
      const S = mk(cmd.tw);
      const rows = await db.get(`${S.view}?board=eq.${S.main}&select=ticker,${cmd.tw ? "name," : ""}score,score_7d,as_of&limit=1000`);
      const uid = await db.ownerId();
      const w = new Set((await db.get(`user_watch?user_id=eq.${uid}&select=ticker`)).map((x) => x.ticker).filter((t) => isTw(t) === !!cmd.tw));
      const secs = weekSections(rows, w);
      const age = dataAge(rows[0] && rows[0].as_of, new Date(), !!cmd.tw).label;
      return withQuick([secs.length ? weekCard(secs, cmd.tw ? "台股週報" : "週報", age, weekLead(rows), !!cmd.tw) : say("還沒有 7 日前的資料可以比。")[0]],
        cmd.tw ? [qr("台股今日", "台股今日"), qr("自選", "自選"), qr("台股榜單", "台股"), qr("美股週報", "週報")] : [qr("今日", "今日"), qr("自選", "自選"), qr("榜單", "榜單"), qr("台股週報", "台股週報")]);
    }
    case "alert": {
      const uid = await db.ownerId();
      const macro = isMacroTicker(cmd.ticker);
      if (!macro) {
        const ex = await db.get(`${mk(isTw(cmd.ticker)).ent}?ticker=eq.${enc(cmd.ticker)}&select=ticker&limit=1`);
        if (!ex.length) return say(`找不到 ${cmd.ticker}，沒有設定。`);
      }
      const mine = await db.get(`user_alerts?user_id=eq.${uid}&fired_at=is.null&select=id`);
      if (mine.length >= 20) return say("未觸發的提醒已達 20 則上限，先刪一些。");
      const same = await db.get(`user_alerts?user_id=eq.${uid}&ticker=eq.${enc(cmd.ticker)}&metric=eq.${cmd.metric}&op=eq.${enc(cmd.op)}&value=eq.${cmd.value}&fired_at=is.null&select=id&limit=1`);
      if (same.length) return say('相同條件的提醒已存在。');
      await db.send("POST", "user_alerts", [{ user_id: uid, ticker: cmd.ticker, metric: cmd.metric, op: cmd.op, value: cmd.value }]);
      if (macro) {
        const mc = MACRO[cmd.ticker];
        return say(`已設定：${mc.name} 讀數${cmd.op}${cmd.value}。\n收盤後判斷，成立時放進${mc.tw ? "台股" : "美股"}下一次摘要，只通知一次。`);
      }
      return say(`已設定：${cmd.ticker} ${cmd.metric === "score" ? "分數" : "排名"}${cmd.op}${cmd.value}。\n收盤後判斷，成立時放進該市場下一次摘要，只通知一次。`);
    }
    case "alerts": {
      const uid = await db.ownerId();
      const rows = await db.get(`user_alerts?user_id=eq.${uid}&order=created_at.asc&select=ticker,metric,op,value,fired_at`);
      if (!rows.length) return say("沒有提醒。例：提醒 NRXS 分數>70");
      return [alertsCard(rows)];
    }
    case "delalert": {
      const uid = await db.ownerId();
      await db.send("DELETE", `user_alerts?user_id=eq.${uid}&ticker=eq.${enc(cmd.ticker)}`);
      return say(`已刪除 ${isMacroTicker(cmd.ticker) ? MACRO[cmd.ticker].name : cmd.ticker} 的提醒。`);
    }
    case "dates": {
      const uid = await db.ownerId();
      const cards = await db.get(`research_cards?user_id=eq.${uid}&review_on=not.is.null&status=neq.rejected&select=ticker,market,review_on,status,next_step&order=review_on.asc&limit=100`).catch(() => []);
      return [datesCard(cards)];
    }
    case "notify": {
      const uid = await db.ownerId();
      const p = (await db.get(`line_preferences?user_id=eq.${uid}&select=digest_us,digest_tw&limit=1`).catch(() => []))[0] || {};
      return [notifyCard(p)];
    }
    case "setnotify": {
      const uid = await db.ownerId();
      const col = cmd.tw ? "digest_tw" : "digest_us", name = cmd.tw ? "台股" : "美股";
      await db.send("POST", "line_preferences?on_conflict=user_id", { user_id: uid, [col]: cmd.on, updated_at: ctx.eventTime || new Date().toISOString() }, "resolution=merge-duplicates,return=minimal");
      return withQuick(say(cmd.on ? `已開啟${name}每日摘要，下一次收盤資料更新後會推播。` : `已關閉${name}每日摘要（LINE）。成立的提醒會保留，重新開啟後再通知。`), [qr("通知設定", "通知設定")]);
    }
    case "quota": { const q = await ctx.quota(); return typeof q === "string" ? say(q) : [quotaCard(q)]; }
    case "menu": return say(await ctx.setupMenu());
    default: {
      const found = cmd.cmd === "unknown" ? await findByName(db, cmd.text) : null;
      if (found) return found;
      const sug = suggest(cmd.text);
      return sug.length
        ? withQuick(say("看不懂「" + String(cmd.text || "").slice(0, 30) + "」。你是不是要："), sug.map((w) => qr(w, w)))
        : withQuick(say("看不懂「" + String(cmd.text || "").slice(0, 30) + "」。輸入股票代號，或點下方按鈕。"), [...MAIN_QUICK.slice(0, 5), qr("說明", "說明")]);
    }
  }
}

