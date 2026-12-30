use super::*;
use crate::snapshot::fixtures::{d, snapshot, t};
use crate::snapshot::{Holding, OpenOrder, SessionState};
use crate::target::fixtures::target;
use proptest::prelude::*;

fn t_now() -> Millis {
    t("2000-01-03T14:30:05.000Z")
}

fn ctx_ok(snap: &Snapshot) -> GateContext {
    GateContext {
        last_reconcile: Some(ReconcileMark {
            at: t("2000-01-03T14:25:00.000Z"),
            ok: true,
        }),
        open_orders_reread: Some(snap.open_orders.clone()),
        ..GateContext::default()
    }
}

fn run(
    target: &Target,
    snap: &Snapshot,
    reason: Reason,
    contribution: Option<Decimal>,
) -> Result<Outcome, PlanError> {
    let cfg = Config::default();
    let ctx = ctx_ok(snap);
    let mut n = 0;
    let mut ids = move || {
        n += 1;
        format!("PLAN{n:022}")
    };
    make_plan(
        &PlanInput {
            target,
            snapshot: snap,
            config: &cfg,
            reason,
            contribution_usd: contribution,
            now: t_now(),
            context: &ctx,
        },
        &mut ids,
    )
}

fn plans(o: Outcome) -> Vec<Plan> {
    match o {
        Outcome::Plans { plans, .. } => plans,
        other => panic!("expected plans, got {other:?}"),
    }
}

fn legs(p: &Plan) -> Vec<(String, Side, u64, String)> {
    p.legs
        .iter()
        .map(|l| {
            (
                l.symbol.clone(),
                l.side,
                l.qty,
                l.limit_price_usd.to_string(),
            )
        })
        .collect()
}

fn s(sym: &str, side: Side, qty: u64, price: &str) -> (String, Side, u64, String) {
    (sym.to_string(), side, qty, price.to_string())
}

#[test]
fn hand_computed_funded_rebalance_with_cash_in_t0() {
    // AAA 100 sh @10 = 1000, BBB 20 sh @10 = 200, buying power 500. T0 = 1200 + 500 = 1700 (section 8.5 P4), so the
    // destinations are AAA 1020 and BBB 680 and both assets are bought. Limit 10.10; step 1: AAA floor(20/10.10) = 1,
    // BBB floor(480/10.10) = 47. Needs 484.7727 <= 500. Step 2: AAA is 10 short (> 5) and still affordable, then BBB is
    // 10 short but one more share would take the need to 504.97 > 500.
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let ps = plans(run(&t60, &snap, Reason::Band, None).unwrap());
    assert_eq!(ps.len(), 1);
    let p = &ps[0];
    assert_eq!(p.variant, Variant::Full);
    assert!(p.funded);
    assert_eq!(p.short_usd, Decimal::ZERO);
    assert_eq!(
        legs(p),
        vec![
            s("AAA", Side::Buy, 2, "10.1"),
            s("BBB", Side::Buy, 47, "10.1")
        ]
    );
    assert_eq!(p.legs[0].est_notional_usd.to_string(), "20.2");
    assert_eq!(p.legs[0].est_fee_usd.micros(), 3_030); // ceil(20.2e6 x 150 / 1e6)
    assert_eq!(p.legs[1].est_notional_usd.to_string(), "474.7");
    assert_eq!(p.legs[1].est_fee_usd.micros(), 71_205);
    assert_eq!(p.legs[0].time_in_force, TimeInForce::Cls);
    assert_eq!((p.legs[0].leg_no, p.legs[1].leg_no), (1, 2));
    assert!(p.hash_matches());
}

#[test]
fn unfunded_full_has_a_sells_only_alternative_and_cent_rounded_shortfall() {
    // No buying power: T0 = 1200, destinations 720 / 480. Sell floor(280/10) = 28 AAA at 9.90; buy floor(280/10.10) =
    // 27 BBB at 10.10, needing 272.70 + ceil fee 0.040905 = 272.740905. Step 2 does not run when unfunded.
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "0");
    let ps = plans(run(&t60, &snap, Reason::Band, None).unwrap());
    assert_eq!(ps.len(), 2);
    let (full, sells) = (&ps[0], &ps[1]);
    assert_eq!((full.variant, full.funded), (Variant::Full, false));
    assert_eq!(full.short_usd.to_string(), "272.75");
    assert_eq!(
        legs(full),
        vec![
            s("BBB", Side::Buy, 27, "10.1"),
            s("AAA", Side::Sell, 28, "9.9")
        ]
    );
    assert_eq!((sells.variant, sells.funded), (Variant::SellsOnly, true));
    assert_eq!(legs(sells), vec![s("AAA", Side::Sell, 28, "9.9")]);
    assert_eq!(sells.legs[0].leg_no, 1); // renumbered
    assert_eq!(sells.legs[0].est_fee_usd.micros(), 41_580); // ceil(277.2e6 x 150 / 1e6), sells carry a fee too
    assert_ne!(full.plan_id, sells.plan_id);
    assert_ne!(full.plan_hash, sells.plan_hash);
    // with 100 of buying power T0 grows and so does the shortfall math: still unfunded, shortUsd = need - 100 in cents
    let snap2 = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "100");
    let full2 = plans(run(&t60, &snap2, Reason::Band, None).unwrap()).remove(0);
    assert!(!full2.funded);
    let need: i128 = full2
        .buy_legs()
        .map(|l| l.est_notional_usd.micros() + l.est_fee_usd.micros())
        .sum();
    assert_eq!(
        full2.short_usd,
        Decimal::from_micros(need - 100_000_000)
            .unwrap()
            .ceil_cent()
            .unwrap()
    );
}

