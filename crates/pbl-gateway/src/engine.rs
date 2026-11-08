//! The check: observe, reconcile, plan, record (section 8.5 P2-P13, 8.9, 8.11 L8).
//!
//! The reads happen without the core lock (they take seconds and the API must keep answering); the decisions and every ledger
//! write happen in one locked pass over the finished observation, so a plan is always made from one consistent snapshot.

use crate::broker::{Broker, Observation, OrderLists, ReadFail};
use crate::clock::GwClock;
use crate::core::Core;
use crate::judgment::{
    PlanJudgment, PlanJudgmentInput, ReconcileJudgmentInput, closes_to_ask, judge_plan,
    judge_reconcile, judge_settlement, may_notify,
};
use crate::nytime;
use crate::push::PushOut;
use crate::schedule::{CheckKind, SchedState, Timing};
use crate::settings::Settings;
use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::config::Config;
use pbl_account::event::{
    CheckEvent, ErrorEvent, Event, Halt, HaltBy, NotifySent, SnapshotEvent, TargetRef,
};
use pbl_account::ids;
use pbl_account::reconcile::closed_query_from;
use pbl_account::snapshot::Snapshot;
use pbl_account::time::{Millis, TradingDate};
use pbl_notify::Kind as Notify;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, RwLock};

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
    /// A holding change that the order lists do not explain yet is waited for (R5, R7): no `RECONCILE` was written and no plan is
    /// made from this check. The check carries `RECONCILE_STALE`.
    pub reconcile_deferred: bool,
    pub halted_by_check: Vec<Code>,
    /// No read was made (reads were stopped by H3, or nothing to read with).
    pub skipped: bool,
}

