"""Weekly snapshot of 集保戶股權分散表 (TDCC shareholding by size of holder), so 千張大戶 changes can be measured later.

Source: TDCC open data, free, one CSV for the whole market. It only ever holds the latest week, so a week that is
not saved is lost. Called at the end of crawler.tw every weekday; stores each week once, in tw_holder_weekly.

Snapshot only: nothing here changes a score, a flag, the dashboard or the LINE digest.
"""
from __future__ import annotations

import csv
import datetime as dt
import io

from . import tw

TDCC_CSV = "https://opendata.tdcc.com.tw/getOD.ashx?id=1-5"
TABLE = "tw_holder_weekly"

# 持股分級: 1-15 are size brackets, 16 is an adjustment, 17 is the total.
TOTAL = 17
BIG1000 = (15,)                  # more than 1,000 lots (千張大戶)
BIG400 = (12, 13, 14, 15)        # more than 400 lots
RETAIL = tuple(range(1, 10))     # up to 100 lots
MIN_COVERAGE = 0.8               # fewer of our stocks than this means a cut-off file or a half-saved week
MIN_GAP_DAYS = 6                 # a newer week cannot exist yet, so do not download
STALE_DAYS = 10                  # a failure is only an error once the latest saved week is this old


def parse_csv(text: str) -> tuple[dt.date, dict[str, dict]]:
    """-> (data date, {code: row}). Codes without all 15 brackets and a total are left out."""
    rows = csv.reader(io.StringIO(text.lstrip("\ufeff")))
    head = [h.strip().lstrip("\ufeff") for h in next(rows, [])]
    try:
        i_day, i_code, i_tier, i_n, i_sh = (head.index(k) for k in ("資料日期", "證券代號", "持股分級", "人數", "股數"))
    except ValueError:
        raise RuntimeError(f"Unexpected TDCC header: {head[:8]}") from None
    width = max(i_day, i_code, i_tier, i_n, i_sh)
    days: set[str] = set()
    tiers: dict[str, dict[int, tuple[int, int]]] = {}
    for r in rows:
        if len(r) <= width:
            continue
        code = r[i_code].strip()
        if not tw.CODE_OK.match(code):
            continue
        try:
            tier, value = int(r[i_tier]), (int(r[i_n].replace(",", "")), int(r[i_sh].replace(",", "")))
        except ValueError:
            continue
        days.add(r[i_day].strip())
        tiers.setdefault(code, {})[tier] = value
    if len(days) != 1:
        raise RuntimeError(f"Expected one TDCC data date, got {sorted(days)[:5]}")
    as_of = dt.datetime.strptime(days.pop(), "%Y%m%d").date()

    out = {}
    for code, t in tiers.items():
        if any(k not in t for k in (*range(1, 16), TOTAL)) or t[TOTAL][1] <= 0:
            continue
        # Shares over the total: the published ratio is cut to 0.01, too coarse for weekly changes.
        pct = lambda ks: round(100 * sum(t[k][1] for k in ks) / t[TOTAL][1], 4)  # noqa: E731
        people = lambda ks: sum(t[k][0] for k in ks)  # noqa: E731
        out[code] = {"big1000_pct": pct(BIG1000), "big1000_holders": people(BIG1000),
                     "big400_pct": pct(BIG400), "big400_holders": people(BIG400),
                     "retail_pct": pct(RETAIL), "total_holders": t[TOTAL][0]}
    return as_of, out


def latest_week(store) -> tuple[dt.date | None, int]:
    """(latest saved data date, number of stocks saved for it)."""
    last = store.select(TABLE, {"select": "as_of", "order": "as_of.desc", "limit": "1"}, page=2)
    if not last:
        return None, 0
    day = str(last[0]["as_of"])[:10]
    return dt.date.fromisoformat(day), len(store.select(TABLE, {"select": "ticker", "as_of": f"eq.{day}", "order": "ticker"}))


def snapshot(store, today: dt.date, latest: dt.date | None, saved: int, session=None) -> dict:
    codes = {r["ticker"] for r in store.select("tw_entities", {"select": "ticker", "order": "ticker"})}
    if not codes:
        raise RuntimeError("tw_entities is empty; run crawler.tw first")
    need = MIN_COVERAGE * len(codes)
    complete = saved >= need
    if latest and complete and (today - latest).days < MIN_GAP_DAYS:
        return {"as_of": latest.isoformat(), "saved": 0, "note": "already saved"}
    as_of, rows = parse_csv(tw._get(TDCC_CSV, session))
    if latest and (as_of < latest or (as_of == latest and complete)):
        return {"as_of": latest.isoformat(), "saved": 0, "note": f"no newer week (file is {as_of})"}
    keep = [{"as_of": as_of.isoformat(), "ticker": c, **rows[c]} for c in sorted(codes & set(rows))]
    if len(keep) < need:
        raise RuntimeError(f"TDCC file covers only {len(keep)} of {len(codes)} stocks; not saved")
    store.upsert(TABLE, keep, "as_of,ticker")
    return {"as_of": as_of.isoformat(), "saved": len(keep), "note": "new week"}


def run(store, today: dt.date | None = None, session=None) -> int:
    today = today or (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=8)).date()   # Taipei date
    try:
        latest, saved = latest_week(store)
    except Exception as e:  # noqa: BLE001
        if "PGRST205" in str(e) or "42P01" in str(e):
            print(f"  tw holders: {TABLE} not created yet (run migrations/20261224_tw_holder_weekly.sql); skipped")
            return 0
        print(f"  tw holders FAILED: cannot read {TABLE}: {str(e)[:200]}")
        return 1
    try:
        print(f"  tw holders: {snapshot(store, today, latest, saved, session)}")
        return 0
    except Exception as e:  # noqa: BLE001
        stale = latest is None or (today - latest).days >= STALE_DAYS
        print(f"  tw holders {'FAILED' if stale else 'will retry on the next run'}: {str(e)[:200]}")
        return 1 if stale else 0


def main() -> int:
    """python -m crawler.tw_holders   (needs SUPABASE_URL and SUPABASE_SERVICE_KEY)"""
    from .store import Supabase
    return run(Supabase())


if __name__ == "__main__":
    raise SystemExit(main())
