"""The update run: fetch, normalize, report, validate, build, then promote everything or nothing."""
from __future__ import annotations

import contextlib
import datetime as dt
import fcntl
import json
import os
import shutil
import signal
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path

import numpy as np
import pandas as pd

from .build_frontend import finalize_manifest, write_frontend
from .config import Layout, load_registry
from .fetch import FetchContext, fetch_etf, fetch_optional, fetch_scalar
from .io_utils import atomic_write_json, atomic_write_parquet, raw_paths
from .market import run_market_stage
from .normalize import build_bundle
from .nyse_calendar import last_complete_session, sessions
from .overlap import build_overlap_reports
from .proxies import build_assets
from .sources import default_adapters
from .validation import Report, check_history, validate_artifacts, validate_data

PROMOTED_TREES = ("data/raw", "data/normalized", "data/reports", "data/state", "public/data")
# Trees replaced wholesale, so files from an older run cannot linger beside the new ones.
SYNCED_TREES = ("data/raw", "data/normalized")


class UpdateFailed(RuntimeError):
    pass


class UpdateLocked(RuntimeError):
    """Another update owns this tree. Nothing it is doing may be touched, including the run records."""


def _file_id(st: os.stat_result) -> tuple[int, int]:
    return (st.st_dev, st.st_ino)


def _pid_is_alive(raw: str) -> bool:
    try:
        pid = int(raw.strip())
    except ValueError:
        return False
    # The checkout guard reserves PID 1 across both normal operation and recovery.
    if pid == 1:
        return True
    # os.kill(0, 0) and negative PIDs signal process groups, not a single lock owner.
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _read_lock_content(fd: int) -> str:
    os.lseek(fd, 0, os.SEEK_SET)
    return os.read(fd, 64).decode("utf-8", errors="replace")


def _write_temp_lock(directory: Path) -> Path:
    fd, tmp_name = tempfile.mkstemp(prefix=".update.lock.", dir=directory)
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(str(os.getpid()))
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return tmp


def _unlink_if_same(path: Path, our_id: tuple[int, int]) -> None:
    try:
        if _file_id(os.lstat(path)) == our_id:
            path.unlink(missing_ok=True)
    except FileNotFoundError:
        pass


@contextlib.contextmanager
def update_lock(layout: Layout):
    """Take over a dead PID lock. Refuse a live owner or an empty lock with an unknown owner."""
    path = layout.lock_path
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = _write_temp_lock(path.parent)
    our_id = _file_id(os.lstat(tmp))
    acquired = False
    try:
        for _ in range(8):
            try:
                # Publish only after the PID is written so another run never sees an empty lock file.
                os.link(tmp, path)
            except FileExistsError:
                try:
                    fd = os.open(path, os.O_RDONLY)
                except FileNotFoundError:
                    continue
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX)
                    try:
                        current = os.lstat(path)
                    except FileNotFoundError:
                        continue
                    if _file_id(current) != _file_id(os.fstat(fd)):
                        continue
                    content = _read_lock_content(fd)
                    if not content.strip():
                        # An older writer can be paused between creating the file and writing its PID.
                        # It does not take flock and could still resume, no matter how long we wait.
                        raise UpdateLocked(f"업데이트 잠금의 소유자를 확인할 수 없음(빈 파일): {path}")
                    if _pid_is_alive(content):
                        raise UpdateLocked(f"다른 업데이트가 실행 중: {path}") from None
                    # Replace under flock on the dead inode so racing takers cannot unlink a winner's new lock.
                    os.replace(tmp, path)
                    acquired = True
                    break
                finally:
                    os.close(fd)
            else:
                acquired = True
                break
        else:
            raise UpdateLocked(f"잠금을 얻지 못함: {path}")
    except BaseException:
        _unlink_if_same(path, our_id)
        raise
    finally:
        tmp.unlink(missing_ok=True)
    try:
        yield
    finally:
        if acquired:
            _unlink_if_same(path, our_id)


