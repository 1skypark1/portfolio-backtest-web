//! The check loop: read, lock, commit, notify (section 8.5 P2-P13, 8.9, 8.11 L3, L8).
//!
//! The reads happen without the core lock (they take seconds and the API must keep answering). Then, in one locked pass over the
//! finished observation, each phase asks the check judgment ([`crate::judgment`]) what to record, commits its list in one
//! ledger transaction and queues its notices, so a plan is always made from one consistent snapshot. Whether reads are stopped
//! (H3) is decided where the broker is opened ([`crate::reading`]). What to read, what a failed read records, whether the
//! observation is used and every ledger event of the check are decided by the judgment. The loop keeps the order of the reads
//! and the phases, the plan-id randomness it hands the plan judgment, the check schedule ([`crate::schedule`]) and the flush of
//! halts the ledger could not take earlier ([`Core::flush_system_halts`]).
use crate::broker::{Observation, OrderLists, ReadFail};
use crate::clock::GwClock;
use crate::core::Core;
use crate::judgment::{
    ChangeWait, FillWaits, PlanJudgment, PlanJudgmentInput, ReconcileJudgmentInput, Stamped,
    check_record, closes_to_ask, fill_waits_at_start, judge_observation, judge_plan,
    judge_read_failure, judge_reads, judge_reconcile, judge_settlement, judge_target, may_notify,
};
use crate::push::PushOut;
use crate::reading::{BrokerLink, ReadDenied, ReadStops};
use crate::schedule::{CheckKind, SchedState, Timing};
use crate::settings::Settings;
use pbl_account::code::Code;
use pbl_account::config::Config;
use pbl_account::event::{Event, HaltBy, NotifySent};
use pbl_account::ids;
use pbl_account::snapshot::Snapshot;
use pbl_account::time::{Millis, TradingDate};
use pbl_notify::Kind as Notify;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// What the owner's `--confirm-single-issuer` unlocks: one new token (H5).
pub trait TokenControl: Send + Sync {
    fn reissue_after_auth_invalid(&self) -> Result<(), Code>;
    /// Makes sure a token is held (the first one at start, a new one only when the old one has expired).
    fn authenticate(&self) -> Result<(), ReadFail>;
}

pub struct TossTokenControl(pub Arc<pbl_toss::TossClient>);

impl TokenControl for TossTokenControl {
    fn reissue_after_auth_invalid(&self) -> Result<(), Code> {
        self.0
            .reissue_after_auth_invalid(pbl_toss::SingleIssuerConfirmed::owner_confirmed())
            .map_err(|e| crate::broker::classify(&e).code())
    }

