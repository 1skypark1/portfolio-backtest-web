//! Issue #105: the owner's requests work right after the service starts again, before its first check. The new broker client
//! holds no token until something asks for one, so a request that reads the broker asks for it itself.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::HaltBy;
use pbl_account::order::OrderState;
use pbl_gateway::engine::{CheckReport, Gateway};
use pbl_gateway::ops::Refusal;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::{Fault, Scenario};

const HALF_AN_HOUR: i64 = 30 * 60_000;
/// Over the 5 s by which the ledger lets a time run back, under the broker client's timeout.
const SLOW: i64 = 10_000;

async fn reconciled() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h.advance(1_000);
    h
}

/// An order that the ledger has and the broker lists no more: the gateway is halted and the order waits for the owner's ack.
async fn mismatched() -> (Harness, String) {
    let h = reconciled().await;
    let id = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    h.advance(HALF_AN_HOUR);
    assert_eq!(h.check(CheckKind::Regular).await.reconcile_ok, Some(true));
    h.ctl.remove_order(&id);
    h.advance(HALF_AN_HOUR);
    h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);
    h.advance(1_000);
    (h, id)
}

async fn ack_order(h: &Harness, id: &str) -> Result<(), Refusal> {
    let (gw, id) = (h.gw.clone(), id.to_string());
    tokio::task::spawn_blocking(move || gw.ack_order(&id))
        .await
        .unwrap()
}

async fn resume(h: &Harness, code: Code) -> Result<CheckReport, Refusal> {
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || gw.resume(&[code], false))
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_order_is_acked_before_the_first_check() {
    let (h, id) = mismatched().await;
    let h = h.restart();
    let checks = h.count("CHECK");

    assert_eq!(ack_order(&h, &id).await, Ok(()));

    assert_eq!(h.count("CHECK"), checks, "no check ran before the ack");
    assert_eq!(h.gw.ack_list(), vec![]);
    let state = h.gw.core.lock().unwrap().view.orders[&id].tracked.state;
    assert_eq!(state, OrderState::Absent);
}