def _prepare_stage(layout: Layout, mode: str, run_id: str) -> Layout:
    # Safe under the update lock: no other run can own anything in here.
    if layout.staging_dir.exists():
        shutil.rmtree(layout.staging_dir)
    stage = Layout(layout.staging_dir / run_id)
    stage.registry_path.parent.mkdir(parents=True)
    shutil.copy2(layout.registry_path, stage.registry_path)
    if layout.verification_dir.exists():
        shutil.copytree(layout.verification_dir, stage.verification_dir)
    if mode == "incremental" and layout.raw_dir.exists():
        shutil.copytree(layout.raw_dir, stage.raw_dir)
    return stage


def _collect(ctx: FetchContext, registry: dict) -> None:
    series = registry["series"]
    session_dates = sessions(registry["fetchStart"], ctx.cutoff)
    # SPY first: without it there is no calendar, so a Yahoo outage fails fast.
    for series_id in sorted((k for k, v in series.items() if v["kind"] == "etf"), key=lambda k: k != "SPY"):
        ctx.log(f"수집 {series_id}")
        fetch_etf(series_id, series[series_id], ctx)
        if "distributionSupplement" in series[series_id]:
            fetch_optional(series_id, series[series_id]["distributionSupplement"], "supplement", ctx)
        if "indexCrossCheck" in series[series_id]:
            fetch_optional(series_id, series[series_id]["indexCrossCheck"], "index_cross_check", ctx)
    for series_id, cfg in series.items():
        if cfg["kind"] == "etf":
            continue
        ctx.log(f"수집 {series_id}")
        fetch_scalar(series_id, cfg, ctx, session_dates)
        for spec in cfg.get("crossChecks", []):
            used_symbols = {e["symbol"] for e in ctx.used[series_id] if e["role"] == "primary"}
            if spec["symbol"] not in used_symbols:
                fetch_optional(series_id, spec, spec.get("role", "crossCheck"), ctx)


def _write_normalized(stage: Layout, bundle, assets: dict) -> None:
    directory = stage.normalized_dir
    dates = bundle.dates
    atomic_write_parquet(directory / "calendar.parquet", pd.DataFrame({"date": dates}))
    atomic_write_parquet(directory / "returns.parquet", pd.DataFrame({"date": dates, **{k: v.returns for k, v in assets.items()}}))
    dist_rows, segment_rows = [], []
    for asset_id, build in assets.items():
        for i in np.flatnonzero(np.isfinite(build.yields) & (build.yields != 0)):
            dist_rows.append({"asset": asset_id, "date": dates[int(i)], "y": float(build.yields[int(i)])})
        for segment in build.segments(dates):
            segment_rows.append({"asset": asset_id, "note": None, "staleDays": 0, **segment})
    atomic_write_parquet(directory / "distributions.parquet", pd.DataFrame(dist_rows, columns=["asset", "date", "y"]))
    atomic_write_parquet(directory / "segments.parquet", pd.DataFrame(segment_rows))
    atomic_write_parquet(directory / "riskfree.parquet", pd.DataFrame({"date": dates, "return": bundle.tbill}))
    atomic_write_parquet(directory / "fx.parquet", pd.DataFrame({"date": dates, "usdkrw": bundle.fx}))
    atomic_write_parquet(directory / "cpi.parquet", pd.DataFrame({"month": bundle.cpi_months, "value": bundle.cpi_values}))
    seasonally = bundle.primary("CPI")[0].get("seasonallyAdjusted", False)
    side = {
        "riskfree_source_id": bundle.source_id("TBILL3M"),
        "riskfree_source_label": bundle.source_label("TBILL3M"),
        "fx_source_label": bundle.source_label("USDKRW"),
        "cpi_source_label": bundle.source_label("CPI"),
        "cpi_seasonally_adjusted": "true" if seasonally else "false",
        "gold_source_label": bundle.source_label("GOLD"),
        "gold_base_note": f"첫 수익률({dates[1]})의 기준 고시는 {bundle.gold_base_fix}이다. " if bundle.gold_base_fix else "",
    }
    atomic_write_parquet(directory / "side_meta.parquet", pd.DataFrame({"key": list(side), "value": list(side.values())}))


def _coverage_report(bundle, assets: dict) -> dict:
    out = {}
    for asset_id, build in assets.items():
        nulls = int(np.isnan(build.returns[1:]).sum())
        out[asset_id] = {"firstDate": bundle.dates[0], "lastDate": bundle.dates[-1], "nullReturnDays": nulls, "actualFrom": build.actual_from, "segments": build.segments(bundle.dates)}
    return out


