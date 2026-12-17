//! Section 8.9 R7 when the order lists take a fill back (issue #96): the holdings get `listGraceSec` to follow, whether a check or
//! an order ack is the first to see it. Holdings that do not follow are reported (R5).

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_gateway::engine::CheckReport;
use pbl_gateway::ops::Refusal;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

const HALF_AN_HOUR: i64 = 30 * 60_000;
const SIDES: [&str; 2] = ["BUY", "SELL"];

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

/// The holdings follow the lists, which took one share of a `side` order back.
fn the_holdings_follow(h: &Harness, side: &str) {
    let held = h.ctl.holding_qty("SPY");
    let moved = if side == "BUY" { -1 } else { 1 };
    h.ctl.set_holding("SPY", held + moved, "480.00");
}

async fn ack_order(h: &Harness, id: &str) {
    let (gw, id) = (h.gw.clone(), id.to_string());
    tokio::task::spawn_blocking(move || gw.ack_order(&id).unwrap())
        .await
        .unwrap()
}

async fn resume(h: &Harness, code: Code) -> Result<CheckReport, Refusal> {
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || gw.resume(&[code], false))
        .await
        .unwrap()
}

async fn refused(h: &Harness, code: Code) {
    assert_eq!(
        resume(h, code).await.expect_err("refused").reason,
        "reconcile-not-ok"
    );
}

/// A resume with every halt code in force.
async fn try_resume(h: &Harness) -> Result<CheckReport, Refusal> {
    let (gw, codes) = (h.gw.clone(), h.halt_codes());
    tokio::task::spawn_blocking(move || gw.resume(&codes, false))
        .await
        .unwrap()
}

async fn refused_any(h: &Harness) {
    assert_eq!(
        try_resume(h).await.expect_err("refused").reason,
        "reconcile-not-ok"
    );
}

async fn accepted(h: &Harness) {
    try_resume(h).await.unwrap();
}

/// The owner acks the order and the position, as far as there is something to ack.
async fn accept_everything(h: &Harness, id: &str) {
    if !h.gw.ack_list().is_empty() {
        ack_order(h, id).await;
    }
    if position_unexplained(h) {
        h.gw.ack_position().unwrap();
    }
}

fn position_unexplained(h: &Harness) -> bool {
    h.gw.core.lock().unwrap().view.halt.position_unexplained
}

async fn started() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h
}

/// An order that ended with two of three shares filled, on the lists and in the holdings, and a ledger that knows it from a clean
/// check.
async fn two_of_three_filled(side: &str) -> (Harness, String) {
    let h = started().await;
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
    h.ctl.fill_order(&id, 2, "500.00");
    h.ctl.close_order(&id);
    assert_eq!(check_after(&h, HALF_AN_HOUR).await.reconcile_ok, Some(true));
    (h, id)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_a_check_sees_taken_back_is_waited_for_and_reported() {
    for side in SIDES {
        let (h, id) = two_of_three_filled(side).await;
        only_the_lists_show(&h, &id, 1);
        let r = check_after(&h, HALF_AN_HOUR).await;
        assert_eq!(r.reconcile_ok, Some(false), "{side}");
        assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);
        assert!(position_unexplained(&h), "{side}: reported at once");

        h.advance(10_000);
        ack_order(&h, &id).await;
        h.gw.ack_position().unwrap();
        refused(&h, Code::ReconcileMismatch).await;
        h.advance(109_000);
        refused(&h, Code::ReconcileMismatch).await;
        // `listGraceSec` has passed since the check saw it; the ack did not start the wait over
        h.advance(1_000);
        resume(&h, Code::ReconcileMismatch).await.unwrap();
        let r = check_after(&h, 10_000).await;
        assert!(r.plan_hash.is_some(), "{side}: {r:?}");
    }
}

