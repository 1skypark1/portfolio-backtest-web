"""The 금리 자산 of the market series (issue #9): FRED DGS2/5/10/30 and the 10y − 2y spread, fetched by the market stage.

FRED's reply is a fixture in fredgraph.csv's shape, fed through the real adapter's parser, so a missing day (".") is read
the way the real file would be. Nothing here needs real data or the network.
"""
import datetime as dt
import json

import pandas as pd
import pytest

import pipeline.sources.fred as fred_module
from pipeline.config import PROJECT_ROOT, Layout
from pipeline.market import MarketConfigError, check_market_config, load_market_config, run_market_stage
from pipeline.sources import default_adapters
from pipeline.sources.base import SourceError
from tests.conftest import STOCK_IDS, read_json

NOW_RATES = dt.datetime(2026, 11, 6, 22, 0, tzinfo=dt.timezone.utc)  # Friday
RATE_IDS = ["UST2Y", "UST5Y", "UST10Y", "UST30Y"]
SYMBOL = {"UST2Y": "DGS2", "UST5Y": "DGS5", "UST10Y": "DGS10", "UST30Y": "DGS30"}

# Percent levels in fredgraph.csv's shape. 2026-11-04 is a day FRED has no value for ("."): DGS10 misses 11-03 as well, DGS2 does not.
CSV = {
    "DGS2": [("2026-10-30", "3.60"), ("2026-11-02", "3.62"), ("2026-11-03", "3.64"), ("2026-11-04", "."), ("2026-11-05", "3.58")],
    "DGS5": [("2026-10-30", "3.75"), ("2026-11-02", "3.77"), ("2026-11-03", "3.80"), ("2026-11-04", "."), ("2026-11-05", "3.74")],
    "DGS10": [("2026-10-30", "4.10"), ("2026-11-02", "4.12"), ("2026-11-03", "."), ("2026-11-04", "."), ("2026-11-05", "4.05")],
    "DGS30": [("2026-10-30", "4.60"), ("2026-11-02", "4.62"), ("2026-11-03", "4.66"), ("2026-11-04", "."), ("2026-11-05", "4.58")],
}


def csv_body(symbol: str, rows: list[tuple[str, str]]) -> bytes:
    return ("observation_date," + symbol + "\n" + "\n".join(f"{d},{v}" for d, v in rows) + "\n").encode()


@pytest.fixture
def fred(monkeypatch):
    """The real FredAdapter with its HTTP call replaced; `served` can be edited per test and `blocked` makes a symbol refuse."""
    served = {symbol: list(rows) for symbol, rows in CSV.items()}
    blocked: set[str] = set()

    def http_get(url, **_kwargs):
        symbol = url.rsplit("id=", 1)[1]
        if symbol in blocked:
            raise SourceError(f"{symbol}: simulated block")
        return csv_body(symbol, served[symbol])

    monkeypatch.setattr(fred_module, "http_get", http_get)
    monkeypatch.setattr(fred_module.time, "sleep", lambda _s: None)
    return type("Fred", (), {"served": served, "blocked": blocked})


def shipped():
    return load_market_config(PROJECT_ROOT / "data" / "registry" / "market.json")


def by_id(doc):
    return {a["id"]: a for a in doc["assets"]}


def stage(tmp_path, config=None, now=NOW_RATES):
    layout = Layout(tmp_path / "proj")
    layout.market_config_path.parent.mkdir(parents=True, exist_ok=True)
    layout.market_config_path.write_text(json.dumps(config or shipped()), encoding="utf-8")
    logs: list[str] = []
    adapters = default_adapters()
    adapters["yahoo_value"] = _Silent()
    ok = run_market_stage(layout, now, logs.append, adapters=adapters)
    return layout, ok, logs, read_json(layout.market_path), read_json(layout.market_run_path)


class _Silent:
    """Stands in for the Yahoo assets, which this file does not look at: every symbol is refused."""

    source_id = "yahoo"
    label = "Yahoo Finance"
    license = "test"

    def fetch(self, spec, start, end):
        raise SourceError(f"{spec['symbol']}: not under test")


# --- FRED's reply ---------------------------------------------------------------------------------------------------------------

