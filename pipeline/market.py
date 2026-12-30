"""The market series (CONTRACT 9): daily close levels for the market screen, kept apart from the backtest dataset.

Most assets are built from the raw cache the backtest stage already filled. The ones whose config says `fetch` (CONTRACT
9.2) are received here, into data/market_raw, by an existing source adapter. Nothing outside data/market_raw,
public/data/market.json and data/reports/market_run.json is written. The market checks (CONTRACT 9.4) run per asset and
only ever mark that asset's row: a failing check, or a source that refuses, is never an error of the stage.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
import json
import re
from pathlib import Path

import numpy as np
import pandas as pd

from .config import Layout
from .io_utils import atomic_write_json, raw_paths, read_raw, write_raw
from .nyse_calendar import last_complete_session
from .sources import default_adapters

SCHEMA_VERSION = 1
CURRENCIES = ("USD", "KRW")
KINDS = ("price", "rate")  # `rate` is a 금리 자산: a yield level in percent, checked in bp (CONTRACT 9.2, 9.4)
LEVEL_DIGITS = 6
DEFAULT_STALE_AFTER = 3
DEFAULT_ANNUALIZATION_DAYS = 252
DEFAULT_FETCH_START = "2000-01-01"
FETCH_SESSIONS = ("nyse", "futures", "utcDay")
DEFAULT_FETCH_SESSION = "nyse"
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
    _check_positive_int(config.get("staleAfterTradingDays", DEFAULT_STALE_AFTER), "staleAfterTradingDays")
    _check_day(config.get("fetchStart", DEFAULT_FETCH_START), "fetchStart")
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
        if entry["kind"] not in KINDS:
            raise MarketConfigError(f"{asset_id}: kind {entry['kind']!r}는 {list(KINDS)} 중 하나여야 함")
        if entry["kind"] == "rate":
            if "maxDailyMove" in entry:
                raise MarketConfigError(f"{asset_id}: 금리 자산에는 maxDailyMove를 두지 않음(maxDailyChangeBp를 씀)")
            change = entry.get("maxDailyChangeBp")
            if isinstance(change, bool) or not isinstance(change, (int, float)) or not 0 < change:
                raise MarketConfigError(f"{asset_id}: 금리 자산의 maxDailyChangeBp는 0보다 큰 bp 값이어야 함(받은 값 {change!r})")
        else:
            if "maxDailyChangeBp" in entry:
                raise MarketConfigError(f"{asset_id}: 가격 자산에는 maxDailyChangeBp를 두지 않음(maxDailyMove를 씀)")
            move = entry.get("maxDailyMove")
            if "maxDailyMove" not in entry or isinstance(move, bool) or not isinstance(move, (int, float)) or not 0 < move < 1:
                raise MarketConfigError(f"{asset_id}: maxDailyMove는 0 초과 1 미만의 비율이어야 함(받은 값 {move!r})")
        _check_positive_int(entry.get("staleAfterTradingDays", DEFAULT_STALE_AFTER), f"{asset_id}: staleAfterTradingDays")
        _check_positive_int(entry.get("annualizationDays", DEFAULT_ANNUALIZATION_DAYS), f"{asset_id}: annualizationDays")
        source = entry["source"]
        if not {"raw", "symbol", "column"} <= source.keys() or source["column"] not in ("close", "value"):
            raise MarketConfigError(f"{asset_id}: source는 raw, symbol, column(close|value)이 필요함")
        if "spread" in source:
            _check_spread(asset_id, entry, config)
        if "fetch" in source:
            fetch = source["fetch"]
            if not isinstance(fetch, dict) or not isinstance(fetch.get("adapter"), str) or not fetch["adapter"]:
                raise MarketConfigError(f"{asset_id}: source.fetch는 adapter 이름이 있는 객체여야 함")
            if fetch.get("session", DEFAULT_FETCH_SESSION) not in FETCH_SESSIONS:
                raise MarketConfigError(f"{asset_id}: source.fetch.session {fetch.get('session')!r}는 {list(FETCH_SESSIONS)} 중 하나여야 함")


def _check_spread(asset_id: str, entry: dict, config: dict) -> None:
    """A spread is read from two legs the stage fetches itself: it is a 금리 자산 and has no fetch of its own."""
    source = entry["source"]
    spread = source["spread"]
    if entry["kind"] != "rate" or "fetch" in source:
        raise MarketConfigError(f"{asset_id}: spread는 fetch 없는 금리 자산에만 둘 수 있음")
    if not isinstance(spread, dict) or not all(isinstance(spread.get(k), str) and spread[k] for k in ("minuend", "subtrahend")) or spread["minuend"] == spread["subtrahend"]:
        raise MarketConfigError(f"{asset_id}: spread는 서로 다른 minuend와 subtrahend 심볼이 필요함")
    fetched = {a["source"]["symbol"] for a in config["assets"] if a["source"].get("raw") == source["raw"] and "fetch" in a["source"] and a.get("kind") == "rate"}
    for leg in (spread["minuend"], spread["subtrahend"]):
        if leg not in fetched:
            raise MarketConfigError(f"{asset_id}: spread의 {leg}를 받아 오는 금리 자산이 설정에 없음")


def _check_positive_int(value, name: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise MarketConfigError(f"{name}는 1 이상의 정수여야 함(받은 값 {value!r})")


def _check_day(value, name: str) -> None:
    try:
        if not isinstance(value, str) or not re.fullmatch(DATE_PATTERN, value):
            raise ValueError
        dt.date.fromisoformat(value)
    except ValueError:
        raise MarketConfigError(f"{name}는 달력에 있는 YYYY-MM-DD여야 함(받은 값 {value!r})") from None


def trading_days_after(as_of: str, today: dt.date) -> int:
    """Weekdays after `as_of` through `today` (CONTRACT 9.4). No holiday calendar is known, so a holiday counts as a day."""
    start = dt.date.fromisoformat(as_of) + dt.timedelta(days=1)
    return max(0, int(np.busday_count(start, today + dt.timedelta(days=1))))


def _source_labels() -> dict[str, str]:
    return {adapter.source_id: adapter.label for adapter in default_adapters().values()}


def build_market_file(layout: Layout, config: dict, now: dt.datetime, fetched: dict[str, str] | None = None) -> dict:
    """`fetched` is the stage's outcome per fetched asset (id -> "ok" or why not): an asset whose latest fetch failed is marked."""
    now = now.astimezone(dt.timezone.utc)
    default_stale = config.get("staleAfterTradingDays", DEFAULT_STALE_AFTER)
    labels = _source_labels()
    fetched = _with_spread_outcomes(config, fetched or {})
    return {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": now.isoformat(timespec="seconds"),
        "staleAfterTradingDays": default_stale,
        "assets": [_build_asset(layout, entry, labels, now.date(), default_stale, fetched.get(entry["id"])) for entry in config["assets"]],
    }


