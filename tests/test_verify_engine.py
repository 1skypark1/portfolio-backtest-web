"""Hand-calculated fixtures for the reference calculator. The arithmetic is in the comments, not in the calculator."""
from __future__ import annotations

import json
import math
import statistics
from pathlib import Path

import pytest

from scripts import verify_engine as ve


def dataset(dates, returns, rf=None, fx=None, cpi=None, distributions=None, actual_from=None):
    """`returns` holds one list per asset, without the leading null of the first date."""
    assets = {}
    for asset, series in returns.items():
        assert len(series) == len(dates) - 1
        record = (distributions or {}).get(asset, {})
        assets[asset] = {
            "returns": [None, *series],
            "distributions": {"i": list(record), "y": list(record.values())},
            "segments": [{"start": dates[0], "end": dates[-1], "level": "ACTUAL_ETF"}],
            "actualFrom": (actual_from or {}).get(asset, dates[0]),
        }
    return {
        "schemaVersion": 1,
        "dates": dates,
        "assets": assets,
        "riskFree": {"returns": [None, *(rf or [0.0] * (len(dates) - 1))]},
        "fx": {"usdkrw": fx or [1000.0] * len(dates)},
        "cpi": cpi or {"months": [dates[0][:7]], "values": [100.0]},
    }


def options(start, end, **overrides):
    base = {
        "start": start, "end": end, "dataMode": "extended", "initialUsd": 100, "monthlyContributionUsd": 0,
        "rebalance": {"kind": "none"}, "reinvestDistributions": True, "feeBps": 0, "slippageBps": 0,
        "taxRatePct": 0, "fxMode": "none", "real": False,
    }
    base.update(overrides)
    return base


def portfolio(**weights):
    return {"id": "p", "name": "p", "weights": weights}


def run(data, weights, **overrides):
    dates = data["dates"]
    start = overrides.pop("start", dates[0])
    end = overrides.pop("end", dates[-1])
    return ve.run_backtest(data, portfolio(**weights), options(start, end, **overrides))


MONTHLY = {"kind": "calendar", "period": "monthly"}


def test_buy_and_hold_values_and_dollar_contributions():
    # 50/50 of 100. Day 1: A 55, B 50 = 105. Day 2: A 49.5, B 60 = 109.5.
    data = dataset(["2020-01-02", "2020-01-03", "2020-01-06"], {"A": [0.1, -0.1], "B": [0.0, 0.2]})
    result = run(data, {"A": 50, "B": 50})
    assert result["finalValue"] == pytest.approx(109.5)
    assert result["twrEnd"] == pytest.approx(1.095)
    assert result["contributionUsd"]["A"] == pytest.approx(5 - 5.5)  # dollar P&L, not w·r chained
    assert result["contributionUsd"]["B"] == pytest.approx(10)
    assert result["tradeCount"] == 0
    assert result["invested"] == 100


def test_opening_cost_solves_the_equation_and_counts_against_twr():
    # c = 1%. V' = 101 − 0.01·V' gives V' = 100, cost 1. Then +10%. 101 paid in, 110 left, no other flow: TWR is 110/101.
    data = dataset(["2020-01-02", "2020-01-03"], {"A": [0.1]})
    result = run(data, {"A": 100}, initialUsd=101, feeBps=60, slippageBps=40)
    assert result["totalCost"] == pytest.approx(1)
    assert result["finalValue"] == pytest.approx(110)
    assert result["twrEnd"] == pytest.approx(110 / 101)
    assert result["tradeCount"] == 0
    # The cost is no daily return: the first period is measured from the start-date close, after the purchase.
    assert result["annualReturns"]["2020"] == pytest.approx(0.1)
    assert result["mdd"] == 0


def test_contribution_on_first_session_only_and_twr_excludes_the_flow():
    dates = ["2020-01-30", "2020-01-31", "2020-02-03", "2020-02-04"]
    data = dataset(dates, {"A": [0.0, 0.0, 0.0]})
    result = run(data, {"A": 100}, monthlyContributionUsd=10)
    assert result["invested"] == 110
    assert result["finalValue"] == pytest.approx(110)
    assert result["twrEnd"] == pytest.approx(1)
    assert result["mwr"] == pytest.approx(0, abs=1e-12)


