"""One regression per audit finding. Each test fails on the code as it stood when the finding was raised."""
import copy
import datetime as dt
import json
import os
import shutil
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

import pipeline.run as run_module
from pipeline.config import PROJECT_ROOT, RegistryError, check_registry
from pipeline.io_utils import read_raw
from pipeline.normalize import align_etf, apply_corrections, apply_supplement, with_total_returns
from pipeline.run import run_update, update_lock
from pipeline.sources.base import SourceError
from pipeline.sources.fred import parse_fred_csv
from pipeline.sources.other import BlsAdapter
from pipeline.sources.yahoo import YahooValueAdapter, parse_chart
from pipeline.validation import (
    _check_corrections,
    check_adj_vs_dividends,
    check_distribution_cadence,
    check_duplicate_amounts,
    check_filed_distributions,
    check_non_event_drift,
    check_peer_residuals,
    check_published_returns,
    check_unrecorded_distribution,
    fiscal_window,
    index_deviation_report,
    run_full_validation,
)
from tests.conftest import NOW, FakeMarket, fake_adapters, fake_market_registry, hash_tree, new_project, read_json

quiet = lambda *_: None  # noqa: E731
UTC = dt.timezone.utc
LATER = NOW + dt.timedelta(days=1)
REAL_REGISTRY = json.loads((PROJECT_ROOT / "data" / "registry" / "assets.json").read_text(encoding="utf-8"))
REAL_RETURNS = PROJECT_ROOT / "data" / "normalized" / "returns.parquet"
PUBLISHED = json.loads((PROJECT_ROOT / "data" / "verification" / "published_returns.json").read_text(encoding="utf-8"))["assets"]
FILED = json.loads((PROJECT_ROOT / "data" / "verification" / "filed_distributions.json").read_text(encoding="utf-8"))["assets"]
needs_real_data = pytest.mark.skipif(not REAL_RETURNS.exists(), reason="data/normalized is not in git; run scripts/update_data.py")


def bars(closes, dividends=None, start="2024-01-08", **extra):
    closes = pd.Series(closes, dtype=float)
    n = len(closes)
    dividend = pd.Series(dividends if dividends else [0.0] * n, dtype=float)
    frame = pd.DataFrame({
        "date": pd.date_range(start, periods=n, freq="B").strftime("%Y-%m-%d"), "close": closes, "adjclose": closes, "dividend": dividend,
        "capital_gain": 0.0, "split": 1.0, "adj_return": closes / (closes.shift(1) - dividend) - 1, "pr_return": closes / closes.shift(1) - 1,
    })
    for key, value in extra.items():
        frame[key] = value
    return with_total_returns(frame)


def yearly(series: pd.Series) -> pd.Series:
    clean = series.dropna()
    return ((1 + clean).groupby(clean.index.astype(str).str[:4]).prod() - 1) * 100


# --- D1, C1, R1-01, D2, D3, M1, D7: wrong dividend records ---


def test_add_correction_uses_the_issuer_amount_and_leaves_the_raw_frame_alone():
    raw = bars([100.0, 99.0, 100.0])
    original = raw.copy()
    out, results = apply_corrections(raw, [{"action": "add", "date": raw["date"][1], "amount": 1.0, "source": "x", "basis": "y"}])
    assert results[0]["status"] == "applied"
    assert out.at[1, "dividend"] == 1.0 and out.at[1, "corrected"]
    assert with_total_returns(out)["tr_return"].iloc[1] == pytest.approx((99.0 + 1.0) / 100.0 - 1, abs=1e-12)
    pd.testing.assert_frame_equal(raw, original)


def test_remove_correction_deletes_a_phantom_event():
    raw = bars([100.0, 99.9, 100.0], dividends=[0, 0.089, 0])
    out, results = apply_corrections(raw, [{"action": "remove", "date": raw["date"][1], "amount": 0.089, "source": "x", "basis": "y"}])
    assert results[0]["status"] == "applied" and out.at[1, "dividend"] == 0.0
    tr = with_total_returns(out)["tr_return"]
    assert tr.iloc[1] == pytest.approx(99.9 / 100.0 - 1, abs=1e-12)  # tr equals pr: the price never dropped for it


def test_corrections_that_no_longer_fit_the_source_are_flagged():
    raw = bars([100.0, 99.0, 100.0], dividends=[0, 1.0, 0])
    day = raw["date"][1]
    assert apply_corrections(raw, [{"action": "add", "date": day, "amount": 1.0, "source": "", "basis": ""}])[1][0]["status"] == "superseded"
    assert apply_corrections(raw, [{"action": "add", "date": day, "amount": 2.0, "source": "", "basis": ""}])[1][0]["status"] == "conflict"
    assert apply_corrections(raw, [{"action": "remove", "date": day, "amount": 0.5, "source": "", "basis": ""}])[1][0]["status"] == "stale"
    assert apply_corrections(raw, [{"action": "remove", "date": "2030-01-02", "amount": 0.5, "source": "", "basis": ""}])[1][0]["status"] == "stale"


def test_an_add_waits_for_the_source_to_reach_its_day_and_is_then_applied():
    raw = bars([100.0, 99.0, 100.0, 82.0])
    fix = [{"action": "add", "date": raw["date"][3], "amount": 18.5, "source": "", "basis": ""}]
    before = raw.iloc[:3]
    waiting, results = apply_corrections(before, fix)
    assert results[0]["status"] == "pending" and _check_corrections(results)[0]
    assert (waiting["dividend"] == 0).all() and not waiting["corrected"].any()
    applied, results = apply_corrections(raw, fix)
    assert results[0]["status"] == "applied" and applied["dividend"].iloc[3] == 18.5
    # A day the source has passed without a row is not a day to wait for.
    gap = raw.drop(index=2).reset_index(drop=True)
    results = apply_corrections(gap, [{**fix[0], "date": raw["date"][2]}])[1]
    assert results[0]["status"] == "stale" and not _check_corrections(results)[0]
    # Nor is a day far past the source's end, such as a mistyped year.
    assert apply_corrections(before, [{**fix[0], "date": "2025-01-10"}])[1][0]["status"] == "stale"


def test_a_partly_recorded_year_end_payout_is_a_conflict_not_superseded():
    fix = next(f for f in REAL_REGISTRY["series"]["VDIGX"]["distributionCorrections"] if f["date"] == "2026-12-23")
    raw = bars([32.68, 32.72, 26.75], start="2026-12-21")
    assert raw["date"][2] == "2026-12-23"
    income, short, long = 0.221400, 0.415131, 5.590148
    assert fix["amount"] == pytest.approx(income + short + long, abs=1e-9)
    for recorded, status in ((income, "conflict"), (long, "conflict"), (short + long, "conflict"), (6.227, "superseded"), (6.23, "superseded")):
        raw.loc[2, "dividend"] = recorded
        assert apply_corrections(raw, [fix])[1][0]["status"] == status, recorded


