"""Taiwan "big money" signals: institutional net buying (三大法人), director pledging and insider transfer filings.

Sources (all official, free):
- TPEx  三大法人買賣明細 (data.gov.tw 11856, CSV, latest session only)
  OTC stocks only. The TWSE equivalent is a product the exchange sells, has no open-data version, and its website
  forbids automated downloads, so listed stocks have no flow data (removed 2026-12-24).
- 董監事持股餘額明細 (設質): OpenAPI t187ap11_L / mopsfin_t187ap11_O
- 內部人持股轉讓事前申報: OpenAPI t187ap12_L / mopsfin_t187ap12_O

Daily institutional flows are cached in tw_inst_days (day -> {code: [foreign_net, trust_net, total_net]}, in shares).
"""
from __future__ import annotations

import datetime as dt
import re

import numpy as np
import pandas as pd

from . import tw

TPEX_INSTI = "https://www.tpex.org.tw/web/stock/3insti/DAILY_TradE/3itrade_hedge_result.php?l=zh-tw&se=EW&t=D&o=data"
TWSE_PLEDGE = ["https://openapi.twse.com.tw/v1/opendata/t187ap11_L"]
TPEX_PLEDGE = ["https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap11_O"]
TWSE_XFER = ["https://openapi.twse.com.tw/v1/opendata/t187ap12_L"]
TPEX_XFER = ["https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap12_O"]

KEEP_DAYS = 30           # trading days of flows we keep around (20 are used)
BUY_20D = 0.10           # "法人買超": net buying over 20 days >= 10% of the traded volume (about the top quarter) ...
TRUST_STREAK_MIN = 3     # "投信連買": the investment trusts were net buyers on this many trading days in a row, up to the latest
PLEDGE_WARN = 0.30       # directors pledged >= 30% of what they hold
XFER_WARN = 0.002        # insiders declared a transfer of >= 0.2% of the shares outstanding


def _clean(f: str) -> str:
    return re.sub(r"\s", "", str(f))


# ── one trading day ─────────────────────────────────────────────────────────

def parse_tpex_insti(text: str) -> tuple[dt.date, dict]:
    """Open-data CSV -> (session date, {code: [foreign incl. dealers, trust, all three] net shares})."""
    from .tw_market import _date, _rows
    rows = _rows(text, "代號")
    dates = {r["資料日期"] for r in rows if r.get("資料日期")}
    if len(dates) != 1:
        raise RuntimeError(f"TPEx flows carry {len(dates)} dates, expected one")
    out = {r["代號"]: [tw._num(r[k]) or 0 for k in ("外資及陸資買賣超股數", "投信買賣超股數", "三大法人買賣超股數合計")]
           for r in rows if tw.CODE_OK.match(r["代號"])}
    if not out:
        raise RuntimeError("TPEx flows are empty")
    return _date(dates.pop()), out


def load_inst(store, days: list[dt.date], session=None) -> dict:
    """OTC flows for the given trading days (kept in tw_inst_days). Returns {day: {code: [..]}}."""
    days = sorted(days)[-KEEP_DAYS:]
    have: dict[dt.date, dict] = {}
    try:
        for r in store.select("tw_inst_days", {"select": "day,bars", "day": f"gte.{days[0].isoformat()}"}, page=10):
            if r["bars"]:
                have[dt.date.fromisoformat(str(r["day"])[:10])] = r["bars"]
    except Exception as e:  # noqa: BLE001
        print(f"  tw inst cache unavailable ({str(e)[:100]})")
    try:   # stored under its own date, which can be a session ahead of the price board
        day, bars = parse_tpex_insti(tw._get(TPEX_INSTI, session, encodings=("utf-8-sig", "cp950")))
        have[day] = bars
        store.upsert("tw_inst_days", [{"day": day.isoformat(), "bars": bars}], on_conflict="day")
    except Exception as e:  # noqa: BLE001
        print(f"  tw inst: nothing new ({str(e)[:100]})")
    print(f"  tw inst: {sum(1 for d in days if d in have)} of {len(days)} days available")
    return {d: b for d, b in have.items() if d in days}


def inst_frame(inst: dict, price_hist: dict) -> pd.DataFrame:
    """Net buying as a share of the traded volume: inst_5d / inst_20d (all three), foreign_20d, trust_20d."""
    days = sorted(d for d in inst if d in price_hist)
    if len(days) < 5:
        return pd.DataFrame()
    rows = {}
    # Days cached before 2026-12-24 still hold listed stocks: use OTC codes only (TPEx quotes carry shares issued, TWSE ones do not).
    otc = {c for d in days for c, bar in price_hist[d].items() if len(bar) > 3 and bar[3]}
    codes = set().union(*[set(inst[d]) for d in days]) & otc

    def ratio(code, ds, k):
        net = sum(inst[d].get(code, [0, 0, 0])[k] for d in ds)
        vol = sum((price_hist[d].get(code) or [0, 0])[1] for d in ds)
        return net / vol if vol else np.nan

    d5, d20 = days[-5:], days[-20:]
    for c in codes:
        rows[c] = {"inst_5d": ratio(c, d5, 2), "inst_20d": ratio(c, d20, 2),
                   "foreign_20d": ratio(c, d20, 0), "trust_20d": ratio(c, d20, 1),
                   "trust_streak": trust_streak(inst, days, c)}
    return pd.DataFrame.from_dict(rows, orient="index")


