"""The market series (CONTRACT 9): daily close levels for the market screen, kept apart from the backtest dataset.

Built from the raw cache the backtest stage already filled. Nothing is fetched here, and nothing outside
public/data/market.json and data/reports/market_run.json is written.
"""
from __future__ import annotations

import datetime as dt
import json
import re
from pathlib import Path

import numpy as np
import pandas as pd

from .config import Layout
from .io_utils import atomic_write_json, raw_paths
from .sources import default_adapters

SCHEMA_VERSION = 1
CURRENCIES = ("USD", "KRW")
LEVEL_DIGITS = 6
CHECKS_RUN = ["source"]
DATE_PATTERN = r"\d{4}-\d{2}-\d{2}"
ID_PATTERN = r"[A-Z0-9_]+"


class MarketConfigError(ValueError):
    pass


def load_market_config(path: Path) -> dict:
    config = json.loads(Path(path).read_text(encoding="utf-8"))
    check_market_config(config)
    return config


def check_market_config(config: dict) -> None:
    """Reject a config the builder could not honour, with a message instead of a KeyError later."""
    if config.get("schemaVersion") != SCHEMA_VERSION:
        raise MarketConfigError(f"market.json schemaVersion {config.get('schemaVersion')!r}, 기대값 {SCHEMA_VERSION}")
    seen: set[str] = set()
    for entry in config.get("assets", []):
        asset_id = entry.get("id")
        missing = {"id", "name", "group", "currency", "kind", "source"} - entry.keys()
        if missing:
            raise MarketConfigError(f"{asset_id}: 필드 누락 {sorted(missing)}")
        if not isinstance(asset_id, str) or not re.fullmatch(ID_PATTERN, asset_id):
            raise MarketConfigError(f"{asset_id!r}: id는 영문 대문자·숫자·밑줄만 쓴다")
        if asset_id in seen:
            raise MarketConfigError(f"{asset_id}: id가 겹침")
        seen.add(asset_id)
        if entry["currency"] not in CURRENCIES:
            raise MarketConfigError(f"{asset_id}: currency {entry['currency']!r}는 {list(CURRENCIES)} 중 하나여야 함")
        if entry["kind"] != "price":
            raise MarketConfigError(f"{asset_id}: kind {entry['kind']!r}는 아직 지원하지 않음(CONTRACT 9.2)")
        source = entry["source"]
        if not {"raw", "symbol", "column"} <= source.keys() or source["column"] not in ("close", "value"):
            raise MarketConfigError(f"{asset_id}: source는 raw, symbol, column(close|value)이 필요함")


def _source_labels() -> dict[str, str]:
    return {adapter.source_id: adapter.label for adapter in default_adapters().values()}


def build_market_file(layout: Layout, config: dict, generated_at: str) -> dict:
    labels = _source_labels()
    return {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": generated_at,
        "assets": [_build_asset(layout, entry, labels) for entry in config["assets"]],
    }


class _Unusable(Exception):
    """The raw file cannot give this asset a close series; the message is the reason shown on its row."""


def _build_asset(layout: Layout, entry: dict, labels: dict[str, str]) -> dict:
    source = entry["source"]
    out = {
        "id": entry["id"], "name": entry["name"], "group": entry["group"], "currency": entry["currency"], "kind": entry["kind"],
        "source": {"id": f"{source['raw']}:{source['symbol']}", "label": f"{labels.get(source['raw'], source['raw'])} {source['symbol']}"},
        "dates": [], "levels": [],
        "check": _check([]),
    }
    try:
        out["dates"], out["levels"] = _read_levels(layout, source)
    except _Unusable as exc:
        out["check"] = _check([str(exc)])
    return out


def _check(reasons: list[str]) -> dict:
    return {"state": "needsReview" if reasons else "ok", "reasons": reasons, "ran": list(CHECKS_RUN)}


def _read_levels(layout: Layout, source: dict) -> tuple[list[str], list[float]]:
    """The close levels of one raw file, as stored. Any doubt withholds the whole asset: a partial series would be a wrong one."""
    data_path, _ = raw_paths(layout.raw_dir, source["raw"], source["symbol"])
    if not data_path.is_file():
        raise _Unusable(f"원천 파일이 없음: {source['raw']}/{data_path.name}")
    try:
        frame = pd.read_parquet(data_path)
    except Exception as exc:  # a truncated or foreign file is one asset's problem
        raise _Unusable(f"원천 파일을 읽지 못함: {type(exc).__name__}") from exc
    column = source["column"]
    if "date" not in frame.columns or column not in frame.columns:
        raise _Unusable(f"원천 파일에 {column} 열이 없음")
    if frame.empty:
        raise _Unusable("원천 파일에 종가가 하나도 없음")
    levels = pd.to_numeric(frame[column], errors="coerce").to_numpy(dtype=float)
    bad = int((~np.isfinite(levels)).sum())
    if bad:
        raise _Unusable(f"숫자가 아닌 값 {bad}행")
    dates = frame["date"].astype(str)
    malformed = dates[~dates.str.fullmatch(DATE_PATTERN)]
    if len(malformed):
        raise _Unusable(f"날짜가 YYYY-MM-DD 형식이 아님: {malformed.iloc[0]}")
    if dates.duplicated().any():
        raise _Unusable(f"같은 날짜가 중복됨: {dates[dates.duplicated()].iloc[0]}")
    order = np.argsort(dates.to_numpy(), kind="stable")
    return [str(d) for d in dates.to_numpy()[order]], [round(float(v), LEVEL_DIGITS) for v in levels[order]]


def run_market_stage(layout: Layout, now: dt.datetime | None = None, log=print) -> bool:
    """Write public/data/market.json. Returns whether it did; never raises for an ordinary failure (CONTRACT 9.5).

    The backtest stage has already promoted by the time this runs, and its result and exit code are not this function's
    to change. A failure is a log line and data/reports/market_run.json; the previous market.json stays as it was.
    Ctrl-C and SIGTERM (BaseException) still propagate.
    """
    started = (now or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc)
    stamp = started.isoformat(timespec="seconds")
    record: dict = {"status": "failed", "startedAt": stamp, "finishedAt": None, "error": None, "assets": None}
    try:
        config = load_market_config(layout.market_config_path)
        document = build_market_file(layout, config, stamp)
        atomic_write_json(layout.market_path, document, indent=None)
        record.update(status="ok", assets={a["id"]: a["check"]["state"] for a in document["assets"]})
        needs = [a["id"] for a in document["assets"] if a["check"]["state"] != "ok"]
        log(f"시장 단계: 시장 자산 {len(document['assets'])}개" + (f", 확인 필요 {needs}" if needs else ""))
    except Exception as exc:
        record["error"] = f"{type(exc).__name__}: {exc}"
        log(f"시장 단계 실패, 이전 market.json은 그대로 둠. 백테스트 단계의 결과는 바뀌지 않음. 원인: {record['error']}")
    record["finishedAt"] = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
    try:
        atomic_write_json(layout.market_run_path, record)
    except Exception as exc:  # a run record that cannot be written is not worth failing anything for
        log(f"시장 단계 기록을 쓰지 못함: {type(exc).__name__}: {exc}")
    return record["status"] == "ok"
