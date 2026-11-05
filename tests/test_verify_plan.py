"""Tests for the independent plan verifier (scripts/verify_plan.py) and its hand-computed vectors."""
import json
from decimal import Decimal

import pytest

from scripts import verify_plan as vp

DOC = json.loads(vp.CASES_PATH.read_text(encoding="utf-8"))
CASES = DOC["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_vector_matches_hand_computed_expected(case):
    assert vp.run_case(case) == case["expected"]


def test_committed_vectors_are_regenerable():
    assert DOC["cases"] == vp.build_cases()


def test_every_p10_letter_and_every_gate_is_covered():
    letters = {l for c in CASES for l in c["expected"].get("invariantViolations", [])}
    assert letters == set("abcdef")
    assert any(c["expected"].get("capExceeded") for c in CASES)
    gates = {code for c in CASES for code in c["expected"].get("blocked", [])}
    assert gates == set(vp.BLOCK_ORDER)


def test_no_float_in_vectors():
    def walk(x):
        if isinstance(x, float):
            raise AssertionError("float in vectors")
        if isinstance(x, dict):
            [walk(v) for v in x.values()]
        if isinstance(x, list):
            [walk(v) for v in x]
    walk(DOC)


def test_ticks():
    assert vp.ceil_tick(Decimal("50.5001")) == Decimal("50.51")
    assert vp.floor_tick(Decimal("98.999")) == Decimal("98.99")
    assert vp.ceil_tick(Decimal("50.50")) == Decimal("50.50")


def test_float_input_rejected():
    with pytest.raises(TypeError):
        vp.D(1.5)


def test_buys_only_over_budget_is_undefined():
    c = next(x for x in vp.build_cases() if x["name"] == "buys_only_budget_limited")
    c["snapshot"]["cash"]["usdBuyingPower"] = "100.00"
    with pytest.raises(vp.Undefined):
        vp.run_case(c)


def test_synthetic_marker_no_real_data():
    assert all(c["snapshot"]["tradingDate"] == "2026-03-10" for c in CASES)
