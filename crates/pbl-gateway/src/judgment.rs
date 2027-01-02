//! The check judgment: what the ledger should record after a check has read the broker (section 8.5 P2-P13, R2-R9, 8.11 L3,
//! L8).
//!
//! A judgment is a value function. It takes the ledger state ([`LedgerState`]), the observation, the order lists, the clock
//! reading and the configuration, and returns the events to commit, in the order they must be committed, plus the report
//! facts. It holds no [`crate::core::Core`], does no I/O and reads no clock or randomness (plan ids come from a generator the
//! caller passes), so a rule is tested by folding events into a view, calling it and asserting the list (no fake HTTP server,
//! temporary ledger or token lock). It reads the ledger state only through the [`LedgerState`] queries, never the fold's raw
//! fields. The check loop commits each list in one ledger transaction and notifies.
//!
//! A check asks, in this order:
//! - what to read: whether reads are stopped (H3), the target's symbols and the closed-list window (R4, [`judge_reads`]) and,
//!   once the lists are in, which closes (R8, [`closes_to_ask`]);
//! - what a read that failed records (H1, H6, [`judge_read_failure`]);
//! - whether a pending target is in force (T2, [`judge_target`]) and whether the observation can be used (P2,
//!   [`judge_observation`]);
//! - the reconcile ([`judge_reconcile`]): orders and fills the lists show (R4, R8), the external and the manually matched
//!   order (P13), the mismatch halt (R5), the wait for a position change the lists do not explain yet (R7) and the first
//!   reconcile (L8). The first and the regular reconcile have the same shape: events out;
//! - the plan settlement with the reconcile in force (P11, P13, [`judge_settlement`]);
//! - the plan phase (P3-P12 and the forced plan of section 8.11, [`judge_plan`]);
//! - the check's own record ([`check_record`]).

use crate::broker::{FillInfo, Observation, OrderLists, ReadFail};
use crate::nytime;
use crate::schedule::{DayFacts, due_reason};
use crate::view::{LedgerState, LedgerView, OrderRec, breached_set};
use pbl_account::canon;
use pbl_account::code::{Code, Kind as CodeKind};
use pbl_account::config::Config;
use pbl_account::event::{
    CheckEvent, ErrorEvent, Event, ExternalOrder, FillObserved, Halt, HaltBy, ManualMatched,
    NotifySent, OrderObserved, PlanProposed, PlanStateEvent, PositionRow, ReconcileEvent,
    SnapshotEvent, TargetRef,
};
use pbl_account::halt::mismatch_halt;
use pbl_account::money::Decimal;
use pbl_account::order::{ListKind, OrderState, Origin, observed_state};
use pbl_account::plan::{
    GateContext, InvariantContext, Outcome, Plan, PlanError, PlanInput, Reason, check_invariants,
    make_plan,
};
use pbl_account::plan_state::{PlanState, expired_at, should_announce, superseded_by};
use pbl_account::reconcile::{
    Baseline, BrokerOrder, Classified, PlanView, ReconcileInput, closed_query_from,
    first_reconcile, first_reconcile_due, missed_orders, plan_fully_matched, reconcile,
};
use pbl_account::snapshot::{OpenOrder, Side, Snapshot, is_won_symbol};
use pbl_account::target::Rule;
use pbl_account::time::{Millis, TradingDate};
use pbl_notify::Kind as Notify;
use std::collections::{BTreeMap, BTreeSet};

/// R4: the KST dates the closed-list query reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrderWindow {
    pub from_kst: String,
    pub to_kst: String,
}

/// How many days before the ledger's creation day the closed list is read until there is a `RECONCILE`. An order placed before that
/// day can fill just before the first check, which must see it (R7). An order placed after the last close before a long weekend fills
/// four days later; a week leaves room for one more closed day or two.
const FIRST_LOOKBACK_DAYS: i64 = 7;

/// R4: the window of the closed-list query. From the earlier of the last reconcile's day and the oldest live order's day
/// ([`FIRST_LOOKBACK_DAYS`] before the creation day until there is a reconcile), never open-ended; widened by a day on each side so
/// the New York trading days are covered. It also reaches back to every order whose listed fill is not in the baseline yet: a check that waits (R7) must read
/// that order again, or the next one takes the fill as settled without its share. That bound is the order's own KST day (the
/// plan's day for an order matched to a plan), with no day added. An order that only this bound brings into view is then never
/// older than the bound, so it cannot widen the window again and start one wait after another.
///
/// An order with a wait in `waits` is read until that wait is over in the same way, also when the baseline has its fill already: what
/// the lists do with it meanwhile has a wait of its own. The ledger does not know the day of one that only the first reconcile saw
/// (L8) and that only the baseline has, so the window stays where that reconcile had it.
pub fn order_window(view: &dyn LedgerState, waits: &FillWaits, now: Millis) -> OrderWindow {
    let creation = view
        .creation_trading_date()
        .unwrap_or_else(|| nytime::ny_date(now));
    let last = view.reconcile_mark().map(|r| nytime::ny_date(r.at));
    let open = view.oldest_live_order_day();
    let before_any = nytime::date_of_day(nytime::day_number(creation) - FIRST_LOOKBACK_DAYS);
    let from = closed_query_from(last, open, before_any);
    let today_kst = TradingDate::parse(&nytime::kst_date_string(now)).unwrap_or(from);
    let covering = |day| nytime::date_of_day(nytime::day_number(day) - 1);
    let in_baseline = |id: &String| {
        view.baseline()
            .is_some_and(|b| b.order_fills.contains_key(id))
    };
    let waiting = waits.keys().filter_map(|id| {
        let day = view.order_kst_day(id);
        day.or_else(|| in_baseline(id).then(|| covering(before_any)))
    });
    OrderWindow {
        from_kst: waiting
            .chain(view.oldest_unbaselined_order_kst_day())
            .fold(covering(from), TradingDate::min)
            .to_string(),
        to_kst: nytime::date_of_day(nytime::day_number(today_kst) + 1).to_string(),
    }
}

/// O10: the window an order ack reads the closed list in. That of a check, reaching back to the day of the order it names as
/// well: an order that is too old for a check's window must not look like one that the broker does not have.
pub fn ack_window(
    view: &dyn LedgerState,
    waits: &FillWaits,
    order_id: &str,
    now: Millis,
) -> OrderWindow {
    let mut window = order_window(view, waits, now);
    if let Some(day) = view.order_kst_day(order_id) {
        // both are YYYY-MM-DD
        window.from_kst = window.from_kst.min(day.to_string());
    }
    window
}

/// What a check reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reads {
    /// H3: a halt in force stops the reads (`IP_NOT_ALLOWED`, `AUTH_INVALID`); only the owner's resume reads once more.
    pub stopped: bool,
    /// The target's symbols, whose quotes the observation reads.
    pub symbols: Vec<String>,
    pub window: OrderWindow,
}

/// What a check reads, given the halt codes in force (the ledger's and those that could not be written yet).
pub fn judge_reads(
    view: &dyn LedgerState,
    halt_codes: &[Code],
    waits: &FillWaits,
    now: Millis,
) -> Reads {
    Reads {
        stopped: halt_codes.iter().any(|c| c.stops_reads()),
        symbols: view
            .effective_target()
            .map(|t| t.assets.iter().map(|a| a.symbol.clone()).collect())
            .unwrap_or_default(),
        window: order_window(view, waits, now),
    }
}