def test_a_missing_observation_is_left_out_and_never_read_as_a_zero():
    frame, missing = fred_module.parse_fred_csv(csv_body("DGS10", CSV["DGS10"]), "DGS10")
    assert list(frame["date"]) == ["2026-10-30", "2026-11-02", "2026-11-05"]
    assert list(frame["value"]) == [4.10, 4.12, 4.05]
    assert missing == 2


# --- the shipped config ---------------------------------------------------------------------------------------------------------

def test_the_shipped_config_has_four_fred_yields_and_a_spread_between_the_indices_and_gold():
    config = shipped()
    ids = [a["id"] for a in config["assets"]]
    assert ids == ["SP500", "NDX", "KOSPI", "KOSDAQ", *RATE_IDS, "UST_SPREAD", "GOLD", "SILVER", "BTC", "USDKRW", "DXY", "SCHD", *STOCK_IDS]
    assets = by_id(config)
    for asset_id in RATE_IDS:
        asset = assets[asset_id]
        assert asset["kind"] == "rate" and asset["currency"] == "USD" and asset["group"] == "금리"
        assert asset["source"] == {**asset["source"], "raw": "fred", "symbol": SYMBOL[asset_id], "column": "value", "fetch": {"adapter": "fred"}}
        assert 0 < asset["maxDailyChangeBp"] and "maxDailyMove" not in asset
    spread = assets["UST_SPREAD"]
    assert spread["kind"] == "rate" and "fetch" not in spread["source"]
    assert spread["source"]["spread"] == {"minuend": "DGS10", "subtrahend": "DGS2"}


def test_every_rate_asset_has_a_bp_limit_of_its_own_that_is_loose_enough_to_mean_something():
    # The limit is a number of bp, not a ratio of the level. Whether it clears each series' real worst day is looked at on the
    # real file after an update in the original checkout (data/reports/market_run.json `assets`), because no real history is available to a test here.
    for asset in shipped()["assets"]:
        if asset["kind"] == "rate":
            assert 0 < asset["maxDailyChangeBp"] <= 150, asset["id"]


def test_a_rate_asset_needs_its_own_bp_limit_and_a_spread_needs_two_fetched_legs():
    base = json.loads(json.dumps(shipped()))

    def broken(mutate):
        config = json.loads(json.dumps(base))
        mutate(by_id(config))
        with pytest.raises(MarketConfigError):
            check_market_config(config)

    broken(lambda a: a["UST2Y"].pop("maxDailyChangeBp"))
    broken(lambda a: a["UST2Y"].update(maxDailyChangeBp=0))
    broken(lambda a: a["UST2Y"].update(maxDailyChangeBp=True))
    broken(lambda a: a["UST_SPREAD"]["source"].update(spread={"minuend": "DGS10"}))
    broken(lambda a: a["UST_SPREAD"]["source"].update(spread={"minuend": "DGS10", "subtrahend": "DGS7"}))  # nobody fetches DGS7
    broken(lambda a: a["SP500"].update(maxDailyChangeBp=100))  # a price asset keeps its ratio limit alone
    broken(lambda a: a["UST2Y"].update(maxDailyMove=0.1))  # and a rate asset its bp limit alone


# --- the stage ------------------------------------------------------------------------------------------------------------------

def test_the_stage_puts_the_four_yields_in_the_file_as_rate_rows_with_the_days_fred_has(tmp_path, fred):
    _, ok, _, doc, record = stage(tmp_path)
    assert ok
    assets = by_id(doc)
    for asset_id in RATE_IDS:
        row = assets[asset_id]
        assert row["kind"] == "rate" and row["check"]["state"] == "ok" and record["fetch"][asset_id] == "ok"
    assert assets["UST2Y"]["levels"] == [3.60, 3.62, 3.64, 3.58]
    # The missing day is absent: no 0.0 and no carried-forward 3.64 on 2026-11-04.
    assert "2026-11-04" not in assets["UST2Y"]["dates"] and 0.0 not in assets["UST2Y"]["levels"]
    assert assets["UST10Y"]["dates"] == ["2026-10-30", "2026-11-02", "2026-11-05"]
    assert assets["UST10Y"]["source"] == {"id": "fred:DGS10", "label": "FRED DGS10"}


