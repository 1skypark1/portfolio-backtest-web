"""Losing the history baseline must fail loudly; only --init-baseline may write a new one (CONTRACT 7)."""
import inspect
from pathlib import Path

import pandas as pd
import pytest

import pipeline
import pipeline.run as run_module
import scripts.update_data as script
from pipeline.run import run_update
from pipeline.validation import run_full_validation
from tests.conftest import NOW, FakeMarket, fake_adapters, hash_tree, new_project, read_json

quiet = lambda *_: None  # noqa: E731


def protected(layout):
    return hash_tree(layout.normalized_dir, layout.public_data_dir)


def failed_checks(layout):
    return {c["name"]: c["detail"] for c in read_json(layout.reports_dir / "last_run.json")["failedChecks"]}


def update(layout, **kwargs):
    return run_update("full", root=layout.root, adapters=fake_adapters(FakeMarket()), now=NOW, log=quiet, **kwargs)


def rewrite_gld_history(market):
    frame = market.frames["GLD"]
    frame.loc[frame["date"].between("2012-01-02", "2012-12-31"), "close"] *= 1.01


def baseline_bytes(layout):
    return {path.name: path.read_bytes() for path in (layout.history_baseline_path, layout.history_baseline_cpi_path)}


def nudge_returns_baseline(layout):
    """Moves one reviewed value by less than the tolerance, so only a kept baseline still holds it afterwards."""
    frame = pd.read_parquet(layout.history_baseline_path)
    row = frame["GLD"].first_valid_index() + 5
    frame.loc[row, "GLD"] += 1e-5
    frame.to_parquet(layout.history_baseline_path)
    return frame.loc[row, "date"], frame.loc[row, "GLD"]


def returns_baseline_value(layout, nudged):
    return pd.read_parquet(layout.history_baseline_path).set_index("date").loc[nudged[0], "GLD"]


def nudge_cpi_baseline(layout):
    frame = pd.read_parquet(layout.history_baseline_cpi_path)
    frame.loc[5, "value"] *= 1 + 1e-4
    frame.to_parquet(layout.history_baseline_cpi_path)
    return frame.loc[5, "month"], frame.loc[5, "value"]


def cpi_baseline_value(layout, nudged):
    return pd.read_parquet(layout.history_baseline_cpi_path).set_index("month").loc[nudged[0], "value"]


def test_tests_import_the_checkout_they_live_in():
    assert Path(pipeline.__file__).resolve().is_relative_to(Path(__file__).resolve().parents[1])


def test_init_baseline_defaults_to_false_everywhere():
    assert inspect.signature(run_update).parameters["init_baseline"].default is False
    assert inspect.signature(run_module._run_locked).parameters["init_baseline"].default is inspect.Parameter.empty
    from pipeline.validation import check_history

    assert inspect.signature(check_history).parameters["init_baseline"].default is False


# --- First build ---------------------------------------------------------------------------------------------

def test_first_build_without_the_flag_fails_and_writes_no_data(tmp_path):
    layout = new_project(tmp_path)
    assert update(layout) == 1
    assert not layout.normalized_dir.exists() and not layout.public_data_dir.exists()
    detail = failed_checks(layout)["history.baseline_present"]
    assert "--init-baseline" in detail and "소유자" in detail
    assert read_json(layout.reports_dir / "last_run.json")["initBaseline"] is False


def test_first_build_with_the_flag_writes_the_baseline_and_records_it(tmp_path):
    layout = new_project(tmp_path)
    assert update(layout, init_baseline=True) == 0
    assert layout.history_baseline_path.is_file() and layout.history_baseline_cpi_path.is_file()
    assert read_json(layout.reports_dir / "last_run.json")["initBaseline"] is True
    manifest = read_json(layout.public_data_dir / "manifest.json")
    check = next(c for c in manifest["validation"]["checks"] if c["name"] == "history.baseline_present")
    assert "--init-baseline" in check["detail"]


# --- Previous build present, baseline lost -------------------------------------------------------------------

