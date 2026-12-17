//! Section 8.9 R7 at the first reconcile (L8, issue #94): it has no baseline to compare with, so one look cannot tell whether the
//! holdings have a fill that the order lists show. The holdings get `listGraceSec` to catch up with it, as with any other fill.

mod common;

use common::*;
use pbl_account::code::Code;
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

/// The lists show the order filled up to `filled`, and the holdings do not move.
fn only_the_lists_show(h: &Harness, id: &str, filled: i64) {
    let before = h.ctl.holding_qty("SPY");
    h.ctl.fill_order(id, filled, "500.00");
    h.ctl.set_holding("SPY", before, "480.00");
}

/// The holdings move by one share of a `side` order.
fn the_holdings_follow(h: &Harness, side: &str) {
    let held = h.ctl.holding_qty("SPY");
    let moved = if side == "BUY" { 1 } else { -1 };
    h.ctl.set_holding("SPY", held + moved, "480.00");
}

async fn ack_order(h: &Harness, id: &str) {
    let (gw, id) = (h.gw.clone(), id.to_string());
    tokio::task::spawn_blocking(move || gw.ack_order(&id).unwrap())
        .await
        .unwrap()
}

async fn resume(h: &Harness) -> Result<CheckReport, Refusal> {
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || gw.resume(&[Code::UnknownOrder], false))
        .await
        .unwrap()
}

async fn refused(h: &Harness) {
    let refusal = resume(h).await.expect_err("refused");
    assert_eq!(refusal.reason, "reconcile-not-ok");
}

fn position_unexplained(h: &Harness) -> bool {
    h.gw.core.lock().unwrap().view.halt.position_unexplained
}

/// The first reconcile stops at an order of today with one share filled, which only the lists show.
async fn stopped_at_a_fill(side: &str) -> (Harness, String) {
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
    only_the_lists_show(&h, &id, 1);
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
    assert_eq!(h.halt_codes(), vec![Code::UnknownOrder]);
    (h, id)
}

/// The order of the issue: the owner acks and resumes ten seconds later, while the holdings lack the share.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_halts_the_first_reconcile_holds_the_resume_back() {
    for side in SIDES {
        let (h, id) = stopped_at_a_fill(side).await;
        h.advance(10_000);
        ack_order(&h, &id).await;
        refused(&h).await;
        assert_eq!(h.count("PLAN_PROPOSED"), 0, "{side}");
        // the ack did not start the wait over: it runs from the first reconcile
        h.advance(109_000);
        refused(&h).await;
        h.advance(1_000);
        resume(&h).await.unwrap();
        assert!(!position_unexplained(&h), "{side}");
    }
}

/// The wait outlives the process: the ledger has the first reconcile's time and fills, so a restart neither ends the wait nor starts
/// it over, whether the owner acks before or after it.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_inside_the_wait_keeps_the_rest_of_it() {
    for (side, ack_first) in [
        ("BUY", true),
        ("SELL", true),
        ("BUY", false),
        ("SELL", false),
    ] {
        let (h, id) = stopped_at_a_fill(side).await;
        h.advance(10_000);
        if ack_first {
            ack_order(&h, &id).await;
        }
        let h = h.restart();
        if !ack_first {
            ack_order(&h, &id).await;
        }
        refused(&h).await;
        h.advance(109_000);
        refused(&h).await;
        h.advance(1_000);
        resume(&h).await.unwrap();
    }
}

const DAY_MS: i64 = 86_400_000;
const HALF_AN_HOUR: i64 = 30 * 60_000;

/// An order placed the day before the ledger was created, filled just now. It is on the CLOSED list only, so it does not stop the
/// first reconcile (L8). The holdings lack its share.
fn older_order_filled_now(h: &Harness, side: &str) -> String {
    let id = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
    h.ctl.edit_order(&id, |o| o.ordered_at_ms -= DAY_MS);
    only_the_lists_show(h, &id, 1);
    id
}

