"""The daily LINE push drawn as one Flex card, in the same style as the chat bot's cards.

Input is the digest text (crawler/digest.py `compose`), so the card and the plain-text fallback always say the same thing.
Colours come from the bot's theme.json: change them there and both follow. Pure and deterministic, so a retried delivery
with the same stored text sends the same card."""
from __future__ import annotations

import json
import re
from pathlib import Path

THEME = json.loads((Path(__file__).resolve().parent.parent / "supabase/functions/line-webhook/theme.json").read_text(encoding="utf-8"))
FLEX_MAX_BYTES = 25_000  # LINE caps one bubble at 30 KB of JSON; stay well under it
# Buttons send the same text as the bot's own menu, so tapping one is a free reply, not a push.
TODAY = {"us": ("美股今日", "美股 今日"), "tw": ("台股今日", "台股今日")}
LABEL = {"us": "美股", "tw": "台股", "both": "美股＋台股"}
# heading → (colour, how the lead counts it). A heading not listed here still shows, in the accent colour.
SECTIONS = {
    "你設的提醒": ("warn", "{n} 則提醒成立"), "自選異動": ("warn", "自選 {n} 檔有變化"), "營收公告": ("accent", "{n} 檔公布營收"),
    "新進前 20 名": ("up", "{n} 檔新進前 20 名"), "分數大幅上升": ("up", "{n} 檔分數大升"),
    "前 20 名中有大戶動向": ("accent", "{n} 檔有大戶動向"), "前 20 名法人買超": ("accent", "{n} 檔法人買超"),
    "前 20 名多訊號共振": ("accent", "{n} 檔多訊號共振"), "新的 Reg CF 募資": ("accent", "{n} 件新募資"),
}
NOTICE = "趨勢爬蟲通知 "  # first line of a message that is not a digest; what follows becomes the card's title
_CODE = r"(?:\d{4,6}[A-Z]?|[A-Z][A-Z.\-]{0,5})"
_STOCK = re.compile(rf"^({_CODE})(?![A-Za-z0-9])(.*)$")
_NOT_STOCKS = ("新的 Reg CF 募資", "市場溫度")


# ── parts ──
def text(value: str, **o) -> dict:
    return {"type": "text", "text": value, "wrap": True, "size": "sm", "color": THEME["ink"], **o}


def rule() -> dict:
    return {"type": "separator", "margin": "lg", "color": THEME["track"]}


def row(title: str, value: str = "", tap: str | None = None) -> dict:
    """title ........ value; a long value goes under the title. Tapping a stock opens its card."""
    long = len(value) > 12
    head = text(title, weight="bold", flex=5)
    if long:
        box = {"type": "box", "layout": "vertical", "margin": "md", "contents": [head, text(value, size="xs", color=THEME["body"])]}
        head.pop("flex")
    else:
        box = {"type": "box", "layout": "horizontal", "spacing": "sm", "margin": "md",
               "contents": [head] + ([text(value, flex=5, align="end")] if value else [])}
    if tap:
        box["action"] = {"type": "message", "label": tap[:20], "text": tap}
    return box


def pair(items: list[tuple[str, str, str | None]]) -> list[dict]:
    """Stocks without a value, two per line; each half opens its own card."""
    out = []
    for i in range(0, len(items), 2):
        half = [{"type": "box", "layout": "vertical", "flex": 1, "contents": [text(name, weight="bold")],
                 "action": {"type": "message", "label": tap[:20], "text": tap}} for name, _, tap in items[i:i + 2]]
        if len(half) == 1:
            half.append({"type": "filler"})
        out.append({"type": "box", "layout": "horizontal", "spacing": "sm", "margin": "md", "contents": half})
    return out


def split_item(item: str, stocks: bool = True) -> tuple[str, str, str | None]:
    """'2330台積電（第3名）' → ('2330  台積電', '第3名', '2330'); 'VIX 20.0' → ('VIX', '20.0', None)."""
    item = item.strip()
    m = _STOCK.match(item) if stocks else None
    if not m:
        name, _, value = item.rpartition(" ")
        return (name, value, None) if name and re.match(r"^[\d.+\-]", value) else (item, "", None)
    code, rest = m.group(1), m.group(2)
    if "　" in rest:
        name, _, value = rest.partition("　")
    elif rest.endswith("）") and "（" in rest:
        name, _, value = rest[:-1].partition("（")
    else:
        name, _, value = rest.partition(" ")
    return f"{code}  {name.strip()}".strip(), value.strip(), code