#[test]
fn contribution_buys_the_shortfall_first() {
    // N = floor(100 / 1.00015) - 20 µ = 99_984_982 µ; destinations AAA 179.990989, BBB 119.993992. Step 1: 7 AAA and
    // 1 BBB. Step 2: BBB (9.994 short) then AAA stays unaffordable at the 8th share (101.01 > 100).
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 10, "10.00"), ("BBB", 10, "10.00")], "100");
    let ps = plans(run(&t60, &snap, Reason::Contribution, None).unwrap());
    assert_eq!(ps.len(), 1);
    assert_eq!(ps[0].variant, Variant::BuysOnly);
    assert_eq!(
        legs(&ps[0]),
        vec![
            s("AAA", Side::Buy, 7, "10.1"),
            s("BBB", Side::Buy, 2, "10.1")
        ]
    );
    assert!(ps[0].funded);
}

#[test]
fn contribution_never_spends_more_than_the_contribution() {
    // With 10000 of buying power but a 100 preview amount, step 2 may not use the rest of the buying power.
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 10, "90.00"), ("BBB", 10, "90.00")], "10000");
    let ps = plans(run(&t, &snap, Reason::Contribution, Some(d("100"))).unwrap());
    let cost: i128 = ps[0]
        .buy_legs()
        .map(|l| l.est_notional_usd.micros() + l.est_fee_usd.micros())
        .sum();
    assert!(cost <= 100_000_000, "spent {cost}");
    assert_eq!(ps[0].buy_legs().count(), 1); // one 90.9 share fits, a second does not
}

#[test]
fn a_preview_amount_replaces_the_buying_power_everywhere() {
    // Section 8.5 P4 (2026-11-06): `?usd=` is C, the P7 limit and the P6 slot of T0. With 50 of buying power a preview of
    // 1000 is funded against 1000; a preview of 40 against 40.
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 10, "10.00"), ("BBB", 10, "10.00")], "50");
    let big = plans(run(&t, &snap, Reason::Contribution, Some(d("1000"))).unwrap()).remove(0);
    let need: i128 = big
        .buy_legs()
        .map(|l| l.est_notional_usd.micros() + l.est_fee_usd.micros())
        .sum();
    assert!(big.funded && big.short_usd == Decimal::ZERO);
    assert!(need > 50_000_000 && need <= 1_000_000_000, "{need}");
    let small = plans(run(&t, &snap, Reason::Contribution, Some(d("40"))).unwrap()).remove(0);
    let spent: i128 = small
        .buy_legs()
        .map(|l| l.est_notional_usd.micros() + l.est_fee_usd.micros())
        .sum();
    assert!(small.funded && spent <= 40_000_000);
    // the invariant context re-checks the same plan with the same limit
    let cfg = Config::default();
    let ctx_ok = ctx_ok(&snap);
    let input = PlanInput {
        target: &t,
        snapshot: &snap,
        config: &cfg,
        reason: Reason::Contribution,
        contribution_usd: Some(d("1000")),
        now: t_now(),
        context: &ctx_ok,
    };
    let ic = invariant_context(&input).unwrap();
    assert_eq!(ic.budget, 1_000_000_000);
    // make_plan hands out the same context
    match run(&t, &snap, Reason::Contribution, Some(d("1000"))).unwrap() {
        Outcome::Plans { check, .. } => assert_eq!(check, ic),
        other => panic!("{other:?}"),
    }
    assert!(all_violations(&big, &snap, &t, &ic).unwrap().0.is_empty());
}

#[test]
fn a_negative_buying_power_is_an_unusable_broker_value() {
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let mut snap = snapshot(&[("AAA", 10, "10.00"), ("BBB", 10, "10.00")], "0");
    snap.cash.usd_buying_power = Decimal::from_micros(-1_000_000).unwrap();
    let ctx = ctx_ok(&snap);
    assert_eq!(
        gate(&snap, &t, &Config::default(), &ctx, t_now()),
        vec![Code::UnclassifiedResponse]
    );
}

#[test]
fn a_session_that_is_not_open_gives_only_market_closed() {
    let tgt = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let snap0 = snapshot(&[("AAA", 10, "10.00"), ("BBB", 10, "10.00")], "0");
    for state in [SessionState::Pre, SessionState::Post, SessionState::Closed] {
        let mut snap = snap0.clone();
        snap.session.state = state;
        // also past the cutoff: the cutoff is not judged when the market is not open
        let late = t("2000-01-03T20:30:00.000Z");
        let mut ctx = ctx_ok(&snap);
        ctx.last_reconcile = Some(ReconcileMark {
            at: t("2000-01-03T20:25:00.000Z"),
            ok: true,
        });
        snap.quotes
            .iter_mut()
            .for_each(|q| q.quote_at = Some(t("2000-01-03T20:29:30.000Z")));
        snap.parts
            .values_mut()
            .for_each(|v| *v = t("2000-01-03T20:29:30.000Z"));
        assert_eq!(
            gate(&snap, &tgt, &Config::default(), &ctx, late),
            vec![Code::MarketClosed],
            "{state:?}"
        );
    }
}

#[test]
fn a_leg_outside_the_target_is_clause_i() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let good = plans(run(&t60, &snap, Reason::Band, None).unwrap()).remove(0);
    let ctx = inv(1_700_000_000, 500_000_000);
    let p = with_legs(&good, vec![leg("ZZZ", Side::Buy, 1, "10.1")], true);
    let (bad, _) = all_violations(&p, &snap, &t60, &ctx).unwrap();
    assert_eq!(bad, vec![Violation::I]);
    // the other clauses still judge the legs inside the target: a huge AAA buy next to the ZZZ leg also grows the deviation
    let p = with_legs(
        &good,
        vec![
            leg("AAA", Side::Buy, 40, "10.1"),
            leg("ZZZ", Side::Buy, 1, "10.1"),
        ],
        false,
    );
    let (bad, _) = all_violations(&p, &snap, &t60, &ctx).unwrap();
    assert_eq!(bad[0], Violation::I);
    assert!(bad.contains(&Violation::E), "{bad:?}");
}

