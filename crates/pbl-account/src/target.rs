//! The target (T1) and the integer band decision (P4).

use crate::canon::{self, CanonError, Hash};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetAsset {
    pub symbol: String,
    pub weight_bp: u32,
    /// Absolute weight limits in bp of the portfolio; a missing side falls back to the band around the target (section 4).
    pub lower_bp: Option<u32>,
    pub upper_bp: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Policy {
    /// Restore every asset to its target.
    Full,
    /// Set the breached assets to target and share what is left among the others in proportion to what they hold.
    Partial,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    pub policy: Policy,
    /// Band around the target in bp, used on a side without a limit.
    pub band_bp: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    /// Ascending by symbol, unique: the order is part of the hash.
    pub assets: Vec<TargetAsset>,
    pub rule: Rule,
    pub cooldown_hours: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TargetError {
    Empty,
    NotSorted,
    ZeroWeight,
    WeightSum,
    BadBounds,
    BadSymbol,
}

fn symbol_ok(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 12
        && s.bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
}

impl Target {
    /// T1: weights sum to 10000 bp, every weight positive (a zero-weight asset is dropped, `pbl-core` requires positive
    /// targets), limits ordered around the target.
    pub fn validate(&self) -> Result<(), TargetError> {
        if self.assets.is_empty() {
            return Err(TargetError::Empty);
        }
        if self.assets.windows(2).any(|w| w[0].symbol >= w[1].symbol) {
            return Err(TargetError::NotSorted);
        }
        let mut sum: u64 = 0;
        for a in &self.assets {
            if !symbol_ok(&a.symbol) {
                return Err(TargetError::BadSymbol);
            }
            if a.weight_bp == 0 {
                return Err(TargetError::ZeroWeight);
            }
            sum += u64::from(a.weight_bp);
            let lo = a.lower_bp.unwrap_or(0);
            let hi = a.upper_bp.unwrap_or(10_000);
            if lo > a.weight_bp || hi < a.weight_bp || hi > 10_000 {
                return Err(TargetError::BadBounds);
            }
        }
        if sum != 10_000 {
            return Err(TargetError::WeightSum);
        }
        if self.rule.band_bp > 10_000 {
            return Err(TargetError::BadBounds);
        }
        Ok(())
    }

    pub fn hash(&self) -> Result<Hash, CanonError> {
        canon::hash_domain(canon::DOMAIN_TARGET, self)
    }

    pub fn index_of(&self, symbol: &str) -> Option<usize> {
        self.assets.iter().position(|a| a.symbol == symbol)
    }

    /// Which assets are outside their band, from asset values (micro-units) at one close. Exact integer comparisons: an
    /// asset is breached when it is strictly above its upper limit (or above target + band without one) or strictly
    /// below its lower limit (or below target − band). With a zero total nothing is breached, as in `pbl-core`.
    pub fn breached(&self, values: &[i128]) -> Vec<bool> {
        self.breached_in(values, values.iter().sum())
    }

    /// Like [`Target::breached`] with an explicit denominator (the total that includes cash in play).
    pub fn breached_in(&self, values: &[i128], total: i128) -> Vec<bool> {
        self.assets
            .iter()
            .zip(values)
            .map(|(a, v)| {
                if total <= 0 {
                    return false;
                }
                let w = v * 10_000; // weight in bp is w / total
                let band = i128::from(self.rule.band_bp);
                let above = match a.upper_bp {
                    Some(u) => w > i128::from(u) * total,
                    None => w - i128::from(a.weight_bp) * total > band * total,
                };
                let below = match a.lower_bp {
                    Some(l) => w < i128::from(l) * total,
                    None => i128::from(a.weight_bp) * total - w > band * total,
                };
                above || below
            })
            .collect()
    }
}

#[cfg(test)]
pub(crate) mod fixtures {
    use super::*;

    pub fn asset(sym: &str, w: u32) -> TargetAsset {
        TargetAsset {
            symbol: sym.into(),
            weight_bp: w,
            lower_bp: None,
            upper_bp: None,
        }
    }

    pub fn target(ws: &[(&str, u32)], policy: Policy, band_bp: u32) -> Target {
        Target {
            assets: ws.iter().map(|(s, w)| asset(s, *w)).collect(),
            rule: Rule { policy, band_bp },
            cooldown_hours: 72,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::*;
    use super::*;
    use pbl_core::band::{AssetBounds, is_breached};

    #[test]
    fn validates_t1() {
        assert!(
            target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500)
                .validate()
                .is_ok()
        );
        assert_eq!(
            target(&[("AAA", 6000), ("BBB", 3999)], Policy::Full, 500).validate(),
            Err(TargetError::WeightSum)
        );
        assert_eq!(
            target(&[("BBB", 5000), ("AAA", 5000)], Policy::Full, 500).validate(),
            Err(TargetError::NotSorted)
        );
        assert_eq!(
            target(&[("AAA", 10000), ("BBB", 0)], Policy::Full, 500).validate(),
            Err(TargetError::ZeroWeight)
        );
        assert_eq!(
            target(&[], Policy::Full, 500).validate(),
            Err(TargetError::Empty)
        );
        let mut t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
        t.assets[0].lower_bp = Some(6000);
        assert_eq!(t.validate(), Err(TargetError::BadBounds));
    }

    #[test]
    fn hash_is_stable_and_field_sensitive() {
        let t = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
        assert_eq!(t.hash().unwrap(), t.clone().hash().unwrap());
        let mut u = t.clone();
        u.cooldown_hours = 73;
        assert_ne!(t.hash().unwrap(), u.hash().unwrap());
    }

    #[test]
    fn boundary_is_not_a_breach() {
        // 5000/5000 target, band 500: 5500 exactly is not breached, 5501 is.
        let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
        assert_eq!(t.breached(&[5500, 4500]), vec![false, false]);
        assert_eq!(t.breached(&[5501, 4499]), vec![true, true]);
        assert_eq!(t.breached(&[0, 0]), vec![false, false]);
    }

    #[test]
    fn limits_replace_the_band_on_their_side() {
        let mut t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
        t.assets[0].upper_bp = Some(7000);
        // 65% is outside the band but under the limit: not breached on the upper side.
        assert_eq!(t.breached(&[6500, 3500]), vec![false, true]);
        assert_eq!(t.breached(&[7100, 2900]), vec![true, true]);
    }

    /// The integer decision agrees with the f64 decision of `pbl-core` away from exact boundaries.
    #[test]
    fn agrees_with_pbl_core_off_the_boundary() {
        let t = {
            let mut t = target(
                &[("AAA", 3000), ("BBB", 3000), ("CCC", 4000)],
                Policy::Full,
                300,
            );
            t.assets[1].upper_bp = Some(3500);
            t.assets[2].lower_bp = Some(3600);
            t
        };
        let mut x: u64 = 0x1234_5678_9abc_def1;
        for _ in 0..2000 {
            let mut v = [0i128; 3];
            for s in &mut v {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                *s = i128::from(x % 1_000_000 + 1);
            }
            let total: i128 = v.iter().sum();
            let ours = t.breached(&v);
            for (i, a) in t.assets.iter().enumerate() {
                let w = v[i] as f64 / total as f64;
                let edge = |bp: u32| (w - f64::from(bp) / 10_000.0).abs() < 1e-9;
                let near = edge(a.weight_bp + 300)
                    || edge(a.weight_bp.saturating_sub(300))
                    || a.upper_bp.is_some_and(edge)
                    || a.lower_bp.is_some_and(edge);
                if near {
                    continue;
                }
                let b = AssetBounds {
                    min_pct: a.lower_bp.map(|b| f64::from(b) / 100.0),
                    max_pct: a.upper_bp.map(|b| f64::from(b) / 100.0),
                };
                let theirs = is_breached(w, f64::from(a.weight_bp) / 10_000.0, &b, 0.03);
                assert_eq!(ours[i], theirs, "asset {i} values {v:?}");
            }
        }
    }
}
