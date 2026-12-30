#!/usr/bin/env python3
"""Independent reference calculator for docs/CONTRACT.md section 4.

Written from the contract text, not from src/engine, so that a disagreement with the TypeScript engine points
at an ambiguity or a bug. Each settled disagreement is recorded in the contract ("해석 확정", §4) and both sides follow
that text. It deliberately imports nothing from `pipeline`.

    python scripts/verify_engine.py                 run the case matrix, write engine_output_py.json
    python scripts/verify_engine.py --write-cases   regenerate engine_cases.json from build_cases()
    python scripts/verify_engine.py --compare       diff engine_output_rust.json (label `rust`) against engine_output_py.json; exit 1 on any difference.
                                                    The Rust engine writes its file with `cargo run --release -p pbl-engine --bin run_cases`.
    python scripts/verify_engine.py --compare --engine-output <file> --engine-label <name>
                                                    the same diff for another engine output. `--output <file> --reference-label <name> --reference-engine`
                                                    makes an engine's output the reference instead of the calculator's. The old TypeScript output
                                                    (data/verification/engine_output_ts.json) is a frozen record of 2026-11-05 and is no longer a default.
    python scripts/verify_engine.py --compare --engine-output <file> --engine-legacy ts-2026-11-05
                                                    name the frozen TypeScript record as the legacy side (also `--reference-legacy`).

The comparison is strict (FIELD_CATALOG, CONTRACT 해석 확정 19). Every case in the matrix says `"record": "extended"` and both outputs
carry every catalog field for it. A required field missing from either output, or a field outside the catalog, is a difference. Only
a side named by `--engine-legacy` / `--reference-legacy` (LEGACY_RECORDS) may lack the fields that name exempts. A result field that
is not in the catalog is named, with a reason, in the Rust `run_cases` table of fields not compared (`RESULT_FIELDS`).

Readings of the contract where the text leaves a choice are marked "READING:" below.

M3 (CONTRACT section 4, "M3 타입" and 해석 확정 12-17) adds per-asset bounds, the shortfall contribution and the Korean
tax model. Those parts are written from the contract text alone and deliberately use different algorithms from the
engine's closed forms: bisection for the shortfall level and for the post-trade value under `korea` (no fixed point),
a separate first-in-first-out lot queue for the reference column.
"""
from __future__ import annotations

import argparse
import bisect
import copy
import datetime as dt
import json
import math
import os
import re
import sys
import tempfile
from pathlib import Path
from typing import Any

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
DATASET_PATH = ROOT / "public" / "data" / "dataset.json"
CASES_PATH = ROOT / "data" / "verification" / "engine_cases.json"
OUTPUT_PY_PATH = ROOT / "data" / "verification" / "engine_output_py.json"
OUTPUT_RUST_PATH = ROOT / "data" / "verification" / "engine_output_rust.json"
# The TypeScript engine is gone; its output is a frozen record (2026-11-05) that can still be named with --engine-output.
OUTPUT_TS_PATH = ROOT / "data" / "verification" / "engine_output_ts.json"

# A rebalance whose total traded notional is at or below this share of the portfolio moved nothing and is not a trade.
NOTIONAL_EPSILON = 1e-10

RELATIVE_TOLERANCE = 1e-9
# Keeps a true zero and floating-point noise such as 1e-17 from failing a purely relative test.
ABSOLUTE_FLOOR = 1e-12

# The daily loop is audited by a second accounting that shares none of its arithmetic (see `LedgerMismatch`). A money
# residual beyond this share of the day's capital, or a daily return off by this much, is a bug in the loop.
LEDGER_TOLERANCE = 1e-9

# The interval rule's months must stay below this (CONTRACT section 4): 1e9 months is 80 million years, and the engine counts them in an i64.
INTERVAL_MONTHS_LIMIT = 1.0e9

# A sample deviation at or under this share of the largest value is rounding: the series is constant.
CONSTANT_SERIES_RATIO = 1e-13
# Largest |ln(1+rate)| searched. Past about 700, 1+rate is below the smallest float anyway and the rate prints as -1.
XIRR_LOG_LIMIT = 2.0 ** 24

DATA_LEVELS = ("ACTUAL_ETF", "OFFICIAL_INDEX", "BACKTESTED_INDEX", "PROXY_ASSET", "SYNTHETIC")

# ---- Field catalog (CONTRACT section 4, 해석 확정 19, the strict rule). It owns how every field of an `ok` result is
# compared. Every field is required of both outputs and every output field is in the catalog; a missing or an unknown field is a
# difference. Nothing is skipped for being absent on one side, except for a side named in LEGACY_RECORDS. Kinds: exact (==), value
# (within tolerance, null == null), map (key by key, values within tolerance), flags (`periodPartial`), rolling (`rolling`),
# events (`rebalances`), estimate (`taxEstimate`), codes (a set).
RECORD_EXTENDED = "extended"
# Every case of the matrix carries the full record; no case can ask for a reduced one. The only exemption is the named legacy output below.
RECORD_KINDS = (RECORD_EXTENDED,)
FIELD_CATALOG: dict[str, str] = {
    "record": "exact",
    **{name: "exact" for name in ("status", "start", "end", "mddTroughDate", "mddPeakDate", "mddRecoveryDate", "mddRecoveryDays", "tradeCount", "longestLosingMonths", "correlationMonths")},
    **{name: "value" for name in ("finalValue", "twrEnd", "cagr", "volatility", "mdd", "sharpe", "sortino", "calmar", "totalCost", "totalTax", "mwr", "invested", "contributionCash")},
    **{name: "map" for name in ("annualReturns", "monthlyReturns", "contributionUsd", "correlation", "reliabilityByLevel")},
    "periodPartial": "flags",
    "rolling": "rolling",
    "rebalances": "events",
    "taxEstimate": "estimate",
    "warningCodes": "codes",
}
EXACT_FIELDS = tuple(name for name, kind in FIELD_CATALOG.items() if kind == "exact" and name != "record")
VALUE_FIELDS = tuple(name for name, kind in FIELD_CATALOG.items() if kind == "value")
MAP_FIELDS = tuple(name for name, kind in FIELD_CATALOG.items() if kind == "map")
PERIOD_GROUPS = ("annualReturns", "monthlyReturns")
ROLLING_WINDOWS = ("3y", "5y")
# `window` is the window length in trading days; the arrays are the month-end samples.
ROLLING_FIELDS = ("dates", "cagr", "volatility")
ROLLING_REQUIRED = ("window", *ROLLING_FIELDS)
# A rebalance event: how each field is compared. `realizedGainKrw` and `taxKrw` are numbers when `taxMode` is `korea`, null otherwise;
# the keys themselves are required either way. `trades`, `preWeights` and `postWeights` are lists aligned with the held assets.
EVENT_FIELDS: dict[str, str] = {
    "date": "exact", "dateIndex": "exact", "trigger": "exact", "decisionDate": "exact",
    "preWeights": "values", "preCashWeight": "value", "postWeights": "values", "postCashWeight": "value",
    "trades": "values", "turnover": "value", "cost": "value", "tax": "value", "preValue": "value", "postValue": "value",
    "realizedGainKrw": "value", "taxKrw": "value",
}
EVENT_KOREA_ONLY = ("realizedGainKrw", "taxKrw")
ESTIMATE_FIELDS = ("estimate", "ratePct", "deductionKrw", "withholdingPct", "byYear", "total", "unrealizedGainKrw", "basisClipped")
ESTIMATE_YEAR_FIELDS = ("year", "realizedGainKrw", "taxableKrw", "taxKrw", "fifoRealizedGainKrw", "fifoTaxKrw", "dividendKrw", "withholdingKrw")
ESTIMATE_TOTAL_FIELDS = ("taxKrw", "fifoTaxKrw", "withholdingKrw")
ESTIMATE_UNREALIZED_FIELDS = ("movingAverage", "fifo")
# The JSON type each catalog field must have; a null where a container belongs is not an empty container.
FIELD_TYPES: dict[str, tuple[type, ...]] = {
    **{name: (dict,) for name in ("annualReturns", "monthlyReturns", "contributionUsd", "correlation", "reliabilityByLevel", "periodPartial", "rolling")},
    "rebalances": (list,), "warningCodes": (list,), "taxEstimate": (dict, type(None)),
}
# Records predating a field are exempt from requiring it, by name and only on the side that names it. The frozen
# TypeScript output of 2026-11-05 predates `record`, `periodPartial`, `rolling`, `mddRecoveryDays` and the extended keys.
LEGACY_RECORDS: dict[str, frozenset[str]] = {
    "ts-2026-11-05": frozenset({"record", "mddRecoveryDays", "periodPartial", "rolling", "rebalances", "taxEstimate", "warningCodes"}),
}


# ---------------------------------------------------------------- calendar


def days_between(start: str, end: str) -> int:
    """Calendar days between two YYYY-MM-DD strings. date objects carry no timezone."""
    return (dt.date.fromisoformat(end) - dt.date.fromisoformat(start)).days


def month_number(date: str) -> int:
    return int(date[:4]) * 12 + int(date[5:7]) - 1


def calendar_month(date: str) -> int:
    return int(date[5:7])


def is_last_session_of_month(dates: list[str], i: int) -> bool:
    """The holiday calendar is known in advance, but the last row of the data has no known next session."""
    return i + 1 < len(dates) and dates[i + 1][:7] != dates[i][:7]


def is_first_session_of_month(dates: list[str], i: int) -> bool:
    return i > 0 and dates[i - 1][:7] != dates[i][:7]


def resolve_window(dataset: dict, assets: list[str], options: dict) -> tuple[int, int] | None:
    """Session indices of the window, or None when it holds no sessions."""
    dates = dataset["dates"]
    start = options["start"]
    if options["dataMode"] == "actualOnly":
        for asset in assets:
            actual_from = dataset["assets"][asset]["actualFrom"]
            if actual_from is None:
                return None
            start = max(start, actual_from)
    first = bisect.bisect_left(dates, start)
    last = bisect.bisect_right(dates, options["end"]) - 1
    if first >= len(dates) or last < 0:
        return None
    return first, last


def options_error(options: dict) -> str | None:
    """The option checks the engine makes before it looks at the portfolio (CONTRACT section 4), in the engine's order,
    so a request with two faults reports the same class on both sides."""
    if not is_calendar_date(options.get("start")) or not is_calendar_date(options.get("end")):
        return "impossible date"
    if options["start"] > options["end"]:
        return "start is after end"

    def non_negative(key: str) -> bool:
        return is_number(options.get(key)) and options[key] >= 0

    if not non_negative("initialUsd") or not non_negative("monthlyContributionUsd"):
        return "negative or non-numeric amount"
    if options["initialUsd"] == 0 and options["monthlyContributionUsd"] == 0:
        return "nothing invested"
    if not non_negative("feeBps") or not non_negative("slippageBps") or not non_negative("taxRatePct"):
        return "cost or tax is negative or non-numeric"
    if (options["feeBps"] + options["slippageBps"]) / 10000 + options["taxRatePct"] / 100 >= 1:
        return "cost rate and tax rate reach 100%"
    if options.get("dataMode") not in ("extended", "actualOnly"):
        return f"unknown data mode {options.get('dataMode')!r}"
    if options.get("fxMode") not in ("none", "fxApplied"):
        return f"unknown fx mode {options.get('fxMode')!r}"
    return m3_options_error(options)


DEFAULT_DEDUCTION_KRW = 2_500_000
DEFAULT_WITHHOLDING_PCT = 15


def m3_options_error(options: dict) -> str | None:
    """Shape of the M3 options, checked whatever `taxMode` is (CONTRACT section 4, 'M3 타입').

    READING: a key that is present with the JSON value null is a fault, never 'absent'. JSON.stringify writes NaN as null,
    so reading it as absent would turn a NaN deduction into the default 2,500,000. `key in options` is the test, not `.get`.
    """
    for key, allowed in (("contributionPolicy", ("target", "shortfall")), ("taxMode", ("simple", "korea"))):
        if key in options and (not isinstance(options[key], str) or options[key] not in allowed):
            return f"{key} must be one of {allowed}, got {options[key]!r}"
    if "taxDeductionKrw" in options:
        value = options["taxDeductionKrw"]
        if not is_number(value) or value < 0:
            return f"taxDeductionKrw must be a non-negative number, got {value!r}"
    if "dividendWithholdingPct" in options:
        value = options["dividendWithholdingPct"]
        if not is_number(value) or not 0 <= value < 100:
            return f"dividendWithholdingPct must be in [0, 100), got {value!r}"
    return None


def bounds_error(portfolio: dict, weight_map: dict[str, float]) -> str | None:
    """`invalid_bounds` (CONTRACT 해석 확정 12.3). Checked after the weights, assets and rule are valid, whatever the rule.

    READING: `bounds` present but not an object (null included) is `invalid_bounds`, like an entry that is not an object.
    A key must be a held asset (weight above 0). minPct and maxPct, when present, are finite numbers (null and strings are not
    'absent') with 0 <= min <= target% <= max <= 100, compared with a tolerance of 1e-9. Other keys inside an entry are refused.
    """
    if "bounds" not in portfolio:
        return None
    bounds = portfolio["bounds"]
    if not isinstance(bounds, dict):
        return f"bounds is not an object: {bounds!r}"
    total = sum(weight_map.values())
    tolerance = 1e-9
    for asset, entry in bounds.items():
        if asset not in weight_map:
            return f"bounds names {asset!r}, which is not a held asset"
        if not isinstance(entry, dict):
            return f"bounds.{asset} is not an object: {entry!r}"
        target = weight_map[asset] / total * 100
        # READING: a key other than minPct and maxPct is refused, so a typo cannot silently drop a limit (12.3).
        for key in entry:
            if key not in ("minPct", "maxPct"):
                return f"bounds.{asset} has an unknown key {key!r}"
        for side in ("minPct", "maxPct"):
            if side in entry and not is_number(entry[side]):
                return f"bounds.{asset}.{side} is not a finite number: {entry[side]!r}"
        low, high = entry.get("minPct"), entry.get("maxPct")
        if low is not None and (low < 0 or low > target + tolerance):
            return f"bounds.{asset}.minPct {low} is outside 0..target {target}"
        if high is not None and (high < target - tolerance or high > 100):
            return f"bounds.{asset}.maxPct {high} is outside target {target}..100"
    return None


def bound_limits(portfolio: dict, assets: list[str]) -> list[tuple[float | None, float | None]]:
    """(min share, max share) per asset, None for a side with no explicit bound. Call after `bounds_error` passed."""
    bounds = portfolio.get("bounds") or {}
    limits = []
    for asset in assets:
        entry = bounds.get(asset) or {}
        low, high = entry.get("minPct"), entry.get("maxPct")
        limits.append((None if low is None else low / 100, None if high is None else high / 100))
    return limits


def rule_error(rule: Any) -> str | None:
    if not isinstance(rule, dict):
        return "no rebalance rule"
    kind = rule.get("kind")
    if kind == "none":
        return None
    if kind == "calendar":
        return None if rule.get("period") in ("monthly", "quarterly", "semiannual", "annual") else f"unknown period {rule.get('period')!r}"
    if kind == "interval":
        months = rule.get("months")
        whole = is_number(months) and float(months).is_integer()
        return None if whole and 1 <= months < INTERVAL_MONTHS_LIMIT else f"interval months must be a whole number from 1 to {INTERVAL_MONTHS_LIMIT:g} (exclusive), got {months!r}"
    if kind in ("band", "composite"):
        if not is_number(rule.get("bandPct")) or rule["bandPct"] < 0:
            return f"band width must be a non-negative number, got {rule.get('bandPct')!r}"
        return None if rule.get("policy") in ("full", "partial") else f"unknown band policy {rule.get('policy')!r}"
    return f"unknown rebalance kind {kind!r}"


def actual_history_error(dataset: dict, assets: list[str], options: dict) -> str | None:
    """actualOnly needs every asset to have a real return inside the window: `actualFrom` is set and the session after
    it is not past the end date (CONTRACT section 4, 'actualOnly')."""
    if options["dataMode"] != "actualOnly":
        return None
    dates = dataset["dates"]
    end = bisect.bisect_right(dates, options["end"])
    for asset in assets:
        actual_from = dataset["assets"][asset]["actualFrom"]
        if actual_from is None:
            return f"{asset} has no actual history"
        if bisect.bisect_left(dates, actual_from) + 1 >= end:
            return f"{asset} has no actual return before {options['end']}"
    return None


# ---------------------------------------------------------------- dataset checks


def is_calendar_date(value: Any) -> bool:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return False
    try:
        dt.date(int(value[:4]), int(value[5:7]), int(value[8:10]))
    except ValueError:
        return False
    return True


def is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def segments_error(asset: str, segments: Any, dates: list[str]) -> str | None:
    """Section 2: segments cover every session once, with no gap and no overlap."""
    if not isinstance(segments, list) or not segments:
        return f"{asset}: no segments"
    covered = 0
    for segment in segments:
        if not is_calendar_date(segment.get("start")) or not is_calendar_date(segment.get("end")) or segment["start"] > segment["end"]:
            return f"{asset}: bad segment dates {segment.get('start')!r}..{segment.get('end')!r}"
        if segment.get("level") not in DATA_LEVELS:
            return f"{asset}: unknown segment level {segment.get('level')!r}"
        first = bisect.bisect_left(dates, segment["start"])
        last = bisect.bisect_right(dates, segment["end"]) - 1
        if first > last or first != covered:
            return f"{asset}: segment {segment['start']}..{segment['end']} leaves a gap or overlaps"
        covered = last + 1
    if covered != len(dates):
        return f"{asset}: segments stop before the last session"
    return None


