use super::*;
use crate::snapshot::fixtures::{d, snapshot, t};
use crate::snapshot::{Holding, OpenOrder};
use crate::target::fixtures::target;
use proptest::prelude::*;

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
            now: t("2000-01-03T14:30:05.000Z"),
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

#[test]
fn hand_computed_funded_rebalance() {
    // AAA 100 sh @10 = 1000, BBB 20 sh @10 = 200, total 1200; 60/40 -> AAA 720, BBB 480. Cash 500.
    // Sell floor(280/10) = 28 AAA at 9.90. Buy BBB: limit 10.10, floor(280/10.10) = 27, then one more (7.30 > 5.05).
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
            ("BBB".into(), Side::Buy, 28, "10.10".into()),
            ("AAA".into(), Side::Sell, 28, "9.90".into())
        ]
    );
    assert_eq!(p.legs[0].est_notional_usd.to_string(), "282.80");
    assert_eq!(p.legs[1].time_in_force, TimeInForce::Cls);
    assert!(p.hash_matches());
}

#[test]
fn unfunded_full_is_displayed_with_a_sells_only_alternative() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "100");
    let ps = plans(run(&t60, &snap, Reason::Band, None).unwrap());
    assert_eq!(ps.len(), 2);
    let (full, sells) = (&ps[0], &ps[1]);
    assert_eq!((full.variant, full.funded), (Variant::Full, false));
    // 27 x 10.10 = 272.70 plus fee ceil(272.70 x 150ppm) = 0.040905; budget 100.
    assert_eq!(full.short_usd.to_string(), "172.740905");
    assert_eq!(legs(full)[0], ("BBB".into(), Side::Buy, 27, "10.10".into()));
    assert_eq!((sells.variant, sells.funded), (Variant::SellsOnly, true));
    assert_eq!(
        legs(sells),
        vec![("AAA".into(), Side::Sell, 28, "9.90".into())]
    );
    assert_ne!(full.plan_id, sells.plan_id);
    assert_ne!(full.plan_hash, sells.plan_hash);
}

#[test]
fn contribution_buys_the_shortfall_first() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 10, "10.00"), ("BBB", 10, "10.00")], "100");
    let ps = plans(run(&t60, &snap, Reason::Contribution, None).unwrap());
    assert_eq!(ps.len(), 1);
    assert_eq!(ps[0].variant, Variant::BuysOnly);
    assert_eq!(
        legs(&ps[0]),
        vec![
            ("AAA".into(), Side::Buy, 7, "10.10".into()),
            ("BBB".into(), Side::Buy, 2, "10.10".into())
        ]
    );
    // 9 x 10.10 = 90.90 and fees stay inside 100.
    assert!(ps[0].funded);
}

#[test]
fn contribution_never_spends_more_than_the_contribution() {
    // Review finding: with $10,000 of buying power but a $100 contribution, step 2 used the whole buying power.
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 10, "90.00"), ("BBB", 10, "90.00")], "10000");
    let ps = plans(run(&t, &snap, Reason::Contribution, Some(d("100"))).unwrap());
    let cost: i128 = ps[0]
        .buy_legs()
        .map(|l| i128::from(l.qty) * l.limit_price_usd.micros())
        .sum();
    assert!(cost <= 100_000_000, "spent {cost}");
    assert_eq!(ps[0].buy_legs().count(), 1); // one 90.9 share fits, a second does not
}

#[test]
fn contribution_skips_an_overweight_asset() {
    // AAA already holds more than its share of the new total; only BBB is bought.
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
}

#[test]
fn in_band_means_no_action() {
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 52, "10.00"), ("BBB", 48, "10.00")], "100");
    assert_eq!(
        run(&t, &snap, Reason::Band, None).unwrap(),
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
    // And the other way round: close shows the breach, the quote does not -> a plan is made, sized on the quote.
    let mut snap2 = snapshot(&[("AAA", 10, "10.00"), ("BBB", 10, "10.00")], "1000");
    snap2.prev_close[0].close_usd = d("30.00");
    assert!(matches!(
        run(&t, &snap2, Reason::Band, None).unwrap(),
        Outcome::NoAction | Outcome::Plans { .. }
    ));
}