LOSSES = {
    "both": ("history_baseline.parquet", "history_baseline_cpi.parquet"),
    "returns_baseline": ("history_baseline.parquet",),
    "cpi_baseline": ("history_baseline_cpi.parquet",),
}


@pytest.mark.parametrize("lost", LOSSES)
def test_lost_baseline_fails_without_the_flag_and_keeps_existing_data(project, lost):
    for name in LOSSES[lost]:
        (project.normalized_dir / name).unlink()
    before = protected(project)
    assert update(project) == 1
    assert protected(project) == before
    detail = failed_checks(project)["history.baseline_present"]
    assert "--init-baseline" in detail and all(name in detail for name in LOSSES[lost])


@pytest.mark.parametrize("lost", LOSSES)
def test_lost_baseline_with_the_flag_is_rebuilt_from_the_previous_build(project, lost):
    for name in LOSSES[lost]:
        (project.normalized_dir / name).unlink()
    assert update(project, init_baseline=True) == 0
    assert project.history_baseline_path.is_file() and project.history_baseline_cpi_path.is_file()
    assert read_json(project.reports_dir / "last_run.json")["initBaseline"] is True
    assert run_full_validation(project, NOW).passed


def test_lost_baseline_with_the_flag_still_compares_against_the_previous_build(project):
    (project.normalized_dir / "history_baseline.parquet").unlink()
    (project.normalized_dir / "history_baseline_cpi.parquet").unlink()
    before = protected(project)
    market = FakeMarket()
    rewrite_gld_history(market)
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet, init_baseline=True) == 1
    assert protected(project) == before
    assert "history.returns_unchanged" in failed_checks(project)
    assert "history.baseline_present" not in failed_checks(project)


# --- A complete baseline is never replaced -------------------------------------------------------------------

def test_flag_with_a_complete_baseline_fails_instead_of_being_a_no_op(project):
    before = protected(project)
    assert update(project, init_baseline=True) == 1
    assert protected(project) == before
    detail = failed_checks(project)["history.baseline_present"]
    assert "이미 있" in detail and "--init-baseline" in detail


def test_lost_returns_compares_against_the_baseline_and_keeps_its_values(project):
    nudged = nudge_returns_baseline(project)
    cpi = nudge_cpi_baseline(project)
    (project.normalized_dir / "returns.parquet").unlink()
    assert update(project) == 0
    assert returns_baseline_value(project, nudged) == nudged[1]
    assert cpi_baseline_value(project, cpi) == cpi[1]
    manifest = read_json(project.public_data_dir / "manifest.json")
    check = next(c for c in manifest["validation"]["checks"] if c["name"] == "history.baseline_present")
    assert "returns.parquet" in check["detail"]


@pytest.mark.parametrize("mode", ["full", "incremental"])
def test_losing_the_whole_previous_build_keeps_the_baseline_values(project, mode):
    nudged = nudge_returns_baseline(project)
    for path in project.normalized_dir.iterdir():
        if not path.name.startswith("history_baseline"):
            path.unlink()
    assert run_update(mode, root=project.root, adapters=fake_adapters(FakeMarket()), now=NOW, log=quiet) == 0
    assert returns_baseline_value(project, nudged) == nudged[1]
    assert (project.normalized_dir / "returns.parquet").is_file()


def test_lost_returns_still_catches_a_rewritten_past(project):
    baseline = baseline_bytes(project)
    (project.normalized_dir / "returns.parquet").unlink()
    market = FakeMarket()
    rewrite_gld_history(market)
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet) == 1
    assert "history.returns_unchanged" in failed_checks(project)
    assert baseline_bytes(project) == baseline


def test_lost_returns_still_catches_data_moving_backwards(project):
    (project.normalized_dir / "returns.parquet").unlink()
    market = FakeMarket(last_bar="2021-01-15")
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet) == 1
    assert "history.data_through" in failed_checks(project)


