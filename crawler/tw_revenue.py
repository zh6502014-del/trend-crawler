"""Actual monthly revenue history. Amounts are thousands of TWD.

The open-data feeds (t187ap05_L / mopsfin_t187ap05_O) only hold the latest month, so every run adds what it sees to
tw_revenue_months. Months before 2026-12 were stored earlier; the MOPS website is no longer fetched.
fetched_at is observation time, NOT historical publication time, and stored months may since have been revised:
do not use them as point-in-time backtest evidence.
"""
from __future__ import annotations

import datetime as dt
import math
import re

import pandas as pd

MONTHS = 18
METRICS = ("rev_3m_yoy", "rev_prev_3m_yoy", "rev_accel", "revenue_months", "revenue_streak_months",
           "revenue_as_of", "revenue_observed_at", "revenue_history_status")


def month(value):
    digits = re.sub(r"\D", "", str(value or ""))
    if len(digits) not in (5, 6):
        return None
    year, m = int(digits[:-2]), int(digits[-2:])
    if year < 1911:
        year += 1911
    return dt.date(year, m, 1) if 2000 <= year <= 2200 and 1 <= m <= 12 else None


def shift(day, n):
    serial = day.year * 12 + day.month - 1 + n
    return dt.date(serial // 12, serial % 12 + 1, 1)


def valid_pair(value):
    return (isinstance(value, (list, tuple)) and len(value) == 2
            and all(isinstance(v, (int, float)) and math.isfinite(v) and v >= 0 for v in value))


def load_history(store, revdf, today=None):
    """Stored months, with this run's feed merged in and saved."""
    today = today or dt.date.today()
    latest = shift(today.replace(day=1), -1)
    first = shift(latest, -(MONTHS - 1))
    history = {(r["exchange"], str(r["ym"])[:10]): r
               for r in store.select("tw_revenue_months", {"select": "*", "ym": f"gte.{first.isoformat()}"}) if r.get("bars")}
    changed = set()
    # Actual amounts only; never reconstruct last-year revenue from rounded growth %.
    for ticker, r in revdf.iterrows():
        day = month(r.get("ym"))
        pair = [r.get("rev_month"), r.get("rev_prior")]
        if day is None or day > latest or not valid_pair(pair):
            continue
        key = (r.get("exchange"), day.isoformat())
        row = history.setdefault(key, {"exchange": key[0], "ym": key[1], "bars": {}})
        if row["bars"].get(ticker) != pair:
            row["bars"][ticker] = pair
            row["fetched_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
            changed.add(key)
    failed = []
    for key in sorted(changed):
        try:
            store.upsert("tw_revenue_months", [{k: history[key][k] for k in ("exchange", "ym", "bars", "fetched_at")}], "exchange,ym")
        except Exception as error:  # noqa: BLE001 - scoring can go on; the run is reported as failed
            failed.append(f"{key[0]} {key[1][:7]}: {str(error)[:100]}")
    return history, {"updated_months": len(changed), "failed": failed, "status": "partial" if failed else "ok"}


def metrics(ticker, exchange, ym, history, today=None):
    today = today or dt.date.today()
    end = month(ym)
    out = dict.fromkeys(METRICS)
    out.update(revenue_months=0, revenue_history_status="missing")
    if end is None or end >= today.replace(day=1):
        return out
    pairs, stamps = [], []
    for n in range(MONTHS):
        row = history.get((exchange, shift(end, -n).isoformat()), {})
        pair = row.get("bars", {}).get(ticker)
        if not valid_pair(pair):
            break  # Never bridge a missing month.
        pairs.append(pair)
        if row.get("fetched_at"):
            stamps.append(row["fetched_at"])
    out.update(revenue_months=len(pairs), revenue_as_of=end.isoformat(),
               revenue_observed_at=max(stamps) if stamps else None)
    if not pairs:
        return out
    streak = 0
    for cur, prior in pairs:
        if prior <= 0:  # Zero base is not a measurable growth rate.
            break
        if cur <= prior:
            break
        streak += 1
    out["revenue_streak_months"] = streak if pairs[0][1] > 0 else None

    def yoy(window):
        base = sum(p[1] for p in window)
        return sum(p[0] for p in window) / base - 1 if len(window) == 3 and base > 0 else None

    # Trailing-12-month revenue (thousand TWD); only when 12 consecutive months are on file.
    out["rev_ttm"] = sum(p[0] for p in pairs[:12]) if len(pairs) >= 12 else None
    # This month's revenue vs the 11 months before it (needs 12 consecutive months on file). Not stored as a column.
    out["rev_new_high"] = bool(len(pairs) >= 12 and pairs[0][0] > 0 and pairs[0][0] >= max(p[0] for p in pairs[1:12]))
    out["rev_3m_yoy"] = yoy(pairs[:3])
    out["rev_prev_3m_yoy"] = yoy(pairs[3:6])
    if out["rev_3m_yoy"] is not None and out["rev_prev_3m_yoy"] is not None:
        out["rev_accel"] = out["rev_3m_yoy"] - out["rev_prev_3m_yoy"]
    out["revenue_history_status"] = ("stale" if end < shift(today.replace(day=1), -2)
                                     else "complete" if out["rev_accel"] is not None else "partial")
    return out


def enrich(revdf, history, today=None):
    extra = pd.DataFrame.from_dict({t: metrics(t, r.get("exchange"), r.get("ym"), history, today)
                                   for t, r in revdf.iterrows()}, orient="index")
    return revdf.join(extra)