/// An order that ended with two of three shares filled, on the lists and in the holdings. The first reconcile stopped at it (L8), so
/// an ack can be the first to see what the lists do next.
async fn stopped_at_two_of_three(side: &str) -> (Harness, String) {
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
    h.ctl.fill_order(&id, 2, "500.00");
    h.ctl.close_order(&id);
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
    assert_eq!(h.halt_codes(), vec![Code::UnknownOrder]);
    h.advance(10_000);
    (h, id)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_an_order_ack_sees_taken_back_is_waited_for() {
    for side in SIDES {
        let (h, id) = stopped_at_two_of_three(side).await;
        only_the_lists_show(&h, &id, 1);
        ack_order(&h, &id).await;
        refused(&h, Code::UnknownOrder).await;
        h.advance(119_000);
        refused(&h, Code::UnknownOrder).await;
        assert!(!position_unexplained(&h), "{side}: still inside the wait");
    }
}

/// Nobody has told the owner that the holdings still have what the lists took back, so the end of the wait does.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_never_follow_a_fill_taken_back_at_an_ack_are_reported() {
    for side in SIDES {
        let (h, id) = stopped_at_two_of_three(side).await;
        only_the_lists_show(&h, &id, 1);
        ack_order(&h, &id).await;
        refused(&h, Code::UnknownOrder).await;
        h.advance(120_000);
        refused(&h, Code::UnknownOrder).await;
        assert!(position_unexplained(&h), "{side}");
        h.gw.ack_position().unwrap();
        resume(&h, Code::UnknownOrder).await.unwrap();
    }
}

/// The control: the holdings already followed when the ack saw it. The sum could also add up by another change, so the wait runs its
/// full time, and then nothing is reported.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_followed_before_the_ack_are_explained() {
    for side in SIDES {
        let (h, id) = stopped_at_two_of_three(side).await;
        h.ctl.fill_order(&id, 1, "500.00"); // moves the holdings too
        ack_order(&h, &id).await;
        h.advance(119_000);
        refused(&h, Code::UnknownOrder).await;
        h.advance(1_000);
        resume(&h, Code::UnknownOrder).await.unwrap();
        assert!(!position_unexplained(&h), "{side}");
        let r = check_after(&h, 10_000).await;
        assert!(r.plan_hash.is_some(), "{side}: {r:?}");
    }
}

/// The same when a check sees it.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_followed_before_the_check_are_explained() {
    for side in SIDES {
        let (h, id) = two_of_three_filled(side).await;
        h.ctl.fill_order(&id, 1, "500.00");
        let r = check_after(&h, HALF_AN_HOUR).await;
        assert_eq!(r.reconcile_ok, Some(false), "{side}");
        assert!(!position_unexplained(&h), "{side}");
        ack_order(&h, &id).await;
        h.advance(119_000);
        refused(&h, Code::ReconcileMismatch).await;
        h.advance(1_000);
        resume(&h, Code::ReconcileMismatch).await.unwrap();
        assert!(!position_unexplained(&h), "{side}");
    }
}

/// The holdings follow during the wait that an ack started: the wait still runs its full time, and nothing is reported.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_follow_after_the_ack_are_explained() {
    for side in SIDES {
        let (h, id) = stopped_at_two_of_three(side).await;
        only_the_lists_show(&h, &id, 1);
        ack_order(&h, &id).await;
        refused(&h, Code::UnknownOrder).await;
        the_holdings_follow(&h, side);
        h.advance(119_000);
        refused(&h, Code::UnknownOrder).await;
        h.advance(1_000);
        resume(&h, Code::UnknownOrder).await.unwrap();
        assert!(!position_unexplained(&h), "{side}");
    }
}

/// A check took the lower fill into the baseline, and then the holdings follow. No order explains that any more, so it has its own
/// wait and report, as when the holdings catch up with a new fill (issue #90).
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_follow_after_the_mismatch_are_a_change_of_their_own() {
    for side in SIDES {
        let (h, id) = two_of_three_filled(side).await;
        only_the_lists_show(&h, &id, 1);
        check_after(&h, HALF_AN_HOUR).await;
        ack_order(&h, &id).await;
        h.gw.ack_position().unwrap();
        the_holdings_follow(&h, side);
        refused(&h, Code::ReconcileMismatch).await;
        h.advance(120_000);
        refused(&h, Code::ReconcileMismatch).await;
        assert!(position_unexplained(&h), "{side}");
        h.gw.ack_position().unwrap();
        resume(&h, Code::ReconcileMismatch).await.unwrap();
    }
}

