"""Regression tests for update_lock mutual exclusion, promote rollback/journal safety, and post-promote errors."""
from __future__ import annotations

import datetime as dt
import os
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

while not go.exists():
    time.sleep(0.005)

try:
    with update_lock(layout):
        with log_path.open("a", encoding="utf-8") as handle:
            handle.write(f"ENTER {os.getpid()} {time.monotonic():.6f}\\n")
        time.sleep(0.15)
        with log_path.open("a", encoding="utf-8") as handle:
            handle.write(f"EXIT {os.getpid()} {time.monotonic():.6f}\\n")
except UpdateLocked:
    with log_path.open("a", encoding="utf-8") as handle:
        handle.write(f"LOCKED {os.getpid()} {time.monotonic():.6f}\\n")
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
    time.sleep(0.1)
    go.write_text("1", encoding="utf-8")
    for proc in procs:
        out, err = proc.communicate(timeout=15)
        assert proc.returncode == 0, err or out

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