/// What a read that failed records.
#[derive(Debug, Default)]
pub struct ReadFailJudgment {
    /// The events to commit, in commit order, as one ledger transaction. May be empty.
    pub events: Vec<Event>,
    /// Notifications to send once `events` are committed. Their `NOTIFY_SENT` records are in `events`.
    pub notify: Vec<Notify>,
    /// The halt code the failure raised (H1), whether or not it was written now.
    pub halted_by_check: Vec<Code>,
    /// The deferral code the check carries.
    pub codes: Vec<Code>,
}

/// A read that failed. A halt (H1, H3) is written with its notice (H6) unless one with the same code is in force; a deferral is
/// the check's `CHECK` with its code, after an `ERROR` when the broker's answer was not recognised.
pub fn judge_read_failure(
    view: &dyn LedgerState,
    halt_codes: &[Code],
    fail: ReadFail,
    now: Millis,
) -> ReadFailJudgment {
    let mut j = ReadFailJudgment::default();
    match fail {
        ReadFail::Halt(code) => {
            j.halted_by_check.push(code);
            system_halt(view, halt_codes, code, now, &mut j.events, &mut j.notify);
        }
        ReadFail::Defer(code) => {
            if code == Code::UnclassifiedResponse {
                j.events.push(Event::Error(ErrorEvent { code }));
            }
            j.codes.push(code);
            j.events
                .push(Event::Check(check_record(&j.codes, None, None)));
        }
    }
    j
}

/// A check's `CHECK`: its block, deferral and halt codes, each once and in order, with the plan hashes it computed.
pub fn check_record(
    codes: &[Code],
    plan_hash: Option<String>,
    forced_plan_hash: Option<String>,
) -> CheckEvent {
    let mut codes = codes.to_vec();
    codes.sort();
    codes.dedup();
    CheckEvent {
        codes,
        plan_hash,
        forced_plan_hash,
    }
}

/// H1 with H6: a system halt for `code` and its attention notice, unless a halt with that code is in force.
fn system_halt(
    view: &dyn LedgerState,
    halt_codes: &[Code],
    code: Code,
    now: Millis,
    events: &mut Vec<Event>,
    notify: &mut Vec<Notify>,
) {
    if halt_codes.contains(&code) {
        return;
    }
    events.push(Event::Halt(Halt {
        codes: vec![code],
        by: HaltBy::System,
        order_ids: None,
    }));
    queue_notice(view, Notify::Attention, now, events, notify);
}

/// T2: a pending target becomes valid at its time.
pub fn judge_target(view: &dyn LedgerState, now: Millis) -> Vec<Event> {
    match view.pending_target() {
        Some(p) if now >= p.effective_at => vec![Event::TargetEffective(TargetRef {
            target_hash: p.hash.clone(),
        })],
        _ => Vec::new(),
    }
}

/// An observation the check may use: stamped with its cutoff, and its hash.
#[derive(Debug)]
pub struct Stamped {
    pub snapshot: Snapshot,
    pub hash: String,
}

impl Stamped {
    /// The `SNAPSHOT` that records it.
    pub fn record(&self) -> Event {
        Event::Snapshot(Box::new(SnapshotEvent {
            snapshot_hash: self.hash.clone(),
            snapshot: self.snapshot.clone(),
        }))
    }
}

/// P2: an observation that disagrees with itself is not used (`SNAPSHOT_INCONSISTENT`; the next check reads again): its
/// holdings moved while it was read, or `holdings_again`, read once more after the order lists, differ from them (a fill
/// landing in between would show in the lists and not in the holdings, which R5 would report as an unexplained position). A
/// usable one is stamped with its cutoff and hashed.
pub fn judge_observation(
    obs: &Observation,
    holdings_again: &[(String, u64)],
    cfg: &Config,
) -> Result<Stamped, Code> {
    let mut first: Vec<(String, u64)> = obs
        .snapshot
        .holdings
        .iter()
        .map(|h| (h.symbol.clone(), h.qty))
        .collect();
    first.sort();
    if !obs.holdings_stable || holdings_again != first.as_slice() {
        return Err(Code::SnapshotInconsistent);
    }
    let mut snapshot = obs.snapshot.clone();
    snapshot.session.cutoff_at = snapshot.session.cutoff(cfg);
    let hash = snapshot
        .hash()
        .map(|h| canon::hex(&h))
        .map_err(|_| Code::SnapshotInconsistent)?;
    Ok(Stamped { snapshot, hash })
}

/// The listed fills that the holdings may not show yet (R7): per order id, each filled quantity that the lists moved to, up or down
/// (a fill that they take back, O9), with the time it was first seen. The holdings get `listGraceSec` from then on to catch up with
/// it. Every quantity has its own wait, because the holdings that catch up with a later share say nothing of an earlier one.
pub type FillWaits = BTreeMap<String, BTreeMap<u64, FillWait>>;

/// The wait for the holdings to follow one listed fill (R7).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FillWait {
    pub since: Millis,
    pub began_for: ListedChange,
    /// An earlier fill of the symbol may still reach the holdings as a change that R5 counts for this one, so holdings that add up
    /// do not end this wait.
    pub ambiguous: bool,
}

/// What the lists did when a [`FillWait`] began.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListedChange {
    /// They showed more of the order filled.
    NewFill,
    /// They took a fill back.
    TakenBack,
    /// They showed a fill again that they had taken back.
    Returned,
}

/// R7: less than `listGraceSec` has passed since `since`.
fn in_grace(since: Millis, cfg: &Config, now: Millis) -> bool {
    now.0 - since.0 < i64::from(cfg.list_grace_sec) * 1000
}

/// A position change of one symbol that the lists do not explain, as it was when its wait began (R5, R7).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChangeWait {
    pub since: Millis,
    /// How far the holdings had moved.
    pub delta_qty: i64,
    /// How much of it the lists explained.
    pub explained_qty: i64,
    /// The baseline that both were counted from.
    pub baseline_at: Millis,
    /// The wait began again for a later change. It does so only once until a check finds nothing unexplained for the symbol, so a
    /// change that no order explains cannot hide behind one lagging order after the other.
    pub restarted: bool,
}

impl ChangeWait {
    /// Whether the change that this wait began for is settled, so what is unexplained now came after it: the lists have explained
    /// as much since, the holdings have moved back by as much (they caught up with a fill that the lists showed first), or it was
    /// reported (a `RECONCILE` moved the baseline) and the owner has accepted the report.
    fn settled(&self, row: &PositionRow, baseline_at: Millis, report_open: bool) -> bool {
        if baseline_at != self.baseline_at {
            return !report_open;
        }
        let unexplained = self.delta_qty - self.explained_qty;
        let covers =
            |moved: i64| moved.signum() == unexplained.signum() && moved.abs() >= unexplained.abs();
        // the wait began with a fill on the lists that the holdings lacked, and not with a change that no order explains
        let fill_came_first = covers(-self.explained_qty);
        covers(row.explained_qty - self.explained_qty)
            || (fill_came_first && covers(self.delta_qty - row.delta_qty))
    }
}

