"""Tests for the independent plan verifier (scripts/verify_plan.py) and its hand-computed vectors."""
import copy
import hashlib
import json
from fractions import Fraction

import pytest

from scripts import verify_plan as vp

DOC = json.loads(vp.CASES_PATH.read_text(encoding="utf-8"))
CASES = DOC["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_vector_matches_hand_computed_expected(case):
    assert vp.normalize(vp.run_case(case)) == vp.normalize(case["expected"])


def test_committed_vectors_are_regenerable():
    assert DOC["cases"] == vp.build_cases()


def test_every_p10_letter_and_every_gate_is_covered():
    letters = {l for c in CASES for l in c["expected"].get("invariantViolations", [])}
    assert letters == set("abcdefi") | {"partial"}
    assert any(c["expected"].get("capExceeded") for c in CASES)
    gates = {code for c in CASES for code in c["expected"].get("blocked", [])}
    assert gates == set(vp.BLOCK_CODES)


def test_variants_and_reasons_are_covered():
    built = [c["expected"] for c in CASES if c["expected"].get("triggered")]
    assert {(e["reason"], e["variant"]) for e in built} >= {
        ("band", "full"), ("band", "sellsOnly"), ("calendar", "full"), ("contribution", "buysOnly")}
    assert any(e["funded"] for e in built) and any(not e["funded"] for e in built)
    assert any(not c["expected"].get("triggered", True) for c in CASES if c["op"] == "build")


def test_no_float_in_vectors():
    def walk(x):
        if isinstance(x, float):
            raise AssertionError("float in vectors")
        if isinstance(x, dict):
            [walk(v) for v in x.values()]
        if isinstance(x, list):
            [walk(v) for v in x]
    walk(DOC)


def test_amounts_are_canonical_decimals():
    for c in CASES:
        e = c["expected"]
        for l in e.get("legs", []):
            for k in ("limitPriceUsd", "refPriceUsd", "estNotionalUsd", "estFeeUsd"):
                assert vp.canon(l[k]) == l[k], (c["name"], k)
        if "shortUsd" in e:
            assert vp.canon(e["shortUsd"]) == e["shortUsd"]


def test_canon():
    assert vp.canon("1363.50") == "1363.5"
    assert vp.canon("100") == "100"
    assert vp.canon("0.000") == "0"
    assert vp.canon(Fraction(14645, 100000)) == "0.14645"
    assert vp.canon("-2.50") == "-2.5"


def test_leg_numbers_follow_send_order():
    for c in CASES:
        legs = c["expected"].get("legs", [])
        assert [l["legNo"] for l in legs] == list(range(1, len(legs) + 1))
        sides = [l["side"] for l in legs]
        assert sides == sorted(sides, key=lambda s: s != "BUY")


def test_hash_domain_and_zero_byte_against_shasum_value():
    # f309ce89... was produced by `printf 'pbl/snapshot/v1\0<JCS>' | shasum -a 256`, outside this code.
    c = vp.base_case("x")
    assert vp.holdings_hash(c["snapshot"]) == "f309ce894cfdbb0c20a581e208330431601b07eaef4d46e80b390531a7d2e3fa"
    raw = b'pbl/snapshot/v1\x00[{"qty":60,"symbol":"AAA"},{"qty":30,"symbol":"BBB"},{"qty":10,"symbol":"CCC"}]'
    assert hashlib.sha256(raw).hexdigest() == vp.holdings_hash(c["snapshot"])


def test_hashes_ignore_notation_and_order_of_the_snapshot():
    a = vp.base_case("x")
    b = copy.deepcopy(a)
    b["snapshot"]["quotes"].reverse()
    b["snapshot"]["holdings"].reverse()
    b["snapshot"]["cash"]["usdBuyingPower"] = "500"  # was "500.00"
    assert vp.snapshot_hash(a["snapshot"]) == vp.snapshot_hash(b["snapshot"])
    assert vp.holdings_hash(a["snapshot"]) == vp.holdings_hash(b["snapshot"])


def test_plan_hash_changes_with_a_leg_and_not_with_time_of_creation():
    case = next(c for c in CASES if c["name"] == "full_unfunded_sell_and_buy")
    base = vp.run_case(case)["planHash"]
    other = copy.deepcopy(case)
    other["config"]["slipBp"] = 50
    assert vp.run_case(other)["planHash"] != base
    later = copy.deepcopy(case)
    later["config"]["now"] = "2026-03-10T17:00:30.000Z"
    assert later["config"]["now"] != case["config"]["now"]
    assert vp.run_case(later)["planHash"] == base


def test_float_input_rejected():
    with pytest.raises(TypeError):
        vp.F(1.5)


def test_ticks():
    assert vp.ceil_tick(Fraction("50.5001")) == Fraction("50.51")
    assert vp.floor_tick(Fraction("98.999")) == Fraction("98.99")
    assert vp.ceil_tick(Fraction("24.745")) == Fraction("24.75")


def test_band_plan_with_buys_only_variant_is_undefined():
    c = copy.deepcopy(next(x for x in CASES if x["name"] == "full_unfunded_sell_and_buy"))
    c["variant"] = "buysOnly"
    with pytest.raises(vp.Undefined):
        vp.run_case(c)


def test_synthetic_marker_no_real_data():
    assert all(c["snapshot"]["tradingDate"] == "2026-03-10" for c in CASES)
