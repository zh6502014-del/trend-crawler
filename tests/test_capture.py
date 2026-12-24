import datetime as dt

import pytest

from crawler import capture as c
from crawler import config as cfg
from crawler.store import MemoryStore

D0 = dt.date(2026, 10, 1)
DAYS = [D0 + dt.timedelta(days=i) for i in range(8)]


def _closes(n=300, days=DAYS):
    """Ticker i drifts to i/1000 - 0.15 over the window, so a higher number means a better return."""
    return {d: {f"T{i:03d}": 100 * (1 + (i / 1000 - 0.15) * min(k, 5) / 5) for i in range(n)} for k, d in enumerate(days)}


def _names(board=(), gated=(), n=300):
    return {f"T{i:03d}": (i in board, i in gated) for i in range(n)}


def test_counts_both_tails_and_why_winners_were_missed():
    names = _names(board={299, 298, 100, 101, 5}, gated={297, 296, 295, 3})
    r = c.compute_capture(names, DAYS, _closes(), D0, 5)
    assert (r["n"], r["board_n"], r["tail_n"]) == (300, 5, 30)
    assert (r["win_board"], r["win_gated"], r["lose_board"], r["lose_gated"]) == (2, 3, 1, 1)
    assert r["win_cut"] == pytest.approx(0.12) and r["lose_cut"] == pytest.approx(-0.121) and r["exit_day"] == "2026-10-06"


def test_unadjusted_taiwan_jumps_and_missing_prices_are_left_out():
    cl = _closes()
    for d in DAYS[2:]:
        cl[d]["T000"] = 180.0          # capital reduction: +80% overnight is not a return
    del cl[DAYS[5]]["T299"]            # no exit price
    r = c.compute_capture(_names(board={0, 299}), DAYS, cl, D0, 5, c.TW_MAX_DAILY_MOVE)
    assert (r["n"], r["board_n"], r["win_board"]) == (298, 0, 0)
    assert c.compute_capture(_names(board={0}), DAYS, cl, D0, 5)["win_board"] == 1     # the filter is what removes it


def test_needs_later_prices_and_enough_names():
    assert c.compute_capture(_names(), DAYS, _closes(), DAYS[4], 5) is None
    assert c.compute_capture(_names(n=50), DAYS, _closes(50), D0, 5) is None


def test_gates_match_the_board_rules():
    g, ok = c.gates("tw"), {"price": 50, "dollar_vol": 5e7, "mkt_cap": 5e9, "flags": []}
    assert c.gates("us")["MIN_PRICE"] == cfg.MIN_PRICE and g["MIN_PRICE"] == 10
    assert not c.is_gated(ok, g, c.DATA_FLAGS["tw"])
    for bad in ({"price": 9.9}, {"dollar_vol": 9e6}, {"mkt_cap": 1e9}, {"mkt_cap": 4e11}, {"flags": ["stale_revenue"]}, {"mkt_cap": None}):
        assert c.is_gated({**ok, **bad}, g, c.DATA_FLAGS["tw"])


def _store(days, board=10):
    s = MemoryStore()
    rows = [(d, i) for d in days for i in range(300)]
    s.upsert("tw_scores", [{"ticker": f"T{i:03d}", "as_of": d.isoformat(), "board": "tw_main" if i < board else "tw_watch", "flags": []} for d, i in rows], "ticker,as_of")
    s.upsert("tw_signals", [{"ticker": f"T{i:03d}", "as_of": d.isoformat(), "price": 50, "dollar_vol": 5e7, "mkt_cap": 5e9} for d, i in rows], "ticker,as_of")
    return s


def test_only_missing_days_are_computed():
    s, cl = _store(DAYS[:3]), _closes()
    assert c.save_capture(s, "tw", DAYS, DAYS[:3], lambda _: cl) == 3
    assert {(r["as_of"], r["horizon"], r["market"], r["board_n"]) for r in s.select(c.TABLE)} == {(d.isoformat(), 5, "tw", 10) for d in DAYS[:3]}
    assert c.save_capture(s, "tw", DAYS, DAYS[:3], lambda _: pytest.fail("nothing left to compute")) == 0


def test_oversized_boards_are_skipped_and_a_missing_table_is_not_fatal(monkeypatch, capsys):
    s = _store(DAYS[:1], board=200)
    assert c.save_capture(s, "tw", DAYS, DAYS[:1], lambda _: _closes()) == 0 and s.select(c.TABLE) == []

    def boom(*a, **k):
        raise RuntimeError("404 PGRST205 capture_card")
    monkeypatch.setattr(s, "select", boom)
    assert c.save_capture(s, "tw", DAYS, DAYS[:1], lambda _: {}) == 0 and "capture skipped" in capsys.readouterr().out