/// A check waits for a third share that only the lists show when they take it back, and the second one with it. The wait for the
/// take-back runs from when it was seen, and not from the first sight of the third share.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_taken_back_while_an_increase_waits_has_its_own_wait() {
    for (side, acked_first) in [
        ("BUY", false),
        ("SELL", false),
        ("BUY", true),
        ("SELL", true),
    ] {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
        h.ctl.fill_order(&id, 2, "500.00");
        h.advance(1_000);
        h.check(CheckKind::Probe).await;
        h.advance(10_000);
        only_the_lists_show(&h, &id, 3);
        assert!(h.check(CheckKind::Probe).await.reconcile_deferred);

        h.advance(100_000);
        only_the_lists_show(&h, &id, 1);
        let codes = if acked_first {
            vec![Code::UnknownOrder]
        } else {
            assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
            h.gw.ack_position().unwrap();
            h.halt_codes()
        };
        ack_order(&h, &id).await;
        let try_resume = |codes: Vec<Code>| {
            let gw = h.gw.clone();
            tokio::task::spawn_blocking(move || gw.resume(&codes, false).map(|_| ()))
        };
        h.advance(30_000); // the wait for the third share would be over
        let r = try_resume(codes.clone()).await.unwrap();
        assert_eq!(r.unwrap_err().reason, "reconcile-not-ok", "{side}");
        h.advance(120_000);
        let r = try_resume(codes.clone()).await.unwrap();
        // without a check before the ack nobody has reported the holdings yet
        assert_eq!(r.is_err(), acked_first, "{side}");
        if acked_first {
            assert!(position_unexplained(&h), "{side}");
        }
    }
}

/// The fill comes back while the holdings are waited for after a check saw it go. The lists are ahead of the baseline again, so it is
/// a new fill with a whole wait of its own, and holdings that never moved are reported.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_comes_back_after_a_mismatch_waits_again() {
    for side in SIDES {
        let (h, id) = two_of_three_filled(side).await;
        only_the_lists_show(&h, &id, 1);
        check_after(&h, HALF_AN_HOUR).await;
        h.gw.ack_position().unwrap();
        h.advance(110_000);
        only_the_lists_show(&h, &id, 2);
        ack_order(&h, &id).await;
        h.advance(119_000);
        refused(&h, Code::ReconcileMismatch).await;
        assert!(!position_unexplained(&h), "{side}");
        // that check was the first to see that the holdings lack it
        h.advance(120_000);
        refused(&h, Code::ReconcileMismatch).await;
        assert!(position_unexplained(&h), "{side}");
    }
}

/// The fill comes back before any check looked at the take-back that an ack accepted. The holdings never moved, so nothing is
/// unexplained, but the lists moved again: the fill that came back has a whole wait of its own.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_comes_back_after_an_ack_waits_again() {
    for side in SIDES {
        let (h, id) = stopped_at_two_of_three(side).await;
        only_the_lists_show(&h, &id, 1);
        ack_order(&h, &id).await;
        h.advance(110_000);
        only_the_lists_show(&h, &id, 2);
        h.check(CheckKind::Probe).await;
        ack_order(&h, &id).await;
        h.advance(60_000);
        h.check(CheckKind::Probe).await; // sees the same return, which does not start the wait over
        h.advance(59_000);
        refused_any(&h).await;
        h.advance(1_000);
        accepted(&h).await;
        assert!(!position_unexplained(&h), "{side}");
    }
}

