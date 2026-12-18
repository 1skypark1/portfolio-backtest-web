//! Section 8.9 R5 and R7 for a late order across a restart (issue #121): an order placed before the baseline that the lists show
//! only later is compared at the fill it first showed, also after a restart and also once it has left the lists (#104).

mod common;

use common::*;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

const SIDES: [&str; 2] = ["BUY", "SELL"];
/// Past `listGraceSec` (120 s).
const PAST_THE_GRACE: i64 = 130_000;

fn position_unexplained(h: &Harness) -> bool {
    h.gw.core.lock().unwrap().view.halt.position_unexplained
}

/// What the order lists show of `id`, with the holdings of `symbol` left where they were.
fn only_the_lists_show(h: &Harness, id: &str, symbol: &str, filled: i64, price: &str) {
    let held = h.ctl.holding_qty(symbol);
    h.ctl.fill_order(id, filled, price);
    h.ctl.set_holding(symbol, held, "480.00");
}

/// The steps of the issue, up to the restart. After an OK reconcile (the baseline), a TLT order placed after it fills on the
/// lists before the holdings show it, so the next checks wait (R7) and write no `RECONCILE`. In the first of them a SPY order L
/// placed before the baseline shows on the lists for the first time, unfilled (`EXTERNAL_ORDER` with 0). The TLT holdings catch
/// up; in the next check L shows one share filled (`ORDER_OBSERVED` with 1), which the SPY holdings do not show. Returns L.
async fn a_late_order_fills_while_checks_wait(h: &Harness, side: &str) -> String {
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.advance(1_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));

    h.advance(60_000);
    let late = h.ctl.inject_manual_order("SPY", side, 1, "500.00");
    h.ctl.edit_order(&late, |o| o.ordered_at_ms -= 120_000); // before the baseline read the holdings
    let other = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    only_the_lists_show(h, &other, "TLT", 1, "90.00");
    h.advance(10_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(r.reconcile_deferred, "{side}: {r:?}");
    assert!(
        h.events().iter().any(|(_, _, e)| matches!(e,
            pbl_account::event::Event::ExternalOrder(x) if x.order_id == late && x.filled_qty == 0)),
        "{side}: L is first recorded unfilled"
    );

    let tlt = h.ctl.holding_qty("TLT");
    h.ctl.set_holding("TLT", tlt + 1, "90.00");
    only_the_lists_show(h, &late, "SPY", 1, "500.00");
    h.advance(10_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(r.reconcile_deferred, "{side}: {r:?}");
    assert!(
        h.events().iter().any(|(_, _, e)| matches!(e,
            pbl_account::event::Event::OrderObserved(x) if x.order_id == late && x.filled_qty == 1)),
        "{side}: L's fill is recorded"
    );
    late
}

/// Checks after the steps: none may be OK or make a plan, and the share that the holdings lack is reported.
async fn the_missing_share_is_reported(h: &Harness, case: &str) {
    for _ in 0..2 {
        h.advance(PAST_THE_GRACE);
        let r = h.check(CheckKind::Regular).await;
        assert_ne!(r.reconcile_ok, Some(true), "{case}: {r:?}");
        assert!(
            r.proposed.is_empty(),
            "{case}: a plan without the share: {r:?}"
        );
        if r.reconcile_ok == Some(false) {
            break;
        }
    }
    assert!(position_unexplained(h), "{case}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_late_order_is_compared_at_the_fill_it_first_showed_also_after_a_restart() {
    for side in SIDES {
        for restart in [false, true] {
            let mut h = start(Scenario::baseline_fixed(T0)).await;
            a_late_order_fills_while_checks_wait(&h, side).await;
            if restart {
                h = h.restart();
            }
            the_missing_share_is_reported(&h, &format!("{side} restart={restart}")).await;
        }
    }
}

/// The same once the order has left the lists (#104): its last listed fill is compared, against the fill it first showed.
#[tokio::test(flavor = "multi_thread")]
async fn a_late_order_that_left_the_lists_is_compared_at_the_fill_it_first_showed() {
    for side in SIDES {
        for restart in [false, true] {
            let mut h = start(Scenario::baseline_fixed(T0)).await;
            let late = a_late_order_fills_while_checks_wait(&h, side).await;
            assert!(h.ctl.remove_order(&late));
            if restart {
                h = h.restart();
            }
            the_missing_share_is_reported(&h, &format!("{side} restart={restart}")).await;
        }
    }
}
