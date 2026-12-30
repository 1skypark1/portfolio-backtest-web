//! Issue #116: a halt that the ledger refused outlives the process. It is kept in a small file beside the ledger from the moment
//! it is raised until its `HALT` is in the ledger, so an orderly stop, a kill and a slow check all leave a halted gateway behind.
//! What the file says is never more than codes, and a file that cannot be read halts too.

mod common;
#[path = "common/sqlite_fault.rs"]
mod sqlite_fault;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, Halt, HaltBy, SessionsRevoked};
use pbl_account::plan::{PlanError, Violation};
use pbl_account::time::Millis;
use pbl_gateway::broker::Broker;
use pbl_gateway::clock::{GwClock, ManualGwClock};
use pbl_gateway::core::Core;
use pbl_gateway::engine::{CheckReport, TossTokenControl, record_plan};
use pbl_gateway::held_halts::{Found, HeldHalts};
use pbl_gateway::judgment::{PlanJudgment, plan_error};
use pbl_gateway::keys::MemoryKeyStore;
use pbl_gateway::run::{self, BrokerFactory, Options, Running};
use pbl_gateway::schedule::CheckKind;
use pbl_notify::Kind;
use pbl_toss::{ClientCredentials, HostPolicy, ManualClock, Secret, TossClient};
use pbl_toss_fake::{Fault, QuoteTime, Scenario};
use std::collections::BTreeSet;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};
use std::time::Duration;

const TMP: &str = "ledger.halts.tmp";
/// Over the 5 s by which the ledger lets a time run back.
const BACK: i64 = 10_000;
/// The first millisecond the ledger cannot hold (year 10000): any write at this time is refused before anything is written.
const BEYOND_LEDGER: Millis = Millis(253_402_300_800_000);

fn text(codes: &str) -> String {
    format!("pbl-held-halts v1\n{codes}\n")
}

/// Every file of the folder whose name starts with the file's, sorted.
fn left(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|n| n.starts_with(HELD_HALTS))
        .collect();
    names.sort();
    names
}

/// A gateway with no check due, so a beat only writes what is held back.
async fn idle() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.a_holiday();
    h
}

/// The ledger refuses a write: its halt is in memory only.
fn refuse_a_write(core: &mut Core) {
    let refused = core.commit(BEYOND_LEDGER, &Event::SessionsRevoked(SessionsRevoked {}));
    assert!(refused.is_err());
}

fn memory(h: &Harness) -> Vec<Code> {
    h.gw.core.lock().unwrap().memory_halt_codes()
}

/// A check whose read fails with `IP_NOT_ALLOWED` while the clock runs back, so that the ledger refuses its halt too.
async fn a_refused_ip_halt(h: &Harness) {
    h.ctl
        .add_fault(Fault::ip_not_allowed().on_path("/api/v1/accounts"));
    let clock = h.clock.clone();
    h.ctl
        .add_hook("/api/v1/accounts", 1, false, move |_| clock.advance(-BACK));
    h.check(CheckKind::Regular).await;
    h.ctl.clear_faults();
    assert_eq!(h.gw.reads_stopped(), Some(Code::IpNotAllowed));
    assert_eq!(h.count("HALT"), 0, "the ledger refused it");
}

async fn resume(h: &Harness, codes: Vec<Code>) {
    let gw = h.gw.clone();
    let r = tokio::task::spawn_blocking(move || gw.resume(&codes, false))
        .await
        .unwrap();
    assert!(r.is_ok(), "{r:?}");
}

// ---------------------------------------------------------------------------------------------------------------
// the process ends

/// The process is killed: nothing of the stop runs.
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_halt_is_in_force_after_a_kill() {
    let h = idle().await;
    a_refused_ip_halt(&h).await;
    assert_eq!(on_disk(&h.dir), Some(text("IP_NOT_ALLOWED,CLOCK_SKEW")));
    let mode = std::fs::metadata(h.dir.join(HELD_HALTS))
        .unwrap()
        .permissions();
    assert_eq!(mode.mode() & 0o777, 0o600);

    let h = h.restart();

    let both = vec![Code::IpNotAllowed, Code::ClockSkew];
    assert_eq!(sorted(h.halt_codes()), both);
    // the reads stay stopped too (H3)
    let seen = h.ctl.requests().len();
    assert!(h.check(CheckKind::Regular).await.skipped);
    assert_eq!(h.ctl.requests().len(), seen);
}

