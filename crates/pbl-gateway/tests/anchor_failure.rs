//! Issue #115: an event whose anchor write fails is in the ledger all the same (section 8.11 L3, L5). While the anchor keeps
//! failing, the same halt is recorded once and announced once. A halt that the ledger really refused stays in memory.

mod common;
#[path = "common/sqlite_fault.rs"]
mod sqlite_fault;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, Halt, HaltBy, Resume, SessionsRevoked};
use pbl_account::time::Millis;
use pbl_gateway::clock::GwClock;
use pbl_gateway::core::Core;
use pbl_gateway::schedule::CheckKind;
use pbl_ledger::{Ledger, LedgerError};
use pbl_notify::Kind;
use pbl_toss_fake::Scenario;
use std::path::{Path, PathBuf};

/// The first millisecond the ledger cannot hold (year 10000): any write at this time is refused before anything is written.
const BEYOND_LEDGER: Millis = Millis(253_402_300_800_000);

/// A gateway with no check due, so a beat only writes what is held back.
async fn idle() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.a_holiday();
    h
}

fn block_anchor(h: &Harness) {
    std::fs::create_dir(h.dir.join("ledger.anchor.tmp")).unwrap();
}

fn unblock_anchor(h: &Harness) {
    std::fs::remove_dir(h.dir.join("ledger.anchor.tmp")).unwrap();
}

/// The ledger refuses a write: its halt is in memory only.
fn refuse_a_write(h: &Harness) {
    let mut core = h.gw.core.lock().unwrap();
    let refused = core.commit(BEYOND_LEDGER, &Event::SessionsRevoked(SessionsRevoked {}));
    assert!(refused.is_err());
    assert_eq!(core.memory_halt_codes(), vec![Code::LedgerWriteFailed]);
}

