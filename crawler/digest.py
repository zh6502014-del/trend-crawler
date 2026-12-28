"""Daily digest: what changed on the boards since the previous run, sent to LINE (and Telegram if configured).

Production sends one digest per market snapshot, after each market crawl.
Manual runs may use DIGEST_MARKET=both to combine the markets.

Runs after the other stages. Requires LINE_CHANNEL_TOKEN/LINE_USER_ID or
TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID. The stored message is plain text (Telegram gets it as is); LINE gets the same
text drawn as one Flex card with buttons, which still counts as one message. If the card would be too large, LINE
falls back to plain text.
"""
from __future__ import annotations

import datetime as dt
import os
import re
import uuid

import requests

from .line_cards import NOTICE, digest_flex

TOP_N = 20
JUMP = 8.0           # score points that count as a "big move"
DASHBOARD = os.getenv("DASHBOARD_URL", "")


WATCH_MOVE = 5.0     # score points a watchlist name must move to be mentioned
OPS = {">": lambda a, b: a > b, ">=": lambda a, b: a >= b, "<": lambda a, b: a < b, "<=": lambda a, b: a <= b}
METRICS = {"score": "分數", "rank": "排名", "level": "讀數"}
# 市場情緒指標的提醒：ticker 以 ^ 開頭（不會跟股票代號混淆），metric 固定 "level"，數值取 macro_series 最新一筆。
MACRO_ALERTS = {"^VIX": ("vix", "VIX", "us"), "^TWVOL": ("tw_vol", "台股波動度", "tw"), "^FNG": ("crypto_fng", "加密貨幣恐慌貪婪", "us")}
TW_MAX_AGE_DAYS = 4   # 台股開放資料隔天才有，週五的榜單可能週一才算出來；同一天的榜單不會重送（line_deliveries）
MACRO_FRESH_DAYS = 6   # 超過就不拿來觸發提醒或放進訊息（避免拿過期數字說「現在」）


def is_macro(ticker) -> bool:
    return str(ticker or "") in MACRO_ALERTS


def alert_text(a: dict) -> str:
    name = MACRO_ALERTS[a["ticker"]][1] if is_macro(a.get("ticker")) else a["ticker"]
    return f"{name} {METRICS[a['metric']]}{a['op']}{a['value']:g}（現在 {a['now']:.0f}）"


def macro_latest(store, today: dt.date) -> dict:
    """{series_id: (as_of, value, label)}，只含夠新的。資料表不存在或讀取失敗時回傳空（摘要照常寄出）。"""
    try:
        since = (today - dt.timedelta(days=MACRO_FRESH_DAYS + 4)).isoformat()
        rows = store.select("macro_series", {"select": "series_id,as_of,value,label", "series_id": "in.(vix,tw_vol,crypto_fng,usdtwd)",
                                             "as_of": f"gte.{since}", "order": "as_of.asc"})
    except Exception as e:  # noqa: BLE001
        print(f"  digest: macro skipped ({type(e).__name__})")
        return {}
    out = {}
    for r in rows:
        try:
            d = dt.date.fromisoformat(str(r["as_of"])[:10])
            if (today - d).days <= MACRO_FRESH_DAYS:
                out[r["series_id"]] = (str(r["as_of"])[:10], float(r["value"]), r.get("label"))
        except (KeyError, TypeError, ValueError):
            continue
    return out


FNG_CN = {"extreme fear": "極度恐慌", "fear": "恐慌", "neutral": "中立", "greed": "貪婪", "extreme greed": "極度貪婪"}


def macro_lines(latest: dict, market: str) -> dict:
    """摘要裡的一行「市場溫度」。美股行：VIX、加密貨幣恐慌貪婪；台股行：台股波動度、VIX、美元兌台幣。"""
    def v(sid, name, dec=1, cn=False):
        if sid not in latest:
            return None
        val, label = latest[sid][1], latest[sid][2]
        extra = f"（{FNG_CN.get(str(label).lower(), label)}）" if cn and label else ""
        return f"{name} {val:.{dec}f}{extra}"
    out = {}
    if market != "tw":
        us = [x for x in (v("vix", "VIX"), v("crypto_fng", "加密貨幣恐慌貪婪", 0, True)) if x]
        if us:
            out["us"] = "市場溫度：" + "、".join(us)
    if market != "us":
        tw = [x for x in (v("tw_vol", "台股波動度"), v("vix", "VIX"), v("usdtwd", "美元兌台幣", 2)) if x]
        if tw:
            out["tw"] = "市場溫度：" + "、".join(tw)
    return out
MAIN_BOARDS = ("main", "tw_main")