def asset_error(asset: str, record: Any, dates: list[str]) -> str | None:
    if not isinstance(record, dict):
        return f"{asset}: not an object"
    returns = record.get("returns")
    if not isinstance(returns, list) or len(returns) != len(dates):
        return f"{asset}: returns do not line up with dates"
    if any(value is not None and not (is_number(value) and value >= -1) for value in returns):
        return f"{asset}: a return is neither null nor at least -1"
    distributions = record.get("distributions")
    if not isinstance(distributions, dict) or not isinstance(distributions.get("i"), list) or not isinstance(distributions.get("y"), list):
        return f"{asset}: no distributions"
    index, yields = distributions["i"], distributions["y"]
    if len(index) != len(yields):
        return f"{asset}: distributions i and y differ in length"
    if any(not (is_number(i) and float(i).is_integer() and 0 <= i < len(dates)) for i in index) or any(a >= b for a, b in zip(index, index[1:])):
        return f"{asset}: distribution indices out of range or not ascending"
    # y/(1+y) is the cash a distribution pays, so y must stay above -1. Null is not zero.
    if any(not (is_number(y) and y > -1) for y in yields):
        return f"{asset}: a distribution yield is not a number above -1"
    if "actualFrom" not in record or not (record["actualFrom"] is None or is_calendar_date(record["actualFrom"])):
        return f"{asset}: actualFrom is neither a date nor null"
    return segments_error(asset, record.get("segments"), dates)


def dataset_error(dataset: Any) -> str | None:
    """Why the dataset cannot be used, or None. Section 4: every value the arithmetic reads is checked before it runs."""
    if not isinstance(dataset, dict):
        return "not an object"
    # `=== 1` in the contract: 1.0 is the number 1, but Python's True == 1 is not a version.
    version = dataset.get("schemaVersion")
    if isinstance(version, bool) or version != 1:
        return f"schemaVersion {dataset.get('schemaVersion')!r}"
    dates = dataset.get("dates")
    if not isinstance(dates, list) or not dates:
        return "no dates"
    if any(not is_calendar_date(date) for date in dates) or any(a >= b for a, b in zip(dates, dates[1:])):
        return "dates are not valid, strictly ascending days"
    assets = dataset.get("assets")
    if not isinstance(assets, dict):
        return "no assets"
    for asset, record in assets.items():
        error = asset_error(asset, record, dates)
        if error:
            return error
    risk_free = (dataset.get("riskFree") or {}).get("returns")
    if not isinstance(risk_free, list) or len(risk_free) != len(dates):
        return "riskFree does not line up with dates"
    if any(value is not None and not (is_number(value) and value >= -1) for value in risk_free):
        return "a riskFree return is neither null nor at least -1"
    fx = (dataset.get("fx") or {}).get("usdkrw")
    if not isinstance(fx, list) or len(fx) != len(dates):
        return "fx does not line up with dates"
    if any(value is not None and not (is_number(value) and value > 0) for value in fx):
        return "an exchange rate is neither null nor positive"
    cpi = dataset.get("cpi") or {}
    months, values = cpi.get("months"), cpi.get("values")
    if not isinstance(months, list) or not isinstance(values, list) or len(months) != len(values):
        return "cpi months and values do not line up"
    if any(not (isinstance(month, str) and re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month)) for month in months) or any(a >= b for a, b in zip(months, months[1:])):
        return "cpi months are not valid, strictly ascending months"
    if any(not (is_number(value) and value > 0) for value in values):
        return "a cpi value is not positive"
    return None


# ---------------------------------------------------------------- trades


def target_holdings(weights: list[float], holdings: list[float], breached: list[int] | None, value_after: float) -> list[float]:
    """Holdings after a rebalance that leaves the portfolio worth value_after. breached=None restores everything."""
    if breached is None or len(breached) == len(weights):
        return [weight * value_after for weight in weights]
    kept = [i for i in range(len(weights)) if i not in breached]
    kept_value = sum(holdings[i] for i in kept)
    if kept_value <= 0:
        return [weight * value_after for weight in weights]
    # Whatever the breached assets do not take, cash included, goes to the others pro rata to their value.
    available = value_after - sum(weights[i] * value_after for i in breached)
    post = [0.0] * len(weights)
    for i in breached:
        post[i] = weights[i] * value_after
    for i in kept:
        post[i] = holdings[i] * available / kept_value
    return post


def trade_cost_and_tax(holdings: list[float], basis: list[float], post: list[float], cost_rate: float, tax_rate: float) -> tuple[float, float]:
    notional = sum(abs(after - before) for after, before in zip(post, holdings))
    tax = 0.0
    for before, after, cost_basis in zip(holdings, post, basis):
        if after < before and before > 0:
            # READING: gains and losses do not offset across assets ("공제 없음"); only a gain on a sale is taxed.
            gain = (before - after) * (1 - cost_basis / before)
            tax += max(gain, 0.0) * tax_rate
    return cost_rate * notional, tax


def solve_rebalance(
    weights: list[float], holdings: list[float], basis: list[float], cash: float,
    breached: list[int] | None, cost_rate: float, tax_rate: float,
) -> tuple[list[float], float, float]:
    """Solve V' = V − c·Σ|post_i(V') − h_i| − tax(V').

    READING: the contract's equation names only the trading cost. Tax is paid out of the same sale
    proceeds, so it joins the equation and the portfolio still lands exactly on target after both.
    The right side is a contraction with factor at most c + taxRate, so iteration converges.
    """
    value = sum(holdings) + cash
    value_after = value
    if cost_rate > 0 or tax_rate > 0:
        for _ in range(2000):
            post = target_holdings(weights, holdings, breached, value_after)
            cost, tax = trade_cost_and_tax(holdings, basis, post, cost_rate, tax_rate)
            next_value = value - cost - tax
            if abs(next_value - value_after) <= 1e-15 * value:
                value_after = next_value
                break
            value_after = next_value
    post = target_holdings(weights, holdings, breached, value_after)
    cost, tax = trade_cost_and_tax(holdings, basis, post, cost_rate, tax_rate)
    return post, cost, tax


def korea_tax(realized: float, rate: float, deduction: float) -> float:
    """f(X) = rate × max(0, X − deduction): the year's tax on a cumulative realised gain X (KRW, signed)."""
    return rate * max(0.0, realized - deduction)


def realized_gain_krw(holdings: list[float], basis_krw: list[float], post: list[float], kappa: float) -> float:
    """Gain of the sales in one rebalance, KRW, signed, losses netted. Selling S of h realises S·κ − (S/h)·B (CONTRACT 14.3)."""
    gain = 0.0
    for before, after, cost_basis in zip(holdings, post, basis_krw):
        if after < before and before > 0:
            gain += (before - after) * (kappa - cost_basis / before)
    return gain


def solve_rebalance_korea(
    weights: list[float], holdings: list[float], basis_krw: list[float], cash: float, breached: list[int] | None,
    cost_rate: float, kappa: float, realized_before: float, rate: float, deduction: float,
) -> tuple[list[float], float, float, float]:
    """Post-trade holdings, cost (engine units), realised gain and tax (both KRW, tax signed) of one `korea` rebalance.

    Solves V' = V − c·Σ|post_i(V') − h_i| − tax(V') with tax(V') = [f(X + Δ(V')) − f(X)]/κ (CONTRACT 15.4) by bisection on
    [0, V + f(X)/κ]. READING: the residual V − cost − tax − V' is non-increasing in V' (the contract proves it strictly
    decreasing for c + taxRate < 1), is non-negative at 0 and negative at the top of the interval (a refund can never exceed
    the tax paid so far this year, f(X)), so the interval always brackets the root. No fixed-point iteration is used:
    with a large loss on a sold asset the map V' → V − cost − tax(V') has slope above 1 and iteration diverges.
    """
    value = sum(holdings) + cash
    paid_so_far = korea_tax(realized_before, rate, deduction)

    def evaluate(value_after: float) -> tuple[list[float], float, float, float]:
        post = target_holdings(weights, holdings, breached, value_after)
        cost = cost_rate * sum(abs(after - before) for after, before in zip(post, holdings))
        gain = realized_gain_krw(holdings, basis_krw, post, kappa)
        return post, cost, gain, korea_tax(realized_before + gain, rate, deduction) - paid_so_far

    low, high = 0.0, value + paid_so_far / kappa
    for _ in range(500):
        middle = (low + high) / 2
        if not low < middle < high:
            break
        _, cost, _, tax_krw = evaluate(middle)
        if value - cost - tax_krw / kappa - middle > 0:
            low = middle
        else:
            high = middle
    return evaluate((low + high) / 2)


def shortfall_purchases(holdings: list[float], weights: list[float], net: float) -> list[float]:
    """Purchases buy_a = max(0, μ·t_a − h_a) with Σ buy_a = net (CONTRACT 해석 확정 13), μ found by bisection.

    The sum is continuous and non-decreasing in μ, 0 at μ = 0 and at least `net` at μ = H + net (there Σ(μ t − h) = net and
    every dropped term was negative), so the root is bracketed. Cash is not in H: the caller passes the asset holdings only.
    """
    if net <= 0:
        return [0.0] * len(weights)
    low, high = 0.0, sum(holdings) + net
    for _ in range(500):
        middle = (low + high) / 2
        if not low < middle < high:
            break
        if sum(max(0.0, middle * t - h) for t, h in zip(weights, holdings)) < net:
            low = middle
        else:
            high = middle
    level = (low + high) / 2
    return [max(0.0, level * t - h) for t, h in zip(weights, holdings)]


def fifo_sell(lots: list[list[float]], amount: float) -> float:
    """Consume `amount` of value oldest-first from [value, cost] lots; return the cost (KRW) of what was consumed.

    READING (CONTRACT 16.4, 16.5): a lot worth 0 (the asset fell 100% while it was held) is consumed first, whole, realising its
    entire cost as a loss and using none of `amount`. These lots always sit at the front: a −100% day zeroes every lot then held.
    """
    remaining = amount
    consumed = 0.0
    while lots:
        value, cost = lots[0]
        if value <= 0:
            consumed += cost
            lots.pop(0)
        elif remaining <= 0:
            break
        elif remaining >= value:
            consumed += cost
            remaining -= value
            lots.pop(0)
        else:
            share = remaining / value
            consumed += cost * share
            lots[0] = [value - remaining, cost * (1 - share)]
            remaining = 0.0
    return consumed


def fifo_cut_basis(lots: list[list[float]], amount: float) -> bool:
    """A negative distribution removes `amount` KRW of cost from the lots in proportion to their cost, stopping at 0
    (CONTRACT 16.3). Returns True when the lots hold less than `amount`, which clips the basis."""
    total = sum(cost for _, cost in lots)
    if amount > total:
        for lot in lots:
            lot[1] = 0.0
        return amount > 0
    if total > 0:
        keep = 1 - amount / total
        for lot in lots:
            lot[1] *= keep
    return False


def breached_assets(
    weights: list[float], holdings: list[float], cash: float, band_pct: float,
    limits: list[tuple[float | None, float | None]] | None = None,
) -> list[int]:
    # READING: the denominator of w includes distribution cash, because cash is part of the total.
    total = sum(holdings) + cash
    if limits is None:
        return [i for i in range(len(weights)) if abs(holdings[i] / total - weights[i]) > band_pct / 100]
    breached = []
    for i in range(len(weights)):
        share = holdings[i] / total
        low, high = limits[i]
        if low is None and high is None:
            # No explicit bound on either side: the band formula as it always was, to the last bit.
            out = abs(share - weights[i]) > band_pct / 100
        else:
            # Each side on its own (CONTRACT section 4, band): an explicit bound replaces the band on that side only. Touching is not breaching.
            above = share > high if high is not None else share - weights[i] > band_pct / 100
            below = share < low if low is not None else weights[i] - share > band_pct / 100
            out = above or below
        if out:
            breached.append(i)
    return breached


def calendar_due(rule: dict, dates: list[str], i: int, anchor_month: int) -> bool:
    if not is_last_session_of_month(dates, i):
        return False
    month = calendar_month(dates[i])
    if rule["kind"] == "calendar":
        period = rule["period"]
        if period == "monthly":
            return True
        if period == "quarterly":
            return month in (3, 6, 9, 12)
        if period == "semiannual":
            return month in (6, 12)
        if period == "annual":
            return month == 12
        raise ValueError(f"unknown period {period}")
    # READING: "시작 월부터 N개월마다" counts the start month itself as the first due month.
    return (month_number(dates[i]) - anchor_month) % int(rule["months"]) == 0


# ---------------------------------------------------------------- metrics


def cpi_level(cpi: dict, date: str) -> float | None:
    """The value of that month, or of the latest earlier month when it is missing or past the end. Never interpolated."""
    position = bisect.bisect_right(cpi["months"], date[:7]) - 1
    return cpi["values"][position] if position >= 0 else None


def xirr(flows: list[tuple[str, float]]) -> float | None:
    """Excel convention: years are days/365. Bisection on ln(1+rate), where the root is unique for these flows
    and where a short loss annualising to 1 − 1e-12 is an ordinary number. None only with no sign change (a payment
    on the last day can outweigh the final value), or when the rate is too large to represent."""
    first_date = flows[0][0]
    points = [(days_between(first_date, date) / 365.0, amount) for date, amount in flows]
    if not any(amount > 0 for _, amount in points) or not any(amount < 0 for _, amount in points):
        return None
    horizon = max(years for years, _ in points)

    def npv(x: float) -> float:
        # Below zero the terms grow with their date. Scaling by exp(x·horizon) keeps each exponent at or under 0.
        shift = horizon if x < 0 else 0.0
        return sum(amount * math.exp(-x * (years - shift)) for years, amount in points)

    low, high = -1.0, 1.0
    while npv(low) <= 0 and low > -XIRR_LOG_LIMIT:
        low *= 2
    while npv(high) >= 0 and high < XIRR_LOG_LIMIT:
        high *= 2
    if npv(low) <= 0 or npv(high) >= 0:
        return None
    for _ in range(300):
        middle = (low + high) / 2
        if middle in (low, high):
            break
        if npv(middle) > 0:
            low = middle
        else:
            high = middle
    try:
        return math.expm1((low + high) / 2)
    except OverflowError:
        return None


def period_returns(dates: list[str], index: np.ndarray, first: int, key_length: int) -> dict[str, float]:
    """Last session of the period over last session of the previous one. The first period starts at the start date.

    A period holding only the start date has no return at all, so it is not listed.
    """
    result: dict[str, float] = {}
    previous = float(index[0])
    position = 1
    count = len(index)
    while position < count:
        key = dates[first + position][:key_length]
        while position + 1 < count and dates[first + position + 1][:key_length] == key:
            position += 1
        level = float(index[position])
        result[key] = level / previous - 1
        previous = level
        position += 1
    return result


def period_partial_flags(dates: list[str], first: int, last: int, key_length: int) -> dict[str, bool]:
    """Which listed periods are not whole calendar periods of returns (CONTRACT section 4: "부분 기간 표시").

    READING: a period is whole when its base is the close of the previous period's last session and the calendar confirms that
    its own last session is the last one of the period. So the first listed period is partial when it starts on the start date
    inside the same calendar period (a start on the first session of a month is partial too: the start day's own return is not
    in it), and the last one is partial unless a later row proves the period ended (the final row of the data has no known
    next session). Every period between is whole.
    """
    keys: list[str] = []
    for position in range(first + 1, last + 1):
        key = dates[position][:key_length]
        if not keys or keys[-1] != key:
            keys.append(key)
    flags = {key: False for key in keys}
    if keys:
        if dates[first][:key_length] == keys[0]:
            flags[keys[0]] = True
        confirmed = last + 1 < len(dates) and dates[last + 1][:key_length] != keys[-1]
        if not confirmed:
            flags[keys[-1]] = True
    return flags


def rolling_series(dates: list[str], first: int, last: int, index: np.ndarray, returns: np.ndarray, window: int) -> dict[str, Any]:
    """Rolling CAGR and volatility over `window` daily returns, sampled on the month-end sessions (CONTRACT section 4: Rolling).

    READING: the window ending at session t covers the `window` returns after the session `window` rows earlier, whose index is
    the base of the CAGR (`(end/base)^(365.25/calendar days) - 1`, calendar days between the two dates). Volatility is the sample
    standard deviation of those returns times sqrt(252). A sample needs a full window inside the funded range, and a month-end
    is a session whose next row is in another month (the last row of the data is none). `index[0]` is the funded session.
    """
    result: dict[str, Any] = {"window": window, "dates": [], "cagr": [], "volatility": []}
    for row in range(window, last - first + 1):
        position = first + row
        if not is_last_session_of_month(dates, position):
            continue
        base = row - window
        elapsed = days_between(dates[first + base], dates[position])
        result["dates"].append(dates[position])
        try:
            result["cagr"].append((float(index[row]) / float(index[base])) ** (365.25 / elapsed) - 1)
        except OverflowError:
            result["cagr"].append(math.inf)
        result["volatility"].append(float(np.std(returns[base:row], ddof=1)) * math.sqrt(252))
    return result


