"""series.<id>.issuer_distributions: every issuer-published distribution reaches the record the chain uses, at the issuer's amount.

The frames go through the real apply_corrections and apply_supplement, as build_bundle runs them.
"""
import datetime as dt

import pandas as pd

from pipeline.normalize import apply_corrections, apply_supplement, with_total_returns
from pipeline.run import run_update
from pipeline.validation import check_issuer_distributions
from tests.conftest import NOW, FakeMarket, fake_adapters, new_project, read_json

DAYS = list(pd.bdate_range("2026-09-01", periods=30).strftime("%Y-%m-%d"))


def yahoo(dividends: dict[str, float] | None = None, days: list[str] = DAYS) -> pd.DataFrame:
    """Flat bars on the given days with Yahoo's dividend record."""
    dividends = dividends or {}
    return pd.DataFrame({
        "date": days, "close": 100.0, "adjclose": 100.0, "dividend": [dividends.get(d, 0.0) for d in days],
        "capital_gain": 0.0, "split": 1.0, "adj_return": 0.0, "pr_return": 0.0,
    })


def issuer(rows: dict[str, float]) -> pd.DataFrame:
    return pd.DataFrame({"date": list(rows), "amount": list(rows.values())})


def chain_record(raw: pd.DataFrame, published: pd.DataFrame, corrections: list[dict] | None = None) -> pd.DataFrame:
    """What build_bundle hands the chain: Yahoo, then registry corrections, then the issuer supplement."""
    corrected, _ = apply_corrections(raw, corrections)
    supplemented, _ = apply_supplement(corrected, published)
    return with_total_returns(supplemented)


def check(raw: pd.DataFrame, published: pd.DataFrame, corrections: list[dict] | None = None) -> tuple[bool, str]:
    return check_issuer_distributions(chain_record(raw, published, corrections), published)


def test_an_issuer_distribution_on_a_day_yahoo_has_no_row_for_fails_and_names_the_day():
    holiday = DAYS[10]
    days = [d for d in DAYS if d != holiday]
    passed, detail = check(yahoo(days=days), issuer({holiday: 0.30}))
    assert not passed
    assert f"{holiday}(Yahoo 행 없음)" in detail


def test_an_issuer_distribution_on_the_first_row_fails_even_when_yahoo_records_it_there():
    # The first row has no previous close, so a distribution there never enters a return.
    first = DAYS[0]
    for raw in (yahoo(), yahoo({first: 0.30})):
        passed, detail = check(raw, issuer({first: 0.30}))
        assert not passed
        assert f"{first}(첫 행)" in detail


def test_a_distribution_yahoo_records_or_the_supplement_fills_passes():
    day, late = DAYS[10], DAYS[14]  # late is six calendar days on: the supplement's wide window, amount within 25%
    cases = {
        "yahoo same day": (yahoo({day: 0.30}), issuer({day: 0.30})),
        "yahoo two days late": (yahoo({DAYS[12]: 0.30}), issuer({day: 0.30})),
        "yahoo six days late, like amount": (yahoo({late: 0.30}), issuer({day: 0.30})),
        "supplement fills it": (yahoo(), issuer({day: 0.30})),
        "issuer row after yahoo's last bar": (yahoo(), issuer({"2026-12-31": 0.30})),
        "issuer row before yahoo's first bar": (yahoo(), issuer({"2026-08-03": 0.30})),
    }
    for name, (raw, published) in cases.items():
        passed, detail = check(raw, published)
        assert passed, (name, detail)
    assert check(yahoo(), issuer({day: 0.30}))[1].count(day) == 1  # the supplemented day is named once


def test_an_amount_off_by_more_than_the_tolerance_fails_on_either_side_of_the_floor():
    # Tolerance max(0.002, 2% of the issuer amount): 0.006 at $0.30, the 0.002 floor at $0.05.
    day = DAYS[10]
    for amount, inside, outside in ((0.30, 0.3059, 0.3061), (0.30, 0.2941, 0.2939), (0.05, 0.0519, 0.0521)):
        assert check(yahoo({day: inside}), issuer({day: amount}))[0], (amount, inside)
        passed, detail = check(yahoo({day: outside}), issuer({day: amount}))
        assert not passed, (amount, outside)
        assert day in detail


