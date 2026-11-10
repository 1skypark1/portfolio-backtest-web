//! Calendar and clock helpers (no chrono): UTC civil dates, KST, New York with US DST rules.

pub const KST_OFFSET_SEC: i64 = 9 * 3600;

pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

pub fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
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

pub fn fmt_date(days: i64) -> String {
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn parse_date(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let y: i64 = s[0..4].parse().ok()?;
    let m: i64 = s[5..7].parse().ok()?;
    let d: i64 = s[8..10].parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let days = days_from_civil(y, m, d);
    (civil_from_days(days) == (y, m, d)).then_some(days)
}

/// RFC 3339 with a fixed offset, millisecond precision.
pub fn fmt_rfc3339(ms: i64, offset_sec: i64) -> String {
    let local = ms.div_euclid(1000) + offset_sec;
    let days = local.div_euclid(86400);
    let sod = local.rem_euclid(86400);
    let (y, mo, d) = civil_from_days(days);
    let sign = if offset_sec < 0 { '-' } else { '+' };
    let oa = offset_sec.abs();
    let tz = if offset_sec == 0 {
        "Z".to_string()
    } else {
        format!("{sign}{:02}:{:02}", oa / 3600, oa % 3600 / 60)
    };
    format!(
        "{y:04}-{mo:02}-{d:02}T{:02}:{:02}:{:02}.{:03}{tz}",
        sod / 3600,
        sod % 3600 / 60,
        sod % 60,
        ms.rem_euclid(1000)
    )
}

pub fn fmt_kst(ms: i64) -> String {
    fmt_rfc3339(ms, KST_OFFSET_SEC)
}

/// Parses "YYYY-MM-DDTHH:MM:SS[.fff](Z|+hh:mm|-hh:mm)" to UTC ms.
pub fn parse_rfc3339(s: &str) -> Option<i64> {
    if s.len() < 20 || !s.is_ascii() || s.as_bytes()[10] != b'T' {
        return None;
    }
    let days = parse_date(&s[..10])?;
    let (h, mi, se): (i64, i64, i64) = (
        s[11..13].parse().ok()?,
        s[14..16].parse().ok()?,
        s[17..19].parse().ok()?,
    );
    let mut rest = &s[19..];
    let mut frac_ms = 0;
    if let Some(r) = rest.strip_prefix('.') {
        let n = r.bytes().take_while(u8::is_ascii_digit).count();
        let mut f = r[..n].to_string();
        f.truncate(3);
        while f.len() < 3 {
            f.push('0');
        }
        frac_ms = f.parse().ok()?;
        rest = &r[n..];
    }
    let off = if rest == "Z" {
        0
    } else if rest.len() == 6 && (rest.starts_with('+') || rest.starts_with('-')) {
        let v = rest[1..3].parse::<i64>().ok()? * 3600 + rest[4..6].parse::<i64>().ok()? * 60;
        if rest.starts_with('-') { -v } else { v }
    } else {
        return None;
    };
    Some((days * 86400 + h * 3600 + mi * 60 + se - off) * 1000 + frac_ms)
}

/// IMF-fixdate for the HTTP `Date` header.
pub fn fmt_http_date(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86400);
    let sod = secs.rem_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    const WD: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MO: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    format!(
        "{}, {d:02} {} {y:04} {:02}:{:02}:{:02} GMT",
        WD[weekday(days) as usize],
        MO[(m - 1) as usize],
        sod / 3600,
        sod % 3600 / 60,
        sod % 60
    )
}

fn nth_sunday(y: i64, m: i64, n: i64) -> i64 {
    let first = days_from_civil(y, m, 1);
    let to_sun = (7 - weekday(first)) % 7;
    first + to_sun + (n - 1) * 7
}