pub struct Gateway {
    pub core: Mutex<Core>,
    pub broker: RwLock<Option<Arc<Broker>>>,
    pub token: Mutex<Option<Arc<dyn TokenControl>>>,
    pub clock: Arc<dyn GwClock>,
    pub settings: Settings,
    pub push: Arc<dyn PushOut>,
    pub sched: Mutex<SchedState>,
    pub(crate) check_gate: Mutex<()>,
    /// When a position change that the lists do not explain was first seen, per symbol (R5 with R7). In memory: a restart starts the
    /// wait over, which only delays the verdict.
    unexplained_since: Mutex<BTreeMap<String, Millis>>,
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
        Gateway {
            core: Mutex::new(core),
            broker: RwLock::new(None),
            token: Mutex::new(None),
            clock,
            settings,
            push,
            sched: Mutex::new(SchedState::default()),
            check_gate: Mutex::new(()),
            unexplained_since: Mutex::new(BTreeMap::new()),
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

    pub fn set_broker(&self, broker: Arc<Broker>, token: Option<Arc<dyn TokenControl>>) {
        *self.broker.write().unwrap() = Some(broker);
        *self.token.lock().unwrap() = token;
    }

    pub fn window_inputs(
        &self,
        core: &Core,
        now: Millis,
    ) -> (Option<TradingDate>, Option<TradingDate>, TradingDate) {
        let creation = core
            .view
            .genesis
            .as_ref()
            .map(|g| g.creation_trading_date)
            .unwrap_or_else(|| nytime::ny_date(now));
        let last = core
            .view
            .last_reconcile
            .as_ref()
            .map(|r| nytime::ny_date(r.at));
        let open_day = core
            .view
            .orders
            .values()
            .filter(|o| !o.tracked.state.is_terminal())
            .map(|o| nytime::ny_date(o.ordered_at.unwrap_or(o.recorded_at)))
            .min();
        (last, open_day, creation)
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

    /// Queues a notification if N4 allows it, after recording the `NOTIFY_SENT` (the record comes first).
    pub(crate) fn queue_notify(
        &self,
        core: &mut Core,
        out: &mut Vec<Notify>,
        kind: Notify,
        now: Millis,
    ) {
        if may_notify(&core.view, kind, now) {
            let ev = Event::NotifySent(NotifySent {
                k: kind.key().to_string(),
            });
            if core.commit(now, &ev).is_ok() {
                out.push(kind);
            }
        }
    }

    pub(crate) fn send_notifications(&self, kinds: Vec<Notify>) {
        let now = self.clock.now();
        for k in kinds {
            self.push.send(k, now.0.div_euclid(1000).max(0) as u64);
        }
    }

    /// A system halt (H1): written to the ledger, announced once (H6).
    pub(crate) fn halt_system(
        &self,
        core: &mut Core,
        out: &mut Vec<Notify>,
        codes: Vec<Code>,
        order_ids: Option<Vec<String>>,
        now: Millis,
    ) {
        log_halt(&codes);
        let ev = Event::Halt(Halt {
            codes,
            by: HaltBy::System,
            order_ids,
        });
        let _ = core.commit(now, &ev);
        self.queue_notify(core, out, Notify::Attention, now);
    }

    /// What the scheduler does on each beat: write halts the ledger could not take earlier, and run the check that is due.
    /// Returns the kind it ran.
    pub fn tick(&self) -> Option<CheckKind> {
        let now = self.clock.now();
        let cfg = self.config();
        let mut notify = Vec::new();
        {
            let mut core = self.core.lock().unwrap();
            if core.flush_system_halts(now) {
                // H6: a halt that was held back by the ledger is announced when it is finally written
                self.queue_notify(&mut core, &mut notify, Notify::Attention, now);
            }
        }
        self.send_notifications(notify);
        let due = self.sched.lock().unwrap().due(now, &self.timing(&cfg));
        if let Some(kind) = due {
            self.run_check(kind);
        }
        due
    }

    /// One check. Never panics on a broker answer; every outcome ends in ledger events (or, when reads are stopped, nothing).
    pub fn run_check(&self, kind: CheckKind) -> CheckReport {
        self.run_check_inner(kind, false)
    }

    /// `ignore_stops` is for the owner's resume: after `IP_NOT_ALLOWED` or `AUTH_INVALID` the read that proves the cause is gone
    /// is the one read H3 otherwise forbids.
    pub(crate) fn run_check_inner(&self, kind: CheckKind, ignore_stops: bool) -> CheckReport {
        let _gate = self.check_gate.lock().unwrap();
        let now = self.clock.now();
        let mut notify = Vec::new();

        let (stops_reads, symbols, creation_day, last_day, open_order_day) = {
            let mut core = self.core.lock().unwrap();
            if core.flush_system_halts(now) {
                self.queue_notify(&mut core, &mut notify, Notify::Attention, now);
            }
            let stops = core.all_halt_codes().iter().any(|c| c.stops_reads());
            let symbols: Vec<String> = core
                .view
                .effective_target()
                .map(|t| t.assets.iter().map(|a| a.symbol.clone()).collect())
                .unwrap_or_default();
            let creation = core
                .view
                .genesis
                .as_ref()
                .map(|g| g.creation_trading_date)
                .unwrap_or_else(|| nytime::ny_date(now));
            let last = core
                .view
                .last_reconcile
                .as_ref()
                .map(|r| nytime::ny_date(r.at));
            let open_day = core
                .view
                .orders
                .values()
                .filter(|o| !o.tracked.state.is_terminal())
                .map(|o| nytime::ny_date(o.ordered_at.unwrap_or(o.recorded_at)))
                .min();
            (stops, symbols, creation, last, open_day)
        };
        if stops_reads && !ignore_stops {
            return CheckReport {
                skipped: true,
                ..Default::default()
            };
        }
        let broker = self.broker.read().unwrap().clone();
        let Some(broker) = broker else {
            // no keys yet: nothing can be read. Not an error and not worth a durable CHECK every beat; the scheduler is told
            // so it asks again in five minutes
            self.sched.lock().unwrap().record(kind, now, None, false);
            return CheckReport {
                codes: vec![Code::BrokerUnavailable],
                skipped: true,
                ..Default::default()
            };
        };

        // `ok` is true only for a check that read the broker to the end and was processed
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

        let token = self.token.lock().unwrap().clone();
        if let Some(t) = token
            && let Err(f) = t.authenticate()
        {
            sched_note(None, None, None, false, false);
            let report = self.fail_check(f, &mut notify);
            self.send_notifications(notify);
            return report;
        }
        let mut obs = match broker.observe(now, &symbols, &*self.clock) {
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

        // the closed-list window (R4): from the earlier of the last reconcile day and the oldest live order, never open-ended
        let cfg = self.config();
        let (from_kst, to_kst) = order_window(last_day, open_order_day, creation_day, now);
        let lists = match broker.orders(&from_kst, &to_kst, &*self.clock) {
            Ok(l) => l,
            Err(f) => {
                sched_note(day, open, close, true, false);
                let report = self.fail_check(f, &mut notify);
                self.send_notifications(notify);
                return report;
            }
        };
        // the order lists were read after the holdings: a fill landing in between would show in the lists and not in the
        // holdings, which R5 would report as an unexplained position. Holdings are read once more, after the lists.
        let mut lists = lists;
        match broker.holding_quantities() {
            Ok(after) => {
                let mut first: Vec<(String, u64)> = obs
                    .snapshot
                    .holdings
                    .iter()
                    .map(|h| (h.symbol.clone(), h.qty))
                    .collect();
                first.sort();
                obs.holdings_stable &= after == first;
            }
            Err(f) => {
                sched_note(day, open, close, true, false);
                let report = self.fail_check(f, &mut notify);
                self.send_notifications(notify);
                return report;
            }
        }
        // the closes come last: the reads that the stability of the observation depends on (quotes and spread, the lists, the
        // holdings again) are one tight bracket, and a slow candle read cannot widen it (DA-R7)
        let ask = {
            let core = self.core.lock().unwrap();
            closes_to_ask(&core.view, &obs.snapshot, &lists, now)
        };
        lists.closes = ask.read(|symbols| broker.closes(symbols, &*self.clock).unwrap_or_default());

        let report = {
            let mut core = self.core.lock().unwrap();
            self.process(&mut core, kind, &cfg, obs, lists, &mut notify)
        };
        // an observation that disagreed with itself is not a completed check
        let done =
            !report.codes.contains(&Code::SnapshotInconsistent) || report.reconcile_ok.is_some();
        sched_note(day, open, close, true, done);
        self.send_notifications(notify);
        report
    }

    fn record_defer(&self, code: Code, notify: &mut Vec<Notify>) {
        let now = self.clock.now();
        let mut core = self.core.lock().unwrap();
        let _ = notify;
        if code == Code::UnclassifiedResponse {
            let _ = core.commit(now, &Event::Error(ErrorEvent { code }));
        }
        let _ = core.commit(
            now,
            &Event::Check(CheckEvent {
                codes: vec![code],
                plan_hash: None,
                forced_plan_hash: None,
            }),
        );
    }

    fn fail_check(&self, fail: ReadFail, notify: &mut Vec<Notify>) -> CheckReport {
        let now = self.clock.now();
        match fail {
            ReadFail::Halt(code) => {
                let mut core = self.core.lock().unwrap();
                // a halt for the same code is not written twice while it is still in force
                if !core.all_halt_codes().contains(&code) {
                    self.halt_system(&mut core, notify, vec![code], None, now);
                }
                CheckReport {
                    halted_by_check: vec![code],
                    skipped: true,
                    ..Default::default()
                }
            }
            ReadFail::Defer(code) => {
                self.record_defer(code, notify);
                CheckReport {
                    codes: vec![code],
                    skipped: true,
                    ..Default::default()
                }
            }
        }
    }

    fn process(
        &self,
        core: &mut Core,
        kind: CheckKind,
        cfg: &Config,
        obs: Observation,
        lists: OrderLists,
        notify: &mut Vec<Notify>,
    ) -> CheckReport {
        let mut report = CheckReport::default();
        let now = obs.snapshot.taken_at;

        // T2: a pending target becomes valid at its time
        if let Some(p) = core.view.pending.clone()
            && now >= p.effective_at
        {
            let _ = core.commit(
                now,
                &Event::TargetEffective(TargetRef {
                    target_hash: p.hash,
                }),
            );
        }

        if !obs.holdings_stable {
            // the parts of this observation disagree: nothing is recorded from it, the next check reads again
            report.codes.push(Code::SnapshotInconsistent);
            return self.finish_check(core, now, report);
        }
        let mut snap = obs.snapshot.clone();
        snap.session.cutoff_at = snap.session.cutoff(cfg);
        let Ok(hash) = snap.hash().map(|h| canon::hex(&h)) else {
            report.codes.push(Code::SnapshotInconsistent);
            return self.finish_check(core, now, report);
        };
        if core
            .commit(
                now,
                &Event::Snapshot(Box::new(SnapshotEvent {
                    snapshot_hash: hash.clone(),
                    snapshot: snap.clone(),
                })),
            )
            .is_err()
        {
            report.halted_by_check = core.memory_halt_codes();
            return report;
        }

        // ---- reconcile (R2, R9, L8)
        let recon = self.reconcile_phase(core, cfg, &snap, &hash, &lists, now, notify, &mut report);
        report.reconcile_ok = recon;

        // ---- plan states that follow the broker's lists
        self.settle_plans(core, now, recon == Some(true));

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
                plans: kind.plans(),
                now,
            },
            &mut new_id,
        );
        record_plan(core, judged, now, &mut report, notify);
        self.finish_check(core, now, report)
    }

    fn finish_check(&self, core: &mut Core, now: Millis, mut report: CheckReport) -> CheckReport {
        report.codes.sort();
        report.codes.dedup();
        let _ = core.commit(
            now,
            &Event::Check(CheckEvent {
                codes: report.codes.clone(),
                plan_hash: report.plan_hash.clone(),
                forced_plan_hash: report.forced_plan_hash.clone(),
            }),
        );
        report
    }

    /// The reconcile (R2, R9, L8): the judgment decides, one ledger transaction records it. Returns `Some(ok)` when a reconcile
    /// ran to its end.
    #[allow(clippy::too_many_arguments)]
    fn reconcile_phase(
        &self,
        core: &mut Core,
        cfg: &Config,
        snap: &Snapshot,
        hash: &str,
        lists: &OrderLists,
        now: Millis,
        notify: &mut Vec<Notify>,
        report: &mut CheckReport,
    ) -> Option<bool> {
        let since = self.unexplained_since.lock().unwrap().clone();
        let judged = judge_reconcile(&ReconcileJudgmentInput {
            view: &core.view,
            config: cfg,
            snapshot: snap,
            snapshot_hash: hash,
            lists,
            now,
            unexplained_since: &since,
        });
        *self.unexplained_since.lock().unwrap() = judged.unexplained_since;
        if judged.deferred {
            report.reconcile_deferred = true;
            report.codes.push(Code::ReconcileStale);
        }
        if !commit_list(core, now, &judged.events) {
            // nothing of the list is in the ledger; the failure is in memory as a halt (L3)
            return None;
        }
        // The list is in force, `NOTIFY_SENT` with it, so its notice goes out (N4 would block the next one).
        notify.extend(judged.notify);
        judged.reconcile_ok
    }

    /// P13 and P11 after the reconcile: the judgment decides from the ledger state with the reconcile in force, one ledger
    /// transaction records it. A failure is a memory halt (L3); the next check settles again.
    fn settle_plans(&self, core: &mut Core, now: Millis, reconcile_ok: bool) {
        let events = judge_settlement(&core.view, now, reconcile_ok);
        if !events.is_empty() {
            let _ = core.commit_all(now, &events);
        }
    }
}

/// The plan phase (P3-P12): the judgment decided, one ledger transaction records it, and its notices go out once the list is
/// in force.
fn record_plan(
    core: &mut Core,
    judged: PlanJudgment,
    now: Millis,
    report: &mut CheckReport,
    notify: &mut Vec<Notify>,
) {
    report.codes.extend(judged.codes);
    report.halted_by_check.extend(judged.halted_by_check);
    report.plan_hash = judged.plan_hash;
    report.forced_plan_hash = judged.forced_plan_hash;
    for ev in &judged.events {
        if let Event::Halt(h) = ev {
            log_halt(&h.codes);
        }
    }
    if commit_list(core, now, &judged.events) {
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

/// Commits one judgment's list in one ledger transaction (section 8.11 L3). Returns whether the list is in force: committed,
/// or committed with only the anchor write failing. A list that is not in the ledger is a memory halt.
fn commit_list(core: &mut Core, now: Millis, events: &[Event]) -> bool {
    if events.is_empty() {
        return true;
    }
    let head = core.view.head_seq;
    core.commit_all(now, events).is_ok() || core.view.head_seq != head
}

/// The KST dates the closed-list query reads (R4): widened by a day on each side so the New York trading days are covered.
pub(crate) fn order_window(
    last_reconcile_day: Option<TradingDate>,
    earliest_open_order_day: Option<TradingDate>,
    creation_day: TradingDate,
    now: Millis,
) -> (String, String) {
    let from = closed_query_from(last_reconcile_day, earliest_open_order_day, creation_day);
    let from_kst = nytime::date_of_day(nytime::day_number(from) - 1).to_string();
    let today_kst = TradingDate::parse(&nytime::kst_date_string(now)).unwrap_or(from);
    let to_kst = nytime::date_of_day(nytime::day_number(today_kst) + 1).to_string();
    (from_kst, to_kst)
}
