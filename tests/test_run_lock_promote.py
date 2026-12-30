"""Regression tests for update_lock mutual exclusion, promote rollback/journal safety, and post-promote errors."""
from __future__ import annotations

import datetime as dt
import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

import pipeline.run as run_module
from pipeline.config import PROJECT_ROOT, Layout
from pipeline.run import UpdateLocked, promote, recover_interrupted_promote, run_update, update_lock
from tests.conftest import NOW, FakeMarket, fake_adapters, read_json

LATER = NOW + dt.timedelta(days=1)  # 2021-02-02, after the close
quiet = lambda *_: None  # noqa: E731


def _make_stage(root: Path, files: dict[str, str], leftovers: dict[str, str] | None = None, existing: dict[str, str] | None = None):
    layout = Layout(root)
    stage = Layout(layout.staging_dir / "run-test")
    for rel, content in files.items():
        src = stage.root / rel
        src.parent.mkdir(parents=True, exist_ok=True)
        src.write_text(content, encoding="utf-8")
    for rel, content in (existing or {}).items():
        dst = layout.root / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(content, encoding="utf-8")
    for rel, content in (leftovers or {}).items():
        dst = layout.root / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(content, encoding="utf-8")
    return stage, layout


def test_update_lock_does_not_allow_hijack_before_pid_written(tmp_path, monkeypatch):
    """A second caller arriving while the first is creating the lock must never enter at the same time."""
    layout = Layout(tmp_path)
    created = threading.Event()
    proceed = threading.Event()
    real_open = os.open
    real_link = os.link
    active = 0
    max_active = 0
    count_lock = threading.Lock()
    results: list[str] = []
    errors: list[BaseException] = []

    def pausing_open(path, flags, *args, **kwargs):
        fd = real_open(path, flags, *args, **kwargs)
        if Path(path) == layout.lock_path and (flags & os.O_EXCL):
            created.set()
            proceed.wait(timeout=2)
        return fd

    def pausing_link(src, dst):
        if Path(dst) == layout.lock_path:
            created.set()
            proceed.wait(timeout=2)
        return real_link(src, dst)

    monkeypatch.setattr(run_module.os, "open", pausing_open)
    monkeypatch.setattr(run_module.os, "link", pausing_link)

    def first():
        nonlocal active, max_active
        try:
            with update_lock(layout):
                with count_lock:
                    active += 1
                    max_active = max(max_active, active)
                results.append("first-acquired")
                time.sleep(0.05)
                with count_lock:
                    active -= 1
        except UpdateLocked:
            results.append("first-locked")
        except BaseException as exc:
            errors.append(exc)

    def second():
        nonlocal active, max_active
        created.wait(timeout=2)
        try:
            with update_lock(layout):
                with count_lock:
                    active += 1
                    max_active = max(max_active, active)
                results.append("second-acquired")
                proceed.set()
                time.sleep(0.05)
                with count_lock:
                    active -= 1
        except UpdateLocked:
            results.append("second-locked")
        except BaseException as exc:
            errors.append(exc)
        finally:
            proceed.set()

    t1 = threading.Thread(target=first)
    t2 = threading.Thread(target=second)
    t1.start()
    t2.start()
    t1.join(timeout=5)
    t2.join(timeout=5)

    assert not errors
    assert max_active == 1, f"expected mutual exclusion, got max_active={max_active}, results={results}"
    assert results.count("first-acquired") + results.count("second-acquired") == 1
    assert results.count("first-locked") + results.count("second-locked") == 1
    assert not layout.lock_path.exists()
    assert not list((tmp_path / "data").glob(".update.lock.*"))