/// The holdings followed the take-back that an ack saw first, and then the fill comes back. The owner accepts the order and the share
/// that left, and the holdings still get their time for the share that came back.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_comes_back_after_the_holdings_followed_waits_again() {
    for side in SIDES {
        let (h, id) = stopped_at_two_of_three(side).await;
        only_the_lists_show(&h, &id, 1);
        ack_order(&h, &id).await;
        h.advance(50_000);
        the_holdings_follow(&h, side);
        h.advance(60_000);
        only_the_lists_show(&h, &id, 2);
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
        assert!(position_unexplained(&h), "{side}");
        ack_order(&h, &id).await;
        h.gw.ack_position().unwrap();
        h.advance(11_000);
        refused_any(&h).await;
        h.advance(108_000);
        refused_any(&h).await;
        h.advance(1_000);
        accepted(&h).await;
    }
}

/// The lists take back two shares and show them again one at a time, with the holdings one step behind. The last share has a wait of its
/// own as well, and a later check that sees it again does not start that wait over.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_comes_back_in_steps_waits_for_each_step() {
    for side in SIDES {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
        h.ctl.fill_order(&id, 3, "500.00");
        h.advance(1_000);
        h.check(CheckKind::Probe).await;
        accept_everything(&h, &id).await;

        let held = h.ctl.holding_qty("SPY");
        let mut in_holdings = 3;
        for shown in [1, 2, 3] {
            h.advance(50_000);
            h.ctl.fill_order(&id, shown, "500.00");
            // the holdings are where the lists were one step ago
            let behind = if side == "BUY" {
                in_holdings - 3
            } else {
                3 - in_holdings
            };
            h.ctl.set_holding("SPY", held + behind, "480.00");
            in_holdings = shown;
            h.check(CheckKind::Probe).await;
            accept_everything(&h, &id).await;
        }
        // the return to 2 was first seen 50 s before the return to 3
        for _ in 0..7 {
            h.advance(11_000);
            h.check(CheckKind::Probe).await;
            accept_everything(&h, &id).await;
            refused_any(&h).await;
        }
        h.advance(42_000);
        refused_any(&h).await;
        h.advance(1_000);
        accepted(&h).await;
    }
}

/// An ack is the first to see that the fill came back, after a check or an ack saw it go.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_an_ack_sees_come_back_waits_again() {
    for (side, check_saw_it_go) in [
        ("BUY", false),
        ("SELL", false),
        ("BUY", true),
        ("SELL", true),
    ] {
        let (h, id) = stopped_at_two_of_three(side).await;
        h.ctl.fill_order(&id, 1, "500.00"); // the holdings follow
        if check_saw_it_go {
            h.check(CheckKind::Probe).await;
        }
        h.advance(110_000);
        only_the_lists_show(&h, &id, 2);
        ack_order(&h, &id).await;
        h.advance(119_000);
        refused_any(&h).await;
    }
}

/// A restart forgets the take-back that an ack saw, and the ledger still knows that the baseline has more than the ack saw.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_comes_back_after_a_restart_waits_again() {
    for side in SIDES {
        let (h, id) = stopped_at_two_of_three(side).await;
        h.ctl.fill_order(&id, 1, "500.00"); // the holdings follow
        ack_order(&h, &id).await;
        let h = h.restart();
        only_the_lists_show(&h, &id, 2);
        h.check(CheckKind::Probe).await;
        ack_order(&h, &id).await;
        h.gw.ack_position().unwrap();
        h.advance(119_000);
        refused_any(&h).await;
        h.advance(1_000);
        accepted(&h).await;
    }
}