def parse(body: list[str]) -> list[dict]:
    """[{heading, items, market}] from the digest lines; market headings become their own entry."""
    out: list[dict] = []
    for ln in body:
        if ln.startswith("【"):
            out.append({"market": ln.strip("【】"), "heading": None, "items": []})
            continue
        m = re.match(r"^([^：　]{1,16})：(.*)$", ln)
        if m:
            items = [x for x in m.group(2).split("、") if x.strip()]
            out.append({"market": None, "heading": m.group(1), "items": items})
        elif out and out[-1]["heading"]:
            out[-1]["items"].append(ln)
        else:
            out.append({"market": None, "heading": "其他", "items": [ln]})
    return out


def lead(sections: list[dict]) -> str:
    counts: dict[str, int] = {}
    for s in sections:
        if s["heading"] in SECTIONS:
            counts[s["heading"]] = counts.get(s["heading"], 0) + len(s["items"])
    return "、".join(SECTIONS[h][1].format(n=n) for h, n in list(counts.items())[:3] if n)  # three are enough for one line


def digest_flex(message: str, market: str | None = None) -> dict | None:
    """The digest text as one bubble: title, one-line summary, a row per stock, buttons. None if it would be too large."""
    market = market if market in ("us", "tw") else "both"
    lines = [ln for ln in message.split("\n") if ln.strip()]
    if not lines:
        return None
    head, rest = lines[0], [ln for ln in lines[1:] if not re.match(r"^https?://\S+$", ln.strip())]
    sections = parse(rest)
    notice = head.startswith(NOTICE)
    summary = "" if notice else lead(sections)
    body = [text(head[len(NOTICE):], size="lg", weight="bold")] if notice else [
        text(f"{LABEL[market]}每日摘要", size="lg", weight="bold"), text(head.replace("趨勢爬蟲", "").strip() or "—", size="xs", color=THEME["muted"])]
    if summary:
        body.append(text(summary, weight="bold", margin="md"))
    for s in sections:
        if s["market"]:
            if market != "both":  # the title already names the market
                continue
            body += [rule(), text(s["market"], weight="bold", size="md", margin="lg")]
            continue
        if notice:
            body += [text(s["heading"], size="xs", color=THEME["muted"], margin="lg"), text("、".join(s["items"]), margin="xs")]
            continue
        colour = SECTIONS.get(s["heading"], ("accent", ""))[0]
        body.append(text(s["heading"], weight="bold", color=THEME[colour], margin="xl"))
        stocks = [split_item(x) for x in s["items"]] if s["heading"] not in (*_NOT_STOCKS, "你設的提醒") else []
        if len(stocks) > 1 and all(tap and not value for _, value, tap in stocks):
            body += pair(stocks)
            continue
        for item in s["items"]:
            if s["heading"] == "你設的提醒":
                m = re.match(r"^(.*?)（(.*)）$", item)
                body.append(row(m.group(1), m.group(2)) if m else row(item))
            else:
                body.append(row(*split_item(item, s["heading"] not in _NOT_STOCKS)))
    buttons = [TODAY[k] for k in (("us", "tw") if market == "both" else (market,))] + [("自選", "自選"), ("開啟網頁", "儀表板")]
    footer = {"type": "box", "layout": "horizontal", "spacing": "sm", "contents": [
        {"type": "button", "style": "secondary", "height": "sm", "action": {"type": "message", "label": label, "text": cmd}} for label, cmd in buttons]}
    bg = {"backgroundColor": THEME["bg"]}
    msg = {"type": "flex", "altText": (head + "　" + (summary or "　".join(rest)))[:400], "contents": {
        "type": "bubble", "size": "mega", "styles": {"body": bg, "footer": bg},
        "body": {"type": "box", "layout": "vertical", "spacing": "none", "paddingAll": "16px", "contents": body}, "footer": footer}}
    return msg if len(json.dumps(msg, ensure_ascii=False).encode("utf-8")) <= FLEX_MAX_BYTES else None