    fn authenticate(&self) -> Result<(), ReadFail> {
        self.0
            .authenticate()
            .map_err(|e| crate::broker::classify(&e))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CheckReport {
    /// Block and deferral codes of this check (what `CHECK` recorded).
    pub codes: Vec<Code>,
    /// Plans proposed by this check.
    pub proposed: Vec<String>,
    /// The plan hash computed, whether or not it was announced.
    pub plan_hash: Option<String>,
    pub forced_plan_hash: Option<String>,
    /// `Some(ok)` when a reconcile ran to its end (R9).
    pub reconcile_ok: Option<bool>,
    /// A holding change that the order lists do not explain yet, or a fill that the holdings may not have yet, is waited for (R5,
    /// R7): no `RECONCILE` was written and no plan is made from this check. The check carries `RECONCILE_STALE`.
    pub reconcile_deferred: bool,
    pub halted_by_check: Vec<Code>,
    /// The observation or what the reconcile decided is not surely in the ledger: refused, or its commit answered with an error. The
    /// check does not count, so the schedule makes a regular or post-close check again. It does not repeat the check of a resume
    /// ([`CheckKind::Owner`]).
    pub unrecorded: bool,
    /// The observation is in the ledger and its anchor write failed. The check goes on and counts, but a resume does not take its
    /// reconcile (H4).
    pub snapshot_unanchored: bool,
    /// No read was made (reads were stopped by H3, or nothing to read with).
    pub skipped: bool,
}

pub struct Gateway {
    pub core: Mutex<Core>,
    /// How many times the owner asked for a halt since the start, the repeated ones that write no event included. A resume
    /// compares it to see a halt that came after it began (H4). It changes and is compared under the `core` lock, but a resume
    /// reads it first without that lock, as a halt can get the lock before a resume that waits for it. In memory: a restart ends
    /// the resume too.
    pub(crate) owner_halt_requests: AtomicU64,
    pub(crate) link: BrokerLink,
    pub clock: Arc<dyn GwClock>,
    pub settings: Settings,
    pub push: Arc<dyn PushOut>,
    pub sched: Mutex<SchedState>,
    pub(crate) check_gate: Mutex<()>,
    /// The position changes that the lists do not explain, per symbol (R5 with R7). In memory: a restart starts the wait over, which
    /// only delays the verdict.
    unexplained_waits: Mutex<BTreeMap<String, ChangeWait>>,
    /// The late orders: those that the baseline did not see although they are older. The number is how many of the order's filled shares
    /// are taken to be in the baseline's holdings already, 0 when all of them count as newer (R5). In memory.
    late_orders: Mutex<BTreeMap<String, u64>>,
    /// The listed fills that the holdings may lack (R7). In memory. A restart starts the wait of a fill that the
    /// baseline does not have over. The wait of a fill that is in the baseline already is lost (the limits of R7), except for the
    /// fills of the first reconcile ([`fill_waits_at_start`]).
    pub(crate) fill_waits: Mutex<FillWaits>,
    /// The ledger refused the `NOTIFY_SENT` of an attention notice, so the notice has not gone out ([`Gateway::queue_notify`]).
    notice_owed: AtomicBool,
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).expect("system randomness");
    b
}

impl Gateway {
    pub fn new(
        core: Core,
        settings: Settings,
        clock: Arc<dyn GwClock>,
        push: Arc<dyn PushOut>,
    ) -> Gateway {
        let cfg = core.view.config.clone();
        let cfg = cfg.unwrap_or_else(|| settings.plan_config());
        let fill_waits = fill_waits_at_start(&core.view, &cfg, clock.now());
        Gateway {
            core: Mutex::new(core),
            owner_halt_requests: AtomicU64::new(0),
            link: BrokerLink::default(),
            clock,
            settings,
            push,
            sched: Mutex::new(SchedState::default()),
            check_gate: Mutex::new(()),
            unexplained_waits: Mutex::new(BTreeMap::new()),
            late_orders: Mutex::new(BTreeMap::new()),
            fill_waits: Mutex::new(fill_waits),
            notice_owed: AtomicBool::new(false),
        }
    }

    /// DA7: the ledger tolerates one commit of anchor lag (a crash between commit and anchor; [`Core::anchor_lag_to_announce`]
    /// is zero for a tail with one `ts`, whatever its length); more means the anchor was not written for several commits or the
    /// tail was forged after it. Logged and announced.
    pub fn announce_anchor_lag(&self, lag: u64) {
        if lag <= 1 {
            return;
        }
        crate::logline(&format!("ANCHOR_LAG {lag}"));
        let now = self.clock.now();
        let mut notify = Vec::new();
        {
            let mut core = self.core.lock().unwrap();
            self.queue_notify(&mut core, &mut notify, Notify::Attention, now);
        }
        self.send_notifications(notify);
    }

    /// H6: announces a system halt in force that no attention notice has followed. That is how the ledger looks when the stop wrote a
    /// halt that was held back: it does not wait for a push service. Called once at the start.
    pub fn announce_halt_left_by_the_stop(&self) {
        let mut notify = Vec::new();
        {
            let mut core = self.core.lock().unwrap();
            let now = self.clock.now(); // under the lock, like the actions in `ops`
            let told = core.view.notify_sent.get(Notify::Attention.key());
            let halts = &core.view.halt.halts;
            if halts
                .iter()
                .any(|h| h.by == HaltBy::System && told.is_none_or(|t| h.at > *t))
            {
                self.queue_notify(&mut core, &mut notify, Notify::Attention, now);
            }
        }
        self.send_notifications(notify);
    }

