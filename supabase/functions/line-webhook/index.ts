// LINE chat bot for ONE person (the owner). Replies are free (reply messages are not counted in the LINE quota).
// Secrets (Supabase > Edge Functions > Secrets): LINE_CHANNEL_SECRET, LINE_CHANNEL_TOKEN, LINE_USER_ID, DASHBOARD_URL (optional).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. Deploy with JWT verification OFF (LINE has no JWT);
// the request is authenticated by the LINE signature instead.
//
// Where things live:  index.ts webhook plumbing · commands.ts what was typed · handlers.ts one case per command ·
// cards/*.ts what each reply looks like · ui.ts shared card parts · theme.json colours (also used by crawler/line_cards.py) ·
// format.ts numbers, dates, labels · db.ts Supabase · assistant.ts context · research.ts, ai.ts, delivery.ts, richmenu.ts.
import { resolveInput, nextSession, sessionWithPreferences } from './assistant.ts';
import { parseCommand, ALIASES } from './commands.ts';
import { env, makeDb } from './db.ts';
import { run } from './handlers.ts';
import { reply, durableReply } from './delivery.ts';
import menuConfig from './menu.json' with { type: 'json' };
import { syncRichMenus } from './richmenu.ts';
export * from './format.ts';
export * from './commands.ts';
export { withQuick } from './ui.ts';
export { dashLink, dashboardLoginUrl } from './db.ts';
export { run, findByName } from './handlers.ts';
export * from './cards/stock.ts';
export * from './cards/lists.ts';
export * from './cards/changes.ts';
export * from './cards/report.ts';
export * from './cards/market.ts';
export * from './cards/tools.ts';
export { MENU, MENU_TW, MENU_W, MENU_H, MENU_TAB_H, menuAreas } from './richmenu.ts';

