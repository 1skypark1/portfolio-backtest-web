"""Each check catches what it is for, and the source parsers read real response shapes."""
import json
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

from pipeline.sources.base import SourceError
from pipeline.sources.fred import parse_fred_csv
from pipeline.sources.other import parse_h10, parse_ishares_distributions
from pipeline.sources.yahoo import parse_chart
from pipeline.validation import (
    Report,
    _check_fx_cpi,
    _check_gold,
    _check_peers,
    _check_risk_free,
    _check_scalar_crosschecks,
    _first_choice_last,
    check_abnormal_prices,
    check_adj_vs_dividends,
    check_duplicate_amounts,
    check_duplicates,
    check_missing_sessions,
    check_non_event_drift,
    check_return_threshold,
    check_split_boundaries,
    check_unrecorded_distribution,
    run_full_validation,
)
from tests.conftest import NOW


def frame(closes, dividends=None, adj_multiple=1.0, split=None):
    """Bars with Yahoo-form adjclose ratios (adj_return) and fund-form total returns; adj_multiple=2 applies each dividend twice."""
    n = len(closes)
    close = pd.Series(closes, dtype=float)
    dividend = pd.Series(dividends if dividends else [0.0] * n, dtype=float)
    pr = close / close.shift(1) - 1
    adj = close / (close.shift(1) - adj_multiple * dividend) - 1
    tr = (close + dividend) / close.shift(1) - 1
    return pd.DataFrame({
        "date": pd.date_range("2024-01-08", periods=n, freq="B").strftime("%Y-%m-%d"),
        "close": close, "adjclose": close, "dividend": dividend, "capital_gain": 0.0,
        "split": pd.Series(split if split else [1.0] * n, dtype=float), "tr_return": tr, "adj_return": adj, "pr_return": pr,
    })


def test_duplicates_are_caught():
    raw = frame([100, 101, 102])
    raw.loc[2, "date"] = raw.loc[1, "date"]
    assert not check_duplicates(raw)[0]
    assert check_duplicates(frame([100, 101, 102]))[0]


def test_abnormal_prices_are_caught():
    assert check_abnormal_prices(frame([100, 101, 102]))[0]
    assert not check_abnormal_prices(frame([100, -1, 102]))[0]
    assert not check_abnormal_prices(frame([100, 0, 102]))[0]
    bad = frame([100, 101, 102])
    bad.loc[1, "adjclose"] = 150
    assert not check_abnormal_prices(bad)[0]


def test_missing_sessions_are_caught():
    raw = frame([100, 101, 102])
    calendar = raw["date"].tolist()
    assert check_missing_sessions(raw, calendar)[0]
    assert not check_missing_sessions(raw.drop(index=1).reset_index(drop=True), calendar)[0]


def test_threshold_breach_fails_unless_that_day_was_reviewed():
    passed, detail = check_return_threshold(frame([100, 120, 120]), 0.1, "2000-01-01")
    assert not passed and "+20.00%" in detail
    assert check_return_threshold(frame([100, 120, 120]), 0.1, "2000-01-01", {"2024-01-09": "reviewed"})[0]


def test_threshold_fails_on_spike_and_reversal():
    passed, detail = check_return_threshold(frame([100, 130, 100, 100]), 0.1, "2000-01-01", {"2024-01-09": "only one side reviewed"})
    assert not passed and "되돌림 ['2024-01-09']" in detail


def test_double_applied_dividend_is_caught():
    closes = [100, 98, 99, 97, 98, 96, 97, 95]
    dividends = [0, 2, 0, 2, 0, 2, 0, 2]
    assert check_adj_vs_dividends(frame(closes, dividends))[0]
    passed, detail = check_adj_vs_dividends(frame(closes, dividends, adj_multiple=2.0))
    assert not passed and "불일치" in detail


def test_large_capital_gain_in_yahoo_form_is_not_a_false_alarm():
    # VDIGX on 2025-12-23: a 13% distribution, where y = D/(P-D) is well above D/P.
    assert check_adj_vs_dividends(frame([38, 33, 33.5], [0, 5.134, 0]))[0]