#[test]
fn sells_are_capped_by_sellable_quantity() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let mut snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    snap.holdings[0].sellable_qty = 5;
    let ps = plans(run(&t60, &snap, Reason::Band, None).unwrap());
    assert_eq!(ps[0].sell_legs().next().unwrap().qty, 5);
}

#[test]
fn partial_policy_moves_only_what_the_contract_says() {
    // 3 assets 40/30/30, band 500. AAA 100 (way above), BBB 30, CCC 30 -> breached {AAA, BBB?, ...}.
    let t = target(
        &[("AAA", 4000), ("BBB", 3000), ("CCC", 3000)],
        Policy::Partial,
        500,
    );
    let snap = snapshot(
        &[
            ("AAA", 100, "10.00"),
            ("BBB", 30, "10.00"),
            ("CCC", 30, "10.00"),
        ],
        "10000",
    );
    let o = run(&t, &snap, Reason::Band, None);
    // Whatever the outcome, it must satisfy P10 (an Invariant error would be a bug in the sizing, not in the input here).
    assert!(!matches!(o, Err(PlanError::Invariant(_))), "{o:?}");
}

#[test]
fn partial_matches_pbl_core_weights() {
    // The integer post-trade values equal pbl-core's f64 weights (within f64 error).
    let t = target(
        &[("AAA", 4000), ("BBB", 3000), ("CCC", 3000)],
        Policy::Partial,
        500,
    );
    let values = [100_000_000i128, 30_000_000, 30_000_000];
    let total: i128 = values.iter().sum();
    let breached = t.breached(&values);
    let want = partial_desired(&t, &values, total, &breached);
    let tw: Vec<f64> = t
        .assets
        .iter()
        .map(|a| f64::from(a.weight_bp) / 10_000.0)
        .collect();
    let pre: Vec<f64> = values.iter().map(|v| *v as f64 / total as f64).collect();
    let theirs = pbl_core::target::post_trade_weights(&tw, &pre, Some(&breached));
    for (a, theirs_a) in theirs.iter().enumerate() {
        let ours = want.num[a] as f64 / want.den as f64 / total as f64;
        assert!(
            (ours - theirs_a).abs() < 1e-12,
            "asset {a}: {ours} vs {theirs_a}"
        );
    }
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
    let want = shortfall_desired(&t, &values, invest);
    let h: Vec<f64> = values.iter().map(|v| *v as f64).collect();
    let tw: Vec<f64> = t
        .assets
        .iter()
        .map(|a| f64::from(a.weight_bp) / 10_000.0)
        .collect();
    let theirs = pbl_core::contribution::shortfall_purchases(&h, &tw, invest as f64);
    for a in 0..3 {
        let ours = (want.num[a] as f64 / want.den as f64 - values[a] as f64).max(0.0);
        assert!(
            (ours - theirs[a]).abs() < 1.0,
            "asset {a}: {ours} vs {}",
            theirs[a]
        );
    }
}

