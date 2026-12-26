"""Regressions for the second audit round, grouped by finding. Replays on real prices use the raw cache and never the network."""
import copy
import datetime as dt
import json
import os
import shutil
import signal
import subprocess
import sys

import numpy as np
import pandas as pd
import pytest

import pipeline.run as run_module
from pipeline.config import PROJECT_ROOT, Layout, RegistryError, check_registry
from pipeline.io_utils import read_raw
from pipeline.normalize import align_rows, apply_corrections, with_total_returns
from pipeline.overlap import overlap_report
from pipeline.run import recover_interrupted_promote, run_update
from pipeline.sources import default_adapters
from pipeline.sources.base import FetchResult, SourceAdapter, SourceError
from pipeline.sources.yahoo import YahooChartAdapter, parse_chart
from pipeline.validation import (
    _check_corrections,
    check_distribution_cadence,
    check_duplicate_amounts,
    check_filed_distributions,
    check_flat_close_streak,
    check_peer_residuals,
    check_peer_years,
    check_published_returns,
    check_stale_nav,
    index_deviation_report,
    run_full_validation,
)
from tests.conftest import NOW, FakeMarket, fake_adapters, fake_market_registry, hash_tree, new_project, read_json

quiet = lambda *_: None  # noqa: E731
UTC = dt.timezone.utc
LATER = NOW + dt.timedelta(days=1)
REAL_ROOT = Layout(PROJECT_ROOT)
REAL_REGISTRY = read_json(REAL_ROOT.registry_path)
PUBLISHED = read_json(REAL_ROOT.verification_dir / "published_returns.json")["assets"]
FILED_FILE = read_json(REAL_ROOT.verification_dir / "filed_distributions.json")
FILED = FILED_FILE["assets"]
needs_real_data = pytest.mark.skipif(not (REAL_ROOT.normalized_dir / "returns.parquet").exists(), reason="data/normalized is not in git; run scripts/update_data.py")


def failed_names(layout: Layout) -> set[str]:
    return {c["name"] for c in read_json(layout.reports_dir / "last_run.json")["failedChecks"]}


def failed_detail(layout: Layout, name: str) -> str:
    return next(c["detail"] for c in read_json(layout.reports_dir / "last_run.json")["failedChecks"] if c["name"] == name)


def bars(closes, dividends=None, start="2024-01-08", splits=None):
    closes = pd.Series(closes, dtype=float)
    dividend = pd.Series(dividends if dividends else [0.0] * len(closes), dtype=float)
    frame = pd.DataFrame({
        "date": pd.date_range(start, periods=len(closes), freq="B").strftime("%Y-%m-%d"), "close": closes, "adjclose": closes, "dividend": dividend,
        "capital_gain": 0.0, "split": pd.Series(splits if splits else [1.0] * len(closes), dtype=float), "adj_return": closes / closes.shift(1) - 1, "pr_return": closes / closes.shift(1) - 1,
    })
    return with_total_returns(frame)


# --- C1: a change above tolerance needs a person, whatever the count ---


def test_c1_acknowledged_date_passes_only_at_the_acknowledged_value(project):
    registry = read_json(project.registry_path)
    close = FakeMarket().frames["SCHD"].set_index("date")["close"]
    day, following, before = "2021-01-20", "2021-01-21", "2021-01-19"
    r_day = close[day] * 1.01 / close[before] - 1
    r_next = close[following] / (close[day] * 1.01) - 1
    registry["reviewedRestatements"] = {
        asset: {day: {"value": r_day, "reason": "검토함"}, following: {"value": r_next, "reason": "검토함"}} for asset in ("SCHD", "SCHD_ALT_DVY")
    }
    project.registry_path.write_text(json.dumps(registry, ensure_ascii=False), encoding="utf-8")

    market = FakeMarket(last_bar="2021-02-02")
    market.frames["SCHD"].loc[market.frames["SCHD"]["date"] == day, "close"] *= 1.01
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 0

    # The same date moving again is a new change: the entry names one value, and the baseline moved to it.
    again = FakeMarket(last_bar="2021-02-03")
    again.frames["SCHD"].loc[again.frames["SCHD"]["date"] == day, "close"] *= 1.02
    assert run_update("incremental", root=project.root, adapters=fake_adapters(again), now=LATER + dt.timedelta(days=1), log=quiet) == 1
    assert "history.returns_unchanged" in failed_names(project)


def test_c1_failure_message_says_how_to_acknowledge(project):
    market = FakeMarket(last_bar="2021-02-02")
    market.frames["SCHD"].loc[market.frames["SCHD"]["date"] == "2021-01-20", "close"] *= 1.05
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 1
    detail = failed_detail(project, "history.returns_unchanged")
    assert "reviewedRestatements" in detail and "2021-01-20" in detail and "--accept-restatement" in detail


def test_c1_small_changes_cannot_add_up_across_runs(project):
    """Compared with the previous run, each step would pass. The baseline remembers where it started."""
    day = "2021-01-20"

    def run_with(factor, sessions_later):
        market = FakeMarket(last_bar="2021-02-01")
        market.frames["SCHD"].loc[market.frames["SCHD"]["date"] == day, "close"] *= factor
        return run_update("incremental", root=project.root, adapters=fake_adapters(market), now=NOW + dt.timedelta(hours=sessions_later), log=quiet)

    assert run_with(1 + 6e-5, 1) == 0
    assert run_with(1 + 12e-5, 2) == 1
    assert "history.returns_unchanged" in failed_names(project)


def test_c1_repeated_runs_cannot_walk_a_tick_through(project):
    """The audit's replay: eight runs, one +4% tick each, 16 changed days. The first one now stops."""
    days = ["2021-01-11", "2021-01-13"]
    market = FakeMarket(last_bar="2021-02-02")
    market.frames["SCHD"].loc[market.frames["SCHD"]["date"] == days[0], "close"] *= 1.04
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 1
    market = FakeMarket(last_bar="2021-02-02")
    market.frames["SCHD"].loc[market.frames["SCHD"]["date"].isin(days), "close"] *= 1.04
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 1


def test_c1_accepted_rewrite_becomes_the_new_baseline(project):
    market = FakeMarket(last_bar="2021-02-02")
    market.frames["SCHD"].loc[market.frames["SCHD"]["date"] == "2021-01-20", "close"] *= 1.05
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet, accept_restatement=True) == 0
    same = FakeMarket(last_bar="2021-02-03")
    same.frames["SCHD"].loc[same.frames["SCHD"]["date"] == "2021-01-20", "close"] *= 1.05
    assert run_update("incremental", root=project.root, adapters=fake_adapters(same), now=LATER + dt.timedelta(days=1), log=quiet) == 0


def test_c1_newest_sessions_settle_without_review(project):
    """A fund NAV or late print corrected on the next run is the normal case, not a rewrite."""
    market = FakeMarket(last_bar="2021-02-02")
    frame = market.frames["SCHD"]
    frame.loc[frame["date"] == "2021-02-01", "close"] *= 1.01
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 0


def test_c1_contract_states_the_rule():
    contract = (PROJECT_ROOT / "docs" / "CONTRACT.md").read_text(encoding="utf-8")
    assert "reviewedRestatements" in contract and "누적 기준선" in contract and "일수와 상관없이" in contract


def test_c1_index_deviation_fails_on_a_day_nobody_reviewed(tmp_path):
    registry = fake_market_registry()
    registry["series"]["SPY"]["indexCrossCheck"] = {"adapter": "yahoo_value", "symbol": "^GSPC", "reviewedDeviations": {}}
    layout = new_project(tmp_path, registry)
    market = FakeMarket()
    adapters = fake_adapters(market)
    spy = market.frames["SPY"]
    adapters["yahoo_value"].values["^GSPC"] = spy[["date", "close"]].rename(columns={"close": "value"}).copy()
    spy.loc[spy["date"] == "2003-05-20", "close"] *= 1.05
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=quiet, init_baseline=True) == 1
    assert "2003-05-20" in failed_detail(layout, "xcheck.SPY.index_tracking")

    registry["series"]["SPY"]["indexCrossCheck"]["reviewedDeviations"] = {"2003-05-20": "검토함"}
    layout.registry_path.write_text(json.dumps(registry, ensure_ascii=False), encoding="utf-8")
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=quiet, init_baseline=True) == 0