def _full_compare_due(previous: dict, registry: dict, started: dt.datetime) -> bool:
    """Whether this incremental run should request all history and diff it against the cache (CONTRACT 7)."""
    last = previous.get("lastFullCompareAt")
    if not last:
        return True
    return (started - dt.datetime.fromisoformat(last)).days >= registry.get("fullCompareEveryDays", 7)


def _update_state(previous: dict, ctx: FetchContext, registry: dict, bundle, finished: str, mode: str) -> dict:
    series_state = dict(previous.get("series", {}))
    for series_id, entries in ctx.used.items():
        primaries = [e for e in entries if e["role"] == "primary"]
        if not primaries:
            continue
        before = series_state.get(series_id, {})
        new_last = max(e["usedLast"] for e in primaries)
        changed = before.get("lastDate") != new_last or series_id in ctx.restatements or not before
        series_state[series_id] = {
            "lastDate": new_last,
            "lastUpdatedAt": finished if changed else before.get("lastUpdatedAt", finished),
            "lastCheckedAt": finished,
            "sources": [e["sourceId"] for e in primaries],
            "rowsAppendedLastRun": ctx.appended.get(series_id, sum(ctx.appended.get(f"{series_id}/{e['symbol']}", 0) for e in primaries)),
            "restatementsLastRun": ctx.restatements.get(series_id, []),
        }
    assets_state = {}
    for asset_id, asset in registry["assets"].items():
        dependencies = _asset_dependencies(asset, registry)
        assets_state[asset_id] = {
            "dataThrough": bundle.dates[-1],
            "lastUpdatedAt": max(series_state[s]["lastUpdatedAt"] for s in dependencies if s in series_state),
            "dependsOn": dependencies,
        }
    compared = finished if mode == "full" or ctx.full_compare else previous.get("lastFullCompareAt")
    return {"schemaVersion": 1, "dataThrough": bundle.dates[-1], "lastFullCompareAt": compared, "assets": assets_state, "series": series_state}


def _asset_dependencies(asset: dict, registry: dict) -> list[str]:
    needed: list[str] = []
    for segment in asset["chain"]:
        if segment["kind"] == "series":
            needed.append(segment["series"])
        elif segment["kind"] == "tbill":
            needed.append("TBILL3M")
        elif segment["kind"] == "gold_spot":
            needed.append("GOLD")
        elif segment["kind"] == "qld_synthetic":
            needed += [registry["parameters"]["qldSynthetic"]["underlying"], "TBILL3M"]
    return list(dict.fromkeys(needed))


REQUIRED_STAGED = (
    "data/normalized/returns.parquet", "data/normalized/calendar.parquet", "data/normalized/distributions.parquet",
    "data/normalized/segments.parquet", "data/normalized/riskfree.parquet", "data/normalized/fx.parquet",
    "data/normalized/cpi.parquet", "data/normalized/side_meta.parquet", "data/normalized/sources_used.json",
    "data/normalized/history_baseline.parquet", "data/normalized/history_baseline_cpi.parquet",
    "data/reports/overlap.json", "data/reports/index_tracking.json",
    "data/reports/validation.json", "data/state/update_state.json", "public/data/dataset.json", "public/data/manifest.json",
)


def check_stage_complete(stage: Layout, used: dict) -> None:
    """Promotion deletes files the stage does not have, so a stage that lost its contents must never get that far."""
    missing = [name for name in REQUIRED_STAGED if not (stage.root / name).is_file()]
    for entries in used["series"].values():
        for entry in entries:
            data_path, _ = raw_paths(stage.raw_dir, entry["sourceKey"], entry["symbol"])
            if not data_path.is_file():
                missing.append(str(data_path.relative_to(stage.root)))
    if missing:
        raise UpdateFailed(f"스테이지에 없는 파일 {len(missing)}개: {missing[:5]}")


def _copy_atomically(source: Path, target: Path) -> None:
    """A hard kill can land mid-copy, and recovery must never restore a truncated file."""
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_name(target.name + ".partial")
    shutil.copy2(source, partial)
    os.replace(partial, target)


