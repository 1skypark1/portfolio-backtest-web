//! Where a rebalance lands and how much has to move to get there (docs/CONTRACT.md section 4).

/// Share of the portfolio below which a "rebalance" moved nothing and is not an event (해석 확정 8).
pub const TRADE_EPSILON: f64 = 1e-10;

/// Post-trade weights of a rebalance. `breached` is the set of assets outside the band at the decision close, or `None`
/// for a full restore. A partial rebalance sets the breached assets to their targets and shares what is left, in
/// proportion to the weight each other asset holds on the execution day (to their targets if they hold nothing).
pub fn post_trade_weights(
    target: &[f64],
    pre_weights: &[f64],
    breached: Option<&[bool]>,
) -> Vec<f64> {
    let Some(breached) = breached else {
        return target.to_vec();
    };
    let count = breached.iter().filter(|b| **b).count();
    if count == 0 || count == target.len() {
        return target.to_vec();
    }
    let mut target_breached = 0.0;
    let mut held_other = 0.0;
    let mut target_other = 0.0;
    for a in 0..target.len() {
        if breached[a] {
            target_breached += target[a];
        } else {
            held_other += pre_weights[a];
            target_other += target[a];
        }
    }
    let remainder = 1.0 - target_breached;
    (0..target.len())
        .map(|a| {
            if breached[a] {
                target[a]
            } else if held_other > 0.0 {
                pre_weights[a] / held_other * remainder
            } else {
                target[a] / target_other * remainder
            }
        })
        .collect()
}

/// The amount to trade in each asset to hold `weights` of a portfolio worth `value` after the trade: positive buys,
/// negative sells. `value` is the portfolio value after costs and tax in the backtest, the plain total when no cost is
/// counted.
pub fn trade_amounts(value: f64, holdings: &[f64], weights: &[f64]) -> Vec<f64> {
    (0..holdings.len())
        .map(|a| weights[a] * value - holdings[a])
        .collect()
}

/// The gross amount that has to move to take `holdings` (worth `total`) to `weights`: the sum of the absolute gaps.
pub fn drift(total: f64, holdings: &[f64], weights: &[f64]) -> f64 {
    (0..holdings.len())
        .map(|a| (weights[a] * total - holdings[a]).abs())
        .sum()
}

/// Whether the gap is so small that the check moves (almost) nothing: not an event, no cost.
pub fn moves_nothing(total: f64, holdings: &[f64], weights: &[f64]) -> bool {
    drift(total, holdings, weights) <= TRADE_EPSILON * total
}
