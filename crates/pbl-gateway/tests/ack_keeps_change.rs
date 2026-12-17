//! Section 8.7 O10 with 8.9 R5 (issue #95): an order ack does not look at the holdings, so it leaves the comparison of the holdings
//! with the fills to the next check. A change that nobody has reported yet is still there after the ack.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, PositionRow};
use pbl_gateway::engine::CheckReport;
use pbl_gateway::ops::Refusal;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

const SIDES: [&str; 2] = ["BUY", "SELL"];

async fn started() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h
}

/// The first reconcile stopped at a live order of three shares without a fill (L8).
async fn stopped_at_a_live_order(side: &str) -> (Harness, String) {
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
    assert_eq!(h.halt_codes(), vec![Code::UnknownOrder]);
    h.advance(10_000);
    (h, id)
}

/// Shares come in (or leave, below zero) with no order.
fn transfer(h: &Harness, shares: i64) {
    let held = h.ctl.holding_qty("SPY");
    h.ctl.set_holding("SPY", held + shares, "480.00");
}

/// What `shares` filled shares of a `side` order do to the holdings.
fn signed(side: &str, shares: i64) -> i64 {
    if side == "BUY" { shares } else { -shares }
}

async fn ack_order(h: &Harness, id: &str) {
    let (gw, id) = (h.gw.clone(), id.to_string());
    tokio::task::spawn_blocking(move || gw.ack_order(&id).unwrap())
        .await
        .unwrap()
}

/// A resume with every halt code in force.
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

fn position_unexplained(h: &Harness) -> bool {
    h.gw.core.lock().unwrap().view.halt.position_unexplained
}

/// The SPY row of the last `RECONCILE` that reported an unexplained SPY change: how far the holdings moved and how much of it the
/// fills explained.
fn last_report(h: &Harness) -> Option<(i64, i64)> {
    let unexplained = |p: &PositionRow| p.symbol == "SPY" && p.delta_qty != p.explained_qty;
    h.events().into_iter().rev().find_map(|(_, _, e)| match e {
        Event::Reconcile(r) => r
            .positions
            .iter()
            .find(|p| unexplained(p))
            .map(|p| (p.delta_qty, p.explained_qty)),
        _ => None,
    })
}

/// The issue: one share fills and one leaves by a transfer, so the holdings stay where they were. A check waits for that, and the
/// owner acks the order meanwhile.
#[tokio::test(flavor = "multi_thread")]
async fn a_change_that_waits_is_reported_after_the_ack_of_its_symbols_order() {
    for side in SIDES {
        let (h, id) = stopped_at_a_live_order(side).await;
        h.ctl.fill_order(&id, 1, "500.00");
        transfer(&h, -signed(side, 1));
        assert!(h.check(CheckKind::Probe).await.reconcile_deferred);

        h.advance(60_000);
        ack_order(&h, &id).await;
        h.advance(59_000);
        refused(&h).await;
        assert!(!position_unexplained(&h), "{side}: still inside the wait");
        h.advance(1_000);
        refused(&h).await;
        assert!(position_unexplained(&h), "{side}: the transfer is lost");
        assert_eq!(last_report(&h), Some((0, signed(side, 1))));

        h.gw.ack_position().unwrap();
        let r = resume(&h).await.unwrap();
        assert_eq!(r.reconcile_ok, Some(true), "{side}: {r:?}");
    }
}

/// The comment on the issue: the ack is the first to see the fill, and the holdings never follow it. It is the same as at a check: the
/// holdings get their time (R7) and then they are reported.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_never_follow_a_fill_that_an_ack_saw_first_are_reported() {
    for side in SIDES {
        let (h, id) = stopped_at_a_live_order(side).await;
        h.ctl.fill_order(&id, 2, "500.00");
        transfer(&h, -signed(side, 2));
        ack_order(&h, &id).await;
        h.advance(119_000);
        refused(&h).await;
        assert!(!position_unexplained(&h), "{side}: still inside the wait");
        h.advance(120_000);
        refused(&h).await;
        assert_eq!(last_report(&h), Some((0, signed(side, 2))));
    }
}

/// The normal case: the order fills, the holdings show it, and then the owner acks. The fill explains the change, so there is nothing
/// to wait for and no position ack to give.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_the_holdings_have_at_the_ack_needs_no_position_ack() {
    for side in SIDES {
        let (h, id) = stopped_at_a_live_order(side).await;
        h.ctl.fill_order(&id, 1, "500.00");
        h.ctl.close_order(&id);
        ack_order(&h, &id).await;
        let r = resume(&h).await.unwrap();
        assert_eq!(r.reconcile_ok, Some(true), "{side}: {r:?}");
        h.advance(10_000);
        let r = h.check(CheckKind::Regular).await;
        assert!(r.plan_hash.is_some(), "{side}: {r:?}");
        assert_eq!(last_report(&h), None);
    }
}

/// The same when the holdings show the fill only after the ack: the resume waits for them and for nothing else.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_follow_after_the_ack_need_no_position_ack() {
    for side in SIDES {
        let (h, id) = stopped_at_a_live_order(side).await;
        h.ctl.fill_order(&id, 3, "500.00");
        transfer(&h, -signed(side, 3));
        ack_order(&h, &id).await;
        refused(&h).await;
        h.advance(30_000);
        transfer(&h, signed(side, 3));
        resume(&h).await.unwrap();
        assert_eq!(last_report(&h), None);
    }
}

