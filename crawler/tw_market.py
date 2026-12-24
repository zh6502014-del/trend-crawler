"""台股大盤的成交與參與者（市場情緒分頁的「② 台股成交與參與者」）。只供參考，不計分。

只用政府開放授權的資料，或專案已有的資料。上市每日三大法人金額與當沖統計**刻意不抓**：
主管機關說明三大法人資料是證交所的販售商品、不放開放平臺，網站條款也禁止自動下載。改用有開放授權的上櫃版本。

  tw_turnover    上市成交金額（億元）         證交所 OpenAPI FMTQIK（只有當月，歷史靠每日累積）
  tw_margin      上市融資餘額（萬張）         證交所 OpenAPI MI_MARGN 逐檔加總（沒有金額、沒有日期欄）
  otc_sh_*       上櫃外資／投信／自營商／其他佔成交金額比例（%）＝（買進＋賣出）÷ 2 ÷ 上櫃成交金額，data.gov.tw 11743
  otc_daytrade   上櫃當沖佔成交金額比例（%）    data.gov.tw 11627（當月每日）
  tw_retail_m / tw_foreign_m  上市每月官方自然人／外資佔比（%），data.gov.tw 104026，as_of 為該月 1 日
  tmf_ls         微台散戶多空比（%）          期交所 OpenAPI
  tx_foreign     外資臺股期貨未平倉淨口數      期交所 OpenAPI
  tw_breadth     收盤價高於 60 日均線的股票比例（%）  專案已存的 tw_price_days，不另外抓

「其他」不等於散戶：還包含一般公司等國內法人與造市交易。
"""
from __future__ import annotations

import csv
import datetime as dt
import io
import re

TWSE_API = "https://openapi.twse.com.tw/v1/exchangeReport"
TAIFEX_API = "https://openapi.taifex.com.tw/v1"
OTC_INST = "https://www.tpex.org.tw/web/stock/3insti/3insti_SUMMARY/3itrdsum_result.php?l=zh-tw&t=D&o=data"
OTC_DAYTRADE = "https://www.tpex.org.tw/web/stock/trading/intraday_stat/intraday_trading_stat_result.php?l=zh-tw&t=M&o=data"
FSC_MONTHLY = "https://stat.fsc.gov.tw/api/v1/public/datasets/104026/export"
SHARES = ("foreign", "trust", "dealer", "other")
TMF, TX = "微型臺指期貨", "臺股期貨"
MA_DAYS = 60
MIN_DAYS = 50        # 冷門股有幾天沒成交很常見，60 日內有 50 日收盤價就算


class SourceDisabled(RuntimeError):
    """來源刻意沒有啟用（缺金鑰、需要先同意條款、或還在等隔天的資料）。不算失敗，只是略過。
    放在這裡而不是 macro.py：macro 以 python -m 執行時是 __main__，從它那裡 import 會拿到另一個同名類別。"""


# ── parsers（純函式）────────────────────────────────────────────────────────
def _num(s) -> float:
    return float(re.sub(r"[,%\s]", "", str(s)))


def _date(s) -> dt.date:
    """'115/12/24'、'1151224' 或 '20261224' → 2026-12-24"""
    t = re.sub(r"\D", "", str(s))
    y = int(t[:-4])
    return dt.date(y if y > 1911 else y + 1911, int(t[-4:-2]), int(t[-2:]))