def is_tw(ticker) -> bool:
    """Taiwan codes are 4-6 digits (plus an optional letter); US tickers start with a letter."""
    return re.fullmatch(r"\d{4,6}[A-Za-z]?", str(ticker or "")) is not None


def check_alerts(alerts: list[dict], rows: dict) -> list[dict]:
    """alerts: user_alerts rows still armed; rows: {ticker: today's score row}. Returns the alerts that now hold."""
    hit = []
    for a in alerts:
        if a.get("fired_at"):
            continue
        r = rows.get(a.get("ticker"))
        op = OPS.get(a.get("op"))
        if r is None or op is None or a.get("metric") not in METRICS:
            continue
        v = r.get(a["metric"])
        try:
            if v is not None and op(float(v), float(a["value"])):
                hit.append({**a, "now": float(v)})
        except (TypeError, ValueError):
            continue
    return hit


LIGHTS = {"inst_buy": "法人買超", "trust_buy": "投信連買", "rev_high": "營收創高", "multi_signal": "多訊號共振"}
RISKS = {"overheated": "過熱", "weakening": "轉弱"}


def new_lights(row: dict, prev: dict, labels: dict | None = None) -> list[str]:
    """Display flags that are on today but were not on the previous snapshot. Needs both snapshots to carry flags."""
    if not prev or prev.get("flags") is None or row.get("flags") is None:
        return []
    return [label for k, label in (labels or LIGHTS).items() if k in row["flags"] and k not in prev["flags"]]


LEFT_WHY = {"no_data": "當天沒有評分資料", "data": "財報或營收資料不足", "price": "股價低於門檻", "volume": "成交值低於門檻", "cap_low": "市值低於門檻",
            "cap_high": "市值超過上限", "score": "分數下降", "outranked": "名次被其他股票擠下"}
LEFT_DRIVER = {"growth": "成長", "validated": "驗證", "accessibility": "進場", "attention": "擁擠上升"}


def left_reasons(store, view: str, as_of, watch: list[str], today: dict, prev: dict) -> dict[str, str]:
    """{ticker: why} for watchlist names that left the main board on `as_of` (views board_tenure / tw_board_tenure). Never fatal."""
    gone = sorted(t for t in watch if (prev.get(t) or {}).get("board") in MAIN_BOARDS and (today.get(t) or {}).get("board") not in (None, *MAIN_BOARDS))
    if not gone:
        return {}
    try:
        rows = store.select(view, {"select": "ticker,left_on,reason,driver", "ticker": "in.(" + ",".join(gone) + ")"})
    except Exception as e:  # noqa: BLE001
        print(f"  digest: reasons for leaving the board skipped ({str(e)[:80]})")
        return {}
    out = {}
    for r in rows:
        if str(r.get("left_on"))[:10] == str(as_of)[:10] and r.get("reason") in LEFT_WHY:
            by = LEFT_DRIVER.get(r.get("driver")) if r["reason"] == "score" else None
            out[r["ticker"]] = LEFT_WHY[r["reason"]] + (f"，主要是{by}" if by else "")
    return out


def watch_lines(watch: list[str], today: dict, prev: dict, smart: dict, why: dict | None = None) -> list[str]:
    """One line per watchlist name that did something worth a message. today/prev: {ticker: row} on ANY board."""
    tags = {"insider_cluster": "內部人群買", "insider_buy": "內部人買進", "activist_13d": "13D", "new_5pct": "新5%持有人"}
    out = []
    for t in watch:
        r = today.get(t)
        if not r or r.get("score") is None:
            continue
        p = prev.get(t) or {}
        bits = []
        if p.get("score") is not None and abs(r["score"] - p["score"]) >= WATCH_MOVE:
            bits.append(f"分數 {p['score']:.0f}→{r['score']:.0f}")
        if p.get("board") and p["board"] != r.get("board"):
            left = f"掉出主榜（{why[t]}）" if (why or {}).get(t) else "掉出主榜"
            bits.append("進入主榜" if r.get("board") in MAIN_BOARDS else left)
        lit = new_lights(r, p)
        if lit:
            bits.append("新亮燈：" + "、".join(lit))
        risk = new_lights(r, p, RISKS)
        if risk:
            bits.append("留意大跌風險：" + "、".join(risk))
        sm = smart.get(t) or {}
        if (sm.get("score") or 0) > 0 and sm.get("tags"):
            bits.append("大戶：" + "/".join(tags.get(x, x) for x in sm["tags"]))
        if bits:
            out.append(f"{t}　" + "；".join(bits))
    return out


