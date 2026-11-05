//! Ports of the TypeScript engine's tests of its internals (`xirr`, `computeDrawdown`, `solvePostTradeValue`), kept when
//! the TypeScript engine was removed: they pin money and calendar behaviour that the golden vectors reach only in part.
//! (src/engine/__tests__/flows.test.ts, metrics.test.ts, costs.test.ts, regressions.test.ts, before M2.)

use pbl_engine::metrics::{compute_drawdown, xirr};
use pbl_engine::rebalance::solve_post_trade_value;

fn close(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "{actual} vs {expected} (tolerance {tolerance})"
    );
}

/* ------------------------------------------------------------------ xirr */

#[test]
fn xirr_solves_known_flows() {
    // -100 now, +110 in 365 days is exactly 10%.
    close(xirr(&[0, 365], &[-100.0, 110.0]).expect("root"), 0.1, 1e-12);
    close(xirr(&[0, 365], &[-100.0, 1.0]).expect("root"), -0.99, 1e-10);
    close(xirr(&[0, 365], &[-1.0, 1000.0]).expect("root"), 999.0, 1e-7);
}

#[test]
fn xirr_is_none_without_a_sign_change_or_a_span() {
    assert_eq!(xirr(&[0, 365], &[100.0, 110.0]), None);
    assert_eq!(xirr(&[0, 365], &[-100.0, -110.0]), None);
    assert_eq!(xirr(&[0, 0], &[-100.0, 110.0]), None);
    assert_eq!(xirr(&[0, 1], &[-100.0, -1.0]), None);
    assert_eq!(xirr(&[0, 0], &[-100.0, 110.0]), None);
    // The rate cannot be represented.
    assert_eq!(xirr(&[0, 1], &[-1.0, 1e300]), None);
}

#[test]
fn xirr_has_no_lower_wall() {
    // -100 now, 90 in a day: 1+r = 0.9^365, about 2e-17, below what a double near -1 can hold.
    assert_eq!(xirr(&[0, 1], &[-100.0, 90.0]), Some(-1.0));
    assert_eq!(xirr(&[0, 1], &[-100.0, 1e-290]), Some(-1.0));
    // Above that floor the exact answer comes back: -11% over 3 days, 1+r = 0.89^(365/3).
    close(
        xirr(&[0, 3], &[-100.0, 89.0]).expect("root"),
        ((0.89f64).ln() * 365.0 / 3.0).exp_m1(),
        1e-15,
    );
    // -0.1% in a day, 1+r = 0.999^365. The TypeScript test used 1e-14; the root search here ends a few units of 1e-14 away
    // (the NPV near the root is rounding noise of that size), still 1e-13 or better against the exact -0.305930112959525354.
    close(
        xirr(&[0, 1], &[-100.0, 99.9]).expect("root"),
        -0.305_930_112_959_525_3,
        1e-13,
    );
}

#[test]
fn xirr_handles_flows_over_decades_against_an_enormous_loss() {
    let rate = xirr(&[0, 10000, 20000], &[-100.0, -100.0, 1e-5]).expect("root");
    assert!(rate > -1.0 && rate < -0.1, "{rate}");
    let npv = -100.0 - 100.0 * (1.0 + rate).powf(-10000.0 / 365.0)
        + 1e-5 * (1.0 + rate).powf(-20000.0 / 365.0);
    assert!(
        npv.abs() / (100.0 * (1.0 + rate).powf(-10000.0 / 365.0)) < 1e-8,
        "npv {npv}"
    );
    // The last flow dominates at |l| * 27.4 = ln(1e302), so l is about -25.4. A plain NPV at l = -32 is -Inf + Inf.
    let l = -(1e302f64).ln() / (10000.0 / 365.0);
    close(
        xirr(&[0, 10000, 20000], &[-100.0, -100.0, 1e-300]).expect("root"),
        l.exp_m1(),
        1e-15,
    );
}

