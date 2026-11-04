"""Chain construction: splices by returns, never by price level (CONTRACT 2)."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .normalize import Bundle


def qld_synthetic_returns(underlying: np.ndarray, risk_free: np.ndarray, params: dict) -> np.ndarray:
    """r = L*(r_u + spread/N) - m*rf - fee/N, applied every day. NaN in either input stays NaN."""
    n = params["tradingDaysPerYear"]
    spread = params["underlyingSpreadPctPerYear"] / 100.0 / n
    fee = params["expensePctPerYear"] / 100.0 / n
    return params["leverage"] * (underlying + spread) - params["financingMultiple"] * risk_free - fee


def gold_spot_less_fee(gold: np.ndarray, params: dict) -> np.ndarray:
    return gold - params["feePctPerYear"] / 100.0 / params["tradingDaysPerYear"]


@dataclass
class ChainPiece:
    """One chain segment: its full-calendar return series and the slice of it that the chain uses."""

    start: int
    end: int
    returns: np.ndarray
    yields: np.ndarray
    level: str
    source_id: str
    source_label: str
    note: str | None
    stale_mask: np.ndarray | None = None


@dataclass
class AssetBuild:
    asset_id: str
    returns: np.ndarray
    yields: np.ndarray
    pieces: list[ChainPiece] = field(default_factory=list)
    actual_from: str | None = None

    def segments(self, dates: list[str]) -> list[dict]:
        out = []
        for piece in self.pieces:
            segment = {
                "start": dates[piece.start], "end": dates[piece.end], "level": piece.level,
                "sourceId": piece.source_id, "sourceLabel": piece.source_label,
            }
            if piece.note:
                segment["note"] = piece.note
            if piece.stale_mask is not None:
                # returns[0] is always null, so the first date is not a carried return even if its level is carried.
                stale = int(piece.stale_mask[max(piece.start, 1): piece.end + 1].sum())
                if stale:
                    segment["staleDays"] = stale
            out.append(segment)
        return out


def _record_note(series_id: str, first: str, last: str, bundle: Bundle) -> str:
    """Says which days of this segment use an issuer record instead of Yahoo's, so the choice stays visible downstream."""
    parts = []
    for fix in bundle.corrections.get(series_id) or []:
        if fix["status"] == "applied" and first <= fix["date"] <= last:
            verb = "Yahoo에 없는 분배 추가" if fix["action"] == "add" else "Yahoo의 허위 분배 제거"
            parts.append(f"{fix['date']} {verb} ${float(fix['amount']):g}")
    if parts:
        parts = ["발행사 공시로 분배 기록 정정: " + "; ".join(parts) + "."]
    applied = [a["date"] for a in bundle.supplements.get(series_id) or [] if first <= a["date"] <= last]
    if applied:
        parts.append(f"Yahoo 미반영 분배금을 발행사 공시로 보완한 날: {', '.join(applied)}.")
    return " ".join(parts)


def _piece_series(segment: dict, bundle: Bundle, start: int, end: int) -> dict:
    n = len(bundle.dates)
    no_yield = np.full(n, np.nan)
    kind = segment["kind"]
    params = bundle.registry["parameters"]
    if kind == "series":
        series_id = segment["series"]
        frame = bundle.etf[series_id]
        note = " ".join(part for part in (segment.get("note"), _record_note(series_id, bundle.dates[start], bundle.dates[end], bundle)) if part) or None
        return {
            "returns": frame["tr"].to_numpy(dtype=float), "yields": frame["y"].to_numpy(dtype=float),
            "level": segment["level"], "source_id": bundle.source_id(series_id),
            "source_label": f"{segment.get('labelPrefix', '')}{bundle.primary(series_id)[0]['label']} 총수익(종가+분배금)", "note": note,
        }
    if kind == "tbill":
        return {
            "returns": bundle.tbill.copy(), "yields": bundle.tbill.copy(), "level": segment["level"],
            "source_id": bundle.source_id("TBILL3M"), "source_label": f"3개월 T-bill 합성: {bundle.source_label('TBILL3M')}",
            "note": segment.get("note"),
        }
    if kind == "qld_synthetic":
        config = params["qldSynthetic"]
        underlying = bundle.etf[config["underlying"]]["tr"].to_numpy(dtype=float)
        return {
            "returns": qld_synthetic_returns(underlying, bundle.tbill, config), "yields": no_yield, "level": segment["level"],
            "source_id": "synthetic:qld_daily_2x",
            "source_label": f"합성 2배 {config['underlying']} ({bundle.primary(config['underlying'])[0]['label']}, 무위험 {bundle.source_id('TBILL3M')})",
            "note": segment.get("note"),
        }
    if kind == "gold_spot":
        entry = bundle.primary("GOLD")[0]
        base = f"첫 수익률({bundle.dates[1]})의 기준 고시는 {bundle.gold_base_fix}이다." if bundle.gold_base_fix else None
        return {
            "returns": gold_spot_less_fee(bundle.gold, params["goldSpot"]), "yields": no_yield,
            "level": entry.get("level", "OFFICIAL_INDEX"), "source_id": bundle.source_id("GOLD"),
            "source_label": f"{entry['label']} − {params['goldSpot']['feePctPerYear']}%/252",
            "note": " ".join(part for part in (segment.get("note"), base) if part) or None, "stale_mask": bundle.gold_stale,
        }
    raise ValueError(f"알 수 없는 세그먼트 종류 {kind}")


def build_asset(asset_id: str, asset: dict, bundle: Bundle) -> AssetBuild:
    dates = bundle.dates
    n = len(dates)
    position = {day: i for i, day in enumerate(dates)}
    returns = np.full(n, np.nan)
    yields = np.full(n, np.nan)
    build = AssetBuild(asset_id, returns, yields)
    start = 0
    chain = asset["chain"]
    for k, segment in enumerate(chain):
        end = n - 1 if k == len(chain) - 1 else position[segment["end"]]
        series = _piece_series(segment, bundle, start, end)
        returns[start: end + 1] = series["returns"][start: end + 1]
        yields[start: end + 1] = series["yields"][start: end + 1]
        build.pieces.append(ChainPiece(start=start, end=end, **series))
        start = end + 1
    returns[0] = np.nan  # returns[0] is always null: dates[0] has no previous close inside the dataset
    yields[0] = np.nan
    build.actual_from = asset["actualFrom"]
    return build


def build_assets(bundle: Bundle) -> dict[str, AssetBuild]:
    return {asset_id: build_asset(asset_id, asset, bundle) for asset_id, asset in bundle.registry["assets"].items()}