#[test]
fn an_extra_share_may_not_leave_an_asymmetric_range() {
    // AAA's upper limit is 55 percent but its band side below is wide: adding the "reduces deviation" share (310 more
    // on a 190 shortfall) would jump AAA from 31 percent to 62 percent. Step 3 skips it instead of halting.
    let mut t = target(
        &[("AAA", 5000), ("BBB", 2500), ("CCC", 2500)],
        Policy::Full,
        1000,
    );
    t.assets[0].lower_bp = Some(3000);
    t.assets[0].upper_bp = Some(5500);
    let snap = snapshot(
        &[
            ("AAA", 1, "310.00"),
            ("BBB", 0, "160.00"),
            ("CCC", 0, "160.00"),
        ],
        "690",
    );
    let o = run(&t, &snap, Reason::Band, None);
    let ps = plans(o.expect("no invariant halt"));
    assert!(ps[0].legs.iter().all(|l| l.symbol != "AAA"));
    assert!(ps[0].buy_legs().count() >= 2);
}

#[test]
fn an_upper_limit_within_half_a_share_of_the_target_does_not_halt() {
    // Auditor's input: AAA upper limit 5100 bp, 9 shares at 100, buying power 530. The step-3 share would put AAA at
    // 51.28 percent of T0 (over its limit), so it is skipped and the plan stays valid.
    let mut t = target(
        &[("AAA", 5000), ("BBB", 2500), ("CCC", 2500)],
        Policy::Full,
        500,
    );
    t.assets[0].upper_bp = Some(5100);
    let snap = snapshot(
        &[
            ("AAA", 9, "100.00"),
            ("BBB", 10, "26.00"),
            ("CCC", 10, "26.00"),
        ],
        "530",
    );
    let ps = plans(run(&t, &snap, Reason::Band, None).expect("no PLAN_INVARIANT"));
    assert!(ps[0].legs.iter().all(|l| l.symbol != "AAA"));
}

#[test]
fn contribution_skips_an_overweight_asset_and_needs_a_buy() {
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 0, "10.00")], "100");
    let ps = plans(run(&t, &snap, Reason::Contribution, None).unwrap());
    assert_eq!(
        legs(&ps[0])
            .iter()
            .map(|l| l.0.as_str())
            .collect::<Vec<_>>(),
        vec!["BBB"]
    );
    // nothing worth buying (buying power below one share): no contribution plan
    let tiny = snapshot(&[("AAA", 10, "10.00"), ("BBB", 10, "10.00")], "5");
    assert_eq!(
        run(&t, &tiny, Reason::Contribution, None).unwrap(),
        Outcome::NoAction
    );
}

#[test]
fn calendar_restore_invests_the_cash_too() {
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 100, "10.00")], "1000");
    let ps = plans(run(&t, &snap, Reason::Calendar, None).unwrap());
    let p = &ps[0];
    assert!(p.funded);
    assert!(p.buy_legs().count() == 2 && p.sell_legs().count() == 0);
    let cost: i128 = p
        .buy_legs()
        .map(|l| l.est_notional_usd.micros() + l.est_fee_usd.micros())
        .sum();
    assert!(cost <= 1_000_000_000);
    // the band decision itself does not see the cash: all-in-band holdings plus cash make no band plan
    assert_eq!(
        run(&t, &snap, Reason::Band, None).unwrap(),
        Outcome::NoAction
    );
}

#[test]
fn in_band_means_no_action_and_the_edge_is_not_a_breach() {
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 52, "10.00"), ("BBB", 48, "10.00")], "100");
    assert_eq!(
        run(&t, &snap, Reason::Band, None).unwrap(),
        Outcome::NoAction
    );
    let edge = snapshot(&[("AAA", 55, "10.00"), ("BBB", 45, "10.00")], "100");
    assert_eq!(
        run(&t, &edge, Reason::Band, None).unwrap(),
        Outcome::NoAction
    );
}

#[test]
fn band_uses_the_previous_close_not_the_quote() {
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    // Quotes would show 60/40, but yesterday's close shows 50/50: no band event.
    let mut snap = snapshot(&[("AAA", 10, "10.00"), ("BBB", 10, "10.00")], "100");
    snap.quotes[0].price_usd = d("15.00");
    assert_eq!(
        run(&t, &snap, Reason::Band, None).unwrap(),
        Outcome::NoAction
    );
    // The other way: the close shows the breach, the quote does not; the plan is sized on the quote.
    let mut snap2 = snapshot(&[("AAA", 10, "10.00"), ("BBB", 10, "10.00")], "1000");
    snap2.prev_close[0].close_usd = d("30.00");
    // sized on the quote (10 each, 1000 cash): buys, no sells
    let ps = plans(run(&t, &snap2, Reason::Band, None).unwrap());
    assert!(ps[0].legs.iter().all(|l| l.ref_price_usd == d("10")));
    assert!(ps[0].buy_legs().count() == 2 && ps[0].sell_legs().count() == 0);
}

#[test]
fn sells_are_capped_by_sellable_quantity() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let mut snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "0");
    snap.holdings[0].sellable_qty = 5;
    let ps = plans(run(&t60, &snap, Reason::Band, None).unwrap());
    assert_eq!(ps[0].sell_legs().next().unwrap().qty, 5);
}

