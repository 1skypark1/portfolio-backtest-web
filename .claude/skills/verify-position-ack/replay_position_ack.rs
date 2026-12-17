//! Findings F1 to F4 (SKILL.md) on the real gateway. Copy this file to crates/pbl-gateway/tests/ to run it, and delete the copy
//! afterwards. The tests state the rule, so each fails while its finding is open.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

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

#[tokio::test(flavor = "multi_thread")]
async fn f1_an_ack_does_not_accept_a_change_that_no_reconcile_reported() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));

    // a transfer of QQQ is seen, waits out the grace and is reported
    h.ctl.transfer_in("QQQ", 3, "400.00");
    h.advance(60_000);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    h.advance(30 * 60_000);
    h.check(CheckKind::Regular).await;
    assert!(reported(&h, "QQQ"));

    // SPY splits; the next check sees it for the first time and waits (R7): SNAPSHOT is written, RECONCILE is not
    h.ctl.apply_split("SPY", 2);
    h.advance(30 * 60_000);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    assert!(!reported(&h, "SPY"));

    // the owner accepts the QQQ change
    h.gw.ack_position().unwrap();

    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.proposed.is_empty() || reported(&h, "SPY"),
        "a plan was proposed from the SPY split, which no RECONCILE reported: {:?}",
        r.proposed
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn f2_an_order_read_on_both_lists_does_not_explain_a_change_twice() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    h.advance(60_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));

    // one share of the order fills, and one more share arrives with no order
    h.ctl.fill_order(&id, 1, "500.00");
    h.ctl.transfer_in("SPY", 1, "500.00");
    // the third order-list read of a check is the OPEN list of `Broker::orders`; the order closes before CLOSED is read
    h.ctl.reset_counts();
    h.ctl.add_hook("/api/v1/orders", 3, false, move |c| {
        c.close_order(&id);
    });
    h.advance(60_000);
    h.check(CheckKind::Probe).await;

    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.proposed.is_empty() || reported(&h, "SPY"),
        "a plan was proposed from a SPY transfer that the doubled fill explained away: {:?}",
        r.proposed
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn f3_a_fill_that_the_holdings_do_not_show_yet_is_not_planned_over() {
    // the order is placed before the first reconcile and reaches the lists after it
    let h = start(Scenario::baseline_fixed(T0).with_toggles(|t| {
        t.a9_list_delay_ms = 90_000;
        t.a9_delay_applies_to_detail = true;
    }))
    .await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));

    // the lists show the order filled; the holdings do not have the share yet
    let before = h.ctl.holding_qty("SPY");
    h.ctl.fill_order(&id, 1, "500.00");
    h.ctl.set_holding("SPY", before, "480.00");
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.proposed.is_empty(),
        "a plan was proposed from holdings without the filled share: {:?}",
        r.proposed
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn f4_a_fill_found_in_a_mismatch_does_not_explain_a_later_change() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    h.ctl.close_order(&id);
    h.advance(30 * 60_000);
    assert_eq!(h.check(CheckKind::Regular).await.reconcile_ok, Some(true));

    // the closed order shows a fill after all: RECONCILE_MISMATCH, and the fill explains its own share
    h.ctl.fill_order(&id, 1, "500.00");
    h.advance(30 * 60_000);
    h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);

    // one more share arrives with no order, and the owner clears the mismatch
    h.ctl.transfer_in("SPY", 1, "500.00");
    h.advance(30 * 60_000);
    h.check(CheckKind::Regular).await;
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || {
        gw.ack_order(&id).unwrap();
        gw.resume(&[Code::ReconcileMismatch], false).unwrap();
    })
    .await
    .unwrap();

    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.proposed.is_empty() || reported(&h, "SPY"),
        "a plan was proposed from a SPY transfer that an old fill explained a second time: {:?}",
        r.proposed
    );
}
