"""漏抓率: of the names that moved most after a list date, how many were on the main board that day?

Winners are the best 10% and losers the worst 10% of every scored name (main board + watch list) over the next 5 or 20
price days. Volatile names sit in both tails, so catching winners means little unless losers are caught less often: both
are stored, next to the blind-pick rate (board size / scored names). Missed winners split into "outside the gates" (price,
trading value, market cap, data: by design) and the rest, whose score was simply too low.

Past days never change, so only days without a saved row are computed. Display only; never fatal to the crawl.
"""
from __future__ import annotations

import datetime as dt

from . import config as cfg

TABLE = "capture_card"
HORIZONS = (5, 20)
TAIL = 0.10
MIN_NAMES = 200
MAX_DAYS_PER_RUN = 60
GATES = ("MIN_PRICE", "MIN_DOLLAR_VOL", "MAIN_CAP_MIN", "MAIN_CAP_MAX")
# Taiwan closes are not adjusted for capital reductions. The daily limit is 10%, so a bigger one-day move is not a real return.
TW_MAX_DAILY_MOVE = 0.11
DATA_FLAGS = {"us": {"data_thin"}, "tw": {"stale_revenue", "revenue_history_short"}}


def gates(market: str) -> dict:
    from .tw import TW_CFG
    return {k: TW_CFG[k] if market == "tw" else getattr(cfg, k) for k in GATES}


def is_gated(row: dict, g: dict, data_flags: set) -> bool:
    """True when the name could not have been on the main board whatever its score."""
    price, vol, cap = (row.get(k) for k in ("price", "dollar_vol", "mkt_cap"))
    return (price is None or vol is None or cap is None or price < g["MIN_PRICE"] or vol < g["MIN_DOLLAR_VOL"]
            or not g["MAIN_CAP_MIN"] <= cap <= g["MAIN_CAP_MAX"] or bool(data_flags & set(row.get("flags") or [])))


def compute_capture(names: dict, days: list, closes: dict, as_of: dt.date, h: int, max_move: float | None = None) -> dict | None:
    """names: {ticker: (on_board, gated)} for one list date; days: sorted price days; closes: {day: {ticker: close}}. Pure."""
    if as_of not in closes or days.index(as_of) + h >= len(days):
        return None
    window = days[days.index(as_of): days.index(as_of) + h + 1]
    first, last = closes[window[0]], closes[window[-1]]
    rets = {}
    for t in names:
        if not first.get(t) or not last.get(t):
            continue
        if max_move is not None:
            path = [closes[d][t] for d in window if closes[d].get(t)]
            if any(abs(b / a - 1) > max_move for a, b in zip(path, path[1:])):
                continue
        rets[t] = last[t] / first[t] - 1
    if len(rets) < MIN_NAMES:
        return None
    order = sorted(rets, key=lambda t: (rets[t], t))
    k = round(len(order) * TAIL)
    out = {"as_of": as_of.isoformat(), "horizon": h, "exit_day": window[-1].isoformat(), "n": len(rets),
           "board_n": sum(names[t][0] for t in rets), "tail_n": k, "win_cut": round(rets[order[-k]], 4), "lose_cut": round(rets[order[k - 1]], 4)}
    for side, group in (("win", order[-k:]), ("lose", order[:k])):
        out[f"{side}_board"] = sum(names[t][0] for t in group)
        out[f"{side}_gated"] = sum(names[t][1] and not names[t][0] for t in group)
    return out


def pending(days: list, cohort_days: list, done: set) -> list:
    """[(as_of, horizon)] that can be measured now and have no saved row."""
    pos = {d: i for i, d in enumerate(days)}
    return [(d, h) for d in sorted(cohort_days) for h in HORIZONS if d in pos and pos[d] + h < len(days) and (d.isoformat(), h) not in done]


def load_names(store, market: str, day: dt.date) -> dict:
    pre, main = ("tw_", "tw_main") if market == "tw" else ("", "main")
    at = {"as_of": f"eq.{day.isoformat()}", "order": "ticker"}
    sig = {r["ticker"]: r for r in store.select(pre + "signals", {"select": "ticker,price,dollar_vol,mkt_cap", **at})}
    g, flags = gates(market), DATA_FLAGS[market]
    return {r["ticker"]: (r["board"] == main, is_gated({**sig.get(r["ticker"], {}), "flags": r.get("flags")}, g, flags))
            for r in store.select(pre + "scores", {"select": "ticker,board,flags", **at})}


def save_capture(store, market: str, days: list, cohort_days: list, closes_for) -> int:
    """closes_for(tickers) -> {day: {ticker: close}}. Needs migrations/20261224_capture_card.sql; never fatal."""
    try:
        done = {(str(r["as_of"])[:10], int(r["horizon"])) for r in store.select(TABLE, {"select": "as_of,horizon", "market": f"eq.{market}", "order": "as_of,horizon"})}
        days = sorted(days)
        todo = pending(days, cohort_days, done)
        todo_days = sorted({d for d, _ in todo})[:MAX_DAYS_PER_RUN]
        if not todo_days:
            return 0
        names = {d: load_names(store, market, d) for d in todo_days}
        # Days saved before the board size limit are not comparable.
        names = {d: v for d, v in names.items() if sum(b for b, _ in v.values()) <= cfg.MAIN_MAX_NAMES}
        closes = closes_for({t for v in names.values() for t in v})
        move = TW_MAX_DAILY_MOVE if market == "tw" else None
        rows = [r for d, h in todo if d in names and (r := compute_capture(names[d], days, closes, d, h, move))]
        if rows:
            store.upsert(TABLE, [{"market": market, **r} for r in rows], "market,as_of,horizon")
        return len(rows)
    except Exception as e:  # noqa: BLE001
        print(f"  report: capture skipped ({str(e)[:100]})")
        return 0
