//! Issue #118: a `RESUME` whose write reported a failure can still be in the file, and a kill then brings it back. The halts it was
//! to lift stay in force all the same: they are in the held-halts file (section 8.11 L3) from before the `RESUME` is written until
//! its write has succeeded. Every case goes through the whole resume command.

mod common;
#[path = "common/sqlite_fault.rs"]
mod sqlite_fault;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, Halt, HaltBy, OrderAck};
use pbl_gateway::ops::Refusal;
use pbl_toss_fake::Scenario;
use sqlite_fault::Fault;
use std::sync::{Arc, Mutex};

const TMP: &str = "ledger.halts.tmp";
const ANCHOR_TMP: &str = "ledger.anchor.tmp";

/// Halted by the owner and by a read, with no check due.
async fn halted() -> Harness {
    halted_by(&[
        Event::Halt(Halt {
            codes: vec![Code::OwnerHalt],
            by: HaltBy::OwnerMac,
            order_ids: None,
        }),
        Event::Halt(Halt {
            codes: vec![Code::IpNotAllowed],
            by: HaltBy::System,
            order_ids: None,
        }),
    ])
    .await
}

async fn halted_by(events: &[Event]) -> Harness {
    sqlite_fault::install();
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.a_holiday();
    h.past_first_reconcile_grace();
    let now = {
        use pbl_gateway::clock::GwClock;
        h.clock.now()
    };
    for ev in events {
        h.gw.core.lock().unwrap().commit(now, ev).unwrap();
    }
    h
}

/// The resume command for `codes`, with the fault if there is one.
async fn resume_with(
    h: &Harness,
    codes: &[Code],
    fault: Option<impl FnOnce() -> Fault + Send + 'static>,
) -> Result<(), Refusal> {
    let (gw, codes) = (h.gw.clone(), codes.to_vec());
    let run = move || gw.resume(&codes, false).map(|_| ());
    tokio::task::spawn_blocking(move || match fault {
        Some(f) => sqlite_fault::with("RESUME", f(), run),
        None => run(),
    })
    .await
    .unwrap()
}

async fn resume(h: &Harness, codes: &[Code]) -> Result<(), Refusal> {
    resume_with(h, codes, None::<MakeFault>).await
}

fn write_failed(r: Result<(), Refusal>) {
    let r = r.unwrap_err();
    let expected = (Some(Code::LedgerWriteFailed), "ledger-write-failed");
    assert_eq!((r.code, r.reason), expected);
}

/// The halts are in the ledger again after a beat, and one resume lifts them for good.
async fn one_resume_lifts_them(h: Harness) {
    h.a_holiday();
    h.advance(60_000);
    h.gw.tick();
    let codes = h.halt_codes();
    assert_eq!(resume(&h, &codes).await, Ok(()));
    assert_eq!(h.halt_codes(), []);
    assert_eq!(on_disk(&h.dir), None);
    let h = h.kill();
    assert_eq!(h.halt_codes(), []);
    assert_eq!(on_disk(&h.dir), None);
}

const LIFTED: [Code; 2] = [Code::IpNotAllowed, Code::OwnerHalt];

fn assert_halted(h: &Harness, case: &str) {
    let codes = h.halt_codes();
    assert!(
        LIFTED.iter().all(|c| codes.contains(c)),
        "{case}: {codes:?}"
    );
    assert_eq!(h.gw.reads_stopped(), Some(Code::IpNotAllowed), "{case}");
}

type MakeFault = fn() -> Fault;

const FAULTS: [(&str, MakeFault); 3] = [
    ("frame left", || Fault::FrameLeft),
    ("landed", || Fault::Landed),
    ("landed, end unknown", || Fault::LandedUnread),
];

/// The case of the issue: the write is refused, the process is killed, and the start finds the `RESUME` in the ledger.
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_resume_lifts_nothing_after_a_kill() {
    for (case, fault) in FAULTS {
        let h = halted().await;
        write_failed(resume_with(&h, &LIFTED, Some(fault)).await);
        // only a start finds the frame that SQLite rolled back
        let landed = usize::from(case != "frame left");
        assert_eq!(h.count("RESUME"), landed, "{case}");
        assert_halted(&h, case);

        let h = h.kill();

        assert_eq!(h.count("RESUME"), 1, "{case}: the start has the RESUME");
        assert_halted(&h, case);
        one_resume_lifts_them(h).await;
    }
}

/// A later write that succeeds shows that the ledger works, not that the halts are in it.
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_resume_lifts_nothing_after_other_writes() {
    for (case, fault) in FAULTS {
        for beats in [0, 1, 3] {
            let case = format!("{case}, {beats} beats");
            let h = halted().await;
            let _ = resume_with(&h, &LIFTED, Some(fault)).await;
            let other = Event::ConfigSet(pbl_account::event::ConfigSet {
                config: h.gw.settings.plan_config(),
            });
            let now = pbl_account::time::Millis(h.clock_ms());
            // refused when the end of the ledger is not known
            let written = h.gw.core.lock().unwrap().commit(now, &other);
            assert_eq!(written.is_ok(), !case.contains("unknown"), "{case}");
            for _ in 0..beats {
                h.gw.tick();
                h.advance(15_000);
            }
            assert_halted(&h, &case);

            let h = h.kill();

            assert_halted(&h, &case);
            one_resume_lifts_them(h).await;
        }
    }
}

