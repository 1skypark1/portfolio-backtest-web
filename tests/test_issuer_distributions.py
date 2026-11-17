"""series.<id>.issuer_distributions: the record the chain uses and the issuer's distributions pair one to one, at the issuer's amount.

The frames go through the real apply_corrections and apply_supplement, as build_bundle runs them, so the supplement and
the check are seen pairing the same way.
"""
import datetime as dt

import pandas as pd
import pytest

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
    forward = check(yahoo(), issuer({day: 0.30}))[1].split(";")[0]
    assert forward.count(day) == 1  # the supplemented day is named once


def test_an_amount_off_by_more_than_the_tolerance_fails_on_either_side_of_the_floor():
    # Tolerance max(0.002, 2% of the issuer amount): 0.006 at $0.30, the 0.002 floor at $0.05.
    day = DAYS[10]
    for amount, inside, outside in ((0.30, 0.3059, 0.3061), (0.30, 0.2941, 0.2939), (0.05, 0.0519, 0.0521)):
        assert check(yahoo({day: inside}), issuer({day: amount}))[0], (amount, inside)
        passed, detail = check(yahoo({day: outside}), issuer({day: amount}))
        assert not passed, (amount, outside)
        assert day in detail


def test_an_amount_a_registry_correction_set_fails_when_it_differs_from_the_issuer():
    # Owner decision 2026-11-17: no correction exemption where the issuer publishes. The issuer's amount wins.
    day = DAYS[10]
    # Yahoo's wrong amount is removed by a reviewed correction, and the supplement then fills the issuer's: no difference.
    removed = check(yahoo({day: 0.45}), issuer({day: 0.30}), [{"action": "remove", "date": day, "amount": 0.45}])
    assert removed[0], removed[1]
    # A correction that set an amount the issuer does not publish fails, and the detail says the row was corrected.
    added = check(yahoo(), issuer({day: 0.30}), [{"action": "add", "date": day, "amount": 0.33}])
    assert not added[0]
    assert f"금액 차이(허용 max(0.002, 2%)) 1 {day} 발행사 0.300000 기록 정정 0.330000" in added[1]
    # A correction within the tolerance passes.
    assert check(yahoo(), issuer({day: 0.30}), [{"action": "add", "date": day, "amount": 0.301}])[0]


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
    assert "대조하지 못함: 첫 공시 전" in result["detail"] and "마지막 공시 뒤" in result["detail"]
    assert "받지 못함" not in issuer_checks(project)["series.DVY.issuer_distributions"]["detail"]


# --- One-to-one pairing (#58): the supplement and the check pair the same way ---


def test_one_record_pairs_with_one_of_two_nearby_issuer_distributions_and_the_supplement_fills_the_other():
    # December pair: the issuer pays twice a day apart, Yahoo records only the first.
    day, extra = DAYS[10], DAYS[11]
    record = chain_record(yahoo({day: 0.30}), issuer({day: 0.30, extra: 0.05}))
    assert record.loc[record["supplemented"], "date"].tolist() == [extra]
    assert record["dividend"].sum() == pytest.approx(0.35)
    passed, detail = check(yahoo({day: 0.30}), issuer({day: 0.30, extra: 0.05}))
    assert passed, detail
    assert f"보강 1 {extra}" in detail


def test_the_second_of_two_nearby_issuer_distributions_on_a_day_yahoo_has_no_row_for_fails():
    day, extra = DAYS[10], DAYS[11]
    days = [d for d in DAYS if d != extra]
    passed, detail = check(yahoo({day: 0.30}, days=days), issuer({day: 0.30, extra: 0.05}))
    assert not passed
    assert f"반영 안 됨 1 {extra}(Yahoo 행 없음)" in detail


def test_a_late_yahoo_record_far_off_in_amount_is_the_same_distribution_and_fails_on_the_amount():
    # Six calendar days late and 50% off: before #58 the supplement added the issuer's 0.30 as well, counting it twice.
    day, late = DAYS[10], DAYS[14]
    record = chain_record(yahoo({late: 0.45}), issuer({day: 0.30}))
    assert not record["supplemented"].any()
    assert record["dividend"].sum() == pytest.approx(0.45)
    passed, detail = check(yahoo({late: 0.45}), issuer({day: 0.30}))
    assert not passed
    assert f"금액 차이(허용 max(0.002, 2%)) 1 {day} 발행사 0.300000 기록 0.450000" in detail
    assert f"다른 날짜 1 {day}→{late}" in detail


# --- Backward: every recorded event inside the issuer's published span pairs with an issuer distribution ---


def test_a_yahoo_distribution_the_issuer_does_not_publish_fails_inside_the_published_span():
    # DAYS[15] is two weeks from both issuer distributions, so it pairs with neither.
    published = issuer({DAYS[5]: 0.30, DAYS[25]: 0.30})
    passed, detail = check(yahoo({DAYS[5]: 0.30, DAYS[15]: 0.20, DAYS[25]: 0.30}), published)
    assert not passed
    assert f"안 짝 없음 1 {DAYS[15]} $0.200000" in detail
    assert "반영 안 됨 0" in detail and "금액 차이(허용 max(0.002, 2%)) 0" in detail


def test_a_correction_that_adds_a_distribution_the_issuer_does_not_publish_fails():
    published = issuer({DAYS[5]: 0.30, DAYS[25]: 0.30})
    passed, detail = check(yahoo({DAYS[5]: 0.30, DAYS[25]: 0.30}), published, [{"action": "add", "date": DAYS[15], "amount": 0.20}])
    assert not passed
    assert f"안 짝 없음 1 {DAYS[15]} $0.200000" in detail