def test_superseded_add_does_not_double_count_when_yahoo_later_records_it(tmp_path):
    registry = fake_market_registry()
    market = FakeMarket()
    spy = market.frames["SPY"]
    ex = spy.loc[(spy["dividend"] > 0) & (spy["date"] > "2015"), ["date", "dividend"]].iloc[0]
    registry["series"]["SPY"]["distributionCorrections"] = [{"action": "add", "date": ex["date"], "amount": float(ex["dividend"]), "source": "s", "basis": "b"}]
    layout = new_project(tmp_path, registry)
    assert run_update("full", root=tmp_path, adapters=fake_adapters(market), now=NOW, log=quiet, init_baseline=True) == 0
    used = read_json(layout.normalized_dir / "sources_used.json")
    assert used["correctionsApplied"]["SPY"][0]["status"] == "superseded"


def test_stale_correction_fails_the_run_and_keeps_data(project):
    registry = read_json(project.registry_path)
    registry["series"]["SPY"]["distributionCorrections"] = [{"action": "remove", "date": "2015-03-16", "amount": 9.0, "source": "s", "basis": "b"}]
    project.registry_path.write_text(json.dumps(registry), encoding="utf-8")
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    assert run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket()), now=NOW, log=quiet) == 1
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before
    assert any(c["name"] == "series.SPY.corrections" for c in read_json(project.reports_dir / "last_run.json")["failedChecks"])


def test_correction_flows_through_every_chain_that_uses_the_series(tmp_path):
    """D2, D3: VDIGX feeds two SCHD chains and QQQ feeds QQQM and the QLD synthetic; none may keep the uncorrected record."""
    registry = fake_market_registry()
    market = FakeMarket()
    registry["series"]["VDIGX"]["distributionCadence"]["exceptions"] = {"2002": 5}
    registry["series"]["VDIGX"]["distributionCorrections"] = [{"action": "add", "date": "2002-12-26", "amount": 0.07, "source": "s", "basis": "b"}]
    layout = new_project(tmp_path, registry)
    assert run_update("full", root=tmp_path, adapters=fake_adapters(market), now=NOW, log=quiet, init_baseline=True) == 0
    dataset = read_json(layout.public_data_dir / "dataset.json")
    i = dataset["dates"].index("2002-12-26")
    frame = market.frames["VDIGX"].set_index("date")
    prev = frame["close"].loc[dataset["dates"][i - 1]]
    expected = (frame["close"].loc["2002-12-26"] + 0.07) / prev - 1
    for asset in ("VDIGX", "SCHD", "SCHD_ALT_DVY"):
        assert dataset["assets"][asset]["returns"][i] == pytest.approx(expected, abs=1e-7), asset
        assert i in dataset["assets"][asset]["distributions"]["i"], asset
    segment = next(s for s in dataset["assets"]["SCHD"]["segments"] if s["start"] <= "2002-12-26" <= s["end"])
    assert "2002-12-26" in segment["note"]
    manifest = read_json(layout.public_data_dir / "manifest.json")
    assert "VDIGX 2002-12-26" in manifest["assumptions"]["distributionCorrections"]["note"]


@pytest.mark.parametrize("series_id, day, action", [
    ("VOO", "2014-12-18", "add"), ("VDIGX", "2002-12-26", "add"), ("VDIGX", "2026-12-23", "add"), ("QQQ", "2010-06-25", "remove"),
    ("QQQ", "2011-12-27", "remove"), ("QQQ", "2020-09-21", "add"), ("QLD", "2023-09-20", "remove"),
])
def test_registry_carries_the_reviewed_corrections_with_their_evidence(series_id, day, action):
    fix = next(f for f in REAL_REGISTRY["series"][series_id]["distributionCorrections"] if f["date"] == day)
    assert fix["action"] == action and fix["amount"] > 0 and fix["source"] and fix["basis"] and fix["url"].startswith("https://")


def test_voo_amount_is_the_filed_difference_not_the_price_implied_one():
    # Filed 2014 total less Yahoo's three events. The audit's price-implied $1.17 is 14% too high.
    fix = next(f for f in REAL_REGISTRY["series"]["VOO"]["distributionCorrections"] if f["date"] == "2014-12-18")
    assert fix["amount"] == pytest.approx(FILED["VOO"]["years"]["2014"]["amount"] - (0.779 + 0.809 + 0.876), abs=1e-9)


@needs_real_data
def test_real_voo_2014_is_near_the_published_return():
    returns = pd.read_parquet(REAL_RETURNS).set_index("date")
    assert abs(yearly(returns["VOO"])["2014"] - PUBLISHED["VOO"]["returnsPct"]["2014"]) < 0.25
    i = returns.index.get_loc("2014-12-18")
    assert returns["VOO"].iloc[i] - returns["SPY"].iloc[i] == pytest.approx(-0.0010, abs=0.0005)


@needs_real_data
def test_real_corrected_years_tie_out():
    returns = pd.read_parquet(REAL_RETURNS).set_index("date")
    assert yearly(returns["VDIGX"])["2002"] == pytest.approx(-23.16, abs=0.05)  # N-30D, calendar 2002
    assert yearly(returns["QQQ"])["2020"] == pytest.approx(48.63, abs=0.05)
    assert yearly(returns["QLD"])["2023"] == pytest.approx(117.08, abs=0.10)
    # The chains that copy these series copy the corrected ones.
    assert returns["SCHD"].loc["2002-12-26"] == returns["VDIGX"].loc["2002-12-26"]
    assert returns["SCHD_ALT_DVY"].loc["2002-12-26"] == returns["VDIGX"].loc["2002-12-26"]
    assert returns["QQQM"].loc["2020-09-21"] == returns["QQQ"].loc["2020-09-21"]


@needs_real_data
def test_real_dividend_records_tie_to_filed_fiscal_totals():
    for series_id, filed in FILED.items():
        raw = read_raw(PROJECT_ROOT / "data" / "raw", "yahoo", series_id)[0]
        fixed, results = apply_corrections(raw, REAL_REGISTRY["series"][series_id].get("distributionCorrections"))
        assert _check_corrections(results)[0], results
        passed, detail = check_filed_distributions(with_total_returns(fixed), filed)
        assert passed, f"{series_id}: {detail}"
        # And the checks catch the uncorrected record, except where no correction was needed.
        if results:
            assert not check_filed_distributions(with_total_returns(raw), filed)[0], series_id


