"""The update script's command line: flags are spelled in full, or the update does not run."""
import pytest

import scripts.update_data as script


@pytest.fixture
def calls(monkeypatch):
    seen = []
    monkeypatch.setattr(script, "run_update", lambda mode, accept_restatement: seen.append((mode, accept_restatement)) or 0)
    return seen


@pytest.mark.parametrize("flag", ["--a", "--accept", "--accept-restate", "--f", "--i"])
def test_abbreviated_flags_exit_with_an_error_and_run_nothing(flag, calls, monkeypatch, capsys):
    monkeypatch.setattr("sys.argv", ["update_data.py", flag])
    with pytest.raises(SystemExit) as raised:
        script.main()
    assert raised.value.code == 2
    assert "unrecognized arguments" in capsys.readouterr().err
    assert calls == []


@pytest.mark.parametrize(
    ("argv", "expected"),
    [
        ([], ("incremental", False)),
        (["--incremental"], ("incremental", False)),
        (["--full"], ("full", False)),
        (["--accept-restatement"], ("incremental", True)),
        (["--full", "--accept-restatement"], ("full", True)),
    ],
)
def test_full_flags_still_work(argv, expected, calls, monkeypatch):
    monkeypatch.setattr("sys.argv", ["update_data.py", *argv])
    assert script.main() == 0
    assert calls == [expected]
