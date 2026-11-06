"""The market series (CONTRACT 9): built from the raw cache that the backtest stage already filled, kept apart from the dataset.

Every test builds its own raw cache from small frames, so none of them depends on the real data (the worktree has none).
"""
import datetime as dt
import json
import shutil
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

import pipeline.market as market_module
from pipeline.config import PROJECT_ROOT, Layout
from pipeline.io_utils import raw_paths, write_raw
from pipeline.market import MarketConfigError, build_market_file, load_market_config, run_market_stage
from pipeline.run import run_update
from tests.conftest import NOW, FakeMarket, fake_adapters, hash_tree, new_project, read_json  # noqa: F401

quiet = lambda *_: None  # noqa: E731
STAMP = "2021-02-01T22:00:00+00:00"

CONFIG = {
    "schemaVersion": 1,
    "assets": [
        {"id": "AAA", "name": "에이", "group": "지수", "currency": "USD", "kind": "price", "source": {"raw": "yahoo", "symbol": "^AAA", "column": "value"}},
        {"id": "BBB", "name": "비", "group": "환율", "currency": "KRW", "kind": "price", "source": {"raw": "fred", "symbol": "BBB1", "column": "value"}},
        {"id": "CCC", "name": "씨", "group": "ETF", "currency": "USD", "kind": "price", "source": {"raw": "yahoo", "symbol": "CCC", "column": "close"}},
    ],
}


def put_raw(layout: Layout, raw: str, symbol: str, frame: pd.DataFrame) -> None:
    write_raw(layout.raw_dir, raw, symbol, frame, {"source": raw, "symbol": symbol, "url": f"fake://{raw}/{symbol}", "retrievedAt": STAMP})


def raw_cache(tmp_path) -> Layout:
    layout = Layout(tmp_path / "proj")
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, 101.5, 103.25]}))
    # BBB stops two sessions earlier than AAA: each market asset keeps its own last date.
    put_raw(layout, "fred", "BBB1", pd.DataFrame({"date": ["2020-12-30", "2020-12-31"], "value": [1085.5, 1086.0]}))
    put_raw(layout, "yahoo", "CCC", pd.DataFrame({"date": ["2020-12-31", "2021-01-04"], "close": [50.0, 49.5], "adjclose": [40.0, 39.6], "dividend": [0.0, 0.0]}))
    return layout


def test_the_file_carries_each_asset_in_config_order_with_its_own_dates_and_levels(tmp_path):
    layout = raw_cache(tmp_path)
    doc = build_market_file(layout, CONFIG, STAMP)
    assert doc["schemaVersion"] == 1 and doc["generatedAt"] == STAMP
    assert [a["id"] for a in doc["assets"]] == ["AAA", "BBB", "CCC"]
    aaa, bbb, ccc = doc["assets"]
    assert aaa["dates"] == ["2020-12-30", "2020-12-31", "2021-01-04"] and aaa["levels"] == [100.0, 101.5, 103.25]
    assert bbb["dates"] == ["2020-12-30", "2020-12-31"] and bbb["levels"] == [1085.5, 1086.0]
    # The close column, not adjclose: 가격 기준 means no dividends added back.
    assert ccc["levels"] == [50.0, 49.5]
    assert (aaa["name"], aaa["group"], aaa["currency"], aaa["kind"]) == ("에이", "지수", "USD", "price")
    assert bbb["currency"] == "KRW"
    assert aaa["source"] == {"id": "yahoo:^AAA", "label": "Yahoo Finance ^AAA"}
    assert bbb["source"]["id"] == "fred:BBB1"
    assert aaa["check"] == {"state": "ok", "reasons": [], "ran": ["source"]}


def broken_asset(doc, asset_id):
    asset = next(a for a in doc["assets"] if a["id"] == asset_id)
    assert asset["dates"] == [] and asset["levels"] == []
    assert asset["check"]["state"] == "needsReview" and asset["check"]["ran"] == ["source"]
    return asset["check"]["reasons"]


def test_a_missing_source_file_marks_only_that_asset(tmp_path):
    layout = raw_cache(tmp_path)
    data_path, meta_path = raw_paths(layout.raw_dir, "fred", "BBB1")
    data_path.unlink()
    meta_path.unlink()
    doc = build_market_file(layout, CONFIG, STAMP)
    reasons = broken_asset(doc, "BBB")
    assert any("원천 파일" in r for r in reasons)
    assert [a["check"]["state"] for a in doc["assets"]] == ["ok", "needsReview", "ok"]
    assert doc["assets"][0]["levels"] == [100.0, 101.5, 103.25]


