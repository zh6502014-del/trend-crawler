import config from './menu.json' with { type: 'json' };
export const MENU_W = config.width, MENU_H = config.height, MENU_TAB_H = config.tabHeight;
export const MENU = config.markets.us.cells.map((c) => c.text);
export const MENU_TW = config.markets.tw.cells.map((c) => c.text);
export function menuAreas(cells) {
  const tabs = Object.values(config.markets).map((m, i) => ({
    bounds: { ...config.tabAreas[i] },
    action: { type: 'richmenuswitch', richMenuAliasId: m.alias, data: 'menu=' + m.alias.slice(6) },
  }));
  return [...tabs, ...cells.map((text, i) => ({
    bounds: { ...config.cellAreas[i] },
    action: { type: 'message', text },
  }))];
}
const digest = async (bytes) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (x) => x.toString(16).padStart(2, '0')).join('');

// LINE may store a re-encoded copy of an uploaded PNG (seen with images that carry content credentials), so the
// bytes can differ although the picture is identical. Verification therefore compares decoded pixels.
export async function decodePng(input) {
  const b = new Uint8Array(input), sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((x, i) => b[i] === x)) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength), idat = [];
  let width = 0, height = 0, type = -1, plain = false, palette = null;
  for (let at = 8; at + 12 <= b.length;) {
    const size = view.getUint32(at), name = String.fromCharCode(...b.subarray(at + 4, at + 8)), data = b.subarray(at + 8, at + 8 + size);
    if (data.length !== size) return null;
    if (name === 'IHDR') { width = view.getUint32(at + 8); height = view.getUint32(at + 12); type = data[9]; plain = data[8] === 8 && data[12] === 0; }
    if (name === 'PLTE') palette = data;
    if (name === 'IDAT') idat.push(data);
    at += 12 + size;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 6: 4 }[type];
  if (!plain || !channels || (type === 3 && !palette)) return null;
  let raw;
  try { raw = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()); }
  catch { return null; }
  const stride = width * channels, rgb = new Uint8Array(width * height * 3);
  if (raw.length !== (stride + 1) * height) return null;
  let above = new Uint8Array(stride);
  for (let y = 0, out = 0; y < height; y++) {
    const start = y * (stride + 1), filter = raw[start], line = raw.subarray(start + 1, start + 1 + stride);
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? line[x - channels] : 0, up = above[x], corner = x >= channels ? above[x - channels] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner, a = Math.abs(p - left), u = Math.abs(p - up), c = Math.abs(p - corner);
        add = a <= u && a <= c ? left : u <= c ? up : corner;
      }
      line[x] = (line[x] + add) & 255;
    }
    for (let x = 0; x < stride; x += channels) for (let k = 0; k < 3; k++)
      rgb[out++] = type === 3 ? palette[line[x] * 3 + k] : type === 0 ? line[x] : line[x + k];
    above = line;
  }
  return { width, height, rgb };
}
// '' when both files show the same picture, otherwise a short description of the difference.
export async function pictureDifference(sent, stored) {
  const x = new Uint8Array(sent), y = new Uint8Array(stored);
  if (await digest(x) === await digest(y)) return '';
  const sizes = `${x.length} bytes sent, ${y.length} stored, starts ${Array.from(y.subarray(0, 4), (v) => v.toString(16).padStart(2, '0')).join('')}`;
  const [a, b] = [await decodePng(x), await decodePng(y)];
  if (!a || !b) return `not comparable; ${sizes}`;
  if (a.width !== b.width || a.height !== b.height) return `${b.width}x${b.height} instead of ${a.width}x${a.height}; ${sizes}`;
  let count = 0, most = 0;
  for (let i = 0; i < a.rgb.length; i++) { const d = Math.abs(a.rgb[i] - b.rgb[i]); if (d) { count++; if (d > most) most = d; } }
  return count ? `${count} of ${a.rgb.length} samples differ, by up to ${most}; ${sizes}` : '';
}

