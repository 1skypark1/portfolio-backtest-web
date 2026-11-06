//! The check: observe, reconcile, plan, record (section 8.5 P2-P13, 8.9, 8.11 L8).
//!
//! The reads happen without the core lock (they take seconds and the API must keep answering); the decisions and every ledger
//! write happen in one locked pass over the finished observation, so a plan is always made from one consistent snapshot.

use crate::broker::{Broker, FillInfo, Observation, OrderLists, ReadFail};
use crate::clock::GwClock;
use crate::core::Core;
use crate::nytime;
use crate::push::PushOut;
use crate::schedule::{CheckKind, DayFacts, SchedState, Timing, due_reason};
use crate::settings::Settings;
use crate::view::{OrderRec, breached_set};
use pbl_account::canon;
use pbl_account::code::{Code, Kind as CodeKind};
use pbl_account::config::Config;
use pbl_account::event::{
    CheckEvent, ErrorEvent, Event, ExternalOrder, FillObserved, Halt, HaltBy, ManualMatched,
    NotifySent, OrderObserved, PlanProposed, PlanStateEvent, ReconcileEvent, SnapshotEvent,
    TargetRef,
};
use pbl_account::halt::mismatch_halt;
use pbl_account::ids;
use pbl_account::money::Decimal;
use pbl_account::order::{Origin, observed_state};
use pbl_account::plan::{
    GateContext, Outcome, Plan, PlanError, PlanInput, Reason, check_invariants, make_plan,
};
use pbl_account::plan_state::{ListedPlan, PlanState, expired_at, should_announce, superseded_by};
use pbl_account::reconcile::{
    BrokerOrder, Classified, LedgerOrder, PlanView, ReconcileInput, closed_query_from,
    first_reconcile, first_reconcile_due, plan_fully_matched, reconcile,
};
use pbl_account::snapshot::{Side, Snapshot};
use pbl_account::time::{Millis, TradingDate};
use pbl_notify::Kind as Notify;
use std::collections::{BTreeMap, BTreeSet};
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

