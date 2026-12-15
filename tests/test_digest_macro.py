"""摘要裡的「市場溫度」一行，以及 VIX／恐慌貪婪的讀數提醒。"""
import datetime as dt
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from crawler import digest  # noqa: E402
from tests.test_core import FilterStore, _tw_rows  # noqa: E402

D = dt.date
TODAY = D(2026, 10, 19)


def _macro_rows():
    return [{"series_id": "vix", "as_of": "2026-10-16", "value": 31.2, "label": None},
            {"series_id": "tw_vix", "as_of": "2026-10-19", "value": 22.46, "label": None},
            {"series_id": "usdtwd", "as_of": "2026-10-19", "value": 32.123, "label": None},
            {"series_id": "crypto_fng", "as_of": "2026-10-18", "value": 54, "label": "Neutral"},
            {"series_id": "vix", "as_of": "2026-09-01", "value": 99.0, "label": None}]  # 過舊，不能被用到


def test_macro_lines_per_market_and_only_fresh_values():
    class S:
        def select(self, table, params=None, page=1000):
            assert table == "macro_series"
            return [r for r in _macro_rows() if r["as_of"] >= params["as_of"][4:]]
    latest = digest.macro_latest(S(), TODAY)
    assert latest["vix"][1] == 31.2
    both = digest.macro_lines(latest, "both")
    assert both["us"] == "市場溫度：VIX 31.2、加密貨幣恐慌貪婪 54（中立）"
    assert both["tw"] == "市場溫度：台灣 VIX 22.5、VIX 31.2、美元兌台幣 32.12"
    assert "tw" not in digest.macro_lines(latest, "us") and "us" not in digest.macro_lines(latest, "tw")


def test_macro_failure_is_fail_open():
    class Boom:
        def select(self, *a, **k):
            raise RuntimeError('relation "macro_series" does not exist')
    assert digest.macro_latest(Boom(), TODAY) == {}
    assert digest.macro_lines({}, "both") == {}


def test_temperature_line_never_triggers_a_send_alone():
    assert digest.compose([], [], {}, [], "2026-10-19", None, None, None, {"us": "市場溫度：VIX 20.0"}) is None


def test_temperature_line_is_added_to_each_market_section():
    msg = digest.compose([], [], {}, [], "2026-10-19", ["AAA　分數 1→9"], None,
                         {"as_of": "2026-10-19", "lines": ["2330　分數 70→82"]},
                         {"us": "市場溫度：VIX 20.0", "tw": "市場溫度：台灣 VIX 22.5"})
    assert msg.index("【美股】") < msg.index("市場溫度：VIX 20.0") < msg.index("【台股 2026-10-19】") < msg.index("市場溫度：台灣 VIX 22.5")


def test_macro_alert_text_and_check():
    a = {"id": 1, "ticker": "^VIX", "metric": "level", "op": ">", "value": 30, "fired_at": None}
    hit = digest.check_alerts([a], {"^VIX": {"level": 31.2}})
    assert hit and digest.alert_text(hit[0]) == "VIX 讀數>30（現在 31）"
    assert digest.check_alerts([a], {}) == []                       # 沒有夠新的資料就不觸發
    assert digest.check_alerts([{**a, "value": 40}], {"^VIX": {"level": 31.2}}) == []


def _store(extra=None):
    tables = {
        "scores": [{"ticker": "AAA", "as_of": "2026-10-19", "board": "main", "rank": 1, "score": 90},
                   {"ticker": "AAA", "as_of": "2026-10-16", "board": "main", "rank": 1, "score": 80}],
        "smart_money": [], "fundraises": [],
        "user_watch": [{"ticker": "AAA"}],
        "user_alerts": [{"id": 7, "ticker": "^VIX", "metric": "level", "op": ">", "value": 30},
                        {"id": 8, "ticker": "^TWVIX", "metric": "level", "op": ">", "value": 20}],
        "tw_scores": _tw_rows("2026-10-19", {"2330": 1}, {"2330": 82}) + _tw_rows("2026-10-16", {"2330": 3, "2454": 1}, {"2330": 70, "2454": 85}),
        "tw_entities": [{"ticker": "2330", "name": "台積電"}],
        "macro_series": _macro_rows(),
    }
    tables.update(extra or {})
    return FilterStore(tables)


def _run(monkeypatch, st, market):
    sent = []
    monkeypatch.setenv("LINE_CHANNEL_TOKEN", "t"); monkeypatch.setenv("LINE_USER_ID", "U")
    monkeypatch.delenv("TELEGRAM_BOT_TOKEN", raising=False); monkeypatch.delenv("TELEGRAM_CHAT_ID", raising=False)
    monkeypatch.setattr(digest, "line_budget_ok", lambda token: (True, "ok"))
    monkeypatch.setattr(digest, "send_line", lambda text, token, user, *a, **k: sent.append(text))
    out = digest.run_digest(st, TODAY, market)
    return out, sent


def test_run_digest_fires_macro_alerts_by_market_and_adds_the_line(monkeypatch):
    st = _store()
    out, sent = _run(monkeypatch, st, "both")
    assert out["sent"] and len(sent) == 1
    msg = sent[0]
    assert "VIX 讀數>30（現在 31）" in msg and "台灣 VIX 讀數>20（現在 22）" in msg
    assert "市場溫度：VIX 31.2" in msg and "市場溫度：台灣 VIX 22.5" in msg
    assert sorted(u[1]["id"] for u in st.updates) == [7, 8]          # 兩個提醒都解除


def test_us_digest_does_not_fire_the_taiwan_vix_alert(monkeypatch):
    st = _store()
    out, sent = _run(monkeypatch, st, "us")
    assert out["sent"]
    assert "VIX 讀數>30" in sent[0] and "台灣 VIX 讀數" not in sent[0]
    assert [u[1]["id"] for u in st.updates] == [7]


def test_missing_macro_table_still_sends_the_normal_digest(monkeypatch):
    class NoMacro(FilterStore):
        def select(self, table, params=None, page=1000):
            if table == "macro_series":
                raise RuntimeError("relation does not exist")
            return super().select(table, params, page)
    st = NoMacro(_store().tables)
    out, sent = _run(monkeypatch, st, "us")
    assert out["sent"] and "市場溫度" not in sent[0] and "AAA" in sent[0]
