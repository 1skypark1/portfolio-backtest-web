"""public/data/manifest.json and dataset.json, built from data/normalized (CONTRACT 3)."""
from __future__ import annotations

import json

import numpy as np
import pandas as pd

from .config import Layout
from .io_utils import atomic_write_json

RETURN_DECIMALS = 8
# Sources that fed a check or a correction rather than a return series say so in the manifest.
ROLE_LABELS = {"crossCheck": " (교차검증 전용)", "index_cross_check": " (교차검증 전용)", "gold_daily": " (교차검증 전용)", "gold_monthly": " (교차검증 전용)", "supplement": " (Yahoo 미반영 분배금 보완용)"}


def clean(value) -> float | None:
    """NaN becomes null, never 0. Adding 0.0 turns -0.0 into 0.0."""
    if value is None or not np.isfinite(value):
        return None
    return round(float(value), RETURN_DECIMALS) + 0.0


def clean_list(values) -> list:
    return [clean(v) for v in values]


def _segments_for(frame: pd.DataFrame) -> list[dict]:
    out = []
    for row in frame.to_dict("records"):
        segment = {k: row[k] for k in ("start", "end", "level", "sourceId", "sourceLabel")}
        if isinstance(row.get("note"), str) and row["note"]:
            segment["note"] = row["note"]
        if row.get("staleDays") and not pd.isna(row["staleDays"]):
            segment["staleDays"] = int(row["staleDays"])
        out.append(segment)
    return out


def build_dataset(layout: Layout, registry: dict, used: dict, generated_at: str) -> dict:
    normalized = layout.normalized_dir
    returns = pd.read_parquet(normalized / "returns.parquet")
    dates = returns["date"].tolist()
    position = {d: i for i, d in enumerate(dates)}
    distributions = pd.read_parquet(normalized / "distributions.parquet")
    segments = pd.read_parquet(normalized / "segments.parquet")
    assets = {}
    for asset_id, asset in registry["assets"].items():
        mine = distributions[distributions["asset"] == asset_id]
        kept = [(position[d], clean(y)) for d, y in zip(mine["date"], mine["y"])]
        kept = [(i, y) for i, y in kept if y is not None and y != 0]
        assets[asset_id] = {
            "returns": clean_list(returns[asset_id]),
            "distributions": {"i": [i for i, _ in kept], "y": [y for _, y in kept]},
            "segments": _segments_for(segments[segments["asset"] == asset_id]),
            "actualFrom": asset["actualFrom"],
        }
    riskfree = pd.read_parquet(normalized / "riskfree.parquet")
    fx = pd.read_parquet(normalized / "fx.parquet")
    cpi = pd.read_parquet(normalized / "cpi.parquet")
    side = pd.read_parquet(normalized / "side_meta.parquet").set_index("key")["value"]
    return {
        "schemaVersion": 1,
        "generatedAt": generated_at,
        "dates": dates,
        "assets": assets,
        "riskFree": {"returns": clean_list(riskfree["return"]), "sourceId": side["riskfree_source_id"], "sourceLabel": side["riskfree_source_label"]},
        "fx": {"usdkrw": [None if not np.isfinite(v) else round(float(v), 4) for v in fx["usdkrw"]], "sourceLabel": side["fx_source_label"]},
        "cpi": {"months": cpi["month"].tolist(), "values": [float(v) for v in cpi["value"]], "sourceLabel": side["cpi_source_label"], "seasonallyAdjusted": side["cpi_seasonally_adjusted"] == "true"},
    }


def _direction_text(report: dict | None) -> str:
    """The overlap's measured direction in words, so the disclosure cannot drift from the data."""
    if not report:
        return ""
    years = report["byYear"]
    lower = sum(1 for y in years if y["actualPct"] < y["proxyPct"])
    text = (f"중첩 구간({report['start']}~{report['end']})에서 실제가 합성보다 낮은 해 {lower}/{len(years)}개, "
            f"연환산 수익률 차(실제−합성) {report['annualizedReturnGapPct']:+.2f}%p.")
    if lower >= 0.8 * len(years) and report["annualizedReturnGapPct"] < 0:
        text += " 한쪽으로 치우친 오차이므로 실제 상품 이전 합성 구간의 결과는 낙관적일 가능성이 높다."
    return text