def trust_streak(inst: dict, days: list, code: str) -> int:
    """Trading days in a row, counting back from the latest day in `days`, on which the investment trusts net bought `code`.
    A day with no row for the code counts as no buying. Pure."""
    n = 0
    for d in reversed(days):
        net = (inst.get(d, {}).get(code) or [0, 0, 0])[1]
        if net is None or net <= 0:
            break
        n += 1
    return n


# ── pledging and insider transfer filings ───────────────────────────────────

def _val(row: dict, *needles: str):
    """First key that equals a needle (after trimming), else the first containing it."""
    norm = {_clean(k): v for k, v in row.items()}
    for n in needles:
        if n in norm:
            return norm[n]
    for n in needles:
        for k, v in norm.items():
            if n in k:
                return v
    return None


def parse_pledge(rows: list[dict]) -> dict:
    """{code: pledged shares / shares held} summed over the directors and supervisors of each company."""
    held: dict[str, float] = {}
    pledged: dict[str, float] = {}
    for r in rows:
        code = str(_val(r, "公司代號", "SecuritiesCompanyCode") or "").strip()
        if not tw.CODE_OK.match(code):
            continue
        held[code] = held.get(code, 0.0) + (tw._num(_val(r, "目前持股")) or 0.0)
        pledged[code] = pledged.get(code, 0.0) + (tw._num(_val(r, "設質股數")) or 0.0)
    return {c: pledged[c] / held[c] for c in held if held[c] > 0}


def parse_transfers(rows: list[dict]) -> dict:
    """{code: shares the insiders announced they will transfer} (pre-declaration filings)."""
    out: dict[str, float] = {}
    for r in rows:
        code = str(_val(r, "公司代號", "SecuritiesCompanyCode") or "").strip()
        n = tw._num(_val(r, "預定轉讓總股數-自有持股")) or 0.0
        if tw.CODE_OK.match(code) and n > 0:
            out[code] = out.get(code, 0.0) + n
    return out


def load_insider(session=None) -> tuple[dict, dict]:
    pledge, xfer = {}, {}
    for urls in (TWSE_PLEDGE, TPEX_PLEDGE):
        try:
            pledge.update(parse_pledge(tw.load_json_list(tw._get(urls, session))))
        except Exception as e:  # noqa: BLE001
            print(f"  tw pledge feed skipped: {str(e)[:100]}")
    for urls in (TWSE_XFER, TPEX_XFER):
        try:
            for c, n in parse_transfers(tw.load_json_list(tw._get(urls, session))).items():
                xfer[c] = xfer.get(c, 0.0) + n
        except Exception as e:  # noqa: BLE001
            print(f"  tw insider-transfer feed skipped: {str(e)[:100]}")
    return pledge, xfer


# ── glue ────────────────────────────────────────────────────────────────────

def add_flags(df: pd.DataFrame) -> pd.DataFrame:
    """Append inst_buy / trust_buy / high_pledge / insider_selling to the flags list (they do not change the score)."""
    def flags(r):
        f = list(r["flags"])
        if pd.notna(r.get("inst_20d")) and r["inst_20d"] >= BUY_20D and pd.notna(r.get("inst_5d")) and r["inst_5d"] > 0:
            f.append("inst_buy")
        if pd.notna(r.get("trust_streak")) and r["trust_streak"] >= TRUST_STREAK_MIN:
            f.append("trust_buy")
        if pd.notna(r.get("pledge_ratio")) and r["pledge_ratio"] >= PLEDGE_WARN:
            f.append("high_pledge")
        sh = r.get("shares_out")
        if pd.notna(r.get("xfer_shares")) and pd.notna(sh) and sh and r["xfer_shares"] / sh >= XFER_WARN:
            f.append("insider_selling")
        return f
    df = df.copy()
    df["flags"] = df.apply(flags, axis=1)
    return df


def enrich(store, scored: pd.DataFrame, price_hist: dict, session=None) -> pd.DataFrame:
    """Add institutional-flow columns, pledge ratio and the flags. Any failure just returns `scored` unchanged."""
    try:
        inst = load_inst(store, list(price_hist), session)
        frame = inst_frame(inst, price_hist)
        out = scored.join(frame, how="left") if not frame.empty else scored.copy()
        pledge, xfer = load_insider(session)
        out["pledge_ratio"] = pd.Series(pledge).reindex(out.index)
        out["xfer_shares"] = pd.Series(xfer).reindex(out.index)
        return add_flags(out)
    except Exception as e:  # noqa: BLE001
        print(f"  tw inst enrichment skipped: {str(e)[:150]}")
        return scored
