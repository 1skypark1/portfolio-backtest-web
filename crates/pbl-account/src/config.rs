//! Settings the plan depends on (P1: a plan is a function of target, snapshot, config and `ruleVersion`).

use crate::money::Decimal;
use serde::{Deserialize, Serialize};

/// Bumped whenever a rule in P2-P10 changes what a plan contains.
pub const RULE_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Caps {
    pub max_legs: u32,
    pub max_notional_usd: Decimal,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub rule_version: u32,
    pub max_quote_age_sec: u32,
    pub max_spread_sec: u32,
    pub max_reconcile_age_sec: u32,
    pub list_grace_sec: u32,
    /// Minutes before the regular close at which `cutoffAt` falls (P3).
    pub lead_min: u32,
    pub slip_bp: u32,
    /// Brokerage fee as parts per million of the notional (A15: the broker's rate is a fraction, 0.00015 is 150).
    pub fee_rate_ppm: u32,
    /// Left out of the buying power before any buy is sized (P6).
    pub fee_reserve_usd: Decimal,
    pub drift_bp: u32,
    pub caps: Caps,
}

impl Default for Config {
    fn default() -> Config {
        Config {
            rule_version: RULE_VERSION,
            max_quote_age_sec: 60,
            max_spread_sec: 20,
            max_reconcile_age_sec: 600,
            list_grace_sec: 120,
            lead_min: 60,
            slip_bp: 100,
            fee_rate_ppm: 150,
            fee_reserve_usd: Decimal::ZERO,
            drift_bp: 50,
            caps: Caps {
                max_legs: 10,
                max_notional_usd: Decimal::from_units(50_000),
            },
        }
    }
}

impl Config {
    /// Fractional rates stay bounded so every product in the plan arithmetic fits `i128`.
    pub fn is_valid(&self) -> bool {
        self.rule_version == RULE_VERSION
            && self.slip_bp <= 10_000
            && self.fee_rate_ppm <= 1_000_000
            && self.drift_bp <= 10_000
            && self.lead_min <= 600
            && self.max_quote_age_sec > 0
            && self.max_spread_sec > 0
            && !self.fee_reserve_usd.micros().is_negative()
            && self.caps.max_legs > 0
            && self.caps.max_notional_usd.is_positive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_is_valid_and_roundtrips() {
        let c = Config::default();
        assert!(c.is_valid());
        let s = serde_json::to_string(&c).unwrap();
        assert_eq!(serde_json::from_str::<Config>(&s).unwrap(), c);
        assert!(serde_json::from_str::<Config>(&s.replace("slipBp", "slipBps")).is_err());
    }

    #[test]
    fn rejects_out_of_range() {
        let c = Config {
            slip_bp: 10_001,
            ..Config::default()
        };
        assert!(!c.is_valid());
    }
}