def _restore_targets(
    layout: Layout,
    backup_root: Path,
    targets: list[list],
    original_ids: dict[str, tuple[int, int]] | None = None,
) -> None:
    """Restore every target listed in the promote journal, leaving untouched targets alone."""
    for name, existed in reversed(targets):
        target, backup = layout.root / name, backup_root / name
        if existed:
            if original_ids is not None and name in original_ids:
                try:
                    if _file_id(os.lstat(target)) == original_ids[name]:
                        continue
                except FileNotFoundError:
                    pass
            # No backup means this target was never touched, or an earlier recovery already restored it.
            if backup.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                os.replace(backup, target)
            elif not target.exists():
                raise UpdateFailed(f"승격 복구에 필요한 기존 파일과 백업이 모두 없음: {name}")
        else:
            target.unlink(missing_ok=True)


def recover_interrupted_promote(layout: Layout, log=print) -> bool:
    """A promote killed outright leaves its journal and backups behind. Put every file back before the stage is deleted."""
    path = layout.promote_journal_path
    if not path.exists():
        return False
    journal = json.loads(path.read_text(encoding="utf-8"))
    backup_root = layout.root / journal["backupRoot"]
    _restore_targets(layout, backup_root, journal["targets"])
    path.unlink()
    log(f"중단된 승격 복구: 파일 {len(journal['targets'])}개를 이전 상태로 되돌림")
    return True


def promote(stage: Layout, layout: Layout, *, before_commit: Callable[[], None] | None = None) -> None:
    """Move staged files into place with os.replace, restoring every file if any step fails or the run is interrupted.

    The journal is what a killed process cannot do for itself: the next run reads it and restores from the same backups.
    """
    pairs: list[tuple[Path, Path]] = []
    for tree in PROMOTED_TREES:
        source_root = stage.root / tree
        if source_root.exists():
            for path in source_root.rglob("*"):
                if path.is_file():
                    pairs.append((path, layout.root / path.relative_to(stage.root)))
    backup_root = stage.root / ".backup"
    keep = {target for _, target in pairs}
    leftovers = [path for tree in SYNCED_TREES if (layout.root / tree).exists()
                 for path in (layout.root / tree).rglob("*") if path.is_file() and path not in keep]
    targets = [[str(target.relative_to(layout.root)), target.exists()] for _, target in pairs] + [[str(path.relative_to(layout.root)), True] for path in leftovers]
    original_ids: dict[str, tuple[int, int]] = {}
    atomic_write_json(layout.promote_journal_path, {
        "backupRoot": str(backup_root.relative_to(layout.root)),
        "targets": targets,
    })
    try:
        for source, target in pairs:
            rel = str(target.relative_to(layout.root))
            if target.exists():
                original_ids[rel] = _file_id(os.lstat(target))
                backup = backup_root / target.relative_to(layout.root)
                _copy_atomically(target, backup)
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(source, target)
        for path in leftovers:
            rel = str(path.relative_to(layout.root))
            original_ids[rel] = _file_id(os.lstat(path))
            backup = backup_root / path.relative_to(layout.root)
            backup.parent.mkdir(parents=True, exist_ok=True)
            os.replace(path, backup)
    except BaseException:
        # Roll back from the persisted journal so an interrupt right after os.replace cannot skip a file,
        # while inode checks avoid re-replacing targets that were never modified.
        _restore_targets(layout, backup_root, targets, original_ids)
        layout.promote_journal_path.unlink(missing_ok=True)
        raise
    # Journal deletion commits the promotion. Give the caller enough information to recognize a
    # signal delivered after unlink has succeeded but before promote returns.
    if before_commit is not None:
        before_commit()
    layout.promote_journal_path.unlink()


