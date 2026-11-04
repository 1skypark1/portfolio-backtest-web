#!/usr/bin/env python3
"""Independent reference calculator for docs/CONTRACT.md section 4.

Written from the contract text, not from src/engine, so that a disagreement with the TypeScript engine points
at an ambiguity or a bug. Each settled disagreement is recorded in the contract ("해석 확정", §4) and both sides follow
that text. It deliberately imports nothing from `pipeline`.

    python scripts/verify_engine.py                 run the case matrix, write engine_output_py.json
    python scripts/verify_engine.py --write-cases   regenerate engine_cases.json from build_cases()
    python scripts/verify_engine.py --compare       diff engine_output_ts.json against engine_output_py.json; exit 1 on any difference

Readings of the contract where the text leaves a choice are marked "READING:" below.
"""
from __future__ import annotations

import argparse
import bisect
import datetime as dt
import json
import math
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
DATASET_PATH = ROOT / "public" / "data" / "dataset.json"
CASES_PATH = ROOT / "data" / "verification" / "engine_cases.json"
OUTPUT_PY_PATH = ROOT / "data" / "verification" / "engine_output_py.json"
OUTPUT_TS_PATH = ROOT / "data" / "verification" / "engine_output_ts.json"

# A rebalance whose total traded notional is at or below this share of the portfolio moved nothing and is not a trade.
NOTIONAL_EPSILON = 1e-10

RELATIVE_TOLERANCE = 1e-9
# Keeps a true zero and floating-point noise such as 1e-17 from failing a purely relative test.
ABSOLUTE_FLOOR = 1e-12

EXACT_FIELDS = ("status", "start", "end", "mddTroughDate", "mddPeakDate", "mddRecoveryDate", "tradeCount", "longestLosingMonths")
VALUE_FIELDS = ("finalValue", "twrEnd", "cagr", "volatility", "mdd", "sharpe", "sortino", "calmar", "totalCost", "totalTax", "mwr", "invested", "contributionCash")
MAP_FIELDS = ("annualReturns", "monthlyReturns", "contributionUsd")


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


def breached_assets(weights: list[float], holdings: list[float], cash: float, band_pct: float) -> list[int]:
    # READING: the denominator of w includes distribution cash, because cash is part of the total.
    total = sum(holdings) + cash
    return [i for i in range(len(weights)) if abs(holdings[i] / total - weights[i]) > band_pct / 100]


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
    """Excel convention: years are days/365. Bisection on ln(1+rate), where the root is unique for these flows."""
    first_date = flows[0][0]
    points = [(days_between(first_date, date) / 365.0, amount) for date, amount in flows]
    if not any(amount > 0 for _, amount in points) or not any(amount < 0 for _, amount in points):
        return None

    def npv(x: float) -> float:
        return sum(amount * math.exp(-x * years) for years, amount in points)

    try:
        low, high = -1.0, 1.0
        while npv(low) <= 0 and low > -1e4:
            low *= 2
        while npv(high) >= 0 and high < 1e4:
            high *= 2
        if npv(low) < 0 or npv(high) > 0:
            return None
        for _ in range(300):
            middle = (low + high) / 2
            if middle in (low, high):
                break
            if npv(middle) > 0:
                low = middle
            else:
                high = middle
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
    }


def failure(reason: str) -> dict[str, Any]:
    return {"status": "failure", "reason": reason}


# ---------------------------------------------------------------- backtest


