// Supabase REST with the service role, and one-time dashboard links.
export const env = (k) => (typeof Deno !== "undefined" ? Deno.env.get(k) : process.env[k]) || "";
export function deepLink(base, ticker) { return base ? base.replace(/\/?$/, "/") + "#t=" + encodeURIComponent(ticker) : ""; }

export function makeDb(fetchFn) {
  const base = env("SUPABASE_URL").replace(/\/$/, ""), key = env("SUPABASE_SERVICE_ROLE_KEY");
  const h = { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" };
  const sig = () => (typeof AbortSignal !== "undefined" && AbortSignal.timeout ? { signal: AbortSignal.timeout(7500) } : {});
  const get = async (path) => {
    const r = await fetchFn(base + "/rest/v1/" + path, { headers: h, ...sig() });
    if (!r.ok) throw new Error("db " + r.status + " " + (await r.text()).slice(0, 200));
    return r.json();
  };
  const send = async (method, path, body, prefer) => {
    const r = await fetchFn(base + "/rest/v1/" + path, { method, headers: { ...h, Prefer: prefer || "return=minimal" }, body: body ? JSON.stringify(body) : undefined, ...sig() });
    if (!r.ok) throw new Error("db " + r.status + " " + (await r.text()).slice(0, 200));
  };
  let uid = env("OWNER_UID") || null;
  const ownerId = async () => {
    if (uid) return uid;
    const r = await fetchFn(base + "/auth/v1/admin/users?per_page=2", { headers: h, ...sig() });
    if (!r.ok) throw new Error("auth " + r.status);
    const users = (await r.json()).users || [];
    if (users.length !== 1) throw new Error("Set OWNER_UID when the dashboard does not have exactly one user");
    uid = users[0].id;
    email = users[0].email || null;
    return uid;
  };
  // One-time sign-in link for the dashboard (Supabase admin generate_link): no email is sent, the link logs the
  // owner straight in. Single use, expires with the project's OTP expiry (default 1 hour). Only ever sent to the owner.
  let email = null;
  const magicLink = async (redirectTo) => {
    await ownerId();
    if (!email) {
      const r = await fetchFn(base + "/auth/v1/admin/users/" + encodeURIComponent(uid), { headers: h, ...sig() });
      if (!r.ok) return null;
      const data = await r.json(), u = data.user || data;
      email = (u && u.email) || null;
    }
    if (!email) return null;
    const r = await fetchFn(base + "/auth/v1/admin/generate_link", {
      method: "POST", headers: h, body: JSON.stringify({ type: "magiclink", email, redirect_to: redirectTo }), ...sig(),
    });
    if (!r.ok) { console.error("generate_link", r.status); return null; }
    const j = await r.json();
    return dashboardLoginUrl(redirectTo, j);
  };
  const rpc = async (name, body) => {
    const r = await fetchFn(base + '/rest/v1/rpc/' + name, { method: 'POST', headers: h, body: JSON.stringify(body), ...sig() });
    if (!r.ok) throw new Error('rpc ' + name + ' ' + r.status);
    return r.json();
  };
  return { get, send, ownerId, magicLink, rpc };
}

// dashboard URL that signs the owner in without email; falls back to the plain URL
export function dashboardLoginUrl(target, result) {
  // A fragment isn't sent to GitHub Pages or followed by HTTP-only link previews.
  // The dashboard exchanges it directly with Supabase, avoiding redirect/hash loss.
  const token = result.hashed_token || result.properties?.hashed_token;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,256}$/.test(token)) return null;
  const url = new URL(target);
  if (url.protocol !== 'https:') return null;
  url.hash = new URLSearchParams({ line_token: token, type: 'email' }).toString();
  return url.href;
}

export async function dashLink(db, dash, ticker) {
  if (!dash) return { url: "", oneTime: false };
  const plain = ticker ? deepLink(dash, ticker) : dash;
  if (!db.magicLink) return { url: plain, oneTime: false };
  try {
    const target = dash.replace(/\/?$/, "/") + (ticker ? "?t=" + encodeURIComponent(ticker) : "");
    const url = await db.magicLink(target);
    return url ? { url, oneTime: true } : { url: plain, oneTime: false };
  } catch (_) { return { url: plain, oneTime: false }; }
}

