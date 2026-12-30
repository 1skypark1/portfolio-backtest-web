//! Wall-clock helpers: UTC civil dates, Seoul (fixed +09:00) and New York with the US DST rules (no tz database).
//!
//! The broker reports times in KST and orders by KST day (assumption A9), while the contract keys everything to New York
//! trading days (section 8.3). These helpers move between the two.

use pbl_account::time::{Millis, TradingDate};

pub const KST_OFFSET_MS: i64 = 9 * 3_600_000;
const DAY_MS: i64 = 86_400_000;

pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 0 = Sunday.
pub fn weekday(days: i64) -> i64 {
    (days + 4).rem_euclid(7)
}

/// The day number (days since 1970-01-01) of the `n`-th (1-based) Sunday of a month.
fn nth_sunday(y: i64, m: i64, n: i64) -> i64 {
    let first = days_from_civil(y, m, 1);
    let to_sunday = (7 - weekday(first)) % 7;
    first + to_sunday + (n - 1) * 7
}

/// New York's offset from UTC at a UTC instant: -4 h from the second Sunday of March 02:00 local standard time (07:00 UTC) to
/// the first Sunday of November 02:00 local daylight time (06:00 UTC), else -5 h. The rule of 2007 on.
pub fn ny_offset_ms(utc_ms: i64) -> i64 {
    let (y, _, _) = civil_from_days(utc_ms.div_euclid(DAY_MS));
    let start = nth_sunday(y, 3, 2) * DAY_MS + 7 * 3_600_000;
    let end = nth_sunday(y, 11, 1) * DAY_MS + 6 * 3_600_000;
    if utc_ms >= start && utc_ms < end {
        -4 * 3_600_000
    } else {
        -5 * 3_600_000
    }
}

/// The New York civil date of an instant, as a trading-date value (whether it is a trading day is the calendar's call).
pub fn ny_date(at: Millis) -> TradingDate {
    let local = at.0 + ny_offset_ms(at.0);
    let (y, m, d) = civil_from_days(local.div_euclid(DAY_MS));
    TradingDate::parse(&format!("{y:04}-{m:02}-{d:02}")).expect("valid civil date")
}

/// The Seoul civil date `YYYY-MM-DD` of an instant (the broker's `from`/`to` order filters, assumption A9).
pub fn kst_date_string(at: Millis) -> String {
    let local = at.0 + KST_OFFSET_MS;
    let (y, m, d) = civil_from_days(local.div_euclid(DAY_MS));
    format!("{y:04}-{m:02}-{d:02}")
}

/// The instant of a New York wall time on a trading date (`hour` < 24; a time in the hour the clocks skip or repeat is not asked
/// for here).
pub fn ny_wall(d: TradingDate, hour: i64, min: i64) -> Millis {
    let local = day_number(d) * DAY_MS + hour * 3_600_000 + min * 60_000;
    // Probe with EST (UTC-5) so hours before the 02:00 DST switch get the pre-switch offset and later hours get the post-switch offset.
    let offset = ny_offset_ms(local + 5 * 3_600_000);
    Millis(local - offset)
}

/// Day number of a trading date.
pub fn day_number(d: TradingDate) -> i64 {
    let s = d.to_string();
    days_from_civil(
        s[0..4].parse().unwrap_or(1970),
        s[5..7].parse().unwrap_or(1),
        s[8..10].parse().unwrap_or(1),
    )
}

pub fn date_of_day(days: i64) -> TradingDate {
    let (y, m, d) = civil_from_days(days);
    TradingDate::parse(&format!("{y:04}-{m:02}-{d:02}")).expect("valid civil date")
}

/// `(year, month)` of a trading date.
pub fn year_month(d: TradingDate) -> (i64, i64) {
    let s = d.to_string();
    (
        s[0..4].parse().unwrap_or(1970),
        s[5..7].parse().unwrap_or(1),
    )
}

/// `YYYY-MM` to a month count on one scale (`year × 12 + month - 1`).
pub fn month_index_of(year_month: &str) -> Option<i64> {
    let b = year_month.as_bytes();
    if b.len() != 7 || b[4] != b'-' {
        return None;
    }
    let y: i64 = year_month[0..4].parse().ok()?;
    let m: i64 = year_month[5..7].parse().ok()?;
    (1..=12).contains(&m).then_some(y * 12 + m - 1)
}

/// RFC 3339 with `Z` or a `±hh:mm` offset and optional fraction, as the broker writes times, to a UTC instant.
pub fn parse_rfc3339(s: &str) -> Option<Millis> {
    if !s.is_ascii() || s.len() < 20 || s.as_bytes()[10] != b'T' {
        return None;
    }
    let num = |a: usize, b: usize| -> Option<i64> {
        let t = s.get(a..b)?;
        t.bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| t.parse().ok())?
    };
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    let (h, mi, sec) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    if s.as_bytes()[4] != b'-'
        || s.as_bytes()[7] != b'-'
        || s.as_bytes()[13] != b':'
        || s.as_bytes()[16] != b':'
        || !(1..=12).contains(&mo)
        || !(1..=31).contains(&d)
        || h > 23
        || mi > 59
        || sec > 59
    {
        return None;
    }
    let mut i = 19;
    let mut frac_ms = 0;
    if s.as_bytes()[i] == b'.' {
        let start = i + 1;
        let mut end = start;
        while end < s.len() && s.as_bytes()[end].is_ascii_digit() {
            end += 1;
        }
        if end == start {
            return None;
        }
        let digits = &s[start..end];
        let mut ms = String::from(&digits[..digits.len().min(3)]);
        while ms.len() < 3 {
            ms.push('0');
        }
        frac_ms = ms.parse::<i64>().ok()?;
        i = end;
    }
    let offset_ms = match s.get(i..)? {
        "Z" => 0,
        tz if tz.len() == 6 && (tz.starts_with('+') || tz.starts_with('-')) && &tz[3..4] == ":" => {
            if !tz[1..3].bytes().all(|c| c.is_ascii_digit())
                || !tz[4..6].bytes().all(|c| c.is_ascii_digit())
            {
                return None;
            }
            let oh: i64 = tz[1..3].parse().ok()?;
            let om: i64 = tz[4..6].parse().ok()?;
            if oh > 23 || om > 59 {
                return None;
            }
            let sign = if tz.starts_with('-') { -1 } else { 1 };
            sign * (oh * 3_600_000 + om * 60_000)
        }
        _ => return None,
    };
    let days = days_from_civil(y, mo, d);
    if civil_from_days(days) != (y, mo, d) {
        return None;
    }
    Some(Millis(
        days * DAY_MS + h * 3_600_000 + mi * 60_000 + sec * 1000 + frac_ms - offset_ms,
    ))
}

