//! The commands only the owner runs, exercised against a fake admin socket in a temp folder with synthetic data. Nothing
//! here reaches a real gateway, ledger or key store.

mod common;

use common::*;
use pbl_account::admin::{AckItem, PasskeyItem, PendingPasskey, Request, Response, Secret};
use pbl_account::code::Code;
use pbl_account::time::Millis;

fn ok() -> Reply {
    Reply::ok(Response::Ok {})
}

#[test]
fn refuses_when_stdin_is_not_a_terminal_and_sends_nothing() {
    let cmds: &[&[&str]] = &[
        &["resume", "--codes", "OWNER_HALT"],
        &["ack", "--list"],
        &["ack", "O1"],
        &["ack", "--position"],
        &["key", "import"],
        &["passkey", "enroll"],
        &["passkey", "revoke", "c1"],
        &["ledger", "init", "--trading-date", "2026-11-06"],
        &[
            "ledger",
            "init",
            "--recover",
            "--trading-date",
            "2026-11-06",
        ],
    ];
    for c in cmds {
        let gw = FakeGateway::start(vec![ok()]);
        let mut t = FakeTerm::piped();
        let o = go(c, &cfg(&gw.sock), &mut t);
        assert_eq!(o.code, 2, "{c:?}: {}", o.err);
        assert_eq!(t.reads, 0, "{c:?} must not prompt");
        assert!(o.err.contains("terminal"), "{c:?}: {}", o.err);
        assert!(gw.finish().is_empty(), "{c:?} must not connect");
    }
}

#[test]
fn resume_sends_every_code_and_the_confirmation() {
    let gw = FakeGateway::start(vec![ok()]);
    let o = go(
        &[
            "resume",
            "--codes",
            "OWNER_HALT,AUTH_INVALID",
            "--confirm-single-issuer",
        ],
        &cfg(&gw.sock),
        &mut FakeTerm::owner(&[]),
    );
    assert_eq!(o.code, 0, "{}", o.err);
    assert_eq!(
        gw.finish(),
        vec![Request::Resume {
            codes: vec![Code::OwnerHalt, Code::AuthInvalid],
            confirm_single_issuer: true
        }]
    );
}

#[test]
fn resume_refusal_is_reported_with_its_code() {
    let gw = FakeGateway::start(vec![Reply::ok(Response::Refused {
        code: Some(Code::ReconcileMismatch),
        reason: "acks-missing".into(),
    })]);
    let o = go(
        &["resume", "--codes", "RECONCILE_MISMATCH"],
        &cfg(&gw.sock),
        &mut FakeTerm::owner(&[]),
    );
    gw.finish();
    assert_eq!(o.code, 1);
    assert!(o.err.contains("RECONCILE_MISMATCH") && o.err.contains("acks-missing"));
}

#[test]
fn ack_list_order_and_position() {
    let gw = FakeGateway::start(vec![
        Reply::ok(Response::AckList {
            items: vec![AckItem {
                order_id: "O-1".into(),
                halt_seq: 7,
            }],
        }),
        ok(),
        ok(),
    ]);
    let c = cfg(&gw.sock);
    let mut t = FakeTerm::owner(&[]);
    let l = go(&["ack", "--list"], &c, &mut t);
    assert_eq!(l.code, 0);
    assert!(l.out.contains("O-1") && l.out.contains('7'));
    assert_eq!(go(&["ack", "O-1"], &c, &mut t).code, 0);
    assert_eq!(go(&["ack", "--position"], &c, &mut t).code, 0);
    assert_eq!(
        gw.finish(),
        vec![
            Request::AckList {},
            Request::AckOrder {
                order_id: "O-1".into()
            },
            Request::AckPosition {}
        ]
    );
}

#[test]
fn empty_ack_list_says_none() {
    let gw = FakeGateway::start(vec![Reply::ok(Response::AckList { items: vec![] })]);
    let o = go(
        &["ack", "--list"],
        &cfg(&gw.sock),
        &mut FakeTerm::owner(&[]),
    );
    gw.finish();
    assert_eq!(o.code, 0);
    assert!(o.out.contains("none"));
}

#[test]
fn key_import_reads_both_values_from_the_prompt_and_never_prints_them() {
    let gw = FakeGateway::start(vec![ok()]);
    let mut t = FakeTerm::owner(&["synthetic-client-id", "synthetic-client-secret"]);
    let o = go(&["key", "import"], &cfg(&gw.sock), &mut t);
    assert_eq!(o.code, 0, "{}", o.err);
    assert_eq!(t.reads, 2);
    let seen = gw.finish();
    assert_eq!(
        seen,
        vec![Request::KeyImport {
            client_id: Secret::new("synthetic-client-id"),
            client_secret: Secret::new("synthetic-client-secret"),
        }]
    );
    let all = format!("{}{}{:?}", o.out, o.err, t.prompts);
    assert!(!all.contains("synthetic-client"), "{all}");
}