LOCK_RACE_SCRIPT = """
import os, sys, time
from pathlib import Path
from pipeline.config import Layout
from pipeline.run import UpdateLocked, update_lock

root = Path(sys.argv[1])
go = Path(sys.argv[2])
log_path = Path(sys.argv[3])
layout = Layout(root)
(root / f"ready-{os.getpid()}").touch()
deadline = time.monotonic() + 15

while not go.exists():
    assert time.monotonic() < deadline, "start barrier timed out"
    time.sleep(0.005)

try:
    with update_lock(layout):
        with log_path.open("a", encoding="utf-8") as handle:
            handle.write(f"ENTER {os.getpid()} {time.monotonic():.6f}\\n")
        while len(list(root.glob("blocked-*"))) < 3:
            assert time.monotonic() < deadline, "contenders did not finish while the lock was held"
            time.sleep(0.005)
        with log_path.open("a", encoding="utf-8") as handle:
            handle.write(f"EXIT {os.getpid()} {time.monotonic():.6f}\\n")
except UpdateLocked:
    with log_path.open("a", encoding="utf-8") as handle:
        handle.write(f"LOCKED {os.getpid()} {time.monotonic():.6f}\\n")
    (root / f"blocked-{os.getpid()}").touch()
"""


def test_update_lock_dead_lock_takeover_is_mutually_exclusive(tmp_path):
    """When four processes race to take over a dead PID lock, exactly one may enter."""
    layout = Layout(tmp_path)
    layout.lock_path.parent.mkdir(parents=True, exist_ok=True)
    layout.lock_path.write_text("99999999", encoding="utf-8")
    go = tmp_path / "go"
    log_path = tmp_path / "events.log"

    procs = [
        subprocess.Popen(
            [sys.executable, "-c", LOCK_RACE_SCRIPT, str(tmp_path), str(go), str(log_path)],
            cwd=PROJECT_ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        for _ in range(4)
    ]
    try:
        deadline = time.monotonic() + 12
        while len(list(tmp_path.glob("ready-*"))) < len(procs):
            assert time.monotonic() < deadline, "workers did not reach the start barrier"
            time.sleep(0.01)
        go.touch()
        for proc in procs:
            out, err = proc.communicate(timeout=15)
            assert proc.returncode == 0, err or out
    finally:
        for proc in procs:
            if proc.poll() is None:
                proc.kill()
                proc.communicate(timeout=5)

    lines = log_path.read_text(encoding="utf-8").splitlines()
    enters = [line for line in lines if line.startswith("ENTER ")]
    exits = [line for line in lines if line.startswith("EXIT ")]
    locked = [line for line in lines if line.startswith("LOCKED ")]
    assert len(enters) == 1, f"expected 1 winner, got lines={lines}"
    assert len(exits) == 1
    assert len(locked) == 3
    assert not layout.lock_path.exists()
    assert not list((tmp_path / "data").glob(".update.lock.*"))


def test_update_lock_release_preserves_replaced_lock(tmp_path):
    """If the lock file was replaced by another inode, exiting the context must not unlink it."""
    layout = Layout(tmp_path)
    with update_lock(layout):
        other = tmp_path / "other.lock"
        other.write_text("1", encoding="utf-8")
        os.replace(other, layout.lock_path)
    assert layout.lock_path.exists()
    assert layout.lock_path.read_text(encoding="utf-8") == "1"


def test_interrupt_right_after_replace_existing_file_rolls_back_and_clears_journal(tmp_path, monkeypatch):
    """KeyboardInterrupt right after os.replace on an existing target restores the old file and removes the journal."""
    target_rel = "public/data/dataset.json"
    stage, layout = _make_stage(
        tmp_path,
        files={target_rel: '{"v": "new"}'},
        existing={target_rel: '{"v": "old"}'},
    )
    target = layout.root / target_rel
    real_replace = os.replace

    fired = False

    def interrupt_after_replace(src, dst):
        nonlocal fired
        real_replace(src, dst)
        if not fired and Path(dst) == target:
            fired = True
            raise KeyboardInterrupt

    monkeypatch.setattr(run_module.os, "replace", interrupt_after_replace)
    with pytest.raises(KeyboardInterrupt):
        promote(stage, layout)

    assert target.read_text(encoding="utf-8") == '{"v": "old"}'
    assert not layout.promote_journal_path.exists()
    assert recover_interrupted_promote(layout, quiet) is False


def test_interrupt_right_after_replace_new_file_removes_it_and_clears_journal(tmp_path, monkeypatch):
    """KeyboardInterrupt right after os.replace on a new target removes the new file and removes the journal."""
    target_rel = "public/data/dataset.json"
    stage, layout = _make_stage(
        tmp_path,
        files={target_rel: '{"v": "new"}'},
        existing={},
    )
    target = layout.root / target_rel
    real_replace = os.replace

    fired = False

    def interrupt_after_replace(src, dst):
        nonlocal fired
        real_replace(src, dst)
        if not fired and Path(dst) == target:
            fired = True
            raise KeyboardInterrupt

    monkeypatch.setattr(run_module.os, "replace", interrupt_after_replace)
    with pytest.raises(KeyboardInterrupt):
        promote(stage, layout)

    assert not target.exists()
    assert not layout.promote_journal_path.exists()
    assert recover_interrupted_promote(layout, quiet) is False


def test_interrupt_right_after_leftover_replace_restores_leftover(tmp_path, monkeypatch):
    """KeyboardInterrupt right after moving a leftover file to backup restores the leftover and clears the journal."""
    leftover_rel = "data/raw/old_series.parquet"
    stage, layout = _make_stage(
        tmp_path,
        files={"public/data/dataset.json": '{"v": "new"}'},
        leftovers={leftover_rel: "old-raw"},
    )
    leftover = layout.root / leftover_rel
    real_replace = os.replace

    def interrupt_after_leftover_move(src, dst):
        real_replace(src, dst)
        if Path(src) == leftover:
            raise KeyboardInterrupt

    monkeypatch.setattr(run_module.os, "replace", interrupt_after_leftover_move)
    with pytest.raises(KeyboardInterrupt):
        promote(stage, layout)

    assert leftover.read_text(encoding="utf-8") == "old-raw"
    assert not (layout.root / "public/data/dataset.json").exists()
    assert not layout.promote_journal_path.exists()


@pytest.mark.parametrize("existed", [True, False])
def test_journal_survives_when_rollback_fails_and_recovers_on_restart(tmp_path, monkeypatch, existed):
    """If rollback fails, the journal remains on disk and recover_interrupted_promote finishes the rollback."""
    target_rel = "public/data/dataset.json"
    existing = {target_rel: '{"v": "old"}'} if existed else {}
    stage, layout = _make_stage(
        tmp_path,
        files={target_rel: '{"v": "new"}'},
        existing=existing,
    )
    target = layout.root / target_rel
    real_replace = os.replace
    real_unlink = Path.unlink
    interrupted = False

    def interrupt_then_fail_rollback(src, dst):
        nonlocal interrupted
        if interrupted:
            raise OSError("rollback io error")
        real_replace(src, dst)
        if Path(dst) == target:
            interrupted = True
            raise KeyboardInterrupt

    def fail_target_unlink(self, missing_ok=False):
        if interrupted and self == target:
            raise OSError("rollback io error")
        return real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(run_module.os, "replace", interrupt_then_fail_rollback)
    monkeypatch.setattr(Path, "unlink", fail_target_unlink)
    with pytest.raises(OSError, match="rollback io error"):
        promote(stage, layout)

    assert layout.promote_journal_path.exists()
    monkeypatch.setattr(run_module.os, "replace", real_replace)
    monkeypatch.setattr(Path, "unlink", real_unlink)
    assert recover_interrupted_promote(layout, quiet) is True
    assert not layout.promote_journal_path.exists()
    if existed:
        assert target.read_text(encoding="utf-8") == '{"v": "old"}'
    else:
        assert not target.exists()


def test_post_promote_record_failure_reports_promotion_already_happened(project, monkeypatch):
    """If _record_run fails after promote succeeded, logs must not claim data was left untouched."""
    real_record = run_module._record_run
    calls = 0

    def fail_once(layout, record):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise OSError("disk full on last_run.json")
        return real_record(layout, record)

    lines: list[str] = []
    monkeypatch.setattr(run_module, "_record_run", fail_once)
    code = run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=lines.append)

    assert code == 1
    assert any("승격은 완료" in line for line in lines), lines
    assert not any("그대로 둠" in line for line in lines), lines
    record = read_json(project.reports_dir / "last_run.json")
    assert record["status"] == "ok"
    assert "승격 후 기록 실패" in record["error"]