def test_the_spread_is_dgs10_minus_dgs2_on_the_days_both_have_a_value(tmp_path, fred):
    _, _, _, doc, record = stage(tmp_path)
    spread = by_id(doc)["UST_SPREAD"]
    # 11-03: DGS10 has no value, so there is no spread that day (it is not 0 and not the day before). 11-04: neither has one.
    assert spread["dates"] == ["2026-10-30", "2026-11-02", "2026-11-05"]
    assert spread["levels"] == [0.50, 0.50, 0.47]  # 4.10 − 3.60, 4.12 − 3.62, 4.05 − 3.58, rounded to 6 digits
    assert spread["kind"] == "rate" and spread["source"]["label"] == "FRED DGS10-DGS2"
    assert spread["check"]["state"] == "ok" and "UST_SPREAD" not in record["fetch"]


def test_an_inverted_curve_is_a_normal_spread_not_a_failed_check(tmp_path, fred):
    fred.served["DGS2"] = [(d, "4.50") for d, _ in CSV["DGS2"]]
    _, _, _, doc, _ = stage(tmp_path)
    spread = by_id(doc)["UST_SPREAD"]
    assert min(spread["levels"]) < 0
    assert spread["check"]["state"] == "ok" and "positive" not in spread["check"]["ran"]


def test_a_rate_row_runs_the_checks_that_mean_something_for_a_yield(tmp_path, fred):
    _, _, _, doc, _ = stage(tmp_path)
    assert by_id(doc)["UST2Y"]["check"]["ran"] == ["fetch", "source", "empty", "dailyMove", "freshness"]
    assert by_id(doc)["UST_SPREAD"]["check"]["ran"] == ["source", "empty", "dailyMove", "freshness"]


def test_a_jump_beyond_the_bp_limit_marks_the_row_and_keeps_the_values(tmp_path, fred):
    fred.served["DGS5"][-1] = ("2026-11-05", "5.40")  # +160 bp: 11-04 has no value, so the neighbour of 11-05 is 3.80 (11-03)
    _, _, _, doc, _ = stage(tmp_path)
    row = by_id(doc)["UST5Y"]
    assert row["check"]["state"] == "needsReview" and row["levels"][-1] == 5.40
    assert "bp" in row["check"]["reasons"][0] and "2026-11-05" in row["check"]["reasons"][0]
    assert by_id(doc)["UST2Y"]["check"]["state"] == "ok"


def test_a_blocked_fred_series_marks_its_row_and_the_spread_built_on_it_and_nothing_else(tmp_path, fred):
    fred.blocked.add("DGS2")
    _, ok, logs, doc, record = stage(tmp_path)
    assets = by_id(doc)
    assert ok  # a source that is blocked is a row's problem, not the stage's
    assert assets["UST2Y"]["check"]["state"] == "needsReview" and assets["UST2Y"]["dates"] == []
    assert assets["UST_SPREAD"]["check"]["state"] == "needsReview" and assets["UST_SPREAD"]["dates"] == []
    assert any("원천 파일이 없음" in r for r in assets["UST_SPREAD"]["check"]["reasons"])
    assert [i for i in ("UST5Y", "UST10Y", "UST30Y") if assets[i]["check"]["state"] == "ok"] == ["UST5Y", "UST10Y", "UST30Y"]
    assert "block" in record["fetch"]["UST2Y"] and any("UST2Y" in line for line in logs)


def test_a_spread_with_no_day_in_common_is_withheld_not_zero_filled(tmp_path, fred):
    fred.served["DGS10"] = [("2026-11-02", "4.12")]
    fred.served["DGS2"] = [("2026-11-05", "3.58")]
    _, _, _, doc, _ = stage(tmp_path)
    spread = by_id(doc)["UST_SPREAD"]
    assert spread["dates"] == [] and spread["levels"] == [] and spread["check"]["state"] == "needsReview"