def test_adjustment_on_a_day_without_dividend_is_caught():
    raw = frame([100, 101, 102])
    assert check_non_event_drift(raw)[0]
    raw.loc[2, "adj_return"] += 0.01
    assert not check_non_event_drift(raw)[0]


def test_unadjusted_split_is_caught():
    adjusted = frame([50, 50.5, 51, 51.5], split=[1, 2, 1, 1])
    assert check_split_boundaries(adjusted)[0]
    unadjusted = frame([100, 50.5, 51, 51.5], split=[1, 2, 1, 1])
    assert not check_split_boundaries(unadjusted)[0]
    reverse = frame([25, 50.5, 51, 51.5], split=[1, 0.5, 1, 1])
    assert not check_split_boundaries(reverse)[0]
    assert check_split_boundaries(frame([25, 25.5, 25.2, 25.6], split=[1, 0.5, 1, 1]))[0]


def test_unrecorded_distribution_is_caught():
    raw = frame([100, 100.01, 99.72, 99.73])  # -0.29% with no dividend: an ex-day Yahoo has not recorded
    passed, detail = check_unrecorded_distribution(raw, 0.15, None, "2024-01-11")
    assert not passed and "2024-01-10" in detail
    with_dividend = frame([100, 100.01, 99.72, 99.73], [0, 0, 0.3, 0])
    assert check_unrecorded_distribution(with_dividend, 0.15, 40, "2024-01-11")[0]
    assert not check_unrecorded_distribution(with_dividend, None, 40, "2024-06-01")[0]


def test_full_validation_passes_on_the_built_project_and_notices_tampering(project):
    report = run_full_validation(project, NOW)
    assert report.passed, report.failures
    names = {c["name"] for c in report.checks}
    assert {"calendar.first_date", "calendar.no_partial_session", "riskfree.no_lookahead_recompute", "artifacts.null_preserved", "gold.cross_check_gc", "asset.VOO.splice_by_returns"} <= names

    path = project.public_data_dir / "dataset.json"
    dataset = json.loads(path.read_text(encoding="utf-8"))
    original = dataset["assets"]["SPY"]["returns"][100]
    dataset["assets"]["SPY"]["returns"][100] = None if original else 0.5
    path.write_text(json.dumps(dataset), encoding="utf-8")
    assert not run_full_validation(project, NOW).passed


def test_validation_notices_filled_null(project):
    returns_path = project.normalized_dir / "returns.parquet"
    returns = pd.read_parquet(returns_path)
    returns.loc[50, "SPY"] = np.nan
    returns.to_parquet(returns_path, index=False)
    report = run_full_validation(project, NOW)
    failed = {c["name"] for c in report.failures}
    assert "asset.SPY.coverage" in failed
    # dataset.json still has a value where normalized now has null: exactly what the check is for.
    assert "artifacts.null_preserved" in failed


def test_validation_notices_a_spliced_level(project):
    returns_path = project.normalized_dir / "returns.parquet"
    returns = pd.read_parquet(returns_path)
    i = returns.index[returns["date"] == "2010-09-10"][0]
    returns.loc[i, "VOO"] = 60.0  # what splicing VOO's price onto SPY's level would produce
    returns.to_parquet(returns_path, index=False)
    assert "asset.VOO.splice_by_returns" in {c["name"] for c in run_full_validation(project, NOW).failures}


def test_validate_script_exit_codes(project, monkeypatch, capsys):
    import scripts.validate_data as script

    monkeypatch.setattr(script, "PROJECT_ROOT", project.root)
    monkeypatch.setattr("pipeline.validation.dt", _frozen_datetime_module())
    assert script.main() == 0
    assert "[PASS] calendar.first_date" in capsys.readouterr().out
    (project.public_data_dir / "dataset.json").unlink()
    assert script.main() == 1
    assert "[FAIL] artifacts.exist" in capsys.readouterr().out
    # Nothing to validate at all is also a failure, not a crash.
    (project.normalized_dir / "returns.parquet").unlink()
    assert script.main() == 1


