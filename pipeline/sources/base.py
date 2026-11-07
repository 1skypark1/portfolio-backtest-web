"""Common source adapter interface. Adapters never bypass bot detection: a block is a SourceError."""
from __future__ import annotations

import time
import urllib.error
import urllib.request
from abc import ABC, abstractmethod
from dataclasses import dataclass

import pandas as pd
import requests

USER_AGENT = "Mozilla/5.0"
# FRED times out on the generic browser string above, so its requests name the project instead (friction log F28).
HONEST_USER_AGENT = "portfolio-backtest-lab/1.0"
REQUEST_TIMEOUT_S = 45


class SourceError(RuntimeError):
    """The source could not supply usable data. The caller moves to the next source in priority order."""


@dataclass
class FetchResult:
    df: pd.DataFrame
    url: str
    note: str = ""


class SourceAdapter(ABC):
    source_id: str
    label: str
    license: str
    # The source only serves its whole table, so every run can compare all of history instead of a tail (CONTRACT 7).
    full_payload: bool = False

    @abstractmethod
    def fetch(self, spec: dict, start: str, end: str) -> FetchResult:
        """Return rows for spec["symbol"] with start <= date <= end, or raise SourceError."""

    def label_for(self, spec: dict) -> str:
        return f"{self.label} {spec['symbol']}"

    def url_for(self, spec: dict) -> str:
        return ""


def http_get(
    url: str,
    attempts: int = 3,
    timeout: float = REQUEST_TIMEOUT_S,
    backoff_s: float = 3.0,
    use_urllib: bool = False,
    deadline: float | None = None,
    user_agent: str = USER_AGENT,
) -> bytes:
    """GET one URL at a time with retries and backoff. deadline (time.monotonic) bounds the total time."""
    last_error: Exception | None = None
    for attempt in range(attempts):
        if deadline is not None and time.monotonic() >= deadline:
            last_error = last_error or TimeoutError("시간 예산 소진")
            break
        limit = timeout if deadline is None else max(1.0, min(timeout, deadline - time.monotonic()))
        try:
            if use_urllib:
                request = urllib.request.Request(url, headers={"User-Agent": user_agent})
                with urllib.request.urlopen(request, timeout=limit) as response:
                    return response.read()
            response = requests.get(url, headers={"User-Agent": user_agent}, timeout=limit)
            response.raise_for_status()
            return response.content
        except (urllib.error.URLError, requests.RequestException, TimeoutError, OSError) as exc:
            last_error = exc
            if attempt + 1 < attempts:
                time.sleep(backoff_s * (attempt + 1))
    raise SourceError(f"{url}: {last_error!r}")


def http_post_json(url: str, payload: dict, attempts: int = 3, timeout: float = REQUEST_TIMEOUT_S, backoff_s: float = 3.0) -> bytes:
    """POST a JSON body with the same retry rules as http_get."""
    last_error: Exception | None = None
    for attempt in range(attempts):
        try:
            response = requests.post(url, json=payload, headers={"User-Agent": USER_AGENT}, timeout=timeout)
            response.raise_for_status()
            return response.content
        except (requests.RequestException, TimeoutError, OSError) as exc:
            last_error = exc
            if attempt + 1 < attempts:
                time.sleep(backoff_s * (attempt + 1))
    raise SourceError(f"{url}: {last_error!r}")


def dedupe_rows(df: pd.DataFrame, value_column: str, label: str) -> pd.DataFrame:
    """Identical repeats are harmless. Two different values for one date mean the source is wrong, so it fails."""
    repeated = df[df["date"].duplicated(keep=False)]
    conflicts = repeated.groupby("date")[value_column].nunique()
    conflicts = conflicts[conflicts > 1]
    if len(conflicts):
        raise SourceError(f"{label}: 같은 날짜에 다른 값 {list(conflicts.index)[:5]}")
    return df.drop_duplicates("date", keep="last").reset_index(drop=True)


def clip_dates(df: pd.DataFrame, start: str, end: str) -> pd.DataFrame:
    return df[(df["date"] >= start) & (df["date"] <= end)].reset_index(drop=True)