def test_post_promote_log_failure_does_not_overwrite_ok_record(project):
    """If the completion log fails after _record_run succeeded, last_run.json stays ok without error."""
    def flaky_log(msg: str) -> None:
        if msg.startswith("완료:"):
            raise OSError("broken pipe")

    code = run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=flaky_log)

    assert code == 1
    record = read_json(project.reports_dir / "last_run.json")
    assert record["status"] == "ok"
    assert record["error"] is None


@pytest.mark.parametrize("raw_pid", ["0", "-1", "-12345", "not-a-pid"])
def test_update_lock_treats_non_positive_and_invalid_pid_as_dead(tmp_path, raw_pid):
    """PID 0 and negative PIDs must not be passed to os.kill as process-group probes."""
    layout = Layout(tmp_path)
    layout.lock_path.parent.mkdir(parents=True, exist_ok=True)
    layout.lock_path.write_text(raw_pid, encoding="utf-8")
    with update_lock(layout):
        assert int(layout.lock_path.read_text(encoding="utf-8")) == os.getpid()
    assert not layout.lock_path.exists()


def test_update_lock_refuses_empty_lock_from_paused_legacy_writer(tmp_path):
    """The writer may still resume after the contender has finished."""
    layout = Layout(tmp_path)
    layout.lock_path.parent.mkdir(parents=True, exist_ok=True)
    with layout.lock_path.open("x", encoding="utf-8") as handle:
        with pytest.raises(UpdateLocked, match="빈 파일"):
            with update_lock(layout):
                pytest.fail("must not steal the lock while the legacy writer is paused")
        assert layout.lock_path.read_text(encoding="utf-8") == ""
        handle.write(str(os.getpid()))
    assert layout.lock_path.read_text(encoding="utf-8") == str(os.getpid())