/// The whole way out of a mismatch, with no check but the one that the resume makes.
#[tokio::test(flavor = "multi_thread")]
async fn a_mismatch_is_acked_and_resumed_before_the_first_check() {
    let (h, id) = mismatched().await;
    let h = h.restart();
    ack_order(&h, &id).await.unwrap();
    let report = resume(&h, Code::ReconcileMismatch).await.unwrap();
    assert_eq!(report.reconcile_ok, Some(true), "{report:?}");
    assert!(h.halt_codes().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_resume_is_the_first_request_after_the_start() {
    let h = reconciled().await;
    h.gw.owner_halt(HaltBy::OwnerMac).unwrap();
    h.advance(1_000);
    let h = h.restart();
    let report = resume(&h, Code::OwnerHalt).await.unwrap();
    assert_eq!(report.reconcile_ok, Some(true), "{report:?}");
    assert!(h.halt_codes().is_empty());
}

/// The position ack reads no broker: the ledger says what was reported.
#[tokio::test(flavor = "multi_thread")]
async fn a_reported_position_change_is_acked_before_the_first_check() {
    let h = reconciled().await;
    h.ctl.transfer_in("QQQ", 3, "400.00");
    h.advance(HALF_AN_HOUR);
    assert!(h.check(CheckKind::Regular).await.reconcile_deferred);
    h.advance(HALF_AN_HOUR);
    h.check(CheckKind::Regular).await;
    let h = h.restart();
    assert!(h.gw.core.lock().unwrap().view.halt.position_unexplained);

    h.ctl.reset_counts();
    assert_eq!(h.gw.ack_position(), Ok(()));

    assert!(!h.gw.core.lock().unwrap().view.halt.position_unexplained);
    assert!(h.ctl.requests().is_empty());
}

/// A read that really fails is refused with its code and nothing is recorded, whether the token or the lists cannot be had.
#[tokio::test(flavor = "multi_thread")]
async fn an_ack_whose_read_fails_after_a_restart_is_refused() {
    let down = || Fault::server_error().times(50);
    let cases = [
        (down().on_path("/oauth2/token"), Code::BrokerUnavailable),
        (
            Fault::ip_not_allowed().on_path("/oauth2/token"),
            Code::IpNotAllowed,
        ),
        (down().on_path("/api/v1/orders"), Code::BrokerUnavailable),
    ];
    for (fault, code) in cases {
        let (h, id) = mismatched().await;
        let h = h.restart();
        let before = h.events().len();
        h.ctl.add_fault(fault.clone());

        let refusal = ack_order(&h, &id).await.unwrap_err();

        let want = Refusal {
            code: Some(code),
            reason: "read-failed",
        };
        assert_eq!(refusal, want, "{fault:?}");
        assert_eq!(h.events().len(), before, "a refusal writes nothing");
        assert_eq!(h.gw.ack_list().len(), 1, "the order still waits");
    }
}

/// H3: while a halt stops the reads, the ack does not ask for a token either. The restart has forgotten the client's own latch.
#[tokio::test(flavor = "multi_thread")]
async fn an_ack_while_reads_are_stopped_asks_for_no_token_after_a_restart() {
    let (h, id) = mismatched().await;
    h.ctl.add_fault(Fault::ip_not_allowed());
    h.advance(HALF_AN_HOUR);
    h.check(CheckKind::Regular).await;
    assert!(h.halt_codes().contains(&Code::IpNotAllowed));
    h.ctl.clear_faults();
    let h = h.restart();
    h.ctl.reset_counts();

    let refusal = ack_order(&h, &id).await.unwrap_err();

    assert_eq!(refusal.reason, "reads-stopped");
    assert!(h.ctl.requests().is_empty());
}

/// A mismatch whose order fills a second share while the service is down. The lists show that share and the holdings do not yet.
async fn restarted_with_a_fill_ahead_of_the_holdings() -> (Harness, String) {
    let h = reconciled().await;
    let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    h.ctl.close_order(&id);
    h.advance(HALF_AN_HOUR);
    assert_eq!(h.check(CheckKind::Regular).await.reconcile_ok, Some(true));
    h.ctl.fill_order(&id, 1, "500.00");
    h.advance(HALF_AN_HOUR);
    h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);

    h.ctl.fill_order(&id, 2, "500.00");
    h.ctl.transfer_in("SPY", -1, "500.00");
    h.advance(HALF_AN_HOUR);
    (h.restart(), id)
}

/// R7: that share is waited for after the ack. No plan is made from holdings without it.
#[tokio::test(flavor = "multi_thread")]
async fn an_ack_before_the_first_check_still_waits_for_the_holdings() {
    let (h, id) = restarted_with_a_fill_ahead_of_the_holdings().await;
    let plans = h.count("PLAN_PROPOSED");
    ack_order(&h, &id).await.unwrap();
    h.advance(1_000);

    let refusal = resume(&h, Code::ReconcileMismatch).await.unwrap_err();
    assert_eq!(refusal.reason, "reconcile-not-ok");
    assert_eq!(h.count("PLAN_PROPOSED"), plans);
}

/// The answer to the first request under `path` takes `SLOW` to arrive, and `meanwhile` happens at the end of that time.
fn slow_answer(h: &Harness, path: &str, meanwhile: impl Fn(&Gateway) + Send + Sync + 'static) {
    let (gw, clock) = (h.gw.clone(), h.clock.clone());
    h.ctl.add_hook(path, 1, false, move |ctl| {
        clock.advance(SLOW);
        ctl.advance_clock_ms(SLOW);
        meanwhile(&gw);
    });
}

/// The ledger refuses an event more than 5 s older than its last one and halts with `CLOCK_SKEW` (L6). An ack whose read is slow is
/// recorded at the time it is written, so a halt of the owner during the read is not such a later event.
#[tokio::test(flavor = "multi_thread")]
async fn a_slow_read_does_not_date_the_ack_before_a_halt_made_meanwhile() {
    for path in ["/oauth2/token", "/api/v1/orders"] {
        let (h, id) = mismatched().await;
        let h = h.restart();
        slow_answer(&h, path, |gw| gw.owner_halt(HaltBy::OwnerMac).unwrap());

        assert_eq!(ack_order(&h, &id).await, Ok(()), "{path}");

        let halts = h.halt_codes();
        assert_eq!(halts.len(), 2, "{path}: {halts:?}");
        assert!(halts.contains(&Code::OwnerHalt) && halts.contains(&Code::ReconcileMismatch));
        assert_eq!(h.gw.ack_list(), vec![], "{path}");
    }
}

/// R7: the wait for the holdings counts from when the lists showed the fill, not from when the owner asked.
#[tokio::test(flavor = "multi_thread")]
async fn the_wait_of_an_acked_fill_starts_when_the_slow_read_shows_it() {
    let (h, id) = restarted_with_a_fill_ahead_of_the_holdings().await;
    slow_answer(&h, "/api/v1/orders", |_| {});
    ack_order(&h, &id).await.unwrap();

    h.advance(115_000); // under listGraceSec (120 s) since the read, over it since the request
    let refusal = resume(&h, Code::ReconcileMismatch).await.unwrap_err();
    assert_eq!(refusal.reason, "reconcile-not-ok");
}

/// The resume writes after its own check, whose events carry the time of the slow read.
#[tokio::test(flavor = "multi_thread")]
async fn a_slow_read_does_not_date_the_resume_before_its_own_check() {
    let h = reconciled().await;
    h.gw.owner_halt(HaltBy::OwnerMac).unwrap();
    h.advance(1_000);
    let h = h.restart();
    slow_answer(&h, "/api/v1/holdings", |_| {});

    let resumed = resume(&h, Code::OwnerHalt).await;

    assert!(resumed.is_ok(), "{resumed:?}");
    assert!(h.halt_codes().is_empty(), "{:?}", h.halt_codes());
}