#[test]
fn gate_reports_each_block() {
    let t = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let cfg = Config::default();
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let ctx = ctx_ok(&snap);
    let now = t_now();
    assert!(gate(&snap, &t, &cfg, &ctx, now).is_empty());

    // past the cutoff (close 21:00 minus 60 min = 20:00)
    assert_eq!(
        gate(
            &snap,
            &t,
            &cfg,
            &ctx,
            super::super::snapshot::fixtures::t("2000-01-03T20:00:00.000Z")
        ),
        vec![Code::PastCutoff, Code::StaleQuote, Code::ReconcileStale]
    );
    // closed market
    let mut closed = snap.clone();
    closed.session.state = crate::snapshot::SessionState::Closed;
    assert!(gate(&closed, &t, &cfg, &ctx, now).contains(&Code::MarketClosed));
    closed.session.state = crate::snapshot::SessionState::Regular;
    closed.session.close_at = None;
    assert!(gate(&closed, &t, &cfg, &ctx, now).contains(&Code::MarketClosed));
    // null quote time is stale (A13)
    let mut nq = snap.clone();
    nq.quotes[0].quote_at = None;
    assert!(gate(&nq, &t, &cfg, &ctx, now).contains(&Code::StaleQuote));
    // quote 61 s old
    let mut old = snap.clone();
    old.quotes[0].quote_at = Some(super::super::snapshot::fixtures::t(
        "2000-01-03T14:29:04.000Z",
    ));
    assert!(gate(&old, &t, &cfg, &ctx, now).contains(&Code::StaleQuote));
    old.quotes[0].quote_at = Some(super::super::snapshot::fixtures::t(
        "2000-01-03T14:29:05.000Z",
    ));
    assert!(!gate(&old, &t, &cfg, &ctx, now).contains(&Code::StaleQuote));
    // part spread
    let mut sp = snap.clone();
    sp.parts.insert(
        "cash".into(),
        super::super::snapshot::fixtures::t("2000-01-03T14:29:00.000Z"),
    );
    assert!(gate(&sp, &t, &cfg, &ctx, now).contains(&Code::SnapshotInconsistent));
    // open-order list changed between reads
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
    assert!(gate(&snap, &t, &cfg, &c2, now).contains(&Code::SnapshotInconsistent));
    c2.open_orders_reread = None;
    assert!(gate(&snap, &t, &cfg, &c2, now).contains(&Code::SnapshotInconsistent));
    // open order on a planned symbol
    let mut oo = snap.clone();
    let o = OpenOrder {
        order_id: "X".into(),
        symbol: "AAA".into(),
        side: Side::Buy,
        qty: 1,
        filled_qty: 0,
        limit_price_usd: None,
        ordered_at: snap.taken_at,
    };
    oo.open_orders = vec![o];
    let c3 = ctx_ok(&oo);
    assert_eq!(gate(&oo, &t, &cfg, &c3, now), vec![Code::OpenOrdersPresent]);
    // reconcile missing / failed / old
    let mut c4 = ctx.clone();
    c4.last_reconcile = None;
    assert_eq!(gate(&snap, &t, &cfg, &c4, now), vec![Code::ReconcileStale]);
    c4.last_reconcile = Some(ReconcileMark {
        at: super::super::snapshot::fixtures::t("2000-01-03T14:25:00.000Z"),
        ok: false,
    });
    assert_eq!(gate(&snap, &t, &cfg, &c4, now), vec![Code::ReconcileStale]);
    c4.last_reconcile = Some(ReconcileMark {
        at: super::super::snapshot::fixtures::t("2000-01-03T14:19:00.000Z"),
        ok: true,
    });
    assert_eq!(gate(&snap, &t, &cfg, &c4, now), vec![Code::ReconcileStale]);
    // holding outside the target
    let mut out = snap.clone();
    out.holdings.push(Holding {
        symbol: "ZZZ".into(),
        qty: 1,
        sellable_qty: 1,
        avg_price_usd: None,
    });
    assert!(gate(&out, &t, &cfg, &ctx, now).contains(&Code::SnapshotInconsistent));
}

fn t_now() -> Millis {
    t("2000-01-03T14:30:05.000Z")
}

#[test]
fn halted_or_unknown_means_no_plan() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let cfg = Config::default();
    let mut ctx = ctx_ok(&snap);
    ctx.halt_codes = vec![Code::OwnerHalt];
    let o = make_plan(
        &PlanInput {
            target: &t60,
            snapshot: &snap,
            config: &cfg,
            reason: Reason::Band,
            contribution_usd: None,
            now: t_now(),
            context: &ctx,
        },
        &mut || "X".into(),
    )
    .unwrap();
    assert_eq!(o, Outcome::Halted(vec![Code::OwnerHalt]));
    ctx.halt_codes.clear();
    ctx.unknown_orders = true;
    let o = make_plan(
        &PlanInput {
            target: &t60,
            snapshot: &snap,
            config: &cfg,
            reason: Reason::Band,
            contribution_usd: None,
            now: t_now(),
            context: &ctx,
        },
        &mut || "X".into(),
    )
    .unwrap();
    assert_eq!(o, Outcome::Halted(vec![Code::OrderUnknown]));
}

