//! Tiny fixed-point decimal (6 fractional digits) for synthetic prices and quantities.

use std::fmt;

const SCALE: i128 = 1_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
pub struct Dec(pub i128);

#[allow(clippy::should_implement_trait)]
impl Dec {
    pub const ZERO: Dec = Dec(0);

    pub fn int(n: i64) -> Dec {
        Dec(n as i128 * SCALE)
    }

    /// Parses "123", "-1.5", "0.000001". Panics on malformed input: the fake is fed by test code, not by clients.
    pub fn parse(s: &str) -> Dec {
        Dec::try_parse(s).unwrap_or_else(|| panic!("bad decimal literal {s:?}"))
    }

    pub fn try_parse(s: &str) -> Option<Dec> {
        let (neg, body) = match s.strip_prefix('-') {
            Some(b) => (true, b),
            None => (false, s),
        };
        let (ip, fp) = body.split_once('.').unwrap_or((body, ""));
        if ip.is_empty()
            || fp.len() > 6
            || !ip.bytes().all(|b| b.is_ascii_digit())
            || !fp.bytes().all(|b| b.is_ascii_digit())
        {
            return None;
        }
        let mut frac = fp.to_string();
        while frac.len() < 6 {
            frac.push('0');
        }
        let v = ip.parse::<i128>().ok()? * SCALE + frac.parse::<i128>().ok()?;
        Some(Dec(if neg { -v } else { v }))
    }

    pub fn add(self, o: Dec) -> Dec {
        Dec(self.0 + o.0)
    }
    pub fn sub(self, o: Dec) -> Dec {
        Dec(self.0 - o.0)
    }
    pub fn mul(self, o: Dec) -> Dec {
        Dec(self.0 * o.0 / SCALE)
    }
    /// self / o with 6 fractional digits (truncated). Zero divisor gives zero.
    pub fn div(self, o: Dec) -> Dec {
        if o.0 == 0 {
            Dec(0)
        } else {
            Dec(self.0 * SCALE / o.0)
        }
    }
    pub fn is_zero(self) -> bool {
        self.0 == 0
    }
    /// Whole-number part (truncated toward zero).
    pub fn trunc_i64(self) -> i64 {
        (self.0 / SCALE) as i64
    }
}

impl fmt::Display for Dec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let neg = self.0 < 0;
        let a = self.0.abs();
        let (i, fr) = (a / SCALE, a % SCALE);
        let mut s = format!("{i}");
        if fr != 0 {
            let t = format!("{fr:06}");
            s.push('.');
            s.push_str(t.trim_end_matches('0'));
        }
        if neg {
            write!(f, "-{s}")
        } else {
            write!(f, "{s}")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trip() {
        for s in ["0", "1", "412.35", "-3.5", "0.000001", "100000"] {
            assert_eq!(Dec::parse(s).to_string(), s);
        }
        assert_eq!(Dec::parse("1.50").to_string(), "1.5");
        assert_eq!(Dec::parse("10").mul(Dec::parse("2.5")).to_string(), "25");
        assert!(Dec::try_parse("1e3").is_none());
        assert!(Dec::try_parse("").is_none());
    }
}
