//! Issue #109: the owner's halt wins over a resume that is under way. A halt that was answered with success is in force
//! afterwards, whatever the resume was doing when it came: the resume is refused, or it was committed first and the halt is a new
//! event after it.

mod common;

use common::*;
use pbl_account::admin::{Request, Response};
use pbl_account::code::Code;
use pbl_account::event::HaltBy;
use pbl_account::time::Millis;
use pbl_gateway::admin::{self, Admin, KeyHandler};
use pbl_gateway::broker::ReadFail;
use pbl_gateway::clock::{GwClock, ManualGwClock};
use pbl_gateway::engine::{CheckReport, Gateway, TokenControl};
use pbl_gateway::ops::Refusal;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::scenarios::f02_stage;
use pbl_toss_fake::{Control, Scenario};
use std::sync::{Arc, Mutex, Weak};
use std::thread::JoinHandle;

type HaltThread = JoinHandle<Result<(), Refusal>>;

/// Halted by the owner, with a clean reconcile before it.
async fn halt_after_a_check(h: &Harness) {
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    h.advance(1_000);
    h.gw.owner_halt(HaltBy::OwnerMac).unwrap();
    h.advance(1_000);
}

/// Halted by the owner and started again, so that the resume begins with a token request.
async fn halted() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    halt_after_a_check(&h).await;
    let h = h.restart();
    h.ctl.reset_counts();
    h
}

async fn resume(h: &Harness) -> Result<CheckReport, Refusal> {
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || gw.resume(&[Code::OwnerHalt], false))
        .await
        .unwrap()
}

/// Runs the cases of one test at the same time, as each has its own gateway and broker, and returns what they found.
async fn side_by_side<T: Send + 'static>(
    cases: impl Iterator<Item = impl Future<Output = T> + Send + 'static>,
) -> Vec<T> {
    cases.collect::<tokio::task::JoinSet<T>>().join_all().await
}

fn halted_meanwhile() -> Refusal {
    Refusal {
        code: Some(Code::OwnerHalt),
        reason: "halted-meanwhile",
    }
}

/// The halt comes while the broker answers one request of the resume, for every request that a resume makes.
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_during_any_read_of_a_resume_refuses_it() {
    let h = halted().await;
    resume(&h).await.unwrap();
    let reads: Vec<String> = h.ctl.requests().iter().map(|r| r.path.clone()).collect();
    assert!(reads.len() > 4, "{reads:?}");

    let cases = reads.into_iter().enumerate().map(|(i, path)| async move {
        let h = halted().await;
        let gw = h.gw.clone();
        h.ctl.add_hook("/", i as u64 + 1, false, move |_| {
            gw.owner_halt(HaltBy::OwnerPhone).unwrap();
        });

        let refusal = resume(&h).await.err();

        assert_eq!(refusal, Some(halted_meanwhile()), "read {i}: {path}");
        assert_eq!(h.halt_codes(), vec![Code::OwnerHalt], "read {i}: {path}");
        assert_eq!(h.count("RESUME"), 0);
    });
    side_by_side(cases).await;
}

/// The halt waits for the lock while something else writes a later event. It is recorded at the time it gets the lock, so the
/// ledger does not refuse it as a clock that ran back (L6).
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_that_waited_for_the_lock_has_the_time_after_the_wait() {
    let h = start(Scenario::baseline_fixed(T0)).await;

    let answer = h.held_up(10_000, || h.gw.owner_halt(HaltBy::OwnerPhone));

    assert_eq!(answer, Ok(()));
    assert_eq!(h.halt_codes(), vec![Code::OwnerHalt]);
    let (_, at, _) = h.events().pop().unwrap();
    assert_eq!(at, h.clock.now());
}

/// The harness clock, which runs `at_read` once, at the read with that number after [`StepClock::arm`].
struct StepClock {
    inner: Arc<ManualGwClock>,
    reads: Mutex<usize>,
    at_read: Mutex<Option<(usize, StepFn)>>,
}

type StepFn = Box<dyn FnOnce() + Send>;