def _read_state(layout: Layout) -> dict:
    if not layout.state_path.exists():
        return {}
    try:
        return json.loads(layout.state_path.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise UpdateFailed(f"{layout.state_path} 손상({exc}). 데이터는 그대로이며, 이 파일을 복구하거나 지우면 다음 실행이 전체 이력을 대조한다") from exc


def _record_run(layout: Layout, record: dict) -> None:
    """Failure or success summary. This and lastRun in the state file are the only writes a failed run makes."""
    atomic_write_json(layout.reports_dir / "last_run.json", record)
    try:
        state = _read_state(layout)
    except UpdateFailed:
        return  # the failure being recorded may be this very file, and it stays as found for the person who reads the message
    state["lastRun"] = {k: record[k] for k in ("mode", "status", "startedAt", "finishedAt", "error")}
    atomic_write_json(layout.state_path, state)


@contextlib.contextmanager
def _sigterm_as_exit():
    """Schedulers stop a job with SIGTERM. Raising inside the run gives it the same rollback as Ctrl-C (CONTRACT 1)."""
    if threading.current_thread() is not threading.main_thread():
        yield
        return

    def terminate(signum, _frame):
        raise SystemExit(128 + signum)

    previous = signal.signal(signal.SIGTERM, terminate)
    try:
        yield
    finally:
        signal.signal(signal.SIGTERM, previous)


def run_update(mode: str = "incremental", root: Path | str | None = None, adapters: dict | None = None, now: dt.datetime | None = None, log=print, accept_restatement: bool = False, init_baseline: bool = False) -> int:
    from .config import PROJECT_ROOT

    layout = Layout(Path(root) if root else PROJECT_ROOT)
    try:
        with _sigterm_as_exit(), update_lock(layout):
            code = _run_locked(mode, layout, adapters, now, log, accept_restatement, init_baseline)
            # The market stage (CONTRACT 9.5) follows a backtest stage that promoted. Whatever happens in it, the exit
            # code stays the backtest stage's: run_market_stage reports its own failures and does not raise for them.
            if code == 0:
                run_market_stage(layout, now, log, adapters)  # None means the wall clock; a given `now` is the update's own clock (CONTRACT 9.5)
            return code
    except UpdateLocked as exc:
        log(f"업데이트 시작하지 않음, 기존 데이터 그대로 둠. 원인: {exc}")
        return 1


def _run_locked(mode: str, layout: Layout, adapters: dict | None, now: dt.datetime | None, log, accept_restatement: bool, init_baseline: bool) -> int:
    started = now or dt.datetime.now(dt.timezone.utc)
    started_iso = started.astimezone(dt.timezone.utc).isoformat(timespec="seconds")
    run_id = "run-" + started.strftime("%Y%m%dT%H%M%S")
    record = {"mode": mode, "status": "failed", "startedAt": started_iso, "finishedAt": None, "error": None, "cutoff": None, "attempts": [], "failedChecks": [], "initBaseline": init_baseline}
    ctx = None
    report: Report | None = None
    promotion_ready = False
    recorded = False

    def ready_to_commit() -> None:
        nonlocal promotion_ready
        promotion_ready = True

    try:
        recover_interrupted_promote(layout, log)
        registry = load_registry(layout.registry_path)
        cutoff = last_complete_session(started)
        record["cutoff"] = cutoff
        log(f"모드 {mode}, 마지막 완료 거래일 {cutoff} (진행 중 세션의 봉은 버린다)")
        stage = _prepare_stage(layout, mode, run_id)
        previous_state = _read_state(layout)
        full_compare = mode == "incremental" and _full_compare_due(previous_state, registry, started)
        if full_compare:
            log("전체 이력 대조 주기: 모든 시계열의 전 구간을 받아 저장본과 비교한다")
        ctx = FetchContext(
            layout=stage, mode=mode, adapters=adapters or default_adapters(), cutoff=cutoff,
            fetch_start=registry["fetchStart"], tail_days=registry["tailWindowCalendarDays"], now_iso=started_iso, log=log,
            full_compare=full_compare,
        )
        _collect(ctx, registry)
        last_compare = started_iso if mode == "full" or full_compare else previous_state.get("lastFullCompareAt")
        used = {"series": ctx.used, "attempts": ctx.attempts, "restatements": ctx.restatements, "cutoff": cutoff, "historyRefresh": {"lastFullCompare": last_compare}}

        bundle, trim_note = build_bundle(stage, registry, used)
        if trim_note:
            log(f"달력 조정: {trim_note}")
        used["supplementsApplied"] = bundle.supplements
        used["correctionsApplied"] = bundle.corrections
        assets = build_assets(bundle)
        _write_normalized(stage, bundle, assets)
        atomic_write_json(stage.normalized_dir / "sources_used.json", used)
        atomic_write_json(stage.reports_dir / "coverage.json", _coverage_report(bundle, assets))

        report, _ = validate_data(stage, registry, started, used)
        check_history(report, layout, stage, registry, accept_restatement, init_baseline)
        atomic_write_json(stage.reports_dir / "validation.json", report.to_dict())
        if not report.passed:
            raise UpdateFailed(f"검증 실패 {len(report.failures)}건")
        # After validation, so bad inputs end in a named check rather than in whatever a report cannot compute from them.
        overlap_reports = build_overlap_reports(bundle, assets)
        atomic_write_json(stage.reports_dir / "overlap.json", overlap_reports)
        atomic_write_json(stage.reports_dir / "index_tracking.json", report.index_tracking)
        write_frontend(stage, registry, used, overlap_reports, report.index_tracking, report.to_dict(), started_iso)
        validate_artifacts(stage, report)
        atomic_write_json(stage.reports_dir / "validation.json", report.to_dict())
        if not report.passed:
            raise UpdateFailed(f"산출물 검증 실패 {len(report.failures)}건")
        finalize_manifest(stage, report.to_dict())

        state = _update_state(previous_state, ctx, registry, bundle, started_iso, mode)
        atomic_write_json(stage.state_path, state)
        check_stage_complete(stage, used)
        promote(stage, layout, before_commit=ready_to_commit)
        record.update(status="ok", attempts=ctx.attempts, restatements=ctx.restatements, appended=ctx.appended, dataThrough=bundle.dates[-1], acceptedRestatement=accept_restatement)
        record["finishedAt"] = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
        _record_run(layout, record)
        recorded = True
        shutil.rmtree(layout.staging_dir, ignore_errors=True)
        log(f"완료: 데이터 {bundle.dates[0]}~{bundle.dates[-1]}, 검사 {len(report.checks)}건 통과")
        return 0
    except Exception as exc:
        journal_left = layout.promote_journal_path.exists()
        if promotion_ready and not journal_left:
            detail = f"{type(exc).__name__}: {exc}"
            if not recorded:
                record["status"] = "ok"
                record["error"] = f"승격 후 기록 실패: {detail}"
                record["finishedAt"] = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
                with contextlib.suppress(Exception):
                    _record_run(layout, record)
            with contextlib.suppress(Exception):
                log(f"데이터 승격은 완료됐으나 후처리 중 오류 발생(data/normalized와 public/data는 이미 갱신됨). 원인: {detail}")
            return 1
        detail = f"{type(exc).__name__}: {exc}"
        if journal_left:
            record["error"] = f"복구 미완료(다음 실행이 {layout.promote_journal_path.name}로 다시 시도, 같은 원인이면 사람이 확인): {detail}"
        else:
            record["error"] = detail
        if ctx is not None:
            record["attempts"] = ctx.attempts
        if report is not None:
            record["failedChecks"] = report.failures
            for failure in report.failures:
                log(f"  실패 {failure['name']}: {failure['detail']}")
        record["finishedAt"] = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
        _record_run(layout, record)
        if journal_left:
            log(f"업데이트 실패, 복구 미완료({layout.promote_journal_path} 남음). 다음 실행이 저널로 다시 시도함, 같은 원인으로 또 실패하면 사람이 확인해야 함. 원인: {record['error']}")
        else:
            log(f"업데이트 실패, data/normalized와 public/data는 그대로 둠. 원인: {record['error']}")
        return 1
    except BaseException as exc:  # Ctrl-C or SIGTERM: report whether recovery or commit already happened.
        if not recorded:
            journal_left = layout.promote_journal_path.exists()
            if promotion_ready and not journal_left:
                prefix = "승격 후 중단됨"
                record["status"] = "ok"
            elif journal_left:
                prefix = f"중단됨, 복구 미완료(다음 실행이 {layout.promote_journal_path.name}로 다시 시도, 같은 원인이면 사람이 확인)"
            else:
                prefix = "중단됨"
            record["error"] = f"{prefix}: {type(exc).__name__}"
            record["finishedAt"] = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
            with contextlib.suppress(Exception):
                _record_run(layout, record)
        raise
