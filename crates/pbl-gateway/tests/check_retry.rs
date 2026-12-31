//! Issue #232: a check whose observation or reconcile is not surely in the ledger is not a completed check (section 8.9 R2, 8.11 L3).
//! The look after the close is then tried again five minutes later, on the same day. An observation that only lacks its anchor is in
//! the ledger, so its check goes on to the reconcile and counts.
//!
//! The clocks move only to the instants that `SchedState::next` gives, and the beat runs there, as in the service (F38).

mod common;
#[path = "common/sqlite_fault.rs"]
mod sqlite_fault;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, Halt, HaltBy};
use pbl_gateway::clock::GwClock;
use pbl_gateway::engine::Gateway;
use pbl_gateway::schedule::CheckKind;
use pbl_notify::Kind;
use pbl_toss_fake::Scenario;
use sqlite_fault::Fault;

const MIN: i64 = 60_000;
const RETRY: i64 = 5 * MIN;
/// `T0` is 11:00 in New York: the look after the close is at 16:30.
const POST_CLOSE: i64 = T0 + 330 * MIN;
/// The last millisecond before New York's next day.
const DAY_END: i64 = T0 + 13 * 60 * MIN - 1;
/// The first millisecond the ledger cannot hold (year 10000): any write at this time is refused before anything is written.
const BEYOND_LEDGER: i64 = 253_402_300_800_000;

/// What a beat runs in: a fault, or nothing.
type Beat = fn(&Gateway) -> Option<CheckKind>;

fn plain(gw: &Gateway) -> Option<CheckKind> {
    gw.tick()
}

fn all_refused(gw: &Gateway) -> Option<CheckKind> {
    sqlite_fault::refusing_all(|| gw.tick())
}

/// A gateway whose first check has reconciled, at 11:02.
async fn reconciled() -> Harness {
    sqlite_fault::install();
    let mut s = Scenario::baseline_fixed(T0);
    s.token_ttl_sec = 100_000_000;
    let h = start(s).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    assert_eq!(beat(&h, plain).await, Some(CheckKind::Probe));
    assert_eq!((h.count("SNAPSHOT"), h.count("RECONCILE")), (1, 1));
    h
}

async fn beat(
    h: &Harness,
    run: impl FnOnce(&Gateway) -> Option<CheckKind> + Send + 'static,
) -> Option<CheckKind> {
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || run(&gw)).await.unwrap()
}

/// When the schedule wants the next look.
fn next(h: &Harness) -> i64 {
    let timing = h.gw.timing(&h.gw.config());
    let sched = h.gw.sched.lock().unwrap();
    sched.next(h.clock.now(), &timing).0.0
}

/// Runs the checks that are due up to `until` (included) and leaves the clocks there. Returns when each ran and its kind.
async fn run_until(h: &Harness, until: i64, run: Beat) -> Vec<(i64, CheckKind)> {
    let mut out = Vec::new();
    loop {
        let at = next(h).max(h.clock_ms());
        h.advance(at.min(until) - h.clock_ms());
        if at > until {
            return out;
        }
        let kind = beat(h, run).await.expect("a check was due");
        out.push((at, kind));
    }
}

/// The ledger is well and only the look after the close is still to come, now.
async fn at_the_post_close_look() -> Harness {
    let h = reconciled().await;
    let run = run_until(&h, POST_CLOSE - 1, plain).await;
    assert!(run.iter().all(|(_, k)| *k == CheckKind::Regular), "{run:?}");
    assert_eq!(h.halt_codes(), []);
    h.advance(1);
    h
}

/// A manual order that ended without a fill. The next reconcile records it, so its id names that ledger transaction and no other.
fn an_order_for_the_reconcile(h: &Harness) -> &'static str {
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.close_order(&id);
    Box::leak(id.into_boxed_str())
}

fn halts(h: &Harness) -> usize {
    h.count("HALT")
}

