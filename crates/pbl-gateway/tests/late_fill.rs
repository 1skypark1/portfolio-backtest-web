//! R7 for a fill that the lists show before the holdings do (finding F3, issue #76): an order placed before the baseline that
//! first shows with a fill is waited for once, because one observation cannot tell whether the baseline holdings had that fill.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_gateway::engine::CheckReport;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

/// The standard 30 minutes between two checks: longer than `listGraceSec`.
const NEXT_CHECK: i64 = 30 * 60_000;

/// A gateway whose first reconcile is the baseline, and a manual order of one SPY share placed just before it. The lists show
/// the order 90 s after it is placed, so the baseline did not see it.
async fn order_before_the_baseline() -> (Harness, String) {
    let h = start(Scenario::baseline_fixed(T0).with_toggles(|t| {
        t.a9_list_delay_ms = 90_000;
        t.a9_delay_applies_to_detail = true;
    }))
    .await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    (h, id)
}

/// The order fills, and the holdings do not show the share.
fn fill_on_the_lists_only(h: &Harness, id: &str) {
    let before = h.ctl.holding_qty("SPY");
    h.ctl.fill_order(id, 1, "500.00");
    h.ctl.set_holding("SPY", before, "480.00");
}

fn holdings_catch_up(h: &Harness) {
    let held = h.ctl.holding_qty("SPY");
    h.ctl.set_holding("SPY", held + 1, "480.00");
}

async fn baseline(h: &Harness) {
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    assert_eq!(h.count("EXTERNAL_ORDER"), 0, "the lists do not show it yet");
}

fn assert_waits(h: &Harness, r: &CheckReport, reconciles: usize) {
    assert!(r.reconcile_deferred, "{r:?}");
    assert_eq!(r.reconcile_ok, None, "{r:?}");
    assert!(r.proposed.is_empty(), "{r:?}");
    assert_eq!(h.count("RECONCILE"), reconciles, "a wait writes none");
    let codes = h.events().into_iter().rev().find_map(|(_, _, e)| match e {
        Event::Check(c) => Some(c.codes),
        _ => None,
    });
    assert!(codes.unwrap().contains(&Code::ReconcileStale));
    // what the app shows: the check says it waits, and the last reconcile written is still the OK one
    let log = pbl_gateway::api::log(&h.gw, Some("CHECK"), None);
    assert_eq!(log["items"][0]["code"], "RECONCILE_STALE", "{log}");
    let status = pbl_gateway::api::status(&h.gw);
    assert_eq!(status["ledger"]["reconcileOk"], true, "{status}");
    assert_eq!(status["halted"], false, "{status}");
}

fn position_unexplained(h: &Harness) -> bool {
    h.gw.core.lock().unwrap().view.halt.position_unexplained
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

/// The fill was in the baseline holdings all along: one wait, then the reconcile is OK and the plan comes.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_the_baseline_holdings_already_had_is_planned_after_one_wait() {
    let (h, id) = order_before_the_baseline().await;
    h.ctl.fill_order(&id, 1, "500.00");
    baseline(&h).await;

    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_waits(&h, &r, 1);
    assert_eq!(h.count("EXTERNAL_ORDER"), 1, "the order itself is recorded");

    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(!r.proposed.is_empty(), "{r:?}");
    assert_eq!(h.count("EXTERNAL_ORDER"), 1);
    assert_eq!(h.count("FILL_OBSERVED"), 1);

    // and it is over: the next check does not wait again
    h.advance(60_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
}

/// The fill came after the baseline, as the broker's time says (#123): it is like the fill of a newer order, and the share that arrives is
/// explained by it.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_get_the_share_of_a_fill_after_the_baseline_are_explained() {
    let (h, id) = order_before_the_baseline().await;
    baseline(&h).await;
    fill_on_the_lists_only(&h, &id);
    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_waits(&h, &r, 1);

    holdings_catch_up(&h);
    h.advance(1_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(!r.proposed.is_empty(), "{r:?}");
    assert!(!position_unexplained(&h));
}

/// The fill is from before the baseline, whose holdings lacked it. They get the share during the wait. Its quantity equals the fill, but so would a transfer's: the change is not
/// explained by itself. It waits as any change does, then it is the owner's to accept.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_catch_up_during_the_wait_are_an_unexplained_change() {
    let (h, id) = order_before_the_baseline().await;
    fill_on_the_lists_only(&h, &id);
    baseline(&h).await;
    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_waits(&h, &r, 1);

    holdings_catch_up(&h);
    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_waits(&h, &r, 1);
    assert!(!position_unexplained(&h), "first seen at this check");

    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(false), "{r:?}");
    assert!(r.proposed.is_empty(), "{r:?}");
    assert!(position_unexplained(&h));

    h.gw.ack_position().unwrap();
    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(!r.proposed.is_empty(), "{r:?}");
}

