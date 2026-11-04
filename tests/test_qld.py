"""QLD synthetic: r = 2*(r_QQQ + 0.20%/252) - 1*rf - 0.95%/252, compounded daily."""
import numpy as np
import pytest

from pipeline.config import PROJECT_ROOT, load_registry
from pipeline.proxies import qld_synthetic_returns

PARAMS = load_registry(PROJECT_ROOT / "data" / "registry" / "assets.json")["parameters"]["qldSynthetic"]


def test_parameters_are_the_contract_values():
    assert (PARAMS["leverage"], PARAMS["underlyingSpreadPctPerYear"], PARAMS["financingMultiple"], PARAMS["expensePctPerYear"]) == (2, 0.20, 1, 0.95)


def test_hand_computed_value():
    # 2*(0.01 + 0.002/252) - 0.0002 - 0.0095/252 = 0.02 + 0.00001587 - 0.0002 - 0.00003770 = 0.01977817
    r = qld_synthetic_returns(np.array([0.01]), np.array([0.0002]), PARAMS)
    assert r[0] == pytest.approx(0.01977817, abs=1e-8)


def test_daily_compounding_differs_from_twice_the_annual_return():
    # Up 2%, down 2%, alternating for a year: QQQ loses a little, and the daily 2x loses about four times as much.
    r_qqq = np.array([0.02, -0.02] * 126)
    annual_qqq = np.prod(1 + r_qqq) - 1
    annual_synthetic = np.prod(1 + qld_synthetic_returns(r_qqq, np.zeros(252), PARAMS)) - 1
    assert annual_synthetic != pytest.approx(2 * annual_qqq, abs=0.01)
    assert annual_synthetic < 2 * annual_qqq - 0.05
    # In a steady rise compounding runs the other way, ahead of twice the annual return.
    r_up = np.full(252, 0.001)
    annual_up = np.prod(1 + r_up) - 1
    assert np.prod(1 + qld_synthetic_returns(r_up, np.zeros(252), PARAMS)) - 1 > 2 * annual_up + 0.05


def test_null_in_either_input_stays_null():
    r = qld_synthetic_returns(np.array([np.nan, 0.01, 0.01]), np.array([0.0, np.nan, 0.0]), PARAMS)
    assert np.isnan(r[0]) and np.isnan(r[1]) and np.isfinite(r[2])


def test_dataset_uses_the_formula_before_actual_from_and_actual_after(dataset):
    dates = dataset["dates"]
    qld = dataset["assets"]["QLD"]
    qqq, rf = dataset["assets"]["QQQ"]["returns"], dataset["riskFree"]["returns"]
    end = dates.index("2006-06-21")
    for t in (1, 100, end):
        expected = 2 * (qqq[t] + 0.002 / 252) - rf[t] - 0.0095 / 252
        assert qld["returns"][t] == pytest.approx(expected, abs=3e-8)
    assert qld["segments"][0]["level"] == "SYNTHETIC" and qld["segments"][0]["end"] == "2006-06-21"
    assert qld["segments"][1]["level"] == "ACTUAL_ETF" and qld["segments"][1]["start"] == dates[end + 1]
    # The synthetic segment pays no distributions.
    assert all(i > end for i in qld["distributions"]["i"])


def test_manifest_exposes_parameters_and_overlap_report(manifest):
    assert "0.95%/252" in manifest["assumptions"]["qldSynthetic"]["value"]
    assert "0.2%/252" in manifest["assumptions"]["qldSynthetic"]["value"]
    report = next(r for r in manifest["overlapReports"] if r["assetId"] == "QLD")
    assert report["start"] == "2006-06-22"
    assert report["days"] > 3000
    assert report["byYear"][0]["year"] == 2006
    assert {"annualizedTrackingErrorPct", "annualizedReturnGapPct", "correlation"} <= report.keys()