/// Issue #196: the check records its observation and its reconcile, and the ledger refuses the halt of the plan phase. The next check
/// may see prices that break nothing, so nothing else would say that the build needs a fix (section 8.14).
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_plan_invariant_is_in_force_after_a_kill() {
    sqlite_fault::install();
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.past_first_reconcile_grace();
    let report = h.check(CheckKind::Regular).await;
    assert_eq!(report.reconcile_ok, Some(true));
    assert_eq!((h.count("SNAPSHOT"), h.count("RECONCILE")), (1, 1));

    // No valid input is known to break P10 (#199 was the last), so the plan phase of the same check is run here from the error on.
    let mut report = CheckReport::default();
    sqlite_fault::with("PLAN_INVARIANT", sqlite_fault::Fault::Refused, || {
        let mut core = h.gw.core.lock().unwrap();
        let now = h.clock.now();
        let halted = core.all_halt_codes();
        let mut judged = PlanJudgment::default();
        let broken = PlanError::Invariant(Violation::F);
        plan_error(&core.view, &halted, broken, now, &mut judged);
        record_plan(&mut core, judged, now, &mut report, &mut Vec::new());
    });
    assert_eq!(report.halted_by_check, [Code::PlanInvariant]);
    assert_eq!(h.count("HALT"), 0, "the ledger refused it");

    let h = h.kill();

    let both = vec![Code::LedgerWriteFailed, Code::PlanInvariant];
    assert_eq!(sorted(h.halt_codes()), sorted(both.clone()));
    // the ledger takes both, and one resume that names both lifts them
    h.a_holiday();
    h.gw.tick();
    assert_eq!(h.count("HALT"), 1);
    assert_eq!(left(&h.dir), [] as [&str; 0]);
    resume(&h, both).await;
    assert_eq!(h.restart().halt_codes(), []);
}

/// The way from the planner's error to the report, which the test above skips: holdings above the planner's limit of 1e9 USD.
#[tokio::test(flavor = "multi_thread")]
async fn a_planning_error_reaches_the_report_of_the_check() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.ctl.set_quote("QQQ", "100.00", QuoteTime::Now);
    h.ctl.set_holding("QQQ", 20_000_000, "100.00");
    h.past_first_reconcile_grace();
    let report = h.check(CheckKind::Regular).await;
    assert_eq!(report.reconcile_ok, Some(true));
    assert_eq!(report.codes, [Code::SnapshotInconsistent]);
    assert_eq!(h.count("PLAN_PROPOSED"), 0);
}

/// The folder of a service without a broker.
fn service_folder(name: &str) -> PathBuf {
    let dir = tempdir(name);
    std::fs::write(
        dir.join("settings.json"),
        r#"{"origin":"https://pbl.example.ts.net","rpId":"pbl.example.ts.net","bind":"127.0.0.1:0"}"#,
    )
    .unwrap();
    create_ledger(&dir, T0);
    dir
}

