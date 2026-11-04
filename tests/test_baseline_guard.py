"""Losing the history baseline must fail loudly; only --init-baseline may write a new one (CONTRACT 7)."""
import inspect
from pathlib import Path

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


@pytest.mark.parametrize("flag", [False, True])
def test_lost_returns_with_the_baseline_present_leaves_the_baseline_byte_identical(project, flag):
    baseline = {name: (project.normalized_dir / name).read_bytes() for name in ("history_baseline.parquet", "history_baseline_cpi.parquet")}
    (project.normalized_dir / "returns.parquet").unlink()
    before = protected(project)
    assert update(project, init_baseline=flag) == 1
    assert protected(project) == before
    for name, content in baseline.items():
        assert (project.normalized_dir / name).read_bytes() == content
    detail = failed_checks(project)["history.baseline_present"]
    assert "returns.parquet" in detail and "소유자" in detail


def test_lost_returns_with_a_single_surviving_baseline_file_fails_even_with_the_flag(project):
    (project.normalized_dir / "returns.parquet").unlink()
    (project.normalized_dir / "history_baseline_cpi.parquet").unlink()
    survivor = (project.normalized_dir / "history_baseline.parquet").read_bytes()
    before = protected(project)
    assert update(project, init_baseline=True) == 1
    assert protected(project) == before
    assert (project.normalized_dir / "history_baseline.parquet").read_bytes() == survivor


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
