"""Taiwan market (TWSE listed + TPEx OTC) – same idea as the US pipeline, official free data only.

Sources (all public open data, JSON):
  * closing quotes: TWSE OpenAPI STOCK_DAY_ALL + index level from FMTQIK (openly licensed; latest session only, published
    the NEXT morning), and the TPEx open-data CSV (data.gov.tw 11370, also latest only; gives shares issued)
    Only openly licensed files are fetched. The TWSE website's terms (clause 6) forbid automated downloads.
  * monthly revenue incl. YoY %: TWSE t187ap05_L, TPEx mopsfin_t187ap05_O
  * shares issued / industry: TWSE t187ap03_L, TPEx mopsfin_t187ap03_O
Nothing here touches the US tables: everything is stored in tw_* tables.

score = same formula as score.compute_scores (growth × validated × accessibility, minus crowding), with
  * TWD thresholds (US thresholds × TWD_PER_USD),
  * revenue growth = latest monthly revenue YoY (monthly instead of quarterly),
  * validated = revenue-growth persistence only (Taiwan open data has no gross margin in these feeds),
  * crowding = trading value only (no Hacker News for Taiwan names).
"""
from __future__ import annotations

import contextlib
import datetime as dt
import json
import os
import re
import time

import numpy as np
import pandas as pd
import requests

from . import config as cfg
from . import score

TWD_PER_USD = 32.0
TWSE_DAY = ["https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"]
TWSE_INDEX = ["https://openapi.twse.com.tw/v1/exchangeReport/FMTQIK"]
TPEX_DAY = "https://www.tpex.org.tw/web/stock/aftertrading/DAILY_CLOSE_quotes/stk_quote_result.php?l=zh-tw&o=data"   # data.gov.tw 11370
TWSE_REV = ["https://openapi.twse.com.tw/v1/opendata/t187ap05_L"]
TPEX_REV = ["https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O", "https://openapi.tpex.org.tw/v1/mopsfin_t187ap05_O"]
TWSE_CO = ["https://openapi.twse.com.tw/v1/opendata/t187ap03_L"]
TPEX_CO = ["https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O"]
BENCH = "_TAIEX"
HISTORY_DAYS = 215
INST_COLS = ("inst_5d", "inst_20d", "foreign_20d", "trust_20d", "pledge_ratio")
PAUSE = 3.2           # be gentle with the exchanges
UA = {"User-Agent": "Mozilla/5.0 (trend-crawler personal research)", "Accept": "application/json"}
CODE_OK = re.compile(r"^[1-9]\d{3}$")   # ordinary stocks: 4 digits (ETFs 00xx..., warrants 6 digits, etc. are excluded)

# Thresholds, in TWD. Mirrors config.py (US dollars) so the two markets are screened the same way.
TW_CFG = {
    "MIN_PRICE": 10.0,
    "MIN_DOLLAR_VOL": 300_000 * TWD_PER_USD,
    "MAIN_CAP_MIN": 50e6 * TWD_PER_USD,
    "MAIN_CAP_MAX": 10e9 * TWD_PER_USD,
    "CAP_SWEET_MAX": 2e9 * TWD_PER_USD,
    "ATTENTION_W": {"analyst_count": 0.0, "inst_pct": 0.0, "hn_mentions": 0.0, "dollar_vol": 1.0},
    "VALIDATED_W": {"streak": 1.0, "gross_margin": 0.0},
    "GROWTH_W": {"rev_yoy": 0.6, "rs_6m": 0.4},
}


@contextlib.contextmanager
def tw_thresholds():
    """Temporarily swap config values so score.compute_scores uses Taiwan thresholds."""
    old = {k: getattr(cfg, k) for k in TW_CFG}
    try:
        for k, v in TW_CFG.items():
            setattr(cfg, k, v)
        yield
    finally:
        for k, v in old.items():
            setattr(cfg, k, v)


