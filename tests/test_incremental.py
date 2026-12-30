"""Incremental: append after the last complete session, compare returns in a tail window, never keep a partial bar."""
import datetime as dt

import numpy as np
import pandas as pd
import pytest

from pipeline.fetch import merge_etf_tail
from pipeline.io_utils import read_raw, write_raw
from pipeline.normalize import align_etf, apply_supplement, with_total_returns
from pipeline.nyse_calendar import is_session, last_complete_session, nyse_holidays, sessions
from pipeline.run import run_update
from tests.conftest import LAST, NOW, FakeMarket, fake_adapters, new_project, read_json

quiet = lambda *_: None  # noqa: E731
UTC = dt.timezone.utc


def at_new_york(year, month, day, hour, minute=0):
    from pipeline.nyse_calendar import NY

    return dt.datetime(year, month, day, hour, minute, tzinfo=NY)


@pytest.mark.parametrize(
    "now, expected",
    [
        (at_new_york(2026, 11, 3, 23, 56), "2026-11-03"),  # after the close
        (at_new_york(2026, 11, 4, 0, 30), "2026-11-03"),  # new day, session not started
        (at_new_york(2026, 11, 4, 11, 0), "2026-11-03"),  # session in progress
        (at_new_york(2026, 11, 4, 16, 10), "2026-11-03"),  # just closed, inside the settling buffer
        (at_new_york(2026, 11, 4, 16, 31), "2026-11-04"),
        (at_new_york(2026, 11, 7, 12, 0), "2026-11-06"),  # Saturday
        (at_new_york(2026, 11, 26, 18, 0), "2026-11-25"),  # Thanksgiving
        (at_new_york(2021, 1, 1, 18, 0), "2020-12-31"),  # New Year's Day
    ],
)
def test_last_complete_session(now, expected):
    assert last_complete_session(now) == expected


def test_holiday_rules():
    assert dt.date(2022, 6, 20) in nyse_holidays(2022)  # Juneteenth observed
    assert dt.date(2021, 12, 31) not in nyse_holidays(2021)  # New Year on Saturday: not observed on Friday
    assert dt.date(2021, 12, 31) not in nyse_holidays(2022)
    assert dt.date(2020, 7, 3) in nyse_holidays(2020)
    assert dt.date(2024, 3, 29) in nyse_holidays(2024)  # Good Friday
    assert not is_session(dt.date(2018, 12, 5))
    assert not is_session(dt.date(2025, 1, 9))
    assert sessions("2001-09-10", "2001-09-17") == ["2001-09-10", "2001-09-17"]


def test_partial_session_bar_is_dropped_then_kept_after_the_close(project):
    # The market has a bar dated 2021-02-02, and it is 11:00 in New York on that day.
    market = FakeMarket(last_bar="2021-02-02")
    during = dt.datetime(2021, 2, 2, 16, 0, tzinfo=UTC)
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=during, log=quiet) == 0
    dataset = read_json(project.public_data_dir / "dataset.json")
    assert dataset["dates"][-1] == "2021-02-01"
    assert str(read_raw(project.raw_dir, "yahoo", "SPY")[0]["date"].max()) == "2021-02-01"
    # 22:00 UTC, after the close: the bar is now complete.
    after = dt.datetime(2021, 2, 2, 22, 0, tzinfo=UTC)
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=after, log=quiet) == 0
    dataset = read_json(project.public_data_dir / "dataset.json")
    assert dataset["dates"][-1] == "2021-02-02"


def test_incremental_equals_a_full_build(project, tmp_path):
    """Appending must give the same returns as rebuilding from scratch, across a new dividend that rescales adjclose."""
    # 2021-03-01 is a new SGOV dividend and 2021-03-01..31 includes dividends for all quarterly payers.
    market = FakeMarket(last_bar="2021-03-31")
    later = dt.datetime(2021, 3, 31, 22, 0, tzinfo=UTC)
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=later, log=quiet) == 0
    record = read_json(project.reports_dir / "last_run.json")
    assert record["restatements"] == {}  # a rescale alone is not a restatement
    incremental = read_json(project.public_data_dir / "dataset.json")

    fresh = new_project(tmp_path / "fresh")
    assert run_update("full", root=fresh.root, adapters=fake_adapters(FakeMarket(last_bar="2021-03-31")), now=later, log=quiet, init_baseline=True) == 0
    full = read_json(fresh.public_data_dir / "dataset.json")
    assert incremental["dates"] == full["dates"]
    for asset_id in full["assets"]:
        a, b = incremental["assets"][asset_id]["returns"], full["assets"][asset_id]["returns"]
        worst = max(abs(x - y) for x, y in zip(a[1:], b[1:]))
        assert worst < 1e-7, asset_id