def longest_losing_run(monthly: dict[str, float]) -> int:
    best = current = 0
    for value in monthly.values():
        current = current + 1 if value < 0 else 0
        best = max(best, current)
    return best


def drawdown_stats(dates: list[str], index: np.ndarray, first: int) -> dict[str, Any]:
    """MDD is negative. The contract writes |MDD| in Calmar, which only makes sense if it can be negative."""
    peak = float(index[0])
    peak_position = 0
    worst = 0.0
    trough_position = 0
    worst_peak_position = 0
    for position, level in enumerate(index):
        if level > peak:
            peak = float(level)
            peak_position = position
        drawdown = float(level) / peak - 1
        if drawdown < worst:
            worst = drawdown
            trough_position = position
            worst_peak_position = peak_position
    recovery = None
    if worst < 0:
        peak_level = index[worst_peak_position]
        for position in range(trough_position + 1, len(index)):
            if index[position] >= peak_level:
                recovery = dates[first + position]
                break
    return {
        "mdd": worst,
        "mddTroughDate": dates[first + trough_position],
        "mddPeakDate": dates[first + worst_peak_position],
        "mddRecoveryDate": recovery,
        # Calendar days between the two dates (not rows), counted here from the dates alone.
        "mddRecoveryDays": None if recovery is None else days_between(dates[first + trough_position], recovery),
    }


def monthly_correlation(dates: list[str], first: int, last: int, weights_by_asset: dict[str, list[float]], factors: dict[int, float]) -> tuple[int, dict[str, float | None]]:
    """Pearson over per-asset monthly returns, compounded in display terms, from the first session holding capital."""
    assets = list(weights_by_asset)
    series: dict[str, list[float]] = {asset: [] for asset in assets}
    position = first + 1
    while position <= last:
        month = dates[position][:7]
        growth = {asset: 1.0 for asset in assets}
        while position <= last and dates[position][:7] == month:
            for asset in assets:
                growth[asset] *= (1 + weights_by_asset[asset][position]) * factors[position]
            position += 1
        for asset in assets:
            series[asset].append(growth[asset] - 1)
    months = len(next(iter(series.values())))

    def co_moment(a: list[float], b: list[float]) -> float:
        mean_a, mean_b = sum(a) / len(a), sum(b) / len(b)
        return sum((x - mean_a) * (y - mean_b) for x, y in zip(a, b))

    matrix: dict[str, float | None] = {}
    for a in assets:
        for b in assets:
            variance_a, variance_b = co_moment(series[a], series[a]), co_moment(series[b], series[b])
            if months < 2 or variance_a == 0 or variance_b == 0:
                matrix[f"{a}|{b}"] = None
            else:
                matrix[f"{a}|{b}"] = 1.0 if a == b else co_moment(series[a], series[b]) / math.sqrt(variance_a * variance_b)
    return months, matrix


def reliability_by_level(dataset: dict, assets: list[str], weights: list[float], first: int, last: int) -> dict[str, float]:
    """Asset level days × target weight, over the sessions a return is applied to held capital."""
    dates = dataset["dates"]
    shares = {level: 0.0 for level in DATA_LEVELS}
    total = last - first
    for asset, weight in zip(assets, weights):
        for segment in dataset["assets"][asset]["segments"]:
            days = sum(1 for i in range(first + 1, last + 1) if segment["start"] <= dates[i] <= segment["end"])
            shares[segment["level"]] += days / total * weight
    return shares


# The failure classes both implementations report (FailureReason in src/engine/types.ts). `code` is what the comparison
# checks; `reason` is free text for the reader.
FAILURE_CODES = (
    "invalid_dataset", "invalid_options", "invalid_weights", "unknown_asset", "invalid_rule", "empty_range",
    "no_actual_data", "null_gap", "cpi_unavailable", "total_loss", "non_finite_result", "invalid_bounds",
)


class LedgerMismatch(Exception):
    """The daily loop is inconsistent with its own books. Raised instead of reporting numbers that cannot all be right.

    This audits the loop's internal consistency; it does not re-derive the contract. Three checks:
    1. Value conservation. Close = previous close, revalued position by position from the previous close's snapshot,
       plus the contribution, minus every cost and tax paid that day. A rebalance that loses or invents money, or a
       cost taken from the holdings but recorded differently, breaks it. The revaluation formula is the loop's own,
       so a shared misreading of how a return or an exchange rate compounds passes.
    2. Return from the equity path. 1+R = (V/V_prev)·Close/(V+F) with V = Close − F + K, from closing values, the
       contribution F and the cost K alone. After check 1 this is an algebraic restatement of contract 9, so it
       catches a loop that implements the day's return differently (for example dividing K by V_prev), not a wrong
       formula.
    3. The final identity of contract section 4 (해석 확정 1): the running totals of invested, cost, tax and
       contributions must add up to the final value, which catches accumulation drift, including the real-terms
       deflation.
    Not seen by any of them: the tax basis (any basis passes if the tax is deducted and recorded alike), the notional a
    cost is charged on, whether a trade lands on the target weights, the dates of contributions and rebalances, the
    distribution formula, the opening purchase, the excess return and T-bill handling, and anything both
    implementations read the same wrong way. Those are for the golden vectors and the invariants.
    """


def failure(reason: str, code: str) -> dict[str, Any]:
    assert code in FAILURE_CODES, code
    return {"status": "failure", "code": code, "reason": reason}


# ---------------------------------------------------------------- M3 outputs


def numbers_in(value: Any) -> list[float]:
    """Every number inside a nested result, for the finiteness check."""
    if isinstance(value, bool) or value is None:
        return []
    if isinstance(value, (int, float)):
        return [value]
    if isinstance(value, dict):
        return [number for item in value.values() for number in numbers_in(item)]
    if isinstance(value, list):
        return [number for item in value for number in numbers_in(item)]
    return []


def build_tax_estimate(
    years: range, realized: dict[int, float], fifo_realized: dict[int, float], dividends: dict[int, float],
    rate: float, deduction: float, withholding_pct: float,
    moving_average_unrealized: list[float], fifo_unrealized: list[float], clipped: bool,
) -> dict[str, Any]:
    """CONTRACT `TaxEstimate`. One row per calendar year from the start year to the end year, quiet years included.

    READING: a year's `taxKrw` is rate × taxable, which the contract states and which equals the sum of the year's event taxes
    (the increments f(X+Δ) − f(X) telescope to f(X_end)). The reference columns apply the same deduction and rate to the
    first-in-first-out gain.
    """
    rows = []
    for year in years:
        gain, fifo_gain = realized[year], fifo_realized[year]
        taxable = max(0.0, gain - deduction)
        rows.append({
            "year": year,
            "realizedGainKrw": gain,
            "taxableKrw": taxable,
            "taxKrw": rate * taxable,
            "fifoRealizedGainKrw": fifo_gain,
            "fifoTaxKrw": korea_tax(fifo_gain, rate, deduction),
            "dividendKrw": dividends[year],
            "withholdingKrw": dividends[year] * withholding_pct / 100,
        })
    return {
        "estimate": True,
        "ratePct": rate * 100,
        "deductionKrw": deduction,
        "withholdingPct": withholding_pct,
        "byYear": rows,
        "total": {
            "taxKrw": sum(row["taxKrw"] for row in rows),
            "fifoTaxKrw": sum(row["fifoTaxKrw"] for row in rows),
            "withholdingKrw": sum(row["withholdingKrw"] for row in rows),
        },
        "unrealizedGainKrw": {"movingAverage": sum(moving_average_unrealized), "fifo": sum(fifo_unrealized)},
        "basisClipped": clipped,
    }


def window_warning_codes(dataset: dict, assets: list[str], options: dict, first: int, last: int) -> set[str]:
    """Warnings about how the request was fitted to the data (CONTRACT section 4, calculation rules).

    READING: the contract names the codes but not their exact triggers. `start_before_data` / `end_after_data` when the date
    the window uses lies outside the data, `start_adjusted` / `end_adjusted` when it lies inside the data but is not a
    session (the start moves to the next session, the end to the previous one), `actual_only_start` when actual-only data
    moved the start later than requested. The start the window uses is the requested one, or the latest `actualFrom` of the
    portfolio's assets in actual-only mode, so a start that actual-only mode moved onto a session is not 'adjusted'.
    """
    dates = dataset["dates"]
    codes: set[str] = set()
    start = options["start"]
    if options["dataMode"] == "actualOnly":
        used = max([start] + [dataset["assets"][asset]["actualFrom"] for asset in assets])
        if used > start:
            codes.add("actual_only_start")
        start = used
    end = options["end"]
    if start < dates[0]:
        codes.add("start_before_data")
    elif start not in dates:
        codes.add("start_adjusted")
    if end > dates[-1]:
        codes.add("end_after_data")
    elif end not in dates:
        codes.add("end_adjusted")
    return codes


def cpi_warning_codes(cpi: dict, dates: list[str], first: int, last: int) -> set[str]:
    """`real` only. A session after the latest CPI month carries its value (`cpi_after_latest`); a session whose own month has
    no value, with an earlier and a later month present, carries the previous month's (`cpi_missing_month`). Nothing is interpolated."""
    codes: set[str] = set()
    months = cpi["months"]
    for i in range(first, last + 1):
        month = dates[i][:7]
        if month > months[-1]:
            codes.add("cpi_after_latest")
        elif month not in months and month > months[0]:
            codes.add("cpi_missing_month")
    return codes


# ---------------------------------------------------------------- backtest


