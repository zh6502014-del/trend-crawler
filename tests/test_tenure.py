import re
from pathlib import Path

import pytest

from crawler import config as cfg
from crawler import digest
from crawler.tw import TW_CFG

SQL = Path(__file__).parent.parent / "supabase"


@pytest.mark.parametrize("name,view,c", [
    ("board_tenure", "public.board_tenure", {k: getattr(cfg, k) for k in ("MIN_PRICE", "MIN_DOLLAR_VOL", "MAIN_CAP_MIN", "MAIN_CAP_MAX")}),
    ("tw_board_tenure", "public.tw_board_tenure", TW_CFG)])
def test_view_repeats_the_board_gates_and_schema_matches_migration(name, view, c):
    start = f"create or replace view {view} "
    body = (SQL / "migrations/20261224_board_tenure.sql").read_text().split(start)[1].split("revoke all")[0]
    gate = lambda col, op: float(re.search(rf"g\.{col} {op} (\d+)", body)[1])  # noqa: E731
    assert gate("price", "<") == c["MIN_PRICE"] and gate("dollar_vol", "<") == c["MIN_DOLLAR_VOL"]
    assert gate("mkt_cap", "<") == c["MAIN_CAP_MIN"] and gate("mkt_cap", ">") == c["MAIN_CAP_MAX"]
    assert f"count(*) <= {cfg.MAIN_MAX_NAMES}" in body
    assert f"1 - {cfg.CROWD_WEIGHT} * p.attention" in body and f"greatest(p.growth, {cfg.FLOOR * 100:g})" in body
    schema = (SQL / ("schema.sql" if name == "board_tenure" else "schema_tw.sql")).read_text()
    assert schema.split(start)[1].split("revoke all on " + view)[0] == body


class Store:
    def __init__(self, rows):
        self.rows, self.calls = rows, []

    def select(self, table, params=None, page=1000):
        self.calls.append((table, params))
        if isinstance(self.rows, Exception):
            raise self.rows
        return self.rows


def test_digest_says_why_a_watchlist_name_left():
    prev = {t: {"score": 60, "board": "tw_main"} for t in ("2330", "2317", "1101")}
    today = {"2330": {"score": 58, "board": "tw_watch"}, "2317": {"score": 59, "board": "tw_watch"}, "1101": {"score": 60, "board": "tw_main"}}
    s = Store([{"ticker": "2330", "left_on": "2026-12-24", "reason": "score", "driver": "growth"},
               {"ticker": "2317", "left_on": "2026-12-23", "reason": "volume", "driver": None}])   # another day's exit: not today's reason
    why = digest.left_reasons(s, "tw_board_tenure", "2026-12-24", ["1101", "2317", "2330"], today, prev)
    assert why == {"2330": "分數下降，主要是成長"}
    assert s.calls[0][1]["ticker"] == "in.(2317,2330)"
    assert digest.watch_lines(["2330", "2317", "1101"], today, prev, {}, why) == ["2330　掉出主榜（分數下降，主要是成長）", "2317　掉出主榜"]


def test_reason_lookup_never_stops_the_digest():
    prev, today = {"A": {"score": 60, "board": "main"}}, {"A": {"score": 58, "board": "watch"}}
    assert digest.left_reasons(Store(RuntimeError("404 PGRST205")), "board_tenure", "2026-12-24", ["A"], today, prev) == {}
    quiet = Store([])
    assert digest.left_reasons(quiet, "board_tenure", "2026-12-24", ["A"], prev, prev) == {} and quiet.calls == []
