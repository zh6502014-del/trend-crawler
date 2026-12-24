"""標籤成績: after a tag was shown on a main-board name, how often did the price fall 10% or more within 10 price days?

One row per market, list date and tag, plus tag 'all' for the whole board that day, so each tag is always compared with
the same days' average. Tags are recomputed from the saved signals, so days before the flags existed count too.
Past days never change: only days without a saved row are computed. Display only; never fatal to the crawl.
"""
from __future__ import annotations

import datetime as dt

from . import config as cfg
from .capture import MAX_DAYS_PER_RUN, TW_MAX_DAILY_MOVE

TABLE = "tag_card"
HORIZON = 10
DROP = -0.10
MIN_NAMES = 50
# Only tags whose record is worth following; the rest are plain facts about the data.
KEEP = {"us": ("deep_loss", "short_runway"), "tw": ("inst_buy", "trust_buy", "rev_high", "multi_signal")}


def price_tags(row) -> list[str]:
    """過熱 / 轉弱, from the two price measures every scored name has. Missing values never tag."""
    m, high = row.get("ret_1m"), row.get("dist_high")
    m = None if m is None or m != m else float(m)
    high = None if high is None or high != high else float(high)
    if m is not None and m >= cfg.OVERHEATED_RET_1M:
        return ["overheated"]
    if m is not None and high is not None and m <= cfg.WEAKENING_RET_1M and high <= cfg.WEAKENING_DIST_HIGH:
        return ["weakening"]
    return []


def compute_day(names: dict, days: list, closes: dict, as_of: dt.date, max_move: float | None = None) -> list[dict]:
    """names: {ticker: set of tags} for one main board; days: sorted price days; closes: {day: {ticker: close}}. Pure."""
    if as_of not in closes or days.index(as_of) + HORIZON >= len(days):
        return []
    window = days[days.index(as_of): days.index(as_of) + HORIZON + 1]
    first, last = closes[window[0]], closes[window[-1]]
    ret, fell = {}, {}
    for t in names:
        if not first.get(t) or not last.get(t):
            continue
        path = [closes[d][t] for d in window if closes[d].get(t)]
        if max_move is not None and any(abs(b / a - 1) > max_move for a, b in zip(path, path[1:])):
            continue
        ret[t], fell[t] = last[t] / first[t] - 1, min(path[1:]) / first[t] - 1 <= DROP
    if len(ret) < MIN_NAMES:
        return []
    avg = sum(ret.values()) / len(ret)
    out = []
    for tag in ("all", *sorted({x for t in ret for x in names[t]})):
        group = [t for t in ret if tag == "all" or tag in names[t]]
        out.append({"as_of": as_of.isoformat(), "tag": tag, "exit_day": window[-1].isoformat(), "n": len(group),
                    "drops": sum(fell[t] for t in group), "excess": round(sum(ret[t] - avg for t in group) / len(group), 5)})
    return out


def load_names(store, market: str, day: dt.date) -> dict:
    pre, main = ("tw_", "tw_main") if market == "tw" else ("", "main")
    at = {"as_of": f"eq.{day.isoformat()}", "order": "ticker"}
    sig = {r["ticker"]: r for r in store.select(pre + "signals", {"select": "ticker,ret_1m,dist_high", **at})}
    return {r["ticker"]: set(price_tags(sig.get(r["ticker"], {}))) | (set(KEEP[market]) & set(r.get("flags") or []))
            for r in store.select(pre + "scores", {"select": "ticker,flags", "board": f"eq.{main}", **at})}


def save_tags(store, market: str, days: list, cohort_days: list, closes_for) -> int:
    """closes_for(tickers) -> {day: {ticker: close}}. Needs migrations/20261224_tag_card.sql; never fatal."""
    try:
        done = {str(r["as_of"])[:10] for r in store.select(TABLE, {"select": "as_of", "market": f"eq.{market}", "tag": "eq.all", "order": "as_of"})}
        days = sorted(days)
        pos = {d: i for i, d in enumerate(days)}
        todo = [d for d in sorted(cohort_days) if d in pos and pos[d] + HORIZON < len(days) and d.isoformat() not in done][:MAX_DAYS_PER_RUN]
        if not todo:
            return 0
        names = {d: v for d in todo if len(v := load_names(store, market, d)) <= cfg.MAIN_MAX_NAMES}
        closes = closes_for({t for v in names.values() for t in v})
        move = TW_MAX_DAILY_MOVE if market == "tw" else None
        rows = [r for d in names for r in compute_day(names[d], days, closes, d, move)]
        if rows:
            store.upsert(TABLE, [{"market": market, **r} for r in rows], "market,as_of,tag")
        return len(rows)
    except Exception as e:  # noqa: BLE001
        print(f"  report: tag record skipped ({str(e)[:100]})")
        return 0