def run_backtest(dataset: dict, portfolio: dict, options: dict, *, validated: bool = False) -> dict[str, Any]:
    """`validated` skips the dataset check for a caller that has already made it on this object."""
    if not validated:
        error = dataset_error(dataset)
        if error:
            return failure(f"invalid dataset: {error}", "invalid_dataset")
    error = options_error(options)
    if error:
        return failure(error, "invalid_options")
    dates: list[str] = dataset["dates"]
    weight_map: dict[str, float] = {}
    for asset, weight in portfolio["weights"].items():
        if not is_number(weight) or weight < 0:
            return failure(f"{asset} weight {weight!r} is not a non-negative number", "invalid_weights")
        if weight > 0:
            weight_map[asset] = float(weight)
    if not weight_map:
        return failure("empty portfolio", "invalid_weights")
    if abs(sum(weight_map.values()) - 100) > 1e-9:
        return failure("weights do not sum to 100", "invalid_weights")
    unknown = [asset for asset in weight_map if asset not in dataset["assets"]]
    if unknown:
        return failure(f"unknown assets {unknown}", "unknown_asset")
    # READING: Portfolio.rebalance, when present, overrides BacktestOptions.rebalance.
    rule = portfolio.get("rebalance") or options["rebalance"]
    error = rule_error(rule)
    if error:
        return failure(error, "invalid_rule")
    error = bounds_error(portfolio, weight_map)
    if error:
        return failure(error, "invalid_bounds")
    assets = list(weight_map)
    weights = [weight_map[asset] / 100 for asset in assets]
    limits = bound_limits(portfolio, assets)
    # CONTRACT 12.2: only band and composite judge a breach; for any other rule explicit bounds change nothing and are reported.
    bounds_given = any(low is not None or high is not None for low, high in limits)
    judging = rule["kind"] in ("band", "composite")

    missing_actual = actual_history_error(dataset, assets, options)
    if missing_actual:
        return failure(missing_actual, "no_actual_data")
    window = resolve_window(dataset, assets, options)
    if window is None:
        return failure("window holds no sessions", "empty_range")
    first, last = window
    if first >= last:
        # READING: a single session has no return at all, so there is nothing to report.
        return failure("window holds fewer than two sessions", "empty_range")

    use_fx = options["fxMode"] == "fxApplied"
    use_real = bool(options["real"])
    risk_free = dataset["riskFree"]["returns"]
    fx = dataset["fx"]["usdkrw"]
    asset_returns = [dataset["assets"][asset]["returns"] for asset in assets]
    for i in range(first + 1, last + 1):
        if risk_free[i] is None or any(series[i] is None for series in asset_returns):
            return failure(f"null return on {dates[i]}", "null_gap")
    policy = options.get("contributionPolicy", "target")
    korea = options.get("taxMode", "simple") == "korea"
    # CONTRACT 14.4: the Korean model prices every cost basis and sale in won, so `korea` needs the rate on every session
    # of the window whatever the fx mode is.
    if (use_fx or korea) and any(fx[i] is None for i in range(first, last + 1)):
        return failure("null exchange rate in window", "null_gap")

    anchor_month = month_number(dates[first])

    # With no initial capital there is no return until money arrives, and the first contribution is the opening
    # purchase. Until then the index stays flat and no session counts in a statistic; `funded` plays the start date.
    funded = first
    if options["initialUsd"] == 0:
        funded = next((i for i in range(first + 1, last + 1) if is_first_session_of_month(dates, i)), last)
        if funded >= last:
            return failure("no session after the first contribution", "empty_range")

    distributions = []
    for asset in assets:
        record = dataset["assets"][asset]["distributions"]
        distributions.append(dict(zip(record["i"], record["y"])))

    cost_rate = (options["feeBps"] + options["slippageBps"]) / 10000
    tax_rate = options["taxRatePct"] / 100
    reinvest = bool(options["reinvestDistributions"])
    monthly = float(options["monthlyContributionUsd"])
    initial = float(options["initialUsd"])

    # The ledger is in home-currency units: USD at the start-date rate under fxApplied, plain USD otherwise. A gain
    # is what the investor realises in that currency, so the basis and the tax follow it. Only money reported
    # outward is deflated, each amount by its own day's CPI; tax stays on the nominal gain.
    cpi_levels: dict[int, float] = {}
    if use_real:
        for i in range(first, last + 1):
            level = cpi_level(dataset["cpi"], dates[i])
            if level is None:
                return failure("no CPI at or before window start", "cpi_unavailable")
            cpi_levels[i] = level

    def deflator(i: int) -> float:
        return cpi_levels[first] / cpi_levels[i] if use_real else 1.0

    # Opening purchase: V' = V − c·Σ|w_i·V' − 0| gives V' = V/(1+c).
    opening_value = initial / (1 + cost_rate)
    holdings = [weight * opening_value for weight in weights]
    # READING: cost basis is the traded notional. Fees are expensed, they do not enter the basis.
    basis = list(holdings)
    cash = 0.0
    total_cost = initial - opening_value
    total_tax = 0.0
    trade_count = 0
    invested = initial
    pnl = [0.0] * len(assets)
    cash_pnl = 0.0
    # Display money by session index. XIRR is indifferent to the units as long as every flow shares them.
    flows: list[tuple[int, float]] = [(first, initial)] if initial > 0 else []
    pending: list[int] | None = None  # breached assets judged at the previous close, awaiting execution
    pending_set = False
    pending_date: str | None = None

    # ---- `korea` state (CONTRACT 해석 확정 14-17). Everything here stays empty and untouched on the `simple` path.
    # kappa(i): won per engine unit on session i. Engine units are USD under fxMode 'none' (rate of the day) and USD at the
    # start-date rate under 'fxApplied' (that constant).
    def kappa(i: int) -> float:
        return fx[first] if use_fx else fx[i]

    deduction = float(options.get("taxDeductionKrw", DEFAULT_DEDUCTION_KRW))
    withholding_pct = float(options.get("dividendWithholdingPct", DEFAULT_WITHHOLDING_PCT))
    years = range(int(dates[first][:4]), int(dates[last][:4]) + 1)
    realized_by_year = {year: 0.0 for year in years}  # moving-average X, signed, per sale year
    fifo_realized_by_year = {year: 0.0 for year in years}
    dividend_by_year = {year: 0.0 for year in years}
    basis_krw: list[float] = []  # moving-average cost basis B_a in won
    lots: list[list[list[float]]] = []  # per asset, oldest first: [current value in engine units, cost in won]
    # READING (CONTRACT 14.2, 16.7): `basisClipped` is true when a negative payout clipped a cost at 0 in either method, the
    # moving average or the first-in-first-out lots. The contract says the two methods "may clip different amounts", which only
    # needs the flag to cover both; INV-40's "except where only FIFO clipped" also assumes the flag can be true then.
    basis_clipped = False
    events: list[dict[str, Any]] = []
    if korea:
        basis_krw = [holding * kappa(first) for holding in holdings]
        lots = [[[holding, holding * kappa(first)]] if holding > 0 else [] for holding in holdings]

    value_before = opening_value
    nominal_returns: list[float] = []  # sessions after `funded`
    nominal_excess: list[float] = []  # the same sessions, against the T-bill

    for i in range(first + 1, last + 1):
        fx_ratio = fx[i] / fx[i - 1] if use_fx else 1.0
        d_now, d_prev = deflator(i), deflator(i - 1)
        # The market's money P&L, and the same against the T-bill position by position, so a position returning
        # exactly rf adds an exact zero. Value/value − 1 would keep only about eight digits of a T-bill's 1e-6.
        market_pnl = 0.0
        market_excess = 0.0
        rf_today = risk_free[i]
        day_cost = 0.0

        prev_holdings = list(holdings)
        prev_cash = cash
        prev_total = value_before

        # ① returns
        for k in range(len(assets)):
            move = asset_returns[k][i] * fx_ratio + (fx_ratio - 1)
            gain = holdings[k] * move
            market_pnl += gain
            market_excess += holdings[k] * (move - rf_today)
            pnl[k] += gain * d_now + holdings[k] * (d_now - d_prev)
            holdings[k] += gain
            for lot in lots[k] if korea else ():
                lot[0] += lot[0] * move  # the market moves every lot by the same factor
        cash_gain = cash * (fx_ratio - 1)
        market_pnl += cash_gain
        market_excess += cash * ((fx_ratio - 1) - rf_today)
        cash_pnl += cash_gain * d_now + cash * (d_now - d_prev)
        cash += cash_gain

        # ② distributions. The total return already holds them, so reinvesting moves no value.
        for k in range(len(assets)):
            y = distributions[k].get(i)
            if y is None:
                continue
            paid = holdings[k] * y / (1 + y)
            if reinvest:
                # READING: a reinvested distribution is a purchase, so it raises the average-cost basis.
                basis[k] += paid
            else:
                holdings[k] -= paid
                cash += paid
            if korea:
                paid_krw = paid * kappa(i)
                if paid > 0:
                    # CONTRACT 17: the estimate counts every positive payout (reinvested or not), at the day's rate.
                    dividend_by_year[int(dates[i][:4])] += paid_krw
                if reinvest:
                    # READING (CONTRACT 14.2): the won basis moves by the same money as the engine-unit one, but never below 0.
                    moved = basis_krw[k] + paid_krw
                    if moved < 0:
                        basis_clipped = True
                    basis_krw[k] = max(0.0, moved)
                if y > 0:
                    # Cash leaves (or is reinvested as a new lot): every lot shrinks by 1/(1+y) first (CONTRACT 16.3).
                    for lot in lots[k]:
                        lot[0] /= 1 + y
                    if reinvest:
                        lots[k].append([paid, paid_krw])
                elif y < 0:
                    if reinvest:
                        if fifo_cut_basis(lots[k], -paid_krw):
                            basis_clipped = True
                    else:
                        # Paid out of a negative payout means the lot values grow by 1/(1+y), cost unchanged.
                        for lot in lots[k]:
                            lot[0] /= 1 + y

        # Section 4: nothing left means no later return can be defined, and a contribution would only hide the loss.
        value_before_flow = sum(holdings) + cash
        if i > funded and value_before_flow <= 0:
            return failure("total loss", "total_loss")

        # ③ contribution, bought at target weights. C = N + c·N, so the invested net N is C/(1+c).
        contribution = 0.0
        if monthly > 0 and is_first_session_of_month(dates, i):
            # A fixed USD amount, which costs more in home currency when the rate has risen.
            contribution = monthly * fx[i] / fx[first] if use_fx else monthly
            net = contribution / (1 + cost_rate)
            # CONTRACT 13: 'target' buys at the target weights; 'shortfall' fills the assets furthest below target first,
            # selling nothing. H is the assets only, the cash of a payout-off run is not part of it and is not spent.
            buys = [weight * net for weight in weights] if policy == "target" else shortfall_purchases(holdings, weights, net)
            for k in range(len(assets)):
                holdings[k] += buys[k]
                basis[k] += buys[k]
                if korea and buys[k] > 0:
                    lots[k].append([buys[k], buys[k] * kappa(i)])
                    basis_krw[k] += buys[k] * kappa(i)
            # The contribution is the external flow; its trading cost stays in the return.
            day_cost += contribution - net
            total_cost += (contribution - net) * d_now
            invested += contribution * d_now
            flows.append((i, contribution * d_now))

        # ④ rebalance
        execute = False
        breached: list[int] | None = None
        kind = rule["kind"]
        trigger = kind  # 'calendar', 'interval' or 'band' as named; composite is split below
        decision_date: str | None = None
        if kind in ("calendar", "interval"):
            execute = calendar_due(rule, dates, i, anchor_month)
        elif kind in ("band", "composite"):
            if pending_set:
                execute = True
                # READING: t's close decides which assets breached; amounts use the execution-day weights.
                breached = pending if rule["policy"] == "partial" else None
                trigger = "band" if kind == "band" else "composite_band"
                decision_date = pending_date
                pending_set = False
                pending = None
            if kind == "composite" and is_first_session_of_month(dates, i) and calendar_month(dates[i]) in (1, 7):
                execute = True
                breached = None  # unconditional full restore wins when both land on one day: one trade
                # READING: the restore wins the day but keeps the date of the month-end check that landed on it
                # (CONTRACT 해석 확정 11), or none when no check was pending.
                trigger = "composite_restore"
        elif kind != "none":
            return failure(f"unknown rebalance kind {kind}", "invalid_rule")

        if execute:
            value_now = sum(holdings) + cash
            intended = target_holdings(weights, holdings, breached, value_now)
            # READING: tradeCount counts rebalance events that moved money, not contributions or per-asset legs.
            # A check that finds nothing to move is no event at all: no cost, no tax, and cash too small to matter stays.
            if sum(abs(after - before) for after, before in zip(intended, holdings)) > NOTIONAL_EPSILON * value_now:
                event: dict[str, Any] = {"date": dates[i], "dateIndex": i, "trigger": trigger, "decisionDate": decision_date, "realizedGainKrw": None, "taxKrw": None}
                pre_weights = [holding / value_now for holding in holdings]
                pre_cash_weight = cash / value_now
                if korea:
                    year = int(dates[i][:4])
                    post, cost, gain_krw, tax_krw = solve_rebalance_korea(
                        weights, holdings, basis_krw, cash, breached, cost_rate, kappa(i), realized_by_year[year], tax_rate, deduction,
                    )
                    tax = tax_krw / kappa(i)  # signed: a refund is negative
                    realized_by_year[year] += gain_krw
                    event["realizedGainKrw"], event["taxKrw"] = gain_krw, tax_krw
                    fifo_gain = 0.0
                    for k in range(len(assets)):
                        if post[k] < holdings[k]:
                            basis_krw[k] *= post[k] / holdings[k]
                            sold = holdings[k] - post[k]
                            fifo_gain += sold * kappa(i) - fifo_sell(lots[k], sold)
                        else:
                            basis_krw[k] += (post[k] - holdings[k]) * kappa(i)
                            if post[k] > holdings[k]:
                                lots[k].append([post[k] - holdings[k], (post[k] - holdings[k]) * kappa(i)])
                    fifo_realized_by_year[year] += fifo_gain
                else:
                    post, cost, tax = solve_rebalance(weights, holdings, basis, cash, breached, cost_rate, tax_rate)
                event["trades"] = [(after - before) * d_now for after, before in zip(post, holdings)]
                event["cost"], event["tax"] = cost * d_now, tax * d_now
                # The books around the trade, from the holdings themselves: the value before and after, and the weights at both ends.
                event["turnover"] = sum(abs(amount) for amount in event["trades"])
                event["preValue"], event["postValue"] = value_now * d_now, sum(post) * d_now
                event["preWeights"], event["preCashWeight"] = pre_weights, pre_cash_weight
                # The trade sweeps the cash into the holdings, so nothing is left in cash after it (READING of CONTRACT section 4, rebalance).
                event["postWeights"], event["postCashWeight"] = [after / sum(post) for after in post], 0.0
                events.append(event)
                trade_count += 1
                for k in range(len(assets)):
                    if post[k] < holdings[k]:
                        basis[k] *= post[k] / holdings[k]
                    else:
                        basis[k] += post[k] - holdings[k]
                holdings = post
                cash = 0.0
                day_cost += cost + tax
                total_cost += cost * d_now
                total_tax += tax * d_now
                # CONTRACT 해석 확정 10: costs and tax that take the whole value are a total loss on this day, whatever the end date.
                if sum(holdings) + cash <= 0:
                    return failure("total loss", "total_loss")

        # Judge at this close, after any execution, for the next session.
        judge = kind == "band" or (kind == "composite" and is_last_session_of_month(dates, i))
        if judge and sum(holdings) + cash > 0:
            over = breached_assets(weights, holdings, cash, rule["bandPct"], limits if bounds_given else None)
            if over:
                pending = over
                pending_date = dates[i]
                pending_set = True

        # ⑤ record.
        # Costs are measured on the money they come out of, flow included: 1+R = (1+market)·(V+flow−cost)/(V+flow).
        close = sum(holdings) + cash
        revalued = prev_total + sum(
            prev_holdings[k] * (asset_returns[k][i] * fx_ratio + (fx_ratio - 1)) for k in range(len(assets))
        ) + prev_cash * (fx_ratio - 1)
        expected_close = revalued + contribution - day_cost
        scale = max(1.0, abs(prev_total), abs(close), contribution)
        if not abs(close - expected_close) <= LEDGER_TOLERANCE * scale:
            raise LedgerMismatch(f"{dates[i]}: closing equity {close!r}, books say {expected_close!r}")
        if i > funded:
            market = market_pnl / value_before
            # READING: K is signed under `korea` (a refund takes it below 0), so only an exact zero skips the division.
            drag = (1 + market) * day_cost / (value_before_flow + contribution) if day_cost != 0 else 0.0
            nominal_returns.append(market - drag)
            nominal_excess.append(market_excess / value_before - drag)
            before_flow = close - contribution + day_cost
            from_path = (before_flow / prev_total) * (close / (before_flow + contribution)) - 1
            # V is the small difference of big numbers when the flow dwarfs the portfolio, so allow for the digits
            # that subtraction loses (about 1e-15 of the magnitudes per unit of V). When V is below about 1e-6 of
            # the flow the allowance outgrows the tolerance and this check says nothing for that day; the first check
            # and the final identity still hold.
            lost_digits = 1e-15 * (abs(close) + contribution + abs(day_cost)) / abs(before_flow) if before_flow else math.inf
            if not abs(from_path - nominal_returns[-1]) <= LEDGER_TOLERANCE + lost_digits:
                raise LedgerMismatch(f"{dates[i]}: daily return {nominal_returns[-1]!r}, equity path says {from_path!r}")
        value_before = sum(holdings) + cash

    final_value = value_before * deflator(last)
    identity = invested - total_cost - total_tax + sum(pnl) + cash_pnl
    if not abs(final_value - identity) <= LEDGER_TOLERANCE * max(1.0, abs(invested), abs(final_value)):
        raise LedgerMismatch(f"final value {final_value!r}, invested - cost - tax + contributions says {identity!r}")

    # fxApplied is in the ledger already. Real terms deflate both sides of the excess return, so inflation does not
    # count as a shortfall against the T-bill. Under fxApplied the T-bill stays a rate, as the KRW rate's stand-in:
    # converting it would cancel the exchange-rate risk out of the Sharpe of an investor who bears that risk.
    sessions = range(funded + 1, last + 1)
    real_factors = np.array([deflator(i) / deflator(i - 1) for i in sessions], dtype=float)
    nominal = np.array(nominal_returns, dtype=float)
    returns = (1 + nominal) * real_factors - 1 if use_real else nominal
    excess = np.array(nominal_excess, dtype=float) * real_factors

    # READING: the opening cost is a loss to the investor, not a cash flow, so it is in the index and in TWR, while
    # it is no daily return. With no later flows twrEnd = finalValue/initial. The index is 1/(1+c) at `funded`.
    index = np.concatenate(([1 / (1 + cost_rate)], np.cumprod(1 + returns) / (1 + cost_rate)))
    twr_end = float(index[-1])

    calendar_days = days_between(dates[funded], dates[last])
    try:
        cagr = twr_end ** (365.25 / calendar_days) - 1
    except OverflowError:
        return failure("non-finite result", "non_finite_result")

    count = len(returns)
    volatility: float | None = None
    sharpe: float | None = None
    sortino: float | None = None
    if count >= 2:
        volatility = float(np.std(returns, ddof=1)) * math.sqrt(252)
        excess_std = float(np.std(excess, ddof=1))
        annual_excess = float(np.mean(excess)) * 252
        # A constant excess return has no risk to divide by; at zero excess the ratio is 0/0.
        if excess_std > CONSTANT_SERIES_RATIO * float(np.max(np.abs(excess))):
            sharpe = annual_excess / (excess_std * math.sqrt(252))
            downside = math.sqrt(float(np.sum(np.minimum(excess, 0.0) ** 2)) / (count - 1))
            if downside > 0:
                sortino = annual_excess / (downside * math.sqrt(252))

    drawdown = drawdown_stats(dates, index, funded)
    calmar = cagr / abs(drawdown["mdd"]) if drawdown["mdd"] < 0 else None

    annual = period_returns(dates, index, funded, 4)
    monthly_returns = period_returns(dates, index, funded, 7)
    period_partial = {
        "annualReturns": period_partial_flags(dates, funded, last, 4),
        "monthlyReturns": period_partial_flags(dates, funded, last, 7),
    }
    rolling = {"3y": rolling_series(dates, funded, last, index, returns, 756), "5y": rolling_series(dates, funded, last, index, returns, 1260)}

    # READING: XIRR follows the same basis as the metrics, because the flows and the final value are display money.
    xirr_flows = [(dates[i], -amount) for i, amount in flows]
    xirr_flows.append((dates[last], final_value))
    mwr = xirr(xirr_flows)

    # Display terms, as in the statistics above: the rate under fxApplied, the deflator under real.
    display_factor = {
        i: (fx[i] / fx[i - 1] if use_fx else 1.0) * (deflator(i) / deflator(i - 1)) for i in sessions
    }
    correlation_months, correlation = monthly_correlation(
        dates, funded, last, dict(zip(assets, asset_returns)), display_factor,
    )

    estimate = None
    if korea:
        estimate = build_tax_estimate(
            years, realized_by_year, fifo_realized_by_year, dividend_by_year, tax_rate, deduction, withholding_pct,
            [holding * kappa(last) - cost_basis for holding, cost_basis in zip(holdings, basis_krw)],
            [holding * kappa(last) - sum(cost for _, cost in queue) for holding, queue in zip(holdings, lots)],
            basis_clipped,
        )
    warning_codes = window_warning_codes(dataset, assets, options, first, last)
    if bounds_given and not judging:
        warning_codes.add("bounds_unused")
    if korea:
        warning_codes.add("tax_is_estimate")
    if initial == 0:
        warning_codes.add("zero_capital_days")
    if use_real:
        warning_codes |= cpi_warning_codes(dataset["cpi"], dates, first, last)

    scalars = [final_value, twr_end, cagr, volatility, sharpe, sortino, calmar, mwr, total_cost, total_tax, cash_pnl, *pnl, *annual.values(), *monthly_returns.values(), *rolling['3y']['cagr'], *rolling['5y']['cagr']]
    scalars += [number for event in events for number in (*event["trades"], event["cost"], event["tax"], event["realizedGainKrw"], event["taxKrw"], event["turnover"], event["preValue"], event["postValue"], *event["preWeights"], *event["postWeights"])]
    scalars += numbers_in(estimate)
    if any(value is not None and not math.isfinite(value) for value in scalars):
        return failure("non-finite result", "non_finite_result")

    return {
        "status": "ok",
        "start": dates[first],
        "end": dates[last],
        "finalValue": final_value,
        "twrEnd": twr_end,
        "cagr": cagr,
        "volatility": volatility,
        **drawdown,
        "sharpe": sharpe,
        "sortino": sortino,
        "calmar": calmar,
        "tradeCount": trade_count,
        "totalCost": total_cost,
        "totalTax": total_tax,
        "annualReturns": annual,
        "monthlyReturns": monthly_returns,
        "periodPartial": period_partial,
        "rolling": rolling,
        "mwr": mwr,
        "invested": invested,
        "longestLosingMonths": longest_losing_run(monthly_returns),
        "contributionUsd": dict(zip(assets, pnl)),
        "contributionCash": cash_pnl,
        "correlationMonths": correlation_months,
        "correlation": correlation,
        "reliabilityByLevel": reliability_by_level(dataset, assets, weights, funded, last),
        # The tax and event records (CONTRACT section 4 M3), carried by every case.
        "rebalances": events,
        "taxEstimate": estimate,
        "warningCodes": sorted(warning_codes),
    }


# ---------------------------------------------------------------- case matrix

PRESETS: dict[str, dict[str, float]] = {
    "spy": {"SPY": 100},
    "qqq": {"QQQ": 100},
    "qqqm50": {"QQQM": 50, "SCHD": 25, "SGOV": 15, "GLDM": 10},
    "qld40": {"QLD": 40, "SCHD": 30, "SGOV": 20, "GLDM": 10},
    "qqqm55": {"QQQM": 55, "SCHD": 25, "SGOV": 10, "GLDM": 10},
    "voo55": {"VOO": 55, "SCHD": 25, "SGOV": 10, "GLDM": 10},
    "qld55": {"QLD": 55, "SCHD": 25, "SGOV": 10, "GLDM": 10},
    "qld65": {"QLD": 65, "SCHD": 25, "SGOV": 5, "GLDM": 5},
}

