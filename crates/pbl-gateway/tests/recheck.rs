//! The gateway items of the S12 re-review (docs/m6/review.md "재검토"): R2-N3 (a holding change that the order list has not caught
//! up with yet waits, R5 and R7), DA-R1 (a later fill row only adds optional fields, R8), DA-R4 (the close difference reaches the
//! API), R2-O2 (a restart after `IP_NOT_ALLOWED`).

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, FillObserved};
use pbl_account::money::Decimal;
use pbl_account::time::Millis;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::scenarios as sc;
use pbl_toss_fake::{Clock, Scenario};

fn fixed() -> Scenario {
    Scenario::baseline_fixed(T0)
}

async fn reconciled(s: Scenario) -> Harness {
    let h = start(s).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    h
}

fn reconciles(h: &Harness) -> usize {
    h.count("RECONCILE")
}

fn last_check_codes(h: &Harness) -> Vec<Code> {
    h.events()
        .into_iter()
        .rev()
        .find_map(|(_, _, e)| match e {
            Event::Check(c) => Some(c.codes),
            _ => None,
        })
        .expect("a check was written")
}

// ---------------------------------------------------------------------------------------------------------------
// R2-N3

/// A manual order fills; the holding shows it at once and the order list only after the A9 delay. The change is not a halt (nor an
/// M6 block): it waits, and when the order shows up it explains the change.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_that_the_list_shows_later_is_waited_for_and_explained() {
    let mut s = sc::f11_scenario(90_000);
    s.clock = Clock::Fixed(T0);
    let h = reconciled(s).await;
    let before = reconciles(&h);
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.fill_order(&id, 1, "500.00");
    h.ctl.close_order(&id);

    // inside the delay: the holding moved, the list is silent
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, None, "no reconcile is written: {:?}", r);
    assert!(r.codes.contains(&Code::ReconcileStale), "{:?}", r.codes);
    assert!(!r.codes.contains(&Code::PositionUnexplained));
    assert!(r.proposed.is_empty(), "no plan while the reconcile waits");
    assert_eq!(reconciles(&h), before, "RECONCILE is not used for a wait");
    assert!(last_check_codes(&h).contains(&Code::ReconcileStale));
    assert!(!h.gw.core.lock().unwrap().view.halt.position_unexplained);
    assert!(h.halt_codes().is_empty());

    // after the delay (shorter than the grace) the order is listed: it explains the change, nothing was ever wrong
    h.advance(40_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert!(
        !r.codes.contains(&Code::PositionUnexplained),
        "{:?}",
        r.codes
    );
    assert_eq!(h.count("EXTERNAL_ORDER"), 1);
    assert!(!h.gw.core.lock().unwrap().view.halt.position_unexplained);
}

/// An order that the API never lists leaves the change unexplained for good: after `listGraceSec` has passed and the next check
/// comes, it is `POSITION_UNEXPLAINED` as before (and the owner's ack lifts it).
#[tokio::test(flavor = "multi_thread")]
async fn a_change_the_list_never_explains_is_unexplained_after_the_grace_and_the_next_check() {
    let h = reconciled(fixed()).await;
    h.ctl.set_toggles(|t| t.a10_manual_orders_listed = false);
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.fill_order(&id, 1, "500.00");
    h.ctl.close_order(&id);

    // first seen: it waits
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, None, "{:?}", r);
    assert!(r.codes.contains(&Code::ReconcileStale), "{:?}", r.codes);
    // still inside the grace (120 s since first seen): still waiting
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, None, "{:?}", r);
    // the grace has passed and this check is the next one: now it counts
    h.advance(61_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(false), "{:?}", r);
    assert!(
        r.codes.contains(&Code::PositionUnexplained)
            || h.gw.core.lock().unwrap().view.halt.position_unexplained
    );
    assert!(h.gw.core.lock().unwrap().view.halt.position_unexplained);
    h.gw.ack_position().unwrap();
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
}

