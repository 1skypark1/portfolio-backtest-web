"""Every data check. Each check gets a name, a verdict and a detail line; report-only checks always pass but say what they saw.

Report-only checks are the exception. A check that can find a wrong number fails the run, and known real exceptions are
listed one by one in the registry where a reviewer can read them (CONTRACT 7).
"""
from __future__ import annotations

import bisect
import datetime as dt
import json
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .build_frontend import _segments_for, build_manifest
from .config import DATA_LEVELS, Layout, load_registry
from .io_utils import atomic_write_parquet, read_raw
from .normalize import (Bundle, align_rows, build_bundle, carry_asof, pair_distributions,
                        read_used, splits_after, stitch_scalar)
from .nyse_calendar import last_complete_session, sessions

DRIFT_TOLERANCE = 1e-5
MAX_DATA_LAG_SESSIONS = 5
GOLD_MONTHLY_TOLERANCE = 0.03
GOLD_REFERENCE_TOLERANCE = 0.025
STORED_TOLERANCE = 1e-7
DUPLICATE_AMOUNT_DAYS = 20
# Issuer amount against the record: Yahoo rounds to three decimals and sometimes two (SGOV 2026-11-02 0.33 for 0.328581).
ISSUER_AMOUNT_ABS_TOLERANCE = 0.002
ISSUER_AMOUNT_REL_TOLERANCE = 0.02
HISTORY_RETURN_TOLERANCE = 1e-4
HISTORY_RISKFREE_TOLERANCE = 1e-8  # a one-basis-point change in DTB3 moves one day's return by about 2.8e-7
HISTORY_FX_TOLERANCE = 1e-4  # relative: about 0.13 won
HISTORY_CPI_TOLERANCE = 1e-3  # relative: above routine seasonal-factor revisions, far below any change of basis or level
INDEX_DEVIATION_THRESHOLD = 0.015
FLAT_CLOSE_EPSILON = 1e-9
TIMING_WINDOW_DAYS = 730
TIMING_MIN_OVERLAP = 100
TIMING_MARGIN = 0.05


@dataclass
class Report:
    checks: list[dict] = field(default_factory=list)
    checked_at: str = ""
    index_tracking: dict = field(default_factory=dict)  # what xcheck.*.index_tracking found, for the manifest notes

    def add(self, name: str, passed: bool, detail: str) -> None:
        self.checks.append({"name": name, "passed": bool(passed), "detail": detail})

    @property
    def passed(self) -> bool:
        return all(c["passed"] for c in self.checks)

    @property
    def failures(self) -> list[dict]:
        return [c for c in self.checks if not c["passed"]]

    def to_dict(self) -> dict:
        return {"passed": self.passed, "checkedAt": self.checked_at, "checks": self.checks}


def _preview(items, limit: int = 8) -> str:
    items = list(items)
    shown = ", ".join(str(i) for i in items[:limit])
    return shown + (f" 외 {len(items) - limit}건" if len(items) > limit else "")


# --- Single-series checks. All take a raw frame so tests can feed them bad data directly. ---


def _overridden(raw: pd.DataFrame) -> pd.Series:
    flags = pd.Series(False, index=raw.index)
    for column in ("corrected", "supplemented"):
        if column in raw:
            flags = flags | raw[column].astype(bool)
    return flags


def check_duplicates(raw: pd.DataFrame) -> tuple[bool, str]:
    duplicated = raw.loc[raw["date"].duplicated(), "date"].tolist()
    ordered = raw["date"].is_monotonic_increasing
    return not duplicated and ordered, f"행 {len(raw)}, 중복 {len(duplicated)}, 오름차순 {ordered}"


def check_abnormal_prices(raw: pd.DataFrame) -> tuple[bool, str]:
    close, adj = raw["close"], raw["adjclose"]
    bad_close = raw.loc[~np.isfinite(close) | (close <= 0), "date"].tolist()
    bad_adj = raw.loc[~np.isfinite(adj) | (adj <= 0), "date"].tolist()
    above = raw.loc[adj > close * 1.001, "date"].tolist()
    ok = not bad_close and not bad_adj and not above
    return ok, f"close 이상 {len(bad_close)}, adjclose 이상 {len(bad_adj)}, adjclose>close {len(above)} {_preview(bad_close + bad_adj + above, 4)}".strip()


def check_missing_sessions(raw: pd.DataFrame, dates: list[str]) -> tuple[bool, str]:
    first = raw["date"].min()
    expected = [d for d in dates if d >= first]
    present = set(raw["date"])
    missing = [d for d in expected if d not in present]
    inner_null = raw.loc[raw["tr_return"].isna(), "date"].tolist()[1:]
    return not missing and not inner_null, f"결측 거래일 {len(missing)} {_preview(missing, 5)}; 내부 null 수익률 {len(inner_null)}".strip()


def check_return_threshold(raw: pd.DataFrame, threshold: float, first: str, reviewed=()) -> tuple[bool, str]:
    """A daily move past the limit fails unless that exact day is on the series' reviewed list. So does a spike that reverses."""
    frame = raw[raw["date"] >= first]
    big = frame[frame["tr_return"].abs() > threshold]
    listed = [f"{r.date} {r.tr_return * 100:+.2f}%" for r in big.itertuples()]
    unreviewed = [f"{r.date} {r.tr_return * 100:+.2f}%" for r in big.itertuples() if r.date not in reviewed]
    following = frame["tr_return"].shift(-1)
    next_date = frame["date"].shift(-1)
    two_day = (1 + frame["tr_return"]) * (1 + following) - 1
    reversal = frame[(frame["tr_return"].abs() > threshold) & (following.abs() > threshold) & (two_day.abs() < threshold / 4)]
    bad_reversal = [d for d, n in zip(reversal["date"], next_date[reversal.index]) if d not in reviewed or n not in reviewed]
    ok = not unreviewed and not bad_reversal
    return ok, f"임계 {threshold * 100:g}% 초과 {len(listed)}일, 검토 안 된 날 {_preview(unreviewed, 8) or '없음'}; 급등락 후 되돌림 {reversal['date'].tolist() or '없음'}; 전체 {_preview(listed, 12)}"


def check_adj_vs_dividends(raw: pd.DataFrame) -> tuple[bool, str]:
    """adjclose vs close+dividends. Yahoo's form gives y = D/(close_prev-D); double application shows up as about 2y.

    Days whose dividend comes from a correction or an issuer supplement are skipped: Yahoo's adjclose disagrees on purpose.
    """
    prev = raw["close"].shift(1)
    paid = raw["dividend"] + raw["capital_gain"]
    event = (paid > 0) & prev.notna() & ~_overridden(raw)
    if not event.any():
        return True, "분배 이벤트 없음"
    expected = paid[event] / (prev[event] - paid[event])
    actual = (1 + raw["adj_return"][event]) / (1 + raw["pr_return"][event]) - 1
    gap = (actual - expected).abs()
    bad = raw.loc[gap[(gap > 3e-4) & (gap > 0.10 * expected)].index, "date"].tolist()
    ratio = float((actual / expected).median())
    ok = not bad and 0.95 <= ratio <= 1.05
    return ok, f"이벤트 {int(event.sum())}건, 조정/기대 중앙값 {ratio:.4f}, 불일치 {len(bad)} {_preview(bad, 6)}".strip()


def check_non_event_drift(raw: pd.DataFrame) -> tuple[bool, str]:
    """adjclose moving apart from close on a day with no recorded dividend means a dividend the event list lacks."""
    paid = raw["dividend"] + raw["capital_gain"]
    gap = (raw["adj_return"] - raw["pr_return"]).abs()
    quiet = (paid == 0) & ~_overridden(raw)
    bad = raw.loc[quiet & (gap > DRIFT_TOLERANCE), "date"].tolist()
    largest = float(gap[quiet].max()) if quiet.any() else 0.0
    return not bad, f"분배 없는 날 tr−pr 최대 {largest:.2e}, 허용 {DRIFT_TOLERANCE:g} 초과 {len(bad)} {_preview(bad, 5)}".strip()


def check_split_boundaries(raw: pd.DataFrame) -> tuple[bool, str]:
    """close must already be split-adjusted: no jump near the split ratio at or around any split date."""
    positions = raw.index[(raw["split"] != 1.0)].tolist()
    if not positions:
        return True, "분할 이벤트 없음"
    bad, listed = [], []
    for i in positions:
        ratio = float(raw.at[i, "split"])
        listed.append(f"{raw.at[i, 'date']} {ratio:g}")
        for j in (i, i + 1):
            if 0 < j < len(raw):
                move = 1.0 + float(raw.at[j, "pr_return"])
                # An unadjusted split moves the close by 1/ratio.
                if abs(move - 1 / ratio) < 0.25 * abs(1 - 1 / ratio) or abs(move - 1.0) > 0.30:
                    bad.append(raw.at[j, "date"])
    return not bad, f"분할 {_preview(listed)}; 경계 이상 {len(bad)} {_preview(bad, 4)}".strip()


def check_unrecorded_distribution(raw: pd.DataFrame, drop_pct: float | None, gap_days: int | None, last_date: str,
                                  interior_limit: int | None = None, regular_from: str | None = None, gap_exceptions=()) -> tuple[bool, str]:
    """Age of the latest event, every gap between events since regular payouts began, and ex-day drops with no event."""
    parts, ok = [], True
    paid = raw["dividend"] + raw["capital_gain"]
    if drop_pct is not None:
        suspects = raw.loc[(paid == 0) & (raw["tr_return"] < -drop_pct / 100.0), "date"].tolist()
        ok &= not suspects
        parts.append(f"분배 기록 없이 {drop_pct}% 넘게 하락한 날 {len(suspects)} {_preview(suspects, 6)}".strip())
    if gap_days is not None:
        recorded = raw.loc[paid > 0, "date"]
        if recorded.empty:
            ok = False
            parts.append("분배 기록 전혀 없음")
        else:
            age = (dt.date.fromisoformat(last_date) - dt.date.fromisoformat(str(recorded.max()))).days
            ok &= age <= gap_days
            parts.append(f"마지막 분배 {recorded.max()} ({age}일 전, 허용 {gap_days}일)")
            limit = interior_limit if interior_limit is not None else gap_days
            regular = [str(d) for d in recorded if regular_from is None or str(d) >= regular_from]
            gaps = [(later, (dt.date.fromisoformat(later) - dt.date.fromisoformat(earlier)).days) for earlier, later in zip(regular, regular[1:])]
            wide = [f"{day} {days}일" for day, days in gaps if days > limit and day not in gap_exceptions]
            ok &= not wide
            parts.append(f"내부 간격 {regular_from or '처음'}~, 허용 {limit}일, 초과 {_preview(wide, 6) or '없음'}, 예외 {len(gap_exceptions)}건")
    return ok, "; ".join(parts)


def check_distribution_cadence(raw: pd.DataFrame, cadence: dict, last_date: str) -> tuple[bool, str]:
    """Events per complete calendar year against the schedule. A year off schedule must be listed as an exception."""
    paid = raw["dividend"] + raw["capital_gain"]
    counts = raw.loc[paid > 0, "date"].astype(str).str[:4].value_counts().to_dict()
    steps = sorted(cadence["steps"], key=lambda step: step["from"])
    exceptions = cadence.get("exceptions", {})
    first_full = max(steps[0]["from"], int(str(raw["date"].min())[:4]) + (0 if str(raw["date"].min())[5:] <= "01-05" else 1))
    bad = []
    for year in range(first_full, int(last_date[:4])):
        expected = [step["perYear"] for step in steps if step["from"] <= year][-1]
        actual = counts.get(str(year), 0)
        if actual != expected and actual != exceptions.get(str(year)):
            bad.append(f"{year}: {actual}건(예상 {expected})")
    return not bad, f"{first_full}~{int(last_date[:4]) - 1} 연간 건수 이탈 {_preview(bad, 8) or '없음'}, 예외 {exceptions or '없음'}"