def _num(v):
    if v is None:
        return None
    s = str(v).replace(",", "").replace("+", "").strip()
    if s in ("", "-", "--", "---", "X", "除息", "除權"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


# ── fetching ────────────────────────────────────────────────────────────────

def _get(url, session=None, tries: int = 4, encodings=("utf-8",)):
    """url may be a list of mirrors: each is tried in turn, `tries` rounds in total."""
    s = session or requests
    urls = [url] if isinstance(url, str) else list(url)
    last = None
    for i in range(tries):
        for u in urls:
            try:
                r = s.get(u, headers=UA, timeout=60)
                if r.status_code == 200:
                    for enc in encodings[:-1]:
                        try:
                            return r.content.decode(enc)
                        except UnicodeDecodeError:
                            continue
                    return r.content.decode(encodings[-1], "replace")
                last = RuntimeError(f"HTTP {r.status_code}")
            except requests.RequestException as e:  # includes dropped connections and DNS hiccups
                last = e
        time.sleep(3 * (i + 1))
    raise RuntimeError(f"{urls[0][:70]}…: {last!r}")


def load_json_list(text: str) -> list[dict]:
    """A JSON array of objects. If the connection was cut mid-way, salvage the complete objects."""
    try:
        v = json.loads(text)
        return v if isinstance(v, list) else []
    except json.JSONDecodeError:
        out, dec, i = [], json.JSONDecoder(), text.find("{")
        while 0 <= i < len(text):
            try:
                o, j = dec.raw_decode(text, i)
            except json.JSONDecodeError:
                break
            out.append(o)
            i = text.find("{", j)
        return out


def _field(row: dict, *needles: str):
    """Value of the first key containing one of the needles (field names differ a little between feeds)."""
    for n in needles:
        for k, v in row.items():
            if n in k:
                return v
    return None


# ── parsing: one trading day ────────────────────────────────────────────────

def _cols(fields: list[str]) -> dict:
    return {re.sub(r"<[^>]+>|\s", "", f): i for i, f in enumerate(fields)}


def roc_date(s) -> dt.date:
    """'1151223' -> 2026-12-23"""
    t = re.sub(r"\D", "", str(s))
    return dt.date(int(t[:-4]) + 1911, int(t[-4:-2]), int(t[-2:]))


def parse_twse_day(quotes: list[dict], index: list[dict]) -> tuple[dt.date, dict]:
    """OpenAPI STOCK_DAY_ALL + FMTQIK -> (session date, {code: [close, shares_traded, value_twd, None], BENCH: [index,0,0,None]})."""
    dates = {str(r.get("Date")) for r in quotes if r.get("Date")}
    if len(dates) != 1:
        raise RuntimeError(f"TWSE quotes carry {len(dates)} dates, expected one")
    day = roc_date(dates.pop())
    out: dict = {}
    for r in quotes:
        code, close = str(r.get("Code", "")).strip(), _num(r.get("ClosingPrice"))
        if CODE_OK.match(code) and close:
            out[code] = [close, _num(r.get("TradeVolume")) or 0, _num(r.get("TradeValue")) or 0, None]
    level = next((_num(r.get("TAIEX")) for r in index if r.get("Date") and roc_date(r["Date"]) == day), None)
    if not out or not level:
        raise RuntimeError(f"TWSE open data incomplete for {day} ({len(out)} quotes, index {level})")
    out[BENCH] = [level, 0, 0, None]
    return day, out


def parse_tpex_day(text: str) -> tuple[dt.date, dict]:
    """TPEx open-data CSV -> (session date, {code: [close, shares_traded, value_twd, shares_issued]})."""
    from .tw_market import _date, _rows
    rows = _rows(text, "代號")
    dates = {r["資料日期"] for r in rows if r.get("資料日期")}
    if len(dates) != 1:
        raise RuntimeError(f"TPEx quotes carry {len(dates)} dates, expected one")
    out: dict = {}
    for r in rows:
        close = _num(r["收盤"])
        if CODE_OK.match(r["代號"]) and close:
            out[r["代號"]] = [close, _num(r["成交股數"]) or 0, _num(r["成交金額"]) or 0, _num(r["發行股數"])]
    if not out:
        raise RuntimeError("TPEx quotes are empty")
    return _date(dates.pop()), out


def fetch_tpex(session=None) -> tuple[dt.date, dict]:
    return parse_tpex_day(_get(TPEX_DAY, session, encodings=("utf-8-sig", "cp950")))


def fetch_twse(session=None) -> tuple[dt.date, dict]:
    return parse_twse_day(load_json_list(_get(TWSE_DAY, session)), load_json_list(_get(TWSE_INDEX, session)))


# ── price cache + metrics ───────────────────────────────────────────────────

def load_prices(store, today: dt.date | None = None, session=None):
    """Stored sessions plus the newest one from the open data. Returns {day: bars}, complete sessions only.

    Both files only hold their latest session, and TPEx publishes hours before TWSE does. So the TPEx half is stored under its
    own date as soon as it is seen, and TWSE joins it when it reaches that date. BENCH in the bars = both halves are in.
    A session nobody fetched in time cannot be filled in later."""
    today = today or dt.date.today()
    lo = today - dt.timedelta(days=HISTORY_DAYS)
    have: dict[dt.date, dict] = {}
    for r in store.select("tw_price_days", {"select": "day,bars", "day": f"gte.{lo.isoformat()}"}, page=10):
        have[dt.date.fromisoformat(str(r["day"])[:10])] = r["bars"] or {}

    def save(day, bars):
        store.upsert("tw_price_days", [{"day": day.isoformat(), "bars": bars}], on_conflict="day")
        have[day] = bars

    added = None
    try:   # score what is stored when a source is down; the next run tries again
        day, otc = fetch_tpex(session)
        if not have.get(day):
            save(day, otc)
    except Exception as e:  # noqa: BLE001
        print(f"::warning title=TPEx prices::{str(e)[:150]}")
    try:
        day, listed = fetch_twse(session)
        if BENCH in have.get(day, {}):
            pass
        elif have.get(day):
            save(day, {**have[day], **listed})
            added = day
        else:
            print(f"::warning title=Taiwan prices::No TPEx quotes stored for {day}; that session is left out")
    except Exception as e:  # noqa: BLE001
        print(f"::warning title=TWSE prices::{str(e)[:150]}")
    full = {d: b for d, b in have.items() if BENCH in b}
    print(f"  tw prices: {added or 'no new session'}, {len(full)} trading days available")
    return full


def save_latest(store) -> None:
    """Keep today's open-data files (quotes and OTC flows). The nightly macro run calls this, because TPEx replaces its file every
    afternoon and the Taiwan crawl may start after that. Never fatal."""
    try:
        from . import tw_inst
        days = sorted(load_prices(store))
        if days:
            tw_inst.load_inst(store, days)
    except Exception as e:  # noqa: BLE001
        print(f"::warning title=Taiwan prices::Nightly copy skipped: {str(e)[:150]}")


def price_frame(history: dict) -> pd.DataFrame:
    """{day: bars} -> one row per code: price, returns, dollar_vol, shares_issued (TPEx only), last_date."""
    days = sorted(history)
    close = pd.DataFrame({d: {k: v[0] for k, v in history[d].items()} for d in days}).T
    value = pd.DataFrame({d: {k: v[2] for k, v in history[d].items() if k != BENCH} for d in days}).T
    shares = {}
    for d in days:
        for k, v in history[d].items():
            if len(v) > 3 and v[3]:
                shares[k] = v[3]
    rows = {}
    bench = close[BENCH].dropna() if BENCH in close else pd.Series(dtype=float)
    b6 = bench.iloc[-1] / bench.iloc[-127] - 1 if len(bench) > 126 else np.nan
    for code in close.columns:
        if code == BENCH:
            continue
        c = close[code].dropna()
        if len(c) < 60 or c.index[-1] != days[-1]:   # need history and a quote on the latest day
            continue
        last = float(c.iloc[-1])
        ret = lambda n: last / float(c.iloc[-1 - n]) - 1 if len(c) > n else np.nan  # noqa: E731
        r6 = ret(126) if len(c) > 126 else ret(len(c) - 1)
        rows[code] = {"price": last, "ret_1m": ret(21), "ret_3m": ret(63), "ret_6m": r6,
                      "rs_6m": r6 - b6 if pd.notna(b6) else np.nan,
                      "dist_high": last / float(c.iloc[-252:].max()) - 1,
                      "dollar_vol": float(value[code].dropna().iloc[-20:].mean()), "shares_issued": shares.get(code)}
    df = pd.DataFrame.from_dict(rows, orient="index")
    df.attrs["as_of"] = days[-1]
    df.attrs["history_days"] = len(days)
    return df


# ── fundamentals: monthly revenue, shares, industry ─────────────────────────

def parse_revenue(rows: list[dict], exchange: str = "TWSE") -> pd.DataFrame:
    out = {}
    for r in rows:
        code = str(_field(r, "公司代號") or "").strip()
        if not CODE_OK.match(code):
            continue
        yoy = _num(_field(r, "去年同月增減"))
        cum = _num(_field(r, "前期比較增減"))
        out[code] = {
            "name": _field(r, "公司名稱"), "exchange": exchange, "sector": _field(r, "產業別"), "ym": _field(r, "資料年月"),
            "rev_month": _num(_field(r, "營業收入-當月營收")),
            "rev_prior": _num(_field(r, "營業收入-去年當月營收")),
            "rev_yoy": yoy / 100 if yoy is not None else np.nan,
            "rev_cum_yoy": cum / 100 if cum is not None else np.nan,
        }
    return pd.DataFrame.from_dict(out, orient="index")


def parse_shares(rows: list[dict]) -> dict[str, float]:
    """code -> shares issued, from either company feed (TWSE 已發行普通股數…, TPEx Paidin.Capital / par 10)."""
    out = {}
    for r in rows:
        code = str(_field(r, "公司代號", "SecuritiesCompanyCode") or "").strip()
        if not CODE_OK.match(code):
            continue
        sh = _num(_field(r, "已發行普通股數"))
        if sh is None:
            cap = _num(_field(r, "Paidin.Capital", "實收資本額"))
            sh = cap / 10 if cap else None
        if sh:
            out[code] = sh
    return out


def load_fundamentals(session=None) -> tuple[pd.DataFrame, dict, dict]:
    rev = []
    for url, ex in ((TWSE_REV, "TWSE"), (TPEX_REV, "TPEx")):
        rev.append(parse_revenue(load_json_list(_get(url, session)), ex))
    revdf = pd.concat(rev)
    revdf = revdf[~revdf.index.duplicated()]
    shares, idx = {}, {}
    for url in (TWSE_CO, TPEX_CO):
        try:
            shares.update(parse_shares(load_json_list(_get(url, session))))
        except Exception as e:  # noqa: BLE001 - market cap can fall back to TPEx daily shares
            print(f"  tw company feed skipped: {str(e)[:100]}")
    return revdf, shares, idx


# ── scoring ─────────────────────────────────────────────────────────────────

def build_universe(px: pd.DataFrame, revdf: pd.DataFrame, shares: dict) -> pd.DataFrame:
    df = px.join(revdf, how="inner")
    sh = pd.Series({c: shares.get(c) for c in df.index}, dtype="float64")
    sh = sh.fillna(pd.to_numeric(df["shares_issued"], errors="coerce"))
    df["shares_out"] = sh
    df["mkt_cap"] = df["price"] * sh
    # The shared score caps persistence at four observations. These are actual
    # consecutive YoY-growing MONTHS, never synthetic quarters or YTD proxies.
    df["rev_streak"] = df.get("revenue_streak_months", np.nan)
    df["quarters"] = np.nan
    df["hn_mentions"] = np.nan
    df["gross_margin"] = np.nan
    return df.dropna(subset=["mkt_cap", "dollar_vol", "rev_yoy", "rs_6m"])


def compute_tw_scores(df: pd.DataFrame, max_main: int | None = None) -> pd.DataFrame:
    """Reuse score.compute_scores with Taiwan thresholds, then apply the Taiwan board gates."""
    max_main = max_main or cfg.MAIN_MAX_NAMES
    with tw_thresholds():
        d = score.compute_scores(df)
        main = (
            d["mkt_cap"].between(cfg.MAIN_CAP_MIN, cfg.MAIN_CAP_MAX)
            & (d["dollar_vol"] >= cfg.MIN_DOLLAR_VOL)
            & (d["price"] >= cfg.MIN_PRICE)
        )
    d["flags"] = d["flags"].map(lambda f: [x for x in f if x != "data_thin"])
    for t in d.index:
        status = d.loc[t].get("revenue_history_status")
        if status != "complete":
            d.at[t, "flags"] = [*d.at[t, "flags"], "stale_revenue" if status == "stale" else "revenue_history_short"]
            main.loc[t] = False
    if main.sum() > max_main:
        main = main & (d["score"].where(main).rank(ascending=False, method="first") <= max_main)
    for t in d.index:  # monthly revenue at a 12-month high (display flag only, does not change the score)
        hi = d.loc[t].get("rev_new_high")
        if hi is not None and hi == hi and bool(hi) and "rev_high" not in d.at[t, "flags"]:
            d.at[t, "flags"] = [*d.at[t, "flags"], "rev_high"]
    d["board"] = np.where(main, "tw_main", "tw_watch")
    d["rank"] = d.groupby("board")["score"].rank(ascending=False, method="first").astype(int)
    return d


CONFLUENCE_PILLAR = 70.0  # a pillar counts as a light at or above this (0-100)
CONFLUENCE_MIN = 3        # lights needed (of 4) for the multi_signal flag


def confluence_lights(r) -> list[str]:
    """Which of the four lights a Taiwan row has: growth, validated, rev_high, inst_buy."""
    flags = r.get("flags") or []
    out = []
    for k in ("growth", "validated"):
        v = r.get(k)
        if v is not None and v == v and float(v) >= CONFLUENCE_PILLAR:
            out.append(k)
    out += [k for k in ("rev_high", "inst_buy") if k in flags]
    return out


def add_confluence(df: pd.DataFrame) -> pd.DataFrame:
    """Flag names where at least CONFLUENCE_MIN of the four lights are on (display only, never changes the score)."""
    df = df.copy()
    df["flags"] = [list(f) + ["multi_signal"] if len(confluence_lights(r)) >= CONFLUENCE_MIN and "multi_signal" not in f else list(f)
                   for f, (_, r) in zip(df["flags"], df.iterrows())]
    return df


PRICE_SERIES_TOP_N = 400   # best-scoring names (plus the whole main board) that get a stored price series
PRICE_SERIES_DAYS = 130


def _shares(bar) -> int | None:
    return int(bar[1]) if len(bar) > 1 and bar[1] is not None else None


def price_series(hist: dict, tickers, days: int = PRICE_SERIES_DAYS) -> list[dict]:
    """{day: bars} -> [{ticker, updated_at, series: [[iso day, close, volume in shares], ...]}] for the last `days` trading days. Pure."""
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    recent = sorted(hist)[-days:]
    out = []
    for t in tickers:
        pts = [[d.isoformat(), round(float(hist[d][t][0]), 4), _shares(hist[d][t])] for d in recent if t in hist[d] and hist[d][t] and hist[d][t][0] is not None]
        if len(pts) >= 2:
            out.append({"ticker": t, "updated_at": now, "series": pts})
    return out


def save_price_series(store, hist: dict, scored: pd.DataFrame) -> int:
    """Store the detail-chart series. Needs migrations/20261128_tw_price_series.sql; never fatal."""
    try:
        top = set(scored.sort_values("score", ascending=False).head(PRICE_SERIES_TOP_N).index)
        top |= set(scored.index[scored["board"] == "tw_main"])
        rows = price_series(hist, sorted(top))
        store.upsert("tw_price_series", rows, "ticker")
        return len(rows)
    except Exception as e:  # noqa: BLE001
        print(f"  tw price series skipped: {str(e)[:120]}")
        return 0


MIN_PRICE_DAYS = 60


def run_tw(store, today: dt.date | None = None) -> dict:
    stats: dict = {}
    try:  # fail fast: do not spend 30 minutes fetching prices if the tables are not there
        for t in ("tw_price_days", "tw_scores", "tw_signals", "tw_entities", "tw_revenue_months"):
            store.select(t, {"select": "*", "limit": "1"})
        store.select("tw_signals", {"select": "rev_3m_yoy,scoring_version", "limit": "1"})
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"Taiwan research schema is missing or unreadable ({str(e)[:120]}). Run schema_tw.sql and migrations/20261018_research_radar.sql first.") from e
    hist = load_prices(store, today)
    # Revenue first: its feed only holds the latest month, so it must be kept even while there are too few prices to score.
    revdf, shares, _ = load_fundamentals()
    from . import tw_interim, tw_revenue
    feed = revdf
    revenue_history, stats["revenue_history"] = tw_revenue.load_history(store, revdf, today)
    if len(hist) < MIN_PRICE_DAYS:   # history was deleted on 2026-12-24 and is being rebuilt from open data
        print(f"  tw: {len(hist)} of {MIN_PRICE_DAYS} trading days collected, no board yet")
        stats["interim"] = tw_interim.save(store, hist, revdf, shares)
        return {**stats, "status": "building", "days": len(hist), "fresh": False}
    px = price_frame(hist)
    as_of = px.attrs["as_of"]
    stats.update(priced=len(px), as_of=as_of.isoformat(), days=len(hist))
    from .schedule_guard import tw_done
    stats["fresh"] = not tw_done(store, as_of)   # is this session's board new?
    revdf = tw_revenue.enrich(revdf, revenue_history, today)
    df = build_universe(px, revdf, shares)
    stats["scorable"] = len(df)
    if df.empty:
        raise RuntimeError("Nothing scorable in Taiwan after joining prices and revenue.")
    scored = compute_tw_scores(df)
    from . import tw_value  # relative valuation (does not change the score)
    scored = tw_value.add_relative_value(scored)
    from . import tw_inst  # big-money signals: institutional flows, pledging, insider filings (never fatal)
    scored = tw_inst.enrich(store, scored, hist)
    scored = add_confluence(scored)
    stats["main"] = int((scored["board"] == "tw_main").sum())
    if stats["main"]:
        tw_interim.clear(store)
    else:   # enough prices, but revenue history is still too short for a main board
        stats["interim"] = tw_interim.save(store, hist, feed, shares)
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    store.upsert("tw_entities", [
        {"ticker": t, "name": r.get("name"), "sector": r.get("sector"),
         "exchange": r.get("exchange"), "updated_at": now}
        for t, r in scored.iterrows()], "ticker")
    cols = ["price", "mkt_cap", "dollar_vol", "ret_1m", "ret_3m", "ret_6m", "rs_6m", "dist_high", "rev_yoy", "rev_streak", "shares_out"]
    cols += list(tw_revenue.METRICS)
    # Nullable pandas counts can become floats. PostgREST requires JSON
    # integers for integer columns, while unknown counts must remain null.
    count_cols = {"rev_streak", "revenue_months", "revenue_streak_months"}
    value_cols = []
    try:  # ps / rel_val need supabase/migrations/20261019_tw_relative_value.sql; skip quietly until it is applied
        store.select("tw_signals", {"select": "ps,rel_val", "limit": "1"})
        value_cols = ["ps", "rel_val"]
    except Exception:  # noqa: BLE001
        print("  tw relative value columns not created yet; skipped")
    store.upsert("tw_signals", [{"ticker": t, "as_of": as_of, "ym": r.get("ym"), "rev_cum_yoy": r.get("rev_cum_yoy"),
                                 "scoring_version": "tw-revenue-v3",
                                 **{c: (int(r[c]) if pd.notna(r.get(c)) else None) if c in count_cols else r.get(c) for c in cols},
                                 **{c: r.get(c) for c in INST_COLS if c in scored.columns},
                                 **{c: (None if pd.isna(r.get(c)) else float(r.get(c))) for c in value_cols}}
                                for t, r in scored.iterrows()], "ticker,as_of")
    store.upsert("tw_scores", [
        {"ticker": t, "as_of": as_of, "board": r["board"], "rank": int(r["rank"]), "score": r["score"],
         "growth": r["growth"], "validated": r["validated"], "accessibility": r["accessibility"],
         "attention": r["attention"], "flags": list(r["flags"])} for t, r in scored.iterrows()], "ticker,as_of")
    print(f"  tw: wrote {len(scored)} scores ({stats['main']} main)")
    stats["price_series"] = save_price_series(store, hist, scored)
    try:  # the report card is a bonus: never fail the crawl over it (e.g. tw_report_card not created yet)
        from .report import run_tw_report
        stats["report"] = run_tw_report(store, today)
    except Exception as e:  # noqa: BLE001
        print(f"  tw report skipped: {str(e)[:120]}")
    return stats