/// The clock of the wait is per symbol and is dropped when the change is explained: a second, later change gets its own grace.
#[tokio::test(flavor = "multi_thread")]
async fn a_second_change_gets_its_own_grace() {
    let mut s = sc::f11_scenario(90_000);
    s.clock = Clock::Fixed(T0);
    let h = reconciled(s).await;
    h.advance(1_000);
    let a = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.fill_order(&a, 1, "500.00");
    h.ctl.close_order(&a);
    h.advance(60_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, None);
    // the first order is listed, the change is explained
    h.advance(40_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    // a new change: it waits again, though much more than a grace has passed since the first wait began
    let b = h.ctl.inject_manual_order("SPY", "SELL", 1, "500.00");
    h.ctl.fill_order(&b, 1, "500.00");
    h.ctl.close_order(&b);
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, None, "{:?}", r);
    assert!(!h.gw.core.lock().unwrap().view.halt.position_unexplained);
}

// ---------------------------------------------------------------------------------------------------------------
// DA-R1 (R8): a later row for the same fill only adds

fn fill(price: &str, fee: Option<&str>, close: Option<i64>) -> FillObserved {
    FillObserved {
        order_id: "ORD-1".into(),
        filled_qty: 2,
        avg_price_usd: Decimal::parse(price).unwrap(),
        fee_usd: fee.map(|f| Decimal::parse(f).unwrap()),
        settlement_date: None,
        observed_at: Millis(T0),
        diff_vs_ref_bp: Some(5),
        diff_vs_close_bp: close,
    }
}