def check_flat_close_streak(raw: pd.DataFrame, limit: int, exceptions=()) -> tuple[bool, str]:
    """A feed that repeats its last close publishes returns of exactly 0, which no_fake_zero cannot tell from a real 0.

    Nothing else looks at this: the price really did not change in that feed. The limit comes from each series' own history.
    """
    longest, current, longest_end, over = 0, 0, None, []
    flat = raw["pr_return"].abs() < FLAT_CLOSE_EPSILON
    days = raw["date"].tolist()
    for i, is_flat in enumerate(flat):
        current = current + 1 if is_flat else 0
        if current > longest:
            longest, longest_end = current, days[i]
        ends_here = current > 0 and (i + 1 == len(days) or not flat.iloc[i + 1])
        if ends_here and current > limit and days[i] not in exceptions:
            over.append(f"{days[i]}까지 {current}일")
    tail = " 마지막 거래일까지 이어지므로 소스 피드 정체를 의심할 것." if over and over[-1].startswith(str(days[-1])) else ""
    return not over, f"같은 종가 연속 최장 {longest}일({longest_end}), 허용 {limit}일, 초과 {_preview(over, 5) or '없음'}, 예외 {len(exceptions)}건.{tail}"


def check_stale_nav(fund: pd.Series, reference: pd.Series, min_move: float) -> tuple[bool, str]:
    """Report only. A fund NAV feed can repeat a day while the market moved and catch up on the next one.

    Yearly figures are unaffected, and a second source does not always side with this one, so the returns stay (CONTRACT 7).
    """
    both = pd.DataFrame({"fund": fund, "reference": reference}).dropna()
    stale = both[(both["fund"] == 0) & (both["reference"].abs() > min_move)]
    following = both["fund"].shift(-1).reindex(stale.index)
    caught_up = stale.index[(following * np.sign(stale["reference"])) > 0.25 * stale["reference"].abs()]
    per_year = stale.groupby(stale.index.astype(str).str[:4]).size().to_dict()
    return True, (f"수익률 0이고 기준 수익률 절댓값이 {min_move * 100:g}% 넘는 날 {len(stale)}일, 다음 날 따라잡은 듯한 날 {len(caught_up)}일, "
                  f"연도별 {({k: int(v) for k, v in per_year.items()})}, 최근 {_preview(list(stale.index)[-6:], 6)}")


def check_duplicate_amounts(raw: pd.DataFrame, days: int = DUPLICATE_AMOUNT_DAYS) -> tuple[bool, str]:
    """The same amount twice within a few weeks is a duplicated feed row, not two dividends."""
    paid = raw["dividend"] + raw["capital_gain"]
    events = raw.loc[paid > 0, ["date"]].assign(amount=paid[paid > 0])
    rows = sorted(
        ((dt.date.fromisoformat(str(d)), str(d), float(a)) for d, a in events.itertuples(index=False)),
        key=lambda item: item[0],
    )
    pairs = []
    for i in range(len(rows)):
        day1, d1, a1 = rows[i]
        for j in range(i + 1, len(rows)):
            day2, d2, a2 = rows[j]
            if (day2 - day1).days > days:
                break
            if abs(a1 - a2) <= 1e-6:
                pairs.append(f"{d1}/{d2} ${a1:g}")
    return not pairs, f"{days}일 안에 같은 금액 {len(pairs)}쌍 {_preview(pairs, 5)}".strip()


def fiscal_window(year: int, end_month: int) -> tuple[str, str]:
    """First and last date of the fiscal year ending in end_month of year."""
    start = dt.date(year if end_month == 12 else year - 1, end_month % 12 + 1, 1)
    next_start = dt.date(year + (end_month == 12), end_month % 12 + 1, 1)
    return start.isoformat(), (next_start - dt.timedelta(days=1)).isoformat()


def _unmatched_reason(day: str, first: str, rows: set[str], paid_days: set[str]) -> str:
    if day == first:
        return "첫 행"
    if day not in rows:
        return "Yahoo 행 없음"
    return "그날 기록은 다른 분배와 짝" if day in paid_days else "기록 없음"


def _unpaired_events(rows: pd.DataFrame, paid: pd.Series, paired: set[int], issuer: pd.DataFrame) -> tuple[int, list[str], int, list[str]]:
    """Recorded events past the first row against the issuer: (events, unpaired inside the published span, before it, after it)."""
    events = [i for i in paid.index[paid > 0] if i > 0]
    first_published = str(issuer["date"].min()) if len(issuer) else None
    last_published = str(issuer["date"].max()) if len(issuer) else None
    unpaired, before, after = [], 0, []
    for i in events:
        if i in paired:
            continue
        date = rows.at[i, "date"]
        if last_published is None or date > last_published:
            after.append(f"{date} ${paid[i]:.6f}")  # named: the issuer list catches up later, and these are what it must find
        elif date < first_published:
            before += 1
        else:
            unpaired.append(f"{date} ${paid[i]:.6f}")
    return len(events), unpaired, before, after


def check_issuer_distributions(record: pd.DataFrame, issuer: pd.DataFrame) -> tuple[bool, str]:
    """The record the chain uses and the issuer's distributions pair one to one, at the issuer's amount.

    record is the series after registry corrections and the issuer supplement (Bundle.raw). Pairs come from
    normalize.pair_distributions, the supplement's own pairing, so the two never disagree on what is missing.
    Forward: every issuer distribution inside the record's rows pairs with an event, within the amount tolerance even when
    a registry correction set that amount (the issuer wins). Backward: every event inside the issuer's published span
    pairs with an issuer distribution; events before the first or after the last publication are counted, not failed.
    The first row has no previous close, so an event there never enters a return: it neither reflects nor is checked.
    """
    rows = record.reset_index(drop=True)
    paid = rows["dividend"] + rows["capital_gain"]
    first, last = str(rows["date"].iloc[0]), str(rows["date"].iloc[-1])
    pairs = pair_distributions(rows, issuer)
    on_rows, paid_days = set(rows["date"]), set(rows.loc[paid > 0, "date"])
    inside = 0
    missing, differs, filled, moved = [], [], [], []
    for k, (date, amount) in enumerate(zip(issuer["date"], issuer["amount"])):
        if not first <= date <= last:
            continue
        inside += 1
        paired = pairs.get(k)
        if paired is None or paired == 0:
            missing.append(f"{date}({_unmatched_reason(date, first, on_rows, paid_days)})")
            continue
        if abs(paid[paired] - amount) > max(ISSUER_AMOUNT_ABS_TOLERANCE, ISSUER_AMOUNT_REL_TOLERANCE * amount):
            corrected = " 정정" if rows.at[paired, "corrected"] else ""
            differs.append(f"{date} 발행사 {amount:.6f} 기록{corrected} {paid[paired]:.6f}")
        if rows.at[paired, "supplemented"]:
            filled.append(f"{date} ${amount:.6f}")
        elif rows.at[paired, "date"] != date:
            moved.append(f"{date}→{rows.at[paired, 'date']}")
    events, unpaired, before, after = _unpaired_events(rows, paid, set(pairs.values()), issuer)

    def counted(items: list[str], limit: int) -> str:
        return f"{len(items)} {_preview(items, limit)}".strip()

    tolerance = f"max({ISSUER_AMOUNT_ABS_TOLERANCE:g}, {ISSUER_AMOUNT_REL_TOLERANCE * 100:g}%)"
    span = f"{issuer['date'].min()}~{issuer['date'].max()}" if len(issuer) else "없음"
    detail = (f"발행사 {len(issuer)}건 중 Yahoo 구간({first}~{last}) 안 {inside}건: Yahoo·정정 기록 {inside - len(missing) - len(filled)}"
              f"(다른 날짜 {counted(moved, 4)}), 보강 {counted(filled, 6)}, 반영 안 됨 {counted(missing, 6)}; "
              f"금액 차이(허용 {tolerance}) {counted(differs, 5)}; "
              f"기록 {events}건 중 발행사 공시 구간({span}) 안 짝 없음 {counted(unpaired, 6)}; "
              f"대조하지 못함: 첫 공시 전 {before}건, 마지막 공시 뒤 {counted(after, 4)}")
    return not missing and not differs and not unpaired, detail


def check_filed_distributions(raw: pd.DataFrame, filed: dict) -> tuple[bool, str]:
    """Per-share distributions by fiscal year against the issuer's audited financial highlights."""
    frame = raw.assign(paid=raw["dividend"] + raw["capital_gain"])
    first_bar, last_bar = str(frame["date"].min()), str(frame["date"].max())
    bad, compared = [], 0
    exceptions = filed.get("exceptions", {})
    later_splits = splits_after(frame, filed.get("sharesAsOf"))  # splits since these amounts were read, so a new one needs no edit
    for year, entry in sorted(filed["years"].items()):
        start, end = fiscal_window(int(year), filed["fiscalYearEndMonth"])
        start = entry.get("windowStart", start)  # a first fiscal period shorter than a year says where it starts
        if start < first_bar or end > last_bar or year in exceptions:
            continue
        compared += 1
        factor = entry.get("sharesFactor", 1) * later_splits
        window = frame[(frame["date"] >= start) & (frame["date"] <= end)]
        total = float(window["paid"].sum()) * factor
        if abs(total - entry["amount"]) > filed["tolerance"]:
            bad.append(f"FY{year}: 데이터 {total:.3f}, 공시 {entry['amount']:.3f}")
    return not bad and compared > 0, f"공시 회계연도 {compared}개 비교, 허용 {filed['tolerance']}, 불일치 {_preview(bad, 6) or '없음'}, 설명된 예외 {sorted(exceptions) or '없음'}"


def check_published_returns(returns: pd.Series, published: dict[str, float], year_tolerance: float, total_tolerance: float, exceptions=None) -> tuple[bool, str]:
    """Calendar-year growth against the issuer's published total return, and the whole compared span compounded.

    The gap is a ratio of growth factors, because 0.5pp means less in a +100% year than in a +1% year.
    NAV and last-trade closes differ a little at year ends, so small gaps are expected and offset the next year.
    """
    exceptions = exceptions or {}
    series = returns.dropna()
    years = series.index.astype(str).str[:4]
    last_day = series.index[-1]
    mine = (1 + series).groupby(years).prod()
    bad, compared, gaps, excused = [], [], [], []
    for year, pct in sorted(published.items()):
        if year not in mine.index or (last_day < f"{year}-12-29"):
            continue
        gap = mine[year] / (1 + pct / 100) - 1
        if year in exceptions:
            excused.append(f"{year} {gap * 100:+.2f}%")
            continue
        compared.append(year)
        gaps.append(gap)
        if abs(gap) > year_tolerance:
            bad.append(f"{year}: 데이터 {(mine[year] - 1) * 100:.2f}%, 공시 {pct:.2f}%, 성장률 차 {gap * 100:+.2f}%")
    if not compared:
        return True, f"비교할 연도 없음, 설명된 예외 {_preview(excused, 6) or '없음'}"
    total = float(np.prod([1 + g for g in gaps]) - 1)
    ok = not bad and abs(total) <= total_tolerance
    return ok, (f"{compared[0]}~{compared[-1]} {len(compared)}개 연도, 연 허용 {year_tolerance * 100:g}%, 초과 {_preview(bad, 6) or '없음'}; "
                f"최대 {max(gaps, key=abs) * 100:+.2f}%, 누적 {total * 100:+.3f}% (허용 {total_tolerance * 100:g}%), 설명된 예외 {_preview(excused, 6) or '없음'}")