pub(crate) fn dec_bp(avg: Decimal, reference: Decimal) -> Option<i64> {
    let r = reference.micros();
    if r <= 0 {
        return None;
    }
    i64::try_from((avg.micros() - r) * 10_000 / r).ok()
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

    /// DA7: the ledger tolerates one event of anchor lag (a crash between commit and anchor); more means the anchor was not
    /// written for several commits or the tail was forged after it. Logged and announced.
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
        let last = core
            .view
            .notify_sent
            .get(kind.key())
            .map(|m| m.0.div_euclid(1000));
        if pbl_notify::may_send(last, now.0.div_euclid(1000)) {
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
        crate::logline(&format!(
            "HALT {}",
            codes
                .iter()
                .map(|c| c.as_str())
                .collect::<Vec<_>>()
                .join(",")
        ));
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
        lists.closes = self.collect_closes(&broker, &obs, &lists, now);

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

    /// The day a fill that this check records belongs to: the broker's fill time, else the order's day if the fill is seen on it.
    fn live_fill_day(b: &BrokerOrder, info: &FillInfo, now: Millis) -> Option<TradingDate> {
        info.filled_day.or_else(|| {
            let d = nytime::ny_date(b.ordered_at);
            (d == nytime::ny_date(now)).then_some(d)
        })
    }

    /// R8: the closes a fill can be compared with. Only days that have closed are asked for: after today's close, or an earlier day.
    /// A broker that cannot answer leaves the field empty for now; the next check after the close asks again.
    fn collect_closes(
        &self,
        broker: &Broker,
        obs: &Observation,
        lists: &OrderLists,
        now: Millis,
    ) -> BTreeMap<(String, TradingDate), Decimal> {
        let today = obs.snapshot.trading_date;
        let after_close = obs.snapshot.session.close_at.is_some_and(|c| now >= c);
        let closed = |day: TradingDate| day < today || (day == today && after_close);
        let mut symbols: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        {
            let core = self.core.lock().unwrap();
            let v = &core.view;
            for f in v.fills_awaiting_close(now) {
                if let (Some(o), Some(day)) = (v.orders.get(&f.order_id), v.fill_day(f))
                    && closed(day)
                {
                    symbols.insert(o.symbol.clone());
                }
            }
            // fills that this very check will record
            for b in &lists.orders {
                let known = v.order_fills.get(&b.order_id).copied().unwrap_or(0);
                let day = lists
                    .fills
                    .get(&b.order_id)
                    .and_then(|i| Self::live_fill_day(b, i, now));
                if b.filled_qty > known && day.is_some_and(closed) {
                    symbols.insert(b.symbol.clone());
                }
            }
        }
        if symbols.is_empty() {
            return BTreeMap::new();
        }
        let symbols: Vec<String> = symbols.into_iter().collect();
        // only days that have closed: the candle of today before the close is not a close
        let mut closes = broker.closes(&symbols, &*self.clock).unwrap_or_default();
        closes.retain(|(_, day), _| closed(*day));
        closes
    }

    /// Writes the close difference for fills recorded earlier, once their day's close is known. The same fill is written again
    /// with the field filled in (the view keeps one row per `(orderId, observedAt)`).
    fn commit_close_updates(
        &self,
        core: &mut Core,
        closes: &BTreeMap<(String, TradingDate), Decimal>,
        now: Millis,
    ) {
        if closes.is_empty() {
            return;
        }
        let todo: Vec<FillObserved> = {
            let v = &core.view;
            v.fills_awaiting_close(now)
                .into_iter()
                .filter_map(|f| {
                    let symbol = v.orders.get(&f.order_id)?.symbol.clone();
                    let close = *closes.get(&(symbol, v.fill_day(f)?))?;
                    let mut e = f.event.clone();
                    e.diff_vs_close_bp = Some(dec_bp(e.avg_price_usd, close)?);
                    Some(e)
                })
                .collect()
        };
        for e in todo {
            let _ = core.commit(now, &Event::FillObserved(e));
        }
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
        if kind.plans() {
            self.plan_phase(core, cfg, &snap, &obs, &mut report, now, notify);
        } else if core.is_halted() {
            // the halts are added to what the check already found (a wait for the lists stays on record)
            report.codes.extend(core.all_halt_codes());
        }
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

    /// Returns `Some(ok)` when a reconcile ran to its end.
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
        if !core.view.has_reconcile {
            let created = core.view.created_at.unwrap_or(now);
            if !first_reconcile_due(false, created, now, cfg) {
                return None;
            }
            let creation_date = core
                .view
                .genesis
                .as_ref()
                .map(|g| g.creation_trading_date)
                .unwrap_or(snap.trading_date);
            if let Some(fr) = first_reconcile(
                creation_date,
                &lists.orders,
                &core.view.external_ids.clone(),
                hash.to_string(),
            ) {
                for ev in &fr.events {
                    if core.commit(now, ev).is_err() {
                        return None;
                    }
                }
                self.queue_notify(core, notify, Notify::Attention, now);
                return Some(false);
            }
        }

        let ledger_orders: Vec<LedgerOrder> = core
            .view
            .orders
            .values()
            .map(|o| LedgerOrder {
                order_id: o.order_id.clone(),
                tracked: o.tracked,
                recorded_at: o.recorded_at,
            })
            .collect();
        let mut proposed: Vec<_> = core.view.proposed_plans().collect();
        proposed.sort_by_key(|p| p.proposed_seq);
        let plans: Vec<PlanView> = proposed
            .iter()
            .map(|p| PlanView::from_plan(&p.plan, p.state, p.trading_date))
            .collect();
        let holdings_now: BTreeMap<String, u64> = snap
            .holdings
            .iter()
            .map(|h| (h.symbol.clone(), h.qty))
            .collect();
        let matched_legs = core.view.matched_legs.clone();
        let baseline = core.view.baseline.clone();
        let mut out = reconcile(&ReconcileInput {
            now,
            config: cfg,
            ledger_orders: &ledger_orders,
            candidates: &[],
            plans: &plans,
            matched_legs: &matched_legs,
            broker_orders: &lists.orders,
            baseline: baseline.as_ref(),
            holdings_now: &holdings_now,
            usd_cash_now: snap.cash.usd_buying_power,
            snapshot_hash: hash.to_string(),
        });

        let by_id: BTreeMap<&str, &BrokerOrder> = lists
            .orders
            .iter()
            .map(|b| (b.order_id.as_str(), b))
            .collect();
        // legal moves of orders the ledger already holds
        for (id, tracked) in &out.order_check.updates {
            let (Some(b), Some(rec)) = (by_id.get(id.as_str()), core.view.orders.get(id).cloned())
            else {
                continue;
            };
            self.commit_fill_if_new(core, &rec, b, lists, now);
            let ev = observed_event(&rec.origin, b, tracked.state, &lists.fills, None);
            let _ = core.commit(now, &ev);
        }
        // orders the ledger did not know (R4, P13)
        for c in &out.classified {
            match c {
                Classified::Candidate { .. } => {}
                Classified::ManualMatched {
                    order_id,
                    plan_id,
                    leg_no,
                } => {
                    let Some(b) = by_id.get(order_id.as_str()) else {
                        continue;
                    };
                    let state = observed_state(&b.observed())
                        .unwrap_or(pbl_account::order::OrderState::Accepted);
                    let ref_price = core
                        .view
                        .plans
                        .get(plan_id)
                        .and_then(|p| p.plan.legs.iter().find(|l| l.leg_no == *leg_no))
                        .map(|l| l.ref_price_usd);
                    self.commit_fill(core, b, &lists.fills, ref_price, &lists.closes, now);
                    let ev = observed_event(
                        &Origin::Manual,
                        b,
                        state,
                        &lists.fills,
                        Some((plan_id.clone(), *leg_no)),
                    );
                    let _ = core.commit(now, &ev);
                    let _ = core.commit(
                        now,
                        &Event::ManualMatched(ManualMatched {
                            order_id: order_id.clone(),
                            plan_id: plan_id.clone(),
                            leg_no: *leg_no,
                        }),
                    );
                }
                Classified::ManualDifferent { order_id, .. }
                | Classified::External { order_id } => {
                    let Some(b) = by_id.get(order_id.as_str()) else {
                        continue;
                    };
                    let state = observed_state(&b.observed())
                        .unwrap_or(pbl_account::order::OrderState::Accepted);
                    self.commit_fill(core, b, &lists.fills, None, &lists.closes, now);
                    let _ = core.commit(
                        now,
                        &Event::ExternalOrder(ExternalOrder {
                            order_id: b.order_id.clone(),
                            symbol: b.symbol.clone(),
                            side: b.side,
                            qty: b.qty,
                            filled_qty: b.filled_qty,
                            state,
                            ordered_at: b.ordered_at,
                        }),
                    );
                }
            }
        }
        if let Some(h) = mismatch_halt(&out.order_check.findings) {
            let _ = core.commit(now, &h);
            self.queue_notify(core, notify, Notify::Attention, now);
        }
        // R5 with R7: a holding change that no listed order explains may be an order the list has not caught up with. It waits until
        // `listGraceSec` has passed since it was first seen; only then it is `POSITION_UNEXPLAINED`. While it waits, nothing is
        // written as the reconcile and no plan is made (`RECONCILE_STALE`).
        if self.defer_unexplained(&mut out.event, cfg, now) {
            report.reconcile_deferred = true;
            report.codes.push(Code::ReconcileStale);
            self.commit_close_updates(core, &lists.closes, now);
            return None;
        }
        let ok = out.event.ok;
        if core.commit(now, &Event::Reconcile(out.event)).is_err() {
            return None;
        }
        self.commit_close_updates(core, &lists.closes, now);
        Some(ok)
    }

    /// Starts, keeps or ends the wait of each unexplained symbol. When the position change is the only thing wrong and every
    /// unexplained symbol is still inside its wait, the event is emptied (it is not written) and `true` is returned.
    fn defer_unexplained(&self, ev: &mut ReconcileEvent, cfg: &Config, now: Millis) -> bool {
        let grace_ms = i64::from(cfg.list_grace_sec) * 1000;
        let unexplained: BTreeSet<&String> = ev
            .positions
            .iter()
            .filter(|r| r.delta_qty != r.explained_qty)
            .map(|r| &r.symbol)
            .collect();
        let mut since = self.unexplained_since.lock().unwrap();
        // a symbol that is explained now starts over the next time
        since.retain(|s, _| unexplained.contains(s));
        for s in &unexplained {
            since.entry((*s).clone()).or_insert(now);
        }
        // Only when the position change is all that is wrong. With another code in the same reconcile (a mismatch) that reconcile
        // is written, it becomes the next baseline, and a change left out of its codes would be absorbed without a verdict.
        let alone = ev.codes == [Code::PositionUnexplained];
        let waiting =
            alone && !unexplained.is_empty() && since.values().all(|t| now.0 - t.0 < grace_ms);
        if waiting {
            ev.codes.clear();
            ev.ok = true;
        }
        waiting
    }

    fn commit_fill_if_new(
        &self,
        core: &mut Core,
        rec: &OrderRec,
        b: &BrokerOrder,
        lists: &OrderLists,
        now: Millis,
    ) {
        let fills = &lists.fills;
        let known = core.view.order_fills.get(&b.order_id).copied().unwrap_or(0);
        if b.filled_qty > known {
            // the plan's reference price, when this order was matched to a leg
            let ref_price = core
                .view
                .matched_order_of
                .iter()
                .find(|(_, oid)| **oid == rec.order_id)
                .and_then(|((plan_id, leg_no), _)| {
                    core.view
                        .plans
                        .get(plan_id)
                        .and_then(|p| p.plan.legs.iter().find(|l| l.leg_no == *leg_no))
                        .map(|l| l.ref_price_usd)
                });
            self.commit_fill(core, b, fills, ref_price, &lists.closes, now);
        }
    }

    /// R8: one `FILL_OBSERVED` per order and change of its filled quantity, with the difference to the plan's reference price.
    fn commit_fill(
        &self,
        core: &mut Core,
        b: &BrokerOrder,
        fills: &BTreeMap<String, FillInfo>,
        ref_price: Option<Decimal>,
        closes: &BTreeMap<(String, TradingDate), Decimal>,
        now: Millis,
    ) {
        if b.filled_qty == 0 {
            return;
        }
        let Some(info) = fills.get(&b.order_id) else {
            return;
        };
        let Some(avg) = info.avg_price else {
            return;
        };
        let close = Self::live_fill_day(b, info, now)
            .and_then(|day| closes.get(&(b.symbol.clone(), day)).copied());
        let _ = core.commit(
            now,
            &Event::FillObserved(FillObserved {
                order_id: b.order_id.clone(),
                filled_qty: b.filled_qty,
                avg_price_usd: avg,
                fee_usd: info.fee,
                settlement_date: info.settlement,
                observed_at: now,
                diff_vs_ref_bp: ref_price.and_then(|r| dec_bp(avg, r)),
                diff_vs_close_bp: close.and_then(|c| dec_bp(avg, c)),
            }),
        );
    }

    /// P13 and P11 after the reconcile: a plan whose every leg is matched to a fully filled order, with an OK reconcile, is done (an
    /// order that closed unfilled or partly leaves the plan open until its cutoff);
    /// a plan past its cutoff expires.
    fn settle_plans(&self, core: &mut Core, now: Millis, reconcile_ok: bool) {
        let ids: Vec<String> = core
            .view
            .proposed_plans()
            .map(|p| p.plan.plan_id.clone())
            .collect();
        for id in ids {
            let Some(rec) = core.view.plans.get(&id).cloned() else {
                continue;
            };
            let pv = PlanView::from_plan(&rec.plan, rec.state, rec.trading_date);
            let matched: Vec<(String, u32)> = core
                .view
                .matched_order_of
                .keys()
                .filter(|(p, _)| *p == id)
                .cloned()
                .collect();
            let all_final = matched.iter().all(|k| {
                core.view
                    .matched_order_of
                    .get(k)
                    .and_then(|oid| core.view.orders.get(oid))
                    .is_some_and(|o| o.tracked.state == pbl_account::order::OrderState::Filled)
            });
            if reconcile_ok && plan_fully_matched(&pv, &matched) && all_final {
                let _ = core.commit(
                    now,
                    &Event::PlanState(PlanStateEvent {
                        plan_id: id,
                        state: PlanState::Done,
                        code: None,
                    }),
                );
            } else if expired_at(rec.state, rec.plan.cutoff_at, now) {
                let _ = core.commit(
                    now,
                    &Event::PlanState(PlanStateEvent {
                        plan_id: id,
                        state: PlanState::Expired,
                        code: None,
                    }),
                );
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn plan_phase(
        &self,
        core: &mut Core,
        cfg: &Config,
        snap: &Snapshot,
        obs: &Observation,
        report: &mut CheckReport,
        now: Millis,
        notify: &mut Vec<Notify>,
    ) {
        let Some(target) = core.view.effective_target().cloned() else {
            return;
        };
        let ctx = GateContext {
            halt_codes: core.all_halt_codes(),
            unknown_orders: core.view.has_unknown_orders(),
            position_unexplained: core.view.halt.position_unexplained,
            // a reconcile that is waiting for the lists is not a fresh OK one
            last_reconcile: if report.reconcile_deferred {
                None
            } else {
                core.view.reconcile_mark()
            },
            open_orders_reread: Some(obs.reread.clone()),
        };
        let facts = obs.facts.unwrap_or(DayFacts {
            date: snap.trading_date,
            is_first_of_month: false,
            is_last_of_month: false,
        });
        let needs_facts = !matches!(
            target.rule,
            pbl_account::target::Rule::Band { .. } | pbl_account::target::Rule::None {}
        );
        if needs_facts && obs.facts.is_none() {
            report.codes.push(Code::UnclassifiedResponse);
            return;
        }
        let make = |reason: Reason| -> Result<Outcome, PlanError> {
            let mut new_id = || ids::ulid(now.0.max(0) as u64, &random::<10>());
            make_plan(
                &PlanInput {
                    target: &target,
                    snapshot: snap,
                    config: cfg,
                    reason,
                    contribution_usd: None,
                    now,
                    context: &ctx,
                },
                &mut new_id,
            )
        };

        type Chosen = (
            Reason,
            Vec<Plan>,
            Vec<Code>,
            pbl_account::plan::InvariantContext,
        );
        enum Try {
            Plans(Chosen),
            Blocked(Vec<Code>),
            Nothing,
            Failed(PlanError),
        }
        let classify = |reason: Reason, r: Result<Outcome, PlanError>| -> Try {
            match r {
                Ok(Outcome::Plans {
                    plans,
                    display,
                    check,
                }) => Try::Plans((reason, plans, display, check)),
                Ok(Outcome::Halted(c)) | Ok(Outcome::Blocked(c)) => Try::Blocked(c),
                Ok(Outcome::NoAction) => Try::Nothing,
                Err(e) => Try::Failed(e),
            }
        };
        let mut chosen: Option<Chosen> = None;
        let mut hard_error: Option<PlanError> = None;
        let mut blocked = false;
        let due = due_reason(&target.rule, &facts);
        let mut attempts: Vec<Reason> = Vec::new();
        if let Some(r) = due {
            attempts.push(r);
        }
        for (i, r) in attempts.iter().enumerate() {
            let _ = i;
            match classify(*r, make(*r)) {
                Try::Plans(c) => chosen = Some(c),
                Try::Blocked(c) => {
                    blocked = true;
                    report.codes.extend(c);
                }
                Try::Nothing => {}
                Try::Failed(e) => hard_error = Some(e),
            }
        }
        if chosen.is_none() && hard_error.is_none() && !blocked {
            // nothing in the rule: money waiting in the account is a contribution (P4)
            match classify(Reason::Contribution, make(Reason::Contribution)) {
                Try::Plans(c) => chosen = Some(c),
                Try::Blocked(c) => {
                    blocked = true;
                    report.codes.extend(c);
                }
                Try::Nothing => {}
                Try::Failed(e) => hard_error = Some(e),
            }
        }
        if let Some(e) = hard_error {
            self.plan_error(core, report, e, now, notify);
            return;
        }

        // the forced test plan (section 8.11): a full restore computed even without a breach, so every day exercises the planner
        if !blocked && chosen.as_ref().is_none_or(|(r, ..)| *r != Reason::Calendar) {
            match make(Reason::Calendar) {
                Ok(Outcome::Plans { plans, .. }) => {
                    report.forced_plan_hash = plans.first().map(|p| p.plan_hash.clone());
                }
                Err(e) => {
                    self.plan_error(core, report, e, now, notify);
                    return;
                }
                _ => {}
            }
        }

        let Some((reason, plans, display, check)) = chosen else {
            return;
        };
        let mut shown = display;
        for p in &plans {
            match check_invariants(p, snap, &target, cfg, &check) {
                Ok(d) => shown.extend(d),
                Err(e) => {
                    self.plan_error(core, report, e, now, notify);
                    return;
                }
            }
        }
        report.plan_hash = plans.first().map(|p| p.plan_hash.clone());
        let breached = breached_set(&target, snap);
        let today = snap.trading_date;
        let announce = match (reason, core.view.skip.as_ref()) {
            (Reason::Contribution, Some(s)) => {
                !(s.reason == Reason::Contribution && s.trading_date == today)
            }
            (_, skip) => should_announce(skip, reason, &breached, today),
        };
        if !announce {
            return;
        }
        let listed: Vec<ListedPlan> = core
            .view
            .plans
            .values()
            .map(|p| ListedPlan {
                plan_id: p.plan.plan_id.clone(),
                state: p.state,
                reason: p.plan.reason,
            })
            .collect();
        let old = superseded_by(reason, &listed);
        // an unchanged plan is not proposed again: the earlier one is still valid until its cutoff
        let same_legs = |a: &Plan, b: &Plan| -> bool {
            let key = |p: &Plan| -> Vec<(String, Side, u64)> {
                p.legs
                    .iter()
                    .map(|l| (l.symbol.clone(), l.side, l.qty))
                    .collect()
            };
            // `funded` is part of it: when the owner's money arrives the same legs become approvable, and that is a new plan
            a.variant == b.variant && a.funded == b.funded && key(a) == key(b)
        };
        let unchanged = old.len() == plans.len()
            && plans.iter().all(|p| {
                old.iter()
                    .filter_map(|id| core.view.plans.get(id))
                    .any(|rec| same_legs(&rec.plan, p))
            });
        if unchanged {
            return;
        }
        let previous_breached = old
            .first()
            .and_then(|id| core.view.plans.get(id))
            .map(|r| r.breached.clone());
        for id in &old {
            let _ = core.commit(
                now,
                &Event::PlanState(PlanStateEvent {
                    plan_id: id.clone(),
                    state: PlanState::Superseded,
                    code: None,
                }),
            );
        }
        for p in plans {
            if core
                .commit(
                    now,
                    &Event::PlanProposed(Box::new(PlanProposed { plan: p.clone() })),
                )
                .is_ok()
            {
                report.proposed.push(p.plan_id.clone());
            }
        }
        if previous_breached.as_ref() != Some(&breached) || old.is_empty() {
            self.queue_notify(core, notify, Notify::PlanReady, now);
        }
        let _ = shown;
    }

    fn plan_error(
        &self,
        core: &mut Core,
        report: &mut CheckReport,
        e: PlanError,
        now: Millis,
        notify: &mut Vec<Notify>,
    ) {
        let code = e.code();
        if code.kind() == CodeKind::Halt {
            if !core.all_halt_codes().contains(&code) {
                self.halt_system(core, notify, vec![code], None, now);
            }
            report.halted_by_check.push(code);
        }
        report.codes.push(code);
    }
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

fn observed_event(
    origin: &Origin,
    b: &BrokerOrder,
    state: pbl_account::order::OrderState,
    fills: &BTreeMap<String, FillInfo>,
    link: Option<(String, u32)>,
) -> Event {
    Event::OrderObserved(OrderObserved {
        order_id: b.order_id.clone(),
        origin: *origin,
        symbol: b.symbol.clone(),
        side: b.side,
        qty: b.qty,
        filled_qty: b.filled_qty,
        state,
        avg_fill_price_usd: fills.get(&b.order_id).and_then(|f| f.avg_price),
        plan_id: link.as_ref().map(|l| l.0.clone()),
        leg_no: link.map(|l| l.1),
    })
}