def run_backtest(dataset: dict, portfolio: dict, options: dict) -> dict[str, Any]:
    dates: list[str] = dataset["dates"]
    weight_map = {asset: float(weight) for asset, weight in portfolio["weights"].items() if float(weight) != 0}
    if not weight_map:
        return failure("empty portfolio")
    unknown = [asset for asset in weight_map if asset not in dataset["assets"]]
    if unknown:
        return failure(f"unknown assets {unknown}")
    if any(weight < 0 for weight in weight_map.values()):
        return failure("negative weight")
    if abs(sum(weight_map.values()) - 100) > 1e-9:
        return failure("weights do not sum to 100")
    assets = list(weight_map)
    weights = [weight_map[asset] / 100 for asset in assets]

    if options["initialUsd"] < 0 or options["monthlyContributionUsd"] < 0:
        return failure("negative amount")
    if options["initialUsd"] == 0 and options["monthlyContributionUsd"] == 0:
        return failure("nothing invested")

    window = resolve_window(dataset, assets, options)
    if window is None:
        return failure("window holds no sessions")
    first, last = window
    if first >= last:
        # READING: a single session has no return at all, so there is nothing to report.
        return failure("window holds fewer than two sessions")

    use_fx = options["fxMode"] == "fxApplied"
    use_real = bool(options["real"])
    risk_free = dataset["riskFree"]["returns"]
    fx = dataset["fx"]["usdkrw"]
    asset_returns = [dataset["assets"][asset]["returns"] for asset in assets]
    for i in range(first + 1, last + 1):
        if risk_free[i] is None or any(series[i] is None for series in asset_returns):
            return failure(f"null return on {dates[i]}")
    if use_fx and any(fx[i] is None for i in range(first, last + 1)):
        return failure("null exchange rate in window")

    # READING: Portfolio.rebalance, when present, overrides BacktestOptions.rebalance.
    rule = portfolio.get("rebalance") or options["rebalance"]
    if rule["kind"] == "interval" and int(rule["months"]) < 1:
        return failure("interval months must be at least 1")
    anchor_month = month_number(dates[first])

    # With no initial capital there is no return until money arrives, and the first contribution is the opening
    # purchase. Until then the index stays flat and no session counts in a statistic; `funded` plays the start date.
    funded = first
    if options["initialUsd"] == 0:
        funded = next((i for i in range(first + 1, last + 1) if is_first_session_of_month(dates, i)), last)
        if funded >= last:
            return failure("no session after the first contribution")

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
                return failure("no CPI at or before window start")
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

    value_before = opening_value
    nominal_returns: list[float] = []  # sessions after `funded`

    for i in range(first + 1, last + 1):
        fx_ratio = fx[i] / fx[i - 1] if use_fx else 1.0
        d_now, d_prev = deflator(i), deflator(i - 1)
        # Money P&L of the day. Its ratio to yesterday's value is the daily return. Value/value − 1 would keep
        # only about eight digits of a T-bill's 1e-6 and leave noise in the Sharpe of such a portfolio.
        day_pnl = 0.0

        # ① returns
        for k in range(len(assets)):
            gain = holdings[k] * (asset_returns[k][i] * fx_ratio + (fx_ratio - 1))
            day_pnl += gain
            pnl[k] += gain * d_now + holdings[k] * (d_now - d_prev)
            holdings[k] += gain
        cash_gain = cash * (fx_ratio - 1)
        day_pnl += cash_gain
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

        # ③ contribution, bought at target weights. C = N + c·N, so the invested net N is C/(1+c).
        if monthly > 0 and is_first_session_of_month(dates, i):
            # A fixed USD amount, which costs more in home currency when the rate has risen.
            contribution = monthly * fx[i] / fx[first] if use_fx else monthly
            net = contribution / (1 + cost_rate)
            for k in range(len(assets)):
                holdings[k] += weights[k] * net
                basis[k] += weights[k] * net
            # The contribution is the external flow; its trading cost stays in the return.
            day_pnl -= contribution - net
            total_cost += (contribution - net) * d_now
            invested += contribution * d_now
            flows.append((i, contribution * d_now))

        # ④ rebalance
        execute = False
        breached: list[int] | None = None
        kind = rule["kind"]
        if kind in ("calendar", "interval"):
            execute = calendar_due(rule, dates, i, anchor_month)
        elif kind in ("band", "composite"):
            if pending_set:
                execute = True
                # READING: t's close decides which assets breached; amounts use the execution-day weights.
                breached = pending if rule["policy"] == "partial" else None
                pending_set = False
                pending = None
            if kind == "composite" and is_first_session_of_month(dates, i) and calendar_month(dates[i]) in (1, 7):
                execute = True
                breached = None  # unconditional full restore wins when both land on one day: one trade
        elif kind != "none":
            return failure(f"unknown rebalance kind {kind}")

        if execute:
            value_now = sum(holdings) + cash
            intended = target_holdings(weights, holdings, breached, value_now)
            # READING: tradeCount counts rebalance events that moved money, not contributions or per-asset legs.
            # A check that finds nothing to move is no event at all: no cost, no tax, and cash too small to matter stays.
            if sum(abs(after - before) for after, before in zip(intended, holdings)) > NOTIONAL_EPSILON * value_now:
                post, cost, tax = solve_rebalance(weights, holdings, basis, cash, breached, cost_rate, tax_rate)
                trade_count += 1
                for k in range(len(assets)):
                    if post[k] < holdings[k]:
                        basis[k] *= post[k] / holdings[k]
                    else:
                        basis[k] += post[k] - holdings[k]
                holdings = post
                cash = 0.0
                day_pnl -= cost + tax
                total_cost += cost * d_now
                total_tax += tax * d_now

        # Judge at this close, after any execution, for the next session.
        judge = kind == "band" or (kind == "composite" and is_last_session_of_month(dates, i))
        if judge and sum(holdings) + cash > 0:
            over = breached_assets(weights, holdings, cash, rule["bandPct"])
            if over:
                pending = over
                pending_set = True

        # ⑤ record.
        if i > funded:
            nominal_returns.append(day_pnl / value_before)
        value_before = sum(holdings) + cash

    final_value = value_before * deflator(last)

    # fxApplied is in the ledger already. Real terms deflate both sides of the excess return, so inflation does not
    # count as a shortfall against the T-bill. Under fxApplied the T-bill stays a rate, as the KRW rate's stand-in:
    # converting it would cancel the exchange-rate risk out of the Sharpe of an investor who bears that risk.
    sessions = range(funded + 1, last + 1)
    real_factors = np.array([deflator(i) / deflator(i - 1) for i in sessions], dtype=float)
    nominal = np.array(nominal_returns, dtype=float)
    returns = (1 + nominal) * real_factors - 1 if use_real else nominal
    rf = np.array([risk_free[i] for i in sessions], dtype=float)
    excess = (nominal - rf) * real_factors

    # READING: the opening cost is a loss to the investor, not a cash flow, so it is in the index and in TWR, while
    # it is no daily return. With no later flows twrEnd = finalValue/initial. The index is 1/(1+c) at `funded`.
    index = np.concatenate(([1 / (1 + cost_rate)], np.cumprod(1 + returns) / (1 + cost_rate)))
    twr_end = float(index[-1])

    calendar_days = days_between(dates[funded], dates[last])
    cagr = twr_end ** (365.25 / calendar_days) - 1

    count = len(returns)
    volatility: float | None = None
    sharpe: float | None = None
    sortino: float | None = None
    if count >= 2:
        volatility = float(np.std(returns, ddof=1)) * math.sqrt(252)
        excess_std = float(np.std(excess, ddof=1))
        annual_excess = float(np.mean(excess)) * 252
        if excess_std > 0:
            sharpe = annual_excess / (excess_std * math.sqrt(252))
        downside = math.sqrt(float(np.sum(np.minimum(excess, 0.0) ** 2)) / (count - 1))
        if downside > 0:
            sortino = annual_excess / (downside * math.sqrt(252))

    drawdown = drawdown_stats(dates, index, funded)
    calmar = cagr / abs(drawdown["mdd"]) if drawdown["mdd"] < 0 else None

    annual = period_returns(dates, index, funded, 4)
    monthly_returns = period_returns(dates, index, funded, 7)

    # READING: XIRR follows the same basis as the metrics, because the flows and the final value are display money.
    xirr_flows = [(dates[i], -amount) for i, amount in flows]
    xirr_flows.append((dates[last], final_value))
    mwr = xirr(xirr_flows)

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
        "mwr": mwr,
        "invested": invested,
        "longestLosingMonths": longest_losing_run(monthly_returns),
        "contributionUsd": dict(zip(assets, pnl)),
        "contributionCash": cash_pnl,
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
        options.update(overrides)
        label = case_id if custom_weights else preset
        portfolio: dict[str, Any] = {"id": label, "name": label, "weights": custom_weights or PRESETS[preset]}
        if portfolio_rule is not None:
            portfolio["rebalance"] = portfolio_rule
        cases.append({"id": case_id, "portfolio": portfolio, "options": options})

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

    return cases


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