async fn serve(
    dir: &Path,
    clock: &Arc<ManualGwClock>,
    keys: MemoryKeyStore,
    broker_factory: Option<BrokerFactory>,
) -> Running {
    let keys = Arc::new(keys);
    let mut tries = 0;
    loop {
        let started = run::start(Options {
            dir: dir.to_path_buf(),
            keys: keys.clone(),
            clock: clock.clone(),
            broker_factory: broker_factory.clone(),
            sockets: handed_socket(),
        })
        .await;
        match started {
            Ok(r) => return r,
            // a service that just stopped lets go of its locks a moment later
            Err(e) => assert!(tries < 40, "{e}"),
        }
        tries += 1;
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

async fn first_beat(r: &Running) {
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while r.gw.sched.lock().unwrap().last_attempt.is_none() {
        assert!(std::time::Instant::now() < deadline, "first beat timed out");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// The case of the issue: the halt is in memory, the clock is 10 s back when the service stops, and the last write is refused.
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_halt_is_in_force_after_a_stop_that_could_not_write_it() {
    let dir = service_folder("hs");
    let clock = Arc::new(ManualGwClock::new(T0));
    let running = serve(&dir, &clock, MemoryKeyStore::default(), None).await;
    first_beat(&running).await;
    clock.advance(-BACK);
    running
        .gw
        .core
        .lock()
        .unwrap()
        .hold_back_halts(&[Code::IpNotAllowed]);
    running.shutdown().await;

    let running = serve(&dir, &clock, MemoryKeyStore::default(), None).await;

    let codes = running.gw.core.lock().unwrap().all_halt_codes();
    assert!(codes.contains(&Code::IpNotAllowed), "{codes:?}");
    assert_eq!(running.gw.reads_stopped(), Some(Code::IpNotAllowed));
    running.stop();
}

/// The stop gives a check ten seconds. The one that takes longer raises its halt after the stop has written what it had.
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_of_a_check_that_outlasts_the_stop_is_in_force_after_it() {
    let server = pbl_toss_fake::start(Scenario::baseline_fixed(T0)).await;
    let base = server.base_url();
    let ctl = server.control();
    let factory: BrokerFactory = Arc::new(move |id, secret, lock, account| {
        let cfg = pbl_toss::Config::new(&base, HostPolicy::loopback_http_for_tests())
            .map_err(|_| "config")?;
        let creds = ClientCredentials::new(Secret::new(id), Secret::new(secret));
        let client = TossClient::new(cfg, creds, lock, Arc::new(ManualClock::new()));
        let client = Arc::new(client.map_err(|_| "config")?);
        let api: Arc<dyn pbl_toss::ReadApi + Send + Sync> = client.clone();
        Ok((
            Arc::new(Broker::new(api, account)),
            Arc::new(TossTokenControl(client)) as _,
        ))
    });
    let dir = service_folder("hl");
    let clock = Arc::new(ManualGwClock::new(T0));
    let (reading, at_the_read) = mpsc::channel();
    let (go_on, may_go_on) = mpsc::channel::<()>();
    let (may_go_on, back) = (std::sync::Mutex::new(may_go_on), clock.clone());
    ctl.add_fault(Fault::ip_not_allowed().on_path("/api/v1/accounts"));
    ctl.add_hook("/api/v1/accounts", 1, false, move |_| {
        reading.send(()).unwrap();
        let _ = may_go_on.lock().unwrap().recv();
        back.advance(-BACK);
    });
    let keys = MemoryKeyStore::default();
    pbl_gateway::keys::KeyStore::save_toss(
        &keys,
        pbl_toss_fake::FAKE_CLIENT_ID,
        pbl_toss_fake::FAKE_CLIENT_SECRET,
    )
    .unwrap();
    let running = serve(&dir, &clock, keys, Some(factory)).await;
    let gw = running.gw.clone();
    let slow = {
        let gw = gw.clone();
        tokio::task::spawn_blocking(move || gw.run_check(CheckKind::Regular))
    };
    tokio::task::spawn_blocking(move || at_the_read.recv().unwrap())
        .await
        .unwrap();

    running.shutdown().await;
    assert_eq!(on_disk(&dir), None);
    go_on.send(()).unwrap();
    slow.await.unwrap();
    drop(gw);

    let running = serve(&dir, &clock, MemoryKeyStore::default(), None).await;
    assert_eq!(running.gw.reads_stopped(), Some(Code::IpNotAllowed));
    running.stop();
}

// ---------------------------------------------------------------------------------------------------------------
// the ledger takes the halt

/// Once the ledger has the halt the file goes, the owner is told once (H6), and a resume is for good.
#[tokio::test(flavor = "multi_thread")]
async fn a_restored_halt_is_written_announced_once_and_lifted_by_one_resume() {
    let h = idle().await;
    a_refused_ip_halt(&h).await;
    let h = h.restart();
    h.a_holiday();
    h.advance(BACK);

    h.gw.announce_halt_left_by_the_stop();
    for _ in 0..3 {
        h.gw.tick();
        h.advance(15_000);
    }

    assert_eq!(h.count("HALT"), 1);
    assert_eq!(left(&h.dir), [] as [&str; 0]);
    assert_eq!(h.push.kinds(), [Kind::Attention]);
    let both = vec![Code::IpNotAllowed, Code::ClockSkew];
    assert_eq!(sorted(h.halt_codes()), both);

    h.past_first_reconcile_grace();
    resume(&h, both).await;
    let h = h.restart();
    assert_eq!(h.halt_codes(), []);
    assert_eq!(left(&h.dir), [] as [&str; 0]);
}

/// The process died after the commit and before the file was removed. The ledger remembers the halt (H1): it is not recorded or
/// announced again, and the next write takes the file away.
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_that_the_ledger_has_already_is_not_recorded_again() {
    let h = idle().await;
    refuse_a_write(&mut h.gw.core.lock().unwrap());
    let kept = std::fs::read(h.dir.join(HELD_HALTS)).unwrap();
    h.gw.tick();
    assert_eq!(left(&h.dir), [] as [&str; 0]);
    std::fs::write(h.dir.join(HELD_HALTS), kept).unwrap();

    let h = h.restart();
    h.a_holiday();
    h.gw.announce_halt_left_by_the_stop();
    h.advance(7 * 3_600_000); // past the 6 h of N4
    h.gw.tick();
    assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
    write_config(&h.gw, &mut h.gw.core.lock().unwrap());

    assert_eq!(h.count("HALT"), 1);
    assert_eq!(h.push.kinds(), [Kind::Attention]);
    h.gw.tick();
    assert_eq!(left(&h.dir), [] as [&str; 0]);
}

/// A write that reported a failure is not a reason to forget: the file stays until a later write succeeds.
#[tokio::test(flavor = "multi_thread")]
async fn the_file_stays_while_the_write_of_the_halt_reports_a_failure() {
    let h = idle().await;
    std::fs::create_dir(h.dir.join("ledger.anchor.tmp")).unwrap();
    refuse_a_write(&mut h.gw.core.lock().unwrap());
    h.gw.tick();
    assert_eq!(h.count("HALT"), 1);
    assert_eq!(memory(&h), []);
    assert_eq!(on_disk(&h.dir), Some(text("LEDGER_WRITE_FAILED")));

    std::fs::remove_dir(h.dir.join("ledger.anchor.tmp")).unwrap();
    write_config(&h.gw, &mut h.gw.core.lock().unwrap());
    assert_eq!(left(&h.dir), [] as [&str; 0]);
    assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
}

/// The same for a halt that a check records itself. The anchor is behind, so the ledger can lose the event unseen (L5); the file
/// still has the code, and with it the stop of the reads (H3).
#[tokio::test(flavor = "multi_thread")]
async fn a_recorded_halt_whose_write_reports_a_failure_is_in_the_file_too() {
    let h = idle().await;
    let names = ["ledger.db", "ledger.db-wal"];
    let before = names.map(|n| std::fs::read(h.dir.join(n)).unwrap());
    std::fs::create_dir(h.dir.join("ledger.anchor.tmp")).unwrap();
    h.ctl
        .add_fault(Fault::ip_not_allowed().on_path("/api/v1/accounts"));
    h.check(CheckKind::Regular).await;
    assert_eq!(h.count("HALT"), 1);
    assert_eq!(
        on_disk(&h.dir),
        Some(text("IP_NOT_ALLOWED,LEDGER_WRITE_FAILED"))
    );

    let dir = h.dir.clone();
    drop(h);
    for (name, bytes) in names.iter().zip(before) {
        std::fs::write(dir.join(name), bytes).unwrap();
    }
    let core = Core::open(&dir).unwrap();
    assert_eq!(
        core.all_halt_codes(),
        [Code::IpNotAllowed, Code::LedgerWriteFailed]
    );
}

/// Orders are not in the file, so a halt that names them is left to the ledger and the file stays one that can be read.
#[tokio::test(flavor = "multi_thread")]
async fn a_recorded_halt_that_names_orders_is_not_in_the_file() {
    let h = idle().await;
    std::fs::create_dir(h.dir.join("ledger.anchor.tmp")).unwrap();
    let halt = Event::Halt(Halt {
        codes: vec![Code::UnknownOrder],
        by: HaltBy::System,
        order_ids: Some(vec!["synthetic-order-1".into()]),
    });
    let now = h.clock.now();
    assert!(h.gw.core.lock().unwrap().commit(now, &halt).is_err());
    assert_eq!(on_disk(&h.dir), Some(text("LEDGER_WRITE_FAILED")));
}

// ---------------------------------------------------------------------------------------------------------------
// a file that is not one of ours, or that cannot be read

fn damage(name: &str, path: &Path) {
    match name {
        "a folder" => std::fs::create_dir(path).unwrap(),
        "not readable" => {
            std::fs::write(path, text("CLOCK_SKEW")).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o000)).unwrap();
        }
        "a link" => std::os::unix::fs::symlink("nowhere", path).unwrap(),
        "empty" => std::fs::write(path, "").unwrap(),
        "not text" => std::fs::write(path, [0xff, 0xfe, 0x00]).unwrap(),
        "too long" => std::fs::write(path, text(&"CLOCK_SKEW,".repeat(5_000))).unwrap(),
        "cut short" => std::fs::write(path, "pbl-held-halts v1\nCLOCK_SKEW").unwrap(),
        "another version" => std::fs::write(path, "pbl-held-halts v2\nCLOCK_SKEW\n").unwrap(),
        "no code" => std::fs::write(path, text("")).unwrap(),
        "an unknown code" => std::fs::write(path, text("CLOCK_SKEW,NOT_A_CODE")).unwrap(),
        "not a halt" => std::fs::write(path, text("RATE_LIMITED")).unwrap(),
        // a halt that is lifted order by order (L8, O10): without its orders nothing could lift it
        "a halt that names orders" => std::fs::write(path, text("UNKNOWN_ORDER")).unwrap(),
        other => panic!("{other}"),
    }
}

/// It opens halted and leaves the file as it is; the halt is lifted with the same resume as any other, and the file is kept under
/// another name, so that it does not halt the next start again.
#[tokio::test(flavor = "multi_thread")]
async fn a_damaged_file_opens_halted_and_is_put_aside_once_the_ledger_has_the_halt() {
    for name in [
        "a folder",
        "not readable",
        "a link",
        "empty",
        "not text",
        "too long",
        "cut short",
        "another version",
        "no code",
        "an unknown code",
        "not a halt",
        "a halt that names orders",
    ] {
        let h = idle().await;
        damage(name, &h.dir.join(HELD_HALTS));
        std::fs::create_dir(h.dir.join("ledger.halts.broken-1")).unwrap(); // an older one, which must survive

        let before = left(&h.dir);
        let h = h.restart();
        assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed], "{name}");
        // a write of the start that is not the halt leaves the file alone
        write_config(&h.gw, &mut h.gw.core.lock().unwrap());
        assert_eq!(left(&h.dir), before, "{name}");
        h.a_holiday();
        h.gw.tick();
        assert_eq!(h.count("HALT"), 1, "{name}");
        assert_eq!(h.push.kinds(), [Kind::Attention], "{name}");
        assert_eq!(
            left(&h.dir),
            ["ledger.halts.broken-1", "ledger.halts.broken-2"],
            "{name}"
        );

        h.past_first_reconcile_grace();
        resume(&h, vec![Code::LedgerWriteFailed]).await;
        assert_eq!(h.restart().halt_codes(), [], "{name}");
    }
}

