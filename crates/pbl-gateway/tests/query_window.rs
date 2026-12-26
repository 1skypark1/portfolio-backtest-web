//! Section 8.9 R4 with R7 (finding F5, issue #86): while a check waits for the share of a fill, the order stays in the window of the
//! CLOSED query, however old it is, until a `RECONCILE` takes the fill into the baseline. The order of these steps is checked as a
//! model by the project skill verify-position-ack.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_gateway::engine::CheckReport;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

const DAY_MS: i64 = 86_400_000;
/// Longer than `listGraceSec`.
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

/// The owner's order for SPY shares, placed `days` ago.
fn order_of(h: &Harness, days: i64, qty: i64) -> String {
    let id = h.ctl.inject_manual_order("SPY", "BUY", qty, "500.00");
    h.ctl.edit_order(&id, |o| o.ordered_at_ms -= days * DAY_MS);
    id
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

/// A live order of `days` ago is in the baseline with no fill.
async fn live_in_the_baseline(h: &Harness, days: i64, qty: i64) -> String {
    h.check(CheckKind::Probe).await;
    h.advance(1_000);
    let id = order_of(h, days, qty);
    assert_eq!(check_after(h, HALF_AN_HOUR).await.reconcile_ok, Some(true));
    id
}

/// A live order of ten days ago is in the baseline with no fill; then it fills and the holdings lag behind.
async fn filled_after_days(h: &Harness) -> String {
    let id = live_in_the_baseline(h, 10, 1).await;
    fill_on_the_lists_only(h, &id, 1);
    assert!(check_after(h, 1_000).await.reconcile_deferred);
    id
}

fn unexplained_was_reported(h: &Harness) -> bool {
    h.events().into_iter().any(
        |(_, _, e)| matches!(e, Event::Reconcile(r) if r.codes.contains(&Code::PositionUnexplained)),
    )
}

/// The first day that the last CLOSED query asked for.
fn closed_read_from(h: &Harness) -> String {
    let queries = h.ctl.requests().into_iter().rev().map(|r| r.query);
    let closed = queries.into_iter().find(|q| q.contains("status=CLOSED"));
    let closed = closed.expect("a CLOSED query");
    let from = closed.split('&').find_map(|p| p.strip_prefix("from="));
    from.expect("never open-ended").to_string()
}

/// (a) The wait would end early and a plan would be computed from holdings that lack the fill.
#[tokio::test(flavor = "multi_thread")]
async fn the_wait_does_not_end_because_the_order_left_the_window() {
    let h = started().await;
    filled_after_days(&h).await;
    let r = check_after(&h, 10_000).await;
    assert!(r.reconcile_deferred, "{:?} {:?}", r.reconcile_ok, r.codes);
    assert_eq!(r.plan_hash, None);
}

/// (a), then the holdings catch up: the fill must not be in the baseline already, or nothing explains the new share.
#[tokio::test(flavor = "multi_thread")]
async fn the_late_share_is_still_explained_by_its_fill() {
    let h = started().await;
    filled_after_days(&h).await;
    check_after(&h, 10_000).await;
    holdings_get(&h, 1);
    for _ in 0..3 {
        check_after(&h, HALF_AN_HOUR).await;
    }
    assert!(
        !unexplained_was_reported(&h),
        "POSITION_UNEXPLAINED for a share that a listed fill bought"
    );
}

/// (b) The lists take the fill back before the holdings had it, while another share leaves the account. The fill never reached the
/// holdings, so it explains nothing. `days` is how long before the baseline the order was placed.
async fn loss_is_reported(days: i64) -> bool {
    let h = started().await;
    let id = live_in_the_baseline(&h, days, 1).await;
    let live = h.ctl.order(&id).unwrap();
    fill_on_the_lists_only(&h, &id, 1);
    assert!(check_after(&h, 1_000).await.reconcile_deferred);
    check_after(&h, 10_000).await;
    h.ctl.remove_order(&id);
    h.ctl.inject_order(live);
    holdings_get(&h, -1);
    for _ in 0..3 {
        check_after(&h, HALF_AN_HOUR).await;
    }
    unexplained_was_reported(&h)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_taken_back_after_the_order_left_the_window_does_not_explain_a_loss() {
    assert!(
        loss_is_reported(10).await,
        "the lost share was never reported"
    );
}

/// The control: the same steps with an order that is in the window anyway.
#[tokio::test(flavor = "multi_thread")]
async fn the_same_loss_is_reported_when_the_order_stays_in_the_window() {
    assert!(loss_is_reported(0).await);
}

/// The window is computed from the ledger, so a restart during the wait changes nothing.
#[tokio::test(flavor = "multi_thread")]
async fn after_a_restart_the_order_is_still_read_until_its_share_arrives() {
    let h = started().await;
    filled_after_days(&h).await;
    let h = h.restart();
    let r = check_after(&h, 10_000).await;
    assert!(r.reconcile_deferred, "{r:?}");
    assert_eq!(r.plan_hash, None);
    // no wait is in memory when this check asks for the lists; placed on 2026-10-26 in Seoul
    assert_eq!(closed_read_from(&h), "2026-10-26");

    holdings_get(&h, 1);
    let r = check_after(&h, HALF_AN_HOUR).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(r.plan_hash.is_some(), "{r:?}");
    let replay = pbl_gateway::shadow::replay(&h.gw.core.lock().unwrap()).unwrap();
    assert!(replay.plans_checked > 0);
    assert_eq!(replay.diffs, 0);
}

/// The second fill ends the order during the wait for the first.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_grows_during_the_wait_is_waited_for_in_full() {
    let h = started().await;
    let id = live_in_the_baseline(&h, 10, 2).await;
    for filled in [1, 2] {
        fill_on_the_lists_only(&h, &id, filled);
        assert!(check_after(&h, 10_000).await.reconcile_deferred);
    }
    let r = check_after(&h, 10_000).await;
    assert!(r.reconcile_deferred, "{r:?}");

    holdings_get(&h, 2);
    let r = check_after(&h, HALF_AN_HOUR).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(!unexplained_was_reported(&h));
}

/// The baseline has no value for this one: it missed an order that is older. The share of its first fill counts as in the baseline
/// holdings (R5), and the share of the second one must still be explained after the order has ended.
#[tokio::test(flavor = "multi_thread")]
async fn an_old_order_that_the_baseline_missed_stays_in_the_window_too() {
    let h = started().await;
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    let id = order_of(&h, 10, 2);
    let before_the_baseline = h.clock_ms() - 60_000;
    for filled in [1, 2] {
        fill_on_the_lists_only(&h, &id, filled);
        if filled == 1 {
            h.ctl
                .edit_order(&id, |o| o.filled_at_ms = Some(before_the_baseline));
        }
        assert!(check_after(&h, 10_000).await.reconcile_deferred);
    }

    holdings_get(&h, 1);
    let r = check_after(&h, HALF_AN_HOUR).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(!unexplained_was_reported(&h));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_window_is_narrow_again_once_the_fill_is_in_the_baseline() {
    let h = started().await;
    filled_after_days(&h).await;
    check_after(&h, 10_000).await;
    // placed on 2026-10-25 at 16:32 UTC, which is the 26th in Seoul
    assert_eq!(closed_read_from(&h), "2026-10-26");

    holdings_get(&h, 1);
    let r = check_after(&h, 10_000).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    let r = check_after(&h, 10_000).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    // a day before the last reconcile
    assert_eq!(closed_read_from(&h), "2026-11-03");
}

/// A live order widens the window and brings older ones into view, which wait once (R7). They must not widen it again, or every
/// check would find the orders of one more day and wait for them.
#[tokio::test(flavor = "multi_thread")]
async fn old_orders_that_a_wider_window_shows_are_waited_for_once_together() {
    let h = started().await;
    // a filled order on each of four days before the first window, all in the holdings
    for days in 10..=13 {
        let id = order_of(&h, days, 1);
        h.ctl.fill_order(&id, 1, "500.00");
    }
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    assert_eq!(h.count("EXTERNAL_ORDER"), 0, "they are outside the window");

    // a live order of the day after them shows up
    order_of(&h, 9, 1);
    assert_eq!(check_after(&h, HALF_AN_HOUR).await.reconcile_ok, Some(true));

    let r = check_after(&h, HALF_AN_HOUR).await;
    assert!(r.reconcile_deferred, "{r:?}");
    assert!(h.count("EXTERNAL_ORDER") > 1, "the window is wider");
    let r = check_after(&h, HALF_AN_HOUR).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
}