/// The process dies while the `RESUME` is being committed: it is whole in the file, and nobody was told that it was.
#[tokio::test(flavor = "multi_thread")]
async fn a_kill_during_the_commit_halts_once_more() {
    let h = halted().await;
    let at_the_commit = Arc::new(Mutex::new(None));
    let (dir, slot) = (h.dir.clone(), at_the_commit.clone());
    let look = move || {
        Fault::Meanwhile(Box::new(move || {
            *slot.lock().unwrap() = Some(LedgerFiles::now(&dir));
        }))
    };
    assert_eq!(resume_with(&h, &LIFTED, Some(look)).await, Ok(()));
    assert_eq!(h.halt_codes(), []);
    assert_eq!(on_disk(&h.dir), None);

    let files = at_the_commit.lock().unwrap().take().unwrap();
    let h = h.killed_at(files);

    assert_eq!(h.count("RESUME"), 1);
    assert_halted(&h, "killed during the commit");
    one_resume_lifts_them(h).await;
}

/// What cannot be kept for the next start is not lifted in this one.
#[tokio::test(flavor = "multi_thread")]
async fn a_resume_is_refused_when_its_halts_cannot_be_kept() {
    let h = halted().await;
    std::fs::create_dir(h.dir.join(TMP)).unwrap();

    let r = resume(&h, &LIFTED).await.unwrap_err();
    assert_eq!((r.code, r.reason), (None, "halts-file-write-failed"));

    assert_eq!(h.count("RESUME"), 0);
    assert_eq!(sorted(h.halt_codes()), sorted(LIFTED.to_vec()));
    let h = h.kill();
    assert_eq!(h.count("RESUME"), 0);
    assert_eq!(sorted(h.halt_codes()), sorted(LIFTED.to_vec()));

    std::fs::remove_dir(h.dir.join(TMP)).unwrap();
    one_resume_lifts_them(h).await;
}

/// Orders are not in the file, so the halts that name them come back as one that a resume lifts.
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_resume_of_halts_that_name_orders_leaves_one_that_can_be_lifted() {
    for code in [Code::UnknownOrder, Code::ReconcileMismatch] {
        for (case, fault) in FAULTS {
            let h = halted_by(&[Event::Halt(Halt {
                codes: vec![code],
                by: HaltBy::System,
                order_ids: Some(vec!["synthetic-order-1".into()]),
            })])
            .await;
            let (_, halt_seq) = h.gw.ack_list()[0];
            let ack = Event::OrderAck(OrderAck {
                order_id: "synthetic-order-1".into(),
                code,
                halt_seq,
            });
            let now = pbl_account::time::Millis(h.clock_ms());
            h.gw.core.lock().unwrap().commit(now, &ack).unwrap();

            write_failed(resume_with(&h, &[code], Some(fault)).await);
            assert!(h.gw.core.lock().unwrap().is_halted(), "{case}");

            let h = h.kill();

            assert_eq!(h.count("RESUME"), 1, "{case}");
            assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed], "{case}");
            one_resume_lifts_them(h).await;
        }
    }
}

/// The process can die during that commit as well, before any failure is known.
#[tokio::test(flavor = "multi_thread")]
async fn a_kill_during_the_commit_leaves_a_halt_for_the_halts_that_name_orders() {
    let h = halted_by(&[Event::Halt(Halt {
        codes: vec![Code::UnknownOrder],
        by: HaltBy::System,
        order_ids: Some(vec!["synthetic-order-1".into()]),
    })])
    .await;
    let (_, halt_seq) = h.gw.ack_list()[0];
    let ack = Event::OrderAck(OrderAck {
        order_id: "synthetic-order-1".into(),
        code: Code::UnknownOrder,
        halt_seq,
    });
    let now = pbl_account::time::Millis(h.clock_ms());
    h.gw.core.lock().unwrap().commit(now, &ack).unwrap();
    let at_the_commit = Arc::new(Mutex::new(None));
    let (dir, slot) = (h.dir.clone(), at_the_commit.clone());
    let look = move || {
        Fault::Meanwhile(Box::new(move || {
            *slot.lock().unwrap() = Some(LedgerFiles::now(&dir));
        }))
    };
    let resumed = resume_with(&h, &[Code::UnknownOrder], Some(look)).await;
    assert_eq!(resumed, Ok(()));

    let files = at_the_commit.lock().unwrap().take().unwrap();
    let h = h.killed_at(files);

    assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
    one_resume_lifts_them(h).await;
}

/// A `RESUME` that is committed without its anchor is in the ledger (L3, L5): it lifts its halts, now and at the next start, and the
/// failed anchor is a halt of its own.
#[tokio::test(flavor = "multi_thread")]
async fn a_resume_whose_anchor_alone_fails_lifts_its_halts() {
    let h = halted().await;
    let tmp = h.dir.join(ANCHOR_TMP);
    let block = {
        let tmp = tmp.clone();
        move || Fault::Meanwhile(Box::new(move || std::fs::create_dir(&tmp).unwrap()))
    };
    write_failed(resume_with(&h, &LIFTED, Some(block)).await);
    assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
    assert_eq!(
        on_disk(&h.dir).unwrap(),
        "pbl-held-halts v1\nLEDGER_WRITE_FAILED\n"
    );

    std::fs::remove_dir(tmp).unwrap();
    let h = h.kill();
    assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
    one_resume_lifts_them(h).await;
}