/// New York UTC offset in seconds at the given instant (US DST: 2nd Sunday of March 07:00Z to 1st Sunday of November 06:00Z).
pub fn ny_offset_sec(utc_ms: i64) -> i64 {
    let secs = utc_ms.div_euclid(1000);
    let (y, _, _) = civil_from_days(secs.div_euclid(86400));
    let start = nth_sunday(y, 3, 2) * 86400 + 7 * 3600;
    let end = nth_sunday(y, 11, 1) * 86400 + 6 * 3600;
    if secs >= start && secs < end {
        -4 * 3600
    } else {
        -5 * 3600
    }
}

/// New York civil date (days since epoch) of an instant.
pub fn ny_days(utc_ms: i64) -> i64 {
    (utc_ms.div_euclid(1000) + ny_offset_sec(utc_ms)).div_euclid(86400)
}

/// Korean civil date (days since epoch) of an instant (KST is UTC+9 all year).
pub fn kst_days(utc_ms: i64) -> i64 {
    (utc_ms.div_euclid(1000) + 9 * 3600).div_euclid(86400)
}

/// UTC ms of a New York local wall time on a civil day.
pub fn ny_local_to_utc_ms(days: i64, hour: i64, min: i64) -> i64 {
    let guess = (days * 86400 + hour * 3600 + min * 60) * 1000;
    let off = ny_offset_sec(guess + 5 * 3600 * 1000);
    guess - off * 1000
}

pub fn is_weekday(days: i64) -> bool {
    !matches!(weekday(days), 0 | 6)
}

pub fn prev_weekday(mut days: i64) -> i64 {
    loop {
        days -= 1;
        if is_weekday(days) {
            return days;
        }
    }
}

pub fn next_weekday(mut days: i64) -> i64 {
    loop {
        days += 1;
        if is_weekday(days) {
            return days;
        }
    }
}

/// Percent-decoding for URL paths and query strings (`+` stays a plus: clients may send an unencoded `+09:00`).
pub fn pct_decode(s: &str) -> String {
    decode(s, false)
}

/// Form-body decoding (`+` is a space).
pub fn form_decode(s: &str) -> String {
    decode(s, true)
}

fn decode(s: &str, plus_space: bool) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' if plus_space => out.push(b' '),
            b'%' => match s
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
            {
                Some(v) => {
                    out.push(v);
                    i += 2;
                }
                None => out.push(b'%'),
            },
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dates_and_zones() {
        let d = parse_date("2026-11-05").unwrap();
        assert_eq!(weekday(d), 4); // Thursday
        assert_eq!(fmt_date(d), "2026-11-05");
        // 2026-11-05 is EST (DST ended 2026-11-01): 09:30 ET = 14:30Z.
        assert_eq!(
            fmt_rfc3339(ny_local_to_utc_ms(d, 9, 30), 0),
            "2026-11-05T14:30:00.000Z"
        );
        // 2026-07-01 is EDT: 09:30 ET = 13:30Z.
        let j = parse_date("2026-07-01").unwrap();
        assert_eq!(
            fmt_rfc3339(ny_local_to_utc_ms(j, 9, 30), 0),
            "2026-07-01T13:30:00.000Z"
        );
        assert_eq!(
            fmt_kst(ny_local_to_utc_ms(d, 16, 0)),
            "2026-11-06T06:00:00.000+09:00"
        );
        let t = parse_rfc3339("2026-11-06T06:00:00.000+09:00").unwrap();
        assert_eq!(t, ny_local_to_utc_ms(d, 16, 0));
        assert_eq!(
            fmt_http_date(parse_rfc3339("2026-11-05T17:00:00Z").unwrap()),
            "Thu, 05 Nov 2026 17:00:00 GMT"
        );
        assert_eq!(
            fmt_date(prev_weekday(parse_date("2026-11-09").unwrap())),
            "2026-11-06"
        );
    }
    #[test]
    fn pct() {
        assert_eq!(pct_decode("a%2Cb+c%"), "a,b+c%");
        assert_eq!(form_decode("a+b%2B"), "a b+");
        assert_eq!(pct_decode("%a\u{e9}"), "%a\u{e9}");
    }
}
