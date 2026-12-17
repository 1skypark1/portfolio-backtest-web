//! Section 8.7 O10 with 8.9 R5 (finding F7, issue #89): an order that the owner acked as `ABSENT` keeps the fill that the lists last
//! showed in the baseline. That fill has explained its holding change already, so it explains none when the order comes back. The
//! order of these steps is checked as a model by the project skill verify-position-ack.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_account::order::OrderState;
use pbl_gateway::engine::CheckReport;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::{OrderSpec, Scenario};

async fn later(h: &Harness) -> CheckReport {
    h.advance(30 * 60_000);
    h.check(CheckKind::Regular).await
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

/// One share of a live two-share order is filled and explains its own change. Then the order is missing from the lists while the
/// holdings keep the share, and the check halts.
async fn missing_order() -> (Harness, OrderSpec) {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.advance(1_000);

    let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    h.ctl.fill_order(&id, 1, "500.00");
    assert_eq!(later(&h).await.reconcile_ok, Some(true));

    let order = h.ctl.order(&id).unwrap();
    h.ctl.remove_order(&id);
    later(&h).await;
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);
    (h, order)
}

/// The order is on the lists again, closed as it was.
fn comes_back(h: &Harness, mut order: OrderSpec) {
    order.status = "CANCELED".into();
    order.canceled_at_ms = Some(h.ctl.now_ms());
    h.ctl.inject_order(order);
}

/// The changes that some RECONCILE reported as unexplained, as (change, explained).
fn reported(h: &Harness) -> Vec<(i64, i64)> {
    let events = h.events().into_iter();
    let rows = events.filter_map(|(_, _, e)| match e {
        Event::Reconcile(r) => Some(r.positions),
        _ => None,
    });
    rows.flatten()
        .filter(|p| p.delta_qty != p.explained_qty)
        .map(|p| (p.delta_qty, p.explained_qty))
        .collect()
}

/// The changes that are reported when the order comes back with its old fill and one SPY share arrives by a transfer.
async fn transfer_when_it_comes_back(ack_while_absent: bool) -> Vec<(i64, i64)> {
    let (h, order) = missing_order().await;
    if ack_while_absent {
        clear(&h, &order.order_id).await;
    }
    comes_back(&h, order);
    h.ctl.transfer_in("SPY", 1, "500.00");
    for _ in 0..2 {
        later(&h).await;
    }
    reported(&h)
}

#[tokio::test(flavor = "multi_thread")]
async fn an_order_acked_as_absent_does_not_explain_a_change_when_it_comes_back() {
    assert_eq!(transfer_when_it_comes_back(true).await, [(1, 0)]);
}

/// The control: the same steps without the ack.
#[tokio::test(flavor = "multi_thread")]
async fn without_the_ack_the_transfer_is_reported() {
    assert_eq!(transfer_when_it_comes_back(false).await, [(1, 0)]);
}

/// The order comes back with a second fill, and both shares are in the holdings: only the second one is a new change.
#[tokio::test(flavor = "multi_thread")]
async fn an_order_that_comes_back_with_more_explains_only_what_it_gained() {
    let (h, mut order) = missing_order().await;
    clear(&h, &order.order_id).await;
    order.filled_quantity = order.quantity;
    let id = order.order_id.clone();
    comes_back(&h, order);
    h.ctl.transfer_in("SPY", 1, "500.00");
    later(&h).await;
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);
    assert_eq!(reported(&h), []);
    clear(&h, &id).await;
    let r = later(&h).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(r.plan_hash.is_some(), "{r:?}");
}

/// The fill is really taken back: the share leaves the holdings, and no order on the lists explains that.
#[tokio::test(flavor = "multi_thread")]
async fn a_share_that_leaves_after_the_ack_is_reported() {
    let (h, order) = missing_order().await;
    clear(&h, &order.order_id).await;
    h.ctl.transfer_in("SPY", -1, "500.00");
    for _ in 0..2 {
        later(&h).await;
    }
    assert_eq!(reported(&h), [(-1, 0)]);
}

/// What the fold of the ledger says of the order: its state, the fill in the baseline and the one the lists last showed.
fn folded(h: &Harness, id: &str) -> (OrderState, u64, u64) {
    let core = h.gw.core.lock().unwrap();
    let v = &core.view;
    let in_baseline = v.baseline.as_ref().unwrap().order_fills[id];
    (v.orders[id].tracked.state, in_baseline, v.order_fills[id])
}

/// The first day that the last CLOSED query asked for.
fn closed_read_from(h: &Harness) -> String {
    let queries = h.ctl.requests().into_iter().rev().map(|r| r.query);
    let closed = queries.into_iter().find(|q| q.contains("status=CLOSED"));
    let closed = closed.expect("a CLOSED query");
    let from = closed.split('&').find_map(|p| p.strip_prefix("from="));
    from.expect("never open-ended").to_string()
}

/// The kept fill is in the ledger, so a restart after the ack, and another after the `RECONCILE` that follows it, change nothing.
#[tokio::test(flavor = "multi_thread")]
async fn the_kept_fill_survives_a_restart_after_the_ack_and_after_the_next_reconcile() {
    let (h, order) = missing_order().await;
    let id = order.order_id.clone();
    let (gw, acked) = (h.gw.clone(), id.clone());
    tokio::task::spawn_blocking(move || gw.ack_order(&acked).unwrap())
        .await
        .unwrap();
    let kept = (OrderState::Absent, 1, 1);
    assert_eq!(folded(&h, &id), kept);
    let h = h.restart();
    assert_eq!(folded(&h, &id), kept);

    let reconciles = h.count("RECONCILE");
    assert_eq!(later(&h).await.reconcile_ok, Some(true));
    assert_eq!(h.count("RECONCILE"), reconciles + 1);
    assert_eq!(folded(&h, &id), kept);
    let h = h.restart();
    assert_eq!(folded(&h, &id), kept);

    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || gw.resume(&[Code::ReconcileMismatch], false).unwrap())
        .await
        .unwrap();
    comes_back(&h, order);
    h.ctl.transfer_in("SPY", 1, "500.00");
    later(&h).await;
    later(&h).await;
    assert_eq!(reported(&h), [(1, 0)]);

    h.gw.ack_position().unwrap();
    clear(&h, &id).await;
    assert_eq!(folded(&h, &id), (OrderState::ClosedPartial, 1, 1));
    let r = later(&h).await;
    assert!(r.plan_hash.is_some(), "{r:?}");
    let replay = pbl_gateway::shadow::replay(&h.gw.core.lock().unwrap()).unwrap();
    assert!(replay.plans_checked > 0);
    assert_eq!(replay.diffs, 0);
}

/// The fill of an `ABSENT` order is the baseline's, so the order does not hold the window of the CLOSED query open (R4).
#[tokio::test(flavor = "multi_thread")]
async fn an_order_acked_as_absent_does_not_hold_the_window_open() {
    let (h, order) = missing_order().await;
    clear(&h, &order.order_id).await;
    h.advance(5 * 86_400_000);
    let h = h.restart();
    later(&h).await;
    later(&h).await;
    // the last reconcile was on 2026-11-09, and the window starts a day before it
    assert_eq!(closed_read_from(&h), "2026-11-08");
}
