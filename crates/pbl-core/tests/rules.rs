//! Hand-computed cases for the rules the backtest engine and the live-account side share (docs/CONTRACT.md section 4).
//! The numbers come from the contract text, not from the engine's output.

use pbl_core::band::{AssetBounds, breached_assets, is_breached};
use pbl_core::contribution::shortfall_purchases;
use pbl_core::schedule::{calendar_due, composite_check_due, composite_restore_due, interval_due};
use pbl_core::target::{TRADE_EPSILON, drift, moves_nothing, post_trade_weights, trade_amounts};

const NO_BOUNDS: AssetBounds = AssetBounds {
    min_pct: None,
    max_pct: None,
};

fn bounds(min_pct: Option<f64>, max_pct: Option<f64>) -> AssetBounds {
    AssetBounds { min_pct, max_pct }
}

fn close(a: &[f64], b: &[f64]) {
    assert_eq!(a.len(), b.len(), "{a:?} != {b:?}");
    for (x, y) in a.iter().zip(b) {
        assert!((x - y).abs() < 1e-12, "{a:?} != {b:?}");
    }
}

// ---- band decision (section 4, "밴드", interpretation 12) ----

#[test]
fn band_without_limits_is_the_distance_to_the_target() {
    // Binary-exact numbers: 75/100 is 0.75 and 0.75 - 0.5 is exactly 0.25.
    let target = [0.5, 0.5];
    let nb = [NO_BOUNDS, NO_BOUNDS];
    // Touching the band is not a breach (strict `>`).
    assert_eq!(
        breached_assets(&[75.0, 25.0], 100.0, &target, &nb, 0.25),
        vec![false, false]
    );
    // Past it, on both sides: the asset above and the asset below are both outside.
    assert_eq!(
        breached_assets(&[76.0, 24.0], 100.0, &target, &nb, 0.25),
        vec![true, true]
    );
}

#[test]
fn band_weight_denominator_includes_cash() {
    // 20 of the 100 is reinvest-off cash: each asset is 40%, so both sit more than 5 points under 50%.
    let target = [0.5, 0.5];
    let nb = [NO_BOUNDS, NO_BOUNDS];
    assert_eq!(
        breached_assets(&[40.0, 40.0], 100.0, &target, &nb, 0.05),
        vec![true, true]
    );
    // Over the assets alone they would be 50/50 and nothing is outside.
    assert_eq!(
        breached_assets(&[40.0, 40.0], 80.0, &target, &nb, 0.05),
        vec![false, false]
    );
}

#[test]
fn a_limit_replaces_the_band_on_its_own_side_only() {
    let target = 0.5;
    let band = 0.1;
    // Max only: the upper side uses the limit (80% is 30 points over but under a 90% cap),
    // the lower side keeps the band (35% is 15 points under).
    let max_only = bounds(None, Some(90.0));
    assert!(!is_breached(0.8, target, &max_only, band));
    assert!(is_breached(0.35, target, &max_only, band));
    assert!(is_breached(0.91, target, &max_only, band));
    // Min only: the lower side uses the limit, the upper side keeps the band.
    let min_only = bounds(Some(40.0), None);
    assert!(!is_breached(0.45, target, &min_only, band));
    assert!(is_breached(0.39, target, &min_only, band));
    assert!(is_breached(0.62, target, &min_only, band));
    assert!(!is_breached(0.55, target, &min_only, band));
    // Standing on the lower limit is inside it too (0.4 is 40.0 / 100.0 bit for bit).
    assert!(!is_breached(0.4, target, &min_only, band));
    // Both: only the limits count.
    let both = bounds(Some(20.0), Some(60.0));
    assert!(!is_breached(0.21, target, &both, band));
    assert!(!is_breached(0.2, target, &both, band));
    assert!(!is_breached(0.6, target, &both, band));
    assert!(is_breached(0.61, target, &both, band));
    assert!(is_breached(0.19, target, &both, band));
}