NONE = {"kind": "none"}
MONTHLY = {"kind": "calendar", "period": "monthly"}
QUARTERLY = {"kind": "calendar", "period": "quarterly"}
SEMIANNUAL = {"kind": "calendar", "period": "semiannual"}
ANNUAL = {"kind": "calendar", "period": "annual"}
INTERVAL2 = {"kind": "interval", "months": 2}
INTERVAL5 = {"kind": "interval", "months": 5}
BAND3_FULL = {"kind": "band", "bandPct": 3, "policy": "full"}
BAND3_PARTIAL = {"kind": "band", "bandPct": 3, "policy": "partial"}
BAND5_FULL = {"kind": "band", "bandPct": 5, "policy": "full"}
BAND5_PARTIAL = {"kind": "band", "bandPct": 5, "policy": "partial"}
COMPOSITE_FULL = {"kind": "composite", "bandPct": 5, "policy": "full"}
COMPOSITE_PARTIAL = {"kind": "composite", "bandPct": 5, "policy": "partial"}
COMPOSITE3_FULL = {"kind": "composite", "bandPct": 3, "policy": "full"}
COMPOSITE3_PARTIAL = {"kind": "composite", "bandPct": 3, "policy": "partial"}

RULES = {
    "none": NONE, "monthly": MONTHLY, "quarterly": QUARTERLY, "semiannual": SEMIANNUAL, "annual": ANNUAL,
    "interval2": INTERVAL2, "interval5": INTERVAL5,
    "band3full": BAND3_FULL, "band3partial": BAND3_PARTIAL, "band5full": BAND5_FULL, "band5partial": BAND5_PARTIAL,
    "compositefull": COMPOSITE_FULL, "compositepartial": COMPOSITE_PARTIAL,
    "composite3full": COMPOSITE3_FULL, "composite3partial": COMPOSITE3_PARTIAL,
}

LAST_DATE = "2026-11-03"
WINDOWS = {
    "full": ("2000-01-03", LAST_DATE),
    "s2008": ("2008-01-02", LAST_DATE),
    "s2015": ("2015-01-02", LAST_DATE),
    "covid2020": ("2020-02-01", "2020-12-31"),
    "y2022": ("2022-01-01", "2022-12-31"),
    "dotcom": ("2000-01-03", "2002-12-31"),
    "oneyear": ("2019-01-01", "2019-12-31"),
    "short": ("2020-03-09", "2020-03-13"),
}


UNSET = object()  # "no bounds key at all", as opposed to `bounds: None`