/// Every change of flapping lists starts a wait. When they stop, the last wait is the only one left, whichever way they stop, whether
/// or not the holdings follow, and however many checks look meanwhile.
#[tokio::test(flavor = "multi_thread")]
async fn lists_that_stop_flapping_let_the_resume_through() {
    for side in SIDES {
        for flaps in [4, 5] {
            for holdings_follow in [false, true] {
                let (h, id) = stopped_at_two_of_three(side).await;
                for i in 0..flaps {
                    let shown = if i % 2 == 0 { 1 } else { 2 };
                    if holdings_follow {
                        h.ctl.fill_order(&id, shown, "500.00");
                    } else {
                        only_the_lists_show(&h, &id, shown);
                    }
                    h.check(CheckKind::Probe).await;
                    h.advance(30_000);
                    accept_everything(&h, &id).await;
                }
                let case = format!("{side}, {flaps} flaps, holdings follow: {holdings_follow}");
                // the last change was seen 30 s ago
                for _ in 0..8 {
                    h.advance(10_000);
                    h.check(CheckKind::Probe).await;
                    accept_everything(&h, &id).await;
                }
                h.advance(9_000);
                refused_any(&h).await;
                h.advance(1_000);
                h.check(CheckKind::Probe).await;
                accept_everything(&h, &id).await;
                let r = try_resume(&h).await;
                assert!(r.is_ok(), "{case}: {r:?}");
            }
        }
    }
}

/// A `RECONCILE` written for another order takes the lower fill into the baseline while the wait that the ack started runs.
#[tokio::test(flavor = "multi_thread")]
async fn a_mismatch_of_another_order_does_not_end_the_wait_for_a_take_back() {
    for side in SIDES {
        let h = started().await;
        let other = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
        let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
        h.ctl.fill_order(&id, 2, "500.00");
        h.advance(1_000);
        h.check(CheckKind::Probe).await;
        h.advance(200_000);
        ack_order(&h, &other).await;
        only_the_lists_show(&h, &id, 1);
        ack_order(&h, &id).await;
        h.advance(10_000);
        h.ctl.remove_order(&other);
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
        assert!(position_unexplained(&h), "{side}");
        ack_order(&h, &other).await;
        h.gw.ack_position().unwrap();
        let try_resume = || {
            let (gw, codes) = (h.gw.clone(), h.halt_codes());
            tokio::task::spawn_blocking(move || gw.resume(&codes, false).map(|_| ()))
        };
        h.advance(109_000);
        let r = try_resume().await.unwrap();
        assert_eq!(r.unwrap_err().reason, "reconcile-not-ok", "{side}");
        h.advance(1_000);
        try_resume().await.unwrap().unwrap();
    }
}

/// The wait is in memory. A restart before any `RECONCILE` took the lower fill in starts it over, because the baseline still has the
/// fill that was taken back.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_after_the_ack_starts_the_wait_over() {
    let (h, id) = stopped_at_two_of_three("BUY").await;
    only_the_lists_show(&h, &id, 1);
    ack_order(&h, &id).await;
    h.advance(119_000);
    let h = h.restart();
    refused(&h, Code::UnknownOrder).await;
    h.advance(119_000);
    refused(&h, Code::UnknownOrder).await;
    assert!(!position_unexplained(&h));
}

/// The holdings move by one share of their own, up or down, and no list shows why.
fn the_holdings_move(h: &Harness, shares: i64) {
    let held = h.ctl.holding_qty("SPY");
    h.ctl.set_holding("SPY", held + shares, "480.00");
}

/// Another trade moves the holdings by as much as the take-back would, and its order is not listed yet. The sum of the changes adds up,
/// but the share that was taken back is still there, so the wait runs on until the order shows.
#[tokio::test(flavor = "multi_thread")]
async fn another_trade_of_the_same_size_does_not_end_the_wait() {
    for (side, other) in [("BUY", "SELL"), ("SELL", "BUY")] {
        let (h, id) = stopped_at_two_of_three(side).await;
        only_the_lists_show(&h, &id, 1);
        ack_order(&h, &id).await;
        the_holdings_move(&h, if side == "BUY" { -1 } else { 1 });
        h.advance(10_000);
        refused(&h, Code::UnknownOrder).await;

        let traded = h.ctl.inject_manual_order("SPY", other, 1, "500.00");
        only_the_lists_show(&h, &traded, 1);
        h.advance(110_000);
        refused(&h, Code::UnknownOrder).await;
        h.advance(120_000);
        refused(&h, Code::UnknownOrder).await;
        assert!(position_unexplained(&h), "{side}: one share too many");
    }
}