/// The plan of the day may have been announced before.
fn attentions(h: &Harness) -> usize {
    let sent = h.push.kinds();
    sent.iter().filter(|k| **k == Kind::Attention).count()
}

/// What the account screen is told (section 8.12 `stale`).
fn stale(h: &Harness) -> bool {
    pbl_gateway::api::account(&h.gw)["stale"].as_bool().unwrap()
}

// ---------------------------------------------------------------------------------------------------------------
// the look after the close is tried again

#[derive(Clone, Copy, Debug, PartialEq)]
enum Lost {
    Snapshot,
    Reconcile,
}

/// The first look after the close meets `fault` on that write. The one five minutes later is recorded and is the last of the day.
async fn is_tried_again(lost: Lost, fault: fn() -> Fault) {
    let h = at_the_post_close_look().await;
    let mark = match lost {
        Lost::Snapshot => "SNAPSHOT",
        Lost::Reconcile => an_order_for_the_reconcile(&h),
    };
    let ran = beat(&h, move |gw| {
        sqlite_fault::with(mark, fault(), || gw.tick())
    });
    assert_eq!(ran.await, Some(CheckKind::PostClose));
    assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
    let reconciles = h.count("RECONCILE");

    h.advance(1);
    let run = run_until(&h, DAY_END, plain).await;

    assert_eq!(run, [(POST_CLOSE + RETRY, CheckKind::PostClose)]);
    assert_eq!(h.count("RECONCILE"), reconciles + 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_post_close_look_whose_observation_is_refused_is_tried_again() {
    is_tried_again(Lost::Snapshot, || Fault::Refused).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_post_close_look_whose_observation_is_not_sure_is_tried_again() {
    is_tried_again(Lost::Snapshot, || Fault::Landed).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_post_close_look_whose_reconcile_is_refused_is_tried_again() {
    is_tried_again(Lost::Reconcile, || Fault::Refused).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_post_close_look_whose_reconcile_is_not_sure_is_tried_again() {
    is_tried_again(Lost::Reconcile, || Fault::Landed).await;
}

/// R7: a reconcile that waits for the lists is not a failed write. The check counts as it always did.
#[tokio::test(flavor = "multi_thread")]
async fn a_post_close_look_that_waits_for_the_lists_is_the_days_look() {
    let h = at_the_post_close_look().await;
    h.ctl.set_toggles(|t| t.a10_manual_orders_listed = false);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "500.00");
    h.ctl.fill_order(&id, 1, "500.00");
    let reconciles = h.count("RECONCILE");

    let run = run_until(&h, DAY_END, plain).await;

    assert_eq!(run, [(POST_CLOSE, CheckKind::PostClose)]);
    assert_eq!(h.count("RECONCILE"), reconciles, "it waited");
}

// ---------------------------------------------------------------------------------------------------------------
// a failure that goes on

/// The ledger takes nothing for an hour. The halt is one, held in memory, and it is written and announced once when the ledger is well.
#[tokio::test(flavor = "multi_thread")]
async fn retries_against_a_ledger_that_refuses_everything_add_no_halt_and_no_notice() {
    let h = at_the_post_close_look().await;
    let before = h.events().len();

    let run = run_until(&h, POST_CLOSE + 60 * MIN, all_refused).await;

    let tries = (0..=12).map(|i| (POST_CLOSE + i * RETRY, CheckKind::PostClose));
    assert_eq!(run, tries.collect::<Vec<_>>());
    assert_eq!(h.events().len(), before);
    assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
    assert_eq!(attentions(&h), 0);

    let run = run_until(&h, DAY_END, plain).await;
    assert_eq!(run, [(POST_CLOSE + 13 * RETRY, CheckKind::PostClose)]);
    assert_eq!(halts(&h), 1);
    assert_eq!(attentions(&h), 1);
}

/// The ledger refuses what each check writes and takes the small `HALT` between them, as a disk that is almost full does.
#[tokio::test(flavor = "multi_thread")]
async fn retries_whose_observation_is_refused_record_the_halt_once() {
    let h = at_the_post_close_look().await;
    // the skew check would stop the read before the write
    h.ctl.set_toggles(|t| t.a17_date_header = false);
    let snapshots = h.count("SNAPSHOT");
    for i in 0..6 {
        let at = POST_CLOSE + i * RETRY;
        h.advance(at - h.clock_ms());
        // the year is 10000 once the holdings have been read a third time, after the order lists
        let clock = h.clock.clone();
        h.ctl.add_hook("/api/v1/holdings", 3, false, move |_| {
            clock.set(BEYOND_LEDGER)
        });
        assert_eq!(beat(&h, plain).await, Some(CheckKind::PostClose), "{i}");
        h.ctl.clear_hooks();
        h.clock.set(at);
        h.advance(15_000);
        assert_eq!(beat(&h, plain).await, None);
        assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
        assert_eq!(halts(&h), 1, "after try {i}");
    }
    assert_eq!(h.count("SNAPSHOT"), snapshots);
    assert_eq!(attentions(&h), 1);
}

/// H6: the ledger takes the `HALT` that was held back, and then neither its `NOTIFY_SENT` nor the next try. The notice is still owed:
/// it goes out with the first beat that can record it, and the halt is not recorded again for that.
#[tokio::test(flavor = "multi_thread")]
async fn a_notice_that_the_ledger_refused_after_its_halt_goes_out_later() {
    let h = at_the_post_close_look().await;
    assert_eq!(beat(&h, all_refused).await, Some(CheckKind::PostClose));
    h.advance(RETRY);
    let only_the_halt = |gw: &Gateway| sqlite_fault::refusing_after("HALT", || gw.tick());
    assert_eq!(beat(&h, only_the_halt).await, Some(CheckKind::PostClose));
    assert_eq!((halts(&h), attentions(&h)), (1, 0));

    for _ in 0..3 {
        h.advance(15_000);
        assert_eq!(beat(&h, plain).await, None);
        assert_eq!((halts(&h), attentions(&h)), (1, 1));
    }
    let run = run_until(&h, DAY_END, plain).await;
    assert_eq!(run, [(POST_CLOSE + 2 * RETRY, CheckKind::PostClose)]);
    assert_eq!((halts(&h), attentions(&h)), (1, 1));
}

/// The observation is in the ledger and only its anchor is not, so the check goes on and is the day's look: nothing is tried again,
/// and nothing piles up while the anchor fails.
#[tokio::test(flavor = "multi_thread")]
async fn checks_with_a_failing_anchor_keep_to_the_schedule() {
    let h = reconciled().await;
    let first = next(&h);
    block_anchor(&h);
    let checks = h.count("CHECK");

    let run = run_until(&h, DAY_END, plain).await;

    let regular = run.len() - 1;
    let want: Vec<_> = (0..regular as i64)
        .map(|i| (first + i * 30 * MIN, CheckKind::Regular))
        .chain([(POST_CLOSE, CheckKind::PostClose)])
        .collect();
    assert_eq!(run, want);
    assert!(regular >= 7, "{run:?}");
    for kind in ["SNAPSHOT", "RECONCILE"] {
        assert_eq!(h.count(kind), 1 + run.len(), "{kind}");
    }
    assert_eq!(h.count("CHECK"), checks + run.len());
    assert_eq!(halts(&h), 1);
    assert_eq!(attentions(&h), 1);
    assert_eq!(h.count("PLAN_PROPOSED"), 0);
}

/// H4 is as it was: a resume whose own check could not anchor its observation is refused, also when the anchor is well again before
/// the write test. An `OWNER_HALT` alone does not even ask for that test.
#[tokio::test(flavor = "multi_thread")]
async fn a_resume_whose_check_met_a_failing_anchor_is_refused() {
    let h = reconciled().await;
    h.gw.owner_halt(HaltBy::OwnerMac).unwrap();
    let id = an_order_for_the_reconcile(&h);
    block_anchor(&h);
    h.advance(MIN);

    let (gw, blocked) = (h.gw.clone(), h.dir.join("ledger.anchor.tmp"));
    let refused = tokio::task::spawn_blocking(move || {
        let heals = Fault::Meanwhile(Box::new(move || std::fs::remove_dir(&blocked).unwrap()));
        sqlite_fault::with(id, heals, || gw.resume(&[Code::OwnerHalt], false))
    })
    .await
    .unwrap();

    assert_eq!(refused.unwrap_err().reason, "reconcile-not-ok");
    assert_eq!(h.count("RESUME"), 0);
    assert!(h.halt_codes().contains(&Code::OwnerHalt));
}

/// The check of a resume is not one that the schedule tries again. A write that it lost halts after the `RESUME`, as before.
#[tokio::test(flavor = "multi_thread")]
async fn a_resume_does_not_lift_the_halt_of_a_write_that_its_own_check_lost() {
    let h = reconciled().await;
    let failed = Event::Halt(Halt {
        codes: vec![Code::LedgerWriteFailed],
        by: HaltBy::System,
        order_ids: None,
    });
    let now = h.clock.now();
    h.gw.core.lock().unwrap().commit(now, &failed).unwrap();
    let id = an_order_for_the_reconcile(&h);
    h.advance(MIN);

    // the reconcile is in the ledger although its commit reported an error, and a write after it is refused
    let gw = h.gw.clone();
    let resumed = tokio::task::spawn_blocking(move || {
        sqlite_fault::with(id, Fault::LandedThenRefused("CHECK"), || {
            gw.resume(&[Code::LedgerWriteFailed], false)
        })
    })
    .await
    .unwrap();

    assert!(resumed.unwrap().unrecorded);
    assert_eq!(h.count("RESUME"), 1);
    assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
    h.gw.tick();
    assert_eq!(halts(&h), 2);
}

// ---------------------------------------------------------------------------------------------------------------
// `account.stale` (section 8.12)

/// The look after the close is owed at 16:30 whether or not it could be recorded, so the values are old from the same moment on.
#[tokio::test(flavor = "multi_thread")]
async fn a_scheduled_look_that_is_refused_leaves_the_values_old_one_interval_later() {
    let h = at_the_post_close_look().await;
    run_until(&h, POST_CLOSE + 30 * MIN, all_refused).await;
    assert!(!stale(&h));
    h.advance(1);
    assert!(stale(&h));
    // the try that is recorded ends it
    run_until(&h, POST_CLOSE + 35 * MIN, plain).await;
    assert!(!stale(&h));
}

/// The look at a start comes before any look is owed. When its observation is refused the values are old one interval later, like
/// after a read that failed.
#[tokio::test(flavor = "multi_thread")]
async fn a_look_at_the_start_that_is_refused_leaves_the_values_old_one_interval_later() {
    let h = at_the_post_close_look().await;
    run_until(&h, POST_CLOSE + 60 * MIN, plain).await;
    let h = h.restart();
    let started = h.clock_ms();
    run_until(&h, started + 30 * MIN, all_refused).await;
    assert!(!stale(&h));
    h.advance(1);
    assert!(stale(&h));
}

/// The values on the screen are the observation's. When only the reconcile was refused they are as new as it is.
#[tokio::test(flavor = "multi_thread")]
async fn a_look_whose_reconcile_alone_is_refused_leaves_the_values_new() {
    let h = at_the_post_close_look().await;
    let id = an_order_for_the_reconcile(&h);
    let last = POST_CLOSE + 40 * MIN;
    while h.clock_ms() <= last {
        let refused = move |gw: &Gateway| sqlite_fault::with(id, Fault::Refused, || gw.tick());
        assert_eq!(beat(&h, refused).await, Some(CheckKind::PostClose));
        assert!(!stale(&h));
        h.advance(RETRY);
    }
    assert_eq!(h.halt_codes(), [Code::LedgerWriteFailed]);
    assert_eq!(halts(&h), 1);
    assert_eq!(attentions(&h), 1);
}