impl StepClock {
    fn arm(&self, read: usize, f: StepFn) {
        *self.reads.lock().unwrap() = 0;
        *self.at_read.lock().unwrap() = Some((read, f));
    }
}

impl GwClock for StepClock {
    fn now(&self) -> Millis {
        let n = {
            let mut reads = self.reads.lock().unwrap();
            *reads += 1;
            *reads
        };
        // taken out first: what runs here reads the clock too
        let due = {
            let mut at = self.at_read.lock().unwrap();
            if at.as_ref().is_some_and(|(read, _)| *read == n) {
                at.take()
            } else {
                None
            }
        };
        if let Some((_, f)) = due {
            f();
        }
        self.inner.now()
    }
}

/// Where a halt found the resume: its state lock free, or held so that the halt has to wait for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Lock {
    Free,
    Held,
}

async fn halted_with_a_step_clock() -> (Harness, Arc<StepClock>) {
    let mut slot = None;
    let scenario = Scenario::baseline_fixed(T0);
    let h = start_full_on(scenario, T0, settings_json(), false, |inner| {
        let c = Arc::new(StepClock {
            inner,
            reads: Mutex::new(0),
            at_read: Mutex::new(None),
        });
        slot = Some(c.clone());
        c
    })
    .await;
    halt_after_a_check(&h).await;
    (h, slot.unwrap())
}

/// The halt comes at each time a resume reads the clock. That covers the steps between the broker's answers: before the first
/// read, after the check is recorded and before the resume takes the lock again, and while it holds the lock to commit `RESUME`.
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_at_any_step_of_a_resume_is_in_force_afterwards() {
    let (h, clock) = halted_with_a_step_clock().await;
    clock.arm(usize::MAX, Box::new(|| {}));
    resume(&h).await.unwrap();
    let steps = *clock.reads.lock().unwrap();

    let seen = side_by_side((1..=steps).map(halt_at_step)).await;

    for step in [
        (Lock::Free, false, false), // before the check is recorded
        (Lock::Free, true, false),  // after the check, before the resume takes the lock again
        (Lock::Held, false, true),  // while the resume commits
    ] {
        assert!(seen.contains(&step), "{step:?} is not covered: {seen:?}");
    }
}

/// A halt at one clock read of a resume. Returns how it found the lock, whether the check was recorded by then, and whether the
/// resume was committed.
async fn halt_at_step(step: usize) -> (Lock, bool, bool) {
    let (h, clock) = halted_with_a_step_clock().await;
    let checks = h.count("CHECK");
    let pressed: Arc<Mutex<Option<(Lock, bool, HaltThread)>>> = Arc::default();
    let (gw, out) = (h.gw.clone(), pressed.clone());
    let press = move || {
        let checked = gw.core.try_lock().ok().map(|c| count_checks(&c) > checks);
        let halt = move || gw.owner_halt(HaltBy::OwnerPhone);
        *out.lock().unwrap() = Some(match checked {
            Some(checked) => {
                let answer = halt();
                (Lock::Free, checked, std::thread::spawn(|| answer))
            }
            None => {
                let waiting = std::thread::spawn(halt);
                // time to reach the lock; a slower thread only comes later, to the same end
                std::thread::sleep(std::time::Duration::from_millis(50));
                (Lock::Held, false, waiting)
            }
        });
    };
    clock.arm(step, Box::new(press));

    let resumed = resume(&h).await;

    let (lock, checked, halt) = pressed.lock().unwrap().take().expect("the step came");
    assert_eq!(halt.join().unwrap(), Ok(()), "step {step}");
    assert_eq!(h.halt_codes(), vec![Code::OwnerHalt], "step {step}");
    let kinds = h.kinds();
    match &resumed {
        Ok(_) => assert_eq!(kinds[kinds.len() - 2..], ["RESUME", "HALT"], "step {step}"),
        Err(r) => {
            assert_eq!(*r, halted_meanwhile(), "step {step}");
            assert_eq!(h.count("RESUME"), 0, "step {step}");
        }
    }
    (lock, checked, resumed.is_ok())
}