fn any_in_grace(waits: &BTreeMap<u64, FillWait>, cfg: &Config, now: Millis) -> bool {
    waits.values().any(|w| in_grace(w.since, cfg, now))
}

/// Everything the reconcile judgment decides from.
pub struct ReconcileJudgmentInput<'a> {
    pub view: &'a dyn LedgerState,
    pub config: &'a Config,
    /// The observation the lists were read with, already stamped with its cutoff.
    pub snapshot: &'a Snapshot,
    pub snapshot_hash: &'a str,
    pub lists: &'a OrderLists,
    pub now: Millis,
    /// The position changes that the lists do not explain, per symbol (R7). Kept in memory by the caller.
    pub unexplained_waits: &'a BTreeMap<String, ChangeWait>,
    /// The late orders seen so far: the orders that the baseline did not see although they are older. The number is how many of the
    /// order's filled shares are taken to be in the baseline's holdings already ([`track_late_orders`]); any more came after the
    /// baseline (R5). Kept in memory by the caller.
    pub late_orders: &'a BTreeMap<String, u64>,
    /// The listed fills that the holdings may lack (R7). Kept in memory by the caller.
    pub fill_waits: &'a FillWaits,
}

/// The reconcile judgment's answer.
#[derive(Debug, Default)]
pub struct ReconcileJudgment {
    /// The events to commit, in commit order, as one ledger transaction (section 8.11 L3). May be empty.
    pub events: Vec<Event>,
    /// Notifications to send once `events` are committed. Their `NOTIFY_SENT` records are in `events`.
    pub notify: Vec<Notify>,
    /// `Some(ok)` when a reconcile ran to its end (R9): the first reconcile counts as a failed one.
    pub reconcile_ok: Option<bool>,
    /// A holding change that no listed order explains yet, or a fill that the holdings may not have yet, is waited for (R7): no
    /// `RECONCILE` is in `events`.
    pub deferred: bool,
    /// The position changes that the lists do not explain after this judgment (R7).
    pub unexplained_waits: BTreeMap<String, ChangeWait>,
    /// The late orders after this judgment (R5).
    pub late_orders: BTreeMap<String, u64>,
    /// The listed fills that the holdings may lack after this judgment (R7).
    pub fill_waits: FillWaits,
}

/// R8: the basis points `avg` is away from `reference`.
fn dec_bp(avg: Decimal, reference: Decimal) -> Option<i64> {
    let r = reference.micros();
    if r <= 0 {
        return None;
    }
    i64::try_from((avg.micros() - r) * 10_000 / r).ok()
}

/// R8: which closes a check asks the broker for, and which of the answered days may be used.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloseAsk {
    /// The symbols with a fill that can be compared with a close now, sorted. Empty: no candle read.
    pub symbols: Vec<String>,
    closed: ClosedDays,
}

/// The days that have closed at a check: every earlier day, and today once its close has passed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ClosedDays {
    today: TradingDate,
    after_close: bool,
}

impl ClosedDays {
    fn contains(self, day: TradingDate) -> bool {
        day < self.today || (day == self.today && self.after_close)
    }
}

impl CloseAsk {
    /// Whether `day` has closed: an earlier day, or today after its close. The candle of today before the close is not a close.
    pub fn allows(&self, day: TradingDate) -> bool {
        self.closed.contains(day)
    }

    /// Reads the closes of [`Self::symbols`] with `read` (no read when there is nothing to ask for) and keeps only the days
    /// that have closed.
    pub fn read(
        &self,
        read: impl FnOnce(&[String]) -> BTreeMap<(String, TradingDate), Decimal>,
    ) -> BTreeMap<(String, TradingDate), Decimal> {
        if self.symbols.is_empty() {
            return BTreeMap::new();
        }
        let mut closes = read(&self.symbols);
        closes.retain(|(_, day), _| self.allows(*day));
        closes
    }
}

/// R8: the closes a fill can be compared with. A fill is asked for when its day has closed: a fill the ledger holds without a
/// close difference, or one this check will record (the lists show more filled than the ledger knows). A broker that cannot
/// answer leaves the field empty for now; the next check after the close asks again. A Korean symbol is never asked for: a
/// fill's day is the New York date and its candle's the Korean one, so the close could be the day before's (issue #194).
pub fn closes_to_ask(
    view: &dyn LedgerState,
    snapshot: &Snapshot,
    lists: &OrderLists,
    now: Millis,
) -> CloseAsk {
    let closed = ClosedDays {
        today: snapshot.trading_date,
        after_close: snapshot.session.close_at.is_some_and(|c| now >= c),
    };
    let mut symbols = BTreeSet::new();
    for f in view.fills_awaiting_close(now) {
        if let (Some(o), Some(day)) = (view.order(&f.order_id), view.fill_day(f))
            && closed.contains(day)
            && !is_won_symbol(&o.symbol)
        {
            symbols.insert(o.symbol.clone());
        }
    }
    for b in &lists.orders {
        let known = view.recorded_fill_qty(&b.order_id);
        let day = lists
            .fills
            .get(&b.order_id)
            .and_then(|i| live_fill_day(b, i, now));
        if b.filled_qty > known
            && day.is_some_and(|d| closed.contains(d))
            && !is_won_symbol(&b.symbol)
        {
            symbols.insert(b.symbol.clone());
        }
    }
    CloseAsk {
        symbols: symbols.into_iter().collect(),
        closed,
    }
}

/// The day a fill that this check records belongs to: the broker's fill time, else the order's day if the fill is seen on it.
fn live_fill_day(b: &BrokerOrder, info: &FillInfo, now: Millis) -> Option<TradingDate> {
    info.filled_day().or_else(|| {
        let d = crate::nytime::ny_date(b.ordered_at);
        (d == crate::nytime::ny_date(now)).then_some(d)
    })
}