#[test]
fn holdings_outside_the_target_are_left_alone() {
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let mut snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "0");
    snap.holdings.push(Holding {
        symbol: "ZZZ".into(),
        qty: 1000,
        sellable_qty: 1000,
        avg_price_usd: None,
    });
    let ps = plans(run(&t, &snap, Reason::Band, None).unwrap());
    assert!(ps[0].legs.iter().all(|l| l.symbol != "ZZZ"));
    // T0 ignores ZZZ: destinations are 600 each, AAA sells 40
    assert_eq!(ps[0].sell_legs().next().unwrap().qty, 40);
    // but the holdings hash covers it (A5 compares it before sending)
    let mut without = snap.clone();
    without.holdings.pop();
    assert_ne!(
        snap.holdings_hash().unwrap(),
        without.holdings_hash().unwrap()
    );
}

#[test]
fn partial_plans_are_checked_against_their_destinations() {
    // Section 8.5 P10: partial does not run (e)/(f). Four assets at 25 percent, band 10 points, holdings 360/300/170/170
    // shares at 10: only AAA is breached, BBB (30) stays in band but receives a share of the remainder.
    let t = target(
        &[("AAA", 2500), ("BBB", 2500), ("CCC", 2500), ("DDD", 2500)],
        Policy::Partial,
        1000,
    );
    let snap = snapshot(
        &[
            ("AAA", 360, "10.00"),
            ("BBB", 300, "10.00"),
            ("CCC", 170, "10.00"),
            ("DDD", 170, "10.00"),
        ],
        "0",
    );
    let ps = plans(run(&t, &snap, Reason::Band, None).unwrap());
    assert_eq!(ps.len(), 2);
    // destinations: AAA 2500; the rest 7500 split by holdings 3000:1700:1700
    assert_eq!(
        legs(&ps[0]),
        vec![
            s("BBB", Side::Buy, 51, "10.1"),
            s("CCC", Side::Buy, 28, "10.1"),
            s("DDD", Side::Buy, 28, "10.1"),
            s("AAA", Side::Sell, 110, "9.9"),
        ]
    );
    assert_eq!(legs(&ps[1]), vec![s("AAA", Side::Sell, 110, "9.9")]);
}

#[test]
fn partial_matches_pbl_core_weights() {
    // The integer destinations equal pbl-core's f64 weights times T0 to within the final rounding down to µ.
    let t = target(
        &[("AAA", 4000), ("BBB", 3000), ("CCC", 3000)],
        Policy::Partial,
        500,
    );
    let values = [100_000_000i128, 30_000_000, 30_000_000];
    let total: i128 = values.iter().sum();
    let breached = t.breached(&values);
    let dest = partial_destinations(&t, &values, total, &breached);
    let tw: Vec<f64> = t
        .assets
        .iter()
        .map(|a| f64::from(a.weight_bp) / 10_000.0)
        .collect();
    let pre: Vec<f64> = values.iter().map(|v| *v as f64 / total as f64).collect();
    let theirs = pbl_core::target::post_trade_weights(&tw, &pre, Some(&breached));
    for (a, theirs_a) in theirs.iter().enumerate() {
        let ours = dest[a] as f64 / total as f64;
        assert!(
            (ours - theirs_a).abs() < 1e-7,
            "asset {a}: {ours} vs {theirs_a}"
        );
    }
    assert!(dest.iter().sum::<i128>() <= total && dest.iter().sum::<i128>() > total - 3);
}

#[test]
fn shortfall_matches_pbl_core() {
    let t = target(
        &[("AAA", 5000), ("BBB", 3000), ("CCC", 2000)],
        Policy::Full,
        500,
    );
    let values = [120_000_000i128, 10_000_000, 5_000_000];
    let invest = 40_000_000i128;
    let dest = shortfall_destinations(&t, &values, invest);
    let h: Vec<f64> = values.iter().map(|v| *v as f64).collect();
    let tw: Vec<f64> = t
        .assets
        .iter()
        .map(|a| f64::from(a.weight_bp) / 10_000.0)
        .collect();
    let theirs = pbl_core::contribution::shortfall_purchases(&h, &tw, invest as f64);
    for (a, theirs_a) in theirs.iter().enumerate() {
        let ours = (dest[a] - values[a]) as f64;
        assert!(
            (ours - theirs_a).abs() < 2.0,
            "asset {a}: {ours} vs {theirs_a}"
        );
    }
    assert!(dest.iter().zip(&values).map(|(d, v)| d - v).sum::<i128>() <= invest);
}