fn count_checks(core: &pbl_gateway::core::Core) -> usize {
    let events = core.log_events(0, 10_000).unwrap();
    events
        .iter()
        .filter(|(_, _, e)| e.kind() == "CHECK")
        .count()
}

/// The resume begins while a halt has the lock, so it waits for the lock at its very first look at the state. The halt finds an
/// `OWNER_HALT` in force and adds no event. When the resume gets the lock, the halt is already over, and it still wins.
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_that_gets_the_lock_before_a_resume_that_began_earlier_refuses_it() {
    let (h, clock) = halted_with_a_step_clock().await;
    let resuming: Arc<Mutex<Option<JoinHandle<_>>>> = Arc::default();
    let (gw, out) = (h.gw.clone(), resuming.clone());
    // the halt reads the clock once, under the lock: there the resume begins, and the halt goes on only after that
    let begin_a_resume = move || {
        assert!(gw.core.try_lock().is_err(), "the halt holds the lock");
        let (begun, has_begun) = std::sync::mpsc::channel();
        *out.lock().unwrap() = Some(std::thread::spawn(move || {
            let request = gw.begin_resume();
            begun.send(()).unwrap();
            request.run(&[Code::OwnerHalt], false)
        }));
        let waited = has_begun.recv_timeout(std::time::Duration::from_secs(30));
        waited.expect("a resume begins without waiting for the lock");
    };
    clock.arm(1, Box::new(begin_a_resume));

    assert_eq!(h.gw.owner_halt(HaltBy::OwnerPhone), Ok(()));

    let resuming = resuming.lock().unwrap().take().unwrap();
    let resumed = tokio::task::spawn_blocking(move || resuming.join().unwrap())
        .await
        .unwrap();
    assert_eq!(resumed.err(), Some(halted_meanwhile()));
    assert_eq!(h.halt_codes(), vec![Code::OwnerHalt]);
    assert_eq!(h.count("RESUME"), 0);
}

/// The real token control, which runs something once while a resume gets its one new token (H5). That is before the check, and the
/// resume holds no lock.
struct AtReissue {
    real: Arc<dyn TokenControl>,
    gw: Weak<Gateway>,
    ctl: Control,
    run: Mutex<Option<ReissueFn>>,
}

type ReissueFn = fn(&Gateway, &Control);

impl TokenControl for AtReissue {
    fn reissue_after_auth_invalid(&self) -> Result<(), Code> {
        // taken out first: what runs here can be a resume that gets a token too
        let run = self.run.lock().unwrap().take();
        if let Some(run) = run {
            run(&self.gw.upgrade().unwrap(), &self.ctl);
        }
        self.real.reissue_after_auth_invalid()
    }
    fn authenticate(&self) -> Result<(), ReadFail> {
        self.real.authenticate()
    }
}

const WITH_AUTH: [Code; 2] = [Code::OwnerHalt, Code::AuthInvalid];

/// A resume from `OWNER_HALT` and `AUTH_INVALID`, with `run` in the middle of it.
async fn resume_with(run: ReissueFn) -> (Harness, Result<CheckReport, Refusal>) {
    let h = start(Scenario::baseline_fixed(T0)).await;
    halt_after_a_check(&h).await;
    f02_stage(&h.ctl);
    h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), WITH_AUTH);
    let real = h.gw.token.lock().unwrap().clone().unwrap();
    *h.gw.token.lock().unwrap() = Some(Arc::new(AtReissue {
        real,
        gw: Arc::downgrade(&h.gw),
        ctl: h.ctl.clone(),
        run: Mutex::new(Some(run)),
    }));
    let gw = h.gw.clone();
    let resumed = tokio::task::spawn_blocking(move || gw.resume(&WITH_AUTH, true))
        .await
        .unwrap();
    (h, resumed)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_halt_during_the_token_reissue_refuses_the_resume() {
    let (h, resumed) = resume_with(|gw, _| gw.owner_halt(HaltBy::OwnerPhone).unwrap()).await;

    assert_eq!(resumed.err(), Some(halted_meanwhile()));
    assert_eq!(h.halt_codes(), WITH_AUTH);
    assert_eq!(h.count("RESUME"), 0);
}

