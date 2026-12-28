"""Messages that explain why there is no digest: no new US close, and the Taiwan board being rebuilt."""
import datetime as dt
import json

from crawler import digest
from crawler.tw import BENCH
from tests.test_core import FilterStore

MON, SAT = dt.date(2026, 12, 28), dt.date(2027, 1, 2)
US_KEY = "line:U:us:2026-12-24"


class LedgerStore(FilterStore):
    """FilterStore plus the delivery ledger, so keys and repeats behave as in production."""
    def prepare_delivery(self, key, recipient, body, alert_ids):
        rows = self.tables.setdefault("line_deliveries", [])
        found = next((r for r in rows if r["delivery_key"] == key), None)
        if not found:
            found = {"delivery_key": key, "body": body, "alert_ids": alert_ids, "retry_key": "k", "sent_at": None,
                     "created_at": dt.datetime.now(dt.timezone.utc).isoformat()}
            rows.append(found)
        return dict(found)

    def update(self, table, match, values):
        super().update(table, match, values)
        for r in self.tables.get(table, []):
            if all(r.get(k) == v for k, v in match.items()):
                r.update(values)


def us_store(hours_ago=None, **extra):
    sent = [] if hours_ago is None else [{"delivery_key": US_KEY, "body": "old", "alert_ids": [], "retry_key": "k", "created_at": "2026-12-25T21:57:14+00:00",
             "sent_at": (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=hours_ago)).isoformat()}]
    return LedgerStore({"scores": [{"ticker": "AAA", "as_of": "2026-12-24", "board": "main", "rank": 1, "score": 90},
                                   {"ticker": "AAA", "as_of": "2026-12-23", "board": "main", "rank": 1, "score": 70}],
                        "line_deliveries": sent, **extra})


def tw_store(days, months=("2026-11-01",), **extra):
    price = [{"day": (dt.date(2026, 12, 31) - dt.timedelta(days=i)).isoformat(), "bars": {BENCH: [1]}} for i in range(days)]
    return LedgerStore({"tw_price_days": price + [{"day": "2027-01-01", "bars": {"6488": [1]}}],   # half a session does not count
                        "tw_revenue_months": [{"ym": m, "exchange": e} for m in months for e in ("TWSE", "TPEx")], **extra})


def run(monkeypatch, st, market, today, budget=(True, "ok")):
    sent = []
    monkeypatch.setenv("LINE_CHANNEL_TOKEN", "t")
    monkeypatch.setenv("LINE_USER_ID", "U")
    monkeypatch.delenv("TELEGRAM_BOT_TOKEN", raising=False)
    monkeypatch.delenv("TELEGRAM_CHAT_ID", raising=False)
    monkeypatch.setattr(digest, "line_budget_ok", lambda token: budget)
    monkeypatch.setattr(digest, "send_line", lambda text, *a, **k: sent.append(text))
    return digest.run_digest(st, today, market), sent


def test_us_holiday_sends_one_notice_and_no_more_that_day(monkeypatch):
    st = us_store(hours_ago=72)
    out, sent = run(monkeypatch, st, "us", MON)
    assert out["sent"] and "美股沒有新資料" in sent[0] and "12/24" in sent[0]
    assert run(monkeypatch, st, "us", MON)[1] == []


def test_new_us_close_and_quick_rerun_get_no_notice(monkeypatch):
    out, sent = run(monkeypatch, us_store(), "us", MON)
    assert out["sent"] and sent[0].startswith("趨勢爬蟲 2026-12-24")
    assert run(monkeypatch, us_store(hours_ago=1), "us", dt.date(2026, 12, 25))[1] == []


def test_notice_does_not_use_up_alerts(monkeypatch):
    st = us_store(hours_ago=72, user_alerts=[{"id": 5, "ticker": "AAA", "metric": "score", "op": ">", "value": 80}])
    assert run(monkeypatch, st, "us", MON)[0]["sent"]
    assert not [u for u in st.updates if u[0] == "user_alerts"]


def test_notice_respects_quota_and_the_market_switch(monkeypatch):
    out, sent = run(monkeypatch, us_store(hours_ago=72), "us", MON, (False, "used 100 of ceiling 100"))
    assert not out["sent"] and sent == [] and out["skipped"] == {"line": "quota_limit"}
    off = us_store(hours_ago=72, line_preferences=[{"digest_us": False}])
    assert run(monkeypatch, off, "us", MON)[1] == []


def test_taiwan_progress_once_a_week_on_saturday(monkeypatch):
    st = tw_store(6, ("2026-11-01", "2026-12-01", "2026-09-01"))
    out, sent = run(monkeypatch, st, "tw", SAT)
    assert out["sent"] and "已存 6／60 個交易日" in sent[0] and "已存連續 2／6 個月" in sent[0]   # the gap in October breaks the run
    assert run(monkeypatch, st, "tw", SAT)[1] == []
    for d in range(1, 7):
        assert run(monkeypatch, st, "tw", SAT + dt.timedelta(days=d))[1] == []
    assert len(run(monkeypatch, st, "tw", SAT + dt.timedelta(days=7))[1]) == 1


def test_taiwan_progress_counts_across_new_year_and_says_when_full(monkeypatch):
    st = tw_store(60, ("2026-11-01", "2026-12-01", "2027-01-01"))
    sent = run(monkeypatch, st, "tw", SAT)[1]
    assert "已存滿，可以計分" in sent[0] and "已存連續 3／6 個月" in sent[0]


def test_no_progress_message_once_the_board_is_back(monkeypatch):
    st = tw_store(60, tw_scores=[{"ticker": "2330", "as_of": "2027-01-01", "board": "tw_main", "rank": 1, "score": 80, "flags": []}])
    out, sent = run(monkeypatch, st, "tw", SAT)
    assert sent == [] and out["reason"] == "nothing new"


def test_notice_card_shows_every_line_under_its_own_title():
    msg = digest.tw_progress_notice(tw_store(6), SAT)[1]
    card = json.dumps(digest.digest_flex(msg, "tw"), ensure_ascii=False)
    assert "台股榜單累積進度" in card and "每日摘要" not in card and "其他" not in card
    for part in ("已存 6／60 個交易日", "已存連續 1／6 個月", "恢復台股每日推播"):
        assert part in card


def test_workflow_lets_the_progress_message_through():
    from pathlib import Path
    root = Path(__file__).resolve().parent.parent
    assert "steps.crawl.outputs.building == 'true'" in (root / ".github/workflows/tw-crawl.yml").read_text(encoding="utf-8")
    assert "building=" in (root / "crawler/tw.py").read_text(encoding="utf-8")