def _frozen_datetime_module():
    import datetime as real
    import types

    class Frozen(real.datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.astimezone(tz) if tz else NOW

    module = types.SimpleNamespace(datetime=Frozen, date=real.date, timezone=real.timezone, timedelta=real.timedelta)
    return module


# --- Parsers ---


def chart_payload():
    return {"chart": {"error": None, "result": [{
        "meta": {"exchangeTimezoneName": "America/New_York"},
        # 09:30 New York on 2024-03-14, 03-15, 03-18, with a duplicated live bar for the last day and a null close.
        "timestamp": [1710423000, 1710509400, 1710768600, 1710780000],
        "events": {
            "dividends": {"1710509400": {"amount": 1.5, "date": 1710509400}},
            "splits": {"1710768600": {"date": 1710768600, "numerator": 2.0, "denominator": 1.0}},
        },
        "indicators": {"quote": [{"close": [100.0, 99.0, 100.0, 100.5]}], "adjclose": [{"adjclose": [98.5, 99.0, 100.0, 100.5]}]},
    }]}}


def test_yahoo_parser():
    # The repeated 2024-03-18 bar is a session still in progress here: its last copy wins, and the fetch layer clips it.
    df, note = parse_chart(json.dumps(chart_payload()).encode(), "X", complete_through="2024-03-15")
    assert df["date"].tolist() == ["2024-03-14", "2024-03-15", "2024-03-18"]
    assert df["close"].tolist() == [100.0, 99.0, 100.5]
    assert df["dividend"].tolist() == [0.0, 1.5, 0.0]
    assert df["split"].tolist() == [1.0, 1.0, 2.0]
    assert np.isnan(df["adj_return"].iloc[0])
    assert df["adj_return"].iloc[1] == pytest.approx(99.0 / 98.5 - 1)
    assert "1건" in note


def test_yahoo_parser_rejects_errors_and_html():
    with pytest.raises(SourceError):
        parse_chart(b"<html>blocked</html>", "X")
    with pytest.raises(SourceError):
        parse_chart(json.dumps({"chart": {"error": {"code": "Not Found"}, "result": None}}).encode(), "X")
    with pytest.raises(SourceError):
        parse_chart(json.dumps({"chart": {"error": None, "result": [{"meta": {}}]}}).encode(), "X")


def test_fred_parser():
    df, missing = parse_fred_csv(b"observation_date,DTB3\n2024-01-02,5.25\n2024-01-03,\n2024-01-04,.\n2024-01-05,5.20\n", "DTB3")
    assert df["date"].tolist() == ["2024-01-02", "2024-01-05"]
    assert df["value"].tolist() == [5.25, 5.20]
    assert missing == 2


def test_fred_parser_rejects_a_block_page():
    with pytest.raises(SourceError):
        parse_fred_csv(b"<html><body>Access denied, please verify you are human</body></html>\n", "DTB3")


def test_h10_parser():
    body = b"\n   KOREA -- SPOT EXCHANGE RATE, WON/US$\n ------\n\n 3-Jan-00      1128.0000\n 4-Jan-00      ND\n10-Jun-11      1084.0000\n\n"
    df = parse_h10(body)
    assert df["date"].tolist() == ["2000-01-03", "2011-06-10"]
    assert df["value"].tolist() == [1128.0, 1084.0]


def test_ishares_parser():
    table = (
        '&quot;exDate&quot;:{&quot;name&quot;:&quot;exDate&quot;,&quot;value&quot;:[20261102,20261001,20210301]},'
        '&quot;totalDistribution&quot;:{&quot;name&quot;:&quot;totalDistribution&quot;,&quot;value&quot;:[&quot;0.328581&quot;,&quot;0.300547&quot;,&quot;0.000000&quot;]}'
    )
    df = parse_ishares_distributions(table.encode())
    assert df["date"].tolist() == ["2026-10-01", "2026-11-02"]  # a zero row is no distribution
    assert df["amount"].tolist() == [0.300547, 0.328581]
    with pytest.raises(SourceError):
        parse_ishares_distributions(b"<html>no table</html>")


def test_a_peer_that_could_not_be_fetched_is_reported_not_a_crash():
    series = pd.DataFrame({"date": ["2021-01-04", "2021-01-05"], "close": [1.0, 1.1], "tr_return": [None, 0.1]})
    bundle = SimpleNamespace(raw={"GLD": series}, used={"series": {}}, registry={"peerChecks": [{"series": "GLD", "peer": "GC=F", "maxAbsResidual": 0.01}]})
    report = Report()
    _check_peers(report, bundle, None)
    assert report.checks == [{"name": "peer.GLD_GC=F", "passed": True, "detail": "GC=F를 받지 못해 대조하지 못함"}]


def test_first_choice_last_is_none_when_another_source_leads():
    registry = {"series": {"CPI": {"sources": [{"symbol": "CPIAUCSL"}]}}}
    used = {"series": {"CPI": [{"role": "primary", "symbol": "CUUR0000SA0", "usedLast": "2021-01"}]}}
    assert _first_choice_last(used, registry, "CPI") is None


def _div_frame(pairs: list[tuple[str, float]]) -> pd.DataFrame:
    return pd.DataFrame({
        "date": [d for d, _ in pairs],
        "dividend": [a for _, a in pairs],
        "capital_gain": [0.0] * len(pairs),
    })


def test_duplicate_amounts_catches_non_adjacent_pattern_and_boundaries():
    # A, B, A within 20 calendar days must fail.
    raw = _div_frame([("2024-01-01", 1.0), ("2024-01-05", 2.0), ("2024-01-15", 1.0)])
    passed, detail = check_duplicate_amounts(raw)
    assert not passed and "1쌍" in detail and "2024-01-01/2024-01-15" in detail

    # Exact 20-day boundary fails; 21-day boundary passes.
    at_limit = _div_frame([("2024-01-01", 1.0), ("2024-01-10", 2.0), ("2024-01-21", 1.0)])
    assert not check_duplicate_amounts(at_limit)[0]
    past_limit = _div_frame([("2024-01-01", 1.0), ("2024-01-10", 2.0), ("2024-01-22", 1.0)])
    assert check_duplicate_amounts(past_limit)[0]

    # Amount tolerance boundary (float-exact around 1e-6):
    # abs((1.0 + 1e-6) - 1.0) is slightly below 1e-6 in float64, so also test exact 1e-6 and the next representable float above it.
    import math
    assert abs((1.0 + 1e-6) - 1.0) <= 1e-6
    within_tol = _div_frame([("2024-01-01", 1.0), ("2024-01-05", 2.0), ("2024-01-10", 1.0 + 1e-6)])
    assert not check_duplicate_amounts(within_tol)[0]
    just_above = math.nextafter(1.0 + 1e-6, math.inf)
    assert abs(just_above - 1.0) > 1e-6
    outside_tol = _div_frame([("2024-01-01", 1.0), ("2024-01-05", 2.0), ("2024-01-10", just_above)])
    assert check_duplicate_amounts(outside_tol)[0]
    # Exact 1e-6 delta using 0.0-scale comparison via 2e-6 vs 1e-6 (two tiny amounts).
    exact_eps = _div_frame([("2024-01-01", 1e-6), ("2024-01-05", 2.0), ("2024-01-10", 2e-6)])
    assert abs(2e-6 - 1e-6) == 1e-6
    assert not check_duplicate_amounts(exact_eps)[0]

    # Unsorted input still detects the non-adjacent duplicate.
    unsorted = _div_frame([("2024-01-15", 1.0), ("2024-01-05", 2.0), ("2024-01-01", 1.0)])
    assert not check_duplicate_amounts(unsorted)[0]

    # Multiple duplicates in one window are all counted (3 pairs among three 1.0 rows).
    triple = _div_frame([("2024-01-01", 1.0), ("2024-01-03", 2.0), ("2024-01-06", 1.0), ("2024-01-10", 1.0)])
    passed, detail = check_duplicate_amounts(triple)
    assert not passed and "3쌍" in detail

    # Normal distinct dividends within 20 days pass.
    distinct = _div_frame([("2024-01-01", 1.0), ("2024-01-05", 2.0), ("2024-01-10", 3.0)])
    assert check_duplicate_amounts(distinct)[0]


def _tbill_return(rate_pct: float, delta_days: int = 1, maturity: int = 91, basis: int = 360) -> float:
    price = 1 - rate_pct / 100 * maturity / basis
    return (1 / price) ** (delta_days / maturity) - 1


def _minimal_bundle(dates: list[str], scalars: dict, used_series: dict | None = None):
    return SimpleNamespace(
        dates=dates,
        scalars=scalars,
        used={"series": used_series or {}},
        gold_stale=np.zeros(len(dates), dtype=bool),
        registry={
            "maxCarrySessions": 5,
            "parameters": {"tbill": {"maturityDays": 91, "dayCountBasis": 360}},
            "series": {
                "CPI": {"explainedMissingMonths": {}},
                "GOLD": {"requiredThrough": dates[-1]},
                "USDKRW": {"sources": [{"symbol": "DEXKOUS"}], "crossChecks": [{"symbol": "KRW=X", "unit": "pct", "maxMeanAbsDiff": 1.0}]},
            },
        },
        source_label=lambda _sid: "test-source",
        primary=lambda sid: (
            [{"adapter": "gold_mirror", "symbol": "lbma_gold_daily"}] if sid == "GOLD"
            else [{"seasonallyAdjusted": True}] if sid == "CPI"
            else [{"symbol": "DEXKOUS"}]
        ),
    )


def test_riskfree_recompute_rejects_missing_prior_observation_and_future_value():
    dates = ["2024-01-02", "2024-01-03", "2024-01-04"]
    # Only a future observation exists (2024-01-10 = 5.0%); there is no observation on or before 2024-01-02 or 2024-01-03.
    rate = pd.Series([5.0], index=["2024-01-10"])
    poisoned = _tbill_return(5.0, delta_days=1)
    riskfree = pd.DataFrame({"date": dates, "return": [np.nan, poisoned, poisoned]})
    report = Report()
    _check_risk_free(report, _minimal_bundle(dates, {"TBILL3M": rate}), riskfree)
    checks = {c["name"]: c for c in report.checks}
    assert not checks["riskfree.no_lookahead_recompute"]["passed"]
    assert "불일치 2일" in checks["riskfree.no_lookahead_recompute"]["detail"]

    # Empty observation series with a stored non-NaN value must fail, not crash.
    report_empty_obs = Report()
    _check_risk_free(report_empty_obs, _minimal_bundle(dates, {"TBILL3M": pd.Series(dtype=float)}), riskfree)
    checks_empty = {c["name"]: c for c in report_empty_obs.checks}
    assert not checks_empty["riskfree.no_lookahead_recompute"]["passed"]
    assert "불일치 2일" in checks_empty["riskfree.no_lookahead_recompute"]["detail"]

    # Normal case: prior observations match stored values.
    good_rate = pd.Series([4.0, 5.0], index=["2024-01-02", "2024-01-03"])
    good_rf = pd.DataFrame({"date": dates, "return": [np.nan, _tbill_return(4.0, 1), _tbill_return(5.0, 1)]})
    report_ok = Report()
    _check_risk_free(report_ok, _minimal_bundle(dates, {"TBILL3M": good_rate}), good_rf)
    assert all(c["passed"] for c in report_ok.checks)

    # Lookahead case: using the same-day observation (5.0 on 2024-01-03) for 2024-01-03 fails.
    same_day_rf = pd.DataFrame({"date": dates, "return": [np.nan, _tbill_return(5.0, 1), _tbill_return(5.0, 1)]})
    report_same_day = Report()
    _check_risk_free(report_same_day, _minimal_bundle(dates, {"TBILL3M": good_rate}), same_day_rf)
    same_day_checks = {c["name"]: c for c in report_same_day.checks}
    assert not same_day_checks["riskfree.no_lookahead_recompute"]["passed"]
    assert "불일치 1일" in same_day_checks["riskfree.no_lookahead_recompute"]["detail"]


def test_riskfree_and_fx_cpi_all_missing_report_failure_without_crashing():
    dates = ["2024-01-02", "2024-01-03", "2024-01-04"]
    bundle = _minimal_bundle(dates, {"TBILL3M": pd.Series(dtype=float)})

    rf_report = Report()
    _check_risk_free(rf_report, bundle, pd.DataFrame({"date": dates, "return": [np.nan, np.nan, np.nan]}))
    rf_checks = {c["name"]: c for c in rf_report.checks}
    assert not rf_checks["riskfree.coverage"]["passed"]
    assert not rf_checks["riskfree.range"]["passed"]
    assert not rf_checks["riskfree.no_lookahead_recompute"]["passed"]
    assert "검산 불가" in rf_checks["riskfree.no_lookahead_recompute"]["detail"]

    fx_report = Report()
    empty_cpi = pd.DataFrame({"month": pd.Series(dtype=str), "value": pd.Series(dtype=float)})
    _check_fx_cpi(fx_report, bundle, pd.DataFrame({"date": dates, "usdkrw": [np.nan, np.nan, np.nan]}), empty_cpi)
    fx_checks = {c["name"]: c for c in fx_report.checks}
    assert not fx_checks["fx.coverage"]["passed"]
    assert not fx_checks["fx.range"]["passed"]
    assert not fx_checks["fx.continuity"]["passed"]
    assert not fx_checks["cpi.missing_months"]["passed"]
    assert not fx_checks["cpi.positive"]["passed"]
    assert fx_checks["cpi.latest_month"]["passed"]
    assert "미평가" in fx_checks["cpi.latest_month"]["detail"]
    assert not fx_report.passed

    # Single valid FX observation leaves moves all-NaN: continuity must fail without raising.
    one_fx_report = Report()
    valid_cpi = pd.DataFrame({"month": ["2024-01"], "value": [308.0]})
    _check_fx_cpi(one_fx_report, bundle, pd.DataFrame({"date": dates, "usdkrw": [1300.0, np.nan, np.nan]}), valid_cpi)
    one_fx_checks = {c["name"]: c for c in one_fx_report.checks}
    assert one_fx_checks["fx.range"]["passed"]
    assert not one_fx_checks["fx.continuity"]["passed"]
    assert one_fx_checks["cpi.missing_months"]["passed"]
    assert one_fx_checks["cpi.positive"]["passed"]


def test_gold_and_scalar_crosschecks_with_empty_intersection_do_not_crash(monkeypatch):
    dates = ["2024-01-02", "2024-01-03", "2024-01-04"]
    gold = pd.Series([2000.0, 2010.0, 2020.0], index=dates)
    fx = pd.Series([1300.0, 1305.0, 1310.0], index=dates)
    used_series = {
        "GOLD": [
            {"role": "gold_daily", "sourceKey": "yahoo", "symbol": "GC=F"},
            {"role": "gold_monthly", "sourceKey": "monthly", "symbol": "datasets_gold_monthly"},
        ],
        "USDKRW": [
            {"role": "crossCheck", "sourceKey": "yahoo", "symbol": "KRW=X"},
        ],
    }
    bundle = _minimal_bundle(dates, {"GOLD": gold, "USDKRW": fx}, used_series=used_series)
    # Disjoint dates (and distinct months for gold_monthly) so every joined frame is empty.
    disjoint = pd.DataFrame({"date": ["2010-01-04", "2010-02-05"], "value": [1000.0, 1010.0]})
    monkeypatch.setattr("pipeline.validation.read_raw", lambda *_args, **_kwargs: (disjoint, {}))
    layout = SimpleNamespace(raw_dir=None)

    gold_report = Report()
    _check_gold(gold_report, bundle, layout)
    gold_checks = {c["name"]: c for c in gold_report.checks}
    assert not gold_checks["gold.cross_check_gc"]["passed"]
    assert not gold_checks["gold.cross_check_monthly"]["passed"]

    scalar_report = Report()
    _check_scalar_crosschecks(scalar_report, bundle, layout)
    scalar_checks = {c["name"]: c for c in scalar_report.checks}
    assert not scalar_checks["xcheck.USDKRW.KRW=X"]["passed"]
