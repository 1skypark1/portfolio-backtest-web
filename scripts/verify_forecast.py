#!/usr/bin/env python3
"""Independent reference calculator for docs/CONTRACT.md section 10 (the forecast).

Written from the contract text and the goldens in vectors/forecast, not from the engine, so that a disagreement
points at an ambiguity or a bug. The sections below follow the order of section 10. Tickets #129, #131, #132, #133, #134,
#135 and #136 have opened the whole of the 10.4 table, so CLOSED is empty and nothing is `unsupported_field`.

    python scripts/verify_forecast.py --write-cases   regenerate vectors/forecast-crosscheck/cases.json from build_cases()
    python scripts/verify_forecast.py                 run the cases on public/data, write forecast_output_py.json
    python scripts/verify_forecast.py --compare --engine-output <file> --engine-label <name>
                                                      diff an engine's outcomes against the calculator's (10.15, 10.18 13);
                                                      `--reference-output <file> --reference-label <name>` names another
                                                      reference. Exit 1 on any difference, or if no traced path failed.

The engine side is `run_cases --forecast` (native) and src/engine-client/scenarios/wasmForecastCases.test.ts (wasm).
How a later ticket adds cases: docs/forecast-crosscheck.md.

The month of section 10.6 is written twice: `simulate_path` walks one path in the contract's order and is the slow
reading to check against; `simulate` walks all paths at once with numpy and is what `run_forecast` uses. The two tax
equations of 10.7 are solved differently on purpose: by bisection in the slow walk, from their straight pieces in the
other.
Housing (10.9) depends on no path, so it is laid out once as amounts by step (`build_housing`) that both walks read.
The retirement search (10.12) is its plain definition: `simulate` once for every candidate age, with nothing shared.
A scenario (10.10) is the whole calculation again on the base plan with the changed fields laid over it, and its crash
(10.8) changes what the steps of its window take from the material, on the same draws.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterator

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# Shared with the backtest calculator: the dataset checks and the section 4 pieces section 10 refers back to.
from scripts.verify_engine import (  # noqa: E402
    bounds_error, breached_assets, dataset_error, rule_error, target_holdings, with_mutations, write_json_atomic,
)

ROOT = Path(__file__).resolve().parents[1]
DATASET_PATH = ROOT / "public" / "data" / "dataset.json"
CASES_PATH = ROOT / "vectors" / "forecast-crosscheck" / "cases.json"
OUTPUT_PY_PATH = ROOT / "data" / "verification" / "forecast_output_py.json"

# Keys the contract declares and no ticket has opened yet (10.4 table), by path without indices. None are left.
CLOSED: dict[str, str] = {}
# The fields of the plan that `changes` of a scenario may replace (10.2 Changes), besides `crash`.
CHANGEABLE = ("retirementAge", "inflationPct", "returnAdjustPct", "successThresholdPct", "fiMultiple", "cash", "assets",
              "surplusAssetId", "monthlyInvestment", "incomes", "expenses", "tax", "housing")
# 10.8: the first and the last month of each historical episode.
EPISODES = {"dotcom": ("2000-09", "2002-09"), "gfc": ("2007-11", "2009-02"), "covid": ("2020-01", "2020-03"),
            "y2022": ("2022-01", "2022-09")}
NOTIONAL_EPSILON = 1e-10  # 10.6, a rebalance that moves no more than this share of the item did not happen
SHORTFALL_LIMIT_KRW = 0.01  # 10.6 step 6
WILSON_Z = 1.959963984540054
MAX_MONEY = 1e13
MASK = (1 << 64) - 1


# ---------------------------------------------------------------- 10.4 failures and checks


class Failure(Exception):
    def __init__(self, reason: str, path: str | None, message: str = "", gaps: list[dict] | None = None):
        super().__init__(f"{reason} {path} {message}")
        self.outcome = {"status": "failure", "reason": reason, "path": path, "message": message or reason, "gaps": gaps or []}


def is_number(value: Any) -> bool:
    """A finite f64. A JSON integer too large for one is not a number here."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return abs(value) <= sys.float_info.max


def refusal(check: Callable[..., str | None], *args: Any) -> str | None:
    """A check of the backtest calculator. It raises on shapes and integers it does not expect; that is a refusal too."""
    try:
        return check(*args)
    except (AttributeError, KeyError, TypeError, OverflowError) as error:
        return f"unreadable: {error}"


def is_whole(value: Any) -> bool:
    return is_number(value) and (isinstance(value, int) or value.is_integer())


Check = Callable[[Any, str], None]


@dataclass
class Field:
    name: str
    check: Check
    optional: bool = False


def check_object(value: Any, path: str, fields: list[Field], reason: str = "invalid_plan", closed_as: str | None = None) -> None:
    """Declared fields in order (absent, form, range, relation), then unknown keys in input order (10.4 step 4).

    `path` is the object's own path ("" for the plan); `closed_as` is its key in CLOSED when that differs.
    """
    if not isinstance(value, dict):
        raise Failure(reason, path, "not an object")
    prefix = f"{path}." if path else ""
    closed_prefix = f"{closed_as}." if closed_as is not None else prefix
    for field in fields:
        where = prefix + field.name
        if field.name not in value:
            if not field.optional:
                raise Failure(reason, where, "missing")
            continue
        if closed_prefix + field.name in CLOSED:
            raise Failure("unsupported_field", where, f"opened by {CLOSED[closed_prefix + field.name]}")
        field.check(value[field.name], where)
    declared = {field.name for field in fields}
    for key in value:
        if key not in declared:
            raise Failure(reason, prefix + key, "unknown key")


def require(ok: bool, path: str, message: str, reason: str = "invalid_plan") -> None:
    if not ok:
        raise Failure(reason, path, message)


def number_in(low: float, high: float, *, low_open: bool = False) -> Check:
    def check(value: Any, path: str) -> None:
        require(is_number(value), path, "not a finite number")
        require((value > low if low_open else value >= low) and value <= high, path, f"outside {low}..{high}")

    return check


def whole_in(low: int, high: int, reason: str = "invalid_plan") -> Check:
    def check(value: Any, path: str) -> None:
        require(is_whole(value), path, "not a whole number", reason)
        require(low <= value <= high, path, f"outside {low}..{high}", reason)

    return check


money = number_in(0, MAX_MONEY)
annual_rate = number_in(-50, 50)


def tax_rate(value: Any, path: str) -> None:
    require(is_number(value), path, "not a finite number")
    require(0 <= value < 100, path, "outside 0..100 (100 excluded)")


def text(value: Any, path: str) -> None:
    require(isinstance(value, str), path, "not a string")


def one_of(*allowed: str) -> Check:
    def check(value: Any, path: str) -> None:
        require(isinstance(value, str) and value in allowed, path, f"not one of {allowed}")

    return check


def unchecked(value: Any, path: str) -> None:
    """For a field whose value has been looked at already: a version or a kind."""


def unique_id(seen: set[str]) -> Check:
    def check(value: Any, path: str) -> None:
        require(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value) is not None, path, "not an id")
        require(value not in seen, path, "duplicate id")
        seen.add(value)

    return check


def check_array(value: Any, path: str, limit: int, element: Callable[[Any, str, int], None]) -> None:
    require(isinstance(value, list), path, "not an array")
    require(len(value) <= limit, path, f"more than {limit}")
    for i, item in enumerate(value):
        element(item, f"{path}[{i}]", i)


def check_options(options: Any) -> None:
    """10.4 step 2."""
    reason = "invalid_options"

    def trace_paths(value: Any, path: str) -> None:
        require(isinstance(value, list), path, "not an array", reason)
        require(len(value) <= 100, path, "more than 100", reason)
        seen: set[int] = set()
        for i, number in enumerate(value):
            whole_in(0, int(options["paths"]) - 1, reason)(number, f"{path}[{i}]")
            require(number not in seen, f"{path}[{i}]", "duplicate", reason)
            seen.add(number)

    def boolean(value: Any, path: str) -> None:
        require(isinstance(value, bool), path, "not true or false", reason)

    def scenario_ids(value: Any, path: str) -> None:
        """10.18 32: the number first, then each element. Whether the plan has the id is looked at after step 4."""
        require(isinstance(value, list), path, "not an array", reason)
        require(len(value) <= 2, path, "more than 2", reason)
        seen: set[str] = set()
        for i, name in enumerate(value):
            require(isinstance(name, str), f"{path}[{i}]", "not a string", reason)
            require(name not in seen, f"{path}[{i}]", "duplicate", reason)
            seen.add(name)

    check_object(options, "options", [
        Field("paths", whole_in(1, 20000, reason)),
        Field("seed", whole_in(0, 2**53 - 1, reason)),
        Field("scenarioIds", scenario_ids, optional=True),
        Field("retirementSearch", boolean, optional=True),
        Field("cashflow", boolean, optional=True),
        Field("tracePaths", trace_paths, optional=True),
    ], reason=reason, closed_as="options")


def check_version(plan: Any) -> None:
    """10.4 step 3."""
    require(isinstance(plan, dict), "", "not an object")
    require(plan.get("kind") == "life-plan", "kind", "not a life plan")
    version = plan.get("schemaVersion")
    require("schemaVersion" in plan and is_whole(version), "schemaVersion", "not a whole number")
    if version != 1:
        raise Failure("unsupported_version", "schemaVersion")


def check_growth(value: Any, path: str, dataset: dict) -> None:
    require(isinstance(value, dict), path, "not an object")
    one_of("portfolio", "proxy", "fixed")(value.get("kind"), f"{path}.kind")

    # A field of another branch is an unknown key (10.18 11).
    if value["kind"] == "proxy":
        def proxied(asset: Any, where: str) -> None:
            text(asset, where)
            require(asset in dataset["assets"], where, "not in the dataset", "unknown_asset")

        check_object(value, path, [Field("kind", unchecked), Field("assetId", proxied)])
        return
    if value["kind"] == "fixed":
        check_object(value, path, [Field("kind", unchecked), Field("annualRatePct", annual_rate)])
        return

    # Each of the three has its own reason and a path that stops at its name (10.4, 10.18 6).
    weights = value.get("weights")
    where = f"{path}.weights"
    require(isinstance(weights, dict), where, "not an object", "invalid_weights")
    require(all(is_number(w) and w >= 0 for w in weights.values()), where, "a weight is not a non-negative number", "invalid_weights")
    held = {asset: w for asset, w in weights.items() if w > 0}
    require(bool(held), where, "no positive weight", "invalid_weights")
    require(abs(sum_in_order(weights.values()) - 100) <= 1e-9, where, "weights do not add up to 100", "invalid_weights")
    for asset in held:
        require(asset in dataset["assets"], f"{where}.{asset}", "not in the dataset", "unknown_asset")

    rule = value.get("rebalance")
    where = f"{path}.rebalance"
    error = refusal(rule_error, rule)
    require(error is None, where, error or "", "invalid_rule")
    extra = {"calendar": ("period",), "interval": ("months",), "band": ("bandPct", "policy"), "composite": ("bandPct", "policy")}
    require(set(rule) <= {"kind", *extra.get(rule["kind"], ())}, where, "unknown key in the rule", "invalid_rule")

    error = refusal(bounds_error, value, held)
    require(error is None, f"{path}.bounds", error or "", "invalid_bounds")

    for key in value:
        require(key in ("kind", "weights", "rebalance", "bounds"), f"{path}.{key}", "unknown key")


def check_crash(value: Any, path: str, plan: dict) -> None:
    """10.2 Crash: each kind has its own fields, in their declared order; a field of the other kind is an unknown key."""
    require(isinstance(value, dict), path, "not an object")
    one_of("historical", "custom")(value.get("kind"), f"{path}.kind")

    def at(age: Any, where: str) -> None:
        if age == "retirement":
            return
        require(is_whole(age), where, "neither a whole number nor 'retirement'")
        require(plan["currentAge"] <= age < plan["endAge"], where, "outside currentAge..endAge (endAge excluded)")

    def drop(number: Any, where: str) -> None:
        require(is_number(number), where, "not a finite number")
        require(0 < number < 100, where, "outside 0..100 (both excluded)")

    if value["kind"] == "historical":
        own = [Field("episode", one_of(*EPISODES)), Field("fx", one_of("actual", "flat"))]
    else:
        own = [Field("dropPct", drop), Field("months", whole_in(1, 120))]
    check_object(value, path, [Field("kind", unchecked), Field("at", at), *own])


def check_housing(value: Any, path: str, plan: dict) -> None:
    """10.2 Housing with the value rules of 10.4: each kind of stay has its own fields, in their declared order."""

    def stays(entries: Any, where: str) -> None:
        def stay(item: Any, at_stay: str, index: int) -> None:
            require(isinstance(item, dict), at_stay, "not an object")
            one_of("jeonse", "monthlyRent", "own")(item.get("kind"), f"{at_stay}.kind")

            def start(age: Any, at: str) -> None:
                require(index > 0, at, "the first stay is where one lives now")
                require(is_whole(age), at, "not a whole number")
                require(plan["currentAge"] <= age < plan["endAge"], at, "outside currentAge..endAge (endAge excluded)")
                # 10.18 40: strictly after the stay before; stays[1] has nothing to compare with.
                if index > 1:
                    require(age > entries[index - 1]["from"], at, "not after the previous from")

            def rent(amount: Any, at: str) -> None:
                money(amount, at)
                require(item["kind"] != "jeonse" or amount == 0, at, "a jeonse has no monthly rent")

            def acquisition(percent: Any, at: str) -> None:
                number_in(0, 100)(percent, at)
                require(index > 0 or percent == 0, at, "the home lived in now was not bought in this plan")

            def loan(terms: Any, at: str) -> None:
                def amount(borrowed: Any, inner: str) -> None:
                    money(borrowed, inner)
                    require(borrowed <= item["priceKrw"], inner, "more than the price")

                check_object(terms, at, [
                    Field("amountKrw", amount),
                    Field("annualRatePct", number_in(0, 50)),
                    Field("months", whole_in(1, 600)),
                ])

            if item["kind"] == "own":
                own = [
                    Field("priceKrw", money),
                    Field("priceGrowthPct", annual_rate, optional=True),
                    Field("acquisitionCostPct", acquisition),
                    Field("holdingCostPct", number_in(0, 100)),
                    Field("loan", loan, optional=True),
                ]
            else:
                own = [Field("depositKrw", money), Field("monthlyRentKrw", rent), Field("growthPct", annual_rate, optional=True)]
            check_object(item, at_stay, [Field("kind", unchecked), Field("from", start, optional=index == 0), *own])

        check_array(entries, where, 10, stay)
        require(len(entries) >= 1, where, "no stay")

    check_object(value, path, [Field("stays", stays)])


def check_scenarios(value: Any, path: str) -> None:
    """10.4 table and 10.18 31: of every scenario `id`, `name`, that `changes` is an object, and no other key."""
    seen: set[str] = set()

    def changes(inner: Any, where: str) -> None:
        require(isinstance(inner, dict), where, "not an object")

    def element(item: Any, where: str, index: int) -> None:
        check_object(item, where, [Field("id", unique_id(seen)), Field("name", text), Field("changes", changes)])

    check_array(value, path, 10, element)