/// A new halt that says more than the damaged file stands for is kept beside it: the damaged one is put aside, not written over.
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_raised_beside_a_damaged_file_is_kept_too() {
    let h = idle().await;
    std::fs::write(h.dir.join(HELD_HALTS), "damaged").unwrap();
    let h = h.restart();
    refuse_a_write(&mut h.gw.core.lock().unwrap());
    assert_eq!(on_disk(&h.dir), Some("damaged".into()));

    h.gw.core
        .lock()
        .unwrap()
        .hold_back_halts(&[Code::AuthInvalid]);

    let aside = std::fs::read_to_string(h.dir.join("ledger.halts.broken-1")).unwrap();
    assert_eq!(aside, "damaged");
    assert_eq!(
        on_disk(&h.dir),
        Some(text("AUTH_INVALID,LEDGER_WRITE_FAILED"))
    );
    let h = h.restart();
    assert_eq!(h.gw.reads_stopped(), Some(Code::AuthInvalid));
}

/// The folder cannot be synced while the damaged file is replaced, and the process is killed before the next try.
#[tokio::test(flavor = "multi_thread")]
async fn a_damaged_file_is_replaced_before_the_folder_is_synced() {
    let h = idle().await;
    std::fs::write(h.dir.join(HELD_HALTS), "damaged").unwrap();
    let h = h.restart();
    let mode = |m| std::fs::set_permissions(&h.dir, std::fs::Permissions::from_mode(m)).unwrap();
    mode(0o300); // names can be changed, the folder itself cannot be opened
    h.gw.core
        .lock()
        .unwrap()
        .hold_back_halts(&[Code::AuthInvalid]);
    mode(0o700);
    let both = vec![Code::AuthInvalid, Code::LedgerWriteFailed];
    assert_eq!(sorted(h.restart().halt_codes()), both);
}