def _tracking_note(asset: dict, registry: dict, index_tracking: dict) -> str:
    """Days a chain's close strayed from its index, from the check that found them, so the note cannot drift from the data."""
    parts, start = [], ""
    for segment in asset["chain"]:
        series_id = segment.get("series") or (registry["parameters"]["qldSynthetic"]["underlying"] if segment["kind"] == "qld_synthetic" else None)
        end = segment.get("end", "9999-12-31")
        found = index_tracking.get(series_id) if series_id else None
        days = [d for d in found["flaggedDays"] if start <= d <= end] if found else []
        if days:
            years = ", ".join(f"{year}년 {sum(d[:4] == year for d in days)}일" for year in sorted({d[:4] for d in days}))
            parts.append(f"{series_id} 종가가 {found['symbol']} 대비 21일 중앙값에서 {found['thresholdPct']:g}% 넘게 벗어난 날 {len(days)}일({years}: {', '.join(days[:6])}{' 등' if len(days) > 6 else ''}). "
                         "Yahoo 종가 그대로이며 어느 값이 맞는지 확인하지 못했다.")
        start = end
    return " ".join(parts)


def _asset_meta(asset_id: str, asset: dict, registry: dict, chain_sources: list[str], overlap_reports: list[dict], index_tracking: dict) -> dict:
    meta = {
        "id": asset_id,
        "ticker": asset["ticker"],
        "nameKo": asset["nameKo"],
        "displayName": asset["displayName"],
        "index": asset["index"],
        "productType": asset["productType"],
        "expenseRatioPct": asset["expenseRatioPct"],
        "inceptionDate": asset["inceptionDate"],
        "provider": asset["provider"],
        "dataSources": chain_sources,
        "selectable": asset["selectable"],
    }
    notes = [asset.get("note"), _tracking_note(asset, registry, index_tracking)]
    if any(seg["kind"] == "qld_synthetic" for seg in asset["chain"]):
        notes.append(_direction_text(next((r for r in overlap_reports if r["assetId"] == asset_id), None)))
    if not asset["expenseRatio"]["verified"]:
        notes.append(f"보수 {asset['expenseRatioPct']}%는 발행사 페이지에서 확인하지 못한 미검증 값.")
    elif asset["expenseRatio"].get("note"):
        notes.append(f"보수: {asset['expenseRatio']['note'].rstrip('.')}.")
    text = " ".join(n for n in notes if n)
    if text:
        meta["note"] = text
    return meta


def _year_span(years: list[int]) -> str:
    """2000, 2001, 2002, 2005 -> 2000~2002, 2005."""
    spans: list[list[int]] = []
    for year in sorted(years):
        if spans and year == spans[-1][1] + 1:
            spans[-1][1] = year
        else:
            spans.append([year, year])
    return ", ".join(f"{a}~{b}" if a != b else str(a) for a, b in spans) or "없음"