# --- D4, M3: validation can see mid-history errors ---


def quarterly(years=range(2011, 2017), drop=()):
    days = [f"{y}-{m:02d}-20" for y in years for m in (3, 6, 9, 12)]
    days = [pd.bdate_range(d, periods=1)[0].strftime("%Y-%m-%d") for d in days]
    frame = pd.DataFrame({"date": days, "close": 100.0, "adjclose": 100.0, "dividend": 0.5, "capital_gain": 0.0, "split": 1.0, "adj_return": 0.0, "pr_return": 0.0, "tr_return": 0.0})
    return frame[~frame["date"].isin(drop)].reset_index(drop=True)


def test_cadence_catches_a_year_with_a_missing_event_and_honours_the_allowlist():
    full = quarterly()
    cadence = {"steps": [{"from": 2011, "perYear": 4}]}
    assert check_distribution_cadence(full, cadence, "2017-02-01")[0]
    missing = quarterly(drop=[full["date"][15]])  # the fourth event of 2014
    passed, detail = check_distribution_cadence(missing, cadence, "2017-02-01")
    assert not passed and "2014: 3건" in detail
    assert check_distribution_cadence(missing, {**cadence, "exceptions": {"2014": 3}}, "2017-02-01")[0]


def test_interior_gap_is_caught_not_just_the_age_of_the_last_event():
    full = quarterly()
    missing = quarterly(drop=[full["date"][15]])
    passed, detail = check_unrecorded_distribution(missing, None, 100, "2016-12-30")
    assert not passed and full["date"][16] in detail
    assert check_unrecorded_distribution(full, None, 100, "2016-12-30")[0]
    assert check_unrecorded_distribution(missing, None, 100, "2016-12-30", gap_exceptions={full["date"][16]: "reviewed"})[0]
    assert check_unrecorded_distribution(missing, None, 100, "2016-12-30", regular_from=full["date"][16])[0]


def test_duplicate_amount_is_caught():
    raw = bars([100.0, 99.0, 99.0, 98.0], dividends=[0, 0.089, 0, 0.089])
    assert not check_duplicate_amounts(raw)[0]
    assert check_duplicate_amounts(bars([100.0, 99.0, 99.0, 98.0], dividends=[0, 0.089, 0, 0.09]))[0]


def test_published_gap_catches_the_voo_error_as_it_was():
    days = pd.bdate_range("2014-01-02", "2015-12-31").strftime("%Y-%m-%d")
    returns = pd.Series(0.0, index=days)
    returns.iloc[0] = 0.1293
    returns.loc["2015-01-02"] = 0.0135
    published = {"2014": 13.63, "2015": 1.35}
    passed, detail = check_published_returns(returns, published, 0.003, 0.005)
    assert not passed and "2014" in detail and "-0.62%" in detail
    returns.iloc[0] = 0.1355
    assert check_published_returns(returns, published, 0.003, 0.005)[0]


def test_published_cumulative_drift_is_caught_even_when_each_year_passes():
    days = pd.bdate_range("2010-01-04", "2013-12-31").strftime("%Y-%m-%d")
    returns = pd.Series(0.0, index=days)
    published = {str(y): -0.2 for y in range(2010, 2014)}
    passed, detail = check_published_returns(returns, published, 0.003, 0.005)
    assert not passed and "누적" in detail


def test_published_check_ignores_a_partial_year():
    days = pd.bdate_range("2014-01-02", "2015-03-31").strftime("%Y-%m-%d")
    assert check_published_returns(pd.Series(0.0, index=days), {"2014": 0.0, "2015": 50.0}, 0.003, 0.005)[0]


def test_filed_totals_catch_each_kind_of_error():
    raw = bars([100.0, 99.0, 99.0], dividends=[0, 0.5, 0], start="2020-06-01")
    filed = {"fiscalYearEndMonth": 9, "tolerance": 0.0055, "years": {"2020": {"amount": 0.5}}}
    assert not check_filed_distributions(raw, filed)[0]  # the window starts before the first bar, so nothing compared
    raw = bars([100.0] * 300, dividends=[0.0] * 50 + [0.5] + [0.0] * 249, start="2019-10-01")
    assert check_filed_distributions(raw, filed)[0]
    assert not check_filed_distributions(raw, {**filed, "years": {"2020": {"amount": 0.9}}})[0]  # dividend missing
    assert not check_filed_distributions(raw, {**filed, "years": {"2020": {"amount": 0.2}}})[0]  # phantom
    assert check_filed_distributions(raw, {**filed, "years": {"2020": {"amount": 1.0, "sharesFactor": 2}}})[0]  # split since the filing
    assert check_filed_distributions(raw, {**filed, "years": {"2020": {"amount": 0.2}}, "exceptions": {"2020": "explained"}})[0] is False  # nothing left to compare


def test_fiscal_window():
    assert fiscal_window(2020, 9) == ("2019-10-01", "2020-09-30")
    assert fiscal_window(2003, 1) == ("2002-02-01", "2003-01-31")
    assert fiscal_window(2014, 12) == ("2014-01-01", "2014-12-31")
    assert fiscal_window(2024, 5) == ("2023-06-01", "2024-05-31")


