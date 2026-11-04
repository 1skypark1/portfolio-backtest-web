"""Overlap reports: how far each proxy segment sits from the product that replaces it. Measured only, never fitted."""
from __future__ import annotations

import numpy as np

from .normalize import Bundle
from .proxies import AssetBuild

TRADING_DAYS = 252


def overlap_report(asset_id: str, proxy_label: str, dates: list[str], actual: np.ndarray, proxy: np.ndarray, first_index: int) -> dict | None:
    mask = np.isfinite(actual) & np.isfinite(proxy)
    mask[:first_index] = False
    if mask.sum() < 2:
        return None
    a, p = actual[mask], proxy[mask]
    used_dates = np.array(dates)[mask]
    days = int(mask.sum())
    growth_a, growth_p = np.prod(1 + a), np.prod(1 + p)
    if growth_a <= 0 or growth_p <= 0:
        raise ValueError(f"{asset_id}: 중첩 구간 누적 성장률이 0 이하(실제 {growth_a:.4g}, 대체 {growth_p:.4g}). 입력 수익률에 -100% 아래 값이 있다")
    cagr_a = growth_a ** (TRADING_DAYS / days) - 1
    cagr_p = growth_p ** (TRADING_DAYS / days) - 1
    by_year = []
    years = np.array([d[:4] for d in used_dates])
    for year in sorted(set(years)):
        chosen = years == year
        by_year.append({
            "year": int(year),
            "actualPct": round(float((np.prod(1 + a[chosen]) - 1) * 100), 4),
            "proxyPct": round(float((np.prod(1 + p[chosen]) - 1) * 100), 4),
        })
    return {
        "assetId": asset_id,
        "proxyLabel": proxy_label,
        "start": str(used_dates[0]),
        "end": str(used_dates[-1]),
        "days": days,
        "annualizedTrackingErrorPct": round(float(np.std(a - p, ddof=1) * np.sqrt(TRADING_DAYS) * 100), 4),
        "annualizedReturnGapPct": round(float((cagr_a - cagr_p) * 100), 4),
        "correlation": round(float(np.corrcoef(a, p)[0, 1]), 6),
        "byYear": by_year,
    }


def build_overlap_reports(bundle: Bundle, assets: dict[str, AssetBuild]) -> list[dict]:
    reports = []
    seen: set[tuple[str, str]] = set()
    for asset_id, asset in assets.items():
        for earlier, later in zip(asset.pieces, asset.pieces[1:]):
            pair = (later.source_id, earlier.source_id)
            # A series split only for disclosure (VDIGX) overlaps with itself, which measures nothing.
            if pair in seen or later.source_id == earlier.source_id:
                continue
            seen.add(pair)
            label = f"{later.source_id} 대 {earlier.source_label}"
            report = overlap_report(asset_id, label, bundle.dates, later.returns, earlier.returns, later.start)
            if report:
                reports.append(report)
    return reports
