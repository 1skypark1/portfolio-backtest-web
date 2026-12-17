//! Section 8.9 R5 after a `RECONCILE_MISMATCH` (finding F4, issue #77): the fill that the order lists showed in the mismatch is part
//! of the next baseline, so it explains a holding change once. The order of these steps is checked as a model by the project
//! skill verify-position-ack.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_gateway::engine::CheckReport;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;
use std::collections::BTreeMap;

/// The unexplained changes that some RECONCILE reported, per symbol.
fn reported(h: &Harness, symbol: &str) -> bool {
    h.events().iter().any(|(_, _, e)| match e {
        Event::Reconcile(r) => r
            .positions
            .iter()
            .any(|p| p.symbol == symbol && p.delta_qty != p.explained_qty),
        _ => false,
    })
}

/// The fills that the last RECONCILE names because no order event says them.
fn unrecorded(h: &Harness) -> BTreeMap<String, u64> {
    let last = h.events().into_iter().rev().find_map(|(_, _, e)| match e {
        Event::Reconcile(r) => Some(r.unrecorded_fills),
        _ => None,
    });
    last.expect("a RECONCILE")
}

async fn half_an_hour_later(h: &Harness) -> CheckReport {
    h.advance(30 * 60_000);
    h.check(CheckKind::Regular).await
}

/// A gateway that has recorded a manual SPY order of two shares as closed with `filled` of them.
async fn closed_order(filled: i64) -> (Harness, String) {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    if filled > 0 {
        h.ctl.fill_order(&id, filled, "500.00");
    }
    h.ctl.close_order(&id);
    assert_eq!(half_an_hour_later(&h).await.reconcile_ok, Some(true));
    assert!(unrecorded(&h).is_empty(), "an order event says the fill");
    (h, id)
}

/// The lists and the holdings change the closed order to `filled` shares: the check halts, and the fill explains its own share.
async fn mismatch(h: &Harness, id: &str, filled: i64) {
    h.ctl.fill_order(id, filled, "500.00");
    half_an_hour_later(h).await;
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);
    assert!(!reported(h, "SPY"));
    assert_eq!(
        unrecorded(h),
        BTreeMap::from([(id.to_string(), filled as u64)])
    );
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

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_found_in_a_mismatch_does_not_explain_a_later_change() {
    let (h, id) = closed_order(0).await;
    mismatch(&h, &id, 1).await;

    // one more share arrives with no order, and the owner clears the mismatch
    h.ctl.transfer_in("SPY", 1, "500.00");
    half_an_hour_later(&h).await;
    clear(&h, &id).await;

    let r = half_an_hour_later(&h).await;
    assert!(
        r.proposed.is_empty() || reported(&h, "SPY"),
        "a plan was proposed from a SPY transfer that an old fill explained a second time: {:?}",
        r.proposed
    );
}

/// The baseline is folded from the ledger, so a restart between the mismatch and the next change makes no difference.
#[tokio::test(flavor = "multi_thread")]
async fn after_a_restart_the_fill_still_explains_only_its_own_share() {
    let (h, id) = closed_order(0).await;
    mismatch(&h, &id, 1).await;
    let before = h.gw.core.lock().unwrap().view.baseline.clone();
    let h = h.restart();
    assert_eq!(h.gw.core.lock().unwrap().view.baseline, before);

    h.ctl.transfer_in("SPY", 1, "500.00");
    half_an_hour_later(&h).await;
    assert!(reported(&h, "SPY"));
}

/// The other direction: the lists take one of two fills back, and a second share leaves with no order.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_taken_back_in_a_mismatch_does_not_explain_a_later_loss() {
    let (h, id) = closed_order(2).await;
    mismatch(&h, &id, 1).await;

    h.ctl.transfer_in("SPY", -1, "500.00");
    half_an_hour_later(&h).await;
    assert!(reported(&h, "SPY"));
}