/// A transfer of the same size was already waiting as an unexplained change when the ack saw the take-back.
#[tokio::test(flavor = "multi_thread")]
async fn a_transfer_that_waits_already_does_not_stand_for_the_holdings_that_follow() {
    for side in SIDES {
        let (h, id) = stopped_at_two_of_three(side).await;
        the_holdings_follow(&h, side); // a transfer, as far as anyone knows
        assert!(h.check(CheckKind::Probe).await.reconcile_deferred);
        only_the_lists_show(&h, &id, 1);
        h.advance(10_000);
        ack_order(&h, &id).await;
        refused(&h, Code::UnknownOrder).await;
        // the share that was taken back leaves too, and now there is one change too many
        the_holdings_follow(&h, side);
        h.advance(119_000);
        refused(&h, Code::UnknownOrder).await;
        h.advance(120_000);
        refused(&h, Code::UnknownOrder).await;
        assert!(position_unexplained(&h), "{side}");
    }
}

/// The lists show a fill of an order that the ledger has without one (a mismatch) and take it back before the owner acks anything. The
/// take-back is what the ledger has, so it is no mismatch and no check writes it down. It is one take-back all the same, with one wait.
#[tokio::test(flavor = "multi_thread")]
async fn a_take_back_that_is_no_mismatch_is_waited_for_once() {
    for (side, ack_meanwhile) in [
        ("BUY", false),
        ("SELL", false),
        ("BUY", true),
        ("SELL", true),
    ] {
        let h = started().await;
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
        h.advance(1_000);
        let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
        h.ctl.close_order(&id);
        assert_eq!(check_after(&h, HALF_AN_HOUR).await.reconcile_ok, Some(true));
        only_the_lists_show(&h, &id, 1);
        assert_eq!(
            check_after(&h, HALF_AN_HOUR).await.reconcile_ok,
            Some(false)
        );
        h.gw.ack_position().unwrap();

        h.advance(HALF_AN_HOUR);
        only_the_lists_show(&h, &id, 0);
        assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
        assert!(check_after(&h, 60_000).await.reconcile_deferred);
        if ack_meanwhile {
            ack_order(&h, &id).await;
        }
        assert_eq!(check_after(&h, 60_000).await.reconcile_ok, Some(false));
        assert!(position_unexplained(&h), "{side}: the wait is over");
        h.gw.ack_position().unwrap();
        if !ack_meanwhile {
            ack_order(&h, &id).await;
        }
        resume(&h, Code::ReconcileMismatch).await.unwrap();
    }
}

/// The same take-back, and a fill of another symbol that only the lists show keeps the checks from writing a `RECONCILE` when its wait
/// is over. The next check does not take it for a new one.
#[tokio::test(flavor = "multi_thread")]
async fn a_take_back_that_is_no_mismatch_does_not_wait_again_behind_another_wait() {
    for side in SIDES {
        let h = started().await;
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
        h.advance(1_000);
        let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
        h.ctl.close_order(&id);
        assert_eq!(check_after(&h, HALF_AN_HOUR).await.reconcile_ok, Some(true));
        h.ctl.fill_order(&id, 1, "500.00"); // moves the holdings too
        let r = check_after(&h, HALF_AN_HOUR).await;
        assert_eq!(r.reconcile_ok, Some(false));

        h.advance(HALF_AN_HOUR);
        h.ctl.fill_order(&id, 0, "500.00");
        assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
        h.advance(60_000);
        let held = h.ctl.holding_qty("TLT");
        let other = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
        h.ctl.fill_order(&other, 1, "90.00");
        h.ctl.set_holding("TLT", held, "90.00");
        assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
        assert!(check_after(&h, 70_000).await.reconcile_deferred);
        h.ctl.set_holding("TLT", held + 1, "90.00");
        let r = check_after(&h, 10_000).await;
        assert_eq!(r.reconcile_ok, Some(true), "{side}: {r:?}");
    }
}

