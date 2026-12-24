import { statusCard } from './cards/tools.ts';
// No request text, credentials or provider response bodies are written to logs.
export async function reply(fetchFn, token, replyToken, messages) {
  try {
    const r=await fetchFn('https://api.line.me/v2/bot/message/reply',{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify({replyToken,messages:messages.slice(0,5)}),signal:AbortSignal.timeout(7500),
    });
    if (r.ok) return {status:'replied',error:null};
    return {status:r.status===429 || r.status>=500 ? 'retry':'failed',error:'reply_http_'+r.status};
  } catch (_) { return {status:'retry',error:'reply_network'}; }
}

export function durableReply(cmd, messages) {
  // Never persist a dashboard sign-in capability. Replays direct the owner to request a fresh link.
  return cmd.cmd==='dash' ? [{type:'text',text:'網頁登入連結請重新取得：傳送「儀表板」即可，不需要收 Email。'}] : messages;
}

export async function systemStatus(db) {
  const [events,deliveries]=await Promise.all([
    db.get('line_events?or=(error_code.not.is.null,status.eq.retry,status.eq.failed)&select=status,error_code,updated_at&order=updated_at.desc&limit=5'),
    db.get('line_deliveries?delivery_key=like.line:*&select=status,last_error,attempted_at,sent_at&order=created_at.desc&limit=5'),
  ]);
  return [statusCard(events,deliveries)];
}