def test_missing_mid_history_dividend_fails_a_real_run(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    spy = market.frames["SPY"]
    ex = spy.loc[(spy["dividend"] > 0) & (spy["date"] >= "2014-12-01"), "date"].iloc[0]
    spy.loc[spy["date"] == ex, "dividend"] = 0.0
    assert run_update("full", root=tmp_path, adapters=fake_adapters(market), now=NOW, log=quiet, init_baseline=True) == 1
    failed = {c["name"] for c in read_json(layout.reports_dir / "last_run.json")["failedChecks"]}
    assert {"series.SPY.distribution_cadence", "series.SPY.unrecorded_distribution"} <= failed


def test_published_check_runs_in_the_update_and_a_missing_file_fails(project):
    (project.verification_dir / "published_returns.json").write_text(json.dumps({"assets": {"SPY": {"returnsPct": {"2010": 500.0}}}}), encoding="utf-8")
    report = run_full_validation(project, NOW)
    assert "verification.SPY.published_returns" in {c["name"] for c in report.failures}
    (project.verification_dir / "published_returns.json").unlink()
    assert "verification.published_returns" in {c["name"] for c in run_full_validation(project, NOW).failures}


def test_peer_residual_catches_a_bad_tick_and_honours_reviewed_days():
    days = list(pd.bdate_range("2020-01-01", periods=200).strftime("%Y-%m-%d"))
    rng = np.random.default_rng(1)
    a = pd.Series(rng.normal(0, 0.01, 200), index=days)
    b = a + rng.normal(0, 0.0002, 200)
    assert check_peer_residuals(b, a, 1, 0.03)[0]
    spiked = b.copy()
    spiked.iloc[50] += 0.25
    passed, detail = check_peer_residuals(spiked, a, 1, 0.03)
    assert not passed and days[50] in detail
    assert check_peer_residuals(spiked, a, 1, 0.03, {days[50]: "reviewed"})[0]
    assert check_peer_residuals(2 * a + rng.normal(0, 0.0002, 200), a, 2, 0.03)[0]


# --- D5, M2: the utilities era of VDIGX ---


@pytest.mark.parametrize("asset_id", ["VDIGX", "SCHD", "SCHD_ALT_DVY"])
def test_utilities_era_is_its_own_disclosed_segment(asset_id, dataset, manifest):
    first = dataset["assets"][asset_id]["segments"][0]
    assert first["end"] == "2002-12-06" and "Utilities Income" in first["note"] and "유틸리티" in first["note"]
    assert dataset["assets"][asset_id]["segments"][1]["start"] == "2002-12-09"
    assert "유틸리티" in manifest["assets"][asset_id]["note"]


def test_splitting_vdigx_changes_no_return_and_adds_no_overlap_report(dataset, manifest):
    assert dataset["assets"]["VDIGX"]["segments"][0]["level"] == dataset["assets"]["VDIGX"]["segments"][1]["level"] == "ACTUAL_ETF"
    # A series against itself would be a report of nothing.
    assert not [r for r in manifest["overlapReports"] if r["proxyLabel"].startswith("yahoo:VDIGX 대")]


# --- D6, R1-13: total return from close and dividends ---


def test_total_return_is_reinvested_at_the_ex_close():
    # VDIGX 2024-12-30 shape: a $3.615 distribution.
    frame = with_total_returns(bars([40.0, 36.8], dividends=[0, 3.615]))
    assert frame["tr_return"].iloc[1] == pytest.approx((36.8 + 3.615) / 40.0 - 1, abs=1e-12)
    aligned = align_etf(frame, frame["date"].tolist())
    assert aligned["y"].iloc[1] == pytest.approx(3.615 / 36.8, abs=1e-12)


def test_adjclose_is_only_a_cross_check():
    raw = bars([100.0, 99.0, 99.5], dividends=[0, 1.0, 0])
    noisy = raw.assign(adjclose=raw["adjclose"] * (1 + 1e-6))
    pd.testing.assert_series_equal(with_total_returns(raw)["tr_return"], with_total_returns(noisy)["tr_return"])
    # A disagreeing adjclose is still reported by the check it feeds.
    assert check_adj_vs_dividends(raw)[0]
    doubled = raw.assign(adj_return=raw["close"] / (raw["close"].shift(1) - 2 * raw["dividend"]) - 1)
    assert not check_adj_vs_dividends(doubled)[0]


def test_corrected_days_are_exempt_from_the_adjclose_cross_check():
    raw = bars([100.0, 99.0, 99.5], dividends=[0, 0.0, 0])
    fixed, _ = apply_corrections(raw, [{"action": "add", "date": raw["date"][1], "amount": 1.0, "source": "", "basis": ""}])
    assert check_adj_vs_dividends(with_total_returns(fixed))[0]
    phantom = bars([100.0, 99.9, 100.0], dividends=[0, 0.5, 0])
    removed, _ = apply_corrections(phantom, [{"action": "remove", "date": phantom["date"][1], "amount": 0.5, "source": "", "basis": ""}])
    assert check_non_event_drift(with_total_returns(removed))[0]


def strip_time(path: Path) -> dict:
    data = read_json(path)
    data["generatedAt"] = ""
    return data


def test_two_full_runs_give_identical_returns(tmp_path):
    a, b = new_project(tmp_path / "a"), new_project(tmp_path / "b")
    for layout in (a, b):
        assert run_update("full", root=layout.root, adapters=fake_adapters(FakeMarket()), now=NOW, log=quiet, init_baseline=True) == 0
    assert strip_time(a.public_data_dir / "dataset.json") == strip_time(b.public_data_dir / "dataset.json")


# --- D8 ---


def test_index_cross_check_reports_a_print_that_reverts():
    days = list(pd.bdate_range("2000-01-03", periods=100).strftime("%Y-%m-%d"))
    index_level = pd.Series(np.linspace(1000, 1100, 100), index=days)
    close = index_level / 10
    close.iloc[40] *= 1.05
    found = index_deviation_report(close, index_level)
    assert found["flagged"] == 1 and found["reverted"] == 1 and found["perYear"] == {"2000": 1}
    assert found["worst"][0].startswith(days[40])
    assert index_deviation_report(index_level / 10, index_level)["flagged"] == 0


# --- D9, m1, m2, m3, m4: disclosure ---


def test_synthetic_direction_comes_from_the_overlap(manifest):
    report = next(r for r in manifest["overlapReports"] if r["assetId"] == "QLD")
    lower = sum(1 for y in report["byYear"] if y["actualPct"] < y["proxyPct"])
    for text in (manifest["assets"]["QLD"]["note"], manifest["assumptions"]["qldSynthetic"]["note"]):
        assert f"{lower}/{len(report['byYear'])}" in text and f"{report['annualizedReturnGapPct']:+.2f}" in text


@needs_real_data
def test_real_manifest_states_the_synthetic_bias():
    manifest = read_json(PROJECT_ROOT / "public" / "data" / "manifest.json")
    assert "21/21" in manifest["assets"]["QLD"]["note"] and "낙관적" in manifest["assets"]["QLD"]["note"]
    segment = read_json(PROJECT_ROOT / "public" / "data" / "dataset.json")["assets"]["QLD"]["segments"][0]
    assert "낙관적" in segment["note"]


def test_tbill_note_discloses_carry_and_negative_yield(dataset, manifest):
    note = dataset["assets"]["SGOV"]["segments"][0]["note"]
    assert "가격 손익은 뺀" in note and "음수" in note
    assert "가격 손익은 뺀" in manifest["assumptions"]["tbill"]["note"]


def test_negative_tbill_yield_passes_validation(tmp_path):
    layout = new_project(tmp_path)
    adapters = fake_adapters(FakeMarket())
    dtb3 = adapters["fred"].values["DTB3"]
    dtb3.loc[(dtb3["date"] >= "2015-06-01") & (dtb3["date"] <= "2015-06-05"), "value"] = -0.01
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=quiet, init_baseline=True) == 0
    dataset = read_json(layout.public_data_dir / "dataset.json")
    assert min(dataset["assets"]["SGOV"]["distributions"]["y"]) < 0