#[test]
fn a_limit_is_hit_only_when_passed() {
    // 60/100 is the same double as 60.0 / 100.0: standing on the limit is inside it.
    let b = [bounds(None, Some(60.0)), NO_BOUNDS];
    assert_eq!(
        breached_assets(&[60.0, 40.0], 100.0, &[0.5, 0.5], &b, 0.5),
        vec![false, false]
    );
    assert_eq!(
        breached_assets(&[61.0, 39.0], 100.0, &[0.5, 0.5], &b, 0.5),
        vec![true, false]
    );
}

#[test]
fn without_limits_the_two_inequalities_are_the_absolute_distance() {
    // Interpretation 12: `|w - target| > band` and the OR of the two one-sided tests agree bit for bit.
    let band = 0.05;
    for ti in 1..=19 {
        let target = f64::from(ti) / 20.0;
        for wi in 0..=1000 {
            let w = f64::from(wi) / 1000.0;
            let by_distance = (w - target).abs() > band;
            let one_sided = (w - target > band) || (target - w > band);
            assert_eq!(by_distance, one_sided, "w={w} target={target}");
            assert_eq!(
                is_breached(w, target, &NO_BOUNDS, band),
                one_sided,
                "w={w} target={target}"
            );
        }
    }
}

// ---- schedule predicates (section 4, "달력 리밸런싱", "composite") ----

#[test]
fn calendar_runs_on_the_last_trading_day_of_a_period_month() {
    // quarterly: 3, 6, 9, 12; semiannual: 6, 12; annual: 12; monthly: every month.
    assert!(calendar_due(true, 3, 3));
    assert!(calendar_due(true, 12, 3));
    assert!(!calendar_due(true, 4, 3));
    assert!(!calendar_due(false, 3, 3));
    assert!(calendar_due(true, 6, 6));
    assert!(!calendar_due(true, 3, 6));
    assert!(calendar_due(true, 12, 12));
    assert!(!calendar_due(true, 6, 12));
    assert!(calendar_due(true, 7, 1));
}

#[test]
fn interval_counts_months_from_the_start_month() {
    // Start month index 2, every 3 months: 2, 5, 8, ...
    assert!(interval_due(true, 2, 2, 3));
    assert!(interval_due(true, 5, 2, 3));
    assert!(!interval_due(true, 6, 2, 3));
    assert!(!interval_due(false, 5, 2, 3));
}

#[test]
fn composite_checks_month_ends_and_restores_on_the_first_day_of_january_and_july() {
    assert!(composite_check_due(true));
    assert!(!composite_check_due(false));
    assert!(composite_restore_due(true, 1));
    assert!(composite_restore_due(true, 7));
    assert!(!composite_restore_due(true, 2));
    assert!(!composite_restore_due(true, 12));
    assert!(!composite_restore_due(false, 1));
}

// ---- target amount gap ----

#[test]
fn trade_amounts_are_post_trade_target_minus_holding() {
    // 70/30 to 50/50 on 100: sell 20, buy 20.
    close(
        &trade_amounts(100.0, &[70.0, 30.0], &[0.5, 0.5]),
        &[-20.0, 20.0],
    );
    // After a cost that left 99 to invest the targets are applied to 99, not to 100.
    close(
        &trade_amounts(99.0, &[70.0, 30.0], &[0.5, 0.5]),
        &[-20.5, 19.5],
    );
}

#[test]
fn drift_is_the_gross_amount_that_has_to_move() {
    assert!((drift(100.0, &[70.0, 30.0], &[0.5, 0.5]) - 40.0).abs() < 1e-12);
    assert_eq!(drift(100.0, &[50.0, 50.0], &[0.5, 0.5]), 0.0);
}

#[test]
fn a_gap_below_the_epsilon_moves_nothing() {
    assert_eq!(TRADE_EPSILON, 1e-10);
    assert!(moves_nothing(100.0, &[50.0, 50.0], &[0.5, 0.5]));
    let tiny = TRADE_EPSILON * 100.0 * 0.25;
    assert!(moves_nothing(
        100.0,
        &[50.0 + tiny, 50.0 - tiny],
        &[0.5, 0.5]
    ));
    assert!(!moves_nothing(100.0, &[51.0, 49.0], &[0.5, 0.5]));
    // Twice the threshold is a real move: the epsilon is 1e-10 of the total, not 1e-9 or 1e-8.
    let twice = TRADE_EPSILON * 100.0;
    assert!(!moves_nothing(
        100.0,
        &[50.0 + twice, 50.0 - twice],
        &[0.5, 0.5]
    ));
}