fn put(h: &Harness, f: FillObserved) {
    h.gw.core
        .lock()
        .unwrap()
        .commit(Millis(T0 + 1), &Event::FillObserved(f))
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_later_row_adds_the_optional_fields_and_nothing_else() {
    let h = start(fixed()).await;
    put(&h, fill("500", None, None));
    put(&h, fill("500", Some("0.5"), Some(-12)));
    let c = h.gw.core.lock().unwrap();
    assert_eq!(c.view.fills.len(), 1, "one fill");
    assert_eq!(c.view.fills[0].diff_vs_close_bp, Some(-12));
    assert_eq!(
        c.view.fills[0].event.fee_usd,
        Some(Decimal::parse("0.5").unwrap())
    );
    assert_eq!(c.view.fill_conflicts, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_later_row_that_changes_the_fill_is_not_applied_and_counts_as_a_difference() {
    let h = start(fixed()).await;
    put(&h, fill("500", None, Some(-12)));
    // the price, the quantity, the reference difference, and a field already set: each is a change, none is applied
    put(&h, fill("501", None, Some(-12)));
    let mut q = fill("500", None, Some(-12));
    q.filled_qty = 3;
    put(&h, q);
    let mut r = fill("500", None, Some(-12));
    r.diff_vs_ref_bp = Some(6);
    put(&h, r);
    put(&h, fill("500", None, Some(-13)));
    put(&h, fill("500", None, None)); // dropping a field is a change too
    let c = h.gw.core.lock().unwrap();
    assert_eq!(c.view.fills.len(), 1);
    let f = &c.view.fills[0];
    assert_eq!(f.event.avg_price_usd, Decimal::parse("500").unwrap());
    assert_eq!(f.event.filled_qty, 2);
    assert_eq!(f.diff_vs_close_bp, Some(-12));
    assert_eq!(f.diff_vs_ref_bp, Some(5));
    assert_eq!(c.view.fill_conflicts, 5);
    // the replay counts them as differences (the shadow report's `replayDiffs`)
    let replay = pbl_gateway::shadow::replay(&c).unwrap();
    assert_eq!(replay.diffs, 5);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_log_shows_only_the_applied_row_of_a_fill() {
    let h = start(fixed()).await;
    put(&h, fill("500", None, None));
    put(&h, fill("500", None, Some(-12)));
    put(&h, fill("999", None, Some(-12))); // not applied
    let log = pbl_gateway::api::log(&h.gw, Some("FILL_OBSERVED"), None);
    let items = log["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{log}");
    assert_eq!(items[0]["priceUsd"], "500.00", "{log}");
}

// ---------------------------------------------------------------------------------------------------------------
// DA-R4 (§8.12): `closeDiffPct` and `meanCloseDiffPct`, adverse positive

#[tokio::test(flavor = "multi_thread")]
async fn the_close_difference_reaches_the_log_and_the_summary_adverse_positive() {
    let h = reconciled(fixed()).await;
    // a buy 12 bp below the close (good for us) and a sell 30 bp below the close (bad)
    let buy = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.fill_order(&buy, 1, "500.00");
    h.ctl.close_order(&buy);
    let sell = h.ctl.inject_manual_order("QQQ", "SELL", 1, "400.00");
    h.ctl.fill_order(&sell, 1, "400.00");
    h.ctl.close_order(&sell);
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    // the close differences arrive as a later row for each fill, after the day's close (one written before 16:00 New York is not
    // believed, R8)
    let after_close = Millis(T0 + 5 * 3_600_000 + 30 * 60_000);
    {
        let mut core = h.gw.core.lock().unwrap();
        let rows: Vec<FillObserved> = core.view.fills.iter().map(|f| f.event.clone()).collect();
        assert_eq!(rows.len(), 2);
        for mut e in rows {
            e.diff_vs_close_bp = Some(if e.avg_price_usd == Decimal::parse("500").unwrap() {
                -12
            } else {
                -30
            });
            core.commit(after_close, &Event::FillObserved(e)).unwrap();
        }
    }
    let log = pbl_gateway::api::log(&h.gw, Some("FILL_OBSERVED"), None);
    let items = log["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "{log}");
    for i in items {
        match i["side"].as_str().unwrap() {
            "BUY" => assert_eq!(i["closeDiffPct"], -0.12, "{i}"),
            "SELL" => assert_eq!(i["closeDiffPct"], 0.3, "a sell below the close costs: {i}"),
            s => panic!("{s}"),
        }
    }
    let sum = pbl_gateway::api::fills_summary(&h.gw);
    // (-12 + 30) / 2 = 9 bp
    assert_eq!(sum["meanCloseDiffPct"], 0.09, "{sum}");
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_close_difference_the_keys_are_absent() {
    let h = reconciled(fixed()).await;
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.fill_order(&id, 1, "500.00");
    h.ctl.close_order(&id);
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    let sum = pbl_gateway::api::fills_summary(&h.gw);
    assert!(sum.get("meanCloseDiffPct").is_none(), "{sum}");
    let log = pbl_gateway::api::log(&h.gw, Some("FILL_OBSERVED"), None);
    let items = log["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{log}");
    assert!(items[0].get("closeDiffPct").is_none(), "{log}");
}

// ---------------------------------------------------------------------------------------------------------------
// R2-O2: `IP_NOT_ALLOWED`, the restart, the resume

#[tokio::test(flavor = "multi_thread")]
async fn after_an_ip_block_a_restart_lets_the_resume_through() {
    let h = start(Scenario::baseline_fixed(T0).with_fault(pbl_toss_fake::Fault::ip_not_allowed()))
        .await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), vec![Code::IpNotAllowed]);
    // the owner registers the address at the broker and restarts the service (the latch of the client is released by the restart)
    h.ctl.clear_faults();
    let h = h.restart();
    assert_eq!(
        h.halt_codes(),
        vec![Code::IpNotAllowed],
        "the halt is in the ledger"
    );
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || gw.resume(&[Code::IpNotAllowed], false).map(|_| ()))
        .await
        .unwrap()
        .expect("the resume reads the broker once and goes through");
    assert!(h.halt_codes().is_empty());
    assert_eq!(h.gw.reads_stopped(), None);
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
}

/// B1: a mismatch halt in force does not let the wait swallow a position change. The check writes its `RECONCILE` (its baseline
/// is the next one) only when the position verdict is part of it; otherwise the unexplained change would be absorbed.
#[tokio::test(flavor = "multi_thread")]
async fn a_mismatch_in_force_does_not_hide_an_unexplained_position_change() {
    let h = reconciled(fixed()).await;
    h.advance(1_000);
    // an open manual order the ledger will know, then it vanishes from the broker, and SPY splits in the same period
    let id = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    h.advance(60_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h.advance(200_000);
    assert!(h.ctl.remove_order(&id));
    h.ctl.apply_split("SPY", 2);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(false), "{:?}", r);
    assert!(h.halt_codes().contains(&Code::ReconcileMismatch));
    assert!(
        h.gw.core.lock().unwrap().view.halt.position_unexplained,
        "the split is recorded as unexplained in the same reconcile, not waited out"
    );
}
