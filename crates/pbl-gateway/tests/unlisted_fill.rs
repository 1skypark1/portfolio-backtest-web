//! Section 8.9 R4, R5 and R7 for an order whose fill waits for the holdings and that the order lists do not show any more (issue
//! #104): it is read as long as the wait runs, and once it has left the lists its last listed fill is still compared.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_gateway::engine::CheckReport;
use pbl_gateway::ops::Refusal;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

const DAY_MS: i64 = 86_400_000;
const HALF_AN_HOUR: i64 = 30 * 60_000;
const SIDES: [&str; 2] = ["BUY", "SELL"];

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
fn only_the_lists_show(h: &Harness, id: &str, filled: i64) {
    let before = h.ctl.holding_qty("SPY");
    h.ctl.fill_order(id, filled, "500.00");
    h.ctl.set_holding("SPY", before, "480.00");
}

fn position_unexplained(h: &Harness) -> bool {
    h.gw.core.lock().unwrap().view.halt.position_unexplained
}

/// The holdings move by `shares`, which no list shows.
fn the_holdings_move(h: &Harness, shares: i64) {
    let held = h.ctl.holding_qty("SPY");
    h.ctl.set_holding("SPY", held + shares, "480.00");
}

/// What `shares` bought or sold by a `side` order do to the holdings.
fn signed(side: &str, shares: i64) -> i64 {
    if side == "BUY" { shares } else { -shares }
}

async fn ack_order(h: &Harness, id: &str) {
    let (gw, id) = (h.gw.clone(), id.to_string());
    tokio::task::spawn_blocking(move || gw.ack_order(&id).unwrap())
        .await
        .unwrap()
}

async fn resume(h: &Harness) -> Result<CheckReport, Refusal> {
    let (gw, codes) = (h.gw.clone(), h.halt_codes());
    tokio::task::spawn_blocking(move || gw.resume(&codes, false))
        .await
        .unwrap()
}

async fn refused(h: &Harness) {
    assert_eq!(
        resume(h).await.expect_err("refused").reason,
        "reconcile-not-ok"
    );
}

/// The steps of the issue. An order of ten days ago has two shares filled, in the baseline too. The lists take one back and the
/// holdings follow. Then the lists show it again, which only starts a wait, and in the same check another old order ends: the only
/// one that kept the window of the CLOSED query wide.
async fn a_returned_fill_waits_and_the_window_could_narrow(side: &str) -> (Harness, String) {
    let h = started().await;
    h.check(CheckKind::Probe).await;
    let id = h.ctl.inject_manual_order("SPY", side, 2, "500.00");
    let other = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    for order in [&id, &other] {
        h.ctl.edit_order(order, |o| o.ordered_at_ms -= 10 * DAY_MS);
    }
    assert_eq!(check_after(&h, HALF_AN_HOUR).await.reconcile_ok, Some(true));
    h.ctl.fill_order(&id, 2, "500.00"); // moves the holdings too
    assert_eq!(check_after(&h, HALF_AN_HOUR).await.reconcile_ok, Some(true));
    h.ctl.fill_order(&id, 1, "500.00");
    let r = check_after(&h, HALF_AN_HOUR).await;
    assert_eq!(r.reconcile_ok, Some(false), "{side}: {r:?}");
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);
    assert!(!position_unexplained(&h), "{side}: the holdings followed");

    only_the_lists_show(&h, &id, 2);
    h.ctl.close_order(&other);
    assert!(check_after(&h, HALF_AN_HOUR).await.reconcile_deferred);
    (h, id)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_came_back_is_reported_although_another_old_order_ended_meanwhile() {
    for side in SIDES {
        for restart in [false, true] {
            let (mut h, _) = a_returned_fill_waits_and_the_window_could_narrow(side).await;
            if restart {
                h = h.restart();
            }
            let r = check_after(&h, 10_000).await;
            assert!(r.reconcile_deferred, "{side} {restart}: {r:?}");
            let r = check_after(&h, 120_000).await;
            assert_eq!(r.reconcile_ok, Some(false), "{side} {restart}: {r:?}");
            assert!(position_unexplained(&h), "{side} {restart}");
        }
    }
}

/// The first reconcile stopped at an order of today (L8) that ended with `filled` of three shares, on the lists and in the holdings,
/// so an ack can be the first to see what the lists do next. That ack sees `shown`, which the holdings do not follow, and then the
/// order leaves the lists.
async fn left_the_lists_after_an_ack(side: &str, filled: i64, shown: i64) -> Harness {
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
    h.ctl.fill_order(&id, filled, "500.00");
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
    assert_eq!(h.halt_codes(), vec![Code::UnknownOrder]);
    h.advance(130_000); // the wait for what the first reconcile saw is over
    only_the_lists_show(&h, &id, shown);
    h.ctl.close_order(&id);
    ack_order(&h, &id).await;
    assert!(h.ctl.remove_order(&id));
    h
}