/// Decides what a check's reconcile records.
pub fn judge_reconcile(input: &ReconcileJudgmentInput<'_>) -> ReconcileJudgment {
    let ReconcileJudgmentInput {
        view,
        config: cfg,
        snapshot: snap,
        snapshot_hash: hash,
        lists,
        now,
        unexplained_waits,
        late_orders,
        fill_waits,
    } = *input;
    let mut waits = unexplained_waits.clone();
    let mut j = ReconcileJudgment {
        late_orders: late_orders.clone(),
        fill_waits: fill_waits.clone(),
        ..ReconcileJudgment::default()
    };
    let shown = LastShown {
        listed: &lists.orders,
        unlisted: &unlisted_orders(view, &lists.orders),
        // a clock that went back during the reads does not make a wait shorter
        at: lists.read_at.max(now),
    };

    if !view.has_reconciled() {
        let created = view.created_at().unwrap_or(now);
        if !first_reconcile_due(false, created, now, cfg) {
            j.unexplained_waits = waits;
            return j;
        }
        let creation_date = view.creation_trading_date().unwrap_or(snap.trading_date);
        if let Some(fr) = first_reconcile(
            creation_date,
            &lists.orders,
            &lists.seen_open,
            view.external_order_ids(),
            hash.to_string(),
        ) {
            note_first_fills(
                view,
                creation_date,
                &fr.targets,
                &lists.fills,
                shown,
                &mut j.fill_waits,
            );
            // `HALT`, `EXTERNAL_ORDER`s, `RECONCILE`: designed to be safe when only a prefix reaches the ledger, and now all or none
            j.events = fr.events;
            attention(view, now, &mut j);
            j.reconcile_ok = Some(false);
            j.unexplained_waits = waits;
            return j;
        }
        // nothing to stop at: the regular reconcile below is the first one, and a fill that waits puts it off
        note_first_fills(
            view,
            creation_date,
            &[],
            &lists.fills,
            shown,
            &mut j.fill_waits,
        );
    }

    let ledger_orders = view.ledger_orders();
    let mut proposed = view.proposed_plans();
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
    track_late_orders(
        view,
        shown,
        &lists.fills,
        cfg,
        now,
        &mut j.late_orders,
        &mut j.fill_waits,
    );
    let baseline = view.baseline().map(|b| {
        let mut b = b.clone();
        if !j.late_orders.is_empty() {
            let fills = std::sync::Arc::make_mut(&mut b.order_fills);
            for (id, in_holdings) in &j.late_orders {
                fills.entry(id.clone()).or_insert(*in_holdings);
            }
        }
        b
    });
    let mut out = reconcile(&ReconcileInput {
        now,
        config: cfg,
        ledger_orders: &ledger_orders,
        candidates: &[],
        plans: &plans,
        matched_legs: view.matched_legs(),
        broker_orders: &lists.orders,
        unlisted_orders: shown.unlisted,
        baseline: baseline.as_ref(),
        holdings_now: &holdings_now,
        usd_cash_now: snap.cash.usd_buying_power,
        snapshot_hash: hash.to_string(),
    });
    if let Some(b) = &baseline {
        let positions = &out.event.positions;
        track_fill_waits(view, b, shown, positions, cfg, now, &mut j.fill_waits);
    }
    let holdings_may_lag = j.fill_waits.values().any(|w| any_in_grace(w, cfg, now));

    let by_id: BTreeMap<&str, &BrokerOrder> = lists
        .orders
        .iter()
        .map(|b| (b.order_id.as_str(), b))
        .collect();
    let mut events: Vec<Event> = Vec::new();
    // legal moves of orders the ledger already holds
    for (id, tracked) in &out.order_check.updates {
        let (Some(b), Some(rec)) = (by_id.get(id.as_str()), view.order(id)) else {
            continue;
        };
        fill_if_new(view, rec, b, lists, now, &mut events);
        events.push(observed_event(
            &rec.origin,
            b,
            tracked.state,
            &lists.fills,
            None,
        ));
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
                let ref_price = view.leg_ref_price(plan_id, *leg_no);
                fill_row(b, &lists.fills, ref_price, &lists.closes, now, &mut events);
                events.push(observed_event(
                    &Origin::Manual,
                    b,
                    state,
                    &lists.fills,
                    Some((plan_id.clone(), *leg_no)),
                ));
                events.push(Event::ManualMatched(ManualMatched {
                    order_id: order_id.clone(),
                    plan_id: plan_id.clone(),
                    leg_no: *leg_no,
                }));
            }
            Classified::ManualDifferent { order_id, .. } | Classified::External { order_id } => {
                let Some(b) = by_id.get(order_id.as_str()) else {
                    continue;
                };
                let state = observed_state(&b.observed())
                    .unwrap_or(pbl_account::order::OrderState::Accepted);
                fill_row(b, &lists.fills, None, &lists.closes, now, &mut events);
                events.push(Event::ExternalOrder(ExternalOrder {
                    order_id: b.order_id.clone(),
                    symbol: b.symbol.clone(),
                    side: b.side,
                    qty: b.qty,
                    filled_qty: b.filled_qty,
                    state,
                    ordered_at: b.ordered_at,
                }));
            }
        }
    }
    j.events = events;
    if let Some(h) = mismatch_halt(&out.order_check.findings) {
        j.events.push(h);
        attention(view, now, &mut j);
    }
    // R5 with R7: a holding change that no listed order explains may be an order the list has not caught up with. It waits until
    // `listGraceSec` has passed since it was first seen; only then it is `POSITION_UNEXPLAINED`. A listed fill that the holdings may
    // lack waits the same way. While one waits, nothing is written as the reconcile and no plan is made
    // (`RECONCILE_STALE`).
    if defer_unexplained(view, &mut out.event, holdings_may_lag, cfg, now, &mut waits) {
        j.deferred = true;
    } else {
        j.reconcile_ok = Some(out.event.ok);
        j.events.push(Event::Reconcile(out.event));
    }
    close_updates(view, &lists.closes, now, &mut j.events);
    j.unexplained_waits = waits;
    j
}

/// P13 and P11 after the reconcile, read from the ledger state with the reconcile's list in force. For a plan that has not
/// ended (`PROPOSED` or `EXECUTING`):
/// - every leg bound, every bound order `FILLED` and an OK reconcile: `DONE` (straight from `PROPOSED` when the binding and the
///   fills show in the same check);
/// - every leg bound and a bound order ended without filling in full (`CLOSED_PARTIAL`, `CLOSED_UNFILLED`, ...): `EXPIRED` at
///   the check that sees it;
/// - every leg bound otherwise: `EXECUTING`. The cutoff no longer applies: a closing-price or still open limit order fills at
///   the close, and the first check after the close sees it;
/// - not every leg bound, past the cutoff: `EXPIRED`. A partly bound plan stays `PROPOSED` until then, even when a bound order
///   has already ended.
///
/// The events go into one ledger transaction.
pub fn judge_settlement(view: &dyn LedgerState, now: Millis, reconcile_ok: bool) -> Vec<Event> {
    let mut events = Vec::new();
    for rec in view.live_plans() {
        let id = &rec.plan.plan_id;
        let pv = PlanView::from_plan(&rec.plan, rec.state, rec.trading_date);
        let orders = view.matched_orders(id);
        let matched: Vec<(String, u32)> =
            orders.iter().map(|(leg, _)| (id.clone(), *leg)).collect();
        let order_state = |o: &Option<&OrderRec>| o.map(|o| o.tracked.state);
        let all_filled = orders
            .iter()
            .all(|(_, o)| order_state(o) == Some(OrderState::Filled));
        let any_ended_short = orders.iter().any(|(_, o)| {
            order_state(o).is_some_and(|s| s.is_terminal() && s != OrderState::Filled)
        });
        let state = if plan_fully_matched(&pv, &matched) {
            if reconcile_ok && all_filled {
                PlanState::Done
            } else if any_ended_short {
                PlanState::Expired
            } else if rec.state == PlanState::Proposed {
                PlanState::Executing
            } else {
                continue;
            }
        } else if expired_at(rec.state, rec.plan.cutoff_at, now) {
            PlanState::Expired
        } else {
            continue;
        };
        events.push(Event::PlanState(PlanStateEvent {
            plan_id: id.clone(),
            state,
            code: None,
        }));
    }
    events
}

