"""Collection: priority fallback, raw cache, incremental append with restatement detection."""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .config import Layout
from .io_utils import read_raw, write_raw
from .normalize import align_rows
from .sources.base import FetchResult, SourceAdapter, SourceError, clip_dates

RETURN_TOLERANCE = 2e-5  # Yahoo prices are float32-like; rescaling adjclose moves ratios by about 1e-6.
CLOSE_TOLERANCE = 1e-4


@dataclass
class FetchContext:
    layout: Layout
    mode: str
    adapters: dict[str, SourceAdapter]
    cutoff: str  # last complete session; anything later is an unfinished bar and is dropped
    fetch_start: str
    tail_days: int
    now_iso: str
    full_compare: bool = False  # this run re-requests all history and diffs it against the cache (CONTRACT 7)
    used: dict[str, list[dict]] = field(default_factory=dict)
    attempts: list[dict] = field(default_factory=list)
    restatements: dict[str, list[str]] = field(default_factory=dict)
    appended: dict[str, int] = field(default_factory=dict)
    log: callable = print

    def attempt(self, series_id: str, spec: dict, ok: bool, detail: str = "") -> None:
        self.attempts.append({"series": series_id, "adapter": spec["adapter"], "symbol": spec["symbol"], "ok": ok, "detail": detail[:300]})


def tail_start(last_date: str, tail_days: int) -> str:
    return (dt.date.fromisoformat(last_date) - dt.timedelta(days=tail_days)).isoformat()


def merge_etf_tail(cached: pd.DataFrame, new: pd.DataFrame) -> tuple[pd.DataFrame, list[str]]:
    """Append rows after the cached last date, using returns computed inside the new window.

    adjclose levels from two fetches are never compared or chained: Yahoo rescales them on each dividend. Returns,
    closes, dividends and splits in the overlap are compared instead, and any difference asks for a full refetch.
    """
    last = cached["date"].max()
    if new.empty or last not in set(new["date"]):
        return cached, [f"재수신 구간에 마지막 저장일 {last}이 없음"]
    old = cached.set_index("date")
    fresh = new.set_index("date")
    overlap = old.index.intersection(fresh.index)
    reasons: list[str] = []
    vanished = old.index[(old.index >= fresh.index.min()) & ~old.index.isin(fresh.index)]
    if len(vanished):
        reasons.append(f"재수신 구간에서 사라진 날 {len(vanished)}일 (첫날 {vanished[0]})")
    # A stored hole that the source has since filled. On a flat day no return beside it changes, so nothing else would tell.
    appeared = fresh.index[(fresh.index <= last) & ~fresh.index.isin(old.index)]
    if len(appeared):
        reasons.append(f"저장본에 없던 날이 채워짐 {len(appeared)}일 (첫날 {appeared[0]})")
    close_gap = (fresh.loc[overlap, "close"] / old.loc[overlap, "close"] - 1).abs()
    if (close_gap > CLOSE_TOLERANCE).any():
        reasons.append(f"close 변경 {int((close_gap > CLOSE_TOLERANCE).sum())}일 (첫날 {close_gap[close_gap > CLOSE_TOLERANCE].index[0]}), 분할 또는 정정")
    # The first row of the window has no prior row in this response, so its return is NaN and is skipped here.
    return_gap = (fresh.loc[overlap, "adj_return"] - old.loc[overlap, "adj_return"]).abs().dropna()
    if (return_gap > RETURN_TOLERANCE).any():
        changed = return_gap[return_gap > RETURN_TOLERANCE]
        reasons.append(f"조정 수익률 변경 {len(changed)}일 (날짜 {', '.join(list(changed.index)[:5])})")
    for column, label in (("dividend", "분배금"), ("capital_gain", "자본이득"), ("split", "분할")):
        gap = (fresh.loc[overlap, column] - old.loc[overlap, column]).abs()
        if (gap > 1e-6).any():
            reasons.append(f"{label} 변경 {list(gap[gap > 1e-6].index)[:5]}")
    if reasons:
        return cached, reasons
    additions = new[new["date"] > last]
    return pd.concat([cached, additions], ignore_index=True), []


