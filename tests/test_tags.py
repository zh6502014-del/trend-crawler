import datetime as dt

import pandas as pd
import pytest

from crawler import digest
from crawler import tags as t
from crawler.score import build_flags
from crawler.store import MemoryStore

D0 = dt.date(2026, 11, 2)
DAYS = [D0 + dt.timedelta(days=i) for i in range(13)]


def _closes(n=60):
    """Names 0-9 dip 12% on day 3 and recover; the rest stay flat."""
    return {d: {f"T{i:02d}": 88.0 if i < 10 and k == 3 else 100.0 for i in range(n)} for k, d in enumerate(DAYS)}


@pytest.mark.parametrize("m,h,want", [(.25, 0, ["overheated"]), (.249, 0, []), (-.10, -.30, ["weakening"]), (-.10, -.29, []), (-.09, -.5, []),
                                      (None, None, []), (float("nan"), -.5, []), (-.2, float("nan"), [])])
def test_price_tag_thresholds(m, h, want):
    assert t.price_tags({"ret_1m": m, "dist_high": h}) == want


def test_flags_carry_the_price_tag():
    r = pd.Series({"ret_1m": .4, "dist_high": 0., "dollar_vol": 1e9, "mkt_cap": 1e9, "attention": 0, "quarters": 8, "gross_margin": .5, "sector": "x"})
    assert build_flags(r) == ["overheated"]


def test_a_dip_inside_the_window_counts_and_the_board_is_the_yardstick():
    names = {f"T{i:02d}": {"overheated"} if i < 5 or i == 20 else set() for i in range(60)}
    rows = {r["tag"]: r for r in t.compute_day(names, DAYS, _closes(), D0)}
    assert (rows["all"]["n"], rows["all"]["drops"]) == (60, 10)
    assert (rows["overheated"]["n"], rows["overheated"]["drops"], rows["overheated"]["excess"]) == (6, 5, 0)
    assert rows["all"]["exit_day"] == DAYS[10].isoformat()
    # Taiwan: a move beyond the daily limit is a capital change, not a return
    assert {r["tag"]: r["n"] for r in t.compute_day(names, DAYS, _closes(), D0, .11)} == {"all": 50, "overheated": 1}


def test_waits_for_ten_later_days_and_enough_names():
    assert t.compute_day({"T01": set()}, DAYS, _closes(), DAYS[3]) == []
    assert t.compute_day({f"T{i:02d}": set() for i in range(20)}, DAYS, _closes(), D0) == []


def test_saves_missing_days_only_and_survives_a_missing_table(monkeypatch, capsys):
    s = MemoryStore()
    s.upsert("tw_scores", [{"ticker": f"T{i:02d}", "as_of": D0.isoformat(), "board": "tw_main", "flags": ["inst_buy", "deep_loss"] if i == 11 else []} for i in range(60)], "ticker,as_of")
    s.upsert("tw_signals", [{"ticker": f"T{i:02d}", "as_of": D0.isoformat(), "ret_1m": .3 if i == 12 else 0, "dist_high": 0} for i in range(60)], "ticker,as_of")
    assert t.save_tags(s, "tw", DAYS, [D0], lambda _: _closes()) == 3
    assert {r["tag"] for r in s.select(t.TABLE)} == {"all", "inst_buy", "overheated"}
    assert t.save_tags(s, "tw", DAYS, [D0], lambda _: pytest.fail("nothing left")) == 0

    def boom(*a, **k):
        raise RuntimeError("404 PGRST205 tag_card")
    monkeypatch.setattr(s, "select", boom)
    assert t.save_tags(s, "tw", DAYS, [D0], lambda _: {}) == 0 and "tag record skipped" in capsys.readouterr().out


def test_watchlist_line_only_when_the_risk_is_new():
    today = {"2330": {"score": 70, "board": "tw_main", "flags": ["overheated", "inst_buy"]}}
    old = {"2330": {"score": 70, "board": "tw_main", "flags": ["inst_buy"]}}
    assert "留意大跌風險：過熱" in digest.watch_lines(["2330"], today, old, {})[0]
    assert digest.watch_lines(["2330"], today, today, {}) == []