    pub fn timing(&self, cfg: &Config) -> Timing {
        Timing {
            interval_min: self.settings.check_interval_min,
            first_after_open_min: self.settings.first_check_after_open_min,
            post_close_min: self.settings.post_close_min,
            lead_min: cfg.lead_min,
        }
    }

    /// Writes the configured plan settings to the ledger when they differ from the last `CONFIG_SET` (P1: a plan is a function
    /// of the configuration, so a change is on the chain before any plan uses it).
    pub fn sync_config(&self) {
        let now = self.clock.now();
        let mut core = self.core.lock().unwrap();
        let want = self.settings.plan_config();
        if core.view.config.as_ref() != Some(&want) {
            let _ = core.commit(
                now,
                &Event::ConfigSet(pbl_account::event::ConfigSet { config: want }),
            );
        }
    }

    pub fn config(&self) -> Config {
        let core = self.core.lock().unwrap();
        core.view
            .config
            .clone()
            .unwrap_or_else(|| self.settings.plan_config())
    }

    /// Queues a notification if N4 allows it, after recording the `NOTIFY_SENT` (the record comes first). One that the ledger refused
    /// is still owed, and the next beat or check tries it again: the halt it was for can be in the ledger already, and then no later
    /// flush announces it (H6).
    pub(crate) fn queue_notify(
        &self,
        core: &mut Core,
        out: &mut Vec<Notify>,
        kind: Notify,
        now: Millis,
    ) {
        let mut owed = false;
        if may_notify(&core.view, kind, now) {
            let ev = Event::NotifySent(NotifySent {
                k: kind.key().to_string(),
            });
            // in the ledger it blocks the next notice (N4), also when its anchor failed, so this one has to go out
            if commit_list(core, now, &[ev]) {
                out.push(kind);
            } else {
                owed = true;
            }
        }
        if kind == Notify::Attention {
            self.notice_owed.store(owed, Ordering::Relaxed); // read and written under the core lock
        }
    }

    /// Writes the halts that were held back, and announces them when they are finally written (H6), or a notice that is still owed.
    fn flush_and_announce(&self, core: &mut Core, out: &mut Vec<Notify>, now: Millis) {
        if core.flush_system_halts(now) || self.notice_owed.load(Ordering::Relaxed) {
            self.queue_notify(core, out, Notify::Attention, now);
        }
    }

    pub(crate) fn send_notifications(&self, kinds: Vec<Notify>) {
        let now = self.clock.now();
        for k in kinds {
            self.push.send(k, now.0.div_euclid(1000).max(0) as u64);
        }
    }

    /// What the scheduler does on each beat: write halts the ledger could not take earlier, and run the check that is due.
    /// Returns the kind it ran.
    pub fn tick(&self) -> Option<CheckKind> {
        let cfg = self.config();
        let mut notify = Vec::new();
        let now = {
            let mut core = self.core.lock().unwrap();
            let now = self.clock.now(); // under the lock, like the actions in `ops`
            self.flush_and_announce(&mut core, &mut notify, now);
            now
        };
        self.send_notifications(notify);
        let due = self.sched.lock().unwrap().due(now, &self.timing(&cfg));
        if let Some(kind) = due {
            self.run_check(kind);
        }
        due
    }

    /// One check. Never panics on a broker answer; every outcome ends in ledger events (or, when reads are stopped, nothing).
    pub fn run_check(&self, kind: CheckKind) -> CheckReport {
        self.run_check_inner(kind, ReadStops::Obey)
    }

