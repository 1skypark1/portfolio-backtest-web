//! Section 8.9 R4 (finding F11, issue #93): a live order that is matched to a plan holds the CLOSED window open from the day of its
//! plan, like an order whose time the ledger knows, and not from the day the ledger first recorded it.

mod common;

use common::*;
use pbl_account::snapshot::Side;
use pbl_gateway::engine::CheckReport;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

const DAY_MS: i64 = 86_400_000;

async fn check(h: &Harness) -> CheckReport {
    h.refresh_days();
    h.check(CheckKind::Regular).await
}

/// The owner places the order of a plan's leg. The gateway first records it `days` later, still live; then it closes without a
/// fill. What the next check says of it.
async fn closed_after_it_was_recorded(days: i64) -> CheckReport {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    check(&h).await;
    h.advance(1_000);
    let leg = {
        let core = h.gw.core.lock().unwrap();
        let plan = core.view.proposed_plans().next().expect("a plan");
        plan.plan.legs[0].clone()
    };
    let side = if leg.side == Side::Buy { "BUY" } else { "SELL" };
    let (qty, price) = (
        i64::try_from(leg.qty).unwrap(),
        leg.limit_price_usd.to_string(),
    );
    let id = h.ctl.inject_manual_order(&leg.symbol, side, qty, &price);

    h.advance(days * DAY_MS);
    let h = h.restart();
    assert_eq!(check(&h).await.reconcile_ok, Some(true));
    assert_eq!(h.count("MANUAL_MATCHED"), 1);

    h.ctl.close_order(&id);
    h.advance(30 * 60_000);
    let r = check(&h).await;
    r
}

#[tokio::test(flavor = "multi_thread")]
async fn an_order_recorded_days_after_its_plan_is_still_read_when_it_closes() {
    let r = closed_after_it_was_recorded(5).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
}

/// The control: recorded on the day of its plan.
#[tokio::test(flavor = "multi_thread")]
async fn an_order_recorded_on_the_day_of_its_plan_is_read_when_it_closes() {
    let r = closed_after_it_was_recorded(0).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
}