def run_cases(dataset: dict, cases: list[dict]) -> dict[str, Any]:
    return {case["id"]: sanitize(run_backtest(dataset, case["portfolio"], case["options"])) for case in cases}


# ---------------------------------------------------------------- comparison


def values_match(left: float, right: float) -> bool:
    return abs(left - right) <= max(RELATIVE_TOLERANCE * max(abs(left), abs(right)), ABSOLUTE_FLOOR)


def compare_value(case_id: str, field: str, ts_value: Any, py_value: Any) -> list[str]:
    if ts_value is None or py_value is None:
        if ts_value is None and py_value is None:
            return []
    elif isinstance(ts_value, (int, float)) and isinstance(py_value, (int, float)) and values_match(float(ts_value), float(py_value)):
        return []
    return [f"{case_id}.{field}: ts={ts_value!r} py={py_value!r}"]


def compare_results(ts_results: dict, py_results: dict) -> list[str]:
    differences: list[str] = []
    for case_id in sorted(set(ts_results) | set(py_results)):
        if case_id not in ts_results:
            differences.append(f"{case_id}: missing from ts output")
            continue
        if case_id not in py_results:
            differences.append(f"{case_id}: missing from py output")
            continue
        ts_case, py_case = ts_results[case_id], py_results[case_id]
        if ts_case.get("status") != py_case.get("status"):
            differences.append(f"{case_id}.status: ts={ts_case.get('status')!r} py={py_case.get('status')!r} (py reason: {py_case.get('reason')!r})")
            continue
        if py_case.get("status") == "failure":
            continue
        for field in EXACT_FIELDS:
            if ts_case.get(field) != py_case.get(field):
                differences.append(f"{case_id}.{field}: ts={ts_case.get(field)!r} py={py_case.get(field)!r}")
        for field in VALUE_FIELDS:
            differences += compare_value(case_id, field, ts_case.get(field), py_case.get(field))
        for field in MAP_FIELDS:
            ts_map = ts_case.get(field) or {}
            py_map = py_case.get(field) or {}
            for key in sorted(set(ts_map) | set(py_map)):
                if key not in ts_map:
                    differences.append(f"{case_id}.{field}.{key}: missing from ts, py={py_map[key]!r}")
                elif key not in py_map:
                    differences.append(f"{case_id}.{field}.{key}: missing from py, ts={ts_map[key]!r}")
                else:
                    differences += compare_value(case_id, f"{field}.{key}", ts_map[key], py_map[key])
    return differences


