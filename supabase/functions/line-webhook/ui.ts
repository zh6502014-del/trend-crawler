// The bot's design kit. Every reply is built from these parts, so a change here changes every card.
// Reading order of a card: title → one-sentence lead → the few numbers that matter → data date. How-to-read notes go on their own page.
import theme from './theme.json' with { type: 'json' };   // shared with the daily push (crawler/line_cards.py)
export const T = theme;
export const toneOf = (v) => (v == null || !isFinite(v) || Number(v) === 0 ? T.ink : Number(v) > 0 ? T.up : T.down);

// ── messages ──
export const qr = (label, text) => ({ type: "action", action: { type: "message", label: String(label).slice(0, 20), text } });
export const withQuick = (msgs, items) => {
  if (!msgs.length || !items.length) return msgs;
  const out = msgs.slice();
  out[out.length - 1] = { ...out[out.length - 1], quickReply: { items: items.slice(0, 13) } };
  return out;
};
/** A short plain-text answer (confirmations, "not found"). quick: [[label, command], …] */
export const say = (text, quick = []) => withQuick([{ type: "text", text }], quick.map(([l, c]) => qr(l, c)));
/** One Flex message from one or more pages. alt is the text shown in the notification and the chat list. */
export const card = (alt, ...pages) => {
  const list = pages.flat().filter(Boolean);
  return { type: "flex", altText: String(alt).slice(0, 380), contents: list.length === 1 ? list[0] : { type: "carousel", contents: list.slice(0, 12) } };
};
export const page = ({ title, sub, lead, body = [], foot }) => ({
  type: "bubble", size: "mega",
  styles: { body: { backgroundColor: T.bg }, footer: { backgroundColor: T.bg } },
  body: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents: [
    ...(title ? [txt(title, { size: "lg", weight: "bold" })] : []), ...(sub ? [txt(sub, { size: "xs", color: T.muted })] : []),
    ...(lead ? [txt(lead, { weight: "bold", margin: "md" })] : []), ...body.filter(Boolean)] },
  ...(foot && foot.length ? { footer: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "12px", contents: foot } } : {}),
});

// ── text and layout ──
export const txt = (text, o = {}) => ({ type: "text", text: String(text), wrap: true, size: "sm", color: T.ink, ...o });
export const note = (text, o = {}) => txt(text, { size: "xs", color: T.muted, margin: "md", ...o });
export const rule = () => ({ type: "separator", margin: "lg", color: T.track });
export const cells = (contents, o = {}) => ({ type: "box", layout: "horizontal", spacing: "sm", margin: "sm", contents, ...o });
export const stack = (contents, o = {}) => ({ type: "box", layout: "vertical", contents, ...o });
const say_ = (text) => ({ type: "message", label: String(text).slice(0, 20), text });
export const heading = (text, color = T.accent) => txt(text, { weight: "bold", color, margin: "xl" });

/** label ........ value */
export const metric = (label, value, o = {}) => cells([txt(label, { flex: 5, color: o.strong ? T.ink : T.muted, weight: o.strong ? "bold" : "regular" }),
  txt(value, { flex: 4, align: "end", weight: o.strong === false ? "regular" : "bold", color: o.color || T.ink })], { margin: "md" });