/// The first reconcile stops at another order, which has no fill. The older one is in `RECONCILE.unrecordedFills`.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_fill_of_an_order_that_is_no_target_holds_the_resume_back() {
    for side in SIDES {
        let h = started().await;
        older_order_filled_now(&h, side);
        let target = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
        h.advance(1_000);
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
        assert_eq!(h.gw.ack_list().len(), 1, "{side}");
        h.advance(10_000);
        ack_order(&h, &target).await;
        refused(&h).await;
        h.advance(110_000);
        resume(&h).await.unwrap();
    }
}

/// The control: the older order was filled the day before too. The holdings had longer than `listGraceSec` for it.
#[tokio::test(flavor = "multi_thread")]
async fn an_old_fill_of_an_order_that_is_no_target_does_not_hold_the_resume_back() {
    let h = started().await;
    let id = older_order_filled_now(&h, "BUY");
    h.ctl
        .edit_order(&id, |o| o.filled_at_ms = Some(T0 - DAY_MS + 60_000));
    let target = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
    ack_order(&h, &target).await;
    resume(&h).await.unwrap();
}

/// Nothing stops the first reconcile, and the same check would make a plan. The fill puts both off until the wait is over.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_fill_puts_off_a_first_reconcile_that_nothing_halts() {
    for (side, restart) in [
        ("BUY", false),
        ("SELL", false),
        ("BUY", true),
        ("SELL", true),
    ] {
        let mut h = started().await;
        older_order_filled_now(&h, side);
        h.advance(1_000);
        let r = h.check(CheckKind::Regular).await;
        assert!(r.reconcile_deferred, "{side}: {r:?}");
        assert!(r.codes.contains(&Code::ReconcileStale), "{side}: {r:?}");
        assert_eq!((h.count("RECONCILE"), h.count("PLAN_PROPOSED")), (0, 0));
        assert!(h.halt_codes().is_empty(), "{side}");

        if restart {
            // no `RECONCILE` has the fill yet, so the wait starts over
            h.advance(60_000);
            h = h.restart();
            assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
        }
        h.advance(60_000);
        assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
        // the holdings catch up, and the first baseline has the share: there is nothing to report
        the_holdings_follow(&h, side);
        h.advance(60_000);
        let r = h.check(CheckKind::Regular).await;
        assert_eq!(r.reconcile_ok, Some(true), "{side}: {r:?}");
        assert!(r.plan_hash.is_some(), "{side}: {r:?}");
        h.advance(HALF_AN_HOUR);
        let r = h.check(CheckKind::Regular).await;
        assert_eq!(r.reconcile_ok, Some(true), "{side}: {r:?}");
    }
}

/// The controls: no order at all, and an older order whose fill is from the day before. The first reconcile is as quick as ever.
#[tokio::test(flavor = "multi_thread")]
async fn a_first_reconcile_without_a_new_fill_waits_for_nothing() {
    for old_order in [false, true] {
        let h = started().await;
        if old_order {
            let id = older_order_filled_now(&h, "BUY");
            h.ctl
                .edit_order(&id, |o| o.filled_at_ms = Some(T0 - DAY_MS + 60_000));
        }
        h.advance(1_000);
        let r = h.check(CheckKind::Regular).await;
        assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
        assert!(r.plan_hash.is_some(), "{r:?}");
    }
}

/// The share arrives inside the wait. The baseline has its fill already, so no order explains the change: it is reported like any
/// other one, and no plan is made before the owner has accepted it.
#[tokio::test(flavor = "multi_thread")]
async fn holdings_that_catch_up_inside_the_wait_are_reported() {
    for side in SIDES {
        let (h, id) = stopped_at_a_fill(side).await;
        h.advance(10_000);
        ack_order(&h, &id).await;
        the_holdings_follow(&h, side);
        refused(&h).await;
        h.advance(120_000);
        refused(&h).await;
        assert!(position_unexplained(&h), "{side}");
        h.gw.ack_position().unwrap();
        resume(&h).await.unwrap();
        assert_eq!(h.count("PLAN_PROPOSED"), 0, "{side}");
    }
}

