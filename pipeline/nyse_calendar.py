"""Rule-based NYSE sessions. SPY defines the dataset calendar; this checks it and finds the last complete session."""
from __future__ import annotations

import datetime as dt
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")
# A session counts as complete this long after the 16:00 close, so that a live bar is never kept.
COMPLETE_AFTER = dt.time(16, 30)

SPECIAL_CLOSURES = {
    dt.date(2001, 9, 11), dt.date(2001, 9, 12), dt.date(2001, 9, 13), dt.date(2001, 9, 14),  # September 11
    dt.date(2004, 6, 11),  # Reagan
    dt.date(2007, 1, 2),  # Ford
    dt.date(2012, 10, 29), dt.date(2012, 10, 30),  # Sandy
    dt.date(2018, 12, 5),  # G. H. W. Bush
    dt.date(2025, 1, 9),  # Carter
}


def _easter(year: int) -> dt.date:
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month, day = divmod(h + l - 7 * m + 114, 31)
    return dt.date(year, month, day + 1)


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> dt.date:
    first = dt.date(year, month, 1)
    return first + dt.timedelta(days=(weekday - first.weekday()) % 7 + 7 * (n - 1))


def _last_weekday(year: int, month: int, weekday: int) -> dt.date:
    next_month = dt.date(year + month // 12, month % 12 + 1, 1)
    last = next_month - dt.timedelta(days=1)
    return last - dt.timedelta(days=(last.weekday() - weekday) % 7)


def _observed(day: dt.date) -> dt.date:
    if day.weekday() == 5:
        return day - dt.timedelta(days=1)
    if day.weekday() == 6:
        return day + dt.timedelta(days=1)
    return day


def nyse_holidays(year: int) -> set[dt.date]:
    days = {
        _nth_weekday(year, 1, 0, 3),  # MLK
        _nth_weekday(year, 2, 0, 3),  # Washington
        _easter(year) - dt.timedelta(days=2),  # Good Friday
        _last_weekday(year, 5, 0),  # Memorial
        _observed(dt.date(year, 7, 4)),
        _nth_weekday(year, 9, 0, 1),  # Labor
        _nth_weekday(year, 11, 3, 4),  # Thanksgiving
        _observed(dt.date(year, 12, 25)),
    }
    if year >= 2022:
        days.add(_observed(dt.date(year, 6, 19)))
    new_year = dt.date(year, 1, 1)
    # NYSE does not observe New Year's Day on the preceding Friday when it falls on a Saturday.
    if new_year.weekday() != 5:
        days.add(_observed(new_year))
    return days


def is_session(day: dt.date) -> bool:
    return day.weekday() < 5 and day not in SPECIAL_CLOSURES and day not in nyse_holidays(day.year)


def sessions(start: str, end: str) -> list[str]:
    day, last = dt.date.fromisoformat(start), dt.date.fromisoformat(end)
    out = []
    while day <= last:
        if is_session(day):
            out.append(day.isoformat())
        day += dt.timedelta(days=1)
    return out


def last_complete_session(now: dt.datetime | None = None) -> str:
    """Latest session whose close has passed. The in-progress US session is never complete."""
    now = now or dt.datetime.now(dt.timezone.utc)
    et = now.astimezone(NY)
    day = et.date()
    if not (is_session(day) and et.time() >= COMPLETE_AFTER):
        day -= dt.timedelta(days=1)
        while not is_session(day):
            day -= dt.timedelta(days=1)
    return day.isoformat()
