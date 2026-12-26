//! Issue #109: a request of the owner that waited for the state lock is recorded at the time it got the lock. With the time of the
//! request, the ledger takes it for a clock that ran back once another event is more than 5 s later (L6): the request is refused
//! and the gateway halts with a false `CLOCK_SKEW`. What a request is allowed by (the expiry of a code, of a waiting passkey or of
//! a passkey signature) is still judged at the time it came. The halt has its own test in `halt_during_resume.rs`.

mod common;

use common::*;
use pbl_account::admin::{Request, Response};
use pbl_account::time::Millis;
use pbl_gateway::admin::{Admin, KeyHandler};
use pbl_gateway::clock::GwClock;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;
use std::sync::Arc;

/// Over the 5 s by which the ledger lets a time run back.
const WAIT: i64 = 10_000;
const HALF_AN_HOUR: i64 = 30 * 60_000;
const TARGET_WAIT: i64 = 72 * 3_600_000;

fn fixed() -> Scenario {
    Scenario::baseline_fixed(T0)
}

/// The last event is of this kind and has the time after the wait, and nothing halted.
fn recorded_after_the_wait(h: &Harness, kind: &str) {
    let (_, at, event) = h.events().pop().unwrap();
    assert_eq!((event.kind(), at), (kind, h.clock.now()));
    assert_eq!(h.halt_codes(), vec![]);
}

fn changed_target() -> pbl_account::target::Target {
    let mut t = target_3();
    t.assets[0].weight_bp = 2500;
    t.assets[1].weight_bp = 5500;
    t
}

#[tokio::test(flavor = "multi_thread")]
async fn a_first_target_is_valid_from_when_it_is_recorded() {
    let h = start(fixed()).await;

    let valid_from = h.held_up(WAIT, || h.gw.propose_target(target_3()));

    assert_eq!(valid_from, Ok(h.clock.now()));
    recorded_after_the_wait(&h, "TARGET_EFFECTIVE");
}

/// T2: the wait of a change counts from the time of its `TARGET_PROPOSED`.
#[tokio::test(flavor = "multi_thread")]
async fn a_changed_target_waits_from_when_it_is_recorded() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();

    let valid_from = h.held_up(WAIT, || h.gw.propose_target(changed_target()));

    assert_eq!(valid_from, Ok(Millis(h.clock_ms() + TARGET_WAIT)));
    recorded_after_the_wait(&h, "TARGET_PROPOSED");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancelled_change_is_recorded_after_the_wait() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.gw.propose_target(changed_target()).unwrap();
    let change = h.shown_change();

    let answer = h.held_up(WAIT, || h.gw.cancel_pending_target(&change));

    assert_eq!(answer, Ok(()));
    recorded_after_the_wait(&h, "TARGET_CANCELED");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_skipped_plan_is_recorded_after_the_wait() {
    let h = start(fixed()).await;
    h.ctl.set_holding("SPY", 20, "480"); // far above its band
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let plan = h.check(CheckKind::Regular).await.proposed.remove(0);

    let answer = h.held_up(WAIT, || h.gw.skip_plan(&plan));

    assert_eq!(answer, Ok(()));
    recorded_after_the_wait(&h, "PLAN_STATE");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_position_ack_is_recorded_after_the_wait() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.ctl.transfer_in("QQQ", 3, "400.00");
    for _ in 0..2 {
        h.advance(HALF_AN_HOUR);
        h.check(CheckKind::Regular).await;
    }

    let answer = h.held_up(WAIT, || h.gw.ack_position());

    assert_eq!(answer, Ok(()));
    recorded_after_the_wait(&h, "POSITION_ACK");
}

// ---------------------------------------------------------------------------------------------------------------
// passkeys and sessions

struct NoKeys;

impl KeyHandler for NoKeys {
    fn import(&self, _: &str, _: &str) -> Result<(), &'static str> {
        Err("not-here")
    }
}

async fn start_admin() -> (Web, Admin) {
    let w = start_web(fixed()).await;
    let admin = Admin {
        app: w.app.clone(),
        keys: Arc::new(NoKeys),
    };
    (w, admin)
}

/// The phone registers a passkey with a new code. Returns the answer's status.
async fn register(w: &Web, code: &str) -> u16 {
    let options = format!("{{\"code\":\"{code}\"}}");
    let o = w
        .req("POST", "/api/v1/enroll/options", None, Some(&options))
        .await
        .json();
    let challenge = o["publicKey"]["challenge"].as_str().unwrap().to_string();
    let body = format!(
        "{{\"code\":\"{code}\",\"credential\":{{\"id\":\"cred-1\",\"challenge\":\"{challenge}\"}}}}"
    );
    w.req("POST", "/api/v1/enroll/verify", None, Some(&body))
        .await
        .status
}

/// The code runs out while the notice of the registration waits for the lock. The registration came in time and stands, and the
/// notice is recorded at the later time.
#[tokio::test(flavor = "multi_thread")]
async fn a_registration_is_judged_when_it_comes_and_announced_after_the_wait() {
    let (w, _admin) = start_admin().await;
    let (code, expires) = w.app.auth.issue_enroll_code(w.h.clock_ms());
    let wait = expires - w.h.clock_ms() + WAIT;
    let rt = tokio::runtime::Handle::current();

    let status = w.h.held_up(wait, || rt.block_on(register(&w, &code)));

    assert_eq!(status, 204);
    recorded_after_the_wait(&w.h, "NOTIFY_SENT");
    assert_eq!(w.h.push.kinds(), vec![pbl_notify::Kind::Attention]);
}

/// The waiting passkey runs out while its approval waits for the lock. The owner approved it in time.
#[tokio::test(flavor = "multi_thread")]
async fn an_approval_is_judged_when_it_comes_and_recorded_after_the_wait() {
    let (w, admin) = start_admin().await;
    let (code, _) = w.app.auth.issue_enroll_code(w.h.clock_ms());
    assert_eq!(register(&w, &code).await, 204);
    let (fingerprint, expires) = w.app.auth.pending(w.h.clock_ms()).unwrap();
    let wait = expires - w.h.clock_ms() + WAIT;

    let approve = Request::PasskeyApprove { fingerprint };
    let answer = w.h.held_up(wait, || admin.handle(approve));

    assert_eq!(answer, Response::Ok {});
    recorded_after_the_wait(&w.h, "PASSKEY_ENROLLED");
    assert_eq!(w.app.auth.active_creds().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_revoked_passkey_and_revoked_sessions_are_recorded_after_the_wait() {
    for (request, kind) in [
        (
            Request::PasskeyRevoke {
                credential_id: "cred-1".into(),
            },
            "PASSKEY_REVOKED",
        ),
        (Request::SessionsRevoke {}, "SESSIONS_REVOKED"),
    ] {
        let (w, admin) = start_admin().await;
        w.login().await;

        let answer = w.h.held_up(WAIT, || admin.handle(request));

        assert_eq!(answer, Response::Ok {}, "{kind}");
        recorded_after_the_wait(&w.h, kind);
    }
}
