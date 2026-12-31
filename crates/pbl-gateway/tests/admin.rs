//! The admin socket and the shadow run: who can reach it, what it refuses, what it never prints, and the shadow report and
//! replay (D5, P1).

mod common;
#[path = "common/sqlite_fault.rs"]
mod sqlite_fault;

use common::*;
use pbl_account::admin::{Request, Response, Secret};
use pbl_account::code::Code;
use pbl_account::event::{CheckEvent, Event};
use pbl_gateway::admin::{self, Admin, KeyHandler};
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::{Scenario, TimestampMode};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Keys(Mutex<Vec<(String, String)>>);

impl KeyHandler for Keys {
    fn import(&self, id: &str, secret: &str) -> Result<(), &'static str> {
        if id.is_empty() {
            return Err("empty");
        }
        self.0.lock().unwrap().push((id.into(), secret.into()));
        Ok(())
    }
}

struct Sock {
    w: Web,
    keys: Arc<Keys>,
}

async fn start_admin(scenario: Scenario) -> Sock {
    let w = start_web(scenario).await;
    let keys = Arc::new(Keys::default());
    let admin = Arc::new(Admin {
        app: w.app.clone(),
        keys: keys.clone(),
    });
    let listener = admin::bind(&w.h.dir).await.unwrap();
    tokio::spawn(admin::serve(admin, listener, w.h.dir.clone()));
    Sock { w, keys }
}