    /// `stops` says whether a halt that stops the reads stops this check ([`ReadStops`]).
    pub(crate) fn run_check_inner(&self, kind: CheckKind, stops: ReadStops) -> CheckReport {
        let _gate = self.check_gate.lock().unwrap();
        let mut notify = Vec::new();

        let (now, reads) = {
            let mut core = self.core.lock().unwrap();
            let now = self.clock.now(); // under the lock, like the actions in `ops`
            self.flush_and_announce(&mut core, &mut notify, now);
            let waits = self.fill_waits.lock().unwrap();
            let reads = judge_reads(&core.view, &core.all_halt_codes(), &waits, now);
            (now, reads)
        };
        let opened = match self.open_reads_with(stops) {
            Ok(b) => Ok(b),
            Err(ReadDenied::Stopped(_)) => {
                self.send_notifications(notify);
                return CheckReport {
                    skipped: true,
                    ..Default::default()
                };
            }
            Err(ReadDenied::NotConnected) => {
                // no keys yet: nothing can be read. Not an error and not worth a durable CHECK every beat; the scheduler is
                // told so it asks again in five minutes
                self.sched.lock().unwrap().record(kind, now, None, false);
                self.send_notifications(notify);
                return CheckReport {
                    codes: vec![Code::BrokerUnavailable],
                    skipped: true,
                    ..Default::default()
                };
            }
            Err(ReadDenied::NoToken(f)) => Err(f),
        };

        // `ok` is true only for a check that read the broker to the end and whose observation and reconcile are in the ledger
        let sched_note = |date: Option<TradingDate>,
                          open: Option<Millis>,
                          close: Option<Millis>,
                          known: bool,
                          ok: bool| {
            let mut s = self.sched.lock().unwrap();
            if known && let Some(d) = date {
                s.learn(d, open, close);
            }
            s.record(kind, now, date, ok);
        };

        let broker = match opened {
            Ok(b) => b,
            Err(f) => {
                sched_note(None, None, None, false, false);
                let report = self.fail_check(f, &mut notify);
                self.send_notifications(notify);
                return report;
            }
        };
        let obs = match broker.observe(now, &reads.symbols, &*self.clock) {
            Ok(o) => o,
            Err(f) => {
                sched_note(None, None, None, false, false);
                let report = self.fail_check(f, &mut notify);
                self.send_notifications(notify);
                return report;
            }
        };
        let (day, open, close) = (
            Some(obs.snapshot.trading_date),
            obs.open_at,
            obs.snapshot.session.close_at,
        );

        let cfg = self.config();
        let window = &reads.window;
        let lists = match broker.orders(&window.from_kst, &window.to_kst, &*self.clock) {
            Ok(l) => l,
            Err(f) => {
                sched_note(day, open, close, true, false);
                let report = self.fail_check(f, &mut notify);
                self.send_notifications(notify);
                return report;
            }
        };
        let mut lists = lists;
        lists.read_at = self.clock.now();
        // the order lists were read after the holdings, so the holdings are read once more, after the lists (P2)
        let holdings_again = match broker.holding_quantities(&*self.clock) {
            Ok(h) => h,
            Err(f) => {
                sched_note(day, open, close, true, false);
                let report = self.fail_check(f, &mut notify);
                self.send_notifications(notify);
                return report;
            }
        };
        // the closes come last: the reads that the stability of the observation depends on (quotes and spread, the lists, the
        // holdings again) are one tight bracket, and a slow candle read cannot widen it (DA-R7)
        let ask = {
            let core = self.core.lock().unwrap();
            closes_to_ask(&core.view, &obs.snapshot, &lists, now)
        };
        // A transient close error leaves the field empty for the next check (R8), but a halt must stop this check.
        let mut close_halt = None;
        lists.closes = ask.read(|symbols| match broker.closes(symbols, &*self.clock) {
            Ok(c) => c,
            Err(f @ ReadFail::Halt(_)) => {
                close_halt = Some(f);
                BTreeMap::new()
            }
            Err(ReadFail::Defer(_)) => BTreeMap::new(),
        });
        if let Some(f) = close_halt {
            sched_note(day, open, close, true, false);
            let report = self.fail_check(f, &mut notify);
            self.send_notifications(notify);
            return report;
        }

        let report = {
            let mut core = self.core.lock().unwrap();
            let report = self.process(
                &mut core,
                kind,
                &cfg,
                obs,
                &holdings_again,
                lists,
                &mut notify,
            );
            // the check of a resume is not tried again, and a halt of its own has to outlive the `RESUME`
            if report.unrecorded && kind != CheckKind::Owner {
                core.drop_halts_in_force();
            }
            report
        };
        // neither an observation that disagreed with itself nor one that is not in the ledger is a completed check
        let consistent =
            !report.codes.contains(&Code::SnapshotInconsistent) || report.reconcile_ok.is_some();
        let done = consistent && !report.unrecorded;
        sched_note(day, open, close, true, done);
        self.send_notifications(notify);
        report
    }