/// Fails a chosen number of renames onto the held-halts file on the thread that asks for it. The definition here is the one that the
/// whole test binary links to.
mod rename_fault {
    use std::cell::Cell;
    use std::ffi::{CStr, c_char, c_int};

    thread_local! {
        static LEFT: Cell<u32> = const { Cell::new(0) };
    }

    #[cfg(target_os = "macos")]
    const AT_FDCWD: c_int = -2;
    #[cfg(not(target_os = "macos"))]
    const AT_FDCWD: c_int = -100;

    unsafe extern "C" {
        fn renameat(
            from_dir: c_int,
            from: *const c_char,
            to_dir: c_int,
            to: *const c_char,
        ) -> c_int;
    }

    #[unsafe(no_mangle)]
    unsafe extern "C" fn rename(from: *const c_char, to: *const c_char) -> c_int {
        let onto_the_file = unsafe { CStr::from_ptr(to) }
            .to_bytes()
            .ends_with(b"/ledger.halts");
        let to = if onto_the_file && LEFT.get() > 0 {
            LEFT.set(LEFT.get() - 1);
            c"/dev/null/not-a-folder".as_ptr() // the system refuses it, with an error of its own
        } else {
            to
        };
        unsafe { renameat(AT_FDCWD, from, AT_FDCWD, to) }
    }