#[test]
fn gate_reports_each_block() {
    let tgt = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let cfg = Config::default();
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let ctx = ctx_ok(&snap);
    let now = t_now();
    assert!(gate(&snap, &tgt, &cfg, &ctx, now).is_empty());

    // past the cutoff (close 21:00 minus 60 min = 20:00)
    assert_eq!(
        gate(&snap, &tgt, &cfg, &ctx, t("2000-01-03T20:00:00.000Z")),
        vec![Code::PastCutoff, Code::StaleQuote, Code::ReconcileStale]
    );
    // closed market, holiday
    let mut closed = snap.clone();
    closed.session.state = SessionState::Closed;
    assert!(gate(&closed, &tgt, &cfg, &ctx, now).contains(&Code::MarketClosed));
    closed.session.state = SessionState::Open;
    closed.session.close_at = None;
    assert!(gate(&closed, &tgt, &cfg, &ctx, now).contains(&Code::MarketClosed));
    // null quote time is stale (A13); 61 s old is stale, 60 s is not
    let mut nq = snap.clone();
    nq.quotes[0].quote_at = None;
    assert!(gate(&nq, &tgt, &cfg, &ctx, now).contains(&Code::StaleQuote));
    let mut old = snap.clone();
    old.quotes[0].quote_at = Some(t("2000-01-03T14:29:04.000Z"));
    assert!(gate(&old, &tgt, &cfg, &ctx, now).contains(&Code::StaleQuote));
    old.quotes[0].quote_at = Some(t("2000-01-03T14:29:05.000Z"));
    assert!(!gate(&old, &tgt, &cfg, &ctx, now).contains(&Code::StaleQuote));
    // part spread
    let mut sp = snap.clone();
    sp.parts
        .insert("cash".into(), t("2000-01-03T14:29:00.000Z"));
    assert!(gate(&sp, &tgt, &cfg, &ctx, now).contains(&Code::SnapshotInconsistent));
    // open-order list changed between reads, or not re-read
    let mut c2 = ctx.clone();
    c2.open_orders_reread = Some(vec![OpenOrder {
        order_id: "X".into(),
        symbol: "ZZZ".into(),
        side: Side::Buy,
        qty: 1,
        filled_qty: 0,
        limit_price_usd: None,
        ordered_at: snap.taken_at,
    }]);
    assert!(gate(&snap, &tgt, &cfg, &c2, now).contains(&Code::SnapshotInconsistent));
    c2.open_orders_reread = None;
    assert!(gate(&snap, &tgt, &cfg, &c2, now).contains(&Code::SnapshotInconsistent));
    // open order on a planned symbol
    let mut oo = snap.clone();
    oo.open_orders = vec![OpenOrder {
        order_id: "X".into(),
        symbol: "AAA".into(),
        side: Side::Buy,
        qty: 1,
        filled_qty: 0,
        limit_price_usd: None,
        ordered_at: snap.taken_at,
    }];
    assert_eq!(
        gate(&oo, &tgt, &cfg, &ctx_ok(&oo), now),
        vec![Code::OpenOrdersPresent]
    );
    // reconcile missing / failed / old
    let mut c4 = ctx.clone();
    c4.last_reconcile = None;
    assert_eq!(
        gate(&snap, &tgt, &cfg, &c4, now),
        vec![Code::ReconcileStale]
    );
    c4.last_reconcile = Some(ReconcileMark {
        at: t("2000-01-03T14:25:00.000Z"),
        ok: false,
    });
    assert_eq!(
        gate(&snap, &tgt, &cfg, &c4, now),
        vec![Code::ReconcileStale]
    );
    c4.last_reconcile = Some(ReconcileMark {
        at: t("2000-01-03T14:19:00.000Z"),
        ok: true,
    });
    assert_eq!(
        gate(&snap, &tgt, &cfg, &c4, now),
        vec![Code::ReconcileStale]
    );
    // R5 outstanding blocks planning
    let mut c5 = ctx.clone();
    c5.position_unexplained = true;
    assert_eq!(
        gate(&snap, &tgt, &cfg, &c5, now),
        vec![Code::PositionUnexplained]
    );
    // no broker commission rate: no fee estimate, no plan (P8)
    let mut nofee = snap.clone();
    nofee.commission_rate = None;
    assert_eq!(
        gate(&nofee, &tgt, &cfg, &ctx, now),
        vec![Code::UnclassifiedResponse]
    );
    assert!(matches!(
        run(&tgt, &nofee, Reason::Band, None).unwrap(),
        Outcome::Blocked(_)
    ));
}

#[test]
fn halted_or_unknown_means_no_plan() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let cfg = Config::default();
    let mut ctx = ctx_ok(&snap);
    ctx.halt_codes = vec![Code::OwnerHalt];
    let input = |c: &GateContext| {
        make_plan(
            &PlanInput {
                target: &t60,
                snapshot: &snap,
                config: &cfg,
                reason: Reason::Band,
                contribution_usd: None,
                now: t_now(),
                context: c,
            },
            &mut || "X".into(),
        )
        .unwrap()
    };
    assert_eq!(input(&ctx), Outcome::Halted(vec![Code::OwnerHalt]));
    ctx.halt_codes.clear();
    ctx.unknown_orders = true;
    assert_eq!(input(&ctx), Outcome::Halted(vec![Code::OrderUnknown]));
}

#[test]
fn plan_hash_covers_the_legs_not_the_id_clock_or_derived_flags() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let a = plans(run(&t60, &snap, Reason::Band, None).unwrap()).remove(0);
    let mut b = a.clone();
    b.plan_id = "OTHER".into();
    b.created_at = Millis(0);
    b.funded = !b.funded;
    b.short_usd = d("1");
    assert_eq!(a.compute_hash().unwrap(), b.compute_hash().unwrap());
    for mutate in [
        (|p: &mut Plan| p.legs[0].qty += 1) as fn(&mut Plan),
        |p| p.legs[0].est_fee_usd = Decimal::from_micros(1).unwrap(),
        |p| p.reason = Reason::Calendar,
        |p| p.variant = Variant::SellsOnly,
        |p| p.cutoff_at = Millis(1),
    ] {
        let mut c = a.clone();
        mutate(&mut c);
        assert_ne!(a.compute_hash().unwrap(), c.compute_hash().unwrap());
        assert!(!c.hash_matches());
    }
}

#[test]
fn same_inputs_same_plan() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let mut snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let a = plans(run(&t60, &snap, Reason::Band, None).unwrap());
    // the order the broker answered in does not matter (section 8.3)
    snap.quotes.reverse();
    snap.prev_close.reverse();
    snap.holdings.reverse();
    let b = plans(run(&t60, &snap, Reason::Band, None).unwrap());
    assert_eq!(a, b);
}

// ----- P10 -----------------------------------------------------------------------------------------------------------

fn leg(sym: &str, side: Side, qty: u64, price: &str) -> Leg {
    let limit = d(price);
    let notional = i128::from(qty) * limit.micros();
    Leg {
        leg_no: 1,
        symbol: sym.into(),
        side,
        qty,
        order_type: OrderType::Limit,
        time_in_force: TimeInForce::Cls,
        limit_price_usd: limit,
        ref_price_usd: d("10"),
        ref_price_at: t("2000-01-03T14:30:00.000Z"),
        est_notional_usd: Decimal::from_micros(notional).unwrap(),
        est_fee_usd: Decimal::from_micros(fee_micros(notional, 150)).unwrap(),
    }
}