impl Sock {
    async fn call(&self, req: Request) -> Response {
        admin::call(&self.w.h.dir, &req).await.unwrap()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_socket_is_private_and_a_live_one_is_not_taken_over() {
    use std::os::unix::fs::PermissionsExt;
    let s = start_admin(fixed()).await;
    let mode = std::fs::metadata(s.w.h.dir.join("admin.sock"))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    // a second gateway on the same folder cannot bind over the live socket
    assert_eq!(
        admin::bind(&s.w.h.dir).await.err(),
        Some(Code::ConfigInvalid)
    );
    // an ordinary file at the path is never removed
    let dir = tempdir("sockfile");
    std::fs::write(dir.join("admin.sock"), "x").unwrap();
    assert_eq!(admin::bind(&dir).await.err(), Some(Code::ConfigInvalid));
    assert!(dir.join("admin.sock").exists());
    // a stale socket file (nothing listening) is replaced
    let dir = tempdir("stale");
    drop(admin::bind(&dir).await.unwrap());
    assert!(admin::bind(&dir).await.is_ok());
}

#[tokio::test(flavor = "multi_thread")]
async fn malformed_and_oversize_requests_are_refused_without_effect() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let s = start_admin(fixed()).await;
    for payload in [
        b"not json\n".to_vec(),
        br#"{"cmd":"nope"}"#.to_vec(),
        vec![b'x'; 70_000],
    ] {
        let mut c = tokio::net::UnixStream::connect(s.w.h.dir.join("admin.sock"))
            .await
            .unwrap();
        let mut p = payload;
        p.push(b'\n');
        let _ = c.write_all(&p).await;
        let mut out = Vec::new();
        let _ = c.read_to_end(&mut out).await;
        if !out.is_empty() {
            let r: Response = pbl_account::admin::decode(&out).unwrap();
            assert!(matches!(r, Response::Refused { .. }), "{r:?}");
        }
    }
    assert!(s.w.h.halt_codes().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn halt_status_and_the_resume_gate_over_the_socket() {
    let s = start_admin(fixed()).await;
    s.w.h.gw.propose_target(target_3()).unwrap();
    s.w.h.past_first_reconcile_grace();
    s.w.h.check(CheckKind::Probe).await;
    let Response::Status(st) = s.call(Request::Status { redacted: true }).await else {
        panic!()
    };
    assert!(!st.halted && st.chain_ok && st.reconcile_ok == Some(true) && st.pending_acks == 0);

    assert_eq!(s.call(Request::Halt {}).await, Response::Ok {});
    let Response::Status(st) = s.call(Request::Status { redacted: true }).await else {
        panic!()
    };
    assert_eq!(st.halt_codes, vec![Code::OwnerHalt]);
    // codes must be exactly what accumulated
    let r = s
        .call(Request::Resume {
            codes: vec![Code::ClockSkew],
            confirm_single_issuer: false,
        })
        .await;
    assert!(
        matches!(&r, Response::Refused { reason, .. } if reason == "codes-mismatch"),
        "{r:?}"
    );
    assert!(s.w.h.halt_codes().contains(&Code::OwnerHalt));
    let r = s
        .call(Request::Resume {
            codes: vec![Code::OwnerHalt],
            confirm_single_issuer: false,
        })
        .await;
    assert_eq!(
        r,
        Response::Ok {},
        "the owner's own halt lifts after a clean reconcile"
    );
    assert!(s.w.h.halt_codes().is_empty());
    let r = s
        .call(Request::Resume {
            codes: vec![Code::OwnerHalt],
            confirm_single_issuer: false,
        })
        .await;
    assert!(matches!(&r, Response::Refused { reason, .. } if reason == "not-halted"));
    assert_eq!(s.w.h.ctl.post_order_count(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_ledger_cannot_be_created_through_a_running_gateway() {
    let s = start_admin(fixed()).await;
    for recover in [false, true] {
        let r = s.call(Request::LedgerInit { recover }).await;
        assert!(matches!(&r, Response::Refused { reason, .. } if reason == "gateway-running"));
    }
    assert_eq!(
        s.call(Request::LedgerVerify {}).await,
        Response::Verified { diffs: 0 }
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn passkey_codes_revocation_and_session_revocation() {
    let s = start_admin(fixed()).await;
    let Response::EnrollCode { code, expires_at } = s.call(Request::PasskeyEnrollCode {}).await
    else {
        panic!()
    };
    assert_eq!(expires_at.0, s.w.h.clock_ms() + 10 * 60_000);
    // the code enrolls over HTTP, once
    let o =
        s.w.req(
            "POST",
            "/api/v1/enroll/options",
            None,
            Some(&format!(r#"{{"code":"{}"}}"#, code.expose())),
        )
        .await;
    assert_eq!(o.status, 200);
    let cookie = s.w.login().await;
    let Response::PasskeyList { items } = s.call(Request::PasskeyList {}).await else {
        panic!()
    };
    assert_eq!(items.len(), 1);
    assert!(!items[0].revoked);
    // revoking the credential ends its session and is on the chain
    let r = s
        .call(Request::PasskeyRevoke {
            credential_id: "cred-1".into(),
        })
        .await;
    assert_eq!(r, Response::Ok {});
    assert_eq!(
        s.w.req("GET", "/api/v1/status", Some(&cookie), None)
            .await
            .status,
        401
    );
    assert_eq!(s.w.h.count("PASSKEY_REVOKED"), 1);
    assert!(matches!(
        s.call(Request::PasskeyRevoke {
            credential_id: "nope".into()
        })
        .await,
        Response::Refused { .. }
    ));
    // SessionsRevoke
    s.w.app.auth.add_cred(pbl_gateway::authn::StoredCred {
        id: "cred-2".into(),
        json: "{}".into(),
    });
    let t = s.w.app.auth.start_session("cred-2", s.w.h.clock_ms(), 7);
    s.w.h.advance(10);
    assert_eq!(s.call(Request::SessionsRevoke {}).await, Response::Ok {});
    assert_eq!(
        s.w.req("GET", "/api/v1/status", Some(&t), None)
            .await
            .status,
        401
    );
    assert_eq!(s.w.h.count("SESSIONS_REVOKED"), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn key_import_reaches_the_handler_and_never_prints() {
    let s = start_admin(fixed()).await;
    let req = Request::KeyImport {
        client_id: Secret::new("id-value-1"),
        client_secret: Secret::new("secret-value-1"),
    };
    let printed = format!("{req:?}");
    assert!(!printed.contains("id-value-1") && !printed.contains("secret-value-1"));
    assert!(req.owner_only());
    assert_eq!(s.call(req).await, Response::Ok {});
    assert_eq!(s.keys.0.lock().unwrap().len(), 1);
    // nothing of it is on the chain or in the folder's files
    for (_, _, e) in s.w.h.events() {
        assert!(!format!("{e:?}").contains("secret-value-1"));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn redacted_answers_carry_codes_counts_and_times_only() {
    let sc = pbl_toss_fake::scenarios::f26_scenario(
        pbl_toss_fake::scenarios::F26Variant::Both,
        pbl_toss_fake::Clock::Fixed(T0),
    );
    let mut sc2 = fixed();
    sc2.orders = sc
        .orders
        .iter()
        .map(|o| {
            let mut o = o.clone();
            o.ordered_at_ms = T0 - 1_000;
            o
        })
        .collect();
    let s = start_admin(sc2).await;
    s.w.h.past_first_reconcile_grace();
    s.w.h.check(CheckKind::Regular).await;
    // a saved life plan (W8) is in no diagnostic
    let plan = br#"{"salary":"LIFE-MARKER-diag-91d4"}"#;
    s.w.app.life_plan.write(0, plan, T0).unwrap();
    let mut text = String::new();
    for req in [
        Request::Status { redacted: true },
        Request::ShadowReport { redacted: true },
    ] {
        text.push_str(&serde_json::to_string(&s.call(req).await).unwrap());
    }
    let mut markers = s.w.h.ctl.canaries();
    markers.extend(["FAKE-ORD", "SPY", "QQQ", "TLT", "FAKE-ACCT", "LIFE-MARKER"].map(String::from));
    for m in &markers {
        assert!(!text.contains(m.as_str()), "marker in a redacted answer");
    }
    // the ack listing is for the owner's terminal and does show ids
    let Response::AckList { items } = s.call(Request::AckList {}).await else {
        panic!()
    };
    assert!(!items.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_shape_check_counts_what_differs_from_the_contract() {
    let s = start_admin(fixed()).await;
    s.w.h.gw.propose_target(target_3()).unwrap();
    // T0 is 01:00 KST: the calendar called without a date answers for the Korean date, a day ahead (A22), and the check says so
    assert_eq!(
        s.call(Request::TossShapeCheck {}).await,
        Response::Verified { diffs: 1 }
    );
    s.w.h.ctl.set_toggles(|t| t.a17_date_header = false);
    s.w.h
        .ctl
        .set_toggles(|t| t.a13_timestamp = TimestampMode::Null);
    let Response::Verified { diffs } = s.call(Request::TossShapeCheck {}).await else {
        panic!()
    };
    assert!(
        diffs >= 3,
        "no Date header (A17), a quote without time (A13) and the Korean default date (A22): {diffs}"
    );
    assert_eq!(s.w.h.ctl.post_order_count(), 0);
}

// ---------------------------------------------------------------------------------------------------------------
// shadow

#[tokio::test(flavor = "multi_thread")]
async fn replay_reproduces_every_recorded_plan_hash_and_catches_a_wrong_one() {
    let s = start_admin(fixed()).await;
    s.w.h.gw.propose_target(target_3()).unwrap();
    s.w.h.past_first_reconcile_grace();
    for _ in 0..3 {
        s.w.h.check(CheckKind::Regular).await;
        s.w.h.advance(30 * 60_000 - 1_000);
    }
    assert_eq!(
        s.call(Request::ShadowVerify {}).await,
        Response::Verified { diffs: 0 }
    );
    // a check that records a hash the planner does not reproduce is a difference
    {
        let mut core = s.w.h.gw.core.lock().unwrap();
        let now = s.w.h.gw.clock.now();
        core.commit(
            now,
            &Event::Check(CheckEvent {
                codes: vec![],
                plan_hash: Some("00".repeat(32)),
                forced_plan_hash: None,
            }),
        )
        .unwrap();
    }
    assert_eq!(
        s.call(Request::ShadowVerify {}).await,
        Response::Verified { diffs: 1 }
    );
}

/// Through the socket: the calendar is read from the broker at report time, halts count as errors only when they are not the
/// owner's, and when the calendar cannot be read the report is refused (never an empty, error-free report). The day counting
/// itself is in tests/shadow.rs.
#[tokio::test(flavor = "multi_thread")]
async fn the_shadow_report_over_the_socket_reads_the_calendar_and_counts_halts() {
    let s = start_admin(fixed()).await;
    s.w.h.gw.propose_target(target_3()).unwrap();
    // before the first reconcile the period has not started
    let Response::ShadowReport(r0) = s.call(Request::ShadowReport { redacted: true }).await else {
        panic!()
    };
    assert_eq!((r0.checks_expected, r0.errors), (0, 0));
    s.w.h.past_first_reconcile_grace();
    s.w.h.check(CheckKind::Regular).await; // the first reconcile, a plan
    let Response::ShadowReport(r) = s.call(Request::ShadowReport { redacted: true }).await else {
        panic!()
    };
    assert_eq!(
        r.checks_expected, 0,
        "today has not closed: it is not counted yet. {r:?}"
    );
    assert_eq!(r.errors, 0);
    assert!(r.plans_made >= 1);
    assert_eq!(r.replay_diffs, Some(0));
    assert!(r.since.0 >= T0);
    // a halt other than the owner's inside the period is an error (D5); the owner's own is not
    s.call(Request::Halt {}).await;
    let Response::ShadowReport(r2) = s.call(Request::ShadowReport { redacted: true }).await else {
        panic!()
    };
    assert_eq!(r2.errors, 0);
    s.w.h.ctl.add_fault(pbl_toss_fake::Fault::ip_not_allowed());
    s.w.h.advance(30 * 60_000);
    s.w.h.check(CheckKind::Probe).await;
    // reads are stopped by the halt: the report cannot read the calendar and says so
    let r3 = s.call(Request::ShadowReport { redacted: true }).await;
    assert!(
        matches!(&r3, Response::Refused { reason, .. } if reason == "reads-stopped"),
        "{r3:?}"
    );
    assert_eq!(s.w.h.count("HALT"), 2);
}

/// The phone registers with the code (fake authenticator), as anyone holding the code could.
async fn phone_registers(s: &Sock, code: &str, id: &str) -> u16 {
    let o =
        s.w.req(
            "POST",
            "/api/v1/enroll/options",
            None,
            Some(&format!(r#"{{"code":"{code}"}}"#)),
        )
        .await;
    if o.status != 200 {
        return o.status;
    }
    let ch = o.json()["publicKey"]["challenge"]
        .as_str()
        .unwrap()
        .to_string();
    s.w.req(
        "POST",
        "/api/v1/enroll/verify",
        None,
        Some(&format!(
            r#"{{"code":"{code}","credential":{{"id":"{id}","challenge":"{ch}"}}}}"#
        )),
    )
    .await
    .status
}

/// A login with that credential works (no active credential at all: the options are refused).
async fn can_login(s: &Sock, id: &str) -> bool {
    let o = s.w.req("POST", "/api/v1/auth/options", None, None).await;
    o.status == 200 && s.w.login_with(id, true).await.is_some()
}

/// SEC2: a passkey registered with the code is not usable until the owner approves its fingerprint from the Mac. The
/// registration is announced on the phone; a wrong fingerprint, a rejection or a new code discards it.
#[tokio::test(flavor = "multi_thread")]
async fn a_registered_passkey_is_inactive_until_the_mac_approves_its_fingerprint() {
    let s = start_admin(fixed()).await;
    assert_eq!(
        s.call(Request::PasskeyPending {}).await,
        Response::PasskeyPending { pending: None }
    );
    let Response::EnrollCode { code, .. } = s.call(Request::PasskeyEnrollCode {}).await else {
        panic!()
    };
    assert_eq!(phone_registers(&s, code.expose(), "cred-1").await, 204);
    // waiting: no login, nothing on the chain, and the registration is announced
    assert!(!can_login(&s, "cred-1").await);
    assert_eq!(s.w.h.count("PASSKEY_ENROLLED"), 0);
    assert_eq!(s.w.h.push.kinds(), vec![pbl_notify::Kind::Attention]);
    let Response::PasskeyPending { pending: Some(p) } = s.call(Request::PasskeyPending {}).await
    else {
        panic!("a passkey waits")
    };
    assert_eq!(p.fingerprint, "d9b9-0742-146d-c286");
    assert_eq!(p.expires_at.0, s.w.h.clock_ms() + 5 * 60_000);
    // the code is used up: a second registration on it is refused
    assert_eq!(phone_registers(&s, code.expose(), "cred-x").await, 403);
    // approving another fingerprint is refused and discards the waiting one
    let r = s
        .call(Request::PasskeyApprove {
            fingerprint: "0000-0000-0000-0000".into(),
        })
        .await;
    assert!(
        matches!(&r, Response::Refused { reason, .. } if reason == "fingerprint-mismatch"),
        "{r:?}"
    );
    assert_eq!(
        s.call(Request::PasskeyPending {}).await,
        Response::PasskeyPending { pending: None }
    );
    assert!(!can_login(&s, "cred-1").await);

    // a rejection discards it
    let Response::EnrollCode { code, .. } = s.call(Request::PasskeyEnrollCode {}).await else {
        panic!()
    };
    assert_eq!(phone_registers(&s, code.expose(), "cred-1").await, 204);
    assert_eq!(s.call(Request::PasskeyReject {}).await, Response::Ok {});
    let r = s
        .call(Request::PasskeyApprove {
            fingerprint: "d9b9-0742-146d-c286".into(),
        })
        .await;
    assert!(
        matches!(&r, Response::Refused { reason, .. } if reason == "no-pending-passkey"),
        "{r:?}"
    );

    // approval activates it and puts it on the chain
    let Response::EnrollCode { code, .. } = s.call(Request::PasskeyEnrollCode {}).await else {
        panic!()
    };
    assert_eq!(phone_registers(&s, code.expose(), "cred-1").await, 204);
    assert_eq!(
        s.call(Request::PasskeyApprove {
            fingerprint: "d9b9-0742-146d-c286".into(),
        })
        .await,
        Response::Ok {}
    );
    assert_eq!(s.w.h.count("PASSKEY_ENROLLED"), 1);
    assert!(can_login(&s, "cred-1").await);

    // a waiting passkey expires after five minutes
    let Response::EnrollCode { code, .. } = s.call(Request::PasskeyEnrollCode {}).await else {
        panic!()
    };
    assert_eq!(phone_registers(&s, code.expose(), "cred-2").await, 204);
    s.w.h.advance(5 * 60_000);
    assert_eq!(
        s.call(Request::PasskeyPending {}).await,
        Response::PasskeyPending { pending: None }
    );
    assert!(!can_login(&s, "cred-2").await);
}

/// A revoked credential stays revoked even when it is registered and approved again.
#[tokio::test(flavor = "multi_thread")]
async fn approving_a_revoked_credential_again_is_refused() {
    let s = start_admin(fixed()).await;
    let _ = s.w.login().await;
    assert_eq!(
        s.call(Request::PasskeyRevoke {
            credential_id: "cred-1".into()
        })
        .await,
        Response::Ok {}
    );
    let Response::EnrollCode { code, .. } = s.call(Request::PasskeyEnrollCode {}).await else {
        panic!()
    };
    assert_eq!(phone_registers(&s, code.expose(), "cred-1").await, 204);
    let r = s
        .call(Request::PasskeyApprove {
            fingerprint: "d9b9-0742-146d-c286".into(),
        })
        .await;
    assert!(
        matches!(&r, Response::Refused { reason, .. } if reason == "credential-revoked"),
        "{r:?}"
    );
    assert_eq!(s.w.h.count("PASSKEY_ENROLLED"), 1, "only the first one");
    assert!(!can_login(&s, "cred-1").await);
}

/// The four answers a ledger commit can give (section 8.11 L3).
#[derive(Clone, Copy, Debug, PartialEq)]
enum Write {
    Recorded,
    Unanchored,
    Unsure,
    Refused,
}

const WRITES: [Write; 4] = [
    Write::Recorded,
    Write::Unanchored,
    Write::Unsure,
    Write::Refused,
];

impl Write {
    /// Runs `f`, whose commit of the event `kind` ends this way. The anchor stays blocked afterwards.
    fn during<T>(self, h: &Harness, kind: &'static str, f: impl FnOnce() -> T) -> T {
        match self {
            Write::Recorded => f(),
            Write::Unanchored => {
                block_anchor(h);
                f()
            }
            Write::Unsure => sqlite_fault::with(kind, sqlite_fault::Fault::Landed, f),
            Write::Refused => sqlite_fault::with(kind, sqlite_fault::Fault::Refused, f),
        }
    }

    fn halts(self) -> Vec<Code> {
        match self {
            Write::Recorded => vec![],
            _ => vec![Code::LedgerWriteFailed],
        }
    }
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Runtime::new().unwrap()
}

/// Starts the real service on the folder of a gateway whose runtime is gone, and returns whether `id` is active there. The anchor
/// can be written again: a start that cannot bring a late anchor up to date is refused.
fn active_after_a_start(dir: &std::path::Path, now_ms: i64, id: &str) -> bool {
    let _ = std::fs::remove_dir(dir.join("ledger.anchor.tmp"));
    std::fs::write(
        dir.join("settings.json"),
        r#"{"origin":"https://pbl.example.ts.net","rpId":"pbl.example.ts.net","bind":"127.0.0.1:0"}"#,
    )
    .unwrap();
    runtime().block_on(async {
        // the threads of the earlier gateway let go of its locks a moment later
        for _ in 0..100 {
            let started = pbl_gateway::run::start(pbl_gateway::run::Options {
                dir: dir.to_path_buf(),
                keys: Arc::new(pbl_gateway::keys::MemoryKeyStore::default()),
                clock: Arc::new(pbl_gateway::clock::ManualGwClock::new(now_ms)),
                broker_factory: None,
                sockets: handed_socket(),
            })
            .await;
            match started {
                Ok(running) => {
                    let active = running.app.auth.is_active(id);
                    running.stop();
                    return active;
                }
                Err(Code::LedgerWriteFailed | Code::TokenLockHeld) => {
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await
                }
                Err(c) => panic!("the next start was refused: {c:?}"),
            }
        }
        panic!("the locks of the earlier gateway were never released");
    })
}

/// Registers `cred-1` on the phone and approves its fingerprint while the ledger write ends as `write` says.
async fn register_and_approve(s: &Sock, write: Write) -> Response {
    let Response::EnrollCode { code, .. } = s.call(Request::PasskeyEnrollCode {}).await else {
        panic!()
    };
    assert_eq!(phone_registers(s, code.expose(), "cred-1").await, 204);
    write.during(&s.w.h, "PASSKEY_ENROLLED", || {
        admin::approve_enrollment(&s.w.app, "d9b9-0742-146d-c286")
    })
}

/// W3a: an approval that the ledger committed is in force, also when only the anchor failed (L3). One that is not surely
/// recorded is not, now or after a restart. Every failed write halts.
#[test]
fn an_approval_is_in_force_only_when_the_ledger_committed_it() {
    sqlite_fault::install();
    for write in WRITES {
        let committed = matches!(write, Write::Recorded | Write::Unanchored);
        let (dir, now) = runtime().block_on(async {
            let s = start_admin(fixed()).await;
            let answer = register_and_approve(&s, write).await;
            if committed {
                assert_eq!(answer, Response::Ok {}, "{write:?}");
            } else {
                assert!(
                    matches!(&answer, Response::Refused { code: Some(Code::LedgerWriteFailed), reason }
                        if reason == "ledger-write-failed"),
                    "{write:?}: {answer:?}"
                );
            }
            // an unsure approval is in the ledger file and still not in force
            assert_eq!(
                s.w.h.count("PASSKEY_ENROLLED"),
                usize::from(write != Write::Refused),
                "{write:?}"
            );
            assert_eq!(can_login(&s, "cred-1").await, committed, "{write:?}");
            assert_eq!(s.w.h.halt_codes(), write.halts(), "{write:?}");
            (s.w.h.dir.clone(), s.w.h.clock_ms())
        });
        assert_eq!(
            active_after_a_start(&dir, now + 1_000, "cred-1"),
            committed,
            "{write:?}, after a restart"
        );
    }
}

/// A revocation holds whatever the ledger answers: at once, against a new approval of the same credential, and after a restart.
#[test]
fn a_revoked_passkey_stays_unusable_whatever_the_ledger_answers() {
    sqlite_fault::install();
    for write in WRITES {
        let (dir, now) = runtime().block_on(async {
            let s = start_admin(fixed()).await;
            let cookie = s.w.login().await;
            let socket = Admin {
                app: s.w.app.clone(),
                keys: s.keys.clone(),
            };
            let answer = write.during(&s.w.h, "PASSKEY_REVOKED", || {
                socket.handle(Request::PasskeyRevoke {
                    credential_id: "cred-1".into(),
                })
            });
            assert_eq!(answer == Response::Ok {}, write == Write::Recorded, "{write:?}");
            assert_eq!(s.w.h.halt_codes(), write.halts(), "{write:?}");
            let status = s.w.req("GET", "/api/v1/status", Some(&cookie), None).await;
            assert_eq!(status.status, 401, "{write:?}");
            assert!(!can_login(&s, "cred-1").await, "{write:?}");

            let again = register_and_approve(&s, Write::Recorded).await;
            assert!(
                matches!(&again, Response::Refused { reason, .. } if reason == "credential-revoked"),
                "{write:?}: {again:?}"
            );
            assert!(!can_login(&s, "cred-1").await, "{write:?}");
            (s.w.h.dir.clone(), s.w.h.clock_ms())
        });
        assert!(
            !active_after_a_start(&dir, now + 1_000, "cred-1"),
            "{write:?}, after a restart"
        );
    }
}