@pytest.mark.parametrize("content", ["", " \n"])
def test_empty_lock_prevents_run_without_touching_run_records(tmp_path, content):
    layout = Layout(tmp_path)
    layout.lock_path.parent.mkdir(parents=True, exist_ok=True)
    layout.lock_path.write_text(content, encoding="utf-8")
    lines: list[str] = []
    assert run_update(root=tmp_path, log=lines.append) == 1
    assert any("빈 파일" in line for line in lines)
    assert layout.lock_path.read_text(encoding="utf-8") == content
    assert not layout.staging_dir.exists()
    assert not layout.reports_dir.exists()


def test_sigterm_after_journal_deletion_reports_committed_promotion(project, monkeypatch):
    target = project.root / "public/data/dataset.json"
    original = target.read_bytes()
    real_unlink = Path.unlink

    def signal_after_commit(path, *args, **kwargs):
        real_unlink(path, *args, **kwargs)
        if path == project.promote_journal_path:
            signal.raise_signal(signal.SIGTERM)

    monkeypatch.setattr(Path, "unlink", signal_after_commit)
    with pytest.raises(SystemExit) as exc:
        run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=quiet)

    assert exc.value.code == 128 + signal.SIGTERM
    assert target.read_bytes() != original
    assert not project.lock_path.exists()
    assert recover_interrupted_promote(project, quiet) is False
    record = read_json(project.reports_dir / "last_run.json")
    assert record["status"] == "ok"
    assert record["error"] == "승격 후 중단됨: SystemExit"


