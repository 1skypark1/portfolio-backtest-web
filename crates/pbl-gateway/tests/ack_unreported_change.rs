//! Section 8.9 R5: `POSITION_ACK` accepts what a `RECONCILE` reported and nothing else (issue #74). A change that still waits under R7
//! has a `SNAPSHOT` but no `RECONCILE`, so no ack may take it into the baseline. The order of these steps is checked as a model
//! by the project skill verify-position-ack.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, PositionAck};
use pbl_account::time::Millis;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

/// The unexplained changes that some RECONCILE reported, per symbol.
fn reported(h: &Harness, symbol: &str) -> bool {
    h.events().iter().any(|(_, _, e)| match e {
        Event::Reconcile(r) => r
            .positions
            .iter()
            .any(|p| p.symbol == symbol && p.delta_qty != p.explained_qty),
        _ => false,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn an_ack_does_not_accept_a_change_that_no_reconcile_reported() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));

    // a transfer of QQQ is seen, waits out the grace and is reported
    h.ctl.transfer_in("QQQ", 3, "400.00");
    h.advance(60_000);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    h.advance(30 * 60_000);
    h.check(CheckKind::Regular).await;
    assert!(reported(&h, "QQQ"));

    // SPY splits; the next check sees it for the first time and waits (R7): SNAPSHOT is written, RECONCILE is not
    h.ctl.apply_split("SPY", 2);
    h.advance(30 * 60_000);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    assert!(!reported(&h, "SPY"));

    // the owner accepts the QQQ change
    h.gw.ack_position().unwrap();

    // the split is still seen: it is reported and blocks the plan
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.proposed.is_empty(),
        "a plan was proposed from the SPY split, which no RECONCILE reported: {:?}",
        r.proposed
    );
    assert_eq!(r.reconcile_ok, Some(false), "{:?}", r.codes);
    assert!(reported(&h, "SPY"));

    // accepted after its report, it is planned with
    h.gw.ack_position().unwrap();
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r.codes);
    assert!(!r.proposed.is_empty(), "{:?}", r.codes);
}

/// Issue #87: an ack needs a report to accept. Otherwise it is refused, writes nothing and says whether a change is still waiting.
#[tokio::test(flavor = "multi_thread")]
async fn an_ack_with_nothing_reported_is_refused_and_says_why() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    let refusal = |h: &Harness| {
        let before = h.events().len();
        let r = h.gw.ack_position().expect_err("nothing was reported");
        assert_eq!(h.events().len(), before, "a refusal writes nothing");
        (r.code, r.reason)
    };
    assert_eq!(refusal(&h), (None, "nothing-reported"));

    h.ctl.apply_split("SPY", 2);
    h.advance(60_000);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    let waiting = (Some(Code::ReconcileStale), "still-waiting");
    assert_eq!(refusal(&h), waiting);

    // a check that could not read the broker says nothing of the change, so it still waits
    h.ctl
        .add_fault(pbl_toss_fake::Fault::server_error().times(50));
    h.advance(10_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(!r.codes.contains(&Code::ReconcileStale), "{:?}", r.codes);
    h.ctl.clear_faults();
    assert_eq!(refusal(&h), waiting);

    // the ledger says so too, not only the memory
    let h = h.restart();
    assert_eq!(refusal(&h), waiting);

    // the refused ack accepted nothing: the change is reported, and then the ack is taken, once
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(r.reconcile_deferred, "{r:?}");
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(r.proposed.is_empty(), "{:?}", r.proposed);
    assert_eq!(r.reconcile_ok, Some(false), "{:?}", r.codes);
    assert!(reported(&h, "SPY"));
    h.gw.ack_position().unwrap();
    assert_eq!(refusal(&h), (None, "nothing-reported"));
}

/// A mismatch stops the plan with `RECONCILE_STALE` as well, but no position change waits then.
#[tokio::test(flavor = "multi_thread")]
async fn an_ack_after_a_mismatch_alone_does_not_speak_of_a_waiting_change() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h.advance(1_000);
    let gone = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    h.advance(30 * 60_000);
    assert_eq!(h.check(CheckKind::Regular).await.reconcile_ok, Some(true));
    h.ctl.remove_order(&gone);
    h.advance(30 * 60_000);
    assert_eq!(h.check(CheckKind::Regular).await.reconcile_ok, Some(false));
    let r = h.gw.ack_position().expect_err("nothing was reported");
    assert_eq!((r.code, r.reason), (None, "nothing-reported"));
}

/// Ledgers written before issue #74 hold acks that name the last `SNAPSHOT`, which could be one of a waiting check. A restart
/// folds such a ledger without following the name, and the shadow replay still derives every recorded plan.
#[tokio::test(flavor = "multi_thread")]
async fn an_ack_of_an_older_ledger_does_not_accept_an_unreported_change_after_a_restart() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    assert!(!r.proposed.is_empty(), "{:?}", r.codes);

    h.ctl.transfer_in("QQQ", 3, "400.00");
    h.advance(60_000);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    h.advance(30 * 60_000);
    h.check(CheckKind::Regular).await;
    assert!(reported(&h, "QQQ"));
    h.ctl.apply_split("SPY", 2);
    h.advance(30 * 60_000);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);

    // the ack as the older gateway wrote it
    {
        let mut core = h.gw.core.lock().unwrap();
        let (waiting, _, _) = core.view.last_snapshot.clone().unwrap();
        let ack = Event::PositionAck(PositionAck {
            snapshot_hash: Some(waiting),
        });
        core.commit_all(Millis(h.clock_ms()), &[ack]).unwrap();
    }
    let h = h.restart();
    assert!(!h.gw.core.lock().unwrap().view.halt.position_unexplained);

    // the wait lives in memory, so it starts again (R7); then the split is reported
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(r.reconcile_deferred, "{:?}", r.codes);
    assert!(r.proposed.is_empty(), "{:?}", r.proposed);
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(r.proposed.is_empty(), "{:?}", r.proposed);
    assert!(reported(&h, "SPY"));

    let replay = pbl_gateway::shadow::replay(&h.gw.core.lock().unwrap()).unwrap();
    assert!(replay.plans_checked > 0);
    assert_eq!(replay.diffs, 0);
}
