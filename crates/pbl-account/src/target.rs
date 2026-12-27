//! The target (T1) and the integer band decision (P4).

use crate::canon::{self, CanonError, Hash};
use crate::money::div_floor;
use crate::snapshot::is_won_symbol;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetAsset {
    pub symbol: String,
    pub weight_bp: u32,
    /// Absolute weight limits in bp of the portfolio; a missing side falls back to the band around the target (section 4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lower_bp: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Period {
    Monthly,
    Quarterly,
    Semiannual,
    Annual,
}

/// Section 4 `RebalanceRule` in integers (section 8.3 "목표의 `rule`"). Unknown kinds and fields are refused.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Rule {
    None {},
    Calendar {
        period: Period,
    },
    /// `start_month` is `YYYY-MM`.
    Interval {
        months: u32,
        start_month: String,
    },
    Band {
        band_bp: u32,
        policy: Policy,
    },
    Composite {
        band_bp: u32,
        policy: Policy,
    },
}

impl Rule {
    /// The band around the target, for the rules that judge by band.
    pub fn band_bp(&self) -> Option<u32> {
        match self {
            Rule::Band { band_bp, .. } | Rule::Composite { band_bp, .. } => Some(*band_bp),
            _ => None,
        }
    }

    pub fn policy(&self) -> Option<Policy> {
        match self {
            Rule::Band { policy, .. } | Rule::Composite { policy, .. } => Some(*policy),
            _ => None,
        }
    }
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
    /// A Korean symbol: a plan is for the US market, in dollars.
    WonSymbol,
    BadRule,
}

fn valid_month(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 7
        && b[4] == b'-'
        && s[..4].bytes().all(|c| c.is_ascii_digit())
        && matches!(
            &s[5..],
            "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09" | "10" | "11" | "12"
        )
}

fn symbol_ok(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 12
        && s.bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
}

impl Target {
    /// T1, for a target that comes in: well formed, and US symbols only.
    pub fn validate(&self) -> Result<(), TargetError> {
        self.check_form()?;
        if self.has_won_symbol() {
            return Err(TargetError::WonSymbol);
        }
        Ok(())
    }

    /// Whether a Korean symbol is in the target. Only a target recorded before T1 refused them has one; no plan is made for it
    /// (P2).
    pub fn has_won_symbol(&self) -> bool {
        self.assets.iter().any(|a| is_won_symbol(&a.symbol))
    }