/// The limit of R7 (assumption A9), for a fill from before the baseline: holdings that need longer than `listGraceSec` and the next check are planned over. When
/// they do catch up, the change is unexplained, so it cannot pass unseen.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_do_not_catch_up_within_the_wait_are_taken_as_they_are() {
    let (h, id) = order_before_the_baseline().await;
    fill_on_the_lists_only(&h, &id);
    baseline(&h).await;
    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_waits(&h, &r, 1);

    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");

    holdings_catch_up(&h);
    h.advance(NEXT_CHECK);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(false), "{r:?}");
    assert!(position_unexplained(&h));
}

/// The wait is in memory: a restart starts it over, and the ledger folds to the same state (no event says anything new).
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_during_the_wait_starts_it_over() {
    let (h, id) = order_before_the_baseline().await;
    fill_on_the_lists_only(&h, &id);
    baseline(&h).await;
    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_waits(&h, &r, 1);

    let h = h.restart();
    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_waits(&h, &r, 1);

    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(!r.proposed.is_empty(), "{r:?}");
    let replay = pbl_gateway::shadow::replay(&h.gw.core.lock().unwrap()).unwrap();
    assert_eq!(replay.diffs, 0);
    assert!(replay.plans_checked > 0);
}

/// A mismatch in the same check: its `RECONCILE` is written at once and takes the order into the baseline, so the wait is all
/// that still keeps the owner's quick ack and resume from a plan without the share.
#[tokio::test(flavor = "multi_thread")]
async fn a_mismatch_is_written_at_once_and_the_wait_goes_on_behind_it() {
    let (h, id) = order_before_the_baseline().await;
    let gone = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    h.ctl.edit_order(&gone, |o| o.ordered_at_ms -= 90_000); // this one is listed already
    // the first reconcile stops at it (L8); the owner accepts it, and the next one is the baseline
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
    resume(&h, &gone, Code::UnknownOrder).await.unwrap();
    assert_eq!(h.count("EXTERNAL_ORDER"), 1, "the SPY order is not listed");

    h.ctl.remove_order(&gone);
    fill_on_the_lists_only(&h, &id);
    h.advance(NEXT_CHECK);
    let r = h.check(CheckKind::Regular).await;
    assert!(!r.reconcile_deferred, "{r:?}");
    assert_eq!(r.reconcile_ok, Some(false), "{r:?}");
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);

    // a minute later the owner acks and resumes: the wait still runs, so there is no OK reconcile to resume on (H4)
    h.advance(60_000);
    let refused = resume(&h, &gone, Code::ReconcileMismatch).await;
    assert_eq!(refused.unwrap_err().reason, "reconcile-not-ok");

    h.advance(60_000);
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || gw.resume(&[Code::ReconcileMismatch], false))
        .await
        .unwrap()
        .expect("the wait is over");
}

async fn resume(h: &Harness, id: &str, code: Code) -> Result<(), pbl_gateway::ops::Refusal> {
    let (gw, id) = (h.gw.clone(), id.to_string());
    tokio::task::spawn_blocking(move || {
        gw.ack_order(&id)?;
        gw.resume(&[code], false).map(|_| ())
    })
    .await
    .unwrap()
}