def _verification_coverage(layout: Layout, registry: dict, used: dict) -> dict:
    """Which complete calendar years each product was compared with issuer figures, and which it was not."""
    path = layout.verification_dir / "published_returns.json"
    published = json.loads(path.read_text(encoding="utf-8"))["assets"] if path.exists() else {}
    parts = []
    for series_id, cfg in registry["series"].items():
        if cfg["kind"] != "etf":
            continue
        entry = next((e for e in used["series"].get(series_id, []) if e["role"] == "primary"), None)
        if entry is None:
            continue
        first = max(int(entry["firstDate"][:4]) + (0 if entry["firstDate"][5:] <= "01-05" else 1), int(registry["firstDate"][:4]))
        last = int(entry["lastDate"][:4]) - 1
        checked = sorted(int(y) for y in published.get(series_id, {}).get("returnsPct", {}))
        missing = [y for y in range(first, last + 1) if y not in checked]
        parts.append(f"{series_id}: 대조 {_year_span(checked)}, 미대조 {_year_span(missing)}")
    return {"label": "발행사 공시 대조 범위", "value": "; ".join(parts),
            "note": "달력연도 총수익률을 발행사 공시와 비교한 연도와 비교하지 못한 연도다. 미대조 연도는 이력 보호와 같은 노출 상품 대조만 받는다."}


def _assumptions(registry: dict, used: dict, side: pd.Series, overlap_reports: list[dict], layout: Layout) -> dict:
    params = registry["parameters"]
    qld = params["qldSynthetic"]
    gold = params["goldSpot"]
    tbill = params["tbill"]
    fred = [a for a in used.get("attempts", []) if a["adapter"] == "fred"]
    fred_ok = sorted({a["symbol"] for a in fred if a["ok"]})
    fred_bad = sorted({a["symbol"] for a in fred if not a["ok"]})
    supplements = {k: v for k, v in used.get("supplementsApplied", {}).items() if v}
    corrections = [
        f"{series} {fix['date']} {'추가' if fix['action'] == 'add' else '제거'} ${float(fix['amount']):g}: {fix['source']}. {fix['basis']}"
        for series, fixes in used.get("correctionsApplied", {}).items() for fix in fixes if fix["status"] == "applied"
    ]
    qld_report = next((r for r in overlap_reports if r["assetId"] == "QLD"), None)
    refresh = used.get("historyRefresh", {})
    restated = used.get("restatements", {})
    return {
        "splice": {"label": "연결 규칙", "value": "수익률 기준 연결. actualFrom 당일은 대체 수익률, 다음 거래일부터 실제 수익률", "note": "가격 레벨을 잇지 않는다."},
        "qldSynthetic": {
            "label": "QLD 합성 식",
            "value": f"r = {qld['leverage']}·(r_{qld['underlying']} + {qld['underlyingSpreadPctPerYear']}%/{qld['tradingDaysPerYear']}) − {qld['financingMultiple']}·rf_t − {qld['expensePctPerYear']}%/{qld['tradingDaysPerYear']}",
            "note": " ".join(part for part in ("일간 복리. 파라미터는 고정값이고 중첩 구간에 적합하지 않으며, 오차는 측정만 한다.", _direction_text(qld_report)) if part),
        },
        "tbill": {
            "label": "T-bill 환산",
            "value": f"P = 1 − d·{tbill['maturityDays']}/{tbill['dayCountBasis']}, r_t = (1/P)^(Δ달력일/{tbill['maturityDays']}) − 1",
            "note": f"d는 전일까지 관측된 최신 값(당일 값 사용 금지). 결측은 최대 {registry['maxCarrySessions']}영업일 이월(^IRX 대체 시 해당 소스 설정값까지), 초과 시 null. 금리 수준의 이자만 반영하고 만기 수익률 변동에 따른 가격 손익은 뺀 값이라 금리가 크게 움직인 해에는 실제 T-bill 총수익과 차이가 난다. 할인율이 음수이면 수익률과 분배 y도 음수다. 소스: {side['riskfree_source_label']}",
        },
        "goldSpot": {"label": "금 현물 구간", "value": f"런던 금 오후 고시 수익률 − {gold['feePctPerYear']}%/{gold['tradingDaysPerYear']}", "note": f"소스: {side['gold_source_label']}. {side['gold_base_note']}제3자 미러이며 라이선스 미확보. 공개 배포 금지."},
        "goldTiming": {"label": "금 고시 시차", "value": "런던 15:00 오후 고시 vs NYSE 16:00(뉴욕) 종가", "note": "고시는 NYSE 종가보다 약 6시간 앞서 잡히므로 일간 수익률이 어긋난다. 실제 GLD 중첩 구간의 추적오차가 크게 나오는 주된 이유다. 고시 없는 NYSE 거래일은 직전 값을 이월해 벤치마크 수익률이 0이고 그 날 수익률은 일간 보수 차감분뿐이다. 일수는 세그먼트 staleDays에 있으며 returns[0]은 null이라 세지 않는다. 2004-11-18 연결일에는 런던 고시와 GLD 종가 사이의 움직임이 한 번 빠진다."},
        "fx": {"label": "원/달러 환율", "value": side["fx_source_label"], "note": f"결측은 최대 {registry['maxCarrySessions']}영업일 이월, 이후 null. {_fx_timing_note(registry, used)}"},
        "cpi": {"label": "CPI", "value": side["cpi_source_label"], "note": ("계절조정" if side["cpi_seasonally_adjusted"] == "true" else "비계절조정") + " 지수. 2025-10은 미국 셧다운으로 발표되지 않아 빠져 있으며 채우지 않는다. 그 달 거래일의 디플레이트는 직전 달 값 + 경고(CONTRACT 4). 계절조정과 비계절조정 수준을 이어 붙이지 않는다."},
        "fredStatus": {"label": "FRED 수집 상태", "value": f"성공 {fred_ok or '없음'}, 실패 {fred_bad or '없음'}"},
        "totalReturn": {
            "label": "총수익 계산",
            "value": "1+r = (close_t + D_t) / close_{t−1}, y = D_t / close_t",
            "note": "분할조정 종가와 분배금으로 계산하며 분배금은 분배락일 종가에 재투자한다. Yahoo adjclose는 교차검증에만 쓴다.",
        },
        "distributionSupplement": {
            "label": "분배금 보완",
            "value": json.dumps(supplements, ensure_ascii=False) if supplements else "없음",
            "note": "Yahoo가 아직 기록하지 않은 분배금만 발행사 공시로 보완한다. Yahoo가 기록하면 재작성 감지로 전체 재수신한다.",
        },
        "distributionCorrections": {
            "label": "분배 기록 정정",
            "value": f"{len(corrections)}건" if corrections else "없음",
            "note": " | ".join(corrections) if corrections else "Yahoo 분배 기록을 고친 날 없음.",
        },
        "historyRefresh": {
            "label": "이력 대조",
            "value": f"마지막 전체 대조 {refresh.get('lastFullCompare', '기록 없음')}",
            "note": f"이번 실행에서 원본 정정이 감지된 시계열: {restated or '없음'}. 증분 실행도 주기적으로 전체 이력을 받아 저장본과 비교한다.",
        },
        "verificationCoverage": _verification_coverage(layout, registry, used),
    }


