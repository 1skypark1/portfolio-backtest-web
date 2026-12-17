//! Section 8.7 O10 with 8.9 R4 (finding F6, issue #88): an order ack reads the CLOSED list back to the day of the order it names,
//! so a closed order that the window of a check no longer covers is not taken for one that the broker does not have.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::order::OrderState;
use pbl_account::snapshot::Side;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

const DAY_MS: i64 = 86_400_000;
const HALF_AN_HOUR: i64 = 30 * 60_000;

async fn started() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Regular).await;
    h.advance(1_000);
    h
}

/// The ledger has an order as closed with no fill. The gateway is off for some days, and the first check afterwards finds one
/// share filled.
async fn mismatch_after(days_without_a_check: i64) -> (Harness, String) {
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    h.ctl.close_order(&id);
    h.advance(HALF_AN_HOUR);
    assert_eq!(h.check(CheckKind::Regular).await.reconcile_ok, Some(true));

    h.advance(days_without_a_check * DAY_MS);
    let h = h.restart();
    h.ctl.fill_order(&id, 1, "500.00");
    h.advance(HALF_AN_HOUR);
    h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);
    h.advance(1_000);
    (h, id)
}

/// The owner accepts the order as the broker shows it and resumes.
async fn clear(h: &Harness, id: &str) {
    let (gw, id) = (h.gw.clone(), id.to_string());
    tokio::task::spawn_blocking(move || {
        gw.ack_order(&id).unwrap();
        gw.resume(&[Code::ReconcileMismatch], false).unwrap();
    })
    .await
    .unwrap();
}

/// What the ledger says of the order.
fn recorded(h: &Harness, id: &str) -> (OrderState, u64) {
    let core = h.gw.core.lock().unwrap();
    let tracked = core.view.orders[id].tracked;
    (tracked.state, tracked.filled_qty)
}

/// What the ledger says of the order after the owner's ack, where the broker shows one share filled.
async fn after_the_ack(days_without_a_check: i64) -> (OrderState, u64) {
    let (h, id) = mismatch_after(days_without_a_check).await;
    clear(&h, &id).await;
    assert!(h.ctl.order(&id).is_some(), "the broker still has the order");
    recorded(&h, &id)
}

#[tokio::test(flavor = "multi_thread")]
async fn an_ack_does_not_record_an_order_outside_its_window_as_absent() {
    assert_eq!(after_the_ack(5).await, (OrderState::ClosedPartial, 1));
}

/// The control: the same steps without the days between.
#[tokio::test(flavor = "multi_thread")]
async fn an_ack_on_the_same_day_records_the_fill() {
    assert_eq!(after_the_ack(0).await, (OrderState::ClosedPartial, 1));
}

/// The other half of O10: the window covers the day of the order, and the broker does not have it.
#[tokio::test(flavor = "multi_thread")]
async fn an_order_that_the_broker_no_longer_has_is_recorded_as_absent() {
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    h.advance(HALF_AN_HOUR);
    assert_eq!(h.check(CheckKind::Regular).await.reconcile_ok, Some(true));

    h.advance(5 * DAY_MS);
    let h = h.restart();
    h.ctl.remove_order(&id);
    h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);
    h.advance(1_000);
    clear(&h, &id).await;
    assert_eq!(recorded(&h, &id), (OrderState::Absent, 0));
}

/// The ledger has no order time for an order that is matched to a plan. The order is placed on the day of the plan and the
/// gateway records it only the day after, so the day it was recorded would be too late.
#[tokio::test(flavor = "multi_thread")]
async fn an_ack_of_an_order_matched_to_a_plan_reads_back_to_the_day_of_the_plan() {
    let h = started().await;
    let leg = {
        let core = h.gw.core.lock().unwrap();
        let plan = core.view.proposed_plans().next().expect("a plan");
        plan.plan.legs[0].clone()
    };
    let side = if leg.side == Side::Buy { "BUY" } else { "SELL" };
    let price = leg.limit_price_usd.to_string();
    let id = h
        .ctl
        .inject_manual_order(&leg.symbol, side, i64::try_from(leg.qty).unwrap(), &price);
    h.ctl.close_order(&id);
    let h = h.restart();
    h.advance(DAY_MS);
    h.refresh_days();
    h.check(CheckKind::Regular).await;
    assert_eq!(h.count("MANUAL_MATCHED"), 1);

    h.advance(5 * DAY_MS);
    h.refresh_days();
    let h = h.restart(); // a new token
    h.ctl.fill_order(&id, 1, &price);
    h.check(CheckKind::Regular).await;
    assert!(h.halt_codes().contains(&Code::ReconcileMismatch));
    h.advance(1_000);
    let (gw, order) = (h.gw.clone(), id.clone());
    tokio::task::spawn_blocking(move || gw.ack_order(&order).unwrap())
        .await
        .unwrap();
    assert_eq!(recorded(&h, &id), (OrderState::ClosedPartial, 1));
}

/// The window of the ack comes from the ledger, so a restart between the mismatch and the ack changes nothing.
#[tokio::test(flavor = "multi_thread")]
async fn after_a_restart_the_ack_still_reads_back_to_the_day_of_the_order() {
    let (h, id) = mismatch_after(5).await;
    let h = h.restart();
    h.check(CheckKind::Probe).await; // the one at start
    clear(&h, &id).await;
    assert_eq!(recorded(&h, &id), (OrderState::ClosedPartial, 1));
    let h = h.restart();
    assert_eq!(recorded(&h, &id), (OrderState::ClosedPartial, 1));
    h.advance(HALF_AN_HOUR);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
}