def check_peer_residuals(a: pd.Series, b: pd.Series, multiple: float, limit: float, reviewed=(), report_sigmas: float = 10.0) -> tuple[bool, str]:
    """Same-day returns of two products on the same exposure. A big single-day residual is a bad tick or an unrecorded event."""
    both = pd.DataFrame({"a": a, "b": b}).dropna()
    if both.empty:
        return True, "겹치는 구간 없음"
    residual = both["a"] - multiple * both["b"]
    center = residual.median()
    deviation = (residual - center).abs()
    sigma = 1.4826 * deviation.median()
    breaches = deviation[deviation > limit]
    unreviewed = [f"{day} {residual[day] * 100:+.2f}%" for day in breaches.index if day not in reviewed]
    outliers = deviation[deviation > max(report_sigmas * sigma, limit / 3)]
    worst = [f"{day} {residual[day] * 100:+.2f}%" for day in outliers.sort_values(ascending=False).index[:5]]
    return not unreviewed, (f"{both.index[0]}~{both.index[-1]} 강건 표준편차 {sigma * 100:.3f}%, 허용 {limit * 100:g}%, 검토 안 된 초과 {_preview(unreviewed, 6) or '없음'}; "
                            f"이상치 {len(outliers)}일, 상위 {', '.join(worst) or '없음'}")


def check_peer_years(a: pd.Series, b: pd.Series, limit: float, reviewed=()) -> tuple[bool, str]:
    """Calendar-year growth of two products on one exposure. A slow drift or a run of small errors never trips a daily limit."""
    both = pd.DataFrame({"a": a, "b": b}).dropna()
    if both.empty:
        return True, "겹치는 구간 없음"
    growth = (1 + both).groupby(both.index.astype(str).str[:4]).prod()
    gaps = growth["a"] / growth["b"] - 1
    wide = [f"{year} {gap * 100:+.2f}%" for year, gap in gaps.items() if abs(gap) > limit and year not in reviewed]
    return not wide, f"{gaps.index[0]}~{gaps.index[-1]} 연간 성장률 차 최대 {gaps.abs().max() * 100:.2f}% ({gaps.abs().idxmax()}), 허용 {limit * 100:g}%, 검토 안 된 초과 {_preview(wide, 6) or '없음'}"


def index_deviation_report(close: pd.Series, index_level: pd.Series, threshold: float = INDEX_DEVIATION_THRESHOLD) -> dict:
    """ETF close against its index: the ratio's distance from its own 21-session median, and whether it comes back.

    A large deviation that reverts points at a stale or late print rather than at a real tracking difference.
    """
    both = pd.DataFrame({"etf": close, "index": index_level}).dropna().sort_index()
    residual = both["etf"].pct_change() - both["index"].pct_change()
    ratio = both["etf"] / both["index"]
    deviation = ratio / ratio.rolling(21, center=True, min_periods=11).median() - 1
    flagged = deviation[deviation.abs() > threshold]
    reverted = [day for day in flagged.index if abs(deviation.shift(-3).get(day, np.nan)) < threshold / 2]
    per_year = flagged.groupby(flagged.index.astype(str).str[:4]).size().to_dict()
    worst = flagged.abs().sort_values(ascending=False).index[:3]
    return {"days": int(len(both)), "flagged": int(len(flagged)), "reverted": int(len(reverted)), "perYear": {k: int(v) for k, v in per_year.items()},
            "worst": [f"{day} {deviation[day] * 100:+.2f}%" for day in worst], "flaggedDays": [str(day) for day in flagged.index],
            "residualBpByYear": {year: round(float(sd) * 1e4, 1) for year, sd in residual.groupby(residual.index.astype(str).str[:4]).std().dropna().items()}}


def check_segments_cover(segments: list[dict], dates: list[str]) -> tuple[bool, str]:
    """Segments must cover dates exactly: no gaps, no overlaps, both ends included."""
    if not segments:
        return False, "세그먼트 없음"
    position = {d: i for i, d in enumerate(dates)}
    problems = []
    expected = 0
    for seg in segments:
        start, end = position.get(seg["start"]), position.get(seg["end"])
        if start is None or end is None:
            problems.append(f"거래일 아님 {seg['start']}~{seg['end']}")
            continue
        if start != expected:
            problems.append(f"{seg['start']}에서 빈틈/겹침")
        if end < start:
            problems.append(f"{seg['start']}>{seg['end']}")
        expected = end + 1
    if expected != len(dates):
        problems.append(f"끝 불일치 {segments[-1]['end']} vs {dates[-1]}")
    summary = " | ".join(f"{s['start']}~{s['end']} {s['level']}" for s in segments)
    return not problems, f"{summary}" + (f" 문제: {problems}" if problems else "")


# --- Whole-dataset checks. ---


def _check_calendar(report: Report, dates: list[str], first_date: str, now: dt.datetime) -> None:
    report.add("calendar.first_date", bool(dates) and dates[0] == first_date, f"첫 날 {dates[0] if dates else None}, 기대 {first_date}")
    report.add("calendar.strictly_increasing", all(a < b for a, b in zip(dates, dates[1:])), f"{len(dates)}거래일")
    expected = sessions(dates[0], dates[-1])
    extra, missing = sorted(set(dates) - set(expected)), sorted(set(expected) - set(dates))
    report.add("calendar.matches_nyse_rules", not extra and not missing, f"규칙 대비 추가 {_preview(extra, 5) or 0}, 누락 {_preview(missing, 5) or 0}")
    last_complete = last_complete_session(now)
    report.add("calendar.no_partial_session", dates[-1] <= last_complete, f"마지막 {dates[-1]}, 마지막 완료 거래일 {last_complete}")
    lag = len(sessions(dates[-1], last_complete)) - 1
    report.add("calendar.fresh", lag <= MAX_DATA_LAG_SESSIONS, f"마지막 완료 거래일보다 {lag}거래일 뒤짐 (허용 {MAX_DATA_LAG_SESSIONS})")


def _check_series(report: Report, bundle: Bundle, layout: Layout) -> None:
    dates = bundle.dates
    for series_id, cfg in bundle.registry["series"].items():
        if cfg["kind"] != "etf":
            continue
        raw = bundle.raw[series_id]
        prefix = f"series.{series_id}"
        for name, result in (
            ("duplicates", check_duplicates(raw)),
            ("abnormal_prices", check_abnormal_prices(raw)),
            ("missing_values", check_missing_sessions(raw, dates)),
            ("return_threshold", check_return_threshold(raw, cfg["maxAbsDailyReturn"], dates[0], cfg.get("reviewedLargeReturns", {}))),
            ("adj_vs_dividends", check_adj_vs_dividends(raw)),
            ("non_event_drift", check_non_event_drift(raw)),
            ("split_boundary", check_split_boundaries(raw)),
            ("duplicate_amounts", check_duplicate_amounts(raw)),
            ("flat_close_streak", check_flat_close_streak(raw, cfg["maxFlatCloseStreak"], cfg.get("flatCloseExceptions", {}))),
            ("corrections", _check_corrections(bundle.corrections.get(series_id) or [])),
        ):
            report.add(f"{prefix}.{name}", *result)
        if "suspectUnrecordedDropPct" in cfg or "maxDistributionGapDays" in cfg:
            report.add(
                f"{prefix}.unrecorded_distribution",
                *check_unrecorded_distribution(raw, cfg.get("suspectUnrecordedDropPct"), cfg.get("maxDistributionGapDays"), dates[-1],
                                               cfg.get("maxInteriorGapDays"), cfg.get("regularDistributionsFrom"), cfg.get("distributionGapExceptions", {})),
            )
        if "distributionCadence" in cfg:
            report.add(f"{prefix}.distribution_cadence", *check_distribution_cadence(raw, cfg["distributionCadence"], dates[-1]))
        if "distributionSupplement" in cfg:
            _check_issuer_compare(report, bundle, layout, series_id)
        if "staleNavCheck" in cfg:
            spec = cfg["staleNavCheck"]
            fund = raw[raw["date"] >= dates[0]].set_index("date")["tr_return"]
            report.add(f"xcheck.{series_id}.stale_nav", *check_stale_nav(fund, bundle.raw[spec["reference"]].set_index("date")["tr_return"], spec["minAbsMove"]))


def _check_corrections(results: list[dict]) -> tuple[bool, str]:
    """A correction that no longer matches the source must be reviewed: the feed changed under it."""
    if not results:
        return True, "정정 없음"
    bad = [f"{r['date']} {r['action']}: {r['status']} ({r.get('statusDetail', '')})" for r in results if r["status"] in ("stale", "conflict")]
    done = [f"{r['date']} {r['action']} ${float(r['amount']):g} {r['status']}" for r in results]
    return not bad, f"{_preview(done, 8)}; 재검토 필요 {_preview(bad, 4) or '없음'}"


def _peer_returns(check: dict, bundle: Bundle, layout: Layout) -> tuple[pd.Series, pd.Series] | None:
    a = bundle.raw[check["series"]].set_index("date")
    if check["peer"] in bundle.raw:
        pair = a["tr_return"], bundle.raw[check["peer"]].set_index("date")["tr_return"]
    else:
        # A price series that is not itself a product (GC=F). Both sides step over the sessions the other is missing.
        entry = next((e for entries in bundle.used["series"].values() for e in entries if e["symbol"] == check["peer"]), None)
        if entry is None:
            return None
        level = read_raw(layout.raw_dir, entry["sourceKey"], entry["symbol"])[0].set_index("date")["value"]
        both = pd.DataFrame({"a": a["close"], "b": level}).dropna().sort_index()
        pair = both["a"].pct_change(), both["b"].pct_change()
    first, last = check.get("from", "0000"), check.get("to", "9999")
    return tuple(side[(side.index >= first) & (side.index <= last)] for side in pair)


def _check_peers(report: Report, bundle: Bundle, layout: Layout) -> None:
    for check in bundle.registry.get("peerChecks", []):
        name = f"peer.{check['series']}_{check['peer']}"
        pair = _peer_returns(check, bundle, layout)
        if pair is None:
            report.add(name, True, f"{check['peer']}를 받지 못해 대조하지 못함")
            continue
        a, b = pair
        report.add(name, *check_peer_residuals(a, b, check.get("multiple", 1), check["maxAbsResidual"], check.get("reviewed", {})))
        if "maxYearGrowthGap" in check:
            report.add(f"peer_year.{check['series']}_{check['peer']}", *check_peer_years(a, b, check["maxYearGrowthGap"], check.get("reviewedYears", {})))