def compare_files(ts_path: Path, py_path: Path) -> int:
    for path in (ts_path, py_path):
        if not path.exists():
            print(f"missing {path}")
            return 1
    ts_results = json.loads(ts_path.read_text(encoding="utf-8"))["results"]
    py_results = json.loads(py_path.read_text(encoding="utf-8"))["results"]
    differences = compare_results(ts_results, py_results)
    for line in differences:
        print(line)
    cases_with_differences = {line.split(":")[0].split(".")[0] for line in differences}
    print(f"cases {len(set(ts_results) | set(py_results))}, cases with differences {len(cases_with_differences)}, field differences {len(differences)}")
    return 1 if differences else 0


# ---------------------------------------------------------------- command line


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--compare", action="store_true", help="diff the TS output against the Python output")
    parser.add_argument("--write-cases", action="store_true", help="regenerate the case matrix")
    parser.add_argument("--dataset", type=Path, default=DATASET_PATH)
    parser.add_argument("--cases", type=Path, default=CASES_PATH)
    parser.add_argument("--output", type=Path, default=OUTPUT_PY_PATH)
    parser.add_argument("--ts-output", type=Path, default=OUTPUT_TS_PATH)
    args = parser.parse_args(argv)

    if args.compare:
        return compare_files(args.ts_output, args.output)
    if args.write_cases:
        cases = build_cases()
        write_json_atomic(args.cases, {"cases": cases})
        print(f"wrote {len(cases)} cases to {args.cases}")
        return 0

    dataset = json.loads(args.dataset.read_text(encoding="utf-8"))
    cases = json.loads(args.cases.read_text(encoding="utf-8"))["cases"]
    results = run_cases(dataset, cases)
    write_json_atomic(args.output, {"results": results})
    failed = [case_id for case_id, result in results.items() if result["status"] != "ok"]
    print(f"wrote {len(results)} results to {args.output}; failures: {failed}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
