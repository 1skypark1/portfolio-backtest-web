"""The forecast cross-check of `npm run check:data` on a synthetic dataset, so that it also runs without the real data:
the case matrix through the calculator, the native engine, the wasm engine and the app's sharded search, compared path by path (CONTRACT 10.15).

Needs what `npm run check` needs anyway: cargo, the wasm target and `npm ci`. It does not skip without them."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import json
import os
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from scripts.verify_forecast import CASES_PATH, build_cases, compare_results, main

ROOT = Path(__file__).resolve().parents[1]
# Exactly the assets the registry publishes, so that a case naming anything else fails here as it would on real data.
ASSETS = list(json.loads((ROOT / "data" / "registry" / "assets.json").read_text(encoding="utf-8"))["assets"])
SPREAD = {"QQQ": 0.016, "QQQM": 0.016, "QLD": 0.032, "SGOV": 0.0001}  # any other: 0.011
# Rows between two distributions and the yield of one; an asset not named pays nothing. Without them no case withholds anything.
PAYS = {"SPY": (63, 0.0035), "VOO": (63, 0.0035), "QQQ": (63, 0.0015), "QQQM": (63, 0.0016), "QLD": (63, 0.0004),
        "SCHD": (63, 0.009), "SCHD_ALT_DVY": (63, 0.008), "VDIGX": (126, 0.012), "SGOV": (21, 0.004)}


def synthetic_dataset(seed: int = 130) -> dict:
    """The size of the real one: every weekday from 2000-01-03 to 2026-12-21."""
    random = np.random.default_rng(seed)
    day, last = dt.date(2000, 1, 3), dt.date(2026, 12, 21)
    dates = []
    while day <= last:
        if day.weekday() < 5:
            dates.append(day.isoformat())
        day += dt.timedelta(days=1)
    segments = [{"start": dates[0], "end": dates[-1], "level": "SYNTHETIC", "sourceId": "test", "sourceLabel": "test"}]

    def series(spread: float) -> dict:
        returns = [None, *np.round(random.normal(0.0003, spread, len(dates) - 1), 8).tolist()]
        return {"returns": returns, "distributions": {"i": [], "y": []}, "segments": segments, "actualFrom": dates[0]}

    def distributions(every: int, size: float) -> dict:
        """Made without the random generator, so the returns stay what they were. Every eleventh one is negative."""
        rows = list(range(every, len(dates), every))
        return {"i": rows, "y": [-size / 4 if n % 11 == 7 else size for n in range(len(rows))]}

    assets = {asset: series(SPREAD.get(asset, 0.011)) for asset in ASSETS}
    for asset, paying in PAYS.items():
        assets[asset]["distributions"] = distributions(*paying)
    return {
        "schemaVersion": 1,
        "generatedAt": "synthetic",
        "dates": dates,
        "assets": assets,
        "riskFree": {"returns": [None] + [0.0001] * (len(dates) - 1), "sourceId": "test", "sourceLabel": "test"},
        "fx": {"usdkrw": np.round(1100 * np.exp(np.cumsum(random.normal(0.00002, 0.005, len(dates)))), 2).tolist(), "sourceLabel": "test"},
        "cpi": {"months": ["2000-01"], "values": [100], "sourceLabel": "test", "seasonallyAdjusted": True},
    }


def run(command: list[str], **env: str) -> None:
    cargo_bin = str(Path.home() / ".cargo" / "bin")
    environment = {**os.environ, "PATH": os.pathsep.join([cargo_bin, os.environ.get("PATH", "")]), **env}
    program = shutil.which(command[0], path=environment["PATH"])
    assert program is not None, f"{command[0]} is not installed (AGENTS.md, 게이트)"
    done = subprocess.run([program, *command[1:]], cwd=ROOT, env=environment, capture_output=True, text=True)
    assert done.returncode == 0, f"{' '.join(command)}\n{done.stdout[-4000:]}\n{done.stderr[-4000:]}"


def test_the_committed_cases_are_the_built_ones() -> None:
    assert json.loads(CASES_PATH.read_text(encoding="utf-8"))["cases"] == json.loads(json.dumps(build_cases()))


def test_the_comparison_fails_on_what_it_must_not_accept(tmp_path: Path) -> None:
    ok = {"status": "ok", "base": {"main": {"traces": [{"failedStep": 3}]}}}
    survived = {"status": "ok", "base": {"main": {"traces": [{"failedStep": None}]}}}
    cases = [{"id": "a", "expect": "ok"}]

    def found(reference: dict, engine: dict, matrix: list = cases) -> str:
        return "\n".join(compare_results(matrix, reference, engine, "py", "rust"))

    assert found({"a": ok}, {"a": ok}) == ""
    assert "empty" in found({}, {}, [])
    assert "no rust outcome" in found({"a": ok}, {})
    assert "without a case" in found({"a": ok}, {"a": ok, "b": ok})
    assert "expects ok" in found({"a": {"status": "failure", "reason": "unknown_asset"}}, {"a": ok})
    assert "rust against py" in found({"a": ok}, {"a": survived})
    assert "no traced path failed" in found({"a": survived}, {"a": survived})
    same = tmp_path / "same.json"
    same.write_text("{}", encoding="utf-8")
    for arguments in ([], ["--reference-output", str(same), "--engine-output", str(same)]):
        with pytest.raises(SystemExit) as refused:
            main(["--compare", *arguments])
        assert refused.value.code == 2


def test_native_and_wasm_agree_with_the_calculator_on_synthetic_data(tmp_path: Path, capsys: pytest.CaptureFixture) -> None:
    data, py, rust, wasm, sharded = (tmp_path / name for name in ("dataset.json", "py.json", "rust.json", "wasm.json", "sharded.json"))
    data.write_text(json.dumps(synthetic_dataset()), encoding="utf-8")

    def run_rust() -> None:
        run(["cargo", "run", "--release", "--locked", "-p", "pbl-engine", "--bin", "run_cases", "--",
             "--forecast", "--data", str(data), "--out", str(rust)])

    def run_wasm() -> None:
        run(["node", "tools/build-wasm.mjs"])
        run(["npx", "--no-install", "vitest", "run", "src/engine-client/scenarios/wasmForecastCases.test.ts"],
            PBL_FORECAST_DATASET=str(data), PBL_FORECAST_WASM_OUTPUT=str(wasm), PBL_FORECAST_SHARDED_OUTPUT=str(sharded))

    # The Python calculator, native Rust binary, and WASM engine read the same dataset and write independent outputs.
    with ThreadPoolExecutor(max_workers=2) as pool:
        rust_future = pool.submit(run_rust)
        wasm_future = pool.submit(run_wasm)
        assert main(["--dataset", str(data), "--output", str(py)]) == 0
        rust_future.result()
        wasm_future.result()
    capsys.readouterr()
    codes = [
        main(["--compare", "--reference-output", str(py), "--engine-output", str(rust)]),
        main(["--compare", "--reference-output", str(py), "--engine-output", str(wasm), "--engine-label", "wasm"]),
        main(["--compare", "--reference-output", str(rust), "--reference-label", "rust", "--engine-output", str(wasm), "--engine-label", "wasm"]),
        main(["--compare", "--reference-output", str(py), "--engine-output", str(sharded), "--engine-label", "sharded"]),
        main(["--compare", "--reference-output", str(rust), "--reference-label", "rust", "--engine-output", str(sharded), "--engine-label", "sharded"]),
    ]
    report = capsys.readouterr().out
    assert codes == [0, 0, 0, 0, 0], report
    # The matrix must walk both sides of a failure, or "no differences" says little.
    runs = [result["base"]["main"] for result in json.loads(py.read_text(encoding="utf-8"))["results"].values() if result["status"] == "ok"]
    assert any(0 < run_["success"]["successes"] < run_["success"]["paths"] for run_ in runs)
    assert any(trace["failedStep"] is not None for run_ in runs for trace in run_.get("traces", []))