def test_a_file_without_the_close_column_is_withheld(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "CCC", pd.DataFrame({"date": ["2020-12-31"], "adjclose": [40.0]}))
    assert any("close" in r for r in broken_asset(build_market_file(layout, CONFIG, STAMP), "CCC"))


def test_a_file_with_no_rows_is_withheld(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "fred", "BBB1", pd.DataFrame({"date": pd.Series([], dtype=str), "value": pd.Series([], dtype=float)}))
    assert any("종가" in r for r in broken_asset(build_market_file(layout, CONFIG, STAMP), "BBB"))


@pytest.mark.parametrize("bad", [np.nan, np.inf, -np.inf])
def test_a_non_numeric_level_withholds_the_whole_asset_not_the_row(tmp_path, bad):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, bad, 103.25]}))
    doc = build_market_file(layout, CONFIG, STAMP)
    assert any("숫자가 아닌 값 1행" in r for r in broken_asset(doc, "AAA"))
    json.dumps(doc, allow_nan=False)  # the file must still be writable


def test_a_date_that_is_not_a_plain_day_withholds_that_asset_only(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "fred", "BBB1", pd.DataFrame({"date": ["12/30/2020", "12/31/2020"], "value": [1085.5, 1086.0]}))
    doc = build_market_file(layout, CONFIG, STAMP)
    assert any("YYYY-MM-DD" in r for r in broken_asset(doc, "BBB"))
    assert doc["assets"][0]["check"]["state"] == "ok"