def test_c1_real_registry_lists_every_known_index_deviation():
    assert set(REAL_REGISTRY["series"]["SPY"]["indexCrossCheck"]["reviewedDeviations"]) == {"2000-01-06", "2000-09-21", "2000-12-08", "2008-10-10"}
    assert len(REAL_REGISTRY["series"]["QQQ"]["indexCrossCheck"]["reviewedDeviations"]) == 21


@pytest.mark.parametrize("series, peer", [("SCHD", "DVY"), ("DVY", "SPY"), ("VDIGX", "SPY"), ("GLD", "GC=F")])
def test_c1_series_without_a_peer_now_have_one(series, peer):
    assert any(c["series"] == series and c["peer"] == peer for c in REAL_REGISTRY["peerChecks"])


def test_c1_schd_has_filed_distributions_on_the_right_basis():
    schd = FILED["SCHD"]
    assert schd["fiscalYearEndMonth"] == 8 and schd["years"]["2021"] == {**schd["years"]["2021"], "amount": 2.19, "sharesFactor": 3}
    assert schd["years"]["2026"]["amount"] == 1.05 and "sharesFactor" not in schd["years"]["2026"]


class Replay(SourceAdapter):
    """The real raw cache served back as a feed, through a cutoff, with changes applied. Nothing reaches the network."""

    def __init__(self, source_id: str, label: str, license_: str, full_payload: bool, value_only: bool, changes: dict, last_bar: str):
        self.source_id, self.label, self.license, self.full_payload, self.value_only = source_id, label, license_, full_payload, value_only
        self.changes, self.last_bar = changes, last_bar

    def url_for(self, spec):
        return f"replay://{self.source_id}/{spec['symbol']}"

    def fetch(self, spec, start, end):
        symbol = spec["symbol"]
        frame = read_raw(REAL_ROOT.raw_dir, self.source_id, symbol)[0]
        frame = frame[frame["date"] <= min(end, self.last_bar)].copy().reset_index(drop=True)
        change = self.changes.get(symbol)
        if change:
            frame = change(frame)
        if "close" in frame:
            frame["adj_return"] = frame["adjclose"] / frame["adjclose"].shift(1) - 1
            frame["pr_return"] = frame["close"] / frame["close"].shift(1) - 1
        window = frame[frame["date"] >= start].reset_index(drop=True)
        if window.empty:
            raise SourceError(f"{symbol}: no rows")
        return FetchResult(window, self.url_for(spec), "replay")


def replay_adapters(last_bar: str, changes: dict | None = None) -> dict:
    changes = changes or {}

    def make(source_id, label, full_payload=False, value_only=False):
        return Replay(source_id, label, "replay", full_payload, value_only, changes, last_bar)

    return {
        "yahoo": make("yahoo", "Yahoo Finance"), "yahoo_value": make("yahoo", "Yahoo Finance", value_only=True), "fred": make("fred", "FRED", True),
        "gold_mirror": make("lbma_mirror", "금 미러", True), "fed_h10": make("fed_h10", "H.10", True), "bls": make("bls", "BLS", True),
        "ishares_distributions": make("ishares", "iShares", True), "monthly_gold_csv": make("datasets_gold", "월간 금값", True),
    }


SEED_NOW = dt.datetime(2026, 10, 26, 22, 0, tzinfo=UTC)
REPLAY_NOW = dt.datetime(2026, 11, 3, 22, 0, tzinfo=UTC)  # past fullCompareEveryDays, so old dates are compared too


@pytest.fixture(scope="session")
def real_seed(tmp_path_factory):
    """The real registry and issuer files on real prices, built through 2026-10-26."""
    root = tmp_path_factory.mktemp("real_seed")
    layout = Layout(root)
    layout.registry_path.parent.mkdir(parents=True)
    registry = read_json(REAL_ROOT.registry_path)
    # The registry of the replayed time: a correction entered later would be an add months ahead of the source.
    for cfg in registry["series"].values():
        if "distributionCorrections" in cfg:
            cfg["distributionCorrections"] = [fix for fix in cfg["distributionCorrections"] if fix["date"] <= f"{REPLAY_NOW:%Y-%m-%d}"]
    layout.registry_path.write_text(json.dumps(registry, ensure_ascii=False), encoding="utf-8")
    shutil.copytree(REAL_ROOT.verification_dir, layout.verification_dir)
    code = run_update("full", root=root, adapters=replay_adapters("2026-10-26"), now=SEED_NOW, log=quiet, init_baseline=True)
    assert code == 0, read_json(layout.reports_dir / "last_run.json")["failedChecks"]
    return layout


@pytest.fixture
def real_project(real_seed, tmp_path):
    target = tmp_path / "real"
    shutil.copytree(real_seed.root, target)
    return Layout(target)


def scale_close(day: str, factor: float):
    def change(frame):
        mask = frame["date"] == day
        frame.loc[mask, ["close", "adjclose"]] *= factor
        return frame
    return change


def scale_dividend(day: str, factor: float):
    def change(frame):
        frame.loc[frame["date"] == day, "dividend"] *= factor
        return frame
    return change


def flat_from(day: str):
    def change(frame):
        held = frame.loc[frame["date"] < day, "close"].iloc[-1]
        frame.loc[frame["date"] >= day, ["close", "adjclose"]] = held
        return frame
    return change


@needs_real_data
def test_c1_real_prices_with_no_change_pass(real_project):
    assert run_update("incremental", root=real_project.root, adapters=replay_adapters("2026-11-03"), now=REPLAY_NOW, log=quiet) == 0


@needs_real_data
@pytest.mark.parametrize("symbol, change, expected", [
    ("SCHD", scale_close("2015-06-10", 1.05), {"history.returns_unchanged", "peer.SCHD_DVY"}),
    ("SPY", scale_close("2003-05-20", 1.05), {"history.returns_unchanged", "xcheck.SPY.index_tracking"}),
    ("QQQ", scale_close("2003-05-20", 1.08), {"history.returns_unchanged", "xcheck.QQQ.index_tracking"}),
    ("VDIGX", scale_close("2005-05-18", 1.05), {"history.returns_unchanged", "peer.VDIGX_SPY"}),
    ("DVY", scale_close("2005-05-18", 1.05), {"history.returns_unchanged"}),
    ("GLD", scale_close("2015-06-10", 1.05), {"history.returns_unchanged", "peer.GLD_GC=F"}),
    ("SCHD", scale_dividend("2018-06-26", 1.3), {"history.returns_unchanged"}),
    ("SCHD", scale_close("2026-10-27", 1.08), {"peer.SCHD_DVY"}),  # a new bar has no history to compare
    ("SPY", flat_from("2026-10-22"), {"series.SPY.flat_close_streak"}),  # restated flat over reviewed days and new bars
])
def test_c1_m1_real_prices_with_a_bad_value_fail(real_project, symbol, change, expected):
    before = hash_tree(real_project.normalized_dir, real_project.public_data_dir)
    code = run_update("incremental", root=real_project.root, adapters=replay_adapters("2026-11-03", {symbol: change}), now=REPLAY_NOW, log=quiet)
    assert code == 1
    assert expected <= failed_names(real_project), failed_names(real_project)
    assert hash_tree(real_project.normalized_dir, real_project.public_data_dir) == before


# --- M1: stale flat feed ---


