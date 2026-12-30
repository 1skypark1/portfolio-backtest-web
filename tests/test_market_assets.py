"""The second batch of market assets (issue #8): 코스피, 코스닥, 은, 비트코인, 달러인덱스, fetched by the market stage itself.

Each source's parsing is checked against a response fixture shaped like Yahoo's v8 chart reply, and the stage tests build
their own market cache, so none of this depends on real data or on the network (the worktree has neither).
"""
import datetime as dt
import json
import pathlib
import shutil

import pandas as pd
import pytest

import pipeline.sources.yahoo as yahoo_module
from pipeline.config import PROJECT_ROOT, Layout
from pipeline.io_utils import raw_paths, write_raw
from pipeline.market import MarketConfigError, build_market_file, check_market_config, load_market_config, run_market_stage
from pipeline.run import run_update
from pipeline.sources import default_adapters
from pipeline.sources.base import FetchResult, SourceAdapter, SourceError
from tests.conftest import NOW, STOCK_IDS, STOCK_SYMBOLS, FakeMarket, fake_adapters, hash_tree, read_json

NEW_IDS = ["KOSPI", "KOSDAQ", "SILVER", "BTC", "DXY"]
SYMBOLS = {"KOSPI": "^KS11", "KOSDAQ": "^KQ11", "SILVER": "SI=F", "BTC": "BTC-USD", "DXY": "DX-Y.NYB"}
MARKET_NOW = dt.datetime(2026, 11, 6, 22, 0, tzinfo=dt.timezone.utc)  # Friday after the NYSE close


def utc(day: str, hour: int = 0) -> int:
    return int(dt.datetime.fromisoformat(f"{day}T{hour:02d}:00:00+00:00").timestamp())


def chart_body(symbol: str, tz: str, bars: list[tuple[int, float | None]]) -> bytes:
    """The shape of Yahoo's v8 chart reply: timestamps in UTC seconds, closes in the quote block, the exchange time zone in meta."""
    return json.dumps({"chart": {"error": None, "result": [{
        "meta": {"symbol": symbol, "exchangeTimezoneName": tz},
        "timestamp": [t for t, _ in bars],
        "indicators": {"quote": [{"close": [c for _, c in bars]}], "adjclose": [{"adjclose": [c for _, c in bars]}]},
    }]}}).encode()


# One fixture per source. Closes are what the real series show in kind (index points, futures dollars, dollars per coin).
FIXTURES = {
    "^KS11": ("Asia/Seoul", [(utc("2026-11-02"), 2612.4), (utc("2026-11-03"), 2598.75), (utc("2026-11-04"), None), (utc("2026-11-05"), 2634.1)],
              [("2026-11-02", 2612.4), ("2026-11-03", 2598.75), ("2026-11-05", 2634.1)]),
    "^KQ11": ("Asia/Seoul", [(utc("2026-11-02"), 801.25), (utc("2026-11-03"), 795.5), (utc("2026-11-05"), 812.0)],
              [("2026-11-02", 801.25), ("2026-11-03", 795.5), ("2026-11-05", 812.0)]),
    "SI=F": ("America/New_York", [(utc("2026-11-02", 13), 33.455), (utc("2026-11-03", 13), 33.9), (utc("2026-11-05", 13), 34.12)],
             [("2026-11-02", 33.455), ("2026-11-03", 33.9), ("2026-11-05", 34.12)]),
    "BTC-USD": ("UTC", [(utc("2026-10-30"), 67000.5), (utc("2026-10-31"), 67500.0), (utc("2026-11-01"), 68100.25), (utc("2026-11-02"), 67900.0)],
                [("2026-10-30", 67000.5), ("2026-10-31", 67500.0), ("2026-11-01", 68100.25), ("2026-11-02", 67900.0)]),
    "DX-Y.NYB": ("America/New_York", [(utc("2026-11-02", 5), 99.85), (utc("2026-11-03", 5), 100.12), (utc("2026-11-05", 5), 99.4)],
                 [("2026-11-02", 99.85), ("2026-11-03", 100.12), ("2026-11-05", 99.4)]),
}


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(yahoo_module.time, "sleep", lambda _s: None)