def test_a_leg_that_one_fetch_replaced_with_a_shorter_history_does_not_corrupt_the_spread(tmp_path, fred):
    layout, _, _, doc, _ = stage(tmp_path)
    fred.served["DGS2"] = fred.served["DGS2"][2:]  # the reply starts later than the cache: the cache is kept
    layout2 = Layout(tmp_path / "proj")
    assert run_market_stage(layout2, NOW_RATES, lambda *_: None, adapters={**default_adapters(), "yahoo_value": _Silent()})
    after = by_id(read_json(layout2.market_path))
    assert after["UST2Y"]["dates"][0] == "2026-10-30" and after["UST_SPREAD"]["levels"] == by_id(doc)["UST_SPREAD"]["levels"]
    assert "짧아짐" in read_json(layout2.market_run_path)["fetch"]["UST2Y"]


def test_a_fred_reply_of_the_wrong_shape_is_one_rows_problem(tmp_path, fred, monkeypatch):
    monkeypatch.setattr(fred_module, "http_get", lambda url, **_k: b"<html>blocked</html>")
    _, ok, _, doc, _ = stage(tmp_path)
    assert ok and all(by_id(doc)[i]["check"]["state"] == "needsReview" for i in RATE_IDS)


def test_a_leg_that_could_not_be_fetched_marks_the_spread_too_while_the_old_numbers_stay(tmp_path, fred):
    layout, _, _, first, _ = stage(tmp_path)
    fred.blocked.add("DGS2")
    layout2 = Layout(tmp_path / "proj")
    assert run_market_stage(layout2, NOW_RATES, lambda *_: None, adapters={**default_adapters(), "yahoo_value": _Silent()})
    spread = by_id(read_json(layout2.market_path))["UST_SPREAD"]
    assert spread["levels"] == by_id(first)["UST_SPREAD"]["levels"] and spread["check"]["state"] == "needsReview"
    assert any("원천에서 받지 못함" in r and "DGS2" in r for r in spread["check"]["reasons"])
    assert "fetch" not in spread["check"]["ran"]


def test_fred_requests_name_the_project_and_other_sources_keep_their_user_agent(monkeypatch):
    """F28: FRED times out on the generic browser string, so only its requests carry the honest name."""
    import urllib.request

    import pipeline.sources.base as base
    from pipeline.sources.fred import FredAdapter

    seen = {}

    class Reply:
        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            return False

        def read(self):
            return csv_body("DGS2", [("2026-11-05", "3.58")])

    def fake_urlopen(request, timeout=None):
        seen["fred"] = request.get_header("User-agent")
        return Reply()

    class Response:
        content = b"{}"

        def raise_for_status(self):
            pass

    def fake_get(url, headers=None, timeout=None):
        seen["other"] = headers["User-Agent"]
        return Response()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(base.requests, "get", fake_get)
    FredAdapter(pause_s=0).fetch({"symbol": "DGS2"}, "2026-11-01", "2026-11-06")
    base.http_get("https://example.invalid/x")
    assert seen["fred"] == "portfolio-backtest-lab/1.0"
    assert seen["other"] == "Mozilla/5.0"


# --- FRED API path (owner's key): JSON fixture, and the key never leaves the adapter -------------------------------------

# Low-entropy on purpose so the secret scan does not take it for a real key (friction log F30).
SECRET = "FAKE" * 8


def json_body(rows: list[tuple[str, str]]) -> bytes:
    return json.dumps({"observations": [{"realtime_start": "2026-11-07", "date": d, "value": v} for d, v in rows]}).encode()


@pytest.fixture
def with_key(monkeypatch):
    monkeypatch.setattr(fred_module, "read_api_key", lambda: SECRET)


def test_json_path_parses_observations_and_drops_missing_days(with_key, monkeypatch):
    asked = []
    monkeypatch.setattr(fred_module, "http_get", lambda url, **_k: asked.append(url) or json_body(CSV["DGS10"]))
    result = fred_module.FredAdapter(pause_s=0).fetch({"symbol": "DGS10"}, "2026-10-01", "2026-11-06")
    assert "api.stlouisfed.org/fred/series/observations" in asked[0] and "file_type=json" in asked[0] and f"api_key={SECRET}" in asked[0]
    assert list(result.df["date"]) == ["2026-10-30", "2026-11-02", "2026-11-05"]
    assert list(result.df["value"]) == [4.10, 4.12, 4.05]
    assert "빈 관측치 2건" in result.note