def revenue_lines(sig_cur: dict, sig_prev: dict, flags: dict, names: dict, watch: set, limit: int = 6) -> list[str]:
    """Taiwan monthly-revenue announcements: names whose revenue month (ym) changed since the previous snapshot.

    sig_cur / sig_prev: {ticker: tw_signals row with ym, rev_yoy, revenue_streak_months}; flags: {ticker: tw_scores.flags}.
    Watchlist names come first, then the rest by YoY growth. Pure. Returns [] on the first snapshot (nothing to compare)."""
    from .tw_revenue import month
    out = []
    for t, r in sig_cur.items():
        p = sig_prev.get(t)
        if not p or not r.get("ym") or r.get("ym") == p.get("ym") or r.get("rev_yoy") is None:
            continue
        m = month(r["ym"])
        yoy = float(r["rev_yoy"]) * 100  # stored as a fraction (0.45 = +45%)
        bits = [f"{m.month}月年增 {yoy:+.0f}%" if m else f"年增 {yoy:+.0f}%"]
        if "rev_high" in (flags.get(t) or []):
            bits.append("創12個月新高")
        if (r.get("revenue_streak_months") or 0) >= 3:
            bits.append(f"連{int(r['revenue_streak_months'])}月成長")
        out.append((t in watch, yoy, f"{t}{names.get(t) or ''}　" + "，".join(bits)))
    out.sort(key=lambda x: (not x[0], -x[1]))
    return [x[2] for x in out[:limit]]


def tw_lines(today_rows: list[dict], prev_rows: list[dict], watch_msgs: list[str] | None = None, rev_msgs: list[str] | None = None) -> list[str]:
    """Taiwan section: watchlist moves, new top-20 names, big score jumps, top-20 names with 法人買超. Pure."""
    cur = {r["ticker"]: r for r in today_rows if r.get("board") == "tw_main"}
    prev = {r["ticker"]: r for r in prev_rows if r.get("board") == "tw_main"}
    top = [r for r in cur.values() if (r.get("rank") or 999) <= TOP_N]
    prev_top = {t for t, r in prev.items() if (r.get("rank") or 999) <= TOP_N}
    out = []
    if watch_msgs:
        out.append("自選異動：\n" + "\n".join(watch_msgs[:8]))
    if rev_msgs:
        out.append("營收公告：\n" + "\n".join(rev_msgs[:6]))
    entered = sorted((r for r in top if r["ticker"] not in prev_top), key=lambda r: r["rank"]) if prev else []
    if entered:
        out.append("新進前 20 名：" + "、".join(f"{r['ticker']}{r.get('name') or ''}（第{r['rank']}名）" for r in entered[:6]))
    jumps = sorted((r for r in cur.values() if r["ticker"] in prev and r.get("score") is not None and prev[r["ticker"]].get("score") is not None
                    and r["score"] - prev[r["ticker"]]["score"] >= JUMP), key=lambda r: -(r["score"] - prev[r["ticker"]]["score"]))[:5]
    if jumps:
        out.append("分數大幅上升：" + "、".join(f"{r['ticker']}{r.get('name') or ''} +{r['score'] - prev[r['ticker']]['score']:.0f}" for r in jumps))
    buy = sorted((r for r in top if "inst_buy" in (r.get("flags") or [])), key=lambda r: r["rank"])
    if buy:
        out.append("前 20 名法人買超：" + "、".join(f"{r['ticker']}{r.get('name') or ''}" for r in buy[:6]))
    trust = sorted((r for r in top if "trust_buy" in (r.get("flags") or [])), key=lambda r: r["rank"])
    if trust:
        out.append("前 20 名投信連買：" + "、".join(f"{r['ticker']}{r.get('name') or ''}" for r in trust[:6]))
    multi = sorted((r for r in top if "multi_signal" in (r.get("flags") or [])), key=lambda r: r["rank"])
    if multi:
        out.append("前 20 名多訊號共振：" + "、".join(f"{r['ticker']}{r.get('name') or ''}" for r in multi[:6]))
    return out