def _check_index_tracking(report: Report, bundle: Bundle, layout: Layout) -> None:
    """The closes stay as they are when no better source exists, but a day past the threshold must be on the series' reviewed list.

    So a new bad tick fails while the known noise of the early 2000s, reviewed date by date, does not.
    """
    for series_id, cfg in bundle.registry["series"].items():
        spec = cfg.get("indexCrossCheck")
        if spec is None:
            continue
        name = f"xcheck.{series_id}.index_tracking"
        entry = next((e for e in bundle.used["series"].get(series_id, []) if e["role"] == "index_cross_check"), None)
        if entry is None:
            report.add(name, True, f"{spec['symbol']}를 받지 못해 대조하지 못함")
            continue
        level = read_raw(layout.raw_dir, entry["sourceKey"], entry["symbol"])[0].set_index("date")["value"]
        close = bundle.raw[series_id].set_index("date")["close"]
        found = index_deviation_report(close[close.index >= bundle.dates[0]], level)
        report.index_tracking[series_id] = {"symbol": spec["symbol"], "thresholdPct": INDEX_DEVIATION_THRESHOLD * 100, "flaggedDays": found["flaggedDays"], "perYear": found["perYear"]}
        reviewed = spec.get("reviewedDeviations", {})
        unreviewed = [day for day in found["flaggedDays"] if day not in reviewed]
        noisy = {year: sd for year, sd in found["residualBpByYear"].items() if year in ("2000", "2001", "2002", "2003", "2004", "2008")}
        report.add(name, not unreviewed, (f"{spec['symbol']} 대비 21일 중앙값에서 {INDEX_DEVIATION_THRESHOLD * 100:g}% 초과 {found['flagged']}일 ({found['days']}일 중), "
                                          f"검토 안 된 날 {_preview(unreviewed, 8) or '없음'}, 되돌림 {found['reverted']}일, 연도별 {found['perYear']}, 상위 {found['worst']}, 일간 잔차 표준편차(bp) {noisy}"))


def _check_published(report: Report, bundle: Bundle, layout: Layout, stored: pd.DataFrame) -> None:
    """Issuer-published calendar-year returns and filed fiscal-year distributions. Missing files fail: they are tracked in git."""
    settings = bundle.registry.get("verification", {})
    published_path = layout.verification_dir / "published_returns.json"
    if not published_path.exists():
        report.add("verification.published_returns", False, f"{published_path} 없음")
    else:
        published = json.loads(published_path.read_text(encoding="utf-8"))["assets"]
        returns = stored.set_index("date")
        wanted = [asset for asset in published if asset in returns.columns or asset in bundle.raw]
        report.add("verification.published_returns", True, f"공시 수익률 {wanted or '없음'} 비교 대상")
        for asset in wanted:
            limits = settings.get("publishedOverrides", {}).get(asset, {})
            report.add(
                f"verification.{asset}.published_returns",
                *check_published_returns(_published_series(asset, returns, bundle), published[asset]["returnsPct"], limits.get("yearGrowthGap", settings.get("yearGrowthGap", 0.003)),
                                         limits.get("cumulativeGrowthGap", settings.get("cumulativeGrowthGap", 0.005)), limits.get("exceptions")),
            )
    filed_path = layout.verification_dir / "filed_distributions.json"
    if not filed_path.exists():
        report.add("verification.filed_distributions", False, f"{filed_path} 없음")
    else:
        filed = json.loads(filed_path.read_text(encoding="utf-8"))["assets"]
        shares_as_of = json.loads(filed_path.read_text(encoding="utf-8")).get("sharesAsOf")
        report.add("verification.filed_distributions", True, f"공시 분배금 {sorted(filed) or '없음'} 비교 대상, 주식 기준일 {shares_as_of}")
        for series_id, entry in filed.items():
            if series_id in bundle.raw:
                report.add(f"verification.{series_id}.filed_distributions", *check_filed_distributions(bundle.raw[series_id], {"sharesAsOf": shares_as_of, **entry}))


def _published_series(asset: str, returns: pd.DataFrame, bundle: Bundle) -> pd.Series:
    """What to compare with a calendar-year figure. returns[0] is null by contract, but the year includes that day.

    A series that is only an input (DVY) has no asset column, so its own record is compared.
    """
    raw = bundle.raw[asset].set_index("date")["tr_return"] if asset in bundle.raw else None
    if asset not in returns.columns:
        return raw[raw.index >= bundle.dates[0]]
    series = returns[asset].copy()
    if raw is not None and bundle.dates[0] in raw.index:
        series.loc[bundle.dates[0]] = raw.loc[bundle.dates[0]]
    return series


def _check_issuer_compare(report: Report, bundle: Bundle, layout: Layout, series_id: str) -> None:
    entry = next((e for e in bundle.used["series"].get(series_id, []) if e["role"] == "supplement"), None)
    name = f"series.{series_id}.issuer_distributions"
    if entry is None:
        # Owner decision 2026-11-16: a blocked issuer page must not stop the daily update, so this passes and says so.
        # unrecorded_distribution catches a missing dividend before promotion.
        report.add(name, True, "발행사 분배 공시를 받지 못함: 비교하지 못함")
        return
    issuer = read_raw(layout.raw_dir, entry["sourceKey"], entry["symbol"])[0]
    passed, detail = check_issuer_distributions(bundle.raw[series_id], issuer)
    if entry.get("staleCache"):
        # The same owner decision: today's page did not arrive, so the stored one is compared and the detail says so.
        # Events after the stored page's last publication are counted in the detail, not failed.
        detail = f"이번 갱신에서 발행사 분배 공시를 받지 못함: {str(entry.get('retrievedAt') or '')[:10]} 저장본과 비교; {detail}"
    report.add(name, passed, detail)


def _check_assets(report: Report, bundle: Bundle, layout: Layout, stored: pd.DataFrame, segments_all: pd.DataFrame, distributions: pd.DataFrame) -> None:
    dates = bundle.dates
    position = {d: i for i, d in enumerate(dates)}
    for asset_id, asset in bundle.registry["assets"].items():
        prefix = f"asset.{asset_id}"
        values = stored[asset_id].to_numpy(dtype=float)
        report.add(f"{prefix}.first_return_null", np.isnan(values[0]), f"returns[0] = {values[0]}")
        # dataFrom is the one allowed reason for nulls: the registry says the asset has no history before that date.
        data_from = asset.get("dataFrom", dates[0])
        nulls = [dates[i] for i in range(1, len(values)) if np.isnan(values[i]) and dates[i] > data_from]
        report.add(f"{prefix}.coverage", not nulls, f"{data_from}~{dates[-1]}, null {len(nulls)}일 {_preview(nulls, 8)}".strip())

        segments = segments_all[segments_all["asset"] == asset_id].to_dict("records")
        report.add(f"{prefix}.segments", *check_segments_cover(segments, dates))

        chain = asset["chain"]
        final = chain[-1]
        if final["kind"] == "series":
            first_bar = str(bundle.raw[final["series"]]["date"].min())
            if any(seg.get("level") != "ACTUAL_ETF" for seg in chain) or "dataFrom" in asset:
                report.add(f"{prefix}.actual_from", first_bar == asset["actualFrom"], f"레지스트리 {asset['actualFrom']}, 원본 첫 종가 {first_bar}")
            else:
                report.add(f"{prefix}.actual_from", first_bar <= dates[0] and asset["actualFrom"] == dates[0], f"원본 첫 종가 {first_bar}, 데이터 시작 {dates[0]}")

        mismatches, level_errors, unmatched = 0, [], []
        expected_yields = np.full(len(dates), np.nan)
        for piece in segments:
            start, end = position[piece["start"]], position[piece["end"]]
            spec = next((s for s in chain if _segment_matches(s, piece, chain, dates)), None)
            if spec is None:
                unmatched.append(f"{piece['start']}~{piece['end']}")
                continue
            wanted_level = spec.get("level") or bundle.primary("GOLD")[0].get("level", "OFFICIAL_INDEX")
            if piece["level"] != wanted_level:
                level_errors.append(f"{piece['start']} {piece['level']}(기대 {wanted_level})")
            # Recomputed straight from the inputs, without the chain builder or any price level.
            expected, yields = _independent_segment(spec, bundle)
            slice_ = np.arange(max(start, 1), end + 1)
            both = np.isfinite(expected[slice_]) & np.isfinite(values[slice_])
            mismatches += int((np.abs(expected[slice_][both] - values[slice_][both]) > STORED_TOLERANCE).sum())
            mismatches += int((np.isfinite(expected[slice_]) != np.isfinite(values[slice_])).sum())
            expected_yields[slice_] = yields[slice_]
        report.add(f"{prefix}.splice_by_returns", mismatches == 0 and not unmatched, f"세그먼트별 입력에서 독립 재계산한 수익률과 다른 날 {mismatches}, 짝 없는 세그먼트 {unmatched or '없음'}")
        for piece in segments:
            spec = next((s for s in chain if _segment_matches(s, piece, chain, dates)), None)
            if spec is not None and spec["kind"] == "gold_spot":
                carried = int(bundle.gold_stale[max(position[piece["start"]], 1): position[piece["end"]] + 1].sum())
                stored_days = 0 if pd.isna(piece.get("staleDays")) else int(piece["staleDays"])
                report.add(f"{prefix}.stale_days", carried == stored_days, f"세그먼트 staleDays {stored_days}, 입력에서 다시 센 이월일 {carried}")
        report.add(f"{prefix}.segment_levels", not level_errors, f"등급 불일치 {level_errors or '없음'}")

        zero_days, fake_zero = 0, []
        for piece in segments:
            start, end = position[piece["start"]], position[piece["end"]]
            spec = next((s for s in chain if _segment_matches(s, piece, chain, dates)), None)
            if spec is None or spec["kind"] != "series":
                continue
            raw = bundle.raw[spec["series"]].set_index("date")
            for i in range(max(start, 1), end + 1):
                if values[i] == 0:
                    zero_days += 1
                    # A price move on an ex-date can be exactly offset by the distribution, which is a true 0.
                    paid = raw.at[dates[i], "dividend"] + raw.at[dates[i], "capital_gain"]
                    if paid == 0 and abs(raw.at[dates[i], "pr_return"]) > 1e-9:
                        fake_zero.append(dates[i])
        report.add(f"{prefix}.no_fake_zero", not fake_zero, f"수익률 0인 날 {zero_days}, 그중 가격이 변한 날 {len(fake_zero)} {_preview(fake_zero, 5)}".strip())

        mine = distributions[distributions["asset"] == asset_id]
        tbill_end = next((s["end"] for s in chain if s["kind"] == "tbill"), "")
        # The T-bill segment counts all return as distribution, and DTB3 was slightly negative in 2015 and 2020.
        negative_ok = (mine["date"] <= tbill_end) & (mine["y"] > -1e-4)
        bad = mine[((mine["y"] <= 0) & ~negative_ok) | (mine["y"] == 0) | (mine["y"] > 0.5) | ~mine["date"].isin(dates)]
        price_return = (1 + pd.Series(values, index=dates).reindex(mine["date"]).to_numpy()) / (1 + mine["y"].to_numpy()) - 1
        broken = int((~np.isfinite(price_return) | (price_return <= -1)).sum())
        report.add(f"{prefix}.distributions", bad.empty and broken == 0, f"분배 {len(mine)}건, 범위 이탈 {len(bad)}, 가격수익 이상 {broken}")
        stored_yields = np.full(len(dates), np.nan)
        known = mine["date"].map(position)
        stored_yields[known.dropna().astype(int).to_numpy()] = mine.loc[known.notna(), "y"].to_numpy()
        finite = np.isfinite(expected_yields) & (expected_yields != 0)
        wrong_y = int((np.isfinite(stored_yields) != finite).sum()) + int((np.abs(stored_yields[finite] - expected_yields[finite]) > STORED_TOLERANCE).sum())
        report.add(f"{prefix}.distributions_recompute", wrong_y == 0, f"입력에서 독립 재계산한 분배 수익률과 다른 날 {wrong_y}")