    /// The part of T1 that every recorded target meets: weights sum to 10000 bp, every weight positive (a zero-weight asset is
    /// dropped, `pbl-core` requires positive targets), limits ordered around the target.
    pub(crate) fn check_form(&self) -> Result<(), TargetError> {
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
        match &self.rule {
            Rule::Band { band_bp, .. } | Rule::Composite { band_bp, .. } if *band_bp > 10_000 => {
                return Err(TargetError::BadBounds);
            }
            Rule::Interval {
                months,
                start_month,
            } if *months == 0 || !valid_month(start_month) => {
                return Err(TargetError::BadRule);
            }
            _ => {}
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
        (0..self.assets.len())
            .map(|a| self.breached_one(a, values[a], total))
            .collect()
    }

    /// The band decision for one asset holding `value` out of `total`.
    pub fn breached_one(&self, a: usize, value: i128, total: i128) -> bool {
        if total <= 0 {
            return false;
        }
        // A rule without a band judges nothing: no asset is breached.
        let Some(band_bp) = self.rule.band_bp() else {
            return false;
        };
        let x = &self.assets[a];
        let w = value * 10_000; // weight in bp is w / total
        let band = i128::from(band_bp);
        let above = match x.upper_bp {
            Some(u) => w > i128::from(u) * total,
            None => w - i128::from(x.weight_bp) * total > band * total,
        };
        let below = match x.lower_bp {
            Some(l) => w < i128::from(l) * total,
            None => i128::from(x.weight_bp) * total - w > band * total,
        };
        above || below
    }

    /// P10 (f): does moving asset `a` from `before` to `after` push it out of its range? The same formula as
    /// [`Target::breached_one`], except that the lower limit is an amount rounded down to µ, as the destinations are: a
    /// sell that lands exactly on a destination equal to the lower limit stays in range. That allows less than 1 µ. The
    /// upper limit needs no rounding, since a buy ends at or below its rounded-down destination or is judged exactly.
    pub fn pushed_out(&self, a: usize, before: i128, after: i128, total: i128) -> bool {
        if self.breached_one(a, before, total) || !self.breached_one(a, after, total) {
            return false;
        }
        let Some(band_bp) = self.rule.band_bp() else {
            return false;
        };
        let x = &self.assets[a];
        let lower_bp = x
            .lower_bp
            .map_or_else(|| i128::from(x.weight_bp) - i128::from(band_bp), i128::from);
        after != div_floor(lower_bp * total, 10_000)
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
            rule: Rule::Band { band_bp, policy },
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
    fn a_korean_symbol_is_not_a_valid_target_but_is_well_formed() {
        for symbol in ["005930", "0126Z0", "Q530036"] {
            let t = target(&[(symbol, 2000), ("SPY", 8000)], Policy::Full, 500);
            assert_eq!(t.validate(), Err(TargetError::WonSymbol), "{symbol}");
            assert_eq!(t.check_form(), Ok(()));
        }
        assert_eq!(
            target(&[("BRK.B", 2000), ("SPY", 8000)], Policy::Full, 500).validate(),
            Ok(())
        );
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

    /// Exact-boundary test: the weight of asset `a` touches one of its edges exactly (integers, no rounding).
    fn on_an_edge(t: &Target, a: usize, v: i128, total: i128) -> bool {
        let x = &t.assets[a];
        let w = v * 10_000;
        let band = i128::from(t.rule.band_bp().unwrap());
        let up = x
            .upper_bp
            .map_or(i128::from(x.weight_bp) + band, i128::from);
        let lo = x
            .lower_bp
            .map_or(i128::from(x.weight_bp) - band, i128::from);
        w == up * total || w == lo * total
    }

    /// The integer decision agrees with the f64 decision of `pbl-core` everywhere except exactly on an edge, where the
    /// integer rule (touching is not a breach) is the contract and f64 may differ (section 8.5 P4). Small totals make
    /// exact edges frequent, so the exclusion is exercised.
    #[test]
    fn agrees_with_pbl_core_except_exactly_on_an_edge() {
        let mut t = target(
            &[("AAA", 3000), ("BBB", 3000), ("CCC", 4000)],
            Policy::Full,
            300,
        );
        t.assets[1].upper_bp = Some(3500);
        t.assets[2].lower_bp = Some(3600);
        let (mut compared, mut skipped) = (0, 0);
        for a in 0..=40i128 {
            for b in 0..=40i128 {
                for c in 0..=40i128 {
                    let v = [a, b, c];
                    let total: i128 = v.iter().sum();
                    if total == 0 {
                        continue;
                    }
                    let ours = t.breached(&v);
                    for (i, asset) in t.assets.iter().enumerate() {
                        if on_an_edge(&t, i, v[i], total) {
                            skipped += 1;
                            continue;
                        }
                        let w = v[i] as f64 / total as f64;
                        let bounds = AssetBounds {
                            min_pct: asset.lower_bp.map(|b| f64::from(b) / 100.0),
                            max_pct: asset.upper_bp.map(|b| f64::from(b) / 100.0),
                        };
                        let theirs =
                            is_breached(w, f64::from(asset.weight_bp) / 10_000.0, &bounds, 0.03);
                        assert_eq!(ours[i], theirs, "asset {i} values {v:?}");
                        compared += 1;
                    }
                }
            }
        }
        assert!(skipped > 100 && compared > 100_000, "{compared} {skipped}");
    }

    #[test]
    fn rule_shapes_roundtrip_and_refuse_unknowns() {
        for json in [
            r#"{"kind":"none"}"#,
            r#"{"kind":"calendar","period":"quarterly"}"#,
            r#"{"kind":"interval","months":5,"startMonth":"2000-01"}"#,
            r#"{"kind":"band","bandBp":500,"policy":"partial"}"#,
            r#"{"kind":"composite","bandBp":300,"policy":"full"}"#,
        ] {
            let r: Rule = serde_json::from_str(json).unwrap();
            assert_eq!(serde_json::to_string(&r).unwrap(), json);
        }
        for bad in [
            r#"{"kind":"weekly"}"#,
            r#"{"kind":"band","bandBp":500}"#,
            r#"{"kind":"band","bandBp":500,"policy":"full","extra":1}"#,
            r#"{"kind":"none","bandBp":500}"#,
            r#"{"kind":"calendar","period":"daily"}"#,
        ] {
            assert!(serde_json::from_str::<Rule>(bad).is_err(), "{bad}");
        }
        let mut t = target(&[("AAA", 10_000)], Policy::Full, 0);
        t.rule = Rule::Interval {
            months: 0,
            start_month: "2000-01".into(),
        };
        assert_eq!(t.validate(), Err(TargetError::BadRule));
        t.rule = Rule::Interval {
            months: 3,
            start_month: "2000-13".into(),
        };
        assert_eq!(t.validate(), Err(TargetError::BadRule));
        t.rule = Rule::None {};
        assert!(t.validate().is_ok());
        assert_eq!(t.breached(&[100]), vec![false]);
        // optional limits are left out of the JSON when absent
        assert!(
            !serde_json::to_string(&t.assets[0])
                .unwrap()
                .contains("lowerBp")
        );
    }
}