#[test]
fn key_import_trims_and_refuses_empty_values_without_sending() {
    let gw = FakeGateway::start(vec![ok()]);
    let mut t = FakeTerm::owner(&["  id \n", "   "]);
    let o = go(&["key", "import"], &cfg(&gw.sock), &mut t);
    assert_eq!(o.code, 2);
    assert!(gw.finish().is_empty());
}

#[test]
fn key_import_refusal_does_not_echo_the_values() {
    let gw = FakeGateway::start(vec![Reply::ok(Response::Refused {
        code: None,
        reason: "keychain-unavailable".into(),
    })]);
    let mut t = FakeTerm::owner(&["synthetic-client-id", "synthetic-client-secret"]);
    let o = go(&["key", "import"], &cfg(&gw.sock), &mut t);
    gw.finish();
    assert_eq!(o.code, 1);
    assert!(!format!("{}{}", o.out, o.err).contains("synthetic-client"));
}

#[test]
fn key_import_takes_no_arguments_and_the_error_never_echoes_them() {
    let gw = FakeGateway::start(vec![ok()]);
    let mut t = FakeTerm::owner(&[]);
    let o = go(
        &["key", "import", "tsck_synthetic_secret_value"],
        &cfg(&gw.sock),
        &mut t,
    );
    assert_eq!(o.code, 2);
    assert!(!o.err.contains("tsck_synthetic_secret_value"));
    assert!(!o.out.contains("tsck_synthetic_secret_value"));
    let o = go(
        &[
            "key",
            "import",
            "--client-secret=tsck_synthetic_secret_value",
        ],
        &cfg(&gw.sock),
        &mut t,
    );
    assert_eq!(o.code, 2);
    assert!(!o.err.contains("tsck_synthetic_secret_value"));
    assert_eq!(t.reads, 0);
    assert!(gw.finish().is_empty());
}

const FP: &str = "d9b9-0742-146d-c286";

fn pending(fp: Option<&str>) -> Reply {
    Reply::ok(Response::PasskeyPending {
        pending: fp.map(|f| PendingPasskey {
            fingerprint: f.into(),
            expires_at: Millis(NOW_MS + 300_000),
        }),
    })
}

fn code_until(ms: i64) -> Reply {
    Reply::ok(Response::EnrollCode {
        code: Secret::new("a1b2c3d4e5f60718"),
        expires_at: Millis(NOW_MS + ms),
    })
}

/// SEC2: `passkey enroll` waits for the phone, shows the new passkey's fingerprint and activates it only on "yes".
#[test]
fn passkey_enroll_waits_shows_the_fingerprint_and_approves_on_yes() {
    let gw = FakeGateway::start(vec![
        code_until(600_000),
        pending(None),
        pending(None),
        pending(Some(FP)),
        ok(),
    ]);
    let mut t = FakeTerm::owner(&["yes\n"]);
    let e = go(&["passkey", "enroll"], &cfg(&gw.sock), &mut t);
    assert_eq!(e.code, 0, "{}", e.err);
    assert!(e.out.contains("a1b2c3d4e5f60718"), "{}", e.out);
    assert!(e.out.contains(&format!("fingerprint: {FP}")), "{}", e.out);
    assert!(e.out.contains("approved"), "{}", e.out);
    assert_eq!(t.reads, 1);
    assert!(t.prompts[0].contains("phone"), "{:?}", t.prompts);
    assert_eq!(
        gw.finish(),
        vec![
            Request::PasskeyEnrollCode {},
            Request::PasskeyPending {},
            Request::PasskeyPending {},
            Request::PasskeyPending {},
            Request::PasskeyApprove {
                fingerprint: FP.into()
            },
        ]
    );
}

#[test]
fn any_answer_but_yes_discards_the_passkey() {
    for answer in ["no", "y", "YES please", ""] {
        let gw = FakeGateway::start(vec![code_until(600_000), pending(Some(FP)), ok()]);
        let mut t = FakeTerm::owner(&[answer]);
        let e = go(&["passkey", "enroll"], &cfg(&gw.sock), &mut t);
        assert_eq!(e.code, 1, "{answer:?}");
        assert!(e.out.contains("discarded"), "{}", e.out);
        assert_eq!(
            gw.finish().last(),
            Some(&Request::PasskeyReject {}),
            "{answer:?}"
        );
    }
    // the terminal fails to give an answer: discarded as well
    let gw = FakeGateway::start(vec![code_until(600_000), pending(Some(FP)), ok()]);
    let e = go(
        &["passkey", "enroll"],
        &cfg(&gw.sock),
        &mut FakeTerm::owner(&[]),
    );
    assert_eq!(e.code, 1);
    assert_eq!(gw.finish().last(), Some(&Request::PasskeyReject {}));
}