def _independent_segment(spec: dict, bundle: Bundle) -> tuple[np.ndarray, np.ndarray]:
    """Returns and yields of one chain entry from its inputs, written apart from pipeline.proxies on purpose."""
    dates = bundle.dates
    params = bundle.registry["parameters"]
    none = np.full(len(dates), np.nan)
    kind = spec["kind"]
    if kind == "series":
        frame = bundle.raw[spec["series"]].set_index("date").reindex(dates)
        close = frame["close"].to_numpy(dtype=float)
        paid = (frame["dividend"] + frame["capital_gain"]).to_numpy(dtype=float)
        previous = np.concatenate(([np.nan], close[:-1]))
        returns = (close + paid) / previous - 1
        yields = np.where(np.nan_to_num(paid) > 0, paid / close, np.nan)
        return returns, yields
    if kind == "tbill":
        return bundle.tbill, bundle.tbill
    if kind == "qld_synthetic":
        config = params["qldSynthetic"]
        days = config["tradingDaysPerYear"]
        qqq = bundle.raw[config["underlying"]].set_index("date").reindex(dates)
        close = qqq["close"].to_numpy(dtype=float)
        paid = (qqq["dividend"] + qqq["capital_gain"]).to_numpy(dtype=float)
        underlying = (close + paid) / np.concatenate(([np.nan], close[:-1])) - 1
        return (config["leverage"] * (underlying + config["underlyingSpreadPctPerYear"] / 100 / days)
                - config["financingMultiple"] * bundle.tbill - config["expensePctPerYear"] / 100 / days), none
    if kind == "gold_spot":
        config = params["goldSpot"]
        fix = bundle.scalars["GOLD"]
        level = carry_asof(dates, fix, bundle.registry["maxCarrySessions"])["value"].to_numpy().copy()
        level[np.array(dates) > max(fix.dropna().index)] = np.nan
        return np.concatenate(([np.nan], level[1:] / level[:-1] - 1)) - config["feePctPerYear"] / 100 / config["tradingDaysPerYear"], none
    raise ValueError(f"알 수 없는 세그먼트 종류 {kind}")


def _segment_matches(spec: dict, piece: dict, chain: list[dict], dates: list[str]) -> bool:
    """Pair a stored segment with its registry entry by end date (the last entry has no end)."""
    if spec is chain[-1]:
        return piece["end"] == dates[-1]
    return piece["end"] == spec["end"]


def _check_risk_free(report: Report, bundle: Bundle, riskfree: pd.DataFrame) -> None:
    dates, stored = bundle.dates, riskfree["return"].to_numpy(dtype=float)
    nulls = [dates[i] for i in range(1, len(dates)) if np.isnan(stored[i])]
    report.add("riskfree.coverage", not nulls and np.isnan(stored[0]), f"null {len(nulls)}일 {_preview(nulls, 8)}; 소스 {bundle.source_label('TBILL3M')}".strip())
    finite = stored[np.isfinite(stored)]
    if len(finite):
        report.add("riskfree.range", bool(finite.min() > -1e-4 and finite.max() < 1e-2), f"일간 범위 {finite.min():.6%}~{finite.max():.6%}")
    else:
        report.add("riskfree.range", False, "유효한 값 없음")
    # Independent recomputation with an explicit as-of lookup: the rate must be observed through the previous session.
    rate = bundle.scalars["TBILL3M"].dropna().sort_index()
    obs_dates, obs_values = list(rate.index), rate.to_numpy()
    params = bundle.registry["parameters"]["tbill"]
    compared = 0
    wrong = 0
    for t in range(1, len(dates)):
        if np.isnan(stored[t]):
            continue
        compared += 1
        i = bisect.bisect_right(obs_dates, dates[t - 1]) - 1
        if i < 0:
            wrong += 1
            continue
        price = 1 - obs_values[i] / 100 * params["maturityDays"] / params["dayCountBasis"]
        delta = (dt.date.fromisoformat(dates[t]) - dt.date.fromisoformat(dates[t - 1])).days
        if abs((1 / price) ** (delta / params["maturityDays"]) - 1 - stored[t]) > 1e-10:
            wrong += 1
    if compared == 0:
        report.add("riskfree.no_lookahead_recompute", False, "비교 가능한 일수 0일 (검산 불가)")
    else:
        report.add("riskfree.no_lookahead_recompute", wrong == 0, f"전일까지 관측값으로 독립 재계산, 불일치 {wrong}일")


def _check_fx_cpi(report: Report, bundle: Bundle, fx: pd.DataFrame, cpi: pd.DataFrame) -> None:
    dates, values = bundle.dates, fx["usdkrw"].to_numpy(dtype=float)
    nulls = [dates[i] for i in range(len(dates)) if np.isnan(values[i])]
    report.add("fx.coverage", not nulls, f"null {len(nulls)}일 {_preview(nulls, 8)}; 소스 {bundle.source_label('USDKRW')}".strip())
    finite = values[np.isfinite(values)]
    if len(finite):
        report.add("fx.range", bool(finite.min() > 500 and finite.max() < 3000), f"범위 {finite.min():.2f}~{finite.max():.2f}")
    else:
        report.add("fx.range", False, "유효한 값 없음")
    moves = np.abs(values[1:] / values[:-1] - 1)
    if np.isnan(moves).all():
        report.add("fx.continuity", False, "비교할 일간 변동 없음")
    else:
        worst = int(np.nanargmax(moves)) + 1
        report.add("fx.continuity", bool(moves[worst - 1] < 0.20), f"최대 일간 변동 {moves[worst - 1]:.2%} ({dates[worst]})")

    months = cpi["month"].tolist()
    if not months:
        report.add("cpi.missing_months", False, f"CPI 데이터 없음; 소스 {bundle.source_label('CPI')}")
        report.add("cpi.positive", False, "CPI 데이터 없음")
    else:
        expected = pd.period_range(months[0], months[-1], freq="M").astype(str).tolist()
        missing = [m for m in expected if m not in set(months)]
        explained = bundle.registry["series"]["CPI"].get("explainedMissingMonths", {})
        unexplained = [m for m in missing if m not in explained]
        report.add("cpi.missing_months", not unexplained and months[0] == bundle.dates[0][:7], f"{months[0]}~{months[-1]}, 빠진 달 {missing or '없음'}, 설명 없는 달 {unexplained or '없음'}; 소스 {bundle.source_label('CPI')}")
        report.add("cpi.positive", bool((cpi["value"] > 0).all()), f"최저 {cpi['value'].min()}, 최고 {cpi['value'].max()}")
    flags = {e.get("seasonallyAdjusted") for e in bundle.primary("CPI")}
    report.add("cpi.basis_consistent", len(flags) == 1, f"주 소스 계절조정 기준 {sorted(str(f) for f in flags)}; 다른 기준의 지수 수준을 이어 붙이지 않는다")
    if not months:
        report.add("cpi.latest_month", True, "CPI 데이터 없음: 최신월 미평가(보고 전용)")
    else:
        age = (dt.date.fromisoformat(dates[-1][:7] + "-01") - dt.date.fromisoformat(months[-1] + "-01")).days
        report.add("cpi.latest_month", True, f"최신월 {months[-1]}, 데이터 마지막 달까지 {age}일. 이후는 마지막 값 + 경고(CONTRACT 4)")


def _cross_entries(bundle: Bundle, series_id: str, role: str) -> dict | None:
    return next((e for e in bundle.used["series"].get(series_id, []) if e["role"] == role), None)


def _check_gold(report: Report, bundle: Bundle, layout: Layout) -> None:
    primary = bundle.primary("GOLD")
    first = primary[0] if primary else None
    is_mirror = bool(first) and first["adapter"] == "gold_mirror"
    report.add("gold.source", is_mirror, f"사용 소스 {bundle.source_label('GOLD')}; 미러가 아니면 2000-08-29 이전은 null")
    required = bundle.registry["series"]["GOLD"]["requiredThrough"]
    gold = bundle.scalars["GOLD"]
    window = [d for d in bundle.dates if d <= required]
    # returns[0] is null, so the first session is not a carried return (CONTRACT 2), the same count as segment staleDays.
    stale = bundle.gold_stale[1: len(window)]
    longest = current = 0
    for flag in stale:
        current = current + 1 if flag else 0
        longest = max(longest, current)
    report.add("gold.stale_days", longest <= bundle.registry["maxCarrySessions"], f"{window[1]}~{window[-1]} 이월 {int(stale.sum())}일, 최장 연속 {longest}일")
    level = gold.reindex(sorted(set(gold.index) | set(window))).ffill().reindex(window)

    daily = _cross_entries(bundle, "GOLD", "gold_daily")
    if daily is None:
        report.add("gold.cross_check_gc", False, "GC=F를 받지 못해 교차검증 못 함")
    else:
        gc = read_raw(layout.raw_dir, daily["sourceKey"], daily["symbol"])[0].set_index("date")["value"].reindex(window)
        both = pd.DataFrame({"gold": level, "gc": gc}).dropna()
        if both.empty:
            report.add("gold.cross_check_gc", False, f"겹치는 구간 없음 (허용 {GOLD_MONTHLY_TOLERANCE:.0%})")
        else:
            monthly = both.groupby(both.index.str[:7]).last()
            annual = both.groupby(both.index.str[:4]).last()
            month_gap = (monthly["gold"] / monthly["gc"] - 1).abs()
            year_gap = (annual["gold"] / annual["gc"] - 1).abs()
            ok = bool(month_gap.max() <= GOLD_MONTHLY_TOLERANCE and year_gap.max() <= GOLD_MONTHLY_TOLERANCE)
            report.add(
                "gold.cross_check_gc", ok,
                f"{both.index[0]}~{both.index[-1]} {len(both)}일; 월말 괴리 최대 {month_gap.max():.2%} ({month_gap.idxmax()}), 연말 괴리 최대 {year_gap.max():.2%} ({year_gap.idxmax()}), 허용 {GOLD_MONTHLY_TOLERANCE:.0%}",
            )
    reference = _cross_entries(bundle, "GOLD", "gold_monthly")
    if reference is None:
        report.add("gold.cross_check_monthly", True, "월간 참조 자료를 받지 못해 비교하지 못함(GC=F 이전 2000-01~08은 미검증)")
    else:
        monthly_ref = read_raw(layout.raw_dir, reference["sourceKey"], reference["symbol"])[0]
        ref = monthly_ref.assign(month=monthly_ref["date"].str[:7]).set_index("month")["value"]
        observed = gold[(gold.index >= window[0]) & (gold.index <= window[-1])]
        mine = observed.groupby(observed.index.str[:7]).mean()
        joined = pd.DataFrame({"mine": mine, "ref": ref}).dropna()
        if joined.empty:
            report.add("gold.cross_check_monthly", False, f"겹치는 월 없음 (허용 {GOLD_REFERENCE_TOLERANCE:.1%})")
        else:
            gap = (joined["mine"] / joined["ref"] - 1).abs()
            ok = bool(gap.max() <= GOLD_REFERENCE_TOLERANCE)
            report.add("gold.cross_check_monthly", ok, f"월평균 {len(joined)}개월 비교, 괴리 최대 {gap.max():.2%} ({gap.idxmax()}), 허용 {GOLD_REFERENCE_TOLERANCE:.1%}")


