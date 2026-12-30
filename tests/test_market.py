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
import pipeline.run as run_module
from pipeline.market import MarketConfigError, build_market_file, load_market_config, run_market_stage, trading_days_after
from pipeline.run import run_update
from tests.conftest import NOW, STOCK_IDS, FakeMarket, fake_adapters, hash_tree, new_project, read_json  # noqa: F401

quiet = lambda *_: None  # noqa: E731
STAMP = "2021-01-05T22:00:00+00:00"
TODAY = dt.datetime(2021, 1, 5, 22, tzinfo=dt.timezone.utc)  # Tuesday: after the close that AAA and CCC last show (Monday 2021-01-04)
ALL_CHECKS = ["source", "empty", "positive", "dailyMove", "freshness"]

CONFIG = {
    "schemaVersion": 1,
    "assets": [
        {"id": "AAA", "name": "에이", "group": "지수", "currency": "USD", "kind": "price", "maxDailyMove": 0.1, "source": {"raw": "yahoo", "symbol": "^AAA", "column": "value"}},
        {"id": "BBB", "name": "비", "group": "환율", "currency": "KRW", "kind": "price", "maxDailyMove": 0.05, "source": {"raw": "fred", "symbol": "BBB1", "column": "value"}},
        {"id": "CCC", "name": "씨", "group": "ETF", "currency": "USD", "kind": "price", "maxDailyMove": 0.1, "source": {"raw": "yahoo", "symbol": "CCC", "column": "close"}},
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
    doc = build_market_file(layout, CONFIG, TODAY)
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
    assert aaa["check"] == {"state": "ok", "reasons": [], "ran": ALL_CHECKS}
    assert doc["staleAfterTradingDays"] == 3


def broken_asset(doc, asset_id, ran=("source",)):
    """An asset whose values were withheld: only the checks up to the failing one ran."""
    asset = next(a for a in doc["assets"] if a["id"] == asset_id)
    assert asset["dates"] == [] and asset["levels"] == []
    assert asset["check"]["state"] == "needsReview" and asset["check"]["ran"] == list(ran)
    return asset["check"]["reasons"]


def test_a_missing_source_file_marks_only_that_asset(tmp_path):
    layout = raw_cache(tmp_path)
    data_path, meta_path = raw_paths(layout.raw_dir, "fred", "BBB1")
    data_path.unlink()
    meta_path.unlink()
    doc = build_market_file(layout, CONFIG, TODAY)
    reasons = broken_asset(doc, "BBB")
    assert any("원천 파일" in r for r in reasons)
    assert [a["check"]["state"] for a in doc["assets"]] == ["ok", "needsReview", "ok"]
    assert doc["assets"][0]["levels"] == [100.0, 101.5, 103.25]


def test_a_file_without_the_close_column_is_withheld(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "CCC", pd.DataFrame({"date": ["2020-12-31"], "adjclose": [40.0]}))
    assert any("close" in r for r in broken_asset(build_market_file(layout, CONFIG, TODAY), "CCC"))


def test_a_file_with_no_rows_is_withheld(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "fred", "BBB1", pd.DataFrame({"date": pd.Series([], dtype=str), "value": pd.Series([], dtype=float)}))
    assert any("종가" in r for r in broken_asset(build_market_file(layout, CONFIG, TODAY), "BBB", ran=("source", "empty")))


@pytest.mark.parametrize("bad", [np.nan, np.inf, -np.inf])
def test_a_non_numeric_level_withholds_the_whole_asset_not_the_row(tmp_path, bad):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, bad, 103.25]}))
    doc = build_market_file(layout, CONFIG, TODAY)
    assert any("숫자가 아닌 값 1행" in r for r in broken_asset(doc, "AAA", ran=("source", "empty")))
    json.dumps(doc, allow_nan=False)  # the file must still be writable


def test_a_date_that_is_not_a_plain_day_withholds_that_asset_only(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "fred", "BBB1", pd.DataFrame({"date": ["12/30/2020", "12/31/2020"], "value": [1085.5, 1086.0]}))
    doc = build_market_file(layout, CONFIG, TODAY)
    assert any("YYYY-MM-DD" in r for r in broken_asset(doc, "BBB"))
    assert doc["assets"][0]["check"]["state"] == "ok"