/// Weekdays (Mon–Fri) strictly between two day numbers, inclusive of `from`, exclusive of `to`.
pub fn weekdays_between(from: i64, to: i64) -> u32 {
    (from..to)
        .filter(|d| (1..=5).contains(&weekday(*d)))
        .count() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(s: &str) -> Millis {
        parse_rfc3339(s).unwrap()
    }

    #[test]
    fn dst_boundaries_2026() {
        // 2026: DST starts Sunday March 8 and ends Sunday November 1.
        assert_eq!(
            ny_offset_ms(ms("2026-03-08T06:59:59.000Z").0),
            -5 * 3_600_000
        );
        assert_eq!(
            ny_offset_ms(ms("2026-03-08T07:00:00.000Z").0),
            -4 * 3_600_000
        );
        assert_eq!(
            ny_offset_ms(ms("2026-11-01T05:59:59.000Z").0),
            -4 * 3_600_000
        );
        assert_eq!(
            ny_offset_ms(ms("2026-11-01T06:00:00.000Z").0),
            -5 * 3_600_000
        );
    }

    #[test]
    fn ny_date_changes_at_local_midnight() {
        assert_eq!(
            ny_date(ms("2026-11-05T03:59:59.000Z")).to_string(),
            "2026-11-04"
        );
        assert_eq!(
            ny_date(ms("2026-11-05T05:00:00.000Z")).to_string(),
            "2026-11-05"
        );
        // summer: midnight is 04:00 UTC
        assert_eq!(
            ny_date(ms("2026-07-01T03:59:59.000Z")).to_string(),
            "2026-06-30"
        );
        assert_eq!(
            ny_date(ms("2026-07-01T04:00:00.000Z")).to_string(),
            "2026-07-01"
        );
    }

    #[test]
    fn kst_date_is_nine_hours_ahead() {
        assert_eq!(
            kst_date_string(ms("2026-11-05T14:59:59.000Z")),
            "2026-11-05"
        );
        assert_eq!(
            kst_date_string(ms("2026-11-05T15:00:00.000Z")),
            "2026-11-06"
        );
    }

    #[test]
    fn rfc3339_offsets_and_fractions() {
        assert_eq!(
            ms("2026-11-05T23:30:00+09:00"),
            ms("2026-11-05T14:30:00.000Z")
        );
        assert_eq!(ms("2026-11-05T14:30:00.5Z").0 % 1000, 500);
        assert_eq!(ms("2026-11-05T14:30:00.123456Z").0 % 1000, 123);
        assert!(parse_rfc3339("2026-02-30T00:00:00Z").is_none());
        assert!(parse_rfc3339("2026-11-05 14:30:00Z").is_none());
        assert!(parse_rfc3339("2026-11-05T14:30:00").is_none());
        assert!(parse_rfc3339("garbage").is_none());
        // malformed or out-of-range timezone offsets
        assert!(parse_rfc3339("2026-11-05T14:30:00++5:00").is_none());
        assert!(parse_rfc3339("2026-11-05T14:30:00+-5:00").is_none());
        assert!(parse_rfc3339("2026-11-05T14:30:00+05:-1").is_none());
        assert!(parse_rfc3339("2026-11-05T14:30:00+24:00").is_none());
        assert!(parse_rfc3339("2026-11-05T14:30:00+00:60").is_none());
    }

    #[test]
    fn ny_wall_uses_the_offset_at_that_hour_on_dst_days() {
        let spring = TradingDate::parse("2027-03-14").unwrap();
        assert_eq!(ny_wall(spring, 0, 30), ms("2027-03-14T05:30:00.000Z"));
        assert_eq!(ny_wall(spring, 12, 0), ms("2027-03-14T16:00:00.000Z"));
        let fall = TradingDate::parse("2027-11-07").unwrap();
        assert_eq!(ny_wall(fall, 0, 30), ms("2027-11-07T04:30:00.000Z"));
        assert_eq!(ny_wall(fall, 12, 0), ms("2027-11-07T17:00:00.000Z"));
    }

    #[test]
    fn day_numbers_roundtrip() {
        let d = TradingDate::parse("2026-11-06").unwrap();
        assert_eq!(date_of_day(day_number(d)), d);
        assert_eq!(weekday(day_number(d)), 5); // Friday
        assert_eq!(month_index_of("2026-11"), Some(2026 * 12 + 10));
        assert_eq!(month_index_of("2026-13"), None);
    }

    #[test]
    fn weekdays_count() {
        let a = day_number(TradingDate::parse("2026-11-02").unwrap()); // Monday
        let b = day_number(TradingDate::parse("2026-11-09").unwrap());
        assert_eq!(weekdays_between(a, b), 5);
    }
}
