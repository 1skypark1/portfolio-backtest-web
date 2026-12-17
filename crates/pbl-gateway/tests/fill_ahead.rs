//! Section 8.9 R7: a listed fill whose share the holdings do not show yet is waited for, also when a `RECONCILE` that could not be put
//! off took it into the baseline (finding F8, issue #90), and when an order ack is the first to see it (finding F10, issue #92).

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_gateway::engine::CheckReport;
use pbl_gateway::ops::Refusal;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

const HALF_AN_HOUR: i64 = 30 * 60_000;

async fn started() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h
}

async fn check_after(h: &Harness, ms: i64) -> CheckReport {
    h.advance(ms);
    h.check(CheckKind::Regular).await
}

/// The lists show the order filled up to `filled`, and the holdings do not move.
fn fill_on_the_lists_only(h: &Harness, id: &str, filled: i64) {
    let before = h.ctl.holding_qty("SPY");
    h.ctl.fill_order(id, filled, "500.00");
    h.ctl.set_holding("SPY", before, "480.00");
}

fn holdings_get(h: &Harness, shares: i64) {
    let held = h.ctl.holding_qty("SPY");
    h.ctl.set_holding("SPY", held + shares, "480.00");
}

async fn ack_order(h: &Harness, id: &str) {
    let (gw, id) = (h.gw.clone(), id.to_string());
    tokio::task::spawn_blocking(move || gw.ack_order(&id).unwrap())
        .await
        .unwrap()
}

async fn resume(h: &Harness, code: Code) -> Result<(), Refusal> {
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || gw.resume(&[code], false).map(|_| ()))
        .await
        .unwrap()
}

fn reason(r: Result<(), Refusal>) -> &'static str {
    r.expect_err("refused").reason
}

fn position_unexplained(h: &Harness) -> bool {
    h.gw.core.lock().unwrap().view.halt.position_unexplained
}

/// A TLT order vanishes, and the same check first sees the fill of a SPY order that was placed after the baseline. Only the lists
/// show that fill when `ahead`. Forty seconds later the owner has accepted everything that was reported.
async fn a_fill_behind_a_mismatch(ahead: bool) -> (Harness, String) {
    let h = started().await;
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h.advance(1_000);
    let gone = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    assert_eq!(check_after(&h, HALF_AN_HOUR).await.reconcile_ok, Some(true));

    h.ctl.remove_order(&gone);
    h.advance(HALF_AN_HOUR - 10_000);
    let bought = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    if ahead {
        fill_on_the_lists_only(&h, &bought, 1);
    } else {
        h.ctl.fill_order(&bought, 1, "500.00");
    }
    let r = check_after(&h, 10_000).await;
    assert_eq!(r.reconcile_ok, Some(false), "{r:?}");
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);

    h.advance(40_000);
    ack_order(&h, &gone).await;
    if ahead {
        h.gw.ack_position().unwrap();
    }
    (h, bought)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_a_mismatch_took_into_the_baseline_is_still_waited_for() {
    let (h, _) = a_fill_behind_a_mismatch(true).await;
    let refused = resume(&h, Code::ReconcileMismatch).await;
    assert_eq!(reason(refused), "reconcile-not-ok");

    // `listGraceSec` has passed since the fill was first seen
    h.advance(80_000);
    resume(&h, Code::ReconcileMismatch).await.unwrap();
    let r = check_after(&h, 10_000).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(r.plan_hash.is_some(), "{r:?}");
}

/// The control: the holdings have the share, so there is nothing to wait for.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_the_holdings_show_too_does_not_hold_the_resume_back() {
    let (h, _) = a_fill_behind_a_mismatch(false).await;
    resume(&h, Code::ReconcileMismatch).await.unwrap();
}

/// The share arrives while its fill is waited for. The fill is in the baseline already, so the change is unexplained like any other
/// (a transfer looks the same): it has its own wait and then its own report, and no plan is made in between.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_catch_up_with_a_fill_in_the_baseline_are_reported() {
    let (h, _) = a_fill_behind_a_mismatch(true).await;
    holdings_get(&h, 1);
    let refused = resume(&h, Code::ReconcileMismatch).await;
    assert_eq!(reason(refused), "reconcile-not-ok");
    h.advance(120_000);
    let refused = resume(&h, Code::ReconcileMismatch).await;
    assert_eq!(reason(refused), "reconcile-not-ok");
    assert!(position_unexplained(&h));
    h.gw.ack_position().unwrap();
    resume(&h, Code::ReconcileMismatch).await.unwrap();
}

/// The same mismatch, and the fill had been waited for already when it came. Only the rest of that wait is left.
#[tokio::test(flavor = "multi_thread")]
async fn a_mismatch_does_not_start_the_wait_over() {
    let h = started().await;
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h.advance(1_000);
    let gone = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    let bought = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    for _ in 0..2 {
        assert_eq!(check_after(&h, HALF_AN_HOUR).await.reconcile_ok, Some(true));
    }
    fill_on_the_lists_only(&h, &bought, 1);
    assert!(check_after(&h, 1_000).await.reconcile_deferred);
    h.ctl.remove_order(&gone);
    assert_eq!(check_after(&h, 60_000).await.reconcile_ok, Some(false));

    ack_order(&h, &gone).await;
    h.gw.ack_position().unwrap();
    h.advance(59_000);
    let refused = resume(&h, Code::ReconcileMismatch).await;
    assert_eq!(reason(refused), "reconcile-not-ok");
    h.advance(1_000);
    resume(&h, Code::ReconcileMismatch).await.unwrap();
}

