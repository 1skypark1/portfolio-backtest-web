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
    assert_eq!(
        r.proposed.len(),
        1,
        "the $1000 of cash funds the whole restore"
    );
    let core = h.gw.core.lock().unwrap();
    let plans: Vec<_> = core.view.plans.values().collect();
    assert!(plans.iter().all(|p| p.state == PlanState::Proposed));
    assert!(plans.iter().all(|p| p.plan.variant == Variant::Full
        && p.plan.reason == Reason::Band
        && p.plan.funded));
    // the snapshot behind them is on the chain and hashes to what the plan says
    let snap = core
        .view
        .snapshot_by_hash(&plans[0].plan.snapshot_hash)
        .unwrap();
    assert_eq!(
        pbl_account::canon::hex(&snap.hash().unwrap()),
        plans[0].plan.snapshot_hash
    );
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
    assert_eq!(refusal.reason, "unacked-orders");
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
    let full = core
        .view
        .plans
        .values()
        .find(|p| p.plan.variant == Variant::Full)
        .unwrap();
    let sells = core
        .view
        .plans
        .values()
        .find(|p| p.plan.variant == Variant::SellsOnly)
        .unwrap();
    assert!(!full.plan.funded);
    assert!(sells.plan.funded);
    assert!(
        sells
            .plan
            .legs
            .iter()
            .all(|l| l.side == pbl_account::snapshot::Side::Sell)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_restart_sees_the_same_state_from_the_ledger() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Regular).await;
    h.gw.owner_halt(pbl_account::event::HaltBy::OwnerPhone)
        .unwrap();
    let (head, plans, baseline, target) = {
        let core = h.gw.core.lock().unwrap();
        (
            core.view.head_seq,
            core.view.plans.len(),
            core.view.baseline.clone(),
            core.view.target.clone(),
        )
    };
    let dir = h.dir.clone();
    let Harness { gw, .. } = h;
    drop(gw);
    let core = pbl_gateway::core::Core::open(&dir).unwrap();
    assert_eq!(core.view.head_seq, head);
    assert_eq!(core.view.plans.len(), plans);
    assert_eq!(core.view.baseline, baseline);
    assert_eq!(core.view.target, target);
    // H1: the halt survives, and so does the open plan
    assert_eq!(core.view.halt_codes(), vec![Code::OwnerHalt]);
    assert_eq!(core.view.proposed_plans().count(), plans);
    assert!(core.view.has_reconcile);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_scheduler_probes_at_start_then_checks_through_the_window_and_once_after_the_close() {
    use pbl_gateway::schedule::CheckKind::*;
    let mut sc = fixed();
    sc.token_ttl_sec = 100_000_000;
    // start at 14:20Z: ten minutes before the 14:30Z open
    let start_ms = T0 - 100 * 60_000;
    let mut sc = Scenario {
        clock: pbl_toss_fake::Clock::Fixed(start_ms),
        ..sc
    };
    sc = sc.with_calendar(pbl_toss_fake::CalendarRule::Standard);
    let h = start_at(sc, start_ms).await;
    h.gw.propose_target(target_3()).unwrap();
    let mut ran: Vec<(i64, CheckKind)> = Vec::new();
    // one beat every 15 seconds for the whole US day: 14:20Z to 22:30Z
    let beats = (8 * 3600 + 10 * 60) / 15;
    for i in 0..beats {
        let gw = h.gw.clone();
        let k = tokio::task::spawn_blocking(move || gw.tick())
            .await
            .unwrap();
        if let Some(k) = k {
            ran.push((i * 15, k));
        }
        h.advance(15_000);
    }
    let kinds: Vec<_> = ran.iter().map(|(_, k)| *k).collect();
    assert_eq!(kinds[0], Probe, "the first look is the start-up probe");
    let regular: Vec<_> = ran
        .iter()
        .filter(|(_, k)| *k == Regular)
        .map(|(t, _)| *t)
        .collect();
    // first at open + 10 min (14:40Z = 1200 s in), then every 30 minutes while before the cutoff (20:00Z)
    assert_eq!(regular[0], 1200);
    assert!(
        regular.windows(2).all(|w| w[1] - w[0] >= 1800),
        "{regular:?}"
    );
    assert!(
        *regular.last().unwrap() < (20 * 3600 - 14 * 3600 - 20 * 60),
        "no planning check at or after the cutoff"
    );
    assert_eq!(
        kinds.iter().filter(|k| **k == PostClose).count(),
        1,
        "one look after the close"
    );
    assert!(h.halt_codes().is_empty());
    assert_eq!(h.ctl.post_order_count(), 0);
}