def _check_scalar_crosschecks(report: Report, bundle: Bundle, layout: Layout) -> None:
    for series_id, cfg in bundle.registry["series"].items():
        for spec in cfg.get("crossChecks", []):
            if "maxMeanAbsDiff" not in spec:
                continue
            name = f"xcheck.{series_id}.{spec['symbol']}"
            used_symbols = {e["symbol"] for e in bundle.primary(series_id)}
            if spec.get("timingCheck"):
                _check_series_timing(report, bundle, layout, series_id, spec)
            if spec["symbol"] in used_symbols:
                report.add(name, True, f"{spec['symbol']}가 주 소스로 쓰여 대조 대상 없음")
                continue
            entry = next((e for e in bundle.used["series"].get(series_id, []) if e["role"] == "crossCheck" and e["symbol"] == spec["symbol"]), None)
            if entry is None:
                report.add(name, True, f"{spec['symbol']}를 받지 못해 대조하지 못함")
                continue
            other = align_rows(read_raw(layout.raw_dir, entry["sourceKey"], entry["symbol"])[0], entry).set_index("date")["value"]
            mine = bundle.scalars[series_id]
            both = pd.DataFrame({"a": mine, "b": other}).dropna()
            both = both[both.index >= bundle.dates[0]]
            if both.empty:
                report.add(name, False, f"겹치는 구간 없음 (허용 평균 {spec['maxMeanAbsDiff']})")
                continue
            if spec["unit"] == "pct":
                gaps = (both["a"] / both["b"] - 1).abs() * 100
            else:
                gaps = (both["a"] - both["b"]).abs()
            report.add(name, bool(gaps.mean() <= spec["maxMeanAbsDiff"]), f"{len(both)}일 평균 절대차 {gaps.mean():.4f}{spec['unit']}, 최대 {gaps.max():.4f}{spec['unit']} ({gaps.idxmax()}), 허용 평균 {spec['maxMeanAbsDiff']}")


def _check_series_timing(report: Report, bundle: Bundle, layout: Layout, series_id: str, spec: dict) -> None:
    """A level comparison cannot see a one-day offset, so compare daily moves at each lag, after the registry's alignment.

    It fails only while the source supplies published values: a dormant fallback cannot make a number wrong, and it says
    what it measured either way. A run that needs the fallback then fails here instead of publishing a misaligned tail.
    """
    name = f"xcheck.{series_id}.{spec['symbol']}.timing"
    entries = bundle.used["series"].get(series_id, [])
    primaries = [e for e in entries if e["role"] == "primary"]
    entry = next((e for e in entries if e["symbol"] == spec["symbol"] and e["role"] in ("primary", "crossCheck")), None)
    reference = [e for e in primaries if e["symbol"] != spec["symbol"]]
    if entry is None or not reference:
        report.add(name, True, f"{spec['symbol']}와 비교할 기준이 없어 시차를 재지 못함")
        return
    live = entry["role"] == "primary"
    other = align_rows(read_raw(layout.raw_dir, entry["sourceKey"], entry["symbol"])[0], entry).set_index("date")["value"]
    since = (dt.date.fromisoformat(bundle.dates[-1]) - dt.timedelta(days=TIMING_WINDOW_DAYS)).isoformat()
    both = pd.DataFrame({"a": np.log(other), "b": np.log(stitch_scalar(layout, reference))}).dropna()
    moves = both[both.index >= since].diff().dropna()
    if len(moves) < TIMING_MIN_OVERLAP:
        report.add(name, True, f"최근 {TIMING_WINDOW_DAYS}일 안에 겹치는 날 {len(moves)}일뿐이라 시차를 재지 못함, 주 소스 사용 {live}")
        return
    same = moves["a"].corr(moves["b"])
    earlier, later = moves["a"].corr(moves["b"].shift(1)), moves["a"].corr(moves["b"].shift(-1))
    misaligned = max(earlier, later) > same + TIMING_MARGIN
    report.add(name, not (misaligned and live), (f"{len(moves)}일 일간 변화 상관: 당일 {same:.3f}, 기준의 하루 전 {earlier:.3f}, 기준의 하루 뒤 {later:.3f}, 날짜 이동 {entry.get('dateShiftRows', 0)}행, "
                                                 f"주 소스 사용 {live}, 어긋남 {misaligned}" + (". 대체 소스로 쓰기 전에 dateShiftRows를 재검토할 것" if misaligned else "")))


def _check_source_status(report: Report, used: dict, registry: dict) -> None:
    attempts = used.get("attempts", [])
    fred = [a for a in attempts if a["adapter"] == "fred"]
    good = sorted({a["symbol"] for a in fred if a["ok"]})
    bad = sorted({a["symbol"] for a in fred if not a["ok"]})
    report.add("sources.fred_status", True, f"성공 {good or '없음'}, 실패 {bad or '없음'}")
    fallbacks = []
    for series_id, entries in used["series"].items():
        primaries = [e for e in entries if e["role"] == "primary"]
        first_choice = registry["series"].get(series_id, {}).get("sources", [{}])[0].get("symbol")
        if len(primaries) > 1 or any(e.get("staleCache") for e in primaries) or (primaries and primaries[0]["symbol"] != first_choice):
            fallbacks.append(f"{series_id}: {[e['sourceId'] for e in primaries]}")
    report.add("sources.fallbacks", True, f"대체 소스 사용 {fallbacks or '없음'}")


def validate_data(layout: Layout, registry: dict, now: dt.datetime, used: dict | None = None) -> tuple[Report, Bundle]:
    """Every check on the raw cache and normalized files, without looking at the frontend artifacts."""
    report = Report(checked_at=now.astimezone(dt.timezone.utc).isoformat(timespec="seconds"))
    used = used or read_used(layout)
    bundle, trim_note = build_bundle(layout, registry, used)
    report.add("calendar.trim", True, trim_note or "모든 종목이 SPY 마지막 거래일까지 자료 보유")

    normalized = layout.normalized_dir
    stored = pd.read_parquet(normalized / "returns.parquet")
    report.add("normalized.calendar_consistent", stored["date"].tolist() == bundle.dates, f"정규화 {len(stored)}행, 재구성 달력 {len(bundle.dates)}행")
    segments = pd.read_parquet(normalized / "segments.parquet")
    distributions = pd.read_parquet(normalized / "distributions.parquet")
    riskfree = pd.read_parquet(normalized / "riskfree.parquet")
    fx = pd.read_parquet(normalized / "fx.parquet")
    cpi = pd.read_parquet(normalized / "cpi.parquet")

    _check_calendar(report, bundle.dates, registry["firstDate"], now)
    _check_series(report, bundle, layout)
    _check_peers(report, bundle, layout)
    _check_index_tracking(report, bundle, layout)
    _check_assets(report, bundle, layout, stored, segments, distributions)
    _check_published(report, bundle, layout, stored)
    _check_risk_free(report, bundle, riskfree)
    _check_fx_cpi(report, bundle, fx, cpi)
    _check_gold(report, bundle, layout)
    _check_scalar_crosschecks(report, bundle, layout)
    _check_source_status(report, used, registry)
    return report, bundle


def validate_artifacts(layout: Layout, report: Report) -> None:
    """manifest.json and dataset.json against the contract schema and the normalized files."""
    journal = layout.promote_journal_path
    report.add("artifacts.no_interrupted_promote", not journal.exists(), f"{journal} 있음: 승격이 중단되어 파일이 섞여 있을 수 있다. 다음 업데이트가 먼저 복구한다" if journal.exists() else "중단된 승격 없음")
    baseline_files = (layout.history_baseline_path, layout.history_baseline_cpi_path)
    lost = [path.name for path in baseline_files if not path.is_file()]
    report.add("artifacts.history_baseline", not lost, f"이력 기준선 파일 없음 {lost}: 다음 업데이트는 --init-baseline 없이는 멈춘다. 소유자가 새로 시작할지 정한다" if lost else "이력 기준선 파일 2개 있음")
    dataset_path, manifest_path = layout.public_data_dir / "dataset.json", layout.public_data_dir / "manifest.json"
    if not dataset_path.exists() or not manifest_path.exists():
        report.add("artifacts.exist", False, f"{dataset_path} 또는 {manifest_path} 없음")
        return

    def reject_constant(token: str):
        raise ValueError(f"JSON에 {token} 있음")

    dataset = json.loads(dataset_path.read_text(encoding="utf-8"), parse_constant=reject_constant)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"), parse_constant=reject_constant)
    dates = dataset["dates"]
    report.add("artifacts.schema_version", dataset.get("schemaVersion") == 1 and manifest.get("schemaVersion") == 1 and manifest.get("dataMode") == "local", "schemaVersion 1, dataMode local")
    report.add("artifacts.manifest_range", manifest["firstDate"] == dates[0] and manifest["dataThrough"] == dates[-1], f"{manifest['firstDate']}~{manifest['dataThrough']}")

    stored = pd.read_parquet(layout.normalized_dir / "returns.parquet")
    bad_length, bad_first, bad_values, fake_zero = [], [], [], []
    for asset_id, series in dataset["assets"].items():
        returns = series["returns"]
        if len(returns) != len(dates):
            bad_length.append(asset_id)
            continue
        if returns[0] is not None:
            bad_first.append(asset_id)
        source = stored[asset_id].to_numpy(dtype=float)
        for i, value in enumerate(returns):
            if value is None:
                if not np.isnan(source[i]):
                    bad_values.append(f"{asset_id}@{dates[i]}")
            elif np.isnan(source[i]):
                fake_zero.append(f"{asset_id}@{dates[i]}")
            elif abs(value - round(float(source[i]), 8)) > 1e-12:
                bad_values.append(f"{asset_id}@{dates[i]}")
    report.add("artifacts.returns_shape", not bad_length and not bad_first, f"길이 불일치 {bad_length or '없음'}, returns[0] 비null {bad_first or '없음'}")
    report.add("artifacts.null_preserved", not fake_zero, f"정규화 null이 값으로 바뀐 곳 {len(fake_zero)} {_preview(fake_zero, 5)}".strip())
    report.add("artifacts.returns_match_normalized", not bad_values, f"정규화와 다른 값 {len(bad_values)} {_preview(bad_values, 5)}".strip())

    expected_assets = set(manifest["assets"])
    report.add("artifacts.assets_match", expected_assets == set(dataset["assets"]), f"{sorted(expected_assets)}")
    _check_dataset_against_normalized(report, layout, dataset, stored)
    _check_manifest_rebuilt(report, layout, manifest, dates)
    report.add("artifacts.generated_at", dataset.get("generatedAt") == manifest.get("generatedAt"), f"dataset {dataset.get('generatedAt')}, manifest {manifest.get('generatedAt')}")
    # The manifest's list is rewritten after these checks (run.finalize_manifest), so only earlier checks can be required here.
    recorded = {c["name"] for c in manifest["validation"]["checks"]}
    absent = [c["name"] for c in report.checks if not c["name"].startswith("artifacts.") and c["name"] not in recorded]
    report.add("artifacts.manifest_validation", bool(manifest["validation"]["passed"]) and not absent, f"매니페스트 기록 {manifest['validation']['checkedAt']}, 검사 {len(recorded)}건, 빠진 검사 {_preview(absent, 5) or '없음'}")
    for check in manifest["validation"]["checks"]:
        # History is only comparable at update time, so a later validation repeats what the update run found.
        if check["name"].startswith("history.") and check["name"] not in {c["name"] for c in report.checks}:
            report.add(check["name"], check["passed"], f"마지막 업데이트 기록: {check['detail']}")