/// Everything the plan judgment decides from.
pub struct PlanJudgmentInput<'a> {
    pub view: &'a dyn LedgerState,
    pub config: &'a Config,
    /// The observation of this check, stamped with its cutoff.
    pub snapshot: &'a Snapshot,
    /// What kind of day the observation is on; `None` when the broker did not say.
    pub facts: Option<DayFacts>,
    /// The open-order list read again after the other parts (P2).
    pub reread: &'a [OpenOrder],
    /// The halt codes in force: the ledger's and those that could not be written yet (H1).
    pub halt_codes: &'a [Code],
    /// This check's reconcile waits for the lists (R7): it is not a fresh OK one.
    pub reconcile_deferred: bool,
    /// The check's kind makes plans. A check that does not only reports the halts in force.
    pub makes_plans: bool,
    pub now: Millis,
}

/// The plan judgment's answer.
#[derive(Debug, Default)]
pub struct PlanJudgment {
    /// The events to commit, in commit order, as one ledger transaction: a planning halt with its notice, or the superseded
    /// plans, the proposed ones and the plan notice. May be empty.
    pub events: Vec<Event>,
    /// Notifications to send once `events` are committed. Their `NOTIFY_SENT` records are in `events`.
    pub notify: Vec<Notify>,
    /// Block, deferral and halt codes for the check's `CHECK`.
    pub codes: Vec<Code>,
    /// Halt codes a planning error raised (H1).
    pub halted_by_check: Vec<Code>,
    pub plan_hash: Option<String>,
    pub forced_plan_hash: Option<String>,
    /// The plans `events` propose, in order.
    pub proposed: Vec<String>,
}

/// Decides what a check's plan phase records (P3-P12, section 8.11 forced plan). `new_plan_id` names each plan made. Nothing
/// is proposed while a plan is `EXECUTING` (P11).
pub fn judge_plan(
    input: &PlanJudgmentInput<'_>,
    new_plan_id: &mut dyn FnMut() -> String,
) -> PlanJudgment {
    let PlanJudgmentInput {
        view,
        config: cfg,
        snapshot: snap,
        facts,
        reread,
        halt_codes,
        reconcile_deferred,
        makes_plans,
        now,
    } = *input;
    let mut j = PlanJudgment::default();
    if !makes_plans {
        // the halts are added to what the check already found (a wait for the lists stays on record)
        j.codes.extend_from_slice(halt_codes);
        return j;
    }
    let Some(target) = view.effective_target() else {
        return j;
    };
    let ctx = GateContext {
        halt_codes: halt_codes.to_vec(),
        unknown_orders: view.has_unknown_orders(),
        position_unexplained: view.position_unexplained(),
        // a reconcile that is waiting for the lists is not a fresh OK one
        last_reconcile: if reconcile_deferred {
            None
        } else {
            view.reconcile_mark()
        },
        open_orders_reread: Some(reread.to_vec()),
    };
    let needs_facts = !matches!(target.rule, Rule::Band { .. } | Rule::None {});
    // a target that no plan is made for needs no facts: the gate says why (P2)
    if needs_facts && facts.is_none() && !target.has_won_symbol() {
        j.codes.push(Code::UnclassifiedResponse);
        return j;
    }
    let facts = facts.unwrap_or(DayFacts {
        date: snap.trading_date,
        is_first_of_month: false,
        is_last_of_month: false,
    });
    let mut make = |reason: Reason| -> Result<Outcome, PlanError> {
        make_plan(
            &PlanInput {
                target,
                snapshot: snap,
                config: cfg,
                reason,
                contribution_usd: None,
                now,
                context: &ctx,
            },
            new_plan_id,
        )
    };

    type Chosen = (Reason, Vec<Plan>, InvariantContext);
    enum Try {
        Plans(Chosen),
        Blocked(Vec<Code>),
        Nothing,
        Failed(PlanError),
    }
    let classify = |reason: Reason, r: Result<Outcome, PlanError>| -> Try {
        match r {
            Ok(Outcome::Plans { plans, check, .. }) => Try::Plans((reason, plans, check)),
            Ok(Outcome::Halted(c)) | Ok(Outcome::Blocked(c)) => Try::Blocked(c),
            Ok(Outcome::NoAction) => Try::Nothing,
            Err(e) => Try::Failed(e),
        }
    };
    let mut chosen: Option<Chosen> = None;
    let mut hard_error: Option<PlanError> = None;
    let mut blocked = false;
    let mut attempt = |reason: Reason,
                       chosen: &mut Option<Chosen>,
                       hard_error: &mut Option<PlanError>,
                       blocked: &mut bool,
                       j: &mut PlanJudgment| {
        match classify(reason, make(reason)) {
            Try::Plans(c) => *chosen = Some(c),
            Try::Blocked(c) => {
                *blocked = true;
                j.codes.extend(c);
            }
            Try::Nothing => {}
            Try::Failed(e) => *hard_error = Some(e),
        }
    };
    // what the rule calls for today
    if let Some(r) = due_reason(&target.rule, &facts) {
        attempt(r, &mut chosen, &mut hard_error, &mut blocked, &mut j);
    }
    if chosen.is_none() && hard_error.is_none() && !blocked {
        // nothing in the rule: money waiting in the account is a contribution (P4)
        attempt(
            Reason::Contribution,
            &mut chosen,
            &mut hard_error,
            &mut blocked,
            &mut j,
        );
    }
    if let Some(e) = hard_error {
        plan_error(view, halt_codes, e, now, &mut j);
        return j;
    }

    // the forced test plan (section 8.11): a full restore computed even without a breach, so every day exercises the planner
    if !blocked && chosen.as_ref().is_none_or(|(r, ..)| *r != Reason::Calendar) {
        match make(Reason::Calendar) {
            Ok(Outcome::Plans { plans, .. }) => {
                j.forced_plan_hash = plans.first().map(|p| p.plan_hash.clone());
            }
            Err(e) => {
                plan_error(view, halt_codes, e, now, &mut j);
                return j;
            }
            _ => {}
        }
    }

    let Some((reason, plans, check)) = chosen else {
        return j;
    };
    for p in &plans {
        if let Err(e) = check_invariants(p, snap, target, cfg, &check) {
            plan_error(view, halt_codes, e, now, &mut j);
            return j;
        }
    }
    j.plan_hash = plans.first().map(|p| p.plan_hash.clone());
    // P11: while a plan is executing no new plan is proposed or announced and none is superseded; the hash stays on the
    // check's record, and the next check after it ends proposes again if the breach is still there
    if view
        .listed_plans()
        .iter()
        .any(|p| p.state == PlanState::Executing)
    {
        return j;
    }
    let breached = breached_set(target, snap);
    let today = snap.trading_date;
    let announce = match (reason, view.skip()) {
        (Reason::Contribution, Some(s)) => {
            !(s.reason == Reason::Contribution && s.trading_date == today)
        }
        (_, skip) => should_announce(skip, reason, &breached, today),
    };
    if !announce {
        return j;
    }
    let old = superseded_by(reason, &view.listed_plans());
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
                .filter_map(|id| view.plan(id))
                .any(|rec| same_legs(&rec.plan, p))
        });
    if unchanged {
        return j;
    }
    let previous_breached = old
        .first()
        .and_then(|id| view.plan(id))
        .map(|r| r.breached.clone());
    for id in &old {
        j.events.push(Event::PlanState(PlanStateEvent {
            plan_id: id.clone(),
            state: PlanState::Superseded,
            code: None,
        }));
    }
    for p in plans {
        j.proposed.push(p.plan_id.clone());
        j.events
            .push(Event::PlanProposed(Box::new(PlanProposed { plan: p })));
    }
    if previous_breached.as_ref() != Some(&breached) || old.is_empty() {
        queue_notice(view, Notify::PlanReady, now, &mut j.events, &mut j.notify);
    }
    j
}