// New images/definitions are prepared before switching. Old menus remain for rollback.
// Content-derived names make a rerun reuse the same uploaded menus.
export async function syncRichMenus(fetchFn, { token, owner, images }) {
  if (!token || !owner) throw new Error('Missing LINE menu credentials');
  const request = async (path, method = 'GET', body, optional = false, dataHost = false) => {
    const binary = body instanceof Uint8Array;
    const res = await fetchFn(`https://${dataHost ? 'api-data' : 'api'}.line.me/v2/bot/${path}`, {
      method, headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': binary ? 'image/png' : 'application/json' } : {}) },
      ...(body ? { body: binary ? body : JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000),
    });
    if (optional && res.status === 404) return null;
    if (!res.ok) throw new Error(`LINE menu ${method} failed (HTTP ${res.status})`);
    return res;
  };
  const json = async (...args) => { const res = await request(...args); return res ? res.json() : null; };
  const [listed, aliasList, oldOwner] = await Promise.all([
    json('richmenu/list'), json('richmenu/alias/list'), json(`user/${owner}/richmenu`, 'GET', undefined, true),
  ]);
  const aliases = Object.fromEntries((aliasList.aliases || []).map((a) => [a.richMenuAliasId, a.richMenuId]));
  const ownerMarket = oldOwner?.richMenuId && oldOwner.richMenuId === aliases['trend-tw'] ? 'tw' : 'us';
  const menus = listed.richmenus || [];
  const setAlias = async (alias, id) => {
    if (aliases[alias] === id) return;
    if (aliases[alias]) await json(`richmenu/alias/${alias}`, 'POST', { richMenuId: id });
    else await json('richmenu/alias', 'POST', { richMenuAliasId: alias, richMenuId: id });
    aliases[alias] = id;
  };
  const make = async (key, tabs = true) => {
    const m = config.markets[key], bytes = images[key];
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error('Missing menu image ' + key);
    const definition = { size: { width: MENU_W, height: MENU_H }, selected: true,
      chatBarText: `研究助理・${m.label}`, areas: menuAreas(m.cells.map((c) => c.text)).filter((a) => tabs || a.action.type !== 'richmenuswitch') };
    const imageHash = await digest(bytes);
    const hash = await digest(new TextEncoder().encode(JSON.stringify(definition) + imageHash));
    const name = `trend-menu-${key}-${tabs ? '' : 'boot-'}${hash.slice(0, 16)}`;
    const existing = menus.find((x) => x.name === name);
    if (existing) {
      const content = await request(`richmenu/${existing.richMenuId}/content`, 'GET', undefined, true, true);
      if (content && !await pictureDifference(bytes, await content.arrayBuffer())) return existing.richMenuId;
    }
    const { richMenuId } = await json('richmenu', 'POST', { ...definition, name });
    await request(`richmenu/${richMenuId}/content`, 'POST', bytes, false, true);
    const uploaded = await request(`richmenu/${richMenuId}/content`, 'GET', undefined, false, true);
    const difference = await pictureDifference(bytes, await uploaded.arrayBuffer());
    if (difference) throw new Error('Uploaded menu image verification failed: ' + difference);
    return richMenuId;
  };
  // First installation needs aliases before tabbed menus may reference them.
  for (const key of ['us', 'tw']) if (!aliases[config.markets[key].alias])
    await setAlias(config.markets[key].alias, await make(key, false));
  const ids = {};
  for (const key of ['us', 'tw']) ids[key] = await make(key);
  for (const key of ['us', 'tw']) await setAlias(config.markets[key].alias, ids[key]);
  await request(`user/all/richmenu/${ids.us}`, 'POST');
  // A user who switched tabs has a personal binding overriding the default.
  await request(`user/${owner}/richmenu/${ids[ownerMarket]}`, 'POST');
  const [defaultMenu, personalMenu, finalAliases] = await Promise.all([
    json('user/all/richmenu'), json(`user/${owner}/richmenu`), json('richmenu/alias/list'),
  ]);
  if (defaultMenu.richMenuId !== ids.us || personalMenu.richMenuId !== ids[ownerMarket] ||
      ['us','tw'].some((key) => !finalAliases.aliases.some((a) => a.richMenuAliasId === config.markets[key].alias && a.richMenuId === ids[key])))
    throw new Error('LINE menu binding verification failed');
  return { version: config.version, menus: ids, ownerMarket, verified: true };
}