def _check_manifest_rebuilt(report: Report, layout: Layout, manifest: dict, dates: list[str]) -> None:
    """Everything in the manifest except its validation record is a function of files on disk, so rebuild it and compare."""
    overlap_path, tracking_path = layout.reports_dir / "overlap.json", layout.reports_dir / "index_tracking.json"
    if not overlap_path.exists() or not tracking_path.exists():
        report.add("artifacts.manifest_rebuilt", False, f"{overlap_path} 또는 {tracking_path} 없음")
        return
    overlap = json.loads(overlap_path.read_text(encoding="utf-8"))
    tracking = json.loads(tracking_path.read_text(encoding="utf-8"))
    registry = load_registry(layout.registry_path)
    expected = build_manifest(layout, registry, read_used(layout), overlap, tracking, manifest["validation"], dates, manifest["generatedAt"])
    expected = json.loads(json.dumps(expected, ensure_ascii=False))
    differing = []
    for section in ("assets", "assumptions", "sources", "overlapReports"):
        mine, wanted = manifest.get(section), expected[section]
        if isinstance(wanted, dict):
            differing += [f"{section}.{key}" for key in sorted(set(wanted) | set(mine or {})) if (mine or {}).get(key) != wanted.get(key)]
        elif mine != wanted:
            differing.append(section)
    report.add("artifacts.manifest_rebuilt", not differing, f"파일에서 다시 만든 매니페스트와 다른 곳 {_preview(differing, 8) or '없음'}")
    report.add("artifacts.overlap_matches_report", manifest.get("overlapReports") == overlap, f"매니페스트 overlapReports {len(manifest.get('overlapReports') or [])}건, overlap.json {len(overlap)}건")
    report.add("artifacts.index_tracking_matches", json.loads(json.dumps(report.index_tracking)) == tracking, f"index_tracking.json 시계열 {sorted(tracking) or '없음'}")
    # CONTRACT 3 states this one directly, so it is checked on its own rather than only through the rebuild.
    known = {source["id"] for source in manifest["sources"]}
    dangling = [f"{asset}: {source}" for asset, meta in manifest["assets"].items() for source in meta["dataSources"] if source not in known]
    report.add("artifacts.data_sources_resolve", not dangling, f"sources에 없는 dataSources {_preview(dangling, 6) or '없음'}")


def _check_dataset_against_normalized(report: Report, layout: Layout, dataset: dict, stored: pd.DataFrame) -> None:
    """Every field the engine reads must equal its normalized source, not just the returns."""
    registry = load_registry(layout.registry_path)
    dates = dataset["dates"]
    calendar = pd.read_parquet(layout.normalized_dir / "calendar.parquet")["date"].tolist()
    report.add("artifacts.dates_match_calendar", dates == calendar, f"dataset {len(dates)}일, 정규화 달력 {len(calendar)}일")

    segments_all = pd.read_parquet(layout.normalized_dir / "segments.parquet")
    distributions = pd.read_parquet(layout.normalized_dir / "distributions.parquet")
    position = {d: i for i, d in enumerate(dates)}
    bad_segments, bad_distributions, bad_actual = [], [], []
    for asset_id, series in dataset["assets"].items():
        segments = series["segments"]
        covered, detail = check_segments_cover(segments, dates)
        # note and staleDays too: the notes carry the mirror-license and utilities-era disclosures.
        expected = _segments_for(segments_all[segments_all["asset"] == asset_id])
        if not covered or segments != expected or any(seg.get("level") not in DATA_LEVELS for seg in segments):
            bad_segments.append(f"{asset_id}: {detail[:80]}")
        indexes, yields = series["distributions"]["i"], series["distributions"]["y"]
        in_range = len(indexes) == len(yields) and all(isinstance(i, int) and 0 < i < len(dates) for i in indexes) and all(a < b for a, b in zip(indexes, indexes[1:]))
        rows = distributions[distributions["asset"] == asset_id]
        wanted = {position[d]: round(float(y), 8) + 0.0 for d, y in zip(rows["date"], rows["y"]) if d in position and round(float(y), 8) != 0}
        if not in_range or dict(zip(indexes, yields)) != wanted:
            bad_distributions.append(asset_id)
        if asset_id in registry["assets"] and series["actualFrom"] != registry["assets"][asset_id]["actualFrom"]:
            bad_actual.append(asset_id)
    report.add("artifacts.segments_match", not bad_segments, f"구간·등급·출처·주석·이월일이 정규화와 다른 자산 {bad_segments or '없음'}")
    report.add("artifacts.distributions_match", not bad_distributions, f"분배 인덱스·수익률이 정규화와 다른 자산 {bad_distributions or '없음'}")
    report.add("artifacts.actual_from_match", not bad_actual, f"actualFrom이 레지스트리와 다른 자산 {bad_actual or '없음'}")

    riskfree = pd.read_parquet(layout.normalized_dir / "riskfree.parquet")["return"].to_numpy(dtype=float)
    fx = pd.read_parquet(layout.normalized_dir / "fx.parquet")["usdkrw"].to_numpy(dtype=float)
    cpi = pd.read_parquet(layout.normalized_dir / "cpi.parquet")
    side = pd.read_parquet(layout.normalized_dir / "side_meta.parquet").set_index("key")["value"]

    def differs(values: list, source: np.ndarray, decimals: int) -> int:
        if len(values) != len(source):
            return max(len(values), len(source))
        return sum(1 for v, s in zip(values, source) if (v is None) != bool(np.isnan(s)) or (v is not None and abs(v - round(float(s), decimals)) > 1e-12))

    rf_diff, fx_diff = differs(dataset["riskFree"]["returns"], riskfree, 8), differs(dataset["fx"]["usdkrw"], fx, 4)
    report.add("artifacts.side_lengths", len(dataset["riskFree"]["returns"]) == len(dates) and len(dataset["fx"]["usdkrw"]) == len(dates) and len(dataset["cpi"]["months"]) == len(dataset["cpi"]["values"]), f"riskFree {len(dataset['riskFree']['returns'])}, fx {len(dataset['fx']['usdkrw'])}, cpi {len(dataset['cpi']['months'])}")
    cpi_same = dataset["cpi"]["months"] == cpi["month"].tolist() and dataset["cpi"]["values"] == [float(v) for v in cpi["value"]]
    labels_same = (dataset["riskFree"]["sourceLabel"] == side["riskfree_source_label"] and dataset["fx"]["sourceLabel"] == side["fx_source_label"]
                   and dataset["cpi"]["sourceLabel"] == side["cpi_source_label"] and dataset["cpi"]["seasonallyAdjusted"] == (side["cpi_seasonally_adjusted"] == "true"))
    report.add("artifacts.side_match", rf_diff == 0 and fx_diff == 0 and cpi_same and labels_same, f"정규화와 다른 값: riskFree {rf_diff}, fx {fx_diff}, cpi 동일 {cpi_same}, 라벨 동일 {labels_same}")


def _first_choice_last(used: dict, registry: dict, series_id: str) -> str | None:
    """How far the registry's first-choice source reaches in a build, or None if another source leads it."""
    primaries = [e for e in used["series"].get(series_id, []) if e["role"] == "primary"]
    if not primaries or primaries[0]["symbol"] != registry["series"][series_id]["sources"][0]["symbol"]:
        return None
    return primaries[0]["usedLast"]


def _settled_values(layout: Layout, registry: dict) -> tuple[pd.DataFrame, pd.Series]:
    """Every published series on one frame, with NaN where a value is not final yet, so nothing compares it later.

    Not final: the newest sessions (a fund NAV or a late print can still arrive), and side values carried past their
    first-choice source's last observation or taken from a fallback. Those are replaced as soon as the real value comes.
    """
    normalized = layout.normalized_dir
    used = read_used(layout)
    returns = pd.read_parquet(normalized / "returns.parquet").set_index("date")
    settle = int(registry["historySettleSessions"])
    if settle:
        returns.iloc[-settle:] = np.nan
    days = returns.index.astype(str)
    previous_day = pd.Series(days, index=days).shift(1)
    rate_last, fx_last = _first_choice_last(used, registry, "TBILL3M"), _first_choice_last(used, registry, "USDKRW")
    riskfree = pd.read_parquet(normalized / "riskfree.parquet").set_index("date")["return"].astype(float)
    fx = pd.read_parquet(normalized / "fx.parquet").set_index("date")["usdkrw"].astype(float)
    # r_t uses the rate observed through the previous session (CONTRACT 2).
    returns["riskFree"] = riskfree.where(previous_day <= rate_last, np.nan) if rate_last else np.nan
    returns["fx"] = fx.where(pd.Series(days <= fx_last, index=days), np.nan) if fx_last else np.nan
    cpi = pd.read_parquet(normalized / "cpi.parquet").set_index("month")["value"].astype(float)
    cpi_last = _first_choice_last(used, registry, "CPI")
    cpi_settled = cpi.where(pd.Series(cpi.index.astype(str) <= cpi_last[:7], index=cpi.index), np.nan) if cpi_last else cpi * np.nan
    return returns, cpi_settled


def _unreviewed_changes(column: str, base: pd.Series, new: pd.Series, tolerance: float, relative: bool, reviewed: dict) -> tuple[list[str], list[str], pd.Index]:
    """(all changed days, days no registry entry acknowledges at this exact value, days whose new value is now the reference)."""
    common = base.index.intersection(new.index)
    old_values, new_values = base.loc[common], new.loc[common]
    gap = (new_values / old_values - 1).abs() if relative else (new_values - old_values).abs()
    changed = common[old_values.notna() & (new_values.isna() | (gap > tolerance))]
    entries = reviewed.get(column, {})
    unresolved, acknowledged = [], []
    for day in changed:
        value = new_values.loc[day]
        entry = entries.get(str(day))
        if entry is not None and np.isfinite(value):
            distance = abs(value / entry["value"] - 1) if relative else abs(value - entry["value"])
            if distance <= tolerance:
                acknowledged.append(day)
                continue
        unresolved.append(str(day))
    return [str(day) for day in changed], unresolved, pd.Index(acknowledged, dtype=object)


def _history_detail(moved: dict[str, tuple[list[str], list[str]]], base: pd.DataFrame, new: pd.DataFrame, tolerance: float, suffix: str) -> str:
    """Names what moved, says when the published side looks like the wrong one, and gives the entry that would acknowledge it."""
    if not moved:
        return f"기준선과 비교해 {tolerance:g} 넘게 바뀐 날 없음"
    summary = {column: (len(changed), changed[0]) for column, (changed, _) in moved.items()}
    open_days = {column: open_list for column, (_, open_list) in moved.items() if open_list}
    text = f"기준선과 비교해 {tolerance:g} 넘게 바뀐 날(열: 일수, 첫날) {summary}, 승인 안 된 열 {sorted(open_days) or '없음'}{suffix}"
    zeroes = {column: [day for day in days if base[column].get(day) == 0] for column, days in open_days.items() if column in base}
    zeroes = {column: days for column, days in zeroes.items() if days}
    if zeroes:
        text += f". 게시된 값이 정확히 0인 날 {({k: _preview(v, 5) for k, v in zeroes.items()})}: 게시본이 소스 정체로 틀렸고 새 값이 맞을 수 있다"
    examples = {column: {day: {"value": float(new[column].get(day)), "reason": "검토 내용"} for day in days[:2] if np.isfinite(new[column].get(day, np.nan))} for column, days in list(open_days.items())[:2] if column in new}
    if examples:
        text += f". 검토했다면 레지스트리 reviewedRestatements에 날짜별로 적거나(예 {json.dumps(examples, ensure_ascii=False)}) --accept-restatement"
    return text