/// A planning error: its code is reported, and a halt code raises a system halt (H1) unless one is in force, announced once
/// (H6). Public for `tests/held_halts.rs`: no valid input is known to break P10, so a test starts from the error.
pub fn plan_error(
    view: &dyn LedgerState,
    halt_codes: &[Code],
    e: PlanError,
    now: Millis,
    j: &mut PlanJudgment,
) {
    let code = e.code();
    if code.kind() == CodeKind::Halt {
        system_halt(view, halt_codes, code, now, &mut j.events, &mut j.notify);
        j.halted_by_check.push(code);
    }
    j.codes.push(code);
}

/// N4: whether a notice of this kind may go out now, given when the ledger last recorded one.
pub(crate) fn may_notify(view: &dyn LedgerState, kind: Notify, now: Millis) -> bool {
    let last = view.last_notified(kind.key()).map(|m| m.0.div_euclid(1000));
    pbl_notify::may_send(last, now.0.div_euclid(1000))
}

/// Queues a notice of `kind` if N4 allows it and it is not queued yet. Its `NOTIFY_SENT` record goes into the list now
/// (appended after the events before it) and the notice is sent only once the list is committed (the record comes first).
fn queue_notice(
    view: &dyn LedgerState,
    kind: Notify,
    now: Millis,
    events: &mut Vec<Event>,
    notify: &mut Vec<Notify>,
) {
    if notify.contains(&kind) || !may_notify(view, kind, now) {
        return;
    }
    events.push(Event::NotifySent(NotifySent {
        k: kind.key().to_string(),
    }));
    notify.push(kind);
}

fn attention(view: &dyn LedgerState, now: Millis, j: &mut ReconcileJudgment) {
    queue_notice(view, Notify::Attention, now, &mut j.events, &mut j.notify);
}

/// The orders that R5 and R7 look at, each with the fill that the lists last showed.
#[derive(Clone, Copy)]
struct LastShown<'a> {
    /// The orders on the lists now.
    listed: &'a [BrokerOrder],
    /// Those that left them ([`unlisted_orders`]).
    unlisted: &'a [BrokerOrder],
    /// When the lists had been read. A fill is first seen then and not at the time of the observation, whose holdings were read before
    /// the lists, so its wait runs from here (R7).
    at: Millis,
}

impl<'a> LastShown<'a> {
    fn orders(self) -> impl Iterator<Item = &'a BrokerOrder> {
        self.listed.iter().chain(self.unlisted)
    }

    fn order(self, id: &str) -> Option<&'a BrokerOrder> {
        self.orders().find(|b| b.order_id == id)
    }

    fn listed(self, id: &str) -> Option<&'a BrokerOrder> {
        self.listed.iter().find(|b| b.order_id == id)
    }
}

/// The orders whose last listed fill is not in the baseline and that the lists do not show now (R5): an ack, or a check that only
/// waited, saw that fill before the order left them. Each is as the lists last showed it. The next `RECONCILE` takes that fill into
/// the baseline, so there is none after it.
fn unlisted_orders(view: &dyn LedgerState, orders: &[BrokerOrder]) -> Vec<BrokerOrder> {
    let listed: BTreeSet<&str> = orders.iter().map(|b| b.order_id.as_str()).collect();
    view.unlisted_unbaselined_orders(&listed)
        .into_iter()
        .map(|(o, listed_fill)| {
            // An order matched to a plan has no time in the ledger. One that the baseline did not see then counts as placed after it:
            // its fill must show in the holdings, or it is reported.
            let ordered_at = o.ordered_at.unwrap_or(o.recorded_at);
            BrokerOrder {
                order_id: o.order_id.clone(),
                symbol: o.symbol.clone(),
                side: o.side,
                qty: o.qty,
                filled_qty: listed_fill,
                list: ListKind::Closed,
                limit_price_usd: None,
                ordered_at,
                trading_date: nytime::ny_date(ordered_at),
            }
        })
        .collect()
}

/// Notes each late order as it is first seen and forgets those that are late no more. A late order that first shows with a fill
/// starts a wait (R7): one observation cannot tell whether the baseline holdings had that share.
///
/// After the wait that fill counts as the baseline's only when the broker says that the order's last fill is from before the baseline.
/// Otherwise all of it counts as newer, and holdings that lack it are reported: the order may have shown less when nobody could record
/// it, because the write failed or the gateway was off (#123).
fn track_late_orders(
    view: &dyn LedgerState,
    shown: LastShown<'_>,
    fills: &BTreeMap<String, FillInfo>,
    cfg: &Config,
    now: Millis,
    late: &mut BTreeMap<String, u64>,
    waits: &mut FillWaits,
) {
    let missed = view
        .baseline()
        .map(|b| missed_orders(b, shown.orders()))
        .unwrap_or_default();
    let baseline_at = view.baseline().map(|b| b.at);
    // the broker's time can be cut to the second that the fill was in
    let before_the_baseline = |id: &str| {
        let filled_at = fills.get(id).and_then(|i| i.filled_at);
        filled_at.is_some_and(|f| baseline_at.is_some_and(|b| f.0 + 999 <= b.0))
    };
    for (id, &filled) in &missed {
        let in_holdings = late.entry(id.clone()).or_insert_with(|| {
            // After a restart the ledger still knows the fill that the order first showed, and not only the one that it has now: a
            // fill that came later must not count as the baseline's (#121). A check that saw the lists take some of it back wrote a
            // RECONCILE (O9), so the order is late no more.
            let filled_qty = view.order(id).map_or(filled, |o| o.first_shown_fill);
            if filled_qty > 0 {
                wait_for_fill(waits, id, filled_qty, shown.at);
            }
            // When the order filled on since the ledger first recorded it, the broker's time is that of the later fill and says nothing
            // about the first one, which then counts as newer too.
            if before_the_baseline(id) {
                filled_qty
            } else {
                0
            }
        });
        // A fill that the lists take back (O9) was never on the baseline's lists: it explains no change of the holdings.
        *in_holdings = (*in_holdings).min(filled);
    }
    // An order that drops off the lists during its wait is the same one when it comes back, and an order whose wait is over is kept
    // while it is late, or it would wait again at every check.
    late.retain(|id, _| {
        missed.contains_key(id) || waits.get(id).is_some_and(|w| any_in_grace(w, cfg, now))
    });
}

/// Starts the wait for the fill that the lists show of an order (R7). A wait that the order has for as much of it or more goes on.
fn wait_for_fill(waits: &mut FillWaits, order_id: &str, filled_qty: u64, now: Millis) {
    let of_order = waits.entry(order_id.to_string()).or_default();
    if of_order.range(filled_qty..).next().is_none() {
        let wait = FillWait {
            since: now,
            began_for: ListedChange::NewFill,
            ambiguous: false,
        };
        of_order.insert(filled_qty, wait);
    }
}