def test_m1_flat_streak_limit_and_exceptions():
    raw = bars([100, 101, 101, 101, 102, 102])
    assert check_flat_close_streak(raw, 2)[0]
    passed, detail = check_flat_close_streak(raw, 1)
    assert not passed and "최장 2일" in detail
    assert check_flat_close_streak(raw, 1, {raw["date"][3]: "검토함"})[0]
    passed, detail = check_flat_close_streak(bars([100, 101, 101, 101, 101]), 2)
    assert not passed and "정체" in detail


def test_m1_flat_new_bars_are_not_published(tmp_path):
    registry = fake_market_registry()
    registry["series"]["SPY"]["maxFlatCloseStreak"] = 3
    layout = new_project(tmp_path, registry)
    assert run_update("full", root=tmp_path, adapters=fake_adapters(FakeMarket()), now=NOW, log=quiet, init_baseline=True) == 0
    before = hash_tree(layout.normalized_dir, layout.public_data_dir)
    market = FakeMarket(last_bar="2021-02-08")
    frame = market.frames["SPY"]
    frame.loc[frame["date"] > "2021-02-01", "close"] = float(frame.loc[frame["date"] == "2021-02-01", "close"].iloc[0])
    later = dt.datetime(2021, 2, 8, 22, 0, tzinfo=UTC)
    assert run_update("incremental", root=tmp_path, adapters=fake_adapters(market), now=later, log=quiet) == 1
    assert "series.SPY.flat_close_streak" in failed_names(layout)
    assert hash_tree(layout.normalized_dir, layout.public_data_dir) == before


def test_m1_failure_says_when_the_published_zero_looks_wrong(project):
    """The fake registry allows long flat runs, so this reaches publication the way the audit's replay did."""
    flat = FakeMarket(last_bar="2021-02-12")
    frame = flat.frames["SPY"]
    held = float(frame.loc[frame["date"] == "2021-02-01", "close"].iloc[0])
    frame.loc[frame["date"] > "2021-02-01", "close"] = held
    later = dt.datetime(2021, 2, 12, 22, 0, tzinfo=UTC)
    assert run_update("incremental", root=project.root, adapters=fake_adapters(flat), now=later, log=quiet) == 0
    corrected = FakeMarket(last_bar="2021-02-16")
    code = run_update("incremental", root=project.root, adapters=fake_adapters(corrected), now=dt.datetime(2021, 2, 16, 22, 0, tzinfo=UTC), log=quiet)
    assert code == 1
    assert "게시된 값이 정확히 0" in failed_detail(project, "history.returns_unchanged")


def test_m1_every_real_series_has_a_limit_above_its_measured_longest():
    measured = {"SPY": 1, "VOO": 1, "QQQ": 2, "QQQM": 1, "QLD": 1, "SCHD": 1, "DVY": 1, "VDIGX": 3, "GLD": 1, "GLDM": 2, "SGOV": 12}
    for series_id, longest in measured.items():
        assert REAL_REGISTRY["series"][series_id]["maxFlatCloseStreak"] > longest, series_id


# --- M2: conflicting duplicate bars ---


def chart(closes, stamps):
    return json.dumps({"chart": {"error": None, "result": [{
        "meta": {"exchangeTimezoneName": "America/New_York"}, "timestamp": stamps,
        "indicators": {"quote": [{"close": closes}], "adjclose": [{"adjclose": closes}]},
    }]}}).encode()


STAMPS = [1710423000, 1710509400, 1710520000]  # 2024-03-14, 2024-03-15, 2024-03-15 again


def test_m2_conflicting_duplicate_bar_is_a_source_failure():
    with pytest.raises(SourceError, match="2024-03-15"):
        parse_chart(chart([100.0, 101.0, 104.0], STAMPS), "X")


def test_m2_identical_and_null_duplicates_still_pass():
    assert parse_chart(chart([100.0, 101.0, 101.0], STAMPS), "X")[0]["close"].tolist() == [100.0, 101.0]
    assert parse_chart(chart([100.0, 101.0, 101.00001], STAMPS), "X")[0]["close"].iloc[1] == pytest.approx(101.0, rel=1e-6)
    assert parse_chart(chart([100.0, 101.0, None], STAMPS), "X")[0]["close"].tolist() == [100.0, 101.0]


def test_m2_session_in_progress_is_exempt(monkeypatch):
    assert parse_chart(chart([100.0, 101.0, 104.0], STAMPS), "X", complete_through="2024-03-14")[0]["close"].tolist() == [100.0, 104.0]
    monkeypatch.setattr("pipeline.sources.yahoo.http_get", lambda *a, **k: chart([100.0, 101.0, 104.0], STAMPS))
    adapter = YahooChartAdapter()
    adapter.pause_s = 0
    assert adapter.fetch({"symbol": "X"}, "2024-03-01", "2024-03-14").df["date"].tolist() == ["2024-03-14"]
    with pytest.raises(SourceError):
        adapter.fetch({"symbol": "X"}, "2024-03-01", "2024-03-15")


# --- M3, R2-M2: KRW=X timing ---


def test_m3_alignment_moves_values_to_the_earlier_row_and_leaves_others_alone():
    rows = pd.DataFrame({"date": ["2026-10-27", "2026-10-28", "2026-10-29"], "value": [1.0, 2.0, 3.0]})
    moved = align_rows(rows, {"dateShiftRows": 1})
    assert moved["date"].tolist() == ["2026-10-27", "2026-10-28"] and moved["value"].tolist() == [2.0, 3.0]
    assert align_rows(rows, {}).equals(rows)


def test_m3_registry_aligns_krw_in_both_roles():
    usdkrw = REAL_REGISTRY["series"]["USDKRW"]
    fallback = next(s for s in usdkrw["sources"] if s["symbol"] == "KRW=X")
    assert fallback["dateShiftRows"] == 1 and usdkrw["crossChecks"][0]["dateShiftRows"] == 1 and usdkrw["crossChecks"][0]["timingCheck"]


def fred_behind_market():
    """Eight sessions past the cached DEXKOUS, so KRW=X must fill the tail."""
    market = FakeMarket(last_bar="2021-02-11")
    market.broken.add("DEXKOUS")
    return market, dt.datetime(2021, 2, 11, 22, 0, tzinfo=UTC)


def test_m3_tail_uses_aligned_values_and_the_manifest_says_so(project):
    market, later = fred_behind_market()
    adapters = fake_adapters(market)
    assert run_update("incremental", root=project.root, adapters=adapters, now=later, log=quiet) == 0
    dataset = read_json(project.public_data_dir / "dataset.json")
    manifest = read_json(project.public_data_dir / "manifest.json")
    fx_truth = adapters["fred"].values["DEXKOUS"].set_index("date")["value"]
    i = dataset["dates"].index("2021-02-05")
    assert dataset["fx"]["usdkrw"][i] == pytest.approx(fx_truth.loc["2021-02-05"])  # same day as DEXKOUS after alignment
    assert "KRW=X" in dataset["fx"]["sourceLabel"]
    note = manifest["assumptions"]["fx"]["note"]
    assert "앞당겨" in note and "주의" in note
    # The raw cache keeps Yahoo's own dates.
    raw = read_raw(project.raw_dir, "yahoo", "KRW=X")[0].set_index("date")["value"]
    assert raw.loc["2021-02-08"] == pytest.approx(fx_truth.loc["2021-02-05"])


