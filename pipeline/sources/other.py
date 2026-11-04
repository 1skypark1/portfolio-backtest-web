"""Remaining adapters: LBMA third-party mirror, Fed H.10 hist, BLS v1, iShares distributions, monthly gold reference."""
from __future__ import annotations

import datetime as dt
import html
import io
import json
import re

import pandas as pd

from .base import FetchResult, SourceAdapter, SourceError, clip_dates, dedupe_rows, http_get, http_post_json


class GoldMirrorAdapter(SourceAdapter):
    source_id = "lbma_mirror"
    label = "LBMA 금 오후 고시(제3자 미러 forex-centuries)"
    license = "제3자 미러. 라이선스 미확보, 재배포 불가(로컬 빌드 전용)"
    url = "https://raw.githubusercontent.com/unbalancedparentheses/forex-centuries/HEAD/data/sources/lbma/lbma_gold_daily.csv"
    full_payload = True

    def url_for(self, spec: dict) -> str:
        return self.url

    def fetch(self, spec: dict, start: str, end: str) -> FetchResult:
        raw = pd.read_csv(io.BytesIO(http_get(self.url)))
        if not {"date", "gold_pm_usd"} <= set(raw.columns):
            raise SourceError(f"금 미러: 예상 밖 열 {list(raw.columns)[:4]}")
        df = pd.DataFrame({"date": raw["date"].astype(str), "value": pd.to_numeric(raw["gold_pm_usd"], errors="coerce")})
        df = dedupe_rows(df[df["value"] > 0].sort_values("date"), "value", "금 미러")
        clipped = clip_dates(df, start, end)
        if clipped.empty:
            raise SourceError("금 미러: 기간 내 값 없음")
        return FetchResult(clipped, self.url, "gold_pm_usd 열 사용. 런던 고시 없는 날은 행 없음(이월은 정규화 단계).")


class FedH10Adapter(SourceAdapter):
    source_id = "fed_h10"
    label = "Fed H.10 hist"
    license = "미 연방준비제도 공개 자료"
    full_payload = True

    def url_for(self, spec: dict) -> str:
        return f"https://www.federalreserve.gov/releases/h10/hist/{spec['symbol']}.txt"

    def fetch(self, spec: dict, start: str, end: str) -> FetchResult:
        url = self.url_for(spec)
        df = parse_h10(http_get(url))
        clipped = clip_dates(df, start, end)
        if clipped.empty:
            raise SourceError(f"H.10 {spec['symbol']}: 기간 내 값 없음")
        return FetchResult(clipped, url, f"고정폭 텍스트 파싱. 파일 마지막 관측 {df['date'].max()}.")


def parse_h10(body: bytes) -> pd.DataFrame:
    rows = []
    for line in body.decode("latin1").splitlines():
        match = re.match(r"\s*(\d{1,2}-[A-Za-z]{3}-\d{2})\s+([0-9.]+)\s*$", line)
        if match:
            day = dt.datetime.strptime(match.group(1), "%d-%b-%y").date().isoformat()
            rows.append((day, float(match.group(2))))
    if not rows:
        raise SourceError("H.10: 관측치 행을 찾지 못함")
    return dedupe_rows(pd.DataFrame(rows, columns=["date", "value"]).sort_values("date"), "value", "H.10")


