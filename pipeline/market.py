"""The market series (CONTRACT 9): daily close levels for the market screen, kept apart from the backtest dataset.

Built from the raw cache the backtest stage already filled. Nothing is fetched here, and nothing outside
public/data/market.json and data/reports/market_run.json is written. The market checks (CONTRACT 9.4) run per asset and
only ever mark that asset's row: a failing check is never an error of the stage.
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
DEFAULT_STALE_AFTER = 3
DEFAULT_ANNUAL_DAYS = 252
MAX_ANNUAL_DAYS = 366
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
    _check_stale_after(config.get("staleAfterTradingDays", DEFAULT_STALE_AFTER), "staleAfterTradingDays")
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
        move = entry.get("maxDailyMove")
        if "maxDailyMove" not in entry or isinstance(move, bool) or not isinstance(move, (int, float)) or not 0 < move < 1:
            raise MarketConfigError(f"{asset_id}: maxDailyMove는 0 초과 1 미만의 비율이어야 함(받은 값 {move!r})")
        _check_stale_after(entry.get("staleAfterTradingDays", DEFAULT_STALE_AFTER), f"{asset_id}: staleAfterTradingDays")
        days = entry.get("annualizationDays", DEFAULT_ANNUAL_DAYS)
        if isinstance(days, bool) or not isinstance(days, int) or not 1 <= days <= MAX_ANNUAL_DAYS:
            raise MarketConfigError(f"{asset_id}: annualizationDays는 1 이상 {MAX_ANNUAL_DAYS} 이하의 정수여야 함(받은 값 {days!r})")
        source = entry["source"]
        if not {"raw", "symbol", "column"} <= source.keys() or source["column"] not in ("close", "value"):
            raise MarketConfigError(f"{asset_id}: source는 raw, symbol, column(close|value)이 필요함")


def _check_stale_after(value, name: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise MarketConfigError(f"{name}는 1 이상의 정수여야 함(받은 값 {value!r})")


def trading_days_after(as_of: str, today: dt.date) -> int:
    """Weekdays after `as_of` through `today` (CONTRACT 9.4). No holiday calendar is known, so a holiday counts as a day."""
    start = dt.date.fromisoformat(as_of) + dt.timedelta(days=1)
    return max(0, int(np.busday_count(start, today + dt.timedelta(days=1))))


def _source_labels() -> dict[str, str]:
    return {adapter.source_id: adapter.label for adapter in default_adapters().values()}


def build_market_file(layout: Layout, config: dict, now: dt.datetime) -> dict:
    now = now.astimezone(dt.timezone.utc)
    default_stale = config.get("staleAfterTradingDays", DEFAULT_STALE_AFTER)
    labels = _source_labels()
    return {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": now.isoformat(timespec="seconds"),
        "staleAfterTradingDays": default_stale,
        "assets": [_build_asset(layout, entry, labels, now.date(), default_stale) for entry in config["assets"]],
    }


class _Unusable(Exception):
    """A check that withholds the asset's values: the message is the reason shown on its row."""


def _build_asset(layout: Layout, entry: dict, labels: dict[str, str], today: dt.date, default_stale: int) -> dict:
    source = entry["source"]
    out = {
        "id": entry["id"], "name": entry["name"], "group": entry["group"], "currency": entry["currency"], "kind": entry["kind"],
        "annualizationDays": entry.get("annualizationDays", DEFAULT_ANNUAL_DAYS),
        "source": {"id": f"{source['raw']}:{source['symbol']}", "label": f"{labels.get(source['raw'], source['raw'])} {source['symbol']}"},
        "dates": [], "levels": [],
    }
    ran: list[str] = []
    reasons: list[str] = []
    try:
        ran.append("source")
        dates, raw_levels = _read_source(layout, source)
        ran.append("empty")
        dates, levels = _require_levels(dates, raw_levels)
    except _Unusable as exc:  # the check that raised is the last one in `ran`: later checks do not run
        reasons.append(str(exc))
    else:
        out["dates"], out["levels"] = dates, levels
        ran += ["positive", "dailyMove", "freshness"]
        reasons += _positive(dates, levels)
        reasons += _daily_move(dates, levels, float(entry["maxDailyMove"]))
        reasons += _freshness(dates[-1], today, entry.get("staleAfterTradingDays", default_stale))
    out["check"] = {"state": "needsReview" if reasons else "ok", "reasons": reasons, "ran": ran}
    return out


def _read_source(layout: Layout, source: dict) -> tuple[list[str], np.ndarray]:
    """The `source` check: the raw file is there, readable and well formed. Any doubt withholds the whole asset."""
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
    dates = frame["date"].astype(str)
    malformed = dates[~dates.str.fullmatch(DATE_PATTERN)]
    if len(malformed):
        raise _Unusable(f"날짜가 YYYY-MM-DD 형식이 아님: {malformed.iloc[0]}")
    for day in dates:  # the pattern allows 2025-02-30; a real calendar date is what the freshness check needs
        try:
            dt.date.fromisoformat(day)
        except ValueError:
            raise _Unusable(f"달력에 없는 날짜: {day}") from None
    if dates.duplicated().any():
        raise _Unusable(f"같은 날짜가 중복됨: {dates[dates.duplicated()].iloc[0]}")
    levels = pd.to_numeric(frame[column], errors="coerce").to_numpy(dtype=float)
    return [str(d) for d in dates.to_numpy()], levels


def _require_levels(dates: list[str], raw_levels: np.ndarray) -> tuple[list[str], list[float]]:
    """The `empty` check: at least one close, and every close a finite number. Sorted by date and rounded as stored."""
    if len(dates) == 0:
        raise _Unusable("원천 파일에 종가가 하나도 없음")
    bad = int((~np.isfinite(raw_levels)).sum())
    if bad:
        raise _Unusable(f"숫자가 아닌 값 {bad}행")
    order = np.argsort(np.array(dates), kind="stable")
    return [dates[i] for i in order], [round(float(raw_levels[i]), LEVEL_DIGITS) for i in order]


def _positive(dates: list[str], levels: list[float]) -> list[str]:
    """The `positive` check, on the values as stored."""
    bad = [i for i, level in enumerate(levels) if level <= 0]
    return [f"0 이하 값 {len(bad)}행(처음 {dates[bad[0]]})"] if bad else []


def _daily_move(dates: list[str], levels: list[float], limit: float) -> list[str]:
    """The `dailyMove` check over the whole series. A pair with a close that is not positive has no meaningful ratio: `positive` reports it."""
    values = np.array(levels, dtype=float)
    if len(values) < 2:
        return []
    prev, cur = values[:-1], values[1:]
    usable = (prev > 0) & (cur > 0)
    moves = np.zeros(len(prev))
    moves[usable] = cur[usable] / prev[usable] - 1
    over = np.flatnonzero(usable & (np.abs(moves) > limit))
    if len(over) == 0:
        return []
    worst = over[np.argmax(np.abs(moves[over]))]
    reason = f"하루 변동이 상한 {limit * 100:g}%를 넘음: {dates[worst + 1]} {moves[worst]:+.1%}"
    return [reason + (f" 외 {len(over) - 1}일" if len(over) > 1 else "")]


def _freshness(as_of: str, today: dt.date, limit: int) -> list[str]:
    """The `freshness` check: 기준일 is no more than `limit` trading days behind today (CONTRACT 9.4)."""
    behind = trading_days_after(as_of, today)
    return [f"기준일 {as_of}에서 {behind}거래일 지남(기준 {limit}거래일)"] if behind > limit else []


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
        document = build_market_file(layout, config, started)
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
