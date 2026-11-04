//! Calendar arithmetic on `YYYY-MM-DD` strings and UTC day numbers. No clock, no time zone, no `Date`: every day is a
//! count of days since 1970-01-01 in the proleptic Gregorian calendar (docs/CONTRACT.md section 4, "금지").

/// Days since 1970-01-01 (Howard Hinnant's `days_from_civil`).
pub fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn digits(bytes: &[u8]) -> Option<i64> {
    let mut value = 0i64;
    for &b in bytes {
        if !b.is_ascii_digit() {
            return None;
        }
        value = value * 10 + i64::from(b - b'0');
    }
    Some(value)
}

/// `(year, month, day)` of a real calendar date written exactly `YYYY-MM-DD`; `None` for anything else, including
/// impossible days such as `2021-02-30` (string order would otherwise place them between real days).
pub fn parse_date(text: &str) -> Option<(i64, i64, i64)> {
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year = digits(&bytes[0..4])?;
    let month = digits(&bytes[5..7])?;
    let day = digits(&bytes[8..10])?;
    if !(1..=12).contains(&month) || day < 1 {
        return None;
    }
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let length = days_from_civil(next_year, next_month, 1) - days_from_civil(year, month, 1);
    if day > length {
        return None;
    }
    Some((year, month, day))
}

pub fn is_calendar_date(text: &str) -> bool {
    parse_date(text).is_some()
}

/// A real `YYYY-MM`.
pub fn is_calendar_month(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() != 7 || bytes[4] != b'-' {
        return false;
    }
    matches!((digits(&bytes[0..4]), digits(&bytes[5..7])), (Some(_), Some(m)) if (1..=12).contains(&m))
}

/// Day number of a date that is already known to be valid. Returns 0 for malformed text (never reached after validation).
pub fn day_number(text: &str) -> i64 {
    parse_date(text).map_or(0, |(y, m, d)| days_from_civil(y, m, d))
}

/// `year * 12 + (month - 1)`, from the first seven characters (`YYYY-MM`).
pub fn month_index(text: &str) -> i64 {
    let bytes = text.as_bytes();
    if bytes.len() < 7 {
        return 0;
    }
    match (digits(&bytes[0..4]), digits(&bytes[5..7])) {
        (Some(y), Some(m)) => y * 12 + m - 1,
        _ => 0,
    }
}

/// The calendar month (1 to 12) of a `YYYY-MM...` string.
pub fn month_number(text: &str) -> i64 {
    month_index(text).rem_euclid(12) + 1
}

pub fn month_label(index: i64) -> String {
    let year = index.div_euclid(12);
    let month = index.rem_euclid(12) + 1;
    format!("{year:04}-{month:02}")
}

/// First index with `dates[i] >= date`, or `dates.len()`.
pub fn lower_bound(dates: &[String], date: &str) -> usize {
    dates.partition_point(|d| d.as_str() < date)
}

/// First index with `dates[i] > date`, or `dates.len()`.
pub fn upper_bound(dates: &[String], date: &str) -> usize {
    dates.partition_point(|d| d.as_str() <= date)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn day_numbers_match_known_dates() {
        assert_eq!(day_number("1970-01-01"), 0);
        assert_eq!(day_number("1970-01-02"), 1);
        assert_eq!(day_number("2000-01-03"), 10_959);
        assert_eq!(
            day_number("2000-03-01") - day_number("2000-02-28"),
            2,
            "2000 is a leap year"
        );
        assert_eq!(
            day_number("1900-03-01") - day_number("1900-02-28"),
            1,
            "1900 is not"
        );
        assert_eq!(day_number("1969-12-31"), -1);
        assert_eq!(day_number("2026-11-05") - day_number("2026-11-04"), 1);
        assert_eq!(day_number("2021-01-01") - day_number("2020-01-01"), 366);
    }

    #[test]
    fn dates_must_be_real_and_exactly_formatted() {
        assert!(is_calendar_date("2024-02-29"));
        assert!(!is_calendar_date("2023-02-29"));
        assert!(!is_calendar_date("2021-02-30"));
        assert!(!is_calendar_date("2021-13-01"));
        assert!(!is_calendar_date("2021-00-10"));
        assert!(!is_calendar_date("2021-1-10"));
        assert!(!is_calendar_date("2021-01-1"));
        assert!(!is_calendar_date("20210110"));
        assert!(!is_calendar_date("2021-01-10 "));
        assert!(!is_calendar_date("+021-01-10"));
        assert!(!is_calendar_date(""));
        assert!(is_calendar_month("2025-10"));
        assert!(!is_calendar_month("2025-13"));
        assert!(!is_calendar_month("2025-1"));
        assert!(!is_calendar_month("2025-10-01"));
    }

    #[test]
    fn month_indices_and_labels_round_trip() {
        assert_eq!(month_index("2000-01-03"), 24_000);
        assert_eq!(month_label(month_index("2025-10-31")), "2025-10");
        assert_eq!(month_number("2025-10-31"), 10);
        assert_eq!(month_number("2025-12-31"), 12);
        assert_eq!(month_number("2026-01-02"), 1);
        assert_eq!(month_label(month_index("0099-03-01")), "0099-03");
    }

    #[test]
    fn bounds_search_a_sorted_calendar() {
        let dates: Vec<String> = ["2020-01-02", "2020-01-03", "2020-01-07"]
            .iter()
            .map(|d| d.to_string())
            .collect();
        assert_eq!(lower_bound(&dates, "2020-01-03"), 1);
        assert_eq!(upper_bound(&dates, "2020-01-03"), 2);
        assert_eq!(lower_bound(&dates, "2020-01-04"), 2);
        assert_eq!(upper_bound(&dates, "2020-01-04"), 2);
        assert_eq!(lower_bound(&dates, "1999-01-01"), 0);
        assert_eq!(upper_bound(&dates, "2030-01-01"), 3);
    }
}