def decode(raw: bytes) -> str:
    for enc in ("utf-8-sig", "cp950"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    raise ValueError("CSV 編碼無法辨識")


def _rows(text: str, first: str) -> list[dict]:
    """CSV → dict；跳過表頭以前的標題列，欄名去空白。"""
    lines = list(csv.reader(io.StringIO(text.lstrip("\ufeff"))))
    at = next((i for i, r in enumerate(lines) if any(c.strip() == first for c in r)), None)
    if at is None:
        raise ValueError(f"CSV 找不到「{first}」欄（格式可能改變）")
    head = [c.strip() for c in lines[at]]
    return [dict(zip(head, (c.strip() for c in r))) for r in lines[at + 1:] if len(r) >= len(head)]


def parse_value(payload: list[dict]) -> dict[dt.date, float]:
    """FMTQIK 與 MI_INDEX4 都有 Date、TradeValue → {日期: 億元}"""
    return {_date(r["Date"]): round(_num(r["TradeValue"]) / 1e8, 2) for r in payload}


def parse_taiex(payload: list[dict]) -> dict[dt.date, float]:
    """FMTQIK → {日期: 加權指數收盤}（當月每個交易日）"""
    return {_date(r["Date"]): _num(r["TAIEX"]) for r in payload if r.get("TAIEX")}


def parse_margin(payload: list[dict]) -> tuple[float, float]:
    """逐檔加總 →（今日, 前日）融資餘額，萬張"""
    def total(key):
        return round(sum(_num(r[key]) for r in payload if str(r.get(key, "")).strip()) / 1e4, 2)
    return total("融資今日餘額"), total("融資前日餘額")


def parse_otc_amounts(text: str) -> tuple[dt.date, dict[str, float]]:
    """上櫃三大法人（買進＋賣出）÷ 2，億元。檔案只有最新一天。"""
    rows = _rows(text, "單位名稱")
    days = {_date(r["資料日期"]) for r in rows if r.get("資料日期")}
    if len(days) != 1:
        raise ValueError("上櫃三大法人資料日期不唯一")
    half = {re.sub(r"[\s\u3000]", "", r["單位名稱"]): (_num(r["買進金額"]) + _num(r["賣出金額"])) / 2e8 for r in rows}
    out = {"foreign": next((v for k, v in half.items() if k.startswith("外資及陸資") and "不含" in k), half.get("外資及陸資合計", 0)),
           "trust": half.get("投信", 0),
           "dealer": half.get("自營商合計") or sum(v for k, v in half.items() if k.startswith("自營商("))}
    if out["foreign"] <= 0 or out["dealer"] <= 0:
        raise ValueError("上櫃三大法人單位名稱或金額格式改變")
    return days.pop(), {k: round(v, 3) for k, v in out.items()}


def otc_shares(amounts: dict[dt.date, dict[str, float]], turnover: dict[dt.date, float]) -> dict[str, dict[dt.date, float]]:
    """金額 ÷ 上櫃成交金額 → 佔比（%）。只算兩邊都有的日子。"""
    out: dict[str, dict] = {k: {} for k in SHARES}
    for d, amt in amounts.items():
        if len(amt) < 3 or not turnover.get(d):
            continue
        pct = {k: v / turnover[d] * 100 for k, v in amt.items()}
        pct["other"] = 100 - sum(pct.values())
        if pct["other"] < 0:
            raise ValueError("法人佔比加總超過 100%")
        for k, v in pct.items():
            out[k][d] = round(v, 2)
    return out


def parse_otc_daytrade(text: str) -> dict[dt.date, float]:
    """買進與賣出金額佔市場比重的平均（%）"""
    out = {}
    for r in _rows(text, "資料日期"):
        try:
            v = [_num(next(r[k] for k in r if x in k and "金額" in k and "比重" in k)) for x in ("買進", "賣出")]
            out[_date(r["資料日期"])] = round(sum(v) / 2, 2)
        except (ValueError, StopIteration):
            continue
    if not out:
        raise ValueError("上櫃當沖 CSV 沒有可用的列")
    return out


def parse_monthly(text: str) -> dict[str, tuple[float, float]]:
    """金管會 CSV → {'2026-05': (自然人, 外資)}；外國自然人併入外資。"""
    out = {}
    for r in _rows(text, "年月"):
        try:
            ym = r["年月"]
            out[f"{ym[:4]}-{ym[4:6]}"] = (_num(r["本國自然人_百分比"]), round(_num(r["僑外法人_百分比"]) + _num(r["外國自然人_百分比"]), 2))
        except (KeyError, ValueError):
            continue
    return out


def parse_tmf(market: list[dict], inst: list[dict]) -> tuple[dt.date, float]:
    """微台散戶多空比＝（全市場未平倉扣掉三大法人後的多單 − 空單）÷ 全市場未平倉。兩份資料日期必須相同，否則寧可不算。"""
    rows = [r for r in market if r.get("Contract") == "TMF" and r.get("TradingSession") == "一般" and re.sub(",", "", str(r.get("OpenInterest", ""))).isdigit()]
    big = [r for r in inst if r.get("ContractCode") == TMF]
    dates = {r["Date"] for r in rows} | {r["Date"] for r in big}
    if not rows or len(big) != 3 or len(dates) != 1:
        raise ValueError(f"微台資料不完整或日期不一致（{sorted(dates)}）")
    total = sum(_num(r["OpenInterest"]) for r in rows)
    long_, short = (total - sum(_num(r[f"OpenInterest({s})"]) for r in big) for s in ("Long", "Short"))
    if total <= 0 or long_ < 0 or short < 0:
        raise ValueError("微台未平倉數字不合理")
    return _date(dates.pop()), round((long_ - short) / total * 100, 2)


def parse_tx_foreign(inst: list[dict]) -> tuple[dt.date, float]:
    r = next((r for r in inst if r.get("ContractCode") == TX and str(r.get("Item", "")).startswith("外資")), None)
    if not r:
        raise ValueError("找不到外資臺股期貨未平倉")
    return _date(r["Date"]), _num(r["OpenInterest(Net)"])


def breadth(bars: dict[dt.date, dict]) -> dict[dt.date, float]:
    """{日期: {代號: [收盤, ...]}} → 收盤價高於自己 60 日均線的普通股比例（%）。60 日內至少要有 50 日收盤價。"""
    import pandas as pd
    px = pd.DataFrame({d: {t: b[0] for t, b in day.items() if re.fullmatch(r"[1-9]\d{3}", t) and b and b[0]} for d, day in bars.items() if "_TAIEX" in day}).T.sort_index().astype(float)
    if len(px) < MA_DAYS:
        return {}
    ma = px.rolling(MA_DAYS, min_periods=MIN_DAYS).mean()
    ok = ma.notna() & px.notna()
    n = ok.sum(axis=1)
    return {d: round(float(((px > ma) & ok).loc[d].sum() / n[d] * 100), 1) for d in px.index if n[d] >= 500}


# ── 抓取 ────────────────────────────────────────────────────────────────────
class TwMarket:
    def __init__(self, store, today: dt.date, since: dt.date, get=None):
        if get is None:
            from .macro import _get as get
        self.store, self.today, self.since, self.get = store, today, since, get
        self._memo: dict = {}

    def _once(self, key, fn):
        """多個序列共用一次抓取；失敗也只試一次。"""
        if key not in self._memo:
            try:
                self._memo[key] = fn()
            except Exception as e:  # noqa: BLE001
                self._memo[key] = e
        if isinstance(self._memo[key], Exception):
            raise self._memo[key]
        return self._memo[key]

    def _json(self, url: str):
        return self._once(url, lambda: self.get(url).json())

    def _csv(self, url: str) -> str:
        return self._once(url, lambda: decode(self.get(url).content))

    def turnover(self) -> dict[dt.date, float]:
        return parse_value(self._json(f"{TWSE_API}/FMTQIK"))

    def otc_turnover(self) -> dict[dt.date, float]:
        """上櫃＝上市上櫃合計（MI_INDEX4）− 上市（FMTQIK）"""
        both, listed = parse_value(self._json(f"{TWSE_API}/MI_INDEX4")), self.turnover()
        return {d: v - listed[d] for d, v in both.items() if d in listed and v > listed[d]}

    def margin(self) -> dict[dt.date, float]:
        """資料沒有日期欄：數字和上次一樣就視為還沒更新，不記成新的一天。"""
        now, prev = parse_margin(self._json(f"{TWSE_API}/MI_MARGN"))
        last = self.store.select("macro_series", {"select": "as_of,value", "series_id": "eq.tw_margin", "order": "as_of.desc", "limit": "1"})
        if last and abs(float(last[0]["value"]) - now) < 0.005:
            return {_date(last[0]["as_of"]): now}
        days = sorted(self.turnover())
        return {**({days[-2]: prev} if len(days) > 1 else {}), days[-1]: now}

    def otc_amounts(self):
        return self._once("otc_amounts", lambda: parse_otc_amounts(self._csv(OTC_INST)))

    def otc_shares(self) -> dict[str, dict[dt.date, float]]:
        """法人金額當晚公布，成交總額（證交所 OpenAPI）隔天才更新，所以先存金額，等總額到了再補算佔比。"""
        def load():
            amounts: dict[dt.date, dict[str, float]] = {}
            since = (self.today - dt.timedelta(days=45)).isoformat()
            for k in SHARES[:3]:
                for r in self.store.select("macro_series", {"select": "as_of,value", "series_id": f"eq.otc_amt_{k}", "as_of": f"gte.{since}"}):
                    amounts.setdefault(_date(r["as_of"]), {})[k] = float(r["value"])
            day, amt = self.otc_amounts()
            amounts[day] = amt
            got = otc_shares(amounts, self.otc_turnover())
            if not got["other"]:
                raise SourceDisabled("等待上櫃成交總額（隔天更新），金額已先存好")
            return got
        return self._once("otc_shares", load)

    def monthly(self) -> dict[str, tuple[float, float]]:
        def load():
            return parse_monthly(self._csv(FSC_MONTHLY))
        return self._once("monthly", load)

    def _inst(self):
        return self._json(f"{TAIFEX_API}/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate")

    def breadth(self) -> dict[dt.date, float]:
        have = self.store.select("macro_series", {"select": "as_of", "series_id": "eq.tw_breadth", "order": "as_of.desc", "limit": "1"})
        back = 130 if have else 400     # 第一次把已存的股價全部算完，之後只補最近幾天
        rows = self.store.select("tw_price_days", {"select": "day,bars", "day": f"gte.{(self.today - dt.timedelta(days=back)).isoformat()}", "order": "day.asc"}, page=10)
        got = breadth({_date(r["day"]): r["bars"] or {} for r in rows})
        if not got:
            raise SourceDisabled(f"累積中：需要 {MA_DAYS} 個交易日的收盤價，目前 {len(rows)} 天")
        return got

    def taiex(self) -> dict[dt.date, float]:
        """以前每天存下的加上開放資料當月的，開放資料優先。"""
        old = self.store.select("macro_series", {"select": "as_of,value", "series_id": "eq.idx_tw", "as_of": f"gte.{self.since.isoformat()}"})
        return {**{_date(r["as_of"]): float(r["value"]) for r in old}, **parse_taiex(self._json(f"{TWSE_API}/FMTQIK"))}

    def volatility(self) -> list[tuple]:
        from .macro import realised_vol
        idx = [(d, v, None) for d, v in self.taiex().items()]
        got = realised_vol(idx)
        if not got:
            raise SourceDisabled(f"累積中：需要 21 個交易日的加權指數，目前 {len(idx)} 天")
        return got

    def jobs(self) -> list[tuple]:
        pts = lambda m: [(d, v, None) for d, v in sorted(m.items())]  # noqa: E731
        month = lambda i: [(dt.date.fromisoformat(k + "-01"), v[i], k) for k, v in sorted(self.monthly().items())]  # noqa: E731
        twse, otc, fsc, fut = "證交所 OpenAPI", "櫃買中心開放資料", "金管會開放資料 104026", "期交所 OpenAPI"
        return [
            ("idx_tw", twse, lambda: (pts(self.taiex()), f"{twse} FMTQIK")),
            ("tw_vol", "本專案計算", lambda: (self.volatility(), "加權指數收盤價，本專案計算")),
            ("tw_turnover", twse, lambda: (pts(self.turnover()), f"{twse} FMTQIK")),
            ("tw_breadth", "本專案計算", lambda: (pts(self.breadth()), "本專案已存的收盤價計算")),
            ("tw_retail_m", fsc, lambda: (month(0), fsc)),
            ("tw_foreign_m", fsc, lambda: (month(1), fsc)),
            *[(f"otc_amt_{k}", otc, (lambda k=k: ([(self.otc_amounts()[0], self.otc_amounts()[1][k], None)], f"{otc} 11743"))) for k in SHARES[:3]],
            *[(f"otc_sh_{k}", otc, (lambda k=k: (pts(self.otc_shares()[k]), f"{otc} 11743，本專案計算"))) for k in SHARES],
            ("otc_daytrade", otc, lambda: (pts(parse_otc_daytrade(self._csv(OTC_DAYTRADE))), f"{otc} 11627")),
            ("tw_margin", twse, lambda: (pts(self.margin()), f"{twse} MI_MARGN，本專案加總")),
            ("tmf_ls", fut, lambda: (pts(dict([parse_tmf(self._json(f"{TAIFEX_API}/DailyMarketReportFut"), self._inst())])), f"{fut}，本專案計算")),
            ("tx_foreign", fut, lambda: (pts(dict([parse_tx_foreign(self._inst())])), fut)),
        ]
