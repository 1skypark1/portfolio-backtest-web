//! Issue #110: what the gateway writes on its own (a check that could not read, a halt that the ledger could not take earlier) is
//! recorded at the time it got the state lock. With a time from before the wait, the ledger takes it for a clock that ran back once
//! another event is more than 5 s later (L6). A clock that really ran back still halts.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, Halt, HaltBy, NotifySent, SessionsRevoked};
use pbl_account::time::Millis;
use pbl_gateway::clock::ManualGwClock;
use pbl_gateway::core::Core;
use pbl_gateway::engine::Gateway;
use pbl_gateway::keys::MemoryKeyStore;
use pbl_gateway::run::{self, Options, Running};
use pbl_gateway::schedule::CheckKind;
use pbl_notify::Kind;
use pbl_toss_fake::{Fault, Scenario};
use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};
use std::time::Duration;

/// Over the 5 s by which the ledger lets a time run back.
const WAIT: i64 = 10_000;
/// One read of each step of a check, as the path and its how-manieth request: the token, the observation, the order lists and the
/// holdings again.
const READS: [(&str, u32); 4] = [
    ("/oauth2/token", 1),
    ("/api/v1/accounts", 1),
    ("/api/v1/orders", 3),
    ("/api/v1/holdings", 3),
];

fn fixed() -> Scenario {
    Scenario::baseline_fixed(T0)
}

/// The events since `before`, each with its time.
fn written_since(h: &Harness, before: usize) -> Vec<(String, i64)> {
    let events = h.events().split_off(before);
    events
        .iter()
        .map(|(_, at, e)| (e.kind().to_string(), at.0))
        .collect()
}