def test_recorded_url_and_note_never_hold_the_key(with_key, monkeypatch):
    monkeypatch.setattr(fred_module, "http_get", lambda url, **_k: json_body(CSV["DGS2"]))
    adapter = fred_module.FredAdapter(pause_s=0)
    result = adapter.fetch({"symbol": "DGS2"}, "2026-10-01", "2026-11-06")
    assert SECRET not in result.url and "api_key" not in result.url and SECRET not in result.note
    assert SECRET not in adapter.url_for({"symbol": "DGS2"})


def test_error_texts_never_hold_the_key(with_key, monkeypatch):
    def refuse(url, **_k):
        raise SourceError(f"{url}: TimeoutError('The read operation timed out')")

    monkeypatch.setattr(fred_module, "http_get", refuse)
    with pytest.raises(SourceError) as caught:
        fred_module.FredAdapter(pause_s=0).fetch({"symbol": "DGS2"}, "2026-10-01", "2026-11-06")
    assert SECRET not in str(caught.value) and "REDACTED" in str(caught.value)
    assert caught.value.__cause__ is None


def test_a_malformed_key_is_not_quoted_by_a_client_error(monkeypatch):
    """A key with a space makes http.client raise InvalidURL, whose text holds the URL: the key must still not escape."""
    bad = "abc def-secret-12345"
    monkeypatch.setattr(fred_module, "read_api_key", lambda: bad)

    def refuse(url, **_k):
        raise ValueError(f"URL can't contain control characters. {url!r}")

    monkeypatch.setattr(fred_module, "http_get", refuse)
    with pytest.raises(SourceError) as caught:
        fred_module.FredAdapter(pause_s=0).fetch({"symbol": "DGS2"}, "2026-10-01", "2026-11-06")
    assert "def-secret" not in str(caught.value) and "abc%20def" not in str(caught.value)


def test_the_source_link_stays_the_public_fredgraph_page_with_a_key(with_key):
    assert fred_module.FredAdapter().url_for({"symbol": "DGS2"}) == "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS2"


def test_wrong_json_shape_is_refused_without_the_key(with_key, monkeypatch):
    monkeypatch.setattr(fred_module, "http_get", lambda url, **_k: b'{"error_code": 400, "error_message": "Bad Request. api_key"}')
    with pytest.raises(SourceError) as caught:
        fred_module.FredAdapter(pause_s=0).fetch({"symbol": "DGS2"}, "2026-10-01", "2026-11-06")
    assert SECRET not in str(caught.value)


def test_market_stage_log_and_report_never_hold_the_key(with_key, monkeypatch, tmp_path):
    """The whole market stage with a key: the stored source record and run report carry no key."""
    served = {s: json_body(rows) for s, rows in CSV.items()}
    monkeypatch.setattr(fred_module, "http_get", lambda url, **_k: served[url.split("series_id=")[1].split("&")[0]])
    layout, ok, logs, _doc, _run = stage(tmp_path)
    assert ok
    assert SECRET not in "\n".join(logs)
    for path in tmp_path.rglob("*"):
        if path.is_file() and path.suffix in {".json", ".log", ".txt", ".csv"}:
            assert SECRET not in path.read_text(encoding="utf-8", errors="ignore"), path


def test_without_a_key_the_csv_path_is_used(monkeypatch):
    asked = []
    monkeypatch.setattr(fred_module, "http_get", lambda url, **_k: asked.append(url) or csv_body("DGS2", CSV["DGS2"]))
    fred_module.FredAdapter(pause_s=0).fetch({"symbol": "DGS2"}, "2026-10-01", "2026-11-06")
    assert "fredgraph.csv?id=DGS2" in asked[0] and "api_key" not in asked[0]


def test_key_lookup_prefers_the_environment_and_never_prints_it(monkeypatch, capsys):
    monkeypatch.undo()  # the autouse stub replaces read_api_key; test the real one
    monkeypatch.setenv("FRED_API_KEY", SECRET)
    assert fred_module.read_api_key() == SECRET
    assert SECRET not in capsys.readouterr().out