def test_a_date_that_is_not_on_the_calendar_withholds_that_asset_only(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "fred", "BBB1", pd.DataFrame({"date": ["2020-12-30", "2021-02-30"], "value": [1085.5, 1086.0]}))
    doc = build_market_file(layout, CONFIG, TODAY)  # must not raise: one asset's bad date is not the stage's failure
    assert any("달력에 없는 날짜: 2021-02-30" in r for r in broken_asset(doc, "BBB"))
    assert doc["assets"][0]["check"]["state"] == "ok"


def test_duplicate_dates_withhold_the_asset(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-30"], "value": [100.0, 101.0]}))
    assert any("중복" in r for r in broken_asset(build_market_file(layout, CONFIG, TODAY), "AAA"))


# --- the market checks (CONTRACT 9.4): one fixture per check, none of them skipped -----------------------------------

def checked(layout, now=TODAY, config=CONFIG):
    return {a["id"]: a for a in build_market_file(layout, config, now)["assets"]}


def with_config(**asset_updates):
    config = json.loads(json.dumps(CONFIG))
    for asset_id, update in asset_updates.items():
        next(a for a in config["assets"] if a["id"] == asset_id).update(update)
    return config


def test_empty_a_file_with_no_rows_fails_the_empty_check_and_stops_there(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "fred", "BBB1", pd.DataFrame({"date": pd.Series([], dtype=str), "value": pd.Series([], dtype=float)}))
    asset = checked(layout)["BBB"]
    assert asset["check"]["ran"] == ["source", "empty"] and asset["dates"] == []
    assert any("종가가 하나도 없음" in r for r in asset["check"]["reasons"])


def test_empty_a_blank_level_fails_the_empty_check_and_withholds_the_whole_asset(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, None, 103.25]}))
    asset = checked(layout)["AAA"]
    assert asset["check"]["state"] == "needsReview" and asset["check"]["ran"] == ["source", "empty"]
    assert asset["dates"] == [] and asset["levels"] == []
    assert any("숫자가 아닌 값 1행" in r for r in asset["check"]["reasons"])


@pytest.mark.parametrize("bad, rows", [(0.0, 1), (-5.0, 1)])
def test_positive_a_level_at_or_below_zero_is_flagged_and_the_numbers_stay(tmp_path, bad, rows):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, bad, 103.25]}))
    asset = checked(layout)["AAA"]
    assert asset["check"]["state"] == "needsReview" and asset["check"]["ran"] == ALL_CHECKS
    assert asset["dates"] == ["2020-12-30", "2020-12-31", "2021-01-04"] and asset["levels"] == [100.0, bad, 103.25]
    assert any(f"0 이하 값 {rows}행" in r and "2020-12-31" in r for r in asset["check"]["reasons"])


def test_positive_a_value_that_rounds_to_zero_is_flagged_because_the_file_stores_it_rounded(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, 100.0, 0.0000001]}))
    assert any("0 이하" in r for r in checked(layout)["AAA"]["check"]["reasons"])


def test_daily_move_a_jump_over_the_limit_is_flagged_with_the_worst_day(tmp_path):
    layout = raw_cache(tmp_path)  # AAA's limit is 10%
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, 111.0, 103.0]}))
    asset = checked(layout)["AAA"]
    assert asset["check"]["state"] == "needsReview" and asset["check"]["ran"] == ALL_CHECKS
    assert asset["levels"] == [100.0, 111.0, 103.0]  # still shown, next to the flag
    [reason] = asset["check"]["reasons"]
    # +11.0% on 2020-12-31 is the larger of the two moves; -7.2% on 2021-01-04 is inside the limit.
    assert "2020-12-31" in reason and "+11.0%" in reason and "10%" in reason and "건" not in reason


def test_daily_move_counts_the_other_days_when_several_break_the_limit(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, 150.0, 60.0]}))
    [reason] = checked(layout)["AAA"]["check"]["reasons"]
    assert "2021-01-04" in reason and "-60.0%" in reason and "외 1일" in reason