fn with_legs(base: &Plan, legs: Vec<Leg>, funded: bool) -> Plan {
    let mut p = base.clone();
    p.legs = legs
        .into_iter()
        .enumerate()
        .map(|(i, mut l)| {
            l.leg_no = i as u32 + 1;
            l
        })
        .collect();
    p.funded = funded;
    p
}

fn inv(t0: i128, budget: i128) -> InvariantContext {
    InvariantContext {
        t0,
        budget,
        partial_destinations: None,
    }
}

#[test]
fn invariant_clauses_are_detected() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let cfg = Config::default();
    let good = plans(run(&t60, &snap, Reason::Band, None).unwrap()).remove(0);
    let ctx = inv(1_700_000_000, 500_000_000);
    let check = |p: &Plan| check_invariants(p, &snap, &t60, &cfg, &ctx);
    assert!(check(&good).is_ok());
    let v = |x: Violation| Err(PlanError::Invariant(x));

    // (a)
    let p = with_legs(&good, vec![leg("BBB", Side::Buy, 0, "10.1")], true);
    assert_eq!(check(&p), v(Violation::A));
    // (b) sell more than held
    let p = with_legs(&good, vec![leg("AAA", Side::Sell, 101, "9.9")], true);
    assert_eq!(check(&p), v(Violation::B));
    // (c) buys plus fees above the spending limit, only for funded plans
    let p = with_legs(&good, vec![leg("BBB", Side::Buy, 60, "10.1")], true);
    assert_eq!(check(&p), v(Violation::C));
    let p = with_legs(&good, vec![leg("BBB", Side::Buy, 60, "10.1")], false);
    assert!(check(&p).is_ok(), "an unfunded plan is not held to (c)");
    // (c) counts the fee: 49 x 10.10 = 494.90 passes alone, with the fee (494.974235) it still passes; 494.95 does not
    let edge = with_legs(&good, vec![leg("BBB", Side::Buy, 49, "10.1")], true);
    assert!(check(&edge).is_ok());
    let tight = InvariantContext {
        budget: 494_950_000,
        ..ctx.clone()
    };
    assert_eq!(
        check_invariants(&edge, &snap, &t60, &cfg, &tight),
        v(Violation::C)
    );
    // (d) same symbol on both sides
    let p = with_legs(
        &good,
        vec![
            leg("AAA", Side::Buy, 1, "10.1"),
            leg("AAA", Side::Sell, 1, "9.9"),
        ],
        true,
    );
    assert_eq!(check(&p), v(Violation::D));
    // (e) buying far past the destination makes the total deviation grow
    let p = with_legs(&good, vec![leg("AAA", Side::Buy, 40, "10.1")], false);
    assert_eq!(check(&p), v(Violation::E));
    // caps are displayed, not fatal, in M6
    let mut p = good.clone();
    p.caps.max_legs = Some(1);
    assert_eq!(check(&p), Ok(vec![Code::CapExceeded]));
}

#[test]
fn clause_f_is_isolated() {
    // 50/25/25, band 5 points, T0 = 1000. AAA 47 / BBB 27 / CCC 26 shares at 10: everything in range. The plan buys 3
    // AAA and sells 8 BBB and 1 CCC: total deviation stays 60 (so (e) passes) but BBB drops to 19, out of range.
    let t = target(
        &[("AAA", 5000), ("BBB", 2500), ("CCC", 2500)],
        Policy::Full,
        500,
    );
    let snap = snapshot(
        &[
            ("AAA", 47, "10.00"),
            ("BBB", 27, "10.00"),
            ("CCC", 26, "10.00"),
        ],
        "0",
    );
    let cfg = Config::default();
    let base = {
        let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
        let s2 = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
        plans(run(&t60, &s2, Reason::Band, None).unwrap()).remove(0)
    };
    let p = with_legs(
        &base,
        vec![
            leg("AAA", Side::Buy, 3, "10.1"),
            leg("BBB", Side::Sell, 8, "9.9"),
            leg("CCC", Side::Sell, 1, "9.9"),
        ],
        false,
    );
    let ctx = inv(1_000_000_000, 1_000_000_000);
    assert_eq!(
        check_invariants(&p, &snap, &t, &cfg, &ctx),
        Err(PlanError::Invariant(Violation::F))
    );
    // the same plan under a rule without a band judgment is not subject to (f)
    let mut calendar = t.clone();
    calendar.rule = crate::target::Rule::Calendar {
        period: crate::target::Period::Monthly,
    };
    assert!(check_invariants(&p, &snap, &calendar, &cfg, &ctx).is_ok());
}

/// 33.33 / 33.33 / 33.34, AAA at a price finer than a cent. T0 = 101 x 10.1856 + 800 + 800 + 427.24 = 3055.9856, so AAA's
/// destination is 1018.56000048, rounded down to 1018.56: exactly 100 shares. The plan sells one share and lands on it.
fn exact_landing(band_bp: u32) -> (Target, Snapshot) {
    let t = target(
        &[("AAA", 3333), ("BBB", 3333), ("CCC", 3334)],
        Policy::Full,
        band_bp,
    );
    let snap = snapshot(
        &[
            ("AAA", 101, "10.1856"),
            ("BBB", 40, "20.00"),
            ("CCC", 8, "100.00"),
        ],
        "427.24",
    );
    (t, snap)
}

fn exact_landing_legs() -> Vec<(String, Side, u64, String)> {
    // Step 1: BBB floor(218.56 / 20.20) = 10, CCC floor(218.865599 / 101) = 2. Step 2: BBB is 18.56 short (> 10), one more.
    vec![
        s("BBB", Side::Buy, 11, "20.2"),
        s("CCC", Side::Buy, 2, "101"),
        s("AAA", Side::Sell, 1, "10.08"),
    ]
}

