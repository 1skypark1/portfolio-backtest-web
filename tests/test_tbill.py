"""T-bill conversion: P = 1 - d*91/360, r_t = (1/P)^(calendar days/91) - 1, with d known through the previous session."""
import numpy as np
import pandas as pd
import pytest

from pipeline.normalize import carry_asof, tbill_daily_returns

# Mon..Fri then the next Monday and Tuesday.
DATES = ["2024-01-08", "2024-01-09", "2024-01-10", "2024-01-11", "2024-01-12", "2024-01-16", "2024-01-17"]


def rates(mapping):
    return pd.Series(mapping, dtype=float)


def test_hand_computed_values():
    # d = 5.00: P = 1 - 0.05*91/360 = 0.98736111, ln(1/P) = 0.01271944, /91 = 0.000139774, so r = 0.000139784 for one day.
    # d = 4.00: P = 0.98988889, ln(1/P) = 0.01016257, /91 = 0.000111677, so r = 0.000111683 for one day.
    r = tbill_daily_returns(DATES[:3], rates({"2024-01-08": 5.0, "2024-01-09": 4.0}))
    assert np.isnan(r[0])
    assert r[1] == pytest.approx(0.000139784, abs=2e-9)
    assert r[2] == pytest.approx(0.000111683, abs=2e-9)


def test_delta_counts_calendar_days_across_a_long_weekend():
    # 2024-01-12 to 2024-01-16 is 4 calendar days: 4 * 0.000139774 = 0.000559096, r = exp(.) - 1 = 0.000559252.
    r = tbill_daily_returns(["2024-01-12", "2024-01-16"], rates({"2024-01-12": 5.0}))
    assert r[1] == pytest.approx(0.000559252, abs=2e-9)


def test_no_lookahead_same_day_rate_is_not_used():
    base = {d: 5.0 for d in DATES}
    changed = dict(base)
    changed[DATES[3]] = 9.0  # a shock published on DATES[3]
    a = tbill_daily_returns(DATES, rates(base))
    b = tbill_daily_returns(DATES, rates(changed))
    # The shock cannot touch the return ending on the day it was published, or anything earlier.
    assert np.array_equal(a[1:4], b[1:4])
    # It first affects the following session.
    assert b[4] > a[4]
    assert b[5] == pytest.approx(a[5])


def test_first_return_uses_observation_before_the_dataset_start():
    r = tbill_daily_returns(["2000-01-03", "2000-01-04"], rates({"1999-12-30": 5.0}))
    assert np.isnan(r[0])
    assert r[1] == pytest.approx(0.000139784, abs=2e-9)


def test_missing_rate_carries_five_sessions_then_null():
    dates = ["2024-01-08", "2024-01-09", "2024-01-10", "2024-01-11", "2024-01-12", "2024-01-16", "2024-01-17", "2024-01-18", "2024-01-19", "2024-01-22"]
    r = tbill_daily_returns(dates, rates({"2024-01-08": 5.0}), max_stale=5)
    # r[t] uses the value carried to t-1. t-1 = 01-17 is the 5th session after the observation; t-1 = 01-18 is the 6th.
    assert np.isfinite(r[1:7]).all()
    assert np.isfinite(r[6])
    assert np.isnan(r[7])
    assert np.isnan(r[8])
    assert np.isnan(r[9])
    assert not (r[1:] == 0).any()  # null is never replaced with 0


def test_no_observation_at_all_is_null():
    r = tbill_daily_returns(DATES[:3], rates({"2030-01-01": 5.0}))
    assert np.isnan(r).all()


def test_carry_asof_stale_counts_sessions():
    carried = carry_asof(DATES, rates({"2024-01-08": 1.0, "2024-01-13": 2.0}), max_stale=5)
    assert carried["stale"].tolist() == [0, 1, 2, 3, 4, 1, 2]  # 01-13 is a Saturday, first seen on 01-16
    assert carried["value"].tolist() == [1, 1, 1, 1, 1, 2, 2]


def test_riskfree_in_dataset_matches_the_formula(dataset, built):
    from pipeline.io_utils import read_raw

    raw = read_raw(built.raw_dir, "fred", "DTB3")[0].set_index("date")["value"]
    dates = dataset["dates"]
    for t in (1, 500, 3000, len(dates) - 1):
        d = raw.loc[:dates[t - 1]].iloc[-1]
        price = 1 - d / 100 * 91 / 360
        delta = (pd.Timestamp(dates[t]) - pd.Timestamp(dates[t - 1])).days
        assert dataset["riskFree"]["returns"][t] == pytest.approx((1 / price) ** (delta / 91) - 1, abs=1e-8)