/// This read of the next check fails, and the check has to wait for the state lock before it can record that: meanwhile `WAIT`
/// passes and an event of that later time is written.
fn fail_and_hold_up(h: &Harness, (path, nth): (&str, u32), fault: Fault) {
    h.ctl.add_fault(fault.on_path(path).skip(nth - 1));
    let (gw, clock) = (h.gw.clone(), h.clock.clone());
    h.ctl.add_hook(path, u64::from(nth), false, move |_| {
        let (gw, clock) = (gw.clone(), clock.clone());
        let (locked, has_lock) = mpsc::channel();
        std::thread::spawn(move || {
            let mut core = gw.core.lock().unwrap();
            locked.send(()).unwrap();
            // time for the check to reach the lock; a slower one can only make a test weaker, never fail it
            std::thread::sleep(Duration::from_millis(300));
            clock.advance(WAIT);
            write_config(&gw, &mut core);
        });
        // the failed answer goes out once the lock is taken
        has_lock.recv().unwrap();
    });
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_read_is_recorded_after_the_wait() {
    for read in READS {
        for (fault, code, kinds) in [
            (
                Fault::ip_not_allowed(),
                Code::IpNotAllowed,
                ["CONFIG_SET", "HALT", "NOTIFY_SENT"],
            ),
            (
                Fault::unknown_4xx(),
                Code::UnclassifiedResponse,
                ["CONFIG_SET", "ERROR", "CHECK"],
            ),
        ] {
            let h = start(fixed()).await;
            let before = h.events().len();
            fail_and_hold_up(&h, read, fault);

            let report = h.check(CheckKind::Regular).await;

            let at = T0 + WAIT;
            let expected = kinds.map(|k| (k.to_string(), at));
            assert_eq!(written_since(&h, before), expected, "{read:?} {report:?}");
            let halts = code.stops_reads().then_some(code);
            assert_eq!(h.halt_codes(), Vec::from_iter(halts), "{read:?}");
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// a halt that the ledger could not take when it was raised

/// The first millisecond the ledger cannot hold (year 10000): any write at this time is refused before anything is written.
const BEYOND_LEDGER: Millis = Millis(253_402_300_800_000);

/// A write that the ledger refused: its halt is held back in memory. The ledger takes writes again.
fn hold_back_a_halt(core: &mut Core) {
    let refused = core.commit(BEYOND_LEDGER, &Event::SessionsRevoked(SessionsRevoked {}));
    assert!(refused.is_err());
    assert_eq!(core.memory_halt_codes(), vec![Code::LedgerWriteFailed]);
}

/// The held-back halt is in the ledger at this time, and nothing is held back any more.
fn halt_written_at(gw: &Gateway, ms: i64) {
    let core = gw.core.lock().unwrap();
    let events = core.log_events(0, 10_000).unwrap();
    let halts: Vec<_> = events
        .iter()
        .filter_map(|(_, at, e)| match e {
            Event::Halt(halt) => Some((halt.codes.clone(), at.0)),
            _ => None,
        })
        .collect();
    assert_eq!(halts, [(vec![Code::LedgerWriteFailed], ms)]);
    assert_eq!(core.memory_halt_codes(), vec![]);
    assert_eq!(core.all_halt_codes(), vec![Code::LedgerWriteFailed]);
}

/// No check is due, so nothing but the beat itself can write the halt.
#[tokio::test(flavor = "multi_thread")]
async fn a_beat_that_waited_writes_the_held_back_halt() {
    let h = start(fixed()).await;
    h.a_holiday();
    hold_back_a_halt(&mut h.gw.core.lock().unwrap());

    let ran = h.held_up(WAIT, || h.gw.tick());

    assert_eq!(ran, None);
    halt_written_at(&h.gw, T0 + WAIT);
    assert_eq!(h.push.kinds(), vec![Kind::Attention]);
}

/// The check writes it first, before its reads.
#[tokio::test(flavor = "multi_thread")]
async fn a_check_that_waited_writes_the_held_back_halt_before_it_reads() {
    let h = start(fixed()).await;
    hold_back_a_halt(&mut h.gw.core.lock().unwrap());
    let before = h.events().len();

    let report = h.held_up(WAIT, || h.gw.run_check(CheckKind::Probe));

    halt_written_at(&h.gw, T0 + WAIT);
    let kinds = h.kinds().split_off(before);
    assert_eq!(
        kinds[..4],
        ["CONFIG_SET", "HALT", "NOTIFY_SENT", "SNAPSHOT"],
        "{report:?}"
    );
    assert_eq!(h.push.kinds(), vec![Kind::Attention]);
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

async fn serve(dir: &Path, clock: &Arc<ManualGwClock>) -> Result<Running, Code> {
    run::start(Options {
        dir: dir.to_path_buf(),
        keys: Arc::new(MemoryKeyStore::default()),
        clock: clock.clone(),
        broker_factory: None,
        sockets: handed_socket(),
    })
    .await
}

/// The last chance of a held-back halt: what is not written here is lost with the process.
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_that_waited_writes_the_held_back_halt() {
    let dir = service_folder("stop");
    let clock = Arc::new(ManualGwClock::new(T0));
    let running = serve(&dir, &clock).await.unwrap();
    let gw = running.gw.clone();
    // the first beat is over once it has noted its check (there is no broker); the next one is 15 s away
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while gw.sched.lock().unwrap().last_attempt.is_none() {
        assert!(std::time::Instant::now() < deadline, "first beat timed out");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let stopped = {
        let mut core = gw.core.lock().unwrap();
        hold_back_a_halt(&mut core);
        let stopped = tokio::spawn(running.shutdown());
        // time for the stop to reach the lock; a slower one can only make the test weaker, never fail it
        std::thread::sleep(Duration::from_millis(300));
        clock.advance(WAIT);
        write_config(&gw, &mut core);
        stopped
    };
    stopped.await.unwrap();

    halt_written_at(&gw, T0 + WAIT);
}

/// H6: the check that writes the halt announces it, also when it goes no further: the reads are stopped (H3), or there is no broker.
#[tokio::test(flavor = "multi_thread")]
async fn a_check_that_makes_no_read_announces_the_halt_it_wrote() {
    for reads_stopped in [true, false] {
        let h = start(fixed()).await;
        if reads_stopped {
            let halt = Halt {
                codes: vec![Code::IpNotAllowed],
                by: HaltBy::System,
                order_ids: None,
            };
            let mut core = h.gw.core.lock().unwrap();
            core.commit(Millis(T0), &Event::Halt(halt)).unwrap();
        } else {
            *h.gw.broker.write().unwrap() = None;
        }
        hold_back_a_halt(&mut h.gw.core.lock().unwrap());

        assert!(h.check(CheckKind::Regular).await.skipped);

        assert_eq!(h.count("NOTIFY_SENT"), 1);
        assert_eq!(h.push.kinds(), vec![Kind::Attention], "{reads_stopped}");
    }
}

// ---------------------------------------------------------------------------------------------------------------
// a clock that really ran back (L6)

/// The clock goes back during the read that fails: the failure is not recorded, and the gateway halts.
#[tokio::test(flavor = "multi_thread")]
async fn a_clock_that_goes_back_during_a_failed_read_still_halts() {
    let h = start(fixed()).await;
    let before = h.events().len();
    h.ctl.add_fault(Fault::unknown_4xx().on_path(READS[1].0));
    let clock = h.clock.clone();
    h.ctl
        .add_hook(READS[1].0, 1, false, move |_| clock.advance(-WAIT));

    h.check(CheckKind::Regular).await;

    assert_eq!(h.halt_codes(), vec![Code::ClockSkew]);
    assert_eq!(h.events().len(), before);
}

/// While the clock is behind, a held-back halt stays in force in memory. It is written once the clock is right again.
#[tokio::test(flavor = "multi_thread")]
async fn a_held_back_halt_stays_in_force_until_the_clock_is_right() {
    let h = start(fixed()).await;
    h.a_holiday();
    hold_back_a_halt(&mut h.gw.core.lock().unwrap());
    let before = h.events().len();

    h.clock.advance(-WAIT);
    h.gw.tick();
    assert_eq!(h.halt_codes(), vec![Code::LedgerWriteFailed]);
    h.check(CheckKind::Probe).await;
    assert_eq!(
        h.halt_codes(),
        vec![Code::ClockSkew, Code::LedgerWriteFailed]
    );
    assert_eq!(h.events().len(), before);

    h.clock.advance(WAIT);
    h.gw.tick();
    assert_eq!(h.count("HALT"), 1);
    assert!(h.gw.core.lock().unwrap().memory_halt_codes().is_empty());
    assert_eq!(
        h.halt_codes(),
        vec![Code::ClockSkew, Code::LedgerWriteFailed]
    );
}

/// The ledger refuses the record of a read that failed with a halt. The halt is held back like the ledger's own: the reads stop
/// (H3) at once, and the beat writes both once the ledger takes writes again.
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_of_a_failed_read_that_the_ledger_refuses_is_held_back_too() {
    let h = start(fixed()).await;
    h.a_holiday();
    let before = h.events().len();
    h.ctl.add_fault(Fault::ip_not_allowed().on_path(READS[1].0));
    let clock = h.clock.clone();
    h.ctl
        .add_hook(READS[1].0, 1, false, move |_| clock.advance(-WAIT));
    let both = vec![Code::IpNotAllowed, Code::ClockSkew];

    h.check(CheckKind::Regular).await;

    assert_eq!(sorted(h.halt_codes()), sorted(both.clone()));
    assert_eq!(h.gw.reads_stopped(), Some(Code::IpNotAllowed));
    assert_eq!(h.events().len(), before);
    h.ctl.clear_faults();
    let seen = h.ctl.requests().len();
    assert!(h.check(CheckKind::Regular).await.skipped);
    assert_eq!(h.ctl.requests().len(), seen);

    h.clock.advance(WAIT);
    h.gw.tick();
    assert_eq!(h.kinds().split_off(before), ["HALT", "NOTIFY_SENT"]);
    assert!(h.gw.core.lock().unwrap().memory_halt_codes().is_empty());
    assert_eq!(h.push.kinds(), vec![Kind::Attention]);
    let h = h.restart();
    assert_eq!(sorted(h.halt_codes()), sorted(both));
    assert_eq!(h.gw.reads_stopped(), Some(Code::IpNotAllowed));
}

fn kinds_in(gw: &Gateway) -> Vec<String> {
    let events = gw.core.lock().unwrap().log_events(0, 10_000).unwrap();
    events
        .iter()
        .map(|(_, _, e)| e.kind().to_string())
        .collect()
}

/// H6: a stop does not wait for a push service, so the next start announces the halt that the stop wrote.
#[tokio::test(flavor = "multi_thread")]
async fn the_next_start_announces_the_halt_that_a_stop_wrote() {
    let dir = service_folder("next");
    let clock = Arc::new(ManualGwClock::new(T0));
    let running = serve(&dir, &clock).await.unwrap();
    let gw = running.gw.clone();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while gw.sched.lock().unwrap().last_attempt.is_none() {
        assert!(std::time::Instant::now() < deadline, "first beat timed out");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    hold_back_a_halt(&mut gw.core.lock().unwrap());
    running.shutdown().await;
    assert_eq!(kinds_in(&gw).pop().unwrap(), "HALT");
    drop(gw);

    let mut tries = 0;
    let running = loop {
        match serve(&dir, &clock).await {
            Ok(r) => break r,
            // the stopped service lets go of its locks a moment later
            Err(e) => assert!(tries < 40, "{e}"),
        }
        tries += 1;
        tokio::time::sleep(Duration::from_millis(100)).await;
    };

    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while running.gw.sched.lock().unwrap().last_attempt.is_none() {
        assert!(std::time::Instant::now() < deadline, "first beat timed out");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let kinds = kinds_in(&running.gw);
    let halt = kinds.iter().position(|k| *k == "HALT").unwrap();
    assert!(
        kinds[halt..].iter().any(|k| k == "NOTIFY_SENT"),
        "{kinds:?}"
    );
    running.stop();
}

/// Only a system halt that nobody was told of is announced, and once. Returns what the starts sent.
async fn announced_by_starts(by: HaltBy, told_before: bool, starts: usize) -> Vec<Kind> {
    let mut h = start(fixed()).await;
    {
        let mut core = h.gw.core.lock().unwrap();
        let halt = Halt {
            codes: vec![Code::LedgerWriteFailed],
            by,
            order_ids: None,
        };
        core.commit(Millis(T0), &Event::Halt(halt)).unwrap();
        if told_before {
            let k = Kind::Attention.key().to_string();
            core.commit(Millis(T0), &Event::NotifySent(NotifySent { k }))
                .unwrap();
        }
    }
    for _ in 0..starts {
        h.advance(7 * 3_600_000); // past the 6 h of N4
        h = h.restart();
        h.gw.announce_halt_left_by_the_stop();
    }
    h.push.kinds()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_announces_a_system_halt_that_nobody_was_told_of_once() {
    let told = [Kind::Attention];
    assert_eq!(announced_by_starts(HaltBy::System, false, 2).await, told);
    assert_eq!(announced_by_starts(HaltBy::System, true, 1).await, []);
    assert_eq!(announced_by_starts(HaltBy::OwnerMac, false, 1).await, []);
}