/// The lists go back and forth. The second take-back is a new one: the holdings can have followed the fill that came back in between.
#[tokio::test(flavor = "multi_thread")]
async fn a_second_take_back_to_the_same_fill_has_its_own_wait() {
    for (side, acked_first) in [
        ("BUY", false),
        ("SELL", false),
        ("BUY", true),
        ("SELL", true),
    ] {
        let (h, id) = stopped_at_two_of_three(side).await;
        only_the_lists_show(&h, &id, 1);
        if acked_first {
            ack_order(&h, &id).await;
        } else {
            h.check(CheckKind::Probe).await;
            h.gw.ack_position().unwrap();
        }
        h.advance(50_000);
        only_the_lists_show(&h, &id, 2);
        h.check(CheckKind::Probe).await;
        h.advance(50_000);
        only_the_lists_show(&h, &id, 1);
        h.check(CheckKind::Probe).await;
        if !h.gw.ack_list().is_empty() {
            ack_order(&h, &id).await;
        }
        let try_resume = || {
            let (gw, codes) = (h.gw.clone(), h.halt_codes());
            tokio::task::spawn_blocking(move || gw.resume(&codes, false).map(|_| ()))
        };
        h.advance(119_000); // the first take-back was seen 219 s ago
        if position_unexplained(&h) {
            h.gw.ack_position().unwrap();
        }
        let r = try_resume().await.unwrap();
        assert_eq!(
            r.unwrap_err().reason,
            "reconcile-not-ok",
            "{side} {acked_first}"
        );
    }
}

/// A documented limit of R7 (issue #104): after an ack that is the first to see the take-back the order leaves the lists. The wait
/// runs, but no check sees the lower fill any more, so the share that the holdings still have is not reported.
#[tokio::test(flavor = "multi_thread")]
async fn an_order_that_leaves_the_lists_after_the_ack_is_waited_for_but_not_reported() {
    for side in SIDES {
        let (h, id) = stopped_at_two_of_three(side).await;
        only_the_lists_show(&h, &id, 1);
        ack_order(&h, &id).await;
        assert!(h.ctl.remove_order(&id));
        h.advance(119_000);
        refused(&h, Code::UnknownOrder).await;
        h.advance(1_000);
        resume(&h, Code::UnknownOrder).await.unwrap();
        assert!(!position_unexplained(&h), "{side}");
    }
}

/// The same when the holdings seem to have followed: the ledger still knows that the baseline has more than the lists show.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_does_not_take_holdings_that_add_up_for_a_wait_that_is_over() {
    for side in SIDES {
        let (h, id) = stopped_at_two_of_three(side).await;
        only_the_lists_show(&h, &id, 1);
        ack_order(&h, &id).await;
        the_holdings_follow(&h, side); // or another change of the same size
        h.advance(10_000);
        let h = h.restart();
        refused(&h, Code::UnknownOrder).await;
        h.advance(120_000);
        resume(&h, Code::UnknownOrder).await.unwrap();
        assert!(!position_unexplained(&h), "{side}");
    }
}

/// The lists take back one of two new fills that the baseline never had, and the holdings have as much as the lists show then. That
/// share can be the one that still goes away.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_fill_that_is_taken_back_in_part_waits_its_full_time() {
    for side in SIDES {
        let h = started().await;
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
        h.advance(1_000);
        let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
        only_the_lists_show(&h, &id, 2);
        assert!(h.check(CheckKind::Probe).await.reconcile_deferred);
        h.advance(10_000);
        only_the_lists_show(&h, &id, 1);
        the_holdings_move(&h, if side == "BUY" { 1 } else { -1 });
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
        assert!(!position_unexplained(&h), "{side}");
        ack_order(&h, &id).await;
        h.advance(119_000);
        refused(&h, Code::ReconcileMismatch).await;
        h.advance(1_000);
        resume(&h, Code::ReconcileMismatch).await.unwrap();
    }
}
