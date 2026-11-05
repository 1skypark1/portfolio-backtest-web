"""Hand-calculated fixtures for the reference calculator. The arithmetic is in the comments, not in the calculator."""
from __future__ import annotations

import json
import math
import statistics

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


def _result(**overrides):
    base = {
        "correlationMonths": 1, "correlation": {"A|B": 0.2}, "reliabilityByLevel": {"ACTUAL_ETF": 1.0},
        "status": "ok", "start": "2020-01-02", "end": "2020-01-03", "finalValue": 110.0, "twrEnd": 1.1, "cagr": 0.5,
        "volatility": 0.2, "mdd": -0.1, "mddTroughDate": "2020-01-03", "mddPeakDate": "2020-01-02", "mddRecoveryDate": None,
        "sharpe": 1.0, "sortino": 1.5, "calmar": 5.0, "tradeCount": 3, "totalCost": 0.0, "totalTax": 0.0,
        "annualReturns": {"2020": 0.1}, "monthlyReturns": {"2020-01": 0.1}, "mwr": 0.5, "invested": 100.0,
        "longestLosingMonths": 0, "contributionUsd": {"SPY": 10.0},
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


def test_compare_command_exit_codes(tmp_path, capsys):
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


def test_compare_command_labels_and_alias(tmp_path, capsys):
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


def test_compare_defaults_to_the_rust_output(tmp_path, monkeypatch, capsys):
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
    assert ve.OUTPUT_RUST_PATH.name == "engine_output_rust.json"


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
    case = {"id": "c", "portfolio": portfolio(A=60, B=40), "options": options(LEDGER_DATES[0], LEDGER_DATES[-1], rebalance=MONTHLY, feeBps=100, taxRatePct=22)}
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
    case = {"id": "c", "portfolio": portfolio(A=60, B=40), "options": options(LEDGER_DATES[0], LEDGER_DATES[-1], rebalance=MONTHLY, feeBps=100, taxRatePct=22)}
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