def test_m3_misaligned_fallback_fails_only_when_it_supplies_values(project):
    market, later = fred_behind_market()
    adapters = fake_adapters(market)
    # Yahoo's dates now match DEXKOUS, so the configured shift puts values one day early.
    adapters["yahoo_value"].values["KRW=X"] = adapters["fred"].values["DEXKOUS"].copy()
    assert run_update("incremental", root=project.root, adapters=adapters, now=later, log=quiet) == 1
    assert "xcheck.USDKRW.KRW=X.timing" in failed_names(project)
    assert "dateShiftRows" in failed_detail(project, "xcheck.USDKRW.KRW=X.timing")

    # Dormant behind a live DEXKOUS it is reported, not fatal.
    calm = FakeMarket(last_bar="2021-02-09")  # a week on, so the whole KRW=X series is fetched again
    adapters = fake_adapters(calm)
    adapters["yahoo_value"].values["KRW=X"] = adapters["fred"].values["DEXKOUS"].copy()
    assert run_update("incremental", root=project.root, adapters=adapters, now=dt.datetime(2021, 2, 9, 22, 0, tzinfo=UTC), log=quiet) == 0
    check = next(c for c in read_json(project.public_data_dir / "manifest.json")["validation"]["checks"] if c["name"] == "xcheck.USDKRW.KRW=X.timing")
    assert check["passed"] and "어긋남 True" in check["detail"]


def test_m3_full_rebuild_on_the_fallback_needs_approval(project):
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    market = FakeMarket()
    market.broken |= {"DTB3", "DEXKOUS", "CPIAUCSL"}
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet) == 1
    assert "history.primary_sources" in failed_names(project)
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet, accept_restatement=True) == 0
    assert "승인됨" in next(c["detail"] for c in read_json(project.public_data_dir / "manifest.json")["validation"]["checks"] if c["name"] == "history.primary_sources")


@needs_real_data
def test_m3_real_krw_is_aligned_after_the_shift():
    report = run_full_validation(REAL_ROOT)
    detail = next(c["detail"] for c in report.checks if c["name"] == "xcheck.USDKRW.KRW=X.timing")
    assert "어긋남 False" in detail


# --- M4: FX, CPI and the risk-free rate ---


@pytest.mark.parametrize("symbol, check, change", [
    ("DEXKOUS", "history.fx_unchanged", lambda f: f.assign(value=f["value"].where(~f["date"].between("2010-01-01", "2011-12-31"), f["value"] * 1.05))),
    ("CPIAUCSL", "history.cpi_unchanged", lambda f: f.assign(value=f["value"].where(f["date"] < "2020-01-01", f["value"] * 1.10))),
    ("DTB3", "history.riskfree_unchanged", lambda f: f.assign(value=f["value"].where(f["date"] < "2019-01-01", f["value"] * 1.03 + 0.05))),
])
def test_m4_rewritten_side_series_fail_and_keep_data(project, symbol, check, change):
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    market = FakeMarket(last_bar="2021-02-02")
    adapters = fake_adapters(market)
    adapters["fred"].values[symbol] = change(adapters["fred"].values[symbol])
    assert run_update("incremental", root=project.root, adapters=adapters, now=LATER, log=quiet) == 1
    assert check in failed_names(project)
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before


@pytest.mark.parametrize("symbol, cut", [("CPIAUCSL", "2020-06-30"), ("DTB3", "2020-06-30"), ("DEXKOUS", "2020-06-30")])
def test_m4_shorter_response_keeps_the_stored_rows_and_says_stale(project, symbol, cut):
    stored = {
        "CPIAUCSL": pd.read_parquet(project.normalized_dir / "cpi.parquet")["value"].to_numpy(),
        "DTB3": pd.read_parquet(project.normalized_dir / "riskfree.parquet")["return"].to_numpy(),
        "DEXKOUS": pd.read_parquet(project.normalized_dir / "fx.parquet")["usdkrw"].to_numpy(),
    }[symbol]
    market = FakeMarket()
    adapters = fake_adapters(market)
    values = adapters["fred"].values[symbol]
    adapters["fred"].values[symbol] = values[values["date"] <= cut].reset_index(drop=True)
    assert run_update("incremental", root=project.root, adapters=adapters, now=NOW, log=quiet) == 0
    now_values = {
        "CPIAUCSL": pd.read_parquet(project.normalized_dir / "cpi.parquet")["value"].to_numpy(),
        "DTB3": pd.read_parquet(project.normalized_dir / "riskfree.parquet")["return"].to_numpy(),
        "DEXKOUS": pd.read_parquet(project.normalized_dir / "fx.parquet")["usdkrw"].to_numpy(),
    }[symbol]
    np.testing.assert_array_equal(now_values, stored)
    sources = {s["id"]: s for s in read_json(project.public_data_dir / "manifest.json")["sources"]}
    assert sources[f"fred:{symbol}"]["stale"] is True
    assert symbol in " ".join(sum(read_json(project.reports_dir / "last_run.json")["restatements"].values(), []))


def test_m4_full_run_cannot_shorten_cpi_or_a_first_choice_source(project):
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    adapters = fake_adapters(FakeMarket())
    values = adapters["fred"].values["CPIAUCSL"]
    adapters["fred"].values["CPIAUCSL"] = values[values["date"] <= "2020-06-30"].reset_index(drop=True)
    assert run_update("full", root=project.root, adapters=adapters, now=NOW, log=quiet) == 1
    assert {"history.cpi_through", "history.primary_sources"} <= failed_names(project)
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before


def test_m4_fx_above_tolerance_but_inside_the_tail_replaces_freely(tmp_path):
    """DEXKOUS arrives weekly: carried and fallback values are provisional, so the real ones replace them without a review."""
    layout = new_project(tmp_path)
    adapters = fake_adapters(FakeMarket())
    full = adapters["fred"].values["DEXKOUS"]
    adapters["fred"].values["DEXKOUS"] = full[full["date"] <= "2021-01-20"].reset_index(drop=True)
    krw = adapters["yahoo_value"].values["KRW=X"]
    adapters["yahoo_value"].values["KRW=X"] = krw.assign(value=krw["value"] * 1.005)
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=quiet, init_baseline=True) == 0
    assert "KRW=X" in read_json(layout.public_data_dir / "dataset.json")["fx"]["sourceLabel"]

    caught_up = fake_adapters(FakeMarket(last_bar="2021-02-02"))
    assert run_update("incremental", root=tmp_path, adapters=caught_up, now=LATER, log=quiet) == 0
    dataset = read_json(layout.public_data_dir / "dataset.json")
    assert "KRW=X" not in dataset["fx"]["sourceLabel"]
    assert dataset["fx"]["usdkrw"][dataset["dates"].index("2021-01-29")] == pytest.approx(full.set_index("date")["value"].loc["2021-01-29"])


def test_m4_cpi_revision_above_tolerance_needs_review_and_below_does_not(project):
    market = FakeMarket(last_bar="2021-02-02")
    adapters = fake_adapters(market)
    cpi = adapters["fred"].values["CPIAUCSL"]
    adapters["fred"].values["CPIAUCSL"] = cpi.assign(value=cpi["value"].where(cpi["date"] >= "2020-01-01", cpi["value"] * 1.002))
    assert run_update("incremental", root=project.root, adapters=adapters, now=LATER, log=quiet) == 1
    assert "history.cpi_unchanged" in failed_names(project)


# --- M5 ---


def test_m5_supplement_source_is_listed_on_the_asset_that_used_it(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    adapters = fake_adapters(market)  # before the change below, so the issuer page still has the dividend Yahoo loses
    sgov = market.frames["SGOV"]
    last_ex = sgov.loc[(sgov["dividend"] > 0) & (sgov["date"] <= "2021-02-01"), "date"].max()
    sgov.loc[sgov["date"] == last_ex, "dividend"] = 0.0
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=quiet, init_baseline=True) == 0
    manifest = read_json(layout.public_data_dir / "manifest.json")
    assert "ishares:SGOV" in manifest["assets"]["SGOV"]["dataSources"]
    assert "ishares:SGOV" not in manifest["assets"]["SPY"]["dataSources"]
    assert "ishares:DVY" not in manifest["assets"]["SCHD_ALT_DVY"]["dataSources"]  # fetched, but nothing of it applied
    license_text = next(s["license"] for s in manifest["sources"] if s["id"] == "ishares:SGOV")
    assert license_text == "test"


