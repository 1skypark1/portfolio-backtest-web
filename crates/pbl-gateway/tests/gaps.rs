//! Assertions the integration review (docs/m6/review.md R-B1, R-S5, R-S1) found missing from the scenario tests: the whole
//! F27 and F26 courses (ack, resume, no repeat, restart), F8 with a partial fill, F11 with listing delay and the A10 toggle,
//! F3 with the token count, F4 with the `Retry-After` wait and the missed day.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::plan_state::PlanState;
use pbl_account::snapshot::Side;
use pbl_gateway::clock::GwClock;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::scenarios as sc;
use pbl_toss_fake::{Clock, Scenario};

fn fixed() -> Scenario {
    Scenario::baseline_fixed(T0)
}

/// The F26 world (an open order three days old and a filled one from today) on the fake's fixed clock.
fn f26(variant: sc::F26Variant) -> Scenario {
    sc::f26_scenario(variant, Clock::Fixed(T0))
}

async fn ack(h: &Harness, id: &str) -> Result<(), pbl_gateway::ops::Refusal> {
    let gw = h.gw.clone();
    let id = id.to_string();
    tokio::task::spawn_blocking(move || gw.ack_order(&id))
        .await
        .unwrap()
}

async fn resume(h: &Harness, codes: &[Code]) -> Result<(), pbl_gateway::ops::Refusal> {
    let gw = h.gw.clone();
    let codes = codes.to_vec();
    tokio::task::spawn_blocking(move || gw.resume(&codes, false).map(|_| ()))
        .await
        .unwrap()
}

fn state_of(h: &Harness, id: &str) -> PlanState {
    h.gw.core.lock().unwrap().view.plans.get(id).unwrap().state
}

async fn reconciled_fixed() -> Harness {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    h
}

// ---------------------------------------------------------------------------------------------------------------
// F27: the whole course of a mismatch

#[tokio::test(flavor = "multi_thread")]
async fn f27_a_vanished_order_is_refused_until_acked_then_resumes_and_does_not_halt_again() {
    let h = start(f26(sc::F26Variant::OpenOrder)).await;
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    let id = sc::f26_order_ids(sc::F26Variant::OpenOrder)[0];
    ack(&h, id).await.unwrap();
    resume(&h, &[Code::UnknownOrder]).await.unwrap();

    // the broker loses the order the ledger knows
    assert!(sc::f27_order_vanishes(&h.ctl, id));
    h.advance(10 * 60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(false));
    assert!(h.halt_codes().contains(&Code::ReconcileMismatch));
    // before the ack: refused, and nothing changed
    let refusal = resume(&h, &[Code::ReconcileMismatch]).await.unwrap_err();
    assert_eq!(refusal.reason, "unacked-orders");
    assert!(h.halt_codes().contains(&Code::ReconcileMismatch));
    // after the ack the order is rebased (the broker no longer lists it: ABSENT) and the resume goes through
    ack(&h, id).await.unwrap();
    assert!(h.gw.ack_list().is_empty());
    resume(&h, &[Code::ReconcileMismatch]).await.unwrap();
    assert!(h.halt_codes().is_empty());
    // the same mismatch does not come back: the next reconciles are OK
    for _ in 0..2 {
        h.advance(10 * 60_000);
        let r = h.check(CheckKind::Probe).await;
        assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
        assert!(h.halt_codes().is_empty());
    }
    assert_eq!(h.count("RESUME"), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn f27_a_fill_that_shrinks_halts_with_a_mismatch() {
    let h = reconciled_fixed().await;
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 3, "500.00");
    h.ctl.fill_order(&id, 3, "500.00");
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(h.count("EXTERNAL_ORDER"), 1);
    // the broker now says 1 share filled, not 3 (and the holding with it): O9 forbids a fill that goes down
    assert!(sc::f27_fill_shrinks(&h.ctl, &id, 1, "500.00"));
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(false), "{:?}", r);
    assert!(h.halt_codes().contains(&Code::ReconcileMismatch));
    assert_eq!(h.gw.ack_list().len(), 1);
    // R2-N1: the course goes on. Before the ack the resume is refused; after it the order is rebased on what the broker says now
    // (one share), the resume goes through, and the same mismatch does not come back
    let refusal = resume(&h, &[Code::ReconcileMismatch]).await.unwrap_err();
    assert_eq!(refusal.reason, "unacked-orders");
    ack(&h, &id).await.unwrap();
    assert!(h.gw.ack_list().is_empty());
    // the holdings get `listGraceSec` to follow a fill that the lists took back, also when they seem to have followed (R7)
    let refusal = resume(&h, &[Code::ReconcileMismatch]).await.unwrap_err();
    assert_eq!(refusal.reason, "reconcile-not-ok");
    h.advance(120_000);
    resume(&h, &[Code::ReconcileMismatch]).await.unwrap();
    assert!(h.halt_codes().is_empty());
    for _ in 0..2 {
        h.advance(10 * 60_000);
        let r = h.check(CheckKind::Probe).await;
        assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
        assert!(h.halt_codes().is_empty(), "{:?}", h.halt_codes());
    }
}

// ---------------------------------------------------------------------------------------------------------------
// F26: the install-day variants

