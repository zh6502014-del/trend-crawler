"""市場情緒分頁的爬蟲：解析固定樣本、換算、驗證、以及「一個來源壞了不影響其他來源」。"""
import datetime as dt
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from crawler import macro  # noqa: E402
from crawler.store import MemoryStore  # noqa: E402

D = dt.date


def test_fred_json_skips_missing_values():
    payload = {"observations": [
        {"date": "2026-12-10", "value": "15.5"}, {"date": "2026-12-11", "value": "."},
        {"date": "2026-12-12", "value": ""}, {"date": "2026-12-14", "value": "17.25"}, {"value": "3"}]}
    assert macro.parse_fred_json(payload) == [(D(2026, 12, 10), 15.5, None), (D(2026, 12, 14), 17.25, None)]
    assert macro.parse_fred_json({}) == []


def test_fred_without_key_is_disabled_not_failed(monkeypatch):
    monkeypatch.delenv("FRED_API_KEY", raising=False)
    with pytest.raises(macro.SourceDisabled, match="FRED_API_KEY"):
        macro.fetch_fred("VIXCLS", D(2026, 1, 1))


def test_api_key_never_appears_in_error_text():
    assert "SECRET123" not in macro._redact("GET https://x/?api_key=SECRET123 failed", {"api_key": "SECRET123"})


def test_disabled_sources_are_skipped_without_failing_the_run():
    st = MemoryStore()

    def off():
        raise macro.SourceDisabled("沒金鑰")

    failed = macro.run(st, TODAY, [("vix", "FRED", off), ("gold_usd", "Yahoo", off), ("usdtwd", "FRED", off)])
    assert failed == []
    status = {k[0]: v for k, v in st.tables["macro_status"].items()}
    assert "未啟用" in status["vix"]["last_error"] and "未啟用" in status["gold_twd_qian"]["last_error"]
    assert "macro_series" not in st.tables or not st.tables["macro_series"]


def test_taiwan_index_is_read_from_the_projects_own_table_and_skips_bad_rows():
    class Fake:
        def select(self, table, params=None, page=1000):
            assert table == "tw_price_days"
            return [{"day": "2026-12-10", "taiex": [23000.5, 0, 0, None]},
                    {"day": "2026-12-11", "bars": {"_TAIEX": [23100.0, 0, 0, None]}},
                    {"day": "2026-12-12", "taiex": None}, {"day": "bad", "taiex": [1]}]
    assert macro.fetch_tw_index(Fake(), D(2026, 12, 1)) == [(D(2026, 12, 10), 23000.5, None), (D(2026, 12, 11), 23100.0, None)]


def test_job_list_prefers_official_sources_and_includes_taiwan_index():
    ids = [j[0] for j in macro.build_jobs(D(2026, 1, 1), store=object())]
    assert "idx_tw" in ids and "tw_vol" in ids and "tw_vix" not in ids
    assert "idx_tw" not in [j[0] for j in macro.build_jobs(D(2026, 1, 1))]


def test_fng_uses_utc_date_value_and_classification_and_skips_bad_rows():
    payload = {"name": "Fear and Greed Index", "data": [
        {"value": "54", "value_classification": "Neutral", "timestamp": "1765756800"},   # 2025-12-15 00:00 UTC
        {"value": "oops", "value_classification": "Fear", "timestamp": "1765670400"},
        {"value_classification": "Fear"},
    ], "metadata": {"error": None}}
    assert macro.parse_fng(payload) == [(D(2025, 12, 15), 54.0, "Neutral")]
    assert macro.parse_fng({}) == []


def test_gold_twd_per_qian_uses_latest_fx_within_ten_days():
    gold = [(D(2026, 12, 11), 4000.0, None), (D(2026, 12, 14), 4100.0, None), (D(2026, 12, 25), 4200.0, None)]
    fx = [(D(2026, 12, 10), 31.0, None), (D(2026, 12, 14), 32.0, None)]
    out = macro.derive_gold_twd(gold, fx)
    assert [d for d, _, _ in out] == [D(2026, 12, 11), D(2026, 12, 14)]       # 12/25 距離上一筆匯率太遠，不算
    assert out[0][1] == pytest.approx(4000 * 31.0 / 31.1034768 * 3.75, abs=0.1)
    assert out[1][1] == pytest.approx(4100 * 32.0 / 31.1034768 * 3.75, abs=0.1)


def test_validate_drops_out_of_range_values_old_rows_and_raises_when_nothing_is_left():
    since = D(2023, 1, 1)
    rows = [(D(2022, 12, 30), 20.0, None), (D(2024, 1, 2), 20.0, None), (D(2024, 1, 3), 900.0, None), (D(2024, 1, 4), 21.0, "x")]
    assert macro.validate("vix", rows, since) == [(D(2024, 1, 2), 20.0, None), (D(2024, 1, 4), 21.0, "x")]
    with pytest.raises(RuntimeError):
        macro.validate("vix", [(D(2024, 1, 3), 900.0, None)], since)
    with pytest.raises(RuntimeError):
        macro.validate("idx_us", [], since)