/// The fill that the ack saw: taken back, or new.
const SEEN_BY_THE_ACK: [(i64, i64); 2] = [(2, 1), (1, 2)];

#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_do_not_follow_a_fill_of_an_order_that_left_the_lists_are_reported() {
    for side in SIDES {
        for (filled, shown) in SEEN_BY_THE_ACK {
            for restart in [false, true] {
                let case = format!("{side} {filled} -> {shown}, restart: {restart}");
                let mut h = left_the_lists_after_an_ack(side, filled, shown).await;
                if restart {
                    h = h.restart();
                }
                refused(&h).await;
                h.advance(119_000);
                refused(&h).await;
                assert!(!position_unexplained(&h), "{case}: inside the wait");
                h.advance(1_000);
                refused(&h).await;
                assert!(position_unexplained(&h), "{case}");
                h.gw.ack_position().unwrap();
                resume(&h).await.unwrap();
            }
        }
    }
}

/// The holdings follow during the wait: the fill that the ack saw explains it, and nothing is reported.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_follow_a_fill_of_an_order_that_left_the_lists_are_explained() {
    for side in SIDES {
        for (filled, shown) in SEEN_BY_THE_ACK {
            for restart in [false, true] {
                let case = format!("{side} {filled} -> {shown}, restart: {restart}");
                let mut h = left_the_lists_after_an_ack(side, filled, shown).await;
                refused(&h).await;
                the_holdings_move(&h, signed(side, shown - filled));
                if restart {
                    h = h.restart();
                }
                h.advance(120_000);
                if resume(&h).await.is_err() {
                    // after a restart the wait can start over
                    assert!(restart, "{case}");
                    h.advance(120_000);
                    resume(&h).await.unwrap();
                }
                assert!(!position_unexplained(&h), "{case}");
            }
        }
    }
}

/// A check that only waits is the first to see the fill, of an order that the baseline does not have, and then the order leaves the
/// lists.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_a_waiting_check_saw_is_compared_after_the_order_left_the_lists() {
    for side in SIDES {
        for follow in [false, true] {
            for restart in [false, true] {
                let case = format!("{side}, follow: {follow}, restart: {restart}");
                let mut h = started().await;
                assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
                h.advance(1_000);
                let id = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
                only_the_lists_show(&h, &id, 1);
                assert!(check_after(&h, 1_000).await.reconcile_deferred, "{case}");
                assert!(h.ctl.remove_order(&id));
                if restart {
                    h = h.restart();
                }
                let r = check_after(&h, 10_000).await;
                assert!(r.reconcile_deferred, "{case}: {r:?}");
                if follow {
                    the_holdings_move(&h, signed(side, 1));
                }
                // holdings that add up do not end the wait: an order that left the lists may have lost its fill
                let r = check_after(&h, 100_000).await;
                assert!(r.reconcile_deferred, "{case}: {r:?}");
                let r = check_after(&h, 20_000).await;
                assert_eq!(r.reconcile_ok, Some(follow), "{case}: {r:?}");
                assert_eq!(position_unexplained(&h), !follow, "{case}");
                assert_eq!(r.plan_hash.is_some(), follow, "{case}");
                // the baseline has the fill now, so the order is compared once
                if !follow {
                    h.gw.ack_position().unwrap();
                    let r = check_after(&h, HALF_AN_HOUR).await;
                    assert_eq!(r.reconcile_ok, Some(true), "{case}: {r:?}");
                }
            }
        }
    }
}

/// An order that the baseline missed although it is older (#76) leaves the lists during its wait, and the service starts again. One
/// look could not tell whether the baseline holdings had its fill, so it waits once more. Nothing says any more when it was filled, so
/// the share that the holdings lack is reported (#123).
#[tokio::test(flavor = "multi_thread")]
async fn a_late_fill_waits_again_after_a_restart_when_the_order_left_the_lists() {
    let h = started().await;
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.edit_order(&id, |o| o.ordered_at_ms -= 60_000);
    only_the_lists_show(&h, &id, 1);
    assert!(check_after(&h, 1_000).await.reconcile_deferred);
    assert!(h.ctl.remove_order(&id));
    let h = h.restart();
    assert!(check_after(&h, 1_000).await.reconcile_deferred);
    assert!(check_after(&h, 119_000).await.reconcile_deferred);
    let r = check_after(&h, 1_000).await;
    assert_eq!(r.reconcile_ok, Some(false), "{r:?}");
    assert!(position_unexplained(&h));
}