#[test]
fn a_sell_that_lands_on_a_lower_limit_equal_to_the_target_does_not_halt() {
    let (mut t, snap) = exact_landing(500);
    t.assets[0].lower_bp = Some(3333);
    let ps = plans(run(&t, &snap, Reason::Band, None).expect("no PLAN_INVARIANT"));
    assert_eq!(legs(&ps[0]), exact_landing_legs());
}

#[test]
fn a_sell_that_lands_on_a_zero_band_below_the_target_does_not_halt() {
    // Without a lower limit the range below is the band; a band of 0 puts it on the target too.
    let (mut t, snap) = exact_landing(0);
    t.assets[0].upper_bp = Some(5000);
    let ps = plans(run(&t, &snap, Reason::Band, None).expect("no PLAN_INVARIANT"));
    assert_eq!(legs(&ps[0]), exact_landing_legs());
}

#[test]
fn clause_f_allows_only_the_rounding_of_the_lower_limit() {
    for (band_bp, lower, upper) in [(500, Some(3333), None), (0, None, Some(5000))] {
        let (mut t, snap) = exact_landing(band_bp);
        t.assets[0].lower_bp = lower;
        t.assets[0].upper_bp = upper;
        let (base_target, base_snap) = exact_landing(500);
        let mut p = plans(run(&base_target, &base_snap, Reason::Band, None).unwrap()).remove(0);
        let after = 1_018_560_000;
        let bad = |p: &Plan, t0: i128| {
            all_violations(p, &snap, &t, &inv(t0, 427_240_000))
                .unwrap()
                .0
        };
        // The largest T0 whose limit still rounds down to AAA's value after the plan, and the next one: 1 micro below.
        let next = div_ceil((after + 1) * 10_000, 3333);
        assert_eq!(bad(&p, next - 1), vec![]);
        assert_eq!(bad(&p, next), vec![Violation::F]);
        // One more share sold leaves the range by far more than the rounding.
        p.legs[2].qty = 2;
        assert_eq!(bad(&p, 3_055_985_600), vec![Violation::F]);
    }
}

#[test]
fn partial_destination_check() {
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Partial, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "0");
    let cfg = Config::default();
    let base = {
        let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
        plans(run(&t60, &snap, Reason::Band, None).unwrap()).remove(0)
    };
    // destinations AAA 600, BBB 600 (values 1000 / 200)
    let ctx = InvariantContext {
        t0: 1_200_000_000,
        budget: 0,
        partial_destinations: Some(vec![600_000_000, 600_000_000]),
    };
    let ok = with_legs(&base, vec![leg("AAA", Side::Sell, 40, "9.9")], true);
    assert!(check_invariants(&ok, &snap, &t, &cfg, &ctx).is_ok());
    // moving away from the destination, and overshooting it by a share or more, both fail
    let away = with_legs(&base, vec![leg("AAA", Side::Buy, 1, "10.1")], false);
    assert_eq!(
        check_invariants(&away, &snap, &t, &cfg, &ctx),
        Err(PlanError::Invariant(Violation::Destination))
    );
    let over = with_legs(&base, vec![leg("AAA", Side::Sell, 41, "9.9")], true);
    assert_eq!(
        check_invariants(&over, &snap, &t, &cfg, &ctx),
        Err(PlanError::Invariant(Violation::Destination))
    );
}

#[test]
fn oversized_inputs_are_refused_not_wrapped() {
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let mut snap = snapshot(
        &[("AAA", u64::MAX, "999999999.00"), ("BBB", 1, "10.00")],
        "5",
    );
    snap.holdings[0].sellable_qty = 1;
    assert_eq!(run(&t, &snap, Reason::Band, None), Err(PlanError::TooLarge));
}

// ----- properties ------------------------------------------------------------------------------------------------

type Case = (Vec<(u32, u64, u64, u64)>, u64, u32, bool, u8);

fn arb_case() -> impl Strategy<Value = Case> {
    // per asset: (weight raw, qty, price cents 1..20000, sellable permille); cash cents; band bp; partial?; reason
    (
        prop::collection::vec((1u32..100, 0u64..2000, 1u64..20_000, 0u64..=1000), 2..5),
        0u64..50_000_000,
        0u32..2000,
        any::<bool>(),
        0u8..3,
    )
}

