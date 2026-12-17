//! Section 8.11 L3 for the owner's actions: the events one action writes (a target with its cancel and its effect, an order ack
//! with its rebase) are one ledger transaction. A write that fails leaves none of them and does not change the view; a write
//! whose commit landed but whose anchor failed leaves all of them. Either way the gateway halts in memory with
//! `LEDGER_WRITE_FAILED`, as for any other failed write.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::target::Target;
use pbl_account::time::Millis;
use pbl_gateway::ops::Refusal;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::scenarios as sc;
use pbl_toss_fake::{Clock, Scenario};

/// The first millisecond the ledger cannot hold (year 10000): any write at this time is refused before anything is written.
const BEYOND_LEDGER: i64 = 253_402_300_800_000;

/// `target_3` with SPY at `spy_bp` and QQQ taking the rest of their 80%: a target that differs from it.
fn target_with_spy(spy_bp: u32) -> Target {
    let mut t = target_3();
    t.assets[1].weight_bp = spy_bp;
    t.assets[0].weight_bp = 8000 - spy_bp;
    t
}

fn write_failed(r: Refusal) {
    assert_eq!(r.code, Some(Code::LedgerWriteFailed), "{r:?}");
    assert_eq!(r.reason, "ledger-write-failed");
}

fn memory_halts(h: &Harness) -> Vec<Code> {
    h.gw.core.lock().unwrap().memory_halt_codes()
}

/// What the view holds about targets, by hash.
#[derive(Debug, PartialEq)]
struct TargetView {
    head_seq: u64,
    valid: Option<String>,
    waiting: Option<String>,
}

fn target_view(h: &Harness) -> TargetView {
    let core = h.gw.core.lock().unwrap();
    TargetView {
        head_seq: core.view.head_seq,
        valid: core.view.target.as_ref().map(|(hash, _)| hash.clone()),
        waiting: core.view.pending.as_ref().map(|p| p.hash.clone()),
    }
}

/// The ledger's events after `seq`, as (kind, ts).
fn tail(h: &Harness, seq: u64) -> Vec<(String, Millis)> {
    h.events()
        .into_iter()
        .filter(|(s, _, _)| *s > seq)
        .map(|(_, at, e)| (e.kind().to_string(), at))
        .collect()
}

fn kinds_of(t: &[(String, Millis)]) -> Vec<&str> {
    t.iter().map(|(k, _)| k.as_str()).collect()
}

fn block_anchor(h: &Harness) {
    std::fs::create_dir(h.dir.join("ledger.anchor.tmp")).unwrap();
}

// ---------------------------------------------------------------------------------------------------------------
// targets (T2)

