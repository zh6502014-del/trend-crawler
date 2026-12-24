"""LINE digest as one Flex card: same content, one row per stock, buttons that are free replies, plain-text fallback."""
import json
import os
import re
import sys

import requests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from crawler import digest, line_cards  # noqa: E402

TEXT = "\n".join([
    "趨勢爬蟲 2026-11-06",
    "你設的提醒：NRXS 分數>70（現在 72）",
    "自選異動：",
    "NRXS　分數 66→74；新亮燈：內部人群買",
    "ACOG　進入主榜",
    "新進前 20 名：AAA（第3名）、2345智邦（第9名）",
    "新的 Reg CF 募資：Acme Inc、NOVA",
    "市場溫度：台灣 VIX 21.3、VIX 17.0",
    "https://example.github.io/trend-crawler/",
])


def walk(node):
    if isinstance(node, dict):
        yield node
        for v in node.values():
            yield from walk(v)
    elif isinstance(node, list):
        for v in node:
            yield from walk(v)


def texts(card):
    return [n["text"] for n in walk(card["contents"]["body"]) if n.get("type") == "text"]


def taps(card):
    return [n["action"]["text"] for n in walk(card["contents"]["body"]) if "action" in n]


def test_card_leads_with_a_summary_and_keeps_every_item():
    card = digest.digest_flex(TEXT, "us")
    t = texts(card)
    assert t[:3] == ["美股每日摘要", "2026-11-06", "1 則提醒成立、自選 2 檔有變化、2 檔新進前 20 名"]
    for x in ("NRXS 分數>70", "現在 72", "分數 66→74；新亮燈：內部人群買", "進入主榜", "AAA", "第3名", "2345  智邦", "第9名", "Acme Inc", "台灣 VIX", "21.3"):
        assert x in t, x
    assert not any("http" in x for x in t) and all(t)
    assert card["altText"].startswith("趨勢爬蟲 2026-11-06") and len(card["altText"]) <= 400


def test_only_stocks_can_be_tapped():
    assert taps(digest.digest_flex(TEXT, "us")) == ["NRXS", "ACOG", "AAA", "2345"]


def test_split_item_reads_every_form_the_digest_writes():
    assert line_cards.split_item("2330台積電（第3名）") == ("2330  台積電", "第3名", "2330")
    assert line_cards.split_item("BRK.B +10") == ("BRK.B", "+10", "BRK.B")
    assert line_cards.split_item("3017奇鋐　11月年增 +45%，連6月成長") == ("3017  奇鋐", "11月年增 +45%，連6月成長", "3017")
    assert line_cards.split_item("2330台積電") == ("2330  台積電", "", "2330")
    assert line_cards.split_item("美元兌台幣 32.10", stocks=False) == ("美元兌台幣", "32.10", None)


def test_single_market_drops_the_repeated_heading_and_pairs_bare_names():
    text = "趨勢爬蟲 2026-12-23\n【台股 2026-12-23】\n前 20 名多訊號共振：2031新光鋼、5321美而快、7730暉盛-創"
    card = digest.digest_flex(text, "tw")
    t = texts(card)
    assert "台股 2026-12-23" not in t and t[2] == "3 檔多訊號共振"
    assert taps(card) == ["2031", "5321", "7730"] and "7730  暉盛-創" in t


def test_colours_come_from_the_shared_theme():
    used = set(re.findall(r"#[0-9a-fA-F]{6}", json.dumps(digest.digest_flex(TEXT, "us"))))
    assert used <= set(line_cards.THEME.values())


def test_buttons_are_bot_commands_for_the_market():
    def cmds(m):
        return [b["action"]["text"] for b in digest.digest_flex(TEXT, m)["contents"]["footer"]["contents"]]
    assert cmds("us") == ["美股 今日", "自選", "儀表板"]
    assert cmds("tw") == ["台股今日", "自選", "儀表板"]
    assert cmds(None) == ["美股 今日", "台股今日", "自選", "儀表板"]
    for m in ("us", "tw", None):
        for b in digest.digest_flex(TEXT, m)["contents"]["footer"]["contents"]:
            assert b["action"]["type"] == "message" and len(b["action"]["label"]) <= 20


def test_both_markets_get_headings():
    text = "趨勢爬蟲 2026-11-06\n【美股】\n分數大幅上升：AAA +10\n【台股 2026-11-06】\n前 20 名法人買超：2330台積電"
    t = texts(digest.digest_flex(text))
    assert "美股" in t and "台股 2026-11-06" in t and "2330  台積電" in t


def test_card_is_deterministic_for_retries():
    a = json.dumps(digest.digest_flex(TEXT, "tw"), ensure_ascii=False)
    b = json.dumps(digest.digest_flex(TEXT, "tw"), ensure_ascii=False)
    assert a == b


def test_too_large_falls_back_to_text_and_empty_gives_none():
    big = "趨勢爬蟲 2026-11-06\n" + "\n".join(f"T{i:04d}　分數 50→60" for i in range(1200))
    assert digest.digest_flex(big, "us") is None
    payload = digest.line_payload(big, "us")
    assert all(m["type"] == "text" for m in payload) and len(payload) <= 5
    assert digest.digest_flex("", "us") is None


def test_push_carries_one_flex_message(monkeypatch):
    calls = []

    def post(url, headers=None, json=None, timeout=None):
        calls.append(json)
        r = requests.Response()
        r.status_code = 200
        return r
    monkeypatch.setattr(digest.requests, "post", post)
    monkeypatch.setenv("DIGEST_MARKET", "tw")
    digest.send_line(TEXT, "fake", "recipient", "key")
    assert len(calls[0]["messages"]) == 1 and calls[0]["messages"][0]["type"] == "flex"
    footer = calls[0]["messages"][0]["contents"]["footer"]["contents"]
    assert footer[0]["action"]["text"] == "台股今日"
