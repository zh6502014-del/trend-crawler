import datetime as dt
import numpy as np
import pandas as pd
import pytest


def test_revenue_and_shares_parsing():
    from crawler import tw
    rows = [{"出表日期": "1151015", "資料年月": "11509", "公司代號": "1101", "公司名稱": "台泥", "產業別": "水泥工業",
             "營業收入-當月營收": "14321556", "營業收入-去年同月增減(%)": "7.62", "累計營業收入-前期比較增減(%)": "3.29"},
            {"公司代號": "00400A", "公司名稱": "x"}]
    df = tw.parse_revenue(rows)
    assert list(df.index) == ["1101"] and abs(df.loc["1101", "rev_yoy"] - 0.0762) < 1e-9
    assert pd.isna(df.loc['1101', 'rev_prior'])  # Never reconstruct last-year revenue from rounded growth.
    sh = tw.parse_shares([{"公司代號": "1101", "已發行普通股數或TDR原股發行股數": "7,000,000,000"},
                          {"SecuritiesCompanyCode": "1240", "Paidin.Capital.NTDollars": "464439920"}])
    assert sh["1101"] == 7e9 and sh["1240"] == 46443992


def test_load_json_list_salvages_truncated_payload():
    from crawler import tw
    txt = '[{"a":1},{"a":2},{"a":"cut'
    assert tw.load_json_list(txt) == [{"a": 1}, {"a": 2}]
    assert tw.load_json_list('[{"a":1}]') == [{"a": 1}]


def _history(n_days=150, n_codes=60):
    rng = np.random.default_rng(1)
    base = dt.date(2026, 3, 2)
    days = []
    d = base
    while len(days) < n_days:
        if d.weekday() < 5:
            days.append(d)
        d += dt.timedelta(days=1)
    hist = {}
    drift = {f"{1000 + i * 7}": 0.0004 * (i - n_codes / 2) / 10 for i in range(n_codes)}
    price = {c: 50.0 for c in drift}
    idx = 20000.0
    for dd in days:
        idx *= 1.0002
        bars = {tw_b: [idx, 0, 0, None] for tw_b in ("_TAIEX",)}
        for c in drift:
            price[c] *= 1 + drift[c] + rng.normal(0, 0.01)
            bars[c] = [round(price[c], 2), 2_000_000, round(price[c] * 2_000_000), 500_000_000]
        hist[dd] = bars
    return hist


def test_price_frame_and_scoring_end_to_end():
    from crawler import tw
    hist = _history()
    px = tw.price_frame(hist)
    assert len(px) == 60 and px["rs_6m"].notna().all() and px.attrs["as_of"] == max(hist)
    rng = np.random.default_rng(2)
    rev = pd.DataFrame({"name": [f"公司{c}" for c in px.index], "exchange": "TWSE", "sector": "電子零組件業", "ym": "11509",
                        "rev_month": 1e6, "rev_yoy": rng.normal(0.1, 0.3, len(px)), "rev_cum_yoy": rng.normal(0.1, 0.2, len(px))}, index=px.index)
    shares = {c: 5e8 for c in px.index}
    df = tw.build_universe(px, rev, shares)
    assert (df["mkt_cap"] > 0).all()
    out = tw.compute_tw_scores(df, max_main=10)
    assert set(out["board"]) <= {"tw_main", "tw_watch"}
    assert (out["board"] == "tw_main").sum() <= 10
    assert out["score"].between(0, 100).all()
    top = out[out.board == "tw_main"].sort_values("rank")
    assert list(top["rank"]) == list(range(1, len(top) + 1))
    assert not any("data_thin" in f for f in out["flags"])
    # thresholds are restored after scoring
    from crawler import config as cfg
    assert cfg.MIN_PRICE == 1.0 and cfg.MIN_DOLLAR_VOL == 300_000