/// A fill that was acked explains its own share and no other, before the next `RECONCILE` and after it.
#[tokio::test(flavor = "multi_thread")]
async fn an_acked_fill_explains_one_change_once() {
    for side in SIDES {
        for reconciled_first in [false, true] {
            let (h, id) = stopped_at_a_live_order(side).await;
            h.ctl.fill_order(&id, 1, "500.00");
            ack_order(&h, &id).await;
            if reconciled_first {
                resume(&h).await.unwrap();
            }
            transfer(&h, signed(side, 1));
            h.check(CheckKind::Probe).await;
            h.advance(120_000);
            let r = h.check(CheckKind::Probe).await;
            assert_eq!(r.reconcile_ok, Some(false), "{side} {reconciled_first}");
            let found = if reconciled_first {
                (signed(side, 1), 0)
            } else {
                (signed(side, 2), signed(side, 1))
            };
            assert_eq!(last_report(&h), Some(found), "{side} {reconciled_first}");
        }
    }
}

/// The wait is in memory, and the ledger still says that the baseline lacks the fill: after a restart the next check finds the same.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_after_the_ack_does_not_lose_the_change() {
    for side in SIDES {
        let (h, id) = stopped_at_a_live_order(side).await;
        h.ctl.fill_order(&id, 1, "500.00");
        transfer(&h, -signed(side, 1));
        ack_order(&h, &id).await;
        let h = h.restart();
        refused(&h).await;
        assert!(!position_unexplained(&h), "{side}: waits from the start");
        h.advance(120_000);
        refused(&h).await;
        assert!(position_unexplained(&h), "{side}");
    }
}

/// The first day that the last CLOSED query asked for.
fn closed_read_from(h: &Harness) -> String {
    let queries = h.ctl.requests().into_iter().rev().map(|r| r.query);
    let closed = queries.into_iter().find(|q| q.contains("status=CLOSED"));
    let closed = closed.expect("a CLOSED query");
    let from = closed.split('&').find_map(|p| p.strip_prefix("from="));
    from.expect("never open-ended").to_string()
}

/// R4: an order of ten days ago has ended by the time of the ack, so only its fill keeps it in the window of a check: until the
/// baseline has that fill, or the share that arrives late would have no order to explain it.
#[tokio::test(flavor = "multi_thread")]
async fn an_old_order_stays_in_the_window_until_the_baseline_has_its_acked_fill() {
    const TEN_DAYS: i64 = 10 * 86_400_000;
    for side in SIDES {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
        h.ctl.edit_order(&id, |o| o.ordered_at_ms -= TEN_DAYS);
        h.advance(1_000);
        h.check(CheckKind::Probe).await;
        assert_eq!(h.halt_codes(), vec![Code::UnknownOrder]);
        h.ctl.fill_order(&id, 1, "500.00");
        transfer(&h, -signed(side, 1));
        ack_order(&h, &id).await;

        refused(&h).await;
        let while_it_waits = closed_read_from(&h);
        transfer(&h, signed(side, 1));
        h.advance(10_000);
        resume(&h).await.unwrap();
        assert_eq!(closed_read_from(&h), while_it_waits);
        h.advance(10_000);
        let r = h.check(CheckKind::Regular).await;
        assert!(r.plan_hash.is_some(), "{side}: {r:?}");
        assert!(closed_read_from(&h) > while_it_waits, "{side}");
        assert_eq!(last_report(&h), None);
    }
}

/// The cost of the rule, which an ack no longer hides: the holdings had the share at the first reconcile already and the lists show its
/// fill only later. That looks like a fill that the holdings lack, and one position ack clears it, whether the ack or a check saw
/// the fill first.
#[tokio::test(flavor = "multi_thread")]
async fn a_share_that_the_holdings_showed_before_the_lists_is_reported_once() {
    for ack_first in [true, false] {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", "BUY", 3, "500.00");
        transfer(&h, 1);
        h.advance(1_000);
        h.check(CheckKind::Probe).await;
        transfer(&h, -1);
        h.ctl.fill_order(&id, 1, "500.00"); // moves the holdings too, back to where they were
        h.ctl.close_order(&id);
        if !ack_first {
            assert!(h.check(CheckKind::Probe).await.reconcile_deferred);
        }
        ack_order(&h, &id).await;
        refused(&h).await;
        h.advance(120_000);
        refused(&h).await;
        assert_eq!(last_report(&h), Some((0, 1)), "{ack_first}");
        h.gw.ack_position().unwrap();
        resume(&h).await.unwrap();
        h.advance(10_000);
        let r = h.check(CheckKind::Regular).await;
        assert!(r.plan_hash.is_some(), "{ack_first}: {r:?}");
        assert!(!position_unexplained(&h));
    }
}

/// A documented limit of R7, the same as for a fill that was taken back: after the ack the order leaves the lists. The wait runs, but no
/// check sees the fill, so holdings that never got the share are not reported.
#[tokio::test(flavor = "multi_thread")]
async fn an_order_that_leaves_the_lists_after_the_ack_is_waited_for_but_not_reported() {
    for side in SIDES {
        let (h, id) = stopped_at_a_live_order(side).await;
        h.ctl.fill_order(&id, 3, "500.00");
        transfer(&h, -signed(side, 3));
        ack_order(&h, &id).await;
        assert!(h.ctl.remove_order(&id));
        h.advance(119_000);
        refused(&h).await;
        h.advance(1_000);
        resume(&h).await.unwrap();
        assert!(!position_unexplained(&h), "{side}");
    }
}
