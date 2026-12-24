// 市場溫度: latest macro readings. rows = {series_id: [latest, previous]}
import { taipeiDay, diffDays } from '../format.ts';
import { T, note, row, rule, card, page } from '../ui.ts';

export const TEMP_SERIES = [["vix", "VIX", 1], ["tw_vol", "台股波動度", 1], ["crypto_fng", "加密貨幣恐慌貪婪", 0], ["usdtwd", "美元兌台幣", 2], ["gold_usd", "國際金價（美元／盎司）", 1]];
const FNG_CN = { "extreme fear": "極度恐慌", fear: "恐慌", neutral: "中立", greed: "貪婪", "extreme greed": "極度貪婪" };

export function temperatureModel(rows, now = new Date()) {
  const today = taipeiDay(now.getTime()), out = [];
  for (const [id, name, dec] of TEMP_SERIES) {
    const [r, prev] = rows[id] || [];
    if (!r || !Number.isFinite(Number(r.value))) continue;
    const day = String(r.as_of).slice(0, 10), v = Number(r.value), diff = prev && Number.isFinite(Number(prev.value)) ? v - Number(prev.value) : null;
    out.push({ id, name, day, value: v.toFixed(dec), label: id === "crypto_fng" && r.label ? FNG_CN[String(r.label).toLowerCase()] || r.label : "", old: diffDays(day, today) > 7,
      change: diff === null ? "" : Math.abs(diff) < 10 ** -dec / 2 ? "持平" : (diff > 0 ? "▲ " : "▼ ") + Math.abs(diff).toFixed(dec), up: diff === null || Math.abs(diff) < 10 ** -dec / 2 ? 0 : Math.sign(diff) });
  }
  return out;
}
/** Direction only: these thresholds are not tested, so no "panic" verdicts on VIX. */
export function temperatureLead(m) {
  const vix = m.filter((x) => /vix|tw_vol/.test(x.id) && !x.old), f = m.find((x) => x.id === "crypto_fng" && x.label && !x.old);
  const bits = vix.map((x) => `${x.name} ${x.up > 0 ? "上升" : x.up < 0 ? "下降" : "持平"}`);
  if (f) bits.push(`加密貨幣情緒${f.label}`);
  return bits.join("，") || null;
}
export function temperatureCard(rows, now = new Date()) {
  const m = temperatureModel(rows, now);
  if (!m.length) return { type: "text", text: "還沒有市場情緒資料。每日更新後才會出現。" };
  const lead = temperatureLead(m);
  return card(`市場溫度${lead ? "：" + lead : ""}`, page({ title: "市場溫度", sub: "最新讀數，和前一筆比", lead, body: [
    ...m.map((x) => row({ title: x.name, sub: x.day.slice(5) + (x.old ? " · 資料較舊" : ""), value: x.value + (x.label ? " " + x.label : ""), hint: x.change })),
    rule(), note("VIX 是市場預期的波動，台股波動度是最近 20 個交易日實際的波動，越高越不平靜。圖表在儀表板的「市場情緒」。"), note("來源：FRED、alternative.me、gold-api.com，不保證正確。", { margin: "sm" })] }));
}