def test_cpi_gap_rule_is_stated(manifest):
    assert "직전 달 값 + 경고" in manifest["assumptions"]["cpi"]["note"]
    contract = (PROJECT_ROOT / "docs" / "CONTRACT.md").read_text(encoding="utf-8")
    assert "직전 달 값 + 경고" in contract


def test_gold_note_says_fee_only(manifest):
    assert "보수 차감분뿐" in manifest["assumptions"]["goldTiming"]["note"]


# --- R1-02: bad ticks ---


def test_spike_and_reversal_is_not_published(project):
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    market = FakeMarket(last_bar="2021-02-02")
    frame = market.frames["SPY"]
    frame.loc[frame["date"] == "2021-02-02", "close"] *= 1.28
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 1
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before
    assert "series.SPY.return_threshold" in {c["name"] for c in read_json(project.reports_dir / "last_run.json")["failedChecks"]}


def test_unadjusted_split_with_no_event_is_not_published(project):
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    market = FakeMarket(last_bar="2021-02-02")
    frame = market.frames["QLD"]
    frame.loc[frame["date"] == "2021-02-02", "close"] /= 2
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 1
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before


# --- R1-03, R1-07: history cannot be rewritten silently ---


def rewrite_spy_dividends(market, factor):
    frame = market.frames["SPY"]
    mask = (frame["dividend"] > 0) & (frame["date"] < "2020-01-01")
    frame.loc[mask, "dividend"] *= factor


def test_full_refetch_that_rewrites_history_fails_and_keeps_data(project):
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    market = FakeMarket()
    rewrite_spy_dividends(market, 3.0)
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet) == 1
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before
    assert "history.returns_unchanged" in {c["name"] for c in read_json(project.reports_dir / "last_run.json")["failedChecks"]}


def test_incremental_path_cannot_rewrite_history_either(project):
    """A small tail correction triggers the full refetch, and that refetch brings the rewrite."""
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    market = FakeMarket()
    rewrite_spy_dividends(market, 3.0)
    frame = market.frames["SPY"]
    frame.loc[frame["date"] == "2021-01-20", "close"] *= 1.002
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet) == 1
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before


def test_lost_distributions_fail_with_their_own_check(project):
    market = FakeMarket()
    frame = market.frames["SPY"]
    frame.loc[frame["date"] < "2020-01-01", "dividend"] = 0.0
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet) == 1
    failed = {c["name"] for c in read_json(project.reports_dir / "last_run.json")["failedChecks"]}
    assert {"history.distributions_not_lost", "series.SPY.distribution_cadence"} <= failed


def test_reviewed_rewrite_can_be_accepted_and_says_so(project):
    market = FakeMarket()
    rewrite_spy_dividends(market, 3.0)
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet, accept_restatement=True) == 0
    record = read_json(project.reports_dir / "last_run.json")
    assert record["acceptedRestatement"] is True
    manifest = read_json(project.public_data_dir / "manifest.json")
    check = next(c for c in manifest["validation"]["checks"] if c["name"] == "history.returns_unchanged")
    assert "승인됨" in check["detail"]
    # Standalone validation still shows what the update accepted.
    assert "history.returns_unchanged" in {c["name"] for c in run_full_validation(project, NOW).checks}


def test_even_a_few_changed_days_need_a_person(project):
    """C1 replaced the old allowance of five days per asset, which let a bad tick through."""
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    market = FakeMarket(last_bar="2021-02-02")
    frame = market.frames["SCHD"]
    frame.loc[frame["date"] == "2021-01-20", "close"] *= 1.01
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 1
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before
    assert "history.returns_unchanged" in {c["name"] for c in read_json(project.reports_dir / "last_run.json")["failedChecks"]}


def test_data_through_cannot_move_back_without_approval(project):
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    market = FakeMarket(last_bar="2021-01-29")
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet) == 1
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before
    assert "history.data_through" in {c["name"] for c in read_json(project.reports_dir / "last_run.json")["failedChecks"]}


# --- R1-04: restatements older than the tail ---


def test_incremental_sees_a_fred_revision_anywhere_in_the_series(project):
    market = FakeMarket(last_bar="2021-02-02")
    adapters = fake_adapters(market)
    cpi = adapters["fred"].values["CPIAUCSL"]
    cpi.loc[cpi["date"] < "2020-01-01", "value"] *= 1.0005  # the size of a seasonal-factor revision, under the tolerance
    assert run_update("incremental", root=project.root, adapters=adapters, now=LATER, log=quiet) == 0
    record = read_json(project.reports_dir / "last_run.json")
    assert "CPI" in record["restatements"]
    stored = pd.read_parquet(project.normalized_dir / "cpi.parquet").set_index("month")["value"]
    assert stored.loc["2010-01"] == pytest.approx(adapters["fred"].values["CPIAUCSL"].set_index("date")["value"].loc["2010-01-01"])


def test_old_yahoo_restatement_is_found_when_the_full_compare_is_due(project):
    market = FakeMarket(last_bar="2021-02-02")
    frame = market.frames["SPY"]
    ex = frame.loc[(frame["dividend"] > 0) & (frame["date"] < "2021-01-01"), "date"].iloc[-1]
    frame.loc[frame["date"] == ex, "dividend"] *= 1.5
    # Inside the tail-only week the change is out of sight.
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 0
    assert read_json(project.reports_dir / "last_run.json")["restatements"] == {}
    old = read_json(project.state_path)["lastFullCompareAt"]
    # A week later the run compares everything and takes the restated series.
    week = dt.datetime(2021, 2, 9, 22, 0, tzinfo=UTC)
    market = FakeMarket(last_bar="2021-02-09")
    frame = market.frames["SPY"]
    frame.loc[frame["date"] == ex, "dividend"] *= 1.5
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=week, log=quiet) == 1
    assert "history.returns_unchanged" in {c["name"] for c in read_json(project.reports_dir / "last_run.json")["failedChecks"]}
    # Found, and held until someone reviews it.
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=week, log=quiet, accept_restatement=True) == 0
    record = read_json(project.reports_dir / "last_run.json")
    assert "SPY" in record["restatements"]
    assert read_json(project.state_path)["lastFullCompareAt"] != old
    manifest = read_json(project.public_data_dir / "manifest.json")
    assert "2021-02-09" in manifest["assumptions"]["historyRefresh"]["value"] and "SPY" in manifest["assumptions"]["historyRefresh"]["note"]


# --- R1-05: the validator recomputes and compares everything ---


def tamper_dataset(layout, change):
    path = layout.public_data_dir / "dataset.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    change(data)
    path.write_text(json.dumps(data), encoding="utf-8")


