"""Segments cover the calendar without gaps or overlaps, and the splice uses returns, not levels."""
import pytest

from pipeline.validation import check_segments_cover
from tests.conftest import FakeMarket, START_PRICE

CHAINED = {
    "VOO": ("SPY", "2010-09-09"), "QQQM": ("QQQ", "2020-10-13"), "SCHD": ("VDIGX", "2011-10-20"),
}


def own_return(symbol, date):
    frame = FakeMarket().bars(symbol, "1999-01-01", "2021-02-01").set_index("date")
    i = frame.index.get_loc(date)
    return float((frame["close"].iloc[i] + frame["dividend"].iloc[i]) / frame["close"].iloc[i - 1] - 1)


def test_every_asset_covers_every_date_exactly(dataset):
    dates = dataset["dates"]
    assert dates[0] == "2000-01-03"
    for asset_id, series in dataset["assets"].items():
        ok, detail = check_segments_cover(series["segments"], dates)
        assert ok, f"{asset_id}: {detail}"
        assert len(series["returns"]) == len(dates)
        assert series["returns"][0] is None


@pytest.mark.parametrize(
    "segments",
    [
        pytest.param([{"start": "2020-01-02", "end": "2020-01-03", "level": "x"}, {"start": "2020-01-07", "end": "2020-01-08", "level": "x"}], id="gap"),
        pytest.param([{"start": "2020-01-02", "end": "2020-01-06", "level": "x"}, {"start": "2020-01-06", "end": "2020-01-08", "level": "x"}], id="overlap"),
        pytest.param([{"start": "2020-01-02", "end": "2020-01-07", "level": "x"}], id="short"),
        pytest.param([{"start": "2020-01-03", "end": "2020-01-08", "level": "x"}], id="late-start"),
        pytest.param([], id="empty"),
    ],
)
def test_bad_segments_are_rejected(segments):
    dates = ["2020-01-02", "2020-01-03", "2020-01-06", "2020-01-07", "2020-01-08"]
    assert not check_segments_cover(segments, dates)[0]


def test_proxy_segment_ends_on_actual_from_and_actual_starts_next_session(dataset):
    dates = dataset["dates"]
    for asset_id, (_, actual_from) in CHAINED.items():
        segments = dataset["assets"][asset_id]["segments"]
        assert dataset["assets"][asset_id]["actualFrom"] == actual_from
        assert segments[-2]["end"] == actual_from
        assert segments[-2]["level"] == "PROXY_ASSET"
        assert segments[-1]["start"] == dates[dates.index(actual_from) + 1]
        assert segments[-1]["level"] == "ACTUAL_ETF"


def test_actual_from_day_uses_proxy_return_and_next_day_uses_actual_return(dataset):
    dates = dataset["dates"]
    for asset_id, (proxy, actual_from) in CHAINED.items():
        returns = dataset["assets"][asset_id]["returns"]
        i = dates.index(actual_from)
        assert returns[i] == pytest.approx(dataset["assets"][proxy]["returns"][i], abs=1e-12)
        assert returns[i + 1] == pytest.approx(own_return(asset_id, dates[i + 1]), abs=1e-7)


def test_splice_uses_returns_not_levels(dataset):
    # VOO trades 64 times the level of SPY in the fake market, and SPY has drifted far from it by 2010.
    # A level splice would give a return of thousands of percent on the boundary.
    assert START_PRICE["VOO"] / START_PRICE["SPY"] > 50
    dates = dataset["dates"]
    returns = dataset["assets"]["VOO"]["returns"]
    i = dates.index("2010-09-09")
    assert max(abs(r) for r in returns[i - 2: i + 3]) < 0.1


def test_three_segment_chains(dataset):
    dvy = dataset["assets"]["SCHD_ALT_DVY"]["segments"]
    assert [s["sourceId"] for s in dvy] == ["yahoo:VDIGX", "yahoo:VDIGX", "yahoo:DVY", "yahoo:SCHD"]
    assert dvy[1]["end"] == "2003-11-07" and dvy[2]["start"] == "2003-11-10" and dvy[2]["end"] == "2011-10-20"
    gldm = dataset["assets"]["GLDM"]["segments"]
    assert [s["level"] for s in gldm] == ["OFFICIAL_INDEX", "PROXY_ASSET", "ACTUAL_ETF"]
    gld = dataset["assets"]["GLD"]
    # GLDM shares GLD's spot segment and its returns.
    i = dataset["dates"].index("2004-11-18")
    assert dataset["assets"]["GLDM"]["returns"][1: i + 1] == gld["returns"][1: i + 1]


def test_vdigx_is_labelled_as_actual_product_and_noted_as_a_fund(dataset):
    segment = dataset["assets"]["VDIGX"]["segments"][0]
    assert segment["level"] == "ACTUAL_ETF"
    assert segment["sourceLabel"].startswith("실제 상품 실적")
    assert "뮤추얼펀드" in segment["note"]


def test_tbill_segment_counts_all_return_as_distribution(dataset):
    sgov = dataset["assets"]["SGOV"]
    position = dict(zip(sgov["distributions"]["i"], sgov["distributions"]["y"]))
    assert position[1] == pytest.approx(sgov["returns"][1], abs=1e-12)
    assert sgov["segments"][0]["level"] == "SYNTHETIC"


def test_gold_stale_days_recorded_and_fee_applied(dataset):
    gld = dataset["assets"]["GLD"]
    # Fake mirror has no fix on 2000-01-03, 2002-06-03 and 2002-06-04. returns[0] is null, so only the latter two count.
    assert gld["segments"][0]["staleDays"] == 2
    dates = dataset["dates"]
    i = dates.index("2002-06-03")
    # A stale day is a benchmark return of 0, so the chain shows only the daily fee.
    assert gld["returns"][i] == pytest.approx(-0.004 / 252, abs=1e-8)
    assert gld["distributions"] == {"i": [], "y": []} or all(j > dates.index("2004-11-18") for j in gld["distributions"]["i"])