/// The service died between the events of the first reconcile (an older ledger wrote them one by one), so it runs again on an order
/// that the ledger knows. The fill is in `RECONCILE.unrecordedFills`, and it waits all the same, also after one more restart.
#[tokio::test(flavor = "multi_thread")]
async fn a_first_reconcile_that_runs_again_waits_too() {
    use pbl_account::event::{Event, ExternalOrder, Halt, HaltBy};
    use pbl_account::order::OrderState;
    use pbl_account::snapshot::Side;
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    only_the_lists_show(&h, &id, 1);
    {
        let now = h.gw.clock.now();
        let halt = Event::Halt(Halt {
            codes: vec![Code::UnknownOrder],
            by: HaltBy::System,
            order_ids: Some(vec![id.clone()]),
        });
        let order = Event::ExternalOrder(ExternalOrder {
            order_id: id.clone(),
            symbol: "SPY".into(),
            side: Side::Buy,
            qty: 1,
            filled_qty: 1,
            state: OrderState::Filled,
            ordered_at: now,
        });
        let mut core = h.gw.core.lock().unwrap();
        core.commit_all(now, &[halt, order]).unwrap();
    }
    let h = h.restart();
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
    let h = h.restart();
    h.advance(10_000);
    ack_order(&h, &id).await;
    refused(&h).await;
    h.advance(110_000);
    resume(&h).await.unwrap();
}

/// The control: the first reconcile stops at a live order without a fill. There is nothing to wait for.
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_without_a_fill_does_not_hold_the_resume_back() {
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
    let h = h.restart();
    ack_order(&h, &id).await;
    resume(&h).await.unwrap();
}

/// The cost: the holdings had the share all along, which one look cannot tell. The fill waits once, and nothing is reported.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_the_holdings_have_already_waits_once() {
    for side in SIDES {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
        h.ctl.fill_order(&id, 1, "500.00"); // moves the holdings too
        h.advance(1_000);
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
        ack_order(&h, &id).await;
        h.advance(119_000);
        refused(&h).await;
        h.advance(1_000);
        resume(&h).await.unwrap();
        assert!(!position_unexplained(&h), "{side}");
        h.advance(HALF_AN_HOUR);
        let r = h.check(CheckKind::Regular).await;
        assert!(r.plan_hash.is_some(), "{side}: {r:?}");
    }
}

/// The price of putting the first reconcile off: it has not happened yet, so an order that the owner places meanwhile stops it (L8).
#[tokio::test(flavor = "multi_thread")]
async fn an_order_placed_while_the_first_reconcile_is_put_off_stops_it() {
    let h = started().await;
    older_order_filled_now(&h, "BUY");
    h.advance(1_000);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    h.advance(HALF_AN_HOUR);
    assert_eq!(h.check(CheckKind::Regular).await.reconcile_ok, Some(false));
    assert_eq!(h.halt_codes(), vec![Code::UnknownOrder]);
}

/// The first reconcile stops at a live order of three days ago, whose only fill is from the day before the ledger. The wait does not
/// ask when an order that stops it was filled.
#[tokio::test(flavor = "multi_thread")]
async fn an_old_fill_of_an_order_that_halts_holds_the_resume_back_too() {
    for side in SIDES {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 2, "500.00");
        only_the_lists_show(&h, &id, 1);
        h.ctl.edit_order(&id, |o| {
            o.ordered_at_ms -= 3 * DAY_MS;
            o.filled_at_ms = Some(T0 - DAY_MS);
        });
        h.advance(1_000);
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
        ack_order(&h, &id).await;
        h.advance(119_000);
        refused(&h).await;
        h.advance(1_000);
        resume(&h).await.unwrap();
    }
}

/// An order placed up to a week before the ledger, so also before a long weekend, fills just before the first check. That check reads
/// far enough back to see it. The order is closed and older than the ledger, so it stops nothing (L8).
#[tokio::test(flavor = "multi_thread")]
async fn a_new_fill_of_an_order_from_the_week_before_puts_the_first_reconcile_off() {
    for (side, days) in [("BUY", 4), ("SELL", 4), ("BUY", 7), ("SELL", 7)] {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
        h.ctl.edit_order(&id, |o| o.ordered_at_ms -= days * DAY_MS);
        only_the_lists_show(&h, &id, 1);
        h.advance(1_000);
        let r = h.check(CheckKind::Regular).await;
        assert!(r.reconcile_deferred, "{side} {days}: {r:?}");
        assert!(r.plan_hash.is_none(), "{side} {days}: {r:?}");
        assert!(h.halt_codes().is_empty(), "{side} {days}");
        h.advance(120_000);
        let r = h.check(CheckKind::Regular).await;
        assert_eq!(r.reconcile_ok, Some(true), "{side} {days}: {r:?}");
        assert_eq!(h.count("HALT"), 0, "{side} {days}");
    }
}