/// Two resumes overlap. One is committed, then the owner halts again and the token is refused again. The other one began before
/// that and has the same codes, but it does not lift the new halt.
#[tokio::test(flavor = "multi_thread")]
async fn a_resume_that_began_before_another_one_does_not_lift_a_halt_made_after_it() {
    let (h, resumed) = resume_with(|gw, ctl| {
        gw.resume(&WITH_AUTH, true).unwrap();
        gw.owner_halt(HaltBy::OwnerPhone).unwrap();
        f02_stage(ctl);
        gw.run_check(CheckKind::Regular);
    })
    .await;

    assert_eq!(resumed.err(), Some(halted_meanwhile()));
    assert_eq!(h.halt_codes(), WITH_AUTH);
    assert_eq!(h.count("RESUME"), 1);
}

/// A repeated halt adds no event, with or without a resume under way, and a resume asked for after it lifts the halt as before.
#[tokio::test(flavor = "multi_thread")]
async fn a_repeated_halt_adds_no_event_and_the_next_resume_lifts_it() {
    let h = halted().await;
    let before = h.events().len();
    h.gw.owner_halt(HaltBy::OwnerMac).unwrap();
    h.gw.owner_halt(HaltBy::OwnerPhone).unwrap();
    assert_eq!(h.events().len(), before);

    let gw = h.gw.clone();
    h.ctl.add_hook("/api/v1/holdings", 1, false, move |_| {
        gw.owner_halt(HaltBy::OwnerPhone).unwrap();
    });
    assert_eq!(resume(&h).await.err(), Some(halted_meanwhile()));
    assert_eq!(h.count("HALT"), 1);

    h.advance(1_000);
    assert!(resume(&h).await.is_ok());
    assert!(h.halt_codes().is_empty());
}

struct NoKeys;

impl KeyHandler for NoKeys {
    fn import(&self, _: &str, _: &str) -> Result<(), &'static str> {
        Err("not-here")
    }
}

/// The owner's two ways to halt, over the real router and the real socket, against a resume that came over the socket.
#[tokio::test(flavor = "multi_thread")]
async fn a_halt_from_the_phone_or_the_mac_wins_over_a_resume_at_the_socket() {
    for from_phone in [true, false] {
        let w = Arc::new(start_web(Scenario::baseline_fixed(T0)).await);
        let dir = w.h.dir.clone();
        let socket = admin::bind(&dir).await.unwrap();
        let admin = Arc::new(Admin {
            app: w.app.clone(),
            keys: Arc::new(NoKeys),
        });
        tokio::spawn(admin::serve(admin, socket, dir.clone()));
        let cookie = w.login().await;
        halt_after_a_check(&w.h).await;
        let (web, at) = (w.clone(), dir.clone());
        w.h.ctl.add_hook("/api/v1/holdings", 1, false, move |_| {
            let halt = async {
                if from_phone {
                    let r = web.req("POST", "/api/v1/halt", Some(&cookie), None).await;
                    assert_eq!(r.status, 204, "{}", r.text());
                } else {
                    let r = admin::call(&at, &Request::Halt {}).await.unwrap();
                    assert_eq!(r, Response::Ok {});
                }
            };
            let rt = tokio::runtime::Handle::current();
            tokio::task::block_in_place(|| rt.block_on(halt));
        });

        let resume = Request::Resume {
            codes: vec![Code::OwnerHalt],
            confirm_single_issuer: false,
        };
        let r = admin::call(&dir, &resume).await.unwrap();

        let Response::Refused { code, reason } = r else {
            panic!("from the phone: {from_phone}: {r:?}");
        };
        assert_eq!(
            (code, reason.as_str()),
            (Some(Code::OwnerHalt), "halted-meanwhile")
        );
        assert_eq!(w.h.halt_codes(), vec![Code::OwnerHalt]);
        assert_eq!(w.h.count("RESUME"), 0);
    }
}