def _with_spread_outcomes(config: dict, fetched: dict[str, str]) -> dict[str, str]:
    """A spread is built from its legs' caches, so a leg whose latest fetch failed makes the spread's numbers just as old (CONTRACT 9.5)."""
    by_leg = {(a["source"]["raw"], a["source"]["symbol"]): a["id"] for a in config["assets"] if "fetch" in a["source"]}
    out = dict(fetched)
    for entry in config["assets"]:
        spread = entry["source"].get("spread")
        if spread is None:
            continue
        legs = [(leg, by_leg.get((entry["source"]["raw"], leg))) for leg in (spread["minuend"], spread["subtrahend"])]
        failed = [f"{leg}: {fetched[leg_id]}" for leg, leg_id in legs if fetched.get(leg_id, "ok") != "ok"]
        if failed:
            out[entry["id"]] = "; ".join(failed)
    return out


class FetchError(RuntimeError):
    """A fetch that cannot be honoured for a reason of the stage's own (not the source's): the row says so."""


class _Unusable(Exception):
    """A check that withholds the asset's values: the message is the reason shown on its row."""


def _build_asset(layout: Layout, entry: dict, labels: dict[str, str], today: dt.date, default_stale: int, fetch_outcome: str | None = None) -> dict:
    source = entry["source"]
    out = {
        "id": entry["id"], "name": entry["name"], "group": entry["group"], "currency": entry["currency"], "kind": entry["kind"],
        "source": {"id": f"{source['raw']}:{source['symbol']}", "label": f"{labels.get(source['raw'], source['raw'])} {source['symbol']}"},
        "annualizationDays": entry.get("annualizationDays", DEFAULT_ANNUALIZATION_DAYS),
        "dates": [], "levels": [],
    }
    ran: list[str] = []
    reasons: list[str] = []
    if "fetch" in source or "spread" in source:  # a spread is not fetched itself: its legs' outcome stands for it
        if "fetch" in source:
            ran.append("fetch")
        if fetch_outcome is not None and fetch_outcome != "ok":  # the source refused this run: what is shown is from an earlier one
            reasons.append(f"원천에서 받지 못함(이전에 받은 값이 있으면 그 값을 보임): {fetch_outcome}")
    try:
        ran.append("source")
        dates, raw_levels = _read_source(layout, source)
        ran.append("empty")
        dates, levels = _require_levels(dates, raw_levels)
    except _Unusable as exc:  # the check that raised is the last one in `ran`: later checks do not run
        reasons.append(str(exc))
    else:
        out["dates"], out["levels"] = dates, levels
        if entry["kind"] == "rate":  # a yield or a spread can be 0 or below: only its change is judged, in bp
            ran += ["dailyMove", "freshness"]
            reasons += _daily_change_bp(dates, levels, float(entry["maxDailyChangeBp"]))
        else:
            ran += ["positive", "dailyMove", "freshness"]
            reasons += _positive(dates, levels)
            reasons += _daily_move(dates, levels, float(entry["maxDailyMove"]))
        reasons += _freshness(dates[-1], today, entry.get("staleAfterTradingDays", default_stale))
    out["check"] = {"state": "needsReview" if reasons else "ok", "reasons": reasons, "ran": ran}
    return out