def test_daily_move_a_fall_counts_as_much_as_a_rise(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "fred", "BBB1", pd.DataFrame({"date": ["2020-12-30", "2020-12-31"], "value": [1000.0, 900.0]}))
    asset = checked(layout)["BBB"]  # limit 5%
    assert asset["check"]["state"] == "needsReview" and any("-10.0%" in r for r in asset["check"]["reasons"])


def test_daily_move_exactly_at_the_limit_passes(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, 150.0, 150.0]}))
    assert checked(layout, config=with_config(AAA={"maxDailyMove": 0.5}))["AAA"]["check"]["state"] == "ok"


@pytest.mark.parametrize("prev,cur,limit", [(100.0, 106.0, 0.06), (100.0, 130.0, 0.30), (100.0, 70.0, 0.30), (1.0, 1.06, 0.06)])
def test_daily_move_exact_decimal_boundary_passes(tmp_path, prev, cur, limit):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-31", "2021-01-04"], "value": [prev, cur]}))
    assert checked(layout, config=with_config(AAA={"maxDailyMove": limit}))["AAA"]["check"]["state"] == "ok"


def test_daily_move_just_above_decimal_boundary_fails(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-31", "2021-01-04"], "value": [100.0, 106.000001]}))
    assert checked(layout, config=with_config(AAA={"maxDailyMove": 0.06}))["AAA"]["check"]["state"] == "needsReview"


def test_daily_move_sees_an_excess_the_float_quotient_rounds_away():
    # The raw cache rounds this last digit off, so the function is called directly.
    levels = [35.0, 30.099999999999998]
    assert not abs(levels[1] / levels[0] - 1) > 0.14
    assert len(market_module._daily_move(["2020-12-31", "2021-01-04"], levels, 0.14)) == 1


def test_daily_move_looks_at_the_whole_series_not_only_the_recent_days(tmp_path):
    layout = raw_cache(tmp_path)
    dates = ["2019-03-01", "2019-03-04", "2019-03-05", "2020-12-31", "2021-01-04"]
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": dates, "value": [100.0, 100.0, 300.0, 300.0, 301.0]}))
    assert any("2019-03-05" in r for r in checked(layout)["AAA"]["check"]["reasons"])


@pytest.mark.parametrize("levels", [[0.0, 100.0, 101.0], [100.0, 0.0, 101.0], [100.0, 101.0, -3.0]])
def test_daily_move_skips_a_pair_with_a_close_that_is_not_positive(tmp_path, levels):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": levels}))
    reasons = checked(layout)["AAA"]["check"]["reasons"]
    assert len(reasons) == 1 and "0 이하" in reasons[0]  # no division by zero, and the bad close is reported once, by `positive`


@pytest.mark.parametrize(
    "asof, today, expected",
    [
        ("2021-01-04", "2021-01-04", 0),  # same day
        ("2021-01-04", "2021-01-05", 1),
        ("2021-01-08", "2021-01-11", 1),  # Friday to Monday: the weekend is not counted
        ("2021-01-08", "2021-01-09", 0),  # Friday to Saturday
        ("2021-01-08", "2021-01-15", 5),  # a week
        ("2021-01-05", "2021-01-04", 0),  # a date after today (clock skew) is not negative
        ("2020-12-31", "2021-01-05", 3),  # a holiday (1 January) counts: no calendar is known
        ("2024-02-28", "2024-03-01", 2),  # across a leap day
    ],
)
def test_trading_days_after_counts_weekdays_after_the_base_date_through_today(asof, today, expected):
    assert trading_days_after(asof, dt.date.fromisoformat(today)) == expected


def test_freshness_three_trading_days_pass_and_the_fourth_fails(tmp_path):
    layout = raw_cache(tmp_path)  # AAA last shows Monday 2021-01-04
    for today, state in [(dt.datetime(2021, 1, 7, 22, tzinfo=dt.timezone.utc), "ok"), (dt.datetime(2021, 1, 8, 22, tzinfo=dt.timezone.utc), "needsReview")]:
        asset = checked(layout, now=today)["AAA"]
        assert asset["check"]["state"] == state and asset["check"]["ran"] == ALL_CHECKS
        assert asset["dates"][-1] == "2021-01-04"  # the numbers stay
    [reason] = checked(layout, now=dt.datetime(2021, 1, 8, 22, tzinfo=dt.timezone.utc))["AAA"]["check"]["reasons"]
    assert "2021-01-04" in reason and "4거래일 지남" in reason and "기준 3거래일" in reason


def test_freshness_is_set_per_asset_and_falls_back_to_the_file_default(tmp_path):
    layout = raw_cache(tmp_path)
    later = dt.datetime(2021, 1, 8, 22, tzinfo=dt.timezone.utc)  # AAA and CCC are 4 days old, BBB (ends 2020-12-31) 6
    doc = build_market_file(layout, with_config(AAA={"staleAfterTradingDays": 5}, BBB={"staleAfterTradingDays": 6}), later)
    assert {a["id"]: a["check"]["state"] for a in doc["assets"]} == {"AAA": "ok", "BBB": "ok", "CCC": "needsReview"}
    config = with_config()
    config["staleAfterTradingDays"] = 4
    doc = build_market_file(layout, config, later)
    assert doc["staleAfterTradingDays"] == 4 and {a["id"]: a["check"]["state"] for a in doc["assets"]} == {"AAA": "ok", "BBB": "needsReview", "CCC": "ok"}


def test_one_asset_can_fail_several_checks_and_each_leaves_its_reason(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, 150.0, -1.0]}))
    asset = checked(layout, now=dt.datetime(2021, 1, 20, 22, tzinfo=dt.timezone.utc))["AAA"]
    assert asset["check"]["ran"] == ALL_CHECKS and len(asset["check"]["reasons"]) == 3  # 0 이하, 하루 변동, 지난 거래일


