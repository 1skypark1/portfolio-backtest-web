//! Issue #118: a `RESUME` whose write reported a failure can still be in the file, and a kill then brings it back. The halts it was
//! to lift stay in force all the same: they are in the held-halts file (section 8.11 L3) from before the `RESUME` is written until
//! its write has succeeded. Every case goes through the whole resume command.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, Halt, HaltBy, OrderAck};
use pbl_gateway::ops::Refusal;
use pbl_toss_fake::Scenario;
use sqlite_fault::Fault;
use std::path::Path;
use std::sync::{Arc, Mutex};

const FILE: &str = "ledger.halts";
const TMP: &str = "ledger.halts.tmp";
const ANCHOR_TMP: &str = "ledger.anchor.tmp";

/// Makes the commit of a `RESUME` go wrong inside SQLite, with everything above it as it is. The faults belong to the thread that
/// arms them, so tests can run side by side.
mod sqlite_fault {
    use rusqlite::ffi;
    use std::cell::{Cell, RefCell};
    use std::ffi::{c_char, c_int, c_void};
    use std::sync::Once;

    pub enum Fault {
        /// The last write of the transaction reaches the file and reports a failure. SQLite rolls back, but a start after a kill
        /// reads the whole transaction from the WAL.
        FrameLeft,
        /// The transaction is committed and `COMMIT` reports a failure all the same.
        Landed,
        /// Like `Landed`, and the read that follows fails too: the writer cannot tell where the ledger ends.
        LandedUnread,
        /// Nothing fails. The call is made when the whole transaction is in the file and the commit has not returned.
        Meanwhile(Box<dyn Fn()>),
    }

    thread_local! {
        static ARMED: RefCell<Option<Fault>> = const { RefCell::new(None) };
        /// The transaction being written has a `RESUME`.
        static HAS_RESUME: Cell<bool> = const { Cell::new(false) };
        /// The frame whose header was just written ends the transaction.
        static LAST_FRAME: Cell<bool> = const { Cell::new(false) };
        static REFUSE_A_READ: Cell<bool> = const { Cell::new(false) };
    }

    type Write = unsafe extern "C" fn(c_int, *const c_void, usize) -> isize;
    type PWrite = unsafe extern "C" fn(c_int, *const c_void, usize, i64) -> isize;

    unsafe extern "C" {
        #[link_name = "write"]
        fn os_write(fd: c_int, buf: *const c_void, n: usize) -> isize;
        #[link_name = "pwrite"]
        fn os_pwrite(fd: c_int, buf: *const c_void, n: usize, at: i64) -> isize;
    }

    /// Called after each write that SQLite made. True when it is to be reported as failed.
    fn written(bytes: &[u8]) -> bool {
        if ARMED.with_borrow(|f| f.is_none()) {
            return false;
        }
        // a WAL frame is a header of 24 bytes, whose second word is not 0 on the last frame of a transaction, and then the page
        if bytes.len() == 24 {
            LAST_FRAME.set(bytes[4..8] != [0; 4]);
            return false;
        }
        if bytes.windows(6).any(|w| w == b"RESUME") {
            HAS_RESUME.set(true);
        }
        if !(LAST_FRAME.take() && HAS_RESUME.get()) {
            return false;
        }
        ARMED.with_borrow_mut(|f| match f {
            Some(Fault::FrameLeft) => {
                *f = None;
                true
            }
            Some(Fault::Meanwhile(call)) => {
                call();
                *f = None;
                false
            }
            _ => false,
        })
    }

    unsafe extern "C" fn write(fd: c_int, buf: *const c_void, n: usize) -> isize {
        let done = unsafe { os_write(fd, buf, n) };
        let bytes = unsafe { std::slice::from_raw_parts(buf.cast::<u8>(), n) };
        if written(bytes) { 0 } else { done }
    }