def test_duplicate_dates_withhold_the_asset(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-30"], "value": [100.0, 101.0]}))
    assert any("중복" in r for r in broken_asset(build_market_file(layout, CONFIG, STAMP), "AAA"))


def test_the_shipped_config_lists_the_first_five_market_assets_and_loads():
    config = load_market_config(PROJECT_ROOT / "data" / "registry" / "market.json")
    assert [a["id"] for a in config["assets"]] == ["SP500", "NDX", "GOLD", "USDKRW", "SCHD"]
    assert {a["id"]: a["currency"] for a in config["assets"]} == {"SP500": "USD", "NDX": "USD", "GOLD": "USD", "USDKRW": "KRW", "SCHD": "USD"}


def write_config(tmp_path, mutate):
    config = json.loads(json.dumps(CONFIG))
    mutate(config)
    path = tmp_path / "market.json"
    path.write_text(json.dumps(config), encoding="utf-8")
    return path


@pytest.mark.parametrize(
    "mutate",
    [
        lambda c: c["assets"].append(dict(c["assets"][0])),
        lambda c: c["assets"][0].update(currency="EUR"),
        lambda c: c["assets"][0].update(kind="rate"),
        lambda c: c["assets"][0].pop("name"),
        lambda c: c["assets"][0]["source"].update(column="adjclose"),
        lambda c: c.update(schemaVersion=2),
        lambda c: c["assets"][0].update(id="a-b"),
        lambda c: c["assets"][0].update(id="S&P"),
    ],
)
def test_a_config_the_builder_could_not_honour_is_refused(tmp_path, mutate):
    with pytest.raises(MarketConfigError):
        load_market_config(write_config(tmp_path, mutate))


def stage_layout(tmp_path) -> Layout:
    layout = raw_cache(tmp_path)
    layout.registry_path.parent.mkdir(parents=True)
    layout.market_config_path.write_text(json.dumps(CONFIG), encoding="utf-8")
    return layout


def test_the_stage_writes_the_market_file_and_a_run_record_without_touching_the_network(tmp_path, monkeypatch):
    def no_network(*_a, **_k):
        raise AssertionError("the market stage must not fetch")

    monkeypatch.setattr("pipeline.sources.base.requests.get", no_network)
    monkeypatch.setattr("pipeline.sources.base.urllib.request.urlopen", no_network)
    layout = stage_layout(tmp_path)
    assert run_market_stage(layout, dt.datetime(2021, 2, 1, 22, tzinfo=dt.timezone.utc), quiet) is True
    assert layout.market_path == layout.public_data_dir / "market.json"
    doc = read_json(layout.market_path)
    assert [a["id"] for a in doc["assets"]] == ["AAA", "BBB", "CCC"]
    assert doc["generatedAt"] == "2021-02-01T22:00:00+00:00"
    record = read_json(layout.market_run_path)
    assert record["status"] == "ok" and record["error"] is None and record["assets"] == {"AAA": "ok", "BBB": "ok", "CCC": "ok"}


def test_a_stage_that_cannot_run_reports_it_and_leaves_the_previous_file(tmp_path):
    layout = stage_layout(tmp_path)
    assert run_market_stage(layout, NOW, quiet) is True
    before = layout.market_path.read_bytes()
    layout.market_config_path.write_text("{ not json", encoding="utf-8")
    logged = []
    assert run_market_stage(layout, NOW + dt.timedelta(days=1), logged.append) is False
    assert layout.market_path.read_bytes() == before
    record = read_json(layout.market_run_path)
    assert record["status"] == "failed" and record["error"]
    assert any("시장 단계 실패" in line for line in logged)


def test_a_missing_config_is_a_failed_stage_not_a_crash(tmp_path):
    layout = raw_cache(tmp_path)
    assert run_market_stage(layout, NOW, quiet) is False
    assert not layout.market_path.exists()
    assert read_json(layout.market_run_path)["status"] == "failed"


# --- inside an update --------------------------------------------------------------------------------------------

LATER = NOW + dt.timedelta(days=1)  # 2021-02-02, after the close


def update(layout, **kwargs):
    market = FakeMarket(last_bar="2021-02-02")
    return run_update("incremental", root=layout.root, adapters=fake_adapters(market), now=LATER, log=quiet, **kwargs)


def backtest_outputs(layout):
    """Everything the backtest stage owns that does not carry a wall-clock time."""
    out = {str(Path(path).relative_to(layout.root)): data for path, data in hash_tree(layout.normalized_dir, layout.raw_dir).items()}
    for name in ("dataset.json", "manifest.json"):
        out[name] = (layout.public_data_dir / name).read_bytes()
    return out


def test_an_update_writes_the_market_file_from_the_raw_cache_it_just_promoted(built):
    doc = read_json(built.market_path)
    assert [a["id"] for a in doc["assets"]] == ["SP500", "NDX", "GOLD", "USDKRW", "SCHD"]
    by_id = {a["id"]: a for a in doc["assets"]}
    schd = pd.read_parquet(built.raw_dir / "yahoo" / "SCHD.parquet")
    assert by_id["SCHD"]["dates"] == list(schd["date"]) and by_id["SCHD"]["levels"] == pytest.approx(list(schd["close"]), abs=5e-7)
    krw = pd.read_parquet(built.raw_dir / "fred" / "DEXKOUS.parquet")
    assert by_id["USDKRW"]["dates"][-1] == krw["date"].iloc[-1] and by_id["USDKRW"]["currency"] == "KRW"
    assert by_id["GOLD"]["check"]["state"] == "ok"
    # The fake registry has no index cross-check, so the index files do not exist: only those two rows need review.
    assert [i for i, a in by_id.items() if a["check"]["state"] != "ok"] == ["SP500", "NDX"]
    assert read_json(built.market_run_path)["status"] == "ok"


def test_market_assets_never_reach_the_lab_dataset_or_its_selectable_assets(built):
    dataset, manifest = read_json(built.public_data_dir / "dataset.json"), read_json(built.public_data_dir / "manifest.json")
    for market_only in ("SP500", "NDX"):
        assert market_only not in dataset["assets"] and market_only not in manifest["assets"]
    assert not (set(read_json(built.market_path)["assets"][0]) & {"returns", "segments", "distributions"})


def test_a_market_stage_that_fails_changes_nothing_the_backtest_stage_made(project, tmp_path, monkeypatch):
    twin = Layout(tmp_path / "twin")
    shutil.copytree(project.root, twin.root)
    assert update(project) == 0
    healthy = backtest_outputs(project)

    def explode(*_a, **_k):
        raise RuntimeError("market bug")

    monkeypatch.setattr(market_module, "build_market_file", explode)
    assert update(twin) == 0  # the exit code is the backtest stage's
    assert backtest_outputs(twin) == healthy
    assert read_json(twin.market_run_path)["status"] == "failed"
    assert "market bug" in read_json(twin.market_run_path)["error"]


def test_a_broken_market_config_does_not_stop_the_backtest_update(project):
    reference = Layout(project.root.parent / "reference")
    shutil.copytree(project.root, reference.root)
    assert update(reference) == 0
    project.market_config_path.write_text("{ not json", encoding="utf-8")
    assert update(project) == 0
    assert backtest_outputs(project) == backtest_outputs(reference)
    assert read_json(project.market_run_path)["status"] == "failed"


def test_a_failed_backtest_stage_leaves_the_market_file_alone(project):
    before = project.market_path.read_bytes()
    market = FakeMarket(last_bar="2021-02-02")
    market.broken.add("QLD")
    assert run_update("incremental", root=project.root, adapters=fake_adapters(market), now=LATER, log=quiet) == 1
    assert project.market_path.read_bytes() == before