fn halts(h: &Harness) -> Vec<Vec<Code>> {
    let events = h.events();
    events
        .iter()
        .filter_map(|(_, _, e)| match e {
            Event::Halt(halt) => Some(halt.codes.clone()),
            _ => None,
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn beats_with_a_failing_anchor_record_and_announce_a_held_back_halt_once() {
    let h = idle().await;
    refuse_a_write(&h);
    block_anchor(&h);

    for _ in 0..4 {
        h.gw.tick();
        h.advance(15_000);
    }

    assert_eq!(halts(&h), [[Code::LedgerWriteFailed]]);
    assert_eq!(h.count("NOTIFY_SENT"), 1);
    assert_eq!(h.push.kinds(), vec![Kind::Attention]);

    unblock_anchor(&h);
    h.gw.tick();
    assert_eq!(halts(&h), [[Code::LedgerWriteFailed]]);
    assert_eq!(h.push.kinds(), vec![Kind::Attention]);
    // what is in force is in the ledger
    assert_eq!(h.restart().halt_codes(), vec![Code::LedgerWriteFailed]);
}

/// A check writes to the ledger itself, so each one meets the failing anchor again.
#[tokio::test(flavor = "multi_thread")]
async fn checks_with_a_failing_anchor_record_and_announce_the_write_failure_once() {
    let h = idle().await;
    h.past_first_reconcile_grace();
    block_anchor(&h);

    for _ in 0..4 {
        let report = h.check(CheckKind::Regular).await;
        assert_eq!(report.halted_by_check, [Code::LedgerWriteFailed]);
        assert!(report.proposed.is_empty());
        assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
        h.gw.tick();
        h.advance(60_000);
    }

    assert_eq!(halts(&h), [[Code::LedgerWriteFailed]]);
    assert_eq!(h.push.kinds(), vec![Kind::Attention]);
}

/// Another code that is held back: it is recorded once, and the failure of its anchor is a halt of its own (L3), also once.
#[tokio::test(flavor = "multi_thread")]
async fn a_held_back_halt_whose_anchor_fails_also_halts_for_the_write_failure() {
    let h = idle().await;
    h.gw.core
        .lock()
        .unwrap()
        .hold_back_halts(&[Code::ClockSkew]);
    block_anchor(&h);

    for _ in 0..4 {
        h.gw.tick();
        h.advance(15_000);
    }

    assert_eq!(halts(&h), [[Code::ClockSkew], [Code::LedgerWriteFailed]]);
    assert_eq!(h.push.kinds(), vec![Kind::Attention]);
}

/// A write that the ledger refused is not in it: its halt is held back and tried again, also while the same code is in force.
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_write_is_held_back_until_the_ledger_takes_it() {
    let h = idle().await;
    for written in 1..=2 {
        refuse_a_write(&h);
        let before = h.events().len();
        let now = h.clock.now();
        h.clock.set(BEYOND_LEDGER.0);
        for _ in 0..3 {
            h.gw.tick();
        }
        assert_eq!(h.events().len(), before);
        let held = h.gw.core.lock().unwrap().memory_halt_codes();
        assert_eq!(held, [Code::LedgerWriteFailed]);

        h.clock.set(now.0);
        h.gw.tick();
        assert_eq!(halts(&h), vec![[Code::LedgerWriteFailed]; written]);
        assert_eq!(h.gw.core.lock().unwrap().memory_halt_codes(), []);
    }
}

/// The halt is lifted only when the write test succeeds (H4). A `RESUME` can be stored without its anchor too: it lifts the
/// recorded halt, so the failure is a new one.
#[tokio::test(flavor = "multi_thread")]
async fn a_resume_waits_for_the_anchor() {
    let h = idle().await;
    h.past_first_reconcile_grace();
    block_anchor(&h);
    h.check(CheckKind::Regular).await;
    h.gw.tick();
    assert_eq!(halts(&h), [[Code::LedgerWriteFailed]]);

    let gw = h.gw.clone();
    let resume = move || gw.resume(&[Code::LedgerWriteFailed], false);
    let refused = tokio::task::spawn_blocking(resume.clone()).await.unwrap();
    assert!(refused.is_err(), "{refused:?}");
    assert_eq!(h.count("RESUME"), 0);
    assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);

    unblock_anchor(&h);
    h.advance(60_000);
    let resumed = tokio::task::spawn_blocking(resume).await.unwrap();
    assert!(resumed.is_ok(), "{resumed:?}");
    assert_eq!(h.halt_codes(), []);
    h.gw.tick();
    assert_eq!(h.halt_codes(), []);

    block_anchor(&h);
    let mut core = h.gw.core.lock().unwrap();
    let halt = Event::Halt(Halt {
        codes: vec![Code::LedgerWriteFailed],
        by: HaltBy::System,
        order_ids: None,
    });
    let resume = Event::Resume(Resume {
        codes: vec![Code::LedgerWriteFailed],
    });
    for ev in [halt, resume] {
        assert!(core.commit(h.clock.now(), &ev).is_err());
    }
    assert!(!core.view.halted());
    assert_eq!(core.memory_halt_codes(), [Code::LedgerWriteFailed]);
}

/// The ledger's files as they are now, to put back later: a database that lost its newest events.
fn database(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    ["ledger.db", "ledger.db-wal"]
        .map(|name| dir.join(name))
        .into_iter()
        .filter(|path| path.exists())
        .map(|path| (path.clone(), std::fs::read(path).unwrap()))
        .collect()
}

/// The anchor is what shows that the newest events are missing (L5). Once the disk is well again the next beat brings it up to
/// the last event, and that adds no event.
#[tokio::test(flavor = "multi_thread")]
async fn the_beat_after_the_anchor_recovers_protects_what_was_written_without_it() {
    let h = idle().await;
    let before_the_halt = database(&h.dir);
    refuse_a_write(&h);
    block_anchor(&h);
    for _ in 0..4 {
        h.gw.tick();
        h.advance(15_000);
    }
    let written = h.kinds();
    assert_eq!(written[written.len() - 2..], ["HALT", "NOTIFY_SENT"]);

    unblock_anchor(&h);
    h.gw.tick();

    assert_eq!(h.kinds(), written);
    let dir = h.dir.clone();
    drop(h);
    for (path, bytes) in before_the_halt {
        std::fs::write(path, bytes).unwrap();
    }
    match Core::open(&dir) {
        Err(e) => assert_eq!(e.code(), Code::LedgerAnchorMismatch),
        Ok(core) => panic!(
            "opened without the halt: halted={} lag={}",
            core.is_halted(),
            core.anchor_lag()
        ),
    }
}

/// Issue #196: a verification (a resume makes one) does not anchor an event whose commit reported a failure. The event may not survive
/// a power loss, and an anchor ahead of the ledger refuses the start of a ledger that is whole (L5).
#[test]
fn a_verification_leaves_the_anchor_behind_a_commit_that_reported_a_failure() {
    sqlite_fault::install();
    let dir = tempdir("unsure");
    create_ledger(&dir, T0);
    let anchor = || std::fs::read_to_string(dir.join("ledger.anchor")).unwrap();
    let kind = "SESSIONS_REVOKED";
    let (mut ledger, _) = Ledger::open(&dir).unwrap();
    let names = ["ledger.db", "ledger.db-wal"];
    let before = names.map(|n| std::fs::read(dir.join(n)).unwrap());
    let anchored = anchor();
    let landed = sqlite_fault::Fault::Landed;
    let failed = sqlite_fault::with(kind, landed, || ledger.append(T0 + 1, kind, 1, b"{}"));
    assert!(matches!(failed, Err(LedgerError::WriteFailed(_))));
    assert_eq!(ledger.tip().0, 2, "the event is in the ledger all the same");

    ledger.verify().unwrap();
    assert_eq!(anchor(), anchored);

    // the power fails and takes the event with it
    drop(ledger);
    for (name, bytes) in names.iter().zip(before) {
        std::fs::write(dir.join(name), bytes).unwrap();
    }
    let (mut ledger, _) = Ledger::open(&dir).unwrap();
    assert_eq!(ledger.tip().0, 1);

    // a commit that succeeds covers the one before it, and from then on a verification repairs the anchor again
    let landed = sqlite_fault::Fault::Landed;
    let failed = sqlite_fault::with(kind, landed, || ledger.append(T0 + 2, kind, 1, b"{}"));
    assert!(failed.is_err());
    std::fs::create_dir(dir.join("ledger.anchor.tmp")).unwrap();
    let unanchored = ledger.append(T0 + 3, kind, 1, b"{}");
    assert!(matches!(unanchored, Err(LedgerError::AnchorFailed(_))));
    std::fs::remove_dir(dir.join("ledger.anchor.tmp")).unwrap();
    assert_eq!(anchor(), anchored);
    ledger.verify().unwrap();
    assert!(anchor().contains("\n3\n"), "{}", anchor());
}
