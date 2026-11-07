"""FRED: the official API (fred/series/observations, JSON) when a key exists, else fredgraph.csv. Flaky: project-named UA through urllib, one request at a time, retries, a bounded total time."""
from __future__ import annotations

import getpass
import io
import json
import os
import subprocess
import sys
import time
import urllib.parse

import pandas as pd

from .base import HONEST_USER_AGENT, FetchResult, SourceAdapter, SourceError, clip_dates, dedupe_rows, http_get

BASE = "https://fred.stlouisfed.org/graph/fredgraph.csv"
API_BASE = "https://api.stlouisfed.org/fred/series/observations"
KEY_ENV = "FRED_API_KEY"
KEYCHAIN_SERVICE = "pbl-fred-api"  # macOS Keychain item holding the key; the owner creates it (docs/data-auto-update.md)
REDACTED = "REDACTED"


def read_api_key() -> str | None:
    """The FRED API key from $FRED_API_KEY, else (macOS) the Keychain item. The value is returned to the adapter only:
    never printed, logged or recorded. No key means the keyless fredgraph.csv path."""
    key = os.environ.get(KEY_ENV, "").strip()
    if key:
        return key
    if sys.platform != "darwin":
        return None
    try:
        done = subprocess.run(
            ["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", os.environ.get("USER") or getpass.getuser(), "-w"],
            capture_output=True, text=True, timeout=10, check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout.strip() or None if done.returncode == 0 else None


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
        self._key_read = False
        self._key: str | None = None

    def _api_key(self) -> str | None:
        if not self._key_read:
            self._key, self._key_read = read_api_key(), True
        return self._key

    def url_for(self, spec: dict) -> str:
        """The URL that is recorded (and shown as the source link): the public fredgraph.csv, never the key."""
        return f"{BASE}?id={spec['symbol']}"

    def fetch(self, spec: dict, start: str, end: str) -> FetchResult:
        if self._deadline is None:
            self._deadline = time.monotonic() + self.budget_s
        key = self._api_key()
        url = self.url_for(spec)
        request_url = f"{API_BASE}?series_id={spec['symbol']}&file_type=json&api_key={urllib.parse.quote(key, safe='')}" if key else url
        try:
            body = http_get(request_url, attempts=self.attempts, timeout=45, backoff_s=5.0, use_urllib=True, deadline=self._deadline, user_agent=HONEST_USER_AGENT)
        except Exception as exc:  # whatever the client raises (even InvalidURL) may quote the URL, so the key is cut out
            message = str(exc)
            for secret in (key, urllib.parse.quote(key, safe="")) if key else ():
                message = message.replace(secret, REDACTED)
            raise SourceError(message) from None
        time.sleep(self.pause_s)
        if key:
            df, missing = parse_fred_json(body, spec["symbol"])
            how = "FRED API(series/observations, JSON) 전체 수신 후 로컬 필터"
        else:
            df, missing = parse_fred_csv(body, spec["symbol"])
            how = "fredgraph.csv 전체 수신 후 로컬 필터"
        # FRED may ignore cosd, so the range is filtered here.
        clipped = clip_dates(df, start, end)
        if clipped.empty:
            raise SourceError(f"FRED {spec['symbol']}: 기간 {start}~{end} 값 없음")
        return FetchResult(clipped, url, f"{how}. 빈 관측치 {missing}건 제외(이월은 정규화 단계).")


def parse_fred_json(body: bytes, symbol: str) -> tuple[pd.DataFrame, int]:
    """fred/series/observations?file_type=json. A "." value is a missing day, dropped like in the CSV."""
    try:
        observations = json.loads(body)["observations"]
        raw = pd.DataFrame({"date": [str(o["date"]) for o in observations], "value": [str(o["value"]) for o in observations]})
    except Exception as exc:
        raise SourceError(f"FRED {symbol}: JSON 응답 형태가 예상과 다름") from exc
    values = pd.to_numeric(raw["value"], errors="coerce")
    df = pd.DataFrame({"date": raw["date"], "value": values})
    missing = int(values.isna().sum())
    return dedupe_rows(df.dropna(subset=["value"]), "value", f"FRED {symbol}"), missing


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