def compose(today_rows: list[dict], prev_rows: list[dict], smart: dict, raises: list[dict], as_of: str,
            watch_msgs: list[str] | None = None, fired: list[dict] | None = None,
            tw: dict | None = None, macro: dict | None = None) -> str | None:
    """Pure function → message text, or None when there is nothing worth sending."""
    cur = {r["ticker"]: r for r in today_rows if r.get("board") == "main"}
    prev = {r["ticker"]: r for r in prev_rows if r.get("board") == "main"}
    top = [r for r in cur.values() if (r.get("rank") or 999) <= TOP_N]
    prev_top = {t for t, r in prev.items() if (r.get("rank") or 999) <= TOP_N}
    entered = sorted((r for r in top if r["ticker"] not in prev_top), key=lambda r: r["rank"]) if prev else []
    jumps = sorted((r for r in cur.values() if r["ticker"] in prev and r.get("score") is not None and prev[r["ticker"]].get("score") is not None
                    and r["score"] - prev[r["ticker"]]["score"] >= JUMP), key=lambda r: -(r["score"] - prev[r["ticker"]]["score"]))[:5]
    big = sorted((r for r in top if (smart.get(r["ticker"]) or {}).get("score", 0) > 0), key=lambda r: r["rank"])
    head_lines, lines = [], []
    if fired:
        head_lines.append("你設的提醒：" + "、".join(
            alert_text(a) for a in fired))
    if watch_msgs:
        lines.append("自選異動：\n" + "\n".join(watch_msgs[:8]))
    if entered:
        lines.append("新進前 20 名：" + "、".join(f"{r['ticker']}（第{r['rank']}名）" for r in entered[:8]))
    if jumps:
        lines.append("分數大幅上升：" + "、".join(f"{r['ticker']} +{r['score'] - prev[r['ticker']]['score']:.0f}" for r in jumps))
    if big:
        tags = {"insider_cluster": "內部人群買", "insider_buy": "內部人買進", "activist_13d": "13D", "new_5pct": "新5%持有人"}
        lines.append("前 20 名中有大戶動向：" + "、".join(
            f"{r['ticker']}（{'/'.join(tags.get(x, x) for x in (smart[r['ticker']].get('tags') or []))}）" for r in big[:6]))
    if raises:
        lines.append("新的 Reg CF 募資：" + "、".join(r.get("issuer") or "?" for r in raises[:6]))
    tw_part = (tw or {}).get("lines") or []
    if not head_lines and not lines and not tw_part:
        return None  # 市場溫度只是陪襯：沒有其他內容時不單獨寄出，也不增加推播次數
    us_macro, tw_macro = (macro or {}).get("us"), (macro or {}).get("tw")
    if tw_part:  # label the markets only when both are in the message
        if lines:
            lines = ["【美股】"] + lines + ([us_macro] if us_macro else [])
        lines += [f"【台股 {tw.get('as_of', '')}】".replace(" 】", "】")] + tw_part + ([tw_macro] if tw_macro else [])
    else:
        lines += [m for m in (us_macro, tw_macro) if m]
    head = f"趨勢爬蟲 {as_of}"
    tail = f"\n{DASHBOARD}" if DASHBOARD else ""
    return head + "\n" + "\n".join(head_lines + lines) + tail


def send_telegram(text: str, token: str, chat_id: str) -> None:
    r = requests.post(f"https://api.telegram.org/bot{token}/sendMessage",
                      json={"chat_id": chat_id, "text": text, "disable_web_page_preview": True}, timeout=30)
    r.raise_for_status()


LINE_MONTHLY_CAP = int(os.getenv("LINE_MONTHLY_CAP", "100"))   # our own ceiling, well under the free quota
LINE_RESERVE = 20                                                # always keep this many messages of the plan unused


def line_budget_ok(token: str, session=None) -> tuple[bool, str]:
    """Ask LINE how many messages this month's plan allows and how many are used. Fail CLOSED: any doubt means do not send.

    Sends only on a plan with a hard monthly limit (this alone does not prove the account is free), never on an unlimited plan,
    and only while usage + 1 stays under min(LINE_MONTHLY_CAP, limit - LINE_RESERVE).
    """
    sess = session or requests
    h = {"Authorization": f"Bearer {token}"}
    try:
        q = sess.get("https://api.line.me/v2/bot/message/quota", headers=h, timeout=30)
        q.raise_for_status()
        u = sess.get("https://api.line.me/v2/bot/message/quota/consumption", headers=h, timeout=30)
        u.raise_for_status()
        quota, used = q.json(), int(u.json().get("totalUsage"))
    except Exception as e:  # noqa: BLE001
        return False, f"quota check failed ({str(e)[:80]}), not sending"
    if quota.get("type") != "limited" or not isinstance(quota.get("value"), int):
        return False, f"plan is not a hard-limited one ({quota.get('type')}), not sending"
    ceiling = min(LINE_MONTHLY_CAP, quota["value"] - LINE_RESERVE)
    if used + 1 > ceiling:
        return False, f"used {used} of ceiling {ceiling} (plan limit {quota['value']}), not sending"
    return True, f"used {used} of ceiling {ceiling}"


