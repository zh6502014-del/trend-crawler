import datetime as dt
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from crawler import macro, tw_market as m  # noqa: E402
from crawler.store import MemoryStore  # noqa: E402

D = dt.date
LISTED = [{"Date": "1151222", "TradeValue": "731393447275"}, {"Date": "1151223", "TradeValue": "732987265306"}]
BOTH = [{"Date": "1151222", "TradeValue": "927221447275"}, {"Date": "1151223", "TradeValue": "886310265306"}]
MARGIN = [{"股票代號": "2330", "融資前日餘額": "30000", "融資今日餘額": "31915"}, {"股票代號": "2317", "融資前日餘額": "50000", "融資今日餘額": "48085"}, {"股票代號": "9999", "融資前日餘額": "", "融資今日餘額": ""}]
OTC = """資料日期,單位名稱,買進金額,賣出金額,買賣超
1151223,外資及陸資合計,"30,000,000,000","34,000,000,000","-4,000,000,000"
1151223,　外資及陸資(不含自營商),"30,000,000,000","34,000,000,000","-4,000,000,000"
1151223,　外資自營商,0,0,0
1151223,投信,"3,000,000,000","3,500,000,000","-500,000,000"
1151223,自營商合計,"2,000,000,000","3,000,000,000","-1,000,000,000"
1151223,　自營商(自行買賣),"1,000,000,000","2,000,000,000","-1,000,000,000"
1151223,　自營商(避險),"1,000,000,000","1,000,000,000",0
1151223,三大法人合計,"35,000,000,000","40,500,000,000","-5,500,000,000"
"""
DAY = """資料日期,當日沖銷交易總成交股數,當日沖銷交易總成交股數占市場比重,當日沖銷交易總買進成交金額,當日沖銷交易總買進成交金額占市場比重,當日沖銷交易總賣出成交金額,當日沖銷交易總賣出成交金額占市場比重
115/12/22,1,30.1,1,45.10%,1,45.30%
115/12/23,1,30.1,1,47.00,1,47.20
"""


def _inst(item, long_, short, code="微型臺指期貨", date="20261223"):
    return {"Date": date, "ContractCode": code, "Item": item, "OpenInterest(Long)": str(long_), "OpenInterest(Short)": str(short), "OpenInterest(Net)": str(long_ - short)}


def _fut(oi, session="一般", date="20261223"):
    return {"Date": date, "Contract": "TMF", "TradingSession": session, "OpenInterest": oi}


class Get:
    """假的 HTTP：依網址結尾回傳內容，並記下打了哪些網址。"""
    def __init__(self, **over):
        self.calls, self.over = [], over

    def __call__(self, url, params=None):
        self.calls.append(url)
        body = {"FMTQIK": LISTED, "MI_INDEX4": BOTH, "MI_MARGN": MARGIN, m.OTC_INST: OTC, m.OTC_DAYTRADE: DAY, **self.over}
        val = next(v for k, v in body.items() if url.endswith(k))
        if isinstance(val, Exception):
            raise val
        return type("R", (), {"json": lambda s: val, "content": val.encode("cp950") if isinstance(val, str) else b""})()


def _mk(get, st=None):
    return m.TwMarket(st or MemoryStore(), D(2026, 12, 23), D(2024, 1, 1), get)


def test_dates_in_all_three_formats():
    assert m._date("115/12/24") == m._date("1151224") == m._date("20261224") == m._date("2026-12-24") == D(2026, 12, 24)


def test_otc_turnover_is_both_markets_minus_listed():
    mk = _mk(Get())
    assert mk.turnover()[D(2026, 12, 23)] == 7329.87
    assert round(mk.otc_turnover()[D(2026, 12, 23)]) == 1533


def test_otc_shares_do_not_double_count_subtotals_and_add_to_100():
    s = {k: v[D(2026, 12, 23)] for k, v in _mk(Get()).otc_shares().items()}
    assert s["foreign"] == 20.87 and s["trust"] == 2.12 and s["dealer"] == 1.63
    assert abs(sum(s.values()) - 100) < 0.05
    with pytest.raises(ValueError, match="格式"):
        m.parse_otc_amounts("<html>maintenance</html>")


def test_otc_amounts_are_kept_until_the_market_total_arrives_a_day_later():
    st, late = MemoryStore(), Get(FMTQIK=LISTED[:1], MI_INDEX4=BOTH[:1])
    today = {j[0]: j[2] for j in _mk(late, st).jobs()}
    with pytest.raises(macro.SourceDisabled):                       # 等資料，不算失敗
        today["otc_sh_other"]()
    for k in m.SHARES[:3]:
        macro._save(st, f"otc_amt_{k}", today[f"otc_amt_{k}"]()[0])
    nxt = Get(**{m.OTC_INST: OTC.replace("1151223", "1151224")})     # 隔天：檔案換成新的一天，總額補到 12/23
    assert _mk(nxt, st).otc_shares()["foreign"] == {D(2026, 12, 23): 20.87}


