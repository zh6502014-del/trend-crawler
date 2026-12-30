"""台股暫行榜：a stand-in list while the real Taiwan board waits for 60 sessions of prices and 6 months of revenue.

Same price, trading-value and market-cap gates as the main board. Order = average of two percentiles among the names that pass:
latest monthly revenue YoY and year-to-date revenue YoY (both must be positive). No price momentum, not back-tested.
It lives in its own table and never reaches tw_scores, the report card or the digest. Only the newest session is kept.
"""
from __future__ import annotations

import pandas as pd

from . import tw_revenue

TABLE = "tw_interim_board"
TOP_N = 100
RET_SESSIONS = 20      # shown (never scored) once this many earlier sessions are stored
COLS = ("name", "sector", "exchange", "ym", "price", "mkt_cap", "dollar_vol", "rev_yoy", "rev_cum_yoy", "ret_20d")


def build(hist: dict, revdf: pd.DataFrame, shares: dict) -> list[dict]:
    """{day: bars} + latest revenue feed -> ranked rows for the newest session. Pure."""
    from .tw import BENCH, TW_CFG
    if not hist or revdf.empty:
        return []
    days = sorted(hist)
    as_of, bars = days[-1], hist[days[-1]]
    rows = {}
    for code, r in revdf.iterrows():
        bar = bars.get(code)
        ym = tw_revenue.month(r.get("ym"))
        if code == BENCH or not bar or ym is None or ym < tw_revenue.shift(as_of.replace(day=1), -2):
            continue
        issued = shares.get(code) or next((hist[d][code][3] for d in reversed(days) if code in hist[d] and len(hist[d][code]) > 3 and hist[d][code][3]), None)
        if not issued:
            continue
        # a day without a quote is a day without trading, so it counts as zero
        value = [hist[d][code][2] if code in hist[d] else 0 for d in days[-20:]]
        old = hist[days[-1 - RET_SESSIONS]].get(code) if len(days) > RET_SESSIONS else None
        rows[code] = {**{k: r.get(k) for k in ("name", "sector", "exchange", "ym", "rev_yoy", "rev_cum_yoy")},
                      "price": bar[0], "mkt_cap": bar[0] * issued, "dollar_vol": sum(value) / len(value),
                      "ret_20d": bar[0] / old[0] - 1 if old and old[0] else None}
    df = pd.DataFrame.from_dict(rows, orient="index")
    if df.empty:
        return []
    df = df[(df["price"] >= TW_CFG["MIN_PRICE"]) & (df["dollar_vol"] >= TW_CFG["MIN_DOLLAR_VOL"])
            & df["mkt_cap"].between(TW_CFG["MAIN_CAP_MIN"], TW_CFG["MAIN_CAP_MAX"]) & (df["rev_yoy"] > 0) & (df["rev_cum_yoy"] > 0)].copy()
    df["score"] = (df["rev_yoy"].rank(pct=True) + df["rev_cum_yoy"].rank(pct=True)) * 50
    df["ticker"] = df.index
    df = df.sort_values(["score", "ticker"], ascending=[False, True]).head(TOP_N)
    return [{"as_of": as_of.isoformat(), "ticker": t, "rank": i, "score": round(float(r["score"]), 1), "price_days": len(days),
             **{c: None if pd.isna(r[c]) else r[c] for c in COLS}} for i, (t, r) in enumerate(df.iterrows(), 1)]


def save(store, hist: dict, revdf: pd.DataFrame, shares: dict) -> int:
    """Replace the stored list. Needs migrations/20261230_tw_interim_board.sql; never fatal."""
    try:
        rows = build(hist, revdf, shares)
        if rows:
            store.delete(TABLE, {"as_of": f"eq.{rows[0]['as_of']}"})
            store.upsert(TABLE, rows, "as_of,ticker")
            store.delete(TABLE, {"as_of": f"lt.{rows[0]['as_of']}"})
        print(f"  tw interim board: {len(rows)} names")
        return len(rows)
    except Exception as e:  # noqa: BLE001
        print(f"::warning title=Taiwan interim board::{str(e)[:150]}")
        return 0


def clear(store) -> None:
    """The real main board is back."""
    try:
        store.delete(TABLE, {"rank": "gte.1"})
    except Exception as e:  # noqa: BLE001
        print(f"  tw interim board not cleared: {str(e)[:120]}")