@pytest.mark.parametrize("name, change, check", [
    ("riskfree", lambda d: d["riskFree"]["returns"].__setitem__(100, 0.05), "artifacts.side_match"),
    ("fx", lambda d: d["fx"]["usdkrw"].__setitem__(100, 5000), "artifacts.side_match"),
    ("cpi", lambda d: d["cpi"]["values"].__setitem__(10, 1), "artifacts.side_match"),
    ("cpi_basis", lambda d: d["cpi"].__setitem__("seasonallyAdjusted", False), "artifacts.side_match"),
    ("dist_y", lambda d: d["assets"]["SPY"]["distributions"]["y"].__setitem__(0, 0.4), "artifacts.distributions_match"),
    ("dist_index", lambda d: d["assets"]["SPY"]["distributions"]["i"].__setitem__(0, 99999), "artifacts.distributions_match"),
    ("level", lambda d: d["assets"]["QLD"]["segments"][0].__setitem__("level", "ACTUAL_ETF"), "artifacts.segments_match"),
    ("segment_deleted", lambda d: d["assets"]["VOO"]["segments"].pop(), "artifacts.segments_match"),
    ("actual_from", lambda d: d["assets"]["GLD"].__setitem__("actualFrom", "2004-11-19"), "artifacts.actual_from_match"),
    ("saturday", lambda d: d["dates"].__setitem__(5, "2000-01-08"), "artifacts.dates_match_calendar"),
    ("generated", lambda d: d.__setitem__("generatedAt", "2000-01-01"), "artifacts.generated_at"),
])
def test_tampered_dataset_field_is_caught(project, name, change, check):
    assert run_full_validation(project, NOW).passed
    tamper_dataset(project, change)
    assert check in {c["name"] for c in run_full_validation(project, NOW).failures}


@pytest.mark.parametrize("asset_id", ["QLD", "GLD", "GLDM", "SGOV"])
def test_computed_segments_are_recomputed_independently(project, asset_id):
    path = project.normalized_dir / "returns.parquet"
    frame = pd.read_parquet(path)
    frame.loc[frame["date"] == "2003-05-15", asset_id] = 0.5
    frame.to_parquet(path, index=False)
    assert f"asset.{asset_id}.splice_by_returns" in {c["name"] for c in run_full_validation(project, NOW).failures}


def test_normalized_distributions_are_recomputed(project):
    path = project.normalized_dir / "distributions.parquet"
    frame = pd.read_parquet(path)
    frame["y"] = frame["y"] * 3
    frame.to_parquet(path, index=False)
    assert "asset.SPY.distributions_recompute" in {c["name"] for c in run_full_validation(project, NOW).failures}


def test_stored_segment_level_must_match_the_registry(project):
    path = project.normalized_dir / "segments.parquet"
    frame = pd.read_parquet(path)
    frame.loc[(frame["asset"] == "QLD") & (frame["level"] == "SYNTHETIC"), "level"] = "ACTUAL_ETF"
    frame.to_parquet(path, index=False)
    assert "asset.QLD.segment_levels" in {c["name"] for c in run_full_validation(project, NOW).failures}


@pytest.mark.parametrize("group, key, value", [("qldSynthetic", "leverage", 3), ("goldSpot", "feePctPerYear", 4.0), ("tbill", "maturityDays", 90), ("qldSynthetic", "expensePctPerYear", 0.89)])
def test_contract_parameters_are_pinned(group, key, value):
    registry = copy.deepcopy(REAL_REGISTRY)
    registry["parameters"][group][key] = value
    with pytest.raises(RegistryError, match=f"parameters.{group}.{key}"):
        check_registry(registry)


# --- R1-06: CPI bases ---


def test_cpi_never_mixes_seasonal_bases(project):
    market = FakeMarket(last_bar="2021-03-31")
    market.broken.add("CPIAUCSL")
    adapters = fake_adapters(market)
    months = pd.period_range("1999-11", "2021-03", freq="M")
    adapters["bls"].values["CUUR0000SA0"] = pd.DataFrame({"date": [f"{m}-01" for m in months], "value": 170 * 1.002 ** np.arange(len(months)) * 1.004})
    last_before = pd.read_parquet(project.normalized_dir / "cpi.parquet")["month"].iloc[-1]
    later = dt.datetime(2021, 3, 31, 22, 0, tzinfo=UTC)
    assert run_update("incremental", root=project.root, adapters=adapters, now=later, log=quiet) == 0
    dataset = read_json(project.public_data_dir / "dataset.json")
    assert dataset["cpi"]["seasonallyAdjusted"] is True
    assert "BLS" not in dataset["cpi"]["sourceLabel"]
    assert dataset["cpi"]["months"][-1] == last_before  # shorter, not spliced
    report = run_full_validation(project, later)
    assert next(c for c in report.checks if c["name"] == "cpi.basis_consistent")["passed"]


def test_cpi_basis_check_fails_on_a_mixed_source_list(project):
    used_path = project.normalized_dir / "sources_used.json"
    used = read_json(used_path)
    entry = copy.deepcopy(used["series"]["CPI"][0])
    entry.update(seasonallyAdjusted=False, usedFirst="2099-01-01", usedLast="2099-02-01")
    used["series"]["CPI"].append(entry)
    used_path.write_text(json.dumps(used), encoding="utf-8")
    assert "cpi.basis_consistent" in {c["name"] for c in run_full_validation(project, NOW).failures}


# --- R1-08: fallbacks ---


def test_yahoo_value_keeps_zero_only_where_zero_is_real(monkeypatch):
    frame = pd.DataFrame({"date": ["2020-03-25", "2020-03-26"], "close": [0.0, 0.01], "adjclose": [0.0, 0.01], "dividend": 0.0, "capital_gain": 0.0, "split": 1.0, "adj_return": np.nan, "pr_return": np.nan})
    monkeypatch.setattr("pipeline.sources.yahoo.http_get", lambda *a, **k: b"")
    monkeypatch.setattr("pipeline.sources.yahoo.parse_chart", lambda *a, **k: (frame, "note"))
    adapter = YahooValueAdapter()
    adapter.pause_s = 0
    assert adapter.fetch({"symbol": "^IRX", "allowZero": True}, "2020-01-01", "2020-12-31").df["value"].tolist() == [0.0, 0.01]
    assert adapter.fetch({"symbol": "GC=F"}, "2020-01-01", "2020-12-31").df["value"].tolist() == [0.01]