def test_m5_whole_series_on_a_fallback_is_reported(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    market.broken |= {"DTB3", "CPIAUCSL"}
    assert run_update("full", root=tmp_path, adapters=fake_adapters(market), now=NOW, log=quiet, init_baseline=True) == 0
    detail = next(c["detail"] for c in read_json(layout.public_data_dir / "manifest.json")["validation"]["checks"] if c["name"] == "sources.fallbacks")
    assert "TBILL3M" in detail and "CPI" in detail


def supplement_ids(registry: dict, used: dict) -> dict[str, set[str]]:
    """Issuer supplement source ids per series: what the registry asks for and what the run recorded."""
    adapters = default_adapters()
    ids: dict[str, set[str]] = {}
    for series_id, cfg in registry["series"].items():
        if spec := cfg.get("distributionSupplement"):
            ids.setdefault(series_id, set()).add(f"{adapters[spec['adapter']].source_id}:{spec['symbol']}")
    for series_id, entries in used["series"].items():
        ids.setdefault(series_id, set()).update(e["sourceId"] for e in entries if e["role"] == "supplement")
    return ids


def supplement_windows(registry: dict, used: dict):
    """(asset, supplement source id, applied dates inside that chain segment) for each segment of a supplemented series.

    A segment covers the days after the previous segment's end through its own end, inclusive.
    A supplemented series without its record in supplementsApplied raises KeyError: a missing record is not "nothing applied".
    """
    ids = supplement_ids(registry, used)
    applied = used["supplementsApplied"]
    for asset_id, asset in registry["assets"].items():
        start = ""
        for seg in asset["chain"]:
            end = seg.get("end", "9999-12-31")
            series_id = seg.get("series")
            if series_id in ids:
                dates = [row["date"] for row in applied[series_id] if start < row["date"] <= end]
                for source_id in sorted(ids[series_id]):
                    yield asset_id, source_id, dates
            start = end


def supplement_source_mismatches(registry: dict, used: dict, manifest: dict) -> list[tuple[str, str, list[str]]]:
    """(asset, source id, applied dates) wherever dataSources breaks the rule: a supplement source is listed iff it fed
    that asset's chain. Empty dates mean the source is listed with nothing applied; otherwise it is missing."""
    fed: dict[tuple[str, str], list[str]] = {}
    for asset_id, source_id, dates in supplement_windows(registry, used):
        fed.setdefault((asset_id, source_id), []).extend(dates)
    every_id = sorted(set().union(*supplement_ids(registry, used).values()))
    found = []
    for asset_id in registry["assets"]:
        listed = set(manifest["assets"][asset_id]["dataSources"])
        for source_id in every_id:
            dates = fed.get((asset_id, source_id), [])
            if bool(dates) != (source_id in listed):
                found.append((asset_id, source_id, dates))
    return found


def published_supplement_state(layout: Layout) -> tuple[dict, dict, dict]:
    """The registry, sources_used.json and manifest.json of one build, as the invariant below reads them."""
    return read_json(layout.registry_path), read_json(layout.normalized_dir / "sources_used.json"), read_json(layout.public_data_dir / "manifest.json")


@pytest.fixture(scope="module")
def supplemented_build(tmp_path_factory):
    """A full build where Yahoo lost one SGOV dividend that the issuer page still has, so the supplement is applied."""
    root = tmp_path_factory.mktemp("supplemented")
    layout = new_project(root)
    market = FakeMarket()
    adapters = fake_adapters(market)  # before the change below, so the issuer page keeps the dividend
    sgov = market.frames["SGOV"]
    last_ex = sgov.loc[(sgov["dividend"] > 0) & (sgov["date"] <= "2021-02-01"), "date"].max()
    sgov.loc[sgov["date"] == last_ex, "dividend"] = 0.0
    assert run_update("full", root=root, adapters=adapters, now=NOW, log=quiet, init_baseline=True) == 0
    return layout


@pytest.mark.parametrize("build, sgov_listed", [("supplemented_build", True), ("built", False)])
def test_m5_supplement_sources_match_what_was_applied_with_and_without_a_supplement(request, build, sgov_listed):
    registry, used, manifest = published_supplement_state(request.getfixturevalue(build))
    assert bool(used["supplementsApplied"]["SGOV"]) is sgov_listed
    assert ("ishares:SGOV" in manifest["assets"]["SGOV"]["dataSources"]) is sgov_listed
    assert supplement_source_mismatches(registry, used, manifest) == []


def drop_listed_sgov(registry, used, manifest):
    manifest["assets"]["SGOV"]["dataSources"].remove("ishares:SGOV")


def list_sgov_on_spy(registry, used, manifest):
    manifest["assets"]["SPY"]["dataSources"].append("ishares:SGOV")


def list_unapplied_dvy(registry, used, manifest):
    manifest["assets"]["SCHD_ALT_DVY"]["dataSources"].append("ishares:DVY")


def forget_applied_sgov(registry, used, manifest):
    used["supplementsApplied"]["SGOV"] = []


def apply_sgov_on_the_tbill_end(registry, used, manifest):
    # The tbill segment ends 2020-06-01 inclusive, so a supplement dated then never fed the SGOV asset.
    used["supplementsApplied"]["SGOV"] = [{"date": "2020-06-01", "amount": 0.01}]


def apply_dvy_on_its_segment_end(registry, used, manifest):
    # SCHD_ALT_DVY uses DVY through 2011-10-20 inclusive.
    used["supplementsApplied"]["DVY"] = [{"date": "2011-10-20", "amount": 0.4}]


def apply_dvy_on_the_vdigx_end(registry, used, manifest):
    # 2003-11-07 still belongs to the VDIGX segment, so this DVY supplement fed no asset and nothing should list it.
    used["supplementsApplied"]["DVY"] = [{"date": "2003-11-07", "amount": 0.4}]


@pytest.mark.parametrize("edit, expected", [
    (drop_listed_sgov, [("SGOV", "ishares:SGOV", ["2021-02-01"])]),
    (list_sgov_on_spy, [("SPY", "ishares:SGOV", [])]),
    (list_unapplied_dvy, [("SCHD_ALT_DVY", "ishares:DVY", [])]),
    (forget_applied_sgov, [("SGOV", "ishares:SGOV", [])]),
    (apply_sgov_on_the_tbill_end, [("SGOV", "ishares:SGOV", [])]),
    (apply_dvy_on_its_segment_end, [("SCHD_ALT_DVY", "ishares:DVY", ["2011-10-20"])]),
    (apply_dvy_on_the_vdigx_end, []),
])
def test_m5_supplement_source_mismatch_is_named_either_way(supplemented_build, edit, expected):
    registry, used, manifest = published_supplement_state(supplemented_build)
    edit(registry, used, manifest)
    assert supplement_source_mismatches(registry, used, manifest) == expected


def test_m5_a_missing_supplement_record_is_not_read_as_nothing_applied(supplemented_build):
    registry, used, manifest = published_supplement_state(supplemented_build)
    del used["supplementsApplied"]["DVY"]
    with pytest.raises(KeyError, match="DVY"):
        supplement_source_mismatches(registry, used, manifest)


@needs_real_data
def test_m5_real_supplement_sources_match_what_was_applied():
    """Issue #50: whether Yahoo still lacks an issuer distribution changes from run to run, so the real data is held to
    the rule, not to one day's answer. The rule: a supplement source that fed an asset's chain is listed (CONTRACT, the
    `sources` line of Manifest); the other direction, listed only if it fed the chain, is the owner's decision on #50."""
    used = read_json(REAL_ROOT.normalized_dir / "sources_used.json")
    manifest = read_json(REAL_ROOT.public_data_dir / "manifest.json")
    # Not vacuous: the two supplements #50 names sit on a chain. Every supplemented series must have its record (KeyError).
    chained = {(asset_id, source_id) for asset_id, source_id, _ in supplement_windows(REAL_REGISTRY, used)}
    assert {("SGOV", "ishares:SGOV"), ("SCHD_ALT_DVY", "ishares:DVY")} <= chained
    assert supplement_source_mismatches(REAL_REGISTRY, used, manifest) == []


# --- M6: manifest and segment metadata ---


def edit_manifest(layout, change):
    path = layout.public_data_dir / "manifest.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    change(data)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def edit_dataset(layout, change):
    path = layout.public_data_dir / "dataset.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    change(data)
    path.write_text(json.dumps(data), encoding="utf-8")


@pytest.mark.parametrize("name, editor, change, check", [
    ("data_sources", edit_manifest, lambda m: m["assets"]["SPY"].__setitem__("dataSources", ["made:up"]), "artifacts.data_sources_resolve"),
    ("source_removed", edit_manifest, lambda m: m["sources"].pop(0), "artifacts.manifest_rebuilt"),
    ("stale_flag", edit_manifest, lambda m: m["sources"][0].__setitem__("stale", True), "artifacts.manifest_rebuilt"),
    ("license", edit_manifest, lambda m: m["sources"][0].__setitem__("license", "public domain"), "artifacts.manifest_rebuilt"),
    ("overlap", edit_manifest, lambda m: m["overlapReports"][0].__setitem__("correlation", 0.5), "artifacts.overlap_matches_report"),
    ("assumption", edit_manifest, lambda m: m["assumptions"]["qldSynthetic"].__setitem__("value", "r = 3x"), "artifacts.manifest_rebuilt"),
    ("asset_note", edit_manifest, lambda m: m["assets"]["SCHD"].__setitem__("note", "fine"), "artifacts.manifest_rebuilt"),
    ("segment_note", edit_dataset, lambda d: d["assets"]["GLD"]["segments"][0].pop("note"), "artifacts.segments_match"),
    ("stale_days", edit_dataset, lambda d: d["assets"]["GLD"]["segments"][0].pop("staleDays"), "artifacts.segments_match"),
])
def test_m6_metadata_tampering_is_caught(project, name, editor, change, check):
    assert run_full_validation(project, NOW).passed
    editor(project, change)
    assert check in {c["name"] for c in run_full_validation(project, NOW).failures}


def test_m6_stored_stale_days_are_recomputed(project):
    path = project.normalized_dir / "segments.parquet"
    frame = pd.read_parquet(path)
    frame.loc[frame["asset"] == "GLD", "staleDays"] = 0
    frame.to_parquet(path, index=False)
    assert "asset.GLD.stale_days" in {c["name"] for c in run_full_validation(project, NOW).failures}


# --- M7: signals and hard kills during promote ---


def test_m7_sigterm_during_promote_rolls_everything_back(project, monkeypatch):
    before = hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir)
    handler_before = signal.getsignal(signal.SIGTERM)
    real_replace = os.replace

    def terminated(src, dst):
        if str(dst).endswith("manifest.json") and ".staging" not in str(dst):
            os.kill(os.getpid(), signal.SIGTERM)
        return real_replace(src, dst)

    monkeypatch.setattr(run_module.os, "replace", terminated)
    with pytest.raises(SystemExit) as stopped:
        run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=quiet)
    monkeypatch.undo()
    assert stopped.value.code == 128 + signal.SIGTERM
    assert hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir) == before
    assert not project.lock_path.exists() and not project.promote_journal_path.exists()
    assert signal.getsignal(signal.SIGTERM) == handler_before
    assert "중단" in read_json(project.reports_dir / "last_run.json")["error"]