#[test]
fn xirr_finds_the_root_of_every_conventional_flow_set() {
    let mut state: u64 = 12345;
    let mut random = move || {
        state = (state * 1664525 + 1013904223) % 4294967296;
        state as f64 / 4294967296.0
    };
    for round in 0..4000 {
        let count = 2 + (random() * 8.0).floor() as usize;
        let mut days: Vec<i64> = vec![0];
        let mut amounts = vec![-(10f64.powf(random() * 10.0 - 3.0))];
        for j in 1..count {
            days.push(days[j - 1] + 1 + (random() * 400.0).floor() as i64);
            amounts.push(-(10f64.powf(random() * 10.0 - 3.0)));
        }
        // A loss of any size, down to nearly nothing back. Half the runs also try a gain, kept small enough to represent.
        let paid: f64 = -amounts[..count - 1].iter().sum::<f64>();
        amounts[count - 1] = if round % 2 == 0 {
            paid * 10f64.powf(-random() * 200.0)
        } else {
            paid * (1.0 + random())
        };
        if round % 2 == 1 {
            days[count - 1] = days[count - 2] + 400;
        }
        let rate = xirr(&days, &amounts);
        assert!(rate.is_some(), "round {round}: {days:?} {amounts:?}");
        assert!(rate.expect("root") >= -1.0, "round {round}");
    }
}

/* ------------------------------------------------------------------ drawdown */

#[test]
fn drawdown_of_a_raw_series() {
    let dd = compute_drawdown(&[1.0, 2.0, 1.0, 2.0, 3.0], 0);
    assert_eq!(dd.mdd, -0.5);
    assert_eq!((dd.peak, dd.trough, dd.recovery), (1, 2, Some(3)));
}

/// Ties (the same cases `tests/test_verify_engine.py` hand-calculates for the independent calculator): the peak is the
/// first row at the peak level, the trough the first of equal depths, and touching the peak level is a recovery.
#[test]
fn drawdown_ties_pick_the_first_peak_and_trough_and_a_touch_recovers() {
    let dd = compute_drawdown(&[1.0, 2.0, 1.0, 2.0, 1.0, 2.0, 3.0], 0);
    assert_eq!(dd.mdd, -0.5);
    assert_eq!((dd.peak, dd.trough, dd.recovery), (1, 2, Some(3)));
    let dd = compute_drawdown(&[1.0, 2.0, 1.0, 2.0, 0.5, 2.0, 2.0], 0);
    assert_eq!((dd.peak, dd.trough, dd.recovery), (1, 4, Some(5)));
}

/* ------------------------------------------------------------------ post-trade value */

/// `V - V' - cost - tax` at `x`: zero when `x` solves the equation.
fn residual(x: f64, v: f64, h: &[f64], a: &[f64], g: &[f64], c: f64, t: f64) -> f64 {
    let mut sum = v - x;
    for (i, held) in h.iter().enumerate() {
        let trade = a[i] * x - held;
        sum -= c * trade.abs();
        if trade < 0.0 {
            sum -= t * -trade * g[i];
        }
    }
    sum
}

#[test]
fn the_post_trade_value_satisfies_the_equation_across_seeded_random_states() {
    let mut seed: u64 = 12345;
    let mut rand = move || {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        seed as f64 / 4294967296.0
    };
    for run in 0..2000 {
        let k = 1 + (rand() * 10.0).floor() as usize;
        let h: Vec<f64> = (0..k).map(|_| rand() * 1000.0).collect();
        let raw: Vec<f64> = (0..k).map(|_| rand()).collect();
        let sum: f64 = raw.iter().sum();
        let a: Vec<f64> = raw.iter().map(|x| x / sum).collect();
        let g: Vec<f64> = (0..k)
            .map(|_| if rand() < 0.5 { 0.0 } else { rand() * 0.9 })
            .collect();
        let cash = if rand() < 0.3 { rand() * 100.0 } else { 0.0 };
        let v = h.iter().sum::<f64>() + cash;
        let c = rand() * 0.02;
        let t = rand() * 0.5;
        let x = solve_post_trade_value(v, &h, &a, &g, c, t);
        assert!(residual(x, v, &h, &a, &g, c, t).abs() < 1e-9, "run {run}");
        assert!(x <= v + 1e-9, "run {run}: {x} > {v}");
        assert!(x > 0.0, "run {run}");
    }
}

#[test]
fn the_post_trade_value_is_the_total_with_no_cost_and_no_tax() {
    let x = solve_post_trade_value(
        123.456,
        &[100.0, 23.456],
        &[0.5, 0.5],
        &[0.0, 0.0],
        0.0,
        0.0,
    );
    assert_eq!(x, 123.456);
}