def test_an_amount_difference_a_registry_correction_explains_passes_and_is_named():
    day = DAYS[10]
    # Yahoo's wrong amount is removed by a reviewed correction, and the supplement then fills the issuer's.
    removed = check(yahoo({day: 0.45}), issuer({day: 0.30}), [{"action": "remove", "date": day, "amount": 0.45}])
    assert removed[0], removed[1]
    # A reviewed correction set the amount from a filing that disagrees with the issuer page: the registry explains it.
    added = check(yahoo(), issuer({day: 0.30}), [{"action": "add", "date": day, "amount": 0.33}])
    assert added[0], added[1]
    assert f"정정으로 설명 1 {day}" in added[1]
    # Without the correction the same difference fails.
    assert not check(yahoo({day: 0.33}), issuer({day: 0.30}))[0]


# --- In a full build ---


def issuer_checks(layout) -> dict[str, dict]:
    checks = read_json(layout.reports_dir / "validation.json")["checks"]
    return {c["name"]: c for c in checks if c["name"].endswith(".issuer_distributions")}


def test_a_build_whose_issuer_and_yahoo_agree_passes(built):
    found = issuer_checks(built)
    supplemented = [sid for sid, cfg in read_json(built.registry_path)["series"].items() if "distributionSupplement" in cfg]
    assert supplemented and set(found) == {f"series.{sid}.issuer_distributions" for sid in supplemented}
    for result in found.values():
        assert result["passed"], result["detail"]
        assert "반영 안 됨 0" in result["detail"] and "금액 차이(허용 max(0.002, 2%)) 0" in result["detail"]


def test_a_build_where_yahoo_misstates_an_issuer_amount_fails(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    adapters = fake_adapters(market)  # the issuer page keeps the true amounts
    sgov = market.frames["SGOV"]
    day = sgov.loc[(sgov["dividend"] > 0) & (sgov["date"] <= "2021-02-01"), "date"].max()
    sgov.loc[sgov["date"] == day, "dividend"] *= 1.5
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=lambda *_: None, init_baseline=True) == 1
    # A failed build is not promoted: its failures are in last_run.json.
    failed = {c["name"]: c["detail"] for c in read_json(layout.reports_dir / "last_run.json")["failedChecks"]}
    assert day in failed["series.SGOV.issuer_distributions"]


def test_a_build_without_the_issuer_page_passes_and_says_it_was_not_received(tmp_path):
    # Owner decision 2026-11-16: a blocked issuer page must not stop the daily update.
    layout = new_project(tmp_path)
    adapters = fake_adapters(FakeMarket())
    adapters["ishares_distributions"].values["SGOV"] = adapters["ishares_distributions"].values["SGOV"].iloc[0:0]
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=lambda *_: None, init_baseline=True) == 0
    result = issuer_checks(layout)["series.SGOV.issuer_distributions"]
    assert result["passed"]
    assert "받지 못함" in result["detail"]


def test_an_issuer_distribution_whose_only_match_is_on_the_first_row_fails():
    # Yahoo's event on the first row is within three days, so the supplement skips, yet it never enters a return.
    passed, detail = check(yahoo({DAYS[0]: 0.30}), issuer({DAYS[2]: 0.30}))
    assert not passed
    assert f"{DAYS[2]}(기록 없음)" in detail


def test_an_update_that_falls_back_to_the_stored_issuer_page_passes_and_says_it_was_not_received(project):
    # The daily incremental run keeps yesterday's issuer page when today's is blocked: still compared, and said so.
    adapters = fake_adapters(FakeMarket())
    adapters["ishares_distributions"].values["SGOV"] = adapters["ishares_distributions"].values["SGOV"].iloc[0:0]
    assert run_update("incremental", root=project.root, adapters=adapters, now=NOW + dt.timedelta(days=1), log=lambda *_: None) == 0
    result = issuer_checks(project)["series.SGOV.issuer_distributions"]
    assert result["passed"]
    assert "받지 못함" in result["detail"] and "저장본" in result["detail"]
    assert "받지 못함" not in issuer_checks(project)["series.DVY.issuer_distributions"]["detail"]