def _fx_timing_note(registry: dict, used: dict) -> str:
    """KRW=X is about a session behind DEXKOUS, so which source is live changes what a KRW-basis return means (CONTRACT 2)."""
    spec = next((s for s in registry["series"]["USDKRW"]["sources"] if s.get("dateShiftRows")), None)
    if spec is None:
        return ""
    entries = [e for e in used["series"].get("USDKRW", []) if e["role"] == "primary"]
    live = next((e for e in entries if e["symbol"] == spec["symbol"]), None)
    text = (f"FRED DEXKOUS는 뉴욕 정오 환율이다. Yahoo {spec['symbol']}는 일간 변화가 DEXKOUS보다 약 한 거래일 늦게 나타나(2011년 이후 측정) 대체 소스로 쓸 때 행을 {spec['dateShiftRows']}칸 앞당겨 정렬한다. 정렬해도 같은 값은 아니다.")
    if live:
        text += f" 주의: 지금 {live['usedFirst']}~{live['usedLast']} 환율이 이 대체 소스에서 왔다. 다음 실행에서 FRED 값이 오면 교체된다."
    return text


def _chain_source_ids(asset: dict, registry: dict, used: dict, segments: pd.DataFrame, asset_id: str) -> list[str]:
    """Every source that fed this asset, including computed-segment inputs and issuer records that replaced a feed value."""
    ids: list[str] = []
    mine = segments[segments["asset"] == asset_id]
    for source_id in mine["sourceId"]:
        ids += str(source_id).split("+")
    primaries = lambda series_id: [e["sourceId"] for e in used["series"].get(series_id, []) if e["role"] == "primary"]  # noqa: E731
    for seg in asset["chain"]:
        if seg["kind"] == "qld_synthetic":
            ids += primaries(registry["parameters"]["qldSynthetic"]["underlying"]) + primaries("TBILL3M")
    start = ""
    for seg in asset["chain"]:
        end = seg.get("end", "9999-12-31")
        applied = used.get("supplementsApplied", {}).get(seg.get("series"), [])
        if any(start < row["date"] <= end for row in applied):
            ids += [e["sourceId"] for e in used["series"].get(seg["series"], []) if e["role"] == "supplement"]
        start = end
    return list(dict.fromkeys(ids))


