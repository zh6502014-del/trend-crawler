"""Backup-schedule guard: skip only when today's Taiwan board is provably in."""
import datetime as dt
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from crawler import schedule_guard as g  # noqa: E402


class Store:
    def __init__(self, rows=None, fail=False):
        self.rows, self.fail, self.asked = rows or [], fail, []

    def select(self, table, params=None, page=1000):
        self.asked.append((table, params))
        if self.fail:
            raise RuntimeError("network down")
        cond = (params or {}).get("as_of", "")
        op, want = cond[:3], cond[4:]
        return [r for r in self.rows if (r["as_of"] >= want if op == "gte" else r["as_of"] == want)]


def test_taipei_date_rolls_over_at_16_utc():
    assert g.taipei_today(dt.datetime(2026, 10, 19, 15, 59, tzinfo=dt.timezone.utc)) == dt.date(2026, 10, 19)
    assert g.taipei_today(dt.datetime(2026, 10, 19, 16, 1, tzinfo=dt.timezone.utc)) == dt.date(2026, 10, 20)


def test_doubt_means_crawl():
    at = dt.datetime(2026, 10, 19, 10, 10, tzinfo=dt.timezone.utc)
    assert g.decide("tw", Store(fail=True), at) is False
    assert g.decide("us", Store([{"as_of": "2026-10-19"}]), at) is False


def test_main_writes_github_output(tmp_path, monkeypatch):
    out = tmp_path / "out.txt"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    monkeypatch.setattr(g, "decide", lambda market: True)
    assert g.main(["tw"]) == 0
    assert out.read_text() == "skip=true\n"


class RunStore:
    """crawl_runs with the status/finished_at filters the US guard sends."""
    def __init__(self, runs):
        self.runs, self.asked = runs, []

    def select(self, table, params=None, page=1000):
        self.asked.append((table, params))
        assert table == "crawl_runs"
        since = params["finished_at"][4:]
        return [r for r in self.runs if r["status"] == params["status"][3:] and r["finished_at"] >= since]


def test_us_guard_skips_only_after_a_recent_full_ok_run():
    now = dt.datetime(2026, 11, 10, 2, 30, tzinfo=dt.timezone.utc)   # GitHub's late schedule, after the cron run
    full = {"status": "ok", "finished_at": "2026-11-09T22:40:00+00:00", "stats": {"public": {"as_of": "2026-11-06"}}}
    assert g.decide("us", RunStore([full]), now) is True
    # a run that finished yesterday morning does not cover tonight's slot
    old = {**full, "finished_at": "2026-11-09T08:00:00+00:00"}
    assert g.decide("us", RunStore([old]), now) is False
    # partial runs and single-stage manual runs (no 'public' stage) do not count
    assert g.decide("us", RunStore([{**full, "status": "partial"}]), now) is False
    assert g.decide("us", RunStore([{**full, "stats": {"digest": {"sent": True}}}]), now) is False
    assert g.decide("us", RunStore([{**full, "stats": None}]), now) is False


def test_us_guard_sends_a_bounded_query_and_crawls_on_doubt():
    now = dt.datetime(2026, 11, 9, 21, 35, tzinfo=dt.timezone.utc)
    st = RunStore([])
    assert g.decide("us", st, now) is False
    table, params = st.asked[0]
    assert params["status"] == "eq.ok" and params["finished_at"] == "gte.2026-11-09T07:35:00+00:00"
    assert g.decide("us", Store(fail=True), now) is False
    assert g.decide("eu", RunStore([]), now) is False


def _utc(*a):
    return dt.datetime(*a, tzinfo=dt.timezone.utc)


def test_expected_session_is_the_previous_weekday():
    assert g.expected_session(_utc(2026, 11, 6, 1, 15)) == dt.date(2026, 11, 5)   # Fri 09:15
    assert g.expected_session(_utc(2026, 11, 7, 1, 15)) == dt.date(2026, 11, 6)   # Sat 09:15
    assert g.expected_session(_utc(2026, 11, 9, 7, 45)) == dt.date(2026, 11, 6)   # Mon 15:45
    assert g.expected_session(_utc(2026, 11, 6, 17, 26)) == dt.date(2026, 11, 5)  # Sat 01:26: Friday is not out yet
    assert g.expected_session(_utc(2026, 11, 8, 17, 0)) == dt.date(2026, 11, 6)   # Mon 01:00


def test_skip_only_when_that_session_is_in():
    at = _utc(2026, 10, 20, 2, 40)
    assert g.decide("tw", Store([{"as_of": "2026-10-19"}]), at) is True
    assert g.decide("tw", Store([{"as_of": "2026-10-16"}]), at) is False
    st = Store()
    g.decide("tw", st, at)
    assert st.asked[0][0] == "tw_scores" and st.asked[0][1]["board"] == "eq.tw_main"