def test_a_check_failure_in_one_asset_leaves_the_others_alone(tmp_path):
    layout = raw_cache(tmp_path)
    put_raw(layout, "yahoo", "^AAA", pd.DataFrame({"date": ["2020-12-30", "2020-12-31", "2021-01-04"], "value": [100.0, 200.0, 103.0]}))
    doc = build_market_file(layout, CONFIG, TODAY)
    assert [a["check"]["state"] for a in doc["assets"]] == ["needsReview", "ok", "ok"]


def test_the_shipped_config_loads_and_keeps_the_first_five_market_assets_in_order():
    config = load_market_config(PROJECT_ROOT / "data" / "registry" / "market.json")
    assert all(0 < a["maxDailyMove"] < 1 for a in config["assets"] if a["kind"] == "price")  # a 금리 자산 has a bp limit instead (test_market_rates)
    first_five = [a for a in config["assets"] if a["id"] in ("SP500", "NDX", "GOLD", "USDKRW", "SCHD")]
    assert [a["id"] for a in first_five] == ["SP500", "NDX", "GOLD", "USDKRW", "SCHD"]  # the added assets (test_market_assets) go between them
    assert {a["id"]: a["currency"] for a in first_five} == {"SP500": "USD", "NDX": "USD", "GOLD": "USD", "USDKRW": "KRW", "SCHD": "USD"}
    assert all("fetch" not in a["source"] for a in first_five)  # already received by the backtest stage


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
        lambda c: c["assets"][0].pop("maxDailyMove"),
        lambda c: c["assets"][0].update(maxDailyMove=0),
        lambda c: c["assets"][0].update(maxDailyMove=1),
        lambda c: c["assets"][0].update(maxDailyMove="0.2"),
        lambda c: c["assets"][0].update(maxDailyMove=True),
        lambda c: c["assets"][0].update(staleAfterTradingDays=0),
        lambda c: c["assets"][0].update(staleAfterTradingDays=1.5),
        lambda c: c["assets"][0].update(staleAfterTradingDays=True),
        lambda c: c.update(staleAfterTradingDays=0),
        lambda c: c["assets"][0].update(annualizationDays=0),
        lambda c: c["assets"][0].update(annualizationDays=252.5),
        lambda c: c["assets"][0].update(annualizationDays=True),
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
    assert run_market_stage(layout, TODAY, quiet) is True
    assert layout.market_path == layout.public_data_dir / "market.json"
    doc = read_json(layout.market_path)
    assert [a["id"] for a in doc["assets"]] == ["AAA", "BBB", "CCC"]
    assert doc["generatedAt"] == STAMP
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
    assert [a["id"] for a in doc["assets"] if a["kind"] == "price"] == ["SP500", "NDX", "KOSPI", "KOSDAQ", "GOLD", "SILVER", "BTC", "USDKRW", "DXY", "SCHD", *STOCK_IDS]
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