def line_messages(text: str) -> list[dict]:
    """One request, up to five chunks. Count UTF-16 units as required by LINE."""
    chunks, current, units = [], [], 0
    for c in text:
        size = 2 if ord(c) > 0xFFFF else 1
        if units + size > 4900:
            chunks.append({"type": "text", "text": "".join(current)})
            current, units = [], 0
        current.append(c)
        units += size
    if current:
        chunks.append({"type": "text", "text": "".join(current)})
    if not chunks or len(chunks) > 5:
        raise ValueError("Digest exceeds one LINE request; no alerts were acknowledged")
    return chunks


# ── LINE Flex card (drawn in crawler/line_cards.py) ──
def line_payload(text: str, market: str | None = None) -> list[dict]:
    """What the push request carries: the Flex card, or plain-text chunks when the card is too large."""
    card = digest_flex(text, market or os.getenv("DIGEST_MARKET"))
    return [card] if card else line_messages(text)


def send_line(text: str, token: str, user_id: str, retry_key: str | None = None, market: str | None = None) -> None:
    headers = {"Authorization": f"Bearer {token}", "X-Line-Retry-Key": retry_key or str(uuid.uuid4())}
    r = requests.post("https://api.line.me/v2/bot/message/push", headers=headers,
                      json={"to": user_id, "messages": line_payload(text, market)}, timeout=30)
    if r.status_code == 409 and r.headers.get("x-line-accepted-request-id"):
        return  # The exact same request was already accepted by LINE.
    r.raise_for_status()


def taiwan_section(store, today: dt.date, watch: list[str], alerts: list[dict]) -> tuple[dict | None, list[dict]]:
    """Latest Taiwan board vs the one before, if it is fresh (TW_MAX_AGE_DAYS). Returns (section, fired alerts)."""
    dates = sorted({r["as_of"] for r in store.select("tw_scores", {"select": "as_of", "as_of": f"gte.{(today - dt.timedelta(days=14)).isoformat()}", "rank": "eq.1", "board": "eq.tw_main"})}, reverse=True)
    if not dates or (today - dt.date.fromisoformat(str(dates[0])[:10])).days > TW_MAX_AGE_DAYS:
        return None, []  # no fresh Taiwan run since the last digest: say nothing rather than repeat yesterday
    cols = "ticker,as_of,board,rank,score,flags"
    cur = store.select("tw_scores", {"select": cols, "as_of": f"eq.{dates[0]}", "board": "eq.tw_main"})
    prev = store.select("tw_scores", {"select": cols, "as_of": f"eq.{dates[1]}", "board": "eq.tw_main"}) if len(dates) > 1 else []
    try:
        names = {r["ticker"]: r.get("name") for r in store.select("tw_entities", {"select": "ticker,name", "ticker": "in.(" + ",".join(r["ticker"] for r in cur) + ")"})} if cur else {}
    except Exception:  # noqa: BLE001
        names = {}
    for r in cur + prev:
        r["name"] = names.get(r["ticker"]) or ""
    wt, wp = {}, {}
    tickers = sorted(set(watch) | {a["ticker"] for a in alerts})
    if tickers:
        lst = "in.(" + ",".join(tickers) + ")"
        wt = {r["ticker"]: r for r in store.select("tw_scores", {"select": cols, "as_of": f"eq.{dates[0]}", "ticker": lst})}
        if len(dates) > 1:
            wp = {r["ticker"]: r for r in store.select("tw_scores", {"select": cols, "as_of": f"eq.{dates[1]}", "ticker": lst})}
    fired = check_alerts(alerts, wt)
    rev_msgs = []
    if len(dates) > 1:
        try:  # revenue announcements for watchlist names and the top 20; a failure here must not stop the digest
            focus = sorted(set(watch) | {r["ticker"] for r in cur if (r.get("rank") or 999) <= TOP_N})
            lst2 = "in.(" + ",".join(focus) + ")"
            scols = "ticker,ym,rev_yoy,revenue_streak_months"
            sc = {r["ticker"]: r for r in store.select("tw_signals", {"select": scols, "as_of": f"eq.{dates[0]}", "ticker": lst2})} if focus else {}
            sp = {r["ticker"]: r for r in store.select("tw_signals", {"select": scols, "as_of": f"eq.{dates[1]}", "ticker": lst2})} if focus else {}
            fl = {r["ticker"]: r.get("flags") for r in cur}
            fl.update({t: r.get("flags") for t, r in wt.items()})
            rev_msgs = revenue_lines(sc, sp, fl, {r["ticker"]: r.get("name") for r in cur}, set(watch))
        except Exception as e:  # noqa: BLE001
            print(f"  digest: revenue announcements skipped ({str(e)[:80]})")
    lines = tw_lines(cur, prev, watch_lines(watch, wt, wp, {}, left_reasons(store, "tw_board_tenure", dates[0], watch, wt, wp)), rev_msgs)
    return ({"as_of": str(dates[0])[:10], "lines": lines} if lines else None), fired


