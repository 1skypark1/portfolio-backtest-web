//! `status --redacted` and `shadow report --redacted` are the only account output an agent receives (D1): nothing about
//! amounts, quantities, accounts, order ids or paths may reach stdout or stderr, whatever the gateway sends back.

mod common;

use common::*;
use pbl_account::admin::{CodeCount, Request, Response, ShadowReportRedacted, StatusRedacted};
use pbl_account::code::Code;
use pbl_account::time::Millis;

fn status() -> StatusRedacted {
    StatusRedacted {
        halted: true,
        halt_codes: vec![Code::OwnerHalt],
        chain_ok: true,
        head_seq: 42,
        head_hash_prefix: "ab12cd34".into(),
        last_reconcile_at: Some(Millis(946_684_800_000)),
        reconcile_ok: Some(true),
        last_snapshot_at: None,
        pending_acks: 2,
        live_orders: 0,
    }
}

fn refused_status(gw: FakeGateway) -> Outcome {
    let out = go(
        &["status", "--redacted"],
        &cfg(&gw.sock),
        &mut FakeTerm::piped(),
    );
    gw.finish();
    out
}

fn keys(json: &str) -> Vec<String> {
    let v: serde_json::Value = serde_json::from_str(json).unwrap();
    let mut k: Vec<String> = v.as_object().unwrap().keys().cloned().collect();
    k.sort();
    k
}

#[test]
fn status_redacted_prints_only_the_allowlisted_keys() {
    let gw = FakeGateway::start(vec![Reply::ok(Response::Status(status()))]);
    let o = go(
        &["status", "--redacted"],
        &cfg(&gw.sock),
        &mut FakeTerm::piped(),
    );
    assert_eq!(gw.finish(), vec![Request::Status { redacted: true }]);
    assert_eq!(o.code, 0, "{}", o.err);
    assert_eq!(
        keys(&o.out),
        [
            "chainOk",
            "haltCodes",
            "halted",
            "headHashPrefix",
            "headSeq",
            "lastReconcileAt",
            "lastSnapshotAt",
            "liveOrders",
            "pendingAcks",
            "reconcileOk",
        ]
    );
    assert!(o.out.contains("OWNER_HALT") && o.out.contains("ab12cd34"));
    assert!(o.err.is_empty());
}

#[test]
fn status_without_flag_asks_for_the_unredacted_form_but_prints_the_same_shape() {
    let gw = FakeGateway::start(vec![Reply::ok(Response::Status(status()))]);
    let o = go(&["status"], &cfg(&gw.sock), &mut FakeTerm::piped());
    assert_eq!(gw.finish(), vec![Request::Status { redacted: false }]);
    assert_eq!(o.code, 0);
    assert_eq!(
        keys(&o.out),
        [
            "chainOk",
            "haltCodes",
            "halted",
            "headHashPrefix",
            "headSeq",
            "lastReconcileAt",
            "lastSnapshotAt",
            "liveOrders",
            "pendingAcks",
            "reconcileOk",
        ]
    );
}

#[test]
fn a_gateway_answer_of_the_wrong_kind_prints_nothing_from_it() {
    use pbl_account::admin::AckItem;
    let gw = FakeGateway::start(vec![Reply::ok(Response::AckList {
        items: vec![AckItem {
            order_id: "ORDER-SECRET-77".into(),
            halt_seq: 9,
        }],
    })]);
    let o = refused_status(gw);
    assert_eq!(o.code, 1);
    assert!(o.out.is_empty());
    assert!(!o.err.contains("ORDER-SECRET-77") && !o.out.contains("ORDER-SECRET-77"));
}

#[test]
fn extra_fields_in_a_status_answer_are_refused_not_printed() {
    let frame = br#"{"res":"status","halted":false,"haltCodes":[],"chainOk":true,"headSeq":1,"headHashPrefix":"00","lastReconcileAt":null,"reconcileOk":null,"lastSnapshotAt":null,"pendingAcks":0,"liveOrders":0,"balanceKrw":123456789}
"#;
    let gw = FakeGateway::start(vec![Reply::Frame(frame.to_vec())]);
    let o = refused_status(gw);
    assert_eq!(o.code, 1);
    assert!(!o.out.contains("123456789") && !o.err.contains("123456789"));
}