def test_flag_with_lost_returns_and_a_complete_baseline_fails_and_leaves_it_byte_identical(project):
    baseline = baseline_bytes(project)
    (project.normalized_dir / "returns.parquet").unlink()
    before = protected(project)
    assert update(project, init_baseline=True) == 1
    assert protected(project) == before
    assert baseline_bytes(project) == baseline
    assert "이미 있" in failed_checks(project)["history.baseline_present"]


@pytest.mark.parametrize("returns_lost", [False, True])
def test_a_surviving_returns_baseline_keeps_its_values_under_the_flag(project, returns_lost):
    nudged = nudge_returns_baseline(project)
    (project.normalized_dir / "history_baseline_cpi.parquet").unlink()
    if returns_lost:
        (project.normalized_dir / "returns.parquet").unlink()
    before = protected(project)
    assert update(project) == 1
    assert protected(project) == before
    assert update(project, init_baseline=True) == 0
    assert returns_baseline_value(project, nudged) == nudged[1]
    assert project.history_baseline_cpi_path.is_file()


@pytest.mark.parametrize("returns_lost", [False, True])
def test_a_surviving_cpi_baseline_keeps_its_values_under_the_flag(project, returns_lost):
    cpi = nudge_cpi_baseline(project)
    (project.normalized_dir / "history_baseline.parquet").unlink()
    if returns_lost:
        (project.normalized_dir / "returns.parquet").unlink()
    assert update(project, init_baseline=True) == 0
    assert cpi_baseline_value(project, cpi) == cpi[1]
    assert project.history_baseline_path.is_file()


def test_lost_returns_and_lost_baseline_without_the_flag_fails(project):
    for name in ("returns.parquet", "history_baseline.parquet", "history_baseline_cpi.parquet"):
        (project.normalized_dir / name).unlink()
    before = protected(project)
    assert update(project) == 1
    assert protected(project) == before


def test_lost_returns_and_lost_baseline_with_the_flag_starts_over(project):
    for name in ("returns.parquet", "history_baseline.parquet", "history_baseline_cpi.parquet"):
        (project.normalized_dir / name).unlink()
    assert update(project, init_baseline=True) == 0
    assert project.history_baseline_path.is_file() and project.history_baseline_cpi_path.is_file()


def test_a_failed_baseline_check_never_promotes_a_partial_stage(project):
    (project.normalized_dir / "history_baseline_cpi.parquet").unlink()
    before = protected(project)
    assert update(project) == 1
    assert protected(project) == before
    assert not project.promote_journal_path.exists()


# --- Command line --------------------------------------------------------------------------------------------

@pytest.fixture
def calls(monkeypatch):
    seen = []
    monkeypatch.setattr(script, "run_update", lambda mode, accept_restatement, init_baseline: seen.append((mode, accept_restatement, init_baseline)) or 0)
    return seen


def test_init_baseline_flag_reaches_run_update(calls, monkeypatch):
    monkeypatch.setattr("sys.argv", ["update_data.py", "--full", "--init-baseline"])
    assert script.main() == 0
    assert calls == [("full", False, True)]


def test_init_baseline_defaults_to_false_on_the_command_line(calls, monkeypatch):
    monkeypatch.setattr("sys.argv", ["update_data.py"])
    assert script.main() == 0
    assert calls == [("incremental", False, False)]


@pytest.mark.parametrize("flag", ["--init", "--init-b", "--init-baselin"])
def test_abbreviated_init_baseline_is_rejected(flag, calls, monkeypatch, capsys):
    monkeypatch.setattr("sys.argv", ["update_data.py", flag])
    with pytest.raises(SystemExit) as raised:
        script.main()
    assert raised.value.code == 2
    assert "unrecognized arguments" in capsys.readouterr().err
    assert calls == []


# --- Standalone validation -----------------------------------------------------------------------------------

@pytest.mark.parametrize("lost", LOSSES)
def test_validate_data_fails_when_a_baseline_file_is_missing(project, lost):
    assert run_full_validation(project, NOW).passed
    for name in LOSSES[lost]:
        (project.normalized_dir / name).unlink()
    report = run_full_validation(project, NOW)
    assert "artifacts.history_baseline" in {c["name"] for c in report.failures}