/// The same before the first reconcile, which nothing stops: an order of the day before the ledger, filled just now.
#[tokio::test(flavor = "multi_thread")]
async fn a_first_reconcile_waits_again_after_a_restart_when_the_order_left_the_lists() {
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.edit_order(&id, |o| o.ordered_at_ms -= DAY_MS);
    only_the_lists_show(&h, &id, 1);
    assert!(check_after(&h, 1_000).await.reconcile_deferred);
    assert!(h.ctl.remove_order(&id));
    let h = h.restart();
    assert!(check_after(&h, 1_000).await.reconcile_deferred);
    assert!(check_after(&h, 119_000).await.reconcile_deferred);
    let r = check_after(&h, 1_000).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
}

/// The fill that waits is in the baseline already, from the `RECONCILE` of the mismatch, so the ledger has nothing to keep the window
/// wide with. The order is read all the same while the wait runs: the lists move again, and that has a whole wait of its own.
#[tokio::test(flavor = "multi_thread")]
async fn an_old_order_is_read_as_long_as_its_fill_waits() {
    for side in SIDES {
        let h = started().await;
        h.check(CheckKind::Probe).await;
        let id = h.ctl.inject_manual_order("SPY", side, 2, "500.00");
        let other = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
        for order in [&id, &other] {
            h.ctl.edit_order(order, |o| o.ordered_at_ms -= 10 * DAY_MS);
        }
        check_after(&h, HALF_AN_HOUR).await;
        h.ctl.fill_order(&id, 2, "500.00");
        assert_eq!(check_after(&h, HALF_AN_HOUR).await.reconcile_ok, Some(true));

        only_the_lists_show(&h, &id, 1);
        h.ctl.close_order(&other);
        assert_eq!(
            check_after(&h, HALF_AN_HOUR).await.reconcile_ok,
            Some(false)
        );
        ack_order(&h, &id).await;
        h.gw.ack_position().unwrap();
        h.advance(60_000);
        only_the_lists_show(&h, &id, 2);
        // an ended order that moves is a mismatch (O9), and the holdings do not have the share that came back
        assert_eq!(check_after(&h, 0).await.reconcile_ok, Some(false), "{side}");
        assert!(position_unexplained(&h), "{side}");
        ack_order(&h, &id).await;
        h.gw.ack_position().unwrap();
        h.advance(60_000); // the wait for the take-back is over
        refused(&h).await;
        h.advance(59_000);
        refused(&h).await;
        h.advance(1_000);
        resume(&h).await.unwrap();

        // nothing waits any more: the window is narrow again
        check_after(&h, 1_000).await;
        let queries = h.ctl.requests().into_iter().rev().map(|r| r.query);
        let closed = queries.into_iter().find(|q| q.contains("status=CLOSED"));
        assert!(closed.unwrap().contains("from=2026-11-03"), "{side}");
    }
}

/// The same for an order that only the first reconcile saw (L8): it did not stop at it, so the ledger has its fill and not its day.
#[tokio::test(flavor = "multi_thread")]
async fn an_older_order_of_the_first_reconcile_is_read_as_long_as_its_fill_waits() {
    for restart in [false, true] {
        let mut h = started().await;
        let older = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
        h.ctl.edit_order(&older, |o| o.ordered_at_ms -= 5 * DAY_MS);
        only_the_lists_show(&h, &older, 1);
        let target = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
        assert_eq!(check_after(&h, 1_000).await.reconcile_ok, Some(false));
        assert_eq!(h.gw.ack_list().len(), 1);
        ack_order(&h, &target).await;
        if restart {
            h = h.restart();
        }
        h.advance(60_000);
        only_the_lists_show(&h, &older, 0);
        refused(&h).await;
        h.advance(60_000); // the wait for the first sight is over
        refused(&h).await;
        h.advance(60_000);
        refused(&h).await;
        assert!(
            position_unexplained(&h),
            "{restart}: the lists took it back"
        );
        h.gw.ack_position().unwrap();
        resume(&h).await.unwrap();
    }
}

/// The wait for a take-back of an order that left the lists is over, and a fill of another symbol keeps the checks from writing a
/// `RECONCILE` a little longer. The next check does not take the same take-back for a new one.
#[tokio::test(flavor = "multi_thread")]
async fn a_take_back_of_an_order_that_left_the_lists_is_waited_for_once() {
    for side in SIDES {
        let h = left_the_lists_after_an_ack(side, 2, 1).await;
        the_holdings_move(&h, signed(side, -1));
        assert!(check_after(&h, 60_000).await.reconcile_deferred, "{side}");
        let held = h.ctl.holding_qty("TLT");
        let other = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
        h.ctl.fill_order(&other, 1, "90.00");
        h.ctl.set_holding("TLT", held, "90.00");
        assert!(check_after(&h, 10_000).await.reconcile_deferred, "{side}");
        assert!(check_after(&h, 60_000).await.reconcile_deferred, "{side}");
        h.ctl.set_holding("TLT", held + 1, "90.00");
        let r = check_after(&h, 10_000).await;
        assert_eq!(r.reconcile_ok, Some(true), "{side}: {r:?}");
        assert!(!position_unexplained(&h), "{side}");
    }
}