    /// Panics when `f` made fewer such renames.
    pub fn with<T>(renames: u32, f: impl FnOnce() -> T) -> T {
        LEFT.set(renames);
        let out = f();
        assert_eq!(LEFT.replace(0), 0, "renames that were not made");
        out
    }
}

/// The new file cannot take the place of the damaged one, and that one cannot be put back: no file is left. A resume asks whether the
/// file says its halts (#118), so the next try writes one, also for the code that the damaged file stood for.
#[test]
fn a_damaged_file_that_could_not_be_put_back_is_replaced_by_the_next_try() {
    let dir = tempdir("lost");
    std::fs::write(dir.join(HELD_HALTS), "damaged").unwrap();
    let (mut held, found) = HeldHalts::open(&dir);
    assert_eq!(found, Found::Damaged);
    let more = BTreeSet::from([Code::AuthInvalid, Code::LedgerWriteFailed]);
    assert!(!rename_fault::with(2, || held.keep(&more)));
    assert_eq!(on_disk(&dir), None);

    assert!(held.keep(&BTreeSet::from([Code::LedgerWriteFailed])));

    assert_eq!(on_disk(&dir), Some(text("LEDGER_WRITE_FAILED")));
    let aside = std::fs::read_to_string(dir.join("ledger.halts.broken-1")).unwrap();
    assert_eq!(aside, "damaged");
}

/// Looking for a free name fails (the folder cannot be searched): the attempt ends, since it runs under the state lock.
#[test]
fn putting_a_damaged_file_aside_gives_up_when_the_folder_fails() {
    let dir = tempdir("aside");
    std::fs::write(dir.join(HELD_HALTS), "damaged").unwrap();
    let (mut held, found) = HeldHalts::open(&dir);
    assert_eq!(found, Found::Damaged);
    let mode = |m| std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(m)).unwrap();
    mode(0o600);
    let (done, over) = mpsc::channel();
    std::thread::spawn(move || {
        held.keep(&BTreeSet::new());
        let _ = done.send(held);
    });
    let held = over.recv_timeout(Duration::from_secs(10));
    mode(0o700);
    held.expect("it gives up").keep(&BTreeSet::new());
    assert_eq!(left(&dir), ["ledger.halts.broken-1"]);
}

/// `LEDGER_CHAIN_BROKEN` cannot be resumed (section 8.14); the owner would have to archive the ledger. The start has just verified
/// the whole chain and its anchor, so it stays halted with a code that a resume lifts.
#[tokio::test(flavor = "multi_thread")]
async fn a_held_chain_failure_does_not_condemn_a_ledger_that_verifies() {
    for code in ["LEDGER_CHAIN_BROKEN", "LEDGER_ANCHOR_MISMATCH"] {
        let h = idle().await;
        std::fs::write(h.dir.join(HELD_HALTS), text(code)).unwrap();
        let h = h.restart();
        assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
        h.gw.tick();
        h.past_first_reconcile_grace();
        resume(&h, vec![Code::LedgerWriteFailed]).await;
        assert_eq!(h.restart().halt_codes(), []);
    }
}