@pytest.mark.parametrize("mixed_history", [False, True])
def test_run_tw_writes_tables(monkeypatch, mixed_history):
    from crawler import tw
    from crawler.store import MemoryStore
    hist = _history()
    monkeypatch.setattr(tw, "load_prices", lambda store, today=None, **k: hist)
    rng = np.random.default_rng(3)
    codes = [c for c in hist[max(hist)] if c != "_TAIEX"]
    rev = pd.DataFrame({"name": codes, "exchange": "TPEx", "sector": "x", "ym": "11509", "rev_month": 1e6,
                        "rev_yoy": rng.normal(0.1, 0.3, len(codes)), "rev_cum_yoy": 0.05}, index=codes)
    monkeypatch.setattr(tw, "load_fundamentals", lambda session=None: (rev, {}, {}))
    from crawler import tw_inst
    monkeypatch.setattr(tw_inst, "enrich", lambda store, scored, hist, session=None: scored)  # no network in tests
    from crawler import tw_revenue
    revenue_history = {}
    if mixed_history:
        # Missing/zero-base histories make pandas promote the valid integer
        # streaks to floats; PostgREST rejects e.g. 4.0 for an integer column.
        for i in range(6):
            bars = {code: [120 if i < 4 else 80, 100] for code in codes[:-1]}
            bars[codes[1]] = [120, 0]
            month = tw_revenue.shift(dt.date(2026, 9, 1), -i).isoformat()
            revenue_history[("TPEx", month)] = {"bars": bars, "fetched_at": "2026-10-18"}
    monkeypatch.setattr(tw_revenue, "load_history", lambda *args: (revenue_history, {"failed": [], "status": "ok"}))
    st = MemoryStore()
    stats = tw.run_tw(st, today=dt.date(2026, 10, 18))
    assert stats["scorable"] == 60
    assert len(st.select("tw_scores")) == 60 and len(st.select("tw_signals")) == 60 and len(st.select("tw_entities")) == 60
    signals = {r["ticker"]: r for r in st.select("tw_signals")}
    for row in signals.values():
        for field in ("rev_streak", "revenue_months", "revenue_streak_months"):
            assert row[field] is None or type(row[field]) is int
    if mixed_history:
        assert signals[codes[0]]["revenue_streak_months"] == 4
        assert signals[codes[0]]["revenue_months"] == 6
        assert signals[codes[1]]["revenue_streak_months"] is None
        assert signals[codes[-1]]["revenue_months"] == 0


def test_report_uses_taiex_benchmark():
    from crawler.report import compute_report
    d0, d1 = dt.date(2026, 10, 1), dt.date(2026, 10, 2)
    closes = {d0: {"_TAIEX": 100.0, **{f"{i}": 10.0 for i in range(30)}},
              d1: {"_TAIEX": 110.0, **{f"{i}": 12.0 for i in range(30)}}}
    cohorts = {d0: [str(i) for i in range(10)]}
    out = compute_report(cohorts, closes, horizons=(1,), boards={d0: [str(i) for i in range(30)]}, bench="_TAIEX")
    assert len(out) == 1 and out[0]["spy_ret"] == 0.1 and out[0]["avg_ret"] == 0.2 and out[0]["excess"] == 0.1
    assert compute_report(cohorts, closes, horizons=(1,)) == []  # default benchmark SPY is absent


def test_institutional_parsers_and_flags():
    from crawler import tw_inst
    text = ("上櫃股票三大法人買賣明細\n資料日期,代號,名稱,外資及陸資買賣超股數,投信買賣超股數,三大法人買賣超股數合計\n"
            '1151223,6654,天正,"5,000",-100,"4,900"\n1151223,00679B,ETF,1,1,1\n')
    assert tw_inst.parse_tpex_insti(text) == (dt.date(2026, 12, 23), {"6654": [5000.0, -100.0, 4900.0]})
    # pledge ratio is summed over the directors of one company
    rows = [{"公司代號": "1101", "目前持股": "1000", "設質股數": "100"}, {"公司代號": "1101", "目前持股": "1000", "設質股數": "500"},
            {"公司代號": "ABCD", "目前持股": "1", "設質股數": "1"}]
    assert tw_inst.parse_pledge(rows) == {"1101": 0.3}
    assert tw_inst.parse_transfers([{"公司代號": "6534", "預定轉讓總股數-自有持股": "2000000"}, {"公司代號": "", "預定轉讓總股數-自有持股": ""}]) == {"6534": 2000000.0}
    # flows as a share of volume, and the flags (OTC only: those quotes carry shares issued)
    days = [dt.date(2026, 10, 1) + dt.timedelta(days=i) for i in range(6)]
    inst = {d: {"2330": [100, 0, 100]} for d in days}
    price = {d: {"2330": [1000.0, 1000, 1e6, 5e8], "1101": [40.0, 1000, 4e4, None]} for d in days}
    for d in days:
        inst[d]["1101"] = [100, 0, 100]    # a listed stock left in an old stored day
    fr = tw_inst.inst_frame(inst, price)
    assert abs(fr.loc["2330", "inst_20d"] - 0.1) < 1e-9 and list(fr.index) == ["2330"]
    df = pd.DataFrame({"flags": [[]], "inst_20d": [0.1], "inst_5d": [0.1], "pledge_ratio": [0.5], "xfer_shares": [5e6], "shares_out": [1e9]}, index=["2330"])
    assert set(tw_inst.add_flags(df).loc["2330", "flags"]) == {"inst_buy", "high_pledge", "insider_selling"}


