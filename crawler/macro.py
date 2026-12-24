"""市場情緒分頁的資料：恐慌指數、黃金、匯率、全球主要股市指數。

每個序列各自抓、各自驗證、各自寫入：一個來源壞了不影響其他來源，失敗會記在 macro_status，
並讓程式以非零狀態結束（GitHub Actions 會開 issue 提醒）。每次重抓近三年再 upsert，可重複執行。

    python -m crawler.macro [--dry-run]

來源（皆為免費，僅供個人研究；使用條款重點見 README「資料來源與授權」）：
  vix            FRED 官方 API，VIXCLS（CBOE VIX 收盤；需要免費的 FRED_API_KEY）
  tw_vol         台股波動度：加權指數最近 20 個交易日漲跌的年化標準差（%），用已存的收盤價計算。
                 （台灣 VIX 沒有開放授權版本，2026-12-24 起不再抓取）
  crypto_fng     alternative.me 加密貨幣恐慌貪婪指數（顯示處須標示出處）
  usdtwd         FRED DEXTAUS（聯準會），備援 Yahoo Finance TWD=X
  idx_us / idx_jp  FRED SP500 / NIKKEI225
  idx_tw         專案自己已存的證交所加權指數（tw_price_days），不另外抓
  us_fsi         FRED STLFSI4，聖路易聯儲金融壓力指數（每週）
  tw_* / otc_* / tmf_ls / tx_foreign  台股成交、參與者、當沖、融資、期貨部位、均線比例，見 tw_market.py
  gold_usd       gold-api.com 免費現貨價（條款允許儲存與商業使用；每天抓一次、自己累積歷史）
  gold_twd_qian  由金價與匯率換算：美元/盎司 × 匯率 ÷ 31.1035 × 3.75（理論值，不含銀樓或銀行加價）

Yahoo Finance 的條款限制自動化抓取，不使用（2026-12-24 移除備援）。
"""
from __future__ import annotations

import bisect
import datetime as dt
import math
import os
import statistics
import sys
import time

import requests

from .store import MemoryStore, Supabase, utcnow
from .tw_market import SourceDisabled

HISTORY_DAYS = 3 * 366
OZ_GRAMS = 31.1034768
QIAN_GRAMS = 3.75
FX_MAX_GAP_DAYS = 10  # FRED 匯率每週更新一次，遇美國假期會更晚
UA = "Mozilla/5.0 (compatible; trend-crawler/1.0; personal research)"
FRED_API = "https://api.stlouisfed.org/fred/series/observations"
ALT_FNG = "https://api.alternative.me/fng/"
GOLD_API = "https://api.gold-api.com/price/XAU"  # 免金鑰；官方要求同一資產 30 秒內不要重複請求，我們一天只打一次
VOL_DAYS = 20

# 海外指數只留有免費官方來源（FRED）的。上證、DAX、Nifty 只有 Yahoo 可抓、預設不啟用，已移除。
# 要加回來：在這裡加一列，並同步 docs/macro.js 的 DEFS 與 SECTIONS。
# 超出合理範圍的值視為來源出錯而丟棄，避免畫出一條突刺。
LIMITS = {
    "vix": (5, 150), "tw_vol": (0, 200), "crypto_fng": (0, 100),
    "gold_usd": (100, 20000), "usdtwd": (15, 60), "gold_twd_qian": (1000, 400000),
    "tw_turnover": (100, 100_000), "tw_margin": (50, 20_000), "tmf_ls": (-100, 100), "tx_foreign": (-500_000, 500_000), "us_fsi": (-10, 20),
    **{k: (0, 20_000) for k in ("otc_amt_foreign", "otc_amt_trust", "otc_amt_dealer")},
    **{k: (0, 100) for k in ("otc_sh_foreign", "otc_sh_trust", "otc_sh_dealer", "otc_sh_other", "otc_daytrade", "tw_retail_m", "tw_foreign_m", "tw_breadth")},
}
INDEX_LIMIT = (1, 10_000_000)