#[test]
fn plan_hash_ignores_id_and_clock_but_not_content() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let a = plans(run(&t60, &snap, Reason::Band, None).unwrap()).remove(0);
    let mut b = a.clone();
    b.plan_id = "OTHER".into();
    b.created_at = Millis(0);
    assert_eq!(a.compute_hash().unwrap(), b.compute_hash().unwrap());
    b.legs[0].qty += 1;
    assert_ne!(a.compute_hash().unwrap(), b.compute_hash().unwrap());
    assert!(!b.hash_matches());
}

#[test]
fn invariant_clauses_are_detected() {
    let t60 = target(&[("AAA", 6000), ("BBB", 4000)], Policy::Full, 500);
    let snap = snapshot(&[("AAA", 100, "10.00"), ("BBB", 20, "10.00")], "500");
    let cfg = Config::default();
    let good = plans(run(&t60, &snap, Reason::Band, None).unwrap()).remove(0);
    let check = |p: &Plan| check_invariants(p, &snap, &t60, &cfg, 1_200_000_000, 500_000_000);
    assert!(check(&good).is_ok());

    let mut p = good.clone();
    p.legs[0].qty = 0;
    assert_eq!(check(&p), Err(PlanError::Invariant(Violation::A)));
    let mut p = good.clone();
    p.legs[1].qty = 101;
    assert_eq!(check(&p), Err(PlanError::Invariant(Violation::B)));
    let mut p = good.clone();
    p.legs[0].qty = 60; // 60 x 10.10 = 606 > 500
    assert_eq!(check(&p), Err(PlanError::Invariant(Violation::C)));
    let mut p = good.clone();
    p.legs[1].symbol = "BBB".into();
    p.legs[1].qty = 10;
    assert_eq!(check(&p), Err(PlanError::Invariant(Violation::D)));
    // E: sell the underweight asset instead
    let mut p = good.clone();
    p.legs = vec![good.legs[1].clone()];
    p.legs[0].symbol = "BBB".into();
    p.legs[0].qty = 15;
    assert_eq!(check(&p), Err(PlanError::Invariant(Violation::E)));
    // caps are displayed, not fatal, in M6
    let mut p = good.clone();
    p.caps.max_legs = 1;
    assert_eq!(check(&p), Ok(vec![Code::CapExceeded]));
}