@pytest.mark.parametrize("symbol", list(FIXTURES))
def test_each_source_response_parses_into_dated_closes_and_a_blank_close_is_dropped(symbol, monkeypatch):
    tz, bars, expected = FIXTURES[symbol]
    monkeypatch.setattr(yahoo_module, "http_get", lambda url, **_k: chart_body(symbol, tz, bars))
    result = default_adapters()["yahoo_value"].fetch({"symbol": symbol}, "2026-10-01", "2026-11-06")
    assert list(zip(result.df["date"], result.df["value"])) == expected
    assert list(result.df.columns) == ["date", "value"]


def test_a_bar_after_the_end_of_the_window_is_a_session_in_progress_and_is_clipped(monkeypatch):
    bars = [(utc("2026-11-04", 13), 33.4), (utc("2026-11-05", 13), 33.6), (utc("2026-11-06", 13), 33.1)]
    monkeypatch.setattr(yahoo_module, "http_get", lambda url, **_k: chart_body("SI=F", "America/New_York", bars))
    result = default_adapters()["yahoo_value"].fetch({"symbol": "SI=F"}, "2026-10-01", "2026-11-05")
    assert list(result.df["date"]) == ["2026-11-04", "2026-11-05"]


def test_bitcoin_keeps_its_weekend_closes(monkeypatch):
    tz, bars, _ = FIXTURES["BTC-USD"]
    monkeypatch.setattr(yahoo_module, "http_get", lambda url, **_k: chart_body("BTC-USD", tz, bars))
    result = default_adapters()["yahoo_value"].fetch({"symbol": "BTC-USD"}, "2026-10-01", "2026-11-06")
    weekdays = {dt.date.fromisoformat(d).weekday() for d in result.df["date"]}
    assert {5, 6} <= weekdays  # 2026-10-31 is a Saturday, 2026-11-01 a Sunday


def test_a_blocked_response_is_a_source_error(monkeypatch):
    body = json.dumps({"chart": {"result": None, "error": {"code": "Not Found", "description": "No data found, symbol may be delisted"}}}).encode()
    monkeypatch.setattr(yahoo_module, "http_get", lambda url, **_k: body)
    with pytest.raises(SourceError):
        default_adapters()["yahoo_value"].fetch({"symbol": "^KS11"}, "2026-10-01", "2026-11-06")


# --- the shipped config ------------------------------------------------------------------------------------------------

def shipped():
    return load_market_config(PROJECT_ROOT / "data" / "registry" / "market.json")


def test_the_shipped_config_has_the_five_new_assets_fetched_from_yahoo_with_their_own_limits():
    config = shipped()
    by_id = {a["id"]: a for a in config["assets"]}
    for asset_id in NEW_IDS:
        asset = by_id[asset_id]
        assert asset["source"]["raw"] == "yahoo" and asset["source"]["symbol"] == SYMBOLS[asset_id]
        assert asset["source"]["fetch"]["adapter"] == "yahoo_value" and asset["source"]["fetch"].get("session", "nyse") == {"BTC": "utcDay", "SILVER": "futures", "DXY": "futures"}.get(asset_id, "nyse")  # noqa: E501
        assert asset["source"]["fetch"]["adapter"] == "yahoo_value" and asset["source"]["column"] == "value"
        assert 0 < asset["maxDailyMove"] < 1  # a limit of its own, written in the file
    assert [a["id"] for a in config["assets"] if a["kind"] == "price"] == ["SP500", "NDX", "KOSPI", "KOSDAQ", "GOLD", "SILVER", "BTC", "USDKRW", "DXY", "SCHD", *STOCK_IDS]  # the 금리 자산 between them are test_market_rates
    assert by_id["KOSPI"]["currency"] == "KRW" and by_id["KOSDAQ"]["currency"] == "KRW" and by_id["BTC"]["currency"] == "USD"
    # Assets the backtest stage already fetches are not fetched again.
    for asset_id in ("SP500", "NDX", "GOLD", "USDKRW", "SCHD"):
        assert "fetch" not in by_id[asset_id]["source"]


