import datetime as dt

import pandas as pd

from crawler import tw, tw_interim
from crawler.store import MemoryStore

D = dt.date(2026, 12, 29)
SH = {"1000": 1e8, "2000": 1e8, "3000": 1e8, "4000": 1e8, "5000": 1e8, "6000": 1e8}


def hist(n):
    bars = {c: [100.0, 1e6, 5e7, None] for c in SH}
    bars["4000"] = [100.0, 10, 1e3, None]                                  # too thin
    return {D - dt.timedelta(days=i): {**bars, tw.BENCH: [20000, 0, 0, None]} for i in range(n)}


def rev():
    base = {"name": "甲", "exchange": "TWSE", "sector": "x", "ym": "11511", "rev_month": 2.0, "rev_prior": 1.0}
    return pd.DataFrame({"1000": {**base, "rev_yoy": .5, "rev_cum_yoy": .2}, "2000": {**base, "rev_yoy": .9, "rev_cum_yoy": .4},
                         "3000": {**base, "rev_yoy": 9.0, "rev_cum_yoy": -.1},     # one good month in a bad year
                         "4000": {**base, "rev_yoy": .9, "rev_cum_yoy": .9}, "5000": {**base, "rev_yoy": .9, "rev_cum_yoy": .9, "ym": "11508"},
                         "6000": {**base, "rev_yoy": float("nan"), "rev_cum_yoy": .9}}).T


def test_order_gates_and_momentum():
    rows = tw_interim.build(hist(3), rev(), SH)
    assert [(r["ticker"], r["rank"]) for r in rows] == [("2000", 1), ("1000", 2)]
    assert rows[0]["score"] == 100 and rows[0]["ret_20d"] is None and rows[0]["price_days"] == 3 and rows[0]["mkt_cap"] == 1e10
    h = hist(21)
    h[min(h)]["2000"] = [80.0, 1e6, 5e7, None]
    assert round(tw_interim.build(h, rev(), SH)[0]["ret_20d"], 4) == .25
    assert tw_interim.build({}, rev(), SH) == []


def test_building_run_writes_only_the_interim_table(monkeypatch):
    monkeypatch.setattr(tw, "load_prices", lambda store, today=None, **k: hist(3))
    monkeypatch.setattr(tw, "load_fundamentals", lambda: (rev(), SH, None))
    st = MemoryStore()
    st.upsert(tw_interim.TABLE, [{"as_of": "2026-12-28", "ticker": "9999", "rank": 1}], "as_of,ticker")
    out = tw.run_tw(st, dt.date(2026, 12, 30))
    assert out["status"] == "building" and out["interim"] == 2
    assert {r["ticker"] for r in st.select(tw_interim.TABLE)} == {"1000", "2000"}
    assert not {"tw_scores", "tw_signals", "tw_report_card"} & set(k for k, v in st.tables.items() if v)
    tw_interim.clear(st)
    assert st.select(tw_interim.TABLE) == []


def test_missing_table_is_not_fatal():
    class Broken(MemoryStore):
        def delete(self, *a):
            raise RuntimeError("no such table")
    assert tw_interim.save(Broken(), hist(3), rev(), SH) == 0