def test_bls_requests_every_decade_with_a_post(monkeypatch):
    calls = []

    def fake_post(url, payload, **_):
        calls.append(payload)
        year = int(payload["startyear"])
        return json.dumps({"status": "REQUEST_SUCCEEDED", "Results": {"series": [{"data": [{"year": str(year), "period": "M01", "value": "170.0"}, {"year": str(year), "period": "M13", "value": "171.0"}]}]}}).encode()

    monkeypatch.setattr("pipeline.sources.other.http_post_json", fake_post)
    result = BlsAdapter().fetch({"symbol": "CUUR0000SA0"}, "1999-11-01", "2026-11-03")
    assert [c["startyear"] for c in calls] == ["1999", "2009", "2019"]
    assert calls[1]["endyear"] == "2018" and calls[-1]["endyear"] == "2026"
    assert result.df["date"].tolist() == ["1999-01-01", "2009-01-01", "2019-01-01"]


def test_contract_states_the_bls_form():
    text = (PROJECT_ROOT / "docs" / "CONTRACT.md").read_text(encoding="utf-8")
    bls_lines = [line for line in text.splitlines() if "BLS v1 API" in line]
    assert bls_lines and all("POST" in line for line in bls_lines)


def test_irx_fallback_may_carry_across_its_known_hole(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    market.broken |= {"DTB3"}
    adapters = fake_adapters(market)
    irx = adapters["yahoo_value"].values["^IRX"]
    # Seven missing sessions, like March 2020 on the real series.
    hole = sorted(irx.loc[(irx["date"] >= "2020-03-17") & (irx["date"] <= "2020-03-25"), "date"])
    assert len(hole) == 7
    adapters["yahoo_value"].values["^IRX"] = irx[~irx["date"].isin(hole)].reset_index(drop=True)
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=quiet, init_baseline=True) == 0
    dataset = read_json(layout.public_data_dir / "dataset.json")
    assert dataset["riskFree"]["sourceId"] == "yahoo:^IRX"
    assert None not in dataset["riskFree"]["returns"][1:]


# --- R1-09 ---


def test_supplement_does_not_double_count_a_late_yahoo_date():
    # The issuer says the 2nd, Yahoo records a like amount six days later: one distribution, however it is dated.
    days = list(pd.bdate_range("2026-10-01", periods=8).strftime("%Y-%m-%d"))
    raw = bars([100.0] * 8, dividends=[0, 0, 0, 0, 0, 0, 0.30, 0], start="2026-10-01").assign(corrected=False)
    out, applied = apply_supplement(raw, pd.DataFrame({"date": [days[1]], "amount": [0.3005]}))
    assert applied == []
    assert out["dividend"].sum() == pytest.approx(0.30)


def test_supplement_still_fills_a_different_distribution_nearby():
    # The issuer publishes both; Yahoo's one record pairs with the one on its own day, and the other is filled (#58).
    days = list(pd.bdate_range("2026-10-01", periods=8).strftime("%Y-%m-%d"))
    raw = bars([100.0] * 8, dividends=[0, 0, 0, 0, 0, 0, 0.30, 0], start="2026-10-01").assign(corrected=False)
    out, applied = apply_supplement(raw, pd.DataFrame({"date": [days[1], days[6]], "amount": [0.10, 0.30]}))
    assert applied == [{"date": days[1], "amount": 0.10}]
    assert out["dividend"].sum() == pytest.approx(0.40)


def test_supplement_does_not_add_a_lone_issuer_distribution_yahoo_records_late_at_another_amount():
    # Owner decision 2026-11-17 (#58): an unpaired record within ten days is the same distribution whatever its amount,
    # so the issuer check fails on the amount instead of the supplement counting the payment twice.
    days = list(pd.bdate_range("2026-10-01", periods=8).strftime("%Y-%m-%d"))
    raw = bars([100.0] * 8, dividends=[0, 0, 0, 0, 0, 0, 0.30, 0], start="2026-10-01").assign(corrected=False)
    out, applied = apply_supplement(raw, pd.DataFrame({"date": [days[1]], "amount": [0.10]}))
    assert applied == []
    assert out["dividend"].sum() == pytest.approx(0.30)


# --- R1-10 ---


def test_second_update_does_not_start_while_one_is_running(project):
    before = hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir)
    with update_lock(project):
        assert run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=quiet) == 1
    assert hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir) == before
    assert not project.lock_path.exists()


def test_second_update_says_why_it_did_not_start(project):
    # ops/auto-update-run.sh and docs/data-auto-update.md rely on this line reaching the scheduled run's log.
    lines: list[str] = []
    with update_lock(project):
        assert run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=lines.append) == 1
    assert any("업데이트 시작하지 않음" in line and "다른 업데이트가 실행 중" in line for line in lines)


def test_lock_left_at_pid_one_keeps_the_update_out(project):
    # ops/original-checkout.sh leaves this when it cannot switch the original checkout back to develop.
    project.lock_path.write_text("1", encoding="utf-8")
    assert run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=quiet) == 1
    assert project.lock_path.read_text(encoding="utf-8") == "1"


def test_lock_from_a_dead_process_is_taken_over(project):
    project.lock_path.write_text("99999999", encoding="utf-8")
    assert run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=quiet) == 0
    assert not project.lock_path.exists()


def test_lock_is_released_after_a_failed_run(project):
    market = FakeMarket(last_bar="2021-02-02")
    market.broken.add("SPY")
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 1
    assert not project.lock_path.exists()


def test_almost_empty_stage_is_never_promoted(project, monkeypatch):
    before = hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir)
    real_check = run_module.check_stage_complete

    def wipe_then_check(stage, used):
        shutil.rmtree(stage.raw_dir)
        real_check(stage, used)

    monkeypatch.setattr(run_module, "check_stage_complete", wipe_then_check)
    assert run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=quiet) == 1
    assert hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir) == before


def test_interrupt_during_promote_rolls_everything_back(project, monkeypatch):
    before = hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir)
    real_replace = os.replace

    def interrupted(src, dst):
        if str(dst).endswith("manifest.json") and ".staging" not in str(dst):
            raise KeyboardInterrupt
        return real_replace(src, dst)

    monkeypatch.setattr(run_module.os, "replace", interrupted)
    with pytest.raises(KeyboardInterrupt):
        run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=quiet)
    assert hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir) == before
    assert not project.lock_path.exists()


# --- R1-11, R1-12 ---


def test_inner_null_return_stays_null_and_takes_the_next_session():
    frame = with_total_returns(bars([100.0, 101.0, 102.0, 103.0]))
    frame.loc[1, "tr_return"] = np.nan
    days = frame["date"].tolist()
    aligned = align_etf(frame, days)
    assert np.isnan(aligned["tr"].iloc[0]) and np.isnan(aligned["tr"].iloc[1]) and np.isnan(aligned["tr"].iloc[2])
    assert aligned["tr"].iloc[3] == pytest.approx(103 / 102 - 1)


