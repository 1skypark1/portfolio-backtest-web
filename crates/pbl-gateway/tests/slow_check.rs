//! Issue #107: a check goes on reading after the time of its observation (`taken_at`): the order lists, the holdings again, the
//! closes. It judges by that time and records at the time it writes.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, HaltBy};
use pbl_account::snapshot::Side;
use pbl_gateway::engine::Gateway;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;
use std::sync::Arc;

const HALF_AN_HOUR: i64 = 30 * 60_000;
/// Over the 5 s by which the ledger lets a time run back (L6), under the broker client's timeout.
const SLOW: i64 = 10_000;
/// The reads after the observation, each as the path and its how-manieth request in one check: the OPEN list, the CLOSED list and
/// the holdings again. The observation itself reads the OPEN list and the holdings twice.
const LATER_READS: [(&str, u64); 3] = [
    ("/api/v1/orders", 3),
    ("/api/v1/orders", 4),
    ("/api/v1/holdings", 3),
];

/// The first reconcile is done and no plan is made yet: the next regular check proposes one unless something blocks it.
async fn reconciled() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h.advance(HALF_AN_HOUR);
    h
}

/// The answer to one read of the next check takes `SLOW` to arrive, and `meanwhile` happens at the end of that time.
fn slow_read(
    h: &Harness,
    (path, nth): (&str, u64),
    meanwhile: impl Fn(&Gateway) + Send + Sync + 'static,
) {
    // weak, so that the hook does not keep the ledger of a service that is started again
    let (gw, clock) = (Arc::downgrade(&h.gw), h.clock.clone());
    h.ctl.add_hook(path, nth, false, move |ctl| {
        clock.advance(SLOW);
        ctl.advance_clock_ms(SLOW);
        meanwhile(&gw.upgrade().unwrap());
    });
}

/// The owner's halt is the only one, the check's reconcile is on the ledger after it, and the check makes no plan past it.
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_made_during_a_slow_read_is_the_only_halt_and_stops_the_plan() {
    for read in LATER_READS {
        let h = reconciled().await;
        slow_read(&h, read, |gw| gw.owner_halt(HaltBy::OwnerMac).unwrap());

        let report = h.check(CheckKind::Regular).await;

        assert_eq!(h.halt_codes(), vec![Code::OwnerHalt], "{read:?}");
        assert_eq!(report.reconcile_ok, Some(true), "{read:?}: {report:?}");
        assert_eq!(report.codes, vec![Code::OwnerHalt], "{read:?}");
        let kinds = h.kinds();
        let halt = kinds.iter().position(|k| k == "HALT").unwrap();
        assert_eq!(
            kinds[halt + 1..],
            ["SNAPSHOT", "RECONCILE", "CHECK"],
            "{read:?}"
        );
    }
}

/// P2, P3, P11: the observation was before the cutoff, so its plan is made, and stands, although the lists came after the cutoff.
/// The ledger says when that was recorded. The replay and the shadow report's checked day read the same check as before.
#[tokio::test(flavor = "multi_thread")]
async fn a_slow_check_plans_by_its_observation_and_is_recorded_when_it_writes() {
    let h = reconciled().await;
    let cutoff = T0 + 4 * 3_600_000; // 15:00 in New York
    let observed = cutoff - 5_000;
    h.advance(observed - h.clock_ms());
    let before = h.events().len();
    slow_read(&h, LATER_READS[0], |_| {});

    let report = h.check(CheckKind::Regular).await;

    assert_eq!(report.proposed.len(), 1, "{report:?}");
    assert!(report.codes.is_empty(), "{report:?}");
    let events = h.events().split_off(before);
    for (_, at, ev) in &events {
        assert_eq!(at.0, observed + SLOW, "{}", ev.kind());
        match ev {
            Event::Snapshot(s) => assert_eq!(s.snapshot.taken_at.0, observed),
            Event::PlanProposed(p) => assert_eq!(p.plan.created_at.0, observed),
            _ => {}
        }
    }
    let core = h.gw.core.lock().unwrap();
    assert!(core.view.checks.last().unwrap().open_day.is_some());
    assert_eq!(pbl_gateway::shadow::replay(&core).unwrap().diffs, 0);
}

