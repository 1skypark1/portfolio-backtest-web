//! Exact decimal amounts (section 8.3: money is a decimal string, never a float).

use serde::de::{self, Deserializer};
use serde::{Deserialize, Serialize, Serializer};
use std::fmt;

/// Fractional digits kept. A price or amount with more digits is refused, not rounded.
pub const SCALE_DIGITS: u32 = 6;
pub const SCALE: i128 = 1_000_000;
/// Largest magnitude accepted (1e12 units). The plan arithmetic multiplies a few of these together in `i128`; the bound
/// keeps every product below 2^127.
pub const MAX_ABS: i128 = 1_000_000_000_000 * SCALE;

/// A decimal number stored as a count of 1e-6. Serialises as a string such as `"12.5"` (`to_string_min2` gives `"12.50"`).
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Decimal(i128);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecimalError {
    Syntax,
    TooManyDigits,
    OutOfRange,
}

impl fmt::Display for DecimalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            DecimalError::Syntax => "not a decimal string",
            DecimalError::TooManyDigits => "more than 6 fractional digits",
            DecimalError::OutOfRange => "amount out of range",
        })
    }
}

impl Decimal {
    pub const ZERO: Decimal = Decimal(0);

    pub fn from_micros(m: i128) -> Result<Decimal, DecimalError> {
        if m.unsigned_abs() > MAX_ABS as u128 {
            Err(DecimalError::OutOfRange)
        } else {
            Ok(Decimal(m))
        }
    }

    pub fn micros(self) -> i128 {
        self.0
    }

    /// Whole units, no fraction (`from_units(5)` is `5.00`). Caller must stay within `±MAX_ABS / SCALE`.
    pub fn from_units(u: i64) -> Decimal {
        let micros = i128::from(u) * SCALE;
        debug_assert!(micros.unsigned_abs() <= MAX_ABS as u128);
        Decimal(micros)
    }

    pub fn parse(s: &str) -> Result<Decimal, DecimalError> {
        let (neg, body) = match s.strip_prefix('-') {
            Some(rest) => (true, rest),
            None => (false, s),
        };
        let (int_part, frac_part) = match body.split_once('.') {
            Some((i, f)) => (i, f),
            None => (body, ""),
        };
        let digits = |t: &str| t.bytes().all(|b| b.is_ascii_digit());
        if int_part.is_empty() || !digits(int_part) || !digits(frac_part) {
            return Err(DecimalError::Syntax);
        }
        if body.contains('.') && frac_part.is_empty() {
            return Err(DecimalError::Syntax);
        }
        if frac_part.len() > SCALE_DIGITS as usize {
            return Err(DecimalError::TooManyDigits);
        }
        if int_part.len() > 13 {
            return Err(DecimalError::OutOfRange);
        }
        let int_v: i128 = int_part.parse().map_err(|_| DecimalError::Syntax)?;
        let mut frac_v: i128 = if frac_part.is_empty() {
            0
        } else {
            frac_part.parse().map_err(|_| DecimalError::Syntax)?
        };
        for _ in frac_part.len()..SCALE_DIGITS as usize {
            frac_v *= 10;
        }
        let m = int_v * SCALE + frac_v;
        Decimal::from_micros(if neg { -m } else { m })
    }

    pub fn checked_add(self, o: Decimal) -> Option<Decimal> {
        Decimal::from_micros(self.0.checked_add(o.0)?).ok()
    }

    pub fn checked_sub(self, o: Decimal) -> Option<Decimal> {
        Decimal::from_micros(self.0.checked_sub(o.0)?).ok()
    }

    pub fn is_positive(self) -> bool {
        self.0 > 0
    }
}

/// Canonical form (section 8.3): no exponent or `+`, no trailing zero after the point, no point for a whole number, `"0"`
/// for zero, `-` only on negatives. This is the form that is hashed and written to the ledger.
impl fmt::Display for Decimal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let neg = self.0 < 0;
        let abs = self.0.unsigned_abs();
        let int = abs / SCALE as u128;
        let frac = abs % SCALE as u128;
        let sign = if neg { "-" } else { "" };
        if frac == 0 {
            return write!(f, "{sign}{int}");
        }
        let mut fs = format!("{frac:06}");
        while fs.ends_with('0') {
            fs.pop();
        }
        write!(f, "{sign}{int}.{fs}")
    }
}

impl Decimal {
    /// `"12.50"`: at least two fractional digits, for screens and API responses (never for hashing).
    pub fn to_string_min2(self) -> String {
        let neg = self.0 < 0;
        let abs = self.0.unsigned_abs();
        let (int, frac) = (abs / SCALE as u128, abs % SCALE as u128);
        let mut fs = format!("{frac:06}");
        while fs.len() > 2 && fs.ends_with('0') {
            fs.pop();
        }
        format!("{}{int}.{fs}", if neg { "-" } else { "" })
    }

    /// Rounds up to a whole cent (`shortUsd`, section 8.5 P9).
    pub fn ceil_cent(self) -> Result<Decimal, DecimalError> {
        Decimal::from_micros(div_ceil(self.0, 10_000) * 10_000)
    }
}

impl fmt::Debug for Decimal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Decimal({self})")
    }
}

impl Serialize for Decimal {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Decimal {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        Decimal::parse(&s).map_err(de::Error::custom)
    }
}

/// A non-negative decimal fraction with any number of digits, kept in canonical form (the broker's `commissionRate`, which
/// can have more than the six digits of [`Decimal`]). Only [`Rate::ppm_ceil`] computes with it.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Rate(String);

