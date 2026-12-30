//! Section 8.9 R5 and R7 for a late order whose first fill the ledger does not know (issue #123): the check that first saw it could
//! not write, or the gateway was off. What the lists show later is then not what the baseline holdings had.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_gateway::ops::Refusal;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

const SIDES: [&str; 2] = ["BUY", "SELL"];
/// Past `listGraceSec` (120 s).
const PAST_THE_GRACE: i64 = 130_000;
/// The first millisecond the ledger cannot hold (year 10000): any write at this time is refused before anything is written.
const BEYOND_LEDGER: i64 = 253_402_300_800_000;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Missed {
    /// A check saw the order unfilled, and the ledger refused what it wrote.
    WriteRefused,
    /// No check ran while the order was unfilled.
    GatewayOff,
}

fn position_unexplained(h: &Harness) -> bool {
    h.gw.core.lock().unwrap().view.halt.position_unexplained
}

fn first_recorded_fill(h: &Harness, id: &str) -> Option<u64> {
    h.events().iter().find_map(|(_, _, e)| match e {
        Event::ExternalOrder(x) if x.order_id == id => Some(x.filled_qty),
        _ => None,
    })
}

async fn resume(h: &Harness) -> Result<(), Refusal> {
    let (gw, codes) = (h.gw.clone(), h.halt_codes());
    tokio::task::spawn_blocking(move || gw.resume(&codes, false).map(|_| ()))
        .await
        .unwrap()
}

/// A check whose reads all succeed and whose every write is refused: the year is 10000 once the holdings have been read a third time,
/// after the order lists.
async fn a_check_that_cannot_write(h: &Harness) {
    let (clock, now) = (h.clock.clone(), h.clock_ms());
    // The hook runs before the 3rd holdings reply returns, so hide the Date header or the skew check halts before the write.
    h.ctl.set_toggles(|t| t.a17_date_header = false);
    h.ctl.add_hook("/api/v1/holdings", 3, false, move |_| {
        clock.set(BEYOND_LEDGER)
    });
    let before = h.events().len();
    let r = h.check(CheckKind::Regular).await;
    h.ctl.clear_hooks();
    h.ctl.set_toggles(|t| t.a17_date_header = true);
    h.clock.set(now);
    assert_eq!(r.halted_by_check, [Code::LedgerWriteFailed], "{r:?}");
    assert_eq!(h.events().len(), before, "nothing is written");
}

/// After an OK reconcile (the baseline) a SPY order L of two shares, placed before it, shows on the lists unfilled. Its first share
/// fills after the ledger missed that, and the SPY holdings do not show the share. The gateway starts again.
async fn a_first_fill_that_the_ledger_does_not_know(
    side: &str,
    missed: Missed,
) -> (Harness, String) {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));

    h.advance(60_000);
    let late = h.ctl.inject_manual_order("SPY", side, 2, "500.00");
    h.ctl.edit_order(&late, |o| o.ordered_at_ms -= 120_000); // before the baseline read the holdings
    if missed == Missed::WriteRefused {
        a_check_that_cannot_write(&h).await;
    }
    h.advance(10_000);
    let held = h.ctl.holding_qty("SPY");
    h.ctl.fill_order(&late, 1, "500.00");
    h.ctl.set_holding("SPY", held, "480.00");
    h.advance(10_000);
    let h = h.restart();
    assert_eq!(first_recorded_fill(&h, &late), None);
    (h, late)
}

/// The holdings never show the share: it is reported, and neither an OK reconcile nor a plan nor a resume comes before that.
async fn the_missing_share_is_reported(missed: Missed) {
    for side in SIDES {
        let case = format!("{side} {missed:?}");
        let (h, late) = a_first_fill_that_the_ledger_does_not_know(side, missed).await;
        let plans = h.count("PLAN_PROPOSED");
        let r = h.check(CheckKind::Regular).await;
        assert!(r.reconcile_deferred, "{case}: {r:?}");
        assert_eq!(first_recorded_fill(&h, &late), Some(1), "{case}");

        h.advance(PAST_THE_GRACE);
        if missed == Missed::WriteRefused {
            assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed], "{case}");
            let refused = resume(&h).await.expect_err(&case);
            assert_eq!(refused.reason, "reconcile-not-ok", "{case}");
        } else {
            let r = h.check(CheckKind::Regular).await;
            assert_eq!(r.reconcile_ok, Some(false), "{case}: {r:?}");
        }
        assert_eq!(h.count("PLAN_PROPOSED"), plans, "{case}");
        assert!(position_unexplained(&h), "{case}");

        // the owner accepts it, and the next check goes on
        h.gw.ack_position().unwrap();
        h.advance(1_000);
        if missed == Missed::WriteRefused {
            resume(&h).await.expect(&case);
        }
        let r = h.check(CheckKind::Regular).await;
        assert_eq!(r.reconcile_ok, Some(true), "{case}: {r:?}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_share_that_the_holdings_lack_is_reported_when_the_check_that_first_saw_the_order_could_not_write()
 {
    the_missing_share_is_reported(Missed::WriteRefused).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_share_that_the_holdings_lack_is_reported_when_the_gateway_was_off_for_the_first_fill() {
    the_missing_share_is_reported(Missed::GatewayOff).await;
}

/// The ledger has the order with one share when the gateway starts again during the wait, and then a second one fills. The broker's time
/// is that of the second fill, so nothing says that the baseline had the first: the holdings get one share, and the other is reported.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_and_one_more_fill_do_not_make_the_missed_share_the_baselines() {
    for side in SIDES {
        let (h, late) = a_first_fill_that_the_ledger_does_not_know(side, Missed::GatewayOff).await;
        assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
        assert_eq!(first_recorded_fill(&h, &late), Some(1), "{side}");
        let h = h.restart();
        let plans = h.count("PLAN_PROPOSED");
        h.ctl.fill_order(&late, 2, "500.00"); // moves the holdings by the second share only
        h.advance(10_000);
        let r = h.check(CheckKind::Regular).await;
        assert!(r.reconcile_deferred, "{side}: {r:?}");

        h.advance(PAST_THE_GRACE);
        let r = h.check(CheckKind::Regular).await;
        assert_eq!(r.reconcile_ok, Some(false), "{side}: {r:?}");
        assert!(position_unexplained(&h), "{side}");
        assert_eq!(h.count("PLAN_PROPOSED"), plans, "{side}");
    }
}