/// Takes the fill that the lists show of an order into its waits (R7). `last_listed` is what the ledger last saw on the lists,
/// `in_baseline` what the baseline has, and `ahead` says whether the holdings may lack a new fill.
///
/// Less than was known, or than an earlier check waited for, is a take-back (O9). More than a take-back left is a fill that came back.
/// Each has a wait of its own from when it is first seen, also when a check or an ack sees it again before any `RECONCILE` has it. It
/// replaces the waits for what the lists showed before: it outlasts them.
pub(crate) fn note_listed_fill(
    waits: &mut FillWaits,
    order_id: &str,
    filled_qty: u64,
    last_listed: Option<u64>,
    in_baseline: Option<u64>,
    ahead: bool,
    now: Millis,
) {
    let known = last_listed.max(in_baseline).unwrap_or(0);
    if taken_back(waits, order_id, filled_qty, known) {
        let of_order = waits.entry(order_id.to_string()).or_default();
        of_order.retain(|&qty, w| {
            qty < filled_qty || (qty == filled_qty && w.began_for == ListedChange::TakenBack)
        });
        of_order.entry(filled_qty).or_insert(FillWait {
            since: now,
            began_for: ListedChange::TakenBack,
            ambiguous: false,
        });
    } else if came_back(waits, order_id, filled_qty, last_listed, in_baseline) {
        let of_order = waits.entry(order_id.to_string()).or_default();
        of_order.retain(|_, w| w.began_for != ListedChange::TakenBack);
        of_order.entry(filled_qty).or_insert(FillWait {
            since: now,
            began_for: ListedChange::Returned,
            ambiguous: false,
        });
    } else if ahead {
        wait_for_fill(waits, order_id, filled_qty, now);
    }
}

/// Takes the fills that the first reconcile (L8) sees into the waits (R7). It has no baseline, so nothing says whether the holdings
/// have them: the fill of every order that it stops at waits, also one that the holdings have already. So does the fill of an older
/// order, unless the broker says that it was filled before the day the ledger was created. The first reconcile comes `listGraceSec`
/// after that or later, so the holdings have had their time for such a fill.
fn note_first_fills(
    view: &dyn LedgerState,
    creation_date: TradingDate,
    targets: &[String],
    fills: &BTreeMap<String, FillInfo>,
    shown: LastShown<'_>,
    waits: &mut FillWaits,
) {
    for b in shown.orders() {
        // the ledger knows the order when the first reconcile runs again
        let last_listed = view.listed_fill_qty(&b.order_id);
        let filled_day = fills.get(&b.order_id).and_then(FillInfo::filled_day);
        let may_lag = b.filled_qty > 0
            && (targets.contains(&b.order_id) || filled_day.is_none_or(|d| d >= creation_date));
        note_listed_fill(
            waits,
            &b.order_id,
            b.filled_qty,
            last_listed,
            None,
            may_lag,
            shown.at,
        );
    }
}

/// The waits that a starting gateway takes over from the ledger (R7): those of a first reconcile that stopped at orders less than
/// `listGraceSec` ago. The ledger does not say when the lists had been read, so the waits run from the time of the record, which is
/// later. Nor does it say which of the fills were old ones, so each of them has the rest of the wait. A fill that the lists have
/// taken back since has none: what they show next has a wait of its own ([`note_listed_fill`]).
pub fn fill_waits_at_start(view: &LedgerView, cfg: &Config, now: Millis) -> FillWaits {
    let Some(first) = view.first_halt.as_ref() else {
        return FillWaits::new();
    };
    if !in_grace(first.at, cfg, now) {
        return FillWaits::new();
    }
    let wait = FillWait {
        since: first.at,
        began_for: ListedChange::NewFill,
        ambiguous: false,
    };
    let still_listed = |id: &str, qty: u64| view.order_fills.get(id).is_some_and(|&q| q >= qty);
    let filled = first.fills.iter().filter(|(_, qty)| **qty > 0);
    filled
        .filter(|(id, qty)| still_listed(id, **qty))
        .map(|(id, &qty)| (id.clone(), BTreeMap::from([(qty, wait)])))
        .collect()
}

/// Whether the lists show more of the order than a take-back left: one that still has its wait, or whose first share back has one (a fill
/// can come back in steps), or one that only an ack saw, which the ledger knows from a baseline that still has the fill (R5).
fn came_back(
    waits: &FillWaits,
    order_id: &str,
    filled_qty: u64,
    last_listed: Option<u64>,
    in_baseline: Option<u64>,
) -> bool {
    let waited_for = waits.get(order_id).is_some_and(|of_order| {
        of_order
            .range(..filled_qty)
            .any(|(_, w)| w.began_for != ListedChange::NewFill)
    });
    waited_for
        || (last_listed.is_some_and(|last| last < filled_qty)
            && in_baseline.is_some_and(|b| filled_qty <= b))
}

/// Whether the lists showed more of the order before: to the ledger (`known`), or to a check that only waited for it.
fn taken_back(waits: &FillWaits, order_id: &str, filled_qty: u64, known: u64) -> bool {
    let waited_for = waits
        .get(order_id)
        .and_then(|w| w.last_key_value())
        .map_or(0, |(&qty, _)| qty);
    filled_qty < known.max(waited_for)
}