def test_null_adjclose_cannot_become_a_fake_zero():
    payload = {"chart": {"error": None, "result": [{
        "meta": {"exchangeTimezoneName": "America/New_York"},
        "timestamp": [1710423000, 1710509400, 1710768600],
        "indicators": {"quote": [{"close": [100.0, 101.0, 102.0]}], "adjclose": [{"adjclose": [100.0, None, 102.0]}]},
    }]}}
    df, _ = parse_chart(json.dumps(payload).encode(), "X")
    tr = with_total_returns(df)["tr_return"]
    assert tr.iloc[1] == pytest.approx(0.01)  # from the close, not 0
    assert np.isnan(df["adjclose"].iloc[1])  # still visible to check_abnormal_prices


def test_duplicate_bar_with_a_null_last_copy_keeps_the_valid_one():
    payload = {"chart": {"error": None, "result": [{
        "meta": {"exchangeTimezoneName": "America/New_York"},
        "timestamp": [1710423000, 1710509400, 1710520000],
        "indicators": {"quote": [{"close": [100.0, 101.0, None]}], "adjclose": [{"adjclose": [100.0, 101.0, None]}]},
    }]}}
    df, _ = parse_chart(json.dumps(payload).encode(), "X")
    assert df["date"].tolist() == ["2024-03-14", "2024-03-15"]
    assert df["close"].tolist() == [100.0, 101.0]


def test_fred_duplicates():
    df, _ = parse_fred_csv(b"observation_date,DTB3\n2024-01-02,5.25\n2024-01-02,5.25\n2024-01-03,5.20\n", "DTB3")
    assert df["date"].tolist() == ["2024-01-02", "2024-01-03"]
    with pytest.raises(SourceError, match="2024-01-02"):
        parse_fred_csv(b"observation_date,DTB3\n2024-01-02,5.25\n2024-01-02,7.10\n", "DTB3")


# --- R1-14 ---


def test_manifest_lists_every_check_and_validation_report_agrees(built):
    manifest = read_json(built.public_data_dir / "manifest.json")
    stored = read_json(built.reports_dir / "validation.json")
    assert [c["name"] for c in manifest["validation"]["checks"]] == [c["name"] for c in stored["checks"]]
    assert any(c["name"].startswith("artifacts.") for c in manifest["validation"]["checks"])


def test_rerun_of_validation_matches_the_manifest(built):
    manifest = read_json(built.public_data_dir / "manifest.json")
    report = run_full_validation(built, NOW)
    assert {c["name"] for c in report.checks} == {c["name"] for c in manifest["validation"]["checks"]}


def test_every_data_source_id_resolves(manifest):
    ids = {s["id"] for s in manifest["sources"]}
    for asset_id, meta in manifest["assets"].items():
        assert set(meta["dataSources"]) <= ids, asset_id
    assert {"yahoo:QQQ", "fred:DTB3", "synthetic:qld_daily_2x"} <= set(manifest["assets"]["QLD"]["dataSources"])


def test_gold_label_stops_at_the_date_it_feeds(manifest):
    note = manifest["assumptions"]["goldSpot"]["note"]
    assert "~2004-11-18" in note


def test_labels_do_not_repeat_their_purpose():
    from pipeline.sources.other import MonthlyGoldCsvAdapter

    assert "교차검증" not in MonthlyGoldCsvAdapter.label


def test_stale_flag_marks_a_reused_cache(project):
    market = FakeMarket(last_bar="2021-02-02")
    market.broken.add("lbma_gold_daily")
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 0
    sources = {s["id"]: s for s in read_json(project.public_data_dir / "manifest.json")["sources"]}
    assert sources["lbma_mirror:lbma_gold_daily"]["stale"] is True
    assert sources["yahoo:SPY"]["stale"] is False


# --- R1-15 ---


def registry_with(change):
    registry = copy.deepcopy(REAL_REGISTRY)
    change(registry)
    return registry


def test_real_registry_is_valid():
    check_registry(REAL_REGISTRY)


@pytest.mark.parametrize("change, message", [
    (lambda r: r["series"]["SPY"].pop("maxAbsDailyReturn"), "maxAbsDailyReturn"),
    (lambda r: r["assets"]["SPY"].__setitem__("actualFrom", "2000-05-20"), "거래일이 아님"),
    (lambda r: r["assets"]["VOO"]["chain"][0].__setitem__("end", "2010-09-11"), "거래일이 아님"),
    (lambda r: r["assets"]["VOO"]["chain"][0].__setitem__("end", "not-a-date"), "날짜가 아님"),
    (lambda r: r["series"]["VOO"]["distributionCorrections"][0].__setitem__("action", "replace"), "action"),
    (lambda r: r["series"]["VOO"]["distributionCorrections"][0].pop("basis"), "필드 누락"),
    (lambda r: r["series"]["SPY"]["reviewedLargeReturns"].__setitem__("2008-10-11", "x"), "거래일이 아님"),
])
def test_registry_mistakes_get_clear_messages(change, message):
    with pytest.raises(RegistryError, match=message):
        check_registry(registry_with(change))


def test_late_start_asset_is_allowed_only_when_it_says_so(tmp_path):
    registry = fake_market_registry()
    registry["assets"]["SCHD_NEW"] = copy.deepcopy(registry["assets"]["SCHD"])
    registry["assets"]["SCHD_NEW"]["chain"] = [{"kind": "series", "series": "SCHD", "level": "ACTUAL_ETF"}]
    layout = new_project(tmp_path / "a", registry)
    assert run_update("full", root=layout.root, adapters=fake_adapters(FakeMarket()), now=NOW, log=quiet, init_baseline=True) == 1
    assert "asset.SCHD_NEW.coverage" in {c["name"] for c in read_json(layout.reports_dir / "last_run.json")["failedChecks"]}

    registry["assets"]["SCHD_NEW"]["dataFrom"] = registry["assets"]["SCHD_NEW"]["actualFrom"]
    layout = new_project(tmp_path / "b", registry)
    assert run_update("full", root=layout.root, adapters=fake_adapters(FakeMarket()), now=NOW, log=quiet, init_baseline=True) == 0
    dataset = read_json(layout.public_data_dir / "dataset.json")
    returns = dataset["assets"]["SCHD_NEW"]["returns"]
    i = dataset["dates"].index("2011-10-20")
    assert all(r is None for r in returns[: i + 1]) and returns[i + 1] is not None  # null, never 0