/// The control: the week before the ledger has filled, canceled and partly filled orders, all from before it. They neither stop the
/// first reconcile nor put it off.
#[tokio::test(flavor = "multi_thread")]
async fn a_week_of_old_orders_does_not_slow_the_first_reconcile() {
    let h = started().await;
    // cheap, so that the account has the money for them
    for (days, filled) in [(1, 2), (2, 0), (4, 1), (6, 2)] {
        let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "1.00");
        h.ctl.fill_order(&id, filled, "1.00");
        if filled < 2 {
            h.ctl.close_order(&id);
        }
        h.ctl.edit_order(&id, |o| {
            o.ordered_at_ms -= days * DAY_MS;
            o.filled_at_ms = o.filled_at_ms.map(|at| at - days * DAY_MS);
        });
    }
    h.advance(1_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(r.plan_hash.is_some(), "{r:?}");
    assert!(h.halt_codes().is_empty());
}

/// The baseline has the first share of two, and the lists show the second one while the first still waits. The holdings move by one
/// share, which can be either. It does not end the wait for the second share, whether a check saw that one before the holdings moved
/// or only with them.
#[tokio::test(flavor = "multi_thread")]
async fn the_share_of_the_first_fill_does_not_end_the_wait_for_a_later_one() {
    for (side, same_order, seen_before) in [
        ("BUY", true, true),
        ("SELL", true, true),
        ("BUY", true, false),
        ("SELL", true, false),
        ("BUY", false, true),
        ("SELL", false, false),
    ] {
        let case = format!("{side}, same order: {same_order}, seen before: {seen_before}");
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 2, "500.00");
        only_the_lists_show(&h, &id, 1);
        h.advance(1_000);
        h.check(CheckKind::Probe).await;
        ack_order(&h, &id).await;
        h.advance(115_000);
        if same_order {
            only_the_lists_show(&h, &id, 2);
        } else {
            let other = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
            only_the_lists_show(&h, &other, 1);
        }
        if seen_before {
            assert!(h.check(CheckKind::Probe).await.reconcile_deferred, "{case}");
        }
        the_holdings_follow(&h, side);
        h.advance(5_000);
        // the wait for the first share is over
        assert!(resume(&h).await.is_err(), "{case}");
        // a whole `listGraceSec` after the second share was first seen
        h.advance(if seen_before { 114_000 } else { 119_000 });
        assert!(resume(&h).await.is_err(), "{case}");
        h.advance(1_000);
        resume(&h).await.unwrap_or_else(|e| panic!("{case}: {e:?}"));
    }
}

/// The holdings get the first share between two checks, half an hour apart, and the lists a second one just before the later check.
/// The holdings add up, but the second share is not there.
#[tokio::test(flavor = "multi_thread")]
async fn a_share_that_came_between_two_checks_does_not_stand_for_a_later_fill() {
    for side in SIDES {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 2, "500.00");
        only_the_lists_show(&h, &id, 1);
        h.advance(1_000);
        h.check(CheckKind::Probe).await;
        ack_order(&h, &id).await;
        the_holdings_follow(&h, side);
        h.advance(HALF_AN_HOUR);
        only_the_lists_show(&h, &id, 2);
        refused(&h).await;
        h.advance(119_000);
        refused(&h).await;
        h.advance(1_000);
        resume(&h).await.unwrap();
    }
}

/// The control: once a check has seen the end of the first wait, a later fill ends its wait with its own share, as ever.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_after_the_wait_of_the_first_one_still_ends_early() {
    for side in SIDES {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 2, "500.00");
        only_the_lists_show(&h, &id, 1);
        h.advance(1_000);
        h.check(CheckKind::Probe).await;
        ack_order(&h, &id).await;
        h.advance(120_000);
        resume(&h).await.unwrap();
        h.advance(1_000);
        only_the_lists_show(&h, &id, 2);
        assert!(h.check(CheckKind::Probe).await.reconcile_deferred);
        the_holdings_follow(&h, side);
        h.advance(1_000);
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    }
}