# --- a failing market check never changes the backtest stage (CONTRACT 9.5) ---------------------------------------

RECENT = ["2021-01-28", "2021-01-29", "2021-02-01", "2021-02-02"]
# One market asset per check, with a raw file the check must reject. The files are put in place after the backtest stage
# has promoted, exactly where the market stage begins, so the update itself is the real one and nothing is mocked in it.
CHECK_FIXTURES = {
    "source": ("MISSINGX", None, "원천 파일이 없음"),
    "empty": ("EMPTYX", pd.DataFrame({"date": pd.Series([], dtype=str), "value": pd.Series([], dtype=float)}), "종가가 하나도 없음"),
    "positive": ("NEGX", pd.DataFrame({"date": RECENT, "value": [10.0, 10.1, 0.0, 10.0]}), "0 이하 값 1행"),
    "dailyMove": ("JUMPX", pd.DataFrame({"date": RECENT, "value": [10.0, 10.2, 20.0, 20.1]}), "하루 변동"),
    "freshness": ("OLDX", pd.DataFrame({"date": ["2021-01-04", "2021-01-05"], "value": [10.0, 10.1]}), "거래일 지남"),
}


@pytest.mark.parametrize("check", list(CHECK_FIXTURES))
def test_a_market_asset_that_fails_each_check_leaves_the_backtest_stage_and_its_exit_code_unchanged(project, tmp_path, monkeypatch, check):
    reference = Layout(tmp_path / "reference")
    shutil.copytree(project.root, reference.root)
    assert update(reference) == 0
    healthy = backtest_outputs(reference)

    symbol, frame, expected_reason = CHECK_FIXTURES[check]
    config = {"schemaVersion": 1, "assets": [{"id": "BADX", "name": "나쁜 자산", "group": "지수", "currency": "USD", "kind": "price", "maxDailyMove": 0.1, "source": {"raw": "yahoo", "symbol": symbol, "column": "value"}}]}
    project.market_config_path.write_text(json.dumps(config), encoding="utf-8")
    real_stage = run_module.run_market_stage

    def stage_after_putting_the_bad_file(layout, now, log, *rest):
        if frame is not None:
            put_raw(layout, "yahoo", symbol, frame)
        return real_stage(layout, now, log, *rest)

    monkeypatch.setattr(run_module, "run_market_stage", stage_after_putting_the_bad_file)
    assert update(project) == 0  # the exit code is the backtest stage's
    # The one thing the backtest stage did not write is the bad raw file this test put in place for the market stage.
    assert {key: data for key, data in backtest_outputs(project).items() if symbol not in key} == healthy
    [asset] = read_json(project.market_path)["assets"]
    assert asset["check"]["state"] == "needsReview" and check in asset["check"]["ran"]
    assert any(expected_reason in reason for reason in asset["check"]["reasons"])
    assert read_json(project.market_run_path)["status"] == "ok"  # the stage ran; the asset is what needs review
    assert [reason for reason in asset["check"]["reasons"] if expected_reason not in reason] == []  # nothing else fired


def test_an_update_hands_its_clock_to_the_market_stage(project):
    assert update(project) == 0
    doc = read_json(project.market_path)
    assert doc["generatedAt"] == LATER.isoformat(timespec="seconds")  # the update's `now`, not the wall clock


def test_each_asset_carries_its_annualization_days_defaulting_to_252(tmp_path):
    layout = raw_cache(tmp_path)
    doc = checked(layout, config=with_config(BBB={"annualizationDays": 365}))
    assert [doc[i]["annualizationDays"] for i in ("AAA", "BBB", "CCC")] == [252, 365, 252]