Point = tuple  # (date, value, label|None)


def _redact(text: str, params: dict | None) -> str:
    for k, v in (params or {}).items():
        if "key" in k.lower() and v:
            text = text.replace(str(v), "***")
    return text


# ── HTTP ────────────────────────────────────────────────────────────────────
def _get(url: str, params: dict | None = None, tries: int = 3, timeout: int = 30) -> requests.Response:
    last: Exception | None = None
    for i in range(tries):
        try:
            r = requests.get(url, params=params, headers={"User-Agent": UA}, timeout=timeout)
            if r.status_code in (429, 500, 502, 503, 504):
                last = RuntimeError(f"HTTP {r.status_code}")
            else:
                r.raise_for_status()
                return r
        except requests.RequestException as e:
            last = e
        if i < tries - 1:
            time.sleep(2 * 2**i)
    raise RuntimeError(_redact(f"{url} 抓取失敗：{last}", params))


# ── parsers（純函式，測試用固定樣本）────────────────────────────────────────
def parse_fred_json(payload: dict) -> list[Point]:
    """FRED API series/observations：observations[] 每筆有 date 與 value；缺值是 '.'。"""
    out: list[Point] = []
    for o in (payload or {}).get("observations") or []:
        try:
            out.append((dt.date.fromisoformat(str(o["date"])[:10]), float(o["value"]), None))
        except (KeyError, TypeError, ValueError):
            continue
    return out


def parse_fng(payload: dict) -> list[Point]:
    """alternative.me /fng/：data[] 每筆有 value、value_classification、timestamp（UTC 當日 00:00 的秒數）。"""
    out: list[Point] = []
    for item in (payload or {}).get("data") or []:
        try:
            day = dt.datetime.fromtimestamp(int(item["timestamp"]), tz=dt.timezone.utc).date()
            out.append((day, float(item["value"]), (item.get("value_classification") or None)))
        except (KeyError, TypeError, ValueError):
            continue
    return out


# ── fetchers ────────────────────────────────────────────────────────────────
def fetch_fred(series: str, since: dt.date) -> list[Point]:
    key = os.getenv("FRED_API_KEY", "").strip()
    if not key:
        raise SourceDisabled("未設定 FRED_API_KEY（到 fred.stlouisfed.org 免費申請，設成 Actions Secret）")
    params = {"series_id": series, "api_key": key, "file_type": "json", "observation_start": since.isoformat()}
    return parse_fred_json(_get(FRED_API, params).json())


def parse_gold_api(payload: dict) -> list[Point]:
    """gold-api.com /price/XAU：{"price": 3705.45, "updatedAt": "2026-12-14T..Z", ...}。只回傳一個點（該報價的 UTC 日期）；
    週末報價不變，updatedAt 仍是週五，所以重複寫入同一天只是覆蓋成相同的值。"""
    try:
        price = float(payload["price"])
        day = dt.datetime.fromisoformat(str(payload["updatedAt"]).replace("Z", "+00:00")).astimezone(dt.timezone.utc).date()
    except (KeyError, TypeError, ValueError):
        return []
    return [(day, price, None)]


def fetch_gold_api(since: dt.date) -> list[Point]:
    return parse_gold_api(_get(GOLD_API, tries=2).json())


def fetch_fng(since: dt.date) -> list[Point]:
    return parse_fng(_get(ALT_FNG, {"limit": 0, "format": "json"}).json())


def fetch_tw_index(store, since: dt.date) -> list[Point]:
    """加權指數：專案自己每天存的證交所收盤資料（tw_price_days.bars._TAIEX = [收盤, ...]），不另外抓外部來源。"""
    rows = store.select("tw_price_days", {"select": "day,taiex:bars->_TAIEX", "day": f"gte.{since.isoformat()}", "order": "day.asc"}, page=500)
    out: list[Point] = []
    for r in rows:
        bar = r.get("taiex")
        if bar is None:
            bar = (r.get("bars") or {}).get("_TAIEX")
        try:
            out.append((dt.date.fromisoformat(str(r["day"])[:10]), float(bar[0]), None))
        except (TypeError, ValueError, IndexError, KeyError):
            continue
    return out