/// The wait ends with the share when the fill is not in the baseline yet, although the first of two fills was seen only just now.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_catch_up_before_a_reconcile_end_the_wait() {
    let h = started().await;
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    for filled in [1, 2] {
        fill_on_the_lists_only(&h, &id, filled);
        assert!(check_after(&h, 10_000).await.reconcile_deferred);
    }
    holdings_get(&h, 2);
    let r = check_after(&h, 10_000).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
}

/// The baseline has the first share of two, and the second one shows on the lists while the first is waited for. One share arrives. It
/// explains the second fill, but it can be the first one's, so each fill has its whole wait.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_grows_does_not_end_the_wait_for_its_first_share() {
    let h = started().await;
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h.advance(1_000);
    let gone = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    assert_eq!(check_after(&h, HALF_AN_HOUR).await.reconcile_ok, Some(true));
    h.ctl.remove_order(&gone);
    h.advance(HALF_AN_HOUR - 10_000);
    let bought = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    fill_on_the_lists_only(&h, &bought, 1);
    assert_eq!(check_after(&h, 10_000).await.reconcile_ok, Some(false));
    h.advance(10_000);
    ack_order(&h, &gone).await;
    h.gw.ack_position().unwrap();

    fill_on_the_lists_only(&h, &bought, 2);
    assert!(check_after(&h, 10_000).await.reconcile_deferred);
    holdings_get(&h, 1);
    h.advance(10_000);
    let refused = resume(&h, Code::ReconcileMismatch).await;
    assert_eq!(reason(refused), "reconcile-not-ok");
    h.advance(90_000);
    let refused = resume(&h, Code::ReconcileMismatch).await;
    assert_eq!(reason(refused), "reconcile-not-ok");
    h.advance(20_000);
    resume(&h, Code::ReconcileMismatch).await.unwrap();
}

/// The limit of R7: the wait is in memory, so a restart after the fill got into the baseline ends it.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_ends_the_wait_for_a_fill_in_the_baseline() {
    let (h, _) = a_fill_behind_a_mismatch(true).await;
    let h = h.restart();
    resume(&h, Code::ReconcileMismatch).await.unwrap();
}

// ---------------------------------------------------------------------------------------------------------------
// the order ack (O10)

/// The first reconcile stopped at a live order without a fill (L8).
async fn stopped_at_a_live_order() -> (Harness, String) {
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
    assert_eq!(h.halt_codes(), vec![Code::UnknownOrder]);
    h.advance(10_000);
    (h, id)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_an_order_ack_sees_first_is_waited_for() {
    let (h, id) = stopped_at_a_live_order().await;
    fill_on_the_lists_only(&h, &id, 1);
    ack_order(&h, &id).await;
    let refused = resume(&h, Code::UnknownOrder).await;
    assert_eq!(reason(refused), "reconcile-not-ok");
    h.advance(119_000);
    let refused = resume(&h, Code::UnknownOrder).await;
    assert_eq!(reason(refused), "reconcile-not-ok");
    h.advance(1_000);
    reported_and_accepted(&h).await;
}

/// The wait is over and the holdings never got the share. The baseline lacks the fill, also after the ack, so that is reported (issue
/// #95), and the resume goes through once the owner has accepted it.
async fn reported_and_accepted(h: &Harness) {
    let refused = resume(h, Code::UnknownOrder).await;
    assert_eq!(reason(refused), "reconcile-not-ok");
    assert!(position_unexplained(h));
    h.gw.ack_position().unwrap();
    resume(h, Code::UnknownOrder).await.unwrap();
}

/// The control: the ack shows no fill that the ledger did not know.
#[tokio::test(flavor = "multi_thread")]
async fn an_order_ack_without_a_new_fill_waits_for_nothing() {
    let (h, id) = stopped_at_a_live_order().await;
    ack_order(&h, &id).await;
    resume(&h, Code::UnknownOrder).await.unwrap();
}

/// A check waits for a fill, and the owner acks its order. The ack neither ends the wait nor starts it over.
#[tokio::test(flavor = "multi_thread")]
async fn an_order_ack_does_not_end_a_wait_that_runs() {
    let (h, id) = stopped_at_a_live_order().await;
    fill_on_the_lists_only(&h, &id, 1);
    assert!(h.check(CheckKind::Probe).await.reconcile_deferred);
    h.advance(60_000);
    ack_order(&h, &id).await;
    let refused = resume(&h, Code::UnknownOrder).await;
    assert_eq!(reason(refused), "reconcile-not-ok");
    h.advance(60_000);
    reported_and_accepted(&h).await;
}