class BlsAdapter(SourceAdapter):
    source_id = "bls"
    label = "BLS"
    license = "미 노동통계국 공개 자료"
    base = "https://api.bls.gov/publicAPI/v1/timeseries/data"
    years_per_request = 10

    def url_for(self, spec: dict) -> str:
        return f"{self.base}/{spec['symbol']}"

    def fetch(self, spec: dict, start: str, end: str) -> FetchResult:
        first, last = int(start[:4]), int(end[:4])
        rows = []
        for year in range(first, last + 1, self.years_per_request):
            # The v1 GET form ignores startyear/endyear and always answers with the latest three years; POST honours them.
            body = {"seriesid": [spec["symbol"]], "startyear": str(year), "endyear": str(min(year + self.years_per_request - 1, last))}
            try:
                payload = json.loads(http_post_json(self.base, body))
            except ValueError as exc:
                raise SourceError(f"BLS {spec['symbol']}: JSON 아님") from exc
            if payload.get("status") != "REQUEST_SUCCEEDED":
                raise SourceError(f"BLS {spec['symbol']}: {payload.get('status')} {payload.get('message')}")
            for series in payload["Results"]["series"]:
                for item in series["data"]:
                    if item["period"].startswith("M") and item["period"] != "M13" and item["value"] not in ("-", ""):
                        rows.append((f"{item['year']}-{item['period'][1:]}-01", float(item["value"])))
        if not rows:
            raise SourceError(f"BLS {spec['symbol']}: 값 없음")
        df = dedupe_rows(pd.DataFrame(rows, columns=["date", "value"]).sort_values("date"), "value", f"BLS {spec['symbol']}")
        return FetchResult(df, self.url_for(spec), "v1 API POST, 요청당 10년. 비계절조정 지수.")


class ISharesDistributionsAdapter(SourceAdapter):
    """Ex-dates and amounts embedded in the iShares product page. Fills dividends that Yahoo has not recorded yet."""

    source_id = "ishares"
    label = "iShares 제품 페이지 분배 공시"
    license = "BlackRock 웹페이지. 재배포 권리 미확인(로컬 빌드 전용)"
    full_payload = True

    def url_for(self, spec: dict) -> str:
        return spec["url"]

    def fetch(self, spec: dict, start: str, end: str) -> FetchResult:
        df = parse_ishares_distributions(http_get(spec["url"]))
        return FetchResult(clip_dates(df, start, end), spec["url"], "페이지 내 performance.distributions 표의 exDate·totalDistribution.")


def parse_ishares_distributions(body: bytes) -> pd.DataFrame:
    text = html.unescape(body.decode("utf-8", "replace"))

    def column(name: str) -> list[str]:
        match = re.search(rf'"{name}":\{{"name":"{name}".*?"value":\[(.*?)\]', text, flags=re.S)
        if not match:
            raise SourceError(f"iShares: {name} 표를 찾지 못함")
        return [cell.strip().strip('"') for cell in match.group(1).split(",") if cell.strip()]

    ex_dates, amounts = column("exDate"), column("totalDistribution")
    if not ex_dates or len(ex_dates) != len(amounts):
        raise SourceError(f"iShares: exDate {len(ex_dates)}행과 totalDistribution {len(amounts)}행 불일치")
    df = pd.DataFrame(
        {
            "date": [f"{d[:4]}-{d[4:6]}-{d[6:8]}" for d in ex_dates],
            "amount": pd.to_numeric(pd.Series(amounts), errors="coerce"),
        }
    )
    df = df.dropna()
    return df[df["amount"] > 0].sort_values("date").reset_index(drop=True)


class MonthlyGoldCsvAdapter(SourceAdapter):
    """Monthly gold price used only to cross-check the daily mirror, including Jan-Aug 2000 where GC=F has no data."""

    source_id = "datasets_gold"
    label = "datasets/gold-prices 월간 금값"
    license = "제3자 데이터셋. 교차검증에만 사용"
    url = "https://raw.githubusercontent.com/datasets/gold-prices/main/data/monthly.csv"
    full_payload = True

    def url_for(self, spec: dict) -> str:
        return self.url

    def fetch(self, spec: dict, start: str, end: str) -> FetchResult:
        raw = pd.read_csv(io.BytesIO(http_get(self.url)))
        if not {"Date", "Price"} <= set(raw.columns):
            raise SourceError(f"월간 금값: 예상 밖 열 {list(raw.columns)[:3]}")
        df = pd.DataFrame({"date": raw["Date"].astype(str).str[:7] + "-01", "value": pd.to_numeric(raw["Price"], errors="coerce")})
        return FetchResult(clip_dates(df.dropna(), start, end), self.url, "월 평균가. 일간 체인에는 쓰지 않는다.")