def build_cases() -> list[dict]:
    cases: list[dict] = []

    def add(case_id: str, preset: str, window: str | tuple[str, str] = "full", rule: dict = NONE, **overrides: Any) -> None:
        start, end = WINDOWS[window] if isinstance(window, str) else window
        options = {
            "start": start, "end": end, "dataMode": "extended",
            "initialUsd": 10000, "monthlyContributionUsd": 0,
            "rebalance": rule, "reinvestDistributions": True,
            "feeBps": 0, "slippageBps": 0, "taxRatePct": 0,
            "fxMode": "none", "real": False,
        }
        portfolio_rule = overrides.pop("portfolioRebalance", None)
        custom_weights = overrides.pop("weights", None)
        mutations = overrides.pop("mutations", None)
        bounds = overrides.pop("bounds", UNSET)
        options.update(overrides)
        label = case_id if custom_weights else preset
        portfolio: dict[str, Any] = {"id": label, "name": label, "weights": custom_weights or PRESETS[preset]}
        if portfolio_rule is not None:
            portfolio["rebalance"] = portfolio_rule
        if bounds is not UNSET:
            portfolio["bounds"] = bounds
        case: dict[str, Any] = {"id": case_id, "portfolio": portfolio, "options": options}
        if mutations:
            case["mutations"] = mutations
        cases.append(case)

    # Every preset across the long windows.
    for preset in PRESETS:
        add(f"preset_{preset}_full_none", preset)
        add(f"preset_{preset}_full_annual", preset, rule=ANNUAL)
        add(f"preset_{preset}_s2008_quarterly_fees", preset, "s2008", QUARTERLY, feeBps=10, slippageBps=5)
        add(f"preset_{preset}_s2015_band5partial_dca", preset, "s2015", BAND5_PARTIAL, monthlyContributionUsd=500)

    # Every rebalance kind on the same multi-asset portfolio and window.
    for name, rule in RULES.items():
        add(f"rule_{name}_qld55_full", "qld55", rule=rule)
        add(f"rule_{name}_voo55_s2015_costs", "voo55", "s2015", rule, feeBps=5, slippageBps=5)

    # Every window across a calendar, a band and a composite rule.
    for window in WINDOWS:
        add(f"window_{window}_qqqm50_monthly", "qqqm50", window, MONTHLY)
        add(f"window_{window}_qld40_band5full", "qld40", window, BAND5_FULL)
        add(f"window_{window}_qld65_compositepartial", "qld65", window, COMPOSITE_PARTIAL)
        add(f"window_{window}_spy_none", "spy", window)

    # Costs.
    add("cost_fee_only_monthly", "qqqm55", rule=MONTHLY, feeBps=10)
    add("cost_slippage_only_monthly", "qqqm55", rule=MONTHLY, slippageBps=10)
    add("cost_high_none", "qld55", rule=NONE, feeBps=100, slippageBps=50)
    add("cost_high_band3partial", "qld55", rule=BAND3_PARTIAL, feeBps=100, slippageBps=50)
    add("cost_high_compositefull", "qld65", rule=COMPOSITE_FULL, feeBps=100, slippageBps=50)
    add("cost_spy_monthly_nothing_to_trade", "spy", rule=MONTHLY, feeBps=25, slippageBps=25)

    # Tax.
    add("tax_none_no_sales", "qld55", rule=NONE, taxRatePct=22)
    add("tax_annual", "qld55", rule=ANNUAL, taxRatePct=22)
    add("tax_monthly", "qqqm50", rule=MONTHLY, taxRatePct=22)
    add("tax_band5full", "qld40", rule=BAND5_FULL, taxRatePct=22)
    add("tax_band5partial", "qld40", rule=BAND5_PARTIAL, taxRatePct=22)
    add("tax_compositepartial_costs", "voo55", "s2008", COMPOSITE_PARTIAL, taxRatePct=15.4, feeBps=10, slippageBps=5)
    add("tax_dca_quarterly", "qld65", "s2015", QUARTERLY, taxRatePct=22, monthlyContributionUsd=1000)
    add("tax_reinvest_off_annual", "qqqm50", "s2008", ANNUAL, taxRatePct=22, reinvestDistributions=False)
    add("tax_lossy_window_monthly", "qld55", "dotcom", MONTHLY, taxRatePct=22)
    add("tax_reinvest_on_vs_off_dividend_payer", "qqqm50", "s2015", MONTHLY, taxRatePct=22, weights={"SCHD": 50, "SGOV": 50})

    # Reinvestment off, including negative T-bill distributions (2015, 2020).
    add("reinvest_off_spy_none", "spy", reinvestDistributions=False)
    add("reinvest_off_qqqm50_none", "qqqm50", reinvestDistributions=False)
    add("reinvest_off_qld40_monthly", "qld40", rule=MONTHLY, reinvestDistributions=False)
    add("reinvest_off_band5full", "qld40", rule=BAND5_FULL, reinvestDistributions=False)
    add("reinvest_off_band5partial", "qld40", rule=BAND5_PARTIAL, reinvestDistributions=False)
    add("reinvest_off_compositefull", "voo55", rule=COMPOSITE_FULL, reinvestDistributions=False)
    add("reinvest_off_compositepartial", "voo55", rule=COMPOSITE_PARTIAL, reinvestDistributions=False)
    add("reinvest_off_spy_monthly_sweep", "spy", "s2015", MONTHLY, reinvestDistributions=False)
    add("reinvest_off_sgov_negative_y", "qqqm50", ("2015-01-01", "2015-12-31"), NONE, reinvestDistributions=False,
        weights={"SGOV": 100})
    add("reinvest_off_costs_dca", "qld55", "s2008", QUARTERLY, reinvestDistributions=False, feeBps=10, slippageBps=5, monthlyContributionUsd=250)

    # Contributions.
    add("dca_none_full", "spy", monthlyContributionUsd=100)
    add("dca_monthly_rebalance", "qqqm50", rule=MONTHLY, monthlyContributionUsd=500)
    add("dca_mid_month_start", "qld40", ("2010-03-17", "2015-06-16"), ANNUAL, monthlyContributionUsd=300)
    add("dca_first_session_start", "qld40", ("2010-03-01", "2015-06-30"), SEMIANNUAL, monthlyContributionUsd=300)
    add("dca_costs_none", "voo55", "s2015", NONE, monthlyContributionUsd=1000, feeBps=25, slippageBps=25)
    add("dca_band3full_costs", "qld65", "s2008", BAND3_FULL, monthlyContributionUsd=200, feeBps=5, slippageBps=5)
    add("dca_ends_on_first_session", "qqq", ("2018-02-15", "2020-06-01"), NONE, monthlyContributionUsd=400)
    add("dca_crash_window", "qld55", "covid2020", MONTHLY, monthlyContributionUsd=1000)
    add("dca_short_window_crossing_month", "qqqm50", ("2020-03-30", "2020-04-02"), NONE, monthlyContributionUsd=1000)
    add("dca_zero_initial", "spy", "oneyear", NONE, initialUsd=0, monthlyContributionUsd=500)
    add("dca_zero_initial_costs_band", "qld40", "s2015", BAND5_PARTIAL, initialUsd=0, monthlyContributionUsd=500, feeBps=10, slippageBps=5, taxRatePct=22)
    add("dca_zero_initial_fx_real", "qqqm50", "s2008", QUARTERLY, initialUsd=0, monthlyContributionUsd=500, fxMode="fxApplied", real=True, reinvestDistributions=False)
    add("dca_zero_initial_starts_on_first_session", "spy", ("2019-03-01", "2019-12-31"), MONTHLY, initialUsd=0, monthlyContributionUsd=500)
    add("dca_zero_initial_no_session_after_funding", "spy", ("2019-01-15", "2019-02-01"), NONE, initialUsd=0, monthlyContributionUsd=500)
    add("dca_zero_initial_never_funded", "spy", ("2019-01-15", "2019-01-25"), NONE, initialUsd=0, monthlyContributionUsd=500)

    # Exchange rate.
    add("fx_spy_none", "spy", fxMode="fxApplied")
    add("fx_qqqm50_monthly", "qqqm50", rule=MONTHLY, fxMode="fxApplied")
    add("fx_qld55_band5partial", "qld55", "s2008", BAND5_PARTIAL, fxMode="fxApplied")
    add("fx_dca", "voo55", "s2015", ANNUAL, fxMode="fxApplied", monthlyContributionUsd=500)
    add("fx_reinvest_off", "qqqm50", "s2008", NONE, fxMode="fxApplied", reinvestDistributions=False)
    add("fx_tax_costs", "qld40", "s2015", QUARTERLY, fxMode="fxApplied", taxRatePct=22, feeBps=10, slippageBps=5)
    add("fx_2008_crisis", "spy", ("2008-01-01", "2009-12-31"), MONTHLY, fxMode="fxApplied")
    add("fx_tax_krw_basis", "qqqm50", ("2008-01-02", "2009-12-31"), MONTHLY, fxMode="fxApplied", taxRatePct=22)

    # Real terms. The window across 2025-10 hits the month without a CPI value, the one past 2026-09 the carried tail.
    add("real_spy_none", "spy", real=True)
    add("real_qld55_monthly", "qld55", rule=MONTHLY, real=True)
    add("real_y2022", "qqqm50", "y2022", MONTHLY, real=True)
    add("real_across_missing_cpi", "spy", ("2025-06-02", "2026-02-27"), NONE, real=True)
    add("real_past_latest_cpi", "qqq", ("2026-06-01", LAST_DATE), NONE, real=True)
    add("real_dca", "voo55", "s2015", ANNUAL, real=True, monthlyContributionUsd=500)
    add("real_and_fx", "qqqm50", "s2008", QUARTERLY, real=True, fxMode="fxApplied")
    add("real_and_fx_dca_costs_tax", "qld40", "s2015", BAND5_FULL, real=True, fxMode="fxApplied",
        monthlyContributionUsd=500, feeBps=10, slippageBps=5, taxRatePct=22)

    # Actual-data-only starts.
    for preset in PRESETS:
        add(f"actual_{preset}_none", preset, dataMode="actualOnly")
    add("actual_qld40_monthly", "qld40", rule=MONTHLY, dataMode="actualOnly")
    add("actual_qld40_band5partial", "qld40", rule=BAND5_PARTIAL, dataMode="actualOnly")
    add("actual_qld40_compositefull", "qld40", rule=COMPOSITE_FULL, dataMode="actualOnly")
    add("actual_qld40_interval5", "qld40", rule=INTERVAL5, dataMode="actualOnly")
    add("actual_qld40_everything", "qld40", rule=QUARTERLY, dataMode="actualOnly", monthlyContributionUsd=500,
        feeBps=10, slippageBps=5, taxRatePct=22, fxMode="fxApplied", real=True)
    add("actual_qld40_reinvest_off", "qld40", rule=ANNUAL, dataMode="actualOnly", reinvestDistributions=False)
    add("actual_qld_only_requested_later", "qld55", ("2022-03-15", LAST_DATE), MONTHLY, dataMode="actualOnly")
    add("actual_two_assets_schd_gldm", "qld40", rule=ANNUAL, dataMode="actualOnly", weights={"SCHD": 60, "GLDM": 40})
    add("actual_window_ends_before_start", "qld40", "dotcom", MONTHLY, dataMode="actualOnly")

    # Calendar and rule edges.
    add("edge_start_on_month_end_monthly", "qld40", ("2015-03-31", "2016-03-31"), MONTHLY)
    add("edge_end_on_year_end_annual", "qld40", ("2015-06-15", "2020-12-31"), ANNUAL)
    add("edge_end_on_month_end_monthly_costs", "qld40", ("2015-06-15", "2016-06-30"), MONTHLY, feeBps=10)
    add("edge_end_day_before_month_end", "qld40", ("2015-06-15", "2016-06-29"), MONTHLY)
    add("edge_interval_starts_at_month_end", "qld40", ("2015-03-31", "2016-03-31"), INTERVAL2)
    # An interval counts from the start month. Every other interval case starts in a January, where counting from the
    # start month and counting from January are the same schedule (mutation M30 in docs/m1-mutation-results.md).
    add("interval2_from_a_april_start", "qqqm50", ("2015-04-01", LAST_DATE), INTERVAL2, feeBps=10, taxRatePct=22)
    add("interval5_from_an_august_start", "qqqm50", ("2016-08-01", LAST_DATE), INTERVAL5, feeBps=10, taxRatePct=22, monthlyContributionUsd=200)
    add("interval3_from_a_november_start", "qld40", ("2018-11-01", "2024-12-31"), {"kind": "interval", "months": 3}, feeBps=5, slippageBps=5)
    add("edge_interval_12", "qld55", "s2008", {"kind": "interval", "months": 12})
    add("edge_interval_1_matches_monthly", "qld55", "s2008", {"kind": "interval", "months": 1})
    add("edge_start_holiday_end_holiday", "qld40", ("2016-07-04", "2017-12-25"), QUARTERLY)
    add("edge_start_before_data", "spy", ("1990-01-01", "2001-01-01"), ANNUAL)
    add("edge_end_after_data_monthly", "qld40", ("2025-01-01", "2035-01-01"), MONTHLY)
    add("edge_band_judged_on_last_session", "qld65", ("2020-02-18", "2020-03-16"), BAND3_FULL)
    add("edge_composite_start_january", "qld55", ("2016-01-04", "2018-07-02"), COMPOSITE_FULL)
    add("edge_composite_ends_on_restore", "qld55", ("2016-03-01", "2018-07-02"), COMPOSITE_PARTIAL)
    add("edge_composite_partial_restore_overlap", "qld65", ("2008-06-02", "2009-07-31"), COMPOSITE3_PARTIAL, feeBps=10)
    add("edge_portfolio_rule_overrides_options", "qld40", "s2015", NONE, portfolioRebalance=QUARTERLY)
    add("edge_zero_weight_asset", "qld40", "s2015", ANNUAL, weights={"QLD": 50, "SCHD": 50, "SGOV": 0})
    add("edge_alt_schd_series", "qld40", "s2008", ANNUAL, weights={"QLD": 40, "SCHD_ALT_DVY": 30, "SGOV": 20, "GLD": 10})
    add("edge_three_sessions", "qqqm50", ("2020-03-16", "2020-03-18"), MONTHLY)
    add("edge_two_sessions", "qqqm50", ("2020-03-16", "2020-03-17"), NONE)
    add("edge_one_session", "spy", ("2020-03-16", "2020-03-16"), NONE)
    add("edge_weekend_only", "spy", ("2020-03-14", "2020-03-15"), NONE)
    add("edge_inverted_window", "spy", ("2021-01-04", "2020-01-02"), NONE)
    add("edge_everything_full_window", "qld55", rule=COMPOSITE_PARTIAL, monthlyContributionUsd=300, feeBps=10, slippageBps=5,
        taxRatePct=22, reinvestDistributions=False, fxMode="fxApplied", real=True)

    # A contribution far larger than the portfolio: its cost is measured on the money it comes out of, flow included.
    # Each of these once drove the index negative or moved TWR with the size of the initial capital.
    long_dca = ("2010-01-04", "2020-12-31")
    add("dca_cost_small_initial", "spy", long_dca, initialUsd=100, monthlyContributionUsd=5000, feeBps=20)
    add("dca_cost_tiny_initial", "spy", long_dca, initialUsd=10, monthlyContributionUsd=5000, feeBps=20)
    add("dca_cost_large_initial", "spy", long_dca, initialUsd=1000000, monthlyContributionUsd=5000, feeBps=20)
    add("dca_cost_one_dollar_initial", "spy", ("2021-01-04", "2023-12-29"), initialUsd=1, monthlyContributionUsd=1000, feeBps=30)
    add("dca_cost_one_cent_initial", "spy", ("2021-01-04", "2023-12-29"), initialUsd=0.01, monthlyContributionUsd=1000, feeBps=30)
    add("dca_cost_same_day_restore_and_tax", "qld55", ("2015-01-02", "2020-12-31"), COMPOSITE3_FULL, initialUsd=50, monthlyContributionUsd=2000, feeBps=25, slippageBps=5, taxRatePct=22)
    add("dca_cost_monthly_band_reinvest_off", "qqqm50", ("2015-01-02", "2020-12-31"), BAND3_PARTIAL, initialUsd=20, monthlyContributionUsd=3000, feeBps=50, taxRatePct=15.4, reinvestDistributions=False)
    add("dca_cost_fx_real", "voo55", ("2015-01-02", "2020-12-31"), QUARTERLY, initialUsd=5, monthlyContributionUsd=1000, feeBps=30, fxMode="fxApplied", real=True)
    add("dca_cost_zero_initial_huge_fee", "qld40", ("2008-01-15", "2010-12-31"), {"kind": "band", "bandPct": 2, "policy": "full"},
        initialUsd=0, monthlyContributionUsd=300, feeBps=9000, weights={"QQQ": 20, "GLD": 20, "SCHD": 20, "SGOV": 20, "QLD": 20})

    # The synthetic SGOV returns exactly rf before it lists, so excess is exactly zero and Sharpe has no meaning.
    # With reinvestment off, FX, or costs the excess is real, and these must stay numbers.
    sgov = {"SGOV": 100}
    add("sgov_synthetic_sharpe_undefined", "qqqm50", ("2000-01-03", "2020-05-29"), weights=sgov)
    add("sgov_synthetic_sharpe_undefined_2010", "qqqm50", ("2010-01-04", "2020-05-29"), weights=sgov)
    add("sgov_synthetic_sharpe_undefined_2018", "qqqm50", ("2018-01-02", "2020-05-29"), weights=sgov)
    add("sgov_synthetic_sharpe_undefined_real", "qqqm50", ("2000-01-03", "2020-05-29"), weights=sgov, real=True)
    add("sgov_synthetic_sharpe_undefined_dca", "qqqm50", ("2010-01-04", "2020-05-29"), weights=sgov, monthlyContributionUsd=100)
    add("sgov_synthetic_sharpe_real_signal_reinvest_off", "qqqm50", ("2000-01-03", "2020-05-29"), weights=sgov, reinvestDistributions=False)
    add("sgov_synthetic_sharpe_real_signal_fx", "qqqm50", ("2000-01-03", "2020-05-29"), weights=sgov, fxMode="fxApplied")
    add("sgov_synthetic_sharpe_real_signal_contribution_cost", "qqqm50", ("2010-01-04", "2020-05-29"), weights=sgov, monthlyContributionUsd=100, feeBps=10)
    add("sgov_band_cash_in_the_denominator", "qqqm50", ("2000-01-03", "2020-05-29"), BAND5_FULL, weights=sgov, reinvestDistributions=False)

    # Zero initial capital: correlation and reliability start with the money, as everything else does.
    two = {"SPY": 50, "GLD": 50}
    add("zero_initial_correlation_unfunded_month", "qqqm50", ("2005-01-03", "2006-12-29"), weights=two, initialUsd=0, monthlyContributionUsd=100)
    add("zero_initial_correlation_equivalent_run", "qqqm50", ("2005-02-01", "2006-12-29"), weights=two, initialUsd=100, monthlyContributionUsd=100)
    add("zero_initial_correlation_short", "qqqm50", ("2004-11-18", "2005-03-31"), weights=two, initialUsd=0, monthlyContributionUsd=100)
    add("zero_initial_reliability_skips_official_index", "qqqm50", ("2004-11-01", "2004-12-31"), weights={"GLD": 100}, initialUsd=0, monthlyContributionUsd=100)
    add("zero_initial_reliability_skips_synthetic", "qqqm50", ("2020-05-15", "2021-05-14"), weights={"QLD": 50, "SGOV": 50}, initialUsd=0, monthlyContributionUsd=100)
    add("zero_initial_three_assets_proxy", "qqqm50", ("2010-08-16", "2010-11-30"), weights={"VOO": 50, "SGOV": 30, "GLDM": 20}, initialUsd=0, monthlyContributionUsd=1000)
    add("zero_initial_starts_on_month_end", "spy", ("2005-01-31", "2005-06-30"), initialUsd=0, monthlyContributionUsd=100)

    # Short losing ranges annualise to rates just above −1, which still have an exact root.
    add("xirr_one_session_qqq", "qqq", ("2000-01-03", "2000-01-04"))
    add("xirr_nine_days_qld", "qqqm50", ("2008-10-01", "2008-10-10"), weights={"QLD": 100})
    add("xirr_two_weeks_qld", "qqqm50", ("2000-03-31", "2000-04-14"), weights={"QLD": 100})
    add("xirr_one_session_spy_crash", "spy", ("2020-03-13", "2020-03-16"))
    add("xirr_one_session_spy_rebound", "spy", ("2020-03-16", "2020-03-17"))
    add("xirr_one_session_with_costs", "qqqm50", ("2008-11-19", "2008-11-20"), feeBps=50)

    # Dates.
    add("options_impossible_dates", "spy", ("2021-02-30", "2021-13-45"))
    add("options_impossible_start", "spy", ("2021-02-30", "2021-12-31"))
    add("options_impossible_end", "spy", ("2021-01-04", "2021-06-31"))
    add("options_leap_day_exists", "spy", ("2020-02-29", "2020-12-31"))
    add("options_leap_day_missing", "spy", ("2021-02-29", "2021-12-31"))
    add("edge_outside_data_both_ends", "spy", ("1990-01-01", "2099-12-31"))

    # A dataset the engine has to refuse. `mutations` edit a copy of the dataset, the same way on both sides.
    def edit(*path: Any, **change: Any) -> list[dict]:
        return [{"path": list(path), **change}]

    add("dataset_cpi_null", "spy", ("2020-01-02", "2025-01-02"), real=True, mutations=edit("cpi", "values", 293, value=None))
    add("dataset_cpi_zero", "spy", ("2020-01-02", "2025-01-02"), real=True, mutations=edit("cpi", "values", 293, value=0))
    add("dataset_cpi_short", "spy", ("2026-01-02", LAST_DATE), real=True, mutations=edit("cpi", "values", 319, delete=True))
    add("dataset_fx_zero", "spy", ("2010-01-04", "2020-12-31"), fxMode="fxApplied", mutations=edit("fx", "usdkrw", 3000, value=0))
    add("dataset_distribution_null", "spy", "s2015", reinvestDistributions=False, mutations=edit("assets", "SPY", "distributions", "y", 50, value=None))
    add("dataset_distribution_index_float_whole", "spy", "s2015", mutations=edit("assets", "SPY", "distributions", "i", 50, value=3133.0))
    add("dataset_distribution_index_float_fraction", "spy", "s2015", mutations=edit("assets", "SPY", "distributions", "i", 50, value=3133.5))
    # A -99% payout on the month-end session turns the VOO half into a large holding against negative cash (about 100 times its
    # value), and the month-end restore at 50% fees costs more than the whole portfolio: a total loss on that day, whether the
    # window ends there or later (the payout row is 98 of VOO; 2024-06-28 is the last session of June).
    huge_payout = edit("assets", "VOO", "distributions", "y", 98, value=-0.99)
    voo_schd = {"VOO": 50, "SCHD": 50}
    add("after_rebalance_nothing_left_ends_on_the_day", "voo55", ("2024-06-03", "2024-06-28"), MONTHLY, weights=voo_schd, reinvestDistributions=False, feeBps=5000, mutations=huge_payout)
    add("after_rebalance_nothing_left_ends_later", "voo55", ("2024-06-03", "2024-07-15"), MONTHLY, weights=voo_schd, reinvestDistributions=False, feeBps=5000, mutations=huge_payout)
    add("dataset_distribution_minus_one", "spy", "s2015", mutations=edit("assets", "SPY", "distributions", "y", 50, value=-1))
    add("dataset_return_below_minus_one", "spy", "s2015", mutations=edit("assets", "SPY", "returns", 3000, value=-1.5))
    add("dataset_unheld_asset_is_still_checked", "spy", "s2015", mutations=edit("assets", "QQQ", "returns", 3000, value=-1.5))
    add("dataset_duplicate_date", "spy", "s2015", mutations=edit("dates", 3000, value="2011-12-02"))
    add("dataset_impossible_date", "spy", "s2015", mutations=edit("dates", 3000, value="2011-02-30"))
    add("dataset_missing_risk_free", "spy", "s2015", mutations=edit("riskFree", delete=True))
    add("dataset_missing_distributions", "spy", "s2015", mutations=edit("assets", "SPY", "distributions", delete=True))
    add("dataset_missing_assets", "spy", "s2015", mutations=edit("assets", delete=True))
    add("dataset_actual_from_missing", "spy", "s2015", dataMode="actualOnly", mutations=edit("assets", "SPY", "actualFrom", delete=True))
    add("dataset_schema_version", "spy", "s2015", mutations=edit("schemaVersion", value=2))
    add("dataset_segment_stops_early", "spy", "s2015", mutations=edit("assets", "SPY", "segments", 0, "end", value="2005-01-03"))
    add("dataset_segment_unknown_level", "spy", "s2015", mutations=edit("assets", "SPY", "segments", 0, "level", value="GUESS"))

    # Display metadata is optional (section 4, "필수 필드"): a dataset without it, or with it mistyped, still runs, and
    # `schemaVersion` is the number 1 however it is written. Both implementations must classify each the same way.
    add("dataset_missing_generated_at", "spy", "s2015", mutations=edit("generatedAt", delete=True))
    add("dataset_missing_source_label", "spy", "s2015",
        mutations=edit("riskFree", "sourceLabel", delete=True) + edit("fx", "sourceLabel", delete=True)
        + edit("cpi", "sourceLabel", delete=True) + edit("assets", "SPY", "segments", 0, "sourceLabel", delete=True))
    add("dataset_missing_source_id", "spy", "s2015",
        mutations=edit("riskFree", "sourceId", delete=True) + edit("assets", "SPY", "segments", 0, "sourceId", delete=True))
    add("dataset_missing_seasonally_adjusted", "spy", "s2015", real=True, mutations=edit("cpi", "seasonallyAdjusted", delete=True))
    add("dataset_missing_all_metadata", "spy", "s2015", real=True,
        mutations=edit("generatedAt", delete=True) + edit("riskFree", "sourceId", delete=True) + edit("riskFree", "sourceLabel", delete=True)
        + edit("fx", "sourceLabel", delete=True) + edit("cpi", "sourceLabel", delete=True) + edit("cpi", "seasonallyAdjusted", delete=True)
        + edit("assets", "SPY", "segments", 0, "sourceId", delete=True) + edit("assets", "SPY", "segments", 0, "sourceLabel", delete=True))
    add("dataset_mistyped_metadata", "spy", "s2015", real=True,
        mutations=edit("generatedAt", value=20231101) + edit("riskFree", "sourceId", value=7) + edit("fx", "sourceLabel", value=["x"])
        + edit("cpi", "sourceLabel", value=False) + edit("cpi", "seasonallyAdjusted", value="yes")
        + edit("assets", "SPY", "segments", 0, "sourceLabel", value={"a": 1}) + edit("assets", "SPY", "segments", 0, "note", value=5)
        + edit("assets", "SPY", "segments", 0, "staleDays", value="many"))
    add("dataset_schema_version_1_0", "spy", "s2015", mutations=edit("schemaVersion", value=1.0))
    add("dataset_schema_version_text", "spy", "s2015", mutations=edit("schemaVersion", value="1"))
    add("dataset_schema_version_true", "spy", "s2015", mutations=edit("schemaVersion", value=True))
    add("dataset_schema_version_missing", "spy", "s2015", mutations=edit("schemaVersion", delete=True))
    add("dataset_segment_missing_level", "spy", "s2015", mutations=edit("assets", "SPY", "segments", 0, "level", delete=True))
    add("dataset_segment_missing_end", "spy", "s2015", mutations=edit("assets", "SPY", "segments", 0, "end", delete=True))

    # The other failure classes, one request per class, and requests with two faults to pin the order the checks run in
    # (dataset, options, weights, rule, window, then the data inside it).
    add("weights_do_not_sum", "spy", weights={"SPY": 90})
    add("weights_negative", "spy", weights={"SPY": 110, "QQQ": -10})
    add("weights_all_zero", "spy", weights={"SPY": 0})
    add("weights_unknown_asset", "spy", weights={"NOPE": 100})
    add("weights_negative_and_unknown_asset", "spy", weights={"NOPE": 110, "SPY": -10})
    add("options_beat_weights", "spy", weights={"SPY": 90}, initialUsd=-1)
    add("options_negative_fee", "spy", feeBps=-50)
    add("options_costs_reach_100_percent", "spy", feeBps=5000, taxRatePct=50)
    add("options_unknown_data_mode", "spy", dataMode="bogus")
    add("options_unknown_fx_mode", "spy", fxMode="bogus")
    add("rule_unknown_period", "spy", rule={"kind": "calendar", "period": "weekly"})
    add("rule_interval_zero", "spy", rule={"kind": "interval", "months": 0})
    add("rule_interval_fractional", "spy", rule={"kind": "interval", "months": 1.5})
    add("rule_interval_at_the_limit", "spy", rule={"kind": "interval", "months": 1000000000})
    add("rule_interval_below_the_limit", "spy", rule={"kind": "interval", "months": 999999999})
    add("rule_band_negative_width", "spy", rule={"kind": "band", "bandPct": -1, "policy": "full"})
    add("rule_band_unknown_policy", "spy", rule={"kind": "composite", "bandPct": 5, "policy": "half"})
    add("rule_unknown_kind", "spy", rule={"kind": "weekly"})
    add("rule_beats_a_null_return", "spy", "s2015", rule={"kind": "interval", "months": 0}, mutations=edit("assets", "SPY", "returns", 5000, value=None))
    add("options_beat_rule_on_an_inverted_window", "spy", ("2021-01-04", "2020-01-02"), rule={"kind": "interval", "months": 0})
    add("null_gap_in_an_asset", "spy", "s2015", mutations=edit("assets", "SPY", "returns", 5000, value=None))
    add("null_gap_in_the_exchange_rate", "spy", "s2015", fxMode="fxApplied", mutations=edit("fx", "usdkrw", 5000, value=None))
    add("cpi_starts_after_the_window", "spy", "full", real=True,
        mutations=edit("cpi", "months", 0, delete=True) * 12 + edit("cpi", "values", 0, delete=True) * 12)

    # A −100% day. One asset of two survives it; a portfolio left with nothing has no later return to report.
    wipe_spy = edit("assets", "SPY", "returns", 5000, value=-1)
    add("wipeout_one_asset_of_two", "spy", "s2008", weights=two, mutations=wipe_spy)
    add("wipeout_one_asset_rebalanced_with_costs", "spy", "s2008", COMPOSITE_PARTIAL, weights=two, monthlyContributionUsd=100, feeBps=10, taxRatePct=22, mutations=wipe_spy)
    add("wipeout_whole_portfolio", "spy", "s2008", mutations=wipe_spy)
    add("wipeout_whole_portfolio_with_contributions", "spy", "s2008", monthlyContributionUsd=100, mutations=wipe_spy)
    add("wipeout_on_the_last_session", "spy", ("2008-01-02", "2019-11-15"), mutations=wipe_spy)
    add("wipeout_before_the_window", "spy", ("2019-12-02", "2020-12-31"), mutations=wipe_spy)
    add("wipeout_zero_initial_before_funding", "spy", ("2019-11-04", "2020-06-30"), initialUsd=0, monthlyContributionUsd=100, mutations=wipe_spy)

    add_m3_cases(add, edit)
    # The one place that names the record a case carries (CONTRACT section 4). Every case carries the full one: there is no
    # per-case classification left for the two sides to drop together. `run_cases` here and the Rust `run_cases` binary read it.
    for case in cases:
        case["record"] = RECORD_EXTENDED
    return cases


def bounds_spec(weights: dict[str, float], kind: str) -> dict[str, dict[str, float]]:
    """Bounds for a preset, in percent. `sym`: every asset within 4 points of its target. `asym`: the largest asset capped 3
    points above target and the smallest floored 3 points below (the other sides fall back to the band). `oneside`: only the
    largest asset's cap, 6 points above target."""
    order = sorted(weights, key=lambda asset: -weights[asset])
    if kind == "sym":
        return {asset: {"minPct": max(0, weights[asset] - 4), "maxPct": min(100, weights[asset] + 4)} for asset in weights}
    if kind == "asym":
        return {order[0]: {"maxPct": min(100, weights[order[0]] + 3)}, order[-1]: {"minPct": max(0, weights[order[-1]] - 3)}}
    if kind == "oneside":
        return {order[0]: {"maxPct": min(100, weights[order[0]] + 6)}}
    raise ValueError(kind)