def main() -> int:
    """python -m crawler.tw   (needs SUPABASE_URL and SUPABASE_SERVICE_KEY)"""
    import traceback

    from .store import Supabase
    try:
        stats = run_tw(Supabase())
        if os.getenv("GITHUB_OUTPUT"):   # the workflow only sends the digest when there is a new session to report
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as fh:
                fh.write(f"fresh={'true' if stats.get('fresh') else 'false'}\n")
                fh.write(f"building={'true' if stats.get('status') == 'building' else 'false'}\n")   # weekly progress message
        print(json.dumps(stats, ensure_ascii=False))
        return 1 if stats.get("revenue_history", {}).get("failed") else 0
    except Exception:  # noqa: BLE001
        traceback.print_exc()
        return 1
    finally:  # weekly TDCC snapshot: also after a failed crawl, and it never changes this exit code
        save_holders()


def save_holders() -> None:
    from . import tw_holders
    from .store import Supabase
    try:
        failed = tw_holders.run(Supabase())
    except Exception as e:  # noqa: BLE001
        print(f"  tw holders FAILED: {str(e)[:200]}")
        failed = 1
    if failed:  # shows up as an annotation on the GitHub Actions run
        print("::warning title=Weekly shareholding snapshot::Not saved; the TDCC file only holds the latest week. See the log.")


if __name__ == "__main__":
    raise SystemExit(main())