def test_missing_original_and_backup_keep_journal_and_stage(tmp_path):
    stage, layout = _make_stage(tmp_path, files={"public/data/dataset.json": "staged"})
    rel = "data/raw/missing.parquet"
    backup = stage.root / ".backup"
    layout.promote_journal_path.write_text(json.dumps({
        "backupRoot": str(backup.relative_to(layout.root)),
        "targets": [[rel, True]],
    }), encoding="utf-8")

    lines: list[str] = []
    assert run_update(root=tmp_path, log=lines.append) == 1
    assert layout.promote_journal_path.exists()
    assert (stage.root / "public/data/dataset.json").read_text(encoding="utf-8") == "staged"
    assert any("복구 미완료" in line and rel in line for line in lines)
    record = read_json(layout.reports_dir / "last_run.json")
    assert "기존 파일과 백업이 모두 없음" in record["error"]


def test_run_update_reports_incomplete_recovery_when_journal_remains(project, monkeypatch):
    """When rollback fails and leaves promote_journal.json behind, logs and last_run.json must say recovery is incomplete."""
    target_rel = "public/data/dataset.json"
    leftover = project.raw_dir / "old_leftover.parquet"
    leftover.write_text("leftover-bytes", encoding="utf-8")
    original_dataset = (project.root / target_rel).read_text(encoding="utf-8")
    real_replace = os.replace
    interrupted = False

    def fail_during_leftover_rollback(src, dst):
        nonlocal interrupted
        if interrupted and Path(dst) == leftover:
            raise OSError("rollback io error on leftover")
        real_replace(src, dst)
        if not interrupted and Path(src) == leftover:
            interrupted = True
            raise KeyboardInterrupt

    lines: list[str] = []
    monkeypatch.setattr(run_module.os, "replace", fail_during_leftover_rollback)
    stage, _ = _make_stage(project.root, files={target_rel: '{"v": "new"}'})
    with pytest.raises(OSError, match="rollback io error on leftover"):
        promote(stage, project)

    # Also verify run_update's user-facing guidance when rollback fails and leaves the journal behind.
    assert project.promote_journal_path.exists()
    monkeypatch.setattr(run_module.os, "replace", real_replace)
    assert recover_interrupted_promote(project, quiet) is True
    assert not project.promote_journal_path.exists()
    assert leftover.read_text(encoding="utf-8") == "leftover-bytes"
    assert (project.root / target_rel).read_text(encoding="utf-8") == original_dataset

    # Now trigger the same failure through run_update() and verify the message and last_run.json.
    real_restore = run_module._restore_targets

    def fail_restore(layout, backup_root, targets, original_ids=None):
        raise OSError("rollback failed")

    monkeypatch.setattr(run_module, "_restore_targets", fail_restore)
    def interrupt_manifest(src, dst):
        real_replace(src, dst)
        if str(dst).endswith("manifest.json") and ".staging" not in str(dst):
            raise RuntimeError("promote boom")
    monkeypatch.setattr(run_module.os, "replace", interrupt_manifest)
    code = run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=lines.append)

    assert code == 1
    assert project.promote_journal_path.exists()
    assert any("복구 미완료" in line and "다음 실행이 저널로 다시 시도" in line for line in lines), lines
    assert not any("그대로 둠" in line for line in lines), lines
    record = read_json(project.reports_dir / "last_run.json")
    assert record["status"] == "failed"
    assert "복구 미완료" in record["error"] and ".promote_journal.json" in record["error"]

    # Next run recovers from the leftover journal before deleting the stage and succeeds.
    monkeypatch.setattr(run_module, "_restore_targets", real_restore)
    monkeypatch.setattr(run_module.os, "replace", real_replace)
    assert recover_interrupted_promote(project, quiet) is True
    assert not project.promote_journal_path.exists()
    assert (project.root / target_rel).read_text(encoding="utf-8") == original_dataset
