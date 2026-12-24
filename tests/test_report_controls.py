import datetime as dt

import numpy as np
import pandas as pd
import pytest

from crawler import backtest as bt
from crawler import report


def test_random_control_extremes_and_repeatable():
    board = [i / 1000 for i in range(150)]
    best = report.random_control(np.mean(board[-20:]), board, 20, seed=1)
    worst = report.random_control(np.mean(board[:20]), board, 20, seed=1)
    middle = report.random_control(float(np.mean(board)), board, 20, seed=1)
    assert best["rand_pct"] == 1.0 and worst["rand_pct"] == 0.0 and 0.4 < middle["rand_pct"] < 0.6
    assert np.mean(board) < best["rand_p95"] < np.mean(board[-20:])
    assert middle == report.random_control(float(np.mean(board)), board, 20, seed=1)
    assert report.random_control(0.0, [0.0] * 150, 20, seed=1)["rand_pct"] == 0.5      # all equal: no skill, no blame
    assert report.random_control(0.1, board[:30], 20, seed=1) == {}                     # board too small to draw from


class _Store:
    def __init__(self, message):
        self.message, self.saved = message, None

    def upsert(self, table, rows, on_conflict):
        if self.message and any("rand_pct" in r for r in rows):
            raise RuntimeError(self.message)
        self.saved = rows


def test_report_survives_missing_columns_only():
    rows = [{"as_of": "2026-12-01", "horizon": 5, "avg_ret": 0.01, "rand_pct": 0.7, "rand_p95": 0.02}]
    s = _Store("Could not find the 'rand_p95' column of 'tw_report_card' in the schema cache")
    report.save_report(s, "tw_report_card", rows)
    assert s.saved == [{"as_of": "2026-12-01", "horizon": 5, "avg_ret": 0.01}]
    with pytest.raises(RuntimeError):
        report.save_report(_Store("connection reset"), "tw_report_card", rows)


def test_near_high_and_revenue_surprise():
    dates = bt.month_ends(dt.date(2024, 1, 1), dt.date(2025, 2, 28))
    price = pd.DataFrame({d: {"A": 100.0 + i, "B": 200.0 - i} for i, d in enumerate(dates)})
    assert np.isnan(bt.near_high(price, "A", dates, dates[11]))          # needs 13 month-ends
    assert bt.near_high(price, "A", dates, dates[12]) == 1.0
    assert bt.near_high(price, "B", dates, dates[13]) == pytest.approx(187 / 199)
    months = [(2025, 13 - k) if k < 13 else (2024, 12) for k in range(1, 14)]
    rev = {ym: {"A": (100.0 + (k % 3), 100.0)} for k, ym in enumerate(months)}
    rev[months[0]] = {"A": (150.0, 100.0)}
    assert bt.rev_surprise(rev, "A", months) > 5
    del rev[months[5]]
    assert np.isnan(bt.rev_surprise(rev, "A", months))


def _panel(signal, months=40, n=200):
    rng = np.random.default_rng(3)
    out = []
    for d in bt.month_ends(dt.date(2022, 1, 1), dt.date(2025, 4, 30))[:months]:
        x, y = rng.normal(size=n), rng.normal(size=n)
        out.append(bt.add_candidates(pd.DataFrame({"date": d, "ticker": [str(i) for i in range(n)], "near_high": x, "rev_surprise": y,
                                                   "fwd_1m": signal * x + rng.normal(0, 0.08, n)})))
    return pd.concat(out)


def test_candidate_rule_accepts_a_real_signal_and_rejects_noise():
    res = bt.evaluate_candidates(_panel(0.03))
    assert res["factors"]["near_high"]["passed"] is True and res["factors"]["rev_surprise"]["passed"] is False
    assert len(res["factors"]["near_high"]["halves"]) == 2 and res["placebo_pass_rate"] < 0.05
    short = bt.judge(bt._monthly(_panel(0.03, months=10), "near_high"))
    assert short["passed"] is False and short["months"] == 10
