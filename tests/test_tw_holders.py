import datetime as dt

import pytest

from crawler import tw_holders as h
from crawler.store import MemoryStore

HEAD = "\ufeff資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%\r\n"
# 3027, 2026-12-18, as published by TDCC (codes are padded with spaces).
REAL = [(36627, 519433), (8997, 18733353), (1342, 10703249), (402, 5159078), (283, 5271449), (196, 5024559), (96, 3421274),
        (62, 2844661), (120, 8521324), (51, 6919482), (22, 6072199), (14, 6859097), (8, 5676304), (0, 0), (11, 43434837),
        (0, 0), (48231, 129160299)]


def _csv(codes, day="20261218", tiers=REAL):
    return HEAD + "".join(f"{day},{c:<6},{i},{n},{s},0.00\r\n" for c in codes for i, (n, s) in enumerate(tiers, 1))


def _store(codes):
    s = MemoryStore()
    s.upsert("tw_entities", [{"ticker": c} for c in codes], "ticker")
    return s


CODES = [str(c) for c in range(3000, 3010)]
FRI = dt.date(2026, 12, 18)


def _serve(monkeypatch, text):
    calls = []

    def get(url, session=None):
        calls.append(url)
        if isinstance(text, Exception):
            raise text
        return text
    monkeypatch.setattr(h.tw, "_get", get)
    return calls


def test_parse_real_rows():
    day, rows = h.parse_csv(_csv(["3027", "0050", "00679B"]))
    assert day == FRI and list(rows) == ["3027"]
    r = rows["3027"]
    assert r["big1000_pct"] == pytest.approx(33.62, abs=0.011) and r["big1000_holders"] == 11
    assert r["big400_pct"] == pytest.approx(5.31 + 4.39 + 33.62, abs=0.02) and r["big400_holders"] == 33
    assert r["retail_pct"] == 46.6075 and r["total_holders"] == 48231


def test_parse_drops_cut_off_stock_and_rejects_bad_files():
    text = _csv(["3027", "3028"])
    _, rows = h.parse_csv(text[: text.rindex("20261218,3028  ,17")])
    assert list(rows) == ["3027"]
    with pytest.raises(RuntimeError, match="header"):
        h.parse_csv("<html>maintenance</html>")
    with pytest.raises(RuntimeError, match="one TDCC data date"):
        h.parse_csv(_csv(["3027"]) + _csv(["3028"], day="20261211").removeprefix(HEAD))


def test_saves_each_week_once_and_only_our_stocks(monkeypatch):
    s = _store(CODES)
    calls = _serve(monkeypatch, _csv([*CODES, "9999"]))
    assert h.run(s, dt.date(2026, 12, 21)) == 0
    assert sorted(r["ticker"] for r in s.select(h.TABLE)) == CODES
    assert h.run(s, dt.date(2026, 12, 22)) == 0 and len(calls) == 1      # too early for a newer week: no download
    assert h.run(s, dt.date(2026, 12, 25)) == 0 and len(calls) == 2      # looked, nothing newer
    assert len(s.select(h.TABLE)) == 10
    _serve(monkeypatch, _csv(CODES, day="20261225"))
    assert h.run(s, dt.date(2026, 12, 28)) == 0
    assert {r["as_of"] for r in s.select(h.TABLE)} == {"2026-12-18", "2026-12-25"} and len(s.select(h.TABLE)) == 20


def test_half_saved_week_is_completed(monkeypatch):
    s = _store(CODES)
    s.upsert(h.TABLE, [{"as_of": "2026-12-18", "ticker": c} for c in CODES[:5]], "as_of,ticker")
    _serve(monkeypatch, _csv(CODES))
    assert h.run(s, dt.date(2026, 12, 21)) == 0 and len(s.select(h.TABLE)) == 10


def test_short_file_is_not_saved(monkeypatch):
    s = _store(CODES)
    _serve(monkeypatch, _csv(CODES[:5]))
    assert h.run(s, dt.date(2026, 12, 21)) == 1 and s.select(h.TABLE) == []


def test_failure_only_fails_the_job_when_the_data_is_stale(monkeypatch):
    s = _store(CODES)
    s.upsert(h.TABLE, [{"as_of": "2026-12-18", "ticker": c} for c in CODES], "as_of,ticker")
    _serve(monkeypatch, RuntimeError("HTTP 503"))
    assert h.run(s, dt.date(2026, 12, 25)) == 0
    assert h.run(s, dt.date(2026, 12, 28)) == 1


def test_missing_table_is_skipped_but_other_errors_are_not(monkeypatch):
    s = _store(CODES)
    calls = _serve(monkeypatch, _csv(CODES))

    def boom(msg):
        def select(*a, **k):
            raise RuntimeError(msg)
        return select
    monkeypatch.setattr(s, "select", boom('GET /tw_holder_weekly -> 404: {"code":"PGRST205"}'))
    assert h.run(s, dt.date(2026, 12, 21)) == 0
    monkeypatch.setattr(s, "select", boom("GET /tw_holder_weekly failed after retries: 503"))
    assert h.run(s, dt.date(2026, 12, 21)) == 1 and calls == []


@pytest.mark.parametrize("crawl_fails", [False, True])
@pytest.mark.parametrize("snapshot", [0, 1, RuntimeError("boom")])
def test_crawl_always_tries_the_snapshot_and_keeps_its_own_exit_code(monkeypatch, capsys, crawl_fails, snapshot):
    from crawler import store, tw
    calls = []

    def crawl(_):
        if crawl_fails:
            raise RuntimeError("crawl")
        return {}

    def run(_):
        calls.append(1)
        if isinstance(snapshot, Exception):
            raise snapshot
        return snapshot
    monkeypatch.setattr(store, "Supabase", MemoryStore)
    monkeypatch.setattr(tw, "run_tw", crawl)
    monkeypatch.setattr(h, "run", run)
    assert tw.main() == int(crawl_fails) and calls == [1]
    assert ("::warning" in capsys.readouterr().out) == (snapshot != 0)