def _baseline_gate(report: Report, previous: Layout, init_baseline: bool) -> bool:
    """Records whether a baseline exists as a check, and returns whether the history check may go on.

    The baseline is human-reviewed history that exists only on this machine. Losing it must stop the update, because a
    fresh one written from the stage would reset restatement protection with nobody noticing. Only --init-baseline, which
    the owner decides to pass, may start one, and never over a complete baseline. A lost previous build is no reason to
    stop: it can be rebuilt, and the baseline is what it gets compared against.
    """
    name = "history.baseline_present"
    has_previous = (previous.normalized_dir / "returns.parquet").exists()
    files = (previous.history_baseline_path, previous.history_baseline_cpi_path)
    present = [path.name for path in files if path.exists()]
    missing = [path.name for path in files if not path.exists()]
    if not missing:
        if init_baseline:
            report.add(name, False, f"--init-baseline을 줬지만 기준선이 이미 있음({', '.join(present)}). 온전한 기준선은 이 경로로 바꾸지 않는다. 평소 업데이트에는 이 플래그를 붙이지 않는다")
            return False
        report.add(name, True, "기준선 파일 2개 있음" if has_previous else "기준선 파일 2개 있음. 이전 빌드의 returns.parquet이 없어 기준선과 비교해 다시 만든다")
        return True
    what = f"기준선 {missing} 없음" + ("(이전 빌드는 있음)" if has_previous else ", 이전 빌드의 returns.parquet도 없음")
    if not init_baseline:
        report.add(name, False, f"{what}. 조용히 새 기준선을 쓰지 않고 업데이트를 멈추며 기존 데이터는 그대로 둔다. 새로 시작할지는 소유자가 정한다: 기준선은 사람이 검토한 이력이고 이 Mac에만 있어, 새로 쓰면 그 부분의 이력 보호가 처음부터 다시 시작된다. 시작하기로 했다면 소유자가 --init-baseline으로 실행한다")
        return False
    how = "이전 빌드의 확정값과 비교한 뒤 없는 쪽을 그 값으로 씀" if has_previous else "없는 쪽을 스테이지의 값으로 씀(비교 대상 없음)"
    report.add(name, True, f"--init-baseline으로 승인됨: {what}. {how}" + (f". 남은 파일 {present}의 값은 유지함" if present else ""))
    return True


def check_history(report: Report, previous: Layout, stage: Layout, registry: dict, accept: bool = False, init_baseline: bool = False) -> None:
    """New series against what was reviewed. A source can rewrite the past while staying self-consistent, so nothing else sees it.

    Any change above tolerance needs a person: a registry entry for that date and value, or --accept-restatement. A pure
    split rescale leaves returns unchanged, so it never gets here. The reference is the accumulated baseline, not the
    last run, so changes under the tolerance cannot add up, and a later run cannot launder an earlier one.

    A missing baseline stops here unless --init-baseline is given (see _baseline_gate).
    """
    if not _baseline_gate(report, previous, init_baseline):
        return
    fresh, fresh_cpi = _settled_values(stage, registry)
    old_path = previous.normalized_dir / "returns.parquet"
    has_build, has_base, has_base_cpi = old_path.exists(), previous.history_baseline_path.exists(), previous.history_baseline_cpi_path.exists()
    if not (has_build or has_base or has_base_cpi):
        report.add("history.returns_unchanged", True, "이전 빌드 없음, 비교 생략")
        _write_baseline(stage, fresh, fresh_cpi)
        return
    # A surviving baseline file keeps its reviewed values; only the missing side is derived (the gate required the flag).
    derived = None if has_base and has_base_cpi else _settled_values(previous, registry) if has_build else (fresh, fresh_cpi)
    base = pd.read_parquet(previous.history_baseline_path).set_index("date") if has_base else derived[0]
    base_cpi = pd.read_parquet(previous.history_baseline_cpi_path).set_index("month")["value"] if has_base_cpi else derived[1]
    old_dates = pd.Index(pd.read_parquet(old_path, columns=["date"])["date"]) if has_build else base.index
    new = pd.read_parquet(stage.normalized_dir / "returns.parquet").set_index("date")
    new = new.assign(riskFree=pd.read_parquet(stage.normalized_dir / "riskfree.parquet").set_index("date")["return"], fx=pd.read_parquet(stage.normalized_dir / "fx.parquet").set_index("date")["usdkrw"])
    new_cpi = pd.read_parquet(stage.normalized_dir / "cpi.parquet").set_index("month")["value"]
    suffix = " (--accept-restatement로 승인됨)" if accept else ""
    reviewed = registry.get("reviewedRestatements", {})

    old_last, new_last = str(old_dates[-1]), str(new.index[-1])
    report.add("history.data_through", new_last >= old_last or accept, f"이전 {old_last}, 새 {new_last}{suffix if new_last < old_last else ''}")

    def compare(columns: list[str], tolerance: float, relative: bool = False) -> tuple[dict, dict]:
        moved, adopted = {}, {}
        for column in columns:
            changed, unresolved, acknowledged = _unreviewed_changes(column, base[column], new[column], tolerance, relative, reviewed)
            adopted[column] = changed if accept else [str(day) for day in acknowledged]
            if changed:
                moved[column] = (changed, unresolved)
        return moved, adopted

    assets = [column for column in new.columns.intersection(base.columns) if column not in ("riskFree", "fx")]
    moved_assets, adopted_assets = compare(assets, HISTORY_RETURN_TOLERANCE)
    moved_rf, adopted_rf = compare(["riskFree"], HISTORY_RISKFREE_TOLERANCE)
    moved_fx, adopted_fx = compare(["fx"], HISTORY_FX_TOLERANCE, relative=True)
    for name, moved, tolerance in (("returns", moved_assets, HISTORY_RETURN_TOLERANCE), ("riskfree", moved_rf, HISTORY_RISKFREE_TOLERANCE), ("fx", moved_fx, HISTORY_FX_TOLERANCE)):
        unresolved = any(open_days for _, open_days in moved.values())
        report.add(f"history.{name}_unchanged", not unresolved or accept, _history_detail(moved, base, new, tolerance, suffix if unresolved else ""))

    changed, unresolved, acknowledged = _unreviewed_changes("cpi", base_cpi, new_cpi, HISTORY_CPI_TOLERANCE, True, reviewed)
    moved_cpi = {"cpi": (changed, unresolved)} if changed else {}
    report.add("history.cpi_unchanged", not unresolved or accept, _history_detail(moved_cpi, pd.DataFrame({"cpi": base_cpi}), pd.DataFrame({"cpi": new_cpi}), HISTORY_CPI_TOLERANCE, suffix if unresolved else ""))
    old_cpi_path = previous.normalized_dir / "cpi.parquet"
    old_month = str(pd.read_parquet(old_cpi_path)["month"].iloc[-1]) if old_cpi_path.exists() else str(base_cpi.index[-1])
    new_month = str(new_cpi.index[-1])
    report.add("history.cpi_through", new_month >= old_month or accept, f"최신월 이전 {old_month}, 새 {new_month}{suffix if new_month < old_month else ''}")

    _check_primary_sources(report, previous, stage, registry, accept, suffix)

    old_dist_path = previous.normalized_dir / "distributions.parquet"
    if old_dist_path.exists():
        old_dist = pd.read_parquet(old_dist_path)
        new_dist = pd.read_parquet(stage.normalized_dir / "distributions.parquet")
        common = old_dates.intersection(new.index)
        old_counts = old_dist[old_dist["date"].isin(common)].groupby("asset").size()
        new_counts = new_dist[new_dist["date"].isin(common)].groupby("asset").size()
        lost = {asset: (int(count), int(new_counts.get(asset, 0))) for asset, count in old_counts.items() if new_counts.get(asset, 0) < count}
        report.add("history.distributions_not_lost", not lost or accept, f"겹치는 구간 분배 건수가 줄어든 자산(이전, 새) {lost or '없음'}{suffix if lost else ''}")
    else:
        report.add("history.distributions_not_lost", True, "이전 분배 기록 없음")

    next_base = fresh.copy()
    shared = next_base.index.intersection(base.index)
    for column in next_base.columns.intersection(base.columns):
        kept = base.loc[shared, column]
        kept = kept[kept.notna()].drop(pd.Index({**adopted_assets, **adopted_rf, **adopted_fx}.get(column, []), dtype=object), errors="ignore")
        next_base.loc[kept.index, column] = kept
    next_cpi = fresh_cpi.copy()
    kept = base_cpi.reindex(next_cpi.index)
    kept = kept[kept.notna()].drop(pd.Index(changed if accept else [str(day) for day in acknowledged], dtype=object), errors="ignore")
    next_cpi.loc[kept.index] = kept
    _write_baseline(stage, next_base, next_cpi)


def _write_baseline(stage: Layout, values: pd.DataFrame, cpi: pd.Series) -> None:
    atomic_write_parquet(stage.history_baseline_path, values.rename_axis("date").reset_index())
    atomic_write_parquet(stage.history_baseline_cpi_path, cpi.rename("value").rename_axis("month").reset_index())


def _check_primary_sources(report: Report, previous: Layout, stage: Layout, registry: dict, accept: bool, suffix: str) -> None:
    """Moving a whole series onto a fallback, or covering less with the first choice, is a change someone should see.

    Going back to the first-choice source, or adding a fallback tail after it, is the normal course of things.
    """
    used_path = previous.normalized_dir / "sources_used.json"
    if not used_path.exists():
        report.add("history.primary_sources", True, "이전 소스 기록 없음")
        return
    old_used, new_used = read_used(previous), read_used(stage)
    moved = []
    for series_id, cfg in registry["series"].items():
        old = [e for e in old_used["series"].get(series_id, []) if e["role"] == "primary"]
        new = [e for e in new_used["series"].get(series_id, []) if e["role"] == "primary"]
        if not old or not new:
            continue
        if new[0]["symbol"] != old[0]["symbol"]:
            if new[0]["symbol"] != cfg["sources"][0]["symbol"]:
                moved.append(f"{series_id}: {old[0]['sourceId']} -> {new[0]['sourceId']}")
        elif new[0]["usedLast"] < old[0]["usedLast"]:
            moved.append(f"{series_id}: {new[0]['sourceId']} 끝 {old[0]['usedLast']} -> {new[0]['usedLast']}")
    report.add("history.primary_sources", not moved or accept, f"주 소스가 대체 소스로 옮겨 가거나 짧아진 시계열 {moved or '없음'}{suffix if moved else ''}")


def run_full_validation(layout: Layout, now: dt.datetime | None = None) -> Report:
    now = now or dt.datetime.now(dt.timezone.utc)
    registry = load_registry(layout.registry_path)
    report, _ = validate_data(layout, registry, now)
    validate_artifacts(layout, report)
    return report
