//! UTC timestamps and New York trading dates as plain values (section 8.3). No clock is read here.

use serde::de::{self, Deserializer};
use serde::{Deserialize, Serialize, Serializer};
use std::fmt;

/// Milliseconds since the Unix epoch. Serialises as RFC 3339 UTC with milliseconds (`2000-01-03T14:30:00.000Z`).
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Default)]
pub struct Millis(pub i64);

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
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

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29
            } else {
                28
            }
        }
    }
}

fn num(s: &str, len: usize) -> Option<i64> {
    if s.len() != len || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

impl Millis {
    pub fn parse(s: &str) -> Option<Millis> {
        let b = s.as_bytes();
        if b.len() != 24
            || b[4] != b'-'
            || b[7] != b'-'
            || b[10] != b'T'
            || b[13] != b':'
            || b[16] != b':'
            || b[19] != b'.'
            || b[23] != b'Z'
        {
            return None;
        }
        let (y, mo, d) = (num(&s[0..4], 4)?, num(&s[5..7], 2)?, num(&s[8..10], 2)?);
        let (h, mi, se, ms) = (
            num(&s[11..13], 2)?,
            num(&s[14..16], 2)?,
            num(&s[17..19], 2)?,
            num(&s[20..23], 3)?,
        );
        if !(1..=12).contains(&mo)
            || d < 1
            || d > days_in_month(y, mo)
            || h > 23
            || mi > 59
            || se > 59
        {
            return None;
        }
        Some(Millis(
            ((days_from_civil(y, mo, d) * 24 + h) * 60 + mi) * 60_000 + se * 1000 + ms,
        ))
    }

    pub fn plus_secs(self, s: i64) -> Millis {
        Millis(self.0 + s * 1000)
    }

    pub fn minus_secs(self, s: i64) -> Millis {
        Millis(self.0 - s * 1000)
    }
}

impl fmt::Display for Millis {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let days = self.0.div_euclid(86_400_000);
        let rem = self.0.rem_euclid(86_400_000);
        let (y, m, d) = civil_from_days(days);
        write!(
            f,
            "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
            rem / 3_600_000,
            rem / 60_000 % 60,
            rem / 1000 % 60,
            rem % 1000
        )
    }
}

impl Serialize for Millis {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Millis {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        Millis::parse(&s)
            .ok_or_else(|| de::Error::custom("not an RFC 3339 UTC timestamp with milliseconds"))
    }
}

/// A New York trading date `YYYY-MM-DD` (section 8.3). Ordered by calendar.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct TradingDate {
    y: u16,
    m: u8,
    d: u8,
}

impl TradingDate {
    pub fn parse(s: &str) -> Option<TradingDate> {
        let b = s.as_bytes();
        if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
            return None;
        }
        let (y, m, d) = (num(&s[0..4], 4)?, num(&s[5..7], 2)?, num(&s[8..10], 2)?);
        if !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
            return None;
        }
        Some(TradingDate {
            y: y as u16,
            m: m as u8,
            d: d as u8,
        })
    }
}

impl fmt::Display for TradingDate {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:04}-{:02}-{:02}", self.y, self.m, self.d)
    }
}

impl Serialize for TradingDate {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for TradingDate {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        TradingDate::parse(&s).ok_or_else(|| de::Error::custom("not a YYYY-MM-DD date"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_instants() {
        assert_eq!(Millis::parse("1970-01-01T00:00:00.000Z"), Some(Millis(0)));
        let m = Millis::parse("2000-01-03T14:30:00.123Z").unwrap();
        assert_eq!(m.to_string(), "2000-01-03T14:30:00.123Z");
        assert_eq!(
            Millis::parse("2024-02-29T00:00:00.000Z")
                .unwrap()
                .to_string(),
            "2024-02-29T00:00:00.000Z"
        );
        assert_eq!(Millis(-1).to_string(), "1969-12-31T23:59:59.999Z");
    }

    #[test]
    fn refuses_malformed() {
        for s in [
            "2000-01-03T14:30:00Z",
            "2000-01-03 14:30:00.000Z",
            "2001-02-29T00:00:00.000Z",
            "2000-13-01T00:00:00.000Z",
            "2000-01-03T24:00:00.000Z",
            "2000-01-03T14:30:00.000+00:00",
        ] {
            assert!(Millis::parse(s).is_none(), "{s}");
        }
        assert!(TradingDate::parse("2023-02-29").is_none());
        assert!(TradingDate::parse("2023-2-9").is_none());
        assert!(
            TradingDate::parse("2023-02-28").unwrap() < TradingDate::parse("2023-03-01").unwrap()
        );
    }

    #[test]
    fn roundtrip_many() {
        let mut t = -5_000_000_000_000i64;
        while t < 8_000_000_000_000 {
            let s = Millis(t).to_string();
            assert_eq!(Millis::parse(&s), Some(Millis(t)), "{s}");
            t += 123_456_789_011;
        }
    }
}