def _fetch_cutoff(session: str, now: dt.datetime) -> str:
    """The last day whose bar is complete (CONTRACT 9.2 `fetch.session`). Bars after it are forming and are never stored."""
    if session == "utcDay":
        return (now.date() - dt.timedelta(days=1)).isoformat()
    if session == "futures":  # COMEX and ICE bars run to 17:00 ET, half an hour past the NYSE rule
        return last_complete_session(now - dt.timedelta(hours=1))
    return last_complete_session(now)


def fetch_market_sources(layout: Layout, config: dict, now: dt.datetime, adapters: dict | None, log=print) -> dict[str, str]:
    """Receive every asset whose config says `fetch`, each on its own (CONTRACT 9.5). Returns id -> "ok" or one line of why not.

    A source that refuses leaves that asset's previous cache file as it was. Nothing here raises for an ordinary failure:
    the asset's row says what it could not get, through the market checks. Ctrl-C and SIGTERM (BaseException) propagate.
    """
    now = now.astimezone(dt.timezone.utc)
    start = config.get("fetchStart", DEFAULT_FETCH_START)
    available = adapters if adapters is not None else default_adapters()
    outcome: dict[str, str] = {}
    for entry in config["assets"]:
        source = entry["source"]
        fetch = source.get("fetch")
        if fetch is None:
            continue
        try:
            adapter = available.get(fetch["adapter"])
            if adapter is None:
                raise FetchError(f"어댑터 {fetch['adapter']}가 없음")
            if adapter.source_id != source["raw"]:
                raise FetchError(f"어댑터 {fetch['adapter']}의 source_id {adapter.source_id}가 설정의 raw {source['raw']}와 다름")
            end = _fetch_cutoff(fetch.get("session", DEFAULT_FETCH_SESSION), now)
            result = adapter.fetch({"symbol": source["symbol"]}, start, end)
            frame = result.df[["date", source["column"]]]
            if frame.empty:
                raise FetchError("받은 행이 없음")
            kept = read_raw(layout.market_raw_dir, source["raw"], source["symbol"])
            if kept is not None and str(frame["date"].min()) > str(kept[0]["date"].min()):  # a series' first day does not move later: the reply was cut short
                raise FetchError(f"받은 이력이 짧아짐(첫 날 {kept[0]['date'].min()} → {frame['date'].min()}), 이전 캐시를 둠")
            write_raw(layout.market_raw_dir, source["raw"], source["symbol"], frame, {
                "source": source["raw"], "symbol": source["symbol"], "url": result.url, "retrievedAt": now.isoformat(timespec="seconds"),
                "processingNote": result.note, "license": adapter.license,
            })
            outcome[entry["id"]] = "ok"
        except Exception as exc:  # a refused or malformed reply is one asset's problem; the row then says the file is missing or old
            outcome[entry["id"]] = f"{type(exc).__name__}: {exc}"[:300]
            log(f"시장 자산 {entry['id']} 받기 실패, 이전 캐시는 그대로 둠: {outcome[entry['id']]}")
    return outcome