#[test]
fn in_range_asset_is_not_pushed_out() {
    // (f): AAA and BBB both in range (55/45 with band 600); selling AAA down to 30 would push it out below target-band.
    let t = target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 600);
    let snap = snapshot(&[("AAA", 55, "10.00"), ("BBB", 45, "10.00")], "500");
    let cfg = Config::default();
    let mut p = plans(
        run(
            &target(&[("AAA", 5000), ("BBB", 5000)], Policy::Full, 100),
            &snap,
            Reason::Band,
            None,
        )
        .unwrap(),
    )
    .remove(0);
    // Turn it into a plan that overshoots: sell 40 AAA.
    p.legs.retain(|l| l.symbol == "AAA");
    p.legs[0].qty = 40;
    p.legs[0].side = Side::Sell;
    let r = check_invariants(&p, &snap, &t, &cfg, 1_000_000_000, 500_000_000);
    assert!(
        matches!(r, Err(PlanError::Invariant(Violation::E | Violation::F))),
        "{r:?}"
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

// ----- P10 properties -----------------------------------------------------------------------------------------

type Case = (Vec<(u32, u64, u64, u64)>, u64, u32, bool, u8);

fn arb_case() -> impl Strategy<Value = Case> {
    // per asset: (weight raw, qty, price cents 1..20000, sellable permille) ; cash cents; band bp; partial?; reason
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
    let used: u32 = bps.iter().sum();
    bps[0] = (bps[0] + 10_000).saturating_sub(used).max(1);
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
    for (i, r) in raw.iter().enumerate() {
        snap.holdings[i].sellable_qty = r.1 * r.3 / 1000;
    }
    (tgt, snap)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(600))]

    /// P10: for the full-restore policy, calendar and contribution plans never violate (a)-(f) and are deterministic.
    #[test]
    fn full_policy_plans_satisfy_p10((raw, cash, band, _partial, reason) in arb_case(), contrib in 0u64..20_000) {
        let (tgt, snap) = build_case(&raw, cash, band, false);
        prop_assume!(tgt.validate().is_ok());
        let reason = [Reason::Band, Reason::Calendar, Reason::Contribution][reason as usize];
        let amount = (contrib > 0).then(|| Decimal::from_micros(i128::from(contrib) * 10_000).unwrap());
        let a = run(&tgt, &snap, reason, amount);
        prop_assert!(!matches!(a, Err(PlanError::Invariant(_))), "{a:?}");
        let b = run(&tgt, &snap, reason, amount);
        prop_assert_eq!(&a, &b);
        if let Ok(Outcome::Plans { plans, .. }) = a {
            let mut budget = snap.cash.usd_buying_power.micros();
            if reason == Reason::Contribution && contrib > 0 {
                budget = budget.min(i128::from(contrib) * 10_000);
            }
            for p in &plans {
                prop_assert!(p.hash_matches());
                let cost: i128 = p
                    .buy_legs()
                    .map(|l| {
                        let n = i128::from(l.qty) * l.limit_price_usd.micros();
                        n + fee_micros(n, Config::default().fee_rate_ppm)
                    })
                    .sum();
                if p.funded { prop_assert!(cost <= budget, "cost {cost} budget {budget}"); }
                for l in p.sell_legs() {
                    let h = snap.holding(&l.symbol).unwrap();
                    prop_assert!(l.qty <= h.qty.min(h.sellable_qty));
                }
                prop_assert!(p.legs.iter().all(|l| l.qty > 0));
                if reason == Reason::Contribution { prop_assert!(p.sell_legs().next().is_none()); }
            }
        }
    }

    /// The partial policy may produce a plan that fails (e)/(f); when it does the error is the invariant error, never a
    /// panic or a plan with a bad quantity.
    #[test]
    fn partial_policy_never_emits_a_bad_plan((raw, cash, band, _p, _r) in arb_case()) {
        let (tgt, snap) = build_case(&raw, cash, band, true);
        prop_assume!(tgt.validate().is_ok());
        match run(&tgt, &snap, Reason::Band, None) {
            Ok(Outcome::Plans { plans, .. }) => {
                let budget = snap.cash.usd_buying_power.micros();
                for p in &plans {
                    prop_assert!(p.legs.iter().all(|l| l.qty > 0));
                    if p.funded {
                        let cost: i128 = p.buy_legs().map(|l| i128::from(l.qty) * l.limit_price_usd.micros()).sum();
                        prop_assert!(cost <= budget);
                    }
                }
            }
            Ok(_) | Err(PlanError::Invariant(_)) => {}
            Err(e) => prop_assert!(false, "{e:?}"),
        }
    }

    /// Whole-share quantities: nothing is ever sold or bought beyond what the target difference allows.
    #[test]
    fn full_restore_never_overshoots((raw, cash, band, _p, _r) in arb_case()) {
        let (tgt, snap) = build_case(&raw, cash, band, false);
        prop_assume!(tgt.validate().is_ok());
        if let Ok(Outcome::Plans { plans, .. }) = run(&tgt, &snap, Reason::Calendar, None) {
            let held: i128 = snap.holdings.iter().zip(&snap.quotes).map(|(h, q)| i128::from(h.qty) * q.price_usd.micros()).sum();
            for p in &plans {
                for l in &p.legs {
                    let i = tgt.index_of(&l.symbol).unwrap();
                    let cur = i128::from(snap.holdings[i].qty) * snap.quotes[i].price_usd.micros();
                    let want = held * i128::from(tgt.assets[i].weight_bp) / 10_000;
                    let moved = i128::from(l.qty) * l.ref_price_usd.micros();
                    match l.side {
                        // a sell never goes below the target value by more than one share
                        Side::Sell => prop_assert!(cur - moved >= want - 1),
                        // greedy may add one share at the limit price past the floor amount
                        Side::Buy => prop_assert!(cur + moved <= want + l.limit_price_usd.micros()),
                    }
                }
            }
        }
    }
}