/// Starts, keeps or ends the wait of each listed fill that the holdings may not show (R7). The lists are ahead of the holdings when an
/// order has a fill that the baseline lacks and the holdings of its symbol did not move as far that way as the fills say: up for a buy,
/// down for a sell. A fill that the lists took back, and one that came back, always waits ([`note_listed_fill`]).
///
/// The wait for a new fill ends early when the holdings moved by exactly what the fills say: holdings that went past it may still have
/// to give back a share that was taken back. Once the baseline has the fill, from a `RECONCILE` written for another reason, R5 cannot
/// see any more that the holdings lag, so the wait runs to the end of `listGraceSec`. An order ack puts no fill there (O10).
/// The share of such a fill looks like that of any other fill of the symbol. So a new fill that the lists show before a check has seen
/// the end of that wait has its whole wait too, also when the holdings seem to have it already ([`FillWait::ambiguous`]).
///
/// The wait for a take-back never ends early, and neither does the one for a fill that came back. The sum of the changes can add up by a
/// transfer, or by a trade that is not listed yet, while the holdings have not followed.
fn track_fill_waits(
    view: &dyn LedgerState,
    baseline: &Baseline,
    shown: LastShown<'_>,
    positions: &[PositionRow],
    cfg: &Config,
    now: Millis,
    waits: &mut FillWaits,
) {
    // how far the holdings of the order's symbol still have to move to be where the fills say
    let missing = |b: &BrokerOrder| {
        positions
            .iter()
            .find(|p| p.symbol == b.symbol)
            .map_or(0, |p| p.explained_qty - p.delta_qty)
    };
    let lacking = |b: &BrokerOrder| {
        b.filled_qty > baseline.fill_of(b)
            && match b.side {
                Side::Buy => missing(b) > 0,
                Side::Sell => missing(b) < 0,
            }
    };
    // Holdings that add up do not say that they have the share of this fill. Neither do they for an order that left the lists: these
    // may have taken its fill back.
    let unclear = |id: &str, qty: u64, w: &FillWait| {
        w.ambiguous
            || w.began_for != ListedChange::NewFill
            || shown.listed(id).is_none_or(|b| qty <= baseline.fill_of(b))
    };
    // an order that neither the lists nor the ledger have any more can be of any symbol
    let may_be_of = |id: &str, symbol: &str| match shown.order(id) {
        Some(b) => b.symbol == symbol,
        None => view.order(id).is_none_or(|o| o.symbol == symbol),
    };
    let unclear_symbols: BTreeSet<&str> = shown
        .orders()
        .map(|b| b.symbol.as_str())
        .filter(|symbol| {
            waits.iter().any(|(id, of_order)| {
                may_be_of(id, symbol) && of_order.iter().any(|(&qty, w)| unclear(id, qty, w))
            })
        })
        .collect();
    let ahead = |b: &BrokerOrder| {
        lacking(b)
            || (unclear_symbols.contains(b.symbol.as_str()) && b.filled_qty > baseline.fill_of(b))
    };
    let ledger_orders = view.ledger_orders();
    let last_listed: BTreeMap<&str, u64> = ledger_orders
        .iter()
        .map(|l| (l.order_id.as_str(), l.listed_fill))
        .collect();
    let last = |b: &BrokerOrder| last_listed.get(b.order_id.as_str()).copied();
    let in_baseline = |b: &BrokerOrder| baseline.order_fills.get(&b.order_id).copied();
    for b in shown.orders() {
        note_listed_fill(
            waits,
            &b.order_id,
            b.filled_qty,
            last(b),
            in_baseline(b),
            ahead(b),
            shown.at,
        );
    }
    waits.retain(|id, of_order| {
        let order = shown.order(id);
        let in_unclear = order.is_some_and(|b| unclear_symbols.contains(b.symbol.as_str()));
        // a fill still ahead, or a take-back that no `RECONCILE` has yet, keeps its first sight, or it would wait again at every check
        let unsettled =
            order.is_some_and(|b| lacking(b) || Some(b.filled_qty) < last(b).max(in_baseline(b)));
        of_order.retain(|&qty, w| {
            w.ambiguous |= in_unclear;
            let caught_up = !unclear(id, qty, w)
                && order.is_some_and(|b| qty <= b.filled_qty && missing(b) == 0);
            // an ambiguous fill keeps its first sight too, until a `RECONCILE` has it
            let kept = w.ambiguous && order.is_some_and(|b| baseline.fill_of(b) < qty);
            unsettled || kept || (in_grace(w.since, cfg, now) && !caught_up)
        });
        !of_order.is_empty()
    });
}

/// Starts, keeps or ends the wait of each unexplained symbol. When nothing else is wrong, every unexplained symbol is still
/// inside its wait and there is something to wait for (such a symbol, or a listed fill: `holdings_may_lag`), the event is emptied (it
/// is not written) and `true` is returned.
fn defer_unexplained(
    view: &dyn LedgerState,
    ev: &mut ReconcileEvent,
    holdings_may_lag: bool,
    cfg: &Config,
    now: Millis,
    waits: &mut BTreeMap<String, ChangeWait>,
) -> bool {
    let unexplained: BTreeMap<&str, &PositionRow> = ev
        .positions
        .iter()
        .filter(|r| r.delta_qty != r.explained_qty)
        .map(|r| (r.symbol.as_str(), r))
        .collect();
    // a symbol that is explained now starts over the next time
    waits.retain(|s, _| unexplained.contains_key(s.as_str()));
    let baseline_at = view.baseline().map_or(now, |b| b.at);
    for (symbol, row) in &unexplained {
        let seen = |restarted| ChangeWait {
            since: now,
            delta_qty: row.delta_qty,
            explained_qty: row.explained_qty,
            baseline_at,
            restarted,
        };
        let wait = waits
            .entry((*symbol).to_string())
            .or_insert_with(|| seen(false));
        if !wait.restarted && wait.settled(row, baseline_at, view.position_unexplained()) {
            *wait = seen(true);
        }
    }
    // Only when the position change is all that is wrong. With another code in the same reconcile (a mismatch) that reconcile
    // is written, it becomes the next baseline, and a change left out of its codes would be absorbed without a verdict. A listed
    // fill does not hold that reconcile back either: it must say it is not OK (H4), and the fill's own wait goes on.
    let alone = ev.codes.iter().all(|c| *c == Code::PositionUnexplained);
    let waiting = alone
        && (holdings_may_lag || !unexplained.is_empty())
        && waits.values().all(|w| in_grace(w.since, cfg, now));
    if waiting {
        ev.codes.clear();
        ev.ok = true;
    }
    waiting
}

fn fill_if_new(
    view: &dyn LedgerState,
    rec: &OrderRec,
    b: &BrokerOrder,
    lists: &OrderLists,
    now: Millis,
    events: &mut Vec<Event>,
) {
    if b.filled_qty > view.recorded_fill_qty(&b.order_id) {
        // the plan's reference price, when this order was matched to a leg
        let ref_price = view.matched_ref_price(&rec.order_id);
        fill_row(b, &lists.fills, ref_price, &lists.closes, now, events);
    }
}

/// R8: one `FILL_OBSERVED` per order and change of its filled quantity, with the difference to the plan's reference price.
fn fill_row(
    b: &BrokerOrder,
    fills: &BTreeMap<String, FillInfo>,
    ref_price: Option<Decimal>,
    closes: &BTreeMap<(String, TradingDate), Decimal>,
    now: Millis,
    events: &mut Vec<Event>,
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
    let close =
        live_fill_day(b, info, now).and_then(|day| closes.get(&(b.symbol.clone(), day)).copied());
    events.push(Event::FillObserved(FillObserved {
        order_id: b.order_id.clone(),
        filled_qty: b.filled_qty,
        avg_price_usd: avg,
        fee_usd: info.fee,
        settlement_date: info.settlement,
        observed_at: now,
        diff_vs_ref_bp: ref_price.and_then(|r| dec_bp(avg, r)),
        diff_vs_close_bp: close.and_then(|c| dec_bp(avg, c)),
    }));
}

/// Writes the close difference for fills recorded earlier, once their day's close is known. The same fill is written again
/// with the field filled in (the view keeps one row per `(orderId, observedAt)`). Fills this judgment records count too: the
/// view they would be read from is the ledger state with `events` folded in.
fn close_updates(
    view: &dyn LedgerState,
    closes: &BTreeMap<(String, TradingDate), Decimal>,
    now: Millis,
    events: &mut Vec<Event>,
) {
    if closes.is_empty() {
        return;
    }
    let staged = view.staged(now, events);
    let todo: Vec<FillObserved> = staged
        .fills_awaiting_close(now)
        .into_iter()
        .filter_map(|f| {
            let symbol = staged.order(&f.order_id)?.symbol.clone();
            let close = *closes.get(&(symbol, staged.fill_day(f)?))?;
            let mut e = f.event.clone();
            e.diff_vs_close_bp = Some(dec_bp(e.avg_price_usd, close)?);
            Some(e)
        })
        .collect();
    events.extend(todo.into_iter().map(Event::FillObserved));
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