def line_digest_enabled(store, market: str) -> bool:
    """False only when the owner switched this market's LINE digest off (line_preferences.digest_us / digest_tw).
    Fail-open: a missing row, column or a database error keeps the digest on. Manual 'both' runs ignore the switch."""
    if market not in ("us", "tw"):
        return True
    try:
        owner = store.owner_id() if hasattr(store, "owner_id") else os.getenv("OWNER_UID")
        scope = {"user_id": f"eq.{owner}"} if owner else {}
        rows = store.select("line_preferences", {"select": f"digest_{market}", **scope})
        return not (rows and rows[0].get(f"digest_{market}") is False)
    except Exception:  # noqa: BLE001
        return True


# ── notices: say why there is no digest instead of going silent ──
NOTICE_GAP = dt.timedelta(hours=14)   # a rerun this soon after the real digest is a retry, not a new slot
TW_PROGRESS_WEEKDAY = 5               # Saturday in Taipei: the week's last Taiwan run
TW_MONTHS_NEEDED = 6


def us_no_session_notice(store, as_of: str, today: dt.date, keys: list[str], now: dt.datetime | None = None) -> tuple[str, str] | None:
    """(key suffix, text) when this snapshot already went out in an earlier slot, i.e. there is no newer US close."""
    try:
        rows = [r for k in keys for r in store.select("line_deliveries", {"select": "sent_at", "delivery_key": f"eq.{k}"}) if r.get("sent_at")]
        if not rows:
            return None
        last = max(dt.datetime.fromisoformat(str(r["sent_at"]).replace("Z", "+00:00")) for r in rows)
    except Exception as e:  # noqa: BLE001 - a notice must never break the digest
        print(f"  digest: no-session notice skipped ({type(e).__name__})")
        return None
    if (now or dt.datetime.now(dt.timezone.utc)) - last < NOTICE_GAP:
        return None
    day = dt.date.fromisoformat(as_of)
    return f"none:{today.isoformat()}", (f"{NOTICE}美股沒有新資料\n目前最新：{day.month}/{day.day} 收盤，已經推播過\n"
                                         "可能原因：美股休市，或行情來源還沒更新\n下次推播：有新的收盤資料時")


def tw_progress_notice(store, today: dt.date) -> tuple[str, str] | None:
    """(key suffix, text) once a week while the Taiwan board is being rebuilt from open data."""
    if today.weekday() != TW_PROGRESS_WEEKDAY:
        return None
    try:
        from .tw import BENCH, HISTORY_DAYS, MIN_PRICE_DAYS
        since = (today - dt.timedelta(days=HISTORY_DAYS)).isoformat()
        days = sum(1 for r in store.select("tw_price_days", {"select": "day,bars", "day": f"gte.{since}"}, page=10) if BENCH in (r.get("bars") or {}))
        months = {str(r["ym"])[:7] for r in store.select("tw_revenue_months", {"select": "ym"})}
    except Exception as e:  # noqa: BLE001
        print(f"  digest: Taiwan progress skipped ({type(e).__name__})")
        return None
    run, cursor = 0, max(months, default=None)
    while cursor in months:   # consecutive months back from the newest one
        run += 1
        y, m = map(int, cursor.split("-"))
        cursor = f"{y - (m == 1)}-{(m - 2) % 12 + 1:02d}"
    year, week, _ = today.isocalendar()
    left = MIN_PRICE_DAYS - days
    price = f"已存 {days}／{MIN_PRICE_DAYS} 個交易日" if left > 0 else "已存滿，可以計分"
    revenue = f"已存連續 {run}／{TW_MONTHS_NEEDED} 個月" if run < TW_MONTHS_NEEDED else "已存滿"
    return f"progress:{year}-W{week:02d}", (f"{NOTICE}台股榜單累積進度\n股價：{price}\n月營收：{revenue}\n"
                                            "說明：兩項都存滿後，才會恢復台股每日推播")


