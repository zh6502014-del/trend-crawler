import { dataAge, num } from '../format.ts';
import { T, note } from '../ui.ts';
export const dateLine = (asOf, tw = false, now = new Date()) => { const a = dataAge(asOf, now, tw); return note(a.label, { color: a.stale ? T.down : T.muted, margin: "lg" }); };
export const change7 = (r) => (r.score_7d != null && r.score != null ? r.score - r.score_7d : null);
export const arrow = (d, dec = 1) => (d == null || !isFinite(d) || Math.abs(d) < 0.5 / 10 ** dec ? "" : (d > 0 ? "▲ " : "▼ ") + Math.abs(d).toFixed(dec));
export const nameOf = (r, n = 10) => r.ticker + (r.name ? "  " + String(r.name).slice(0, n) : "");
export const score1 = (v) => num(v, 1);