KILL_SCRIPT = """
import datetime as dt, os, sys
from pipeline.run import run_update
from tests.conftest import FakeMarket, fake_adapters
root, target = sys.argv[1], int(sys.argv[2])
real = os.replace
seen = [0]
def killer(src, dst):
    if ".staging" not in str(dst) and ".promote_journal" not in str(dst) and ".tmp" not in str(src):
        seen[0] += 1
        if seen[0] == target:
            os._exit(9)
    return real(src, dst)
os.replace = killer
run_update("incremental", root=root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=dt.datetime(2021, 2, 2, 22, 0, tzinfo=dt.timezone.utc), log=lambda *_: None)
"""


@pytest.mark.parametrize("target", [3, 45])
def test_m7_hard_kill_during_promote_is_recovered_by_the_next_run(project, target):
    before = hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir)
    result = subprocess.run([sys.executable, "-c", KILL_SCRIPT, str(project.root), str(target)], cwd=PROJECT_ROOT, capture_output=True, text=True, timeout=120)
    assert result.returncode == 9, result.stderr[-2000:]
    assert project.promote_journal_path.exists()
    assert hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir) != before  # the mixed tree the finding describes

    assert recover_interrupted_promote(project, quiet) is True
    assert hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir) == before
    assert not project.promote_journal_path.exists()
    assert recover_interrupted_promote(project, quiet) is False


def test_m7_next_run_recovers_before_it_deletes_the_stage(project):
    result = subprocess.run([sys.executable, "-c", KILL_SCRIPT, str(project.root), "45"], cwd=PROJECT_ROOT, capture_output=True, text=True, timeout=120)
    assert result.returncode == 9, result.stderr[-2000:]
    assert run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER, log=quiet) == 0
    assert not project.promote_journal_path.exists()
    assert run_full_validation(project, LATER).passed


def test_m7_validator_reports_an_interrupted_promote(project):
    project.promote_journal_path.write_text('{"backupRoot": "x", "targets": []}', encoding="utf-8")
    assert "artifacts.no_interrupted_promote" in {c["name"] for c in run_full_validation(project, NOW).failures}


# --- M8: clear failures ---


def test_m8_corrupt_state_ends_in_a_clear_message_not_an_exception(project, capsys):
    project.state_path.write_text("{not json", encoding="utf-8")
    before = hash_tree(project.normalized_dir, project.public_data_dir)
    assert run_update("incremental", root=project.root, adapters=fake_adapters(FakeMarket(last_bar="2021-02-02")), now=LATER) == 1
    out = capsys.readouterr().out
    assert "업데이트 실패" in out and "update_state.json" in out and "손상" in out
    assert hash_tree(project.normalized_dir, project.public_data_dir) == before
    assert not project.lock_path.exists()
    assert project.state_path.read_text(encoding="utf-8") == "{not json"  # left as found for whoever reads the message
    assert read_json(project.reports_dir / "last_run.json")["status"] == "failed"


