"""FRED fredgraph.csv. Flaky: project-named UA through urllib, one request at a time, retries, a bounded total time."""
from __future__ import annotations

import io
import time

import pandas as pd

from .base import HONEST_USER_AGENT, FetchResult, SourceAdapter, SourceError, clip_dates, dedupe_rows, http_get

BASE = "https://fred.stlouisfed.org/graph/fredgraph.csv"


class FredAdapter(SourceAdapter):
    source_id = "fred"
    label = "FRED"
    license = "FRED 이용약관. 원 출처 저작권은 시리즈별 상이"
    full_payload = True  # fredgraph.csv always sends the whole series, so revisions anywhere in it are visible

    def __init__(self, budget_s: float = 180.0, attempts: int = 3, pause_s: float = 1.0):
        self.budget_s = budget_s
        self.attempts = attempts
        self.pause_s = pause_s
        self._deadline: float | None = None

    def url_for(self, spec: dict) -> str:
        return f"{BASE}?id={spec['symbol']}"

    def fetch(self, spec: dict, start: str, end: str) -> FetchResult:
        if self._deadline is None:
            self._deadline = time.monotonic() + self.budget_s
        url = self.url_for(spec)
        body = http_get(url, attempts=self.attempts, timeout=45, backoff_s=5.0, use_urllib=True, deadline=self._deadline, user_agent=HONEST_USER_AGENT)
        time.sleep(self.pause_s)
        df, missing = parse_fred_csv(body, spec["symbol"])
        # FRED may ignore cosd, so the range is filtered here.
        clipped = clip_dates(df, start, end)
        if clipped.empty:
            raise SourceError(f"FRED {spec['symbol']}: 기간 {start}~{end} 값 없음")
        return FetchResult(clipped, url, f"fredgraph.csv 전체 수신 후 로컬 필터. 빈 관측치 {missing}건 제외(이월은 정규화 단계).")


def parse_fred_csv(body: bytes, symbol: str) -> tuple[pd.DataFrame, int]:
    try:
        raw = pd.read_csv(io.BytesIO(body), dtype=str)
    except Exception as exc:
        raise SourceError(f"FRED {symbol}: CSV 파싱 실패") from exc
    if symbol not in raw.columns or raw.shape[1] != 2:
        raise SourceError(f"FRED {symbol}: 예상 밖 응답 (열 {list(raw.columns)[:3]})")
    raw.columns = ["date", "value"]
    values = pd.to_numeric(raw["value"], errors="coerce")
    df = pd.DataFrame({"date": raw["date"].astype(str), "value": values})
    missing = int(values.isna().sum())
    return dedupe_rows(df.dropna(subset=["value"]), "value", f"FRED {symbol}"), missing