    /// A read that failed: the judgment decides, one ledger transaction records it.
    fn fail_check(&self, fail: ReadFail, notify: &mut Vec<Notify>) -> CheckReport {
        let mut core = self.core.lock().unwrap();
        let now = self.clock.now(); // under the lock, like the actions in `ops`
        let judged = judge_read_failure(&core.view, &core.all_halt_codes(), fail, now);
        if commit_judged(&mut core, now, &judged.events) {
            notify.extend(judged.notify);
        }
        CheckReport {
            codes: judged.codes,
            halted_by_check: judged.halted_by_check,
            skipped: true,
            ..Default::default()
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn process(
        &self,
        core: &mut Core,
        kind: CheckKind,
        cfg: &Config,
        obs: Observation,
        holdings_again: &[(String, u64)],
        lists: OrderLists,
        notify: &mut Vec<Notify>,
    ) -> CheckReport {
        let mut report = CheckReport::default();
        // The check judges by the time of its observation and records at the time it writes (L6): the reads after the observation can
        // be slow, and an event of the owner meanwhile is then later than the observation. A clock that went back during those
        // reads does not date the record before the observation, so the ledger still sees the next event run back.
        let now = obs.snapshot.taken_at;
        let at = self.clock.now().max(now);

        // T2
        let _ = commit_list(core, at, &judge_target(&core.view, now));

        let stamped = match judge_observation(&obs, holdings_again, cfg) {
            Ok(s) => s,
            Err(code) => {
                // nothing is recorded from this observation, the next check reads again
                report.codes.push(code);
                return self.finish_check(core, at, report);
            }
        };
        if let Err(e) = core.commit(at, &stamped.record()) {
            report.halted_by_check = core.memory_halt_codes();
            // not held back in memory when only the anchor failed and the ledger has this halt already
            if let Some(code) = e.failure_code()
                && !report.halted_by_check.contains(&code)
            {
                report.halted_by_check.push(code);
            }
            if !e.is_committed() {
                report.unrecorded = true;
                return report;
            }
            // only the anchor failed: the observation is in the ledger, and the check goes on from it
            report.snapshot_unanchored = true;
        }

        // ---- reconcile (R2, R9, L8)
        let Stamped {
            snapshot: snap,
            hash,
        } = stamped;
        let recon = self.reconcile_phase(
            core,
            cfg,
            &snap,
            &hash,
            &lists,
            now,
            at,
            notify,
            &mut report,
        );
        report.reconcile_ok = recon;

        // ---- plan states that follow the broker's lists (P11, P13), read with the reconcile in force; a failure is a memory
        // halt (L3) and the next check settles again
        let _ = commit_list(
            core,
            at,
            &judge_settlement(&core.view, now, recon == Some(true)),
        );

        // ---- plan
        let halt_codes = core.all_halt_codes();
        let mut new_id = || ids::ulid(now.0.max(0) as u64, &random::<10>());
        let judged = judge_plan(
            &PlanJudgmentInput {
                view: &core.view,
                config: cfg,
                snapshot: &snap,
                facts: obs.facts,
                reread: &obs.reread,
                halt_codes: &halt_codes,
                reconcile_deferred: report.reconcile_deferred,
                makes_plans: kind.plans(),
                now,
            },
            &mut new_id,
        );
        record_plan(core, judged, at, &mut report, notify);
        self.finish_check(core, at, report)
    }

    fn finish_check(&self, core: &mut Core, at: Millis, mut report: CheckReport) -> CheckReport {
        let check = check_record(
            &report.codes,
            report.plan_hash.clone(),
            report.forced_plan_hash.clone(),
        );
        report.codes = check.codes.clone();
        let _ = core.commit(at, &Event::Check(check));
        report
    }

    /// The reconcile (R2, R9, L8): the judgment decides, one ledger transaction records it. Returns `Some(ok)` when a reconcile
    /// ran to its end. `now` is the observation's time and `at` the record's.
    #[allow(clippy::too_many_arguments)]
    fn reconcile_phase(
        &self,
        core: &mut Core,
        cfg: &Config,
        snap: &Snapshot,
        hash: &str,
        lists: &OrderLists,
        now: Millis,
        at: Millis,
        notify: &mut Vec<Notify>,
        report: &mut CheckReport,
    ) -> Option<bool> {
        let unexplained_waits = self.unexplained_waits.lock().unwrap().clone();
        let late_orders = self.late_orders.lock().unwrap().clone();
        let fill_waits = self.fill_waits.lock().unwrap().clone();
        let judged = judge_reconcile(&ReconcileJudgmentInput {
            view: &core.view,
            config: cfg,
            snapshot: snap,
            snapshot_hash: hash,
            lists,
            now,
            unexplained_waits: &unexplained_waits,
            late_orders: &late_orders,
            fill_waits: &fill_waits,
        });
        *self.unexplained_waits.lock().unwrap() = judged.unexplained_waits;
        *self.late_orders.lock().unwrap() = judged.late_orders;
        *self.fill_waits.lock().unwrap() = judged.fill_waits;
        if judged.deferred {
            report.reconcile_deferred = true;
            report.codes.push(Code::ReconcileStale);
        }
        // a reconcile that only waits (R7) may have nothing to write, and that is no failed write
        if !judged.events.is_empty()
            && let Err(e) = core.commit_all(at, &judged.events)
        {
            report.unrecorded = !e.is_committed();
            if !e.in_view() {
                // nothing of the list is in the ledger; the failure is in memory as a halt (L3)
                return None;
            }
        }
        // The list is in force, `NOTIFY_SENT` with it, so its notice goes out (N4 would block the next one).
        notify.extend(judged.notify);
        judged.reconcile_ok
    }
}

/// The plan phase (P3-P12): the judgment decided, one ledger transaction records it, and its notices go out once the list is
/// in force. Public for `tests/held_halts.rs`, like [`crate::judgment::plan_error`].
pub fn record_plan(
    core: &mut Core,
    judged: PlanJudgment,
    at: Millis,
    report: &mut CheckReport,
    notify: &mut Vec<Notify>,
) {
    report.codes.extend(judged.codes);
    report.halted_by_check.extend(judged.halted_by_check);
    report.plan_hash = judged.plan_hash;
    report.forced_plan_hash = judged.forced_plan_hash;
    if commit_judged(core, at, &judged.events) {
        report.proposed = judged.proposed;
        notify.extend(judged.notify);
    }
}

fn log_halt(codes: &[Code]) {
    crate::logline(&format!(
        "HALT {}",
        codes
            .iter()
            .map(|c| c.as_str())
            .collect::<Vec<_>>()
            .join(",")
    ));
}

/// Commits the list of a failed read or of the plan phase, which may raise a system halt: each halt is logged before the commit. One
/// that the ledger refuses is in force all the same ([`Core::commit_all`] holds it back), so the reads stop (H3), and a restart keeps
/// it (L3).
fn commit_judged(core: &mut Core, now: Millis, events: &[Event]) -> bool {
    for ev in events {
        if let Event::Halt(h) = ev {
            log_halt(&h.codes);
        }
    }
    commit_list(core, now, events)
}

/// Commits one judgment's list in one ledger transaction (section 8.11 L3). Returns whether the list is in force: recorded, or in
/// the ledger although the write reported a failure ([`crate::core::CommitError::in_view`]).
fn commit_list(core: &mut Core, now: Millis, events: &[Event]) -> bool {
    if events.is_empty() {
        return true;
    }
    core.commit_all(now, events)
        .map_or_else(|e| e.in_view(), |_| true)
}
