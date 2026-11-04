"""Yahoo v8 chart API. Unofficial, not redistributable (CONTRACT 5)."""
from __future__ import annotations

import datetime as dt
import json
import time
import urllib.parse

import numpy as np
import pandas as pd

from .base import FetchResult, SourceAdapter, SourceError, clip_dates, http_get

BASE = "https://query1.finance.yahoo.com/v8/finance/chart"
LICENSE = "비공식 API. 재배포 권리 없음(로컬 빌드 전용)"
DUPLICATE_CLOSE_TOLERANCE = 1e-6  # relative. Yahoo's values are float32-like, so identical copies can differ by about this.


def _epoch(day: str, add_days: int = 0) -> int:
    date = dt.date.fromisoformat(day) + dt.timedelta(days=add_days)
    return int(dt.datetime(date.year, date.month, date.day, tzinfo=dt.timezone.utc).timestamp())


def chart_url(symbol: str, start: str, end: str) -> str:
    return (
        f"{BASE}/{urllib.parse.quote(symbol)}?period1={_epoch(start)}&period2={_epoch(end, 2)}"
        "&interval=1d&events=div,split,capitalGains&includeAdjustedClose=true"
    )


def parse_chart(body: bytes, symbol: str, complete_through: str | None = None) -> tuple[pd.DataFrame, str]:
    """Rows: date, close (split-adjusted), adjclose (as of this fetch), dividend, capital_gain, split, adj_return, pr_return.

    adj_return and pr_return are ratios inside this one response, so they survive Yahoo's rescaling of adjclose levels.
    Total return is not taken from adjclose: normalize computes it from close and dividends (CONTRACT 3).
    Two different closes for one date mean the source is wrong, as in base.dedupe_rows. Dates after complete_through are
    a session still in progress: its bars change until the close, and they are clipped later anyway.
    """
    try:
        payload = json.loads(body)
    except ValueError as exc:
        raise SourceError(f"Yahoo {symbol}: JSON 아님") from exc
    chart = payload.get("chart") or {}
    if chart.get("error"):
        raise SourceError(f"Yahoo {symbol}: {chart['error']}")
    results = chart.get("result") or []
    if not results or not results[0].get("timestamp"):
        raise SourceError(f"Yahoo {symbol}: 데이터 없음")
    result = results[0]
    tz = result["meta"]["exchangeTimezoneName"]

    def to_date(stamp) -> str:
        return pd.Timestamp(int(stamp), unit="s", tz="UTC").tz_convert(tz).strftime("%Y-%m-%d")

    quote = result["indicators"]["quote"][0]
    adj_block = result["indicators"].get("adjclose") or [{}]
    n = len(result["timestamp"])
    df = pd.DataFrame(
        {
            "date": [to_date(t) for t in result["timestamp"]],
            "close": pd.to_numeric(pd.Series(quote["close"], dtype=object), errors="coerce").astype(float),
            "adjclose": pd.to_numeric(pd.Series(adj_block[0].get("adjclose", [None] * n), dtype=object), errors="coerce").astype(float),
        }
    )
    # Nulls go first: a repeated bar whose last copy has no close must not take the valid copy with it.
    null_rows = int(df["close"].isna().sum())
    df = df.dropna(subset=["close"])
    duplicates = int(df["date"].duplicated().sum())
    repeated = df[df["date"].duplicated(keep=False) & (df["date"] <= (complete_through or "9999-12-31"))]
    if len(repeated):
        spread = repeated.groupby("date")["close"].agg(lambda closes: closes.max() / closes.min() - 1)
        conflicts = spread[spread > DUPLICATE_CLOSE_TOLERANCE]
        if len(conflicts):
            raise SourceError(f"Yahoo {symbol}: 같은 날짜에 다른 종가 {list(conflicts.index)[:5]}")
    df = df.drop_duplicates("date", keep="last").sort_values("date").reset_index(drop=True)

    events = result.get("events") or {}
    for column, key, value in (("dividend", "dividends", "amount"), ("capital_gain", "capitalGains", "amount")):
        amounts = pd.Series(0.0, index=df["date"])
        for event in (events.get(key) or {}).values():
            day = to_date(event["date"])
            if day in amounts.index:
                amounts[day] += float(event[value])
        df[column] = amounts.to_numpy()
    ratios = pd.Series(1.0, index=df["date"])
    for event in (events.get("splits") or {}).values():
        day = to_date(event["date"])
        if day in ratios.index:
            ratios[day] = float(event["numerator"]) / float(event["denominator"])
    df["split"] = ratios.to_numpy()
    df["adj_return"] = df["adjclose"] / df["adjclose"].shift(1) - 1
    df["pr_return"] = df["close"] / df["close"].shift(1) - 1
    note = f"Yahoo v8 chart. 중복 날짜 {duplicates}건 제거, close null {null_rows}행 제외."
    return df, note


class YahooChartAdapter(SourceAdapter):
    source_id = "yahoo"
    label = "Yahoo Finance"
    license = LICENSE
    pause_s = 0.3

    def url_for(self, spec: dict) -> str:
        return f"{BASE}/{urllib.parse.quote(spec['symbol'])}"

    def fetch(self, spec: dict, start: str, end: str) -> FetchResult:
        url = chart_url(spec["symbol"], start, end)
        body = http_get(url, timeout=30)
        time.sleep(self.pause_s)
        df, note = parse_chart(body, spec["symbol"], complete_through=end)
        # Returns were computed before clipping, so the first row inside the window keeps its return when available.
        return FetchResult(clip_dates(df, start, end), url, note)


class YahooValueAdapter(YahooChartAdapter):
    """Yahoo series used as a plain value (^IRX in percent, KRW=X, GC=F): date, value.

    A zero is a real observation for a rate (allowZero) and a bad print for a price.
    """

    def fetch(self, spec: dict, start: str, end: str) -> FetchResult:
        result = super().fetch(spec, start, end)
        df = result.df[["date", "close"]].rename(columns={"close": "value"})
        usable = df["value"] >= 0 if spec.get("allowZero") else df["value"] > 0
        df = df[np.isfinite(df["value"]) & usable].reset_index(drop=True)
        if df.empty:
            raise SourceError(f"Yahoo {spec['symbol']}: 기간 내 값 없음")
        return FetchResult(df, result.url, result.note + " close를 값으로 사용.")