def test_the_eight_single_stocks_are_usd_price_assets_fetched_from_yahoo_and_kept_out_of_the_backtest():
    config = shipped()
    stocks = [a for a in config["assets"] if a["group"] == "미국 주식"]
    assert [a["id"] for a in stocks] == STOCK_IDS
    assert [a["source"]["symbol"] for a in stocks] == list(STOCK_SYMBOLS)
    assert [a["name"] for a in stocks] == [*STOCK_IDS[:-1], "BRK.B"]
    for asset in stocks:
        assert asset["currency"] == "USD" and asset["kind"] == "price"
        assert asset["source"]["raw"] == "yahoo" and asset["source"]["column"] == "value"
        assert asset["source"]["fetch"] == {"adapter": "yahoo_value"}  # the default session is nyse
    registry = json.loads((PROJECT_ROOT / "data" / "registry" / "assets.json").read_text(encoding="utf-8"))
    assert not set(STOCK_IDS) & set(registry["assets"]) and not set(STOCK_SYMBOLS) & set(registry["series"])


def test_bitcoin_annualises_over_365_days_and_no_other_asset_overrides_the_default():
    by_id = {a["id"]: a for a in shipped()["assets"]}
    assert by_id["BTC"]["annualizationDays"] == 365
    assert [a["id"] for a in by_id.values() if "annualizationDays" in a] == ["BTC"]


def test_the_limits_clear_the_largest_move_each_series_has_made_and_stay_loose_enough_to_mean_something():
    # Largest one-day moves in the real histories (1999-11 through 2026-11): checked by hand when the limits were set.
    largest = {"KOSPI": 0.1791, "KOSDAQ": 0.1410, "SILVER": 0.3135, "BTC": 0.3717, "DXY": 0.0268}
    by_id = {a["id"]: a for a in shipped()["assets"]}
    for asset_id, move in largest.items():
        limit = by_id[asset_id]["maxDailyMove"]
        assert limit > move * 1.2, f"{asset_id}: the limit must clear the real worst day with room"
        assert limit <= 0.6


@pytest.mark.parametrize(
    "mutate",
    [
        lambda a: a["source"].update(fetch={}),
        lambda a: a["source"].update(fetch={"adapter": ""}),
        lambda a: a["source"].update(fetch={"adapter": "yahoo_value", "session": "tokyo"}),
        lambda a: a["source"].update(fetch="yahoo_value"),
        lambda a: a.update(annualizationDays=0),
        lambda a: a.update(annualizationDays=365.5),
        lambda a: a.update(annualizationDays=True),
    ],
)
def test_a_fetch_or_annualization_setting_the_stage_could_not_honour_is_refused(mutate):
    config = json.loads(json.dumps(shipped()))
    mutate(next(a for a in config["assets"] if a["id"] == "BTC"))
    with pytest.raises(MarketConfigError):
        check_market_config(config)


@pytest.mark.parametrize("start", ["2000/01/01", "20000101", "2000-02-30", 2000])
def test_a_bad_fetch_start_is_refused(start):
    config = json.loads(json.dumps(shipped()))
    config["fetchStart"] = start
    with pytest.raises(MarketConfigError):
        check_market_config(config)


# --- the stage fetches, keeps and checks the new assets ---------------------------------------------------------------------

class Scripted(SourceAdapter):
    """A Yahoo-like adapter that serves one frame per symbol and can be told to refuse, as a blocked source does."""

    source_id = "yahoo"
    label = "Yahoo Finance"
    license = "test"

    def __init__(self, frames: dict[str, pd.DataFrame]):
        self.frames, self.blocked, self.calls = frames, set(), []

    def fetch(self, spec, start, end):
        self.calls.append((spec["symbol"], start, end))
        if spec["symbol"] in self.blocked:
            raise SourceError(f"{spec['symbol']}: simulated block")
        frame = self.frames[spec["symbol"]]
        return FetchResult(frame[(frame["date"] >= start) & (frame["date"] <= end)].reset_index(drop=True), f"fake://{spec['symbol']}", "fake")


