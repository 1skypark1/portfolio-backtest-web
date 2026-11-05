mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_account::plan::{Reason, Variant};
use pbl_account::plan_state::PlanState;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

fn fixed() -> Scenario {
    Scenario::baseline_fixed(T0)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_ledger_waits_out_the_grace_then_reconciles_and_plans() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();

    // right after creation the first reconcile is not due (L8): no RECONCILE, the plan is blocked as stale
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, None);
    assert!(r.codes.contains(&Code::ReconcileStale), "{:?}", r.codes);
    assert_eq!(h.count("RECONCILE"), 0);
    assert!(r.proposed.is_empty());

    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true));
    assert!(r.codes.is_empty(), "{:?}", r.codes);
    assert_eq!(h.count("RECONCILE"), 1);
    // QQQ is 24% of the target holdings against 30% +/- 5: the band plan is proposed
    assert_eq!(r.proposed.len(), 1, "the $1000 of cash funds the whole restore");
    let core = h.gw.core.lock().unwrap();
    let plans: Vec<_> = core.view.plans.values().collect();
    assert!(plans.iter().all(|p| p.state == PlanState::Proposed));
    assert!(plans.iter().all(|p| p.plan.variant == Variant::Full && p.plan.reason == Reason::Band && p.plan.funded));
    // the snapshot behind them is on the chain and hashes to what the plan says
    let snap = core.view.snapshot_by_hash(&plans[0].plan.snapshot_hash).unwrap();
    assert_eq!(pbl_account::canon::hex(&snap.hash().unwrap()), plans[0].plan.snapshot_hash);
    drop(core);
    assert_eq!(h.push.kinds(), vec![pbl_notify::Kind::PlanReady]);
    assert_eq!(h.ctl.post_order_count(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_check_with_an_unchanged_plan_does_not_propose_again() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Regular).await;
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(r.proposed.is_empty(), "{:?}", r.proposed);
    assert!(r.plan_hash.is_some());
    assert_eq!(h.count("PLAN_PROPOSED"), 1);
    // the notification goes out once (N4)
    assert_eq!(h.push.kinds().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn every_check_records_a_forced_plan_hash_and_never_posts_an_order() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    assert!(r.forced_plan_hash.is_some());
    let last_check = h
        .events()
        .into_iter()
        .rev()
        .find_map(|(_, _, e)| match e {
            Event::Check(c) => Some(c),
            _ => None,
        })
        .unwrap();
    assert_eq!(last_check.forced_plan_hash, r.forced_plan_hash);
    assert_eq!(h.ctl.post_order_count(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn f26_a_new_ledger_with_a_live_order_halts_with_unknown_order() {
    use pbl_toss_fake::scenarios::{F26Variant, f26_scenario};
    let mut sc = f26_scenario(F26Variant::OpenOrder);
    sc.clock = pbl_toss_fake::Clock::Fixed(T0);
    let h = start(sc).await;
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(false));
    assert!(h.halt_codes().contains(&Code::UnknownOrder));
    // HALT, then EXTERNAL_ORDER per target, then RECONCILE{ok=false} (L8 order)
    let kinds = h.kinds();
    let halt_at = kinds.iter().position(|k| k == "HALT").unwrap();
    let rec_at = kinds.iter().position(|k| k == "RECONCILE").unwrap();
    assert!(halt_at < kinds.iter().position(|k| k == "EXTERNAL_ORDER").unwrap());
    assert!(kinds.iter().position(|k| k == "EXTERNAL_ORDER").unwrap() < rec_at);
    assert_eq!(h.push.kinds(), vec![pbl_notify::Kind::Attention]);
    // nothing can be resumed until every order is acked one by one
    let pending = h.gw.ack_list();
    assert!(!pending.is_empty());
    let refusal = h.gw.resume(&[Code::UnknownOrder], false).unwrap_err();
    assert_eq!(refusal.reason, "unacked_orders");
}

#[tokio::test(flavor = "multi_thread")]
async fn without_cash_the_full_plan_is_unfunded_and_a_sells_only_plan_comes_with_it() {
    let h = start(fixed()).await;
    h.ctl.set_usd_buying_power("0");
    h.ctl.set_holding("SPY", 20, "480"); // SPY far above its band, so the restore has a sell to offer
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 2, "{:?}", r.codes);
    let core = h.gw.core.lock().unwrap();
    let full = core.view.plans.values().find(|p| p.plan.variant == Variant::Full).unwrap();
    let sells = core.view.plans.values().find(|p| p.plan.variant == Variant::SellsOnly).unwrap();
    assert!(!full.plan.funded);
    assert!(sells.plan.funded);
    assert!(sells.plan.legs.iter().all(|l| l.side == pbl_account::snapshot::Side::Sell));
}