def _ok(rows, name):
    return lambda: (rows, name)


def _boom(msg):
    def f():
        raise RuntimeError(msg)
    return f


TODAY = D(2026, 12, 15)


def test_one_failing_source_does_not_stop_the_others_and_is_reported():
    st = MemoryStore()
    jobs = [
        ("vix", "FRED", _ok([(D(2026, 12, 12), 16.0, None), (D(2026, 12, 11), 15.0, None)], "FRED VIXCLS")),
        ("tw_vix", "期交所", _boom("頁面改版")),
        ("gold_usd", "Yahoo", _ok([(D(2026, 12, 12), 4000.0, None)], "Yahoo GC=F")),
        ("usdtwd", "Yahoo", _ok([(D(2026, 12, 12), 32.0, None)], "Yahoo TWD=X")),
    ]
    failed = macro.run(st, TODAY, jobs)
    assert failed == ["tw_vix"]
    series = {(r["series_id"], r["as_of"]) for r in st.tables["macro_series"].values()}
    assert ("vix", "2026-12-11") in series and ("vix", "2026-12-12") in series
    assert ("gold_twd_qian", "2026-12-12") in series
    assert not any(s == "tw_vix" for s, _ in series)
    status = {k[0]: v for k, v in st.tables["macro_status"].items()}
    assert status["vix"]["latest_as_of"] == "2026-12-12" and status["vix"]["last_error"] is None
    assert "頁面改版" in status["tw_vix"]["last_error"]


def test_failure_keeps_the_last_good_status_date_and_rerun_is_idempotent():
    st = MemoryStore()
    good = [("vix", "FRED", _ok([(D(2026, 12, 12), 16.0, None)], "FRED VIXCLS"))]
    macro.run(st, TODAY, good)
    macro.run(st, TODAY, good)
    assert len(st.tables["macro_series"]) == 1
    macro.run(st, TODAY, [("vix", "FRED", _boom("503"))])
    s = st.tables["macro_status"][("vix",)]
    assert s["latest_as_of"] == "2026-12-12" and s["last_ok_at"] and s["last_error"] == "503"


def test_gold_twd_is_reported_failed_when_an_input_is_missing():
    st = MemoryStore()
    failed = macro.run(st, TODAY, [("gold_usd", "Yahoo", _ok([(D(2026, 12, 12), 4000.0, None)], "Yahoo GC=F")),
                                   ("usdtwd", "Yahoo", _boom("429"))])
    assert set(failed) == {"usdtwd", "gold_twd_qian"}
    assert "缺少" in st.tables["macro_status"][("gold_twd_qian",)]["last_error"]


def test_status_table_missing_does_not_block_series_writes():
    class NoStatus(MemoryStore):
        def upsert(self, table, rows, on_conflict, chunk=500):
            if table == "macro_status":
                raise RuntimeError('relation "macro_status" does not exist')
            return super().upsert(table, rows, on_conflict, chunk)

    st = NoStatus()
    failed = macro.run(st, TODAY, [("vix", "FRED", _ok([(D(2026, 12, 12), 16.0, None)], "x"))])
    assert "vix" not in failed
    assert len(st.tables["macro_series"]) == 1


def test_gold_api_price_uses_the_quote_date_not_the_run_date():
    payload = {"currency": "USD", "name": "Gold", "price": 3705.4499, "symbol": "XAU",
               "updatedAt": "2026-12-12T21:59:58Z", "updatedAtReadable": "..."}
    assert macro.parse_gold_api(payload) == [(D(2026, 12, 12), 3705.4499, None)]  # 週五收盤後；週末重跑仍是同一天
    assert macro.parse_gold_api({"price": "x"}) == []
    assert macro.parse_gold_api({}) == []


def test_realised_vol_needs_a_full_window_and_annualises():
    days = [D(2026, 11, 1) + dt.timedelta(days=i) for i in range(22)]
    flat = [(d, 100.0, None) for d in days]
    assert [v for _, v, _ in macro.realised_vol(flat)] == [0.0, 0.0]
    assert macro.realised_vol(flat[:20]) == []
    zigzag = [(d, 100.0 * (1.01 if i % 2 else 1.0), None) for i, d in enumerate(days)]
    got = macro.realised_vol(zigzag)
    assert got[-1][0] == days[-1] and abs(got[-1][1] - 16.2) < 0.2   # 1% a day is about 16% a year