/** The one number a section is about, with what it means underneath. */
export const hero = (value, meaning, color = T.ink) => [txt(value, { size: "xxl", weight: "bold", color, margin: "sm" }), txt(meaning, { size: "xs", color: T.muted })];
// rough width in half-width characters: Chinese counts 2
const span = (s) => [...String(s ?? "")].reduce((n, c) => n + (/[\u2e80-\uffef]/.test(c) ? 2 : 1), 0);
/** A list row: [rank] title / sub ........ value / hint. Tapping it sends `tap`. */
export const row = ({ lead, title, sub, value, hint, color, hintColor, tap }) => cells([
  ...(lead != null ? [txt(lead, { flex: 1, color: T.muted })] : []),
  stack([txt(title, { weight: "bold" }), ...(sub ? [txt(sub, { size: "xs", color: T.muted })] : [])], { flex: 6 }),
  ...(value != null ? [stack([txt(value, { weight: "bold", align: "end", color: color || T.ink }), ...(hint ? [txt(hint, { size: "xs", align: "end", color: hintColor || T.muted })] : [])], { flex: Math.max(span(value), span(hint)) > 9 ? 4 : 2 })] : []),
], { margin: "lg", ...(tap ? { action: say_(tap) } : {}) });
/** Bold term with its explanation: used on the 怎麼看 pages. */
export const define = (term, text) => [txt(term, { weight: "bold", margin: "lg" }), txt(text, { size: "xs", color: T.body })];

// ── small graphics ──
export const chips = (labels, color = T.ink) => {
  const lines = [];   // pack by width so a long label never gets cut off
  for (const l of labels) { const last = lines[lines.length - 1], w = span(l) + 4; if (last && last.w + w <= 36) { last.w += w; last.list.push(l); } else lines.push({ w, list: [l] }); }
  return lines.map(({ list }, i) => cells(list.map((l) => stack([txt(l, { size: "xs", color, wrap: false })],
    { flex: 0, paddingStart: "8px", paddingEnd: "8px", paddingTop: "3px", paddingBottom: "3px", cornerRadius: "6px", backgroundColor: T.panel })), i ? {} : { margin: "md" }));
};
export const chipBlock = (title, labels, color) => (labels.length ? [txt(title, { size: "xs", color: T.muted, margin: "lg" }), ...chips(labels, color)] : []);
export const meter = (label, value, color, text) => cells([
  txt(label, { size: "xs", flex: 2, color: T.muted }),
  stack([stack([{ type: "filler" }], { width: Math.max(2, Math.min(100, Math.round(value || 0))) + "%", height: "6px", backgroundColor: color, cornerRadius: "3px" })],
    { flex: 6, height: "6px", backgroundColor: T.track, cornerRadius: "3px" }),
  txt(text, { size: "xs", flex: 2, align: "end", weight: "bold" }),
], { spacing: "md", alignItems: "center" });
/** last N scores as tiny bars, oldest → newest */
export function sparkline(points) {
  if (!points || points.length < 2) return null;
  const v = points.map((p) => Number(p.score)), lo = Math.min(...v), hi = Math.max(...v), span = Math.max(hi - lo, 1);
  return cells(v.map((x, i) => stack([stack([{ type: "filler" }], { height: Math.round(6 + 28 * (x - lo) / span) + "px", backgroundColor: i === v.length - 1 ? T.button : T.spark, cornerRadius: "2px" })],
    { flex: 1, justifyContent: "flex-end", height: "34px", margin: i ? "2px" : "none" })), { spacing: "none", margin: "md" });
}

// ── buttons ──
export const linkButton = (uri, label) => ({ type: "button", style: "primary", height: "sm", color: T.button, action: { type: "uri", label, uri } });
export const mainButton = (label, text) => ({ type: "button", style: "primary", height: "sm", color: T.button, action: { type: "message", label, text } });
export const webButton = (ticker = "", label = "開啟網頁") => mainButton(label, "儀表板" + (ticker ? " " + ticker : ""));
const tile = (label, text) => stack([txt(label, { align: "center", wrap: false })], { flex: 1, paddingAll: "10px", cornerRadius: "8px", backgroundColor: T.panel, action: { ...say_(text), label: String(label).slice(0, 20) } });
/** Two tappable tiles per line: [[label, command], …] */
export const tiles = (list) => {
  const out = [];
  for (let i = 0; i < list.length; i += 2) out.push(cells([tile(...list[i]), list[i + 1] ? tile(...list[i + 1]) : { type: "filler" }]));
  return out;
};