#[test]
fn a_refusal_reason_with_free_text_is_not_echoed() {
    let gw = FakeGateway::start(vec![Reply::ok(Response::Refused {
        code: Some(Code::LedgerChainBroken),
        reason: "account 110-123-456789 holds 12 shares of QLD".into(),
    })]);
    let o = refused_status(gw);
    assert_eq!(o.code, 1);
    let all = format!("{}{}", o.out, o.err);
    assert!(!all.contains("456789") && !all.contains("QLD"), "{all}");
    assert!(all.contains("LEDGER_CHAIN_BROKEN"));
}

#[test]
fn a_fixed_identifier_reason_is_shown() {
    let gw = FakeGateway::start(vec![Reply::ok(Response::Refused {
        code: None,
        reason: "gateway-starting".into(),
    })]);
    let o = go(&["status"], &cfg(&gw.sock), &mut FakeTerm::piped());
    gw.finish();
    assert!(o.err.contains("gateway-starting"));
}

#[test]
fn control_characters_in_server_text_do_not_reach_the_terminal() {
    use pbl_account::admin::AckItem;
    let gw = FakeGateway::start(vec![Reply::ok(Response::AckList {
        items: vec![AckItem {
            order_id: "O1\u{1b}[2J\rX".into(),
            halt_seq: 1,
        }],
    })]);
    let o = go(
        &["ack", "--list"],
        &cfg(&gw.sock),
        &mut FakeTerm::owner(&[]),
    );
    gw.finish();
    assert!(o.out.contains("O1"), "{:?}", o.out);
    assert!(
        !o.out.contains('\u{1b}') && !o.out.contains('\r'),
        "{:?}",
        o.out
    );
}

#[test]
fn shadow_report_redacted_prints_only_counts_codes_and_times() {
    let rep = ShadowReportRedacted {
        since: Millis(946_684_800_000),
        checks_expected: 100,
        checks_done: 98,
        errors: 1,
        plans_made: 3,
        blocks: vec![CodeCount {
            code: Code::MarketClosed,
            count: 7,
        }],
        replay_diffs: Some(0),
    };
    let gw = FakeGateway::start(vec![Reply::ok(Response::ShadowReport(rep))]);
    let o = go(
        &["shadow", "report", "--redacted"],
        &cfg(&gw.sock),
        &mut FakeTerm::piped(),
    );
    assert_eq!(gw.finish(), vec![Request::ShadowReport { redacted: true }]);
    assert_eq!(o.code, 0, "{}", o.err);
    assert_eq!(
        keys(&o.out),
        [
            "blocks",
            "checksDone",
            "checksExpected",
            "errors",
            "plansMade",
            "replayDiffs",
            "since"
        ]
    );
    assert!(o.out.contains("MARKET_CLOSED"));
}

#[test]
fn errors_never_print_the_socket_path() {
    let dir = TempDir::new();
    let missing = dir.0.join("nobody-home.sock");
    let o = go(
        &["status", "--redacted"],
        &cfg(&missing),
        &mut FakeTerm::piped(),
    );
    assert_eq!(o.code, 1);
    let dir_str = dir.0.to_string_lossy().to_string();
    assert!(
        !o.err.contains(&dir_str) && !o.out.contains(&dir_str),
        "{}",
        o.err
    );
    assert!(o.out.is_empty());
}

#[test]
fn a_status_hash_prefix_that_is_not_short_hex_is_refused() {
    for bad in [
        "/Users/svc/ledger.db",
        "110-123-456789",
        "ABCDEF12",
        "",
        "0123456789abcdef0",
    ] {
        let mut st = status();
        st.head_hash_prefix = bad.into();
        let gw = FakeGateway::start(vec![Reply::ok(Response::Status(st))]);
        let o = refused_status(gw);
        assert_eq!(o.code, 1, "{bad}");
        assert!(o.out.is_empty());
        assert!(
            !o.err.contains("456789") && !o.err.contains("ledger"),
            "{bad}"
        );
    }
}

#[test]
fn reasons_shaped_like_ids_accounts_or_amounts_are_not_echoed() {
    for bad in [
        "110-123-456789",
        "ORD-20261106-0001",
        "123456789",
        "qty:12",
        "QLD:12.5",
        "Acks-missing",
    ] {
        let gw = FakeGateway::start(vec![Reply::ok(Response::Refused {
            code: None,
            reason: bad.into(),
        })]);
        let o = refused_status(gw);
        assert!(!o.err.contains(bad), "{bad}: {}", o.err);
        assert!(o.err.contains("unrecognized"));
    }
}