def test_contribution_cost_is_in_twr():
    # Net bought N = 10/1.01. February's cost comes out of the 110 it applies to, so its factor is (100 + N)/110.
    dates = ["2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [0.0]})
    result = run(data, {"A": 100}, initialUsd=101, monthlyContributionUsd=10, feeBps=100)
    net = 10 / 1.01
    assert result["finalValue"] == pytest.approx(100 + net)
    assert result["totalCost"] == pytest.approx(1 + 10 - net)
    assert result["twrEnd"] == pytest.approx((100 / 101) * (100 + net) / 110)  # opening cost, then February's


def test_contribution_cost_is_a_share_of_the_money_it_comes_out_of():
    # Initial 1.01 buys 1 at 1%. Feb +10% makes 1.1. 1010 pays in and buys 1000: 10 of cost on 1011.1 before cost.
    dates = ["2021-01-29", "2021-02-01", "2021-02-02"]
    data = dataset(dates, {"A": [0.1, 0.0]})
    result = run(data, {"A": 100}, initialUsd=1.01, monthlyContributionUsd=1010, feeBps=100)
    assert result["monthlyReturns"]["2021-02"] == pytest.approx(1.1 * 1001.1 / 1011.1 - 1)
    assert result["mdd"] == 0
    assert result["twrEnd"] == pytest.approx((1 / 1.01) * 1.1 * 1001.1 / 1011.1)


def test_contribution_cost_never_drives_the_index_to_zero():
    # c = 90%. Three contributions and the opening cost each take at most c/(1+c), so the index stays at or above 1.9^−4.
    dates = ["2021-01-29", "2021-02-01", "2021-03-01", "2021-04-01"]
    data = dataset(dates, {"A": [0.0, 0.0, 0.0]})
    for initial in (1e-9, 0.01, 1, 10, 100):
        result = run(data, {"A": 100}, initialUsd=initial, monthlyContributionUsd=1000, feeBps=9000)
        assert 1.9 ** -4 * (1 - 1e-12) <= result["twrEnd"] <= 1
        assert result["mdd"] > -1
        assert math.isfinite(result["cagr"])


def test_same_day_rebalance_cost_and_tax_share_the_base_with_the_flow():
    # 100 at 50/50. Jul 1: A +20% makes market 110. 500 pays in at c = 0.5%, net 500/1.005, and the restore costs K.
    # The day is (110/100)·(110 + net − K)/(110 + 500).
    dates = ["2021-06-30", "2021-07-01", "2021-07-02"]
    data = dataset(dates, {"A": [0.2, 0.0], "B": [0.0, 0.0]})
    result = run(data, {"A": 50, "B": 50}, initialUsd=100.5, monthlyContributionUsd=500, feeBps=50, taxRatePct=20,
                 rebalance={"kind": "composite", "bandPct": 50, "policy": "full"})
    assert result["tradeCount"] == 1
    assert result["totalTax"] > 0
    # Opening cost 0.5, contribution cost 500 − net, so the rest of totalCost and totalTax is K.
    net = 500 / 1.005
    assert result["finalValue"] == pytest.approx(110 + net - (result["totalCost"] - 0.5 - (500 - net)) - result["totalTax"])
    assert result["monthlyReturns"]["2021-07"] == pytest.approx(1.1 * result["finalValue"] / 610 - 1)


def test_start_date_gets_no_contribution():
    data = dataset(["2020-02-03", "2020-02-04"], {"A": [0.0]})
    assert run(data, {"A": 100}, monthlyContributionUsd=10)["invested"] == 100


def test_rebalance_cost_equation():
    # After the opening V' = 100. A 60, B 40. V' = 100 − 0.01(|V'/2 − 60| + |V'/2 − 40|).
    # At V' = 99.8: 0.01(10.1 + 9.9) = 0.2. So V' = 99.8 exactly, cost 0.2.
    dates = ["2020-01-30", "2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [0.2, 0.0], "B": [-0.2, 0.0]})
    result = run(data, {"A": 50, "B": 50}, initialUsd=101, feeBps=100, rebalance=MONTHLY)
    assert result["finalValue"] == pytest.approx(99.8)
    assert result["totalCost"] == pytest.approx(1 + 0.2)
    assert result["tradeCount"] == 1


def test_no_cost_rebalance_preserves_the_total():
    dates = ["2020-01-30", "2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [0.2, 0.1], "B": [-0.2, 0.0]})
    result = run(data, {"A": 50, "B": 50}, rebalance=MONTHLY)
    # 100 restored to 50/50 at January's end, then A +10%.
    assert result["finalValue"] == pytest.approx(105, abs=1e-9)
    assert result["totalCost"] == 0


def test_tax_on_average_cost_gain_with_second_sale_using_reduced_basis():
    # Basis 50/50. A 60, B 40. Sell s = 60 − V'/2 of A. Gain s·(1 − 50/60) = s/6, tax 20% of it = s/30.
    # V' = 100 − (60 − V'/2)/30 = 98 + V'/60, so V' = 98·60/59 = 5880/59.
    first_value = 5880 / 59
    dates = ["2020-01-30", "2020-01-31", "2020-02-03", "2020-02-28", "2020-03-02"]
    data = dataset(dates, {"A": [0.2, 0.0, 0.1, 0.0], "B": [-0.2, 0.0, 0.0, 0.0]})
    result = run(data, {"A": 50, "B": 50}, taxRatePct=20, rebalance=MONTHLY)

    # Second sale at the end of February. A's basis shrank by the fraction kept, A then rose 10%.
    a_after = first_value / 2
    a_basis = 50 * a_after / 60
    a_now = a_after * 1.1
    value = a_now + first_value / 2
    gain_fraction = 1 - a_basis / a_now
    # V'' = value − 0.2·f·(a_now − V''/2), solved for V''.
    second_value = (value - 0.2 * gain_fraction * a_now) / (1 - 0.1 * gain_fraction)
    assert result["finalValue"] == pytest.approx(second_value)
    assert result["totalTax"] == pytest.approx(100 - first_value + value - second_value)
    assert result["tradeCount"] == 2


def test_sale_at_a_loss_pays_no_tax():
    # A 50 → 25, B 50 → 45, V = 70, target 35 each. B is sold below its basis of 50.
    dates = ["2020-01-30", "2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [-0.5, 0.0], "B": [-0.1, 0.0]})
    result = run(data, {"A": 50, "B": 50}, taxRatePct=10, rebalance=MONTHLY)
    assert result["tradeCount"] == 1
    assert result["totalTax"] == 0
    assert result["finalValue"] == pytest.approx(70)


def test_loss_on_one_sale_does_not_offset_a_gain_on_another():
    # Weights 40/40/10/10. A 40 → 4, B 40 → 50, C and D 10 → 9.5. V = 73. A is bought; B, C and D are sold.
    # Only B has a gain: fraction 1 − 40/50 = 0.2. C and D sell below their basis and offset nothing.
    # V' = 73 − 0.1·0.2·(50 − 0.4V') = 72 + 0.008V', so V' = 72/0.992.
    dates = ["2020-01-30", "2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [-0.9, 0.0], "B": [0.25, 0.0], "C": [-0.05, 0.0], "D": [-0.05, 0.0]})
    result = run(data, {"A": 40, "B": 40, "C": 10, "D": 10}, taxRatePct=10, rebalance=MONTHLY)
    assert result["finalValue"] == pytest.approx(72 / 0.992)
    assert result["totalTax"] == pytest.approx(73 - 72 / 0.992)


def test_reinvested_distribution_raises_the_basis():
    # A: 50 × 1.2 = 60, y = 0.1, paid 60·0.1/1.1. Basis 50 + paid. B stays 50.
    # f = 1 − basis/60. V' = 110 − 0.2·f·(60 − V'/2), solved for V'.
    dates = ["2020-01-30", "2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [0.2, 0.0], "B": [0.0, 0.0]}, distributions={"A": {1: 0.1}})
    result = run(data, {"A": 50, "B": 50}, taxRatePct=20, rebalance=MONTHLY)
    basis = 50 + 60 * 0.1 / 1.1
    fraction = 1 - basis / 60
    value = (110 - 0.2 * fraction * 60) / (1 - 0.1 * fraction)
    assert result["finalValue"] == pytest.approx(value)


def test_reinvest_off_moves_value_to_flat_cash_and_rebalance_sweeps_it():
    # Day 1: 100 × 1.1 = 110, y = 0.1, cash 10, asset 100. Day 2 +10%: asset 110, total 120.
    # Day 3 is month end; rebalance moves cash in: asset 120. Day 4 +10%: 132.
    dates = ["2020-01-28", "2020-01-29", "2020-01-30", "2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [0.1, 0.1, 0.0, 0.1]}, distributions={"A": {1: 0.1}})
    swept = run(data, {"A": 100}, reinvestDistributions=False, rebalance=MONTHLY)
    assert swept["finalValue"] == pytest.approx(132)
    assert swept["tradeCount"] == 1
    # Without a rebalance the cash never returns: asset 110·1.1 = 121, plus 10.
    held = run(data, {"A": 100}, reinvestDistributions=False)
    assert held["finalValue"] == pytest.approx(131)
    assert held["tradeCount"] == 0
    # The dollar contribution still holds the whole total return.
    assert held["contributionUsd"]["A"] == pytest.approx(10 + 10 + 0 + 11)
    # Reinvesting changes nothing about value here, because the return is total.
    assert run(data, {"A": 100})["finalValue"] == pytest.approx(133.1)


def test_negative_distribution_is_accepted():
    # y = −0.001 on 100: cash = 100·(−0.001)/0.999, asset rises by the same amount. The total stays 100.
    data = dataset(["2020-01-02", "2020-01-03"], {"A": [0.0]}, distributions={"A": {1: -0.001}})
    result = run(data, {"A": 100}, reinvestDistributions=False)
    assert result["status"] == "ok"
    assert result["finalValue"] == pytest.approx(100)


def test_band_judges_at_t_and_executes_at_t_plus_one_on_that_days_weights():
    # t: A 60, B 40, 10% off. t+1: A −10% gives 54/40 = 94, restored to 47/47. t+2: A +10% gives 98.7.
    # Executing at t would restore 50/50 and end at 50·0.9·1.1 + 50 = 99.5.
    dates = ["2020-01-06", "2020-01-07", "2020-01-08", "2020-01-09"]
    data = dataset(dates, {"A": [0.2, -0.1, 0.1], "B": [-0.2, 0.0, 0.0]})
    result = run(data, {"A": 50, "B": 50}, rebalance={"kind": "band", "bandPct": 5, "policy": "full"})
    assert result["finalValue"] == pytest.approx(98.7)
    assert result["tradeCount"] == 1


def test_band_judged_on_last_window_session_never_executes():
    dates = ["2020-01-06", "2020-01-07", "2020-01-08"]
    data = dataset(dates, {"A": [0.2, 0.0], "B": [-0.2, 0.0]})
    result = run(data, {"A": 50, "B": 50}, end="2020-01-07", rebalance={"kind": "band", "bandPct": 5, "policy": "full"})
    assert result["tradeCount"] == 0
    assert result["end"] == "2020-01-07"


def test_band_needs_strictly_more_than_the_band():
    # 54/46: 4%p off under a 5%p band. Nothing happens.
    dates = ["2020-01-06", "2020-01-07", "2020-01-08"]
    data = dataset(dates, {"A": [0.08, 0.0], "B": [-0.08, 0.0]})
    result = run(data, {"A": 50, "B": 50}, rebalance={"kind": "band", "bandPct": 5, "policy": "full"})
    assert result["tradeCount"] == 0


def test_partial_band_restores_only_the_breached_asset_and_shares_the_difference_pro_rata():
    # Weights 40/30/30, opening V' = 100 (initial 101 at 1%). A ×1.6 = 64, B ×1.1 = 33, C 30, V = 127.
    # w = .504, .260, .236: only A is more than 8%p off.
    # V' = 127 − 0.01·[(64 − .4V') + (.6V' − 63)] = 127 − 0.01·(1 + .2V'), so V' = 126.99/1.002.
    dates = ["2020-01-06", "2020-01-07", "2020-01-08", "2020-01-09"]
    data = dataset(dates, {"A": [0.6, 0.0, 0.0], "B": [0.1, 0.0, 0.1], "C": [0.0, 0.0, 0.0]})
    result = run(data, {"A": 40, "B": 30, "C": 30}, initialUsd=101, feeBps=100, rebalance={"kind": "band", "bandPct": 8, "policy": "partial"})
    value = 126.99 / 1.002
    b_after = 33 * (0.6 * value) / 63
    assert result["tradeCount"] == 1
    assert result["finalValue"] == pytest.approx(value + 0.1 * b_after)
    assert result["totalCost"] == pytest.approx(1 + 127 - value)


def test_partial_sweeps_cash_into_the_unbreached_assets():
    # Day 1: A 55, y = 0.1 pays 5 to cash, so A 50, B 50, cash 5, V = 105. w = .476, .476: inside the band.
    # Day 2: A 60, V = 115. w_A = .522, w_B = .435: only B is more than 5%p off.
    # Day 3 executes: B → 57.5. A, the only unbreached asset, takes all that is left: 57.5. Cash is gone.
    # Day 4: A +10% adds 5.75.
    dates = ["2020-01-06", "2020-01-07", "2020-01-08", "2020-01-09", "2020-01-10"]
    data = dataset(dates, {"A": [0.1, 0.2, 0.0, 0.1], "B": [0.0, 0.0, 0.0, 0.0]}, distributions={"A": {1: 0.1}})
    result = run(data, {"A": 50, "B": 50}, reinvestDistributions=False, rebalance={"kind": "band", "bandPct": 5, "policy": "partial"})
    assert result["finalValue"] == pytest.approx(115 + 5.75)


def test_partial_uses_breach_set_from_judgement_day_with_execution_day_amounts():
    # Weights 40/30/30. t: A 65, B 30, C 30, w_A = .52 is 12%p off; B and C are 6%p off. Band 10.
    # t+1: A −15% gives 55.25, V = 115.25, w_A = .479, back inside the band. The set judged at t still names A:
    # A → 46.1, and B and C share the remaining 69.15 evenly. t+2: B +10%.
    dates = ["2020-01-06", "2020-01-07", "2020-01-08", "2020-01-09"]
    data = dataset(dates, {"A": [0.625, -0.15, 0.0], "B": [0.0, 0.0, 0.1], "C": [0.0, 0.0, 0.0]})
    result = run(data, {"A": 40, "B": 30, "C": 30}, rebalance={"kind": "band", "bandPct": 10, "policy": "partial"})
    value = 65 * 0.85 + 60
    assert result["tradeCount"] == 1
    assert result["finalValue"] == pytest.approx(value + 0.1 * (0.6 * value / 2))


def test_composite_overlap_is_one_full_restore_and_ordinary_month_ends_are_partial():
    dates = ["2019-12-30", "2019-12-31", "2020-01-02", "2020-01-03", "2020-01-31", "2020-02-03", "2020-02-04"]
    data = dataset(dates, {
        "A": [0.3, 0.0, 0.0, 0.3, 0.0, 0.0],
        "B": [0.1, 0.0, 0.1, 0.0, 0.0, 0.1],
        "C": [0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    })
    result = run(data, {"A": 50, "B": 30, "C": 20}, rebalance={"kind": "composite", "bandPct": 5, "policy": "partial"})
    # Dec 31: 65/33/20 = 118, A 5.08%p off. Jan 2 is both the execution and the restore: 59/35.4/23.6, full wins.
    a, b, c = 59.0, 35.4, 23.6
    b *= 1.1  # Jan 3
    a *= 1.3  # Jan 31 gives A 76.7
    total = a + b + c
    assert abs(a / total - 0.5) > 0.05
    # Feb 3 executes the January judgement partially: A to target, B and C share the rest pro rata.
    a_after = 0.5 * total
    b_after = b * (total - a_after) / (b + c)
    assert result["tradeCount"] == 2
    assert result["finalValue"] == pytest.approx(total + 0.1 * b_after)


def test_composite_restores_in_july_without_a_breach_and_ignores_daily_breaches():
    # June ends inside the band. July's first session restores anyway: 51 + 50 = 101 → 50.5 each. Then A +10%.
    dates = ["2020-06-29", "2020-06-30", "2020-07-01", "2020-07-02"]
    data = dataset(dates, {"A": [0.02, 0.0, 0.1], "B": [0.0, 0.0, 0.0]})
    result = run(data, {"A": 50, "B": 50}, rebalance={"kind": "composite", "bandPct": 5, "policy": "full"})
    assert result["tradeCount"] == 1
    assert result["finalValue"] == pytest.approx(101 + 5.05)
    # A mid-month breach is not judged at all: composite only looks at month ends.
    dates = ["2020-08-03", "2020-08-04", "2020-08-05"]
    data = dataset(dates, {"A": [0.5, 0.0], "B": [0.0, 0.0]})
    result = run(data, {"A": 50, "B": 50}, rebalance={"kind": "composite", "bandPct": 5, "policy": "full"})
    assert result["tradeCount"] == 0


SIX_MONTHS = [
    "2020-01-02", "2020-01-31", "2020-02-03", "2020-02-28", "2020-03-02", "2020-03-31", "2020-04-01", "2020-04-30",
    "2020-05-01", "2020-05-29", "2020-06-01", "2020-06-30", "2020-07-01", "2020-07-31",
]


@pytest.mark.parametrize(
    "rule, kwargs, expected",
    [
        (MONTHLY, {}, 6),  # Jan..Jun. Jul 31 is the last data row: no known next session, so not executed.
        ({"kind": "calendar", "period": "quarterly"}, {}, 2),  # Mar, Jun
        ({"kind": "calendar", "period": "semiannual"}, {}, 1),  # Jun
        ({"kind": "calendar", "period": "annual"}, {}, 0),
        ({"kind": "interval", "months": 2}, {}, 3),  # Jan (start month counts), Mar, May. Jul is the last row.
        ({"kind": "interval", "months": 5}, {}, 2),  # Jan, Jun
        ({"kind": "interval", "months": 2}, {"start": "2020-02-03"}, 3),  # Feb, Apr, Jun
        (MONTHLY, {"end": "2020-03-31"}, 3),  # the window ends on a known month end, so it executes
        (MONTHLY, {"end": "2020-03-30"}, 2),  # the end snaps back to Mar 2, so March's end is outside the window
        (MONTHLY, {"start": "2020-01-31"}, 5),  # nothing executes on the start date
    ],
)
def test_calendar_schedules(rule, kwargs, expected):
    # A drifts every session, so every due date has something to trade.
    data = dataset(SIX_MONTHS, {"A": [0.01] * (len(SIX_MONTHS) - 1), "B": [0.0] * (len(SIX_MONTHS) - 1)})
    assert run(data, {"A": 50, "B": 50}, rebalance=rule, **kwargs)["tradeCount"] == expected


def test_single_asset_rebalance_moves_nothing_and_is_not_a_trade():
    data = dataset(SIX_MONTHS, {"A": [0.01] * (len(SIX_MONTHS) - 1)})
    result = run(data, {"A": 100}, rebalance=MONTHLY, feeBps=50)
    assert result["tradeCount"] == 0
    assert result["totalCost"] == pytest.approx(100 - 100 / 1.005)


def test_drawdown_metrics_and_period_returns():
    # Index 1, 1.2, 0.9, 1.0, 1.3.
    dates = ["2020-12-30", "2020-12-31", "2021-01-04", "2021-01-05", "2021-02-01"]
    returns = [0.2, -0.25, 1 / 9, 0.3]
    rf = [0.001] * 4
    result = run(dataset(dates, {"A": returns}, rf=rf), {"A": 100})
    assert result["mdd"] == pytest.approx(-0.25)
    assert result["mddPeakDate"] == "2020-12-31"
    assert result["mddTroughDate"] == "2021-01-04"
    assert result["mddRecoveryDate"] == "2021-02-01"
    assert result["twrEnd"] == pytest.approx(1.3)
    # 2020-12-30 to 2021-02-01 is 33 calendar days.
    cagr = 1.3 ** (365.25 / 33) - 1
    assert result["cagr"] == pytest.approx(cagr)
    assert result["volatility"] == pytest.approx(statistics.stdev(returns) * math.sqrt(252))
    excess = [r - 0.001 for r in returns]
    annual_excess = statistics.mean(excess) * 252
    assert result["sharpe"] == pytest.approx(annual_excess / (statistics.stdev(excess) * math.sqrt(252)))
    downside = math.sqrt(sum(min(x, 0) ** 2 for x in excess) / 3)
    assert result["sortino"] == pytest.approx(annual_excess / (downside * math.sqrt(252)))
    assert result["calmar"] == pytest.approx(cagr / 0.25)
    assert result["annualReturns"] == pytest.approx({"2020": 0.2, "2021": 1.3 / 1.2 - 1})
    assert result["monthlyReturns"] == pytest.approx({"2020-12": 0.2, "2021-01": 1 / 1.2 - 1, "2021-02": 0.3})
    assert result["longestLosingMonths"] == 1


def test_unrecovered_drawdown_and_longest_losing_run():
    dates = ["2020-01-31", "2020-02-28", "2020-03-31", "2020-04-30", "2020-05-29"]
    result = run(dataset(dates, {"A": [-0.1, -0.1, 0.05, -0.1]}), {"A": 100})
    assert result["mddRecoveryDate"] is None
    assert result["mddPeakDate"] == "2020-01-31"
    assert result["mddTroughDate"] == "2020-05-29"
    # The start date is the only session in January. It holds no return, so January is not listed at all.
    assert "2020-01" not in result["monthlyReturns"]
    assert "2020" in result["annualReturns"]
    assert result["longestLosingMonths"] == 2


def test_fx_applied_reports_money_at_the_start_rate_in_the_same_terms_as_the_metrics():
    # A +10%, KRW weakens 10% on day 1. Index 1.21. 110 USD at 1100 is 121 000 KRW, or 121 at the start rate of 1000.
    # 365 days apart for an easy XIRR.
    dates = ["2021-01-04", "2021-01-05", "2022-01-04"]
    data = dataset(dates, {"A": [0.1, 0.0]}, fx=[1000.0, 1100.0, 1100.0])
    result = run(data, {"A": 100}, fxMode="fxApplied")
    assert result["twrEnd"] == pytest.approx(1.21)
    assert result["finalValue"] == pytest.approx(121)
    assert result["contributionUsd"]["A"] == pytest.approx(21)
    assert result["mwr"] == pytest.approx(0.21)
    # fxMode none ignores the rate entirely.
    assert run(data, {"A": 100})["twrEnd"] == pytest.approx(1.1)


def test_real_deflates_by_month_and_carries_missing_and_latest_months():
    # 100 in Jan, 110 in Feb, nothing in Mar (carry 110), 121 in Apr, nothing after (carry 121).
    dates = ["2020-01-31", "2020-02-03", "2020-03-02", "2020-04-01", "2020-05-01"]
    cpi = {"months": ["2020-01", "2020-02", "2020-04"], "values": [100.0, 110.0, 121.0]}
    result = run(dataset(dates, {"A": [0.0] * 4}, cpi=cpi), {"A": 100}, real=True)
    assert result["twrEnd"] == pytest.approx(100 / 121)
    assert result["monthlyReturns"] == pytest.approx({
        "2020-02": 100 / 110 - 1, "2020-03": 0.0, "2020-04": 110 / 121 - 1, "2020-05": 0.0,
    }, abs=1e-12)
    # Flat nominal money loses what the price level gained, in start-date prices.
    assert result["finalValue"] == pytest.approx(100 * 100 / 121)
    assert result["invested"] == 100
    assert result["contributionUsd"]["A"] == pytest.approx(100 * (100 / 121 - 1))


def test_fx_applied_contribution_costs_more_home_currency_when_the_rate_rises():
    # 100 at 1000. Rate 1100 on Feb 1: the holding is worth 110 at the start rate and 10 USD buys 11 more.
    # TWR is the rate move only.
    dates = ["2021-01-29", "2021-02-01"]
    data = dataset(dates, {"A": [0.0]}, fx=[1000.0, 1100.0])
    result = run(data, {"A": 100}, fxMode="fxApplied", monthlyContributionUsd=10)
    assert result["invested"] == pytest.approx(111)
    assert result["finalValue"] == pytest.approx(121)
    assert result["twrEnd"] == pytest.approx(1.1)


def test_fx_applied_taxes_the_home_currency_gain():
    # Rate +10% and A +10% on day 1. At the start rate A = 50·1.1·1.1 = 60.5, B = 55, V = 115.5.
    # A's gain per unit sold is (60.5 − 50)/60.5, which holds the currency gain. Sold: 60.5 − x/2, and at 20%:
    # x = 115.5 − 0.2·(10.5/60.5)·(60.5 − x/2) = 113.4 + 0.1·(10.5/60.5)·x.
    dates = ["2021-01-04", "2021-01-29", "2021-02-26"]
    data = dataset(dates, {"A": [0.1, 0.0], "B": [0.0, 0.0]}, fx=[1000.0, 1100.0, 1100.0])
    result = run(data, {"A": 50, "B": 50}, fxMode="fxApplied", taxRatePct=20, rebalance=MONTHLY)
    value = 113.4 / (1 - 0.1 * 10.5 / 60.5)
    assert result["finalValue"] == pytest.approx(value)
    assert result["totalTax"] == pytest.approx(115.5 - value)


def test_currency_gain_with_nothing_to_sell_is_not_taxed():
    # A and B flat in USD, rate +10%. A 55 and B 55, nothing to rebalance, so no sale and no tax on the unrealised gain.
    dates = ["2021-01-04", "2021-01-29", "2021-02-26"]
    data = dataset(dates, {"A": [0.0, 0.0], "B": [0.0, 0.0]}, fx=[1000.0, 1100.0, 1100.0])
    result = run(data, {"A": 50, "B": 50}, fxMode="fxApplied", taxRatePct=20, rebalance=MONTHLY)
    assert result["tradeCount"] == 0
    assert result["totalTax"] == 0
    assert result["finalValue"] == pytest.approx(110)


def test_real_sharpe_compares_like_with_like():
    # A +10% and rf +1% on each session. CPI 100, 110, 110, 110. Deflating both sides makes the excess
    # (0.1 − 0.01)·cpi(t−1)/cpi(t): 0.09·100/110, 0.09, 0.09. Against the nominal rf the first would be 1.1·100/110 − 1.01 = −0.01.
    dates = ["2020-01-31", "2020-02-03", "2020-02-04", "2020-02-05"]
    cpi = {"months": ["2020-01", "2020-02"], "values": [100.0, 110.0]}
    data = dataset(dates, {"A": [0.1, 0.1, 0.1]}, rf=[0.01, 0.01, 0.01], cpi=cpi)
    result = run(data, {"A": 100}, real=True)
    excess = [0.09 * 100 / 110, 0.09, 0.09]
    assert result["sharpe"] == pytest.approx(statistics.mean(excess) * 252 / (statistics.stdev(excess) * math.sqrt(252)))
    returns = [1.1 * 100 / 110 - 1, 0.1, 0.1]
    assert result["volatility"] == pytest.approx(statistics.stdev(returns) * math.sqrt(252))


def test_fx_applied_keeps_the_t_bill_as_a_rate():
    # A flat in USD, rate +10% then −10%, rf 1%. Excess = 0.1 − 0.01, −0.1 − 0.01. The exchange-rate risk stays in.
    dates = ["2021-01-04", "2021-01-05", "2021-01-06"]
    data = dataset(dates, {"A": [0.0, 0.0]}, rf=[0.01, 0.01], fx=[1000.0, 1100.0, 990.0])
    result = run(data, {"A": 100}, fxMode="fxApplied")
    excess = [0.09, -0.11]
    assert result["sharpe"] == pytest.approx(statistics.mean(excess) * 252 / (statistics.stdev(excess) * math.sqrt(252)))


def test_cash_pnl_closes_the_ledger_under_fx():
    # Day 1: A 100·1.1 = 110, y = 0.1 pays 10, so A 100, cash 10. Day 2: rate +10%: A 110, cash 11, total 121.
    # P&L on A: 10 + 10. P&L on cash: 1. 100 + 20 + 1 = 121.
    dates = ["2021-01-04", "2021-01-05", "2021-01-06"]
    data = dataset(dates, {"A": [0.1, 0.0]}, fx=[1000.0, 1000.0, 1100.0], distributions={"A": {1: 0.1}})
    result = run(data, {"A": 100}, fxMode="fxApplied", reinvestDistributions=False)
    assert result["finalValue"] == pytest.approx(121)
    assert result["contributionUsd"]["A"] == pytest.approx(20)
    assert result["contributionCash"] == pytest.approx(1)


ZERO_DATES = ["2021-01-04", "2021-01-29", "2021-02-01", "2021-02-26", "2021-03-01", "2021-03-31"]
ZERO_RETURNS = [0.1, 0.0, -0.1, 0.0, 0.2]


def test_zero_initial_starts_the_statistics_at_the_first_contribution():
    # January's +10% finds no money and is no return. Feb 1 buys 100. −10% gives 90, Mar 1 adds 100 for 190, +20% gives 228.
    data = dataset(ZERO_DATES, {"A": ZERO_RETURNS})
    result = run(data, {"A": 100}, initialUsd=0, monthlyContributionUsd=100)
    assert result["start"] == "2021-01-04"
    assert result["finalValue"] == pytest.approx(228)
    assert result["invested"] == 200
    assert result["twrEnd"] == pytest.approx(0.9 * 1.2)
    # Feb 1 to Mar 31 is 58 days. The sample is the three sessions after Feb 1.
    assert result["cagr"] == pytest.approx((0.9 * 1.2) ** (365.25 / 58) - 1)
    assert result["volatility"] == pytest.approx(statistics.stdev([-0.1, 0.0, 0.2]) * math.sqrt(252))
    assert result["monthlyReturns"] == pytest.approx({"2021-02": -0.1, "2021-03": 0.2}, abs=1e-12)
    assert result["mddPeakDate"] == "2021-02-01"
    assert result["mddTroughDate"] == "2021-02-26"


def test_zero_initial_matches_a_run_starting_on_the_first_contribution():
    data = dataset(ZERO_DATES, {"A": ZERO_RETURNS, "B": [0.0, 0.0, 0.1, 0.0, -0.1]}, rf=[0.001] * 5)
    rule = {"kind": "band", "bandPct": 1, "policy": "partial"}
    common = {"monthlyContributionUsd": 100, "feeBps": 10, "taxRatePct": 20, "rebalance": rule}
    zero = run(data, {"A": 60, "B": 40}, initialUsd=0, **common)
    later = run(data, {"A": 60, "B": 40}, initialUsd=100, start="2021-02-01", **common)
    for field in ve.VALUE_FIELDS + ve.MAP_FIELDS:
        assert zero[field] == pytest.approx(later[field]), field
    assert zero["tradeCount"] == later["tradeCount"]


def test_zero_initial_correlation_and_reliability_start_with_the_money():
    # A's January return was never held. It must not reach the correlation sample or the level shares.
    dates = ["2021-01-04", "2021-01-29", "2021-02-01", "2021-02-26", "2021-03-01", "2021-03-31", "2021-04-01", "2021-04-30"]
    data = dataset(dates, {"A": [0.5, 0.0, 0.1, 0.0, -0.2, 0.0, 0.05], "B": [-0.4, 0.0, 0.0, 0.1, 0.1, 0.0, 0.02]})
    data["assets"]["A"]["segments"] = [
        {"start": dates[0], "end": dates[1], "level": "SYNTHETIC"},
        {"start": dates[2], "end": dates[-1], "level": "ACTUAL_ETF"},
    ]
    zero = run(data, {"A": 50, "B": 50}, initialUsd=0, monthlyContributionUsd=100)
    later = run(data, {"A": 50, "B": 50}, initialUsd=100, monthlyContributionUsd=100, start="2021-02-01")
    assert zero["correlationMonths"] == later["correlationMonths"] == 3
    assert zero["correlation"] == later["correlation"]
    assert zero["reliabilityByLevel"] == later["reliabilityByLevel"]
    assert zero["reliabilityByLevel"]["SYNTHETIC"] == 0
    assert zero["reliabilityByLevel"]["ACTUAL_ETF"] == pytest.approx(1)


def test_correlation_by_hand_in_display_terms():
    # Three months of per-asset compounded returns. x = (10%, −10%, 20%) and y = (5%, 5%, −10%).
    dates = ["2021-01-04", "2021-01-29", "2021-02-26", "2021-03-31"]
    data = dataset(dates, {"A": [0.1, -0.1, 0.2], "B": [0.05, 0.05, -0.1]})
    result = run(data, {"A": 50, "B": 50})
    x, y = [0.1, -0.1, 0.2], [0.05, 0.05, -0.1]
    mean_x, mean_y = sum(x) / 3, sum(y) / 3
    covariance = sum((a - mean_x) * (b - mean_y) for a, b in zip(x, y))
    rho = covariance / math.sqrt(sum((a - mean_x) ** 2 for a in x) * sum((b - mean_y) ** 2 for b in y))
    assert result["correlationMonths"] == 3
    assert result["correlation"]["A|B"] == pytest.approx(rho)
    assert result["correlation"]["B|A"] == pytest.approx(rho)
    assert result["correlation"]["A|A"] == 1
    # The rate moves both assets, so under fxApplied the sample is (1+r)·ratio − 1.
    fx_data = dataset(dates, {"A": [0.1, -0.1, 0.2], "B": [0.05, 0.05, -0.1]}, fx=[1000.0, 1100.0, 1100.0, 1000.0])
    fx_x = [1.1 * 1.1 - 1, -0.1, 1.2 / 1.1 - 1]
    fx_y = [1.05 * 1.1 - 1, 0.05, 0.9 / 1.1 - 1]
    mean_x, mean_y = sum(fx_x) / 3, sum(fx_y) / 3
    covariance = sum((a - mean_x) * (b - mean_y) for a, b in zip(fx_x, fx_y))
    rho = covariance / math.sqrt(sum((a - mean_x) ** 2 for a in fx_x) * sum((b - mean_y) ** 2 for b in fx_y))
    assert run(fx_data, {"A": 50, "B": 50}, fxMode="fxApplied")["correlation"]["A|B"] == pytest.approx(rho)


def test_correlation_is_none_without_two_months_or_without_variance():
    dates = ["2021-01-04", "2021-01-05", "2021-01-06"]
    result = run(dataset(dates, {"A": [0.1, 0.2], "B": [0.0, 0.1]}), {"A": 50, "B": 50})
    assert result["correlationMonths"] == 1
    assert result["correlation"]["A|B"] is None
    dates = ["2021-01-04", "2021-01-29", "2021-02-26", "2021-03-31"]
    result = run(dataset(dates, {"A": [0.1, -0.1, 0.2], "B": [0.0, 0.0, 0.0]}), {"A": 50, "B": 50})
    assert result["correlation"]["A|B"] is None and result["correlation"]["B|B"] is None and result["correlation"]["A|A"] == 1


def test_reliability_weights_days_by_target_over_return_days():
    # A: two return days synthetic, one actual. B all actual. 50/50: synthetic 2/3 of half.
    dates = ["2021-01-04", "2021-01-05", "2021-01-06", "2021-01-07"]
    data = dataset(dates, {"A": [0.0, 0.0, 0.0], "B": [0.0, 0.0, 0.0]})
    data["assets"]["A"]["segments"] = [
        {"start": dates[0], "end": dates[2], "level": "SYNTHETIC"},
        {"start": dates[3], "end": dates[3], "level": "ACTUAL_ETF"},
    ]
    shares = run(data, {"A": 50, "B": 50})["reliabilityByLevel"]
    assert shares["SYNTHETIC"] == pytest.approx(1 / 3)
    assert shares["ACTUAL_ETF"] == pytest.approx(2 / 3)
    assert sum(shares.values()) == pytest.approx(1)


LOSS_DATES = ["2020-01-02", "2020-01-31", "2020-02-03", "2020-02-28", "2020-03-02", "2020-03-31"]


@pytest.mark.parametrize(
    "returns, kwargs",
    [
        ([-1, 0.1, 0, 0.1, 0], {}),
        ([-1, 0.1, 0, 0.1, 0], {"monthlyContributionUsd": 50}),  # a contribution right after must not reset the statistics
        ([0.1, -1, 0.1, 0, 0], {"monthlyContributionUsd": 10}),  # on a contribution day
        ([0, 0, 0, 0, -1], {}),  # on the last session: the end date does not decide
    ],
)
def test_total_loss_is_refused(returns, kwargs):
    result = run(dataset(LOSS_DATES, {"A": returns}), {"A": 100}, **kwargs)
    assert result == {"status": "failure", "code": "total_loss", "reason": "total loss"}


def test_total_loss_counts_negative_cash():
    # y = −50%: the position doubles against cash of the same size below zero. Then the position goes to zero.
    data = dataset(LOSS_DATES, {"A": [0, -1, 0, 0, 0]}, distributions={"A": {1: -0.5}})
    assert run(data, {"A": 100}, reinvestDistributions=False)["reason"] == "total loss"


def test_one_asset_of_two_going_to_zero_is_a_defined_loss():
    data = dataset(LOSS_DATES, {"A": [-1, 0.1, 0, 0.1, 0], "B": [0, 0, 0, 0, 0]})
    result = run(data, {"A": 50, "B": 50})
    assert result["status"] == "ok"
    assert result["mdd"] == pytest.approx(-0.5)
    assert result["finalValue"] == pytest.approx(50)
    rebalanced = run(data, {"A": 50, "B": 50}, feeBps=10, taxRatePct=20, rebalance={"kind": "band", "bandPct": 5, "policy": "partial"})
    assert rebalanced["tradeCount"] > 0
    assert math.isfinite(rebalanced["sharpe"])


def test_a_lost_day_before_the_first_contribution_holds_no_money():
    data = dataset(LOSS_DATES, {"A": [-1, 0.1, 0, 0.1, 0]})
    result = run(data, {"A": 100}, initialUsd=0, monthlyContributionUsd=50)
    assert result["status"] == "ok"
    assert result["mddPeakDate"] == "2020-02-03"


def test_an_overflowing_statistic_is_refused():
    # +900% in one calendar day annualises to 10^365.
    data = dataset(["2021-01-04", "2021-01-05"], {"A": [9.0]})
    assert run(data, {"A": 100})["reason"] == "non-finite result"


def test_reinvesting_or_not_leaves_the_tax_the_same_when_the_price_is_flat():
    # A's price never moves: the 10% return on day 1 is all distribution. Reinvested, basis 50 + 5 against 55: no gain.
    # Not reinvested, basis 50 against 50: no gain. Neither sale of A is taxed.
    dates = ["2020-01-30", "2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [0.1, 0.0], "B": [0.0, 0.0]}, distributions={"A": {1: 0.1}})
    for reinvest in (True, False):
        result = run(data, {"A": 50, "B": 50}, taxRatePct=20, rebalance=MONTHLY, reinvestDistributions=reinvest)
        assert result["totalTax"] == pytest.approx(0, abs=1e-12)
        assert result["finalValue"] == pytest.approx(105)


def test_daily_return_keeps_its_digits_on_a_tiny_return():
    # Excess 0, 1e-6, 2e-6: mean 1e-6, sample deviation 1e-6, so Sharpe = √252 exactly.
    # value/value − 1 carries an absolute error near 2e-16, about 1e-10 of these returns. The P&L form does not.
    dates = ["2020-01-06", "2020-01-07", "2020-01-08", "2020-01-09"]
    data = dataset(dates, {"A": [1e-6, 2e-6, 3e-6]}, rf=[1e-6, 1e-6, 1e-6])
    result = run(data, {"A": 100}, initialUsd=10000)
    assert result["sharpe"] == pytest.approx(math.sqrt(252), rel=1e-13)


def test_returns_equal_to_rf_give_no_sharpe_or_sortino():
    # Values whose h·r/h differs from r in the last bit, so a residue would show if the excess were P&L − rf.
    dates = ["2020-01-06", "2020-01-07", "2020-01-08", "2020-01-09", "2020-01-10"]
    rf = [3.3e-5, 7.1e-5, 1.3e-5, 9.7e-5]
    data = dataset(dates, {"A": rf, "B": rf}, rf=rf)
    for weights in ({"A": 100}, {"A": 37, "B": 63}):
        result = run(data, weights, initialUsd=12345.678)
        assert result["sharpe"] is None and result["sortino"] is None
        assert result["volatility"] > 0
    assert run(data, {"A": 100}, real=True)["sharpe"] is None


def test_constant_excess_has_no_sharpe():
    dates = ["2020-01-06", "2020-01-07", "2020-01-08", "2020-01-09", "2020-01-10"]
    result = run(dataset(dates, {"A": [0.001] * 4}), {"A": 100}, initialUsd=12345.678)
    assert result["sharpe"] is None and result["sortino"] is None


def test_a_cost_makes_the_excess_real_again():
    dates = ["2020-01-30", "2020-01-31", "2020-02-03", "2020-02-04", "2020-02-05"]
    rf = [1e-4] * 4
    result = run(dataset(dates, {"A": rf}, rf=rf), {"A": 100}, monthlyContributionUsd=100, feeBps=10)
    assert result["sharpe"] < 0 and result["sortino"] < 0


def test_a_due_rebalance_with_nothing_to_move_costs_nothing():
    # Identical assets stay on target, so every monthly check finds nothing. Only the opening cost is paid.
    data = dataset(SIX_MONTHS, {"A": [0.01] * 13, "B": [0.01] * 13})
    result = run(data, {"A": 50, "B": 50}, rebalance=MONTHLY, initialUsd=101, feeBps=100)
    assert result["tradeCount"] == 0
    assert result["totalCost"] == pytest.approx(1)


def test_xirr_known_answers():
    assert ve.xirr([("2021-01-04", -100.0), ("2022-01-04", 110.0)]) == pytest.approx(0.1, abs=1e-12)
    assert ve.xirr([("2021-01-04", -100.0), ("2022-01-04", 100.0)]) == pytest.approx(0.0, abs=1e-12)
    # −100 now, −100 in a year, +231 in two years: 100·1.1² + 100·1.1 = 231.
    assert ve.xirr([("2021-01-04", -100.0), ("2022-01-04", -100.0), ("2023-01-04", 231.0)]) == pytest.approx(0.1, abs=1e-12)
    assert ve.xirr([("2021-01-04", -100.0), ("2022-01-04", -50.0)]) is None


def test_xirr_has_no_lower_wall():
    # −100 now, 89 in 3 days: 1+r = 0.89^(365/3), about 7e-7. Exact in closed form.
    rate = ve.xirr([("2021-01-04", -100.0), ("2021-01-07", 89.0)])
    assert rate == pytest.approx(math.expm1(math.log(0.89) * 365 / 3), rel=1e-14)
    # 1+r far below what a float near −1 can hold still has a root, and prints as −1.
    assert ve.xirr([("2021-01-04", -100.0), ("2021-01-05", 90.0)]) == -1
    assert ve.xirr([("2021-01-04", -100.0), ("2021-01-05", 1e-290)]) == -1


def test_xirr_does_not_overflow_on_the_way_to_a_root_far_below_zero():
    # The last flow dominates at |x|·27.4 = ln(1e302), about 25.4. A plain NPV at x = −32 would overflow.
    start, middle, end = "2000-01-03", "2027-05-21", "2054-10-06"
    years_middle = ve.days_between(start, middle) / 365
    assert ve.days_between(start, end) == 2 * ve.days_between(start, middle)
    rate = ve.xirr([(start, -100.0), (middle, -100.0), (end, 1e-300)])
    assert rate == pytest.approx(math.expm1(-math.log(1e302) / years_middle), abs=1e-14)


def test_xirr_too_large_to_represent_is_none():
    assert ve.xirr([("2021-01-04", -1.0), ("2021-01-05", 1e300)]) is None


def test_mwr_on_a_short_loss_equals_the_closed_form():
    # 5% lost in one calendar day. CAGR uses 365.25 and XIRR 365, so they differ in the last digits.
    data = dataset(["2020-01-06", "2020-01-07"], {"A": [-0.05]})
    result = run(data, {"A": 100})
    assert result["mwr"] == pytest.approx(math.expm1(math.log(0.95) * 365), abs=1e-14)
    assert result["cagr"] == pytest.approx(0.95 ** 365.25 - 1, abs=1e-14)


def test_mwr_with_a_contribution_uses_flow_dates():
    # 100 at the start, 100 more on Feb 1, then +10% on the 200. Check that the rate zeroes the NPV of those dated flows.
    dates = ["2021-01-29", "2021-02-01", "2021-02-26"]
    data = dataset(dates, {"A": [0.0, 0.1]})
    result = run(data, {"A": 100}, monthlyContributionUsd=100)
    rate = result["mwr"]
    years_first = ve.days_between(dates[0], dates[2]) / 365
    years_second = ve.days_between(dates[1], dates[2]) / 365
    npv = -100 * (1 + rate) ** years_first - 100 * (1 + rate) ** years_second + result["finalValue"]
    assert result["finalValue"] == pytest.approx(220)
    assert npv == pytest.approx(0, abs=1e-8)


def test_window_snaps_to_sessions():
    dates = ["2020-01-03", "2020-01-06", "2020-01-07", "2020-01-08"]
    data = dataset(dates, {"A": [0.1, 0.1, 0.1]})
    result = run(data, {"A": 100}, start="2020-01-04", end="2020-01-07")  # a Saturday start
    assert (result["start"], result["end"]) == ("2020-01-06", "2020-01-07")
    assert result["twrEnd"] == pytest.approx(1.1)


def test_actual_only_takes_the_latest_actual_from_and_ignores_zero_weights():
    dates = ["2020-01-06", "2020-01-07", "2020-01-08", "2020-01-09"]
    data = dataset(dates, {"A": [0.5, 0.1, 0.1], "B": [0.5, 0.1, 0.1], "Z": [0.5, 0.5, 0.5]},
                   actual_from={"A": "2020-01-06", "B": "2020-01-07", "Z": "2020-01-09"})
    result = run(data, {"A": 50, "B": 50, "Z": 0}, dataMode="actualOnly")
    assert result["start"] == "2020-01-07"
    assert result["twrEnd"] == pytest.approx(1.21)
    assert run(data, {"A": 50, "B": 50}, dataMode="actualOnly", start="2020-01-08")["start"] == "2020-01-08"
    assert run(data, {"A": 50, "B": 50}, dataMode="actualOnly", end="2020-01-06")["status"] == "failure"


def test_null_in_window_fails_but_null_on_or_before_start_does_not():
    dates = ["2020-01-06", "2020-01-07", "2020-01-08", "2020-01-09"]
    data = dataset(dates, {"A": [None, 0.1, 0.1]})
    assert run(data, {"A": 100})["status"] == "failure"
    assert run(data, {"A": 100}, start="2020-01-07")["status"] == "ok"
    rf_data = dataset(dates, {"A": [0.1, 0.1, 0.1]}, rf=[0.0, None, 0.0])
    assert run(rf_data, {"A": 100})["status"] == "failure"
    fx_data = dataset(dates, {"A": [0.1, 0.1, 0.1]}, fx=[1000.0, None, 1000.0, 1000.0])
    assert run(fx_data, {"A": 100}, fxMode="fxApplied")["status"] == "failure"
    assert run(fx_data, {"A": 100})["status"] == "ok"


@pytest.mark.parametrize(
    "weights, kwargs",
    [
        ({"A": 60}, {}),  # does not sum to 100
        ({"NOPE": 100}, {}),
        ({"A": 100}, {"start": "2020-01-07", "end": "2020-01-07"}),  # one session
        ({"A": 100}, {"start": "2020-01-11", "end": "2020-01-12"}),  # after the data
        ({"A": 100}, {"start": "2020-01-08", "end": "2020-01-06"}),  # inverted
        ({"A": 100}, {"initialUsd": 0, "monthlyContributionUsd": 100}),  # January only: never funded
        ({"A": 100}, {"initialUsd": 0, "monthlyContributionUsd": 0}),
    ],
)
def test_failures(weights, kwargs):
    data = dataset(["2020-01-06", "2020-01-07", "2020-01-08"], {"A": [0.1, 0.1]})
    assert run(data, weights, **kwargs)["status"] == "failure"


def test_zero_initial_needs_a_session_after_the_first_contribution():
    data = dataset(["2020-01-30", "2020-01-31", "2020-02-03", "2020-02-04"], {"A": [0.1, 0.1, 0.1]})
    assert run(data, {"A": 100}, initialUsd=0, monthlyContributionUsd=100, end="2020-02-03")["status"] == "failure"
    assert run(data, {"A": 100}, initialUsd=0, monthlyContributionUsd=100)["status"] == "ok"


def test_two_sessions_have_no_sample_deviation():
    result = run(dataset(["2020-01-06", "2020-01-07"], {"A": [0.1]}), {"A": 100})
    assert result["status"] == "ok"
    assert result["volatility"] is None and result["sharpe"] is None and result["sortino"] is None
    assert result["mdd"] == 0 and result["calmar"] is None


def test_portfolio_rule_overrides_the_option_rule():
    dates = ["2020-01-30", "2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [0.2, 0.0], "B": [-0.2, 0.0]})
    own_rule = {**portfolio(A=50, B=50), "rebalance": MONTHLY}
    assert ve.run_backtest(data, own_rule, options(dates[0], dates[-1]))["tradeCount"] == 1
    assert run(data, {"A": 50, "B": 50})["tradeCount"] == 0


def test_ledger_identity_with_everything_on():
    dates = SIX_MONTHS
    n = len(dates) - 1
    a = [0.03 if i % 3 else -0.02 for i in range(n)]
    b = [-0.01 if i % 2 else 0.02 for i in range(n)]
    data = dataset(dates, {"A": a, "B": b}, distributions={"A": {3: 0.01}, "B": {5: 0.02, 9: -0.001}})
    for rule in (MONTHLY, {"kind": "band", "bandPct": 1, "policy": "partial"}, {"kind": "composite", "bandPct": 1, "policy": "full"}):
        result = run(data, {"A": 60, "B": 40}, rebalance=rule, monthlyContributionUsd=10, feeBps=10, slippageBps=5, taxRatePct=22, reinvestDistributions=False)
        accounted = result["invested"] - result["totalCost"] - result["totalTax"] + sum(result["contributionUsd"].values())
        assert accounted == pytest.approx(result["finalValue"], abs=1e-9)


DATASET_EDITS = {
    "schema": lambda d: d.__setitem__("schemaVersion", 2),
    "no dates": lambda d: d.pop("dates"),
    "empty dates": lambda d: d.__setitem__("dates", []),
    "reversed dates": lambda d: d["dates"].reverse(),
    "duplicate date": lambda d: d["dates"].__setitem__(1, d["dates"][0]),
    "impossible date": lambda d: d["dates"].__setitem__(1, "2021-01-32"),
    "not a date": lambda d: d["dates"].__setitem__(1, 20210105),
    "no assets": lambda d: d.pop("assets"),
    "asset null": lambda d: d["assets"].__setitem__("A", None),
    "no returns": lambda d: d["assets"]["A"].pop("returns"),
    "short returns": lambda d: d["assets"]["A"]["returns"].pop(),
    "return below -1": lambda d: d["assets"]["A"]["returns"].__setitem__(1, -1.5),
    "return NaN": lambda d: d["assets"]["A"]["returns"].__setitem__(1, float("nan")),
    "return text": lambda d: d["assets"]["A"]["returns"].__setitem__(1, "0.1"),
    "no distributions": lambda d: d["assets"]["A"].pop("distributions"),
    "distribution lengths": lambda d: d["assets"]["A"]["distributions"]["y"].append(0.1),
    "distribution index range": lambda d: d["assets"]["A"]["distributions"]["i"].__setitem__(0, 99),
    "distribution index repeated": lambda d: d["assets"]["A"].__setitem__("distributions", {"i": [1, 1], "y": [0.1, 0.2]}),
    "distribution null": lambda d: d["assets"]["A"]["distributions"]["y"].__setitem__(0, None),
    "distribution at -1": lambda d: d["assets"]["A"]["distributions"]["y"].__setitem__(0, -1),
    "no actualFrom": lambda d: d["assets"]["A"].pop("actualFrom"),
    "bad actualFrom": lambda d: d["assets"]["A"].__setitem__("actualFrom", "soon"),
    "no segments": lambda d: d["assets"]["A"].pop("segments"),
    "empty segments": lambda d: d["assets"]["A"].__setitem__("segments", []),
    "segment stops early": lambda d: d["assets"]["A"]["segments"][0].__setitem__("end", "2021-01-05"),
    "segment starts late": lambda d: d["assets"]["A"]["segments"][0].__setitem__("start", "2021-01-05"),
    "segments overlap": lambda d: d["assets"]["A"]["segments"].append(dict(d["assets"]["A"]["segments"][0])),
    "segment level": lambda d: d["assets"]["A"]["segments"][0].__setitem__("level", "GUESS"),
    "no riskFree": lambda d: d.pop("riskFree"),
    "short riskFree": lambda d: d["riskFree"]["returns"].pop(),
    "riskFree text": lambda d: d["riskFree"]["returns"].__setitem__(1, "x"),
    "no fx": lambda d: d.pop("fx"),
    "short fx": lambda d: d["fx"]["usdkrw"].pop(),
    "fx zero": lambda d: d["fx"]["usdkrw"].__setitem__(1, 0),
    "fx negative": lambda d: d["fx"]["usdkrw"].__setitem__(1, -1),
    "no cpi": lambda d: d.pop("cpi"),
    "cpi lengths": lambda d: d["cpi"]["values"].pop(),
    "cpi null": lambda d: d["cpi"]["values"].__setitem__(1, None),
    "cpi zero": lambda d: d["cpi"]["values"].__setitem__(1, 0),
    "cpi months unsorted": lambda d: d["cpi"]["months"].reverse(),
    "cpi month impossible": lambda d: d["cpi"]["months"].__setitem__(1, "2021-13"),
}


def _valid_dataset():
    cpi = {"months": ["2021-01", "2021-02"], "values": [100.0, 101.0]}
    return dataset(["2021-01-04", "2021-01-05", "2021-02-01"], {"A": [0.1, 0.1]}, cpi=cpi, distributions={"A": {1: 0.01}})


@pytest.mark.parametrize("name", DATASET_EDITS)
def test_dataset_checks_refuse(name):
    data = _valid_dataset()
    DATASET_EDITS[name](data)
    assert ve.dataset_error(data) is not None
    assert run_on(data)["reason"].startswith("invalid dataset")


def run_on(data):
    return ve.run_backtest(data, portfolio(A=100), options("2021-01-04", "2021-02-01"))


def test_dataset_checks_accept_what_the_contract_allows():
    data = _valid_dataset()
    assert ve.dataset_error(data) is None
    # A null return, a −100% return, a negative yield, a null rate and a negative T-bill all occur or may occur.
    data["assets"]["B"] = {**json.loads(json.dumps(data["assets"]["A"])), "returns": [None, -1, None], "distributions": {"i": [2], "y": [-0.001]}}
    data["fx"]["usdkrw"][2] = None
    data["riskFree"]["returns"][2] = -0.00001
    assert ve.dataset_error(data) is None
    assert run_on(data)["status"] == "ok"


def test_dataset_checks_cover_what_this_run_does_not_use():
    data = _valid_dataset()
    data["cpi"]["values"][1] = None  # real is off
    assert run_on(data)["status"] == "failure"


def test_the_real_dataset_passes_the_checks():
    if not ve.DATASET_PATH.exists():
        pytest.skip("public/data is generated")
    assert ve.dataset_error(json.loads(ve.DATASET_PATH.read_text(encoding="utf-8"))) is None


@pytest.mark.parametrize("start, end", [("2021-02-30", "2021-03-02"), ("2021-01-04", "2021-13-45"), ("2021-02-29", "2021-03-02"), ("20210104", "2021-03-02")])
def test_impossible_dates_are_refused(start, end):
    data = dataset(["2021-01-04", "2021-02-26", "2021-03-02"], {"A": [0.1, 0.1]})
    assert ve.run_backtest(data, portfolio(A=100), options(start, end))["reason"] == "impossible date"


def test_leap_day_is_a_date():
    data = dataset(["2020-02-28", "2020-03-02", "2020-03-03"], {"A": [0.1, 0.1]})
    assert ve.run_backtest(data, portfolio(A=100), options("2020-02-29", "2020-03-03"))["start"] == "2020-03-02"


def test_mutations_edit_a_copy():
    data = _valid_dataset()
    before = json.dumps(data)
    changed = ve.with_mutations(data, [
        {"path": ["assets", "A", "returns", 1], "value": -1.5},
        {"path": ["cpi", "values", 1], "delete": True},
        {"path": ["riskFree"], "delete": True},
    ])
    assert json.dumps(data) == before
    assert changed["assets"]["A"]["returns"][1] == -1.5
    assert changed["cpi"]["values"] == [100.0]
    assert "riskFree" not in changed


def test_case_matrix_mutations_all_point_at_something():
    if not ve.DATASET_PATH.exists():
        pytest.skip("public/data is generated")
    real = json.loads(ve.DATASET_PATH.read_text(encoding="utf-8"))
    for case in ve.build_cases():
        if case.get("mutations"):
            ve.with_mutations(real, case["mutations"])  # raises on a stale path


def test_case_matrix_covers_what_was_asked_and_matches_the_file():
    cases = ve.build_cases()
    ids = [case["id"] for case in cases]
    assert len(ids) == len(set(ids)) and len(ids) >= 45
    refused_weights = {"weights_do_not_sum", "weights_negative", "weights_all_zero", "weights_negative_and_unknown_asset", "options_beat_weights"}
    assert all(abs(sum(case["portfolio"]["weights"].values()) - 100) < 1e-9 for case in cases if case["id"] not in refused_weights)
    used_weights = [case["portfolio"]["weights"] for case in cases]
    assert all(preset in used_weights for preset in ve.PRESETS.values())
    rules = [json.dumps(case["options"]["rebalance"], sort_keys=True) for case in cases]
    assert all(json.dumps(rule, sort_keys=True) in rules for rule in ve.RULES.values())
    assert any(case["options"]["dataMode"] == "actualOnly" and set(case["portfolio"]["weights"]) == {"QLD", "SCHD", "SGOV", "GLDM"} for case in cases)
    assert json.loads(ve.CASES_PATH.read_text(encoding="utf-8"))["cases"] == cases


def _series(window=756, **overrides):
    return {"window": window, "dates": [], "cagr": [], "volatility": [], **overrides}


def _result(**overrides):
    """A complete `ok` record as both sides write it: every field of the catalog (CONTRACT 해석 확정 19), no rebalance, no estimate."""
    base = {
        "correlationMonths": 1, "correlation": {"A|B": 0.2}, "reliabilityByLevel": {"ACTUAL_ETF": 1.0},
        "status": "ok", "start": "2020-01-02", "end": "2020-01-03", "finalValue": 110.0, "twrEnd": 1.1, "cagr": 0.5,
        "volatility": 0.2, "mdd": -0.1, "mddTroughDate": "2020-01-03", "mddPeakDate": "2020-01-02", "mddRecoveryDate": None,
        "mddRecoveryDays": None,
        "sharpe": 1.0, "sortino": 1.5, "calmar": 5.0, "tradeCount": 3, "totalCost": 0.0, "totalTax": 0.0,
        "annualReturns": {"2020": 0.1}, "monthlyReturns": {"2020-01": 0.1}, "mwr": 0.5, "invested": 100.0,
        "longestLosingMonths": 0, "contributionUsd": {"SPY": 10.0}, "contributionCash": 0.0,
        "record": "extended", "periodPartial": {"annualReturns": {"2020": True}, "monthlyReturns": {"2020-01": True}},
        "rolling": {"3y": _series(756), "5y": _series(1260)},
        "rebalances": [], "taxEstimate": None, "warningCodes": [],
    }
    base.update(overrides)
    return base


@pytest.mark.parametrize(
    "overrides, fragment",
    [
        ({"finalValue": 110.001}, "c.finalValue"),
        ({"tradeCount": 4}, "c.tradeCount"),
        ({"mddPeakDate": "2020-01-03"}, "c.mddPeakDate"),
        ({"mddRecoveryDate": "2020-01-03"}, "c.mddRecoveryDate"),
        ({"mddRecoveryDays": 1}, "c.mddRecoveryDays"),
        ({"mwr": None}, "c.mwr"),
        ({"annualReturns": {"2020": 0.1, "2021": 0.2}}, "c.annualReturns.2021"),
        ({"monthlyReturns": {"2020-01": 0.11}}, "c.monthlyReturns.2020-01"),
        ({"contributionUsd": {"QQQ": 10.0}}, "c.contributionUsd"),
        ({"correlationMonths": 2}, "c.correlationMonths"),
        ({"correlation": {"A|B": 0.5}}, "c.correlation.A|B"),
        ({"reliabilityByLevel": {"ACTUAL_ETF": 0.5}}, "c.reliabilityByLevel.ACTUAL_ETF"),
        ({"status": "failure"}, "c.status"),
    ],
)
def test_compare_reports_each_difference(overrides, fragment):
    differences = ve.compare_results({"c": _result(**overrides)}, {"c": _result()})
    assert differences and any(fragment in line for line in differences)


def test_compare_tolerates_noise_only():
    assert ve.compare_results({"c": _result(finalValue=110.0 * (1 + 5e-10))}, {"c": _result()}) == []
    assert ve.compare_results({"c": _result(totalTax=1e-14)}, {"c": _result()}) == []
    assert ve.compare_results({"c": _result(finalValue=110.0 * (1 + 2e-9))}, {"c": _result()}) != []
    assert ve.compare_results({"x": {"status": "failure"}}, {"x": {"status": "failure", "reason": "r"}}) == []
    assert ve.compare_results({}, {"c": _result()}) == ["c: missing from ts output"]


@pytest.fixture
def matrix_c(tmp_path, monkeypatch):
    """A case matrix that declares the single case `c` an extended case, as the compare command reads it by default."""
    path = tmp_path / "matrix.json"
    path.write_text(json.dumps({"cases": [{"id": "c", "record": "extended"}]}))
    monkeypatch.setattr(ve, "CASES_PATH", path)
    return path


def test_compare_command_exit_codes(tmp_path, capsys, matrix_c):
    ts_path, py_path = tmp_path / "ts.json", tmp_path / "py.json"
    py_path.write_text(json.dumps({"results": {"c": _result()}}))
    ts_path.write_text(json.dumps({"results": {"c": _result()}}))
    assert ve.main(["--compare", "--ts-output", str(ts_path), "--output", str(py_path)]) == 0
    ts_path.write_text(json.dumps({"results": {"c": _result(cagr=0.6)}}))
    assert ve.main(["--compare", "--ts-output", str(ts_path), "--output", str(py_path)]) == 1
    assert "c.cagr" in capsys.readouterr().out
    assert ve.main(["--compare", "--ts-output", str(tmp_path / "absent.json"), "--output", str(py_path)]) == 1


def test_compare_labels_name_the_two_sides():
    differences = ve.compare_results({"c": _result(cagr=0.6)}, {"c": _result()}, engine_label="rust", reference_label="ts")
    assert differences == ["c.cagr: rust=0.6 ts=0.5"]
    assert ve.compare_results({}, {"c": _result()}, "rust", "ts") == ["c: missing from rust output"]
    assert ve.compare_results({"c": _result()}, {}, "rust", "ts") == ["c: missing from ts output"]
    # Defaults keep the old wording.
    assert ve.compare_results({"c": _result(cagr=0.6)}, {"c": _result()}) == ["c.cagr: ts=0.6 py=0.5"]


def test_compare_accepts_an_engine_output_on_both_sides():
    """Rust against TypeScript: both name the failure class in `reason`, the reference calculator names it in `code`."""
    rust = {"c": {"status": "failure", "reason": "empty_range", "message": "x", "gaps": []}}
    typescript = {"c": {"status": "failure", "reason": "empty_range", "message": "y", "gaps": []}}
    assert ve.compare_results(rust, typescript, "rust", "ts", reference_is_engine=True) == []
    other = {"c": {"status": "failure", "reason": "null_gap", "message": "y", "gaps": []}}
    assert ve.compare_results(rust, other, "rust", "ts", reference_is_engine=True) == ["c.reason: rust='empty_range' ts='null_gap' (null_gap)"]
    # Without the flag the second file is the calculator's, whose class is `code`.
    assert ve.compare_results(rust, typescript, "rust", "ts") != []


def test_compare_command_labels_and_alias(tmp_path, capsys, matrix_c):
    engine_path, reference_path = tmp_path / "rust.json", tmp_path / "ts.json"
    reference_path.write_text(json.dumps({"results": {"c": _result()}}))
    engine_path.write_text(json.dumps({"results": {"c": _result(cagr=0.6)}}))
    args = ["--compare", "--engine-output", str(engine_path), "--output", str(reference_path), "--engine-label", "rust", "--reference-label", "ts", "--reference-engine"]
    assert ve.main(args) == 1
    assert "c.cagr: rust=0.6 ts=0.5" in capsys.readouterr().out
    engine_path.write_text(json.dumps({"results": {"c": _result()}}))
    assert ve.main(args) == 0
    # A failure on both sides agrees through `reason` only with --reference-engine.
    failure = {"status": "failure", "reason": "empty_range", "message": "x", "gaps": []}
    engine_path.write_text(json.dumps({"results": {"c": failure}}))
    reference_path.write_text(json.dumps({"results": {"c": failure}}))
    assert ve.main(args) == 0
    assert ve.main([a for a in args if a != "--reference-engine"]) == 1


def test_compare_defaults_to_the_rust_output(tmp_path, monkeypatch, capsys, matrix_c):
    assert ve.OUTPUT_RUST_PATH.name == "engine_output_rust.json"
    rust_path, py_path = tmp_path / "engine_output_rust.json", tmp_path / "engine_output_py.json"
    py_path.write_text(json.dumps({"results": {"c": _result()}}))
    rust_path.write_text(json.dumps({"results": {"c": _result(cagr=0.6)}}))
    monkeypatch.setattr(ve, "OUTPUT_RUST_PATH", rust_path)
    # No TypeScript file exists anywhere here: the default must not look for one.
    monkeypatch.setattr(ve, "OUTPUT_TS_PATH", tmp_path / "engine_output_ts.json")
    assert ve.main(["--compare", "--output", str(py_path)]) == 1
    assert "c.cagr: rust=0.6 py=0.5" in capsys.readouterr().out
    rust_path.write_text(json.dumps({"results": {"c": _result()}}))
    assert ve.main(["--compare", "--output", str(py_path)]) == 0


# ---- failure classes: two failures with different reasons must not compare equal


def test_failures_carry_the_class_the_engine_reports():
    d = dataset(["2020-01-02", "2020-01-03", "2020-01-06"], {"A": [0.01, 0.01]}, actual_from={"A": None})
    port = {"id": "p", "name": "p", "weights": {"A": 100}}
    ok = options("2020-01-02", "2020-01-06")
    cases = {
        "inverted": (d, port, options("2020-01-06", "2020-01-02"), "invalid_options"),
        "single_session": (d, port, options("2020-01-02", "2020-01-02"), "empty_range"),
        "no_actual": (d, port, options("2020-01-02", "2020-01-06", dataMode="actualOnly"), "no_actual_data"),
        "unknown_asset": (d, {**port, "weights": {"B": 100}}, ok, "unknown_asset"),
        "weights": (d, {**port, "weights": {"A": 90}}, ok, "invalid_weights"),
        "rule": (d, {**port, "rebalance": {"kind": "interval", "months": 0}}, ok, "invalid_rule"),
    }
    for name, (data, portfolio, opts, code) in cases.items():
        result = ve.run_backtest(data, portfolio, opts)
        assert (result["status"], result["code"]) == ("failure", code), name


def test_compare_reports_a_different_failure_reason():
    ts = {"c": {"status": "failure", "reason": "empty_range", "message": "", "gaps": []}}
    same = {"c": {"status": "failure", "code": "empty_range", "reason": "window holds fewer than two sessions"}}
    other = {"c": {"status": "failure", "code": "invalid_options", "reason": "start is after end"}}
    assert ve.compare_results(ts, same) == []
    assert len(ve.compare_results(ts, other)) == 1


# ---- the ledger audit: a money bug in the loop must stop the run, not produce numbers


LEDGER_DATES = ["2020-01-02", "2020-01-31", "2020-02-03", "2020-02-28", "2020-03-02"]


def ledger_run(**overrides):
    data = dataset(LEDGER_DATES, {"A": [0.10, -0.05, 0.08, -0.02], "B": [-0.02, 0.06, 0.01, 0.03]})
    settings = {"rebalance": MONTHLY, "feeBps": 100, "slippageBps": 20, "taxRatePct": 22, "monthlyContributionUsd": 30}
    return run(data, {"A": 60, "B": 40}, **{**settings, **overrides})


def test_ledger_audit_is_quiet_on_correct_arithmetic():
    assert ledger_run()["status"] == "ok"


@pytest.mark.parametrize("bug", ["cost_lost", "tax_unreported", "money_created"])
def test_ledger_audit_stops_a_loop_that_loses_or_invents_money(monkeypatch, bug):
    real = ve.solve_rebalance

    def broken(*args):
        post, cost, tax = real(*args)
        if bug == "cost_lost":  # the holdings pay a cost the books never record
            return post, cost * 0.5, tax
        if bug == "tax_unreported":
            return post, cost, tax * 0.5
        return [value * 1.001 for value in post], cost, tax  # trades that create value

    monkeypatch.setattr(ve, "solve_rebalance", broken)
    with pytest.raises(ve.LedgerMismatch):
        ledger_run()


def test_run_cases_reports_a_ledger_mismatch_as_its_own_status(monkeypatch):
    real = ve.solve_rebalance
    monkeypatch.setattr(ve, "solve_rebalance", lambda *a: (lambda r: (r[0], r[1] * 0.5, r[2]))(real(*a)))
    data = dataset(LEDGER_DATES, {"A": [0.10, -0.05, 0.08, -0.02], "B": [-0.02, 0.06, 0.01, 0.03]})
    case = {"id": "c", "portfolio": portfolio(A=60, B=40), "options": options(LEDGER_DATES[0], LEDGER_DATES[-1], rebalance=MONTHLY, feeBps=100, taxRatePct=22), "record": "extended"}
    assert ve.run_cases(data, [case])["c"]["status"] == "ledger_mismatch"


# ---- the audit's sensitivity, its exit code, and the failure classes against the engine's own list


def _module_with(old, new):
    """The calculator with one line of its loop changed, to see which check notices."""
    import types
    source = ve.__file__ and open(ve.__file__, encoding="utf-8").read()
    assert source.count(old) == 1, old
    module = types.ModuleType("verify_engine_mutant")
    module.__file__ = ve.__file__
    exec(compile(source.replace(old, new), ve.__file__, "exec"), module.__dict__)
    return module


def _ledger_run_in(module, **overrides):
    data = dataset(LEDGER_DATES, {"A": [0.10, -0.05, 0.08, -0.02], "B": [-0.02, 0.06, 0.01, 0.03]},
                   cpi={"months": ["2020-01", "2020-02", "2020-03"], "values": [100.0, 110.0, 121.0]})
    settings = {"rebalance": MONTHLY, "feeBps": 100, "slippageBps": 20, "taxRatePct": 22, "monthlyContributionUsd": 30}
    return module.run_backtest(data, portfolio(A=60, B=40), options(LEDGER_DATES[0], LEDGER_DATES[-1], **{**settings, **overrides}))


def test_return_check_fires_when_the_loop_charges_cost_on_the_wrong_base():
    # The loop divides the day's cost by the previous value instead of the money it came out of (contract 9). Value
    # conservation still holds, so only the return from the equity path can see it.
    mutant = _module_with("drag = (1 + market) * day_cost / (value_before_flow + contribution) if day_cost != 0 else 0.0",
                          "drag = (1 + market) * day_cost / value_before if day_cost != 0 else 0.0")
    with pytest.raises(mutant.LedgerMismatch, match="daily return"):
        _ledger_run_in(mutant)


def test_final_identity_fires_when_the_totals_drift_in_real_terms():
    # The invested total forgets to deflate a contribution; every day's books still balance.
    mutant = _module_with("invested += contribution * d_now", "invested += contribution")
    with pytest.raises(mutant.LedgerMismatch, match="final value"):
        _ledger_run_in(mutant, real=True)
    assert _ledger_run_in(ve, real=True)["status"] == "ok"


def test_the_checks_reject_nan_instead_of_passing_it():
    mutant = _module_with("holdings[k] += buys[k]", "holdings[k] += buys[k] * float('nan')")
    with pytest.raises(mutant.LedgerMismatch):
        _ledger_run_in(mutant)


def test_command_line_run_fails_on_a_ledger_mismatch(monkeypatch, tmp_path, capsys):
    real = ve.solve_rebalance
    monkeypatch.setattr(ve, "solve_rebalance", lambda *a: (lambda r: (r[0], r[1] * 0.5, r[2]))(real(*a)))
    data = dataset(LEDGER_DATES, {"A": [0.10, -0.05, 0.08, -0.02], "B": [-0.02, 0.06, 0.01, 0.03]})
    case = {"id": "c", "portfolio": portfolio(A=60, B=40), "options": options(LEDGER_DATES[0], LEDGER_DATES[-1], rebalance=MONTHLY, feeBps=100, taxRatePct=22), "record": "extended"}
    (tmp_path / "data.json").write_text(json.dumps(data))
    (tmp_path / "cases.json").write_text(json.dumps({"cases": [case]}))
    code = ve.main(["--dataset", str(tmp_path / "data.json"), "--cases", str(tmp_path / "cases.json"), "--output", str(tmp_path / "out.json")])
    assert code == 1
    assert "LEDGER MISMATCH" in capsys.readouterr().out


def test_failure_classes_are_the_engines_own_list():
    import re
    types_ts = (ve.ROOT / "src" / "engine" / "types.ts").read_text(encoding="utf-8")
    block = re.search(r"export type FailureReason =((?:\s*\|\s*'[a-z_]+')+)", types_ts)
    assert block, "FailureReason not found in types.ts"
    assert set(re.findall(r"'([a-z_]+)'", block.group(1))) == set(ve.FAILURE_CODES)


@pytest.mark.parametrize(
    "weights, overrides, code",
    [
        ({"A": 90}, {}, "invalid_weights"),
        ({"A": 110, "B": -10}, {}, "invalid_weights"),
        ({"A": 0}, {}, "invalid_weights"),
        ({"X": 100}, {}, "unknown_asset"),
        ({"X": 110, "A": -10}, {}, "invalid_weights"),  # a bad weight is found before an unknown asset
        ({"A": 90}, {"initialUsd": -1}, "invalid_options"),  # options come before weights
        ({"A": 100}, {"feeBps": -50}, "invalid_options"),
        ({"A": 100}, {"feeBps": 5000, "taxRatePct": 50}, "invalid_options"),
        ({"A": 100}, {"dataMode": "bogus"}, "invalid_options"),
        ({"A": 100}, {"fxMode": "bogus"}, "invalid_options"),
        ({"A": 100}, {"rebalance": {"kind": "calendar", "period": "weekly"}}, "invalid_rule"),
        ({"A": 100}, {"rebalance": {"kind": "interval", "months": 1.5}}, "invalid_rule"),
        ({"A": 100}, {"rebalance": {"kind": "band", "bandPct": 3, "policy": "half"}}, "invalid_rule"),
        ({"A": 100}, {"rebalance": {"kind": "weekly"}}, "invalid_rule"),
    ],
)
def test_request_faults_are_classed_and_ordered_like_the_engine(weights, overrides, code):
    data = dataset(["2020-01-02", "2020-01-03", "2020-01-06"], {"A": [0.01, 0.01], "B": [0.0, 0.0]})
    result = run(data, weights, **overrides)
    assert (result["status"], result["code"]) == ("failure", code)


# ======================================================================================================================
# M3: per-asset bounds, shortfall contributions, Korean tax (CONTRACT section 4, 해석 확정 12-17).
# The expected numbers are worked by hand in `fractions.Fraction`, from the contract's examples, not from the calculator.
# ======================================================================================================================

from fractions import Fraction as Fr  # noqa: E402


def run_portfolio(data, portfolio_fields, **overrides):
    """Like `run`, for a portfolio with more than weights (bounds, a rule of its own)."""
    dates = data["dates"]
    start = overrides.pop("start", dates[0])
    end = overrides.pop("end", dates[-1])
    return ve.run_backtest(data, {"id": "p", "name": "p", **portfolio_fields}, options(start, end, **overrides))


def approx(value, **kwargs):
    """pytest.approx of an exact Fraction, to the calculator's double precision."""
    return pytest.approx(float(value), rel=kwargs.get("rel", 1e-12), abs=kwargs.get("abs", 1e-12))


# -------------------------------------------------------------------------------------------- option and bounds checks

OK_DATES = ["2020-01-02", "2020-01-03", "2020-01-06"]


def ok_data():
    return dataset(OK_DATES, {"A": [0.01, 0.01], "B": [0.0, 0.0]})


@pytest.mark.parametrize(
    "overrides",
    [
        {"contributionPolicy": "bogus"}, {"contributionPolicy": None}, {"contributionPolicy": 1}, {"taxMode": "KOREA"},
        {"taxMode": None}, {"taxMode": ["korea"]},
        {"taxDeductionKrw": -1}, {"taxDeductionKrw": None}, {"taxDeductionKrw": float("nan")}, {"taxDeductionKrw": float("inf")},
        {"taxDeductionKrw": "2500000"}, {"taxDeductionKrw": True},
        {"dividendWithholdingPct": 100}, {"dividendWithholdingPct": -0.1}, {"dividendWithholdingPct": None},
        {"dividendWithholdingPct": float("nan")}, {"dividendWithholdingPct": "15"},
    ],
)
def test_m3_option_faults_are_invalid_options_whatever_the_tax_mode(overrides):
    # Shape is checked even when `taxMode` is 'simple', so the two implementations cannot disagree on which request is refused.
    result = run(ok_data(), {"A": 100}, **overrides)
    assert (result["status"], result["code"]) == ("failure", "invalid_options")


def test_m3_options_default_when_absent_and_accept_their_edges():
    base = run(ok_data(), {"A": 100})
    explicit = run(ok_data(), {"A": 100}, contributionPolicy="target", taxMode="simple", taxDeductionKrw=0, dividendWithholdingPct=0)
    assert explicit["finalValue"] == base["finalValue"] and explicit["tradeCount"] == base["tradeCount"]
    assert run(ok_data(), {"A": 100}, dividendWithholdingPct=99.99)["status"] == "ok"
    assert run(ok_data(), {"A": 100}, taxMode="korea", taxDeductionKrw=0)["status"] == "ok"


def test_options_faults_come_before_bounds_and_weights():
    result = run_portfolio(ok_data(), {"weights": {"A": 90}, "bounds": 5}, taxMode="bogus")
    assert result["code"] == "invalid_options"


@pytest.mark.parametrize(
    "bounds",
    [
        {"A": {"maxPct": 55}},            # max below the 60% target: the asset would breach every day
        {"A": {"minPct": 65}},            # min above the target
        {"A": {"minPct": -1}}, {"A": {"maxPct": 100.5}},
        {"B": {"maxPct": 40}, "Z": {}},   # an id that is not a held asset
        {"A": {"minPct": None}}, {"A": {"maxPct": None}}, {"A": {"minPct": "5"}}, {"A": {"maxPct": True}},
        {"A": {"minPct": float("nan")}}, {"A": {"maxPct": float("inf")}},
        {"A": None}, {"A": 5}, {"A": [1, 2]},
        None, [], "A", 5,
    ],
)
def test_invalid_bounds_whatever_the_rule(bounds):
    for rule in ({"kind": "none"}, {"kind": "band", "bandPct": 5, "policy": "full"}):
        result = run_portfolio(ok_data(), {"weights": {"A": 60, "B": 40}, "bounds": bounds}, rebalance=rule)
        assert (result["status"], result["code"]) == ("failure", "invalid_bounds"), (bounds, rule)


def test_a_zero_weight_asset_cannot_carry_bounds_and_empty_bounds_pass():
    data = ok_data()
    weights = {"A": 100, "B": 0}
    assert run_portfolio(data, {"weights": weights, "bounds": {"B": {"minPct": 0}}})["code"] == "invalid_bounds"
    assert run_portfolio(data, {"weights": weights, "bounds": {}})["status"] == "ok"
    # An entry with neither side is a valid entry that bounds nothing, and raises no 'bounds unused' warning.
    result = run_portfolio(data, {"weights": {"A": 60, "B": 40}, "bounds": {"A": {}}})
    assert result["status"] == "ok" and "bounds_unused" not in result["warningCodes"]


def test_bounds_may_equal_the_target_and_tolerate_float_noise():
    weights = {"A": 60, "B": 40}
    good = {"A": {"minPct": 60, "maxPct": 60}, "B": {"minPct": 40 + 5e-10, "maxPct": 40 - 5e-10}}
    assert run_portfolio(ok_data(), {"weights": weights, "bounds": good})["status"] == "ok"
    bad = {"A": {"maxPct": 60 - 2e-9}}
    assert run_portfolio(ok_data(), {"weights": weights, "bounds": bad})["code"] == "invalid_bounds"


def test_failure_order_around_bounds():
    # weights -> unknown asset -> rule -> bounds -> window -> nulls (CONTRACT 'failure order').
    data = ok_data()
    bad_bounds = {"A": {"maxPct": 1}}
    assert run_portfolio(data, {"weights": {"A": 90}, "bounds": bad_bounds})["code"] == "invalid_weights"
    assert run_portfolio(data, {"weights": {"Z": 100}, "bounds": bad_bounds})["code"] == "unknown_asset"
    assert run_portfolio(data, {"weights": {"A": 100}, "bounds": bad_bounds, "rebalance": {"kind": "weekly"}})["code"] == "invalid_rule"
    assert run_portfolio(data, {"weights": {"A": 100}, "bounds": bad_bounds}, start="2021-01-04", end="2021-01-05")["code"] == "invalid_bounds"
    # Bounds are valid, so the empty window is reported.
    assert run_portfolio(data, {"weights": {"A": 100}, "bounds": {"A": {"maxPct": 100}}}, start="2021-01-04", end="2021-01-05")["code"] == "empty_range"


def test_korea_needs_the_exchange_rate_even_when_the_fx_mode_is_none():
    data = dataset(OK_DATES, {"A": [0.01, 0.01]}, fx=[1000.0, None, 1000.0])
    assert run(data, {"A": 100})["status"] == "ok"
    result = run(data, {"A": 100}, taxMode="korea")
    assert (result["status"], result["code"]) == ("failure", "null_gap")
    # A null asset return is still found first, but both are null_gap; a null outside the window does not matter.
    outside = dataset(OK_DATES, {"A": [0.01, 0.01]}, fx=[None, 1000.0, 1000.0])
    assert run(outside, {"A": 100}, taxMode="korea", start=OK_DATES[1])["status"] == "ok"


# ---------------------------------------------------------------------------------------------------------------- bounds

BOUNDS_DATES = ["2020-03-02", "2020-03-03", "2020-03-04", "2020-03-05", "2020-03-06"]
BAND10_FULL = {"kind": "band", "bandPct": 10, "policy": "full"}


def test_asymmetric_max_triggers_where_the_band_does_not():
    # Target 60/40, band 10 (breach above 70%), A.maxPct 65. A +10% a day, B flat.
    # A: 66.00 -> 72.60 -> 79.86 -> 87.846 against B 40: weights .62264, .64476, .66628 (> .65 on day 3), .68712 on day 4.
    data = dataset(BOUNDS_DATES, {"A": [0.1] * 4, "B": [0.0] * 4})
    plain = run_portfolio(data, {"weights": {"A": 60, "B": 40}}, rebalance=BAND10_FULL)
    assert plain["tradeCount"] == 0 and plain["rebalances"] == [] and plain["warningCodes"] == []
    bounded = run_portfolio(data, {"weights": {"A": 60, "B": 40}, "bounds": {"A": {"maxPct": 65}}}, rebalance=BAND10_FULL)
    assert bounded["tradeCount"] == 1
    event = bounded["rebalances"][0]
    assert (event["date"], event["decisionDate"], event["trigger"]) == ("2020-03-06", "2020-03-05", "band")
    total = Fr(60) * Fr(11, 10) ** 4 + 40            # 127.846
    held_a = Fr(60) * Fr(11, 10) ** 4                # 87.846
    assert bounded["finalValue"] == approx(total)
    assert event["trades"] == [approx(Fr(3, 5) * total - held_a), approx(Fr(2, 5) * total - 40)]  # -11.1384, +11.1384
    assert float(Fr(3, 5) * total) == pytest.approx(76.7076) and float(Fr(2, 5) * total) == pytest.approx(51.1384)
    assert event["cost"] == 0 and event["tax"] == 0


def test_the_decision_day_weight_is_strict_and_the_band_still_decides_the_other_side():
    # B falls 10% a day: 36, 32.4, 29.16 against A 60: weights .375, .3506, .3271. Only the lower side of B has a bound (35%).
    data = dataset(BOUNDS_DATES, {"A": [0.0] * 4, "B": [-0.1] * 4})
    weights = {"A": 60, "B": 40}
    low_only = run_portfolio(data, {"weights": weights, "bounds": {"B": {"minPct": 35}}}, rebalance=BAND10_FULL)
    assert [(e["date"], e["decisionDate"]) for e in low_only["rebalances"]] == [("2020-03-06", "2020-03-05")]
    assert run_portfolio(data, {"weights": weights}, rebalance=BAND10_FULL)["tradeCount"] == 0
    # A's upper bound at 100% can never be crossed, and A has no lower bound, so the band decides A's lower side (never reached).
    assert run_portfolio(data, {"weights": weights, "bounds": {"A": {"maxPct": 100}}}, rebalance=BAND10_FULL)["tradeCount"] == 0


def test_touching_a_bound_is_not_a_breach():
    # 50/50 of 128: A +50% and B -50% give 96/32, so A's weight is exactly 0.75 (all binary fractions, no rounding).
    data = dataset(["2020-03-02", "2020-03-03", "2020-03-04"], {"A": [0.5, 0.0], "B": [-0.5, 0.0]})
    wide = {"kind": "band", "bandPct": 40, "policy": "full"}  # the band alone (90%) never fires
    kwargs = dict(initialUsd=128, rebalance=wide)
    on_the_bound = run_portfolio(data, {"weights": {"A": 50, "B": 50}, "bounds": {"A": {"maxPct": 75}}}, **kwargs)
    past_the_bound = run_portfolio(data, {"weights": {"A": 50, "B": 50}, "bounds": {"A": {"maxPct": 74.9}}}, **kwargs)
    assert on_the_bound["tradeCount"] == 0 and past_the_bound["tradeCount"] == 1
    below = run_portfolio(data, {"weights": {"A": 50, "B": 50}, "bounds": {"B": {"minPct": 25}}}, **kwargs)
    assert below["tradeCount"] == 0  # B is exactly 25%
    assert run_portfolio(data, {"weights": {"A": 50, "B": 50}, "bounds": {"B": {"minPct": 25.1}}}, **kwargs)["tradeCount"] == 1


def test_bounds_have_no_effect_and_a_warning_for_rules_that_do_not_judge():
    data = dataset(BOUNDS_DATES, {"A": [0.1] * 4, "B": [0.0] * 4})
    bounds = {"A": {"maxPct": 65}}
    for rule in ({"kind": "none"}, MONTHLY, {"kind": "interval", "months": 1}):
        plain = run_portfolio(data, {"weights": {"A": 60, "B": 40}}, rebalance=rule)
        bounded = run_portfolio(data, {"weights": {"A": 60, "B": 40}, "bounds": bounds}, rebalance=rule)
        assert bounded["warningCodes"] == ["bounds_unused"] and plain["warningCodes"] == []
        assert {k: v for k, v in bounded.items() if k != "warningCodes"} == {k: v for k, v in plain.items() if k != "warningCodes"}
    composite = run_portfolio(data, {"weights": {"A": 60, "B": 40}, "bounds": bounds}, rebalance={"kind": "composite", "bandPct": 10, "policy": "full"})
    assert "bounds_unused" not in composite["warningCodes"] and composite["tradeCount"] == 0  # month-end check only, none in these 5 days


def test_composite_month_end_check_uses_the_bounds_and_restore_ignores_them():
    dates = ["2020-02-26", "2020-02-27", "2020-02-28", "2020-03-02", "2020-06-30", "2020-07-01", "2020-07-02"]
    data = dataset(dates, {"A": [0.2, 0.2, 0.0, 0.1, 0.0, 0.0], "B": [0.0] * 6})
    rule = {"kind": "composite", "bandPct": 20, "policy": "full"}
    weights = {"A": 60, "B": 40}
    # 2020-02-28 is the last session of February: A is 86.4 of 126.4, a weight of .6835, over its 65% bound but far inside the
    # 20-point band. The bound decides, so the next session restores everything ('composite_band', judged on the 28th).
    bounded = run_portfolio(data, {"weights": weights, "bounds": {"A": {"maxPct": 65}}}, rebalance=rule)
    plain = run_portfolio(data, {"weights": weights}, rebalance=rule)
    summary = lambda result: [(e["date"], e["trigger"], e["decisionDate"]) for e in result["rebalances"]]  # noqa: E731
    # Both runs restore on the first session of July whatever the bounds say: no decision date, a 'composite_restore'.
    assert summary(plain) == [("2020-07-01", "composite_restore", None)]
    assert summary(bounded) == [("2020-03-02", "composite_band", "2020-02-28"), ("2020-07-01", "composite_restore", None)]


def test_partial_restores_only_the_breached_asset_to_target_and_the_rest_pro_rata():
    # Target [40, 30, 30], holdings [50, 35, 15], A.maxPct 45, B.maxPct 40, C.minPct 10 (the contract's partial limit):
    # only A breaches. The remaining 60 splits 35:15, so B ends at 42, which is itself over its bound (12.4 point 4).
    dates = ["2020-03-02", "2020-03-03", "2020-03-04"]
    data = dataset(dates, {"A": [0.25, 0.0], "B": [0.1666666666666667, 0.0], "C": [-0.5, 0.0]})
    # 100 -> A 40*1.25 = 50, B 30*7/6 = 35, C 30*0.5 = 15, total 100.
    rule = {"kind": "band", "bandPct": 50, "policy": "partial"}
    bounds = {"A": {"maxPct": 45}, "B": {"maxPct": 40}, "C": {"minPct": 10}}
    result = run_portfolio(data, {"weights": {"A": 40, "B": 30, "C": 30}, "bounds": bounds}, rebalance=rule)
    event = result["rebalances"][0]
    assert event["trades"][0] == approx(Fr(-10), rel=1e-9) and event["trades"][1] == pytest.approx(7, rel=1e-9) and event["trades"][2] == pytest.approx(3, rel=1e-9)


def test_band_formula_is_unchanged_when_no_bound_is_given():
    # The same asset set with explicit-but-absent bounds must equal the old behaviour to the last bit.
    data = dataset(BOUNDS_DATES, {"A": [0.1, -0.2, 0.15, 0.1], "B": [0.0, 0.05, -0.1, 0.0]})
    rule = {"kind": "band", "bandPct": 1, "policy": "partial"}
    plain = run_portfolio(data, {"weights": {"A": 60, "B": 40}}, rebalance=rule)
    empty = run_portfolio(data, {"weights": {"A": 60, "B": 40}, "bounds": {"A": {}, "B": {}}}, rebalance=rule)
    assert plain == empty and plain["tradeCount"] >= 1


def test_a_contribution_on_the_execution_day_can_clear_the_breach_with_no_event():
    # Contract 12.6: target 50/50, band 5, holdings 130/100 judged on day 1; day 2 is a month's first session with a shortfall
    # contribution of 100 that buys 35 and 65 -> 165/165, so the 'trade' moves nothing and is no event.
    dates = ["2020-02-27", "2020-02-28", "2020-03-02"]
    data = dataset(dates, {"A": [0.3, 0.0], "B": [0.0, 0.0]})
    rule = {"kind": "band", "bandPct": 5, "policy": "full"}
    kwargs = dict(initialUsd=200, monthlyContributionUsd=100, rebalance=rule)
    cleared = run(data, {"A": 50, "B": 50}, contributionPolicy="shortfall", **kwargs)
    assert cleared["tradeCount"] == 0 and cleared["rebalances"] == []
    # With the default policy the contribution buys 50/50 (180/150), the pending check executes and moves 15 each way.
    default = run(data, {"A": 50, "B": 50}, **kwargs)
    assert default["tradeCount"] == 1 and default["rebalances"][0]["trades"] == [pytest.approx(-15), pytest.approx(15)]


# ------------------------------------------------------------------------------------------------------- shortfall level

DEPOSIT_DATES = ["2020-01-31", "2020-02-03", "2020-02-04"]


def holdings_after_contribution(day1_returns, contribution, weights=(50, 30, 20), assets=("A", "B", "C"), initial=100, distributions=None, **overrides):
    """Asset holdings right after the first-session contribution of February.

    The calculator reports no holdings, so read them off the money: on a third session one asset doubles, which adds exactly
    its holding to the final value. Returns (holdings by asset, total of the zero-return run); the total includes any cash.
    """
    def final(doubling):
        returns = {a: [day1_returns[a], 1.0 if a == doubling else 0.0] for a in assets}
        data = dataset(DEPOSIT_DATES, returns, distributions=distributions)
        result = run(data, dict(zip(assets, weights)), initialUsd=initial, monthlyContributionUsd=contribution, **overrides)
        assert result["status"] == "ok", result
        return result["finalValue"]

    total = final(None)
    return {a: final(a) - total for a in assets}, total


EXAMPLE_RETURNS = {"A": 0.2, "B": 0.0, "C": -0.5}  # 50/30/20 of 100 -> [60, 30, 10]


@pytest.mark.parametrize(
    "net, expected",
    [
        # Targets [.5, .3, .2], holdings [60, 30, 10] (contract 13, hand-worked).
        (6, (60, 30, 16)),                             # mu = 80: only C is below 80/0.2 ... buys 0.2·80 − 10 = 6
        (14, (60, Fr(162, 5), Fr(108, 5))),            # mu = 108: B 2.4, C 11.6 -> [60, 32.4, 21.6]
        (30, (65, 39, 26)),                            # mu = 130 = H + N: A 5, B 9, C 16 -> exactly the target weights
    ],
)
def test_shortfall_water_fills_from_the_asset_furthest_below_target(net, expected):
    holdings, total = holdings_after_contribution(EXAMPLE_RETURNS, net, contributionPolicy="shortfall")
    assert total == pytest.approx(100 + net)
    assert [holdings[a] for a in "ABC"] == [approx(v, rel=1e-9) for v in expected]


def test_the_target_policy_does_not_fix_the_drift_and_proportional_filling_would_differ():
    holdings, _ = holdings_after_contribution(EXAMPLE_RETURNS, 14)
    assert [holdings[a] for a in "ABC"] == [approx(v, rel=1e-9) for v in (Fr(67), Fr(171, 5), Fr(64, 5))]  # [67, 34.2, 12.8]
    # Proportional-to-deficit would give B 3.46 / C 10.54; the level fill gives 2.4 / 11.6.
    shortfall, _ = holdings_after_contribution(EXAMPLE_RETURNS, 14, contributionPolicy="shortfall")
    assert shortfall["B"] - 30 == pytest.approx(2.4) and shortfall["C"] - 10 == pytest.approx(11.6)


def test_shortfall_costs_come_out_of_the_contribution_and_fill_with_what_is_left():
    # c = 1%: initial 101 buys 100, and a contribution of 14.14 buys N = 14 with cost 0.14 (not 14.14 of purchases).
    holdings, total = holdings_after_contribution(EXAMPLE_RETURNS, 14.14, contributionPolicy="shortfall", initial=101, feeBps=100)
    assert [holdings[a] for a in "ABC"] == [approx(v, rel=1e-9) for v in (60, Fr(162, 5), Fr(108, 5))]
    assert total == pytest.approx(60 + 30 + 10 + 14)
    data = dataset(DEPOSIT_DATES, {a: [EXAMPLE_RETURNS[a], 0.0] for a in "ABC"})
    result = run(data, {"A": 50, "B": 30, "C": 20}, initialUsd=101, monthlyContributionUsd=14.14, contributionPolicy="shortfall", feeBps=100)
    assert result["totalCost"] == pytest.approx(1 + 0.14)


def test_shortfall_leaves_distribution_cash_out_of_h_and_does_not_spend_it():
    # Payout off. B pays y = 1/9 on day 1: 3 of cash and B at 27, so holdings are [50, 27, 20] (H = 97, cash 3). N = 10:
    # h/t = [100, 90, 100], mu = 107, buys [3.5, 5.1, 1.4] -> [53.5, 32.1, 21.4]. Cash in the base (H = 100) would give other numbers.
    holdings, total = holdings_after_contribution(
        {"A": 0.0, "B": 0.0, "C": 0.0}, 10, contributionPolicy="shortfall", reinvestDistributions=False, distributions={"B": {1: 1 / 9}},
    )
    assert [holdings[a] for a in "ABC"] == [pytest.approx(v, rel=1e-9) for v in (53.5, 32.1, 21.4)]
    assert total == pytest.approx(97 + 3 + 10)  # cash of 3 is still in the total, untouched by the contribution


def test_shortfall_fills_an_asset_that_fell_to_zero_first_and_overshoots_to_target_weights():
    wiped = {"A": 0.0, "B": 0.0, "C": -1.0}  # [50, 30, 0]
    holdings, _ = holdings_after_contribution(wiped, 10, contributionPolicy="shortfall")
    assert [holdings[a] for a in "ABC"] == [pytest.approx(v, rel=1e-9, abs=1e-9) for v in (50, 30, 10)]  # mu = 50: only C
    holdings, _ = holdings_after_contribution(wiped, 1000, contributionPolicy="shortfall")
    # N so large that mu = H + N = 1080: A 540 - 50, B 324 - 30, C 216, i.e. the target weights of the whole.
    assert [holdings[a] for a in "ABC"] == [pytest.approx(v, rel=1e-9) for v in (540, 324, 216)]


def test_shortfall_equals_target_for_zero_contribution_one_asset_and_an_unfunded_start():
    data = dataset(["2020-01-30", "2020-01-31", "2020-02-03", "2020-02-04"], {"A": [0.01, 0.02, -0.01], "B": [0.0, 0.01, 0.0]})
    for kwargs in (dict(monthlyContributionUsd=0), dict(monthlyContributionUsd=50, initialUsd=0)):
        a = run(data, {"A": 70, "B": 30}, **kwargs)
        b = run(data, {"A": 70, "B": 30}, contributionPolicy="shortfall", **kwargs)
        assert a["finalValue"] == pytest.approx(b["finalValue"], rel=1e-14) and a["twrEnd"] == pytest.approx(b["twrEnd"], rel=1e-14)
    one = run(data, {"A": 100}, monthlyContributionUsd=50)
    one_shortfall = run(data, {"A": 100}, monthlyContributionUsd=50, contributionPolicy="shortfall")
    assert one["finalValue"] == pytest.approx(one_shortfall["finalValue"], rel=1e-14)


def test_shortfall_purchases_sum_to_the_net_amount_by_bisection():
    three = [0.5, 0.3, 0.2]
    for holdings, weights, net in (
        ([60, 30, 10], three, 14), ([0.0, 0.0, 0.0], three, 5), ([1e9, 1.0, 0.0], three, 3), ([10, 10, 10], three, 1e-9), ([5, 5], [0.5, 0.5], 1e12),
    ):
        buys = ve.shortfall_purchases([float(h) for h in holdings], weights, float(net))
        assert all(b >= 0 for b in buys)
        assert sum(buys) == pytest.approx(net, rel=1e-12)
    assert ve.shortfall_purchases([1.0, 2.0], [0.5, 0.5], 0.0) == [0.0, 0.0]

import datetime as dt  # noqa: E402


# ----------------------------------------------------------------------------------------------------------- Korean tax


def exact_sale(total, sold, kappa, rate, deduction, realized_before):
    """Exact (Fraction) post-trade value, KRW gain and KRW tax of a no-cost rebalance that sells assets.

    `sold` is [(held, cost basis in won, share of the post-trade value that asset keeps)]. Selling S of h realises
    S·(κ − B/h); the tax is f(X + gain) − f(X) with f(x) = rate·max(0, x − D), paid out of the proceeds, so
    V' = total − tax/κ. Only the branch where the year ends above the deduction is solved (asserted), which is linear in V'.
    """
    q = [kappa - Fr(basis) / held for held, basis, _ in sold]
    fixed = sum(held * qi for (held, _, _), qi in zip(sold, q))      # the gain if V' were 0
    slope = sum(keep * qi for (_, _, keep), qi in zip(sold, q))      # the gain falls by this per unit of V'
    paid = rate * max(Fr(0), realized_before - deduction)
    value = (total - (rate * (realized_before + fixed - deduction) - paid) / kappa) / (1 - rate * slope / kappa)
    gain = fixed - slope * value
    assert realized_before + gain - deduction > 0, "the year ends under the deduction: not the linear branch"
    return value, gain, rate * (realized_before + gain - deduction) - paid


KOREA = dict(taxMode="korea", taxRatePct=22)
RATE = Fr(22, 100)


def korea_run(data, weights, **overrides):
    return run(data, weights, **{**KOREA, **overrides})


def test_korea_single_sale_with_the_annual_deduction():
    # 24,000 in 50/50: A +100% -> 24,000 (cost 12,000,000 won), B -50% -> 6,000. Total 30,000; A is sold down to V'/2 on 01-31.
    data = dataset(["2020-01-30", "2020-01-31", "2020-02-03"], {"A": [1.0, 0.0], "B": [-0.5, 0.0]})
    result = korea_run(data, {"A": 50, "B": 50}, initialUsd=24000, rebalance=MONTHLY, taxDeductionKrw=2_500_000)
    value, gain, tax_krw = exact_sale(Fr(30000), [(Fr(24000), Fr(12_000_000), Fr(1, 2))], Fr(1000), RATE, Fr(2_500_000), Fr(0))
    assert value == Fr(27910) / Fr(945, 1000)  # 29,534.3915
    assert float(value) == pytest.approx(29534.3915, abs=5e-5)
    assert float(tax_krw) / 1000 == pytest.approx(465.6085, abs=5e-5)
    event = result["rebalances"][0]
    assert (event["date"], event["trigger"], event["decisionDate"]) == ("2020-01-31", "calendar", None)
    assert event["realizedGainKrw"] == approx(gain) and event["taxKrw"] == approx(tax_krw)
    assert event["tax"] == approx(tax_krw / 1000)
    assert result["finalValue"] == approx(value, rel=1e-12) and result["totalTax"] == approx(tax_krw / 1000)
    assert result["warningCodes"] == ["tax_is_estimate"]
    row = result["taxEstimate"]["byYear"]
    assert [r["year"] for r in row] == [2020]
    assert row[0]["realizedGainKrw"] == approx(gain) and row[0]["taxableKrw"] == approx(gain - 2_500_000)
    assert row[0]["taxKrw"] == approx(tax_krw) and result["taxEstimate"]["total"]["taxKrw"] == approx(tax_krw)
    # One lot per asset, so the first-in-first-out column is the same number; nothing is left unrealised on the sold asset's cost.
    assert row[0]["fifoRealizedGainKrw"] == approx(gain) and row[0]["fifoTaxKrw"] == approx(tax_krw)
    # The simple model at 22% without the deduction (the contract's comparison): V' = 28,952.38 and tax 1,047.62.
    simple = run(data, {"A": 50, "B": 50}, initialUsd=24000, rebalance=MONTHLY, taxRatePct=22)
    assert simple["finalValue"] == pytest.approx(27360 / 0.945, rel=1e-9) and simple["totalTax"] == pytest.approx(30000 - 27360 / 0.945, rel=1e-9)
    assert "taxEstimate" in simple and simple["taxEstimate"] is None and "tax_is_estimate" not in simple["warningCodes"]


def test_korea_refund_raises_the_post_trade_value_above_the_pre_trade_value():
    # 100,000 in 50/50, no deduction. Jan 31: A +100% -> 100,000 / 50,000; A sold at a gain. Feb 28: A -60% and B -90% from the
    # rebalanced halves; A is sold at a loss (cost per unit 1250 won, rate 1000), which refunds part of January's tax.
    dates = ["2020-01-30", "2020-01-31", "2020-02-03", "2020-02-28", "2020-03-02"]
    data = dataset(dates, {"A": [1.0, 0.0, -0.6, 0.0], "B": [0.0, 0.0, -0.9, 0.0]})
    result = korea_run(data, {"A": 50, "B": 50}, initialUsd=100000, rebalance=MONTHLY, taxDeductionKrw=0, end="2020-03-02")
    kappa = Fr(1000)
    v1, g1, t1 = exact_sale(Fr(150000), [(Fr(100000), Fr(50_000_000), Fr(1, 2))], kappa, RATE, Fr(0), Fr(0))
    assert float(v1) == pytest.approx(147089.9471, abs=5e-5) and float(t1) / 1000 == pytest.approx(2910.0529, abs=5e-5)
    assert float(g1) == pytest.approx(13_227_513.23, abs=5e-3)
    held_a = v1 / 2 * Fr(4, 10)
    basis_a = Fr(50_000_000) * (v1 / 2) / 100000
    total2 = v1 / 2 * Fr(4, 10) + v1 / 2 * Fr(1, 10)
    assert float(total2) == pytest.approx(36772.4868, abs=5e-5)
    v2, g2, t2 = exact_sale(total2, [(held_a, basis_a, Fr(1, 2))], kappa, RATE, Fr(0), g1)
    assert float(g2) == pytest.approx(-2_684_123.12, abs=5e-3) and float(t2) / 1000 == pytest.approx(-590.5071, abs=5e-5)
    assert float(v2) == pytest.approx(37362.9939, abs=5e-5) and v2 > total2  # the refund beats the zero cost
    assert float(RATE * (g1 + g2)) == pytest.approx(2_319_545.82, abs=5e-3)
    first, second = result["rebalances"]
    assert (first["date"], second["date"]) == ("2020-01-31", "2020-02-28")
    assert second["taxKrw"] == approx(t2) and second["tax"] == approx(t2 / 1000) and second["tax"] < 0
    assert second["realizedGainKrw"] == approx(g2)
    assert result["finalValue"] == approx(v2) and result["finalValue"] > float(total2)
    [row] = result["taxEstimate"]["byYear"]
    assert row["taxKrw"] == approx(RATE * (g1 + g2)) and row["realizedGainKrw"] == approx(g1 + g2)
    assert first["taxKrw"] + second["taxKrw"] == pytest.approx(row["taxKrw"], rel=1e-12)  # the year's tax is the sum of its events
    assert result["totalTax"] == approx((t1 + t2) / 1000)


def test_korea_year_boundary_gives_each_year_its_own_deduction_and_does_not_carry_the_state():
    dates = ["2019-12-27", "2019-12-30", "2019-12-31", "2020-01-02", "2020-01-03"]
    data = dataset(dates, {"A": [0.5, 0.0, 0.4, 0.0], "B": [0.0] * 4})
    deduction = Fr(500_000)
    band = {"kind": "band", "bandPct": 5, "policy": "full"}
    result = korea_run(data, {"A": 50, "B": 50}, initialUsd=20000, rebalance=band, taxDeductionKrw=500_000)
    # 12-30: A 15,000 vs B 10,000 -> judged; 12-31: A is sold down to half. 01-02: A +40% -> judged; 01-03: sold again, new year.
    v1, g1, t1 = exact_sale(Fr(25000), [(Fr(15000), Fr(10_000_000), Fr(1, 2))], Fr(1000), RATE, deduction, Fr(0))
    held_a = v1 / 2 * Fr(14, 10)
    basis_a = Fr(10_000_000) * (v1 / 2) / 15000
    v2, g2, t2 = exact_sale(v1 / 2 * Fr(14, 10) + v1 / 2, [(held_a, basis_a, Fr(1, 2))], Fr(1000), RATE, deduction, Fr(0))
    events = result["rebalances"]
    assert [(e["date"], e["decisionDate"]) for e in events] == [("2019-12-31", "2019-12-30"), ("2020-01-03", "2020-01-02")]
    assert [e["taxKrw"] for e in events] == [approx(t1), approx(t2)] and [e["realizedGainKrw"] for e in events] == [approx(g1), approx(g2)]
    rows = result["taxEstimate"]["byYear"]
    assert [(r["year"], r["realizedGainKrw"], r["taxableKrw"], r["taxKrw"]) for r in rows] == [
        (2019, approx(g1), approx(g1 - deduction), approx(t1)), (2020, approx(g2), approx(g2 - deduction), approx(t2)),
    ]
    assert result["finalValue"] == approx(v2)


def test_korea_net_loss_year_is_not_carried_into_the_next():
    # 20/40/40. 12-30: A -10%, B and C -50% -> A 18,000 (cost 20,000,000 won), B and C 20,000. A is the overweight one and is
    # sold at a loss on 12-31 (no tax: the year is below the deduction). In 2020 A doubles and is sold at a gain, which is taxed
    # alone: 2019's loss is not carried forward.
    dates = ["2019-12-27", "2019-12-30", "2019-12-31", "2020-01-02", "2020-01-03"]
    data = dataset(dates, {"A": [-0.1, 0.0, 1.0, 0.0], "B": [-0.5, 0.0, 0.0, 0.0], "C": [-0.5, 0.0, 0.0, 0.0]})
    band = {"kind": "band", "bandPct": 5, "policy": "full"}
    result = korea_run(data, {"A": 20, "B": 40, "C": 40}, initialUsd=100000, rebalance=band, taxDeductionKrw=0)
    loss = Fr(18000 - 11600) * (1000 - Fr(20_000_000, 18000))   # 6,400 sold at 1000 won against a cost of 1111.11 per unit
    assert loss < 0
    held_a, basis_a = Fr(23200), Fr(20_000_000) * Fr(11600) / 18000
    v2, g2, t2 = exact_sale(Fr(69600), [(held_a, basis_a, Fr(1, 5))], Fr(1000), RATE, Fr(0), Fr(0))
    first, second = result["rebalances"]
    assert first["realizedGainKrw"] == approx(loss) and first["taxKrw"] == 0 and first["tax"] == 0
    assert second["realizedGainKrw"] == approx(g2) and second["taxKrw"] == approx(t2)
    rows = {r["year"]: r for r in result["taxEstimate"]["byYear"]}
    assert rows[2019]["realizedGainKrw"] == approx(loss) and rows[2019]["taxableKrw"] == 0 and rows[2019]["taxKrw"] == 0
    assert rows[2020]["realizedGainKrw"] == approx(g2) and rows[2020]["taxKrw"] == approx(RATE * g2)


def test_korea_nets_gains_and_losses_of_assets_sold_in_one_event():
    # 34/33/33 split of 30,000. A +30%, B -10%, C -90%: A 13,260 and B 8,910 are both sold, C is bought. The event's gain is the net.
    data = dataset(["2020-01-30", "2020-01-31", "2020-02-03"], {"A": [0.3, 0.0], "B": [-0.1, 0.0], "C": [-0.9, 0.0]})
    result = korea_run(data, {"A": 34, "B": 33, "C": 33}, initialUsd=30000, rebalance=MONTHLY, taxDeductionKrw=0)
    # Weights are 34/33/33 percent; the basis of each is its share of 30,000.
    shares = [Fr(34, 100), Fr(33, 100), Fr(33, 100)]
    sold = [(Fr(30000) * s * m, Fr(30000) * s * 1000, s) for s, m in zip(shares[:2], (Fr(13, 10), Fr(9, 10)))]
    total = sum(h for h, _, _ in sold) + Fr(30000) * shares[2] * Fr(1, 10)
    value, gain, tax_krw = exact_sale(total, sold, Fr(1000), RATE, Fr(0), Fr(0))
    q_b = 1000 - sold[1][1] / sold[1][0]
    assert q_b < 0  # B really is sold at a loss, so the netting is exercised
    event = result["rebalances"][0]
    assert event["realizedGainKrw"] == approx(gain) and event["taxKrw"] == approx(tax_krw)
    assert event["taxKrw"] == approx(RATE * event["realizedGainKrw"])
    assert result["finalValue"] == approx(value)


def test_korea_taxes_the_exchange_gain_on_a_flat_dollar_price():
    # A is flat in dollars while the won goes 1000 -> 1100 and B halves, so A is sold; the gain is all currency.
    data = dataset(["2020-01-30", "2020-01-31", "2020-02-03"], {"A": [0.0, 0.0], "B": [-0.5, 0.0]}, fx=[1000.0, 1100.0, 1100.0])
    result = korea_run(data, {"A": 50, "B": 50}, initialUsd=20000, rebalance=MONTHLY, taxDeductionKrw=0)
    value, gain, tax_krw = exact_sale(Fr(15000), [(Fr(10000), Fr(10_000_000), Fr(1, 2))], Fr(1100), RATE, Fr(0), Fr(0))
    assert gain > 0
    event = result["rebalances"][0]
    assert event["realizedGainKrw"] == approx(gain) and event["taxKrw"] == approx(tax_krw) and event["tax"] == approx(tax_krw / 1100)
    assert result["finalValue"] == approx(value)
    # The simple model sees a flat dollar price: no gain, no tax.
    assert run(data, {"A": 50, "B": 50}, initialUsd=20000, rebalance=MONTHLY, taxRatePct=22)["totalTax"] == 0


def test_korea_cost_basis_uses_the_rate_of_the_day_each_purchase_was_made():
    # 20,000 at 1000 won, then a 10,000 contribution on 02-03 at 1200 won: A holds 15,000 at a cost of 10M + 6M won. On 02-28
    # B halves and A is sold at 1100 won. A basis from the start-date rate alone (15M) or the sale-date rate (16.5M) would differ.
    dates = ["2020-01-31", "2020-02-03", "2020-02-28", "2020-03-02"]
    data = dataset(dates, {"A": [0.0, 0.0, 0.0], "B": [0.0, -0.5, 0.0]}, fx=[1000.0, 1200.0, 1100.0, 1100.0])
    result = korea_run(data, {"A": 50, "B": 50}, initialUsd=20000, monthlyContributionUsd=10000, rebalance=MONTHLY, taxDeductionKrw=0, end="2020-02-28")
    value, gain, tax_krw = exact_sale(Fr(22500), [(Fr(15000), Fr(16_000_000), Fr(1, 2))], Fr(1100), RATE, Fr(0), Fr(0))
    event = result["rebalances"][0]
    assert event["realizedGainKrw"] == approx(gain) and event["taxKrw"] == approx(tax_krw)
    assert result["finalValue"] == approx(value)


def test_korea_fx_applied_matches_simple_when_there_is_no_deduction_and_no_loss():
    # Every asset only rises in won, so every sale is a gain and the two models differ only by the deduction, which is 0.
    sessions = 130
    dates = weekday_dates(sessions, start=dt.date(2020, 1, 2))
    data = dataset(dates, {"A": [0.004] * (sessions - 1), "B": [0.001] * (sessions - 1)}, fx=[1000.0 + 1.5 * i for i in range(sessions)])
    simple = run(data, {"A": 60, "B": 40}, rebalance=MONTHLY, taxRatePct=22, fxMode="fxApplied", monthlyContributionUsd=300)
    korea = korea_run(data, {"A": 60, "B": 40}, rebalance=MONTHLY, fxMode="fxApplied", monthlyContributionUsd=300, taxDeductionKrw=0)
    assert simple["tradeCount"] >= 3 and simple["totalTax"] > 0
    assert korea["totalTax"] == pytest.approx(simple["totalTax"], rel=1e-9)
    assert korea["finalValue"] == pytest.approx(simple["finalValue"], rel=1e-9)
    assert [e["tax"] for e in korea["rebalances"]] == [pytest.approx(e["tax"], rel=1e-9) for e in simple["rebalances"]]


def test_korea_estimate_has_a_zero_row_for_every_quiet_year():
    dates = ["2018-06-01", "2018-06-04", "2021-03-01", "2021-03-02"]
    data = dataset(dates, {"A": [0.01, 0.0, 0.0]})
    result = korea_run(data, {"A": 100})
    assert [(r["year"], r["realizedGainKrw"], r["taxableKrw"], r["taxKrw"], r["dividendKrw"]) for r in result["taxEstimate"]["byYear"]] == [
        (year, 0, 0, 0, 0) for year in (2018, 2019, 2020, 2021)
    ]
    assert result["taxEstimate"]["total"] == {"taxKrw": 0, "fifoTaxKrw": 0, "withholdingKrw": 0}


def test_korea_tax_rate_zero_or_a_huge_deduction_gives_a_zero_filled_estimate():
    dates = ["2020-01-30", "2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [1.0, 0.0], "B": [-0.5, 0.0]})
    for overrides in ({"taxRatePct": 0}, {"taxDeductionKrw": 1e12}):
        result = korea_run(data, {"A": 50, "B": 50}, initialUsd=24000, rebalance=MONTHLY, **overrides)
        assert result["totalTax"] == 0 and result["rebalances"][0]["taxKrw"] == 0
        assert result["finalValue"] == pytest.approx(30000)
        [row] = result["taxEstimate"]["byYear"]
        assert row["taxKrw"] == 0 and row["realizedGainKrw"] > 0


def test_korea_unrealised_gain_at_the_end_uses_the_final_rate_and_no_tax_is_due():
    dates = ["2020-01-30", "2020-01-31", "2020-02-03"]
    data = dataset(dates, {"A": [0.5, 0.0], "B": [0.0, 0.0]}, fx=[1000.0, 1000.0, 1200.0])
    result = korea_run(data, {"A": 50, "B": 50}, initialUsd=20000)  # no rule: nothing is ever sold
    assert result["rebalances"] == [] and result["totalTax"] == 0
    # A: 15,000 dollars at 1200 won against a 10M won cost; B: 10,000 dollars at 1200 against 10M. Cash would not count.
    assert result["taxEstimate"]["unrealizedGainKrw"] == {"movingAverage": approx(15000 * 1200 - 10_000_000 + 10000 * 1200 - 10_000_000), "fifo": approx(15000 * 1200 - 10_000_000 + 10000 * 1200 - 10_000_000)}


# ------------------------------------------------------------------------------------------------------------ FIFO lots

FIFO_DATES = ["2020-01-31", "2020-02-03", "2020-02-04", "2020-02-28", "2020-03-02"]


def test_fifo_reference_column_matches_the_contract_example_and_leaves_the_path_alone():
    # Start on the last session of January with 20,000; on 02-03 A doubles and 20,000 is contributed; on 02-28 the monthly restore
    # sells A. The moving-average gain is 1,692,041.52 won (tax 152,249.13 with a 1,000,000 deduction), the FIFO one 2,538,062.28
    # (tax 338,373.70), because the first lot, 20,000 worth at a cost of 10,000,000, is the one consumed.
    data = dataset(FIFO_DATES, {"A": [1.0, 0.0, 0.0, 0.0], "B": [0.0] * 4})
    result = korea_run(data, {"A": 50, "B": 50}, initialUsd=20000, monthlyContributionUsd=20000, rebalance=MONTHLY,
                       taxDeductionKrw=1_000_000, end="2020-02-28")
    value, gain, tax_krw = exact_sale(Fr(50000), [(Fr(30000), Fr(20_000_000), Fr(1, 2))], Fr(1000), RATE, Fr(1_000_000), Fr(0))
    assert float(value) == pytest.approx(49847.7509, abs=5e-5)
    assert float(gain) == pytest.approx(1_692_041.52, abs=5e-3) and float(tax_krw) == pytest.approx(152_249.13, abs=5e-3)
    sold = 30000 - value / 2                      # 5,076.1246 of the first lot (value 20,000, cost 10,000,000 won)
    fifo_gain = sold * 1000 - Fr(10_000_000) * sold / 20000
    assert float(fifo_gain) == pytest.approx(2_538_062.28, abs=5e-3)
    assert float(RATE * (fifo_gain - 1_000_000)) == pytest.approx(338_373.70, abs=5e-3)
    assert result["finalValue"] == approx(value)  # the path is moving-average
    [row] = result["taxEstimate"]["byYear"]
    assert row["realizedGainKrw"] == approx(gain) and row["taxKrw"] == approx(tax_krw)
    assert row["fifoRealizedGainKrw"] == approx(fifo_gain) and row["fifoTaxKrw"] == approx(RATE * (fifo_gain - 1_000_000))
    assert result["taxEstimate"]["total"]["fifoTaxKrw"] == approx(RATE * (fifo_gain - 1_000_000))
    # What is left: realised plus unrealised is the same under both methods (CONTRACT 16.7).
    unrealised = result["taxEstimate"]["unrealizedGainKrw"]
    assert row["realizedGainKrw"] + unrealised["movingAverage"] == pytest.approx(row["fifoRealizedGainKrw"] + unrealised["fifo"], rel=1e-12)
    # A keeps V'/2: first lot 10M won of cost less the consumed share, second lot (10,000 worth) 10M. B is at cost.
    half = value / 2
    assert unrealised["fifo"] == approx(half * 1000 - (Fr(10_000_000) * (1 - sold / 20000) + 10_000_000))
    assert unrealised["movingAverage"] == approx(half * 1000 - Fr(20_000_000) * half / 30000)


def test_fifo_a_worthless_lot_is_consumed_first_and_realises_its_whole_cost():
    # A is wiped out on 01-31 (its lot is worth 0 at a cost of 10M won), bought again at the restore, doubles, and is sold on
    # 02-28 at a loss against the average (15M won of cost for 10,000: 1500 per unit, sold at 1000).
    dates = ["2020-01-30", "2020-01-31", "2020-02-03", "2020-02-28", "2020-03-02"]
    data = dataset(dates, {"A": [-1.0, 1.0, 0.0, 0.0], "B": [0.0, 0.0, 0.0, 0.0]})
    result = korea_run(data, {"A": 50, "B": 50}, initialUsd=20000, rebalance=MONTHLY, taxDeductionKrw=0, end="2020-02-28")
    first, second = result["rebalances"]
    assert first["realizedGainKrw"] == 0  # B is sold at its cost
    # 02-28: A 10,000 against B 5,000, restored to 7,500 each. Average cost 15M for 10,000 -> loss of 500 won per unit on 2,500.
    assert second["realizedGainKrw"] == approx(Fr(2500) * (1000 - Fr(15_000_000, 10000)))
    [row] = result["taxEstimate"]["byYear"]
    # First in, first out: the worthless lot (cost 10M, no proceeds) goes first, then a quarter of the new lot, which cost 5M
    # for the 5,000 bought at the restore and is worth 10,000 now: 2,500 of 10,000 is a quarter, 1,250,000 won of cost.
    assert row["fifoRealizedGainKrw"] == approx(Fr(2500 * 1000) - Fr(10_000_000) - Fr(5_000_000) * Fr(2500, 10000))
    unrealised = result["taxEstimate"]["unrealizedGainKrw"]
    assert row["realizedGainKrw"] + unrealised["movingAverage"] == pytest.approx(row["fifoRealizedGainKrw"] + unrealised["fifo"], rel=1e-12)
    assert result["taxEstimate"]["basisClipped"] is False


def test_fifo_sell_consumes_zero_value_lots_whole_then_oldest_first():
    lots = [[0.0, 50.0], [100.0, 80.0], [100.0, 200.0]]
    assert ve.fifo_sell(lots, 30.0) == pytest.approx(50 + 80 * 0.3)
    assert lots == [[70.0, pytest.approx(80 * 0.7)], [100.0, 200.0]]
    assert ve.fifo_sell(lots, 70.0 + 100.0) == pytest.approx(80 * 0.7 + 200)
    assert lots == []
    assert ve.fifo_sell([[0.0, 7.0]], 0.0) == 7.0  # a worthless lot is cleared by any sale of the asset, even one of 0


def test_fifo_negative_distribution_removes_cost_in_proportion_and_stops_at_zero():
    lots = [[10.0, 30.0], [10.0, 10.0]]
    assert ve.fifo_cut_basis(lots, 20.0) is False
    assert lots == [[10.0, pytest.approx(15.0)], [10.0, pytest.approx(5.0)]]
    assert ve.fifo_cut_basis(lots, 20.0) is False                  # exactly what is left: to 0, not past it
    assert lots == [[10.0, pytest.approx(0.0, abs=1e-12)], [10.0, pytest.approx(0.0, abs=1e-12)]]
    assert ve.fifo_cut_basis(lots, 1.0) is True and lots == [[10.0, 0.0], [10.0, 0.0]]


def test_negative_distribution_lowers_the_won_cost_without_counting_as_income():
    # y = -0.1 on 02-03 with payout on: the paid amount is h·y/(1+y) = -1111.11 dollars, 1,222,222 won at 1100.
    dates = ["2020-01-31", "2020-02-03", "2020-02-04"]
    data = dataset(dates, {"A": [0.0, 0.0]}, fx=[1000.0, 1100.0, 1100.0], distributions={"A": {1: -0.1}})
    result = korea_run(data, {"A": 100}, initialUsd=10000)
    estimate = result["taxEstimate"]
    cost = Fr(10_000_000) - Fr(10000) * Fr(1, 9) * 1100          # 10M less 1,222,222.2 won
    assert estimate["unrealizedGainKrw"]["movingAverage"] == approx(Fr(10000 * 1100) - cost) and estimate["unrealizedGainKrw"]["fifo"] == approx(Fr(10000 * 1100) - cost)
    assert estimate["byYear"][0]["dividendKrw"] == 0 and estimate["byYear"][0]["withholdingKrw"] == 0 and estimate["basisClipped"] is False
    # A deeper cut (y = -0.6 pays out -1.5 of the holding) would take the cost below zero: it stops at 0 and says so.
    clipped = korea_run(dataset(dates, {"A": [0.0, 0.0]}, fx=[1000.0, 1100.0, 1100.0], distributions={"A": {1: -0.6}}), {"A": 100}, initialUsd=10000)
    assert clipped["taxEstimate"]["basisClipped"] is True
    assert clipped["taxEstimate"]["unrealizedGainKrw"] == {"movingAverage": approx(10000 * 1100), "fifo": approx(10000 * 1100)}
    # With payout off a negative y adds to the holding and leaves the cost alone, and never clips.
    off = korea_run(dataset(dates, {"A": [0.0, 0.0]}, fx=[1000.0, 1100.0, 1100.0], distributions={"A": {1: -0.6}}), {"A": 100}, initialUsd=10000, reinvestDistributions=False)
    assert off["taxEstimate"]["basisClipped"] is False and off["taxEstimate"]["byYear"][0]["dividendKrw"] == 0


def test_dividend_estimate_counts_payouts_at_the_day_rate_and_never_enters_the_path():
    dates = ["2020-01-31", "2020-02-03", "2020-02-04"]
    data = dataset(dates, {"A": [0.0, 0.0]}, fx=[1000.0, 1100.0, 1100.0], distributions={"A": {1: 0.02}})
    paid_krw = Fr(10000) * Fr(2, 100) / Fr(102, 100) * 1100          # 215,686.27 won
    for reinvest in (True, False):
        result = korea_run(data, {"A": 100}, initialUsd=10000, reinvestDistributions=reinvest)
        [row] = result["taxEstimate"]["byYear"]
        assert row["dividendKrw"] == approx(paid_krw) and row["withholdingKrw"] == approx(paid_krw * Fr(15, 100))
        assert result["taxEstimate"]["withholdingPct"] == 15 and result["taxEstimate"]["total"]["withholdingKrw"] == approx(paid_krw * Fr(15, 100))
    base = korea_run(data, {"A": 100}, initialUsd=10000, dividendWithholdingPct=0)
    for pct in (15, 30.5):
        other = korea_run(data, {"A": 100}, initialUsd=10000, dividendWithholdingPct=pct)
        assert other["finalValue"] == base["finalValue"] and other["totalTax"] == base["totalTax"] and other["rebalances"] == base["rebalances"]
        assert other["taxEstimate"]["byYear"][0]["withholdingKrw"] == approx(paid_krw * Fr(str(pct)) / 100)
        assert {k: v for k, v in other["taxEstimate"].items() if k not in ("withholdingPct", "total", "byYear")} == {
            k: v for k, v in base["taxEstimate"].items() if k not in ("withholdingPct", "total", "byYear")}
    assert base["taxEstimate"]["byYear"][0]["withholdingKrw"] == 0


# ------------------------------------------------------------------------------------------- randomised consistency


def weekday_dates(count, start=dt.date(2019, 1, 2)):
    days, day = [], start
    while len(days) < count:
        if day.weekday() < 5:
            days.append(day.isoformat())
        day += dt.timedelta(days=1)
    return days


def random_scenario(seed):
    import numpy as np
    rng = np.random.RandomState(seed)
    count = int(rng.randint(150, 420))
    dates = weekday_dates(count)
    assets = ["A", "B", "C"][: int(rng.randint(2, 4))]
    returns = {a: list(rng.normal(0.0004 * (k + 1), 0.012 * (k + 1), count - 1).clip(-0.4, 0.4)) for k, a in enumerate(assets)}
    if rng.rand() < 0.3:
        returns[assets[-1]][int(rng.randint(5, count - 5))] = -1.0
    distributions = {}
    for a in assets:
        index = sorted(set(int(i) for i in rng.randint(2, count - 1, int(rng.randint(0, 5)))))
        distributions[a] = {i: float(rng.choice([0.004, 0.01, -0.03, -0.7])) for i in index}
    fx = [float(v) for v in 1200 * np.exp(np.cumsum(rng.normal(0, 0.004, count)))]
    raw = rng.randint(1, 10, len(assets))
    weights = {a: round(100 * float(r) / float(raw.sum()), 2) for a, r in zip(assets, raw)}
    weights[assets[-1]] = round(100 - sum(list(weights.values())[:-1]), 2)
    months = sorted({d[:7] for d in dates})
    rule = [MONTHLY, {"kind": "band", "bandPct": 3, "policy": "full"}, {"kind": "band", "bandPct": 3, "policy": "partial"},
            {"kind": "composite", "bandPct": 4, "policy": "partial"}, {"kind": "calendar", "period": "quarterly"}][int(rng.randint(0, 5))]
    overrides = dict(
        rebalance=rule, monthlyContributionUsd=float(rng.choice([0, 300, 4000])), initialUsd=float(rng.choice([1000, 50000])),
        feeBps=float(rng.choice([0, 10, 60])), reinvestDistributions=bool(rng.rand() < 0.6), fxMode=str(rng.choice(["none", "fxApplied"])),
        real=bool(rng.rand() < 0.2), taxDeductionKrw=float(rng.choice([0, 1_000_000, 2_500_000, 1e9])),
        contributionPolicy=str(rng.choice(["target", "shortfall"])), taxRatePct=22,
    )
    cpi = {"months": months, "values": [100.0 + i for i in range(len(months))]}
    return dataset(dates, returns, fx=fx, distributions=distributions, cpi=cpi), weights, overrides


@pytest.mark.parametrize("seed", range(60))
def test_korea_random_scenarios_keep_the_books_and_the_year_totals_consistent(seed):
    data, weights, overrides = random_scenario(seed)
    result = korea_run(data, weights, **overrides)  # the calculator's own ledger raises LedgerMismatch on any inconsistency
    if result["status"] == "failure":
        assert result["code"] in ("total_loss", "non_finite_result", "cpi_unavailable"), result
        return
    estimate = result["taxEstimate"]
    rows = {row["year"]: row for row in estimate["byYear"]}
    assert list(rows) == list(range(int(result["start"][:4]), int(result["end"][:4]) + 1))
    for year, row in rows.items():
        mine = [e for e in result["rebalances"] if e["date"][:4] == str(year)]
        assert sum(e["realizedGainKrw"] for e in mine) == pytest.approx(row["realizedGainKrw"], rel=1e-9, abs=1e-6)
        assert sum(e["taxKrw"] for e in mine) == pytest.approx(row["taxKrw"], rel=1e-9, abs=1e-5)
        assert row["taxableKrw"] == max(0.0, row["realizedGainKrw"] - overrides["taxDeductionKrw"])
        assert row["taxKrw"] >= 0 and row["taxKrw"] == pytest.approx(0.22 * row["taxableKrw"], rel=1e-12)
    if not estimate["basisClipped"]:
        realized = sum(r["realizedGainKrw"] for r in rows.values())
        fifo_realized = sum(r["fifoRealizedGainKrw"] for r in rows.values())
        assert realized + estimate["unrealizedGainKrw"]["movingAverage"] == pytest.approx(
            fifo_realized + estimate["unrealizedGainKrw"]["fifo"], rel=1e-8, abs=1e-3)
    assert estimate["total"]["taxKrw"] == pytest.approx(sum(r["taxKrw"] for r in rows.values()))
    assert result["tradeCount"] == len(result["rebalances"])
    assert not overrides["real"] or result["warningCodes"].count("tax_is_estimate") == 1


@pytest.mark.parametrize("seed", range(20))
def test_simple_runs_are_untouched_by_the_m3_machinery(seed):
    data, weights, overrides = random_scenario(seed)
    overrides.pop("taxDeductionKrw")
    overrides.pop("contributionPolicy")
    plain = run(data, weights, **overrides)
    spelled = run(data, weights, **overrides, taxMode="simple", contributionPolicy="target")
    assert plain == spelled
    assert plain["status"] == "failure" or plain["taxEstimate"] is None


# ------------------------------------------------------------------------------------------------------ the protocol


def test_run_cases_writes_the_full_record_for_every_case_and_refuses_a_case_without_one():
    data = dataset(OK_DATES, {"A": [0.01, 0.01], "B": [0.0, 0.0]})
    port = {"id": "p", "name": "p", "weights": {"A": 60, "B": 40}}
    plain = {"id": "plain", "portfolio": port, "options": options(OK_DATES[0], OK_DATES[-1]), "record": "extended"}
    with_option = {"id": "opt", "portfolio": port, "options": options(OK_DATES[0], OK_DATES[-1], taxMode="simple"), "record": "extended"}
    with_bounds = {"id": "bnd", "portfolio": {**port, "bounds": {}}, "options": options(OK_DATES[0], OK_DATES[-1]), "record": "extended"}
    results = ve.run_cases(data, [plain, with_option, with_bounds])
    for key in ("plain", "opt", "bnd"):
        assert set(results[key]) == set(ve.FIELD_CATALOG), key  # a case with no M3 option carries the extended keys too
        assert results[key]["record"] == "extended"
        assert results[key]["rebalances"] == [] and results[key]["taxEstimate"] is None and results[key]["warningCodes"] == []
    unmarked = {k: v for k, v in plain.items() if k != "record"}
    with pytest.raises(ValueError, match="record"):
        ve.run_cases(data, [unmarked])
    # A base record exists only as the named legacy output; no case can ask the calculator for one.
    with pytest.raises(ValueError, match="record"):
        ve.run_cases(data, [{**plain, "record": "base"}])


def extended_pair():
    data = dataset(["2020-01-30", "2020-01-31", "2020-02-03"], {"A": [1.0, 0.0], "B": [-0.5, 0.0]})
    port = {"id": "p", "name": "p", "weights": {"A": 50, "B": 50}}
    case = {"id": "k", "portfolio": port, "options": options("2020-01-30", "2020-02-03", initialUsd=24000, rebalance=MONTHLY, taxRatePct=22, taxMode="korea"), "record": "extended"}
    reference = ve.run_cases(data, [case])
    return json.loads(json.dumps(reference)), json.loads(json.dumps(reference))


def test_compare_extended_is_silent_for_equal_records_and_names_each_difference():
    engine, reference = extended_pair()
    assert ve.compare_results(engine, reference, "rust", "py") == []
    case = engine["k"]
    case["warningCodes"] = list(reversed(case["warningCodes"])) + ["tax_is_estimate"]  # order and repeats are not compared
    assert ve.compare_results(engine, reference, "rust", "py") == []
    case["warningCodes"] = []
    case["rebalances"][0]["trigger"] = "band"
    case["rebalances"][0]["trades"][0] *= 1.001
    case["rebalances"][0]["taxKrw"] += 1
    case["taxEstimate"]["byYear"][0]["fifoTaxKrw"] += 1
    case["taxEstimate"]["basisClipped"] = True
    case["taxEstimate"]["unrealizedGainKrw"]["movingAverage"] += 5
    messages = ve.compare_results(engine, reference, "rust", "py")
    fields = {message.split(": ")[0].split(".", 1)[1] for message in messages}
    assert fields == {"warningCodes", "rebalances[0].trigger", "rebalances[0].trades[0]", "rebalances[0].taxKrw", "taxEstimate.byYear.2020.fifoTaxKrw",
                      "taxEstimate.basisClipped", "taxEstimate.unrealizedGainKrw.movingAverage"}
    # The first-in-first-out columns are compared like the rest: there is no switch to leave them out.
    del case["taxEstimate"]["byYear"][0]["fifoTaxKrw"]
    assert any("fifoTaxKrw" in m for m in ve.compare_results(engine, reference, "rust", "py"))
    assert not hasattr(ve, "skip_fifo") and "--skip-fifo" not in ve.__doc__


def test_compare_extended_reports_a_missing_record_event_count_and_a_null_estimate():
    engine, reference = extended_pair()
    del engine["k"]["rebalances"]
    assert any("rebalances: required field missing from rust output" in m for m in ve.compare_results(engine, reference, "rust", "py"))
    engine, reference = extended_pair()
    engine["k"]["rebalances"].append(dict(engine["k"]["rebalances"][0]))
    engine["k"]["taxEstimate"] = None
    messages = ve.compare_results(engine, reference, "rust", "py")
    assert any("rebalances: rust has 2 events, py has 1" in m for m in messages) and any("taxEstimate: rust=null py=present" in m for m in messages)
    assert ve.compare_results({"c": _result()}, {"c": _result()}, "rust", "py") == []  # matching default _result() records compare equal


# ------------------------------------------------------------------------------------------------------ case matrix


def test_the_m3_cases_are_appended_and_the_older_ones_are_untouched():
    cases = ve.build_cases()
    ids = [case["id"] for case in cases]
    m3 = [case for case in cases if case["id"].startswith("m3_")]
    assert len(ids) == len(set(ids)) and 55 <= len(m3) <= 80
    assert all(ids.index(case["id"]) >= len(cases) - len(m3) for case in m3)  # appended after the existing 294 (288 + the six of the M2 leftovers)
    assert len(cases) - len(m3) == 294
    assert all(any(key in case["options"] for key in ("contributionPolicy", "taxMode", "taxDeductionKrw", "dividendWithholdingPct")) or "bounds" in case["portfolio"] for case in m3)
    families = {"bounds": 0, "shortfall": 0, "korea": 0, "combo": 0, "fail": 0}
    for case in m3:
        families[case["id"].split("_")[1]] += 1
    assert families["bounds"] >= 15 and families["shortfall"] >= 14 and families["korea"] >= 18 and families["combo"] >= 4 and families["fail"] >= 4
    for case in m3:
        weights = case["portfolio"]["weights"]
        assert abs(sum(weights.values()) - 100) < 1e-9


# --------------------------------------------------------------------------------------- solver and warning details


def test_korea_solver_brackets_a_refund_where_fixed_point_iteration_diverges():
    # Asset A costs 21,000 won per unit and is sold at 1,000, a loss of 20,000 won a unit, in a year that already realised
    # 100,000,000 won. Selling 125 of A refunds 550 dollars, so V' = 1,200 + 550 = 1,750 > the 1,200 held. The map
    # V' -> V - tax(V') has slope -2.2 there, so V' <- V - cost - tax(V') would oscillate away; bisection on [0, V + f(X)/kappa] finds it.
    post, cost, gain, tax_krw = ve.solve_rebalance_korea(
        [0.5, 0.5], [1000.0, 200.0], [21_000_000.0, 200_000.0], 0.0, None, 0.0, 1000.0, 1e8, 0.22, 0.0,
    )
    assert sum(post) == pytest.approx(1750, rel=1e-12) and post[0] == pytest.approx(875, rel=1e-12)
    assert gain == pytest.approx(-2_500_000, rel=1e-12) and tax_krw == pytest.approx(-550_000, rel=1e-12) and cost == 0
    value = 1200.0
    for _ in range(50):  # the naive iteration, for contrast
        sold = max(0.0, 1000.0 - 0.5 * value)
        value = 1200.0 - 0.22 * (sold * -20000.0) / 1000.0
    assert abs(value - 1750) > 100


def test_korea_cost_and_tax_both_come_out_of_the_proceeds():
    # c = 1%: V' = V - c·(traded) - tax, solved together. Same shape as the single-sale example with a cost on top.
    data = dataset(["2020-01-30", "2020-01-31", "2020-02-03"], {"A": [1.0, 0.0], "B": [-0.5, 0.0]})
    result = korea_run(data, {"A": 50, "B": 50}, initialUsd=24240, rebalance=MONTHLY, taxDeductionKrw=0, feeBps=100)
    # 24,240 buys 24,000 at 1% (240 of cost). A 24,000 (cost 12,000 thousand won), B 6,000, restored to V'/2 each:
    # traded = (24,000 - V'/2) + (V'/2 - 6,000) = 18,000, cost 180; gain = (24,000 - V'/2)·500 won; tax = 0.22·gain/1000 dollars.
    # V' = 30,000 - 180 - 0.11·(24,000 - V'/2) = 30,000 - 180 - 2,640 + 0.055·V', solved as V'·(1 - 0.055) = 30,000 - 180 - 2,640.
    expected = Fr(30000 - 180 - 2640) / (1 - Fr(55, 1000))
    assert result["finalValue"] == approx(expected)
    event = result["rebalances"][0]
    assert event["cost"] == approx(180) and event["tax"] == approx(Fr(11, 100) * (24000 - expected / 2))


def test_window_and_option_warnings():
    dates = ["2020-01-02", "2020-01-03", "2020-01-06", "2020-01-07", "2020-01-08"]
    data = dataset(dates, {"A": [0.01] * 4}, actual_from={"A": "2020-01-03"})

    def codes(start, end, **overrides):
        result = run_portfolio(data, {"weights": {"A": 100}}, start=start, end=end, **overrides)
        assert result["status"] == "ok", result
        return result["warningCodes"]

    assert codes("2020-01-02", "2020-01-08") == []
    assert codes("2020-01-04", "2020-01-08") == ["start_adjusted"]          # a Saturday: the next session is used
    assert codes("2020-01-02", "2020-01-12") == ["end_after_data"]
    assert codes("2019-12-01", "2020-01-08") == ["start_before_data"]
    assert codes("2020-01-02", "2020-01-04") == ["end_adjusted"]            # a Saturday after 01-03: the previous session is used
    assert codes("2020-01-02", "2020-01-08", dataMode="actualOnly") == ["actual_only_start"]
    assert codes("2020-01-03", "2020-01-08", dataMode="actualOnly") == []   # already at the first actual day
    unfunded = dataset(["2020-01-30", "2020-01-31", "2020-02-03", "2020-02-04"], {"A": [0.01] * 3})
    assert run(unfunded, {"A": 100}, initialUsd=0, monthlyContributionUsd=10)["warningCodes"] == ["zero_capital_days"]


def test_cpi_warnings_distinguish_a_gap_from_the_carried_tail():
    dates = ["2020-01-02", "2020-02-03", "2020-03-02", "2020-04-01"]
    gap = dataset(dates, {"A": [0.01] * 3}, cpi={"months": ["2020-01", "2020-03"], "values": [100.0, 101.0]})
    result = run(gap, {"A": 100}, real=True)
    assert result["warningCodes"] == ["cpi_after_latest", "cpi_missing_month"]
    tail = dataset(dates, {"A": [0.01] * 3}, cpi={"months": ["2020-01", "2020-02", "2020-03"], "values": [100.0, 101.0, 102.0]})
    assert run(tail, {"A": 100}, real=True)["warningCodes"] == ["cpi_after_latest"]
    assert run(tail, {"A": 100}, real=False)["warningCodes"] == []


def test_bounds_zero_and_hundred_are_compared_exactly():
    # CONTRACT 12.3: the 1e-9 tolerance is for the target comparisons only.
    assert ve.bounds_error({"bounds": {"A": {"minPct": -1e-10}}}, {"A": 50, "B": 50}) is not None
    assert ve.bounds_error({"bounds": {"A": {"maxPct": 100 + 1e-10}}}, {"A": 50, "B": 50}) is not None
    assert ve.bounds_error({"bounds": {"A": {"minPct": 0, "maxPct": 100}}}, {"A": 50, "B": 50}) is None


DAYS = ["2024-01-30", "2024-01-31", "2024-02-01", "2024-02-02", "2024-02-29", "2024-03-01", "2024-03-04"]


def test_period_partial_flags_follow_the_calendar_not_the_returns():
    # Start inside January: January's base is the start day, so it is partial. February ends on 02-29 and 03-01 is in March,
    # so the calendar confirms it. The year never ends inside the data, so 2024 is partial.
    assert ve.period_partial_flags(DAYS, 0, 4, 7) == {"2024-01": True, "2024-02": False}
    assert ve.period_partial_flags(DAYS, 0, 4, 4) == {"2024": True}
    # Start on the last session of January: February's base is January's close, a whole period. Ending on the last row of the
    # data (03-04) leaves March unconfirmed.
    assert ve.period_partial_flags(DAYS, 1, 6, 7) == {"2024-02": False, "2024-03": True}
    # Ending mid-month is partial; one period can be both first and last.
    assert ve.period_partial_flags(DAYS, 0, 2, 7) == {"2024-01": True, "2024-02": True}
    assert ve.period_partial_flags(DAYS, 2, 3, 7) == {"2024-02": True}


def test_rolling_samples_month_ends_with_a_full_window_only():
    import numpy as np
    returns = np.array([0.1, 0.1, 0.0, 0.1, 0.0, 0.1])
    index = np.concatenate(([1.0], np.cumprod(1 + returns)))
    series = ve.rolling_series(DAYS, 0, 6, index, returns, 3)
    # Month-ends: 01-31 (row 1, no full window), 02-29 (row 4). 03-04 is the last row of the data, not a month-end.
    assert series["dates"] == ["2024-02-29"]
    # Window = returns 2..4 after row 1; base index[1] on 01-31, 29 calendar days to 02-29.
    assert series["cagr"][0] == pytest.approx((index[4] / index[1]) ** (365.25 / 29) - 1)
    # Sample std of [0.1, 0.0, 0.1]: mean 1/15, squares 1/900 + 4/900 + 1/900 = 6/900, over n-1 = 2.
    assert series["volatility"][0] == pytest.approx(math.sqrt(3 / 900) * math.sqrt(252))
    assert ve.rolling_series(DAYS, 0, 6, index, returns, 7) == _series(7)
    assert series["window"] == 3  # the window in rows is part of the record, compared like the rest


def test_drawdown_ties_keep_the_first_trough_the_earliest_peak_and_count_a_touch_as_recovered():
    import numpy as np
    dates = [f"2024-01-{day:02d}" for day in range(1, 8)]
    # Levels 1, 2, 1, 2, 1, 2, 3: the peak 2 appears at rows 1, 3 and 5; the drawdowns -50% at rows 2 and 4 are equal.
    stats = ve.drawdown_stats(dates, np.array([1.0, 2.0, 1.0, 2.0, 1.0, 2.0, 3.0]), 0)
    assert stats["mdd"] == -0.5
    assert stats["mddPeakDate"] == "2024-01-02"      # the first row at the peak level, not the later equal ones
    assert stats["mddTroughDate"] == "2024-01-03"    # the first of the equal depths
    assert stats["mddRecoveryDate"] == "2024-01-04"  # reaching the peak level exactly is a recovery
    # A deeper later drop with an equal-level peak replaces nothing until it is strictly deeper.
    stats = ve.drawdown_stats(dates, np.array([1.0, 2.0, 1.0, 2.0, 0.5, 2.0, 2.0]), 0)
    assert (stats["mddPeakDate"], stats["mddTroughDate"], stats["mddRecoveryDate"]) == ("2024-01-02", "2024-01-05", "2024-01-06")


def test_costs_that_take_the_whole_value_at_a_rebalance_are_a_total_loss_on_that_day():
    dates = ["2024-01-30", "2024-01-31", "2024-02-01", "2024-02-02", "2024-02-05"]
    # A pays -99% on 01-31 with reinvestment off: A holds 50 + 4950 = 5000 against cash of -4950 (total still 100). The
    # month-end restore at 50% fees costs 0.5 * |trades| (about 4950 sold) and leaves nothing.
    data = dataset(dates, {"A": [0.0] * 4, "B": [0.0] * 4}, distributions={"A": {1: -0.99}})
    portfolio = {"id": "p", "name": "p", "weights": {"A": 50, "B": 50}}
    for end in (1, 2, 4):
        run = options(dates[0], dates[end], reinvestDistributions=False, feeBps=5000, rebalance={"kind": "calendar", "period": "monthly"})
        result = ve.run_backtest(data, portfolio, run)
        assert (result["status"], result["code"]) == ("failure", "total_loss"), end


def test_interval_months_stay_below_the_limit_and_distribution_indices_may_be_whole_floats():
    dates = ["2024-01-30", "2024-01-31", "2024-02-01", "2024-02-02"]
    data = dataset(dates, {"A": [0.0] * 3}, distributions={"A": {2: 0.01}})
    portfolio = {"id": "p", "name": "p", "weights": {"A": 100}}
    for months, ok in ((999_999_999, True), (1_000_000_000, False), (1.5, False), (0, False)):
        result = ve.run_backtest(data, portfolio, options(dates[0], dates[-1], rebalance={"kind": "interval", "months": months}))
        assert (result["status"] == "ok") == ok, months
    data["assets"]["A"]["distributions"]["i"] = [2.0]
    assert ve.run_backtest(data, portfolio, options(dates[0], dates[-1]))["status"] == "ok"
    data["assets"]["A"]["distributions"]["i"] = [2.5]
    assert ve.run_backtest(data, portfolio, options(dates[0], dates[-1]))["code"] == "invalid_dataset"
    data["assets"]["A"]["distributions"]["i"] = [True]
    assert ve.run_backtest(data, portfolio, options(dates[0], dates[-1]))["code"] == "invalid_dataset"


# ------------------------------------------------------------------------------------------------------ the strict rule (#13)


@pytest.mark.parametrize("field", ["finalValue", "mddRecoveryDate", "contributionCash", "periodPartial", "rolling", "record", "annualReturns", "tradeCount"])
def test_a_required_field_missing_from_either_side_is_a_difference(field):
    engine, reference = _result(), _result()
    del engine[field]
    assert f"c.{field}: required field missing from rust output" in ve.compare_results({"c": engine}, {"c": reference}, "rust", "py")
    assert f"c.{field}: required field missing from py output" in ve.compare_results({"c": reference}, {"c": engine}, "rust", "py")


def test_a_field_outside_the_catalog_is_a_difference():
    engine = _result(sneaky=1)
    assert "c.sneaky: field outside the catalog in rust output" in ve.compare_results({"c": engine}, {"c": _result()}, "rust", "py")
    # Whichever side has it, and also when both do.
    assert "c.sneaky: field outside the catalog in py output" in ve.compare_results({"c": _result()}, {"c": engine}, "rust", "py")
    assert len(ve.compare_results({"c": engine}, {"c": _result(sneaky=1)}, "rust", "py")) == 2


def test_period_partial_and_rolling_present_on_one_side_only_are_differences():
    engine, reference = _result(), _result()
    del engine["periodPartial"], engine["rolling"]
    messages = ve.compare_results({"c": engine}, {"c": reference}, "rust", "py")
    assert "c.periodPartial: required field missing from rust output" in messages and "c.rolling: required field missing from rust output" in messages
    engine = _result(rolling={"3y": _series(756, dates=["2020-01-31"], cagr=[0.1], volatility=[0.2]), "5y": _series(1260)})
    messages = ve.compare_results({"c": engine}, {"c": _result()}, "rust", "py")
    assert messages == ["c.rolling.3y.dates: rust has 1 samples, py has 0"]


def test_unequal_rolling_sample_counts_are_never_truncated_to_the_shorter_side():
    same_dates = ["2020-01-31", "2020-02-29"]
    long = _series(756, dates=same_dates, cagr=[0.1, 0.2], volatility=[0.2, 0.2])
    short = _series(756, dates=same_dates, cagr=[0.1], volatility=[0.2, 0.2])
    engine = _result(rolling={"3y": short, "5y": _series(1260)})
    reference = _result(rolling={"3y": long, "5y": _series(1260)})
    messages = ve.compare_results({"c": engine}, {"c": reference}, "rust", "py")
    assert any("rolling.3y.cagr: rust has 1 values, py has 2" in m for m in messages)
    assert any("c.rolling.3y: rust output has unequal sample counts" in m for m in messages)
    # A missing window or a missing nested key is a difference too.
    engine = _result(rolling={"3y": _series(756)})
    assert "c.rolling.5y: required field missing from rust output" in ve.compare_results({"c": engine}, {"c": _result()}, "rust", "py")
    engine = _result(periodPartial={"annualReturns": {"2020": True}})
    assert "c.periodPartial.monthlyReturns: required field missing from rust output" in ve.compare_results({"c": engine}, {"c": _result()}, "rust", "py")


def test_every_catalog_field_is_required_on_every_record_and_a_base_record_is_refused():
    engine, reference = extended_pair()
    del engine["k"]["warningCodes"]
    assert "k.warningCodes: required field missing from rust output" in ve.compare_results(engine, reference, "rust", "py")
    for kind in ("base", "other"):
        engine, reference = extended_pair()
        engine["k"]["record"] = kind
        messages = ve.compare_results(engine, reference, "rust", "py")
        assert f"k.record: rust='{kind}' py='extended'" in messages
        assert any("expected one of ('extended',)" in m for m in messages)
    # The plain record every case now has: the three extended keys are required of it too.
    plain = _result()
    for key in ("rebalances", "taxEstimate", "warningCodes"):
        gone = {k: v for k, v in plain.items() if k != key}
        assert f"c.{key}: required field missing from rust output" in ve.compare_results({"c": gone}, {"c": plain}, "rust", "py")


def test_a_rebalance_event_and_the_tax_estimate_are_held_to_their_shape():
    engine, reference = extended_pair()
    del engine["k"]["rebalances"][0]["decisionDate"]
    engine["k"]["rebalances"][0]["extra"] = 1
    del engine["k"]["taxEstimate"]["basisClipped"]
    messages = ve.compare_results(engine, reference, "rust", "py")
    assert "k.rebalances[0].decisionDate: required field missing from rust output" in messages
    assert "k.rebalances[0].extra: field outside the catalog in rust output" in messages
    assert "k.taxEstimate.basisClipped: required field missing from rust output" in messages
    # Every field of an event is required, including the ones that are null outside korea.
    for field in ve.EVENT_FIELDS:
        engine, reference = extended_pair()
        del engine["k"]["rebalances"][0][field]
        assert f"k.rebalances[0].{field}: required field missing from rust output" in ve.compare_results(engine, reference, "rust", "py"), field


def _frozen():
    """The 2026-11-05 TypeScript record: it predates what the legacy name exempts."""
    frozen = _result()
    for key in ve.LEGACY_RECORDS["ts-2026-11-05"]:
        del frozen[key]
    return frozen


def test_the_legacy_exemption_is_by_name_and_only_for_the_named_side():
    frozen = _frozen()
    strict_reference = _result()
    # Not named: strict.
    assert ve.compare_results({"c": frozen}, {"c": strict_reference}, "ts", "py")
    # Named on the engine side: the fields it predates are not required, and not compared.
    assert ve.compare_results({"c": frozen}, {"c": strict_reference}, "ts", "py", engine_legacy="ts-2026-11-05") == []
    # Naming a side does not excuse the other side, nor a field the name does not exempt.
    assert ve.compare_results({"c": strict_reference}, {"c": frozen}, "ts", "py", engine_legacy="ts-2026-11-05")
    no_value = dict(frozen)
    del no_value["finalValue"]
    assert "c.finalValue: required field missing from ts output" in ve.compare_results({"c": no_value}, {"c": strict_reference}, "ts", "py", engine_legacy="ts-2026-11-05")
    with pytest.raises(ValueError, match="unknown legacy"):
        ve.compare_results({"c": frozen}, {"c": strict_reference}, engine_legacy="made-up")
    # The exemption is the whole of the leniency: it is exactly the fields the frozen file lacks, and it covers mddRecoveryDays.
    assert "mddRecoveryDays" in ve.LEGACY_RECORDS["ts-2026-11-05"]
    frozen_file = ve.ROOT / "data" / "verification" / "engine_output_ts.json"
    if frozen_file.exists():
        record = next(r for r in json.loads(frozen_file.read_text(encoding="utf-8"))["results"].values() if r["status"] == "ok")
        assert set(ve.FIELD_CATALOG) - set(record) == set(ve.LEGACY_RECORDS["ts-2026-11-05"])


def test_command_line_names_the_legacy_record(tmp_path, capsys, matrix_c):
    (tmp_path / "engine.json").write_text(json.dumps({"results": {"c": _frozen()}}))
    (tmp_path / "ref.json").write_text(json.dumps({"results": {"c": _result()}}))
    base = ["--compare", "--engine-output", str(tmp_path / "engine.json"), "--output", str(tmp_path / "ref.json")]
    assert ve.main(base) == 1
    assert ve.main([*base, "--engine-legacy", "ts-2026-11-05"]) == 0


def test_every_case_in_the_matrix_is_an_extended_record_and_nothing_classifies_a_case_any_more():
    cases = ve.build_cases()
    assert {case["record"] for case in cases} == {"extended"}
    assert ve.RECORD_KINDS == ("extended",)
    assert json.loads(ve.CASES_PATH.read_text(encoding="utf-8"))["cases"] == cases
    # The classification (which options made a case "extended") is gone from both languages: there is nothing left to drop together.
    source = Path(ve.__file__).read_text(encoding="utf-8")
    assert "uses_m3" not in source and "RECORD_BASE" not in source
    rust = (ve.ROOT / "crates" / "pbl-engine" / "src" / "bin" / "run_cases.rs").read_text(encoding="utf-8")
    assert "uses_m3" not in rust and "option_keys" not in rust


def test_the_catalog_matches_the_python_calculators_output():
    data = dataset(OK_DATES, {"A": [0.01, 0.01], "B": [0.0, 0.0]})
    port = {"id": "p", "name": "p", "weights": {"A": 60, "B": 40}}
    plain = {"id": "b", "portfolio": port, "options": options(OK_DATES[0], OK_DATES[-1]), "record": "extended"}
    taxed = {"id": "e", "portfolio": port, "options": options(OK_DATES[0], OK_DATES[-1], taxMode="simple"), "record": "extended"}
    results = ve.run_cases(data, [plain, taxed])
    assert set(results["b"]) == set(results["e"]) == set(ve.FIELD_CATALOG)
    assert ve.compare_results(results, json.loads(json.dumps(results)), "rust", "py") == []


def test_a_null_or_mistyped_container_is_not_an_empty_one():
    for overrides in ({"rolling": None}, {"periodPartial": None}, {"annualReturns": None},
                      {"rolling": {"3y": None, "5y": _series(1260)}},
                      {"rolling": {"3y": _series(756, cagr=None), "5y": _series(1260)}},
                      {"periodPartial": {"annualReturns": None, "monthlyReturns": {}}}):
        assert ve.compare_results({"c": _result(**overrides)}, {"c": _result()}, "rust", "py"), overrides
    engine, reference = extended_pair()
    engine["k"]["rebalances"] = None
    assert any("rebalances: rust output has NoneType" in m for m in ve.compare_results(engine, reference, "rust", "py"))
    engine, reference = extended_pair()
    engine["k"]["warningCodes"] = None
    assert ve.compare_results(engine, reference, "rust", "py")


def test_the_tax_estimate_is_strict_below_the_top_level():
    engine, reference = extended_pair()
    estimate = engine["k"]["taxEstimate"]
    estimate["byYear"][0]["extra"] = 1
    del estimate["byYear"][0]["dividendKrw"]
    estimate["total"]["extra"] = 1
    del estimate["unrealizedGainKrw"]["fifo"]
    messages = ve.compare_results(engine, reference, "rust", "py")
    assert "k.taxEstimate.byYear.2020.extra: field outside the catalog in rust output" in messages
    assert "k.taxEstimate.byYear.2020.dividendKrw: required field missing from rust output" in messages
    assert "k.taxEstimate.total.extra: field outside the catalog in rust output" in messages
    assert "k.taxEstimate.unrealizedGainKrw.fifo: required field missing from rust output" in messages


def test_the_record_of_each_output_must_equal_the_case_matrix():
    engine, reference = extended_pair()
    assert ve.compare_results(engine, reference, "rust", "py", records={"k": "extended"}) == []
    # The matrix is the authority: an output whose own `record` differs from it is a difference on that side.
    messages = ve.compare_results(engine, reference, "rust", "py", records={"k": "base"})
    assert "k.record: rust='extended', the case matrix says 'base'" in messages and "k.record: py='extended', the case matrix says 'base'" in messages
    assert ve.compare_results({"c": _result()}, {"c": _result()}, records={}) != []  # a case the matrix does not list


def test_matrix_cases_missing_from_both_outputs_and_a_one_sided_flag_are_differences():
    assert ve.compare_results({}, {}, records={"gone": "extended"}) == ["gone: in the case matrix, missing from both outputs"]
    engine = _result(periodPartial={"annualReturns": {"2020": None}, "monthlyReturns": {"2020-01": True}})
    reference = _result(periodPartial={"annualReturns": {}, "monthlyReturns": {"2020-01": True}})
    assert ve.compare_results({"c": engine}, {"c": reference}, "rust", "py") == ["c.periodPartial.annualReturns.2020: rust=None py=None"]


# ------------------------------------------------------------------------------------------------------ the net's last gaps (#24)


def test_the_calculator_counts_the_calendar_days_from_the_trough_to_the_recovery_on_its_own():
    import numpy as np
    dates = ["2024-01-01", "2024-01-02", "2024-01-03", "2024-01-31", "2024-02-05", "2024-02-06"]
    stats = ve.drawdown_stats(dates, np.array([1.0, 2.0, 1.0, 1.5, 2.0, 3.0]), 0)
    assert (stats["mddTroughDate"], stats["mddRecoveryDate"]) == ("2024-01-03", "2024-02-05")
    assert stats["mddRecoveryDays"] == 33  # dates, not rows: the two sessions in between do not count
    unrecovered = ve.drawdown_stats(dates, np.array([1.0, 2.0, 1.0, 1.5, 1.5, 1.5]), 0)
    assert (unrecovered["mddRecoveryDate"], unrecovered["mddRecoveryDays"]) == (None, None)
    flat = ve.drawdown_stats(dates, np.array([1.0] * 6), 0)
    assert (flat["mdd"], flat["mddRecoveryDate"], flat["mddRecoveryDays"]) == (0.0, None, None)


def test_mdd_recovery_days_is_in_the_catalog_and_a_day_off_is_a_difference():
    assert ve.FIELD_CATALOG["mddRecoveryDays"] == "exact"
    engine = _result(mddRecoveryDate="2020-01-05", mddRecoveryDays=2)
    reference = _result(mddRecoveryDate="2020-01-05", mddRecoveryDays=2)
    assert ve.compare_results({"c": engine}, {"c": reference}, "rust", "py") == []
    engine["mddRecoveryDays"] = 3
    assert ve.compare_results({"c": engine}, {"c": reference}, "rust", "py") == ["c.mddRecoveryDays: rust=3 py=2"]
    del engine["mddRecoveryDays"]
    assert "c.mddRecoveryDays: required field missing from rust output" in ve.compare_results({"c": engine}, {"c": reference}, "rust", "py")


def test_the_rolling_window_is_compared_and_required():
    engine = _result(rolling={"3y": _series(755), "5y": _series(1260)})
    assert ve.compare_results({"c": engine}, {"c": _result()}, "rust", "py") == ["c.rolling.3y.window: rust=755 py=756"]
    engine = _result(rolling={"3y": {k: v for k, v in _series(756).items() if k != "window"}, "5y": _series(1260)})
    assert "c.rolling.3y.window: required field missing from rust output" in ve.compare_results({"c": engine}, {"c": _result()}, "rust", "py")


EVENT_CASE_DATES = ["2020-01-30", "2020-01-31", "2020-02-03"]


def _event_pair(korea: bool):
    extra = {"taxMode": "korea"} if korea else {}
    data = dataset(EVENT_CASE_DATES, {"A": [1.0, 0.0], "B": [-0.5, 0.0]})
    port = {"id": "p", "name": "p", "weights": {"A": 50, "B": 50}}
    case = {"id": "k", "portfolio": port, "options": options("2020-01-30", "2020-02-03", initialUsd=24000, rebalance=MONTHLY, taxRatePct=22, **extra), "record": "extended"}
    reference = ve.run_cases(data, [case])
    return json.loads(json.dumps(reference)), json.loads(json.dumps(reference))


def test_the_calculator_writes_every_field_of_an_event_and_they_are_independent_books():
    engine, reference = _event_pair(korea=False)
    event = reference["k"]["rebalances"][0]
    assert set(event) == set(ve.EVENT_FIELDS)
    assert event["dateIndex"] == 1 and event["date"] == "2020-01-31"
    assert event["preValue"] > 0 and sum(event["preWeights"]) == pytest.approx(1)
    assert event["postValue"] == pytest.approx(event["preValue"] - event["cost"] - event["tax"])
    assert event["turnover"] == pytest.approx(sum(abs(t) for t in event["trades"]))
    assert sum(event["preWeights"]) + event["preCashWeight"] == pytest.approx(1)
    assert sum(event["postWeights"]) == pytest.approx(1) and event["postCashWeight"] == 0
    assert event["realizedGainKrw"] is None and event["taxKrw"] is None  # present, null: the keys are required outside korea too
    assert ve.compare_results(engine, reference, "rust", "py") == []


@pytest.mark.parametrize("field, change", [
    ("dateIndex", 1), ("preCashWeight", 0.01), ("postCashWeight", 0.01), ("turnover", 1.0), ("preValue", 1.0), ("postValue", 1.0),
])
def test_each_event_number_is_compared(field, change):
    engine, reference = _event_pair(korea=False)
    engine["k"]["rebalances"][0][field] += change
    messages = ve.compare_results(engine, reference, "rust", "py")
    assert messages and all(f"rebalances[0].{field}:" in m for m in messages)


@pytest.mark.parametrize("field", ["preWeights", "postWeights"])
def test_each_event_weight_list_is_compared_entry_by_entry_and_by_length(field):
    engine, reference = _event_pair(korea=False)
    engine["k"]["rebalances"][0][field][0] += 0.01
    assert any(f"rebalances[0].{field}[0]:" in m for m in ve.compare_results(engine, reference, "rust", "py"))
    engine, reference = _event_pair(korea=False)
    engine["k"]["rebalances"][0][field].pop()
    assert any(f"rebalances[0].{field}:" in m and "1 values" in m for m in ve.compare_results(engine, reference, "rust", "py"))


def test_korea_gain_and_tax_dropped_from_one_side_or_both_are_differences():
    korea = {"k"}
    engine, reference = _event_pair(korea=True)
    assert all(isinstance(engine["k"]["rebalances"][0][f], float) or isinstance(engine["k"]["rebalances"][0][f], int) for f in ("realizedGainKrw", "taxKrw"))
    assert ve.compare_results(engine, reference, "rust", "py", korea_cases=korea) == []
    for field in ("realizedGainKrw", "taxKrw"):
        for sides in (("engine",), ("reference",), ("engine", "reference")):
            for how in ("missing", "null"):
                engine, reference = _event_pair(korea=True)
                for name, side in (("engine", engine), ("reference", reference)):
                    if name in sides:
                        if how == "missing":
                            del side["k"]["rebalances"][0][field]
                        else:
                            side["k"]["rebalances"][0][field] = None
                messages = ve.compare_results(engine, reference, "rust", "py", korea_cases=korea)
                assert messages, (field, sides, how)
    # Both sides dropping the estimate itself is a difference in a korea case too, and the keys outside korea must be null.
    engine, reference = _event_pair(korea=True)
    engine["k"]["taxEstimate"] = reference["k"]["taxEstimate"] = None
    assert any("taxEstimate: null in a korea case" in m for m in ve.compare_results(engine, reference, "rust", "py", korea_cases=korea))
    engine, reference = _event_pair(korea=False)
    for side in (engine, reference):
        side["k"]["rebalances"][0]["taxKrw"] = 5.0
    assert any("taxKrw: a number in a case that is not korea" in m for m in ve.compare_results(engine, reference, "rust", "py", korea_cases=korea - {"k"}))


def test_the_compare_command_reads_which_cases_are_korea_from_the_matrix(tmp_path, capsys):
    engine, reference = _event_pair(korea=True)
    for side in (engine, reference):
        side["k"]["rebalances"][0]["taxKrw"] = None
    matrix = tmp_path / "matrix.json"
    matrix.write_text(json.dumps({"cases": [{"id": "k", "record": "extended", "options": {"taxMode": "korea"}}]}))
    (tmp_path / "e.json").write_text(json.dumps({"results": engine}))
    (tmp_path / "r.json").write_text(json.dumps({"results": reference}))
    args = ["--compare", "--engine-output", str(tmp_path / "e.json"), "--output", str(tmp_path / "r.json"), "--cases", str(matrix)]
    assert ve.main(args) == 1 and "taxKrw" in capsys.readouterr().out
    matrix.write_text(json.dumps({"cases": [{"id": "k", "record": "extended", "options": {}}]}))
    assert ve.main(args) == 1  # not korea: the estimate and the gain are present where they must be null


def test_the_matrix_has_korea_cases_and_none_of_them_is_a_base_record():
    cases = ve.build_cases()
    korea = [c for c in cases if c["options"].get("taxMode") == "korea"]
    assert len(korea) >= 18 and all(c["record"] == "extended" for c in korea)


def test_recovery_days_exist_exactly_when_the_recovery_date_does():
    both_dropped = _result(mddRecoveryDate="2020-01-05", mddRecoveryDays=None)
    messages = ve.compare_results({"c": both_dropped}, {"c": json.loads(json.dumps(both_dropped))}, "rust", "py")
    assert len(messages) == 2 and all("c.mddRecoveryDays" in m for m in messages)
    stray = _result(mddRecoveryDate=None, mddRecoveryDays=3)
    assert ve.compare_results({"c": stray}, {"c": json.loads(json.dumps(stray))}, "rust", "py")


def test_compare_value_distinguishes_bool_from_number():
    assert ve.compare_value("c", "finalValue", False, 0)
    assert ve.compare_value("c", "finalValue", True, 1)
    assert not ve.compare_value("c", "finalValue", 0, 0.0)


def test_duplicate_by_year_rows_are_flagged_in_shape_differences():
    engine, reference = _event_pair(korea=True)
    bad_row = dict(engine["k"]["taxEstimate"]["byYear"][0], taxKrw=999999.0)
    engine["k"]["taxEstimate"]["byYear"].insert(0, bad_row)
    messages = ve.compare_results(engine, reference, "rust", "py")
    assert any("byYear" in m and "duplicate" in m for m in messages)


def test_matching_failure_missing_from_case_matrix_is_flagged():
    failure = {"status": "failure", "reason": "empty_range"}
    py_failure = {"status": "failure", "code": "empty_range", "reason": "empty"}
    messages = ve.compare_results({"ghost": failure}, {"ghost": py_failure}, "rust", "py", records={"known": "extended"})
    assert any("ghost: not in the case matrix" in m for m in messages)


def test_duplicate_case_ids_are_rejected(tmp_path, capsys):
    data = dataset(OK_DATES, {"A": [0.01, 0.01]})
    port = {"id": "p", "name": "p", "weights": {"A": 100}}
    case = {"id": "dup", "portfolio": port, "options": options(OK_DATES[0], OK_DATES[-1]), "record": "extended"}
    with pytest.raises(ValueError, match="duplicate"):
        ve.run_cases(data, [case, dict(case)])
    matrix = tmp_path / "matrix.json"
    matrix.write_text(json.dumps({"cases": [{"id": "dup", "record": "extended"}, {"id": "dup", "record": "extended"}]}))
    (tmp_path / "e.json").write_text(json.dumps({"results": {"dup": _result()}}))
    (tmp_path / "r.json").write_text(json.dumps({"results": {"dup": _result()}}))
    assert ve.compare_files(tmp_path / "e.json", tmp_path / "r.json", cases_path=matrix) == 1
    assert "duplicate" in capsys.readouterr().out