def _record(ctx: FetchContext, series_id: str, adapter: SourceAdapter, spec: dict, meta: dict, role: str, **extra) -> None:
    entry = {
        "adapter": spec["adapter"],
        "sourceKey": adapter.source_id,
        "sourceId": f"{adapter.source_id}:{spec['symbol']}",
        "symbol": spec["symbol"],
        "role": role,
        "label": adapter.label_for(spec),
        "url": adapter.url_for(spec) or meta.get("url", ""),
        "license": adapter.license,
        "retrievedAt": meta.get("retrievedAt"),
        "rows": meta.get("rows"),
        "firstDate": meta.get("firstDate"),
        "lastDate": meta.get("lastDate"),
    }
    for key in ("level", "seasonallyAdjusted", "maxCarrySessions", "dateShiftRows"):
        if key in spec:
            entry[key] = spec[key]
    entry.update(extra)
    ctx.used.setdefault(series_id, []).append(entry)


def _call(adapter: SourceAdapter, spec: dict, start: str, end: str) -> FetchResult:
    """Any malformed response counts as a failure of that source, so priority fallback still runs."""
    try:
        return adapter.fetch(spec, start, end)
    except SourceError:
        raise
    except Exception as exc:
        raise SourceError(f"{spec['adapter']}:{spec['symbol']}: {type(exc).__name__}: {exc}") from exc


def _full_etf(adapter: SourceAdapter, spec: dict, ctx: FetchContext):
    result = _call(adapter, spec, ctx.fetch_start, ctx.cutoff)
    df = clip_dates(result.df, ctx.fetch_start, ctx.cutoff)
    if df.empty:
        raise SourceError(f"{spec['symbol']}: 행 없음")
    return df, result.url, result.note


def fetch_etf(series_id: str, cfg: dict, ctx: FetchContext) -> None:
    errors = []
    for spec in cfg["sources"]:
        adapter = ctx.adapters[spec["adapter"]]
        cached = read_raw(ctx.layout.raw_dir, adapter.source_id, spec["symbol"]) if ctx.mode == "incremental" else None
        try:
            if cached is None:
                df, url, note = _full_etf(adapter, spec, ctx)
                ctx.appended[series_id] = len(df)
            else:
                old, _ = cached
                start = ctx.fetch_start if ctx.full_compare else tail_start(old["date"].max(), ctx.tail_days)
                result = _call(adapter, spec, start, ctx.cutoff)
                window = clip_dates(result.df, start, ctx.cutoff)
                df, reasons = merge_etf_tail(old, window)
                url, note = result.url, f"증분: {start}부터 재수신, 수익률로 비교 후 뒤에 추가. {result.note}"
                ctx.appended[series_id] = len(df) - len(old)
                if reasons:
                    # A restated tail means the stored history can no longer be trusted, so the whole series is replaced.
                    ctx.restatements[series_id] = reasons
                    ctx.log(f"  {series_id}: 재작성 감지, 전체 재수신: {reasons}")
                    df, url, note = _full_etf(adapter, spec, ctx)
                    note = f"재작성 감지로 전체 재수신({'; '.join(reasons)}). {note}"
                    ctx.appended[series_id] = len(df) - len(old)
        except SourceError as exc:
            ctx.attempt(series_id, spec, False, str(exc))
            errors.append(str(exc))
            continue
        meta = write_raw(ctx.layout.raw_dir, adapter.source_id, spec["symbol"], df, {
            "source": adapter.source_id, "symbol": spec["symbol"], "url": url, "retrievedAt": ctx.now_iso,
            "processingNote": note, "license": adapter.license,
        })
        ctx.attempt(series_id, spec, True)
        _record(ctx, series_id, adapter, spec, meta, "primary", usedFirst=meta["firstDate"], usedLast=meta["lastDate"])
        return
    raise SourceError(f"{series_id}: 모든 소스 실패: {' | '.join(errors)}")