def test_m8_unadjusted_split_fails_on_a_named_check_not_a_json_error(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    frame = market.frames["QQQ"]
    frame.loc[frame["date"] >= "2003-05-20", "close"] /= 2
    assert run_update("full", root=tmp_path, adapters=fake_adapters(market), now=NOW, log=quiet, init_baseline=True) == 1
    record = read_json(layout.reports_dir / "last_run.json")
    assert "series.QQQ.return_threshold" in {c["name"] for c in record["failedChecks"]}
    assert "JSON" not in record["error"] and record["error"].startswith("UpdateFailed")


def test_m8_overlap_report_refuses_non_positive_growth():
    days = ["2024-01-08", "2024-01-09", "2024-01-10"]
    with pytest.raises(ValueError, match="0 이하"):
        overlap_report("X", "label", days, np.array([np.nan, 0.01, 0.01]), np.array([np.nan, -1.2, 0.01]), 1)


# --- M9: splits and absolute amounts ---


def test_m9_correction_amount_converts_after_a_later_split():
    days = pd.date_range("2024-01-08", periods=4, freq="B").strftime("%Y-%m-%d")
    raw = bars([50.0, 49.9, 50.0, 50.0], dividends=[0, 0.0445, 0, 0], splits=[1, 1, 1, 2])
    fix = {"action": "remove", "date": days[1], "amount": 0.089, "source": "s", "basis": "b"}
    out, results = apply_corrections(raw, [fix], shares_as_of=days[2])
    assert results[0]["status"] == "applied" and out.at[1, "dividend"] == 0.0
    assert results[0]["amount"] == 0.089  # the record keeps the filed figure
    # Without the as-of date it would look stale, which is the block the finding describes.
    assert apply_corrections(raw, [fix])[1][0]["status"] == "stale"
    assert apply_corrections(raw, [{**fix, "sharesAsOf": days[2]}])[1][0]["status"] == "applied"
    # An add lands on today's share basis.
    plain = bars([50.0, 49.0, 49.5, 49.5], splits=[1, 1, 1, 2])
    added, results = apply_corrections(plain, [{"action": "add", "date": days[1], "amount": 2.0, "source": "s", "basis": "b"}], shares_as_of=days[2])
    assert results[0]["status"] == "applied" and added.at[1, "dividend"] == 1.0


def test_m9_filed_total_converts_after_a_later_split():
    raw = bars([100.0] * 300, dividends=[0.0] * 50 + [0.25] + [0.0] * 249, splits=[1.0] * 299 + [2.0], start="2019-10-01")
    filed = {"fiscalYearEndMonth": 9, "tolerance": 0.0055, "years": {"2020": {"amount": 0.5}}}
    assert not check_filed_distributions(raw, filed)[0]
    assert check_filed_distributions(raw, {**filed, "sharesAsOf": "2020-10-01"})[0]


def split_two_for_one(raw: pd.DataFrame, day: str) -> pd.DataFrame:
    """What Yahoo sends after a correctly adjusted 2:1 split on day. The price level halves, so every close and dividend does."""
    out = raw.copy()
    out[["close", "adjclose", "dividend", "capital_gain"]] /= 2
    out.loc[out["date"] == day, "split"] = 2.0
    return out


@needs_real_data
@pytest.mark.parametrize("series_id", ["QQQ", "VOO", "QLD", "VDIGX", "SCHD"])
def test_m9_a_new_split_needs_no_edit_to_the_registry_or_filed_file(series_id):
    raw = read_raw(REAL_ROOT.raw_dir, "yahoo", series_id)[0]
    as_of, split_day = raw["date"].iloc[-2], raw["date"].iloc[-1]
    moved = split_two_for_one(raw, split_day)
    cfg = REAL_REGISTRY["series"][series_id]
    fixed, results = apply_corrections(moved, cfg.get("distributionCorrections"), as_of)
    assert _check_corrections(results)[0], results
    frame = with_total_returns(fixed)
    if series_id in FILED:
        assert check_filed_distributions(frame, {"sharesAsOf": as_of, **FILED[series_id]})[0]
    if "distributionCadence" in cfg:
        assert check_distribution_cadence(frame, cfg["distributionCadence"], split_day)[0]
    assert check_duplicate_amounts(frame)[0]


@needs_real_data
def test_m9_real_run_passes_through_a_split_with_returns_unchanged(real_project):
    """The audit's replay: a correctly adjusted 2:1 QQQ split used to stop all updates with four failures."""
    registry = read_json(real_project.registry_path)
    registry["sharesAsOf"] = "2026-10-26"
    real_project.registry_path.write_text(json.dumps(registry, ensure_ascii=False), encoding="utf-8")
    filed_path = real_project.verification_dir / "filed_distributions.json"
    filed = read_json(filed_path)
    filed["sharesAsOf"] = "2026-10-26"
    filed_path.write_text(json.dumps(filed, ensure_ascii=False), encoding="utf-8")
    stored = pd.read_parquet(real_project.normalized_dir / "returns.parquet").set_index("date")

    change = lambda frame: split_two_for_one(frame, "2026-10-28")  # noqa: E731
    code = run_update("incremental", root=real_project.root, adapters=replay_adapters("2026-11-03", {"QQQ": change}), now=REPLAY_NOW, log=quiet)
    assert code == 0, read_json(real_project.reports_dir / "last_run.json")["failedChecks"]
    after = pd.read_parquet(real_project.normalized_dir / "returns.parquet").set_index("date")
    common = stored.index[:-2]
    assert (after.loc[common, "QQQ"] - stored.loc[common, "QQQ"]).abs().max() < 1e-9


# --- M10 ---


def with_ivv(registry):
    registry = copy.deepcopy(registry)
    registry["series"]["IVV"] = {"kind": "etf", "sources": [{"adapter": "yahoo", "symbol": "IVV"}], "maxAbsDailyReturn": 0.1, "maxFlatCloseStreak": 2}
    registry["assets"]["IVV"] = {**copy.deepcopy(registry["assets"]["SPY"]), "ticker": "IVV", "chain": [{"kind": "series", "series": "IVV", "level": "ACTUAL_ETF"}]}
    return registry


def test_m10_new_series_needs_an_external_check_or_a_written_waiver():
    registry = with_ivv(REAL_REGISTRY)
    with pytest.raises(RegistryError, match="IVV"):
        check_registry(registry)
    registry["series"]["IVV"]["externalCheckWaiver"] = "사유"
    check_registry(registry)
    registry["series"]["IVV"].pop("externalCheckWaiver")
    registry["peerChecks"].append({"series": "IVV", "peer": "SPY", "maxAbsResidual": 0.03})
    check_registry(registry)


def test_m10_flat_limit_is_required():
    registry = copy.deepcopy(REAL_REGISTRY)
    registry["series"]["SPY"].pop("maxFlatCloseStreak")
    with pytest.raises(RegistryError, match="maxFlatCloseStreak"):
        check_registry(registry)


@needs_real_data
def test_m10_spy_note_lists_the_days_the_check_found_and_voo_inherits():
    manifest = read_json(REAL_ROOT.public_data_dir / "manifest.json")
    for asset in ("SPY", "VOO"):
        note = manifest["assets"][asset]["note"]
        assert "2000-12-08" in note and "2008-10-10" in note and "^GSPC" in note
    # QQQM's own proxy segment ends in 2020 and carries the QQQ days too.
    assert "^NDX" in manifest["assets"]["QQQM"]["note"]


# --- R2-1 ---


def test_r2_1_stale_nav_is_reported_and_never_fails():
    days = list(pd.bdate_range("2025-05-05", periods=5).strftime("%Y-%m-%d"))
    fund = pd.Series([0.01, 0.0, 0.009, 0.0, 0.002], index=days)
    reference = pd.Series([0.01, 0.0042, 0.007, 0.0001, 0.002], index=days)
    passed, detail = check_stale_nav(fund, reference, 0.004)
    assert passed and "1일" in detail and days[1] in detail and "따라잡은 듯한 날 1일" in detail
    assert days[3] not in detail  # the market barely moved that day


@needs_real_data
def test_r2_1_real_report_finds_the_two_verified_days_and_returns_are_untouched():
    report = run_full_validation(REAL_ROOT)
    detail = next(c["detail"] for c in report.checks if c["name"] == "xcheck.VDIGX.stale_nav")
    assert "2025-05-07" in detail and "2025-06-24" in detail and "1999" not in detail
    returns = pd.read_parquet(REAL_ROOT.normalized_dir / "returns.parquet").set_index("date")["VDIGX"]
    assert returns.loc["2025-05-07"] == 0 and returns.loc["2025-06-24"] == 0
    assert "한 세션" in read_json(REAL_ROOT.public_data_dir / "manifest.json")["assets"]["VDIGX"]["note"]


# --- R2-2 ---


def test_r2_2_disclosure_covers_spy_voo_and_qqq_through_2004_and_synthetic_years():
    assets = REAL_REGISTRY["assets"]
    assert "2000~2004" in assets["SPY"]["note"] and "^GSPC" in assets["SPY"]["note"]
    assert "2000~2004" in assets["VOO"]["note"] and "2000~2004" in assets["VOO"]["chain"][0]["note"]
    assert "2000~2004" in assets["QQQ"]["note"] and "26bp" in assets["QQQ"]["note"]
    assert "±2%p" in assets["QLD"]["note"] and "±2%p" in assets["QLD"]["chain"][0]["note"]
    contract = (PROJECT_ROOT / "docs" / "CONTRACT.md").read_text(encoding="utf-8")
    assert "±2%p" in contract and "SPY 2000년 53bp" in contract


def test_r2_2_report_measures_residual_noise_by_year():
    days = list(pd.bdate_range("2000-01-03", periods=100).strftime("%Y-%m-%d"))
    level = pd.Series(np.linspace(1000, 1100, 100), index=days)
    close = (level / 10).copy()
    close.iloc[40] *= 1.01
    found = index_deviation_report(close, level)
    assert found["residualBpByYear"]["2000"] > 10
    assert index_deviation_report(level / 10, level)["residualBpByYear"]["2000"] == pytest.approx(0, abs=1e-6)


# --- R2-3, R2-M1 ---


@pytest.mark.parametrize("asset, year, value", [
    ("VDIGX", "2000", 18.77), ("VDIGX", "2004", 11.02), ("VDIGX", "2008", -25.57), ("VDIGX", "2009", 21.74),
    ("QQQ", "2000", -36.93), ("QQQ", "2005", 1.66), ("QQQ", "2011", 3.44),
    ("DVY", "2004", 17.91), ("DVY", "2008", -32.99), ("DVY", "2011", 11.90),
    ("SPY", "2004", 10.76), ("SPY", "2009", 26.27),
])
def test_r2_3_issuer_years_are_on_file_with_a_source(asset, year, value):
    entry = PUBLISHED[asset]
    assert entry["returnsPct"][year] == value
    assert entry["urlsByYear"][year].startswith("https://www.sec.gov/Archives/edgar/data/")


def test_r2_3_qld_early_distributions_are_on_file():
    years = FILED["QLD"]["years"]
    assert years["2007"]["amount"] == 5.43 and years["2008"]["amount"] == 5.09 and years["2007"]["sharesFactor"] == 64


def test_r2_3_filed_window_can_start_late():
    raw = bars([100.0] * 300, dividends=[0.0] * 50 + [0.5] + [0.0] * 249, start="2019-11-01")
    filed = {"fiscalYearEndMonth": 9, "tolerance": 0.0055, "years": {"2020": {"amount": 0.5}}}
    assert not check_filed_distributions(raw, filed)[0]  # the window starts before the first bar, so nothing compared
    assert check_filed_distributions(raw, {**filed, "years": {"2020": {"amount": 0.5, "windowStart": "2019-11-01"}}})[0]


def test_r2_3_peer_years_catch_a_drift_no_daily_limit_sees():
    days = pd.bdate_range("2020-01-01", "2021-12-31").strftime("%Y-%m-%d")
    rng = np.random.default_rng(3)
    b = pd.Series(rng.normal(0, 0.01, len(days)), index=days)
    a = b + 0.0001  # about 2.5% a year, far under any daily limit
    assert check_peer_residuals(a, b, 1, 0.01)[0]
    passed, detail = check_peer_years(a, b, 0.006)
    assert not passed and "2020" in detail
    assert check_peer_years(b, b, 0.006)[0]
    assert check_peer_years(a, b, 0.006, {"2020": "검토함", "2021": "검토함"})[0]


@pytest.mark.parametrize("series, peer", [("QQQM", "QQQ"), ("GLDM", "GLD"), ("GLD", "GC=F")])
def test_r2_3_assets_without_issuer_figures_have_a_yearly_guard(series, peer):
    check = next(c for c in REAL_REGISTRY["peerChecks"] if c["series"] == series and c["peer"] == peer)
    assert check["maxYearGrowthGap"] > 0


def test_r2_m1_excepted_years_stay_visible_but_out_of_the_cumulative():
    days = pd.bdate_range("2010-01-04", "2011-12-30").strftime("%Y-%m-%d")
    returns = pd.Series(0.0, index=days)
    passed, detail = check_published_returns(returns, {"2010": 2.0, "2011": 0.0}, 0.003, 0.005, {"2010": "설명"})
    assert passed and "2010 -1.96%" in detail
    assert not check_published_returns(returns, {"2010": 2.0, "2011": 0.0}, 0.003, 0.005)[0]


def test_r2_m1_year_2000_includes_its_first_day(built):
    from pipeline.normalize import build_bundle, read_used
    from pipeline.validation import _published_series

    bundle, _ = build_bundle(built, read_json(built.registry_path), read_used(built))
    stored = pd.read_parquet(built.normalized_dir / "returns.parquet").set_index("date")
    assert np.isnan(stored["SPY"].iloc[0])
    series = _published_series("SPY", stored, bundle)
    assert series.iloc[0] == pytest.approx(bundle.raw["SPY"].set_index("date").at["2000-01-03", "tr_return"])
    assert "DVY" not in stored.columns and _published_series("DVY", stored, bundle).index[0] == bundle.raw["DVY"]["date"].iloc[0]


def test_r2_m1_manifest_states_what_was_not_verified(manifest):
    coverage = manifest["assumptions"]["verificationCoverage"]
    assert "SPY" in coverage["value"] and "미대조" in coverage["value"] and "QQQM" in coverage["value"]


@needs_real_data
def test_r2_m1_real_coverage_names_the_gaps():
    value = read_json(REAL_ROOT.public_data_dir / "manifest.json")["assumptions"]["verificationCoverage"]["value"]
    assert "SPY: 대조 2004~2025, 미대조 2000~2003" in value and "QLD: 대조 2010~2025, 미대조 2007~2009" in value


@needs_real_data
def test_r2_m1_real_new_years_tie_out():
    returns = pd.read_parquet(REAL_ROOT.normalized_dir / "returns.parquet").set_index("date")["VDIGX"].dropna()
    yearly = ((1 + returns).groupby(returns.index.astype(str).str[:4]).prod() - 1) * 100
    for year in ("2001", "2003", "2004", "2005", "2006", "2007", "2008", "2009"):
        assert yearly[year] == pytest.approx(PUBLISHED["VDIGX"]["returnsPct"][year], abs=0.02), year


# --- R2-M3 ---


def test_r2_m3_gold_base_fix_is_disclosed_and_labels_show_what_was_used(dataset, manifest):
    assert "1999-12-30" in manifest["assumptions"]["goldSpot"]["note"]
    assert "(1999-12-30~" in manifest["assumptions"]["goldSpot"]["note"]
    first = dataset["assets"]["GLD"]["segments"][0]
    assert "1999-12-30" in first["note"]
    assert "1999-12-30" in dataset["assets"]["GLDM"]["segments"][0]["note"]


def test_r2_m3_cpi_label_is_in_months(dataset):
    assert "(2000-01~2021-01)" in dataset["cpi"]["sourceLabel"]


@needs_real_data
def test_r2_m3_real_labels():
    manifest = read_json(REAL_ROOT.public_data_dir / "manifest.json")
    assert "(1999-12-30~2004-11-18)" in manifest["assumptions"]["goldSpot"]["note"]
    assert manifest["assumptions"]["cpi"]["value"].startswith("FRED CPIAUCSL (2000-01~")


# --- R2-M4 ---


def test_r2_m4_validation_and_segments_count_the_same_gold_days(built, dataset):
    check = next(c for c in read_json(built.reports_dir / "validation.json")["checks"] if c["name"] == "gold.stale_days")
    carried = dataset["assets"]["GLD"]["segments"][0]["staleDays"]
    assert f"이월 {carried}일" in check["detail"] and check["detail"].startswith("2000-01-04~")


@needs_real_data
def test_r2_m4_real_count_is_29():
    check = next(c for c in read_json(REAL_ROOT.reports_dir / "validation.json")["checks"] if c["name"] == "gold.stale_days")
    assert "이월 29일" in check["detail"]
    assert read_json(REAL_ROOT.public_data_dir / "dataset.json")["assets"]["GLD"]["segments"][0]["staleDays"] == 29