impl Rate {
    pub fn parse(s: &str) -> Option<Rate> {
        let (int_part, frac_part) = s.split_once('.').unwrap_or((s, ""));
        let digits = |t: &str| t.bytes().all(|b| b.is_ascii_digit());
        if int_part.is_empty()
            || !digits(int_part)
            || !digits(frac_part)
            || (s.contains('.') && frac_part.is_empty())
        {
            return None;
        }
        if int_part.len() > 6 || frac_part.len() > 30 {
            return None;
        }
        let int_part = int_part.trim_start_matches('0');
        let int_part = if int_part.is_empty() { "0" } else { int_part };
        let frac_part = frac_part.trim_end_matches('0');
        Some(Rate(if frac_part.is_empty() {
            int_part.to_string()
        } else {
            format!("{int_part}.{frac_part}")
        }))
    }

    /// `ceil(rate × 10⁶)`: the fee rate in parts per million, rounded up (section 8.5 P8).
    pub fn ppm_ceil(&self) -> Option<u64> {
        let (int_part, frac_part) = self.0.split_once('.').unwrap_or((&self.0, ""));
        let int: u64 = int_part.parse().ok()?;
        let mut head = String::from(&frac_part[..frac_part.len().min(6)]);
        while head.len() < 6 {
            head.push('0');
        }
        let rest_nonzero = frac_part.len() > 6 && frac_part[6..].bytes().any(|b| b != b'0');
        Some(int * 1_000_000 + head.parse::<u64>().ok()? + u64::from(rest_nonzero))
    }
}

impl fmt::Display for Rate {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl fmt::Debug for Rate {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Rate({})", self.0)
    }
}

impl Serialize for Rate {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for Rate {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        Rate::parse(&s).ok_or_else(|| de::Error::custom("not a non-negative decimal"))
    }
}

/// Floor division for an `i128` pair with a positive divisor.
pub fn div_floor(n: i128, d: i128) -> i128 {
    debug_assert!(d > 0);
    n.div_euclid(d)
}

/// Ceiling division with a positive divisor.
pub fn div_ceil(n: i128, d: i128) -> i128 {
    debug_assert!(d > 0);
    -((-n).div_euclid(d))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_prints() {
        assert_eq!(Decimal::parse("10").unwrap().micros(), 10_000_000);
        for (input, canonical) in [
            ("0.01", "0.01"),
            ("12.5", "12.5"),
            ("12.50", "12.5"),
            ("10.00", "10"),
            ("12.123456", "12.123456"),
            ("-3.1", "-3.1"),
            ("-3.10", "-3.1"),
            ("-0", "0"),
            ("0.000001", "0.000001"),
        ] {
            assert_eq!(
                Decimal::parse(input).unwrap().to_string(),
                canonical,
                "{input}"
            );
        }
        assert_eq!(Decimal::ZERO.to_string(), "0");
        assert_eq!(Decimal::parse("12.5").unwrap().to_string_min2(), "12.50");
        assert_eq!(Decimal::parse("-3").unwrap().to_string_min2(), "-3.00");
        assert_eq!(
            Decimal::parse("1.234567").unwrap().to_string_min2(),
            "1.234567"
        );
    }

    #[test]
    fn refuses_bad_input() {
        for s in [
            "", ".5", "5.", "1e3", "+1", "1,5", " 1", "--1", "1.2.3", "NaN",
        ] {
            assert_eq!(Decimal::parse(s), Err(DecimalError::Syntax), "{s:?}");
        }
        assert_eq!(
            Decimal::parse("0.1234567"),
            Err(DecimalError::TooManyDigits)
        );
        assert_eq!(
            Decimal::parse("99999999999999"),
            Err(DecimalError::OutOfRange)
        );
    }

    #[test]
    fn rate_is_canonical_and_rounds_up_to_ppm() {
        for (input, canonical, ppm) in [
            ("0.00015", "0.00015", 150),
            ("0.000150", "0.00015", 150),
            ("0.0001001", "0.0001001", 101),
            ("0.0001000001", "0.0001000001", 101),
            ("0.0000001", "0.0000001", 1),
            ("0", "0", 0),
            ("00.5", "0.5", 500_000),
            ("1", "1", 1_000_000),
        ] {
            let r = Rate::parse(input).unwrap();
            assert_eq!(r.to_string(), canonical, "{input}");
            assert_eq!(r.ppm_ceil(), Some(ppm), "{input}");
        }
        for bad in ["", "-0.1", "abc", "1e-4", ".5", "5.", "1,5", "0.1.2"] {
            assert!(Rate::parse(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn ceil_cent_rounds_up() {
        assert_eq!(
            Decimal::parse("172.740905")
                .unwrap()
                .ceil_cent()
                .unwrap()
                .to_string(),
            "172.75"
        );
        assert_eq!(
            Decimal::parse("172.74")
                .unwrap()
                .ceil_cent()
                .unwrap()
                .to_string(),
            "172.74"
        );
        assert_eq!(Decimal::ZERO.ceil_cent().unwrap(), Decimal::ZERO);
    }

    #[test]
    fn floor_and_ceil_handle_negatives() {
        assert_eq!(div_floor(-7, 2), -4);
        assert_eq!(div_ceil(-7, 2), -3);
        assert_eq!(div_ceil(7, 2), 4);
        assert_eq!(div_floor(7, 2), 3);
    }

    #[test]
    fn serde_roundtrip_is_a_string() {
        let v: Decimal = serde_json::from_str("\"9.5\"").unwrap();
        assert_eq!(serde_json::to_string(&v).unwrap(), "\"9.5\"");
        assert!(serde_json::from_str::<Decimal>("9.5").is_err());
    }

    #[test]
    fn from_micros_rejects_i128_min_without_panicking() {
        assert_eq!(
            Decimal::from_micros(i128::MIN),
            Err(DecimalError::OutOfRange)
        );
    }
}