def realised_vol(rows: list[Point], days: int = VOL_DAYS) -> list[Point]:
    """年化波動度（%）：最近 `days` 個交易日對數報酬的標準差 × √252。"""
    rows = sorted(rows)
    ret = [math.log(b[1] / a[1]) for a, b in zip(rows, rows[1:])]
    return [(rows[i][0], round(statistics.stdev(ret[i - days:i]) * math.sqrt(252) * 100, 1), None) for i in range(days, len(rows))]


# ── 衍生與驗證 ──────────────────────────────────────────────────────────────
def derive_gold_twd(gold: list[Point], fx: list[Point]) -> list[Point]:
    """每台錢（3.75 公克）的台幣金價 = 美元/盎司 × 美元兌台幣 ÷ 31.1035 × 3.75。
    匯率取同日，沒有就用之前最近一筆（最多 10 天），避免兩地假日不同造成缺口。"""
    fx_sorted = sorted((d, v) for d, v, _ in fx)
    days = [d for d, _ in fx_sorted]
    out: list[Point] = []
    for day, usd, _ in sorted(gold):
        i = bisect.bisect_right(days, day) - 1
        if i < 0 or (day - days[i]).days > FX_MAX_GAP_DAYS:
            continue
        out.append((day, round(usd * fx_sorted[i][1] / OZ_GRAMS * QIAN_GRAMS, 1), None))
    return out


def validate(series_id: str, rows: list[Point], since: dt.date) -> list[Point]:
    lo, hi = LIMITS.get(series_id, INDEX_LIMIT)
    kept = {d: (v, lab) for d, v, lab in rows if d >= since and lo <= v <= hi}
    if not kept:
        raise RuntimeError(f"沒有可用的資料（來源可能改版，或值超出 {lo}–{hi}）")
    return [(d, v, lab) for d, (v, lab) in sorted(kept.items())]


# ── pipeline ────────────────────────────────────────────────────────────────
def build_jobs(since: dt.date, store=None):
    """(series_id, 說明, 取得資料的函式 → (rows, 實際來源))。只列條款允許自動取得的來源。"""
    jobs = [
        ("vix", "FRED VIXCLS", lambda: (fetch_fred("VIXCLS", since), "FRED VIXCLS")),
        ("us_fsi", "FRED STLFSI4", lambda: (fetch_fred("STLFSI4", since), "FRED STLFSI4（聖路易聯邦準備銀行）")),
        ("crypto_fng", "alternative.me", lambda: (fetch_fng(since), "alternative.me")),
        ("gold_usd", "gold-api.com", lambda: (fetch_gold_api(since), "gold-api.com 現貨價")),
        ("usdtwd", "FRED DEXTAUS", lambda: (fetch_fred("DEXTAUS", since), "FRED DEXTAUS（聯準會）")),
        ("idx_us", "FRED SP500", lambda: (fetch_fred("SP500", since), "FRED SP500（S&P Dow Jones Indices）")),
        ("idx_jp", "FRED NIKKEI225", lambda: (fetch_fred("NIKKEI225", since), "FRED NIKKEI225（日本經濟新聞社）")),
    ]
    if store is not None:
        jobs.append(("idx_tw", "證交所加權指數（專案已存）", lambda: (fetch_tw_index(store, since), "證交所加權指數（tw_price_days）")))
        jobs.append(("tw_vol", "本專案計算", lambda: (realised_vol(fetch_tw_index(store, since)), "加權指數收盤價，本專案計算")))
        from .tw_market import TwMarket  # 台股成交與參與者
        jobs += TwMarket(store, utcnow().astimezone(dt.timezone(dt.timedelta(hours=8))).date(), since).jobs()
    return jobs


