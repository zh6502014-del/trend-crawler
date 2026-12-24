"""Price metrics, and the entry point for daily prices (Massive free plan)."""
from __future__ import annotations

import datetime as dt

import numpy as np
import pandas as pd

from . import config as cfg


def with_volume(close: pd.Series, volume: pd.Series) -> pd.Series:
    """The clean close series, carrying the matching volumes (shares) in attrs["volume"] for the detail chart."""
    close = pd.to_numeric(close, errors="coerce").dropna()
    close.attrs["volume"] = pd.to_numeric(volume, errors="coerce").reindex(close.index).tolist()
    return close


def series_points(close: pd.Series, days: int = 130) -> list[list]:
    """Last `days` points for the detail chart: [iso day, close, volume]; volume is None when unknown. Pure."""
    vol = close.attrs.get("volume") or [None] * len(close)
    return [[d.date().isoformat(), round(float(c), 4), int(round(v)) if v is not None and v == v else None]
            for (d, c), v in list(zip(close.items(), vol))[-days:]]


def price_metrics(close: pd.Series, volume: pd.Series) -> dict | None:
    """Pure function: one ticker's daily close/volume → metrics. None if there isn't enough history."""
    close = pd.to_numeric(close, errors="coerce").dropna()
    if len(close) < 130:
        return None
    volume = pd.to_numeric(volume, errors="coerce").reindex(close.index)
    last = float(close.iloc[-1])

    def ret(n: int) -> float:
        return last / float(close.iloc[-1 - n]) - 1 if len(close) > n else np.nan

    high = float(close.iloc[-252:].max())
    dv = float((close * volume).iloc[-20:].mean())
    return {
        "price": last,
        "ret_1m": ret(21),
        "ret_3m": ret(63),
        "ret_6m": ret(126),
        "dist_high": last / high - 1,
        "dollar_vol": dv,
        "last_date": pd.Timestamp(close.index[-1]).date(),
    }


def load_prices(tickers: list[str], store=None):
    if cfg.PRICE_SOURCE != "massive":
        raise ValueError("PRICE_SOURCE must be massive")
    from .massive_prices import load_prices as load_massive
    return load_massive(tickers, store)


def validate_asof(as_of):
    age = (dt.datetime.now(dt.timezone.utc).date() - as_of).days
    if not 0 <= age <= cfg.PRICE_MAX_AGE_DAYS:
        raise RuntimeError(f"Price benchmark is stale or in the future: {as_of}")