    unsafe extern "C" fn pwrite(fd: c_int, buf: *const c_void, n: usize, at: i64) -> isize {
        let done = unsafe { os_pwrite(fd, buf, n, at) };
        let bytes = unsafe { std::slice::from_raw_parts(buf.cast::<u8>(), n) };
        if written(bytes) { 0 } else { done }
    }

    unsafe extern "C" fn after_commit(
        _: *mut c_void,
        _: *mut ffi::sqlite3,
        _: *const c_char,
        _: c_int,
    ) -> c_int {
        if !HAS_RESUME.get() {
            return ffi::SQLITE_OK;
        }
        ARMED.with_borrow_mut(|f| match f {
            Some(Fault::Landed | Fault::LandedUnread) => {
                REFUSE_A_READ.set(matches!(f, Some(Fault::LandedUnread)));
                *f = None;
                ffi::SQLITE_IOERR
            }
            _ => ffi::SQLITE_OK,
        })
    }

    /// SQLite sets its own WAL hook after the extensions are loaded, so ours goes in with the first commit.
    unsafe extern "C" fn before_commit(db: *mut c_void) -> c_int {
        unsafe { ffi::sqlite3_wal_hook(db.cast(), Some(after_commit), std::ptr::null_mut()) };
        0
    }

    unsafe extern "C" fn authorize(
        _: *mut c_void,
        action: c_int,
        _: *const c_char,
        _: *const c_char,
        _: *const c_char,
        _: *const c_char,
    ) -> c_int {
        if action == ffi::SQLITE_SELECT && REFUSE_A_READ.take() {
            ffi::SQLITE_DENY
        } else {
            ffi::SQLITE_OK
        }
    }

    unsafe extern "C" fn each_connection(
        db: *mut ffi::sqlite3,
        _: *mut *mut c_char,
        _: *const ffi::sqlite3_api_routines,
    ) -> c_int {
        unsafe {
            ffi::sqlite3_commit_hook(db, Some(before_commit), db.cast());
            ffi::sqlite3_set_authorizer(db, Some(authorize), std::ptr::null_mut());
        }
        ffi::SQLITE_OK
    }

    /// Before the first ledger is opened.
    pub fn install() {
        static ONCE: Once = Once::new();
        ONCE.call_once(|| unsafe {
            assert_eq!(
                ffi::sqlite3_auto_extension(Some(each_connection)),
                ffi::SQLITE_OK
            );
            let vfs = ffi::sqlite3_vfs_find(std::ptr::null());
            let set = (*vfs).xSetSystemCall.unwrap();
            let calls = [
                (
                    c"write",
                    std::mem::transmute::<Write, unsafe extern "C" fn()>(write),
                ),
                (
                    c"pwrite",
                    std::mem::transmute::<PWrite, unsafe extern "C" fn()>(pwrite),
                ),
            ];
            for (name, call) in calls {
                assert_eq!(set(vfs, name.as_ptr(), Some(call)), ffi::SQLITE_OK);
            }
        });
    }

    /// Runs `f` with `fault` for the first `RESUME` that this thread writes. Panics when there was none.
    pub fn with<T>(fault: Fault, f: impl FnOnce() -> T) -> T {
        HAS_RESUME.set(false);
        ARMED.set(Some(fault));
        let out = f();
        assert!(ARMED.take().is_none(), "no RESUME was written");
        out
    }
}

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
    a_holiday(&h);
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

fn a_holiday(h: &Harness) {
    use pbl_gateway::clock::GwClock;
    let today = pbl_gateway::nytime::ny_date(h.clock.now());
    h.gw.sched.lock().unwrap().learn(today, None, None);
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
        Some(f) => sqlite_fault::with(f(), run),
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

fn sorted(mut codes: Vec<Code>) -> Vec<Code> {
    codes.sort();
    codes
}

fn on_disk(dir: &Path) -> Option<String> {
    std::fs::read_to_string(dir.join(FILE)).ok()
}

/// The halts are in the ledger again after a beat, and one resume lifts them for good.
async fn one_resume_lifts_them(h: Harness) {
    a_holiday(&h);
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