#[test]
fn partial_weights_set_the_breached_to_target_and_share_the_rest_by_held_weight() {
    let target = [0.4, 0.3, 0.3];
    let pre = [0.55, 0.30, 0.15];
    let weights = post_trade_weights(&target, &pre, Some(&[true, false, false]));
    assert!((weights[0] - 0.4).abs() < 1e-15);
    assert!((weights[1] - 0.3 / 0.45 * 0.6).abs() < 1e-15);
    assert!((weights[2] - 0.15 / 0.45 * 0.6).abs() < 1e-15);
    assert!((weights.iter().sum::<f64>() - 1.0).abs() < 1e-15);
    // Full restore, and a partial in which nothing or everything is breached, land on the targets.
    assert_eq!(post_trade_weights(&target, &pre, None), target.to_vec());
    assert_eq!(
        post_trade_weights(&target, &pre, Some(&[false, false, false])),
        target.to_vec()
    );
    assert_eq!(
        post_trade_weights(&target, &pre, Some(&[true, true, true])),
        target.to_vec()
    );
    // Nothing held outside the breached set: fall back to the targets.
    let from_zero = post_trade_weights(&target, &[1.0, 0.0, 0.0], Some(&[true, false, false]));
    assert!((from_zero[1] - 0.3).abs() < 1e-15 && (from_zero[2] - 0.3).abs() < 1e-15);
}

#[test]
fn partial_weights_with_cash_share_by_weight_of_the_whole_portfolio() {
    // 20% of the portfolio is cash, so the asset weights sum to 0.8. The breached asset goes to 0.4, the other two
    // share the remaining 0.6 in proportion to what they hold (0.4 and 0.2).
    let target = [0.4, 0.3, 0.3];
    let pre = [0.2, 0.4, 0.2];
    let weights = post_trade_weights(&target, &pre, Some(&[true, false, false]));
    close(&weights, &[0.4, 0.4, 0.2]);
}

// ---- shortfall contribution (section 4, "납입", interpretation 13) ----

#[test]
fn shortfall_fills_the_furthest_below_target_first() {
    let h = [60.0, 30.0, 10.0];
    let t = [0.5, 0.3, 0.2];
    close(&shortfall_purchases(&h, &t, 6.0), &[0.0, 0.0, 6.0]);
    close(&shortfall_purchases(&h, &t, 14.0), &[0.0, 2.4, 11.6]);
    close(&shortfall_purchases(&h, &t, 30.0), &[5.0, 9.0, 16.0]);
}

#[test]
fn shortfall_spends_exactly_the_net_amount_and_never_sells() {
    let h = [90.0, 10.0, 0.0];
    let t = [0.5, 0.3, 0.2];
    for net in [1.0, 25.0, 100.0, 400.0] {
        let buys = shortfall_purchases(&h, &t, net);
        assert!(buys.iter().all(|b| *b >= 0.0), "{buys:?}");
        assert!((buys.iter().sum::<f64>() - net).abs() < 1e-9, "{buys:?}");
    }
    // Over the target already: left alone, the whole amount goes to the other asset.
    close(
        &shortfall_purchases(&[90.0, 10.0], &[0.5, 0.5], 20.0),
        &[0.0, 20.0],
    );
    // Nothing held: the contribution follows the target.
    close(
        &shortfall_purchases(&[0.0, 0.0], &[0.25, 0.75], 8.0),
        &[2.0, 6.0],
    );
}

#[test]
fn shortfall_equal_ratios_fill_together() {
    // Equal ratios: both fill together to the same level (the position tie-break only orders the sort).
    close(
        &shortfall_purchases(&[10.0, 10.0], &[0.5, 0.5], 10.0),
        &[5.0, 5.0],
    );
}