M3_PRESETS = ("qld40", "qqqm50", "voo55", "qld65")
BAND8_FULL = {"kind": "band", "bandPct": 8, "policy": "full"}
BAND8_PARTIAL = {"kind": "band", "bandPct": 8, "policy": "partial"}
COMPOSITE8_FULL = {"kind": "composite", "bandPct": 8, "policy": "full"}
COMPOSITE8_PARTIAL = {"kind": "composite", "bandPct": 8, "policy": "partial"}


def add_m3_cases(add: Any, edit: Any) -> None:
    """M3 cases on the real dataset (docs/m3/verification-plan.md, 'Python 독립 계산기 변경'). Appended after the older cases,
    which keep their ids and inputs. The Rust engine has no `korea` or `shortfall` yet, so these are compared only once it does."""
    # Per-asset bounds: four portfolios x band/composite x full/partial x three bound shapes, 18 of them, plus two where the
    # rule never judges (bounds_unused) and one where a bound is wider than the band.
    plan = [
        (preset, kind, rule_name, rule, window)
        for preset in M3_PRESETS
        for kind, rule_name, rule, window in (
            ("sym", "band8full", BAND8_FULL, "s2015"),
            ("asym", "composite8partial", COMPOSITE8_PARTIAL, "s2015"),
            ("oneside", "band8partial", BAND8_PARTIAL, "s2008"),
        )
    ] + [
        ("qld40", "sym", "band8partial", BAND8_PARTIAL, "s2015"), ("qld65", "sym", "band8partial", BAND8_PARTIAL, "s2008"),
        ("qqqm50", "asym", "band8full", BAND8_FULL, "s2015"), ("voo55", "asym", "band8full", BAND8_FULL, "s2008"),
        ("qld40", "oneside", "composite8full", COMPOSITE8_FULL, "s2015"), ("voo55", "oneside", "composite8full", COMPOSITE8_FULL, "full"),
    ]
    for index, (preset, kind, rule_name, rule, window) in enumerate(plan):
        extra: dict[str, Any] = {"feeBps": 5, "slippageBps": 5, "taxRatePct": 22} if index % 2 else {}
        add(f"m3_bounds_{preset}_{kind}_{rule_name}", preset, window, rule, bounds=bounds_spec(PRESETS[preset], kind), **extra)
    add("m3_bounds_unused_quarterly", "qqqm50", "s2015", QUARTERLY, bounds=bounds_spec(PRESETS["qqqm50"], "sym"))
    add("m3_bounds_unused_none", "qld40", "s2015", NONE, bounds=bounds_spec(PRESETS["qld40"], "asym"), monthlyContributionUsd=300)
    add("m3_bounds_wider_than_band", "voo55", "s2015", BAND3_FULL, bounds={"VOO": {"maxPct": 70}, "SGOV": {"minPct": 0}})

    # Shortfall contributions: three amounts x none/quarterly/band/composite x payout on/off, 16 of the 24.
    contributions = (200, 1500, 25000)
    rules = (("none", NONE), ("quarterly", QUARTERLY), ("band5full", BAND5_FULL), ("compositepartial", COMPOSITE_PARTIAL))
    combos = [(amount, rule, reinvest) for amount in contributions for rule in rules for reinvest in (True, False)]
    position = 0
    for index, (amount, (rule_name, rule), reinvest) in enumerate(combos):
        if index % 3 == 2:
            continue
        preset = M3_PRESETS[position % 4]
        extra = {"feeBps": 10, "slippageBps": 5} if position % 2 else {}
        add(f"m3_shortfall_{preset}_{amount}_{rule_name}_{'drip' if reinvest else 'cash'}", preset, "s2015", rule,
            contributionPolicy="shortfall", monthlyContributionUsd=amount, reinvestDistributions=reinvest, **extra)
        position += 1

    # Korean tax: four rules x fx mode x deduction (0, 2.5 million, very large), 20 of the 24, with payout, real and policy varied.
    korea_rules = (("annual", ANNUAL), ("band5full", BAND5_FULL), ("band5partial", BAND5_PARTIAL), ("composite5full", COMPOSITE_FULL))
    korea_combos = [(rule, fx_mode, deduction) for rule in korea_rules for fx_mode in ("none", "fxApplied") for deduction in (0, 2_500_000, 1e12)]
    position = 0
    for index, ((rule_name, rule), fx_mode, deduction) in enumerate(korea_combos):
        if index % 6 == 5:
            continue
        preset = M3_PRESETS[position % 4]
        extra = {}
        if position % 2:
            extra.update(feeBps=5, slippageBps=5)
        if position % 3 == 0:
            extra.update(monthlyContributionUsd=300)
        if position % 4 == 1:
            extra.update(contributionPolicy="shortfall")
        if position % 7 == 0:
            extra.update(dividendWithholdingPct=20)
        add(f"m3_korea_{preset}_{rule_name}_{fx_mode}_{'d1e12' if deduction > 1e9 else 'd' + str(int(deduction))}", preset,
            "s2008" if position % 5 == 0 else "s2015", rule, taxMode="korea", taxRatePct=22, taxDeductionKrw=deduction, fxMode=fx_mode,
            reinvestDistributions=position % 2 == 0, real=position % 5 == 0, **extra)
        position += 1
    add("m3_korea_default_deduction_and_withholding", "qld40", "s2015", BAND5_FULL, taxMode="korea", taxRatePct=22)

    # Everything at once, and the failures. A request with two faults reports the first in the contract's order.
    add("m3_combo_qld40_band_bounds_shortfall_korea_real", "qld40", "s2015", BAND8_FULL, bounds=bounds_spec(PRESETS["qld40"], "sym"),
        contributionPolicy="shortfall", monthlyContributionUsd=500, taxMode="korea", taxRatePct=22, fxMode="fxApplied", real=True, feeBps=5, slippageBps=5)
    add("m3_combo_qqqm50_composite_bounds_cash_korea", "qqqm50", "s2008", COMPOSITE8_PARTIAL, bounds=bounds_spec(PRESETS["qqqm50"], "asym"),
        contributionPolicy="shortfall", monthlyContributionUsd=250, taxMode="korea", taxRatePct=22, taxDeductionKrw=0, reinvestDistributions=False)
    add("m3_combo_voo55_partial_sym_korea_real_fx_none", "voo55", "s2008", BAND8_PARTIAL, bounds=bounds_spec(PRESETS["voo55"], "sym"),
        contributionPolicy="shortfall", monthlyContributionUsd=400, taxMode="korea", taxRatePct=22, real=True, feeBps=10)
    add("m3_combo_qld65_zero_initial_composite_shortfall_korea", "qld65", "s2015", COMPOSITE8_FULL, bounds=bounds_spec(PRESETS["qld65"], "sym"),
        initialUsd=0, monthlyContributionUsd=800, contributionPolicy="shortfall", taxMode="korea", taxRatePct=22, taxDeductionKrw=2_500_000)

    add("m3_fail_invalid_bounds_target_outside", "qld40", "s2015", BAND8_FULL, bounds={"QLD": {"maxPct": 30}})
    add("m3_fail_invalid_bounds_zero_weight_key", "qld40", "s2015", BAND8_FULL, weights={"QLD": 50, "SCHD": 50, "SGOV": 0}, bounds={"SGOV": {"minPct": 0}})
    add("m3_fail_invalid_bounds_unknown_key_on_calendar", "qld40", "s2015", QUARTERLY, bounds={"NOPE": {"maxPct": 50}})
    add("m3_fail_invalid_bounds_null_min", "qld40", "s2015", BAND8_FULL, bounds={"QLD": {"minPct": None}})
    add("m3_fail_invalid_bounds_string_min", "qld40", "s2015", BAND8_FULL, bounds={"QLD": {"minPct": "30"}})
    add("m3_fail_invalid_bounds_not_an_object", "qld40", "s2015", BAND8_FULL, bounds=[30, 50])
    add("m3_fail_invalid_bounds_beats_empty_window", "qld40", ("2020-03-14", "2020-03-15"), BAND8_FULL, bounds={"QLD": {"minPct": 50}})
    add("m3_fail_invalid_rule_beats_invalid_bounds", "qld40", "s2015", {"kind": "weekly"}, bounds={"QLD": {"minPct": 50}})
    add("m3_fail_invalid_options_beats_invalid_bounds", "qld40", "s2015", BAND8_FULL, bounds={"QLD": {"minPct": 50}}, taxMode="bogus")
    add("m3_fail_korea_fx_null_with_fx_none", "qld40", "s2015", BAND5_FULL, taxMode="korea", taxRatePct=22, mutations=edit("fx", "usdkrw", 5000, value=None))
    add("m3_fail_fx_null_ignored_by_simple", "qld40", "s2015", BAND5_FULL, taxRatePct=22, contributionPolicy="shortfall", mutations=edit("fx", "usdkrw", 5000, value=None))
    add("m3_fail_invalid_options_null_deduction", "qld40", "s2015", BAND5_FULL, taxMode="korea", taxDeductionKrw=None)
    add("m3_fail_invalid_options_negative_deduction", "qld40", "s2015", BAND5_FULL, taxDeductionKrw=-1)
    add("m3_fail_invalid_options_unknown_policy", "qld40", "s2015", BAND5_FULL, contributionPolicy="bogus")
    add("m3_fail_invalid_options_withholding_100", "qld40", "s2015", BAND5_FULL, dividendWithholdingPct=100)


# ---------------------------------------------------------------- files


def write_json_atomic(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=path.name, suffix=".tmp")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            # allow_nan=False: a NaN must never reach the comparison as a bare token.
            json.dump(payload, stream, ensure_ascii=False, allow_nan=False, indent=1)
            stream.write("\n")
        os.chmod(temporary, 0o644)  # mkstemp creates 0600; these are ordinary tracked project files
        os.replace(temporary, path)
    except BaseException:
        if os.path.exists(temporary):
            os.unlink(temporary)
        raise


def sanitize(value: Any) -> Any:
    """Undefined metrics are null. Python floats print the shortest exact form, so no precision is lost."""
    if isinstance(value, dict):
        return {key: sanitize(item) for key, item in value.items()}
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def with_mutations(dataset: dict, mutations: list[dict]) -> dict:
    """A deep copy with each `{path, value}` set, or each `{path, delete: true}` removed."""
    copied = copy.deepcopy(dataset)
    for mutation in mutations:
        node: Any = copied
        for key in mutation["path"][:-1]:
            node = node[key]
        last = mutation["path"][-1]
        if mutation.get("delete"):
            del node[last]
        else:
            node[last] = mutation["value"]
    return copied


def run_cases(dataset: dict, cases: list[dict]) -> dict[str, Any]:
    valid = dataset_error(dataset) is None
    results: dict[str, Any] = {}
    for case in cases:
        case_id = case["id"]
        if case_id in results:
            raise ValueError(f"duplicate case id: {case_id}")
        try:
            if case.get("mutations"):
                result = run_backtest(with_mutations(dataset, case["mutations"]), case["portfolio"], case["options"])
            else:
                result = run_backtest(dataset, case["portfolio"], case["options"], validated=valid)
        except LedgerMismatch as error:
            result = {"status": "ledger_mismatch", "reason": str(error)}
        kind = case.get("record")
        if kind not in RECORD_KINDS:
            raise ValueError(f"case {case_id}: `record` must be one of {RECORD_KINDS}, got {kind!r} (regenerate the matrix with --write-cases)")
        if result.get("status") == "ok":
            result["record"] = kind
        results[case_id] = sanitize(result)
    return results


# ---------------------------------------------------------------- comparison


def values_match(left: float, right: float) -> bool:
    return abs(left - right) <= max(RELATIVE_TOLERANCE * max(abs(left), abs(right)), ABSOLUTE_FLOOR)


def compare_value(case_id: str, field: str, ts_value: Any, py_value: Any, engine_label: str = "ts", reference_label: str = "py") -> list[str]:
    if ts_value is None or py_value is None:
        if ts_value is None and py_value is None:
            return []
    elif _is_number(ts_value) and _is_number(py_value) and values_match(float(ts_value), float(py_value)):
        return []
    return [f"{case_id}.{field}: {engine_label}={ts_value!r} {reference_label}={py_value!r}"]


ESTIMATE_VALUE_FIELDS = ("ratePct", "deductionKrw", "withholdingPct")
YEAR_VALUE_FIELDS = ("realizedGainKrw", "taxableKrw", "taxKrw", "dividendKrw", "withholdingKrw")
YEAR_FIFO_FIELDS = ("fifoRealizedGainKrw", "fifoTaxKrw")


def shape_differences(case_id: str, record: dict, label: str, exempt: frozenset[str], korea: bool | None = None) -> list[str]:
    """Strict shape of one side's `ok` record against FIELD_CATALOG: a required field that is missing (`exempt` excuses the
    fields of a named legacy record), a field outside the catalog, and the nested shapes of `periodPartial`, `rolling`, the
    rebalance events and the tax estimate. `korea` (whether the case sets `taxMode` to `korea`; None when the matrix is not
    at hand) decides whether the events' `realizedGainKrw` / `taxKrw` and the `taxEstimate` must be numbers or null."""
    differences: list[str] = []
    kind = record.get("record")
    if ("record" in record and kind not in RECORD_KINDS) or ("record" not in record and "record" not in exempt):
        differences.append(f"{case_id}.record: {label}={kind!r}, expected one of {RECORD_KINDS}")
    for field in FIELD_CATALOG:
        if field not in record and field not in exempt:
            differences.append(f"{case_id}.{field}: required field missing from {label} output")
    for field in sorted(record):
        if field not in FIELD_CATALOG:
            differences.append(f"{case_id}.{field}: field outside the catalog in {label} output")
    # The recovery days exist exactly when the recovery date does; both sides dropping the days together is not "equal".
    if "mddRecoveryDate" in record and "mddRecoveryDays" in record and (record["mddRecoveryDate"] is None) != (record["mddRecoveryDays"] is None):
        differences.append(f"{case_id}.mddRecoveryDays: {record['mddRecoveryDays']!r} with mddRecoveryDate {record['mddRecoveryDate']!r} in {label} output")
    for field, types in FIELD_TYPES.items():
        if field in record and not isinstance(record[field], types):
            differences.append(f"{case_id}.{field}: {label} output has {type(record[field]).__name__}, expected {' or '.join(t.__name__ for t in types)}")
    flags = record.get("periodPartial")
    if isinstance(flags, dict):
        differences += _keys_differences(f"{case_id}.periodPartial", flags, PERIOD_GROUPS, label)
        differences += [f"{case_id}.periodPartial.{group}: {label} output has {type(flags[group]).__name__}, expected dict" for group in PERIOD_GROUPS if group in flags and not isinstance(flags[group], dict)]
    rolling = record.get("rolling")
    if isinstance(rolling, dict):
        differences += _keys_differences(f"{case_id}.rolling", rolling, ROLLING_WINDOWS, label)
        for window in ROLLING_WINDOWS:
            series = rolling.get(window)
            if window in rolling and not isinstance(series, dict):
                differences.append(f"{case_id}.rolling.{window}: {label} output has {type(series).__name__}, expected dict")
            elif isinstance(series, dict):
                differences += _keys_differences(f"{case_id}.rolling.{window}", series, ROLLING_REQUIRED, label)
                if "window" in series and (not isinstance(series["window"], int) or isinstance(series["window"], bool)):
                    differences.append(f"{case_id}.rolling.{window}.window: {label} output has {type(series['window']).__name__}, expected int")
                differences += [f"{case_id}.rolling.{window}.{field}: {label} output has {type(series[field]).__name__}, expected list" for field in ROLLING_FIELDS if field in series and not isinstance(series[field], list)]
                lengths = {field: len(series[field]) if isinstance(series.get(field), list) else -1 for field in ROLLING_FIELDS}
                if len(set(lengths.values())) > 1:
                    differences.append(f"{case_id}.rolling.{window}: {label} output has unequal sample counts {lengths}")
    events = record.get("rebalances")
    if isinstance(events, list):
        for position, event in enumerate(events):
            if isinstance(event, dict):
                where = f"{case_id}.rebalances[{position}]"
                differences += _keys_differences(where, event, tuple(EVENT_FIELDS), label)
                for field in ("trades", "preWeights", "postWeights"):
                    if field in event and not isinstance(event[field], list):
                        differences.append(f"{where}.{field}: {label} output has {type(event[field]).__name__}, expected list")
                for field in EVENT_KOREA_ONLY:
                    if korea is True and field in event and not _is_number(event[field]):
                        differences.append(f"{where}.{field}: {event[field]!r} in a korea case, expected a number in {label} output")
                    elif korea is False and event.get(field) is not None:
                        differences.append(f"{where}.{field}: a number in a case that is not korea in {label} output, expected null")
            else:
                differences.append(f"{case_id}.rebalances[{position}]: {label} output has a {type(event).__name__}, expected dict")
    estimate = record.get("taxEstimate")
    if "taxEstimate" in record:
        if korea is True and estimate is None:
            differences.append(f"{case_id}.taxEstimate: null in a korea case in {label} output, expected an estimate")
        elif korea is False and estimate is not None:
            differences.append(f"{case_id}.taxEstimate: present in a case that is not korea in {label} output, expected null")
    if isinstance(estimate, dict):
        where = f"{case_id}.taxEstimate"
        differences += _keys_differences(where, estimate, ESTIMATE_FIELDS, label)
        for field, keys in (("total", ESTIMATE_TOTAL_FIELDS), ("unrealizedGainKrw", ESTIMATE_UNREALIZED_FIELDS)):
            if isinstance(estimate.get(field), dict):
                differences += _keys_differences(f"{where}.{field}", estimate[field], keys, label)
            elif field in estimate:
                differences.append(f"{where}.{field}: {label} output has {type(estimate[field]).__name__}, expected dict")
        rows = estimate.get("byYear")
        if isinstance(rows, list):
            seen_years: set[Any] = set()
            for row in rows:
                if isinstance(row, dict):
                    year = row.get("year")
                    if year in seen_years:
                        differences.append(f"{where}.byYear.{year}: duplicate year in {label} output")
                    else:
                        seen_years.add(year)
                    differences += _keys_differences(f"{where}.byYear.{year}", row, ESTIMATE_YEAR_FIELDS, label)
                else:
                    differences.append(f"{where}.byYear: {label} output has a {type(row).__name__} row, expected dict")
        elif "byYear" in estimate:
            differences.append(f"{where}.byYear: {label} output has {type(rows).__name__}, expected list")
    return differences