def test_incremental_only_requests_the_tail(project):
    market = FakeMarket(last_bar="2021-02-02")
    later = dt.datetime(2021, 2, 2, 22, 0, tzinfo=UTC)
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=later, log=quiet) == 0
    spy_calls = [c for c in market.calls if c[0] == "SPY"]
    assert len(spy_calls) == 1
    start = dt.date.fromisoformat(spy_calls[0][1])
    assert (dt.date(2021, 2, 1) - start).days == 60
    state = read_json(project.state_path)
    assert state["series"]["SPY"]["lastDate"] == "2021-02-02"
    assert state["series"]["SPY"]["rowsAppendedLastRun"] == 1
    assert state["assets"]["VOO"]["dataThrough"] == "2021-02-02"


def test_restated_return_triggers_a_full_refetch(project):
    market = FakeMarket(last_bar="2021-02-02")
    # The issuer restates a prior close inside the tail window, so Yahoo's returns change.
    frame = market.frames["SCHD"]
    frame.loc[frame["date"] == "2021-01-20", "close"] *= 1.01
    later = dt.datetime(2021, 2, 2, 22, 0, tzinfo=UTC)
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=later, log=quiet, accept_restatement=True) == 0
    record = read_json(project.reports_dir / "last_run.json")
    assert "SCHD" in record["restatements"]
    calls = [c for c in market.calls if c[0] == "SCHD"]
    assert len(calls) == 2 and calls[1][1] == "1999-11-01"
    raw = read_raw(project.raw_dir, "yahoo", "SCHD")
    assert "재작성" in raw[1]["processingNote"]


def bars(dates, closes, dividends=None, scale=1.0):
    closes = pd.Series(closes, dtype=float)
    dividends = pd.Series(dividends if dividends is not None else [0.0] * len(dates), dtype=float)
    adj = closes * scale
    return pd.DataFrame({
        "date": dates, "close": closes, "adjclose": adj, "dividend": dividends, "capital_gain": 0.0, "split": 1.0,
        "adj_return": adj / adj.shift(1) - 1, "pr_return": closes / closes.shift(1) - 1,
    })


def test_merge_rescaled_adjclose_is_not_a_restatement_and_levels_are_not_spliced():
    days = ["2024-01-08", "2024-01-09", "2024-01-10", "2024-01-11"]
    cached = bars(days[:3], [100, 101, 102])
    new = bars(days[1:], [101, 102, 103], scale=0.97)  # Yahoo rescaled the whole adjclose history
    merged, reasons = merge_etf_tail(cached, new)
    assert reasons == []
    assert merged["date"].tolist() == days
    # The appended return comes from inside the new window, so it is right despite the different scale.
    assert merged["adj_return"].iloc[3] == pytest.approx(103 / 102 - 1, abs=1e-12)
    aligned = align_etf(with_total_returns(merged), days)
    assert aligned["tr"].iloc[3] == pytest.approx(103 / 102 - 1, abs=1e-12)
    # Splicing levels would have produced a jump of about -3%.
    level_jump = merged["adjclose"].iloc[3] / merged["adjclose"].iloc[2] - 1
    assert level_jump < -0.02


def test_merge_detects_split_dividend_and_return_changes():
    days = ["2024-01-08", "2024-01-09", "2024-01-10", "2024-01-11"]
    cached = bars(days[:3], [100, 101, 102])
    assert merge_etf_tail(cached, bars(days[1:], [50.5, 51, 51.5]))[1]  # split: closes halved
    assert merge_etf_tail(cached, bars(days[1:], [101, 102, 103], dividends=[0, 0.5, 0]))[1]  # new dividend in overlap
    restated = bars(days, [100, 101, 103, 104])
    assert merge_etf_tail(cached, restated)[1]
    assert merge_etf_tail(cached, bars(["2024-01-11"], [103]))[1]  # last stored day is missing from the window


def test_merge_notices_a_stored_hole_that_the_source_filled_even_on_a_flat_day():
    # SGOV 2026-12-22: Yahoo served the day late and the close had not moved, so the return of 12-23 stayed the same (#173).
    days = ["2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"]
    full = bars(days, [100.29, 100.30, 100.30, 100.33, 100.37])
    holed = bars([days[0], days[1], days[3]], [100.29, 100.30, 100.33])
    _, reasons = merge_etf_tail(holed, full)
    assert len(reasons) == 1 and "2026-12-22" in reasons[0]
    # A hole the source still has is no change, or every run would refetch the series.
    still = full[full["date"] != days[2]].reset_index(drop=True)
    merged, reasons = merge_etf_tail(holed, still)
    assert reasons == [] and merged["date"].tolist() == [days[0], days[1], days[3], days[4]]


def test_an_incremental_run_heals_a_hole_the_source_filled(project):
    raw, meta = read_raw(project.raw_dir, "yahoo", "SGOV")
    day = raw["date"].iloc[-4]
    write_raw(project.raw_dir, "yahoo", "SGOV", raw[raw["date"] != day].reset_index(drop=True), meta)
    later = dt.datetime(2021, 2, 2, 22, 0, tzinfo=UTC)
    assert run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=later, log=quiet) == 0
    assert day in set(read_raw(project.raw_dir, "yahoo", "SGOV")[0]["date"])


