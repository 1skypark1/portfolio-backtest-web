"""A failed run leaves data/normalized and public/data byte-identical and exits non-zero."""
import datetime as dt
import os

import pytest

import pipeline.run as run_module
from pipeline.run import run_update
from pipeline.sources.base import FetchResult, SourceAdapter
from tests.conftest import NOW, FakeMarket, fake_adapters, hash_tree, new_project, read_json

LATER = NOW + dt.timedelta(days=1)  # 2021-02-02, after the close
quiet = lambda *_: None  # noqa: E731


def protected(layout):
    return hash_tree(layout.normalized_dir, layout.public_data_dir)


def test_simulated_adapter_failure_preserves_everything(project):
    before = protected(project)
    state_before = read_json(project.state_path)
    market = FakeMarket(last_bar="2021-02-02")
    market.broken.add("QLD")
    code = run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet)
    assert code == 1
    assert protected(project) == before
    record = read_json(project.reports_dir / "last_run.json")
    assert record["status"] == "failed" and "QLD" in record["error"]
    state = read_json(project.state_path)
    assert state["assets"] == state_before["assets"]  # per-asset state still describes the data on disk
    assert state["lastRun"]["status"] == "failed"


def test_failure_on_a_full_run_preserves_everything(project):
    before = protected(project)
    raw_before = hash_tree(project.raw_dir)
    market = FakeMarket()
    market.broken.add("SPY")
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet) == 1
    assert protected(project) == before
    assert hash_tree(project.raw_dir) == raw_before


def test_validation_failure_preserves_everything(project):
    before = protected(project)
    market = FakeMarket()
    market.frames["GLD"].loc[market.frames["GLD"]["date"] == "2015-03-16", "close"] = -1.0
    assert run_update("full", root=project.root, adapters=fake_adapters(market), now=NOW, log=quiet) == 1
    assert protected(project) == before
    record = read_json(project.reports_dir / "last_run.json")
    assert any(c["name"] == "series.GLD.abnormal_prices" for c in record["failedChecks"])


def test_unexpected_exception_is_a_clean_failure(project):
    class Exploding(SourceAdapter):
        source_id = "yahoo"
        label = "x"
        license = "x"

        def fetch(self, spec, start, end):
            raise ZeroDivisionError("bug")

    before = protected(project)
    adapters = fake_adapters(FakeMarket())
    adapters["yahoo"] = Exploding()
    assert run_update("incremental", root=project.root, adapters=adapters, now=NOW, log=quiet) == 1
    assert protected(project) == before


def test_promotion_failure_rolls_back(project, monkeypatch):
    before = hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir)
    real_replace = os.replace

    def failing(src, dst):
        if str(dst).endswith("dataset.json") and "public" in str(dst) and ".staging" not in str(dst):
            raise OSError("disk full")
        return real_replace(src, dst)

    market = FakeMarket(last_bar="2021-02-02")
    monkeypatch.setattr(run_module.os, "replace", failing)
    code = run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet)
    assert code == 1
    assert hash_tree(project.normalized_dir, project.public_data_dir, project.raw_dir) == before


def test_exit_nonzero_with_nothing_published_on_first_run_failure(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    market.broken.add("SPY")
    assert run_update("full", root=tmp_path, adapters=fake_adapters(market), now=NOW, log=quiet, init_baseline=True) == 1
    assert not (layout.public_data_dir / "dataset.json").exists()
    assert not (layout.normalized_dir / "returns.parquet").exists()


def test_fred_outage_falls_back_and_says_so(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    market.broken |= {"DTB3", "DEXKOUS", "CPIAUCSL"}
    assert run_update("full", root=tmp_path, adapters=fake_adapters(market), now=NOW, log=quiet, init_baseline=True) == 0
    dataset = read_json(layout.public_data_dir / "dataset.json")
    manifest = read_json(layout.public_data_dir / "manifest.json")
    assert dataset["riskFree"]["sourceId"] == "yahoo:^IRX"
    assert "H.10" in dataset["fx"]["sourceLabel"] and "KRW=X" in dataset["fx"]["sourceLabel"]
    assert dataset["cpi"]["seasonallyAdjusted"] is False and "BLS" in dataset["cpi"]["sourceLabel"]
    assert "DTB3" in manifest["assumptions"]["fredStatus"]["value"]
    assert {"yahoo:^IRX", "fed_h10:dat00_ko", "yahoo:KRW=X", "bls:CUUR0000SA0"} <= {s["id"] for s in manifest["sources"]}


def test_gold_mirror_outage_falls_back_then_fails_validation(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    market.broken.add("lbma_gold_daily")
    assert run_update("full", root=tmp_path, adapters=fake_adapters(market), now=NOW, log=quiet, init_baseline=True) == 1
    failed = {c["name"]: c["detail"] for c in read_json(layout.reports_dir / "last_run.json")["failedChecks"]}
    assert "gold.source" in failed
    assert "asset.GLD.coverage" in failed  # pre-2000-08-30 stays null instead of being invented
    staged = next(layout.staging_dir.glob("run-*"))
    segments = (staged / "data" / "reports" / "coverage.json")
    assert read_json(segments)["GLD"]["segments"][0]["level"] == "PROXY_ASSET"


def test_incremental_fred_outage_keeps_cache_and_extends_from_fallback(project):
    market = FakeMarket(last_bar="2021-03-31")
    market.broken |= {"DTB3"}
    # 30 sessions after the cached DTB3, so the cached rate alone is too stale.
    later = dt.datetime(2021, 3, 31, 22, 0, tzinfo=dt.timezone.utc)
    code = run_update("incremental", root=project.root, adapters=fake_adapters(market), now=later, log=quiet)
    assert code == 0, read_json(project.reports_dir / "last_run.json")
    dataset = read_json(project.public_data_dir / "dataset.json")
    assert dataset["riskFree"]["sourceId"] == "fred:DTB3+yahoo:^IRX"
    assert dataset["dates"][-1] == "2021-03-31"


def test_failed_run_message_is_clear(project, capsys):
    market = FakeMarket(last_bar="2021-02-02")
    market.broken.add("SPY")
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER) == 1
    out = capsys.readouterr().out
    assert "업데이트 실패" in out and "SPY" in out