def _read_source(layout: Layout, source: dict) -> tuple[list[str], np.ndarray]:
    """The `source` check: the raw file is there, readable and well formed. Any doubt withholds the whole asset.

    A spread is the minuend's level minus the subtrahend's on the days both have one (CONTRACT 9.2): a day either leg lacks
    (FRED's "." is dropped when received) has no spread, and is never filled with 0 or the day before.
    """
    if "spread" not in source:
        return _read_file(layout, source, source["symbol"], source["column"])
    spread = source["spread"]
    minuend = dict(zip(*_read_file(layout, source, spread["minuend"], source["column"])))
    subtrahend = dict(zip(*_read_file(layout, source, spread["subtrahend"], source["column"])))
    common = sorted(minuend.keys() & subtrahend.keys())
    if not common:
        raise _Unusable(f"{spread['minuend']}와 {spread['subtrahend']}에 같은 날짜가 없음")
    return common, np.array([minuend[d] - subtrahend[d] for d in common], dtype=float)


def _read_file(layout: Layout, source: dict, symbol: str, column: str) -> tuple[list[str], np.ndarray]:
    # The market stage owns the cache for its own fetches, including the individual legs of a spread.
    cache = layout.market_raw_dir if "spread" in source or "fetch" in source else layout.raw_dir
    data_path, _ = raw_paths(cache, source["raw"], symbol)
    if not data_path.is_file():
        raise _Unusable(f"원천 파일이 없음: {source['raw']}/{data_path.name}")
    try:
        frame = pd.read_parquet(data_path)
    except Exception as exc:  # a truncated or foreign file is one asset's problem
        raise _Unusable(f"원천 파일을 읽지 못함: {type(exc).__name__}") from exc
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
    prev, cur = values[:-1], values[1:]
    usable = (prev > 0) & (cur > 0)
    moves = np.zeros(len(prev))
    moves[usable] = cur[usable] / prev[usable] - 1
    # The float division can land on either side of the limit, so near ones are kept for the exact comparison below.
    over = np.flatnonzero(usable & (np.abs(moves) > limit - 1e-9))
    if len(over) == 0:
        return []
    limit_dec = Decimal(str(limit))
    over = np.array([i for i in over if abs(Decimal(str(levels[i + 1])) - Decimal(str(levels[i]))) > limit_dec * Decimal(str(levels[i]))], dtype=int)
    if len(over) == 0:
        return []
    worst = over[np.argmax(np.abs(moves[over]))]
    reason = f"하루 변동이 상한 {limit * 100:g}%를 넘음: {dates[worst + 1]} {moves[worst]:+.1%}"
    return [reason + (f" 외 {len(over) - 1}일" if len(over) > 1 else "")]


def _daily_change_bp(dates: list[str], levels: list[float], limit_bp: float) -> list[str]:
    """The `dailyMove` check of a 금리 자산: the change of the level between neighbouring closes, in bp, against the asset's limit."""
    values = np.array(levels, dtype=float)
    moves = np.round(np.diff(values) * 100, 6)
    over = np.flatnonzero(np.abs(moves) > limit_bp)
    if len(over) == 0:
        return []
    worst = over[np.argmax(np.abs(moves[over]))]
    reason = f"하루 변동이 상한 {limit_bp:g}bp를 넘음: {dates[worst + 1]} {moves[worst]:+.0f}bp"
    return [reason + (f" 외 {len(over) - 1}일" if len(over) > 1 else "")]


def _freshness(as_of: str, today: dt.date, limit: int) -> list[str]:
    """The `freshness` check: 기준일 is no more than `limit` trading days behind today (CONTRACT 9.4)."""
    behind = trading_days_after(as_of, today)
    return [f"기준일 {as_of}에서 {behind}거래일 지남(기준 {limit}거래일)"] if behind > limit else []


def run_market_stage(layout: Layout, now: dt.datetime | None = None, log=print, adapters: dict | None = None) -> bool:
    """Write public/data/market.json. Returns whether it did; never raises for an ordinary failure (CONTRACT 9.5).

    The backtest stage has already promoted by the time this runs, and its result and exit code are not this function's
    to change. A failure is a log line and data/reports/market_run.json; the previous market.json stays as it was.
    Ctrl-C and SIGTERM (BaseException) still propagate.
    """
    started = (now or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc)
    stamp = started.isoformat(timespec="seconds")
    record: dict = {"status": "failed", "startedAt": stamp, "finishedAt": None, "error": None, "fetch": None, "assets": None}
    try:
        config = load_market_config(layout.market_config_path)
        record["fetch"] = fetch_market_sources(layout, config, started, adapters, log)
        document = build_market_file(layout, config, started, record["fetch"])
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