def _save(store, sid: str, rows: list[Point]) -> None:
    store.upsert("macro_series", [{"series_id": sid, "as_of": d.isoformat(), "value": v, "label": lab}
                                  for d, v, lab in rows], "series_id,as_of")


def _status_ok(store, sid: str, source: str, rows: list[Point]) -> None:
    store.upsert("macro_status", [{"series_id": sid, "source": source, "latest_as_of": rows[-1][0].isoformat(),
                                   "last_ok_at": utcnow().isoformat(), "last_error": None,
                                   "updated_at": utcnow().isoformat()}], "series_id")


def _status_error(store, sid: str, source: str, error: str) -> None:
    # 失敗時只改錯誤欄位，不要把上一次成功的日期洗掉（所以和成功用不同的欄位集合）。
    store.upsert("macro_status", [{"series_id": sid, "source": source, "last_error": error[:500],
                                   "updated_at": utcnow().isoformat()}], "series_id")


def run(store, today: dt.date | None = None, jobs=None) -> list[str]:
    """回傳失敗的序列代號。"""
    today = today or utcnow().date()
    since = today - dt.timedelta(days=HISTORY_DAYS)
    got: dict[str, list[Point]] = {}
    failed: list[str] = []
    skipped: set[str] = set()
    for sid, source, fetch in (jobs if jobs is not None else build_jobs(since, store)):
        try:
            rows, used = fetch()
            rows = validate(sid, rows, since)
            _save(store, sid, rows)
            got[sid] = rows
            print(f"ok   {sid:14s} {len(rows):5d} 筆，最新 {rows[-1][0]}（{used}）")
            _try_status(_status_ok, store, sid, used, rows)
        except SourceDisabled as e:
            skipped.add(sid)
            print(f"skip {sid:14s} 未啟用：{e}")
            _try_status(_status_error, store, sid, source, f"未啟用：{e}")
        except Exception as e:  # noqa: BLE001 - 一個來源壞掉不能拖垮其他來源
            failed.append(sid)
            print(f"::warning::{sid} 失敗：{e}")
            _try_status(_status_error, store, sid, source, str(e))
    if "gold_usd" in got and "usdtwd" in got:
        try:
            rows = validate("gold_twd_qian", derive_gold_twd(got["gold_usd"], got["usdtwd"]), since)
            _save(store, "gold_twd_qian", rows)
            print(f"ok   {'gold_twd_qian':14s} {len(rows):5d} 筆，最新 {rows[-1][0]}（換算）")
            _try_status(_status_ok, store, "gold_twd_qian", "國際金價 × 匯率換算", rows)
        except Exception as e:  # noqa: BLE001
            failed.append("gold_twd_qian")
            print(f"::warning::gold_twd_qian 失敗：{e}")
            _try_status(_status_error, store, "gold_twd_qian", "國際金價 × 匯率換算", str(e))
    else:
        missing = [x for x in ("gold_usd", "usdtwd") if x not in got]
        if all(x in skipped for x in missing):
            _try_status(_status_error, store, "gold_twd_qian", "國際金價 × 匯率換算", "未啟用：缺少國際金價或匯率的來源")
        else:
            failed.append("gold_twd_qian")
            _try_status(_status_error, store, "gold_twd_qian", "國際金價 × 匯率換算", "缺少國際金價或匯率，無法換算")
    return failed


def _try_status(fn, *args) -> None:
    try:
        fn(*args)
    except Exception as e:  # noqa: BLE001 - 狀態表缺少時不應讓資料寫入失敗
        print(f"::warning::macro_status 寫入失敗：{e}")


def main(argv: list[str]) -> int:
    store = MemoryStore() if "--dry-run" in argv else Supabase()
    if isinstance(store, Supabase):
        from .tw import save_latest
        save_latest(store)
    failed = run(store)
    if failed:
        print(f"失敗的序列：{', '.join(failed)}（其餘已寫入）", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