def check_plan(plan: dict, dataset: dict, in_scenario: bool = False) -> None:
    """10.4 step 4, in the declared order of 10.2. A plan with `changes` laid over it has `crash` after its last field."""

    def as_of(value: Any, path: str) -> None:
        require(isinstance(value, str) and re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", value) is not None, path, "not YYYY-MM")
        require("2000-01" <= value <= "2100-12", path, "outside 2000-01..2100-12")

    def end_age(value: Any, path: str) -> None:
        whole_in(0, 120)(value, path)
        require(value > plan["currentAge"], path, "not after currentAge")

    def retirement_age(value: Any, path: str) -> None:
        whole_in(0, 120)(value, path)
        require(plan["currentAge"] <= value <= plan["endAge"], path, "outside currentAge..endAge")

    asset_ids: set[str] = set()

    def contribution(value: Any, path: str) -> None:
        check_object(value, path, [
            Field("monthlyKrw", money),
            Field("growthPct", annual_rate, optional=True),
            Field("source", one_of("household", "employer")),
        ])

    def asset(item: Any, path: str, index: int) -> None:
        require(isinstance(item, dict), path, "not an object")
        # Each kind has its own fields; those of the other kind are unknown keys, refused last (10.18 11).
        if item.get("kind") == "pension":
            own = [Field("accessAge", whole_in(0, 120)), Field("contribution", contribution, optional=True)]
        else:
            own = [Field("costBasisKrw", money, optional=True)]
        check_object(item, path, [
            Field("id", unique_id(asset_ids)),
            Field("name", text),
            Field("kind", one_of("investment", "pension")),
            Field("amountKrw", money),
            Field("growth", lambda value, where: check_growth(value, where, dataset)),
            *own,
        ], closed_as="assets")

    def surplus(value: Any, path: str) -> None:
        require(any(a["id"] == value and a["kind"] == "investment" for a in plan["assets"]), path, "not an investment asset")

    def flows(kind_field: bool) -> Check:
        def check(value: Any, path: str) -> None:
            seen: set[str] = set()

            def element(item: Any, where: str, index: int) -> None:
                def bound(age: Any, at: str) -> None:
                    if age != "retirement":
                        whole_in(0, 120)(age, at)

                def until(age: Any, at: str) -> None:
                    bound(age, at)
                    if "from" not in item:
                        return
                    start = item["from"]
                    if age == "retirement" or start == "retirement":
                        require(not (age == start), at, "from and to are both retirement")
                    else:
                        require(age > start, at, "not after from")

                check_object(item, where, [
                    Field("id", unique_id(seen)),
                    Field("name", text),
                    *([Field("kind", one_of("work", "pension", "other"))] if kind_field else []),
                    Field("monthlyKrw", money),
                    Field("growthPct", annual_rate, optional=True),
                    Field("from", bound, optional=True),
                    Field("to", until, optional=True),
                ])

            check_array(value, path, 50, element)

        return check

    check_object(plan, "", [
        Field("kind", unchecked),
        Field("schemaVersion", unchecked),
        Field("asOf", as_of),
        Field("currentAge", whole_in(0, 119)),
        Field("currentAgeMonths", whole_in(0, 11)),
        Field("endAge", end_age),
        Field("retirementAge", retirement_age),
        Field("inflationPct", annual_rate),
        Field("returnAdjustPct", number_in(-20, 20)),
        Field("successThresholdPct", number_in(0, 100, low_open=True)),
        Field("fiMultiple", number_in(0, 1000, low_open=True)),
        Field("cash", lambda value, path: check_object(value, path, [Field("amountKrw", money), Field("annualRatePct", annual_rate)])),
        Field("assets", lambda value, path: check_array(value, path, 20, asset)),
        Field("surplusAssetId", surplus, optional=True),
        Field("monthlyInvestment", lambda value, path: check_object(value, path, [Field("amountKrw", money), Field("growthPct", annual_rate, optional=True)]), optional=True),
        Field("incomes", flows(kind_field=True)),
        Field("expenses", flows(kind_field=False)),
        Field("tax", lambda value, path: check_object(value, path, [
            Field("capitalGainsPct", tax_rate), Field("deductionKrw", money), Field("withholdingPct", tax_rate), Field("pensionPct", tax_rate),
        ]), optional=True),
        Field("housing", lambda value, path: check_housing(value, path, plan), optional=True),
        Field("scenarios", check_scenarios, optional=True),
        *([Field("crash", lambda value, path: check_crash(value, path, plan), optional=True)] if in_scenario else []),
    ])


def chosen_scenarios(plan: dict, options: dict) -> list[int]:
    """The place in plan.scenarios of each id asked for (10.18 9, 32): the first one the plan lacks is refused."""
    places = {scenario["id"]: i for i, scenario in enumerate(plan.get("scenarios", []))}
    found = []
    for i, name in enumerate(options.get("scenarioIds", [])):
        if name not in places:
            raise Failure("invalid_options", f"options.scenarioIds[{i}]", "not a scenario of the plan")
        found.append(places[name])
    return found


def scenario_plan(plan: dict, index: int, dataset: dict) -> dict:
    """10.10, 10.4 step 6: each key of `changes` replaces that field of the base plan whole. The merged plan is checked as
    the base plan was, then the keys `changes` cannot have, in input order (10.18 10, 30). Every path is prefixed."""
    changes = plan["scenarios"][index]["changes"]
    merged = {key: value for key, value in plan.items() if key != "scenarios"}
    merged.update({key: value for key, value in changes.items() if key in CHANGEABLE or key == "crash"})
    try:
        check_plan(merged, dataset, in_scenario=True)
        for key in changes:
            require(key in CHANGEABLE or key == "crash", key, "unknown key")
    except Failure as failure:
        failure.outcome["path"] = f"scenarios[{index}].changes.{failure.outcome['path']}"
        raise
    return merged


# ---------------------------------------------------------------- 10.5 material and draws


def sum_in_order(values) -> float:
    """10.15: sums run front to back. `sum` would compensate on newer Pythons and round differently."""
    total = 0.0
    for value in values:
        total += value
    return total


def month_index(month: str) -> int:
    return int(month[:4]) * 12 + int(month[5:7]) - 1


def month_name(index: int) -> str:
    return f"{index // 12:04d}-{index % 12 + 1:02d}"


@dataclass
class Material:
    months: list[str]
    growth: dict[str, np.ndarray]  # asset -> won-free total return factor of each material month
    fx: np.ndarray  # E of each material month; ones when the plan uses no asset
    actual_fx: np.ndarray  # E as the data has it, for the crash block (10.8 3); NaN where a month end is empty (10.18 33)
    yields: dict[str, np.ndarray]  # asset -> Y of each material month: the distributions of its rows, compounded
    # 10.14 1: the calendar months (1..12) found in the last min(12, N) material months, and what a won held today
    # would have been paid in each of them by asset (None when a price ratio has a zero denominator, 10.18 27).
    trailing_months: frozenset[int]
    trailing: dict[str, dict[int, float | None]]


def target_weights(growth: dict) -> dict[str, float]:
    """The ETFs of one item with their weights as entered. A proxy is one ETF (10.2); a fixed rate uses none."""
    if growth["kind"] == "fixed":
        return {}
    if growth["kind"] == "proxy":
        return {growth["assetId"]: 100.0}
    return growth["weights"]


def used_assets(plan: dict) -> list[str]:
    used: list[str] = []
    for item in plan["assets"]:
        for asset, weight in target_weights(item["growth"]).items():
            if weight > 0 and asset not in used:
                used.append(asset)
    return used


def build_material(dataset: dict, plan: dict) -> Material:
    dates = dataset["dates"]
    rows: dict[int, list[int]] = {}
    for i, date in enumerate(dates):
        rows.setdefault(month_index(date), []).append(i)
    first, last = month_index(dates[0]), month_index(dates[-1])
    if any(month not in rows for month in range(first, last + 1)) or last - first - 1 < 1:
        raise Failure("insufficient_history", None, "no complete month, or a month without sessions")
    months = list(range(first + 1, last))

    used = used_assets(plan)
    gaps: list[dict] = []
    for asset in used:
        returns = dataset["assets"][asset]["returns"]
        missing = [i for month in months for i in rows[month] if returns[i] is None]
        runs: list[list[int]] = []
        for i in missing:
            if runs and runs[-1][-1] == i - 1:
                runs[-1].append(i)
            else:
                runs.append([i])
        gaps += [{"series": "asset", "id": asset, "start": dates[run[0]], "end": dates[run[-1]], "days": len(run)} for run in runs]
    usdkrw = dataset["fx"]["usdkrw"]
    if used:
        for month in [first, *months]:
            end = rows[month][-1]
            if usdkrw[end] is None:
                gaps.append({"series": "fx", "id": "usdkrw", "start": dates[end], "end": dates[end], "days": 1})
    if gaps:
        raise Failure("null_gap", None, "the material has empty values", gaps)

    growth, yields = {}, {}
    for asset in used:
        returns = dataset["assets"][asset]["returns"]
        paid = dataset["assets"][asset]["distributions"]
        on_row = {int(i): y for i, y in zip(paid["i"], paid["y"])}
        factors, shares = [], []
        for month in months:
            factor, share = 1.0, 1.0
            for i in rows[month]:
                factor *= 1 + returns[i]
                if i in on_row:
                    share *= 1 + on_row[i]
            factors.append(factor)
            shares.append(share - 1)
        growth[asset] = np.array(factors)
        yields[asset] = np.array(shares)
    def rate(month: int) -> float:
        end, before = usdkrw[rows[month][-1]], usdkrw[rows[month - 1][-1]]
        return math.nan if end is None or before is None or before == 0 else end / before

    actual_fx = np.array([rate(month) for month in months], dtype=float)
    fx = actual_fx if used else np.ones(len(months))
    recent = months[-12:]
    trailing = {asset: trailing_distributions(dataset["assets"][asset], [rows[month] for month in recent],
                                              [month % 12 + 1 for month in recent]) for asset in used}
    return Material([month_name(month) for month in months], growth, fx, actual_fx, yields,
                    frozenset(month % 12 + 1 for month in recent), trailing)


def trailing_distributions(series: dict, rows: list[list[int]], calendar_months: list[int]) -> dict[int, float | None]:
    """10.14 1: for each of the last material months, the sum over its rows of y_i times the price of that day's close over
    today's, the price ratio being the product of (1 + y_j)/(1 + r_j) over the rows after i up to the last row e*."""
    on_row = {int(i): y for i, y in zip(series["distributions"]["i"], series["distributions"]["y"])}
    returns, last = series["returns"], rows[-1][-1]
    found: dict[int, float | None] = {}
    for month_rows, calendar_month in zip(rows, calendar_months):
        total: float | None = 0.0
        for i in month_rows:
            y = on_row.get(i, 0)
            if y == 0:
                continue  # no product is taken for a day without a distribution (10.18 27)
            ratio = 1.0
            for j in range(i + 1, last + 1):
                if 1 + returns[j] == 0:
                    ratio = None
                    break
                ratio *= (1 + on_row.get(j, 0)) / (1 + returns[j])
            if ratio is None:
                total = None
                break
            total += y * ratio
        found[calendar_month] = total
    return found


def draw(seed: int, path: int, block: int, months: int) -> int:
    """The first material month of one block of one path (SplitMix64 used as a counter)."""
    z = (seed + (1024 * path + block + 1) * 0x9E3779B97F4A7C15) & MASK
    z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & MASK
    z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & MASK
    return ((z ^ (z >> 31)) * months) >> 64


# ---------------------------------------------------------------- 10.9 housing


@dataclass
class Housing:
    """What the stays do, by step (lists of T+1; index 0 unused except `worth`). Nothing here depends on the path."""

    received: list[float]  # deposits given back and what a sale leaves: part of I
    paid: list[float]  # deposits paid, own money of a purchase, what a sale does not cover: part of O
    living: list[float]  # rent and upkeep of the month: part of O and of spending
    repayment: list[float]  # the loan payment of the month: part of O
    worth: list[float]  # at each point: the deposit, or the home less the loan balance (10.6, 10.18 39)
    purchase_steps: list[int]
    loan_ends: list[int]  # the step each loan ends at, inside the horizon or not (10.18 36)


def loan_rate(annual_pct: float) -> float:
    """i of 10.9 4; a rate that f64 cannot tell from none is none (10.18 37)."""
    i = annual_pct / 1200
    return 0.0 if 1 + i == 1 else i


def loan_payment(principal: float, i: float, n: int) -> float:
    return principal / n if i == 0 else principal * i / (1 - (1 + i) ** (-n))


def loan_balance(principal: float, i: float, n: int, j: int) -> float:
    """What is owed after j of n payments."""
    if j >= n:
        return 0.0
    if i == 0:
        return principal - j * loan_payment(principal, i, n)
    grown = (1 + i) ** j
    return principal * grown - loan_payment(principal, i, n) * (grown - 1) / i


def build_housing(plan: dict, m0: int, horizon: int, price: list[float]) -> Housing:
    steps = horizon + 1
    home = Housing([0.0] * steps, [0.0] * steps, [0.0] * steps, [0.0] * steps, [0.0] * steps, [], [])
    stays = plan["housing"]["stays"] if "housing" in plan else []
    starts = [0, *(max(1, 12 * int(stay["from"]) - m0 + 1) for stay in stays[1:])]

    for k, stay in enumerate(stays):
        s = starts[k]
        moves = k + 1 < len(stays)
        until = starts[k + 1] if moves else horizon  # s': monthly money is paid for s < t <= s'
        last_point = until - 1 if moves else horizon  # the last point this is where one lives

        def level(t: int, key: str) -> float:
            return (1 + stay[key] / 100) ** (t / 12) if key in stay else price[t]

        if stay["kind"] == "own":
            def value(t: int) -> float:
                return stay["priceKrw"] * level(t, "priceGrowthPct")

            loan = stay.get("loan")
            n = int(loan["months"]) if loan else 0
            i = loan_rate(loan["annualRatePct"]) if loan else 0.0
            # A home bought later borrows in proportion to its price then; the one lived in now owes what is entered.
            principal = 0.0 if not loan else loan["amountKrw"] * level(s, "priceGrowthPct") if s >= 1 else float(loan["amountKrw"])

            def owed(t: int) -> float:
                return loan_balance(principal, i, n, min(n, t - s)) if loan else 0.0

            if s >= 1:
                home.paid[s] += value(s) * (1 + stay["acquisitionCostPct"] / 100) - principal
                home.purchase_steps.append(s)
            for t in range(s + 1, until + 1):
                home.living[t] += value(t) * stay["holdingCostPct"] / 1200
                if loan and t - s <= n:
                    home.repayment[t] += loan_payment(principal, i, n)
            for t in range(s, last_point + 1):
                home.worth[t] = value(t) - owed(t)
            if moves:  # sold in the step the next stay starts
                left = value(until) - owed(until)
                if left > 0:
                    home.received[until] += left
                else:
                    home.paid[until] += -left
            if loan:
                home.loan_ends.append(min(s + n, until) if moves else s + n)
        else:
            def contract_start(months_since: int) -> int:
                """The point the contract that is in force `months_since` points after s started at."""
                return s + 24 * (months_since // 24)

            def deposit(start: int) -> float:
                return stay["depositKrw"] * level(start, "growthPct")

            if s >= 1:
                home.paid[s] += deposit(s)
            for t in range(s + 1, until + 1):
                home.living[t] += stay["monthlyRentKrw"] * level(contract_start(t - 1 - s), "growthPct")
            for t in range(s + 24, last_point + 1, 24):  # renewals, never in or after the moving step
                difference = deposit(t) - deposit(t - 24)
                if difference > 0:
                    home.paid[t] += difference
                else:
                    home.received[t] += -difference
            for t in range(s, last_point + 1):
                home.worth[t] = deposit(contract_start(t - s))
            if moves:
                home.received[until] += deposit(contract_start(until - 1 - s))
    return home


# ---------------------------------------------------------------- 10.3 time, ages, raises


@dataclass
class Item:
    kind: str  # 'investment' or 'pension'
    assets: list[str]  # held ETFs (weight above 0) in input order; none for a fixed rate
    weights: list[float]  # target shares of the columns of this item (a fixed rate has the one column)
    fixed_factor: float | None  # monthly factor of a fixed rate, None for ETFs
    amount: float
    rule: dict
    limits: list[tuple[float | None, float | None]]
    access_age: int  # age a pension can be drawn at; 0 for an investment
    access_step: int  # step(accessAge), the first step that may draw it
    employer: bool  # whose money the contribution is
    contribution: list[float]  # of each step, 0 from the retirement step on; index 0 unused
    etf: bool  # run by a portfolio or a proxy, so it has distributions to withhold from
    gains_taxed: bool  # an ETF investment: its sales realize gains against a cost basis (10.7 2)
    basis: list[float]  # B of each column at point 0 (10.6); zeros where no basis is kept


@dataclass
class Tax:
    """10.2 TaxSettings, the rates as fractions."""

    gains: float
    deduction: float
    withholding: float
    pension: float

    def owed(self, realized: Any) -> Any:
        """f(X) of 10.7 2: the capital gains tax of a year that has realized X so far. Floats or arrays."""
        return self.gains * np.maximum(0.0, realized - self.deduction)


@dataclass
class Shock:
    """10.8: the crash of a scenario as the steps it takes over."""

    historical: bool
    start: int  # t_c
    months: int  # K; steps past T are never walked
    first: int = 0  # historical: material number of the episode's first month
    flat: bool = False  # historical with fx 'flat': E = 1
    factor: float = 1.0  # custom: F of every ETF but SGOV, in won

    def covers(self, step: int) -> bool:
        return self.start <= step < self.start + self.months


def episode_months(episode: str, material: Material) -> tuple[int, int] | None:
    """(material number of the first month, K), or nothing when a month of the episode is not in the material."""
    first_month, last_month = EPISODES[episode]
    months = month_index(last_month) - month_index(first_month) + 1
    first = month_index(first_month) - month_index(material.months[0])
    return (first, months) if first >= 0 and first + months <= len(material.months) else None


@dataclass
class Context:
    """Everything about a plan that does not depend on the path."""

    material: Material
    seed: int
    paths: int
    m0: int
    horizon: int  # T
    as_of: int  # month index of asOf
    items: list[Item]
    surplus: int | None  # the item that takes what is left of a month (surplusAssetId, else the first investment)
    cash: float
    cash_factor: float
    inflow: list[float]  # I of each step, index 0 unused
    outflow: list[float]  # O of each step
    income: list[float]  # the income items of each step: I without deposits and sales
    expenses: list[float]  # the expense items of each step: O without anything of the stays
    housing: Housing
    fi_multiple: float
    spending_if_retired: list[float]  # U(t+1) of each point t from 0 to T-1: step t+1 had the retirement been at point t
    investment_cap: list[float]  # monthlyInvestment of each step, infinity without it
    price: list[float]  # P(t) of each point
    blocks: list[list[int]]  # s of each block of each path
    tax: Tax | None
    cashflow: bool  # options.cashflow: the yearly table and the next twelve months of 10.14
    marks: dict[int, list[str]]  # calendar year -> marks of 10.14, in the order of the interface
    shock: Shock | None  # the crash of the scenario this is (10.8)

    def shock_at(self, step: int) -> Shock | None:
        return self.shock if self.shock is not None and self.shock.covers(step) else None

    def material_at(self, path: int, step: int) -> int:
        """The material month a step of a path really uses: the drawn one, or the episode's in a historical window."""
        shock = self.shock_at(step)
        if shock is not None and shock.historical:
            return shock.first + (step - shock.start)
        return (self.blocks[path][(step - 1) // 12] + (step - 1) % 12) % len(self.material.months)

    def calendar_month(self, step: int) -> int:
        return (self.as_of + step) % 12 + 1


def monthly_factor(annual_pct: float) -> float:
    return (1 + annual_pct / 100) ** (1 / 12)


def build_context(plan: dict, options: dict, material: Material) -> Context:
    m0 = 12 * int(plan["currentAge"]) + int(plan["currentAgeMonths"])
    horizon = 12 * int(plan["endAge"]) - m0
    retirement_step = max(1, 12 * int(plan["retirementAge"]) - m0 + 1)
    price = [(1 + plan["inflationPct"] / 100) ** (t / 12) for t in range(horizon + 1)]

    def step_of(bound: Any, retire: int = retirement_step) -> int:
        return retire if bound == "retirement" else 12 * int(bound) - m0 + 1

    def raised(entry: dict, amount_key: str, t: int) -> float:
        level = (1 + entry["growthPct"] / 100) ** (t / 12) if "growthPct" in entry else price[t]
        return entry[amount_key] * level

    def present(entry: dict, t: int, retire: int) -> bool:
        if "from" in entry and t < step_of(entry["from"], retire):
            return False
        if "to" in entry and t >= step_of(entry["to"], retire):
            return False
        return entry.get("kind") != "work" or t < retire

    def total(entries: list[dict], t: int, retire: int = retirement_step) -> float:
        return sum_in_order(raised(entry, "monthlyKrw", t) for entry in entries if present(entry, t, retire))

    items = []
    for item in plan["assets"]:
        growth = item["growth"]
        fixed = growth["kind"] == "fixed"
        weights = target_weights(growth)
        everything = sum_in_order(weights.values())
        held = [asset for asset, weight in weights.items() if weight > 0]
        bounds = growth.get("bounds") or {}
        limits = []
        for asset in held:
            entry = bounds.get(asset) or {}
            limits.append(tuple(None if entry.get(side) is None else entry[side] / 100 for side in ("minPct", "maxPct")))
        paid_in = item.get("contribution")
        access_age = int(item.get("accessAge", 0))
        shares = [1.0] if fixed else [weights[a] / everything for a in held]
        gains_taxed = item["kind"] == "investment" and not fixed
        # 10.18 26: nothing held, nothing paid for it, whatever costBasisKrw says.
        cost = float(item.get("costBasisKrw", item["amountKrw"])) if item["amountKrw"] > 0 else 0.0
        items.append(Item(
            kind=item["kind"],
            assets=held,
            weights=shares,
            fixed_factor=monthly_factor(growth["annualRatePct"]) if fixed else None,
            amount=float(item["amountKrw"]),
            rule=growth["rebalance"] if growth["kind"] == "portfolio" else {"kind": "none"},
            limits=[(None, None)] if fixed else limits,
            access_age=access_age,
            access_step=step_of(access_age),
            employer=paid_in is not None and paid_in["source"] == "employer",
            contribution=[0.0, *(
                raised(paid_in, "monthlyKrw", t) if paid_in is not None and t < retirement_step else 0.0
                for t in range(1, horizon + 1)
            )],
            etf=not fixed,
            gains_taxed=gains_taxed,
            basis=[cost * share if gains_taxed else 0.0 for share in shares],
        ))

    investments = [i for i, item in enumerate(plan["assets"]) if item["kind"] == "investment"]
    surplus = next((i for i in investments if plan["assets"][i]["id"] == plan.get("surplusAssetId")), None)
    if surplus is None and investments:
        surplus = investments[0]

    cap = plan.get("monthlyInvestment")
    rates = plan.get("tax")
    tax = None if rates is None else Tax(
        rates["capitalGainsPct"] / 100, float(rates["deductionKrw"]), rates["withholdingPct"] / 100, rates["pensionPct"] / 100)
    seed, paths = int(options["seed"]), int(options["paths"])
    n = len(material.months)
    home = build_housing(plan, m0, horizon, price)
    income = [0.0, *(total(plan["incomes"], t) for t in range(1, horizon + 1))]
    expenses = [0.0, *(total(plan["expenses"], t) for t in range(1, horizon + 1))]
    # 10.14 marks. A pension income without `from` starts in no year (10.18 4).
    year_of = lambda t: (month_index(plan["asOf"]) + t) // 12
    pension_steps = [step_of(income["from"]) for income in plan["incomes"] if income["kind"] == "pension" and "from" in income]
    pension_steps += [item.access_step for item in items if item.kind == "pension"]
    marks: dict[int, list[str]] = {}
    if retirement_step <= horizon:
        marks[year_of(retirement_step)] = ["retirement"]
    for year in sorted({year_of(t) for t in pension_steps if 1 <= t <= horizon}):
        marks.setdefault(year, []).append("pensionStart")
    for year in sorted({year_of(t) for t in home.loan_ends if 1 <= t <= horizon}):
        marks.setdefault(year, []).append("loanEnd")
    crash = plan.get("crash")
    shock = None
    if crash is not None:
        # 10.8: 'retirement' is the retirement step of this very plan, so it moves with a candidate of the search.
        start = max(1, step_of(crash["at"]))
        if crash["kind"] == "historical":
            first, months = episode_months(crash["episode"], material)
            shock = Shock(True, start, months, first=first, flat=crash["fx"] == "flat")
        else:
            months = int(crash["months"])
            shock = Shock(False, start, months, factor=(1 - crash["dropPct"] / 100) ** (1 / months))
    return Context(
        shock=shock,
        material=material,
        seed=seed,
        paths=paths,
        m0=m0,
        horizon=horizon,
        as_of=month_index(plan["asOf"]),
        items=items,
        surplus=surplus,
        cash=float(plan["cash"]["amountKrw"]),
        cash_factor=monthly_factor(plan["cash"]["annualRatePct"]),
        inflow=[income[t] + home.received[t] for t in range(horizon + 1)],
        outflow=[expenses[t] + home.living[t] + home.repayment[t] + home.paid[t] for t in range(horizon + 1)],
        income=income,
        expenses=expenses,
        housing=home,
        fi_multiple=plan["fiMultiple"],
        # 10.13: 'retirement' is t+1 here, whatever the plan's own retirement age; the stays keep their own schedule, and
        # their one-off money is left out.
        spending_if_retired=[total(plan["expenses"], t + 1, t + 1) + home.living[t + 1] + home.repayment[t + 1]
                             for t in range(horizon)],
        investment_cap=[0.0, *(math.inf if cap is None else raised(cap, "amountKrw", t) for t in range(1, horizon + 1))],
        price=price,
        blocks=[[draw(seed, k, b, n) for b in range(math.ceil(horizon / 12))] for k in range(paths)],
        tax=tax,
        cashflow=bool(options.get("cashflow", False)),
        marks=marks,
    )


# ---------------------------------------------------------------- 10.6 one month


def price_factor(ctx: Context, asset: str, month: int, adjust_pct: float, shock: Shock | None = None) -> float:
    """F of one ETF for one material month: G, the exchange rate, and the adjustment (never on SGOV). In a crash window
    (10.8) a historical month takes no adjustment on anything, and a custom one replaces F of every ETF but SGOV."""
    if shock is not None and shock.historical:
        return ctx.material.growth[asset][month] * (1.0 if shock.flat else ctx.material.fx[month])
    if shock is not None and asset != "SGOV":
        return shock.factor
    factor = ctx.material.growth[asset][month] * ctx.material.fx[month]
    return factor if asset == "SGOV" else factor * monthly_factor(adjust_pct)


def item_factors(ctx: Context, item: Item, month: int, adjust_pct: float, shock: Shock | None = None) -> list[float]:
    """Step 1 for one item: a fixed rate takes no exchange rate, no adjustment and no crash."""
    if item.fixed_factor is not None:
        return [item.fixed_factor]
    return [float(price_factor(ctx, asset, month, adjust_pct, shock)) for asset in item.assets]


def withdrawal_order(ctx: Context, step: int) -> list[int]:
    """Step 5 after the cash: investments in input order, then the pensions that are open by this step."""
    investments = [i for i, item in enumerate(ctx.items) if item.kind == "investment"]
    return investments + [i for i, item in enumerate(ctx.items) if item.kind == "pension" and item.access_step <= step]


def rebalance_due(rule: dict, step: int, calendar_month: int) -> str:
    """'full' restores the target, 'band' checks the bounds, '' does nothing (10.6 table)."""
    kind = rule["kind"]
    if kind == "calendar":
        months = {"monthly": range(1, 13), "quarterly": (3, 6, 9, 12), "semiannual": (6, 12), "annual": (12,)}
        return "full" if calendar_month in months[rule["period"]] else ""
    if kind == "interval":
        return "full" if step % int(rule["months"]) == 0 else ""
    if kind == "band":
        return "band"
    if kind == "composite":
        return "full" if calendar_month in (6, 12) else "band"
    return ""


@dataclass
class State:
    """Point t. In `simulate_path` the numbers are floats; in `simulate` each is an array over the paths."""

    step: int
    cash: Any
    holdings: list  # per item, per held asset
    principal: list  # per item; stays 0 for a pension, which has no invested principal
    failed_step: Any  # 0 while the path has not failed
    paid: Any = None  # tax of this step: (distributions withheld, capital gains, pension); all 0 without tax
    # 10.14: (what the investments were paid after withholding, what was taken out of the items before tax) in this step.
    # The first is counted only when the cash flow is asked for, or with tax.
    flows: Any = None


def initial_holdings(item: Item) -> list[float]:
    return [item.amount * weight for weight in item.weights]


def initial_principal(item: Item) -> float:
    return item.amount if item.kind == "investment" else 0.0


def item_yields(ctx: Context, item: Item, month: int) -> list[float]:
    return [float(ctx.material.yields[asset][month]) for asset in item.assets] if item.etf else []


def gross_sale(tax: Tax, need: float, realized: float, ratio: float, most: float) -> float:
    """The g with g - [f(X + g*ratio) - f(X)] = need (10.7 3), by bisection: the left side grows strictly with g."""
    low, high = 0.0, most
    for _ in range(200):
        middle = (low + high) / 2
        if middle - float(tax.owed(realized + middle * ratio) - tax.owed(realized)) < need:
            low = middle
        else:
            high = middle
    return (low + high) / 2


def value_after_tax(tax: Tax, holdings: list[float], basis: list[float], shares: list[float], realized: float) -> float:
    """V' of 10.7 4 by bisection: V' = V - [f(X + gain(V')) - f(X)] on [0, V + f(X)]."""
    value = sum_in_order(holdings)

    def gain(after: float) -> float:
        return sum_in_order((h - w * after) * (1 - b / h) for h, b, w in zip(holdings, basis, shares) if w * after < h)

    low, high = 0.0, value + float(tax.owed(realized))
    for _ in range(200):
        middle = (low + high) / 2
        if value - float(tax.owed(realized + gain(middle)) - tax.owed(realized)) - middle > 0:
            low = middle
        else:
            high = middle
    return (low + high) / 2


def simulate_path(ctx: Context, path: int, adjust_pct: float) -> Iterator[State]:
    """One path, one step at a time, in the order of 10.6."""
    tax = ctx.tax
    cash = ctx.cash
    holdings = [initial_holdings(item) for item in ctx.items]
    principal = [initial_principal(item) for item in ctx.items]
    basis = [list(item.basis) for item in ctx.items]
    realized = 0.0  # X, shared by every item
    failed_step = 0
    withheld = gains = pension = 0.0
    dividend = drawn = 0.0

    def state(t: int) -> State:
        paid = (0.0, 0.0, 0.0) if failed_step else (withheld, gains, pension)
        flows = (0.0, 0.0) if failed_step else (dividend, drawn)
        return State(t, cash, [list(h) for h in holdings], list(principal), failed_step, paid, flows)

    def buy(i: int, amount: float) -> None:
        holdings[i] = [h + amount * w for h, w in zip(holdings[i], ctx.items[i].weights)]
        if ctx.items[i].gains_taxed:
            basis[i] = [b + amount * w for b, w in zip(basis[i], ctx.items[i].weights)]

    yield state(0)
    for t in range(1, ctx.horizon + 1):
        if failed_step:
            yield state(t)
            continue
        month = ctx.material_at(path, t)
        withheld = gains = pension = 0.0
        dividend = drawn = 0.0
        # 1. returns; a January forgets what the year before realized
        if ctx.calendar_month(t) == 1:
            realized = 0.0
        cash *= ctx.cash_factor
        shock = ctx.shock_at(t)
        for i, item in enumerate(ctx.items):
            holdings[i] = [h * f for h, f in zip(holdings[i], item_factors(ctx, item, month, adjust_pct, shock))]
            if not item.etf or (tax is None and not ctx.cashflow):
                continue
            # 10.7 1: withholding on the share of the grown value that is this month's distribution
            for a, y in enumerate(item_yields(ctx, item, month)):
                distributed = holdings[i][a] * y / (1 + y)
                taken = 0.0 if tax is None else max(0.0, distributed) * tax.withholding
                holdings[i][a] -= taken
                withheld += taken
                if item.kind == "investment":
                    dividend += max(0.0, distributed) - taken
                if tax is not None and item.gains_taxed:
                    basis[i][a] = max(0.0, basis[i][a] + distributed - taken)
        # 2. the employer's pension money goes straight into its item, whatever the month brings
        for i, item in enumerate(ctx.items):
            if item.employer:
                buy(i, item.contribution[t])
        # 3. money in and out
        left = ctx.inflow[t] - ctx.outflow[t]
        if left >= 0:
            # 4. household pension money in item order, then the investment up to the cap, the rest stays cash
            for i, item in enumerate(ctx.items):
                if not item.employer:
                    paid = min(item.contribution[t], left)
                    buy(i, paid)
                    left -= paid
            if ctx.surplus is not None:
                bought = min(ctx.investment_cap[t], left)
                buy(ctx.surplus, bought)
                principal[ctx.surplus] += bought
                left -= bought
            cash += left
        else:
            # 5. cash, then the investments, then the open pensions; what is received counts, after tax
            short = -left
            used = min(cash, short)
            cash -= used
            short -= used
            for i in withdrawal_order(ctx, t):
                item = ctx.items[i]
                value = sum_in_order(holdings[i])
                if short <= 0 or value <= 0:
                    continue
                cost = sum_in_order(basis[i])
                if tax is not None and item.gains_taxed:
                    everything = value - float(tax.owed(realized + value - cost) - tax.owed(realized))
                elif tax is not None and item.kind == "pension":
                    everything = value * (1 - tax.pension)
                else:
                    everything = value
                if everything <= short:
                    sold, short = value, short - everything
                elif tax is not None and item.gains_taxed:
                    sold, short = gross_sale(tax, short, realized, (value - cost) / value, value), 0.0
                elif tax is not None and item.kind == "pension":
                    sold, short = short / (1 - tax.pension), 0.0
                else:
                    sold, short = short, 0.0
                if tax is not None and item.gains_taxed:
                    gain = value - cost if sold == value else sold * ((value - cost) / value)
                    gains += float(tax.owed(realized + gain) - tax.owed(realized))
                    realized += gain
                elif tax is not None and item.kind == "pension":
                    pension += sold * tax.pension
                drawn += sold
                kept = 0.0 if sold == value else 1 - sold / value
                holdings[i] = [h * kept for h in holdings[i]]
                principal[i] *= kept
                basis[i] = [b * kept for b in basis[i]]
            # 6. failure
            if short > SHORTFALL_LIMIT_KRW:
                failed_step = t
                cash = 0.0
                holdings = [[0.0] * len(h) for h in holdings]
                principal = [0.0] * len(principal)
                yield state(t)
                continue
        # 7. rebalance
        for i, item in enumerate(ctx.items):
            value = sum_in_order(holdings[i])
            due = rebalance_due(item.rule, t, ctx.calendar_month(t))
            if value <= 0 or not due:
                continue
            breached = None
            if due == "band":
                breached = breached_assets(item.weights, holdings[i], 0.0, item.rule["bandPct"], item.limits)
                if not breached:
                    continue
                if item.rule["policy"] == "full":
                    breached = None
            after = target_holdings(item.weights, holdings[i], breached, value)
            if sum_in_order(abs(a - h) for a, h in zip(after, holdings[i])) <= NOTIONAL_EPSILON * value:
                continue
            if tax is not None and item.gains_taxed:
                # 10.7 4: the weights after the trade stand, the value they apply to pays the tax
                shares = [a / value for a in after]
                worth = value_after_tax(tax, holdings[i], basis[i], shares, realized)
                after = [w * worth for w in shares]
                gain = sum_in_order((h - a) * (1 - b / h) for h, b, a in zip(holdings[i], basis[i], after) if a < h)
                gains += float(tax.owed(realized + gain) - tax.owed(realized))
                realized += gain
                basis[i] = [b * (a / h) if a < h else b + (a - h) for h, b, a in zip(holdings[i], basis[i], after)]
            holdings[i] = after
        yield state(t)


def sales_for(tax: Tax, need: np.ndarray, realized: np.ndarray, ratio: np.ndarray) -> np.ndarray:
    """`gross_sale` for every path, from the two straight pieces of net(g): under the deduction and over it."""
    before = tax.owed(realized)
    under = need - before
    over = (need - before + tax.gains * (realized - tax.deduction)) / (1 - tax.gains * ratio)
    return np.where(realized + under * ratio <= tax.deduction, under, over)


def values_after_tax(tax: Tax, value: np.ndarray, holdings: np.ndarray, basis: np.ndarray, shares: np.ndarray,
                     realized: np.ndarray) -> np.ndarray:
    """`value_after_tax` for every path. left(v) = V - [f(X + gain(v)) - f(X)] - v falls strictly and is straight
    between the values where an asset stops being sold (v = h/w) and where X + gain(v) crosses the deduction."""
    ratio = 1 - basis / np.where(holdings > 0, holdings, 1.0)  # an asset worth nothing is never sold
    before = tax.owed(realized)
    top = value + before

    def gain(v: np.ndarray) -> np.ndarray:
        total = np.zeros(len(v))
        for a in range(holdings.shape[1]):
            total = total + np.maximum(0.0, holdings[:, a] - shares[:, a] * v) * ratio[:, a]
        return total

    def left(v: np.ndarray) -> np.ndarray:
        return value - (tax.owed(realized + gain(v)) - before) - v

    ends = [np.zeros(len(value)), top]
    for a in range(holdings.shape[1]):
        stops = np.where(shares[:, a] > 0, holdings[:, a] / np.where(shares[:, a] > 0, shares[:, a], 1.0), 0.0)
        ends.append(np.clip(stops, 0.0, top))
    points = np.sort(np.stack(ends, axis=1), axis=1)
    signs = np.stack([left(points[:, j]) >= 0 for j in range(points.shape[1])], axis=1)
    at = np.clip(signs.sum(axis=1) - 1, 0, points.shape[1] - 2)
    rows = np.arange(len(value))
    low, high = points[rows, at], points[rows, at + 1]
    # the bend of f inside the piece
    bend = tax.deduction - realized
    gain_low, gain_high = gain(low), gain(high)
    crosses = (gain_low - bend) * (gain_high - bend) < 0
    where = low + np.where(crosses, (bend - gain_low) / np.where(crosses, gain_high - gain_low, 1.0), 0.0) * (high - low)
    above = left(where) >= 0
    low, high = np.where(crosses & above, where, low), np.where(crosses & ~above, where, high)
    left_low, left_high = left(low), left(high)
    fall = left_low - left_high
    return low + np.where(fall > 0, left_low * (high - low) / np.where(fall > 0, fall, 1.0), 0.0)


def rebalanced(item: Item, holdings: np.ndarray, step: int, calendar_month: int) -> tuple[np.ndarray, np.ndarray]:
    """Step 7 for every path at once, before any tax: the holdings and which paths traded. `holdings` is paths x assets."""
    due = rebalance_due(item.rule, step, calendar_month)
    if not due:
        return holdings, np.zeros(len(holdings), dtype=bool)
    value = np.zeros(len(holdings))
    for a in range(len(item.weights)):
        value = value + holdings[:, a]
    alive = value > 0
    weights = np.array(item.weights)
    target = value[:, None] * weights
    after = target
    if due == "band":
        share = holdings / np.where(alive, value, 1.0)[:, None]
        band = item.rule["bandPct"] / 100
        breached = np.zeros(holdings.shape, dtype=bool)
        for a, (low, high) in enumerate(item.limits):
            if low is None and high is None:
                breached[:, a] = np.abs(share[:, a] - weights[a]) > band
            else:
                above = share[:, a] > high if high is not None else share[:, a] - weights[a] > band
                below = share[:, a] < low if low is not None else weights[a] - share[:, a] > band
                breached[:, a] = above | below
        alive = alive & breached.any(axis=1)
        if item.rule["policy"] == "partial":
            kept_value = np.zeros(len(holdings))
            taken = np.zeros(len(holdings))
            for a in range(len(item.weights)):
                kept_value = kept_value + np.where(breached[:, a], 0.0, holdings[:, a])
                taken = taken + np.where(breached[:, a], target[:, a], 0.0)
            shared = holdings * (value - taken)[:, None] / np.where(kept_value > 0, kept_value, 1.0)[:, None]
            after = np.where(breached | (kept_value <= 0)[:, None], target, shared)
    traded = np.zeros(len(holdings))
    for a in range(len(item.weights)):
        traded = traded + np.abs(after[:, a] - holdings[:, a])
    moved = alive & (traded > NOTIONAL_EPSILON * value)
    return np.where(moved[:, None], after, holdings), moved


def row_sums(columns: np.ndarray) -> np.ndarray:
    """Each row of a paths x assets array added front to back (10.15)."""
    total = np.zeros(len(columns))
    for a in range(columns.shape[1]):
        total = total + columns[:, a]
    return total


def simulate(ctx: Context, adjust_pct: float) -> Iterator[State]:
    """All paths together. A failed path is computed on and zeroed, which leaves it at zero for good."""
    paths, tax = ctx.paths, ctx.tax
    cash = np.full(paths, ctx.cash)
    holdings = [np.tile(initial_holdings(item), (paths, 1)) for item in ctx.items]
    principal = [np.full(paths, initial_principal(item)) for item in ctx.items]
    basis = [np.tile(item.basis, (paths, 1)) for item in ctx.items]
    realized = np.zeros(paths)  # X, shared by every item
    failed_step = np.zeros(paths, dtype=np.int64)
    months = range(len(ctx.material.months))
    factors = [np.array([item_factors(ctx, item, m, adjust_pct) for m in months]) for item in ctx.items]
    # the same table for the steps of a crash window
    crashed = [] if ctx.shock is None else [
        np.array([item_factors(ctx, item, m, adjust_pct, ctx.shock) for m in months]) for item in ctx.items]
    yields = [np.array([item_yields(ctx, item, m) for m in months]) if item.etf and (tax is not None or ctx.cashflow) else None
              for item in ctx.items]
    starts = np.array(ctx.blocks, dtype=np.int64)

    def buy(i: int, amount: float) -> None:
        bought = amount * np.array(ctx.items[i].weights)  # the same for every path
        holdings[i] = holdings[i] + bought
        if tax is not None and ctx.items[i].gains_taxed:
            basis[i] = basis[i] + bought

    untaxed = np.zeros((3, paths))  # what every step pays without tax; never written to
    yield State(0, cash, list(holdings), list(principal), failed_step, untaxed, np.zeros((2, paths)))
    for t in range(1, ctx.horizon + 1):
        month = (starts[:, (t - 1) // 12] + (t - 1) % 12) % len(ctx.material.months)
        shock = ctx.shock_at(t)
        if shock is not None and shock.historical:  # every path walks the same month of the episode
            month = np.full(paths, shock.first + t - shock.start)
        paid = untaxed if tax is None else np.zeros((3, paths))  # withheld, capital gains, pension
        flows = np.zeros((2, paths))  # dividends of the investments after withholding, gross amount taken out of items
        if ctx.calendar_month(t) == 1:
            realized = np.zeros(paths)
        cash = cash * ctx.cash_factor
        holdings = [h * factor[month] for h, factor in zip(holdings, factors if shock is None else crashed)]
        principal = list(principal)
        basis = list(basis)
        for i, item in enumerate(ctx.items):
            if yields[i] is None:
                continue
            y = yields[i][month]
            distributed = holdings[i] * y / (1 + y)
            taken = np.maximum(0.0, distributed) * (0.0 if tax is None else tax.withholding)
            holdings[i] = holdings[i] - taken
            if item.kind == "investment":
                flows[0] += row_sums(np.maximum(0.0, distributed) - taken)
            if tax is None:
                continue
            paid[0] += row_sums(taken)
            if item.gains_taxed:
                basis[i] = np.maximum(0.0, basis[i] + distributed - taken)
        for i, item in enumerate(ctx.items):
            if item.employer:
                buy(i, item.contribution[t])
        left = ctx.inflow[t] - ctx.outflow[t]
        short = np.zeros(paths)
        if left >= 0:
            # What a month leaves is the same on every path, so these stay plain numbers.
            for i, item in enumerate(ctx.items):
                if not item.employer:
                    amount = min(item.contribution[t], left)
                    buy(i, amount)
                    left -= amount
            if ctx.surplus is not None:
                bought = min(ctx.investment_cap[t], left)
                buy(ctx.surplus, bought)
                principal[ctx.surplus] = principal[ctx.surplus] + bought
                left -= bought
            cash = cash + left
        else:
            short = np.full(paths, -left)
            used = np.minimum(cash, short)
            cash = cash - used
            short = short - used
            for i in withdrawal_order(ctx, t):
                item = ctx.items[i]
                value = row_sums(holdings[i])
                selling = (short > 0) & (value > 0)
                safe = np.where(value > 0, value, 1.0)
                # what selling the whole item would bring, and what has to be sold to bring `short`
                if tax is not None and item.gains_taxed:
                    cost = row_sums(basis[i])
                    ratio = (value - cost) / safe
                    whole = value - (tax.owed(realized + value - cost) - tax.owed(realized))
                    needed = sales_for(tax, short, realized, ratio)
                elif tax is not None and item.kind == "pension":
                    whole = value * (1 - tax.pension)
                    needed = short / (1 - tax.pension)
                else:
                    whole, needed = value, short
                everything = selling & (whole <= short)
                sold = np.where(everything, value, np.where(selling, needed, 0.0))
                if tax is not None and item.gains_taxed:
                    gain = np.where(everything, value - cost, np.where(selling, sold * ratio, 0.0))
                    paid[1] += tax.owed(realized + gain) - tax.owed(realized)
                    realized = realized + gain
                elif tax is not None and item.kind == "pension":
                    paid[2] += sold * tax.pension
                flows[1] += sold
                kept = np.where(everything, 0.0, np.where(selling, 1 - sold / safe, 1.0))
                holdings[i] = holdings[i] * kept[:, None]
                principal[i] = principal[i] * kept
                if tax is not None and item.gains_taxed:
                    basis[i] = basis[i] * kept[:, None]
                short = np.where(everything, short - whole, np.where(selling, 0.0, short))
        failed_step = np.where((failed_step == 0) & (short > SHORTFALL_LIMIT_KRW), t, failed_step)
        alive = failed_step == 0
        cash = np.where(alive, cash, 0.0)
        holdings = [np.where(alive[:, None], h, 0.0) for h in holdings]
        principal = [np.where(alive, c, 0.0) for c in principal]
        for i, item in enumerate(ctx.items):
            h = holdings[i]
            after, moved = rebalanced(item, h, t, ctx.calendar_month(t))
            if tax is not None and item.gains_taxed and moved.any():
                at = np.nonzero(moved)[0]  # only the paths that traded
                before, cost, x = h[at], basis[i][at], realized[at]
                value = row_sums(before)
                shares = after[at] / value[:, None]
                worth = values_after_tax(tax, value, before, cost, shares, x)
                traded = shares * worth[:, None]
                gain = row_sums(np.maximum(0.0, before - traded) * (1 - cost / np.where(before > 0, before, 1.0)))
                paid[1][at] += tax.owed(x + gain) - tax.owed(x)
                realized = realized.copy()
                realized[at] = x + gain
                kept = np.where(traded < before, traded / np.where(before > 0, before, 1.0), 1.0)
                basis[i] = basis[i].copy()
                basis[i][at] = cost * kept + np.maximum(0.0, traded - before)
                after = after.copy()
                after[at] = traded
            holdings[i] = after
        if tax is not None:  # what a path paid in the month it failed, and after, is not counted (10.10 5)
            paid = np.where(alive, paid, 0.0)
        flows = np.where(alive, flows, 0.0)  # nor is what it was paid or took out (10.14 2)
        yield State(t, cash, list(holdings), list(principal), failed_step, paid, flows)


# ---------------------------------------------------------------- 10.10, 10.11 results


def bands(values: np.ndarray) -> dict[str, float]:
    ordered = np.sort(values)
    result = {}
    for p in (5, 25, 50, 75, 95):
        h = (len(ordered) - 1) * p
        low, rest = h // 100, h % 100
        value = ordered[low] if rest == 0 else ordered[low] + rest / 100 * (ordered[low + 1] - ordered[low])
        result[f"p{p}"] = float(value)
    return result


def probability(successes: int, paths: int) -> dict[str, Any]:
    q, z, n = successes / paths, WILSON_Z, paths
    d = 1 + z * z / n
    middle = (q + z * z / (2 * n)) / d
    half = z / d * math.sqrt(q * (1 - q) / n + z * z / (4 * n * n))
    return {"successes": successes, "paths": paths, "value": q, "low95": max(0.0, middle - half), "high95": min(1.0, middle + half)}


def independence(multiple: float, paths: int, reached_by_point: list[int]) -> dict[str, Any]:
    """10.13 from the number of paths that have reached the target by each point 0..T-1."""
    def first_point(percent: int) -> int | None:
        return next((t for t, count in enumerate(reached_by_point) if count * 100 >= percent * paths), None)

    return {
        "multiple": multiple,
        "reachedPaths": reached_by_point[-1],
        "p25Step": first_point(25),
        "p50Step": first_point(50),
        "p75Step": first_point(75),
    }


def retirement_search(plan: dict, options: dict, material: Material, adjust_pct: float) -> dict[str, Any]:
    """10.12 as defined: the whole plan, on the same paths, once for every candidate retirement age."""
    threshold = plan["successThresholdPct"]
    by_age = []
    earliest = None
    for age in range(int(plan["currentAge"]), int(plan["endAge"])):
        ctx = build_context({**plan, "retirementAge": age}, options, material)
        for state in simulate(ctx, adjust_pct):
            pass  # only the last point says which paths made it
        successes = int(np.count_nonzero(state.failed_step == 0))
        if earliest is None and successes * 100 >= threshold * ctx.paths:
            earliest = age
        by_age.append({"age": age, "success": probability(successes, ctx.paths)})
    return {"thresholdPct": threshold, "earliestAge": earliest, "byAge": by_age}


def planned_amounts(ctx: Context, t: int) -> list[float]:
    """10.14: what both tables show of a step's plan: income, spending, loan, one-off housing money (10.18 35)."""
    home = ctx.housing
    return [ctx.income[t], ctx.expenses[t] + home.living[t], home.repayment[t], home.paid[t] - home.received[t]]


def tax_paid(sums: np.ndarray) -> dict[str, Any]:
    """TaxPaid from a 3 x paths array. The total is a percentile of each path's sum, not a sum of percentiles (10.18 24)."""
    return {
        "withholdingKrw": bands(sums[0]),
        "capitalGainsTaxKrw": bands(sums[1]),
        "pensionTaxKrw": bands(sums[2]),
        "totalKrw": bands(sums[0] + sums[1] + sums[2]),
    }


class Years:
    """10.14 2: the steps gathered by calendar year. Planned amounts are the same on every path; dividends, withdrawals
    and tax are summed by path over the year and then take the middle value (10.11). Each real amount is divided by the
    price level of its own step before it is added."""

    def __init__(self, ctx: Context):
        self.ctx = ctx
        investments = [item for item in ctx.items if item.kind == "investment"]
        # An unknown dividend is not zero: only fixed rates among the investments leave it unknown.
        self.unknown = bool(investments) and not any(item.etf for item in investments)
        self.partial = any(item.etf for item in investments) and not all(item.etf for item in investments)
        self.rows: list[dict] = []
        self.start()

    def start(self) -> None:
        self.months = 0
        self.planned = np.zeros((2, 4))  # [nominal, real] x planned_amounts
        self.summed = np.zeros((2, 3, self.ctx.paths))  # [nominal, real] x [dividend, withdrawal, tax] x path

    def add(self, state: State) -> None:
        ctx, t = self.ctx, state.step
        month = ctx.as_of + t
        level = ctx.price[t]
        flows = np.stack([state.flows[0], state.flows[1], state.paid[0] + state.paid[1] + state.paid[2]])
        planned = np.array(planned_amounts(ctx, t))
        self.months += 1
        self.planned[0] += planned
        self.planned[1] += planned / level
        self.summed[0] += flows
        self.summed[1] += flows / level
        if month % 12 == 11 or t == ctx.horizon:
            self.close(month // 12, state)

    def close(self, year: int, state: State) -> None:
        def side(k: int) -> dict[str, Any]:
            return {
                "incomeKrw": float(self.planned[k][0]),
                "spendingKrw": float(self.planned[k][1]),
                "loanKrw": float(self.planned[k][2]),
                "housingOneOffKrw": float(self.planned[k][3]),
                "dividendKrw": None if self.unknown else bands(self.summed[k][0])["p50"],
                "withdrawalKrw": bands(self.summed[k][1])["p50"],
                "taxKrw": bands(self.summed[k][2])["p50"],
            }

        nominal = side(0)
        spending, dividend = nominal["spendingKrw"], nominal["dividendKrw"]
        self.rows.append({
            "year": year,
            "months": self.months,
            "failedPaths": int(np.count_nonzero(state.failed_step)),
            "coverage": None if dividend is None or spending == 0 else dividend / spending,
            "dividendPartial": self.partial,
            "nominal": nominal,
            "real": side(1),
            "marks": list(self.ctx.marks.get(year, [])),
        })
        self.start()


def next_twelve(ctx: Context) -> list[dict]:
    """10.14 1: planned money of the first steps and what the investments of point 0 would be paid, from the last twelve
    material months. No path, no return adjustment and no crash enters."""
    rows = []
    for t in range(1, min(12, ctx.horizon) + 1):
        calendar_month = ctx.calendar_month(t)
        dividends = []
        for item in ctx.items:
            if item.kind != "investment":
                continue
            gross: float | None = 0.0
            if not item.etf or calendar_month not in ctx.material.trailing_months:
                gross = None
            else:
                for asset, held in zip(item.assets, initial_holdings(item)):
                    paid = ctx.material.trailing[asset][calendar_month]
                    if paid is None:
                        gross = None
                        break
                    gross += max(0.0, held * paid)
            net = None if gross is None else gross * (1 - (0.0 if ctx.tax is None else ctx.tax.withholding))
            dividends.append(None if gross is None else {"grossKrw": gross, "netKrw": net})
        income, spending, loan, one_off = planned_amounts(ctx, t)
        rows.append({
            "step": t,
            "month": month_name(ctx.as_of + t),
            "incomeKrw": income,
            "spendingKrw": spending,
            "loanKrw": loan,
            "housingOneOffKrw": one_off,
            "dividends": dividends,
        })
    return rows


def run_once(ctx: Context, adjust_pct: float, trace_paths: list[int] | None) -> dict[str, Any]:
    traces = [
        {
            "path": k,
            "blockStarts": list(ctx.blocks[k]),
            "failedStep": None,
            "steps": [],
        }
        for k in trace_paths or []
    ]
    rows = []
    reached = np.zeros(ctx.paths, dtype=bool)  # 10.13: the target has been met at some point so far
    reached_by_point = []
    nominal = np.zeros((3, ctx.paths))  # 10.10 5: tax paid by each path, by kind
    real = np.zeros((3, ctx.paths))  # the same, each step over its price level first
    years = Years(ctx) if ctx.cashflow else None
    for state in simulate(ctx, adjust_pct):
        t = state.step
        if years is not None and t > 0:
            years.add(state)
        if ctx.tax is not None:
            nominal += state.paid
            real += state.paid / ctx.price[t]
        investment = np.zeros(ctx.paths)
        principal = np.zeros(ctx.paths)
        values = []  # of each item, the sum of its assets
        for holdings, paid_in in zip(state.holdings, state.principal):
            value = np.zeros(ctx.paths)
            for a in range(holdings.shape[1]):
                value = value + holdings[:, a]
            values.append(value)
            principal = principal + paid_in
        for item, value in zip(ctx.items, values):
            if item.kind == "investment":
                investment = investment + value
        if t < ctx.horizon:
            spending = ctx.spending_if_retired[t]
            if spending > 0:
                need = ctx.fi_multiple * 12 * spending * (1 - 1e-12)
                reached = reached | ((state.failed_step == 0) & (investment >= need))
            reached_by_point.append(int(np.count_nonzero(reached)))
        spendable = state.cash + investment
        net_worth = state.cash
        for item, value in zip(ctx.items, values):
            net_worth = net_worth + value
            # A pension can be spent at point t once the age there has reached accessAge (10.6).
            if item.kind == "pension" and ctx.m0 + t >= 12 * item.access_age:
                spendable = spendable + value
        # Deposits and homes less the loan are worth something but cannot be spent; a failed path counts none of it.
        net_worth = net_worth + np.where(state.failed_step == 0, ctx.housing.worth[t], 0.0)
        if t == 0 or (ctx.m0 + t) % 12 == 0:
            rows.append({
                "step": t,
                "month": month_name(ctx.as_of + t),
                "ageMonths": ctx.m0 + t,
                "priceLevel": ctx.price[t],
                "failedPaths": int(np.count_nonzero(state.failed_step)),
                "spendableKrw": bands(spendable),
                "investmentKrw": bands(investment),
                "principalKrw": bands(principal),
                "netWorthKrw": bands(net_worth),
            })
        for trace in traces:
            k = trace["path"]
            if trace["failedStep"] is not None:
                continue
            failed = int(state.failed_step[k])
            trace["failedStep"] = failed or None
            trace["steps"].append({
                "step": t,
                "material": None if t == 0 else ctx.material.months[ctx.material_at(k, t)],
                "inflowKrw": ctx.inflow[t],
                "outflowKrw": ctx.outflow[t],
                "taxKrw": float(state.paid[0][k] + state.paid[1][k] + state.paid[2][k]),
                "cashKrw": float(state.cash[k]),
                "assetsKrw": [float(value[k]) for value in values],
                "spendableKrw": float(spendable[k]),
                "netWorthKrw": float(net_worth[k]),
            })
    run: dict[str, Any] = {
        "success": probability(int(np.count_nonzero(state.failed_step == 0)), ctx.paths),
        # 10.18 38: the paths whose failing step is one a home is bought in.
        "purchaseShortfallPaths": int(np.count_nonzero(np.isin(state.failed_step, ctx.housing.purchase_steps))),
        "rows": rows,
        "fi": independence(ctx.fi_multiple, ctx.paths, reached_by_point),
    }
    if ctx.tax is not None:
        run["tax"] = {"nominal": tax_paid(nominal), "real": tax_paid(real)}
    if years is not None:
        run["years"] = years.rows
    if trace_paths is not None:
        run["traces"] = traces
    return run


def warnings_for(ctx: Context, plan: dict) -> list[dict]:
    codes = []
    if len(ctx.material.months) < 120:
        codes.append(("short_history", "the material is shorter than 120 months"))
    growth = [item["growth"]["kind"] for item in plan["assets"]]
    if "fixed" in growth:
        codes.append(("fixed_return", "a fixed rate shows no risk"))
    if "proxy" in growth:
        codes.append(("proxy_asset", "one ETF stands in for what is held"))
    rules = [item.rule["kind"] for item in ctx.items]
    if "band" in rules:
        codes.append(("band_month_end", "the band is checked at month ends"))
    if "composite" in rules:
        codes.append(("composite_month_end", "the composite rule is moved to month ends"))
    # READING: `bounds` with no limit in it ({} or {"A": {}}) has no effect and does not warn (section 4, 해석 확정 12).
    if any(rule not in ("band", "composite") and any(x is not None for pair in item.limits for x in pair) for rule, item in zip(rules, ctx.items)):
        codes.append(("bounds_unused", "bounds have no effect with this rule"))
    if ctx.tax is not None:
        codes.append(("tax_is_estimate", "the taxes are an estimate"))
        if any(item.gains_taxed and "costBasisKrw" not in entry and entry["amountKrw"] > 0
               for item, entry in zip(ctx.items, plan["assets"])):
            codes.append(("cost_basis_assumed", "today's value is taken as what was paid"))
    return [{"code": code, "message": message} for code, message in codes]


def all_finite(value: Any) -> bool:
    if isinstance(value, dict):
        return all(all_finite(v) for v in value.values())
    if isinstance(value, list):
        return all(all_finite(v) for v in value)
    return not isinstance(value, float) or math.isfinite(value)


def crash_numbers(plan: dict, material: Material, shock: Shock) -> dict[str, Any]:
    """10.8 3: what the whole episode did, with the actual exchange rate whatever `fx` says and whether or not the window
    was walked (10.18 2)."""
    months = range(shock.first, shock.first + shock.months)
    fx = 1.0
    for m in months:
        fx *= float(material.actual_fx[m])
    assets = []
    for asset in used_assets(plan):
        dollars = won = 1.0
        for m in months:
            growth = float(material.growth[asset][m])
            dollars *= growth
            won *= growth * float(material.actual_fx[m])
        assets.append({"assetId": asset, "usdReturn": dollars - 1, "krwReturn": won - 1})
    return {"fxChange": fx - 1, "assets": assets}


def run_plan(plan: dict, options: dict, material: Material, scenario_id: str | None) -> dict[str, Any]:
    """One ScenarioRun of 10.10: the base plan, or a plan with a scenario's changes laid over it."""
    ctx = build_context(plan, options, material)
    trace_paths = [int(k) for k in options["tracePaths"]] if "tracePaths" in options else None

    def run_at(adjust_pct: float) -> dict[str, Any]:
        run = run_once(ctx, adjust_pct, trace_paths)
        if options.get("retirementSearch", False):
            run["retirement"] = retirement_search(plan, options, material, adjust_pct)
        return run

    run = {
        "status": "ok",
        "scenarioId": scenario_id,
        "main": run_at(plan["returnAdjustPct"]),
        "lowered": run_at(plan["returnAdjustPct"] - 2),
        "warnings": warnings_for(ctx, plan),
    }
    if ctx.shock is not None and ctx.shock.historical:
        run["crash"] = crash_numbers(plan, material, ctx.shock)
    if ctx.cashflow:
        run["next12"] = next_twelve(ctx)
    return run


def run_scenario(dataset: dict, plan: dict, index: int, options: dict) -> dict[str, Any]:
    """10.4 steps 6 and 7 for one scenario. Its failure takes its own place and nothing else (10.4)."""
    try:
        merged = scenario_plan(plan, index, dataset)
        material = build_material(dataset, merged)
        crash = merged.get("crash")
        if crash is not None and crash["kind"] == "historical" and episode_months(crash["episode"], material) is None:
            raise Failure("crash_unavailable", f"scenarios[{index}].changes.crash.episode", "not in the material")
        run = run_plan(merged, options, material, plan["scenarios"][index]["id"])
        if not all_finite(run):
            raise Failure("non_finite_result", None)
        return run
    except Failure as failure:
        return failure.outcome


def run_forecast(dataset: Any, plan: Any, options: Any) -> dict[str, Any]:
    """CONTRACT 10: the whole outcome, a result or the first failure in the order of 10.4."""
    try:
        error = refusal(dataset_error, dataset)
        if error is not None:
            raise Failure("invalid_dataset", None, error)
        check_options(options)
        check_version(plan)
        check_plan(plan, dataset)
        chosen = chosen_scenarios(plan, options)
        with np.errstate(over="ignore", invalid="ignore"):
            material = build_material(dataset, plan)
            result = {
                "status": "ok",
                "paths": int(options["paths"]),
                "seed": int(options["seed"]),
                "material": {"firstMonth": material.months[0], "lastMonth": material.months[-1], "months": len(material.months)},
                "base": run_plan(plan, options, material, None),
                "scenarios": [],
            }
            if not all_finite(result):
                raise Failure("non_finite_result", None)
            result["scenarios"] = [run_scenario(dataset, plan, index, options) for index in chosen]
        return result
    except Failure as failure:
        return failure.outcome


# ---------------------------------------------------------------- 10.15 comparison

# Compared exactly whatever their JSON spelling (10.15, 10.18 13).
EXACT_NUMBERS = frozenset(
    "step path paths seed months ageMonths failedPaths failedStep successes purchaseShortfallPaths reachedPaths "
    "p25Step p50Step p75Step earliestAge age year days blockStarts".split()
)


def differences(expected: Any, actual: Any, *, subset: bool = True) -> list[str]:
    """Where `actual` departs from `expected` under 10.15. With `subset`, keys `expected` leaves out are ignored (goldens).

    A failure's `message` is never compared, nor `gaps` against a golden; warnings are a set of codes.
    """
    found: list[str] = []

    def walk(e: Any, a: Any, where: str, field: str, money_below: bool) -> None:
        if isinstance(e, dict):
            if not isinstance(a, dict):
                found.append(f"{where}: {a!r} is not an object")
                return
            if not subset and set(e) != set(a):
                found.append(f"{where}: keys {sorted(set(e) ^ set(a))} are on one side only")
            for key, value in e.items():
                if key == "message" or (key == "gaps" and subset):
                    continue
                if key not in a:
                    found.append(f"{where}.{key}: missing")
                elif key == "warnings":
                    codes = [{w["code"] for w in side} for side in (value, a[key])]
                    if codes[0] != codes[1]:
                        found.append(f"{where}.{key}: {sorted(codes[1])} != {sorted(codes[0])}")
                else:
                    # The five percentile keys carry no meaning of their own; they take their parent's.
                    percentile = re.fullmatch(r"p\d+", key) is not None
                    walk(value, a[key], f"{where}.{key}", field if percentile else key, money_below or key.endswith("Krw"))
        elif isinstance(e, list):
            if not isinstance(a, list) or len(a) != len(e):
                found.append(f"{where}: length differs")
                return
            for i, (left, right) in enumerate(zip(e, a)):
                walk(left, right, f"{where}[{i}]", field, money_below)
        elif is_number(e):
            if not is_number(a):
                found.append(f"{where}: {a!r} != {e!r}")
                return
            if field in EXACT_NUMBERS:
                limit = 0.0
            elif money_below:
                limit = max(0.01, 1e-9 * abs(e))
            else:
                limit = 1e-9 * max(1.0, abs(e))
            if not abs(a - e) <= limit:
                found.append(f"{where}: {a!r} != {e!r}")
        elif type(e) is not type(a) or e != a:
            found.append(f"{where}: {a!r} != {e!r}")

    walk(expected, actual, "$", "", False)
    return found


# ---------------------------------------------------------------- the case matrix

DEFAULT_PATHS, DEFAULT_SEED = 5000, 20261224  # 10.2, the screen's defaults
MIXED_WEIGHTS = {"SPY": 40, "QQQ": 20, "SCHD": 15, "GLD": 15, "SGOV": 10}


def build_cases() -> list[dict]:
    """Plans with real asset ids and made-up money. No value of any series is in here.

    `expect` is "ok" or the failure reason: a case both sides refuse for another reason (a mistyped asset) must not
    pass.
    """
    cases: list[dict] = []

    def portfolio(weights: dict, rule: dict | None = None, bounds: dict | None = None) -> dict:
        growth: dict[str, Any] = {"kind": "portfolio", "weights": dict(weights), "rebalance": rule or {"kind": "none"}}
        if bounds is not None:
            growth["bounds"] = bounds
        return growth

    def plan(growth: dict | None = None, amount: float = 100_000_000, **changes: Any) -> dict:
        base = {
            "kind": "life-plan", "schemaVersion": 1, "asOf": "2026-12", "currentAge": 40, "currentAgeMonths": 5,
            "endAge": 55, "retirementAge": 48, "inflationPct": 2, "returnAdjustPct": 0, "successThresholdPct": 90,
            "fiMultiple": 25, "cash": {"amountKrw": 20_000_000, "annualRatePct": 2.5},
            "assets": [{"id": "invest", "name": "투자자산", "kind": "investment", "amountKrw": amount,
                        "growth": growth or portfolio({"SPY": 100})}],
            "incomes": [{"id": "salary", "name": "월급", "kind": "work", "monthlyKrw": 4_000_000}],
            "expenses": [{"id": "living", "name": "생활비", "monthlyKrw": 2_500_000}],
        }
        base.update(changes)
        return base

    def add(case_id: str, the_plan: Any, expect: str = "ok", paths: int = 200, seed: int = DEFAULT_SEED,
            trace: list[int] | None = [0, 1, 2, 3, 57, 99], mutations: list[dict] | None = None,
            options: Any = None) -> None:
        if options is None:
            options = {"paths": paths, "seed": seed}
            if trace is not None:
                options["tracePaths"] = trace
        case = {"id": case_id, "expect": expect, "plan": the_plan, "options": options}
        if mutations:
            case["mutations"] = mutations
        cases.append(case)

    # Every rebalance rule on the same several assets.
    rules = {
        "none": {"kind": "none"},
        **{period: {"kind": "calendar", "period": period} for period in ("monthly", "quarterly", "semiannual", "annual")},
        "interval5": {"kind": "interval", "months": 5},
        "band_full": {"kind": "band", "bandPct": 3, "policy": "full"},
        "band_partial": {"kind": "band", "bandPct": 3, "policy": "partial"},
        "composite_full": {"kind": "composite", "bandPct": 4, "policy": "full"},
        "composite_partial": {"kind": "composite", "bandPct": 4, "policy": "partial"},
    }
    for name, rule in rules.items():
        add(f"rule_{name}", plan(portfolio(MIXED_WEIGHTS, rule)))
    add("rule_band_bounds", plan(portfolio(MIXED_WEIGHTS, {"kind": "band", "bandPct": 30, "policy": "partial"},
                                           {"SPY": {"maxPct": 43}, "QQQ": {"minPct": 18}})))
    # One-sided limits in a narrow band: the side without a limit follows bandPct.
    add("rule_band_upper_limit_only", plan(portfolio(MIXED_WEIGHTS, {"kind": "band", "bandPct": 3, "policy": "full"},
                                                     {asset: {"maxPct": pct + 20} for asset, pct in MIXED_WEIGHTS.items()})))
    add("rule_calendar_bounds_unused", plan(portfolio(MIXED_WEIGHTS, rules["annual"], {"SPY": {"maxPct": 60}})))

    # The screen's size: 5,000 paths over a long life.
    add("default_size", plan(portfolio(MIXED_WEIGHTS, rules["composite_partial"]), endAge=95, retirementAge=60),
        paths=DEFAULT_PATHS, trace=[0, 1, 2499, 4999])

    # Money in and out.
    heavy = [{"id": "living", "name": "생활비", "monthlyKrw": 3_000_000},
             {"id": "care", "name": "의료비", "monthlyKrw": 1_500_000, "from": 70, "growthPct": 5}]
    add("withdrawal_mixed", plan(portfolio({"QLD": 50, "SPY": 30, "SGOV": 20}, rules["annual"]), endAge=80,
                                 expenses=heavy), paths=500, trace=list(range(0, 500, 25)))
    add("flows_of_every_kind", plan(
        portfolio({"VOO": 50, "QQQM": 30, "GLDM": 20}, rules["quarterly"]), returnAdjustPct=1.5,
        monthlyInvestment={"amountKrw": 900_000, "growthPct": 4},
        incomes=[{"id": "salary", "name": "월급", "kind": "work", "monthlyKrw": 4_500_000, "growthPct": 3.5},
                 {"id": "side", "name": "부업", "kind": "other", "monthlyKrw": 500_000, "from": 42, "to": 50},
                 {"id": "public", "name": "국민연금", "kind": "pension", "monthlyKrw": 900_000, "from": 52, "growthPct": 0}],
        expenses=[{"id": "living", "name": "생활비", "monthlyKrw": 2_700_000},
                  {"id": "school", "name": "학비", "monthlyKrw": 1_200_000, "from": 41, "to": "retirement"},
                  {"id": "travel", "name": "여행", "monthlyKrw": 800_000, "from": "retirement", "to": 53}]))
    # A cap without growthPct follows prices, and leaves the rest as cash.
    add("cap_follows_prices", plan(inflationPct=4, monthlyInvestment={"amountKrw": 500_000}))
    # 10.6 step 6: a shortfall either side of 0.01 won, in the one step before 41. Cash only, no interest, no prices.
    for name, spend in (("under", 1000.005), ("over", 1000.02)):
        add(f"shortfall_{name}_a_hundredth", plan(
            assets=[], currentAgeMonths=11, inflationPct=0, cash={"amountKrw": 1000, "annualRatePct": 0}, incomes=[], endAge=42, retirementAge=42,
            expenses=[{"id": "once", "name": "once", "monthlyKrw": spend, "to": 41}]), paths=3, trace=[0])
    add("surplus_named", plan(portfolio({"SCHD_ALT_DVY": 60, "VDIGX": 40}), surplusAssetId="invest",
                              inflationPct=-1, returnAdjustPct=-3))
    add("retire_now_all_fail", plan(amount=1_000_000, retirementAge=40, cash={"amountKrw": 0, "annualRatePct": -2}))
    add("never_retires", plan(endAge=60, retirementAge=60))
    add("sells_everything_then_saves", plan(
        amount=5_000_000, cash={"amountKrw": 0, "annualRatePct": 0},
        expenses=[{"id": "once", "name": "목돈", "monthlyKrw": 9_000_000, "from": 42, "to": 43}]))
    add("cash_only", plan(assets=[]), paths=3, trace=[0, 2])
    add("starts_empty", plan(portfolio({"QQQ": 100}), amount=0))
    add("last_seed", plan(portfolio({"SPY": 70, "GLD": 30}, rules["monthly"])), seed=2**53 - 1, paths=64, trace=[63, 0])
    add("seed_zero_no_traces", plan(), seed=0, trace=None)
    add("empty_trace_paths", plan(), trace=[])
    add("zero_weight_unknown_asset", plan(portfolio({"ZZZ": 0, "SPY": 55, "SGOV": 45}, rules["band_full"])))

    # Several items, pensions, proxies and fixed rates (#131).
    def invest(item_id: str, amount: float, growth: dict | None = None, **more: Any) -> dict:
        return {"id": item_id, "name": item_id, "kind": "investment", "amountKrw": amount,
                "growth": growth or portfolio({"SPY": 100}), **more}

    def pension(item_id: str, amount: float, access: int, growth: dict | None = None, pay: float | None = None,
                source: str = "household", rise: float | None = None) -> dict:
        item: dict[str, Any] = {"id": item_id, "name": item_id, "kind": "pension", "amountKrw": amount,
                                "growth": growth or portfolio({"SPY": 100}), "accessAge": access}
        if pay is not None:
            item["contribution"] = {"monthlyKrw": pay, "source": source, **({} if rise is None else {"growthPct": rise})}
        return item

    def fixed(rate: float) -> dict:
        return {"kind": "fixed", "annualRatePct": rate}

    def proxy(asset: str) -> dict:
        return {"kind": "proxy", "assetId": asset}

    def spending(monthly: float, **more: Any) -> list[dict]:
        return [{"id": "living", "name": "생활비", "monthlyKrw": monthly, **more}]

    def salary(monthly: float, **more: Any) -> list[dict]:
        return [{"id": "salary", "name": "월급", "kind": "work", "monthlyKrw": monthly, **more}]

    # Cash, then the investments in input order, then the open pensions in input order. A pension comes first in the list.
    add("items_withdrawal_order", plan(retirementAge=42, cash={"amountKrw": 10_000_000, "annualRatePct": 2}, assets=[
        pension("irp", 40_000_000, 40, proxy("SPY")), invest("first", 30_000_000),
        pension("late", 40_000_000, 52, fixed(4)), invest("second", 30_000_000, fixed(3)),
        pension("saver", 40_000_000, 45, portfolio({"QQQ": 60, "SGOV": 40}, rules["annual"])),
    ], expenses=spending(3_000_000)), trace=[0, 1, 5, 19])
    add("items_withdrawal_reaches_every_pension", plan(retirementAge=42, endAge=58, assets=[
        invest("first", 80_000_000, fixed(1)), pension("late", 200_000_000, 50, proxy("SCHD")),
        invest("second", 80_000_000, proxy("GLD")), pension("open", 80_000_000, 41, fixed(2)),
    ], expenses=spending(2_800_000)), trace=[0, 1, 2, 3, 57])
    # A locked pension grows and counts in net worth, but it cannot pay: the early retirement fails.
    add("locked_pension_runs_out", plan(retirementAge=41, assets=[
        invest("small", 30_000_000, portfolio(MIXED_WEIGHTS, rules["quarterly"])),
        pension("locked", 2_000_000_000, 60, fixed(5)),
    ], expenses=spending(2_500_000)))
    # step(55) = 13 for someone who is exactly 54. 12.5 months of cash reaches it, 11.5 months fails one step before.
    for name, cash in (("opens_in_time", 12_500_000), ("opens_too_late", 11_500_000)):
        add(f"pension_{name}", plan(
            currentAge=54, currentAgeMonths=0, retirementAge=54, endAge=57, inflationPct=0,
            cash={"amountKrw": cash, "annualRatePct": 0}, incomes=[], expenses=spending(1_000_000),
            assets=[pension("irp", 30_000_000, 55, fixed(0))]), paths=3, trace=[0, 2])
    # Spendable and net worth have their own percentiles; the second pension opens part way through.
    add("pension_percentiles", plan(retirementAge=50, endAge=58, assets=[
        invest("etf", 100_000_000, portfolio(MIXED_WEIGHTS, rules["monthly"])),
        pension("volatile", 80_000_000, 60, portfolio({"QLD": 100})),
        pension("sooner", 60_000_000, 48, portfolio({"SPY": 50, "GLD": 50}, rules["semiannual"])),
    ]), paths=500, trace=[0, 7, 499])

    # Contributions: the household's money comes out of what is left, in item order, before the investment.
    add("contributions_household_and_employer", plan(
        incomes=salary(4_000_000, growthPct=3), monthlyInvestment={"amountKrw": 200_000},
        assets=[pension("first", 10_000_000, 55, pay=700_000, rise=1), invest("etf", 50_000_000),
                pension("company", 20_000_000, 55, fixed(3), pay=500_000, source="employer", rise=4),
                pension("second", 0, 60, proxy("QQQ"), pay=500_000)]), trace=[0, 1, 57])
    add("contributions_limited_by_what_is_left", plan(
        assets=[pension("first", 0, 55, pay=900_000), pension("second", 0, 55, fixed(2), pay=900_000, rise=8),
                invest("etf", 10_000_000)]), trace=[0])
    # Deficits while working: the employer still pays, the household does not, and nothing is sold to pay a contribution.
    add("employer_pays_in_a_deficit_month", plan(
        incomes=salary(2_000_000), expenses=spending(2_300_000), cash={"amountKrw": 80_000_000, "annualRatePct": 1},
        assets=[pension("own", 5_000_000, 55, fixed(0), pay=300_000),
                pension("company", 0, 55, proxy("SPY"), pay=400_000, source="employer")]), trace=[0, 1])
    # The employer's money is in the pension before the withdrawal of the same step: open it covers the gap, locked not.
    for name, access in (("open", 40), ("locked", 45)):
        add(f"employer_money_and_the_same_step_{name}", plan(
            inflationPct=0, cash={"amountKrw": 0, "annualRatePct": 0}, incomes=salary(1_000_000),
            expenses=spending(1_200_000), endAge=43, retirementAge=43,
            assets=[pension("company", 0, access, fixed(0), pay=500_000, source="employer")]), paths=3, trace=[0])
    add("contributions_none_when_retired_now", plan(retirementAge=40, assets=[
        pension("own", 200_000_000, 40, pay=500_000), pension("company", 100_000_000, 40, pay=500_000, source="employer")]))
    add("contribution_without_investment_item", plan(assets=[pension("own", 0, 55, proxy("VOO"), pay=600_000)]))

    # Where the surplus goes with several items.
    three = [pension("irp", 30_000_000, 55, fixed(2)), invest("first", 30_000_000),
             invest("second", 30_000_000, proxy("QQQ"))]
    add("surplus_default_is_the_first_investment", plan(assets=three))
    add("surplus_named_second_investment", plan(assets=three, surplusAssetId="second",
                                                monthlyInvestment={"amountKrw": 900_000, "growthPct": 0}))
    add("surplus_named_fixed_investment", plan(assets=[invest("first", 10_000_000), invest("deposit", 0, fixed(3.5))],
                                               surplusAssetId="deposit"))

    # A fixed rate: no exchange rate and no return adjustment, on either side of zero.
    add("fixed_growth_and_adjustment", plan(returnAdjustPct=5, assets=[
        invest("deposit", 50_000_000, fixed(6)), invest("etf", 50_000_000),
        pension("falling", 50_000_000, 45, fixed(-3))], expenses=spending(3_400_000)))
    # Only fixed rates: no asset is used, so neither the exchange rate nor any return is looked at.
    add("fixed_only_needs_no_series", plan(
        returnAdjustPct=-2, assets=[invest("deposit", 50_000_000, fixed(3)), pension("irp", 50_000_000, 50, fixed(4), pay=300_000)]),
        paths=20, trace=[0, 19], mutations=[{"path": ["fx", "usdkrw", i], "value": None} for i in (0, 20, 400, 401)]
        + [{"path": ["assets", "SPY", "returns", i], "value": None} for i in (100, 101)])
    # A proxy is the same numbers as 100% of that ETF with no rebalancing; only the warning differs.
    for name, growth in (("proxy", proxy("SPY")), ("portfolio", portfolio({"SPY": 100}))):
        add(f"one_etf_as_{name}", plan(growth, returnAdjustPct=1))
    add("proxy_sgov_is_not_adjusted", plan(proxy("SGOV"), returnAdjustPct=7))

    # Every item rebalances by its own rule, after its own purchases and sales.
    add("rebalance_per_item", plan(retirementAge=45, endAge=62, surplusAssetId="band", assets=[
        invest("calendar", 60_000_000, portfolio(MIXED_WEIGHTS, rules["annual"], {"SPY": {"maxPct": 60}})),
        invest("band", 60_000_000, portfolio(MIXED_WEIGHTS, rules["band_partial"])),
        pension("composite", 60_000_000, 55, portfolio(MIXED_WEIGHTS, rules["composite_full"]), pay=300_000),
        pension("interval", 60_000_000, 60, portfolio({"QLD": 50, "SGOV": 50}, rules["interval5"]), pay=200_000,
                source="employer"),
        invest("none", 60_000_000, portfolio(MIXED_WEIGHTS))], expenses=spending(3_500_000)), trace=[0, 1, 2, 57])
    add("twenty_items", plan(assets=[
        *(invest(f"i{n}", 5_000_000, proxy("SPY") if n % 2 else fixed(n / 4)) for n in range(10)),
        *(pension(f"p{n}", 5_000_000, 44 + n, pay=50_000, source="household" if n % 2 else "employer") for n in range(10))],
        expenses=spending(3_800_000)), paths=20, trace=[0])
    add("default_size_items", plan(endAge=95, retirementAge=55, surplusAssetId="etf", assets=[
        invest("etf", 100_000_000, portfolio(MIXED_WEIGHTS, rules["composite_partial"])),
        invest("deposit", 30_000_000, fixed(3)),
        pension("irp", 40_000_000, 55, portfolio({"SPY": 60, "SGOV": 40}, rules["annual"]), pay=500_000),
        pension("company", 50_000_000, 60, proxy("SCHD"), pay=400_000, source="employer", rise=3)]),
        paths=DEFAULT_PATHS, trace=[0, 1, 2499, 4999])

    # Refusals, with their reason, path and gaps.
    def refused(case_id: str, expect: str, the_plan: Any = None, **rest: Any) -> None:
        add(case_id, plan() if the_plan is None else the_plan, expect, paths=2, trace=None, **rest)

    refused("no_paths", "invalid_options", options={"paths": 0, "seed": 1})
    refused("options_unknown_key", "invalid_options", options={"paths": 2, "seed": 1, "note": 1})
    refused("trace_path_twice", "invalid_options", options={"paths": 2, "seed": 1, "tracePaths": [1, 0, 1]})
    refused("newer_version", "unsupported_version", plan(schemaVersion=2))
    refused("first_unknown_key_in_input_order", "invalid_plan", plan(zeta=1, alpha=2))
    refused("declared_field_before_unknown_key", "invalid_plan", plan(note=1, expenses=[{"id": "a", "name": "a", "monthlyKrw": -1}]))
    refused("declared_field_before_unknown_key_in_an_item", "invalid_plan", plan(incomes=[{"note": 1, "id": "a", "name": "a", "kind": "work", "monthlyKrw": -1}]))
    refused("options_before_plan", "invalid_options", plan(note=1), options={"paths": 0, "seed": 1})
    refused("null_optional_field", "invalid_plan", plan(monthlyInvestment=None))
    refused("duplicate_id", "invalid_plan", plan(expenses=[{"id": "a", "name": "a", "monthlyKrw": 1}] * 2))
    refused("bad_weights", "invalid_weights", plan(portfolio({"SPY": 60, "QQQ": 30})))
    refused("unknown_asset", "unknown_asset", plan(portfolio({"SPY": 60, "ZZZ": 40})))
    refused("bad_rule", "invalid_rule", plan(portfolio({"SPY": 100}, {"kind": "interval", "months": 0})))
    refused("bad_bounds", "invalid_bounds", plan(portfolio(MIXED_WEIGHTS, rules["band_full"], {"SPY": {"maxPct": 39}})))

    def item_refused(case_id: str, expect: str, *items: Any, **changes: Any) -> None:
        refused(case_id, expect, plan(assets=list(items), **changes))

    def without(item: dict, key: str) -> dict:
        return {name: value for name, value in item.items() if name != key}

    irp = pension("irp", 1, 55)
    item_refused("item_not_an_object", "invalid_plan", invest("a", 1), [])
    item_refused("second_item_empty", "invalid_plan", invest("a", 1), {})
    item_refused("item_kind_unknown", "invalid_plan", {**irp, "kind": "house"})
    item_refused("first_faulty_item_first", "invalid_plan", invest("a", -1), invest("b", 1, portfolio({"ZZZ": 100})))
    item_refused("second_item_weights", "invalid_weights", invest("a", 1), pension("b", 1, 55, portfolio({"SPY": 99})))
    item_refused("same_id_on_both_kinds", "invalid_plan", invest("a", 1), pension("a", 1, 55))
    item_refused("twenty_one_items", "invalid_plan", *({} for _ in range(21)))
    item_refused("pension_without_access_age", "invalid_plan", without(irp, "accessAge"))
    item_refused("access_age_null", "invalid_plan", {**irp, "accessAge": None})
    item_refused("access_age_not_whole", "invalid_plan", {**irp, "accessAge": 55.5})
    item_refused("access_age_over_120", "invalid_plan", {**irp, "accessAge": 121})
    item_refused("growth_before_access_age", "unknown_asset", without({**irp, "growth": proxy("ZZZ")}, "accessAge"))
    item_refused("access_age_before_cost_basis", "invalid_plan", without({**irp, "costBasisKrw": 1}, "accessAge"))
    item_refused("pension_with_cost_basis", "invalid_plan", {**irp, "costBasisKrw": 1})
    item_refused("investment_with_access_age", "invalid_plan", invest("a", 1, accessAge=55))
    item_refused("investment_with_contribution", "invalid_plan", invest("a", 1, contribution={"monthlyKrw": 1, "source": "household"}))
    item_refused("access_age_key_after_cost_basis", "invalid_plan", invest("a", 1, accessAge=55, costBasisKrw=1))
    item_refused("cost_basis_before_access_age_key", "invalid_plan", invest("a", 1, accessAge=55, costBasisKrw=-1))
    item_refused("cost_basis_null", "invalid_plan", invest("a", 1, costBasisKrw=None))
    item_refused("cost_basis_of_a_fixed_item", "invalid_plan", invest("a", 1, fixed(1), costBasisKrw="1"))

    paying = {"monthlyKrw": 1, "source": "household"}
    for name, value in (
        ("null", None), ("not_an_object", 5), ("without_amount", {"source": "bank"}), ("without_source", {"monthlyKrw": 1}),
        ("bad_source", {**paying, "source": "company"}), ("rise_out_of_range", {**paying, "growthPct": 51}),
        ("unknown_key", {**paying, "to": 60}),
    ):
        item_refused(f"contribution_{name}", "invalid_plan", {"note": 1, **irp, "contribution": value})

    for name, expect, growth in (
        ("proxy_unknown_asset", "unknown_asset", {**proxy("ZZZ"), "note": 1}),
        ("proxy_without_asset", "invalid_plan", {"kind": "proxy"}),
        ("proxy_asset_not_a_string", "invalid_plan", {"kind": "proxy", "assetId": 3}),
        ("proxy_with_weights", "invalid_plan", {**proxy("SPY"), "weights": {"SPY": 100}}),
        ("proxy_with_a_rule", "invalid_plan", {**proxy("SPY"), "rebalance": {"kind": "none"}}),
        ("fixed_without_rate", "invalid_plan", {"kind": "fixed"}),
        ("fixed_rate_out_of_range", "invalid_plan", fixed(-50.5)),
        ("fixed_with_asset", "invalid_plan", {**fixed(1), "assetId": "SPY"}),
        ("portfolio_with_asset", "invalid_plan", {**portfolio({"SPY": 100}), "assetId": "SPY"}),
    ):
        item_refused(f"growth_{name}", expect, pension("irp", 1, 55, growth))
    item_refused("surplus_names_a_pension", "invalid_plan", invest("a", 1), irp, surplusAssetId="irp")
    item_refused("surplus_names_nothing", "invalid_plan", irp, surplusAssetId="other")

    def holes(*path: Any, rows: range) -> list[dict]:
        return [{"path": [*path, i], "value": None} for i in rows]

    refused("gaps_in_plan_order", "null_gap", plan(portfolio({"QQQ": 50, "SPY": 50})), mutations=[
        *holes("assets", "SPY", "returns", rows=range(100, 103)), *holes("assets", "QQQ", "returns", rows=range(500, 501)),
        *holes("assets", "QQQ", "returns", rows=range(900, 902)), *holes("fx", "usdkrw", rows=range(2000, 2030))])
    # Gaps follow the order the ETFs first appear in, across items; a zero weight does not count as appearing.
    refused("gaps_across_items", "null_gap", plan(assets=[
        invest("a", 1, portfolio({"GLD": 0, "SPY": 100})), pension("b", 1, 55, proxy("GLD")), invest("c", 1, fixed(1)),
        invest("d", 0, portfolio({"QQQ": 50, "SPY": 50}))]), mutations=[
        *holes("assets", "QQQ", "returns", rows=range(100, 101)), *holes("assets", "GLD", "returns", rows=range(200, 202)),
        *holes("assets", "SPY", "returns", rows=range(300, 301)), *holes("fx", "usdkrw", rows=range(2000, 2030))])
    two_months = ["2000-01-03", "2000-02-01"]
    refused("no_material", "insufficient_history", mutations=[
        {"path": ["dates"], "value": two_months},
        {"path": ["assets"], "value": {"SPY": {
            "returns": [None, 0.01], "distributions": {"i": [], "y": []}, "actualFrom": None,
            "segments": [{"start": two_months[0], "end": two_months[1], "level": "SYNTHETIC", "sourceId": "s", "sourceLabel": "s"}]}}},
        {"path": ["riskFree", "returns"], "value": [None, 0]},
        {"path": ["fx", "usdkrw"], "value": [1000, 1000]},
    ])
    refused("broken_dataset", "invalid_dataset", mutations=[{"path": ["assets", "SPY", "returns", 5], "value": -2}])
    add("overflow", plan(), "non_finite_result", paths=40, trace=None,
        mutations=[{"path": ["assets", "SPY", "returns", i], "value": 1e300} for i in (200, 201)])

    # Financial independence (#132): every case above already compares `fi`; these put one rule each to the test.
    def money(amount: float) -> dict:
        return {"amountKrw": amount, "annualRatePct": 0}

    def flat(monthly: float, **changes: Any) -> dict:
        """No prices, no interest, one fixed-rate item: the point where the target is met is the same on every path."""
        base: dict[str, Any] = {"inflationPct": 0, "cash": money(500_000_000), "incomes": [], "fiMultiple": 1,
                                "assets": [invest("deposit", 2_000_000, fixed(0))], "expenses": spending(monthly)}
        base.update(changes)
        return plan(**base)

    add("fi_next_step_spending", flat(100_000, assets=[invest("deposit", 1_500_000, fixed(0))],
                                      expenses=[*spending(100_000), {"id": "care", "name": "care", "monthlyKrw": 100_000, "to": 42}]),
        paths=3, trace=[0])
    # 'retirement' is the judged point plus one, on both ends, whatever the plan's retirement age.
    add("fi_spending_to_retirement", flat(100_000, expenses=[
        *spending(100_000), {"id": "work", "name": "work", "monthlyKrw": 500_000, "to": "retirement"}]), paths=3, trace=[0])
    add("fi_spending_from_retirement", flat(100_000, expenses=[
        *spending(100_000), {"id": "later", "name": "later", "monthlyKrw": 200_000, "from": "retirement"}]), paths=3, trace=[0])
    add("fi_investment_items_only", flat(100_000, assets=[
        invest("a", 500_000, fixed(0)), invest("b", 400_000, fixed(0)), pension("open", 5_000_000, 40, fixed(0))]),
        paths=3, trace=[0])
    add("fi_sums_investment_items", flat(100_000, assets=[invest("a", 700_000, fixed(0)), invest("b", 700_000, fixed(0))]),
        paths=3, trace=[0])
    # T is 12: 100,000 a month from nothing first holds the target of about 1,150,000 at point T, which is not judged.
    add("fi_only_at_the_last_point", flat(100_000, currentAgeMonths=0, endAge=41, retirementAge=41, cash=money(0),
                                         fiMultiple=0.9583333333333334, assets=[invest("deposit", 0, fixed(0))],
                                         incomes=salary(200_000)), paths=3, trace=[0])
    # Three shares of 1,498,008 add up to one ulp less than 12 x 124,834: only the 1 - 1e-12 of 10.13 reaches it.
    add("fi_one_ulp_below", flat(124_834, assets=[invest("etf", 1_498_008, portfolio({"SPY": 15, "QQQ": 15, "SGOV": 70}))]),
        paths=3, trace=[0])
    add("fi_reached_then_failed", flat(1_000_000, fiMultiple=0.1, cash=money(0), endAge=42, retirementAge=42), paths=3, trace=[0])
    add("fi_no_spending_until_later", flat(100_000, expenses=spending(100_000, **{"from": 43})), paths=3, trace=[0])
    add("fi_no_spending_at_all", flat(100_000, expenses=[], fiMultiple=1000), paths=3, trace=[0])
    add("fi_income_stays_in", flat(100_000, assets=[invest("deposit", 1_000_000, fixed(0))], monthlyInvestment={"amountKrw": 0},
                                   incomes=[{"id": "p", "name": "p", "kind": "pension", "monthlyKrw": 60_000}]),
        paths=3, trace=[0])
    # The target itself: 25 x 12 x 3,000,000 is what is held, so the 1 - 1e-12 of 10.13 is all that is between them.
    add("fi_exactly_the_multiple", flat(3_000_000, fiMultiple=25, assets=[invest("deposit", 900_000_000, fixed(0))]),
        paths=3, trace=[0])
    # Paths reach at different points, some never: pNNStep counts all paths.
    add("fi_spread_over_paths", plan(portfolio({"QLD": 60, "SPY": 40}, rules["annual"]), fiMultiple=9, endAge=60,
                                     retirementAge=55, returnAdjustPct=-1,
                                     expenses=[{"id": "living", "name": "생활비", "monthlyKrw": 2_200_000},
                                               {"id": "school", "name": "학비", "monthlyKrw": 900_000, "to": 47, "growthPct": 6}]),
        paths=160, trace=[0, 1, 57])

    # The retirement search (#132). Each candidate age is a whole run, twice, so these are short and have few paths.
    def searched(case_id: str, the_plan: dict, paths: int = 40, trace: list[int] | None = None, search: bool = True,
                 seed: int = DEFAULT_SEED) -> None:
        options: dict[str, Any] = {"paths": paths, "seed": seed, "retirementSearch": search}
        if trace is not None:
            options["tracePaths"] = trace
        add(case_id, the_plan, options=options)

    def short(**changes: Any) -> dict:
        base: dict[str, Any] = {"endAge": 48, "retirementAge": 46, "cash": money(5_000_000)}
        base.update(changes)
        return plan(**base)

    mixed = portfolio(MIXED_WEIGHTS, rules["composite_partial"])
    searched("retirement_search_mixed", short(amount=200_000_000, growth=mixed), paths=80, trace=[0, 57])
    searched("retirement_search_off", short(amount=200_000_000, growth=mixed), search=False)
    # successes*100 >= pct*paths at equality: fixed rates, so every path of a candidate ends alike.
    searched("retirement_search_every_path_needed", flat(
        100_000, endAge=45, retirementAge=45, successThresholdPct=100, cash=money(3_000_000), assets=[],
        incomes=salary(200_000)), paths=3)
    searched("retirement_search_none", short(amount=1_000_000, expenses=spending(9_000_000), successThresholdPct=1))
    searched("retirement_search_possible_now", short(amount=900_000_000, retirementAge=48))
    # A later candidate fails while an earlier one holds: the bridge income is there only for who retires before 41.
    searched("retirement_search_later_candidate_fails", flat(
        100_000, endAge=44, retirementAge=44, cash=money(1_000_000), assets=[], incomes=[
            *salary(200_000),
            {"id": "bridge", "name": "bridge", "kind": "other", "monthlyKrw": 600_000, "from": "retirement", "to": 41}]),
        paths=3)
    # The household pays into a locked pension up to the candidate, not up to the plan's own retirement (now).
    searched("retirement_search_household_contribution", flat(
        100_000, endAge=43, retirementAge=40, cash=money(1_050_000), incomes=salary(300_000),
        assets=[pension("irp", 0, 100, fixed(0), pay=150_000)]), paths=3)
    # Everything that hangs on the candidate at once, with a locked pension and both contributions.
    searched("retirement_search_moves_what_hangs_on_it", short(
        currentAgeMonths=7, successThresholdPct=60, amount=60_000_000, growth=None,
        incomes=[*salary(4_000_000, growthPct=3), {"id": "after", "name": "after", "kind": "other", "monthlyKrw": 800_000,
                                                   "from": "retirement", "to": 45},
                 {"id": "public", "name": "public", "kind": "pension", "monthlyKrw": 700_000, "from": 46}],
        expenses=[*spending(2_000_000), {"id": "work", "name": "work", "monthlyKrw": 900_000, "to": "retirement"},
                  {"id": "later", "name": "later", "monthlyKrw": 500_000, "from": "retirement", "growthPct": 4}]),
        trace=[0])
    searched("retirement_search_pensions", short(amount=20_000_000, successThresholdPct=80, assets=[
        invest("etf", 40_000_000, proxy("SPY")),
        pension("locked", 100_000_000, 45, proxy("QQQ"), pay=800_000),
        pension("company", 30_000_000, 43, fixed(3), pay=500_000, source="employer", rise=5)],
        expenses=spending(2_800_000)))
    searched("retirement_search_lowered_apart", short(amount=170_000_000, growth=portfolio({"SPY": 100}), endAge=50,
                                                      returnAdjustPct=8, successThresholdPct=75,
                                                      expenses=spending(2_700_000)), paths=80)
    # One month left: the only candidate is the current age, and its step(a) is before step 1.
    searched("retirement_search_one_month", short(currentAgeMonths=11, endAge=41, retirementAge=41), paths=3)

    refused("retirement_search_null", "invalid_options", options={"paths": 2, "seed": 1, "retirementSearch": None})
    refused("retirement_search_not_boolean", "invalid_options", options={"paths": 2, "seed": 1, "retirementSearch": 1})
    refused("seed_before_retirement_search", "invalid_options", options={"retirementSearch": "true", "seed": -1, "paths": 2})
    refused("retirement_search_before_trace_paths", "invalid_options",
            options={"paths": 2, "seed": 1, "tracePaths": [5], "retirementSearch": "true"})
    refused("retirement_search_before_unknown_key", "invalid_options",
            options={"note": 1, "paths": 2, "seed": 1, "retirementSearch": 0})
    refused("retirement_search_before_cashflow", "invalid_options",
            options={"cashflow": 1, "paths": 2, "seed": 1, "retirementSearch": 0})
    refused("retirement_search_before_plan", "invalid_options", plan(note=1),
            options={"paths": 2, "seed": 1, "retirementSearch": []})

    # Taxes (#133). The dataset has distributions; the screen's rates unless a case says otherwise.
    taxes = {"capitalGainsPct": 22, "deductionKrw": 2_500_000, "withholdingPct": 15, "pensionPct": 5.5}

    def rates(**changes: Any) -> dict:
        return {**taxes, **changes}

    def retired(monthly: float, *items: Any, **changes: Any) -> dict:
        """Retired at once on the items alone: every month sells something."""
        base: dict[str, Any] = {"retirementAge": 40, "endAge": 48, "incomes": [], "expenses": spending(monthly),
                                "cash": money(0), "tax": taxes, "assets": list(items)}
        base.update(changes)
        return plan(**base)

    some = [0, 1, 2, 3, 57, 99]
    add("tax_withholding_only", plan(portfolio({"SPY": 30, "SCHD": 30, "SGOV": 20, "QQQ": 20}), tax=taxes, retirementAge=55))
    add("tax_gains_on_withdrawals", retired(3_500_000, invest("low", 400_000_000, portfolio(MIXED_WEIGHTS), costBasisKrw=150_000_000)),
        paths=300)
    # A year of gains from the first item, then losses from the second: the tax of the year comes back.
    add("tax_loss_after_gain_refunds", retired(
        6_000_000, invest("gain", 60_000_000, proxy("SPY"), costBasisKrw=1_000_000),
        invest("loss", 600_000_000, proxy("SCHD"), costBasisKrw=1_200_000_000)), trace=some)
    add("tax_cost_above_value", retired(3_000_000, invest("a", 300_000_000, portfolio(MIXED_WEIGHTS), costBasisKrw=900_000_000)))
    # asOf in May: the first January is step 8.
    add("tax_january_in_mid_block", retired(
        3_000_000, invest("a", 300_000_000, proxy("SPY"), costBasisKrw=120_000_000), asOf="2027-05"))
    # About half of each sale is gain, so the year's deduction is passed part way through the year.
    add("tax_deduction_passed_during_a_year", retired(
        1_100_000, invest("a", 300_000_000, proxy("VOO"), costBasisKrw=150_000_000)))
    for name, rule in rules.items():
        if name == "none":
            continue
        add(f"tax_rebalance_{name}", plan(tax=rates(deductionKrw=500_000), assets=[
            invest("a", 500_000_000, portfolio(MIXED_WEIGHTS, rule), costBasisKrw=300_000_000)]))
    add("tax_rebalance_bounds", plan(tax=rates(deductionKrw=0), assets=[invest("a", 500_000_000, portfolio(
        MIXED_WEIGHTS, {"kind": "band", "bandPct": 30, "policy": "partial"}, {"SPY": {"maxPct": 43}, "QQQ": {"minPct": 18}}),
        costBasisKrw=300_000_000)]))
    # Gains realized by the withdrawals are paid back by rebalancing sales at a loss.
    add("tax_rebalance_at_a_loss", retired(
        2_000_000, invest("gain", 200_000_000, proxy("GLD"), costBasisKrw=1_000_000),
        invest("mix", 300_000_000, portfolio(MIXED_WEIGHTS, rules["monthly"]), costBasisKrw=900_000_000)), trace=some)
    # Items rebalance one after another on one X; the pension between them pays no gains tax.
    add("tax_rebalance_items_share_the_year", plan(tax=taxes, assets=[
        invest("first", 120_000_000, portfolio(MIXED_WEIGHTS, rules["monthly"])),
        pension("irp", 120_000_000, 55, portfolio({"QLD": 50, "SGOV": 50}, rules["monthly"]), pay=300_000),
        invest("second", 120_000_000, portfolio({"QLD": 60, "SPY": 40}, rules["band_partial"]), costBasisKrw=40_000_000),
        invest("third", 120_000_000, portfolio({"QQQ": 50, "GLD": 50}, rules["composite_full"]), costBasisKrw=200_000_000)]),
        trace=some)
    add("tax_pensions_and_fixed", retired(
        5_000_000, invest("deposit", 30_000_000, fixed(3), costBasisKrw=5),
        invest("etf", 100_000_000, portfolio(MIXED_WEIGHTS, rules["annual"])),
        pension("irp", 200_000_000, 40, portfolio({"SPY": 60, "SGOV": 40}, rules["annual"])),
        pension("flat", 100_000_000, 40, fixed(4)), pension("late", 100_000_000, 45, proxy("QQQ"))), trace=some)
    add("tax_contributions_then_sales", plan(
        tax=taxes, retirementAge=44, endAge=56, incomes=salary(6_000_000, growthPct=3), expenses=spending(3_000_000),
        monthlyInvestment={"amountKrw": 1_000_000}, assets=[
            pension("own", 10_000_000, 55, proxy("QQQ"), pay=600_000),
            invest("etf", 50_000_000, portfolio(MIXED_WEIGHTS, rules["quarterly"]), costBasisKrw=45_000_000),
            pension("company", 20_000_000, 45, proxy("SCHD"), pay=500_000, source="employer", rise=4)]), trace=some)
    add("tax_proxy_without_cost_basis", retired(2_000_000, invest("p", 200_000_000, proxy("SPY"))))
    # No cost basis is assumed for an item without money, nor for a fixed rate: the warning must be absent.
    add("tax_no_assumed_cost", retired(
        1_000_000, invest("empty", 0), invest("deposit", 100_000_000, fixed(3)),
        invest("stated", 100_000_000, costBasisKrw=50_000_000), pension("irp", 50_000_000, 40)))
    add("tax_rates_all_zero", retired(
        3_000_000, invest("a", 200_000_000, portfolio(MIXED_WEIGHTS, rules["band_full"]), costBasisKrw=50_000_000),
        pension("irp", 100_000_000, 40, proxy("SPY")),
        tax={"capitalGainsPct": 0, "deductionKrw": 0, "withholdingPct": 0, "pensionPct": 0}))
    add("tax_runs_out", retired(
        4_000_000, invest("a", 100_000_000, portfolio(MIXED_WEIGHTS, rules["monthly"]), costBasisKrw=10_000_000),
        pension("irp", 80_000_000, 40, proxy("SPY")), cash=money(5_000_000)), paths=300, trace=list(range(0, 300, 30)))
    # Made-up distributions, every fifth one negative, so that the cost basis goes down and reaches zero on any dataset.
    paid_on = list(range(20, 6000, 63))
    add("tax_negative_distributions", retired(
        2_000_000, invest("a", 300_000_000, proxy("SPY"), costBasisKrw=3_000_000)), mutations=[
        {"path": ["assets", "SPY", "distributions"],
         "value": {"i": paid_on, "y": [-0.02 if k % 5 == 2 else 0.004 for k in range(len(paid_on))]}}])
    add("tax_real_and_nominal", retired(
        2_000_000, invest("a", 600_000_000, portfolio(MIXED_WEIGHTS, rules["annual"]), costBasisKrw=200_000_000),
        inflationPct=9, endAge=65), paths=100)
    searched("tax_retirement_search", short(
        amount=200_000_000, growth=portfolio(MIXED_WEIGHTS, rules["composite_partial"]), tax=rates(deductionKrw=100_000)),
        paths=80, trace=[0, 57])
    searched("tax_retirement_search_pensions", short(
        tax=rates(pensionPct=16.5), successThresholdPct=60, returnAdjustPct=2, assets=[
            invest("etf", 40_000_000, proxy("SPY"), costBasisKrw=10_000_000),
            pension("irp", 130_000_000, 41, proxy("QQQ"), pay=800_000),
            pension("company", 30_000_000, 43, fixed(3), pay=500_000, source="employer")],
        expenses=spending(3_200_000)))
    add("default_size_tax", plan(endAge=95, retirementAge=55, surplusAssetId="etf", tax=taxes, assets=[
        invest("etf", 300_000_000, portfolio(MIXED_WEIGHTS, rules["composite_partial"]), costBasisKrw=200_000_000),
        invest("deposit", 30_000_000, fixed(3)),
        pension("irp", 40_000_000, 55, portfolio({"SPY": 60, "SGOV": 40}, rules["annual"]), pay=500_000),
        pension("company", 50_000_000, 60, proxy("SCHD"), pay=400_000, source="employer", rise=3)]),
        paths=DEFAULT_PATHS, trace=[0, 1, 2499, 4999])

    refused("tax_empty_object", "invalid_plan", plan(tax={}))
    refused("tax_missing_field_before_a_later_bad_one", "invalid_plan", plan(
        tax={"capitalGainsPct": 22, "withholdingPct": 15, "pensionPct": 100}))
    refused("tax_null", "invalid_plan", plan(tax=None))
    refused("tax_rate_of_a_hundred", "invalid_plan", plan(tax=rates(capitalGainsPct=100)))
    refused("tax_negative_rate", "invalid_plan", plan(tax=rates(pensionPct=-1)))
    refused("tax_rate_as_a_string", "invalid_plan", plan(tax=rates(withholdingPct="15")))
    refused("tax_deduction_over_the_money_limit", "invalid_plan", plan(tax=rates(deductionKrw=10_000_000_000_001)))
    refused("tax_unknown_key", "invalid_plan", plan(tax=rates(year=2027)))
    refused("tax_before_housing", "invalid_plan", plan(tax=[], housing={"stays": []}))
    refused("expenses_before_tax", "invalid_plan", plan(tax={}, expenses=spending(-1)))

    # Cash flow (#136). The next twelve months come from the last twelve material months, the years from the paths.
    def flowing(case_id: str, the_plan: dict, paths: int = 40, trace: list[int] | None = None,
                mutations: list[dict] | None = None, **more: Any) -> None:
        options: dict[str, Any] = {"paths": paths, "seed": DEFAULT_SEED, "cashflow": True, **more}
        if trace is not None:
            options["tracePaths"] = trace
        add(case_id, the_plan, options=options, mutations=mutations)

    def several(**changes: Any) -> dict:
        """Investments that pay, one that does not, a fixed rate, and two pensions; May, so both end years are short."""
        base: dict[str, Any] = {"asOf": "2027-05", "returnAdjustPct": 1.5, "surplusAssetId": "income", "assets": [
            invest("income", 150_000_000, portfolio({"SCHD": 40, "SPY": 30, "SGOV": 30}, rules["annual"]),
                   costBasisKrw=90_000_000),
            pension("irp", 60_000_000, 45, portfolio({"SPY": 60, "SGOV": 40}, rules["monthly"]), pay=300_000),
            invest("gold", 40_000_000, proxy("GLD")), invest("deposit", 20_000_000, fixed(3)),
            invest("active", 50_000_000, proxy("VDIGX")),
            pension("company", 30_000_000, 50, proxy("SCHD"), pay=400_000, source="employer")]}
        base.update(changes)
        return plan(**base)

    flowing("cashflow_taxed", several(tax=taxes), trace=[0, 17])
    flowing("cashflow_untaxed", several())
    flowing("cashflow_not_asked_with_false", several(tax=taxes), cashflow=False, trace=[0])
    flowing("cashflow_only_fixed_investments", several(tax=taxes, surplusAssetId="deposit", assets=[
        invest("deposit", 200_000_000, fixed(3)), pension("irp", 80_000_000, 45, proxy("SCHD"), pay=300_000)]))
    flowing("cashflow_no_investment_items", plan(tax=taxes, assets=[pension("irp", 80_000_000, 45, proxy("SCHD"), pay=300_000)]))
    flowing("cashflow_no_expenses", several(expenses=[]))
    # 7 steps: seven rows of the next twelve, one calendar year.
    flowing("cashflow_short_horizon", plan(portfolio({"SPY": 50, "SCHD": 50}), endAge=41, retirementAge=41, tax=taxes))
    # Each mark in its own way: retirement, a pension income, a pension asset's access age, and one that never starts.
    flowing("cashflow_marks", plan(
        asOf="2026-09", retirementAge=43, endAge=52,
        incomes=[*salary(5_000_000), {"id": "public", "name": "public", "kind": "pension", "monthlyKrw": 800_000, "from": 45},
                 {"id": "always", "name": "always", "kind": "pension", "monthlyKrw": 100_000},
                 {"id": "rent", "name": "rent", "kind": "other", "monthlyKrw": 200_000, "from": 47},
                 {"id": "early", "name": "early", "kind": "pension", "monthlyKrw": 100_000, "from": 30},
                 {"id": "late", "name": "late", "kind": "pension", "monthlyKrw": 100_000, "from": 60}],
        assets=[invest("etf", 400_000_000, proxy("SPY")), pension("open", 50_000_000, 40, fixed(3)),
                pension("irp", 100_000_000, 48, proxy("QQQ")), pension("same_year", 1_000_000, 45, fixed(3))]))
    flowing("cashflow_pension_income_from_retirement", plan(retirementAge=44, incomes=[
        *salary(5_000_000), {"id": "p", "name": "p", "kind": "pension", "monthlyKrw": 500_000, "from": "retirement"}]))
    # Retired at once, spending that fails paths in different years: medians of each path's year, the failed ones at zero.
    for name, count in (("odd", 101), ("even", 40)):
        flowing(f"cashflow_runs_out_{name}", retired(
            4_200_000, invest("a", 200_000_000, portfolio({"QLD": 60, "SCHD": 40}, rules["monthly"]), costBasisKrw=10_000_000),
            pension("irp", 150_000_000, 40, proxy("SPY")), cash=money(30_000_000), inflationPct=6, endAge=54),
            paths=count, trace=[0, 1, 7])
    # Rebalancing sells and is taxed, but takes nothing out; money that stays cash is not drawn either.
    flowing("cashflow_rebalancing_is_no_withdrawal", plan(
        tax=rates(deductionKrw=0), expenses=[], assets=[
            invest("a", 500_000_000, portfolio({"QLD": 50, "SGOV": 50}, rules["monthly"]), costBasisKrw=100_000_000)]))
    flowing("cashflow_cash_covers_it", plan(
        incomes=[], retirementAge=40, endAge=43, cash=money(500_000_000), tax=taxes,
        assets=[invest("a", 100_000_000, proxy("SCHD"))]))
    # Nothing held, so nothing was paid for it: costBasisKrw of an empty investment is not carried (10.18 26).
    flowing("cashflow_empty_investment_with_a_cost_basis", plan(
        tax=rates(deductionKrw=0), retirementAge=42, endAge=50, cash=money(0), expenses=spending(2_000_000),
        assets=[invest("a", 0, portfolio({"SPY": 100}), costBasisKrw=900_000_000)]), trace=[0, 1, 2])
    flowing("cashflow_with_retirement_search", short(amount=200_000_000, tax=taxes), paths=20, retirementSearch=True)
    # Investments of nothing still say by their kind what is known of the dividends (10.18 28). No money comes in to fill them.
    for name, etf, deposit in (("fixed", 100_000_000, 0), ("etf", 0, 100_000_000)):
        flowing(f"cashflow_zero_{name}_beside_the_other_kind", plan(incomes=[], endAge=43, retirementAge=43, assets=[
            invest("etf", etf, proxy("SCHD")), invest("deposit", deposit, fixed(3))]))
    flowing("cashflow_zero_fixed_only", plan(incomes=[], endAge=43, retirementAge=43,
                                             assets=[invest("deposit", 0, fixed(3))]))
    # A pension is marked even when nothing comes of it: no money, or an interval with no step in it (10.18 29).
    flowing("cashflow_marks_of_nothing_paid", plan(
        retirementAge=42, endAge=46, assets=[pension("irp", 0, 45, fixed(3))],
        incomes=[*salary(5_000_000), {"id": "zero", "name": "zero", "kind": "pension", "monthlyKrw": 0, "from": 41},
                 {"id": "empty", "name": "empty", "kind": "pension", "monthlyKrw": 800_000, "from": 44, "to": "retirement"}]))

    # A short material of its own, so that what the last twelve months pay can be steered. Six complete months, Feb to Jul.
    short_dates = [f"2000-{month:02d}-{day:02d}" for month in range(1, 9) for day in (3, 14, 25)]

    def made_up(paid: dict[str, dict[int, float]], broken: dict[str, int] | None = None) -> list[dict]:
        series = {}
        for offset, asset in enumerate(("SPY", "SCHD", "GLD", "SGOV")):
            returns: list[float | None] = [None, *(((i * 7 + offset * 3) % 11 - 5) / 200 for i in range(1, len(short_dates)))]
            if asset in (broken or {}):
                returns[broken[asset]] = -1
            rows = paid.get(asset, {})
            series[asset] = {
                "returns": returns, "distributions": {"i": sorted(rows), "y": [rows[i] for i in sorted(rows)]},
                "actualFrom": None, "segments": [{"start": short_dates[0], "end": short_dates[-1], "level": "SYNTHETIC",
                                                  "sourceId": "s", "sourceLabel": "s"}]}
        return [
            {"path": ["dates"], "value": short_dates}, {"path": ["assets"], "value": series},
            {"path": ["riskFree", "returns"], "value": [None] + [0] * (len(short_dates) - 1)},
            {"path": ["fx", "usdkrw"], "value": [1000 + (i * 13) % 29 for i in range(len(short_dates))]},
        ]

    # Row 3 * (month - 1) + 0..2. March is negative for SCHD and positive for SPY; April nets two SPY payments.
    paid = {"SPY": {5: 0.008, 8: 0.005, 9: 0.01, 11: -0.002, 12: 0.006, 18: 0.007},
            "SCHD": {7: -0.004, 10: 0.006, 13: 0.009, 14: 0.003, 19: 0.011}}

    def holders(**changes: Any) -> dict:
        base: dict[str, Any] = {"tax": taxes, "retirementAge": 43, "endAge": 44, "assets": [
            invest("spy", 100_000_000, proxy("SPY")), invest("schd", 80_000_000, proxy("SCHD")),
            invest("both", 60_000_000, portfolio({"SPY": 50, "SCHD": 50})), invest("empty", 0, proxy("SPY")),
            invest("gold", 40_000_000, proxy("GLD")), invest("deposit", 10_000_000, fixed(3))]}
        base.update(changes)
        return plan(**base)

    flowing("cashflow_fewer_than_twelve_months", holders(), mutations=made_up(paid), trace=[0])
    flowing("cashflow_fewer_than_twelve_months_from_may", holders(asOf="2027-04"), mutations=made_up(paid))
    # A day that lost everything: SPY's payments before it have no price ratio, and so has an item of nothing at all.
    flowing("cashflow_no_price_ratio", holders(), mutations=made_up(paid, {"SPY": 14, "GLD": 10}), trace=[0])
    # The same day, when it is the day of the payment itself: the ratio runs over the days after it only.
    flowing("cashflow_payment_on_the_day_of_the_loss", holders(), mutations=made_up(
        {"SPY": {14: 0.02}, "SCHD": paid["SCHD"]}, {"SPY": 14}))

    refused("cashflow_null", "invalid_options", options={"paths": 2, "seed": 1, "cashflow": None})
    refused("cashflow_not_boolean", "invalid_options", options={"paths": 2, "seed": 1, "cashflow": 1})
    refused("cashflow_before_trace_paths", "invalid_options",
            options={"paths": 2, "seed": 1, "tracePaths": [5], "cashflow": "true"})
    refused("cashflow_before_unknown_key", "invalid_options", options={"note": 1, "paths": 2, "seed": 1, "cashflow": []})

    # Scenarios and crashes (#134). At most two scenarios a request, so the four episodes take two cases.
    def scenario(scenario_id: str, **changes: Any) -> dict:
        return {"id": scenario_id, "name": scenario_id, "changes": changes}

    def historical(episode: str, at: Any = "retirement", fx: str = "actual") -> dict:
        return {"kind": "historical", "at": at, "episode": episode, "fx": fx}

    def custom(drop: float, months: int, at: Any = "retirement") -> dict:
        return {"kind": "custom", "at": at, "dropPct": drop, "months": months}

    def compared(case_id: str, the_plan: dict, scenarios: list[dict], ids: list[str] | None = None, paths: int = 100,
                 trace: list[int] | None = [0, 1, 57], mutations: list[dict] | None = None, **more: Any) -> None:
        options: dict[str, Any] = {"paths": paths, "seed": DEFAULT_SEED, "scenarioIds": ids or [s["id"] for s in scenarios], **more}
        if trace is not None:
            options["tracePaths"] = [k for k in trace if k < paths]
        add(case_id, {**the_plan, "scenarios": scenarios}, options=options, mutations=mutations)

    # Each episode on every ETF of the registry: the crash block says what each did in it, in dollars and in won.
    every = {"SPY": 20, "VOO": 10, "QQQ": 10, "QQQM": 10, "QLD": 5, "SCHD": 10, "SCHD_ALT_DVY": 5, "VDIGX": 5, "GLD": 10,
             "GLDM": 5, "SGOV": 10}
    compared("scenario_dotcom_and_gfc_on_every_etf", plan(portfolio(every, rules["annual"]), returnAdjustPct=1, endAge=58), [
        scenario("dotcom", crash=historical("dotcom")), scenario("gfc", crash=historical("gfc", at=44, fx="flat"))])
    compared("scenario_covid_and_y2022_on_every_etf", plan(portfolio(every, rules["quarterly"]), returnAdjustPct=-1), [
        scenario("y2022", crash=historical("y2022", at=40, fx="flat")), scenario("covid", crash=historical("covid"))])
    compared("scenario_episodes_flat_and_actual", plan(portfolio(MIXED_WEIGHTS, rules["composite_partial"]), endAge=60), [
        scenario("flat", crash=historical("dotcom", at=45, fx="flat")), scenario("actual", crash=historical("gfc", at=50))])

    def many(**changes: Any) -> dict:
        base: dict[str, Any] = {"retirementAge": 43, "endAge": 56, "tax": rates(deductionKrw=300_000),
                                "cash": {"amountKrw": 15_000_000, "annualRatePct": 2}, "surplusAssetId": "band",
                                "expenses": spending(3_200_000), "assets": [
            invest("calendar", 120_000_000, portfolio(MIXED_WEIGHTS, rules["monthly"]), costBasisKrw=60_000_000),
            invest("band", 90_000_000, portfolio({"QLD": 50, "SPY": 30, "SGOV": 20}, rules["band_partial"]),
                   costBasisKrw=140_000_000),
            invest("deposit", 20_000_000, fixed(3)),
            pension("irp", 60_000_000, 46, portfolio({"SPY": 60, "SGOV": 40}, rules["composite_full"]), pay=300_000),
            pension("company", 50_000_000, 50, proxy("SCHD"), pay=400_000, source="employer", rise=3),
            pension("sgov", 30_000_000, 41, proxy("SGOV"))]}
        base.update(changes)
        return plan(**base)

    compared("scenario_custom_and_historical_with_tax_and_rules", many(), [
        scenario("own", crash=custom(45, 14)), scenario("past", crash=historical("gfc", at=42), returnAdjustPct=3)],
        paths=200)
    compared("scenario_crash_with_tax_and_cashflow", many(asOf="2027-05", returnAdjustPct=1), [
        scenario("dotcom", crash=historical("dotcom")), scenario("own", crash=custom(30, 7, at=41))], cashflow=True)
    compared("scenario_crash_cashflow_untaxed", several(), [
        scenario("covid", crash=historical("covid", at=41)), scenario("own", crash=custom(60, 1, at=40), returnAdjustPct=-4)],
        cashflow=True, paths=60)
    # The crash of 'retirement' moves with each candidate; one at an age stays where it is.
    compared("scenario_retirement_search_crash_at_retirement", short(amount=200_000_000, growth=mixed), [
        scenario("own", crash=custom(40, 6)), scenario("past", crash=historical("gfc"))],
        paths=60, retirementSearch=True)
    compared("scenario_retirement_search_crash_at_an_age", short(amount=190_000_000, tax=taxes), [
        scenario("y2022", crash=historical("y2022", at=42), successThresholdPct=50),
        scenario("own", crash=custom(20, 24, at=44), returnAdjustPct=4)], paths=60, retirementSearch=True, cashflow=True)

    # Every field `changes` can replace, on a plan that has them all.
    compared("scenario_changes_of_single_fields", many(monthlyInvestment={"amountKrw": 700_000, "growthPct": 4}), [
        scenario("when", retirementAge=49, inflationPct=5, fiMultiple=8, successThresholdPct=50),
        scenario("money", cash={"amountKrw": 90_000_000, "annualRatePct": 0}, monthlyInvestment={"amountKrw": 100_000},
                 surplusAssetId="calendar", tax=rates(capitalGainsPct=30, pensionPct=16.5))])
    compared("scenario_changes_of_whole_lists", many(), [
        scenario("less", assets=[invest("band", 40_000_000, proxy("QQQ")), pension("irp", 10_000_000, 55, fixed(2))],
                 crash=historical("dotcom", at=40)),
        scenario("flows", incomes=[*salary(7_000_000), {"id": "p", "name": "p", "kind": "pension", "monthlyKrw": 800_000,
                                                        "from": 50}],
                 expenses=[{"id": "other", "name": "other", "monthlyKrw": 1_000_000, "from": 42}])])
    compared("scenario_adds_tax_and_without_changes", plan(portfolio(MIXED_WEIGHTS, rules["band_full"]), returnAdjustPct=2), [
        scenario("same"), scenario("taxed", tax=taxes, crash=custom(50, 3, at=41))])
    compared("scenario_one_of_those_in_the_plan", plan(), [
        scenario("a", returnAdjustPct=5), scenario("b", retirementAge=55), scenario("c", note=1)], ids=["b"])
    # Windows at the edges: from step 1 although step(at) is before it, past T, and on a plan that never retires.
    compared("scenario_crash_windows_at_the_edges", plan(portfolio({"SPY": 50, "QQQ": 40, "SGOV": 10}), currentAgeMonths=9,
                                                         endAge=44, retirementAge=42), [
        scenario("now", crash=historical("gfc", at=40)), scenario("late", crash=custom(55, 120, at=43))], paths=60)
    compared("scenario_crash_at_retirement_never_retiring", plan(portfolio(MIXED_WEIGHTS), endAge=50, retirementAge=50), [
        scenario("own", crash=custom(70, 5)), scenario("past", crash=historical("dotcom"))], paths=60)
    compared("scenario_crash_without_any_asset", plan(assets=[]), [
        scenario("past", crash=historical("gfc", at=41)), scenario("own", crash=custom(70, 5))], paths=3, trace=[0, 2],
        cashflow=True)
    compared("scenario_crash_runs_out", retired(
        4_000_000, invest("a", 180_000_000, portfolio({"QLD": 70, "SGOV": 30}, rules["monthly"]), costBasisKrw=20_000_000),
        pension("irp", 80_000_000, 40, proxy("SPY")), cash=money(10_000_000)), [
        scenario("dotcom", crash=historical("dotcom", at=40)), scenario("own", crash=custom(65, 4, at=41))],
        paths=200, trace=list(range(0, 200, 20)))
    compared("default_size_scenarios", plan(portfolio(MIXED_WEIGHTS, rules["composite_partial"]), endAge=95, retirementAge=60), [
        scenario("dotcom", crash=historical("dotcom")), scenario("own", crash=custom(40, 12), returnAdjustPct=-1)],
        paths=DEFAULT_PATHS, trace=[0, 1, 2499, 4999])

    # A scenario that cannot be computed takes its own place; the rest is computed (10.4 steps 6 and 7).
    compared("scenario_fails_beside_one_that_does_not", plan(), [
        scenario("bad", retirementAge=39), scenario("good", returnAdjustPct=2)], paths=20)
    compared("scenario_null_gap_of_its_own_assets", plan(), [
        scenario("gap", assets=[invest("a", 1, portfolio({"QQQ": 50, "GLD": 50}))]),
        scenario("good", crash=custom(10, 2))], paths=20,
        mutations=[*holes("assets", "GLD", "returns", rows=range(200, 202)), *holes("assets", "QQQ", "returns", rows=range(900, 901))])
    # Its material, February to July 2000, has no month of any episode.
    compared("scenario_crash_unavailable", holders(), [
        scenario("past", crash=historical("covid")), scenario("own", crash=custom(25, 2, at=41))], paths=20,
        mutations=made_up(paid))
    compared("scenario_crash_unavailable_without_retiring", holders(retirementAge=44), [
        scenario("past", crash=historical("dotcom")), scenario("gap", crash=historical("y2022", at=41),
                                                               assets=[invest("a", 1, proxy("SPY"))])],
        paths=20, mutations=made_up(paid))
    # Months around the covid episode, with the month end of February 2020 empty. Nothing is held, so only the crash
    # block meets it: not finite (10.18 33).
    around = [f"{2019 + (month + 10) // 12:04d}-{(month + 10) % 12 + 1:02d}-{day:02d}" for month in range(7) for day in (3, 25)]
    hollow = [
        {"path": ["dates"], "value": around},
        {"path": ["assets"], "value": {"SPY": {
            "returns": [None] + [0.01] * (len(around) - 1), "distributions": {"i": [], "y": []}, "actualFrom": None,
            "segments": [{"start": around[0], "end": around[-1], "level": "SYNTHETIC", "sourceId": "s", "sourceLabel": "s"}]}}},
        {"path": ["riskFree", "returns"], "value": [None] + [0] * (len(around) - 1)},
        {"path": ["fx", "usdkrw"], "value": [None if date == "2020-02-25" else 1000 + i for i, date in enumerate(around)]},
    ]
    compared("scenario_crash_of_an_empty_exchange_rate", plan(assets=[]), [
        scenario("past", crash=historical("covid")), scenario("own", crash=custom(25, 2))], paths=3, trace=[0],
        mutations=hollow)

    # The order of scenarioIds is the order of the result, and the number in a path is that of plan.scenarios (10.18 9).
    compared("scenario_ids_in_another_order", plan(), [
        scenario("first", returnAdjustPct=2), scenario("second", retirementAge=55)], ids=["second", "first"], paths=20)
    compared("scenario_ids_in_another_order_with_a_failure", plan(), [
        scenario("fine", returnAdjustPct=2), scenario("bad", retirementAge=39)], ids=["bad", "fine"], paths=20)
    # A material that ends one month short of the covid episode, February 2020.
    compared("scenario_crash_last_month_missing", plan(assets=[]), [
        scenario("past", crash=historical("covid")), scenario("own", crash=custom(25, 2))], paths=3, trace=[0],
        mutations=[
            {"path": ["dates"], "value": around[:10]},
            {"path": ["assets"], "value": {"SPY": {
                "returns": [None] + [0.01] * 9, "distributions": {"i": [], "y": []}, "actualFrom": None,
                "segments": [{"start": around[0], "end": around[9], "level": "SYNTHETIC", "sourceId": "s", "sourceLabel": "s"}]}}},
            {"path": ["riskFree", "returns"], "value": [None] + [0] * 9},
            {"path": ["fx", "usdkrw"], "value": [1000 + i for i in range(10)]},
        ])
    # Both what stops a historical crash and an empty value: the gap is looked for first (10.4 step 6).
    compared("scenario_null_gap_before_crash_unavailable", holders(assets=[invest("a", 1, proxy("SPY"))]), [
        scenario("both", assets=[invest("a", 1, proxy("GLD"))], crash=historical("covid"))], paths=3, trace=[0],
        mutations=[*made_up(paid), *holes("assets", "GLD", "returns", rows=range(5, 6))])

    # What one scenario is refused for, in its own place (10.18 10, 11, 30).
    def refused_scenario(case_id: str, changes: dict, base: dict | None = None) -> None:
        add(f"scenario_refused_{case_id}", {**(base or plan()), "scenarios": [{"id": "s", "name": "s", "changes": changes}]},
            paths=2, trace=None, options={"paths": 2, "seed": 1, "scenarioIds": ["s"]})

    refused_scenario("end_age", {"endAge": 60})
    refused_scenario("unknown_keys_in_input_order", {"zeta": 1, "scenarios": [], "currentAge": 1})
    refused_scenario("crash_before_unknown_key", {"asOf": "2027-01", "crash": custom(10, 0)})
    refused_scenario("field_before_crash", {"crash": None, "expenses": spending(-1)})
    refused_scenario("housing_without_a_stay", {"housing": {"stays": []}})
    refused_scenario("inherits_no_inner_field", {"cash": {"amountKrw": 1}})
    refused_scenario("violation_of_the_base_plan", {"assets": []}, plan(surplusAssetId="invest"))
    refused_scenario("null_field", {"monthlyInvestment": None})
    refused_scenario("weights", {"assets": [invest("a", 1, portfolio({"SPY": 99}))]})
    refused_scenario("asset", {"assets": [invest("a", 1, proxy("ZZZ"))]})
    for name, crash in (
        ("crash_not_an_object", 5), ("crash_without_kind", {"at": 41}), ("crash_at_end_age", custom(10, 1, at=55)),
        ("crash_at_before_now", custom(10, 1, at=39)), ("crash_at_not_whole", custom(10, 1, at=41.5)),
        ("crash_at_other_text", custom(10, 1, at="now")), ("crash_episode", historical("asia")),
        ("crash_fx", historical("gfc", fx="won")), ("crash_drop_zero", custom(0, 1)), ("crash_drop_hundred", custom(100, 1)),
        ("crash_months_over", custom(10, 121)), ("crash_months_not_whole", custom(10, 1.5)),
        ("crash_custom_with_fx", {**custom(10, 1), "fx": "actual"}),
        ("crash_historical_with_months", {**historical("gfc"), "months": 3}),
    ):
        refused_scenario(name, {"crash": crash})

    # Refusals of the whole request.
    named = [{"id": "s", "name": "s", "changes": {}}, {"id": "t", "name": "t", "changes": {}}]
    for name, ids in (("null", None), ("three", ["s", "t", "u"]), ("twice", ["s", "s"]), ("not_a_string", [0]),
                      ("unknown", ["t", "u"])):
        refused(f"scenario_ids_{name}", "invalid_options", plan(scenarios=named),
                options={"paths": 2, "seed": 1, "scenarioIds": ids})
    refused("scenario_ids_without_scenarios", "invalid_options", options={"paths": 2, "seed": 1, "scenarioIds": ["s"]})
    refused("scenario_ids_count_before_elements", "invalid_options", plan(scenarios=named),
            options={"paths": 2, "seed": 1, "scenarioIds": [1, "s", "s"]})
    refused("unknown_scenario_id_before_material", "invalid_options", plan(scenarios=named),
            options={"paths": 2, "seed": 1, "scenarioIds": ["u"]}, mutations=holes("assets", "SPY", "returns", rows=range(100, 101)))
    refused("scenario_ids_before_retirement_search", "invalid_options", plan(scenarios=named),
            options={"paths": 2, "seed": 1, "scenarioIds": {}, "retirementSearch": 0})
    refused("plan_before_unknown_scenario_id", "invalid_plan", plan(fiMultiple=0, scenarios=named),
            options={"paths": 2, "seed": 1, "scenarioIds": ["u"]})
    refused("scenarios_not_an_array", "invalid_plan", plan(scenarios=None))
    refused("eleven_scenarios", "invalid_plan", plan(scenarios=[{} for _ in range(11)]))
    refused("scenario_without_a_name", "invalid_plan", plan(scenarios=[{"id": "s", "changes": {}}]))
    refused("scenario_id_twice", "invalid_plan", plan(scenarios=[named[0], named[0]]))
    refused("scenario_changes_not_an_object", "invalid_plan", plan(scenarios=[{"id": "s", "name": "s", "changes": []}]))
    refused("scenario_unknown_key", "invalid_plan", plan(scenarios=[{**named[0], "note": 1}]))

    # Housing (#135). Made-up prices; the moves are by age, and someone 40 and 5 months old reaches 41 at step 8.
    def rent(deposit: float, monthly: float, start: int | None = None, rise: float | None = None,
             kind: str = "monthlyRent") -> dict:
        return {"kind": kind, **({} if start is None else {"from": start}), "depositKrw": deposit, "monthlyRentKrw": monthly,
                **({} if rise is None else {"growthPct": rise})}

    def jeonse(deposit: float, start: int | None = None, rise: float | None = None) -> dict:
        return rent(deposit, 0, start, rise, "jeonse")

    def own(price: float, start: int | None = None, rise: float | None = None, acquisition: float | None = None,
            holding: float = 0.3, loan: tuple[float, float, int] | None = None) -> dict:
        stay: dict[str, Any] = {"kind": "own", **({} if start is None else {"from": start}), "priceKrw": price,
                                **({} if rise is None else {"priceGrowthPct": rise}),
                                "acquisitionCostPct": (0 if start is None else 3) if acquisition is None else acquisition,
                                "holdingCostPct": holding}
        if loan is not None:
            stay["loan"] = {"amountKrw": loan[0], "annualRatePct": loan[1], "months": loan[2]}
        return stay

    def living(*stays: dict, **changes: Any) -> dict:
        return plan(housing={"stays": list(stays)}, **changes)

    moves = [0, 1, 2, 7, 8, 57, 99]
    add("housing_jeonse_renewals", living(jeonse(300_000_000), endAge=60, retirementAge=55), trace=[0, 57])
    add("housing_jeonse_deposit_falls_and_rises", living(
        jeonse(400_000_000, rise=-6), rent(50_000_000, 1_500_000, 47, 7), jeonse(200_000_000, 53, 0), endAge=60,
        retirementAge=55, cash=money(250_000_000)), trace=[0, 1, 57])
    add("housing_jeonse_to_a_bought_home", living(
        jeonse(300_000_000), own(700_000_000, 44, loan=(400_000_000, 4.2, 360)), growth=portfolio(MIXED_WEIGHTS, rules["annual"]),
        amount=250_000_000, cash=money(80_000_000), expenses=spending(1_800_000), endAge=62, retirementAge=58),
        paths=300, trace=moves)
    # The price sits inside the spread of the balances at the purchase, so some paths can pay and some cannot.
    add("housing_purchase_shortfall_on_some_paths", living(
        rent(20_000_000, 900_000), own(450_000_000, 45, rise=3), growth=portfolio({"QLD": 80, "SGOV": 20}), amount=300_000_000,
        endAge=52, retirementAge=52), paths=200, trace=list(range(0, 200, 10)))
    add("housing_own_home_then_a_bigger_one_then_rent", living(
        own(400_000_000, loan=(150_000_000, 3.8, 200)), own(650_000_000, 43, rise=1.5, acquisition=4, loan=(300_000_000, 5, 240)),
        rent(100_000_000, 700_000, 50), growth=portfolio(MIXED_WEIGHTS, rules["composite_partial"]), amount=300_000_000,
        endAge=62, retirementAge=55), trace=moves)
    add("housing_sale_below_the_loan", living(
        own(500_000_000, rise=-12, loan=(450_000_000, 6, 360)), rent(30_000_000, 1_200_000, 45), endAge=55,
        cash=money(180_000_000)), trace=list(range(0, 200, 25)))
    add("housing_loans_that_end_before_the_move", living(
        own(300_000_000, holding=0, loan=(100_000_000, 0, 24)), own(350_000_000, 45, loan=(120_000_000, 1e-14, 36)),
        own(380_000_000, 50, loan=(60_000_000, 12, 6)), endAge=58, retirementAge=55, cash=money(120_000_000)))
    add("housing_moves_at_the_edges", living(
        rent(10_000_000, 500_000), jeonse(150_000_000, 40), own(200_000_000, 41, loan=(50_000_000, 4, 12)),
        rent(20_000_000, 600_000, 42), currentAgeMonths=11, endAge=45, retirementAge=45, cash=money(150_000_000)),
        trace=[0, 1, 57])
    add("housing_move_in_the_last_step", living(
        rent(10_000_000, 500_000), own(100_000_000, 40, loan=(50_000_000, 4, 120)), currentAgeMonths=11, endAge=41,
        retirementAge=41, cash=money(80_000_000)), paths=3, trace=[0, 2])
    add("housing_renewal_step_is_the_moving_step", living(
        jeonse(200_000_000, rise=8), jeonse(150_000_000, 42), currentAgeMonths=1, endAge=46, retirementAge=44), trace=[0])
    add("housing_ten_stays", living(
        rent(5_000_000, 400_000), *(
            own(120_000_000 + 10_000_000 * n, 40 + n, rise=n % 3 - 1, loan=(60_000_000, 3 + n / 4, 18))
            if n % 3 == 0 else jeonse(90_000_000 + 5_000_000 * n, 40 + n, 12 - n) if n % 3 == 1
            else rent(30_000_000, 800_000, 40 + n) for n in range(1, 10)),
        endAge=56, retirementAge=52, cash=money(200_000_000), inflationPct=4), trace=[0, 1, 57])
    add("housing_no_prices_and_no_growth", living(
        rent(100_000_000, 800_000), own(400_000_000, 42, rise=0, loan=(200_000_000, 4, 120)), inflationPct=0, endAge=56,
        cash=money(400_000_000)))
    add("housing_without_any_asset", living(
        jeonse(100_000_000), own(300_000_000, 43, loan=(200_000_000, 3.5, 180)), assets=[], cash=money(100_000_000),
        endAge=60, retirementAge=56), paths=3, trace=[0, 2])
    # The contract's shape of 10.13: the target rises with the purchase and falls when the loan is paid.
    add("housing_fi_target_moves_with_the_stays", living(
        rent(50_000_000, 1_000_000), own(500_000_000, 43, loan=(300_000_000, 4, 120)), rent(10_000_000, 300_000, 60),
        growth=portfolio({"SPY": 50, "QQQ": 30, "SGOV": 20}, rules["annual"]), amount=500_000_000, fiMultiple=11,
        endAge=66, retirementAge=58, incomes=salary(8_000_000)), paths=200, trace=[0, 57])
    add("housing_with_tax_pensions_and_cashflow", living(
        jeonse(250_000_000, rise=4), own(600_000_000, 44, rise=2.5, loan=(250_000_000, 4.5, 84)),
        rent(50_000_000, 900_000, 54), asOf="2027-05", retirementAge=50, endAge=62, tax=taxes, surplusAssetId="etf",
        cash=money(30_000_000), assets=[
            invest("etf", 400_000_000, portfolio(MIXED_WEIGHTS, rules["composite_partial"]), costBasisKrw=150_000_000),
            invest("deposit", 50_000_000, fixed(3)),
            pension("irp", 80_000_000, 55, portfolio({"SPY": 60, "SGOV": 40}, rules["annual"]), pay=300_000),
            pension("company", 60_000_000, 55, proxy("SCHD"), pay=400_000, source="employer", rise=3)]),
        options={"paths": 200, "seed": DEFAULT_SEED, "cashflow": True, "tracePaths": [0, 1, 57, 99]})
    add("housing_cashflow_without_investments", living(
        own(200_000_000, loan=(40_000_000, 3, 10)), jeonse(150_000_000, 41, -9), assets=[], cash=money(200_000_000),
        endAge=46, retirementAge=43), options={"paths": 2, "seed": 1, "cashflow": True, "tracePaths": [0]})

    searched("housing_retirement_search_with_a_purchase", short(
        amount=200_000_000, growth=mixed, cash=money(20_000_000), housing={"stays": [
            rent(20_000_000, 700_000), own(350_000_000, 45, loan=(100_000_000, 4, 120))]}), paths=60, trace=[0, 57])
    searched("housing_retirement_search_with_renewals", short(
        amount=150_000_000, tax=taxes, successThresholdPct=70, housing={"stays": [
            jeonse(100_000_000, rise=15), rent(10_000_000, 900_000, 45, 5)]}), paths=60)

    # Buying against renting, each as a scenario of one plan, on the same paths.
    renting = [jeonse(300_000_000), rent(100_000_000, 1_200_000, 50)]
    buying = [jeonse(300_000_000), own(650_000_000, 43, loan=(350_000_000, 4.3, 360))]
    cheaper = [jeonse(300_000_000), own(450_000_000, 45, rise=1, loan=(100_000_000, 3.9, 180))]
    household = plan(portfolio(MIXED_WEIGHTS, rules["composite_partial"]), amount=200_000_000, endAge=60, retirementAge=52,
                     incomes=salary(6_000_000, growthPct=3), expenses=spending(2_800_000), tax=taxes,
                     housing={"stays": renting})
    compared("housing_scenarios_buy_or_rent", household, [
        scenario("buy", housing={"stays": buying}), scenario("cheaper", housing={"stays": cheaper})], paths=100, cashflow=True)
    compared("housing_scenario_with_a_crash", household, [
        scenario("buy", housing={"stays": buying}, crash=historical("gfc", at=42)),
        scenario("crash", crash=custom(45, 8, at=42))])
    compared("housing_scenario_adds_and_keeps", living(own(300_000_000), endAge=58, retirementAge=50), [
        scenario("same"), scenario("moved", housing={"stays": [rent(10_000_000, 1_000_000)]}, returnAdjustPct=1)], paths=100)
    compared("housing_scenario_retirement_search", short(amount=250_000_000, growth=mixed), [
        scenario("home", housing={"stays": [rent(0, 0), own(280_000_000, 43, loan=(120_000_000, 4, 60))]}),
        scenario("rent", housing={"stays": [rent(10_000_000, 600_000)]})], paths=60, retirementSearch=True)
    compared("housing_scenario_fails_beside_one_that_does_not", living(rent(0, 500_000)), [
        scenario("bad", housing={"stays": [rent(0, 0), rent(0, 0, 41), rent(0, 0, 41)]}),
        scenario("good", housing={"stays": [own(100_000_000)]})], paths=20)
    # The screen's size, buying against renting.
    compared("default_size_housing", plan(portfolio(MIXED_WEIGHTS, rules["composite_partial"]), amount=300_000_000, endAge=95,
                                          retirementAge=60, housing={"stays": renting}),
             [scenario("buy", housing={"stays": buying})], paths=DEFAULT_PATHS, trace=[0, 1, 2499, 4999])

    # One year with every mark: the retirement, a pension, a loan closed by a sale and one of nothing that ends by itself.
    add("housing_marks_in_one_year", living(
        own(300_000_000, loan=(100_000_000, 4, 120)), own(320_000_000, 41, loan=(0, 3, 4)), rent(0, 0, 44),
        retirementAge=41, endAge=46, cash=money(900_000_000),
        incomes=[*salary(4_000_000), {"id": "p", "name": "p", "kind": "pension", "monthlyKrw": 500_000, "from": 41}]),
        options={"paths": 2, "seed": 1, "cashflow": True})
    # Loan ends in years of their own: one closed by a sale long before its last payment, one of nothing.
    add("housing_marks_of_a_sale_and_of_an_empty_loan", living(
        own(300_000_000, loan=(100_000_000, 4, 120)), own(320_000_000, 41, loan=(0, 3, 30)), rent(0, 0, 44),
        retirementAge=42, endAge=46, cash=money(900_000_000)), options={"paths": 2, "seed": 1, "cashflow": True})
    # Trading up: what the old home leaves and the savings reach the new price on some paths only.
    add("housing_trading_up_shortfall_on_some_paths", living(
        own(200_000_000, loan=(80_000_000, 4, 120)), own(700_000_000, 45, rise=2), growth=portfolio({"QLD": 80, "SGOV": 20}),
        amount=300_000_000, endAge=52, retirementAge=52), paths=200, trace=list(range(0, 200, 10)))

    # What housing is refused for.
    home = own(100_000_000, 41, loan=(50_000_000, 4, 120))
    here = rent(10_000_000, 500_000)
    for name, housing in (
        ("null", None), ("without_stays", {"note": 1}), ("unknown_key", {"note": 1, "stays": [here]}), ("no_stay", {"stays": []}),
        ("eleven_stays", {"stays": [{} for _ in range(11)]}),
        *((label, {"stays": stays}) for label, stays in (
            ("stay_not_an_object", [here, 3]), ("unknown_kind", [{**here, "kind": "house"}]),
            ("first_with_from", [{**here, "from": 41}]), ("later_without_from", [here, own(1)]),
            ("from_not_whole", [here, {**home, "from": 41.5}]), ("from_before_now", [here, {**home, "from": 39}]),
            ("from_at_end_age", [here, {**home, "from": 55}]), ("from_twice", [here, home, rent(0, 0, 41)]),
            ("jeonse_with_rent", [{**here, "kind": "jeonse"}]), ("deposit_before_rent", [rent(-1, -1)]),
            ("growth_out_of_range", [rent(0, 0, rise=51)]), ("key_of_the_other_kind", [{**here, "priceKrw": 1}]),
            ("first_home_with_acquisition", [own(1, acquisition=1)]), ("acquisition_over_100", [here, {**home, "acquisitionCostPct": 101}]),
            ("holding_negative", [own(1, holding=-1)]), ("price_growth_out_of_range", [own(1, rise=-51)]),
            ("loan_null", [here, {**home, "loan": None}]), ("loan_over_price", [own(100, loan=(101, 4, 12))]),
            ("loan_rate_over_50", [own(100, loan=(1, 50.5, 12))]), ("loan_months_over", [own(100, loan=(1, 4, 601))]),
            ("loan_months_not_whole", [own(100, loan=(1, 4, 1.5))]),
            ("loan_unknown_key", [own(100) | {"loan": {"amountKrw": 1, "annualRatePct": 1, "months": 1, "note": 1}}]),
        )),
    ):
        refused(f"housing_{name}", "invalid_plan", plan(housing=housing))
    refused("housing_before_scenarios", "invalid_plan", plan(housing={"stays": []}, scenarios=None, note=1))
    refused_scenario("housing_from_order", {"housing": {"stays": [here, {**home, "from": 43}, rent(0, 0, 42)]}})
    refused_scenario("housing_against_the_scenario_retirement", {"housing": {"stays": [here, {**home, "from": 55}]}})
    return cases


# ---------------------------------------------------------------- running and comparing


def run_cases(dataset: dict, cases: list[dict]) -> dict[str, Any]:
    results = {}
    for case in cases:
        case_id = case["id"]
        if case_id in results:
            raise ValueError(f"duplicate case id: {case_id}")
        used = with_mutations(dataset, case["mutations"]) if case.get("mutations") else dataset
        results[case_id] = run_forecast(used, case["plan"], case["options"])
    return results


def outcome_kind(outcome: dict) -> str:
    return "ok" if outcome.get("status") == "ok" else str(outcome.get("reason"))


def compare_results(cases: list[dict], reference: dict, engine: dict, reference_label: str, engine_label: str) -> list[str]:
    """Every case on both sides, as its `expect` says, and equal under 10.15."""
    found: list[str] = []
    if not cases:
        found.append("the case matrix is empty")
    seen: set[str] = set()
    ids: list[str] = []
    for case in cases:
        case_id = case["id"]
        if case_id in seen:
            found.append(f"{case_id}: duplicate case id in the case matrix")
        else:
            seen.add(case_id)
            ids.append(case_id)
    for label, results in ((reference_label, reference), (engine_label, engine)):
        for missing in [i for i in ids if i not in results]:
            found.append(f"{missing}: no {label} outcome")
        for extra in [i for i in results if i not in seen]:
            found.append(f"{extra}: a {label} outcome without a case")
        for case in cases:
            if case["id"] in results and outcome_kind(results[case["id"]]) != case["expect"]:
                found.append(f"{case['id']}: {label} answered {outcome_kind(results[case['id']])}, the case expects {case['expect']}")
    runs = [result["base"]["main"] for result in reference.values() if result.get("status") == "ok"]
    if not any(trace["failedStep"] is not None for run in runs for trace in run.get("traces", [])):
        found.append("no traced path failed, so the failure rule was not compared")
    for case_id in ids:
        if case_id in reference and case_id in engine:
            where = differences(reference[case_id], engine[case_id], subset=False)
            found += [f"{case_id} ({engine_label} against {reference_label}): {line}" for line in where[:10]]
    return found


def coverage(results: dict) -> str:
    """What the matrix actually walked on this dataset, so that an empty comparison is visible."""
    sides = [side for result in results.values() if result["status"] == "ok" for side in (result["base"], *result["scenarios"])]
    runs = [side[name] for side in sides if side["status"] == "ok" for name in ("main", "lowered")]
    traces = [trace for run in runs for trace in run.get("traces", [])]
    mixed = sum(0 < run["success"]["successes"] < run["success"]["paths"] for run in runs)
    failed = sum(trace["failedStep"] is not None for trace in traces)
    return (f"{len(results)} cases, {len(runs)} runs ({mixed} with both outcomes), {len(traces)} traced paths "
            f"({failed} failed), {sum(len(trace['steps']) for trace in traces)} traced steps")


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--write-cases", action="store_true")
    parser.add_argument("--compare", action="store_true")
    parser.add_argument("--dataset", type=Path, default=DATASET_PATH)
    parser.add_argument("--cases", type=Path, default=CASES_PATH)
    parser.add_argument("--output", type=Path, default=OUTPUT_PY_PATH)
    parser.add_argument("--engine-output", type=Path, help="required with --compare")
    parser.add_argument("--engine-label", default="rust")
    parser.add_argument("--reference-output", type=Path, default=OUTPUT_PY_PATH)
    parser.add_argument("--reference-label", default="py")
    args = parser.parse_args(argv)

    if args.write_cases:
        cases = build_cases()
        write_json_atomic(args.cases, {"cases": cases})
        print(f"wrote {len(cases)} forecast cases to {args.cases}")
        return 0
    cases = read_json(args.cases)["cases"]
    if args.compare:
        if args.engine_output is None or args.engine_output.resolve() == args.reference_output.resolve():
            parser.error("--compare needs --engine-output, another file than the reference")
        reference = read_json(args.reference_output)["results"]
        found = compare_results(cases, reference, read_json(args.engine_output)["results"], args.reference_label, args.engine_label)
        for line in found[:60]:
            print(line)
        print(f"forecast {args.engine_label} against {args.reference_label}: {len(found)} differences; {coverage(reference)}")
        return 1 if found else 0
    results = run_cases(read_json(args.dataset), cases)
    write_json_atomic(args.output, {"results": results})
    print(f"wrote {args.output}: {coverage(results)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
