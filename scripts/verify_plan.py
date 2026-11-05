#!/usr/bin/env python3
"""Independent reference for docs/CONTRACT.md section 8.5 (account plan, P2-P10).

Written from the contract text alone (standard library only, `decimal` for every amount), without reading the Rust
crates, so that a disagreement with `pbl-account` points at an ambiguity or a bug.

    python scripts/verify_plan.py                 run data/verification/plan_cases.json and compare with its `expected`
    python scripts/verify_plan.py --write-cases   regenerate plan_cases.json from build_cases() (expected values are
                                                  hand-computed in this file, see each case's `why`)
    python scripts/verify_plan.py --output FILE   also write {"cases": [{"name", "result"}]} for diffing another implementation

Two operations
  build  P2 gates, P4 band decision, P5-P9 sizes, P10 invariants -> plan result
  check  P10 only, on legs given in the case (used to cover plans that violate P5-P10)

Money and prices are decimal strings, quantities integers, weights integer bp. No float is used.

READING: marks places where the contract leaves a choice. The full list is in the S6 hand-over note to the conductor.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timedelta, timezone
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal, getcontext
from pathlib import Path

getcontext().prec = 50

ROOT = Path(__file__).resolve().parents[1]
CASES_PATH = ROOT / "data" / "verification" / "plan_cases.json"

TICK = Decimal("0.01")  # P8 (assumption A12)
CENT = Decimal("0.01")
BLOCK_ORDER = [
    "MARKET_CLOSED", "PAST_CUTOFF", "STALE_QUOTE", "SNAPSHOT_INCONSISTENT",
    "OPEN_ORDERS_PRESENT", "RECONCILE_STALE", "OWNER_HALT",
]


class Undefined(ValueError):
    """The contract text does not define the answer for this input (see READING notes)."""


def D(x) -> Decimal:
    if isinstance(x, float):
        raise TypeError("float is not allowed in plan inputs")
    return Decimal(str(x))


def money(d: Decimal) -> str:
    return format(d.quantize(CENT), "f")


def ts(s: str) -> datetime:
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)


def ceil_tick(x: Decimal) -> Decimal:
    return (x / TICK).to_integral_value(ROUND_CEILING) * TICK


def floor_tick(x: Decimal) -> Decimal:
    return (x / TICK).to_integral_value(ROUND_FLOOR) * TICK


def floor_int(x: Decimal) -> int:
    return int(x.to_integral_value(ROUND_FLOOR))


# --- P2 ---------------------------------------------------------------------------------------------------------

def gates(case: dict) -> list[str]:
    snap, cfg, st = case["snapshot"], case["config"], case["state"]
    now = ts(cfg["now"])
    out: set[str] = set()
    if snap["session"]["state"] != "OPEN":
        out.add("MARKET_CLOSED")
    # READING: ages are measured against config.now (the check time), not snapshot.takenAt.
    # READING: UNKNOWN orders are modeled as state.halted (UNKNOWN_ORDER is a halt); M7 may need its own input.
    # P3: cutoff = close - leadMin. READING: the plan needs now strictly before cutoff.
    cutoff = ts(snap["session"]["closeAt"]) - timedelta(minutes=cfg["leadMin"])
    if not now < cutoff:
        out.add("PAST_CUTOFF")
    symbols = {a["symbol"] for a in case["target"]["assets"]}  # READING: "plan symbols" = target symbols
    for q in snap["quotes"]:
        if q["symbol"] not in symbols:
            continue
        # null quoteAt cannot prove freshness; READING: age exactly maxQuoteAgeSec still passes ("안에")
        if q.get("quoteAt") is None or (now - ts(q["quoteAt"])).total_seconds() > cfg["maxQuoteAgeSec"]:
            out.add("STALE_QUOTE")
    parts = [ts(v) for v in snap["parts"].values()]
    if (max(parts) - min(parts)).total_seconds() > cfg["maxSpreadSec"]:
        out.add("SNAPSHOT_INCONSISTENT")
    before = sorted(o["orderId"] for o in snap["openOrdersBefore"])
    after = sorted(o["orderId"] for o in snap["openOrdersAfter"])
    if before != after:
        out.add("SNAPSHOT_INCONSISTENT")
    if any(o["symbol"] in symbols for o in snap["openOrdersAfter"]):
        out.add("OPEN_ORDERS_PRESENT")
    # READING: a not-OK reconcile is treated like a stale one (the contract names only the age code for P2)
    if not st["reconcileOk"] or (now - ts(st["reconcileAt"])).total_seconds() > cfg["maxReconcileAgeSec"]:
        out.add("RECONCILE_STALE")
    if st.get("halted"):
        out.add("OWNER_HALT")
    # READING: several block codes are listed in BLOCK_ORDER order; no vector combines two, compare as a set to be safe.
    return [c for c in BLOCK_ORDER if c in out]


# --- helpers ----------------------------------------------------------------------------------------------------

def price_map(rows, key="priceUsd") -> dict[str, Decimal]:
    return {r["symbol"]: D(r[key]) for r in rows}


def weights_bp(qty: dict[str, int], px: dict[str, Decimal], symbols) -> dict[str, Decimal]:
    # READING: weights are over the holdings of target symbols only; cash is not in the denominator.
    vals = {s: qty.get(s, 0) * px[s] for s in symbols}
    total = sum(vals.values(), Decimal(0))
    if total == 0:
        raise Undefined("zero portfolio value")
    return {s: vals[s] * 10000 / total for s in symbols}


def breach(case: dict) -> bool:
    """P4: band test on prevClose weights; strictly outside [lowerBp, upperBp] is a breach."""
    snap = case["snapshot"]
    qty = {h["symbol"]: h["qty"] for h in snap["holdings"]}
    w = weights_bp(qty, price_map(snap["prevClose"], "closeUsd"), [a["symbol"] for a in case["target"]["assets"]])
    return any(w[a["symbol"]] < a["lowerBp"] or w[a["symbol"]] > a["upperBp"] for a in case["target"]["assets"])


def fee(case: dict, notional: Decimal) -> Decimal:
    # READING: fee estimate = notional * feeBps / 10000, not rounded (the contract gives no formula)
    return notional * D(case["config"].get("feeBps", 0)) / 10000


def budget(case: dict) -> Decimal:
    return D(case["snapshot"]["cash"]["usdBuyingPower"]) - D(case["config"].get("feeReserveUsd", "0"))  # P6


# --- P5-P9 ------------------------------------------------------------------------------------------------------

def size_legs(case: dict, variant: str) -> tuple[list[dict], Decimal, bool, Decimal]:
    cfg, snap = case["config"], case["snapshot"]
    slip = D(cfg["slipBp"]) / 10000
    px = price_map(snap["quotes"])
    qty = {h["symbol"]: h["qty"] for h in snap["holdings"]}
    sellable = {h["symbol"]: h["sellableQty"] for h in snap["holdings"]}
    assets = sorted(case["target"]["assets"], key=lambda a: a["symbol"])
    syms = [a["symbol"] for a in assets]
    # READING: the sizing base is the quote value of target-symbol holdings only (cash excluded), as for P10 weights.
    total = sum((qty.get(s, 0) * px[s] for s in syms), Decimal(0))
    diff = {a["symbol"]: total * a["weightBp"] / 10000 - qty.get(a["symbol"], 0) * px[a["symbol"]] for a in assets}

    sells, buys = [], []
    if variant in ("full", "sellsOnly"):
        for s in syms:
            if diff[s] < 0:
                n = min(floor_int(-diff[s] / px[s]), qty.get(s, 0), sellable.get(s, 0))  # P5
                if n > 0:
                    lim = floor_tick(px[s] * (1 - slip))  # P8
                    sells.append(dict(symbol=s, side="SELL", qty=n, limit=lim, ref=px[s]))
    limit_of = {s: ceil_tick(px[s] * (1 + slip)) for s in syms}
    bq = {s: 0 for s in syms}
    if variant in ("full", "buysOnly"):
        for s in syms:
            if diff[s] > 0:
                bq[s] = floor_int(diff[s] / limit_of[s])  # P7 step 1

        def remaining(s):
            return diff[s] - bq[s] * limit_of[s]

        def cost(s, n):
            return n * limit_of[s] + fee(case, n * limit_of[s])

        if variant == "full":
            # READING: "매수 한도를 풀고" = step 2 runs with unlimited money; each symbol takes a share while that
            # share reduces its deviation (limit < 2*remaining). funded is decided afterwards against P6.
            for s in syms:
                while remaining(s) > 0 and limit_of[s] < 2 * remaining(s):
                    bq[s] += 1
        else:
            left = budget(case) - sum((cost(s, bq[s]) for s in syms), Decimal(0))
            if left < 0:
                raise Undefined("buysOnly: step 1 already exceeds the money (contract does not say how to cut)")
            while True:
                # READING: candidates must reduce deviation and fit the money; largest shortfall first, symbol asc.
                cands = [s for s in syms if remaining(s) > 0 and limit_of[s] < 2 * remaining(s)
                         and cost(s, 1) <= left]
                if not cands:
                    break
                best = max(cands, key=lambda s: (remaining(s), [-ord(c) for c in s]))
                bq[best] += 1
                left -= cost(best, 1)
        for s in syms:
            if bq[s] > 0:
                buys.append(dict(symbol=s, side="BUY", qty=bq[s], limit=limit_of[s], ref=px[s]))
    need = sum((b["qty"] * b["limit"] + fee(case, b["qty"] * b["limit"]) for b in buys), Decimal(0))
    p6 = budget(case)
    funded = need <= p6 if variant == "full" else True
    short = (need - p6).quantize(CENT, ROUND_CEILING) if variant == "full" and not funded else Decimal(0)
    legs = []
    for i, l in enumerate(sells + buys, 1):  # READING: sells first, then buys, each by symbol ascending
        legs.append(dict(
            legNo=i, symbol=l["symbol"], side=l["side"], qty=l["qty"], orderType="LIMIT", timeInForce="CLS",
            limitPriceUsd=money(l["limit"]), refPriceUsd=money(l["ref"]), estNotionalUsd=money(l["qty"] * l["limit"])))
    return legs, need, funded, short


# --- P10 --------------------------------------------------------------------------------------------------------

def invariants(case: dict, legs: list[dict], funded: bool) -> tuple[list[str], bool]:
    snap, cfg = case["snapshot"], case["config"]
    px = price_map(snap["quotes"])
    qty = {h["symbol"]: h["qty"] for h in snap["holdings"]}
    sellable = {h["symbol"]: h["sellableQty"] for h in snap["holdings"]}
    assets = case["target"]["assets"]
    syms = [a["symbol"] for a in assets]
    bad: set[str] = set()
    if any(l["qty"] <= 0 for l in legs):  # (a)
        bad.add("a")
    for l in legs:  # (b)
        if l["side"] == "SELL" and l["qty"] > min(qty.get(l["symbol"], 0), sellable.get(l["symbol"], 0)):
            bad.add("b")
    if funded:  # (c) applies to funded plans only
        buy_total = sum((D(l["limitPriceUsd"]) * l["qty"] for l in legs if l["side"] == "BUY"), Decimal(0))
        fees = sum((fee(case, D(l["limitPriceUsd"]) * l["qty"]) for l in legs if l["side"] == "BUY"), Decimal(0))
        if buy_total + fees > budget(case):
            bad.add("c")
    sold = {l["symbol"] for l in legs if l["side"] == "SELL"}
    if sold & {l["symbol"] for l in legs if l["side"] == "BUY"}:  # (d)
        bad.add("d")
    after = dict(qty)
    for l in legs:  # (e)(f): post-trade holdings valued at the quote (refPrice)
        after[l["symbol"]] = after.get(l["symbol"], 0) + (l["qty"] if l["side"] == "BUY" else -l["qty"])
    wb = weights_bp(qty, px, syms)
    wa = weights_bp(after, px, syms)
    tgt = {a["symbol"]: a["weightBp"] for a in assets}
    if sum(abs(wa[s] - tgt[s]) for s in syms) > sum(abs(wb[s] - tgt[s]) for s in syms):
        bad.add("e")
    for a in assets:  # (f)
        s = a["symbol"]
        if a["lowerBp"] <= wb[s] <= a["upperBp"] and not (a["lowerBp"] <= wa[s] <= a["upperBp"]):
            bad.add("f")
    # READING: P10(f) "in range" uses quote weights (P4 names prevClose only for the band decision).
    # READING: the (g) notional is the sum of estNotionalUsd over buys and sells.
    caps = cfg.get("caps") or {}
    over = False  # (g) display only in M6; READING: a cap equal to the value is allowed
    if "maxLegs" in caps and len(legs) > caps["maxLegs"]:
        over = True
    if "maxNotionalUsd" in caps and sum((D(l["estNotionalUsd"]) for l in legs), Decimal(0)) > D(caps["maxNotionalUsd"]):
        over = True
    return sorted(bad), over


# --- driver -----------------------------------------------------------------------------------------------------

def run_case(case: dict) -> dict:
    if case["op"] == "check":
        bad, over = invariants(case, case["legs"], case["funded"])
        return {"invariantViolations": bad, "capExceeded": over}
    blocked = gates(case)
    if blocked:
        return {"blocked": blocked}
    if case["reason"] == "band" and not breach(case):
        return {"blocked": [], "triggered": False}
    legs, _need, funded, short = size_legs(case, case["variant"])
    bad, over = invariants(case, legs, funded)
    return {"blocked": [], "triggered": True, "variant": case["variant"], "funded": funded,
            "shortUsd": money(short), "legs": legs, "invariantViolations": bad, "capExceeded": over}


def run_all(cases: list[dict]) -> list[dict]:
    return [{"name": c["name"], "result": run_case(c)} for c in cases]


# --- vectors (hand-computed) -----------------------------------------------------------------------------------

def base_case(name: str) -> dict:
    return {
        "name": name, "op": "build", "reason": "band", "variant": "full",
        "target": {"assets": [
            {"symbol": "AAA", "weightBp": 5000, "lowerBp": 4000, "upperBp": 6000},
            {"symbol": "BBB", "weightBp": 3000, "lowerBp": 2000, "upperBp": 4000},
            {"symbol": "CCC", "weightBp": 2000, "lowerBp": 1000, "upperBp": 3000}]},
        "snapshot": {
            "takenAt": "2026-03-10T16:59:40.000Z", "tradingDate": "2026-03-10",
            "session": {"state": "OPEN", "closeAt": "2026-03-10T20:00:00.000Z"},
            "holdings": [{"symbol": "AAA", "qty": 60, "sellableQty": 60},
                         {"symbol": "BBB", "qty": 30, "sellableQty": 30},
                         {"symbol": "CCC", "qty": 10, "sellableQty": 10}],
            "cash": {"usdBuyingPower": "2000.00"},
            "openOrdersBefore": [], "openOrdersAfter": [],
            "quotes": [{"symbol": "AAA", "priceUsd": "100.00", "quoteAt": "2026-03-10T16:59:30.000Z"},
                       {"symbol": "BBB", "priceUsd": "50.00", "quoteAt": "2026-03-10T16:59:30.000Z"},
                       {"symbol": "CCC", "priceUsd": "200.00", "quoteAt": "2026-03-10T16:59:30.000Z"}],
            "prevClose": [{"symbol": "AAA", "closeUsd": "100.00"}, {"symbol": "BBB", "closeUsd": "50.00"},
                          {"symbol": "CCC", "closeUsd": "200.00"}],
            "parts": {"holdings": "2026-03-10T16:59:36.000Z", "cash": "2026-03-10T16:59:38.000Z",
                      "quotes": "2026-03-10T16:59:40.000Z"}},
        "config": {"now": "2026-03-10T17:00:00.000Z", "slipBp": 100, "feeBps": 0, "feeReserveUsd": "0.00",
                   "maxQuoteAgeSec": 60, "maxSpreadSec": 20, "maxReconcileAgeSec": 600, "leadMin": 60},
        "state": {"reconcileOk": True, "reconcileAt": "2026-03-10T16:55:00.000Z", "halted": False},
    }


GOOD_LEGS = [
    {"legNo": 1, "symbol": "AAA", "side": "SELL", "qty": 12, "orderType": "LIMIT", "timeInForce": "CLS",
     "limitPriceUsd": "99.00", "refPriceUsd": "100.00", "estNotionalUsd": "1188.00"},
    {"legNo": 2, "symbol": "BBB", "side": "BUY", "qty": 27, "orderType": "LIMIT", "timeInForce": "CLS",
     "limitPriceUsd": "50.50", "refPriceUsd": "50.00", "estNotionalUsd": "1363.50"},
]
SELL_AAA_12 = GOOD_LEGS[0]
BUY_BBB_27 = GOOD_LEGS[1]


def leg(no, sym, side, qty, lim, ref):
    return {"legNo": no, "symbol": sym, "side": side, "qty": qty, "orderType": "LIMIT", "timeInForce": "CLS",
            "limitPriceUsd": lim, "refPriceUsd": ref, "estNotionalUsd": money(Decimal(lim) * qty)}


# Hand calculation shared by the build cases (quote value V = 60*100 + 30*50 + 10*200 = 6000+1500+2000 = 9500):
#   target amounts 4750 / 2850 / 1900, diffs AAA -1250, BBB +1350, CCC -100.
#   AAA: SELL floor(1250/100)=12 at floorTick(100*0.99)=99.00.  CCC: floor(100/200)=0 -> no leg.
#   BBB: limit ceilTick(50*1.01)=50.50, step 1 floor(1350/50.50)=26 (26*50.5=1313), remaining 37 > 50.5/2 -> step 2 adds 1
#   -> 27 shares, notional 1363.50.  prevClose weights 6316/1579/2105 bp: AAA above 6000 -> band breach.
def build_cases() -> list[dict]:
    cases = []

    def add(case, expected, why):
        case["expected"] = expected
        case["why"] = why
        cases.append(case)

    c = base_case("full_funded")
    add(c, {"blocked": [], "triggered": True, "variant": "full", "funded": True, "shortUsd": "0.00",
            "legs": GOOD_LEGS, "invariantViolations": [], "capExceeded": False},
        "See the shared hand calculation. Need 1363.50 <= buying power 2000.00 so funded. After trade: AAA 48*100=4800, "
        "BBB 57*50=2850, CCC 2000, total 9650; sum|w-t| 0.0145 < before 0.28421 (e ok); CCC stays in range.")

    c = base_case("no_breach_band_not_triggered")
    c["snapshot"]["holdings"] = [{"symbol": "AAA", "qty": 60, "sellableQty": 60},
                                 {"symbol": "BBB", "qty": 50, "sellableQty": 50},
                                 {"symbol": "CCC", "qty": 10, "sellableQty": 10}]
    add(c, {"blocked": [], "triggered": False},
        "prevClose value 6000+2500+2000=10500; weights 5714/2381/1905 bp all inside their bounds -> no plan.")

    c = base_case("calendar_reason_skips_band_test")
    c["reason"] = "calendar"
    c["snapshot"]["holdings"] = [{"symbol": "AAA", "qty": 60, "sellableQty": 60},
                                 {"symbol": "BBB", "qty": 50, "sellableQty": 50},
                                 {"symbol": "CCC", "qty": 10, "sellableQty": 10}]
    # V=10500: targets 5250/3150/2100; diffs AAA -750, BBB +650, CCC +100.
    # SELL AAA floor(750/100)=7 @99.00. BBB limit 50.50: floor(650/50.5)=12 (606), remaining 44 > 25.25 -> 13 (656.50).
    # CCC limit ceilTick(202)=202.00: floor(100/202)=0, remaining 100 > 101? limit 202 < 200? no -> 0.
    add(c, {"blocked": [], "triggered": True, "variant": "full", "funded": True, "shortUsd": "0.00",
            "legs": [leg(1, "AAA", "SELL", 7, "99.00", "100.00"), leg(2, "BBB", "BUY", 13, "50.50", "50.00")],
            "invariantViolations": [], "capExceeded": False},
        "Calendar reason does not test the band. Hand calculation in the comment above this case (V=10500). "
        "After: AAA 53*100=5300, BBB 63*50=3150, CCC 2000; total 10450; deviation 0.01722 < before 0.1429.")

    c = base_case("full_unfunded_short_usd")
    c["snapshot"]["cash"]["usdBuyingPower"] = "1000.00"
    add(c, {"blocked": [], "triggered": True, "variant": "full", "funded": False, "shortUsd": "363.50",
            "legs": GOOD_LEGS, "invariantViolations": [], "capExceeded": False},
        "Need 1363.50 > 1000.00: funded=false, shortUsd = 363.50 (P9). P10(c) is not applied to an unfunded plan.")

    c = base_case("sells_only_companion")
    c["variant"] = "sellsOnly"
    c["snapshot"]["cash"]["usdBuyingPower"] = "1000.00"
    add(c, {"blocked": [], "triggered": True, "variant": "sellsOnly", "funded": True, "shortUsd": "0.00",
            "legs": [SELL_AAA_12], "invariantViolations": [], "capExceeded": False},
        "sellsOnly keeps the sell leg only. READING: funded=true and shortUsd 0 for sellsOnly. After: AAA 4800, BBB 1500, "
        "CCC 2000, total 8300; sum|w-t| 0.23855 < 0.28421.")

    c = base_case("buys_only_budget_limited")
    c["variant"] = "buysOnly"
    c["snapshot"]["cash"]["usdBuyingPower"] = "1340.00"
    add(c, {"blocked": [], "triggered": True, "variant": "buysOnly", "funded": True, "shortUsd": "0.00",
            "legs": [leg(1, "BBB", "BUY", 26, "50.50", "50.00")], "invariantViolations": [], "capExceeded": False},
        "Step 1: 26 shares = 1313.00 <= 1340.00. Step 2: one more share costs 50.50 -> 1363.50 > 1340.00, so no. "
        "After: AAA 6000, BBB 56*50=2800, CCC 2000, total 10800; deviation falls.")

    c = base_case("sell_limited_by_sellable")
    c["snapshot"]["holdings"][0]["sellableQty"] = 10
    add(c, {"blocked": [], "triggered": True, "variant": "full", "funded": True, "shortUsd": "0.00",
            "legs": [leg(1, "AAA", "SELL", 10, "99.00", "100.00"), BUY_BBB_27 | {"legNo": 2}],
            "invariantViolations": [], "capExceeded": False},
        "P5: min(floor(1250/100)=12, holding 60, sellable 10) = 10. Buy side unchanged (27 shares, 1363.50 <= 2000).")

    c = base_case("fee_estimate_reduces_funding")
    c["snapshot"]["cash"]["usdBuyingPower"] = "1364.00"
    c["config"]["feeBps"] = 10
    c["config"]["feeReserveUsd"] = "0.00"
    # fee = 1363.50 * 10 / 10000 = 1.3635 -> need 1364.8635 > 1364.00; short = ceil cent of 0.8635 = 0.87
    add(c, {"blocked": [], "triggered": True, "variant": "full", "funded": False, "shortUsd": "0.87",
            "legs": GOOD_LEGS, "invariantViolations": [], "capExceeded": False},
        "READING: fee estimate = notional*feeBps/10000 unrounded. need = 1363.50 + 1.3635 = 1364.8635 > 1364.00 -> "
        "short 0.8635 rounded up to the cent = 0.87 (READING: round up).")

    # P2 gates ------------------------------------------------------------------------------------------------
    def gate(name, mutate, codes, why):
        g = base_case(name)
        mutate(g)
        add(g, {"blocked": codes}, why)

    gate("block_market_closed", lambda g: g["snapshot"]["session"].update(state="CLOSED"), ["MARKET_CLOSED"],
         "Session state is not OPEN.")
    def late(g):
        g["config"]["now"] = "2026-03-10T19:30:00.000Z"
        for q in g["snapshot"]["quotes"]:
            q["quoteAt"] = "2026-03-10T19:29:30.000Z"
        g["state"]["reconcileAt"] = "2026-03-10T19:25:00.000Z"
        g["snapshot"]["takenAt"] = "2026-03-10T19:29:40.000Z"
        g["snapshot"]["parts"] = {"holdings": "2026-03-10T19:29:36.000Z", "cash": "2026-03-10T19:29:38.000Z",
                                  "quotes": "2026-03-10T19:29:40.000Z"}
    gate("block_past_cutoff", late, ["PAST_CUTOFF"],
         "cutoff = 20:00Z - 60min = 19:00Z; now 19:30Z is later. Quote and reconcile times are moved to stay fresh.")
    gate("block_stale_quote_61s", lambda g: g["config"].update(now="2026-03-10T17:00:31.000Z"), ["STALE_QUOTE"],
         "quoteAt 16:59:30, now 17:00:31 -> age 61s > 60. Reconcile age 331s is fresh.")
    gate("pass_quote_age_exactly_60s", lambda g: g["config"].update(now="2026-03-10T17:00:30.000Z"), [],
         "READING: age exactly 60s is inside maxQuoteAgeSec. Reconcile age 330s <= 600. Spread/other fields as base.")
    cases[-1]["expected"] = dict(cases[0]["expected"])
    gate("block_null_quote_time", lambda g: g["snapshot"]["quotes"][1].update(quoteAt=None), ["STALE_QUOTE"],
         "A null quoteAt cannot prove freshness (A13).")
    gate("block_parts_spread_21s",
         lambda g: g["snapshot"]["parts"].update(holdings="2026-03-10T16:59:19.000Z"), ["SNAPSHOT_INCONSISTENT"],
         "Parts read 21s apart (16:59:19 to 16:59:40) > maxSpreadSec 20.")
    gate("block_open_orders_changed",
         lambda g: g["snapshot"].update(openOrdersAfter=[{"orderId": "o-9", "symbol": "ZZZ"}]),
         ["SNAPSHOT_INCONSISTENT"], "Open order list differs between the two reads; ZZZ is not a plan symbol.")
    gate("block_open_order_on_plan_symbol",
         lambda g: g["snapshot"].update(openOrdersBefore=[{"orderId": "o-1", "symbol": "BBB"}],
                                        openOrdersAfter=[{"orderId": "o-1", "symbol": "BBB"}]),
         ["OPEN_ORDERS_PRESENT"], "Same open order in both reads, on BBB which is in the target.")
    gate("block_reconcile_601s", lambda g: g["state"].update(reconcileAt="2026-03-10T16:49:59.000Z"),
         ["RECONCILE_STALE"], "Reconcile 601s before now (> 600).")
    gate("block_owner_halt", lambda g: g["state"].update(halted=True), ["OWNER_HALT"], "Halted.")


    gate("block_reconcile_not_ok", lambda g: g["state"].update(reconcileOk=False), ["RECONCILE_STALE"],
         "READING: a not-OK reconcile is reported as RECONCILE_STALE (the contract names only the age code for P2).")

    # P4: band decision on prevClose, sizes on the live quote ---------------------------------------------------
    c = base_case("band_uses_prevclose_not_quote")
    c["snapshot"]["holdings"] = [{"symbol": "AAA", "qty": 60, "sellableQty": 60},
                                 {"symbol": "BBB", "qty": 50, "sellableQty": 50},
                                 {"symbol": "CCC", "qty": 10, "sellableQty": 10}]
    c["snapshot"]["quotes"][0]["priceUsd"] = "120.00"
    add(c, {"blocked": [], "triggered": False},
        "prevClose (100/50/200) weights 5714/2381/1905 bp are all in range. Quote 120 would give AAA 7200/11700 = 6154 bp "
        "(a breach), but the band test uses prevClose, so no plan.")

    c = base_case("band_breach_on_prevclose_sizes_on_quote")
    c["snapshot"]["prevClose"][0]["closeUsd"] = "120.00"
    add(c, {"blocked": [], "triggered": True, "variant": "full", "funded": True, "shortUsd": "0.00",
            "legs": GOOD_LEGS, "invariantViolations": [], "capExceeded": False},
        "prevClose value 7200+1500+2000 = 10700, AAA 6729 bp > 6000: breach. Sizes use the quote (same legs as full_funded).")

    # P8 ticks and P6 reserve ---------------------------------------------------------------------------------
    def tick_case(name, bp, reserve):
        t = base_case(name)
        t["target"]["assets"] = [{"symbol": "XXX", "weightBp": 5000, "lowerBp": 4000, "upperBp": 6000},
                                 {"symbol": "YYY", "weightBp": 5000, "lowerBp": 4000, "upperBp": 6000}]
        t["snapshot"]["holdings"] = [{"symbol": "XXX", "qty": 120, "sellableQty": 120},
                                     {"symbol": "YYY", "qty": 40, "sellableQty": 40}]
        t["snapshot"]["quotes"] = [{"symbol": "XXX", "priceUsd": "33.33", "quoteAt": "2026-03-10T16:59:30.000Z"},
                                   {"symbol": "YYY", "priceUsd": "24.50", "quoteAt": "2026-03-10T16:59:30.000Z"}]
        t["snapshot"]["prevClose"] = [{"symbol": "XXX", "closeUsd": "33.33"}, {"symbol": "YYY", "closeUsd": "24.50"}]
        t["snapshot"]["cash"]["usdBuyingPower"] = bp
        t["config"]["feeReserveUsd"] = reserve
        return t

    # V = 120*33.33 + 40*24.50 = 3999.60 + 980.00 = 4979.60, each target 2489.80. XXX diff -1509.80 -> floor(45.30)=45
    # (45*33.33 = 1499.85); sell limit floorTick(33.33*0.99 = 32.9967) = 32.99 (nearest would give 33.00), notional 1484.55.
    # YYY diff +1509.80, limit ceilTick(24.50*1.01 = 24.745) = 24.75 (half-even would give 24.74); floor(1509.80/24.75)
    # = 61 (1509.75), remaining 0.05, 24.75 < 0.10 false -> 61. need = 1509.75.
    tick_legs = [leg(1, "XXX", "SELL", 45, "32.99", "33.33"), leg(2, "YYY", "BUY", 61, "24.75", "24.50")]
    add(tick_case("tick_rounding_funded_with_reserve", "1600.00", "20.00"),
        {"blocked": [], "triggered": True, "variant": "full", "funded": True, "shortUsd": "0.00", "legs": tick_legs,
         "invariantViolations": [], "capExceeded": False},
        "See the comment above this case. P6 = 1600.00 - 20.00 = 1580.00 >= 1509.75. After at quote: XXX 75*33.33 = 2499.75, "
        "YYY 101*24.50 = 2474.50, total 4974.25, weights .50254/.49746: deviation falls. Both symbols were out of range "
        "before, so (f) cannot fire.")
    add(tick_case("reserve_flips_funded", "1520.00", "20.00"),
        {"blocked": [], "triggered": True, "variant": "full", "funded": False, "shortUsd": "9.75", "legs": tick_legs,
         "invariantViolations": [], "capExceeded": False},
        "P6 = 1520.00 - 20.00 = 1500.00 < 1509.75: funded=false, shortUsd 9.75. Without the reserve it would be funded.")

    # P7 step 2 order: buysOnly, prices 10.00 (limit 10.10), FFF 20.50 -------------------------------------------
    def order_case(name, bp, reason):
        t = base_case(name)
        t["reason"], t["variant"] = reason, "buysOnly"
        t["target"]["assets"] = [{"symbol": "DDD", "weightBp": 4000, "lowerBp": 3000, "upperBp": 5000},
                                 {"symbol": "EEE", "weightBp": 4000, "lowerBp": 3000, "upperBp": 5000},
                                 {"symbol": "FFF", "weightBp": 2000, "lowerBp": 1000, "upperBp": 3000}]
        t["snapshot"]["quotes"] = [{"symbol": s, "priceUsd": p, "quoteAt": "2026-03-10T16:59:30.000Z"}
                                   for s, p in (("DDD", "10.00"), ("EEE", "10.00"), ("FFF", "20.50"))]
        t["snapshot"]["prevClose"] = [{"symbol": s, "closeUsd": p} for s, p in
                                      (("DDD", "10.00"), ("EEE", "10.00"), ("FFF", "20.50"))]
        t["snapshot"]["cash"]["usdBuyingPower"] = bp
        return t

    t = order_case("buys_only_step2_largest_shortfall_first", "122.00", "contribution")
    t["snapshot"]["holdings"] = [{"symbol": "DDD", "qty": 10, "sellableQty": 10},
                                 {"symbol": "EEE", "qty": 11, "sellableQty": 11},
                                 {"symbol": "FFF", "qty": 10, "sellableQty": 10}]
    # V = 100 + 110 + 205 = 415; targets 166/166/83; diffs DDD +66, EEE +56, FFF -122 (no sell in buysOnly).
    # Step 1: DDD floor(66/10.10)=6 (60.60, remaining 5.40), EEE floor(56/10.10)=5 (50.50, remaining 5.50). Used 111.10 of 122.00,
    # left 10.90 = one share. Both candidates reduce deviation (10.10 < 10.8 and < 11.0); the larger shortfall EEE (5.50) wins
    # over DDD (5.40, earlier symbol) -> EEE 6. Total 121.20 <= 122.00.
    add(t, {"blocked": [], "triggered": True, "variant": "buysOnly", "funded": True, "shortUsd": "0.00",
            "legs": [leg(1, "DDD", "BUY", 6, "10.10", "10.00"), leg(2, "EEE", "BUY", 6, "10.10", "10.00")],
            "invariantViolations": [], "capExceeded": False},
        "See the comment above this case. After: DDD 160, EEE 170, FFF 205, total 535; deviation 0.3663 < before 0.5879; "
        "every symbol was out of range before.")

    # P10 check cases -------------------------------------------------------------------------------------------
    def chk(name, legs, funded, expected, why, mutate=None):
        k = base_case(name)
        k["op"] = "check"
        k["legs"] = legs
        k["funded"] = funded
        if mutate:
            mutate(k)
        add(k, expected, why)

    ok = {"invariantViolations": [], "capExceeded": False}
    chk("check_good_plan", GOOD_LEGS, True, ok, "The full_funded legs satisfy a-g.")
    chk("check_a_zero_qty", [leg(1, "AAA", "SELL", 0, "99.00", "100.00")], True,
        {"invariantViolations": ["a"], "capExceeded": False}, "Quantity 0 is not a positive integer. Nothing else moves.")
    chk("check_b_over_sellable", [leg(1, "AAA", "SELL", 12, "99.00", "100.00")], True,
        {"invariantViolations": ["b"], "capExceeded": False},
        "Sellable 10 < 12. After: AAA 4800, V'=8300, deviation 0.23855 < 0.28421; CCC stays in range.",
        mutate=lambda k: k["snapshot"]["holdings"][0].update(sellableQty=10))
    chk("check_c_buy_over_money", [leg(1, "BBB", "BUY", 40, "50.50", "50.00")], True,
        {"invariantViolations": ["c"], "capExceeded": False},
        "40*50.50 = 2020.00 > 2000.00. After at quote: BBB 70*50=3500, V'=11500, deviation 0.05217 < 0.28421.")
    chk("check_c_not_applied_when_unfunded", [leg(1, "BBB", "BUY", 40, "50.50", "50.00")], False, ok,
        "Same legs as above, funded=false: (c) applies only to funded plans.")
    chk("check_d_same_symbol_both_sides", [SELL_AAA_12, leg(2, "AAA", "BUY", 1, "101.00", "100.00")], True,
        {"invariantViolations": ["d"], "capExceeded": False},
        "AAA sold and bought. After AAA 49*100=4900, V'=8400, deviation 0.24286 < 0.28421; money 101 <= 2000.")
    chk("check_e_deviation_grows", [leg(1, "AAA", "BUY", 10, "101.00", "100.00")], True,
        {"invariantViolations": ["e"], "capExceeded": False},
        "After AAA 7000, V'=10500: weights .66667/.14286/.19048, deviation 0.33333 > 0.28421. CCC 1905bp stays in range; "
        "money 1010.00 <= 2000.")
    chk("check_e_and_f_sell_in_range_symbol", [leg(1, "CCC", "SELL", 8, "198.00", "200.00")], True,
        {"invariantViolations": ["e", "f"], "capExceeded": False},
        "CCC 2105bp (in [1000,3000]) sold to 2 shares: 400/7900 = 506bp, out of range (f). Deviation 0.51899 > 0.28421 (e).")
    chk("check_g_cap_legs_exceeded", GOOD_LEGS, True, {"invariantViolations": [], "capExceeded": True},
        "2 legs > maxLegs 1: display only in M6.", mutate=lambda k: k["config"].update(caps={"maxLegs": 1}))
    chk("check_g_cap_notional_exceeded", GOOD_LEGS, True, {"invariantViolations": [], "capExceeded": True},
        "1188.00+1363.50 = 2551.50 > 2500.", mutate=lambda k: k["config"].update(caps={"maxNotionalUsd": "2500.00"}))
    chk("check_g_cap_equal_is_allowed", GOOD_LEGS, True, ok,
        "READING: equal to the cap passes (2 legs, 2551.50).",
        mutate=lambda k: k["config"].update(caps={"maxLegs": 2, "maxNotionalUsd": "2551.50"}))
    return cases


def write_cases() -> None:
    doc = {
        "format": "pbl-plan-cases/v1",
        "note": ("Synthetic values only; every expected value is hand-computed (see each case's `why`). "
                 "build cases: output keys blocked/triggered/variant/funded/shortUsd/legs/invariantViolations/capExceeded; "
                 "check cases: invariantViolations/capExceeded."),
        "cases": build_cases(),
    }
    CASES_PATH.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cases", default=str(CASES_PATH))
    ap.add_argument("--write-cases", action="store_true")
    ap.add_argument("--output")
    args = ap.parse_args(argv)
    if args.write_cases:
        write_cases()
        print(f"wrote {CASES_PATH}")
        return 0
    cases = json.loads(Path(args.cases).read_text(encoding="utf-8"))["cases"]
    out = run_all(cases)
    if args.output:
        Path(args.output).write_text(json.dumps({"cases": out}, indent=2) + "\n", encoding="utf-8")
    bad = [(c["name"], o["result"], c["expected"]) for c, o in zip(cases, out) if o["result"] != c["expected"]]
    for name, got, exp in bad:
        print(f"MISMATCH {name}\n  got      {got}\n  expected {exp}")
    print(f"{len(cases) - len(bad)}/{len(cases)} cases match")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