#[tokio::test(flavor = "multi_thread")]
async fn a_first_target_that_cannot_be_written_leaves_no_event_and_no_target() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    let before = (h.events(), target_view(&h));
    h.clock.set(BEYOND_LEDGER);
    write_failed(h.gw.propose_target(target_3()).unwrap_err());
    assert_eq!((h.events(), target_view(&h)), before);
    assert_eq!(memory_halts(&h), vec![Code::LedgerWriteFailed]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_that_cannot_be_written_keeps_the_waiting_one() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.advance(1_000);
    h.gw.propose_target(target_with_spy(5500)).unwrap();
    let before = (h.events(), target_view(&h));
    assert!(before.1.waiting.is_some(), "a change is waiting");
    // the next change would cancel the waiting one and propose itself: neither is written
    h.clock.set(BEYOND_LEDGER);
    write_failed(h.gw.propose_target(target_with_spy(6000)).unwrap_err());
    assert_eq!((h.events(), target_view(&h)), before);
    assert_eq!(memory_halts(&h), vec![Code::LedgerWriteFailed]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_first_target_whose_anchor_write_fails_is_written_whole() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    let head = target_view(&h).head_seq;
    block_anchor(&h);
    // the commit lands, so the owner hears of the failed write and the ledger holds the whole action, never a proposal without
    // its effect
    write_failed(h.gw.propose_target(target_3()).unwrap_err());
    let t = tail(&h, head);
    assert_eq!(kinds_of(&t), vec!["TARGET_PROPOSED", "TARGET_EFFECTIVE"]);
    assert_eq!(t[0].1, t[1].1, "one transaction, one time");
    let after = target_view(&h);
    assert_eq!(after.head_seq, head + 2);
    assert!(after.valid.is_some() && after.waiting.is_none());
    assert_eq!(memory_halts(&h), vec![Code::LedgerWriteFailed]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_whose_anchor_write_fails_cancels_and_proposes_in_one_transaction() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.advance(1_000);
    h.gw.propose_target(target_with_spy(5500)).unwrap();
    let before = target_view(&h);
    h.advance(1_000);
    block_anchor(&h);
    write_failed(h.gw.propose_target(target_with_spy(6000)).unwrap_err());
    let t = tail(&h, before.head_seq);
    assert_eq!(kinds_of(&t), vec!["TARGET_CANCELED", "TARGET_PROPOSED"]);
    assert_eq!(t[0].1, t[1].1, "one transaction, one time");
    let after = target_view(&h);
    assert_eq!(after.valid, before.valid);
    assert!(after.waiting.is_some() && after.waiting != before.waiting);
}

// ---------------------------------------------------------------------------------------------------------------
// order acks (O10)

async fn ack(h: &Harness, id: &str) -> Result<(), Refusal> {
    let gw = h.gw.clone();
    let id = id.to_string();
    tokio::task::spawn_blocking(move || gw.ack_order(&id))
        .await
        .unwrap()
}

/// What the view holds about one order and the acks still owed.
#[derive(Debug, PartialEq)]
struct OrderView {
    head_seq: u64,
    pending_acks: Vec<(String, u64)>,
    tracked: Option<String>,
}

fn order_view(h: &Harness, id: &str) -> OrderView {
    let core = h.gw.core.lock().unwrap();
    OrderView {
        head_seq: core.view.head_seq,
        pending_acks: core.view.halt.pending_acks(),
        tracked: core.view.orders.get(id).map(|o| format!("{:?}", o.tracked)),
    }
}

/// An order the ledger tracks as open is named by two halts (the install-day `UNKNOWN_ORDER`, then the `RECONCILE_MISMATCH`
/// when the broker stops listing it), so its ack writes the rebase (`ORDER_OBSERVED`, now `ABSENT`) and two `ORDER_ACK`s.
async fn an_order_named_by_two_halts(h: &Harness) -> &'static str {
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    let id = sc::f26_order_ids(sc::F26Variant::OpenOrder)[0];
    assert!(sc::f27_order_vanishes(&h.ctl, id));
    h.advance(10 * 60_000);
    h.check(CheckKind::Probe).await;
    let pending = h.gw.ack_list();
    assert_eq!(
        pending.iter().filter(|(o, _)| o == id).count(),
        2,
        "{pending:?} {:?}",
        h.halt_codes()
    );
    id
}

fn f26_open() -> Scenario {
    sc::f26_scenario(sc::F26Variant::OpenOrder, Clock::Fixed(T0))
}

#[tokio::test(flavor = "multi_thread")]
async fn an_order_ack_that_cannot_be_written_leaves_no_event_and_no_change() {
    let (h, clock) = start_one_shot(f26_open()).await;
    let id = an_order_named_by_two_halts(&h).await;
    let before = (h.events(), order_view(&h, id));
    let halts_before = memory_halts(&h);
    // the ack takes the time of its events after the broker reads. Without a `Date` to compare with, nothing else reads the clock
    // once the orders are asked for
    h.ctl.set_toggles(|t| t.a17_date_header = false);
    h.ctl.add_hook("/api/v1/orders", 1, false, move |_| {
        clock.next_read_at(BEYOND_LEDGER);
    });
    write_failed(ack(&h, id).await.unwrap_err());
    assert_eq!((h.events(), order_view(&h, id)), before);
    assert!(halts_before.is_empty(), "{halts_before:?}");
    assert_eq!(memory_halts(&h), vec![Code::LedgerWriteFailed]);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_order_ack_whose_anchor_write_fails_is_written_whole() {
    let h = start(f26_open()).await;
    let id = an_order_named_by_two_halts(&h).await;
    let head = order_view(&h, id).head_seq;
    block_anchor(&h);
    write_failed(ack(&h, id).await.unwrap_err());
    let t = tail(&h, head);
    assert_eq!(
        kinds_of(&t),
        vec!["ORDER_OBSERVED", "ORDER_ACK", "ORDER_ACK"]
    );
    assert!(
        t.iter().all(|(_, at)| *at == t[0].1),
        "one transaction, one time"
    );
    let after = order_view(&h, id);
    assert_eq!(after.head_seq, head + 3);
    assert!(after.pending_acks.iter().all(|(o, _)| o != id), "{after:?}");
    assert_eq!(memory_halts(&h), vec![Code::LedgerWriteFailed]);
}