#[test]
fn nothing_registered_before_the_code_expires_adds_nothing() {
    let mut replies = vec![code_until(40)];
    replies.extend((0..400).map(|_| pending(None)));
    let gw = FakeGateway::start(replies);
    let mut t = FakeTerm::owner(&[]);
    let e = go(&["passkey", "enroll"], &cfg(&gw.sock), &mut t);
    assert_eq!(e.code, 1);
    assert!(e.err.contains("expired"), "{}", e.err);
    assert_eq!(t.reads, 0, "nothing to approve");
    let seen = gw.finish();
    assert!(seen.len() >= 2);
    assert!(
        seen.iter().all(|r| matches!(
            r,
            Request::PasskeyEnrollCode {} | Request::PasskeyPending {}
        )),
        "{seen:?}"
    );
}

#[test]
fn a_fingerprint_of_the_wrong_form_is_not_shown_or_approved() {
    let gw = FakeGateway::start(vec![
        code_until(600_000),
        pending(Some("d9b9-0742-146d-c286\u{1b}[2J")),
        ok(),
    ]);
    let mut t = FakeTerm::owner(&["yes"]);
    let e = go(&["passkey", "enroll"], &cfg(&gw.sock), &mut t);
    assert_eq!(e.code, 1);
    assert_eq!(t.reads, 0, "never asked");
    assert!(!e.out.contains('\u{1b}') && !e.err.contains('\u{1b}'));
    assert_eq!(gw.finish().last(), Some(&Request::PasskeyReject {}));
}

#[test]
fn an_approval_the_gateway_refuses_is_reported() {
    let gw = FakeGateway::start(vec![
        code_until(600_000),
        pending(Some(FP)),
        Reply::ok(Response::Refused {
            code: None,
            reason: "fingerprint-mismatch".into(),
        }),
    ]);
    let e = go(
        &["passkey", "enroll"],
        &cfg(&gw.sock),
        &mut FakeTerm::owner(&["yes"]),
    );
    assert_eq!(e.code, 1);
    assert!(e.err.contains("fingerprint-mismatch"), "{}", e.err);
    gw.finish();
}

/// R-S3: the Mac halt (H2) and revoking every session (W3) from the CLI. Neither is owner-only: both only stop things.
#[test]
fn halt_and_sessions_revoke_go_to_the_gateway() {
    let gw = FakeGateway::start(vec![ok(), ok()]);
    let c = cfg(&gw.sock);
    let h = go(&["halt"], &c, &mut FakeTerm::piped());
    assert_eq!(h.code, 0, "{}", h.err);
    assert_eq!(h.out, "halted\n");
    let r = go(&["sessions", "revoke"], &c, &mut FakeTerm::piped());
    assert_eq!(r.code, 0, "{}", r.err);
    assert_eq!(r.out, "sessions revoked\n");
    assert_eq!(
        gw.finish(),
        vec![Request::Halt {}, Request::SessionsRevoke {}]
    );
}

#[test]
fn passkey_enroll_list_revoke() {
    let gw = FakeGateway::start(vec![
        Reply::ok(Response::EnrollCode {
            code: Secret::new("482913"),
            expires_at: Millis(NOW_MS + 600_000),
        }),
        pending(Some(FP)),
        ok(),
        Reply::ok(Response::PasskeyList {
            items: vec![
                PasskeyItem {
                    credential_id: "cred-a".into(),
                    revoked: false,
                },
                PasskeyItem {
                    credential_id: "cred-b".into(),
                    revoked: true,
                },
            ],
        }),
        ok(),
    ]);
    let c = cfg(&gw.sock);
    let mut t = FakeTerm::owner(&["yes"]);
    let e = go(&["passkey", "enroll"], &c, &mut t);
    assert_eq!(e.code, 0, "{}", e.err);
    assert!(e.out.contains("482913") && e.out.contains("2026-11-06"));
    // `passkey list` is not owner-only: it works without a terminal.
    let l = go(&["passkey", "list"], &c, &mut FakeTerm::piped());
    assert_eq!(l.code, 0);
    assert!(l.out.contains("cred-a") && l.out.contains("revoked"));
    assert_eq!(go(&["passkey", "revoke", "cred-b"], &c, &mut t).code, 0);
    assert_eq!(
        gw.finish(),
        vec![
            Request::PasskeyEnrollCode {},
            Request::PasskeyPending {},
            Request::PasskeyApprove {
                fingerprint: FP.into()
            },
            Request::PasskeyList {},
            Request::PasskeyRevoke {
                credential_id: "cred-b".into()
            }
        ]
    );
}

