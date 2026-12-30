"""The independent forecast calculator (scripts/verify_forecast.py, CONTRACT 10) against the hand-derived goldens."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import numpy as np
import pytest

from scripts.verify_forecast import build_context, build_material, compare_results, differences, draw, run_cases, run_forecast, simulate, simulate_path

VECTORS = sorted((Path(__file__).resolve().parent.parent / "vectors" / "forecast").glob("*.json"))


@pytest.mark.parametrize("file", VECTORS, ids=lambda file: file.stem)
def test_golden_vector(file: Path) -> None:
    vector = json.loads(file.read_text(encoding="utf-8"))
    actual = run_forecast(vector["dataset"], vector["plan"], vector["options"])
    assert differences(vector["expected"], actual) == []


# ---------------------------------------------------------------- 10.5 draws


def test_draws_match_the_table_in_the_contract() -> None:
    table = {(0, 0): (253, 2, 3), (0, 1): (301, 2, 4), (0, 2): (228, 2, 3), (1, 0): (61, 0, 0), (4999, 0): (283, 2, 4)}
    for (path, block), expected in table.items():
        assert tuple(draw(20261224, path, block, n) for n in (322, 3, 5)) == expected
    assert draw(0, 0, 0, 1 << 64) == 0xE220A8397B1DCDAF


# ---------------------------------------------------------------- synthetic inputs


def synthetic_dataset(months: int = 14, seed: int = 3, daily: int = 3) -> dict:
    """A few rows a month from 2000-01, two ETFs and SGOV with random returns, a moving exchange rate."""
    random = np.random.default_rng(seed)
    dates = [f"{2000 + m // 12:04d}-{m % 12 + 1:02d}-{day:02d}" for m in range(months) for day in range(3, 3 + daily)]
    segments = [{"start": dates[0], "end": dates[-1], "level": "ACTUAL_ETF", "sourceId": "s", "sourceLabel": "s"}]

    def series(spread: float) -> dict:
        returns = [None, *(round(float(x), 8) for x in random.normal(0.002, spread, len(dates) - 1))]
        return {"returns": returns, "distributions": {"i": [], "y": []}, "segments": segments, "actualFrom": dates[0]}

    return {
        "schemaVersion": 1,
        "generatedAt": "test",
        "dates": dates,
        "assets": {"A": series(0.05), "B": series(0.02), "SGOV": series(0.0001)},
        "riskFree": {"returns": [None] + [0] * (len(dates) - 1), "sourceId": "r", "sourceLabel": "r"},
        "fx": {"usdkrw": [round(float(x), 2) for x in 1200 * np.exp(np.cumsum(random.normal(0, 0.01, len(dates))))], "sourceLabel": "f"},
        "cpi": {"months": ["2000-01"], "values": [100], "sourceLabel": "c", "seasonallyAdjusted": True},
    }


def life_plan(**changes) -> dict:
    plan = {
        "kind": "life-plan",
        "schemaVersion": 1,
        "asOf": "2026-12",
        "currentAge": 40,
        "currentAgeMonths": 5,
        "endAge": 45,
        "retirementAge": 43,
        "inflationPct": 2,
        "returnAdjustPct": 1,
        "successThresholdPct": 90,
        "fiMultiple": 25,
        "cash": {"amountKrw": 3_000_000, "annualRatePct": 2.5},
        "assets": [
            {
                "id": "etf",
                "name": "ETF",
                "kind": "investment",
                "amountKrw": 40_000_000,
                "growth": {"kind": "portfolio", "weights": {"A": 50, "B": 30, "SGOV": 20}, "rebalance": {"kind": "none"}},
            }
        ],
        "monthlyInvestment": {"amountKrw": 700_000},
        "incomes": [{"id": "w", "name": "w", "kind": "work", "monthlyKrw": 1_000_000}],
        "expenses": [{"id": "l", "name": "l", "monthlyKrw": 2_200_000, "from": "retirement"}],
    }
    plan.update(changes)
    return plan


def with_growth(plan: dict, rebalance: dict, bounds: dict | None = None) -> dict:
    plan = copy.deepcopy(plan)
    growth = plan["assets"][0]["growth"]
    growth["rebalance"] = rebalance
    if bounds is not None:
        growth["bounds"] = bounds
    return plan


def run_ok(dataset: dict, plan: dict, **options) -> dict:
    result = run_forecast(dataset, plan, {"paths": 40, "seed": 11, **options})
    assert result["status"] == "ok", result
    return result


# ---------------------------------------------------------------- the vector walk against the path-by-path walk

RULES = [
    ({"kind": "none"}, None),
    ({"kind": "calendar", "period": "monthly"}, None),
    ({"kind": "calendar", "period": "semiannual"}, None),
    ({"kind": "calendar", "period": "annual"}, None),
    ({"kind": "interval", "months": 5}, None),
    ({"kind": "band", "bandPct": 3, "policy": "full"}, None),
    ({"kind": "band", "bandPct": 3, "policy": "partial"}, None),
    ({"kind": "band", "bandPct": 0, "policy": "partial"}, None),
    ({"kind": "band", "bandPct": 30, "policy": "partial"}, {"A": {"maxPct": 52}, "B": {"minPct": 29}}),
    ({"kind": "composite", "bandPct": 4, "policy": "partial"}, None),
]


@pytest.mark.parametrize("rule,bounds", RULES, ids=lambda value: json.dumps(value))
def test_every_path_and_step_matches_the_path_by_path_walk(rule: dict, bounds: dict | None) -> None:
    # Large spending after retirement makes some paths sell everything and fail, so steps 5 and 6 are walked too.
    plan = with_growth(life_plan(expenses=[{"id": "l", "name": "l", "monthlyKrw": 3_600_000, "from": "retirement"}]), rule, bounds)
    dataset = synthetic_dataset()
    options = {"paths": 40, "seed": 11}
    ctx = build_context(plan, options, build_material(dataset, plan))
    states = list(simulate(ctx, plan["returnAdjustPct"]))
    failed = 0
    for path in range(ctx.paths):
        for together, alone in zip(states, simulate_path(ctx, path, plan["returnAdjustPct"]), strict=True):
            assert together.cash[path] == pytest.approx(alone.cash, rel=1e-12, abs=1e-6)
            assert list(together.holdings[0][path]) == pytest.approx(alone.holdings[0], rel=1e-12, abs=1e-6)
            assert together.principal[0][path] == pytest.approx(alone.principal[0], rel=1e-12, abs=1e-6)
            assert together.failed_step[path] == alone.failed_step
        failed += alone.failed_step > 0
    assert 0 < failed < ctx.paths


def several_items() -> list[dict]:
    """Two investments and two pensions, one of them locked until near the end, with both kinds of contribution."""
    def portfolio(weights: dict, rule: dict) -> dict:
        return {"kind": "portfolio", "weights": weights, "rebalance": rule}

    def paid(monthly: int, source: str) -> dict:
        return {"monthlyKrw": monthly, "source": source}

    return [
        {"id": "late", "name": "late", "kind": "pension", "amountKrw": 15_000_000, "accessAge": 44,
         "growth": portfolio({"A": 40, "B": 60}, {"kind": "band", "bandPct": 3, "policy": "partial"}),
         "contribution": paid(100_000, "household")},
        {"id": "etf", "name": "etf", "kind": "investment", "amountKrw": 25_000_000,
         "growth": portfolio({"A": 70, "SGOV": 30}, {"kind": "calendar", "period": "annual"})},
        {"id": "open", "name": "open", "kind": "pension", "amountKrw": 5_000_000, "accessAge": 40,
         "growth": {"kind": "fixed", "annualRatePct": 3}, "contribution": paid(150_000, "employer")},
        {"id": "one", "name": "one", "kind": "investment", "amountKrw": 5_000_000,
         "growth": {"kind": "proxy", "assetId": "B"}},
    ]


def test_several_items_match_the_path_by_path_walk() -> None:
    plan = life_plan(assets=several_items(), surplusAssetId="one",
                     expenses=[{"id": "l", "name": "l", "monthlyKrw": 4_100_000, "from": "retirement"}])
    dataset = synthetic_dataset()
    ctx = build_context(plan, {"paths": 40, "seed": 11}, build_material(dataset, plan))
    states = list(simulate(ctx, plan["returnAdjustPct"]))
    failed = 0
    for path in range(ctx.paths):
        for together, alone in zip(states, simulate_path(ctx, path, plan["returnAdjustPct"]), strict=True):
            assert together.cash[path] == pytest.approx(alone.cash, rel=1e-12, abs=1e-6)
            for i in range(len(ctx.items)):
                assert list(together.holdings[i][path]) == pytest.approx(alone.holdings[i], rel=1e-12, abs=1e-6)
                assert together.principal[i][path] == pytest.approx(alone.principal[i], rel=1e-12, abs=1e-6)
            assert together.failed_step[path] == alone.failed_step
        failed += alone.failed_step > 0
    assert 0 < failed < ctx.paths


def test_a_proxy_is_the_same_numbers_as_that_etf_alone() -> None:
    plan = life_plan()
    plan["assets"][0]["growth"] = {"kind": "portfolio", "weights": {"A": 100}, "rebalance": {"kind": "none"}}
    proxied = copy.deepcopy(plan)
    proxied["assets"][0]["growth"] = {"kind": "proxy", "assetId": "A"}
    dataset = synthetic_dataset()
    whole, proxy = run_ok(dataset, plan, tracePaths=[0]), run_ok(dataset, proxied, tracePaths=[0])
    assert whole["base"]["main"] == proxy["base"]["main"] and whole["base"]["lowered"] == proxy["base"]["lowered"]
    codes = [{warning["code"] for warning in result["base"]["warnings"]} for result in (whole, proxy)]
    assert codes[1] == codes[0] | {"proxy_asset"}


def test_money_adds_up_with_several_items() -> None:
    # A flat market, no interest: what the items and cash gain is what came in, less what went out, plus the employer's money.
    dataset = synthetic_dataset()
    for series in dataset["assets"].values():
        series["returns"] = [None] + [0] * (len(dataset["dates"]) - 1)
    dataset["fx"]["usdkrw"] = [1200] * len(dataset["dates"])
    items = several_items()
    items[2]["growth"] = {"kind": "fixed", "annualRatePct": 0}
    plan = life_plan(assets=items, inflationPct=0, returnAdjustPct=0, cash={"amountKrw": 3_000_000, "annualRatePct": 0})
    steps = run_ok(dataset, plan, tracePaths=[0])["base"]["main"]["traces"][0]["steps"]
    assert len(steps) >= 2
    for before, after in zip(steps, steps[1:]):
        if after["netWorthKrw"] == 0:
            break
        employer = 150_000 if after["step"] < 32 else 0  # retirement at 43 is step 32
        assert after["netWorthKrw"] - before["netWorthKrw"] == pytest.approx(
            after["inflowKrw"] - after["outflowKrw"] + employer, abs=0.01)


# ---------------------------------------------------------------- 10.6, 10.10 edges the goldens leave out


def test_adding_paths_or_years_keeps_what_was_there() -> None:
    dataset, plan = synthetic_dataset(), with_growth(life_plan(), {"kind": "band", "bandPct": 3, "policy": "full"})
    short = run_ok(dataset, plan, tracePaths=[0, 1])
    more_paths = run_ok(dataset, plan, paths=90, tracePaths=[0, 1])
    longer = run_ok(dataset, {**plan, "endAge": 47}, tracePaths=[0, 1])
    for trace, same, extended in zip(short["base"]["main"]["traces"], more_paths["base"]["main"]["traces"], longer["base"]["main"]["traces"], strict=True):
        assert same == trace
        assert extended["steps"][: len(trace["steps"])] == trace["steps"]


def test_money_adds_up_at_every_step() -> None:
    # A flat market and no interest: what cash and assets gain is exactly what came in less what went out (10.17 3).
    dataset = synthetic_dataset()
    for series in dataset["assets"].values():
        series["returns"] = [None] + [0] * (len(dataset["dates"]) - 1)
    dataset["fx"]["usdkrw"] = [1200] * len(dataset["dates"])
    plan = life_plan(returnAdjustPct=0, cash={"amountKrw": 3_000_000, "annualRatePct": 0})
    steps = run_ok(dataset, plan, tracePaths=[0])["base"]["main"]["traces"][0]["steps"]
    assert len(steps) >= 2
    for before, after in zip(steps, steps[1:]):
        if after["netWorthKrw"] == 0:
            break
        assert after["netWorthKrw"] - before["netWorthKrw"] == pytest.approx(after["inflowKrw"] - after["outflowKrw"], abs=0.01)


def test_no_investment_item_keeps_everything_in_cash() -> None:
    dataset = synthetic_dataset()
    # The exchange rate is not looked at when the plan uses no asset (10.5).
    dataset["fx"]["usdkrw"] = [None] * len(dataset["dates"])
    plan = life_plan(assets=[], inflationPct=0, cash={"amountKrw": 500, "annualRatePct": 0}, expenses=[])
    plan["incomes"][0]["monthlyKrw"] = 100
    result = run_ok(dataset, plan, tracePaths=[0])
    last = result["base"]["main"]["rows"][-1]
    # Retirement at 43 is step 32, so the salary lands on steps 1..31.
    assert last["spendableKrw"]["p50"] == 500 + 31 * 100
    assert last["investmentKrw"]["p95"] == 0 and last["principalKrw"]["p95"] == 0
    assert result["base"]["main"]["traces"][0]["steps"][1]["assetsKrw"] == []


def test_the_result_has_no_key_a_later_ticket_opens() -> None:
    result = run_ok(synthetic_dataset(), life_plan())
    assert result["scenarios"] == []
    assert set(result["base"]) == {"status", "scenarioId", "main", "lowered", "warnings"}
    keys = {"success", "purchaseShortfallPaths", "rows", "fi"}
    assert set(result["base"]["main"]) == keys and result["base"]["main"]["purchaseShortfallPaths"] == 0
    assert set(run_ok(synthetic_dataset(), life_plan(), retirementSearch=False)["base"]["main"]) == keys
    searched = run_ok(synthetic_dataset(), life_plan(), retirementSearch=True)["base"]
    assert set(searched["main"]) == set(searched["lowered"]) == keys | {"retirement"}


def test_lowered_is_two_points_below_the_entered_adjustment() -> None:
    dataset, plan = synthetic_dataset(), life_plan()
    assert run_ok(dataset, plan)["base"]["lowered"] == run_ok(dataset, {**plan, "returnAdjustPct": -1})["base"]["main"]


@pytest.mark.parametrize("rule,bounds,codes", [
    ({"kind": "none"}, {}, {"short_history"}),
    ({"kind": "none"}, {"A": {}}, {"short_history"}),
    ({"kind": "calendar", "period": "annual"}, {"A": {"maxPct": 60}}, {"short_history", "bounds_unused"}),
    ({"kind": "composite", "bandPct": 5, "policy": "full"}, {"A": {"maxPct": 60}}, {"short_history", "composite_month_end"}),
])
def test_warnings(rule: dict, bounds: dict, codes: set[str]) -> None:
    result = run_ok(synthetic_dataset(), with_growth(life_plan(), rule, bounds))
    assert {warning["code"] for warning in result["base"]["warnings"]} == codes


def test_an_overflowing_result_is_a_failure() -> None:
    dataset = synthetic_dataset()
    dataset["assets"]["A"]["returns"] = [None] + [1e200] * (len(dataset["dates"]) - 1)
    result = run_forecast(dataset, life_plan(), {"paths": 2, "seed": 1})
    assert (result["status"], result["reason"], result["path"]) == ("failure", "non_finite_result", None)


def test_gaps_list_assets_in_plan_order_then_the_exchange_rate() -> None:
    dataset = synthetic_dataset()
    for i in (4, 5, 6, 10):
        dataset["assets"]["B"]["returns"][i] = None
    dataset["assets"]["A"]["returns"][7] = None
    dataset["fx"]["usdkrw"][2] = None  # the month end before the first material month
    result = run_forecast(dataset, life_plan(), {"paths": 2, "seed": 1})
    dates = dataset["dates"]
    assert result["reason"] == "null_gap"
    assert [(g["id"], g["start"], g["end"], g["days"]) for g in result["gaps"]] == [
        ("A", dates[7], dates[7], 1),
        ("B", dates[4], dates[6], 3),
        ("B", dates[10], dates[10], 1),
        ("usdkrw", dates[2], dates[2], 1),
    ]


# ---------------------------------------------------------------- 10.7 taxes


def with_distributions(dataset: dict) -> dict:
    """A distribution every third row on every ETF, one of them negative."""
    for k, series in enumerate(dataset["assets"].values()):
        rows = list(range(2 + k, len(dataset["dates"]), 3))
        series["distributions"] = {"i": rows, "y": [-0.004 if n % 7 == 3 else 0.012 + 0.003 * k for n in range(len(rows))]}
    return dataset


TAXES = {"capitalGainsPct": 22, "deductionKrw": 300_000, "withholdingPct": 15, "pensionPct": 5.5}


def taxed_plan(**changes) -> dict:
    """Several items with bases above and below the value, contributions, and spending that sells and sometimes fails."""
    items = several_items()
    items[1]["growth"]["rebalance"] = {"kind": "calendar", "period": "monthly"}
    items[1]["costBasisKrw"] = 14_000_000
    items[3]["costBasisKrw"] = 7_000_000
    items.append({"id": "band", "name": "band", "kind": "investment", "amountKrw": 12_000_000,
                  "growth": {"kind": "portfolio", "weights": {"A": 50, "B": 30, "SGOV": 20},
                             "rebalance": {"kind": "band", "bandPct": 3, "policy": "partial"}}})
    plan = life_plan(assets=items, surplusAssetId="one", tax=dict(TAXES),
                     expenses=[{"id": "l", "name": "l", "monthlyKrw": 4_200_000, "from": "retirement"}])
    plan.update(changes)
    return plan


@pytest.mark.parametrize("rule,bounds", RULES, ids=lambda value: json.dumps(value))
def test_taxed_paths_match_the_path_by_path_walk(rule: dict, bounds: dict | None) -> None:
    # The two walks solve the two equations of 10.7 differently (bisection against the straight pieces).
    plan = taxed_plan()
    growth = plan["assets"][4]["growth"]
    growth["weights"], growth["rebalance"] = {"A": 50, "B": 30, "SGOV": 20}, rule
    if bounds is not None:
        growth["bounds"] = bounds
    dataset = with_distributions(synthetic_dataset())
    ctx = build_context(plan, {"paths": 40, "seed": 11}, build_material(dataset, plan))
    states = list(simulate(ctx, plan["returnAdjustPct"]))
    failed, kinds = 0, np.zeros(3)
    for path in range(ctx.paths):
        for together, alone in zip(states, simulate_path(ctx, path, plan["returnAdjustPct"]), strict=True):
            assert together.cash[path] == pytest.approx(alone.cash, rel=1e-11, abs=1e-5)
            for i in range(len(ctx.items)):
                assert list(together.holdings[i][path]) == pytest.approx(alone.holdings[i], rel=1e-11, abs=1e-5)
                assert together.principal[i][path] == pytest.approx(alone.principal[i], rel=1e-11, abs=1e-5)
            assert list(together.paid[:, path]) == pytest.approx(alone.paid, rel=1e-9, abs=1e-5)
            assert together.failed_step[path] == alone.failed_step
            kinds += np.abs(alone.paid) > 0
        failed += alone.failed_step > 0
    assert 0 < failed < ctx.paths
    assert all(kinds > 0)


def test_money_adds_up_with_tax() -> None:
    # 10.17 3 on a flat market: what cash and items gain is what came in, less what went out, plus the employer's money, less tax.
    dataset = with_distributions(synthetic_dataset())
    for series in dataset["assets"].values():
        series["returns"] = [None] + [0] * (len(dataset["dates"]) - 1)
    dataset["fx"]["usdkrw"] = [1200] * len(dataset["dates"])
    plan = taxed_plan(inflationPct=0, returnAdjustPct=0, cash={"amountKrw": 3_000_000, "annualRatePct": 0})
    plan["assets"][2]["growth"] = {"kind": "fixed", "annualRatePct": 0}
    steps = run_ok(dataset, plan, tracePaths=[0])["base"]["main"]["traces"][0]["steps"]
    taxed = 0
    for before, after in zip(steps, steps[1:]):
        if after["netWorthKrw"] == 0:
            break
        employer = 150_000 if after["step"] < 32 else 0
        assert after["netWorthKrw"] - before["netWorthKrw"] == pytest.approx(
            after["inflowKrw"] - after["outflowKrw"] + employer - after["taxKrw"], abs=0.02)
        taxed += after["taxKrw"] != 0
    assert taxed > 10


def test_zero_rates_move_no_money() -> None:
    # 10.17 7
    dataset = with_distributions(synthetic_dataset())
    zero = {"capitalGainsPct": 0, "deductionKrw": 0, "withholdingPct": 0, "pensionPct": 0}
    untaxed = taxed_plan()
    del untaxed["tax"]
    plain = run_ok(dataset, untaxed, tracePaths=[0, 1, 2])
    nothing = run_ok(dataset, taxed_plan(tax=zero), tracePaths=[0, 1, 2])
    for name in ("main", "lowered"):
        run_ = nothing["base"][name]
        assert all(value == 0 for side in run_.pop("tax").values() for kind in side.values() for value in kind.values())
        assert differences(plain["base"][name], run_, subset=False) == []


def test_tax_is_reported_only_with_tax_settings() -> None:
    dataset = with_distributions(synthetic_dataset())
    assert "tax" not in run_ok(dataset, life_plan())["base"]["main"]
    result = run_ok(dataset, life_plan(tax=dict(TAXES)))["base"]
    for name in ("main", "lowered"):
        assert set(result[name]["tax"]) == {"nominal", "real"}
        assert set(result[name]["tax"]["real"]) == {"withholdingKrw", "capitalGainsTaxKrw", "pensionTaxKrw", "totalKrw"}
    # without tax settings the distributions are already inside the total return and nothing else changes
    untouched = run_ok(synthetic_dataset(), life_plan(), tracePaths=[0])
    assert run_ok(dataset, life_plan(), tracePaths=[0]) == untouched


def test_the_paid_tax_of_one_path_is_the_sum_of_its_trace() -> None:
    dataset = with_distributions(synthetic_dataset())
    plan = taxed_plan()
    run_ = run_ok(dataset, plan, paths=1, tracePaths=[0])["base"]["main"]
    steps = run_["traces"][0]["steps"]
    assert run_["tax"]["nominal"]["totalKrw"]["p50"] == pytest.approx(sum(step["taxKrw"] for step in steps), abs=0.01)
    level = 1 + plan["inflationPct"] / 100
    assert run_["tax"]["real"]["totalKrw"]["p50"] == pytest.approx(
        sum(step["taxKrw"] / level ** (step["step"] / 12) for step in steps), abs=0.01)


# ---------------------------------------------------------------- 10.12 retirement search, 10.13 financial independence


def searched_plan(**changes) -> dict:
    """A plan whose candidate ages end both ways: some paths of some candidates run out of money."""
    plan = life_plan(expenses=[{"id": "l", "name": "l", "monthlyKrw": 900_000},
                               {"id": "r", "name": "r", "monthlyKrw": 500_000, "from": "retirement"}])
    plan["incomes"][0]["monthlyKrw"] = 2_000_000
    plan["assets"].append({"id": "irp", "name": "irp", "kind": "pension", "amountKrw": 10_000_000, "accessAge": 44,
                           "growth": {"kind": "proxy", "assetId": "B"},
                           "contribution": {"monthlyKrw": 200_000, "source": "employer"}})
    plan.update(changes)
    return plan


@pytest.mark.parametrize("threshold", [25, 62.5, 100])
def test_each_candidate_is_the_run_of_that_retirement_age(threshold: float) -> None:
    dataset, plan = synthetic_dataset(), searched_plan(successThresholdPct=threshold)
    result = run_ok(dataset, plan, retirementSearch=True)
    mixed = 0
    for name in ("main", "lowered"):
        search = result["base"][name]["retirement"]
        assert search["thresholdPct"] == threshold
        assert [entry["age"] for entry in search["byAge"]] == [40, 41, 42, 43, 44]  # currentAge .. endAge - 1
        for entry in search["byAge"]:
            alone = run_ok(dataset, {**plan, "retirementAge": entry["age"]})["base"][name]
            assert entry["success"] == alone["success"]
            mixed += 0 < entry["success"]["successes"] < 40
        enough = [e["age"] for e in search["byAge"] if e["success"]["successes"] * 100 >= threshold * 40]
        assert search["earliestAge"] == (enough[0] if enough else None)
    assert mixed > 0


def test_the_search_leaves_the_rest_of_the_result_as_it_was() -> None:
    dataset, plan = synthetic_dataset(), searched_plan()
    plain = run_ok(dataset, plan, tracePaths=[0, 3])
    searched = run_ok(dataset, plan, tracePaths=[0, 3], retirementSearch=True)
    for name in ("main", "lowered"):
        del searched["base"][name]["retirement"]
    assert searched == plain
    # The plan's own retirement age is one of the candidates it replaces, so it does not change the answer.
    other = run_ok(dataset, {**plan, "retirementAge": 45}, retirementSearch=True)
    assert other["base"]["main"]["retirement"] == run_ok(dataset, plan, retirementSearch=True)["base"]["main"]["retirement"]


@pytest.mark.parametrize("multiple,reaching", [(2.5, 40), (3, 31), (6, 0)])
def test_independence_matches_the_path_by_path_walk(multiple: float, reaching: int) -> None:
    dataset = synthetic_dataset()
    plan = searched_plan(fiMultiple=multiple, endAge=47, expenses=[
        {"id": "l", "name": "l", "monthlyKrw": 900_000},
        {"id": "r", "name": "r", "monthlyKrw": 500_000, "from": "retirement"},
        {"id": "s", "name": "s", "monthlyKrw": 700_000, "to": "retirement"},
        {"id": "c", "name": "c", "monthlyKrw": 400_000, "from": 42, "to": 44, "growthPct": 9},
    ])
    result = run_ok(dataset, plan)
    ctx = build_context(plan, {"paths": 40, "seed": 11}, build_material(dataset, plan))

    def spending(t: int) -> float:
        """U(t+1) of this plan, written out: step t+1 with the retirement at point t."""
        step = t + 1
        age_42, age_44 = 12 * 42 - ctx.m0 + 1, 12 * 44 - ctx.m0 + 1
        level = (1 + plan["inflationPct"] / 100) ** (step / 12)
        total = 900_000 * level + 500_000 * level
        return total + (400_000 * 1.09 ** (step / 12) if age_42 <= step < age_44 else 0)

    for name, adjust in (("main", 1), ("lowered", -1)):
        first = []
        for path in range(ctx.paths):
            for state in simulate_path(ctx, path, adjust):
                invested = sum(state.holdings[0])  # the only investment item
                if state.step < ctx.horizon and not state.failed_step and invested >= multiple * 12 * spending(state.step) * (1 - 1e-12):
                    first.append(state.step)
                    break
        fi = result["base"][name]["fi"]
        assert fi["multiple"] == multiple and fi["reachedPaths"] == len(first)
        for percent in (25, 50, 75):
            expected = next((t for t in sorted(first) if sum(x <= t for x in first) * 100 >= percent * ctx.paths), None)
            assert fi[f"p{percent}Step"] == expected
    assert result["base"]["main"]["fi"]["reachedPaths"] == reaching


# ---------------------------------------------------------------- 10.14 cash flow


def test_the_cash_flow_adds_its_two_keys_and_leaves_the_rest() -> None:
    dataset = with_distributions(synthetic_dataset())
    plan = taxed_plan()
    plain = run_ok(dataset, plan, tracePaths=[0])
    assert run_ok(dataset, plan, tracePaths=[0], cashflow=False) == plain
    asked = run_ok(dataset, plan, tracePaths=[0], cashflow=True)
    assert len(asked["base"].pop("next12")) == 12
    for name in ("main", "lowered"):
        assert sum(row["months"] for row in asked["base"][name].pop("years")) == 12 * 45 - (12 * 40 + 5)
    assert asked == plain


@pytest.mark.parametrize("tax", [True, False], ids=["taxed", "untaxed"])
def test_the_flows_of_every_path_match_the_path_by_path_walk(tax: bool) -> None:
    plan = taxed_plan()
    if not tax:
        del plan["tax"]
    dataset = with_distributions(synthetic_dataset())
    ctx = build_context(plan, {"paths": 40, "seed": 11, "cashflow": True}, build_material(dataset, plan))
    states = list(simulate(ctx, plan["returnAdjustPct"]))
    seen = np.zeros(2)
    for path in range(ctx.paths):
        for together, alone in zip(states, simulate_path(ctx, path, plan["returnAdjustPct"]), strict=True):
            assert list(together.flows[:, path]) == pytest.approx(alone.flows, rel=1e-9, abs=1e-5)
            seen += np.abs(alone.flows) > 0
    assert all(seen > 0)


def test_the_years_of_one_path_are_the_sums_of_its_walk() -> None:
    dataset = with_distributions(synthetic_dataset())
    plan = taxed_plan(asOf="2027-05")
    run_ = run_ok(dataset, plan, paths=1, cashflow=True)["base"]["main"]
    ctx = build_context(plan, {"paths": 1, "seed": 11, "cashflow": True}, build_material(dataset, plan))
    expected: dict[int, list[float]] = {}
    for state in simulate_path(ctx, 0, plan["returnAdjustPct"]):
        if state.step == 0:
            continue
        total = expected.setdefault((ctx.as_of + state.step) // 12, [0.0] * 6)
        for k, value in enumerate((state.flows[0], state.flows[1], sum(state.paid))):
            total[k] += value
            total[3 + k] += value / ctx.price[state.step]
    assert [row["year"] for row in run_["years"]] == list(expected)
    assert [row["months"] for row in run_["years"]][0] == 7  # June to December 2027
    for row in run_["years"]:
        got = [row[side][key] for side in ("nominal", "real") for key in ("dividendKrw", "withdrawalKrw", "taxKrw")]
        assert got == pytest.approx(expected[row["year"]], rel=1e-9, abs=1e-5)


# ---------------------------------------------------------------- 10.8 crashes, 10.10 scenarios


def long_dataset() -> dict:
    """2000-01 to 2003-04, so that the dotcom months are in the material."""
    return with_distributions(synthetic_dataset(months=40))


@pytest.mark.parametrize("crash", [
    {"kind": "historical", "at": 41, "episode": "dotcom", "fx": "actual"},
    {"kind": "historical", "at": "retirement", "episode": "dotcom", "fx": "flat"},
    {"kind": "custom", "at": 42, "dropPct": 60, "months": 7},
], ids=["actual", "flat", "custom"])
def test_crashed_paths_match_the_path_by_path_walk(crash: dict) -> None:
    plan = {**taxed_plan(), "crash": crash}  # as a plan with a scenario's changes laid over it
    dataset = long_dataset()
    ctx = build_context(plan, {"paths": 40, "seed": 11, "cashflow": True}, build_material(dataset, plan))
    states = list(simulate(ctx, plan["returnAdjustPct"]))
    for path in range(ctx.paths):
        for together, alone in zip(states, simulate_path(ctx, path, plan["returnAdjustPct"]), strict=True):
            assert together.cash[path] == pytest.approx(alone.cash, rel=1e-11, abs=1e-5)
            for i in range(len(ctx.items)):
                assert list(together.holdings[i][path]) == pytest.approx(alone.holdings[i], rel=1e-11, abs=1e-5)
            assert list(together.paid[:, path]) == pytest.approx(alone.paid, rel=1e-9, abs=1e-5)
            assert list(together.flows[:, path]) == pytest.approx(alone.flows, rel=1e-9, abs=1e-5)
            assert together.failed_step[path] == alone.failed_step


def test_a_scenario_has_its_keys_and_only_a_historical_one_has_a_crash() -> None:
    scenarios = [
        {"id": "same", "name": "same", "changes": {}},
        {"id": "own", "name": "own", "changes": {"crash": {"kind": "custom", "at": 41, "dropPct": 30, "months": 2}}},
        {"id": "past", "name": "past", "changes": {"crash": {"kind": "historical", "at": 41, "episode": "dotcom", "fx": "flat"}}},
    ]
    plan = taxed_plan(scenarios=scenarios)
    dataset = long_dataset()
    same, own = run_ok(dataset, plan, scenarioIds=["same", "own"], tracePaths=[0], cashflow=True)["scenarios"]
    result = run_ok(dataset, plan, scenarioIds=["past"], tracePaths=[0], cashflow=True)
    past = result["scenarios"][0]
    keys = {"status", "scenarioId", "main", "lowered", "warnings", "next12"}
    assert set(same) == set(own) == keys and set(past) == keys | {"crash"} and set(result["base"]) == keys
    # 10.17 2: without changes it is the base plan to the bit.
    assert same == {**result["base"], "scenarioId": "same"}
    assert past["next12"] == result["base"]["next12"]


# ---------------------------------------------------------------- 10.9 housing


def moving_plan(**changes) -> dict:
    """Every kind of stay and every kind of move inside five years: a renewal, a purchase, a sale, a sale into a purchase."""
    stays = [
        {"kind": "jeonse", "depositKrw": 5_000_000, "monthlyRentKrw": 0, "growthPct": 9},
        {"kind": "own", "from": 43, "priceKrw": 30_000_000, "acquisitionCostPct": 3, "holdingCostPct": 1.2,
         "loan": {"amountKrw": 15_000_000, "annualRatePct": 4.5, "months": 30}},
        {"kind": "own", "from": 44, "priceKrw": 40_000_000, "priceGrowthPct": -4, "acquisitionCostPct": 1, "holdingCostPct": 0.5},
    ]
    return taxed_plan(housing={"stays": stays}, **changes)


def test_the_housing_walk_matches_the_path_by_path_walk() -> None:
    plan = moving_plan()
    dataset = with_distributions(synthetic_dataset())
    ctx = build_context(plan, {"paths": 40, "seed": 11, "cashflow": True}, build_material(dataset, plan))
    states = list(simulate(ctx, plan["returnAdjustPct"]))
    for path in range(ctx.paths):
        for together, alone in zip(states, simulate_path(ctx, path, plan["returnAdjustPct"]), strict=True):
            assert together.cash[path] == pytest.approx(alone.cash, rel=1e-11, abs=1e-5)
            for i in range(len(ctx.items)):
                assert list(together.holdings[i][path]) == pytest.approx(alone.holdings[i], rel=1e-11, abs=1e-5)
            assert together.failed_step[path] == alone.failed_step
    assert ctx.housing.purchase_steps and any(state.failed_step.any() for state in states)


def test_money_adds_up_through_the_moves() -> None:
    """10.17 3 with stays: what is held changes by returns, I, O and tax; net worth adds what the home is worth."""
    plan = moving_plan(cash={"amountKrw": 60_000_000, "annualRatePct": 0})
    dataset = synthetic_dataset()
    for name in dataset["assets"]:
        dataset["assets"][name]["returns"] = [None] + [0] * (len(dataset["dates"]) - 1)
    dataset["fx"]["usdkrw"] = [1200] * len(dataset["dates"])
    del plan["tax"]
    plan.update(returnAdjustPct=0, inflationPct=3)
    for item in plan["assets"]:
        if item["growth"]["kind"] == "fixed":
            item["growth"]["annualRatePct"] = 0
    result = run_ok(dataset, plan, paths=1, tracePaths=[0])
    ctx = build_context(plan, {"paths": 1, "seed": 11}, build_material(dataset, plan))
    steps = result["base"]["main"]["traces"][0]["steps"]
    assert result["base"]["main"]["success"]["successes"] == 1
    for before, after in zip(steps, steps[1:]):
        held = lambda step: step["cashKrw"] + sum(step["assetsKrw"])
        # nothing earns anything: a flat market, no adjustment, no interest and no fixed rate
        employer = sum(item.contribution[after["step"]] for item in ctx.items if item.employer)
        assert held(after) - held(before) == pytest.approx(after["inflowKrw"] - after["outflowKrw"] + employer, abs=1e-5)
    for step in steps:
        held = step["cashKrw"] + sum(step["assetsKrw"])
        assert step["netWorthKrw"] - held == pytest.approx(ctx.housing.worth[step["step"]], abs=1e-5)


# ---------------------------------------------------------------- 10.4 reasons, paths and order


def change(path: str, value=...):
    """A plan with one value set at a dotted path, or removed."""

    def apply(plan: dict) -> None:
        *parents, last = [int(part) if part.isdigit() else part for part in path.split(".")]
        node = plan
        for part in parents:
            node = node[part]
        if value is ...:
            del node[last]
        else:
            node[last] = value

    return apply


GROWTH = "assets.0.growth"
PLAN_FAULTS = [
    # version
    ([change("kind", "plan")], "invalid_plan", "kind"),
    ([change("kind", "plan"), change("schemaVersion", 2)], "invalid_plan", "kind"),
    ([change("schemaVersion", 1.5)], "invalid_plan", "schemaVersion"),
    ([change("schemaVersion", True)], "invalid_plan", "schemaVersion"),
    ([change("schemaVersion", 2.0)], "unsupported_version", "schemaVersion"),
    # declared order, then unknown keys
    ([change("asOf", "1999-12"), change("currentAge", -1)], "invalid_plan", "asOf"),
    ([change("asOf", "2026-13")], "invalid_plan", "asOf"),
    ([change("currentAge", 40.5)], "invalid_plan", "currentAge"),
    ([change("endAge", 40)], "invalid_plan", "endAge"),
    ([change("retirementAge", 46)], "invalid_plan", "retirementAge"),
    ([change("returnAdjustPct", 21)], "invalid_plan", "returnAdjustPct"),
    ([change("successThresholdPct", 0)], "invalid_plan", "successThresholdPct"),
    ([change("fiMultiple", 1001)], "invalid_plan", "fiMultiple"),
    ([change("cash.amountKrw", "1")], "invalid_plan", "cash.amountKrw"),
    ([change("cash.memo", 1), change("cash.annualRatePct", 51)], "invalid_plan", "cash.annualRatePct"),
    ([change("cash.memo", 1)], "invalid_plan", "cash.memo"),
    ([change("note", 1), change("expenses.0.monthlyKrw", -1)], "invalid_plan", "expenses[0].monthlyKrw"),
    ([change("note", 1)], "invalid_plan", "note"),
    ([change("assets", [{}] * 21)], "invalid_plan", "assets"),
    ([change("incomes.0.kind", "salary")], "invalid_plan", "incomes[0].kind"),
    ([change("incomes.0.from", 121)], "invalid_plan", "incomes[0].from"),
    ([change("incomes.0.from", "later")], "invalid_plan", "incomes[0].from"),
    ([change("incomes.0.from", "retirement"), change("incomes.0.to", "retirement")], "invalid_plan", "incomes[0].to"),
    ([change("expenses", [{"id": "a", "name": "a", "monthlyKrw": 1}, {"id": "a", "name": 3, "monthlyKrw": 1}])], "invalid_plan", "expenses[1].id"),
    ([change("expenses.0.id", "no spaces")], "invalid_plan", "expenses[0].id"),
    ([change("expenses.0", [])], "invalid_plan", "expenses[0]"),
    ([change("surplusAssetId", "other")], "invalid_plan", "surplusAssetId"),
    ([change("monthlyInvestment", None)], "invalid_plan", "monthlyInvestment"),
    # several items and the branches of 10.2
    ([change("assets", [life_plan()["assets"][0], None])], "invalid_plan", "assets[1]"),
    ([change("assets", [life_plan()["assets"][0], life_plan()["assets"][0]])], "invalid_plan", "assets[1].id"),
    ([change("assets.0.kind", "pension")], "invalid_plan", "assets[0].accessAge"),
    ([change("assets.0.kind", "house")], "invalid_plan", "assets[0].kind"),
    ([change(f"{GROWTH}.kind", "fixed")], "invalid_plan", "assets[0].growth.annualRatePct"),
    ([change(f"{GROWTH}.kind", "proxy")], "invalid_plan", "assets[0].growth.assetId"),
    ([change(GROWTH, {"kind": "proxy", "assetId": "Z"})], "unknown_asset", "assets[0].growth.assetId"),
    ([change(GROWTH, {"kind": "proxy", "assetId": 1})], "invalid_plan", "assets[0].growth.assetId"),
    ([change(GROWTH, {"kind": "proxy", "assetId": "A", "weights": {}})], "invalid_plan", "assets[0].growth.weights"),
    ([change(GROWTH, {"kind": "fixed", "annualRatePct": 51})], "invalid_plan", "assets[0].growth.annualRatePct"),
    ([change(GROWTH, {"kind": "fixed", "annualRatePct": 1, "assetId": "A"})], "invalid_plan", "assets[0].growth.assetId"),
    ([change("assets.0.kind", "pension"), change("assets.0.accessAge", 121)], "invalid_plan", "assets[0].accessAge"),
    ([change("assets.0.kind", "pension"), change("assets.0.costBasisKrw", 1)], "invalid_plan", "assets[0].accessAge"),
    ([change("assets.0.kind", "pension"), change("assets.0.accessAge", 55), change("assets.0.costBasisKrw", 1)],
     "invalid_plan", "assets[0].costBasisKrw"),
    ([change("assets.0.kind", "pension"), change("assets.0.accessAge", 55), change("assets.0.contribution", {"monthlyKrw": 1})],
     "invalid_plan", "assets[0].contribution.source"),
    ([change("assets.0.kind", "pension"), change("assets.0.accessAge", 55),
      change("assets.0.contribution", {"monthlyKrw": 1, "source": "household", "growthPct": None})],
     "invalid_plan", "assets[0].contribution.growthPct"),
    ([change("assets.0.contribution", {"monthlyKrw": 1, "source": "household"})], "invalid_plan", "assets[0].contribution"),
    ([change("assets.0.kind", "pension"), change("assets.0.accessAge", 55), change("surplusAssetId", "etf")],
     "invalid_plan", "surplusAssetId"),
    # the cost basis and the tax settings (#133)
    ([change("assets.0.costBasisKrw", None)], "invalid_plan", "assets[0].costBasisKrw"),
    ([change("assets.0.accessAge", 55)], "invalid_plan", "assets[0].accessAge"),
    ([change("assets.0.accessAge", 55), change("assets.0.costBasisKrw", 1)], "invalid_plan", "assets[0].accessAge"),
    ([change("assets.0.accessAge", 55), change("assets.0.costBasisKrw", -1)], "invalid_plan", "assets[0].costBasisKrw"),
    ([change("tax", None)], "invalid_plan", "tax"),
    ([change("tax", {})], "invalid_plan", "tax.capitalGainsPct"),
    ([change("tax", {"capitalGainsPct": 22, "deductionKrw": 0, "withholdingPct": 100})], "invalid_plan", "tax.withholdingPct"),
    ([change("tax", {"capitalGainsPct": 22, "deductionKrw": -1, "withholdingPct": 15, "pensionPct": 5})], "invalid_plan", "tax.deductionKrw"),
    ([change("tax", {"capitalGainsPct": 22, "deductionKrw": 0, "withholdingPct": 15, "pensionPct": 5, "x": 1})], "invalid_plan", "tax.x"),
    # housing (#135): the block, the list, each stay in the declared order of its kind
    ([change("housing", False), change("note", 1)], "invalid_plan", "housing"),
    ([change("housing", {})], "invalid_plan", "housing.stays"),
    ([change("housing", {"stays": {}})], "invalid_plan", "housing.stays"),
    ([change("housing", {"stays": []})], "invalid_plan", "housing.stays"),
    ([change("housing", {"stays": [None] * 11})], "invalid_plan", "housing.stays"),
    ([change("housing", {"stays": [{"kind": "monthlyRent"}]})], "invalid_plan", "housing.stays[0].depositKrw"),
    ([change("housing", {"stays": [{"kind": "own"}]})], "invalid_plan", "housing.stays[0].priceKrw"),
    ([change("housing", {"stays": [{"depositKrw": 0}]})], "invalid_plan", "housing.stays[0].kind"),
    ([change("housing", {"stays": [{"kind": "monthlyRent", "from": 40}]})], "invalid_plan", "housing.stays[0].from"),
    ([change("housing", {"stays": [{"kind": "monthlyRent", "depositKrw": 0, "monthlyRentKrw": 0}, {"kind": "own"}]})],
     "invalid_plan", "housing.stays[1].from"),
    ([change("housing", {"stays": [{"kind": "own", "priceKrw": 5, "acquisitionCostPct": 0, "holdingCostPct": 101}]})],
     "invalid_plan", "housing.stays[0].holdingCostPct"),
    ([change("housing", {"stays": [{"kind": "own", "priceKrw": 5, "acquisitionCostPct": 0, "holdingCostPct": 0,
                                    "loan": {"amountKrw": 6, "annualRatePct": 99, "months": 0}}]})],
     "invalid_plan", "housing.stays[0].loan.amountKrw"),
    ([change("housing", {"stays": [{"kind": "own", "priceKrw": 5, "acquisitionCostPct": 0, "holdingCostPct": 0,
                                    "loan": {"amountKrw": 5, "annualRatePct": 50, "months": 1.5}}]})],
     "invalid_plan", "housing.stays[0].loan.months"),
    # a later ticket used to open this: tax is declared before it
    ([change("tax", {}), change("incomes.0.monthlyKrw", -1)], "invalid_plan", "incomes[0].monthlyKrw"),
    ([change("tax", 1), change("housing", None)], "invalid_plan", "tax"),
    # the portfolio: weights, assets, rule, bounds, then unknown keys
    ([change("assets.0.growth", None)], "invalid_plan", "assets[0].growth"),
    ([change(f"{GROWTH}.kind", "etf")], "invalid_plan", "assets[0].growth.kind"),
    ([change(f"{GROWTH}.weights.A", -1)], "invalid_weights", "assets[0].growth.weights"),
    ([change(f"{GROWTH}.weights", {"Z": 50, "A": 49})], "invalid_weights", "assets[0].growth.weights"),
    ([change(f"{GROWTH}.weights", {"Z": 100}), change(f"{GROWTH}.rebalance", {})], "unknown_asset", "assets[0].growth.weights.Z"),
    ([change(f"{GROWTH}.rebalance")], "invalid_rule", "assets[0].growth.rebalance"),
    ([change(f"{GROWTH}.rebalance", {"kind": "none", "months": 3})], "invalid_rule", "assets[0].growth.rebalance"),
    ([change(f"{GROWTH}.rebalance", {"kind": "band", "bandPct": -1, "policy": "full"})], "invalid_rule", "assets[0].growth.rebalance"),
    ([change(f"{GROWTH}.bounds", None)], "invalid_bounds", "assets[0].growth.bounds"),
    ([change(f"{GROWTH}.bounds", {"A": {"maxPct": 49}})], "invalid_bounds", "assets[0].growth.bounds"),
    ([change(f"{GROWTH}.extra", 1)], "invalid_plan", "assets[0].growth.extra"),
]


@pytest.mark.parametrize("changes,reason,path", PLAN_FAULTS, ids=[f"{i}-{reason}-{path}" for i, (_, reason, path) in enumerate(PLAN_FAULTS)])
def test_the_first_fault_of_a_plan(changes: list, reason: str, path: str) -> None:
    plan = life_plan()
    for apply in changes:
        apply(plan)
    result = run_forecast(synthetic_dataset(), plan, {"paths": 2, "seed": 1})
    assert (result["status"], result["reason"], result["path"]) == ("failure", reason, path)


@pytest.mark.parametrize("options,reason,path", [
    (None, "invalid_options", "options"),
    ({"seed": 1}, "invalid_options", "options.paths"),
    ({"paths": 20001, "seed": 1}, "invalid_options", "options.paths"),
    ({"paths": 1, "seed": 2**53}, "invalid_options", "options.seed"),
    ({"paths": 1, "seed": 1, "retirementSearch": None}, "invalid_options", "options.retirementSearch"),
    ({"paths": 1, "seed": 1, "retirementSearch": 0}, "invalid_options", "options.retirementSearch"),
    ({"paths": 1, "seed": 1, "retirementSearch": "true"}, "invalid_options", "options.retirementSearch"),
    ({"paths": 1, "seed": -1, "retirementSearch": None}, "invalid_options", "options.seed"),
    ({"paths": 1, "seed": 1, "scenarioIds": None, "retirementSearch": 1}, "invalid_options", "options.scenarioIds"),
    ({"paths": 1, "seed": 1, "retirementSearch": 1, "cashflow": True}, "invalid_options", "options.retirementSearch"),
    ({"paths": 1, "seed": 1, "retirementSearch": True, "cashflow": 1}, "invalid_options", "options.cashflow"),
    ({"paths": 1, "seed": 1, "cashflow": "true", "tracePaths": None}, "invalid_options", "options.cashflow"),
    ({"paths": 1, "seed": 1, "retirementSearch": 1, "tracePaths": None}, "invalid_options", "options.retirementSearch"),
    ({"extra": 1, "paths": 1, "seed": 1, "retirementSearch": 1}, "invalid_options", "options.retirementSearch"),
    ({"paths": 1, "seed": 1, "cashflow": None}, "invalid_options", "options.cashflow"),
    ({"paths": 1, "seed": 1, "tracePaths": None}, "invalid_options", "options.tracePaths"),
    ({"paths": 200, "seed": 1, "tracePaths": list(range(101))}, "invalid_options", "options.tracePaths"),
    ({"paths": 1, "seed": 1, "extra": 1}, "invalid_options", "options.extra"),
])
def test_the_first_fault_of_the_options(options, reason: str, path: str) -> None:
    result = run_forecast(synthetic_dataset(), life_plan(), options)
    assert (result["status"], result["reason"], result["path"]) == ("failure", reason, path)


def test_the_dataset_is_checked_first() -> None:
    result = run_forecast({"schemaVersion": 2}, None, None)
    assert (result["reason"], result["path"]) == ("invalid_dataset", None)


def test_a_plan_that_is_not_an_object_has_an_empty_path() -> None:
    result = run_forecast(synthetic_dataset(), [], {"paths": 1, "seed": 1})
    assert (result["reason"], result["path"]) == ("invalid_plan", "")


# ---------------------------------------------------------------- 10.15 the comparison itself


def test_differences_holds_money_to_a_hundredth_of_a_won_and_counts_exactly() -> None:
    expected = {"investmentKrw": {"p50": 100.0}, "rows": [{"step": 1, "priceLevel": 1.0}], "warnings": [{"code": "a"}]}
    near = {"investmentKrw": {"p50": 100.009}, "rows": [{"step": 1, "priceLevel": 1.0 + 5e-10, "extra": 1}], "warnings": [{"code": "a", "message": "m"}]}
    assert differences(expected, near) == []
    far = {"investmentKrw": {"p50": 100.02}, "rows": [{"step": 2, "priceLevel": 1.0 + 5e-9}], "warnings": [{"code": "b"}]}
    assert len(differences(expected, far)) == 4
    assert differences(expected, near, subset=False) != []


# ---------------------------------------------------------------- inputs that must be refused, not crash

HUGE = 10**400  # a JSON integer no f64 can hold


@pytest.mark.parametrize("changes,reason,path", [
    ([change(f"{GROWTH}.weights.A", HUGE)], "invalid_weights", "assets[0].growth.weights"),
    ([change("cash.amountKrw", HUGE)], "invalid_plan", "cash.amountKrw"),
    ([change("currentAge", HUGE)], "invalid_plan", "currentAge"),
    ([change(f"{GROWTH}.rebalance", {"kind": "band", "bandPct": HUGE, "policy": "full"})], "invalid_rule", "assets[0].growth.rebalance"),
    ([change(f"{GROWTH}.rebalance", {"kind": "interval", "months": HUGE})], "invalid_rule", "assets[0].growth.rebalance"),
    ([change(f"{GROWTH}.bounds", {"A": {"maxPct": HUGE}})], "invalid_bounds", "assets[0].growth.bounds"),
    # full-width digits are not a calendar month
    ([change("asOf", "20２6-12")], "invalid_plan", "asOf"),
], ids=["weight", "money", "age", "band", "interval", "bounds", "asOf"])
def test_an_unreadable_value_is_refused(changes: list, reason: str, path: str) -> None:
    plan = life_plan()
    for apply in changes:
        apply(plan)
    result = run_forecast(synthetic_dataset(), plan, {"paths": 2, "seed": 1})
    assert (result["status"], result["reason"], result["path"]) == ("failure", reason, path)


@pytest.mark.parametrize("path,value", [
    ("riskFree", [1]),
    ("fx", [1]),
    ("cpi", [1]),
    ("assets.A.segments.0", None),
    ("assets.A.returns.1", HUGE),
], ids=["riskFree", "fx", "cpi", "segment", "return"])
def test_a_misshapen_dataset_is_a_failure(path: str, value) -> None:
    dataset = copy.deepcopy(synthetic_dataset())
    change(path, value)(dataset)
    result = run_forecast(dataset, life_plan(), {"paths": 2, "seed": 1})
    assert (result["status"], result["reason"], result["path"]) == ("failure", "invalid_dataset", None)


def test_duplicate_forecast_case_ids_are_rejected() -> None:
    dataset = synthetic_dataset()
    plan = life_plan()
    case = {"id": "dup", "plan": plan, "options": {"paths": 2, "seed": 1}, "expect": "ok"}
    with pytest.raises(ValueError, match="duplicate"):
        run_cases(dataset, [case, dict(case)])
    refused = {"status": "failure", "reason": "invalid_plan"}
    cases = [{"id": "dup", "expect": "invalid_plan"}, {"id": "dup", "expect": "invalid_plan"}]
    found = compare_results(cases, {"dup": refused}, {"dup": refused}, "py", "rust")
    assert any("duplicate" in line for line in found)