/// R7: the wait for a holding change counts from the observation that showed it, not from when the slow check recorded it.
#[tokio::test(flavor = "multi_thread")]
async fn the_wait_for_a_change_seen_by_a_slow_check_starts_at_its_observation() {
    let h = reconciled().await;
    let observed = h.clock_ms();
    h.ctl.transfer_in("QQQ", 3, "400.00");
    slow_read(&h, LATER_READS[0], |_| {});
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);

    h.advance(observed + 119_999 - h.clock_ms()); // listGraceSec is 120 s
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    h.advance(1);
    let report = h.check(CheckKind::Regular).await;

    assert_eq!(report.reconcile_ok, Some(false), "{report:?}");
    assert!(report.codes.contains(&Code::PositionUnexplained));
}

/// L6: a clock that really goes back still halts, whether the ledger's last event is the owner's during the reads or the check's
/// own. Under the 30 s that the broker's `Date` would tell.
#[tokio::test(flavor = "multi_thread")]
async fn a_clock_that_goes_back_during_a_check_still_halts() {
    let h = reconciled().await;
    let clock = h.clock.clone();
    slow_read(&h, LATER_READS[0], move |gw| {
        gw.owner_halt(HaltBy::OwnerMac).unwrap();
        clock.advance(-2 * SLOW);
    });
    let report = h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), vec![Code::OwnerHalt, Code::ClockSkew]);
    assert_eq!(report.reconcile_ok, None, "{report:?}");

    // nothing was written meanwhile: the check is recorded at its observation, and the next event runs back
    let h = reconciled().await;
    let clock = h.clock.clone();
    slow_read(&h, LATER_READS[0], move |_| clock.advance(-2 * SLOW));
    h.check(CheckKind::Regular).await;
    assert!(h.gw.owner_halt(HaltBy::OwnerMac).is_err());
    assert_eq!(h.halt_codes(), vec![Code::ClockSkew]);
}

/// R7: an order that leaves the lists is a mismatch `listGraceSec` after the observation that saw it, although the slow check
/// recorded it later. The same holds for an external order and one matched to a plan, and after a restart.
#[tokio::test(flavor = "multi_thread")]
async fn the_grace_of_an_order_recorded_by_a_slow_check_starts_at_its_observation() {
    for matched in [false, true] {
        let h = reconciled().await;
        let id = if matched {
            h.check(CheckKind::Regular).await;
            h.advance(HALF_AN_HOUR);
            let leg = {
                let core = h.gw.core.lock().unwrap();
                core.view.plans.values().next().unwrap().plan.legs[0].clone()
            };
            let side = if leg.side == Side::Buy { "BUY" } else { "SELL" };
            let price = leg.limit_price_usd.to_string();
            h.ctl
                .inject_manual_order(&leg.symbol, side, leg.qty as i64, &price)
        } else {
            h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00")
        };
        let observed = h.clock_ms();
        slow_read(&h, LATER_READS[0], |_| {});
        let report = h.check(CheckKind::Regular).await;
        assert_eq!(report.reconcile_ok, Some(true), "{matched}: {report:?}");
        assert_eq!(h.count("MANUAL_MATCHED"), usize::from(matched));
        h.ctl.remove_order(&id);
        let h = h.restart();

        h.advance(observed + 119_999 - h.clock_ms()); // listGraceSec is 120 s
        let report = h.check(CheckKind::Probe).await;
        assert_eq!(report.reconcile_ok, Some(true), "{matched}: {report:?}");
        h.advance(1);
        let plans = h.count("PLAN_PROPOSED");
        let report = h.check(CheckKind::Regular).await;

        assert_eq!(report.reconcile_ok, Some(false), "{matched}: {report:?}");
        assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch], "{matched}");
        assert_eq!(h.count("PLAN_PROPOSED"), plans, "{matched}");
    }
}