def _fetch_scalar_source(series_id: str, adapter: SourceAdapter, spec: dict, ctx: FetchContext) -> tuple[pd.DataFrame, dict, bool] | None:
    """Fetch one source, merging its tail into the cache. Returns (rows, meta, stale); stale means cache only."""
    cached = read_raw(ctx.layout.raw_dir, adapter.source_id, spec["symbol"]) if ctx.mode == "incremental" else None
    whole = cached is None or adapter.full_payload or ctx.full_compare
    start = ctx.fetch_start if whole else tail_start(cached[0]["date"].max(), ctx.tail_days)
    try:
        result = _call(adapter, spec, start, ctx.cutoff)
        rows = clip_dates(result.df, start, ctx.cutoff)
        if rows.empty and cached is None:
            raise SourceError(f"{spec['symbol']}: 행 없음")
    except SourceError as exc:
        ctx.attempt(series_id, spec, False, str(exc))
        if cached is None:
            return None
        ctx.log(f"  {series_id}: {spec['adapter']}:{spec['symbol']} 실패, 저장본 사용 ({exc})")
        return cached[0], cached[1], True
    ctx.attempt(series_id, spec, True)
    note = result.note
    before = 0 if cached is None else len(cached[0])
    shortened = False
    if cached is not None:
        old = cached[0]
        value_column = "amount" if "amount" in old.columns else "value"
        joined = old.set_index("date")[value_column].align(rows.set_index("date")[value_column], join="inner")
        revised = int((np.abs(joined[0] - joined[1]) > 1e-9).sum())
        if revised:
            ctx.restatements.setdefault(series_id, []).append(f"{spec['symbol']} 재수신 구간 값 수정 {revised}건")
        # Rows outside the new response stay: a source can shorten what it serves without retracting the past.
        kept_before = str(rows["date"].min()) if len(rows) else "9999-12-31"
        kept_after = str(rows["date"].max()) if len(rows) else "9999-12-31"
        newer = old[old["date"] > kept_after]
        if len(newer):
            shortened = True
            ctx.restatements.setdefault(series_id, []).append(f"{spec['symbol']} 응답이 {kept_after}에서 끝남. 저장본 {old['date'].max()}까지 유지")
            ctx.log(f"  {series_id}: {spec['symbol']} 응답이 {kept_after}에서 끝나 저장본 {len(newer)}행을 유지")
        rows = pd.concat([old[old["date"] < kept_before], rows, newer], ignore_index=True).drop_duplicates("date", keep="last")
        note = f"증분: {start}부터 재수신해 교체. {note}"
    ctx.appended[f"{series_id}/{spec['symbol']}"] = len(rows) - before
    meta = write_raw(ctx.layout.raw_dir, adapter.source_id, spec["symbol"], rows, {
        "source": adapter.source_id, "symbol": spec["symbol"], "url": result.url, "retrievedAt": ctx.now_iso,
        "processingNote": note, "license": adapter.license,
    })
    return rows, meta, shortened


def _is_sufficient(covered: str, cfg: dict, ctx: FetchContext, session_dates: list[str]) -> bool:
    if "requiredThrough" in cfg:
        return covered >= cfg["requiredThrough"]
    if "maxFreshCalendarDays" in cfg:
        age = (dt.date.fromisoformat(ctx.cutoff) - dt.date.fromisoformat(covered)).days
        return age <= cfg["maxFreshCalendarDays"]
    if "maxFreshSessions" in cfg:
        return sum(1 for day in session_dates if day > covered) <= cfg["maxFreshSessions"]
    return True


def fetch_scalar(series_id: str, cfg: dict, ctx: FetchContext, session_dates: list[str]) -> None:
    """Walk sources by priority. A lower-priority source only supplies dates after what is already covered.

    Levels on different bases are never concatenated: a seasonally unadjusted CPI tail cannot extend an adjusted series,
    so the series stays on what it has and ends earlier (CONTRACT 2).
    """
    covered: str | None = None
    basis: bool | None = None
    for spec in cfg["sources"]:
        adapter = ctx.adapters[spec["adapter"]]
        if covered is not None and "seasonallyAdjusted" in spec and spec["seasonallyAdjusted"] != basis:
            ctx.attempt(series_id, spec, False, "계절조정 기준이 달라 이어 붙이지 않음")
            ctx.log(f"  {series_id}: {spec['symbol']}는 계절조정 기준이 달라 쓰지 않음, {covered}까지만 사용")
            continue
        fetched = _fetch_scalar_source(series_id, adapter, spec, ctx)
        if fetched is None:
            continue
        rows, meta, stale = fetched
        rows = align_rows(rows, spec)
        used = rows if covered is None else rows[rows["date"] > covered]
        if used.empty:
            continue
        _record(ctx, series_id, adapter, spec, meta, "primary", usedFirst=str(used["date"].min()), usedLast=str(used["date"].max()), staleCache=stale)
        covered = str(used["date"].max())
        basis = spec.get("seasonallyAdjusted")
        if _is_sufficient(covered, cfg, ctx, session_dates):
            break
    if covered is None:
        raise SourceError(f"{series_id}: 모든 소스 실패: {[a for a in ctx.attempts if a['series'] == series_id]}")


def fetch_optional(series_id: str, spec: dict, role: str, ctx: FetchContext, **extra) -> None:
    """Cross-checks and supplements. A failure is logged; validation decides what it means."""
    adapter = ctx.adapters[spec["adapter"]]
    fetched = _fetch_scalar_source(series_id, adapter, spec, ctx)
    if fetched is not None:
        _, meta, stale = fetched
        _record(ctx, series_id, adapter, spec, meta, role, staleCache=stale, **extra)
