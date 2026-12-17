//! Section 8.9 R7 (finding F9, issue #91): a new unexplained change of a symbol gets its own wait, although the symbol has had one
//! unexplained change after the other. The clock starts over once, so a change that no order explains cannot hide behind others.

mod common;

use common::*;
use pbl_account::event::Event;
use pbl_gateway::engine::CheckReport;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::scenarios as sc;
use pbl_toss_fake::{Clock, Scenario};

const HALF_AN_HOUR: i64 = 30 * 60_000;

/// A reconciled gateway. The lists show an order 90 s after it is placed.
async fn lagging() -> Harness {
    let mut s: Scenario = sc::f11_scenario(90_000);
    s.clock = Clock::Fixed(T0);
    let h = start(s).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h
}

/// The owner buys one SPY share, filled at once, ten seconds before the next regular check.
async fn bought_just_before_the_check(h: &Harness) -> CheckReport {
    h.advance(HALF_AN_HOUR - 10_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.fill_order(&id, 1, "500.00");
    h.advance(10_000);
    h.check(CheckKind::Regular).await
}

async fn next_check(h: &Harness) -> CheckReport {
    h.advance(HALF_AN_HOUR);
    h.check(CheckKind::Regular).await
}

/// How many RECONCILEs reported an unexplained change.
fn reports(h: &Harness) -> usize {
    let unexplained = |e: &Event| match e {
        Event::Reconcile(r) => r.positions.iter().any(|p| p.delta_qty != p.explained_qty),
        _ => false,
    };
    h.events().iter().filter(|(_, _, e)| unexplained(e)).count()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_order_that_the_lists_show_late_has_a_wait_of_its_own() {
    let h = lagging().await;
    assert!(bought_just_before_the_check(&h).await.reconcile_deferred);
    // the first order is listed now and explains its share; the second one is not
    let r = bought_just_before_the_check(&h).await;
    assert!(r.reconcile_deferred, "{r:?}");
    let r = next_check(&h).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert_eq!(reports(&h), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_after_an_accepted_report_has_a_wait_of_its_own() {
    let h = lagging().await;
    h.ctl.transfer_in("SPY", 1, "500.00");
    assert!(next_check(&h).await.reconcile_deferred);
    assert_eq!(next_check(&h).await.reconcile_ok, Some(false));
    h.gw.ack_position().unwrap();

    let r = bought_just_before_the_check(&h).await;
    assert!(r.reconcile_deferred, "{r:?}");
    let r = next_check(&h).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert_eq!(reports(&h), 1, "the transfer");
}

/// The control: a transfer that nothing explains is reported after one wait.
#[tokio::test(flavor = "multi_thread")]
async fn one_change_is_reported_after_one_wait() {
    let h = lagging().await;
    h.ctl.transfer_in("SPY", 1, "500.00");
    assert!(next_check(&h).await.reconcile_deferred);
    assert_eq!(next_check(&h).await.reconcile_ok, Some(false));
}

/// Orders that lag at every check keep the symbol unexplained, and a transfer is among them. The sums cannot tell whose share the
/// lists explain, so the clock starts over, but once only: the transfer is reported one check later than it would be alone.
#[tokio::test(flavor = "multi_thread")]
async fn a_transfer_hides_behind_lagging_orders_for_one_more_wait_at_most() {
    let h = lagging().await;
    h.ctl.transfer_in("SPY", 1, "500.00");
    assert!(next_check(&h).await.reconcile_deferred);
    assert!(next_check_after_a_listed_buy(&h).await.reconcile_deferred);
    let r = next_check_after_a_listed_buy(&h).await;
    assert_eq!(r.reconcile_ok, Some(false), "{r:?}");
}

/// The owner buys one SPY share, and the next check sees it both in the holdings and on the lists.
async fn next_check_after_a_listed_buy(h: &Harness) -> CheckReport {
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.fill_order(&id, 1, "500.00");
    next_check(h).await
}

/// The clock can start over again only after a check without an unexplained change.
#[tokio::test(flavor = "multi_thread")]
async fn a_check_with_nothing_unexplained_gives_the_symbol_a_new_start() {
    let h = lagging().await;
    for _ in 0..2 {
        assert!(bought_just_before_the_check(&h).await.reconcile_deferred);
        assert!(bought_just_before_the_check(&h).await.reconcile_deferred);
        assert_eq!(next_check(&h).await.reconcile_ok, Some(true));
    }
    for _ in 0..2 {
        assert!(bought_just_before_the_check(&h).await.reconcile_deferred);
    }
    // a third one in a row does not get a third wait
    let r = bought_just_before_the_check(&h).await;
    assert_eq!(r.reconcile_ok, Some(false), "{r:?}");
}

/// Without the owner's ack a report stands, and a new change adds itself to it at once.
#[tokio::test(flavor = "multi_thread")]
async fn a_change_after_a_report_without_an_ack_is_reported_at_once() {
    let h = lagging().await;
    h.ctl.transfer_in("SPY", 1, "500.00");
    assert!(next_check(&h).await.reconcile_deferred);
    assert_eq!(next_check(&h).await.reconcile_ok, Some(false));
    h.ctl.transfer_in("SPY", 1, "500.00");
    assert_eq!(next_check(&h).await.reconcile_ok, Some(false));
    assert_eq!(reports(&h), 2);
}