fn build_case(
    raw: &[(u32, u64, u64, u64)],
    cash_cents: u64,
    band: u32,
    partial: bool,
) -> (Target, Snapshot) {
    let sum: u32 = raw.iter().map(|r| r.0).sum();
    let mut bps: Vec<u32> = raw.iter().map(|r| (r.0 * 10_000 / sum).max(1)).collect();
    let fix: u32 = 10_000 - bps[1..].iter().sum::<u32>();
    bps[0] = fix;
    let names = ["AAA", "BBB", "CCC", "DDD"];
    let ws: Vec<(&str, u32)> = bps
        .iter()
        .enumerate()
        .map(|(i, w)| (names[i], *w))
        .collect();
    let tgt = target(
        &ws,
        if partial {
            Policy::Partial
        } else {
            Policy::Full
        },
        band,
    );
    let h: Vec<(&str, u64, String)> = raw
        .iter()
        .enumerate()
        .map(|(i, r)| (names[i], r.1, format!("{}.{:02}", r.2 / 100, r.2 % 100)))
        .collect();
    let hr: Vec<(&str, u64, &str)> = h.iter().map(|(n, q, p)| (*n, *q, p.as_str())).collect();
    let mut snap = snapshot(
        &hr,
        &format!("{}.{:02}", cash_cents / 100, cash_cents % 100),
    );
    let mut tgt = tgt;
    for (i, r) in raw.iter().enumerate() {
        snap.holdings[i].sellable_qty = r.1 * r.3 / 1000;
        // yesterday's close differs from the quote, and some assets get asymmetric limits
        let close = (r.2 * (90 + u64::from(r.0 % 21)) / 100).max(1);
        snap.prev_close[i].close_usd = Decimal::from_micros(i128::from(close) * 10_000).unwrap();
        if r.3 % 3 == 0 {
            let w = tgt.assets[i].weight_bp;
            tgt.assets[i].lower_bp = Some(w * 6 / 10);
            tgt.assets[i].upper_bp = Some((w + w / 5 + 50).min(10_000));
        }
    }
    (tgt, snap)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(800))]

    /// P10: no policy and no reason produces a plan that violates (a)-(g) (or the partial destination check), and the
    /// result is deterministic. Funded plans stay within their spending limit counting the fees.
    #[test]
    fn plans_satisfy_p10(
        (raw, cash, band, partial, reason) in arb_case(),
        contrib in 0u64..20_000,
    ) {
        let (tgt, snap) = build_case(&raw, cash, band, partial);
        prop_assume!(tgt.validate().is_ok());
        let reason = [Reason::Band, Reason::Calendar, Reason::Contribution][reason as usize];
        let amount = (contrib > 0).then(|| Decimal::from_micros(i128::from(contrib) * 10_000).unwrap());
        let a = run(&tgt, &snap, reason, amount);
        prop_assert!(!matches!(a, Err(PlanError::Invariant(_))), "{a:?}");
        prop_assert_eq!(&a, &run(&tgt, &snap, reason, amount));
        if let Ok(Outcome::Plans { plans, .. }) = a {
            let mut limit = (snap.cash.usd_buying_power.micros()).max(0);
            if reason == Reason::Contribution && contrib > 0 {
                limit = i128::from(contrib) * 10_000;
            }
            for p in &plans {
                prop_assert!(p.hash_matches());
                let cost: i128 = p.buy_legs().map(|l| l.est_notional_usd.micros() + l.est_fee_usd.micros()).sum();
                if p.funded { prop_assert!(cost <= limit, "cost {cost} limit {limit}"); }
                for l in p.sell_legs() {
                    let h = snap.holding(&l.symbol).unwrap();
                    prop_assert!(l.qty <= h.qty.min(h.sellable_qty));
                }
                prop_assert!(p.legs.iter().all(|l| l.qty > 0));
                // buys first, then sells, each by ascending symbol, numbered 1..n
                let order: Vec<(u8, &str)> = p.legs.iter().map(|l| (u8::from(l.side == Side::Sell), l.symbol.as_str())).collect();
                prop_assert!(order.windows(2).all(|w| w[0] < w[1]));
                prop_assert!(p.legs.iter().enumerate().all(|(i, l)| l.leg_no == i as u32 + 1));
                if reason == Reason::Contribution { prop_assert!(p.sell_legs().next().is_none()); }
                if p.buy_legs().next().is_none() { prop_assert!(p.funded); }
            }
        }
    }

    /// Whole-share quantities never overshoot a destination by more than the one share the greedy step may add.
    #[test]
    fn calendar_restore_never_overshoots((raw, cash, band, _p, _r) in arb_case()) {
        let (tgt, snap) = build_case(&raw, cash, band, false);
        prop_assume!(tgt.validate().is_ok());
        if let Ok(Outcome::Plans { plans, .. }) = run(&tgt, &snap, Reason::Calendar, None) {
            let held: i128 = snap.holdings.iter().zip(&snap.quotes).map(|(h, q)| i128::from(h.qty) * q.price_usd.micros()).sum();
            let t0 = held + snap.cash.usd_buying_power.micros();
            for p in &plans {
                for l in &p.legs {
                    let i = tgt.index_of(&l.symbol).unwrap();
                    let cur = i128::from(snap.holdings[i].qty) * snap.quotes[i].price_usd.micros();
                    let want = t0 * i128::from(tgt.assets[i].weight_bp) / 10_000;
                    let moved = i128::from(l.qty) * l.ref_price_usd.micros();
                    match l.side {
                        Side::Sell => prop_assert!(cur - moved >= want - 1),
                        Side::Buy => prop_assert!(cur + moved <= want + l.ref_price_usd.micros() / 2 + 1),
                    }
                }
            }
        }
    }
}

/// Issue #190: a Korean stock at 70,000 won in the target.
fn won_case() -> (Target, Snapshot) {
    (
        target(&[("005930", 2000), ("SPY", 8000)], Policy::Full, 500),
        snapshot(&[("005930", 3, "70000"), ("SPY", 10, "500")], "1000"),
    )
}

#[test]
fn a_target_with_a_korean_symbol_is_blocked_for_every_reason() {
    let (t, snap) = won_case();
    for (reason, usd) in [
        (Reason::Band, None),
        (Reason::Calendar, None),
        (Reason::Contribution, None),
        (Reason::Contribution, Some(d("2000"))),
    ] {
        let out = run(&t, &snap, reason, usd).unwrap();
        assert_eq!(out, Outcome::Blocked(vec![Code::ConfigInvalid]));
    }
}

/// The hash is the one `make_plan` gave for this input before the rule.
#[test]
fn the_replay_still_derives_the_hash_an_older_binary_recorded() {
    let (t, snap) = won_case();
    let (cfg, ctx) = (Config::default(), ctx_ok(&snap));
    let out = replay_plan(
        &PlanInput {
            target: &t,
            snapshot: &snap,
            config: &cfg,
            reason: Reason::Band,
            contribution_usd: None,
            now: t_now(),
            context: &ctx,
        },
        &mut || "P".into(),
    );
    assert_eq!(
        plans(out.unwrap())[0].plan_hash,
        "def2034c8632d85c68b0b6cc8511bfa987e2dc7afe1a0baa3c7dee088cb89f16"
    );
}