def test_trust_streak_and_flag():
    from crawler import tw_inst
    days = [dt.date(2026, 10, 1) + dt.timedelta(days=i) for i in range(6)]
    nets = [50, -10, 30, 20, 10, 5]                       # buying again for the last four days
    inst = {d: {"2330": [0, n, n], "2317": [0, 10, 10]} for d, n in zip(days, nets)}
    inst[days[-1]].pop("2317")                            # no row on the latest day = no buying
    assert tw_inst.trust_streak(inst, days, "2330") == 4
    assert tw_inst.trust_streak(inst, days, "2317") == 0
    assert tw_inst.trust_streak(inst, days, "9999") == 0
    price = {d: {"2330": [1000.0, 1000, 1e6, 5e8]} for d in days}
    fr = tw_inst.inst_frame(inst, price)
    assert fr.loc["2330", "trust_streak"] == 4
    df = pd.DataFrame({"flags": [[], []], "trust_streak": [3, 2]}, index=["a", "b"])
    out = tw_inst.add_flags(df)
    assert out.loc["a", "flags"] == ["trust_buy"] and out.loc["b", "flags"] == []


TWSE_Q = [{"Date": "1151223", "Code": "2330", "Name": "台積電", "TradeVolume": "1000", "TradeValue": "1200000", "ClosingPrice": "1200.00"},
          {"Date": "1151223", "Code": "0050", "Name": "ETF", "TradeVolume": "1", "TradeValue": "1", "ClosingPrice": "50.00"},
          {"Date": "1151223", "Code": "1101", "Name": "台泥", "TradeVolume": "5", "TradeValue": "5", "ClosingPrice": ""}]
TWSE_I = [{"Date": "1151222", "TAIEX": "46000.00"}, {"Date": "1151223", "TAIEX": "46,969.87"}]


def test_parse_twse_open_data():
    from crawler import tw
    day, out = tw.parse_twse_day(TWSE_Q, TWSE_I)
    assert day == dt.date(2026, 12, 23) and set(out) == {"2330", tw.BENCH}
    assert out["2330"] == [1200.0, 1000, 1200000, None] and out[tw.BENCH][0] == 46969.87
    with pytest.raises(RuntimeError):
        tw.parse_twse_day(TWSE_Q, TWSE_I[:1])          # the index is not out for that date yet
    with pytest.raises(RuntimeError):
        tw.parse_twse_day([], TWSE_I)


def test_parse_tpex_open_data():
    from crawler import tw
    text = '資料日期,代號,名稱,收盤,漲跌,成交股數,成交金額,成交筆數,發行股數\n1151223,1240,茂生農經,92.50,+1,"100,000","9,250,000",9,"46,443,992"\n1151223,00679B,ETF,25,0,1,1,1,1\n1151223,1258,無成交,---,---,0,0,0,1\n'
    assert tw.parse_tpex_day(text) == (dt.date(2026, 12, 23), {"1240": [92.5, 100000, 9250000, 46443992]})
    with pytest.raises(RuntimeError):
        tw.parse_tpex_day(text + "1151224,1240,茂生農經,1,1,1,1,1,1\n")