/// The lists and the holdings go back together to what the order events say. An order event of the check that sees it says so, so the
/// fill taken back does not explain a later loss.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_the_lists_take_back_explains_only_its_own_share() {
    let (h, id) = closed_order(0).await;
    mismatch(&h, &id, 1).await;

    h.ctl.fill_order(&id, 0, "500.00");
    // the holdings get their time to follow a fill that the lists took back, also when they seem to have followed (R7)
    assert!(half_an_hour_later(&h).await.reconcile_deferred);
    half_an_hour_later(&h).await;
    assert!(!reported(&h, "SPY"));
    assert!(unrecorded(&h).is_empty());
    let orders = h.events().into_iter().filter_map(|(_, _, e)| match e {
        Event::OrderObserved(o) if o.order_id == id => Some(o.filled_qty),
        _ => None,
    });
    assert_eq!(orders.collect::<Vec<_>>(), [0], "once");

    h.ctl.transfer_in("SPY", -1, "500.00");
    // no mismatch stands now, so the change waits for the lists once (R7)
    assert!(half_an_hour_later(&h).await.reconcile_deferred);
    half_an_hour_later(&h).await;
    assert!(reported(&h, "SPY"));
}

/// A closed order may drop off the lists (R3). What they last showed of it stays its fill until they show it again.
#[tokio::test(flavor = "multi_thread")]
async fn an_order_that_leaves_the_lists_and_comes_back_explains_nothing_again() {
    let (h, id) = closed_order(0).await;
    mismatch(&h, &id, 1).await;

    let order = h.ctl.order(&id).unwrap();
    assert!(h.ctl.remove_order(&id));
    half_an_hour_later(&h).await;
    assert!(!reported(&h, "SPY"));

    h.ctl.inject_order(order);
    h.ctl.transfer_in("SPY", 1, "500.00");
    half_an_hour_later(&h).await;
    assert!(reported(&h, "SPY"));
}

/// With nothing else changed the cleared mismatch leads back to a plan, without a position report, and the shadow replay of the
/// ledger has no difference.
#[tokio::test(flavor = "multi_thread")]
async fn a_cleared_mismatch_is_planned_with_and_replays_without_a_difference() {
    let (h, id) = closed_order(0).await;
    mismatch(&h, &id, 1).await;
    clear(&h, &id).await;

    let h = h.restart();
    let r = half_an_hour_later(&h).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r.codes);
    assert!(!r.proposed.is_empty(), "{:?}", r.codes);
    assert!(!reported(&h, "SPY"));
    assert!(
        unrecorded(&h).is_empty(),
        "the ack's ORDER_OBSERVED says it"
    );
    let replay = pbl_gateway::shadow::replay(&h.gw.core.lock().unwrap()).unwrap();
    assert!(replay.plans_checked > 0);
    assert_eq!(replay.diffs, 0);
}

/// O10: the order counts from what the broker shows at the ack. Here the lists are back at the fill that the ledger always had, so
/// the ack writes no `ORDER_OBSERVED`. The ack did not look at the holdings, so the fill taken back is compared with them as at a
/// check: they get their time to follow (R7), then they are reported (R5). After that report the fill of the mismatch is gone.
#[tokio::test(flavor = "multi_thread")]
async fn an_order_ack_leaves_the_fill_that_the_lists_took_back_to_the_next_reconcile() {
    let (h, id) = closed_order(0).await;
    // only the lists show the fill; the owner accepts the position report that comes with it
    let show = |filled: i64| {
        let shares = h.ctl.holding_qty("SPY");
        h.ctl.fill_order(&id, filled, "500.00");
        h.ctl
            .transfer_in("SPY", shares - h.ctl.holding_qty("SPY"), "500.00");
    };
    show(1);
    half_an_hour_later(&h).await;
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);
    h.gw.ack_position().unwrap();

    show(0);
    h.advance(120_000); // the holdings had their time to show the fill of the mismatch (R7)
    let observed = h.count("ORDER_OBSERVED");
    let (gw, order) = (h.gw.clone(), id.clone());
    tokio::task::spawn_blocking(move || gw.ack_order(&order).unwrap())
        .await
        .unwrap();
    assert_eq!(h.count("ORDER_OBSERVED"), observed);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    assert_eq!(half_an_hour_later(&h).await.reconcile_ok, Some(false));
    h.gw.ack_position().unwrap();
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || gw.resume(&[Code::ReconcileMismatch], false).unwrap())
        .await
        .unwrap();
    // the RECONCILE of the resume
    assert!(
        unrecorded(&h).is_empty(),
        "the ack also moved the last listed fill"
    );
    let r = half_an_hour_later(&h).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r.codes);
    // the same plan as before the mismatch, so it is computed and not proposed again
    assert!(r.plan_hash.is_some(), "{:?}", r.codes);
}