/// The code in the file is compared with the ledger as it is: one that the ledger has in force adds no other halt.
#[tokio::test(flavor = "multi_thread")]
async fn a_chain_failure_that_the_ledger_has_already_is_not_recorded_as_another() {
    let h = idle().await;
    let halt = Event::Halt(Halt {
        codes: vec![Code::LedgerChainBroken],
        by: HaltBy::System,
        order_ids: None,
    });
    let now = h.clock.now();
    h.gw.core.lock().unwrap().commit(now, &halt).unwrap();
    std::fs::write(h.dir.join(HELD_HALTS), text("LEDGER_CHAIN_BROKEN")).unwrap();
    let h = h.restart();
    h.a_holiday();
    h.gw.tick();
    assert_eq!(h.halt_codes(), [Code::LedgerChainBroken]);
    assert_eq!(h.count("HALT"), 1);
}

// ---------------------------------------------------------------------------------------------------------------
// the file itself fails

/// The disk refuses the file as well: the halt stays in force in memory and every beat tries again.
#[tokio::test(flavor = "multi_thread")]
async fn a_file_that_cannot_be_written_lifts_nothing_and_is_tried_again() {
    let h = idle().await;
    std::fs::create_dir(h.dir.join(TMP)).unwrap();
    a_refused_ip_halt(&h).await;
    let both = vec![Code::IpNotAllowed, Code::ClockSkew];
    for _ in 0..2 {
        h.gw.tick();
        assert_eq!(sorted(h.halt_codes()), both);
        assert_eq!(on_disk(&h.dir), None);
    }

    std::fs::remove_dir(h.dir.join(TMP)).unwrap();
    h.gw.tick(); // the clock is still behind, so the ledger refuses the halt
    assert_eq!(sorted(memory(&h)), both);
    assert_eq!(sorted(h.restart().halt_codes()), both);
}

/// A file that cannot be removed halts once more at the next start, never less.
#[tokio::test(flavor = "multi_thread")]
async fn a_file_that_cannot_be_removed_is_tried_again() {
    let h = idle().await;
    refuse_a_write(&mut h.gw.core.lock().unwrap());
    // the file cannot be unlinked as a file any more
    std::fs::remove_file(h.dir.join(HELD_HALTS)).unwrap();
    std::fs::create_dir(h.dir.join(HELD_HALTS)).unwrap();
    h.gw.tick();
    assert_eq!(h.count("HALT"), 1);
    assert_eq!(left(&h.dir), [HELD_HALTS]);

    std::fs::remove_dir(h.dir.join(HELD_HALTS)).unwrap();
    std::fs::write(h.dir.join(HELD_HALTS), text("LEDGER_WRITE_FAILED")).unwrap();
    h.gw.tick();
    assert_eq!(left(&h.dir), [] as [&str; 0]);
}

// ---------------------------------------------------------------------------------------------------------------
// everything is well

/// Halts that the ledger takes, checks and a restart leave no trace of the file, and the events are what they were. A resume uses it
/// while it writes (#118) and leaves none.
#[tokio::test(flavor = "multi_thread")]
async fn no_file_is_made_while_the_ledger_takes_every_write() {
    let h = idle().await;
    // a write of the file begins by removing this one, so it also shows a file that was made and removed again
    std::fs::write(h.dir.join(TMP), "untouched").unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Regular).await;
    h.gw.owner_halt(HaltBy::OwnerMac).unwrap();
    {
        let mut core = h.gw.core.lock().unwrap();
        let halt = Halt {
            codes: vec![Code::ClockSkew],
            by: HaltBy::System,
            order_ids: None,
        };
        core.commit(h.clock.now(), &Event::Halt(halt)).unwrap();
    }
    h.gw.tick();
    assert_eq!(left(&h.dir), [TMP]);
    let before = h.kinds();
    let h = h.restart();
    h.a_holiday();
    h.gw.tick();
    assert_eq!(h.kinds(), before);
    h.advance(60_000);
    resume(&h, vec![Code::OwnerHalt, Code::ClockSkew]).await;
    assert_eq!(left(&h.dir), [] as [&str; 0]);
    assert_eq!(h.restart().halt_codes(), []);
}