def run_digest(store, today: dt.date | None = None, market: str | None = None) -> dict:
    """Split-market delivery in production; 'both' remains available for manual runs."""
    token, chat = os.getenv("TELEGRAM_BOT_TOKEN"), os.getenv("TELEGRAM_CHAT_ID")
    line_token, line_user = os.getenv("LINE_CHANNEL_TOKEN"), os.getenv("LINE_USER_ID")
    use_tg, use_line = bool(token and chat), bool(line_token and line_user)
    if not use_tg and not use_line:
        return {"sent": False, "reason": "not configured"}
    market = market or os.getenv("DIGEST_MARKET", "both")
    if market not in ("us", "tw", "both"):
        raise ValueError("DIGEST_MARKET must be us, tw or both")
    if use_line and not line_digest_enabled(store, market):
        # The owner turned this market's LINE digest off from the chat. Telegram (if set up) still gets it, and
        # alerts stay unfired until a channel actually delivers them.
        use_line = False
        if not use_tg:
            return {"sent": False, "reason": "digest turned off for this market"}
    today = today or dt.datetime.now(dt.timezone.utc).date()
    owner = store.owner_id() if hasattr(store, "owner_id") else os.getenv("OWNER_UID")
    scope = {"user_id": f"eq.{owner}"} if owner else {}
    watch = sorted({r["ticker"] for r in store.select("user_watch", {"select": "ticker", **scope})})
    alerts = store.select("user_alerts", {"select": "id,ticker,metric,op,value,fired_at", "fired_at": "is.null", **scope})
    alerts = [a for a in alerts if not a.get("fired_at")]
    cur, prev, smart, raises, wt, wp, fired = [], [], {}, [], {}, {}, []
    dates = []
    notice = None   # (delivery key suffix, text): sent instead of a digest, with no alerts attached
    if market != "tw":
        dates = sorted({r["as_of"] for r in store.select("scores", {"select": "as_of", "as_of": f"gte.{(today - dt.timedelta(days=14)).isoformat()}", "rank": "eq.1", "board": "eq.main"})}, reverse=True)
        if not dates or sessions_since(dt.date.fromisoformat(str(dates[0])[:10]), today) > US_MAX_SESSION_LAG:
            return {"sent": False, "reason": "no fresh US scores"}
        cols = "ticker,as_of,board,rank,score"
        cur = store.select("scores", {"select": cols, "as_of": f"eq.{dates[0]}", "board": "eq.main"})
        prev = store.select("scores", {"select": cols, "as_of": f"eq.{dates[1]}", "board": "eq.main"}) if len(dates) > 1 else []
        smart = {r["ticker"]: r for r in store.select("smart_money", {"select": "ticker,score,tags"})}
        raises = store.select("fundraises", {"select": "issuer,filed_at,form_type", "filed_at": f"gte.{(today - dt.timedelta(days=1)).isoformat()}", "form_type": "eq.C"})
        names = sorted({t for t in watch if not is_tw(t)} | {a["ticker"] for a in alerts if not is_tw(a["ticker"]) and not is_macro(a["ticker"])})
        if names:
            filters = {"select": cols, "ticker": "in.(" + ",".join(names) + ")"}
            wt = {r["ticker"]: r for r in store.select("scores", {**filters, "as_of": f"eq.{dates[0]}"})}
            wp = {r["ticker"]: r for r in store.select("scores", {**filters, "as_of": f"eq.{dates[1]}"})} if len(dates) > 1 else {}
        fired = check_alerts([a for a in alerts if not is_tw(a["ticker"]) and not is_macro(a["ticker"])], wt)
    tw = None
    if market != "us":
        tw, tw_fired = taiwan_section(store, today, [t for t in watch if is_tw(t)], [a for a in alerts if is_tw(a["ticker"])])
        fired += tw_fired
        if market == "tw":
            # Get the snapshot date even when only an alert, rather than a board change, fired.
            dates = sorted({r["as_of"] for r in store.select("tw_scores", {"select": "as_of", "rank": "eq.1", "board": "eq.tw_main", "as_of": f"gte.{(today - dt.timedelta(days=TW_MAX_AGE_DAYS)).isoformat()}"})}, reverse=True)
            if not dates:
                notice = tw_progress_notice(store, today)
                if not notice:
                    return {"sent": False, "reason": "no fresh Taiwan scores"}
    as_of = notice[0] if notice else str(dates[0])[:10]
    if market == "us":
        keys = [f"line:{line_user}:us:{as_of}"] if use_line else [f"telegram:{chat}:us:{as_of}"]
        notice = us_no_session_notice(store, as_of, today, keys)
    if notice:
        as_of, text = notice
        fired = []
    else:
        latest = macro_latest(store, today)
        macro_alerts = [a for a in alerts if is_macro(a["ticker"]) and market in (MACRO_ALERTS[a["ticker"]][2], "both")]
        fired += check_alerts(macro_alerts, {t: {"level": latest[MACRO_ALERTS[t][0]][1]} for t in MACRO_ALERTS if MACRO_ALERTS[t][0] in latest})
        us_watch = [t for t in watch if not is_tw(t) and not is_macro(t)]
        text = compose(cur, prev, smart, raises, as_of, watch_lines(us_watch, wt, wp, smart, left_reasons(store, "board_tenure", as_of, us_watch, wt, wp)), fired, tw, macro_lines(latest, market))
    if not text:
        return {"sent": False, "reason": "nothing new"}
    sent, errors, skipped = [], {}, {}
    # LINE is authoritative for alert delivery when it is configured. A Telegram
    # success alone must never silently consume an alert that LINE failed to send.
    for name, enabled, recipient in (("line", use_line, line_user), ("telegram", use_tg, chat)):
        if not enabled:
            continue
        record = None
        key = f"{name}:{recipient}:{market}:{as_of}"
        def record_status(status, error=None):
            if record:
                store.update("line_deliveries", {"delivery_key": key}, {
                    "status": status, "last_error": error,
                    "attempted_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                })
        try:
            record = store.prepare_delivery(key, recipient, text, [a["id"] for a in fired]) if hasattr(store, "prepare_delivery") else None
            body = record["body"] if record else text
            ids = record["alert_ids"] if record else [a["id"] for a in fired]
            if record and record.get("sent_at"):
                # Recover the case where delivery succeeded but acknowledgement failed.
                if name == "line" or not use_line:
                    for alert_id in ids:
                        store.update("user_alerts", {"id": alert_id}, {"fired_at": record["sent_at"]})
                continue
            if record and dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(record["created_at"].replace("Z", "+00:00")) >= dt.timedelta(hours=23):
                errors[name] = "retry_expired"
                record_status("expired", "retry_expired")
                print(f"  digest: {name} pending delivery expired; manual review required")
                continue  # Never reuse a retry key after LINE's 24-hour guarantee.
            if name == "line":
                line_messages(body)  # Validate completeness before sending anything.
                ok, why = line_budget_ok(line_token)
                if not ok:
                    # Quota exhaustion is expected; unavailable quota is an actionable failure.
                    code = "quota_limit" if why.startswith("used ") or why.startswith("plan is not") else "quota_unavailable"
                    (skipped if code == "quota_limit" else errors)[name] = code
                    record_status("skipped" if code == "quota_limit" else "unknown", code)
                    print(f"  digest: {name} {code}; not sending")
                    continue
                if record:
                    send_line(body, line_token, recipient, record["retry_key"])
                else:
                    send_line(body, line_token, recipient)
            else:
                send_telegram(body, token, recipient)
            now = dt.datetime.now(dt.timezone.utc).isoformat()
            if record:
                store.update("line_deliveries", {"delivery_key": key}, {"sent_at": now, "status": "sent", "last_error": None, "attempted_at": now})
            if name == "line" or not use_line:
                for alert_id in ids:
                    store.update("user_alerts", {"id": alert_id}, {"fired_at": now})
            sent.append(name)
        except Exception as e:
            # Exception strings may contain Telegram credentials or private message bodies.
            response = getattr(e, "response", None)
            status = getattr(response, "status_code", None)
            code = f"http_{status}" if status else "delivery_" + type(e).__name__
            errors[name] = code
            try:
                record_status("failed", code)
            except Exception:
                errors[name] += ":ledger_unavailable"
            print(f"  digest: {name} failed ({errors[name]})")
    return {"sent": bool(sent), "channels": sent, "errors": errors, "skipped": skipped}


# The free price feed lags one session and GitHub often starts the run after midnight UTC,
# so a fresh snapshot can be two weekdays old by the time the digest runs.
US_MAX_SESSION_LAG = 2


def sessions_since(as_of: dt.date, today: dt.date) -> int:
    """Weekdays after `as_of` up to and including `today`."""
    days = (today - as_of).days
    return sum(1 for i in range(1, days + 1) if (as_of + dt.timedelta(days=i)).weekday() < 5) if days > 0 else 0


def describe(result: dict) -> str:
    if result.get("sent"):
        return "sent via " + ", ".join(result.get("channels", []))
    if result.get("errors"):
        return "failed: " + ", ".join(f"{k}={v}" for k, v in result["errors"].items())
    if result.get("skipped"):
        return "skipped: " + ", ".join(f"{k}={v}" for k, v in result["skipped"].items())
    return "not sent: " + result.get("reason", "no channel configured")


class DeliveryFailure(RuntimeError):
    def __init__(self, stats):
        self.stats = stats
        super().__init__("Digest delivery failed: " + ", ".join(f"{k}={v}" for k, v in stats["errors"].items()))


def run_digest_checked(store, today=None, market=None):
    result = run_digest(store, today, market)
    print(f"  digest: {describe(result)}")
    if result.get("errors"):
        raise DeliveryFailure(result)
    return result


if __name__ == "__main__":
    from .store import Supabase
    run_digest_checked(Supabase())