def test_supplement_adds_only_what_yahoo_lacks():
    days = ["2024-01-08", "2024-01-09", "2024-01-10", "2024-01-11"]
    raw = bars(days, [100.0, 100.0, 99.8, 99.8], dividends=[0, 0.1, 0, 0])
    # Yahoo's 01-09 record is the issuer's 01-09 distribution, dated a day off or not: nothing is double-counted.
    for date in ("2024-01-09", "2024-01-10"):
        assert apply_supplement(raw, pd.DataFrame({"date": [date], "amount": [0.1]}))[1] == []
    # One record pairs with one issuer distribution (#58): the issuer's second, a day later, is what Yahoo lacks.
    supplement = pd.DataFrame({"date": ["2024-01-09", "2024-01-10"], "amount": [0.1, 0.2]})
    assert apply_supplement(raw, supplement)[1] == [{"date": "2024-01-10", "amount": 0.2}]
    far = pd.DataFrame({"date": ["2024-01-10"], "amount": [0.2]})
    out, applied = apply_supplement(bars(days, [100.0, 100.0, 99.8, 99.8]), far)
    assert applied == [{"date": "2024-01-10", "amount": 0.2}]
    assert with_total_returns(out)["tr_return"].iloc[2] == pytest.approx((99.8 + 0.2) / 100.0 - 1, abs=1e-12)
    assert out["supplemented"].iloc[2]


def test_yahoo_lag_is_filled_from_the_issuer_and_returns_are_right(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    adapters = fake_adapters(market)
    # Yahoo shows the ex-day drop but has not recorded the dividend; the issuer page has it.
    sgov = market.frames["SGOV"]
    last_ex = sgov.loc[(sgov["dividend"] > 0) & (sgov["date"] <= LAST), "date"].max()
    amount = float(sgov.loc[sgov["date"] == last_ex, "dividend"].iloc[0])
    sgov.loc[sgov["date"] == last_ex, "dividend"] = 0.0
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=quiet, init_baseline=True) == 0
    dataset = read_json(layout.public_data_dir / "dataset.json")
    i = dataset["dates"].index(last_ex)
    close = sgov.set_index("date")["close"]
    expected = (close.loc[last_ex] + amount) / close.loc[dataset["dates"][i - 1]] - 1
    assert dataset["assets"]["SGOV"]["returns"][i] == pytest.approx(expected, abs=1e-7)
    assert last_ex in dataset["assets"]["SGOV"]["segments"][-1]["note"]
    # The raw cache keeps exactly what Yahoo sent.
    assert read_raw(layout.raw_dir, "yahoo", "SGOV")[0].set_index("date").at[last_ex, "dividend"] == 0


def test_unfilled_yahoo_lag_fails_validation(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    adapters = fake_adapters(market)
    sgov = market.frames["SGOV"]
    last_ex = sgov.loc[(sgov["dividend"] > 0) & (sgov["date"] <= LAST), "date"].max()
    sgov.loc[sgov["date"] == last_ex, "dividend"] = 0.0
    adapters["ishares_distributions"].values["SGOV"] = adapters["ishares_distributions"].values["SGOV"].iloc[:0]
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=quiet, init_baseline=True) == 1
    failed = {c["name"] for c in read_json(layout.reports_dir / "last_run.json")["failedChecks"]}
    assert "series.SGOV.unrecorded_distribution" in failed


def test_full_run_during_a_session_also_drops_the_live_bar(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket(last_bar="2021-02-02")
    during = dt.datetime(2021, 2, 2, 16, 0, tzinfo=UTC)
    assert run_update("full", root=tmp_path, adapters=fake_adapters(market), now=during, log=quiet, init_baseline=True) == 0
    assert read_json(layout.public_data_dir / "dataset.json")["dates"][-1] == "2021-02-01"
    assert str(read_raw(layout.raw_dir, "yahoo", "SPY")[0]["date"].max()) == "2021-02-01"


def test_rows_past_the_cutoff_from_a_source_that_ignores_the_range_are_dropped(tmp_path):
    # FRED's CSV may ignore the requested range, so the fetch layer has to filter as well.
    layout = new_project(tmp_path)
    adapters = fake_adapters(FakeMarket())
    fred = adapters["fred"]
    original = fred.fetch

    def unfiltered(spec, start, end):
        result = original(spec, start, end)
        result.df = fred.values[spec["symbol"]]
        return result

    fred.fetch = unfiltered
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=quiet, init_baseline=True) == 0
    assert str(read_raw(layout.raw_dir, "fred", "DTB3")[0]["date"].max()) <= LAST
    assert str(read_raw(layout.raw_dir, "fred", "DEXKOUS")[0]["date"].max()) <= LAST