#[test]
fn ledger_creation_never_goes_through_the_socket() {
    // The gateway refuses it while running and does not exist before the ledger does, so the CLI works in the folder.
    // With no folder known it stops (usage error); it never falls back to the socket.
    let gw = FakeGateway::start(vec![ok()]);
    let o = go(
        &["ledger", "init", "--trading-date", "2026-11-06"],
        &cfg(&gw.sock),
        &mut FakeTerm::owner(&[]),
    );
    assert_eq!(o.code, 2, "{}", o.err);
    assert!(o.err.contains("--dir"), "{}", o.err);
    assert!(gw.finish().is_empty(), "must not connect");
}

#[test]
fn verify_commands_exit_nonzero_on_differences() {
    let cmds: &[(&[&str], Request)] = &[
        (&["ledger", "verify"], Request::LedgerVerify {}),
        (&["shadow", "verify"], Request::ShadowVerify {}),
        (&["toss", "shape-check"], Request::TossShapeCheck {}),
    ];
    for (c, req) in cmds {
        let gw = FakeGateway::start(vec![
            Reply::ok(Response::Verified { diffs: 0 }),
            Reply::ok(Response::Verified { diffs: 3 }),
        ]);
        let cf = cfg(&gw.sock);
        // Not owner-only: runs without a terminal.
        let a = go(c, &cf, &mut FakeTerm::piped());
        let b = go(c, &cf, &mut FakeTerm::piped());
        assert_eq!(gw.finish(), vec![req.clone(), req.clone()]);
        assert_eq!(a.code, 0, "{c:?}");
        assert_eq!(b.code, 1, "{c:?}");
        assert!(b.out.contains('3') || b.err.contains('3'));
    }
}

#[test]
fn garbage_and_oversize_answers_fail_closed() {
    for frame in [b"not json\n".to_vec(), vec![b'x'; 70_000]] {
        let gw = FakeGateway::start(vec![Reply::Frame(frame)]);
        let o = go(
            &["ledger", "verify"],
            &cfg(&gw.sock),
            &mut FakeTerm::piped(),
        );
        gw.finish();
        assert_eq!(o.code, 1);
        assert!(o.out.is_empty());
    }
}

#[test]
fn a_gateway_that_never_answers_times_out() {
    let gw = FakeGateway::start(vec![Reply::Silent]);
    let mut c = cfg(&gw.sock);
    c.timeout = std::time::Duration::from_millis(150);
    let o = go(&["ledger", "verify"], &c, &mut FakeTerm::piped());
    gw.finish();
    assert_eq!(o.code, 1);
}

#[test]
fn a_gateway_that_hangs_up_is_an_error() {
    let gw = FakeGateway::start(vec![Reply::Frame(vec![])]);
    let o = go(
        &["ledger", "verify"],
        &cfg(&gw.sock),
        &mut FakeTerm::piped(),
    );
    gw.finish();
    assert_eq!(o.code, 1);
}

#[test]
fn usage_errors_exit_two_and_unknown_commands_are_refused() {
    let c = cfg(std::path::Path::new("/nonexistent/x.sock"));
    for args in [
        &[][..],
        &["arm"],
        &["resume"],
        &["resume", "--codes"],
        &["resume", "--codes", "NOT_A_CODE"],
        &["ack"],
        &["ack", "--list", "--position"],
        &["ack", "--bogus"],
        &["passkey"],
        &["passkey", "revoke"],
        &["ledger", "init", "--force"],
        &["status", "--bogus"],
    ] {
        let o = go(args, &c, &mut FakeTerm::owner(&[]));
        assert_eq!(o.code, 2, "{args:?}");
    }
}

#[test]
fn help_exits_zero() {
    let c = cfg(std::path::Path::new("/nonexistent/x.sock"));
    let o = go(&["help"], &c, &mut FakeTerm::piped());
    assert_eq!(o.code, 0);
    assert!(o.out.contains("status [--redacted]"));
}

#[test]
fn explicit_socket_flag_beats_the_default() {
    let gw = FakeGateway::start(vec![Reply::ok(Response::Verified { diffs: 0 })]);
    let c = cfg(std::path::Path::new("/nonexistent/x.sock"));
    let sock = gw.sock.to_string_lossy().to_string();
    let o = go(
        &["--socket", &sock, "ledger", "verify"],
        &c,
        &mut FakeTerm::piped(),
    );
    gw.finish();
    assert_eq!(o.code, 0, "{}", o.err);
}
