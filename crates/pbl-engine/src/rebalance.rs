//! Rebalancing arithmetic: the post-trade value that pays its own costs and tax, and the target weights of a
//! full or partial rebalance (docs/CONTRACT.md section 4).

/// Share of the portfolio below which a "rebalance" moved nothing and is not an event (해석 확정 8).
pub const TRADE_EPSILON: f64 = 1e-10;

/// The residual `V - cost(v) - tax(v) - v` of the post-trade equation. Strictly decreasing in `v` while
/// `cost_rate + tax_rate < 1`, so it has exactly one root.
fn residual(
    total: f64,
    holdings: &[f64],
    weights: &[f64],
    gain_ratio: &[f64],
    cost_rate: f64,
    tax_rate: f64,
    v: f64,
) -> f64 {
    let mut traded = 0.0;
    let mut taxable = 0.0;
    for a in 0..holdings.len() {
        let delta = weights[a] * v - holdings[a];
        traded += delta.abs();
        if delta < 0.0 {
            taxable += -delta * gain_ratio[a];
        }
    }
    total - cost_rate * traded - tax_rate * taxable - v
}

/// Solves `V' = V - c * sum|w_a V' - h_a| - tax(V')` for the value after trading, where the tax is
/// `tax_rate * sum over sold assets of (h_a - w_a V') * gain_ratio_a`. Cost and tax come out of the same sale proceeds,
/// so they sit inside the equation and the portfolio lands exactly on the post-trade weights `w`.
///
/// `holdings` are the asset positions before the trade (cash, if any, is part of `total` and is swept into the
/// positions), `weights` the post-trade weights (summing to 1) and `gain_ratio_a = max(0, 1 - basis_a / h_a)`.
/// The root is bracketed in `[0, total]` and found by bisection, then refined by solving the linear piece it sits on.
pub fn solve_post_trade_value(
    total: f64,
    holdings: &[f64],
    weights: &[f64],
    gain_ratio: &[f64],
    cost_rate: f64,
    tax_rate: f64,
) -> f64 {
    if cost_rate == 0.0 && tax_rate == 0.0 {
        return total;
    }
    let f = |v: f64| residual(total, holdings, weights, gain_ratio, cost_rate, tax_rate, v);
    let mut low = 0.0;
    let mut high = total;
    for _ in 0..200 {
        let mid = 0.5 * (low + high);
        if mid <= low || mid >= high {
            break;
        }
        if f(mid) > 0.0 {
            low = mid;
        } else {
            high = mid;
        }
    }
    let bisected = 0.5 * (low + high);

    // On the linear piece around the root every |.| and every sale flag is fixed, so the equation is
    // v * (1 + c * sum(s_a w_a) - t * sum_sold(w_a g_a)) = V + c * sum(s_a h_a) - t * sum_sold(h_a g_a).
    let mut slope = 1.0;
    let mut constant = total;
    for a in 0..holdings.len() {
        let delta = weights[a] * bisected - holdings[a];
        let sign = if delta < 0.0 { -1.0 } else { 1.0 };
        slope += cost_rate * sign * weights[a];
        constant += cost_rate * sign * holdings[a];
        if delta < 0.0 {
            slope -= tax_rate * weights[a] * gain_ratio[a];
            constant -= tax_rate * holdings[a] * gain_ratio[a];
        }
    }
    let linear = constant / slope;
    if linear.is_finite() && f(linear).abs() <= f(bisected).abs() {
        linear
    } else {
        bisected
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_cost_keeps_the_total() {
        let v = solve_post_trade_value(100.0, &[70.0, 30.0], &[0.5, 0.5], &[0.0, 0.0], 0.0, 0.0);
        assert_eq!(v, 100.0);
    }

    #[test]
    fn cost_is_solved_on_the_post_trade_value_not_the_pre_trade_value() {
        // Hold 70/30, go to 20/80, c = 1%: sells 70 - 0.2 V', buys 0.8 V' - 30, traded = 40 + 0.6 V'.
        // V' = 100 - 0.01 * (40 + 0.6 V') => V' * 1.006 = 99.6.
        let c = 0.01;
        let v = solve_post_trade_value(100.0, &[70.0, 30.0], &[0.2, 0.8], &[0.0, 0.0], c, 0.0);
        assert!((v - 99.6 / 1.006).abs() < 1e-12, "{v}");
        // The first-order shortcut 100 - c * drift(100) = 99.0 is a different number.
        assert!((v - 99.0).abs() > 1e-3);
    }

    #[test]
    fn tax_comes_out_of_the_same_sale() {
        // One asset is sold down to 50%; its whole position is a 50% gain, tax 20%.
        let t = 0.2;
        let h = [80.0, 20.0];
        let g = [0.5, 0.0];
        let w = [0.5, 0.5];
        let v = solve_post_trade_value(100.0, &h, &w, &g, 0.0, t);
        // V' = 100 - t * (80 - 0.5 V') * 0.5 = 100 - 8 + 0.05 V' => V' = 92 / 0.95.
        assert!((v - 92.0 / 0.95).abs() < 1e-12, "{v}");
    }

    #[test]
    fn partial_weights_share_the_remainder_by_held_weight() {
        let target = [0.4, 0.3, 0.3];
        let pre = [0.55, 0.30, 0.15];
        let weights = post_trade_weights(&target, &pre, Some(&[true, false, false]));
        assert!((weights[0] - 0.4).abs() < 1e-15);
        assert!((weights[1] - 0.3 / 0.45 * 0.6).abs() < 1e-15);
        assert!((weights[2] - 0.15 / 0.45 * 0.6).abs() < 1e-15);
        assert!((weights.iter().sum::<f64>() - 1.0).abs() < 1e-15);
        assert_eq!(post_trade_weights(&target, &pre, None), target.to_vec());
        assert_eq!(
            post_trade_weights(&target, &pre, Some(&[true, true, true])),
            target.to_vec()
        );
        // Nothing held outside the breached set: fall back to the targets.
        let from_zero = post_trade_weights(&target, &[1.0, 0.0, 0.0], Some(&[true, false, false]));
        assert!((from_zero[1] - 0.3).abs() < 1e-15 && (from_zero[2] - 0.3).abs() < 1e-15);
    }
}