def test_yahoo_distributions_outside_the_published_span_pass_and_are_counted():
    # The issuer list updates late, and a stored page used on a day the issuer page did not arrive ends earlier still.
    after = check(yahoo({DAYS[5]: 0.30, DAYS[25]: 0.30}), issuer({DAYS[5]: 0.30}))
    assert after[0], after[1]
    assert f"대조하지 못함: 첫 공시 전 0건, 마지막 공시 뒤 1 {DAYS[25]} $0.300000" in after[1]
    before = check(yahoo({DAYS[5]: 0.30, DAYS[25]: 0.30}), issuer({DAYS[25]: 0.30}))
    assert before[0], before[1]
    assert "대조하지 못함: 첫 공시 전 1건, 마지막 공시 뒤 0" in before[1]


def test_a_yahoo_distribution_on_the_first_row_is_not_checked_backward():
    # It never enters a return, so it is neither a reflected issuer distribution nor an extra one.
    passed, detail = check(yahoo({DAYS[0]: 0.30, DAYS[20]: 0.30}), issuer({"2026-08-03": 0.30, DAYS[20]: 0.30}))
    assert passed, detail
    assert "기록 1건 중" in detail


def test_a_build_where_yahoo_records_a_distribution_the_issuer_does_not_publish_fails(tmp_path):
    layout = new_project(tmp_path)
    market = FakeMarket()
    adapters = fake_adapters(market)  # the issuer page keeps only the true distributions
    sgov = market.frames["SGOV"]
    extra = "2020-12-17"  # mid-way between the fake market's 2020-12-01 and 2021-01-04 distributions
    assert extra in set(sgov["date"]) and not sgov.loc[(sgov["date"] >= "2020-12-02") & (sgov["date"] <= "2021-01-01"), "dividend"].any()
    sgov.loc[sgov["date"] == extra, "dividend"] = 0.01
    assert run_update("full", root=tmp_path, adapters=adapters, now=NOW, log=lambda *_: None, init_baseline=True) == 1
    failed = {c["name"]: c["detail"] for c in read_json(layout.reports_dir / "last_run.json")["failedChecks"]}
    assert f"안 짝 없음 1 {extra} $0.010000" in failed["series.SGOV.issuer_distributions"]


def test_a_record_after_the_stored_issuer_page_passes_and_is_counted(project):
    # Today's issuer page is blocked, so the stored one (last publication 2021-02-01) is compared. Yahoo has since
    # recorded the 2021-03-01 distribution: past the stored page, so counted and not failed.
    market = FakeMarket(last_bar="2021-03-04")
    adapters = fake_adapters(market)
    adapters["ishares_distributions"].values["SGOV"] = adapters["ishares_distributions"].values["SGOV"].iloc[0:0]
    later = dt.datetime(2021, 3, 4, 22, 0, tzinfo=dt.timezone.utc)
    lines: list[str] = []
    assert run_update("incremental", root=project.root, adapters=adapters, now=later, log=lines.append) == 0, lines[-5:]
    detail = issuer_checks(project)["series.SGOV.issuer_distributions"]["detail"]
    assert "저장본" in detail and "공시 구간(2020-06-02~2021-02-01)" in detail
    assert "대조하지 못함: 첫 공시 전 0건, 마지막 공시 뒤 1 2021-03-01 $0.205700" in detail


def test_a_second_issuer_distribution_on_the_same_day_is_not_added_on_top_and_fails():
    # Two issuer rows on one date and one Yahoo record: the record pairs once, and the day is not filled twice.
    day = DAYS[10]
    published = pd.DataFrame({"date": [day, day], "amount": [0.30, 0.05]})
    record = chain_record(yahoo({day: 0.30}), published)
    assert not record["supplemented"].any() and record["dividend"].sum() == pytest.approx(0.30)
    passed, detail = check_issuer_distributions(record, published)
    assert not passed
    assert f"반영 안 됨 1 {day}(그날 기록은 다른 분배와 짝)" in detail


def test_an_issuer_distribution_after_yahoo_s_last_row_does_not_take_the_record_of_one_inside():
    # Yahoo's last bar is DAYS[-1] with a record that is the issuer's DAYS[-5] distribution dated late. The issuer has
    # already listed the next one, a day past Yahoo's last bar: it must not take the record and leave DAYS[-5] to be
    # supplemented on top of it.
    late, inside, upcoming = DAYS[-1], DAYS[-5], "2026-10-13"
    published = issuer({inside: 0.30, upcoming: 0.30})
    record = chain_record(yahoo({late: 0.30}), published)
    assert not record["supplemented"].any() and record["dividend"].sum() == pytest.approx(0.30)
    passed, detail = check(yahoo({late: 0.30}), published)
    assert passed, detail
    assert f"다른 날짜 1 {inside}→{late}" in detail


def test_two_issuer_distributions_on_a_day_yahoo_has_not_recorded_are_not_both_written_to_it():
    day = DAYS[10]
    published = pd.DataFrame({"date": [day, day], "amount": [0.30, 0.05]})
    supplemented, applied = apply_supplement(apply_corrections(yahoo(), None)[0], published)
    assert applied == [{"date": day, "amount": 0.30}]
    assert supplemented["dividend"].sum() == pytest.approx(0.30)
    passed, detail = check(yahoo(), published)
    assert not passed
    assert f"반영 안 됨 1 {day}(그날 기록은 다른 분배와 짝)" in detail