/// D5: a check that saw the open session counts for its day however long its reads took.
#[tokio::test(flavor = "multi_thread")]
async fn a_check_slower_than_five_minutes_still_counts_for_the_shadow_day() {
    let h = reconciled().await;
    let (clock, ctl) = (h.clock.clone(), h.ctl.clone());
    // the holdings again: the hook runs after the fake formats the Date header, so hide it or the skew check halts
    h.ctl.set_toggles(|t| t.a17_date_header = false);
    slow_read(&h, LATER_READS[2], move |_| {
        clock.advance(300_000);
        ctl.advance_clock_ms(300_000);
    });

    let report = h.check(CheckKind::Regular).await;
    h.ctl.set_toggles(|t| t.a17_date_header = true);

    assert_eq!(report.reconcile_ok, Some(true), "{report:?}");
    let core = h.gw.core.lock().unwrap();
    assert!(core.view.checks.last().unwrap().open_day.is_some());
}

/// The account screen goes stale by the age of what was seen, not of its record.
#[tokio::test(flavor = "multi_thread")]
async fn the_account_of_a_slow_check_goes_stale_by_its_observation() {
    let h = reconciled().await;
    let observed = h.clock_ms();
    slow_read(&h, LATER_READS[0], |_| {});
    h.check(CheckKind::Regular).await;

    h.advance(observed + 2 * HALF_AN_HOUR - h.clock_ms()); // two check intervals
    assert_eq!(pbl_gateway::api::account(&h.gw)["stale"], false);
    h.advance(1);
    assert_eq!(pbl_gateway::api::account(&h.gw)["stale"], true);
}

/// The lists show the order filled, and the holdings do not move.
fn only_the_lists_show(h: &Harness, side: &str) -> String {
    let before = h.ctl.holding_qty("SPY");
    let id = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
    h.ctl.fill_order(&id, 1, "500.00");
    h.ctl.set_holding("SPY", before, "480.00");
    id
}

async fn ack_and_resume(h: &Harness, id: &str) -> Result<(), &'static str> {
    let (gw, id) = (h.gw.clone(), id.to_string());
    tokio::task::spawn_blocking(move || {
        if !gw.ack_list().is_empty() {
            gw.ack_order(&id).unwrap();
        }
        let resumed = gw.resume(&[Code::UnknownOrder], false);
        resumed.map(|_| ()).map_err(|r| r.reason)
    })
    .await
    .unwrap()
}

/// R7 (issue #104): the lists are read after the holdings, so a fill is first seen when they have arrived. The holdings have their whole
/// `listGraceSec` from then on, also after a restart, which takes the time from the ledger.
#[tokio::test(flavor = "multi_thread")]
async fn the_wait_for_a_fill_starts_when_the_lists_have_arrived() {
    for side in ["BUY", "SELL"] {
        for restart in [false, true] {
            let mut h = start(Scenario::baseline_fixed(T0)).await;
            h.gw.propose_target(target_3()).unwrap();
            h.past_first_reconcile_grace();
            let id = only_the_lists_show(&h, side);
            h.advance(1_000);
            let observed = h.clock_ms();
            slow_read(&h, LATER_READS[1], |_| {});
            assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
            if restart {
                h = h.restart();
            }
            h.advance(observed + SLOW + 119_999 - h.clock_ms());
            let r = ack_and_resume(&h, &id).await;
            assert_eq!(r, Err("reconcile-not-ok"), "{side} {restart}");
            h.advance(1);
            ack_and_resume(&h, &id).await.unwrap();
        }
    }
}

/// The same for a fill of an older order that the baseline missed (#76): one that a regular check sees first.
#[tokio::test(flavor = "multi_thread")]
async fn the_wait_for_a_late_fill_starts_when_the_lists_have_arrived() {
    let h = reconciled().await;
    let id = only_the_lists_show(&h, "BUY");
    h.ctl.edit_order(&id, |o| {
        o.ordered_at_ms -= 2 * HALF_AN_HOUR;
        o.filled_at_ms = Some(o.ordered_at_ms); // the baseline holdings had it
    });
    let observed = h.clock_ms();
    slow_read(&h, LATER_READS[1], |_| {});
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);

    h.advance(observed + SLOW + 119_999 - h.clock_ms());
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    h.advance(1);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
}