def test_the_two_halves_of_a_session_are_joined_by_date(monkeypatch):
    """TPEx is out the same afternoon, TWSE the next morning: a session counts only when both are in."""
    from crawler import tw
    from crawler.store import MemoryStore
    d1, d2 = dt.date(2026, 12, 23), dt.date(2026, 12, 24)
    listed, otc = {"2330": [1200.0, 1, 1, None], tw.BENCH: [46000.0, 0, 0, None]}, {"6488": [500.0, 1, 1, 9]}
    st = MemoryStore()

    def run(tpex, twse, today):
        monkeypatch.setattr(tw, "fetch_tpex", tpex)
        monkeypatch.setattr(tw, "fetch_twse", twse)
        return tw.load_prices(st, today=today)

    def down(session=None):
        raise RuntimeError("down")
    assert run(lambda s=None: (d1, otc), down, d1) == {}                      # afternoon: OTC half stored, not scored
    got = run(lambda s=None: (d2, otc), lambda s=None: (d1, listed), d2)      # next run: TWSE catches up with d1
    assert set(got) == {d1} and set(got[d1]) == {"2330", "6488", tw.BENCH}
    assert set(run(down, lambda s=None: (d2, listed), d2)) == {d1, d2}
    assert set(run(down, down, d2)) == {d1, d2}
    d3 = dt.date(2026, 12, 25)
    assert set(run(down, lambda s=None: (d3, listed), d3)) == {d1, d2}        # never half a market


def test_flows_are_stored_under_their_own_date(monkeypatch):
    from crawler import tw, tw_inst
    from crawler.store import MemoryStore
    d1, d2 = dt.date(2026, 12, 23), dt.date(2026, 12, 24)
    monkeypatch.setattr(tw, "_get", lambda *a, **k: "")
    monkeypatch.setattr(tw_inst, "parse_tpex_insti", lambda t: (d2, {"6488": [1, 1, 1]}))
    st = MemoryStore()
    assert tw_inst.load_inst(st, [d1]) == {}                   # flows run a session ahead of the board
    monkeypatch.setattr(tw_inst, "parse_tpex_insti", lambda t: 1 / 0)
    assert set(tw_inst.load_inst(st, [d1, d2])) == {d2}


def test_no_source_that_forbids_automated_access_is_used():
    """The owner's rule (2026-12-24): nothing whose terms forbid scripts. TPEx only through its data.gov.tw files."""
    import pathlib
    import re
    root = pathlib.Path(__file__).resolve().parent.parent
    code = "\n".join(p.read_text(encoding="utf-8") for d in ("crawler", "scripts", "supabase/functions") for p in (root / d).rglob("*")
                     if p.suffix in (".py", ".ts", ".mjs", ".js"))
    for bad in ("www.twse.com.tw", "mopsov.twse.com.tw", "mops.twse.com.tw", "www.taifex.com.tw", "import yfinance", "query1.finance.yahoo"):
        assert bad not in code, bad
    allowed = ("/openapi/v1/", "/web/stock/aftertrading/DAILY_CLOSE_quotes/", "/web/stock/3insti/", "/web/stock/trading/intraday_stat/")
    for path in re.findall(r"www\.tpex\.org\.tw(/[^\"\s]*)", code):
        assert path.startswith(allowed) and ("o=data" in path or "/openapi/" in path), path


def test_too_few_prices_still_keeps_revenue_and_is_not_a_failure(monkeypatch):
    """After the 2026-12-24 deletion the board waits for 60 sessions; the revenue feed must be saved meanwhile."""
    from crawler import tw
    from crawler.store import MemoryStore
    hist = dict(list(_history().items())[-5:])
    monkeypatch.setattr(tw, "load_prices", lambda store, today=None, **k: hist)
    rev = pd.DataFrame({"name": ["a"], "exchange": ["TWSE"], "sector": ["x"], "ym": ["11509"], "rev_month": [2.0], "rev_prior": [1.0]}, index=["1000"])
    monkeypatch.setattr(tw, "load_fundamentals", lambda: (rev, {}, None))
    st = MemoryStore()
    out = tw.run_tw(st, dt.date(2026, 10, 18))
    assert out["status"] == "building" and out["days"] == 5 and out["fresh"] is False
    assert len(st.select("tw_revenue_months")) == 1 and "tw_scores" not in st.tables