def test_otc_daytrade_averages_both_sides():
    assert m.parse_otc_daytrade(DAY) == {D(2026, 12, 22): 45.2, D(2026, 12, 23): 47.1}


def test_margin_is_not_recorded_as_a_new_day_until_the_numbers_change():
    st = MemoryStore()
    first = _mk(Get(), st).margin()
    assert first == {D(2026, 12, 22): 8.0, D(2026, 12, 23): 8.0} or first[D(2026, 12, 23)] == 8.0
    macro._save(st, "tw_margin", [(D(2026, 12, 22), 8.0, None)])
    assert _mk(Get(), st).margin() == {D(2026, 12, 22): 8.0}


def test_monthly_csv_merges_foreign_individuals():
    head = "僑外法人_百分比,僑外法人_金額_十億元,公告日期,外國自然人_百分比,外國自然人_金額_十億元,年月,本國法人_百分比,本國法人_金額_十億元,本國自然人_百分比,本國自然人_金額_十億元"
    assert m.parse_monthly("\ufeff" + head + "\n36.8,19376.34,20260622,0.1,27.32,202605,9.8,5178.31,53.3,28088.46\n") == {"2026-05": (53.3, 36.9)}


def test_futures_positions():
    inst = [_inst("自營商", 1000, 33000), _inst("投信", 0, 0), _inst("外資及陸資", 7000, 1000), _inst("外資及陸資", 10000, 90000, "臺股期貨")]
    assert m.parse_tmf([_fut("60000"), _fut("20000"), _fut("-", "盤後")], inst) == (D(2026, 12, 23), 32.5)
    assert m.parse_tx_foreign(inst) == (D(2026, 12, 23), -80000)
    with pytest.raises(ValueError):
        m.parse_tmf([_fut("60000", date="20261224")], inst)


def test_breadth_counts_common_stocks_with_enough_history():
    days = [D(2026, 1, 1) + dt.timedelta(days=i) for i in range(61)]
    bars = {d: {**{str(1000 + k): [100 + (i if k < 150 else -i)] for k in range(600)}, "_TAIEX": [1], "00878": [1]} for i, d in enumerate(days)}
    bars[days[-1]]["9999"] = [5]                     # 剛上市：不算
    got = m.breadth(bars)
    assert list(got) == days[49:] and set(got.values()) == {25.0}
    assert m.breadth(dict(list(bars.items())[:30])) == {}


def test_shared_downloads_happen_once_even_when_they_fail():
    get = Get(**{m.OTC_INST: RuntimeError("HTTP 503")})
    jobs = {j[0]: j[2] for j in _mk(get).jobs()}
    for k in m.SHARES:
        with pytest.raises(RuntimeError):
            jobs[f"otc_sh_{k}"]()
    assert get.calls.count(m.OTC_INST) == 1


def test_only_openly_licensed_endpoints_are_used():
    src = open(m.__file__, encoding="utf-8").read()
    assert "www.twse.com.tw" not in src and "/rwd/" not in src
    assert all(j[0] in macro.LIMITS for j in _mk(Get()).jobs())


def test_waiting_is_a_skip_when_the_crawler_runs_as_a_script():
    """python -m crawler.macro 時 macro 是 __main__：例外類別必須是同一個，否則「等待」會被當成失敗。"""
    import runpy
    ns = runpy.run_module("crawler.macro", run_name="not_main")
    st = MemoryStore()
    mk = _mk(Get(FMTQIK=LISTED[:1], MI_INDEX4=BOTH[:1]), st)
    jobs = [j for j in mk.jobs() if j[0].startswith("otc_")]
    failed = ns["run"](st, D(2026, 12, 23), jobs)
    assert not [f for f in failed if f.startswith("otc_")]
    assert st.tables["macro_status"][("otc_sh_other",)]["last_error"].startswith("未啟用")


def test_index_accumulates_from_open_data_and_volatility_waits_for_enough_days():
    import pytest
    st = MemoryStore()
    st.upsert("macro_series", [{"series_id": "idx_tw", "as_of": "2026-11-30", "value": 100.0, "label": None}], "series_id,as_of")
    month = [{"Date": f"11512{d:02d}", "TradeValue": "1", "TAIEX": str(100 + d % 2)} for d in range(1, 21)]
    mk = _mk(Get(FMTQIK=month), st)
    idx = mk.taiex()
    assert len(idx) == 21 and idx[D(2026, 12, 2)] == 100.0 and idx[D(2026, 11, 30)] == 100.0
    assert len(mk.volatility()) == 1
    with pytest.raises(m.SourceDisabled, match="累積中"):
        _mk(Get(FMTQIK=month[:5])).volatility()
    with pytest.raises(m.SourceDisabled, match="累積中"):
        _mk(Get()).breadth()