// ── LINE plumbing ───────────────────────────────────────────────────────────
export async function verifySignature(body, signature, secret) {
  if (!secret || !signature) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  let bin = ""; mac.forEach((b) => (bin += String.fromCharCode(b)));
  const expect = btoa(bin);
  if (expect.length !== signature.length) return false;
  let diff = 0; for (let i = 0; i < expect.length; i++) diff |= expect.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

export const TIMEOUT_MS = 8000; // reply tokens last ~1 minute; answer within 8s or say so
const TIMEOUT = Symbol("timeout");
const WRITE_CMDS = new Set(["add", "del", "note", "clearnote", "alert", "delalert", "menu", "setnotify", "setpreference", "remember", "forgetpreferences"]);
export const timeoutText = (cmd) => WRITE_CMDS.has(cmd.cmd)
  ? "資料庫回應太慢（超過 8 秒）。這個操作可能已完成，請用「自選」、「我的筆記」、「提醒清單」或「我的設定」確認。"
  : "資料庫回應太慢（超過 8 秒），可能剛從休眠醒來。請再輸入一次。";
function withTimeout(p, ms) {
  p.catch(() => {}); // a late failure after the timeout must not become an unhandled rejection
  let t;
  const to = new Promise((res) => { t = setTimeout(() => res(TIMEOUT), ms); });
  return Promise.race([p, to]).finally(() => clearTimeout(t));
}

async function quotaText(fetchFn) {
  const h = { Authorization: "Bearer " + env("LINE_CHANNEL_TOKEN") };
  try {
    const [q, u] = await Promise.all([fetchFn("https://api.line.me/v2/bot/message/quota", { headers: h }), fetchFn("https://api.line.me/v2/bot/message/quota/consumption", { headers: h })]);
    if (!q.ok || !u.ok) return "查不到額度（" + q.status + "/" + u.status + "）。";
    const qj = await q.json(), uj = await u.json();
    return { used: Number(uj.totalUsage) || 0, limit: qj.type === 'limited' ? qj.value : null, cap: Number(env('LINE_MONTHLY_CAP') || 100) };
  } catch (e) { return "查額度失敗：" + String(e).slice(0, 80); }
}

async function setupMenu(fetchFn) {
  const dash = env('DASHBOARD_URL');
  if (!dash) return '缺少 DASHBOARD_URL，無法取得選單圖片。';
  try {
    const images = {};
    for (const [key, market] of Object.entries(menuConfig.markets)) {
      const res = await fetchFn(dash.replace(/\/?$/, '/') + market.image + '?v=' + menuConfig.version,
        { signal: AbortSignal.timeout(7500) });
      if (!res.ok) throw new Error('找不到選單圖片（HTTP ' + res.status + '）');
      images[key] = new Uint8Array(await res.arrayBuffer());
    }
    await syncRichMenus(fetchFn, { token: env('LINE_CHANNEL_TOKEN'), owner: env('LINE_USER_ID'), images });
    return '研究助理選單已更新（美股／台股）。現在可直接點「個股解讀」與「我的筆記」。';
  } catch (error) { return '選單更新失敗：' + error.message; }
}

export async function handle(req, fetchFn = fetch) {
  if (req.method !== "POST") return new Response("ok");
  const body = await req.text();
  if (!(await verifySignature(body, req.headers.get("x-line-signature"), env("LINE_CHANNEL_SECRET")))) return new Response("bad signature", { status: 401 });
  const owner = env("LINE_USER_ID");
  let payload; try { payload = JSON.parse(body); } catch { return new Response("ok"); }
  const db = makeDb(fetchFn);
  let retryNeeded = false;
  for (const ev of payload.events || []) {
    if (!owner || ev.source?.userId !== owner || ev.source?.type !== 'user') continue;
    const menu = ev.type === 'postback' && /^menu=(us|tw)$/.exec(ev.postback?.data || '');
    if (!menu && (ev.type !== 'message' || ev.message?.type !== 'text')) continue;
    if (!ev.webhookEventId) continue;
    const attempt=crypto.randomUUID(), args={p_event_id:ev.webhookEventId,p_attempt:attempt};
    try {
      const claim=await db.rpc('begin_line_event',args);
      if (claim.action==='done') continue;
      if (claim.action==='busy') { retryNeeded=true; continue; }
      let out=claim.messages || [], executing={cmd:'unknown'}, issue=null, timedOut=false;
      if (claim.action==='execute') {
        const task=async()=>{
          const uid=await db.ownerId();
          const [sessions,prefs]=await Promise.all([
            db.get(`line_sessions?user_id=eq.${uid}&limit=1`),
            db.get(`line_preferences?user_id=eq.${uid}&limit=1`),
          ]);
          if (timedOut) return [];
          const session=sessionWithPreferences(sessions[0],prefs[0]);
          const cmd=menu?{cmd:'market',tw:menu[1]==='tw'}:await resolveInput(ev.message.text,parseCommand,db,session,ALIASES);
          if (timedOut) return [];
          executing=cmd;
          const eventTime=new Date(ev.timestamp || Date.now()).toISOString();
          const result=menu?[]:await run(cmd,db,{fetchFn,eventTime,
            setupMenu:()=>setupMenu(fetchFn),quota:()=>quotaText(fetchFn),
            waitUntil:typeof EdgeRuntime!=='undefined'?(p)=>EdgeRuntime.waitUntil(p):undefined});
          if (!timedOut) await db.send('POST','line_sessions?on_conflict=user_id',
            {user_id:uid,...nextSession(session,cmd),updated_at:eventTime},'resolution=merge-duplicates,return=minimal');
          return result;
        };
        try {
          out=await withTimeout(task(),TIMEOUT_MS);
          if (out===TIMEOUT) {timedOut=true;issue='operation_timeout';out=menu?[]:[{type:'text',text:timeoutText(executing)}];}
        } catch (_) {
          issue='operation_failed';
          out=menu?[]:[{type:'text',text:WRITE_CMDS.has(executing.cmd)?'操作中斷，可能已完成。請先查看自選、筆記、提醒清單或我的設定。':'查詢失敗，稍後再試。輸入「系統狀態」可查異常。'}];
        }
        const prepared=await db.rpc('prepare_line_reply',{...args,p_messages:durableReply(executing,out),p_error:issue});
        if (!prepared) {retryNeeded=true;continue;}
      } else if (claim.action!=='reply') throw new Error('invalid event claim');
      const result=out.length?await reply(fetchFn,env('LINE_CHANNEL_TOKEN'),ev.replyToken,out):{status:issue?'failed':'replied',error:issue};
      if (result.error || issue) console.error('line_event',JSON.stringify({event:ev.webhookEventId,code:result.error || issue}));
      const saved=await db.rpc('finish_line_reply',{...args,p_status:result.status,p_error:result.error});
      if (!saved || result.status==='retry') retryNeeded=true;
    } catch (_) {
      // Failed persistence must never acknowledge an event or re-run its operation.
      console.error('line_event',JSON.stringify({event:ev.webhookEventId,code:'event_storage_unavailable'}));
      retryNeeded=true;
    }
  }
  return new Response(retryNeeded?'retry pending':'ok',{status:retryNeeded?503:200});
}

if (typeof Deno !== "undefined" && Deno.serve) Deno.serve((req) => handle(req));