#[tokio::test(flavor = "multi_thread")]
async fn f26_a_recovered_ledger_stops_the_same_way() {
    let h = start_recovered(f26(sc::F26Variant::Both)).await;
    assert!(
        h.gw.core
            .lock()
            .unwrap()
            .view
            .genesis
            .as_ref()
            .unwrap()
            .recovered
    );
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(false));
    assert!(h.halt_codes().contains(&Code::UnknownOrder));
    assert_eq!(
        h.gw.ack_list().len(),
        2,
        "both the open order and today's order need their own ack"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn f26_a_partial_ack_does_not_resume_and_no_plan_appears_before_the_resume() {
    let h = start(f26(sc::F26Variant::Both)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    let ids = sc::f26_order_ids(sc::F26Variant::Both);
    ack(&h, ids[0]).await.unwrap();
    let refusal = resume(&h, &[Code::UnknownOrder]).await.unwrap_err();
    assert_eq!(refusal.reason, "unacked-orders");
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(r.codes.contains(&Code::UnknownOrder), "{:?}", r.codes);
    assert_eq!(h.count("PLAN_PROPOSED"), 0);
    ack(&h, ids[1]).await.unwrap();
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.codes.contains(&Code::UnknownOrder),
        "all acked, still halted until the resume: {:?}",
        r.codes
    );
    assert_eq!(h.count("PLAN_PROPOSED"), 0);
    resume(&h, &[Code::UnknownOrder]).await.unwrap();
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(h.halt_codes().is_empty());
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
}

/// R2-N2: with only a filled order of the day (no open order in the plan's symbols) nothing but the halt can keep a plan away.
/// The plan is absent before the resume and present after it, so the first assertion cannot pass for another reason.
#[tokio::test(flavor = "multi_thread")]
async fn f26_the_halt_alone_keeps_the_plan_away_until_the_resume() {
    let h = start(f26(sc::F26Variant::TodayOrder)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    assert!(h.halt_codes().contains(&Code::UnknownOrder));
    let ids = sc::f26_order_ids(sc::F26Variant::TodayOrder);
    ack(&h, ids[0]).await.unwrap();
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(r.codes.contains(&Code::UnknownOrder), "{:?}", r.codes);
    assert!(
        !r.codes.contains(&Code::OpenOrdersPresent),
        "the world has no open order: only the halt blocks ({:?})",
        r.codes
    );
    assert!(r.proposed.is_empty());
    assert_eq!(h.count("PLAN_PROPOSED"), 0);
    resume(&h, &[Code::UnknownOrder]).await.unwrap();
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert!(r.codes.is_empty(), "{:?}", r.codes);
    assert!(
        h.count("PLAN_PROPOSED") >= 1,
        "after the resume the same world gets a plan: {:?}",
        r
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn f26_the_halt_survives_a_restart() {
    let h = start(f26(sc::F26Variant::OpenOrder)).await;
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    let owed = h.gw.ack_list();
    assert_eq!(owed.len(), 1);
    let h = h.restart();
    assert!(h.halt_codes().contains(&Code::UnknownOrder));
    assert_eq!(h.gw.ack_list(), owed);
}

/// The course L8 lists is HALT, EXTERNAL_ORDER per target, RECONCILE. If the service dies after the first two, there is no
/// RECONCILE yet: the first reconcile runs again, the order is not written twice, and one ack covers both halts.
#[tokio::test(flavor = "multi_thread")]
async fn f26_a_death_after_the_halt_is_recovered_by_running_the_first_reconcile_again() {
    use pbl_account::event::{Event, ExternalOrder, Halt, HaltBy};
    use pbl_account::order::OrderState;
    let h = start(f26(sc::F26Variant::OpenOrder)).await;
    h.past_first_reconcile_grace();
    let id = sc::f26_order_ids(sc::F26Variant::OpenOrder)[0].to_string();
    {
        let now = h.gw.clock.now();
        let mut core = h.gw.core.lock().unwrap();
        core.commit(
            now,
            &Event::Halt(Halt {
                codes: vec![Code::UnknownOrder],
                by: HaltBy::System,
                order_ids: Some(vec![id.clone()]),
            }),
        )
        .unwrap();
        core.commit(
            now,
            &Event::ExternalOrder(ExternalOrder {
                order_id: id.clone(),
                symbol: "SPY".into(),
                side: Side::Buy,
                qty: 2,
                filled_qty: 0,
                state: OrderState::Accepted,
                ordered_at: pbl_account::time::Millis(T0 - 3 * 86_400_000),
            }),
        )
        .unwrap();
    }
    let h = h.restart();
    assert!(
        h.halt_codes().contains(&Code::UnknownOrder),
        "the halt is still in force"
    );
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(false));
    assert_eq!(h.count("EXTERNAL_ORDER"), 1);
    assert_eq!(h.count("HALT"), 2);
    ack(&h, &id).await.unwrap();
    assert!(h.gw.ack_list().is_empty());
    resume(&h, &[Code::UnknownOrder]).await.unwrap();
    assert!(h.halt_codes().is_empty());
}

// ---------------------------------------------------------------------------------------------------------------
// F8: a partial fill, and DONE without a condition

/// SPY and QQQ at 50/50, SPY already at its share and $5000 of cash: the only thing to do is one funded buy of QQQ, many shares.
async fn one_leg_world() -> Harness {
    spy_qqq_world("5000").await
}

/// The same with $20000 of cash: SPY ($5000) is below its half too, so the plan buys both, two funded legs.
async fn two_leg_world() -> Harness {
    spy_qqq_world("20000").await
}

/// SPY and QQQ at 50/50 with 10 SPY, no QQQ and `cash` USD, after the first reconcile and the check that proposes the plan.
async fn spy_qqq_world(cash: &str) -> Harness {
    spy_qqq_world_proposing(cash, 1).await
}

/// The same world, where the proposing check makes `plans` plans.
async fn spy_qqq_world_proposing(cash: &str, plans: usize) -> Harness {
    use pbl_account::target::{Policy, Rule, Target, TargetAsset};
    let h = start(fixed()).await;
    h.ctl.remove_holding("TLT");
    h.ctl.remove_holding("QQQ");
    h.ctl.set_usd_buying_power(cash);
    let a = |s: &str| TargetAsset {
        symbol: s.into(),
        weight_bp: 5000,
        lower_bp: None,
        upper_bp: None,
    };
    h.gw.propose_target(Target {
        assets: vec![a("QQQ"), a("SPY")],
        rule: Rule::Band {
            band_bp: 500,
            policy: Policy::Full,
        },
        cooldown_hours: 0,
    })
    .unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), plans, "{:?}", r.codes);
    h
}

fn the_open_plan(h: &Harness) -> pbl_account::plan::Plan {
    h.gw.core
        .lock()
        .unwrap()
        .view
        .proposed_plans()
        .next()
        .unwrap()
        .plan
        .clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn f8_a_fully_filled_single_leg_plan_is_done() {
    let h = one_leg_world().await;
    let plan = the_open_plan(&h);
    assert_eq!(plan.legs.len(), 1, "this world has exactly one leg");
    let leg = &plan.legs[0];
    assert!(leg.qty >= 2, "enough shares to fill in part: {}", leg.qty);
    let side = if leg.side == Side::Buy { "BUY" } else { "SELL" };
    let id = sc::f08_inject_leg(
        &h.ctl,
        &leg.symbol,
        side,
        leg.qty as i64,
        &leg.limit_price_usd.to_string(),
    );
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    assert_eq!(h.count("MANUAL_MATCHED"), 1);
    assert_eq!(state_of(&h, &plan.plan_id), PlanState::Executing);
    sc::f08_fill_and_close(
        &h.ctl,
        &id,
        leg.qty as i64,
        &leg.limit_price_usd.to_string(),
    );
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(state_of(&h, &plan.plan_id), PlanState::Done);
    assert_eq!(h.count("FILL_OBSERVED"), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn f8_a_partly_filled_then_closed_order_expires_the_bound_plan_at_that_check() {
    let h = one_leg_world().await;
    let plan = the_open_plan(&h);
    let leg = &plan.legs[0];
    let id = place(&h, leg);
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    sc::f08_fill_and_close(&h.ctl, &id, 1, &leg.limit_price_usd.to_string());
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(
        r.reconcile_ok,
        Some(true),
        "the fill explains the position: {:?}",
        r
    );
    assert_eq!(
        order_state(&h, &id),
        pbl_account::order::OrderState::ClosedPartial
    );
    // R-O3 as P13 now has it: the bound plan ends with its order, before its cutoff
    assert_eq!(
        plan_states(&h, &plan.plan_id),
        [PlanState::Executing, PlanState::Expired]
    );
}

// ---------------------------------------------------------------------------------------------------------------
// F38: one plan across the time boundaries (section 8.5 P3, P11, P13; ADR 0002). 2026-11-04 is EST in New York: the cutoff is
// 15:00 (20:00Z), the close 16:00 (21:00Z) and the first check after the close 16:30 (21:30Z). T0 is 11:00 (16:00Z). The
// scheduler runs no regular check at or after the cutoff: between the cutoff and the post-close check only a start-up probe
// (a restart) or an owner's reconcile looks, so the tests use a probe there.

const CUTOFF: i64 = T0 + 4 * 3_600_000;
const CLOSE: i64 = T0 + 5 * 3_600_000;

/// Moves both clocks to `at`.
fn advance_to(h: &Harness, at: i64) {
    let now = h.clock.now().0;
    assert!(at > now, "{at} is not after {now}");
    h.advance(at - now);
}

/// The owner places the leg in the broker's app: same symbol, side, quantity and limit price.
fn place(h: &Harness, leg: &pbl_account::plan::Leg) -> String {
    let side = if leg.side == Side::Buy { "BUY" } else { "SELL" };
    sc::f08_inject_leg(
        &h.ctl,
        &leg.symbol,
        side,
        leg.qty as i64,
        &leg.limit_price_usd.to_string(),
    )
}

/// The plan's `PLAN_STATE` records, in ledger order.
fn plan_states(h: &Harness, id: &str) -> Vec<PlanState> {
    h.events()
        .iter()
        .filter_map(|(_, _, e)| match e {
            pbl_account::event::Event::PlanState(s) if s.plan_id == id => Some(s.state),
            _ => None,
        })
        .collect()
}

fn order_state(h: &Harness, id: &str) -> pbl_account::order::OrderState {
    h.gw.core
        .lock()
        .unwrap()
        .view
        .orders
        .get(id)
        .unwrap()
        .tracked
        .state
}

#[tokio::test(flavor = "multi_thread")]
async fn f38_bound_and_filled_before_the_cutoff_the_plan_is_done() {
    // bound at one check and filled at a later one: executing, then done
    let h = one_leg_world().await;
    let plan = the_open_plan(&h);
    let leg = &plan.legs[0];
    let id = place(&h, leg);
    h.advance(60_000);
    h.check(CheckKind::Regular).await;
    assert_eq!(state_of(&h, &plan.plan_id), PlanState::Executing);
    h.ctl
        .fill_order(&id, leg.qty as i64, &leg.limit_price_usd.to_string());
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(h.clock.now().0 < CUTOFF);
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(
        plan_states(&h, &plan.plan_id),
        [PlanState::Executing, PlanState::Done]
    );

    // bound and filled by the same check: done at once (placed after the last reconcile, so R5 counts its fill)
    let h = one_leg_world().await;
    let plan = the_open_plan(&h);
    let leg = &plan.legs[0];
    h.advance(60_000);
    let id = place(&h, leg);
    h.ctl
        .fill_order(&id, leg.qty as i64, &leg.limit_price_usd.to_string());
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(plan_states(&h, &plan.plan_id), [PlanState::Done]);
    assert_eq!(h.count("FILL_OBSERVED"), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn f38_bound_before_the_cutoff_and_filled_after_the_close_is_executing_then_done() {
    let h = one_leg_world().await;
    let plan = the_open_plan(&h);
    let leg = &plan.legs[0];
    let id = place(&h, leg);
    h.advance(60_000);
    h.check(CheckKind::Regular).await;
    assert_eq!(state_of(&h, &plan.plan_id), PlanState::Executing);
    // past the cutoff, before the close (a restart's probe): the order is still live and the plan does not expire
    advance_to(&h, CUTOFF + 30 * 60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(state_of(&h, &plan.plan_id), PlanState::Executing);
    // the order fills at the close; the first check after the close sees it
    advance_to(&h, CLOSE);
    h.ctl
        .fill_order(&id, leg.qty as i64, &leg.limit_price_usd.to_string());
    advance_to(&h, CLOSE + 30 * 60_000);
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(
        plan_states(&h, &plan.plan_id),
        [PlanState::Executing, PlanState::Done]
    );
    assert_eq!(h.count("FILL_OBSERVED"), 1);
    assert!(h.halt_codes().is_empty(), "{:?}", h.halt_codes());
}

#[tokio::test(flavor = "multi_thread")]
async fn f38_bound_and_ended_unfilled_or_partly_filled_after_the_close_expires() {
    for filled in [0, 1] {
        let h = one_leg_world().await;
        let plan = the_open_plan(&h);
        let leg = &plan.legs[0];
        let id = place(&h, leg);
        h.advance(60_000);
        h.check(CheckKind::Regular).await;
        advance_to(&h, CUTOFF + 30 * 60_000);
        h.check(CheckKind::Probe).await;
        assert_eq!(state_of(&h, &plan.plan_id), PlanState::Executing);
        advance_to(&h, CLOSE);
        if filled > 0 {
            h.ctl
                .fill_order(&id, filled, &leg.limit_price_usd.to_string());
        }
        h.ctl.close_order(&id);
        advance_to(&h, CLOSE + 30 * 60_000);
        let r = h.check(CheckKind::PostClose).await;
        assert_eq!(r.reconcile_ok, Some(true), "{filled}: {:?}", r);
        let want = if filled > 0 {
            pbl_account::order::OrderState::ClosedPartial
        } else {
            pbl_account::order::OrderState::ClosedUnfilled
        };
        assert_eq!(order_state(&h, &id), want);
        assert_eq!(
            plan_states(&h, &plan.plan_id),
            [PlanState::Executing, PlanState::Expired],
            "{filled}"
        );
        assert_eq!(h.count("FILL_OBSERVED"), filled as usize);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn f38_only_some_legs_bound_at_the_cutoff_the_plan_expires_and_the_bound_fill_is_still_recorded()
 {
    let h = two_leg_world().await;
    let plan = the_open_plan(&h);
    assert_eq!(plan.legs.len(), 2, "this world has two legs");
    let leg = &plan.legs[0];
    let id = place(&h, leg);
    h.advance(60_000);
    h.check(CheckKind::Regular).await;
    assert_eq!(h.count("MANUAL_MATCHED"), 1);
    assert_eq!(state_of(&h, &plan.plan_id), PlanState::Proposed);
    // no other leg is placed; the bound order fills at the close, and the post-close check is the first past the cutoff
    advance_to(&h, CLOSE);
    h.ctl
        .fill_order(&id, leg.qty as i64, &leg.limit_price_usd.to_string());
    advance_to(&h, CLOSE + 30 * 60_000);
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(plan_states(&h, &plan.plan_id), [PlanState::Expired]);
    // the bound order's fill is recorded and reconciled all the same
    assert_eq!(h.count("FILL_OBSERVED"), 1);
    assert_eq!(order_state(&h, &id), pbl_account::order::OrderState::Filled);
}

#[tokio::test(flavor = "multi_thread")]
async fn f38_the_last_leg_placed_just_before_the_cutoff_is_bound_by_the_post_close_check() {
    for last_fills in [true, false] {
        let h = two_leg_world().await;
        let plan = the_open_plan(&h);
        let first = place(&h, &plan.legs[0]);
        h.advance(60_000);
        h.check(CheckKind::Regular).await;
        assert_eq!(state_of(&h, &plan.plan_id), PlanState::Proposed);
        // the second leg goes in five minutes before the cutoff, after the last regular check
        advance_to(&h, CUTOFF - 5 * 60_000);
        let second = place(&h, &plan.legs[1]);
        // both fill at the close, or the second ends unfilled
        advance_to(&h, CLOSE);
        for (id, leg, fills) in [
            (&first, &plan.legs[0], true),
            (&second, &plan.legs[1], last_fills),
        ] {
            if fills {
                h.ctl
                    .fill_order(id, leg.qty as i64, &leg.limit_price_usd.to_string());
            } else {
                h.ctl.close_order(id);
            }
        }
        advance_to(&h, CLOSE + 30 * 60_000);
        let r = h.check(CheckKind::PostClose).await;
        assert_eq!(r.reconcile_ok, Some(true), "{last_fills}: {:?}", r);
        assert_eq!(h.count("MANUAL_MATCHED"), 2, "{last_fills}");
        // bound and settled in the same check, straight from PROPOSED (P11)
        let want = if last_fills {
            PlanState::Done
        } else {
            PlanState::Expired
        };
        assert_eq!(plan_states(&h, &plan.plan_id), [want], "{last_fills}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn f38_an_order_placed_after_the_cutoff_is_not_bound_and_the_plan_expires() {
    let h = one_leg_world().await;
    let plan = the_open_plan(&h);
    let leg = &plan.legs[0];
    advance_to(&h, CUTOFF + 20 * 60_000);
    let id = place(&h, leg);
    advance_to(&h, CLOSE);
    h.ctl
        .fill_order(&id, leg.qty as i64, &leg.limit_price_usd.to_string());
    advance_to(&h, CLOSE + 30 * 60_000);
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(r.reconcile_ok, Some(true), "the fill is explained: {:?}", r);
    assert_eq!(h.count("MANUAL_MATCHED"), 0);
    assert_eq!(h.count("EXTERNAL_ORDER"), 1);
    assert_eq!(plan_states(&h, &plan.plan_id), [PlanState::Expired]);
}

#[tokio::test(flavor = "multi_thread")]
async fn f38_a_breach_seen_again_while_the_plan_is_executing_makes_no_new_plan() {
    let h = one_leg_world().await;
    let plan = the_open_plan(&h);
    let id = place(&h, &plan.legs[0]);
    h.advance(60_000);
    h.check(CheckKind::Regular).await;
    assert_eq!(state_of(&h, &plan.plan_id), PlanState::Executing);
    // still before the cutoff; QQQ is still below its band (the order has not filled). Here the live bound order also blocks
    // through P2 (`OPEN_ORDERS_PRESENT`): a new plan would buy QQQ again. The rule on its own, with nothing else blocking, is
    // `p11_while_a_plan_is_executing_...` in tests/judgment.rs.
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(r.proposed.is_empty(), "{:?}", r);
    assert!(r.codes.contains(&Code::OpenOrdersPresent), "{:?}", r.codes);
    assert_eq!(h.count("PLAN_PROPOSED"), 1);
    assert_eq!(plan_states(&h, &plan.plan_id), [PlanState::Executing]);
    assert_eq!(h.push.kinds().len(), 1, "no second plan notice");
    // filled: the executing plan is done
    h.ctl.fill_order(
        &id,
        plan.legs[0].qty as i64,
        &plan.legs[0].limit_price_usd.to_string(),
    );
    h.advance(30 * 60_000);
    h.check(CheckKind::Regular).await;
    assert_eq!(
        plan_states(&h, &plan.plan_id),
        [PlanState::Executing, PlanState::Done]
    );
}

// ---------------------------------------------------------------------------------------------------------------
// #30: a short-of-dollars rebalance (section 8.5 P9, P13). Only funded plans are binding candidates, so the owner's sells go to
// the `sellsOnly` plan, not to the unfunded `full` proposed before it; the `full` expires unbound at the first check past the
// cutoff. Same schedule as F38: regular checks before the cutoff, a probe between the cutoff and the close, the post-close check.

/// 10 SPY ($5000) and $100 of cash against SPY and QQQ at 50/50: selling 5 SPY is not counted towards the QQQ buy (P6), so the
/// check proposes the unfunded `full` and then its `sellsOnly`. Returns the two plans.
async fn short_world() -> (Harness, pbl_account::plan::Plan, pbl_account::plan::Plan) {
    let h = spy_qqq_world_proposing("100", 2).await;
    let (full, sells) = unfunded_full_and_sells_only(&h);
    assert_eq!(sells.legs.len(), 1, "one sell: {:?}", sells.legs);
    assert!(
        full.legs
            .iter()
            .any(|l| l.side == Side::Buy && l.symbol == "QQQ"),
        "{:?}",
        full.legs
    );
    let full_sell = full.legs.iter().find(|l| l.side == Side::Sell).unwrap();
    let sell = &sells.legs[0];
    assert_eq!(
        (&full_sell.symbol, full_sell.qty, full_sell.limit_price_usd),
        (&sell.symbol, sell.qty, sell.limit_price_usd),
        "the same sell in both plans"
    );
    (h, full, sells)
}

/// The two open plans of a short-of-dollars check, in proposal order: the unfunded `full`, then its `sellsOnly` (P9).
fn unfunded_full_and_sells_only(h: &Harness) -> (pbl_account::plan::Plan, pbl_account::plan::Plan) {
    use pbl_account::plan::Variant;
    let (full, sells) = {
        let core = h.gw.core.lock().unwrap();
        let mut open: Vec<_> = core.view.proposed_plans().collect();
        open.sort_by_key(|p| p.proposed_seq);
        assert_eq!(open.len(), 2);
        (open[0].plan.clone(), open[1].plan.clone())
    };
    assert_eq!((full.variant, full.funded), (Variant::Full, false));
    assert_eq!((sells.variant, sells.funded), (Variant::SellsOnly, true));
    (full, sells)
}

/// The `MANUAL_MATCHED` records as (orderId, planId, legNo).
fn bindings(h: &Harness) -> Vec<(String, String, u32)> {
    h.events()
        .iter()
        .filter_map(|(_, _, e)| match e {
            pbl_account::event::Event::ManualMatched(m) => {
                Some((m.order_id.clone(), m.plan_id.clone(), m.leg_no))
            }
            _ => None,
        })
        .collect()
}

fn current(h: &Harness) -> serde_json::Value {
    pbl_gateway::api::plans_current(&h.gw)["plan"].clone()
}

fn leg_matches(plan: &serde_json::Value) -> Vec<(String, String)> {
    plan["legs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| {
            (
                l["side"].as_str().unwrap().to_string(),
                l["match"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn p13_the_owners_sells_go_to_sells_only_which_executes_then_is_done_and_the_unfunded_full_expires()
 {
    let (h, full, sells) = short_world().await;
    // before any order: the screen leads with the unfunded `full`, nothing bound
    let shown = current(&h);
    assert_eq!(shown["planId"], full.plan_id.as_str());
    assert_eq!(shown["alternatives"][0]["planId"], sells.plan_id.as_str());
    assert!(
        leg_matches(&shown).iter().all(|(_, m)| m == "none"),
        "{shown}"
    );

    // the owner places the sell in the broker's app, as the screen says; the next regular check binds it to `sellsOnly`
    let id = place(&h, &sells.legs[0]);
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(bindings(&h), [(id.clone(), sells.plan_id.clone(), 1)]);
    assert_eq!(h.count("EXTERNAL_ORDER"), 0);
    assert_eq!(plan_states(&h, &sells.plan_id), [PlanState::Executing]);
    assert_eq!(state_of(&h, &full.plan_id), PlanState::Proposed);
    // the executing `sellsOnly` leads the screen, its leg bound
    let shown = current(&h);
    assert_eq!(shown["planId"], sells.plan_id.as_str());
    assert_eq!(shown["state"], "EXECUTING");
    assert_eq!(leg_matches(&shown), [("SELL".into(), "matched".into())]);

    // a later regular check before the cutoff, the breach still there: while `sellsOnly` executes no new plan is made, the open
    // unfunded `full` is not superseded and nothing is announced (P11). The live sell also blocks through P2 here; the P11 rule
    // alone is `p11_while_a_plan_is_executing_...` in tests/judgment.rs.
    let notices = h.push.kinds().len();
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(h.clock.now().0 < CUTOFF);
    assert!(r.proposed.is_empty(), "{:?}", r);
    assert_eq!(h.count("PLAN_PROPOSED"), 2);
    assert_eq!(plan_states(&h, &full.plan_id), []);
    assert_eq!(plan_states(&h, &sells.plan_id), [PlanState::Executing]);
    assert_eq!(h.push.kinds().len(), notices, "no new plan notice");

    // past the cutoff, before the close (a restart's probe): the unfunded `full` expires unbound, `sellsOnly` still executes
    advance_to(&h, CUTOFF + 30 * 60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(plan_states(&h, &full.plan_id), [PlanState::Expired]);
    assert_eq!(plan_states(&h, &sells.plan_id), [PlanState::Executing]);

    // the sell fills at the close; the post-close check settles `sellsOnly`
    advance_to(&h, CLOSE);
    h.ctl.fill_order(
        &id,
        sells.legs[0].qty as i64,
        &sells.legs[0].limit_price_usd.to_string(),
    );
    advance_to(&h, CLOSE + 30 * 60_000);
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(
        plan_states(&h, &sells.plan_id),
        [PlanState::Executing, PlanState::Done]
    );
    assert_eq!(plan_states(&h, &full.plan_id), [PlanState::Expired]);
    assert_eq!(bindings(&h).len(), 1);
    assert_eq!(h.count("FILL_OBSERVED"), 1);
    assert!(h.halt_codes().is_empty(), "{:?}", h.halt_codes());
    // the day's executed plan stays on the screen
    let shown = current(&h);
    assert_eq!(shown["planId"], sells.plan_id.as_str());
    assert_eq!(shown["state"], "DONE");
}

#[tokio::test(flavor = "multi_thread")]
async fn p13_without_a_probe_after_the_cutoff_the_post_close_check_settles_both_plans() {
    // the real schedule with no restart: the last regular check before the cutoff, then the post-close check
    let (h, full, sells) = short_world().await;
    advance_to(&h, CUTOFF - 5 * 60_000);
    let id = place(&h, &sells.legs[0]);
    advance_to(&h, CLOSE);
    h.ctl.fill_order(
        &id,
        sells.legs[0].qty as i64,
        &sells.legs[0].limit_price_usd.to_string(),
    );
    advance_to(&h, CLOSE + 30 * 60_000);
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(bindings(&h), [(id, sells.plan_id.clone(), 1)]);
    // bound and settled in the same check, straight from PROPOSED (P11)
    assert_eq!(plan_states(&h, &sells.plan_id), [PlanState::Done]);
    assert_eq!(plan_states(&h, &full.plan_id), [PlanState::Expired]);
}

/// 10 SPY ($5000), 20 TLT ($1900) and $100 of cash against QQQ 60%, SPY 30%, TLT 10%: two sells and an unfunded QQQ buy, so
/// the `sellsOnly` has two legs and can be bound in part.
async fn two_sell_short_world() -> (Harness, pbl_account::plan::Plan, pbl_account::plan::Plan) {
    use pbl_account::target::{Policy, Rule, Target, TargetAsset};
    let h = start(fixed()).await;
    h.ctl.remove_holding("QQQ");
    h.ctl.set_usd_buying_power("100");
    let a = |s: &str, w: u32| TargetAsset {
        symbol: s.into(),
        weight_bp: w,
        lower_bp: None,
        upper_bp: None,
    };
    h.gw.propose_target(Target {
        assets: vec![a("QQQ", 6000), a("SPY", 3000), a("TLT", 1000)],
        rule: Rule::Band {
            band_bp: 500,
            policy: Policy::Full,
        },
        cooldown_hours: 0,
    })
    .unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 2, "{:?}", r.codes);
    let (full, sells) = unfunded_full_and_sells_only(&h);
    assert_eq!(sells.legs.len(), 2, "two sells: {:?}", sells.legs);
    (h, full, sells)
}

#[tokio::test(flavor = "multi_thread")]
async fn p13_while_sells_only_is_bound_in_part_the_screen_shows_it_on_the_unfunded_full_and_a_buy_of_the_full_binds_to_nothing()
 {
    let (h, full, sells) = two_sell_short_world().await;
    let (first, second) = (&sells.legs[0], &sells.legs[1]);
    // the owner places one of the two sells, and the unfunded plan's QQQ buy too
    let sold = place(&h, first);
    let buy = full.legs.iter().find(|l| l.side == Side::Buy).unwrap();
    let bought = place(&h, buy);
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(
        bindings(&h),
        [(sold.clone(), sells.plan_id.clone(), first.leg_no)]
    );
    // the buy is bound to nothing and compared with nothing
    assert_eq!(h.count("EXTERNAL_ORDER"), 1);
    assert_eq!(state_of(&h, &sells.plan_id), PlanState::Proposed);
    assert_eq!(state_of(&h, &full.plan_id), PlanState::Proposed);
    // the screen leads with the unfunded `full`: a sell shows its `sellsOnly` leg's binding, the buy is never bound
    let shown = current(&h);
    assert_eq!(shown["planId"], full.plan_id.as_str());
    let want: Vec<(String, String)> = full
        .legs
        .iter()
        .map(|l| {
            let m = if l.side == Side::Sell && l.symbol == first.symbol {
                "matched"
            } else {
                "none"
            };
            (
                if l.side == Side::Buy { "BUY" } else { "SELL" }.to_string(),
                m.to_string(),
            )
        })
        .collect();
    assert_eq!(leg_matches(&shown), want);

    // the second sell goes in five minutes before the cutoff, after the last regular check; everything fills at the close
    advance_to(&h, CUTOFF - 5 * 60_000);
    let sold2 = place(&h, second);
    advance_to(&h, CLOSE);
    for (id, l) in [(&sold, first), (&sold2, second), (&bought, buy)] {
        h.ctl
            .fill_order(id, l.qty as i64, &l.limit_price_usd.to_string());
    }
    advance_to(&h, CLOSE + 30 * 60_000);
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(
        r.reconcile_ok,
        Some(true),
        "the buy's fill is explained too: {:?}",
        r
    );
    assert_eq!(bindings(&h).len(), 2, "both sells, not the buy");
    assert_eq!(plan_states(&h, &sells.plan_id), [PlanState::Done]);
    assert_eq!(plan_states(&h, &full.plan_id), [PlanState::Expired]);
    assert!(h.halt_codes().is_empty(), "{:?}", h.halt_codes());
}

#[tokio::test(flavor = "multi_thread")]
async fn p13_after_the_sells_only_is_skipped_a_sell_is_compared_with_nothing() {
    let (h, full, sells) = short_world().await;
    h.gw.skip_plan(&sells.plan_id).unwrap();
    // a sell of another quantity: no funded open plan has the leg, so it is external and the screen shows no difference
    let leg = &sells.legs[0];
    sc::f08_inject_leg(
        &h.ctl,
        &leg.symbol,
        "SELL",
        leg.qty as i64 - 1,
        &leg.limit_price_usd.to_string(),
    );
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(bindings(&h), []);
    assert_eq!(h.count("EXTERNAL_ORDER"), 1);
    let shown = current(&h);
    assert_eq!(shown["planId"], full.plan_id.as_str());
    assert!(
        leg_matches(&shown).iter().all(|(_, m)| m == "none"),
        "{shown}"
    );
}

// ---------------------------------------------------------------------------------------------------------------
// #193: which orders make a leg `different` on the screen (section 8.5 P11). The plan's own binding does not change.

/// The `match` of the one leg of the plan the screen shows.
fn only_match(h: &Harness) -> String {
    let shown = current(h);
    let legs = leg_matches(&shown);
    assert_eq!(legs.len(), 1, "{shown}");
    legs[0].1.clone()
}

/// The owner orders `qty` shares of the leg instead of what the plan says.
fn place_qty(h: &Harness, leg: &pbl_account::plan::Leg, qty: u64) -> String {
    let mut other = leg.clone();
    other.qty = qty;
    place(h, &other)
}

#[tokio::test(flavor = "multi_thread")]
async fn i193_an_order_of_another_quantity_that_ended_without_a_fill_leaves_the_leg_to_place() {
    for status in ["CANCELED", "REJECTED"] {
        let h = one_leg_world().await;
        let plan = the_open_plan(&h);
        let leg = &plan.legs[0];
        h.advance(60_000);
        let id = place_qty(&h, leg, leg.qty * 10);
        h.advance(60_000);
        h.check(CheckKind::Probe).await;
        assert_eq!(only_match(&h), "different", "{status}: the order is live");

        h.ctl.close_order(&id);
        h.ctl.edit_order(&id, |o| o.status = status.into());
        h.advance(60_000);
        h.check(CheckKind::Probe).await;
        assert_eq!(
            order_state(&h, &id),
            pbl_account::order::OrderState::ClosedUnfilled
        );
        assert_eq!(state_of(&h, &plan.plan_id), PlanState::Proposed);
        assert_eq!(only_match(&h), "none", "{status}: nothing was bought");

        // placed again as the plan says, it binds
        place(&h, leg);
        h.advance(60_000);
        h.check(CheckKind::Probe).await;
        assert_eq!(only_match(&h), "matched", "{status}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn i193_an_order_of_another_quantity_that_filled_in_part_or_in_full_stays_different() {
    for filled in [1, 2] {
        let h = one_leg_world().await;
        let plan = the_open_plan(&h);
        let leg = &plan.legs[0];
        assert!(leg.qty > 2, "{}", leg.qty);
        h.advance(60_000);
        let id = place_qty(&h, leg, 2);
        sc::f08_fill_and_close(&h.ctl, &id, filled, &leg.limit_price_usd.to_string());
        h.advance(60_000);
        let r = h.check(CheckKind::Probe).await;
        assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
        assert!(order_state(&h, &id).is_terminal());
        assert_eq!(only_match(&h), "different", "{filled} of 2 filled");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn i193_an_order_from_before_the_plan_is_not_compared_with_it() {
    let h = one_leg_world().await;
    let morning = the_open_plan(&h);
    let leg = &morning.legs[0];
    // one share instead of the plan's many, filled: the next regular check plans the rest
    h.advance(60_000);
    let id = place_qty(&h, leg, 1);
    h.ctl.fill_order(&id, 1, &leg.limit_price_usd.to_string());
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 1, "{:?}", r);
    assert_eq!(state_of(&h, &morning.plan_id), PlanState::Superseded);
    let later = the_open_plan(&h);
    assert_ne!(later.legs[0].qty, 1);
    assert_eq!(only_match(&h), "none", "the order was the morning plan's");

    // an order of another quantity placed for the new plan still is
    h.advance(60_000);
    place_qty(&h, &later.legs[0], 1);
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    assert_eq!(only_match(&h), "different");
}

#[tokio::test(flavor = "multi_thread")]
async fn i193_an_order_seen_late_is_judged_by_when_it_was_placed() {
    // (milliseconds from the plan's `createdAt`, what the screen says)
    for (placed, want) in [(-1, "none"), (0, "different")] {
        let h = one_leg_world().await;
        let plan = the_open_plan(&h);
        let leg = &plan.legs[0];
        h.advance(60_000);
        let id = place_qty(&h, leg, 1);
        h.ctl
            .edit_order(&id, |o| o.ordered_at_ms = plan.created_at.0 + placed);
        h.advance(60_000);
        h.check(CheckKind::Probe).await;
        assert_eq!(h.count("EXTERNAL_ORDER"), 1);
        assert_eq!(only_match(&h), want, "{placed} ms");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn i193_an_order_bound_to_an_earlier_plan_is_not_compared_with_the_next_one() {
    let h = one_leg_world().await;
    let morning = the_open_plan(&h);
    let leg = &morning.legs[0];
    h.advance(60_000);
    let id = place(&h, leg);
    h.ctl
        .fill_order(&id, leg.qty as i64, &leg.limit_price_usd.to_string());
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    assert_eq!(state_of(&h, &morning.plan_id), PlanState::Done);
    // more dollars the same day: both halves are bought, in other quantities
    h.ctl.set_usd_buying_power("40000");
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 1, "{:?}", r);
    let later = the_open_plan(&h);
    let again = later.legs.iter().find(|l| l.symbol == leg.symbol).unwrap();
    assert_ne!(again.qty, leg.qty);
    let shown = current(&h);
    assert_eq!(shown["planId"], later.plan_id.as_str());
    assert!(
        leg_matches(&shown).iter().all(|(_, m)| m == "none"),
        "{shown}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn i193_an_order_accepted_as_gone_is_judged_by_the_fill_the_lists_last_showed() {
    for (filled, want) in [(0, "none"), (1, "different")] {
        let h = one_leg_world().await;
        let plan = the_open_plan(&h);
        let leg = &plan.legs[0];
        h.advance(60_000);
        let id = place_qty(&h, leg, 3);
        if filled > 0 {
            h.ctl
                .fill_order(&id, filled, &leg.limit_price_usd.to_string());
        }
        h.advance(60_000);
        h.check(CheckKind::Probe).await;
        assert_eq!(only_match(&h), "different", "{filled} filled, live");
        h.ctl.remove_order(&id);
        h.advance(10 * 60_000);
        h.check(CheckKind::Probe).await;
        ack(&h, &id).await.unwrap();
        assert_eq!(order_state(&h, &id), pbl_account::order::OrderState::Absent);
        assert_eq!(state_of(&h, &plan.plan_id), PlanState::Proposed);
        assert_eq!(only_match(&h), want, "{filled} filled, gone");
        // read again from the ledger
        let h = h.restart();
        assert_eq!(only_match(&h), want, "{filled} filled, after a restart");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn i193_a_sell_of_the_unfunded_full_is_compared_the_same_way() {
    let (h, full, sells) = short_world().await;
    let leg = &sells.legs[0];
    let sell_match = |h: &Harness| {
        let shown = current(h);
        assert_eq!(shown["planId"], full.plan_id.as_str());
        let legs = leg_matches(&shown);
        legs.into_iter().find(|(s, _)| s == "SELL").unwrap().1
    };
    h.advance(60_000);
    let id = place_qty(&h, leg, leg.qty - 1);
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    assert_eq!(sell_match(&h), "different");
    h.ctl.close_order(&id);
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    assert_eq!(sell_match(&h), "none");
}

#[tokio::test(flavor = "multi_thread")]
async fn i193_only_an_open_plan_is_an_alternative() {
    let (h, full, sells) = short_world().await;
    assert_eq!(
        current(&h)["alternatives"],
        serde_json::json!([{"variant": "sellsOnly", "planId": sells.plan_id, "funded": true}])
    );
    h.gw.skip_plan(&sells.plan_id).unwrap();
    let shown = current(&h);
    assert_eq!(shown["planId"], full.plan_id.as_str());
    assert_eq!(shown["alternatives"], serde_json::json!([]));
}

/// A contribution (`buysOnly`, P4) is trimmed into P6 (P7), so it is always funded and stays a binding candidate: owner step M
/// (two manual contribution plans) is not changed by #30. 10 SPY and 12 QQQ at 50/50 are inside the band; $3000 of cash.
#[tokio::test(flavor = "multi_thread")]
async fn p13_a_contribution_plan_is_funded_so_its_buys_are_bound_and_it_is_done() {
    use pbl_account::plan::{Reason, Variant};
    use pbl_account::target::{Policy, Rule, Target, TargetAsset};
    let h = start(fixed()).await;
    h.ctl.remove_holding("TLT");
    h.ctl.set_holding("QQQ", 12, "400");
    h.ctl.set_usd_buying_power("3000");
    let a = |s: &str| TargetAsset {
        symbol: s.into(),
        weight_bp: 5000,
        lower_bp: None,
        upper_bp: None,
    };
    h.gw.propose_target(Target {
        assets: vec![a("QQQ"), a("SPY")],
        rule: Rule::Band {
            band_bp: 500,
            policy: Policy::Full,
        },
        cooldown_hours: 0,
    })
    .unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 1, "{:?}", r.codes);
    let plan = the_open_plan(&h);
    assert_eq!(
        (plan.reason, plan.variant, plan.funded),
        (Reason::Contribution, Variant::BuysOnly, true)
    );
    assert!(plan.legs.iter().all(|l| l.side == Side::Buy));
    // every leg placed before the next regular check, which binds them all; all fill at the close
    let ids: Vec<String> = plan.legs.iter().map(|l| place(&h, l)).collect();
    h.advance(60_000);
    h.check(CheckKind::Regular).await;
    assert_eq!(state_of(&h, &plan.plan_id), PlanState::Executing);
    advance_to(&h, CLOSE);
    for (id, l) in ids.iter().zip(&plan.legs) {
        h.ctl
            .fill_order(id, l.qty as i64, &l.limit_price_usd.to_string());
    }
    advance_to(&h, CLOSE + 30 * 60_000);
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(bindings(&h).len(), plan.legs.len());
    assert_eq!(
        plan_states(&h, &plan.plan_id),
        [PlanState::Executing, PlanState::Done]
    );
}

// ---------------------------------------------------------------------------------------------------------------
// F9 (R-S1): the plan stays PROPOSED while a conflicting live order blocks new plans

#[tokio::test(flavor = "multi_thread")]
async fn f9_the_old_plan_stays_proposed_and_new_plans_are_blocked() {
    let h = reconciled_fixed().await;
    h.advance(60_000);
    h.check(CheckKind::Regular).await;
    let old = the_open_plan(&h).plan_id;
    sc::f09_stage(&h.ctl);
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(h.count("EXTERNAL_ORDER"), 1);
    assert!(r.codes.contains(&Code::OpenOrdersPresent), "{:?}", r.codes);
    assert!(r.proposed.is_empty());
    assert_eq!(
        state_of(&h, &old),
        PlanState::Proposed,
        "not superseded: no new plan replaced it"
    );
}

// ---------------------------------------------------------------------------------------------------------------
// F11: listing delay and the A10 toggle

#[tokio::test(flavor = "multi_thread")]
async fn f11_orders_that_are_not_listed_yet_raise_no_mismatch_and_appear_later() {
    let mut s = sc::f11_scenario(10 * 60_000);
    s.clock = Clock::Fixed(T0);
    let h = start(s).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true));
    let ids = sc::f11_stage(&h.ctl, 6);
    // inside the delay the six orders are not listed (R7): no external order, no mismatch; the position nets to zero
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(h.count("EXTERNAL_ORDER"), 0);
    assert!(h.halt_codes().is_empty());
    // after the delay they are listed, recorded once, and still explain nothing wrongly. They are older than the baseline and show
    // filled, so the holdings get one wait to catch up (R7)
    h.advance(11 * 60_000);
    let r = h.check(CheckKind::Probe).await;
    assert!(r.reconcile_deferred, "{:?}", r);
    assert_eq!(h.count("EXTERNAL_ORDER"), ids.len());
    h.advance(121_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(h.count("EXTERNAL_ORDER"), ids.len());
    assert!(h.halt_codes().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn f11_a10_a_manual_order_the_api_does_not_list_leaves_its_fill_unexplained() {
    for listed in [true, false] {
        let h = reconciled_fixed().await;
        h.ctl.set_toggles(|t| t.a10_manual_orders_listed = listed);
        h.advance(1_000);
        let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
        h.ctl.fill_order(&id, 1, "500.00");
        h.ctl.close_order(&id);
        h.advance(60_000);
        let r = h.check(CheckKind::Probe).await;
        if listed {
            assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
            assert_eq!(h.count("EXTERNAL_ORDER"), 1);
        } else {
            // R5 with R7: first seen, it waits for the list; once `listGraceSec` has passed and the next check comes it is unexplained
            assert_eq!(r.reconcile_ok, None, "{:?}", r);
            assert!(r.codes.contains(&Code::ReconcileStale), "{:?}", r.codes);
            h.advance(130_000);
            let r = h.check(CheckKind::Probe).await;
            assert_eq!(r.reconcile_ok, Some(false), "{:?}", r);
            assert_eq!(h.count("EXTERNAL_ORDER"), 0);
            assert!(h.gw.core.lock().unwrap().view.halt.position_unexplained);
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// F3 and F4 (R-S5)

#[tokio::test(flavor = "multi_thread")]
async fn f3_two_gateways_starting_together_issue_one_token() {
    use pbl_gateway::broker::Broker;
    use pbl_gateway::clock::ManualGwClock;
    use pbl_gateway::engine::TossTokenControl;
    use pbl_gateway::keys::{KeyStore, MemoryKeyStore};
    use pbl_gateway::run::{self, BrokerFactory, Options};
    use pbl_toss::{ClientCredentials, HostPolicy, ManualClock, TokenLock, TossClient};
    use std::sync::Arc;

    let mut scenario = sc::f03_concurrent_start();
    scenario.clock = Clock::Fixed(T0);
    let fake = pbl_toss_fake::start(scenario).await;
    let dir = tempdir("f3");
    std::fs::write(
        dir.join("settings.json"),
        r#"{"origin":"https://pbl.example.ts.net","rpId":"pbl.example.ts.net","bind":"127.0.0.1:0"}"#,
    )
    .unwrap();
    create_ledger(&dir, T0);
    let keys = Arc::new(MemoryKeyStore::default());
    keys.save_toss(
        pbl_toss_fake::FAKE_CLIENT_ID,
        pbl_toss_fake::FAKE_CLIENT_SECRET,
    )
    .unwrap();
    let base = fake.base_url();
    let factory: BrokerFactory = Arc::new(move |id, secret, lock: TokenLock, seq| {
        let cfg = pbl_toss::Config::new(&base, HostPolicy::loopback_http_for_tests())
            .map_err(|_| "config")?;
        let creds =
            ClientCredentials::new(pbl_toss::Secret::new(id), pbl_toss::Secret::new(secret));
        let client = Arc::new(
            TossClient::new(cfg, creds, lock, Arc::new(ManualClock::new()))
                .map_err(|_| "config")?,
        );
        let api: Arc<dyn pbl_toss::ReadApi + Send + Sync> = client.clone();
        Ok((
            Arc::new(Broker::new(api, seq)),
            Arc::new(TossTokenControl(client)) as _,
        ))
    });
    let opts = || Options {
        dir: dir.clone(),
        keys: keys.clone(),
        clock: Arc::new(ManualGwClock::new(T0)),
        broker_factory: Some(factory.clone()),
        sockets: handed_socket(),
    };
    let (a, b) = tokio::join!(run::start(opts()), run::start(opts()));
    let (running, refused) = match (a, b) {
        (Ok(r), Err(c)) | (Err(c), Ok(r)) => (r, c),
        _ => panic!("exactly one of two simultaneous starts must win"),
    };
    assert_eq!(refused, Code::TokenLockHeld);
    // the winner's start-up probe issues the token; give it the slowed token endpoint's time
    for _ in 0..40 {
        if fake.control().token_issues() >= 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    assert_eq!(
        fake.control().token_issues(),
        1,
        "one token for the one running gateway"
    );
    running.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn f4_the_client_waits_out_retry_after_before_the_next_read() {
    let mut s = sc::f04_rate_limited(1, 1);
    s.clock = Clock::Fixed(T0);
    let h = start_with_system_clock(s).await;
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.codes, vec![Code::RateLimited]);
    assert!(h.halt_codes().is_empty());
    // the next attempt right away: the client holds the group back for the Retry-After second, so the next request to the
    // same group leaves at least about a second after the 429
    let limited = h
        .ctl
        .requests()
        .into_iter()
        .find(|q| q.status == 429)
        .expect("a 429");
    let r = h.check(CheckKind::Regular).await;
    assert!(!r.codes.contains(&Code::RateLimited), "{:?}", r.codes);
    let after = h
        .ctl
        .requests()
        .into_iter()
        .find(|q| q.seq > limited.seq && q.path == limited.path)
        .expect("the retried read");
    assert!(
        after.elapsed_ms >= limited.elapsed_ms + 900,
        "Retry-After 1 s was honoured: {} -> {}",
        limited.elapsed_ms,
        after.elapsed_ms
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn f4_a_window_lost_to_rate_limits_is_a_missed_day_in_the_shadow_report() {
    use pbl_account::time::Millis;
    use pbl_gateway::nytime::parse_rfc3339;
    use pbl_gateway::shadow::{self, TradingDay};
    // start before the open (12:00Z), so the day opens after the shadow's start
    let start_ms = parse_rfc3339("2026-11-04T12:00:00.000Z").unwrap().0;
    let mut s = Scenario::baseline_fixed(start_ms);
    s.token_ttl_sec = 100_000_000;
    let h = start_at(s, start_ms).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true));
    // from now on every read is told to wait: the whole window passes without a completed check
    h.ctl.add_fault(
        pbl_toss_fake::Fault::rate_limited(1)
            .on_path("/api/v1/")
            .times(10_000),
    );
    let midnight = parse_rfc3339("2026-11-04T00:00:00.000Z").unwrap().0;
    for min in [14 * 60 + 40, 15 * 60 + 10, 15 * 60 + 40, 16 * 60 + 10] {
        let target = midnight + i64::from(min) * 60_000;
        let now = h.clock_ms();
        h.advance(target - now);
        h.refresh_days();
        let r = h.check(CheckKind::Regular).await;
        assert_eq!(r.codes, vec![Code::RateLimited]);
    }
    let day = TradingDay {
        date: pbl_account::time::TradingDate::parse("2026-11-04").unwrap(),
        open: Millis(parse_rfc3339("2026-11-04T14:30:00.000Z").unwrap().0),
        close: Millis(parse_rfc3339("2026-11-04T21:00:00.000Z").unwrap().0),
    };
    let now = parse_rfc3339("2026-11-04T22:00:00.000Z").unwrap().0;
    let core = h.gw.core.lock().unwrap();
    let r = shadow::report(&core, Millis(now), &[day], Some(0)).redacted;
    assert_eq!(
        (r.checks_expected, r.checks_done, r.errors),
        (1, 0, 1),
        "{r:?}"
    );
    assert!(r.blocks.iter().any(|b| b.code == Code::RateLimited));
}

/// R5: the baseline is as old as the holdings it holds, not as the moment the snapshot was stamped.
#[tokio::test(flavor = "multi_thread")]
async fn the_baseline_is_dated_by_the_holdings_read() {
    let h = reconciled_fixed().await;
    let core = h.gw.core.lock().unwrap();
    let (_, snap, _) = core.view.last_snapshot.clone().unwrap();
    let base = core.view.baseline.clone().unwrap();
    assert_eq!(base.at, snap.parts["holdings"]);
    assert!(base.at <= snap.taken_at);
}

/// R2-O4: more closed rows than one page holds, and none of them listed yet. Inside the delay nothing is a mismatch and nothing
/// is recorded; after it the whole set is read across the pages.
#[tokio::test(flavor = "multi_thread")]
async fn f11_paging_and_the_listing_delay_together() {
    let mut s = sc::f11_scenario(10 * 60_000);
    s.clock = Clock::Fixed(T0);
    let h = start(s).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true));
    let ids = sc::f11_stage(&h.ctl, 130);
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(h.count("EXTERNAL_ORDER"), 0);
    assert!(h.halt_codes().is_empty());
    h.advance(11 * 60_000);
    let closed_reads = |h: &Harness| {
        h.ctl
            .requests_to("/api/v1/orders")
            .iter()
            .filter(|q| q.query.contains("status=CLOSED"))
            .count()
    };
    let before = closed_reads(&h);
    let r = h.check(CheckKind::Probe).await;
    let pages = closed_reads(&h) - before;
    assert!(pages >= 2, "130 closed rows need more than one page of 100");
    // filled and older than the baseline: one wait for the holdings (R7), then the reconcile is OK
    assert!(r.reconcile_deferred, "{:?}", r);
    h.advance(121_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(h.count("EXTERNAL_ORDER"), ids.len());
    assert!(h.halt_codes().is_empty());
}