def _keys_differences(where: str, node: dict, required: tuple[str, ...], label: str) -> list[str]:
    differences = [f"{where}.{key}: required field missing from {label} output" for key in required if key not in node]
    differences += [f"{where}.{key}: field outside the catalog in {label} output" for key in sorted(node) if key not in required]
    return differences


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _dict(value: Any) -> dict:
    return value if isinstance(value, dict) else {}


def compare_extended(case_id: str, engine_case: dict, reference_case: dict, engine_label: str, reference_label: str) -> list[str]:
    """Rebalance events, the tax estimate and the warning codes of a case.

    A field missing from a side is `shape_differences`' to report; a field both sides have is compared here. Warning codes are
    compared as sets, never by text or order. `trades`, `preWeights` and `postWeights` are lists aligned with the portfolio's held
    assets in weight order. A null and a number are different values (`compare_value`), so a gain or a tax that one side dropped is
    a difference. The first-in-first-out columns are compared like the rest.
    """
    differences: list[str] = []
    # A mistyped container is `shape_differences`' to report; it is not compared here.
    both = lambda key, kind: isinstance(engine_case.get(key), kind) and isinstance(reference_case.get(key), kind)  # noqa: E731
    if both("warningCodes", list):
        left, right = sorted(set(engine_case["warningCodes"])), sorted(set(reference_case["warningCodes"]))
        if left != right:
            differences.append(f"{case_id}.warningCodes: {engine_label}={left!r} {reference_label}={right!r}")
    if both("rebalances", list):
        left, right = engine_case["rebalances"], reference_case["rebalances"]
        if len(left) != len(right):
            differences.append(f"{case_id}.rebalances: {engine_label} has {len(left)} events, {reference_label} has {len(right)}")
        for position, (event, expected) in enumerate(zip(left, right)):
            if not isinstance(event, dict) or not isinstance(expected, dict):
                continue
            where = f"{case_id}.rebalances[{position}]"
            for field, kind in EVENT_FIELDS.items():
                if field not in event or field not in expected:
                    continue  # a missing field is `shape_differences`' to report
                if kind == "exact":
                    if event[field] != expected[field]:
                        differences.append(f"{where}.{field}: {engine_label}={event[field]!r} {reference_label}={expected[field]!r}")
                elif kind == "value":
                    differences += compare_value(where, field, event[field], expected[field], engine_label, reference_label)
                else:
                    amounts, expected_amounts = event[field], expected[field]
                    if isinstance(amounts, list) and isinstance(expected_amounts, list) and len(amounts) == len(expected_amounts):
                        for index, (amount, expected_amount) in enumerate(zip(amounts, expected_amounts)):
                            differences += compare_value(where, f"{field}[{index}]", amount, expected_amount, engine_label, reference_label)
                    elif isinstance(amounts, list) and isinstance(expected_amounts, list):
                        differences.append(f"{where}.{field}: {engine_label} has {len(amounts)} values, {reference_label} has {len(expected_amounts)}")
                    else:
                        differences.append(f"{where}.{field}: {engine_label}={amounts!r} {reference_label}={expected_amounts!r}")
    if "taxEstimate" in engine_case and "taxEstimate" in reference_case and both("taxEstimate", (dict, type(None))):
        left, right = engine_case["taxEstimate"], reference_case["taxEstimate"]
        if left is None or right is None:
            if left is not right:
                differences.append(f"{case_id}.taxEstimate: {engine_label}={'null' if left is None else 'present'} {reference_label}={'null' if right is None else 'present'}")
        else:
            where = f"{case_id}.taxEstimate"
            for field in ("estimate", "basisClipped"):
                if left.get(field) != right.get(field):
                    differences.append(f"{where}.{field}: {engine_label}={left.get(field)!r} {reference_label}={right.get(field)!r}")
            for field in ESTIMATE_VALUE_FIELDS:
                differences += compare_value(where, field, left.get(field), right.get(field), engine_label, reference_label)
            left_rows = {row.get("year"): row for row in (left.get("byYear") if isinstance(left.get("byYear"), list) else []) if isinstance(row, dict)}
            right_rows = {row.get("year"): row for row in (right.get("byYear") if isinstance(right.get("byYear"), list) else []) if isinstance(row, dict)}
            for year in sorted(set(left_rows) | set(right_rows), key=str):
                if year not in left_rows or year not in right_rows:
                    differences.append(f"{where}.byYear.{year}: missing from {engine_label if year not in left_rows else reference_label}")
                    continue
                for field in YEAR_VALUE_FIELDS + YEAR_FIFO_FIELDS:
                    differences += compare_value(where, f"byYear.{year}.{field}", left_rows[year].get(field), right_rows[year].get(field), engine_label, reference_label)
            total_fields = ("taxKrw", "withholdingKrw", "fifoTaxKrw")
            for field in total_fields:
                differences += compare_value(where, f"total.{field}", _dict(left.get("total")).get(field), _dict(right.get("total")).get(field), engine_label, reference_label)
            for field in ("movingAverage", "fifo"):
                differences += compare_value(where, f"unrealizedGainKrw.{field}", _dict(left.get("unrealizedGainKrw")).get(field), _dict(right.get("unrealizedGainKrw")).get(field), engine_label, reference_label)
    return differences


def compare_periods_and_rolling(case_id: str, engine_case: dict, reference_case: dict, engine_label: str, reference_label: str) -> list[str]:
    """`periodPartial` (flags, exact) and `rolling` (window and sample dates exact, CAGR and volatility within the tolerance).

    Called after `shape_differences`, which reports a missing or mistyped container; only a container both sides carry is compared here. Both sides' sample dates must be equal, so the sample counts are too.
    """
    differences: list[str] = []
    if "periodPartial" in engine_case and "periodPartial" in reference_case:
        left_flags, right_flags = engine_case["periodPartial"] or {}, reference_case["periodPartial"] or {}
        for group in sorted(set(left_flags) | set(right_flags)):
            left, right = left_flags.get(group) or {}, right_flags.get(group) or {}
            for period in sorted(set(left) | set(right)):
                if (period in left) != (period in right) or left.get(period) != right.get(period):
                    differences.append(f"{case_id}.periodPartial.{group}.{period}: {engine_label}={left.get(period)!r} {reference_label}={right.get(period)!r}")
    if "rolling" in engine_case and "rolling" in reference_case:
        left_rolling, right_rolling = engine_case["rolling"] or {}, reference_case["rolling"] or {}
        for window in sorted(set(left_rolling) | set(right_rolling)):
            left, right = left_rolling.get(window) or {}, right_rolling.get(window) or {}
            if "window" in left and "window" in right and left["window"] != right["window"]:
                differences.append(f"{case_id}.rolling.{window}.window: {engine_label}={left['window']!r} {reference_label}={right['window']!r}")
            if (left.get("dates") or []) != (right.get("dates") or []):
                differences.append(f"{case_id}.rolling.{window}.dates: {engine_label} has {len(left.get('dates') or [])} samples, {reference_label} has {len(right.get('dates') or [])}")
                continue
            for field in ("cagr", "volatility"):
                left_values, right_values = left.get(field) or [], right.get(field) or []
                if len(left_values) != len(right_values):
                    differences.append(f"{case_id}.rolling.{window}.{field}: {engine_label} has {len(left_values)} values, {reference_label} has {len(right_values)}")
                    continue
                for position, (a, b) in enumerate(zip(left_values, right_values)):
                    differences += compare_value(case_id, f"rolling.{window}.{field}[{position}]", a, b, engine_label, reference_label)
    return differences


def _legacy_exempt(name: str | None) -> frozenset[str]:
    if name is None:
        return frozenset()
    if name not in LEGACY_RECORDS:
        raise ValueError(f"unknown legacy record {name!r}; the named ones are {sorted(LEGACY_RECORDS)}")
    return LEGACY_RECORDS[name]


def compare_results(ts_results: dict, py_results: dict, engine_label: str = "ts", reference_label: str = "py", reference_is_engine: bool = False, engine_legacy: str | None = None, reference_legacy: str | None = None, records: dict[str, str] | None = None, korea_cases: set[str] | frozenset[str] | None = None) -> list[str]:
    """Differences between an engine's output and the reference output, strict by FIELD_CATALOG. The labels only name the two sides in the messages.

    A failure carries its class in `code` in the reference calculator's output and in `reason` in an engine's output.
    `reference_is_engine` says the second file is an engine's output too (Rust against TypeScript), so its class is `reason`.
    `records` (case id -> `record` of the case matrix), when given, is the authority each output's own `record` must equal: a builder
    error cannot be repeated on both sides unnoticed. `korea_cases` (the ids of the cases whose `taxMode` is `korea`), when given, makes
    the korea fields strict: in those cases the events' gain and tax and the tax estimate must be present (a number, an estimate) in both outputs
    even if both dropped them together, and in every other case they must be null. `engine_legacy` / `reference_legacy` name a side as a legacy record (LEGACY_RECORDS): it alone may lack the fields that name exempts.
    """
    differences: list[str] = []
    engine_exempt, reference_exempt = _legacy_exempt(engine_legacy), _legacy_exempt(reference_legacy)
    if records is not None:
        differences += [f"{case_id}: in the case matrix, missing from both outputs" for case_id in sorted(set(records) - set(ts_results) - set(py_results))]
    for case_id in sorted(set(ts_results) | set(py_results)):
        if case_id not in ts_results:
            differences.append(f"{case_id}: missing from {engine_label} output")
            continue
        if case_id not in py_results:
            differences.append(f"{case_id}: missing from {reference_label} output")
            continue
        ts_case, py_case = ts_results[case_id], py_results[case_id]
        if ts_case.get("status") != py_case.get("status"):
            differences.append(f"{case_id}.status: {engine_label}={ts_case.get('status')!r} {reference_label}={py_case.get('status')!r} ({reference_label} reason: {py_case.get('reason')!r})")
            continue
        if records is not None and case_id not in records:
            differences.append(f"{case_id}: not in the case matrix")
        if py_case.get("status") == "failure":
            engine_class = ts_case.get("reason")
            reference_class = py_case.get("reason") if reference_is_engine else py_case.get("code")
            if engine_class != reference_class:
                differences.append(f"{case_id}.reason: {engine_label}={engine_class!r} {reference_label}={reference_class!r} ({py_case.get('reason')})")
            continue
        korea = None if korea_cases is None else case_id in korea_cases
        differences += shape_differences(case_id, ts_case, engine_label, engine_exempt, korea)
        differences += shape_differences(case_id, py_case, reference_label, reference_exempt, korea)
        if records is not None and case_id in records:
            for label, side in ((engine_label, ts_case), (reference_label, py_case)):
                if "record" in side and side["record"] != records.get(case_id):
                    differences.append(f"{case_id}.record: {label}={side['record']!r}, the case matrix says {records.get(case_id)!r}")
        # `record` is compared only when both sides carry it; a side that lacks it is named legacy or already reported above.
        for field in ("record",) + EXACT_FIELDS:
            if field in ts_case and field in py_case and ts_case[field] != py_case[field]:
                differences.append(f"{case_id}.{field}: {engine_label}={ts_case.get(field)!r} {reference_label}={py_case.get(field)!r}")
        for field in VALUE_FIELDS:
            if field in ts_case and field in py_case:
                differences += compare_value(case_id, field, ts_case[field], py_case[field], engine_label, reference_label)
        for field in MAP_FIELDS:
            if field not in ts_case or field not in py_case:
                continue
            ts_map = ts_case[field] or {}
            py_map = py_case[field] or {}
            for key in sorted(set(ts_map) | set(py_map)):
                if key not in ts_map:
                    differences.append(f"{case_id}.{field}.{key}: missing from {engine_label}, {reference_label}={py_map[key]!r}")
                elif key not in py_map:
                    differences.append(f"{case_id}.{field}.{key}: missing from {reference_label}, {engine_label}={ts_map[key]!r}")
                else:
                    differences += compare_value(case_id, f"{field}.{key}", ts_map[key], py_map[key], engine_label, reference_label)
        differences += compare_periods_and_rolling(case_id, ts_case, py_case, engine_label, reference_label)
        differences += compare_extended(case_id, ts_case, py_case, engine_label, reference_label)
    return differences


def compare_files(ts_path: Path, py_path: Path, engine_label: str = "ts", reference_label: str = "py", reference_is_engine: bool = False, engine_legacy: str | None = None, reference_legacy: str | None = None, cases_path: Path | None = None) -> int:
    for path in (ts_path, py_path):
        if not path.exists():
            print(f"missing {path}")
            return 1
    ts_results = json.loads(ts_path.read_text(encoding="utf-8"))["results"]
    py_results = json.loads(py_path.read_text(encoding="utf-8"))["results"]
    records = korea_cases = None
    if cases_path is not None:
        if not cases_path.exists():
            print(f"missing {cases_path}")
            return 1
        cases = json.loads(cases_path.read_text(encoding="utf-8"))["cases"]
        records = {}
        for case in cases:
            if case["id"] in records:
                print(f"duplicate case id in {cases_path}: {case['id']}")
                return 1
            records[case["id"]] = case.get("record")
        korea_cases = frozenset(case["id"] for case in cases if case.get("options", {}).get("taxMode") == "korea")
    differences = compare_results(ts_results, py_results, engine_label, reference_label, reference_is_engine, engine_legacy, reference_legacy, records, korea_cases)
    for line in differences:
        print(line)
    cases_with_differences = {line.split(":")[0].split(".")[0] for line in differences}
    print(f"cases {len(set(ts_results) | set(py_results))}, cases with differences {len(cases_with_differences)}, field differences {len(differences)}")
    return 1 if differences else 0


# ---------------------------------------------------------------- command line


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--compare", action="store_true", help="diff the Rust engine output against the Python output")
    parser.add_argument("--write-cases", action="store_true", help="regenerate the case matrix")
    parser.add_argument("--dataset", type=Path, default=DATASET_PATH)
    parser.add_argument("--cases", type=Path, default=CASES_PATH)
    parser.add_argument("--output", type=Path, default=OUTPUT_PY_PATH)
    parser.add_argument("--ts-output", "--engine-output", dest="ts_output", type=Path, default=OUTPUT_RUST_PATH, help="the engine output to compare (default: the Rust engine's)")
    parser.add_argument("--engine-label", default="rust", help="name of the --engine-output side in the messages, e.g. rust")
    parser.add_argument("--reference-label", default="py", help="name of the --output side in the messages")
    parser.add_argument("--reference-engine", action="store_true", help="the --output file is an engine's output (failure class in `reason`), not the calculator's")
    parser.add_argument("--engine-legacy", choices=sorted(LEGACY_RECORDS), help="the --engine-output file is this named legacy record: it alone may lack the fields the name exempts")
    parser.add_argument("--reference-legacy", choices=sorted(LEGACY_RECORDS), help="the --output file is this named legacy record")
    args = parser.parse_args(argv)

    if args.compare:
        return compare_files(args.ts_output, args.output, args.engine_label, args.reference_label, args.reference_engine, args.engine_legacy, args.reference_legacy, args.cases)
    if args.write_cases:
        cases = build_cases()
        write_json_atomic(args.cases, {"cases": cases})
        print(f"wrote {len(cases)} cases to {args.cases}")
        return 0

    dataset = json.loads(args.dataset.read_text(encoding="utf-8"))
    cases = json.loads(args.cases.read_text(encoding="utf-8"))["cases"]
    results = run_cases(dataset, cases)
    write_json_atomic(args.output, {"results": results})
    refused = [case_id for case_id, result in results.items() if result["status"] == "failure"]
    broken = [case_id for case_id, result in results.items() if result["status"] not in ("ok", "failure")]
    print(f"wrote {len(results)} results to {args.output}; failures: {refused}")
    if broken:
        # The calculator disagrees with its own books. Say so apart from the expected refusals and stop the gate here.
        print(f"LEDGER MISMATCH in {len(broken)} case(s): {broken}")
        for case_id in broken:
            print(f"  {case_id}: {results[case_id]['reason']}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