def frames_for(last_weekday: str = "2026-11-05") -> dict[str, pd.DataFrame]:
    weekdays = [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2026-10-26", last_weekday)]
    every_day = [d.strftime("%Y-%m-%d") for d in pd.date_range("2026-10-26", "2026-11-06")]
    out = {s: pd.DataFrame({"date": weekdays, "value": [100.0 + i for i in range(len(weekdays))]}) for s in ("^KS11", "^KQ11", "SI=F", "DX-Y.NYB")}
    out["BTC-USD"] = pd.DataFrame({"date": every_day, "value": [67000.0 + 10 * i for i in range(len(every_day))]})
    for symbol in STOCK_SYMBOLS:
        out[symbol] = out["^KS11"]
    return out


def market_project(tmp_path) -> Layout:
    layout = Layout(tmp_path / "proj")
    layout.market_config_path.parent.mkdir(parents=True)
    layout.market_config_path.write_text((PROJECT_ROOT / "data" / "registry" / "market.json").read_text(encoding="utf-8"), encoding="utf-8")
    return layout


def stage(layout, adapter, now=MARKET_NOW):
    logs: list[str] = []
    ok = run_market_stage(layout, now, logs.append, adapters={"yahoo_value": adapter})
    return ok, logs, read_json(layout.market_path), read_json(layout.market_run_path)


def by_id(doc):
    return {a["id"]: a for a in doc["assets"]}


def test_the_stage_fetches_the_five_new_assets_into_a_cache_of_its_own_and_puts_them_in_the_file(tmp_path):
    layout = market_project(tmp_path)
    adapter = Scripted(frames_for())
    ok, _, doc, record = stage(layout, adapter)
    assert ok and sorted(s for s, _, _ in adapter.calls) == sorted([*SYMBOLS.values(), *STOCK_SYMBOLS])
    assets = by_id(doc)
    for asset_id in NEW_IDS:
        assert asset_id in assets and assets[asset_id]["dates"] and assets[asset_id]["levels"]
        data_path, _ = raw_paths(layout.root / "data" / "market_raw", "yahoo", SYMBOLS[asset_id])
        assert data_path.is_file()
    assert not (layout.root / "data" / "raw").exists()  # the backtest cache is not the stage's to write
    assert {k: v for k, v in record["fetch"].items() if k in NEW_IDS} == {asset_id: "ok" for asset_id in NEW_IDS}  # the 금리 자산 are test_market_rates
    # The five that need no fetch are not fetched, and without a backtest cache their rows say so (no 값 is invented).
    assert assets["SP500"]["check"]["state"] == "needsReview" and assets["SP500"]["dates"] == []


def test_each_new_asset_keeps_its_own_dates_and_bitcoin_keeps_the_weekend(tmp_path):
    layout = market_project(tmp_path)
    _, _, doc, _ = stage(layout, Scripted(frames_for()))
    assets = by_id(doc)
    assert assets["KOSPI"]["dates"][-1] == "2026-11-05" and assets["KOSPI"]["currency"] == "KRW"
    assert "2026-10-31" not in assets["KOSPI"]["dates"]  # a Saturday: no close for an exchange-traded asset
    assert {"2026-10-31", "2026-11-01"} <= set(assets["BTC"]["dates"])  # weekend closes stay
    assert assets["BTC"]["annualizationDays"] == 365 and assets["KOSPI"]["annualizationDays"] == 252
    assert assets["BTC"]["source"] == {"id": "yahoo:BTC-USD", "label": "Yahoo Finance BTC-USD"}


def test_a_blocked_source_marks_only_that_row_as_needing_review(tmp_path):
    layout = market_project(tmp_path)
    adapter = Scripted(frames_for())
    adapter.blocked.add("SI=F")
    ok, logs, doc, record = stage(layout, adapter)
    assets = by_id(doc)
    assert ok  # the stage still ran: a source that is blocked is one row's problem
    assert assets["SILVER"]["check"]["state"] == "needsReview" and assets["SILVER"]["dates"] == [] and assets["SILVER"]["levels"] == []
    assert any("원천 파일이 없음" in r for r in assets["SILVER"]["check"]["reasons"])
    assert [a for a in NEW_IDS if assets[a]["check"]["state"] == "ok"] == ["KOSPI", "KOSDAQ", "BTC", "DXY"]
    assert "block" in record["fetch"]["SILVER"] and record["fetch"]["BTC"] == "ok"
    assert any("SILVER" in line and "block" in line for line in logs)


def test_a_blocked_source_marks_the_row_at_once_even_when_the_old_numbers_are_still_fresh(tmp_path):
    layout = market_project(tmp_path)
    stage(layout, Scripted(frames_for()))
    blocked = Scripted(frames_for())
    blocked.blocked.add("^KS11")
    _, _, doc, _ = stage(layout, blocked, now=MARKET_NOW + dt.timedelta(days=1))  # Saturday: the numbers are 1 trading day old
    kospi = by_id(doc)["KOSPI"]
    assert kospi["levels"] and kospi["check"]["state"] == "needsReview"
    [reason] = kospi["check"]["reasons"]  # only the refusal: nothing else is wrong with the numbers
    assert "원천에서 받지 못함" in reason
    assert by_id(doc)["KOSDAQ"]["check"]["state"] == "ok"


def test_a_blocked_source_keeps_the_previous_cache_and_freshness_then_says_how_old_it_is(tmp_path):
    layout = market_project(tmp_path)
    stage(layout, Scripted(frames_for()))
    blocked = Scripted(frames_for())
    blocked.blocked.add("^KS11")
    later = dt.datetime(2026, 11, 17, 22, tzinfo=dt.timezone.utc)  # Tuesday: 8 weekdays after the cached last close (the Korean indices allow 7)
    _, _, doc, record = stage(layout, blocked, now=later)
    kospi = by_id(doc)["KOSPI"]
    assert kospi["dates"][-1] == "2026-11-05" and kospi["check"]["state"] == "needsReview"  # the old numbers stay, flagged
    assert any("거래일 지남" in r for r in kospi["check"]["reasons"])
    assert any("원천에서 받지 못함" in r and "block" in r for r in kospi["check"]["reasons"]) and kospi["check"]["ran"][0] == "fetch"
    assert "block" in record["fetch"]["KOSPI"]


def test_a_reply_whose_history_starts_later_than_the_cache_does_not_replace_it(tmp_path):
    layout = market_project(tmp_path)
    stage(layout, Scripted(frames_for()))
    cut = frames_for()
    cut["^KS11"] = cut["^KS11"].iloc[5:].reset_index(drop=True)  # Yahoo answered with only the latest part
    _, _, doc, record = stage(layout, Scripted(cut))
    kospi = by_id(doc)["KOSPI"]
    assert kospi["dates"][0] == "2026-10-26" and kospi["check"]["state"] == "needsReview"
    assert "짧아짐" in record["fetch"]["KOSPI"] and record["fetch"]["KOSDAQ"] == "ok"


def test_the_korean_indices_tolerate_a_holiday_week(tmp_path):
    by = {a["id"]: a for a in shipped()["assets"]}
    assert by["KOSPI"]["staleAfterTradingDays"] == 7 and by["KOSDAQ"]["staleAfterTradingDays"] == 7


def test_a_source_that_answers_with_something_unusable_is_one_rows_problem(tmp_path):
    layout = market_project(tmp_path)

    class Garbled(Scripted):
        def fetch(self, spec, start, end):
            if spec["symbol"] == "BTC-USD":
                raise KeyError("result")  # not a SourceError: an adapter bug or a reply of a shape nobody expected
            return super().fetch(spec, start, end)

    ok, _, doc, record = stage(layout, Garbled(frames_for()))
    assert ok and by_id(doc)["BTC"]["check"]["state"] == "needsReview" and by_id(doc)["DXY"]["check"]["state"] == "ok"
    assert "KeyError" in record["fetch"]["BTC"]


def test_a_bar_that_is_still_forming_is_never_stored(tmp_path):
    layout = market_project(tmp_path)
    every_day = frames_for()
    # Friday 2026-11-06 22:00 UTC: the NYSE session of the 6th is over, bitcoin's UTC day of the 6th is not.
    adapter = Scripted(every_day)
    _, _, doc, _ = stage(layout, adapter)
    calls = {symbol: end for symbol, _, end in adapter.calls}
    assert calls["^KS11"] == "2026-11-06" and calls["^KQ11"] == "2026-11-06"  # nyse: the last complete session
    assert calls["SI=F"] == "2026-11-05" and calls["DX-Y.NYB"] == "2026-11-05"  # futures: 17:00 ET has not come (22:00 UTC is 17:00 EST, the hour's margin keeps it out)
    assert calls["BTC-USD"] == "2026-11-05"  # utcDay: the day before today
    assert by_id(doc)["BTC"]["dates"][-1] == "2026-11-05"


def test_the_futures_cutoff_takes_the_day_once_17_00_et_has_passed(tmp_path):
    layout = market_project(tmp_path)
    adapter = Scripted(frames_for())
    stage(layout, adapter, now=dt.datetime(2026, 11, 6, 23, 30, tzinfo=dt.timezone.utc))  # 18:30 EST
    assert {symbol: end for symbol, _, end in adapter.calls}["SI=F"] == "2026-11-06"


def test_the_nyse_cutoff_waits_for_the_close_and_skips_the_weekend(tmp_path):
    layout = market_project(tmp_path)
    adapter = Scripted(frames_for())
    stage(layout, adapter, now=dt.datetime(2026, 11, 7, 12, tzinfo=dt.timezone.utc))  # Saturday noon
    calls = {symbol: end for symbol, _, end in adapter.calls}
    assert calls["^KS11"] == "2026-11-06" and calls["^KQ11"] == "2026-11-06"


def test_the_fetch_starts_at_the_configured_start_date(tmp_path):
    layout = market_project(tmp_path)
    adapter = Scripted(frames_for())
    stage(layout, adapter)
    assert {start for _, start, _ in adapter.calls} == {"2000-01-01"}
    config = json.loads(layout.market_config_path.read_text(encoding="utf-8"))
    config["fetchStart"] = "2010-06-01"
    layout.market_config_path.write_text(json.dumps(config), encoding="utf-8")
    adapter = Scripted(frames_for())
    stage(layout, adapter)
    assert {start for _, start, _ in adapter.calls} == {"2010-06-01"}


def test_an_adapter_the_config_names_but_the_run_does_not_have_is_that_rows_problem(tmp_path):
    layout = market_project(tmp_path)
    logs: list[str] = []
    ok = run_market_stage(layout, MARKET_NOW, logs.append, adapters={})
    doc = read_json(layout.market_path)
    assert ok and all(by_id(doc)[a]["check"]["state"] == "needsReview" for a in NEW_IDS)
    assert "yahoo_value" in read_json(layout.market_run_path)["fetch"]["KOSPI"]


def test_a_fetch_with_a_different_source_id_than_the_config_writes_nothing(tmp_path):
    layout = market_project(tmp_path)

    class Wrong(Scripted):
        source_id = "other"

    _, _, doc, record = stage(layout, Wrong(frames_for()))
    assert by_id(doc)["KOSPI"]["dates"] == [] and "source_id" in record["fetch"]["KOSPI"]
    assert not (layout.root / "data" / "market_raw").exists()


# --- market checks on the new assets ----------------------------------------------------------------------------------------

def test_a_jump_over_an_assets_limit_is_flagged_on_that_row_and_the_numbers_stay(tmp_path):
    layout = market_project(tmp_path)
    frames = frames_for()
    frames["DX-Y.NYB"] = pd.DataFrame({"date": ["2026-11-03", "2026-11-04", "2026-11-05"], "value": [100.0, 100.5, 108.0]})  # +7.5% over DXY's limit
    frames["BTC-USD"] = pd.DataFrame({"date": ["2026-11-03", "2026-11-04", "2026-11-05"], "value": [67000.0, 49000.0, 50000.0]})  # -26.9%: a bitcoin day, inside its limit
    _, _, doc, _ = stage(layout, Scripted(frames))
    assets = by_id(doc)
    assert assets["DXY"]["check"]["state"] == "needsReview" and assets["DXY"]["levels"][-1] == 108.0
    assert any("하루 변동" in r and "2026-11-05" in r for r in assets["DXY"]["check"]["reasons"])
    assert assets["BTC"]["check"]["state"] == "ok"


def test_a_zero_print_in_a_response_never_reaches_the_cache(monkeypatch):
    bars = [(utc("2026-11-02", 13), 33.4), (utc("2026-11-03", 13), 0.0), (utc("2026-11-04", 13), 33.9)]
    monkeypatch.setattr(yahoo_module, "http_get", lambda url, **_k: chart_body("SI=F", "America/New_York", bars))
    result = default_adapters()["yahoo_value"].fetch({"symbol": "SI=F"}, "2026-10-01", "2026-11-06")
    assert list(result.df["date"]) == ["2026-11-02", "2026-11-04"]  # the adapter drops a bad price print, as for every Yahoo value series


# --- the backtest stage is not touched ---------------------------------------------------------------------------------------

LATER = NOW + dt.timedelta(days=1)  # 2021-02-02, after the close


def update(layout, market=None):
    return run_update("incremental", root=layout.root, adapters=fake_adapters(market or FakeMarket(last_bar="2021-02-02")), now=LATER, log=lambda *_: None)


def backtest_outputs(layout):
    """Everything the backtest stage owns that does not carry a wall-clock time."""
    out = {str(p.relative_to(layout.root)): b for p, b in ((pathlib.Path(k), v) for k, v in hash_tree(layout.normalized_dir, layout.raw_dir).items())}
    for name in ("dataset.json", "manifest.json"):
        out[name] = (layout.public_data_dir / name).read_bytes()
    return out


def test_a_full_update_fetches_the_new_assets_into_the_stage_cache_and_the_file(built):
    doc = read_json(built.market_path)
    assets = by_id(doc)
    assert [a["id"] for a in doc["assets"] if a["kind"] == "price"] == ["SP500", "NDX", "KOSPI", "KOSDAQ", "GOLD", "SILVER", "BTC", "USDKRW", "DXY", "SCHD", *STOCK_IDS]
    for asset_id in NEW_IDS:
        assert assets[asset_id]["dates"] and assets[asset_id]["check"]["state"] == "ok", assets[asset_id]["check"]
        assert raw_paths(built.root / "data" / "market_raw", "yahoo", SYMBOLS[asset_id])[0].is_file()
    assert {"2014-09-20", "2014-09-21"} <= set(assets["BTC"]["dates"])  # a Saturday and a Sunday
    assert assets["BTC"]["annualizationDays"] == 365
    assert {k: v for k, v in read_json(built.market_run_path)["fetch"].items() if k in NEW_IDS} == {asset_id: "ok" for asset_id in NEW_IDS}


def test_a_later_update_does_not_sweep_the_stage_cache_away(project):
    cache = project.root / "data" / "market_raw"
    before = {k: v for k, v in hash_tree(cache).items() if k.endswith(".parquet")}
    assert len(before) == 17  # five Yahoo series, the eight stocks and the four FRED yields
    assert update(project) == 0
    after = hash_tree(cache)
    assert set(before) <= set(after)  # promotion replaces data/raw and data/normalized wholesale, not this folder
    assert not (project.root / "data" / "raw" / "yahoo" / "KS11.parquet").exists()  # and the new symbols never enter the backtest cache


def test_the_new_assets_never_reach_the_backtest_dataset_manifest_or_registry(built):
    texts = [(p).read_text(encoding="utf-8") for p in (built.registry_path, built.public_data_dir / "manifest.json", built.public_data_dir / "dataset.json")]
    for symbol in SYMBOLS.values():
        assert all(symbol not in text for text in texts)
    manifest = read_json(built.public_data_dir / "manifest.json")
    for asset_id in NEW_IDS:
        assert asset_id not in manifest["assets"]


def test_blocking_every_new_source_leaves_the_backtest_result_byte_identical(project, tmp_path):
    reference = Layout(tmp_path / "reference")
    shutil.copytree(project.root, reference.root)
    assert update(reference) == 0
    market = FakeMarket(last_bar="2021-02-02")
    market.broken |= set(SYMBOLS.values())  # FakeValues refuses these, like a source that blocks us
    assert update(project, market) == 0  # the exit code is the backtest stage's
    assert backtest_outputs(project) == {k: v for k, v in backtest_outputs(reference).items()}
    doc = read_json(project.market_path)
    # The first run's cache is kept, so the rows show their old numbers, still inside the freshness limit here.
    assert all(by_id(doc)[a]["dates"] and by_id(doc)[a]["check"]["state"] == "needsReview" for a in NEW_IDS)
    assert all("simulated outage" in read_json(project.market_run_path)["fetch"][a] for a in NEW_IDS)