/// The wait for the later fill is never longer than `listGraceSec` from when it was seen, also when more of the order follows: each
/// share has its own, and a check that the first wait no longer holds back does not start one over.
#[tokio::test(flavor = "multi_thread")]
async fn fills_that_follow_one_another_wait_once_each() {
    for side in SIDES {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 3, "500.00");
        only_the_lists_show(&h, &id, 1);
        h.advance(1_000);
        h.check(CheckKind::Probe).await;
        ack_order(&h, &id).await;
        for filled in [2, 3] {
            h.advance(100_000);
            only_the_lists_show(&h, &id, filled);
            assert!(h.check(CheckKind::Probe).await.reconcile_deferred, "{side}");
            the_holdings_follow(&h, side);
        }
        // the third was seen 119 s ago, then 120 s
        h.advance(119_000);
        refused(&h).await;
        h.advance(1_000);
        resume(&h).await.unwrap();
    }
}

/// A wait for one symbol does not touch a fill of another, which ends its wait with its share.
#[tokio::test(flavor = "multi_thread")]
async fn a_wait_for_one_symbol_does_not_hold_the_fill_of_another() {
    let h = started().await;
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    only_the_lists_show(&h, &id, 1);
    h.advance(1_000);
    h.check(CheckKind::Probe).await;
    ack_order(&h, &id).await;
    h.advance(115_000);
    let held = h.ctl.holding_qty("QQQ");
    let other = h.ctl.inject_manual_order("QQQ", "BUY", 1, "1.00");
    h.ctl.fill_order(&other, 1, "1.00");
    h.ctl.set_holding("QQQ", held, "400.00");
    assert!(h.check(CheckKind::Probe).await.reconcile_deferred);
    h.ctl.set_holding("QQQ", held + 1, "400.00");
    h.advance(5_000);
    resume(&h).await.unwrap();
}

/// The same with an order for each share, and a check every twenty seconds. The second fill has had its wait while the third still has
/// its own, so it does not wait again.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_has_waited_does_not_wait_again_for_the_next_one() {
    for side in SIDES {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
        only_the_lists_show(&h, &id, 1);
        h.advance(1_000);
        h.check(CheckKind::Probe).await;
        ack_order(&h, &id).await;
        // seen 100 s and 200 s after the first one
        for step in 1..16 {
            h.advance(20_000);
            if step == 5 || step == 10 {
                let next = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
                only_the_lists_show(&h, &next, 1);
            }
            let r = h.check(CheckKind::Probe).await;
            assert!(r.reconcile_deferred, "{side} {step}: {r:?}");
            if step == 5 || step == 10 {
                the_holdings_follow(&h, side);
            }
        }
        h.advance(20_000);
        resume(&h).await.unwrap();
    }
}

/// The first check reads the holdings again for ten seconds after the lists, so the ledger has its `RECONCILE` ten seconds after the
/// fill was seen (L6). The wait runs from when the lists had been read. After a restart only the time of the record is known, so it
/// is those ten seconds longer, never shorter.
#[tokio::test(flavor = "multi_thread")]
async fn a_slow_first_reconcile_does_not_wait_shorter_after_a_restart() {
    const SLOW: i64 = 10_000;
    for restart in [false, true] {
        let h = started().await;
        let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
        only_the_lists_show(&h, &id, 1);
        h.advance(1_000);
        let clock = h.clock.clone();
        // the observation reads the holdings twice
        h.ctl.add_hook("/api/v1/holdings", 3, false, move |ctl| {
            clock.advance(SLOW);
            ctl.advance_clock_ms(SLOW);
        });
        assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
        ack_order(&h, &id).await;
        let h = if restart { h.restart() } else { h };
        h.advance(if restart { 119_000 } else { 119_000 - SLOW });
        refused(&h).await;
        h.advance(1_000);
        resume(&h)
            .await
            .unwrap_or_else(|e| panic!("restart {restart}: {e:?}"));
    }
}
