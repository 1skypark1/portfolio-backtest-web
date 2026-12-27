#!/usr/bin/env python3
"""Independent reference for docs/CONTRACT.md section 8.3 and 8.5 (account plan: P2-P10, hashes).

Written from the contract text alone (standard library only, exact `fractions.Fraction` arithmetic, no float), without
reading the Rust crates, so that a disagreement with `pbl-account` points at an ambiguity or a bug.

    python scripts/verify_plan.py                 run data/verification/plan_cases.json and compare with its `expected`
    python scripts/verify_plan.py --write-cases   regenerate plan_cases.json from build_cases() (the amounts in `expected`
                                                  are hand-computed in this file, see each case's `why`; hashes are computed)
    python scripts/verify_plan.py --output FILE   also write {"cases": [{"name", "result"}]} for diffing another implementation

CASE FORMAT (data/verification/plan_cases.json, `cases[]`). Field names are the contract's (section 8.3).
  name, why          label and the hand calculation
  op                 "build" (P2 gates, P4 decision, P5-P9 sizes, P10, hashes) or "check" (P10 only, on the given `legs`)
  reason             "band" | "calendar" | "contribution"   (which plan the gateway is asked for; the day on which a rule
                     fires and the composite January/July restore are not modeled, the case says which plan is wanted)
  variant            "full" | "sellsOnly" | "buysOnly"
  target             Target: assets[{symbol, weightBp, lowerBp?, upperBp?}] ascending by symbol, rule, cooldownHours
  snapshot           Snapshot (contract fields). `openOrders` is the list read after; `openOrdersBefore` (top level of the
                     case) is the list read before
  config             now, ruleVersion, slipBp, feeReserveUsd, maxQuoteAgeSec, maxSpreadSec, maxReconcileAgeSec, leadMin, caps
  state              reconcileOk, reconcileAt, halted
  contributionUsd    optional, GET /contribution?usd= preview: the amount replaces P6 (and the money limit) for a contribution case
  legs, funded       check only: the plan's legs (contract Leg fields) and its `funded` flag
  expected           the result below
RESULT (`build`): blocked (a SET of codes, compare without order), triggered, [if triggered: reason, variant, funded,
  shortUsd, legs[Leg], cutoffAt, targetHash, snapshotHash, holdingsHash, planHash, invariantViolations (set of "a".."f", "i" for a leg outside the target, and "partial"), capExceeded]. `check` returns invariantViolations and capExceeded only.
  Amounts are canonical decimal strings (no exponent, no trailing zeros, "0" for zero), quantities integers.
  Leg order: BUY legs by symbol ascending, then SELL legs by symbol ascending, legNo 1..n (P9). A leg's `refPriceAt` is the
  quote's `quoteAt`.

READING: marks places where the contract still leaves a choice. The list is in the S6 hand-over note to the conductor.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from fractions import Fraction
from math import ceil, floor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CASES_PATH = ROOT / "data" / "verification" / "plan_cases.json"

MU = 10 ** 6  # 1 USD = 10^6 micro-dollars (µ)
TICK = Fraction(1, 100)  # P8 (assumption A12)
DECIMAL_KEYS = {"priceUsd", "closeUsd", "usdBuyingPower", "krwBuyingPower", "avgPriceUsd", "fxUsdKrw", "commissionRate"}
BLOCK_CODES = ["MARKET_CLOSED", "PAST_CUTOFF", "STALE_QUOTE", "SNAPSHOT_INCONSISTENT", "OPEN_ORDERS_PRESENT",
               "RECONCILE_STALE", "OWNER_HALT", "UNCLASSIFIED_RESPONSE", "CONFIG_INVALID"]
DECIMAL_RE = re.compile(r"^\d+(\.\d+)?$")


class Undefined(ValueError):
    """The contract text does not define the answer for this input."""


def F(x) -> Fraction:
    if isinstance(x, float):
        raise TypeError("float is not allowed in plan inputs")
    return Fraction(str(x))


def floor_mu(x: Fraction) -> Fraction:
    return Fraction(floor(x * MU), MU)


def ceil_tick(x: Fraction) -> Fraction:
    return Fraction(ceil(x / TICK)) * TICK


def floor_tick(x: Fraction) -> Fraction:
    return Fraction(floor(x / TICK)) * TICK


def canon(x) -> str:
    """Canonical decimal string (8.3): no exponent or '+', no trailing zeros, integers without a point, "0" for zero."""
    f = x if isinstance(x, Fraction) else F(x)
    sign = "-" if f < 0 else ""
    f = abs(f)
    for k in range(0, 40):
        scaled = f * 10 ** k
        if scaled.denominator == 1:
            digits = str(scaled.numerator).rjust(k + 1, "0")
            s = digits[: len(digits) - k] + ("." + digits[len(digits) - k:] if k else "")
            if "." in s:
                s = s.rstrip("0").rstrip(".")
            return "0" if s == "0" else sign + s
    raise Undefined("not a terminating decimal")


def ts(s: str) -> datetime:
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)


def ts_str(d: datetime) -> str:
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + f"{d.microsecond // 1000:03d}Z"


# --- hashes (8.3) ------------------------------------------------------------------------------------------------

def jcs(obj) -> bytes:
    # RFC 8785 for the value types used here (strings, integers, arrays, objects; no floats).
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def obj_hash(domain: str, obj) -> str:
    return hashlib.sha256(domain.encode() + b"\x00" + jcs(obj)).hexdigest()


def canon_decimals(x):
    if isinstance(x, dict):
        return {k: (canon(v) if k in DECIMAL_KEYS and isinstance(v, str) else canon_decimals(v)) for k, v in x.items()}
    if isinstance(x, list):
        return [canon_decimals(v) for v in x]
    return x


def snapshot_hash(snap: dict) -> str:
    s = canon_decimals(snap)
    for key, sk in (("quotes", "symbol"), ("prevClose", "symbol"), ("holdings", "symbol"), ("openOrders", "orderId")):
        s[key] = sorted(s[key], key=lambda r: r[sk])
    return obj_hash("pbl/snapshot/v1", s)


def holdings_hash(snap: dict) -> str:
    rows = sorted(({"symbol": h["symbol"], "qty": h["qty"]} for h in snap["holdings"] if h["qty"] > 0),
                  key=lambda r: r["symbol"])
    return obj_hash("pbl/snapshot/v1", rows)


def target_hash(target: dict) -> str:
    # READING: assets are hashed in the given order (the contract sorts only the snapshot arrays); cases list them ascending.
    return obj_hash("pbl/target/v1", target)


# --- P2 ---------------------------------------------------------------------------------------------------------

def fee_rate_ppm(snap: dict):
    r = snap.get("commissionRate")
    if not isinstance(r, str) or not DECIMAL_RE.match(r):
        return None
    return ceil(F(r) * MU)


def gates(case: dict) -> set[str]:
    snap, cfg, st = case["snapshot"], case["config"], case["state"]
    now = ts(cfg["now"])
    out: set[str] = set()
    if any(ch.isdigit() for a in case["target"]["assets"] for ch in a["symbol"]):
        # T1, P2: a KRX code has a digit in it, a US ticker has none; no other block code is judged
        return {"CONFIG_INVALID"} | ({"OWNER_HALT"} if st.get("halted") else set())
    slip = cfg["slipBp"]
    reserve = cfg.get("feeReserveUsd", "0")
    if not isinstance(slip, int) or isinstance(slip, bool) or not 0 <= slip <= 1000 \
            or not DECIMAL_RE.match(str(reserve)):
        out.add("CONFIG_INVALID")
    if fee_rate_ppm(snap) is None:
        out.add("UNCLASSIFIED_RESPONSE")
    if F(snap["cash"]["usdBuyingPower"]) < 0:
        out.add("UNCLASSIFIED_RESPONSE")  # READING: no code of its own; handled like an unusable commissionRate
    market_open = snap["session"]["state"] == "OPEN"
    if not market_open:
        out.add("MARKET_CLOSED")  # S12 DA5: a closed market gives this one code and no cutoff judgement
    # READING: ages are measured against config.now (the check time), not snapshot.takenAt.
    # READING: UNKNOWN orders are modeled as state.halted (UNKNOWN_ORDER is a halt); M7 may need its own input.
    cutoff = ts(snap["session"]["closeAt"]) - timedelta(minutes=cfg["leadMin"])  # P3
    if market_open and not now < cutoff:  # READING: the plan needs now strictly before cutoff
        out.add("PAST_CUTOFF")
    symbols = {a["symbol"] for a in case["target"]["assets"]}  # READING: "plan symbols" = target symbols
    for q in snap["quotes"]:
        if q["symbol"] not in symbols:
            continue
        # null quoteAt cannot prove freshness; READING: age exactly maxQuoteAgeSec still passes ("안에")
        if q.get("quoteAt") is None or now - ts(q["quoteAt"]) > timedelta(seconds=cfg["maxQuoteAgeSec"]):
            out.add("STALE_QUOTE")
    parts = [ts(v) for v in snap["parts"].values()]
    if max(parts) - min(parts) > timedelta(seconds=cfg["maxSpreadSec"]):
        out.add("SNAPSHOT_INCONSISTENT")
    before = sorted(o["orderId"] for o in case["openOrdersBefore"])
    after = sorted(o["orderId"] for o in snap["openOrders"])
    if before != after:
        out.add("SNAPSHOT_INCONSISTENT")
    if any(o["symbol"] in symbols for o in snap["openOrders"]):
        out.add("OPEN_ORDERS_PRESENT")
    # READING: a not-OK reconcile is reported as RECONCILE_STALE (the contract names only the age code for P2)
    if not st["reconcileOk"] or now - ts(st["reconcileAt"]) > timedelta(seconds=cfg["maxReconcileAgeSec"]):
        out.add("RECONCILE_STALE")
    if st.get("halted"):
        out.add("OWNER_HALT")
    return out


# --- shared quantities (P4, P6) ---------------------------------------------------------------------------------

class Ctx:
    """Exact quantities every later step needs, computed once from a case."""

    def __init__(self, case: dict):
        snap, cfg = case["snapshot"], case["config"]
        self.case = case
        self.assets = sorted(case["target"]["assets"], key=lambda a: a["symbol"])
        self.syms = [a["symbol"] for a in self.assets]
        self.ref = {q["symbol"]: F(q["priceUsd"]) for q in snap["quotes"]}
        self.ref_at = {q["symbol"]: q["quoteAt"] for q in snap["quotes"]}
        self.prev = {q["symbol"]: F(q["closeUsd"]) for q in snap["prevClose"]}
        self.qty = {h["symbol"]: h["qty"] for h in snap["holdings"]}
        self.sellable = {h["symbol"]: h["sellableQty"] for h in snap["holdings"]}
        self.p6 = max(Fraction(0), F(snap["cash"]["usdBuyingPower"]) - F(cfg.get("feeReserveUsd", "0")))  # P6
        if "contributionUsd" in case:  # GET /contribution?usd= preview: the requested amount stands in for P6 (READING)
            self.p6 = F(case["contributionUsd"])
        self.ppm = fee_rate_ppm(snap)
        slip = Fraction(cfg["slipBp"], 10000)
        self.buy_limit = {s: ceil_tick(self.ref[s] * (1 + slip)) for s in self.syms}  # P8
        self.sell_limit = {s: floor_tick(self.ref[s] * (1 - slip)) for s in self.syms}
        # READING: target holdings only (out-of-target holdings are left out of every total)
        self.val = {s: self.qty.get(s, 0) * self.ref[s] for s in self.syms}  # refPrice value
        self.t0 = sum(self.val.values(), Fraction(0)) + self.p6  # T0 (P4)
        self.rule = case["target"]["rule"]

    def band(self, a: dict, v: Fraction, V: Fraction) -> bool:
        """P4 judgement formula: is asset `a` with value v out of the band when the denominator is V (strict, exact)."""
        bp = self.rule.get("bandBp")
        if bp is None:
            raise Undefined("band formula needs a band or composite rule")
        w = a["weightBp"]
        up = a.get("upperBp")
        lo = a.get("lowerBp")
        above = 10000 * v > up * V if up is not None else 10000 * v - w * V > bp * V
        below = 10000 * v < lo * V if lo is not None else w * V - 10000 * v > bp * V
        return above or below

    def pushed_out(self, a: dict, after: Fraction) -> bool:
        """P10(f): in range before the plan, out of range after it (T0, refPrice values). The lower limit is an amount floored to µ."""
        if self.band(a, self.val[a["symbol"]], self.t0) or not self.band(a, after, self.t0):
            return False
        lo = a["lowerBp"] if a.get("lowerBp") is not None else a["weightBp"] - self.rule["bandBp"]
        return after != floor_mu(self.t0 * lo / 10000)

    def breached(self) -> set[str]:
        V = sum((self.qty.get(s, 0) * self.prev[s] for s in self.syms), Fraction(0))  # prevClose value, no cash
        if V == 0:
            raise Undefined("zero prevClose value")
        return {a["symbol"] for a in self.assets if self.band(a, self.qty.get(a["symbol"], 0) * self.prev[a["symbol"]], V)}

    def has_formula(self) -> bool:
        return self.rule["kind"] in ("band", "composite")

    def is_partial(self) -> bool:
        return self.case["reason"] == "band" and self.rule.get("policy") == "partial"


def fee_of(notional: Fraction, ppm: int) -> Fraction:
    """P8: ceil(notional * ppm / 10^6) in µ, returned in USD."""
    return Fraction(ceil(notional * ppm), MU)


# --- targets and sizes (P4, P5, P7, P8) -------------------------------------------------------------------------

def target_amounts(ctx: Ctx) -> dict[str, Fraction]:
    case = ctx.case
    if case["reason"] == "contribution":
        return shortfall_targets(ctx)
    amt = {a["symbol"]: floor_mu(ctx.t0 * a["weightBp"] / 10000) for a in ctx.assets}
    if ctx.is_partial():
        br = ctx.breached()
        rest = [s for s in ctx.syms if s not in br]
        base = sum((ctx.val[s] for s in rest), Fraction(0))
        if base != 0:
            pool = ctx.t0 - sum((amt[s] for s in br), Fraction(0))
            # READING: breached symbols use their (µ-floored) full target; the rest share what is left by refPrice value
            for s in rest:
                amt[s] = floor_mu(pool * ctx.val[s] / base)
    return amt


def contribution_n(ctx: Ctx) -> Fraction:
    # N = floor(C / (1 + feeRatePpm/10^6)) - 10µ * number of target symbols, in µ, C = P6
    return floor_mu(ctx.p6 / (1 + Fraction(ctx.ppm, MU))) - Fraction(10, MU) * len(ctx.syms)


def shortfall_targets(ctx: Ctx) -> dict[str, Fraction]:
    n = contribution_n(ctx)
    t = {a["symbol"]: Fraction(a["weightBp"], 10000) for a in ctx.assets}
    order = sorted(ctx.syms, key=lambda s: (ctx.val[s] / t[s], s))
    mu = None
    for k in range(1, len(order) + 1):
        head = order[:k]
        cand = (n + sum((ctx.val[s] for s in head), Fraction(0))) / sum((t[s] for s in head), Fraction(0))
        if k == len(order) or cand <= ctx.val[order[k]] / t[order[k]]:
            mu = cand
            break
    # Decision (S12 DA4): mu stays an exact rational; only mu*t_a is floored to µ, once.
    return {s: floor_mu(mu * t[s]) for s in ctx.syms}


def size_legs(ctx: Ctx):
    case = ctx.case
    variant = case["variant"]
    amt = target_amounts(ctx)
    diff = {s: amt[s] - ctx.val[s] for s in ctx.syms}
    if case["reason"] == "contribution":
        diff = {s: max(Fraction(0), d) for s, d in diff.items()}
    q_sell, q_buy = {}, {}
    if variant != "buysOnly":
        for s in ctx.syms:
            if diff[s] < 0:
                n = min(floor(-diff[s] / ctx.ref[s]), ctx.qty.get(s, 0), ctx.sellable.get(s, 0))  # P5
                if n > 0 and ctx.sell_limit[s] > 0:  # P8: a sell limit of 0 makes no sell leg
                    q_sell[s] = n
    if variant != "sellsOnly":
        for s in ctx.syms:
            if diff[s] > 0:
                q_buy[s] = floor(diff[s] / ctx.buy_limit[s])  # P7 step 1

    def cost(s, q):  # estNotional + estFee of a buy leg of q shares
        notional = q * ctx.buy_limit[s]
        return notional + fee_of(notional, ctx.ppm)

    def need():
        return sum((cost(s, q) for s, q in q_buy.items()), Fraction(0))

    def breaks_f(s):
        """P7 step 3: would one more share of `s` make the plan violate P10(f)?"""
        if not ctx.has_formula():
            return False
        after = dict(ctx.val)
        for t, q in q_buy.items():
            after[t] += q * ctx.ref[t]
        for t, q in q_sell.items():
            after[t] -= q * ctx.ref[t]
        after[s] += ctx.ref[s]
        return any(ctx.pushed_out(a, after[a["symbol"]]) for a in ctx.assets)

    funded = need() <= ctx.p6
    short = Fraction(0)
    if not funded:
        short = Fraction(ceil((need() - ctx.p6) * 100), 100)  # P9: round up to the cent
    elif variant != "sellsOnly":
        # P7 steps 2-3 (only when funded): one share at a time, largest remaining shortfall first (refPrice basis)
        while True:
            def rem(s):
                return diff[s] - q_buy.get(s, 0) * ctx.ref[s]
            added = False
            for s in sorted((s for s in ctx.syms if diff[s] > 0), key=lambda s: (-rem(s), s)):
                if rem(s) * 2 <= ctx.ref[s]:  # one more share would not reduce the deviation
                    continue
                trial = need() - cost(s, q_buy.get(s, 0)) + cost(s, q_buy.get(s, 0) + 1)
                if trial <= ctx.p6 and not breaks_f(s):
                    q_buy[s] = q_buy.get(s, 0) + 1
                    added = True
                    break
            if not added:
                break
    legs = []
    for side, qs, limit in (("BUY", q_buy, ctx.buy_limit), ("SELL", q_sell, ctx.sell_limit)):
        for s in sorted(qs):
            if qs[s] <= 0:
                continue
            notional = qs[s] * limit[s]
            legs.append({"symbol": s, "side": side, "qty": qs[s], "orderType": "LIMIT", "timeInForce": "CLS",
                         "limitPriceUsd": canon(limit[s]), "refPriceUsd": canon(ctx.ref[s]),
                         "refPriceAt": ctx.ref_at[s], "estNotionalUsd": canon(notional),
                         "estFeeUsd": canon(fee_of(notional, ctx.ppm))})
    for i, l in enumerate(legs, 1):
        l["legNo"] = i
    return legs, funded, short


# --- P10 --------------------------------------------------------------------------------------------------------

def invariants(ctx: Ctx, legs: list[dict], funded: bool) -> tuple[list[str], bool]:
    cfg = ctx.case["config"]
    bad: set[str] = set()
    if any(l["qty"] <= 0 for l in legs):  # (a)
        bad.add("a")
    for l in legs:  # (b)
        if l["side"] == "SELL" and l["qty"] > min(ctx.qty.get(l["symbol"], 0), ctx.sellable.get(l["symbol"], 0)):
            bad.add("b")
    if funded:  # (c): buy notional + buy fee, sells excluded
        total = sum((F(l["estNotionalUsd"]) + F(l["estFeeUsd"]) for l in legs if l["side"] == "BUY"), Fraction(0))
        if total > ctx.p6:
            bad.add("c")
    if any(l["symbol"] not in ctx.syms for l in legs):  # S12 DA5: a leg outside the target; P10(i)
        bad.add("i")
    if {l["symbol"] for l in legs if l["side"] == "SELL"} & {l["symbol"] for l in legs if l["side"] == "BUY"}:  # (d)
        bad.add("d")
    after = dict(ctx.val)
    for l in legs:
        if l["symbol"] in after:  # a leg outside the target is not valued
            after[l["symbol"]] += (1 if l["side"] == "BUY" else -1) * l["qty"] * ctx.ref[l["symbol"]]
    if ctx.is_partial():  # instead of (e)(f)
        amt = target_amounts(ctx)
        for l in legs:
            s = l["symbol"]
            if s not in ctx.val:
                continue  # already reported as "i" (P10(i))
            sign = 1 if l["side"] == "BUY" else -1
            moved = ctx.val[s] + sign * l["qty"] * ctx.ref[s]
            if sign * (amt[s] - ctx.val[s]) < 0:
                bad.add("partial")  # moves away from the arrival amount
            elif sign * (amt[s] - moved) < 0 and -sign * (amt[s] - moved) >= ctx.ref[s]:
                bad.add("partial")  # overshoots by one share or more
    else:
        # fixed denominator T0 for both weights (READING: weights are over target symbols' refPrice value)
        dev_b = sum((abs(ctx.val[a["symbol"]] / ctx.t0 - Fraction(a["weightBp"], 10000)) for a in ctx.assets), Fraction(0))
        dev_a = sum((abs(after[a["symbol"]] / ctx.t0 - Fraction(a["weightBp"], 10000)) for a in ctx.assets), Fraction(0))
        if dev_a > dev_b:  # (e)
            bad.add("e")
        if ctx.has_formula() and any(ctx.pushed_out(a, after[a["symbol"]]) for a in ctx.assets):  # (f)
            bad.add("f")
    caps = cfg.get("caps") or {}
    over = False  # (g) display only in M6; READING: a cap equal to the value is allowed; notional = sum of estNotionalUsd
    if "maxLegs" in caps and len(legs) > caps["maxLegs"]:
        over = True
    if "maxNotionalUsd" in caps and sum((F(l["estNotionalUsd"]) for l in legs), Fraction(0)) > F(caps["maxNotionalUsd"]):
        over = True
    return sorted(bad), over


# --- driver -----------------------------------------------------------------------------------------------------

def canon_decimals_caps(caps: dict) -> dict:
    return {k: (canon(v) if k == "maxNotionalUsd" else v) for k, v in caps.items()}


def run_case(case: dict) -> dict:
    if case["op"] == "check":
        ctx = Ctx(case)
        bad, over = invariants(ctx, case["legs"], case["funded"])
        return {"invariantViolations": bad, "capExceeded": over}
    blocked = gates(case)
    if blocked:
        return {"blocked": sorted(blocked)}
    ctx = Ctx(case)
    reason, variant = case["reason"], case["variant"]
    if reason == "band":
        if variant == "buysOnly":
            raise Undefined("band plans are full or sellsOnly")
        if not ctx.breached():
            return {"blocked": [], "triggered": False}
    elif reason == "contribution":
        if variant != "buysOnly":
            raise Undefined("contribution plans are buysOnly")
        if contribution_n(ctx) <= 0:
            return {"blocked": [], "triggered": False}
    legs, funded, short = size_legs(ctx)
    if not legs or (reason == "contribution" and not any(l["side"] == "BUY" for l in legs)):
        return {"blocked": [], "triggered": False}  # READING: a plan without legs (or a contribution without a buy) is not made
    bad, over = invariants(ctx, legs, funded)
    snap, cfg = case["snapshot"], case["config"]
    cutoff = ts_str(ts(snap["session"]["closeAt"]) - timedelta(minutes=cfg["leadMin"]))
    t_hash, s_hash, h_hash = target_hash(case["target"]), snapshot_hash(snap), holdings_hash(snap)
    p_hash = obj_hash("pbl/plan/v1", {
        "ruleVersion": cfg["ruleVersion"], "targetHash": t_hash, "snapshotHash": s_hash, "holdingsHash": h_hash,
        "reason": reason, "variant": variant, "legs": legs, "caps": canon_decimals_caps(cfg.get("caps") or {}),
        "cutoffAt": cutoff})
    return {"blocked": [], "triggered": True, "reason": reason, "variant": variant, "funded": funded,
            "shortUsd": canon(short), "legs": legs, "cutoffAt": cutoff, "targetHash": t_hash, "snapshotHash": s_hash,
            "holdingsHash": h_hash, "planHash": p_hash, "invariantViolations": bad, "capExceeded": over}


def run_all(cases: list[dict]) -> list[dict]:
    return [{"name": c["name"], "result": run_case(c)} for c in cases]


def normalize(result: dict) -> dict:
    """Result with the set-valued fields sorted, for comparison."""
    r = dict(result)
    for k in ("blocked", "invariantViolations"):
        if k in r:
            r[k] = sorted(r[k])
    return r


# --- vectors (hand-computed) -----------------------------------------------------------------------------------

Q = "2026-03-10T16:59:30.000Z"


def base_case(name: str, bp: str = "500.00", rate: str = "0.0001") -> dict:
    """Quotes AAA 100 / BBB 50 / CCC 200, holdings 60 / 30 / 10 (values 6000 / 1500 / 2000), targets 50 / 30 / 20 %."""
    return {
        "name": name, "op": "build", "reason": "band", "variant": "full",
        "target": {"assets": [
            {"symbol": "AAA", "weightBp": 5000, "lowerBp": 4000, "upperBp": 6000},
            {"symbol": "BBB", "weightBp": 3000, "lowerBp": 2000, "upperBp": 4000},
            {"symbol": "CCC", "weightBp": 2000, "lowerBp": 1000, "upperBp": 3000}],
            "rule": {"kind": "band", "bandBp": 500, "policy": "full"}, "cooldownHours": 72},
        "snapshot": {
            "takenAt": "2026-03-10T16:59:40.000Z", "tradingDate": "2026-03-10",
            "session": {"state": "OPEN", "closeAt": "2026-03-10T20:00:00.000Z", "cutoffAt": "2026-03-10T19:00:00.000Z"},
            "holdings": [{"symbol": "AAA", "qty": 60, "sellableQty": 60},
                         {"symbol": "BBB", "qty": 30, "sellableQty": 30},
                         {"symbol": "CCC", "qty": 10, "sellableQty": 10}],
            "cash": {"usdBuyingPower": bp, "krwBuyingPower": "0"},
            "openOrders": [],
            "quotes": [{"symbol": "AAA", "priceUsd": "100.00", "quoteAt": Q},
                       {"symbol": "BBB", "priceUsd": "50.00", "quoteAt": Q},
                       {"symbol": "CCC", "priceUsd": "200.00", "quoteAt": Q}],
            "prevClose": [{"symbol": "AAA", "closeUsd": "100.00"}, {"symbol": "BBB", "closeUsd": "50.00"},
                          {"symbol": "CCC", "closeUsd": "200.00"}],
            "fxUsdKrw": "1300.50", "commissionRate": rate,
            "parts": {"holdings": "2026-03-10T16:59:36.000Z", "cash": "2026-03-10T16:59:38.000Z",
                      "quotes": "2026-03-10T16:59:40.000Z"}},
        "openOrdersBefore": [],
        "config": {"now": "2026-03-10T17:00:00.000Z", "ruleVersion": "1", "slipBp": 100, "feeReserveUsd": "0.00",
                   "maxQuoteAgeSec": 60, "maxSpreadSec": 20, "maxReconcileAgeSec": 600, "leadMin": 60},
        "state": {"reconcileOk": True, "reconcileAt": "2026-03-10T16:55:00.000Z", "halted": False},
    }


def leg(no, sym, side, qty, limit, ref, notional, fee):
    return {"legNo": no, "symbol": sym, "side": side, "qty": qty, "orderType": "LIMIT", "timeInForce": "CLS",
            "limitPriceUsd": limit, "refPriceUsd": ref, "refPriceAt": Q, "estNotionalUsd": notional, "estFeeUsd": fee}


def plan(case, funded, short, legs, violations=(), over=False, variant=None, reason=None):
    """Expected build result; the amounts are the hand-computed ones, the hashes come from the hash functions."""
    snap, cfg = case["snapshot"], case["config"]
    cutoff = "2026-03-10T19:00:00.000Z"
    variant = variant or case["variant"]
    reason = reason or case["reason"]
    t, s, h = target_hash(case["target"]), snapshot_hash(snap), holdings_hash(snap)
    p = obj_hash("pbl/plan/v1", {"ruleVersion": cfg["ruleVersion"], "targetHash": t, "snapshotHash": s,
                                 "holdingsHash": h, "reason": reason, "variant": variant, "legs": legs,
                                 "caps": canon_decimals_caps(cfg.get("caps") or {}), "cutoffAt": cutoff})
    return {"blocked": [], "triggered": True, "reason": reason, "variant": variant, "funded": funded, "shortUsd": short,
            "legs": legs, "cutoffAt": cutoff, "targetHash": t, "snapshotHash": s, "holdingsHash": h, "planHash": p,
            "invariantViolations": list(violations), "capExceeded": over}


# Unfunded base (BP 500, rate 0.0001 -> 100 ppm). T0 = 6000 + 1500 + 2000 + 500 = 10000; targets 5000 / 3000 / 2000.
#   diffs AAA -1000, BBB +1500, CCC 0. SELL AAA floor(1000/100) = 10 at floorTick(99) = 99 (notional 990, fee 990*100 µ = 0.099).
#   BBB limit ceilTick(50.5) = 50.5: floor(1500/50.5) = 29 (1464.5; 30 would be 1515), fee 1464.5*100 µ = 0.14645.
#   Step 1 need 1464.5 + 0.14645 = 1464.64645 > P6 500: funded=false, shortUsd = ceil-cent(964.64645) = 964.65.
#   Band: prevClose value 9500, AAA 6000/9500 -> 10000*6000 = 6.0e7 > 6000*9500 = 5.7e7 (upper bound) -> breach.
U_LEGS = [leg(1, "BBB", "BUY", 29, "50.5", "50", "1464.5", "0.14645"),
          leg(2, "AAA", "SELL", 10, "99", "100", "990", "0.099")]


def build_cases() -> list[dict]:
    cases = []

    def add(case, expected, why):
        case["expected"] = expected
        case["why"] = why
        cases.append(case)

    c = base_case("full_unfunded_sell_and_buy")
    add(c, plan(c, False, "964.65", U_LEGS),
        "See the comment above U_LEGS. P10: (e) T0 = 10000, before AAA .6 BBB .15 CCC .2 -> deviation .1+.15+0 = .25; after AAA 50 -> "
        ".5, BBB 59 -> 2950 -> .295, CCC .2: .005 < .25. (f): AAA 6000 bp sits exactly on its upper bound (in range, strict), after "
        "5000 bp in range; BBB was out of range before. (c) is not applied (funded=false). Legs: buy first (legNo 1), then sell.")

    c = base_case("sells_only_companion")
    c["variant"] = "sellsOnly"
    add(c, plan(c, True, "0", [leg(1, "AAA", "SELL", 10, "99", "100", "990", "0.099")]),
        "The full plan's sell leg alone, numbered from 1 (P9). Need 0, so funded=true and shortUsd 0. (e) after AAA 5000: AAA 0, "
        "BBB .15, CCC 0 -> .15 <= .25.")

    c = base_case("out_of_target_holding_is_left_out")
    c["snapshot"]["holdings"].append({"symbol": "ZZZ", "qty": 7, "sellableQty": 7})
    add(c, plan(c, False, "964.65", U_LEGS),
        "ZZZ (not in the target) is left out of V, T0 and the legs: same legs as the unfunded base. holdingsHash includes ZZZ "
        "(positive quantity), so the hashes differ.")

    c = base_case("sell_limited_by_sellable")
    c["snapshot"]["holdings"][0]["sellableQty"] = 6
    add(c, plan(c, False, "964.65", [U_LEGS[0], leg(2, "AAA", "SELL", 6, "99", "100", "594", "0.0594")]),
        "P5: min(floor(1000/100) = 10, holding 60, sellable 6) = 6. 594 * 100 µ = 0.0594. The buy side is unchanged.")

    c = base_case("reserve_exceeds_buying_power", rate="0")
    c["snapshot"]["cash"]["usdBuyingPower"] = "100.00"
    c["config"]["feeReserveUsd"] = "500.00"
    add(c, plan(c, False, "1313", [leg(1, "BBB", "BUY", 26, "50.5", "50", "1313", "0"),
                                   leg(2, "AAA", "SELL", 12, "99", "100", "1188", "0")]),
        "P6 = max(0, 100 - 500) = 0, T0 = 9500, targets 4750 / 2850 / 1900, diffs AAA -1250, BBB +1350, CCC -100 (sell floor(0.5) = 0). "
        "SELL AAA 12 at 99 = 1188; BUY BBB floor(1350/50.5) = 26 (1313). Need 1313 > 0: shortUsd 1313. Rate 0: fees 0. After: AAA 4800, "
        "BBB 2800, CCC 2000 (/9500): .0053+.0053+.0105 = .0211 < .2842.")

    # P7 step 2 and 3, funded full. Holdings 40 / 20 / 10, BP 3000, T0 = 4000 + 1000 + 2000 + 3000 = 10000, targets 5000 / 3000 / 2000,
    # diffs AAA +1000, BBB +2000, CCC 0. Limits AAA 101, BBB 50.5. Step 1: AAA floor(1000/101) = 9 (909), BBB floor(2000/50.5) = 39 (1969.5).
    # Shortfalls in refPrice terms: AAA 1000 - 900 = 100, BBB 2000 - 1950 = 50.
    def funded_base(name, rate):
        f = base_case(name, bp="3000.00", rate=rate)
        f["snapshot"]["holdings"] = [{"symbol": "AAA", "qty": 40, "sellableQty": 40},
                                     {"symbol": "BBB", "qty": 20, "sellableQty": 20},
                                     {"symbol": "CCC", "qty": 10, "sellableQty": 10}]
        return f

    c = funded_base("funded_full_step2_skips_a_candidate", "0.01")
    add(c, plan(c, True, "0", [leg(1, "AAA", "BUY", 9, "101", "100", "909", "9.09"),
                               leg(2, "BBB", "BUY", 40, "50.5", "50", "2020", "20.2")]),
        "Rate 0.01 -> 10000 ppm (1%). Step 1: 909 + 9.09 + 1969.5 + 19.695 = 2907.285 <= 3000, funded. Step 2: AAA (shortfall 100, 100 > 50) "
        "would make 1010 + 10.1 + 1969.5 + 19.695 = 3009.295 > 3000: skip. BBB (50 > 25): 2020 + 20.2 + 909 + 9.09 = 2958.29 <= 3000: add. "
        "Then AAA 3060.3 > 3000 and BBB has no shortfall left: stop. (e): after AAA 49 -> .49, BBB 60 -> .3: .01 < .3.")

    c = funded_base("funded_full_step2_adds_by_shortfall", "0")
    add(c, plan(c, True, "0", [leg(1, "AAA", "BUY", 10, "101", "100", "1010", "0"),
                               leg(2, "BBB", "BUY", 39, "50.5", "50", "1969.5", "0")]),
        "Same holdings, rate 0. Step 1 need 909 + 1969.5 = 2878.5 <= 3000. Step 2: AAA first (shortfall 100): 1010 + 1969.5 = 2979.5 <= 3000, "
        "add. Then BBB (shortfall 50 > 25): +50.5 = 3030 > 3000, skip. Stop with 20.5 left.")

    c = funded_base("calendar_reason_no_band_test", "0")
    c["reason"] = "calendar"
    c["target"]["rule"] = {"kind": "calendar", "period": "quarterly"}
    add(c, plan(c, True, "0", [leg(1, "AAA", "BUY", 10, "101", "100", "1010", "0"),
                               leg(2, "BBB", "BUY", 39, "50.5", "50", "1969.5", "0")]),
        "Calendar reason with a calendar rule: no band test and no (f) (the rule has no judgement formula). Same sizes as the previous case.")

    # Band boundary: all prices 100, targets 50 / 30 / 20 %, bandBp 1000, no bounds, BP 0.
    def edge(name, hold):
        e = base_case(name, bp="0")
        e["target"]["assets"] = [{"symbol": "AAA", "weightBp": 5000}, {"symbol": "BBB", "weightBp": 3000},
                                 {"symbol": "CCC", "weightBp": 2000}]
        e["target"]["rule"] = {"kind": "band", "bandBp": 1000, "policy": "full"}
        e["snapshot"]["holdings"] = [{"symbol": s, "qty": q, "sellableQty": q} for s, q in zip(("AAA", "BBB", "CCC"), hold)]
        for q in e["snapshot"]["quotes"]:
            q["priceUsd"] = "100"
        for q in e["snapshot"]["prevClose"]:
            q["closeUsd"] = "100"
        return e

    c = edge("band_exact_boundary_is_not_a_breach", (60, 30, 10))
    add(c, {"blocked": [], "triggered": False},
        "V = 10000. AAA: 10000*6000 - 5000*10000 = 1.0e7, band 1000*10000 = 1.0e7: equal, not above. CCC: 2000*10000 - 10000*1000 = 1.0e7: "
        "equal, not above. BBB on target. No breach, no plan.")

    c = edge("band_just_over_the_boundary", (61, 30, 9))
    add(c, plan(c, False, "1010.11", [leg(1, "CCC", "BUY", 10, "101", "100", "1010", "0.101"),
                                      leg(2, "AAA", "SELL", 11, "99", "100", "1089", "0.1089")]),
        "V = 10000. AAA: 10000*6100 - 5000*10000 = 1.1e7 > 1.0e7: breach. T0 = 10000 (P6 0): diffs AAA -1100, CCC +1100. SELL AAA 11 at 99 "
        "(1089, fee 1089*100 µ = 0.1089). BUY CCC floor(1100/101) = 10 (1010, fee 0.101). Need 1010.101 > 0: shortUsd ceil-cent = 1010.11. "
        "(f) (no bounds): AAA and CCC were out of the band before; BBB stays on target.")

    # P4: the band test uses prevClose, the sizes use the quote.
    c = base_case("band_uses_prevclose_not_quote")
    c["snapshot"]["holdings"][1]["qty"] = 50
    c["snapshot"]["quotes"][0]["priceUsd"] = "120.00"
    add(c, {"blocked": [], "triggered": False},
        "Holdings 60 / 50 / 10. prevClose (100 / 50 / 200) value 10500: AAA 5714, BBB 2381, CCC 1905 bp, all inside their bounds. At the quote 120 "
        "AAA would be 7200/11700 = 6154 bp (a breach), but the test uses prevClose: no plan.")

    c = base_case("band_breach_on_prevclose_sizes_on_quote")
    c["snapshot"]["holdings"][1]["qty"] = 50
    c["snapshot"]["prevClose"][0]["closeUsd"] = "120.00"
    add(c, plan(c, False, "257.58", [leg(1, "BBB", "BUY", 15, "50.5", "50", "757.5", "0.07575"),
                                     leg(2, "AAA", "SELL", 5, "99", "100", "495", "0.0495")]),
        "prevClose value 7200 + 2500 + 2000 = 11700: AAA 6154 bp > 6000: breach. Sizes use the quote: T0 = 6000 + 2500 + 2000 + 500 = 11000, "
        "targets 5500 / 3300 / 2200, diffs AAA -500, BBB +800, CCC +200. SELL AAA 5 at 99. BUY BBB floor(800/50.5) = 15 (757.5). CCC: "
        "floor(200/202) = 0. Need 757.5 + 0.07575 - 500 = 257.57575 -> 257.58.")

    # P8 ticks (33.33 * 0.99 = 32.9967 floors to 32.99; 24.50 * 1.01 = 24.745 ceils to 24.75) and the reserve in P6.
    c = base_case("tick_rounding_and_reserve", bp="1600.00", rate="0")
    c["target"]["assets"] = [{"symbol": "XXX", "weightBp": 5000}, {"symbol": "YYY", "weightBp": 5000}]
    c["config"]["feeReserveUsd"] = "20.00"
    c["snapshot"]["holdings"] = [{"symbol": "XXX", "qty": 120, "sellableQty": 120}, {"symbol": "YYY", "qty": 40, "sellableQty": 40}]
    c["snapshot"]["quotes"] = [{"symbol": "XXX", "priceUsd": "33.33", "quoteAt": Q}, {"symbol": "YYY", "priceUsd": "24.50", "quoteAt": Q}]
    c["snapshot"]["prevClose"] = [{"symbol": "XXX", "closeUsd": "33.33"}, {"symbol": "YYY", "closeUsd": "24.50"}]
    add(c, plan(c, False, "697", [leg(1, "YYY", "BUY", 92, "24.75", "24.5", "2277", "0"),
                                  leg(2, "XXX", "SELL", 21, "32.99", "33.33", "692.79", "0")]),
        "P6 = 1600 - 20 = 1580. Values XXX 3999.6, YYY 980: T0 = 6559.6, each target 3279.8. XXX diff -719.8: floor(719.8/33.33) = 21; sell limit "
        "floorTick(33.33*0.99 = 32.9967) = 32.99 (nearest would give 33.00), notional 692.79. YYY diff +2299.8: limit ceilTick(24.745) = 24.75 "
        "(half-even would give 24.74), floor(2299.8/24.75) = 92 (2277). Need 2277 > 1580: short 697. XXX is 80% of the prevClose value: breach.")

    # Partial. All prices 100, holdings 50 / 30 / 20, targets 40 / 30 / 30 %, bandBp 500 partial, BP 400.
    def partial_case(name):
        p = base_case(name, bp="400.00", rate="0")
        p["target"]["assets"] = [{"symbol": "AAA", "weightBp": 4000}, {"symbol": "BBB", "weightBp": 3000},
                                 {"symbol": "CCC", "weightBp": 3000}]
        p["target"]["rule"] = {"kind": "band", "bandBp": 500, "policy": "partial"}
        p["snapshot"]["holdings"] = [{"symbol": s, "qty": q, "sellableQty": q} for s, q in zip(("AAA", "BBB", "CCC"), (50, 30, 20))]
        for q in p["snapshot"]["quotes"]:
            q["priceUsd"] = "100"
        for q in p["snapshot"]["prevClose"]:
            q["closeUsd"] = "100"
        return p

    c = partial_case("partial_policy_arrival_amounts")
    add(c, plan(c, False, "812", [leg(1, "BBB", "BUY", 1, "101", "100", "101", "0"),
                                  leg(2, "CCC", "BUY", 11, "101", "100", "1111", "0"),
                                  leg(3, "AAA", "SELL", 8, "99", "100", "792", "0")]),
        "V = 10000. AAA: 10000*5000 - 4000*10000 = 1.0e7 > 500*10000: breach (above). CCC: 3000*10000 - 10000*2000 = 1.0e7 > 5.0e6: breach "
        "(below). BBB on target. T0 = 10400: AAA 4160, CCC 3120; BBB gets 10400 - 4160 - 3120 = 3120 (the only non-breached symbol). Diffs AAA -840, "
        "CCC +1120, BBB +120. SELL AAA floor(8.4) = 8. BUY CCC floor(1120/101) = 11 (1111). BUY BBB floor(120/101) = 1 (101). Need 1212 > 400: "
        "short 812. P10 partial: CCC 2000 -> 3100 <= 3120, BBB 3000 -> 3100 <= 3120, AAA 5000 -> 4200 (arrival 4160, overshoot none).")

    # Contribution (shortfall). Holdings AAA 10@100, BBB 20@50, CCC 3@200 (values 1000 / 1000 / 600, H = 2600), rate 0, BP 1000.
    def contribution(name, bp):
        k = base_case(name, bp=bp, rate="0")
        k["reason"], k["variant"] = "contribution", "buysOnly"
        k["target"]["rule"] = {"kind": "none"}
        k["snapshot"]["holdings"] = [{"symbol": "AAA", "qty": 10, "sellableQty": 10}, {"symbol": "BBB", "qty": 20, "sellableQty": 20},
                                     {"symbol": "CCC", "qty": 3, "sellableQty": 3}]
        return k

    k = contribution("contribution_shortfall_water_fill", "1000.00")
    add(k, plan(k, True, "0", [leg(1, "AAA", "BUY", 7, "101", "100", "707", "0"),
                               leg(2, "BBB", "BUY", 1, "50.5", "50", "50.5", "0"),
                               leg(3, "CCC", "BUY", 1, "202", "200", "202", "0")]),
        "N = 1000 - 10µ*3 = 999.99997. Ratios h/t: AAA 2000, CCC 3000, BBB 3333.33. Level mu: k=1 gives 3999.99994 > 3000, k=2 gives 3714.29 > "
        "3333.33, k=3 gives (N + 2600)/1 = 3599.99997. Targets mu*t: AAA 1799.999985, BBB 1079.999991, CCC 719.999994 (all exact in µ). buy_a = "
        "target - h: 799.999985, 79.999991, 119.999994. Step 1: AAA floor(799.99/101) = 7, BBB floor(79.99/50.5) = 1, CCC floor(119.99/202) = 0; "
        "need 757.5 <= 1000. Step 2: CCC shortfall 119.999994 (2x > 200): +202 = 959.5 ok; then AAA 1060.5 > 1000 and BBB 1010 > 1000 skip. "
        "T0 = 3600, rule none so no (f); (e) .2778 -> .0583.")

    k = contribution("contribution_n_not_positive_makes_no_plan", "0.00003")
    add(k, {"blocked": [], "triggered": False}, "C = 0.00003 (30µ): N = 30µ - 10µ*3 = 0 <= 0, no contribution plan.")

    # Non-round commission rate: ceil(0.00012345 * 10^6) = ceil(123.45) = 124 ppm (rounding would give 123).
    c = base_case("fee_rate_ceil_to_ppm", rate="0.00012345")
    add(c, plan(c, False, "964.69", [leg(1, "BBB", "BUY", 29, "50.5", "50", "1464.5", "0.181598"),
                                     leg(2, "AAA", "SELL", 10, "99", "100", "990", "0.12276")]),
        "Same sizes as the unfunded base. ppm = 124: BBB fee 1464.5 * 124 µ = 181598 µ = 0.181598; AAA fee 990 * 124 = 122760 µ = 0.12276. "
        "Need 1464.5 + 0.181598 = 1464.681598 - 500 = 964.681598 -> 964.69.")

    # Micro-dollar buying power: T0 = 10000.000007, AAA target 5000.0000035 -> 5000.000003 (µ floor).
    c = base_case("micro_dollar_buying_power_floors_targets", bp="500.000007", rate="0")
    add(c, plan(c, False, "964.5", [leg(1, "BBB", "BUY", 29, "50.5", "50", "1464.5", "0"),
                                    leg(2, "AAA", "SELL", 9, "99", "100", "891", "0")]),
        "P6 = 500.000007, T0 = 10000.000007. Targets (µ floor): AAA 5000.000003, BBB 3000.000002, CCC 2000.000001. AAA diff -999.999997: "
        "floor(9.99999997) = 9 shares (not 10). BBB diff 1500.000002: floor(29.7) = 29 (1464.5). CCC diff +0.000001: no share. "
        "Short = ceil-cent(1464.5 - 500.000007 = 964.499993) = 964.5.")

    # Partial with two non-breached symbols: holdings 46 / 26 / 28 at 100, targets 40 / 30 / 30, bandBp 500, BP 400.
    c = partial_case("partial_two_non_breached_pro_rata")
    c["snapshot"]["holdings"] = [{"symbol": s, "qty": q, "sellableQty": q} for s, q in zip(("AAA", "BBB", "CCC"), (46, 26, 28))]
    add(c, plan(c, False, "408", [leg(1, "BBB", "BUY", 4, "101", "100", "404", "0"), leg(2, "CCC", "BUY", 4, "101", "100", "404", "0"),
                                  leg(3, "AAA", "SELL", 4, "99", "100", "396", "0")]),
        "V = 10000. AAA: 10000*4600 - 4000*10000 = 6.0e6 > 5.0e6: breach. BBB: 3000*10000 - 10000*2600 = 4.0e6, CCC: 2.0e6: not breached. "
        "T0 = 10400: AAA 4160; pool = 10400 - 4160 = 6240 split 2600 : 2800: BBB 6240*2600/5400 = 3004.444444.. -> 3004.444444, CCC "
        "3235.555555.. -> 3235.555555. Diffs AAA -440, BBB +404.444444, CCC +435.555555. SELL AAA floor(4.4) = 4 (396). BUY BBB "
        "floor(404.44/101) = 4 (404), CCC floor(435.56/101) = 4 (404). Need 808 > 400: short 408.")

    # Explicit caps change the plan hash (caps are part of it).
    c = base_case("caps_in_the_plan_hash")
    c["config"]["caps"] = {"maxLegs": 5, "maxNotionalUsd": "3000.00"}
    add(c, plan(c, False, "964.65", U_LEGS),
        "Same plan as the unfunded base with caps {maxLegs 5, maxNotionalUsd 3000}: 2 legs, 2454.5 notional, inside. The caps enter planHash "
        "(maxNotionalUsd in canonical form \"3000\").")

    # P2 boundaries that pass ----
    def boundary(name, mutate, why):
        b = base_case(name)
        mutate(b)
        add(b, plan(b, False, "964.65", U_LEGS), why)

    boundary("pass_quote_age_exactly_60s", lambda b: b["config"].update(now="2026-03-10T17:00:30.000Z"),
             "READING: quoteAt 16:59:30, now 17:00:30: age exactly 60s still passes. The plan equals the unfunded base.")
    boundary("pass_reconcile_age_exactly_600s", lambda b: b["state"].update(reconcileAt="2026-03-10T16:50:00.000Z"),
             "READING: reconcile 600s before now still passes.")
    boundary("pass_parts_spread_exactly_20s", lambda b: b["snapshot"]["parts"].update(holdings="2026-03-10T16:59:20.000Z"),
             "READING: parts 20s apart (16:59:20 to 16:59:40) still pass.")

    # P7 step 3 range guard: AAA (upper 5100, 9 shares @100) would leave its range with one more share.
    # Holdings AAA 9@100 = 900, BBB 10@26 = 260, CCC 10@26 = 260; BP 530, rate 0; targets 50 / 25 / 25 %, bandBp 500.
    c = base_case("step3_skips_a_share_that_breaks_the_range", bp="530.00", rate="0")
    c["target"]["assets"] = [{"symbol": "AAA", "weightBp": 5000, "upperBp": 5100}, {"symbol": "BBB", "weightBp": 2500},
                             {"symbol": "CCC", "weightBp": 2500}]
    c["snapshot"]["holdings"] = [{"symbol": "AAA", "qty": 9, "sellableQty": 9}, {"symbol": "BBB", "qty": 10, "sellableQty": 10},
                                 {"symbol": "CCC", "qty": 10, "sellableQty": 10}]
    c["snapshot"]["quotes"] = [{"symbol": "AAA", "priceUsd": "100", "quoteAt": Q}, {"symbol": "BBB", "priceUsd": "26", "quoteAt": Q},
                               {"symbol": "CCC", "priceUsd": "26", "quoteAt": Q}]
    c["snapshot"]["prevClose"] = [{"symbol": "AAA", "closeUsd": "100"}, {"symbol": "BBB", "closeUsd": "26"},
                                  {"symbol": "CCC", "closeUsd": "26"}]
    add(c, plan(c, True, "0", [leg(1, "BBB", "BUY", 9, "26.26", "26", "236.34", "0"), leg(2, "CCC", "BUY", 9, "26.26", "26", "236.34", "0")]),
        "Band: prevClose value 1420, AAA 900: 10000*900 = 9.0e6 > 5100*1420 = 7.242e6 (upper): breach. P6 = 530, T0 = 1950, targets AAA 975, "
        "BBB 487.5, CCC 487.5; diffs +75, +227.5, +227.5. Limits AAA 101, BBB/CCC ceilTick(26.26) = 26.26. Step 1: AAA floor(75/101) = 0, BBB/CCC "
        "floor(227.5/26.26) = 8 (210.08 each), need 420.16 <= 530, funded. Step 2 by shortfall (refPrice): AAA 75, BBB/CCC 227.5 - 208 = 19.5. AAA +1 "
        "fits the money (521.16 <= 530) and reduces the deviation (75 > 50), but AAA would be 1000/1950 = 5128 bp > 5100 while it is in range "
        "before (900/1950 = 4615 bp; lower side: 5000*1950 - 9.0e6 = 0.75e6 <= 500*1950): P10(f), skip. BBB +1 -> 446.42, CCC +1 -> 472.68. "
        "Then BBB/CCC have no shortfall left (-6.5) and AAA no longer fits (573.68). Without the guard AAA 1 would come first. (e): after "
        "BBB/CCC 494 each: .0385 + .0033 + .0033 < .2718.")

    # A sell limit of 0 makes no sell leg: DDD at 0.01 with 1% slip, floorTick(0.0099) = 0.00.
    c = base_case("zero_sell_limit_makes_no_sell_leg", bp="0", rate="0")
    c["target"]["assets"] = [{"symbol": "AAA", "weightBp": 5000}, {"symbol": "DDD", "weightBp": 5000}]
    c["snapshot"]["holdings"] = [{"symbol": "AAA", "qty": 50, "sellableQty": 50}, {"symbol": "DDD", "qty": 700000, "sellableQty": 700000}]
    c["snapshot"]["quotes"] = [{"symbol": "AAA", "priceUsd": "100", "quoteAt": Q}, {"symbol": "DDD", "priceUsd": "0.01", "quoteAt": Q}]
    c["snapshot"]["prevClose"] = [{"symbol": "AAA", "closeUsd": "100"}, {"symbol": "DDD", "closeUsd": "0.01"}]
    add(c, plan(c, False, "909", [leg(1, "AAA", "BUY", 9, "101", "100", "909", "0")]),
        "Values AAA 5000, DDD 7000, T0 = 12000 (P6 0), targets 6000 / 6000. Band (no bounds, bandBp 500): AAA 6000*12000 - 5.0e7 = 2.2e7 > "
        "6.0e6: breach. DDD diff -1000 would sell floor(1000/0.01) = 100000 shares, but the sell limit floorTick(0.01*0.99 = 0.0099) = 0 so no "
        "sell leg. AAA diff +1000: floor(1000/101) = 9 (909) > P6 0: unfunded, short 909.")

    c = base_case("fee_rate_seven_decimals", rate="0.0001001")
    add(c, plan(c, False, "964.65", [leg(1, "BBB", "BUY", 29, "50.5", "50", "1464.5", "0.147915"),
                                     leg(2, "AAA", "SELL", 10, "99", "100", "990", "0.09999")]),
        "ppm = ceil(0.0001001 * 10^6) = 101. BBB fee 1464.5 * 101 = 147914.5 µ, rounded up to 147915 µ = 0.147915. AAA fee 990 * 101 = "
        "99990 µ = 0.09999. Need 1464.647915 - 500 = 964.647915 -> 964.65.")

    # Contribution with an overweight symbol left out (k < n): AAA 40@100 (4000), BBB 10@50 (500), CCC 5@200 (1000), rate 0.
    # Ratios h/t: BBB 1666.67, CCC 5000, AAA 8000. Only BBB is below the level: mu = (N + 500)/0.3.
    def overweight(name, bp, extra=None):
        k = base_case(name, bp=bp, rate="0")
        k["reason"], k["variant"] = "contribution", "buysOnly"
        k["target"]["rule"] = {"kind": "none"}
        k["snapshot"]["holdings"] = [{"symbol": "AAA", "qty": 40, "sellableQty": 40}, {"symbol": "BBB", "qty": 10, "sellableQty": 10},
                                     {"symbol": "CCC", "qty": 5, "sellableQty": 5}]
        if extra:
            k.update(extra)
        return k

    why_over = ("C = 555.50003: N = 555.50003 - 30µ = 555.5. Ratios h/t: BBB 500/0.3 = 1666.67, CCC 5000, AAA 8000. k=1: mu = (555.5 + 500)/0.3 = "
                "3518.3333.. (not a whole number of µ) <= 5000, so only BBB is filled. Target BBB = mu*0.3 = 1055.5 exactly, buy_BBB = 555.5; CCC "
                "and AAA targets (703.67, 1759.17) are below their holdings, no buy. Step 1: floor(555.5/50.5) = 11 (555.5). With mu floored first "
                "(3518.333333) the BBB target would be 1055.499999 and only 10 shares: the decision is one floor, on the exact mu. Step 2: BBB shortfall "
                "555.5 - 550 = 5.5 is not above 25; stop. T0 = 5500 + 555.50003. (e): .4128 -> .3220.")
    k = overweight("contribution_overweight_excluded_exact_mu", "555.50003")
    add(k, plan(k, True, "0", [leg(1, "BBB", "BUY", 11, "50.5", "50", "555.5", "0")]), why_over)
    k = overweight("contribution_preview_amount_replaces_buying_power", "5000.00", {"contributionUsd": "555.50003"})
    add(k, plan(k, True, "0", [leg(1, "BBB", "BUY", 11, "50.5", "50", "555.5", "0")]),
        "GET /contribution?usd= : C = the requested 555.50003 instead of P6 (buying power 5000 is ignored). Same sizes as the previous case. "
        "READING: the requested amount is also the money limit of P7 and the P6 inside T0.")
    k = overweight("contribution_preview_amount_above_buying_power", "100.00", {"contributionUsd": "555.50003"})
    add(k, plan(k, True, "0", [leg(1, "BBB", "BUY", 11, "50.5", "50", "555.5", "0")]),
        "Preview with usd 555.50003 and buying power only 100: the requested amount is the money limit and the P6 inside T0, so the plan is "
        "funded (555.5 <= 555.50003) and equals the previous cases. A reading that keeps P6 = 100 would be unfunded (short 455.5).")
    k = overweight("contribution_fee_reserve_cuts_the_budget", "656.50003")
    k["config"]["feeReserveUsd"] = "101.00"
    add(k, plan(k, True, "0", [leg(1, "BBB", "BUY", 11, "50.5", "50", "555.5", "0")]),
        "P6 = 656.50003 - 101 = 555.50003: the reserve cuts the budget to the previous case's amount, so the same plan.")

    gate_n = [  # S12 DA5 boundaries
        ("block_negative_buying_power", lambda g: g["snapshot"]["cash"].update(usdBuyingPower="-1.00"), ["UNCLASSIFIED_RESPONSE"],
         "A negative usdBuyingPower is not a usable broker value: no plan. READING: UNCLASSIFIED_RESPONSE (like an unusable commissionRate)."),
    ]

    # P2 gates ------------------------------------------------------------------------------------------------
    def gate(name, mutate, codes, why):
        g = base_case(name)
        mutate(g)
        add(g, {"blocked": sorted(codes)}, why)

    gate("block_market_closed", lambda g: g["snapshot"]["session"].update(state="CLOSED"), ["MARKET_CLOSED"],
         "Session state is not OPEN.")
    def closed_late(g):
        g["snapshot"]["session"]["state"] = "CLOSED"
        g["config"]["now"] = "2026-03-10T19:30:00.000Z"
        for q in g["snapshot"]["quotes"]:
            q["quoteAt"] = "2026-03-10T19:29:30.000Z"
        g["state"]["reconcileAt"] = "2026-03-10T19:25:00.000Z"
        g["snapshot"]["takenAt"] = "2026-03-10T19:29:40.000Z"
        g["snapshot"]["parts"] = {"holdings": "2026-03-10T19:29:36.000Z", "cash": "2026-03-10T19:29:38.000Z",
                                  "quotes": "2026-03-10T19:29:40.000Z"}
    gate("block_closed_market_gives_only_market_closed", closed_late, ["MARKET_CLOSED"],
         "CLOSED and past the cutoff (19:30Z > 19:00Z): only MARKET_CLOSED, no PAST_CUTOFF (S12 DA5).")
    for nm, fn, cd, why in gate_n:
        gate(nm, fn, cd, why)
    gate("block_market_pre", lambda g: g["snapshot"]["session"].update(state="PRE"), ["MARKET_CLOSED"],
         "Session state PRE (also POST) is not OPEN.")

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
    gate("block_null_quote_time", lambda g: g["snapshot"]["quotes"][1].update(quoteAt=None), ["STALE_QUOTE"],
         "A null quoteAt cannot prove freshness (A13).")
    gate("block_parts_spread_21s", lambda g: g["snapshot"]["parts"].update(holdings="2026-03-10T16:59:19.000Z"),
         ["SNAPSHOT_INCONSISTENT"], "Parts read 21s apart (16:59:19 to 16:59:40) > maxSpreadSec 20.")
    gate("block_open_orders_changed", lambda g: g["snapshot"].update(openOrders=[{"orderId": "o-9", "symbol": "ZZZ"}]),
         ["SNAPSHOT_INCONSISTENT"], "The open order list differs between the two reads; ZZZ is not a plan symbol.")

    def open_on_plan_symbol(g):
        g["openOrdersBefore"] = [{"orderId": "o-1", "symbol": "BBB"}]
        g["snapshot"]["openOrders"] = [{"orderId": "o-1", "symbol": "BBB"}]
    gate("block_open_order_on_plan_symbol", open_on_plan_symbol, ["OPEN_ORDERS_PRESENT"],
         "The same open order in both reads, on BBB which is in the target.")
    gate("block_reconcile_601s", lambda g: g["state"].update(reconcileAt="2026-03-10T16:49:59.000Z"),
         ["RECONCILE_STALE"], "Reconcile 601s before now (> 600).")
    gate("block_reconcile_not_ok", lambda g: g["state"].update(reconcileOk=False), ["RECONCILE_STALE"],
         "READING: a not-OK reconcile is reported as RECONCILE_STALE (the contract names only the age code for P2).")
    gate("block_owner_halt", lambda g: g["state"].update(halted=True), ["OWNER_HALT"], "Halted.")
    gate("block_commission_rate_missing", lambda g: g["snapshot"].pop("commissionRate"), ["UNCLASSIFIED_RESPONSE"],
         "P8: no commissionRate -> UNCLASSIFIED_RESPONSE.")
    gate("block_commission_rate_negative", lambda g: g["snapshot"].update(commissionRate="-0.001"), ["UNCLASSIFIED_RESPONSE"],
         "P8: a negative commissionRate is not a number >= 0.")
    gate("block_commission_rate_not_a_number", lambda g: g["snapshot"].update(commissionRate="abc"), ["UNCLASSIFIED_RESPONSE"],
         "P8: a non-numeric commissionRate.")
    gate("block_slip_out_of_range", lambda g: g["config"].update(slipBp=1001), ["CONFIG_INVALID"], "P8: slipBp must be 0..1000.")
    gate("block_fee_reserve_negative", lambda g: g["config"].update(feeReserveUsd="-1"), ["CONFIG_INVALID"],
         "P8: feeReserveUsd must be a decimal >= 0.")

    def korean_symbol(g):
        g["target"]["assets"][0]["symbol"] = "005930"
        for key in ("holdings", "quotes", "prevClose"):
            g["snapshot"][key][0]["symbol"] = "005930"
    gate("block_korean_symbol_in_target", korean_symbol, ["CONFIG_INVALID"],
         "T1, P2: 005930 is a KRX code, so the target gives no plan. Everything else about the case is fresh.")

    def korean_symbol_stale(g):
        korean_symbol(g)
        g["snapshot"]["quotes"][0]["quoteAt"] = "2026-03-10T06:30:00.000Z"
    gate("block_korean_symbol_stale_quote", korean_symbol_stale, ["CONFIG_INVALID"],
         "P2: the Korean quote is from the Korean close; STALE_QUOTE is not judged beside CONFIG_INVALID.")

    # P10 check cases: unfunded base data (T0 = 10000, P6 = 500) -------------------------------------------------
    def chk(name, legs, funded, expected, why, mutate=None):
        k2 = base_case(name)
        k2["op"] = "check"
        k2["legs"] = legs
        k2["funded"] = funded
        if mutate:
            mutate(k2)
        add(k2, expected, why)

    ok = {"invariantViolations": [], "capExceeded": False}
    chk("check_good_plan_unfunded", U_LEGS, False, ok, "The unfunded base plan; (c) is not applied to an unfunded plan.")
    chk("check_c_funded_flag_with_too_much_buying", U_LEGS, True, {"invariantViolations": ["c"], "capExceeded": False},
        "The same legs claimed funded: 1464.5 + 0.14645 > P6 500.")
    chk("check_a_zero_qty", [leg(1, "AAA", "SELL", 0, "99", "100", "0", "0")], False,
        {"invariantViolations": ["a"], "capExceeded": False}, "Quantity 0. Nothing moves, so (e) holds.")
    chk("check_b_over_sellable", [leg(1, "AAA", "SELL", 10, "99", "100", "990", "0.099")], False,
        {"invariantViolations": ["b"], "capExceeded": False},
        "Sellable 5 < 10. After AAA 5000: deviation .15 <= .25, and AAA stays in range.",
        mutate=lambda k2: k2["snapshot"]["holdings"][0].update(sellableQty=5))
    chk("check_d_same_symbol_both_sides",
        [leg(1, "AAA", "BUY", 1, "101", "100", "101", "0.0101"), leg(2, "AAA", "SELL", 10, "99", "100", "990", "0.099")], True,
        {"invariantViolations": ["d"], "capExceeded": False},
        "AAA bought and sold. After AAA 51 -> .51: deviation .01 + .15 = .16 <= .25; AAA 5100 bp in range; buy 101.0101 <= 500.")
    chk("check_e_deviation_grows", [leg(1, "CCC", "BUY", 2, "202", "200", "404", "0.0404")], True,
        {"invariantViolations": ["e"], "capExceeded": False},
        "CCC 12 shares -> 2400/10000: deviation .1 + .15 + .04 = .29 > .25. CCC stays in range; 404.0404 <= 500.")
    chk("check_e_and_f_sell_in_range_symbol", [leg(1, "CCC", "SELL", 6, "198", "200", "1188", "0.1188")], False,
        {"invariantViolations": ["e", "f"], "capExceeded": False},
        "CCC 2000 bp (in [1000, 3000]) sold to 4 shares = 800 bp: out of range (f); deviation .1 + .15 + .12 = .37 > .25 (e).")
    chk("check_f_only_narrow_lower_bound", [leg(1, "AAA", "SELL", 10, "99", "100", "990", "0.099")], False,
        {"invariantViolations": ["f"], "capExceeded": False},
        "AAA lowerBp raised to 5500: 6000 bp is in range before, 5000 bp after is out (f); deviation falls (.15 <= .25), so no (e).",
        mutate=lambda k2: k2["target"]["assets"][0].update(lowerBp=5500))
    chk("check_i_leg_outside_the_target", [leg(1, "ZZZ", "BUY", 1, "10", "10", "10", "0")], False,
        {"invariantViolations": ["i"], "capExceeded": False},
        "A leg for ZZZ, which is not a target symbol (S12 DA5). P10(i). Nothing else moves.")
    chk("check_g_cap_legs_exceeded", U_LEGS, False, {"invariantViolations": [], "capExceeded": True},
        "2 legs > maxLegs 1: display only in M6.", mutate=lambda k2: k2["config"].update(caps={"maxLegs": 1}))
    chk("check_g_cap_notional_exceeded", U_LEGS, False, {"invariantViolations": [], "capExceeded": True},
        "1464.5 + 990 = 2454.5 > 2454.49.", mutate=lambda k2: k2["config"].update(caps={"maxNotionalUsd": "2454.49"}))
    chk("check_g_cap_equal_is_allowed", U_LEGS, False, ok, "READING: equal to the cap passes (2 legs, 2454.5).",
        mutate=lambda k2: k2["config"].update(caps={"maxLegs": 2, "maxNotionalUsd": "2454.50"}))

    # P10(f) and the µ floor of the destination (#199). Weights 33.33 / 33.33 / 33.34, AAA 101@10.1856, BBB 40@20, CCC 8@100,
    # P6 427.24, 100 ppm. T0 = 1028.7456 + 800 + 800 + 427.24 = 3055.9856.
    #   T0 * .3333 = 1018.56000048 -> 1018.56 (AAA, BBB); T0 * .3334 = 1018.86559904 -> 1018.865599 (CCC).
    #   AAA -10.1856: SELL 1 at floorTick(10.083744) = 10.08, fee 0.001008; after it 100 * 10.1856 = 1018.56, the destination.
    #   BBB +218.56: floor(218.56 / 20.2) = 10; CCC +218.865599: floor(218.865599 / 101) = 2. Need 202.0202 + 202.0202 = 404.0404.
    #   Step 2: CCC 18.87 short (not above 50), BBB 18.56 short (above 10): BBB 11 = 222.2 + 0.02222. Need 424.24242 <= 427.24.
    #   Then BBB is over and CCC still under half a share: stop.
    def landing(name, band_bp, limits, bp="427.24"):
        k3 = base_case(name, bp=bp)
        k3["target"]["assets"] = [{"symbol": "AAA", "weightBp": 3333, **limits}, {"symbol": "BBB", "weightBp": 3333},
                                  {"symbol": "CCC", "weightBp": 3334}]
        k3["target"]["rule"]["bandBp"] = band_bp
        held = {"AAA": (101, "10.1856"), "BBB": (40, "20.00"), "CCC": (8, "100.00")}
        k3["snapshot"]["holdings"] = [{"symbol": s, "qty": n, "sellableQty": n} for s, (n, _) in held.items()]
        k3["snapshot"]["quotes"] = [{"symbol": s, "priceUsd": p, "quoteAt": Q} for s, (_, p) in held.items()]
        k3["snapshot"]["prevClose"] = [{"symbol": s, "closeUsd": p} for s, (_, p) in held.items()]
        return k3

    land = [leg(1, "BBB", "BUY", 11, "20.2", "20", "222.2", "0.02222"), leg(2, "CCC", "BUY", 2, "101", "100", "202", "0.0202"),
            leg(3, "AAA", "SELL", 1, "10.08", "10.1856", "10.08", "0.001008")]
    k = landing("sell_lands_on_lower_limit_equal_to_target", 500, {"lowerBp": 3333})
    add(k, plan(k, True, "0", land),
        "See the comment above. Judgement: AAA 1028.7456 / 2628.7456 = 39.1% > 38.33%. (f): AAA 33.66% is in range before; after, 1018.56 "
        "equals its lower limit floored to µ (the exact limit is 1018.56000048), so it stays in range.")
    k = landing("sell_lands_on_zero_band_below_target", 0, {"upperBp": 5000})
    add(k, plan(k, True, "0", land),
        "The same plan with no lower limit and bandBp 0: the range below AAA is target - 0. BBB and CCC are out of range before the plan.")
    k = landing("check_f_one_micro_below_the_floored_lower_limit", 500, {"lowerBp": 3333}, bp="427.240002")
    k["op"], k["legs"], k["funded"] = "check", land, True
    add(k, {"invariantViolations": ["f"], "capExceeded": False},
        "T0 = 3055.985602: AAA's limit is 1018.5600011466, floored 1018.560001, and AAA ends at 1018.56, 1 µ below it. BBB and CCC move "
        "closer to their targets, so no (e).")

    def pchk(name, legs, expected, why):
        p = partial_case(name)
        p["op"], p["legs"], p["funded"] = "check", legs, False
        add(p, expected, why)

    pchk("check_partial_good", [leg(1, "BBB", "BUY", 1, "101", "100", "101", "0"), leg(2, "CCC", "BUY", 11, "101", "100", "1111", "0"),
                                leg(3, "AAA", "SELL", 8, "99", "100", "792", "0")], ok,
         "The partial plan from partial_policy_arrival_amounts: every leg moves toward its arrival amount, none overshoots a share.")
    pchk("check_partial_overshoot", [leg(1, "AAA", "SELL", 10, "99", "100", "990", "0")],
         {"invariantViolations": ["partial"], "capExceeded": False},
         "AAA 5000 -> 4000 with arrival 4160: passes it by 160 >= one share (100).")
    pchk("check_partial_wrong_direction", [leg(1, "AAA", "BUY", 1, "101", "100", "101", "0")],
         {"invariantViolations": ["partial"], "capExceeded": False},
         "AAA must go down (arrival 4160 < 5000), a buy moves away from it.")
    return cases


def write_cases() -> None:
    doc = {
        "format": "pbl-plan-cases/v2",
        "note": ("Synthetic values only; every amount in `expected` is hand-computed (see each case's `why`); hashes are computed with "
                 "the verifier's own SHA-256/JCS code. The input and output formats are described in the header of "
                 "scripts/verify_plan.py. blocked and invariantViolations are sets."),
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
    bad = [(c["name"], o["result"], c["expected"]) for c, o in zip(cases, out)
           if normalize(o["result"]) != normalize(c["expected"])]
    for name, got, exp in bad:
        print(f"MISMATCH {name}\n  got      {got}\n  expected {exp}")
    print(f"{len(cases) - len(bad)}/{len(cases)} cases match")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