def build_manifest(layout: Layout, registry: dict, used: dict, overlap_reports: list[dict], index_tracking: dict, validation: dict, dates: list[str], generated_at: str) -> dict:
    segments = pd.read_parquet(layout.normalized_dir / "segments.parquet")
    side = pd.read_parquet(layout.normalized_dir / "side_meta.parquet").set_index("key")["value"]
    assets = {}
    for asset_id, asset in registry["assets"].items():
        assets[asset_id] = _asset_meta(asset_id, asset, registry, _chain_source_ids(asset, registry, used, segments, asset_id), overlap_reports, index_tracking)
    sources, seen = [], set()
    for entries in used["series"].values():
        for entry in entries:
            if entry["sourceId"] in seen:
                continue
            seen.add(entry["sourceId"])
            purpose = ROLE_LABELS.get(entry["role"], "")
            sources.append({"id": entry["sourceId"], "label": entry["label"] + purpose, "url": entry["url"], "retrievedAt": entry["retrievedAt"], "license": entry["license"], "rows": int(entry["rows"]), "stale": bool(entry.get("staleCache"))})
    # A computed segment is listed too, so every id in dataSources resolves to a row here.
    if any(seg["kind"] == "qld_synthetic" for asset in registry["assets"].values() for seg in asset["chain"]):
        sources.append({"id": "synthetic:qld_daily_2x", "label": "QLD 합성 식(입력 시계열로 계산)", "url": "", "retrievedAt": generated_at, "license": "파생 계산값. 입력 소스의 조건을 따름", "rows": len(dates), "stale": False})
    return {
        "schemaVersion": 1,
        "generatedAt": generated_at,
        "dataThrough": dates[-1],
        "firstDate": dates[0],
        "dataMode": "local",
        "assets": assets,
        "assumptions": _assumptions(registry, used, side, overlap_reports, layout),
        "overlapReports": overlap_reports,
        "sources": sources,
        "validation": validation,
    }


def write_frontend(layout: Layout, registry: dict, used: dict, overlap_reports: list[dict], index_tracking: dict, validation: dict, generated_at: str) -> None:
    dataset = build_dataset(layout, registry, used, generated_at)
    manifest = build_manifest(layout, registry, used, overlap_reports, index_tracking, validation, dataset["dates"], generated_at)
    atomic_write_json(layout.public_data_dir / "dataset.json", dataset, indent=None)
    atomic_write_json(layout.public_data_dir / "manifest.json", manifest, indent=2)


def finalize_manifest(layout: Layout, validation: dict) -> None:
    """The manifest is built before the artifact checks run, so the complete list goes in once they have."""
    path = layout.public_data_dir / "manifest.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    manifest["validation"] = validation
    atomic_write_json(path, manifest, indent=2)
