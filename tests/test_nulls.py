"""null means no data. It is never filled with 0, and a true 0% return stays 0."""
import numpy as np
import pandas as pd
import pytest

from pipeline.build_frontend import clean, clean_list
from pipeline.normalize import align_etf, gold_returns
from pipeline.run import run_update
from tests.conftest import NOW, FakeMarket, fake_adapters, new_project, read_json


def raw_frame(dates, closes):
    closes = pd.Series(closes, dtype=float)
    return pd.DataFrame({
        "date": dates, "close": closes, "adjclose": closes, "dividend": 0.0, "capital_gain": 0.0, "split": 1.0,
        "tr_return": closes / closes.shift(1) - 1, "pr_return": closes / closes.shift(1) - 1,
    })


def test_missing_session_is_null_there_and_on_the_next_session():
    calendar = ["2024-01-08", "2024-01-09", "2024-01-10", "2024-01-11", "2024-01-12"]
    raw = raw_frame(["2024-01-08", "2024-01-09", "2024-01-11", "2024-01-12"], [100.0, 101.0, 103.0, 103.0])
    aligned = align_etf(raw, calendar)
    assert np.isnan(aligned["tr"].iloc[0])
    assert aligned["tr"].iloc[1] == pytest.approx(0.01)
    assert np.isnan(aligned["tr"].iloc[2])  # no bar
    assert np.isnan(aligned["tr"].iloc[3])  # no previous close on the calendar
    assert aligned["tr"].iloc[4] == 0  # a real 0% return


def test_before_first_bar_is_null():
    calendar = ["2024-01-08", "2024-01-09", "2024-01-10"]
    aligned = align_etf(raw_frame(["2024-01-09", "2024-01-10"], [100.0, 100.0]), calendar)
    assert np.isnan(aligned["tr"].iloc[0])
    assert np.isnan(aligned["tr"].iloc[1])
    assert aligned["tr"].iloc[2] == 0


def test_json_keeps_null_and_zero_apart():
    assert clean(float("nan")) is None
    assert clean(None) is None
    assert clean(0.0) == 0.0 and clean(0.0) is not None
    assert str(clean(-0.0)) == "0.0"
    assert clean_list([np.nan, 0.0, 0.123456789]) == [None, 0.0, 0.12345679]


def test_gold_longer_than_five_sessions_is_null_not_zero():
    dates = ["2024-01-08", "2024-01-09", "2024-01-10", "2024-01-11", "2024-01-12", "2024-01-16", "2024-01-17", "2024-01-18", "2024-01-19"]
    prices = pd.Series({"2024-01-08": 100.0, "2024-01-19": 110.0})
    returns, stale = gold_returns(dates, prices, max_stale=5)
    assert returns[1] == 0 and stale[1]  # carried: the benchmark return really is 0 on that day
    assert returns[5] == 0 and stale[5]  # the 5th carried session
    assert np.isnan(returns[6])  # the 6th is past the limit
    assert np.isnan(returns[7])
    assert np.isnan(returns[8])  # no previous value to compare with


def test_gold_after_the_sources_last_row_is_null():
    returns, _ = gold_returns(["2024-01-08", "2024-01-09", "2024-01-10"], pd.Series({"2024-01-08": 100.0, "2024-01-09": 101.0}))
    assert returns[1] == pytest.approx(0.01)
    assert np.isnan(returns[2])


def test_dataset_has_true_zeros_with_unchanged_price(dataset, built):
    # Rounded fake prices make some days truly flat: those stay 0, with no nulls anywhere after index 0.
    returns = dataset["assets"]["SPY"]["returns"]
    assert returns[0] is None
    assert None not in returns[1:]
    assert any(type(v) in (int, float) and v == 0 for v in returns[1:])
    fx = dataset["fx"]["usdkrw"]
    assert None not in fx


def test_a_real_gap_reaches_validation_as_null_and_fails_visibly(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    frame = market.frames["SCHD"]
    market.frames["SCHD"] = frame[frame["date"] != "2015-03-16"].reset_index(drop=True)
    code = run_update("full", root=tmp_path, adapters=fake_adapters(market), now=NOW, log=lambda *_: None, init_baseline=True)
    assert code == 1
    record = read_json(layout.reports_dir / "last_run.json")
    failed = {c["name"]: c["detail"] for c in record["failedChecks"]}
    assert "asset.SCHD.coverage" in failed and "2015-03-16" in failed["asset.SCHD.coverage"]
    assert "series.SCHD.missing_values" in failed
    # The staged normalized file holds NaN on both days, never 0.
    staged = next(layout.staging_dir.glob("run-*"))
    returns = pd.read_parquet(staged / "data" / "normalized" / "returns.parquet").set_index("date")["SCHD"]
    assert np.isnan(returns.loc["2015-03-16"]) and np.isnan(returns.loc["2015-03-17"])
    assert not (layout.public_data_dir / "dataset.json").exists()
