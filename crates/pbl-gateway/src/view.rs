//! The gateway's in-memory view of the ledger: every rule that says "computed from the ledger" (H1, P12, R5, L8, N4) reads
//! this fold. It is rebuilt from the events at start and updated with each commit, so a restart sees the same state.

use pbl_account::code::Code;
use pbl_account::config::Config;
use pbl_account::event::{Event, FillObserved, Genesis, ReconcileEvent};
use pbl_account::halt::HaltState;
use pbl_account::money::Decimal;
use pbl_account::order::{OrderState, Origin, Tracked};
use pbl_account::plan::{Plan, ReconcileMark};
use pbl_account::plan_state::{ListedPlan, PlanState, SkipMemory};
use pbl_account::reconcile::{Baseline, LedgerOrder};
use pbl_account::snapshot::{Side, Snapshot};
use pbl_account::target::Target;
use pbl_account::time::{Millis, TradingDate};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

#[derive(Clone, Debug)]
pub struct PlanRec {
    pub plan: Plan,
    pub state: PlanState,
    pub trading_date: TradingDate,
    pub proposed_seq: u64,
    pub proposed_at: Millis,
    /// The symbols outside their band when the plan was made (P12). Empty for rules without a band.
    pub breached: BTreeSet<String>,
}

#[derive(Clone, Debug)]
pub struct OrderRec {
    pub order_id: String,
    pub origin: Origin,
    pub tracked: Tracked,
    /// When the ledger first recorded it: for an order that a check saw, the time of that observation ([`LedgerView::seen_at`]).
    pub recorded_at: Millis,
    pub symbol: String,
    pub side: Side,
    pub qty: u64,
    pub ordered_at: Option<Millis>,
    /// The fill of the order event that first recorded it: for a late order, the fill that it first showed (R5, #121).
    pub first_shown_fill: u64,
}

#[derive(Clone, Debug)]
pub struct ReconcileRec {
    pub seq: u64,
    pub at: Millis,
    pub ok: bool,
    pub codes: Vec<Code>,
}

#[derive(Clone, Debug)]
pub struct CheckRec {
    pub seq: u64,
    pub at: Millis,
    /// The trading day of the observation that the check followed, when the regular session was open then (a day counts as checked
    /// only then). `at` can be on a later day: a check that the Mac slept through is recorded when it wakes.
    pub open_day: Option<TradingDate>,
    pub codes: Vec<Code>,
    pub plan_hash: Option<String>,
    pub forced_plan_hash: Option<String>,
}

#[derive(Clone, Debug)]
pub struct FillRec {
    /// The latest `FILL_OBSERVED` for this `(orderId, observedAt)`. A later row with the same key is the same fill again with a
    /// field filled in (the close difference), so it replaces this one: a fill is counted once.
    pub event: FillObserved,
    /// The ledger number of the latest row for this fill (the log shows only that one).
    pub seq: u64,
    pub order_id: String,
    pub at: Millis,
    pub diff_vs_ref_bp: Option<i64>,
    /// The close difference as the rows say it. What the ledger believes is [`LedgerView::close_diff_bp`] (R8 invalid rule).
    pub diff_vs_close_bp: Option<i64>,
    /// The ledger time of the row that first wrote the close difference held now.
    pub close_written_at: Option<Millis>,
}

#[derive(Clone, Debug)]
pub struct ErrorRec {
    pub seq: u64,
    pub at: Millis,
    pub code: Code,
}

#[derive(Clone, Debug)]
pub struct PendingTarget {
    pub target: Target,
    pub hash: String,
    pub proposed_at: Millis,
    pub effective_at: Millis,
}

/// What the first reconcile saw on the lists when it stopped at orders (L8). The holdings may have lacked these fills (R7).
#[derive(Clone, Debug)]
pub struct FirstHalt {
    /// When it was recorded, which the waits run from: after the lists had been read.
    pub at: Millis,
    /// The filled quantity per order. The ledger does not say when an order was filled.
    pub fills: Arc<BTreeMap<String, u64>>,
}

#[derive(Clone, Default)]
pub struct LedgerView {
    pub head_seq: u64,
    pub created_at: Option<Millis>,
    pub genesis: Option<Genesis>,
    pub config: Option<Config>,
    pub targets: BTreeMap<String, Target>,
    pub target: Option<(String, Target)>,
    /// When the target in force became valid.
    pub target_effective_at: Option<Millis>,
    pub pending: Option<PendingTarget>,
    pub halt: HaltState,
    pub plans: BTreeMap<String, PlanRec>,
    pub skip: Option<SkipMemory>,
    pub orders: BTreeMap<String, OrderRec>,
    /// The filled quantity that the order lists last showed, per order: from the order events and from
    /// `RECONCILE.unrecordedFills`, whichever came last. The next baseline takes these (R5). What the ledger holds as the order's own
    /// fill is in `orders`.
    pub order_fills: Arc<BTreeMap<String, u64>>,
    pub external_ids: BTreeSet<String>,
    pub matched_legs: BTreeSet<(String, u32)>,
    pub matched_order_of: BTreeMap<(String, u32), String>,
    /// Reverse index of `matched_order_of`: `order_id -> (plan_id, leg_no)`.
    order_to_matched_leg: Arc<HashMap<String, (String, u32)>>,
    /// Snapshots by hash that something may still refer to: the last few, plus every one a plan was made from.
    recent: Vec<(String, Arc<Snapshot>)>,
    plan_snapshots: Arc<BTreeMap<String, Arc<Snapshot>>>,
    pub last_snapshot: Option<(String, Arc<Snapshot>, Millis)>,
    pub baseline: Option<Baseline>,
    pub last_reconcile: Option<ReconcileRec>,
    pub has_reconcile: bool,
    /// The first reconcile, when it stopped at orders (L8).
    pub first_halt: Option<FirstHalt>,
    pub reconciles: Arc<Vec<ReconcileRec>>,
    pub checks: Arc<Vec<CheckRec>>,
    pub fills: Arc<Vec<FillRec>>,
    /// `(order_id, observed_at) -> index` into `fills` for O(1) deduplication and lookup.
    fill_index: Arc<HashMap<(String, Millis), usize>>,
    /// `latest seq -> index` into `fills` for O(1) `close_diff_of_row`.
    fill_by_seq: Arc<HashMap<u64, usize>>,
    /// Later `FILL_OBSERVED` rows that changed more than the optional fields they may add (R8). Not applied; each is a replay difference.
    pub fill_conflicts: u32,
    pub errors: Vec<ErrorRec>,
    pub notify_sent: BTreeMap<String, Millis>,
    pub credentials: BTreeMap<String, bool>,
    pub sessions_revoked_at: Option<Millis>,
    pub last_resume_at: Option<Millis>,
    /// The `RESUME` ledger events since genesis, for the shadow clock.
    pub resumes: Vec<(u64, Millis)>,
    /// The portfolio's total value (holdings at the quote plus USD cash) of the last snapshot of each trading day.
    pub curve: BTreeMap<TradingDate, Decimal>,
    /// Trading days seen by a snapshot: `true` when the market had no regular session that day.
    pub day_closed: BTreeMap<TradingDate, bool>,
    /// Every `HALT` ever written (the live `halt` state forgets them at a resume), for the shadow report.
    pub halt_history: Arc<Vec<HaltNote>>,
    pub plan_proposed_at: Arc<Vec<Millis>>,
}

#[derive(Clone, Debug)]
pub struct HaltNote {
    pub at: Millis,
    pub codes: Vec<Code>,
}

/// The ledger state as the check judgment ([`crate::judgment`]) reads it: the queries its rules need and nothing else, so the
/// judgment never reads the fold's raw fields and the fold can change without touching the rules. [`LedgerView`] answers them.
pub trait LedgerState {
    /// The ledger state with `events` folded in after the current head, as if committed at `now`: what the next check would
    /// read once a judgment's list is in force.
    fn staged(&self, now: Millis, events: &[Event]) -> Box<dyn LedgerState>;

    // ---- the first reconcile (L8)
    /// A `RECONCILE` has been written since genesis.
    fn has_reconciled(&self) -> bool;
    /// When the ledger was created (genesis).
    fn created_at(&self) -> Option<Millis>;
    /// The trading day the ledger was created on (genesis).
    fn creation_trading_date(&self) -> Option<TradingDate>;
    /// Orders recorded as external.
    fn external_order_ids(&self) -> &BTreeSet<String>;

    // ---- orders and fills (R4, R5, R8)
    fn order(&self, order_id: &str) -> Option<&OrderRec>;
    /// The orders the ledger holds, as the reconcile compares them with the broker's lists.
    fn ledger_orders(&self) -> Vec<LedgerOrder>;
    /// The last listed fill quantity of a single order without cloning all orders.
    fn listed_fill_qty(&self, order_id: &str) -> Option<u64>;
    /// Orders not in `listed` whose last listed fill differs from the baseline's (or is absent from it).
    fn unlisted_unbaselined_orders(&self, listed: &BTreeSet<&str>) -> Vec<(&OrderRec, u64)>;
    /// The filled quantity that the order events last recorded for an order; 0 when none.
    fn recorded_fill_qty(&self, order_id: &str) -> u64;
    /// What the previous reconcile saw (R5).
    fn baseline(&self) -> Option<&Baseline>;
    /// Fills still without a close difference that are recent enough to be worth a candle read (R8).
    fn fills_awaiting_close(&self, now: Millis) -> Vec<&FillRec>;
    /// The trading day of a recorded fill, or `None` when it is not certain (R8).
    fn fill_day(&self, rec: &FillRec) -> Option<TradingDate>;

    // ---- plans (P3-P13)
    /// Plans still `PROPOSED`, by plan id.
    fn proposed_plans(&self) -> Vec<&PlanRec>;
    /// Plans that have not ended: `PROPOSED` or `EXECUTING`, by plan id (P11).
    fn live_plans(&self) -> Vec<&PlanRec>;
    fn plan(&self, plan_id: &str) -> Option<&PlanRec>;
    /// Every plan with its state and reason, for the supersede rule (P11).
    fn listed_plans(&self) -> Vec<ListedPlan>;
    /// The plan legs a manual order has been matched to (P13).
    fn matched_legs(&self) -> &BTreeSet<(String, u32)>;
    /// The legs of a plan that are matched, each with the order it is matched to (P13).
    fn matched_orders(&self, plan_id: &str) -> Vec<(u32, Option<&OrderRec>)>;
    /// The reference price of the plan leg an order is matched to (R8).
    fn matched_ref_price(&self, order_id: &str) -> Option<Decimal>;
    /// The reference price of a plan leg (R8).
    fn leg_ref_price(&self, plan_id: &str, leg_no: u32) -> Option<Decimal>;
    /// The last skip of a plan (P12).
    fn skip(&self) -> Option<&SkipMemory>;

    // ---- targets, gates and notices
    fn pending_target(&self) -> Option<&PendingTarget>;
    fn effective_target(&self) -> Option<&Target>;
    fn has_unknown_orders(&self) -> bool;
    /// The New York day of the oldest order that is not final (R4).
    fn oldest_live_order_day(&self) -> Option<TradingDate>;
    /// The KST day on which the oldest order was placed whose fill, as the lists last showed it, is not the baseline's or not in
    /// the baseline at all (R4). The next `RECONCILE` takes every such fill into the baseline, so there is none after it.
    fn oldest_unbaselined_order_kst_day(&self) -> Option<TradingDate>;
    /// The KST day of an order (R4). `None` when the ledger does not know the order.
    fn order_kst_day(&self, order_id: &str) -> Option<TradingDate>;
    /// R5 without `POSITION_ACK`.
    fn position_unexplained(&self) -> bool;
    fn reconcile_mark(&self) -> Option<ReconcileMark>;
    /// When the ledger last recorded a notice of this key (N4).
    fn last_notified(&self, key: &str) -> Option<Millis>;
}

const RECENT_KEEP: usize = 8;

/// The symbols outside their band at the previous close (P12, P4). Uses the same values and the same decision as the
/// planner: target holdings at the previous close.
pub fn breached_set(target: &Target, snap: &Snapshot) -> BTreeSet<String> {
    let values: Vec<i128> = target
        .assets
        .iter()
        .map(|a| {
            let qty = snap.holding(&a.symbol).map_or(0, |h| h.qty);
            let close = snap
                .prev_close_of(&a.symbol)
                .map_or(0, |p| p.close_usd.micros());
            i128::from(qty) * close
        })
        .collect();
    target
        .breached(&values)
        .iter()
        .zip(&target.assets)
        .filter(|(b, _)| **b)
        .map(|(_, a)| a.symbol.clone())
        .collect()
}

/// The dollar value of every holding plus the USD cash. Unknown when the value of one holding is.
pub fn snapshot_total(s: &Snapshot) -> Option<Decimal> {
    s.holdings
        .iter()
        .try_fold(s.cash.usd_buying_power, |sum, h| {
            sum.checked_add(s.value_usd(&h.symbol, h.qty)?)
        })
}

/// R8: `later` is the same fill as `earlier` with optional fields added. Every other field must be equal, and a field that is
/// set must not change or vanish. `earlier_close` is the close difference the ledger believes: a value written before the
/// close (the invalid rule) counts as missing, so a later row may write the official one.
fn adds_only(earlier: &FillObserved, earlier_close: Option<i64>, later: &FillObserved) -> bool {
    fn kept<T: PartialEq>(old: &Option<T>, new: &Option<T>) -> bool {
        old.is_none() || old == new
    }
    earlier.order_id == later.order_id
        && earlier.observed_at == later.observed_at
        && earlier.filled_qty == later.filled_qty
        && earlier.avg_price_usd == later.avg_price_usd
        && earlier.diff_vs_ref_bp == later.diff_vs_ref_bp
        && kept(&earlier.fee_usd, &later.fee_usd)
        && kept(&earlier.settlement_date, &later.settlement_date)
        && kept(&earlier_close, &later.diff_vs_close_bp)
}

/// R8 invalid rule: a close difference written before this New York wall time on the fill's day is not believed.
const R8_BELIEVED_FROM_NY: (i64, i64) = (16, 0);

impl LedgerView {
    /// R8: the close difference of a fill as the ledger believes it. A value first written before 16:00 New York on the fill's day
    /// was compared with a candle that was still moving, so it is not believed (issue #31): the fill waits for its close again and a
    /// later row may write it. 16:00 is fixed because the view does not know a past day's close; an early close's value written
    /// between 13:00 and 16:00 is written again with the same close. A fill whose day the view does not know is left as it is (its
    /// value came from the broker's fill time, and no later row could write it again).
    pub fn close_diff_bp(&self, f: &FillRec) -> Option<i64> {
        let d = f.diff_vs_close_bp?;
        match (self.fill_day(f), f.close_written_at) {
            (Some(day), Some(at))
                if at
                    < crate::nytime::ny_wall(day, R8_BELIEVED_FROM_NY.0, R8_BELIEVED_FROM_NY.1) =>
            {
                None
            }
            _ => Some(d),
        }
    }

    /// The believed close difference of the fill whose latest applied row is ledger row `seq` (what `/log` shows).
    pub fn close_diff_of_row(&self, seq: u64) -> Option<i64> {
        self.fill_by_seq
            .get(&seq)
            .and_then(|&i| self.fills.get(i))
            .and_then(|r| self.close_diff_bp(r))
    }

    /// True if a newer `FILL_OBSERVED` row has already replaced `(order_id, at)` in `fills`.
    pub fn is_superseded_fill(&self, order_id: &str, at: Millis, seq: u64) -> bool {
        self.fill_index
            .get(&(order_id.to_string(), at))
            .and_then(|&i| self.fills.get(i))
            .is_some_and(|r| r.seq != seq)
    }

    fn snapshot_arc_by_hash(&self, hash: &str) -> Option<Arc<Snapshot>> {
        self.recent
            .iter()
            .rev()
            .find(|(h, _)| h == hash)
            .map(|(_, s)| Arc::clone(s))
            .or_else(|| self.plan_snapshots.get(hash).map(Arc::clone))
    }

    pub fn snapshot_by_hash(&self, hash: &str) -> Option<&Snapshot> {
        self.recent
            .iter()
            .rev()
            .find(|(h, _)| h == hash)
            .map(|(_, s)| s.as_ref())
            .or_else(|| self.plan_snapshots.get(hash).map(Arc::as_ref))
    }

    pub fn plan_snapshot(&self, plan_id: &str) -> Option<&Snapshot> {
        let rec = self.plans.get(plan_id)?;
        self.snapshot_by_hash(&rec.plan.snapshot_hash)
    }

    /// The plan leg an order is matched to.
    fn matched_leg_of(&self, order_id: &str) -> Option<(&str, u32)> {
        self.order_to_matched_leg
            .get(order_id)
            .map(|(plan_id, leg_no)| (plan_id.as_str(), *leg_no))
    }

    /// The trading day of the plan an order is matched to: the New York day the order was placed on (P13).
    fn matched_plan_day(&self, order_id: &str) -> Option<TradingDate> {
        let (plan_id, _) = self.matched_leg_of(order_id)?;
        self.plans.get(plan_id).map(|p| p.trading_date)
    }

    /// The day an order was placed on (R4), where `day_of` gives the day of a time in the zone that the caller counts in. The
    /// ledger has no order time for an order matched to a plan: its day is the plan's New York day (P13), which is its KST day or the
    /// one before. With neither it is the day the order was recorded.
    fn order_day(&self, o: &OrderRec, day_of: impl Fn(Millis) -> TradingDate) -> TradingDate {
        match o.ordered_at {
            Some(at) => day_of(at),
            None => self
                .matched_plan_day(&o.order_id)
                .unwrap_or_else(|| day_of(o.recorded_at)),
        }
    }

    /// R7: the last check that read the broker put its reconcile off. It wrote its `SNAPSHOT` without a `RECONCILE` and recorded
    /// `RECONCILE_STALE`. A failed read after it has no `SNAPSHOT` and settles nothing.
    pub fn reconcile_waits(&self) -> bool {
        let (Some((_, _, seen)), Some(r)) = (&self.last_snapshot, &self.last_reconcile) else {
            return false;
        };
        let mut since_seen = self.checks.iter().rev().take_while(|c| c.at >= *seen);
        r.at < *seen && since_seen.any(|c| c.codes.contains(&Code::ReconcileStale))
    }

    pub fn halted(&self) -> bool {
        self.halt.is_halted()
    }

    pub fn halt_codes(&self) -> Vec<Code> {
        self.halt.codes()
    }

    pub fn reconcile_mark(&self) -> Option<ReconcileMark> {
        self.last_reconcile
            .as_ref()
            .map(|r| ReconcileMark { at: r.at, ok: r.ok })
    }

    pub fn effective_target(&self) -> Option<&Target> {
        self.target.as_ref().map(|(_, t)| t)
    }

    pub fn proposed_plans(&self) -> impl Iterator<Item = &PlanRec> {
        self.plans
            .values()
            .filter(|p| p.state == PlanState::Proposed)
    }

    /// Orders in `UNKNOWN` (M7 states); none exist in M6.
    pub fn has_unknown_orders(&self) -> bool {
        self.orders
            .values()
            .any(|o| o.tracked.state == OrderState::Unknown)
    }

    /// The baseline is what the observation saw, as of the moment it was taken (not the moment the reconcile was written): an
    /// order created after that moment is not in these holdings, and R5 counts its fills in full.
    fn make_baseline(&self, snapshot: &Snapshot) -> Baseline {
        // The holdings were read at the "holdings" part time, which can be seconds before the snapshot is stamped. An order created
        // after that read is not in these holdings, so its fills must count in full at the next reconcile (R5): the baseline is
        // as old as the holdings.
        Baseline {
            at: snapshot
                .parts
                .get("holdings")
                .copied()
                .unwrap_or(snapshot.taken_at),
            holdings: snapshot
                .holdings
                .iter()
                .map(|h| (h.symbol.clone(), h.qty))
                .collect(),
            usd_cash: snapshot.cash.usd_buying_power,
            order_fills: Arc::clone(&self.order_fills),
        }
    }

    /// When what an event of time `at` records was seen. The events of one check have one time, that of their writing, which slow
    /// reads can put after the observation (L6); its `SNAPSHOT` comes first and names the observation's time.
    fn seen_at(&self, at: Millis) -> Millis {
        match &self.last_snapshot {
            Some((_, s, written)) if *written == at => s.taken_at,
            _ => at,
        }
    }

    pub fn apply(&mut self, seq: u64, at: Millis, ev: &Event) {
        self.head_seq = seq;
        match ev {
            Event::Genesis(g) => {
                self.created_at = Some(at);
                self.genesis = Some(g.clone());
            }
            Event::ConfigSet(c) => self.config = Some(c.config.clone()),
            Event::TargetProposed(p) => {
                self.targets.insert(p.target_hash.clone(), p.target.clone());
                self.pending = Some(PendingTarget {
                    target: p.target.clone(),
                    hash: p.target_hash.clone(),
                    proposed_at: at,
                    effective_at: p.effective_at,
                });
            }
            Event::TargetEffective(r) => {
                if let Some(t) = self.targets.get(&r.target_hash) {
                    self.target = Some((r.target_hash.clone(), t.clone()));
                    self.target_effective_at = Some(at);
                }
                if self
                    .pending
                    .as_ref()
                    .is_some_and(|p| p.hash == r.target_hash)
                {
                    self.pending = None;
                }
            }
            Event::TargetCanceled(r) => {
                if self
                    .pending
                    .as_ref()
                    .is_some_and(|p| p.hash == r.target_hash)
                {
                    self.pending = None;
                }
            }
            Event::Snapshot(s) => {
                self.day_closed.insert(
                    s.snapshot.trading_date,
                    s.snapshot.session.close_at.is_none(),
                );
                if let Some(total) = snapshot_total(&s.snapshot) {
                    self.curve.insert(s.snapshot.trading_date, total);
                }
                let snap = Arc::new(s.snapshot.clone());
                self.last_snapshot = Some((s.snapshot_hash.clone(), Arc::clone(&snap), at));
                self.recent.push((s.snapshot_hash.clone(), snap));
                if self.recent.len() > RECENT_KEEP {
                    self.recent.remove(0);
                }
            }
            Event::Reconcile(r) => self.apply_reconcile(seq, at, r),
            Event::Check(c) => Arc::make_mut(&mut self.checks).push(CheckRec {
                seq,
                at,
                open_day: self.last_snapshot.as_ref().and_then(|(_, s, written)| {
                    let open = s.session.state == pbl_account::snapshot::SessionState::Open
                        && at.0 - written.0 <= 300_000;
                    open.then_some(s.trading_date)
                }),
                codes: c.codes.clone(),
                plan_hash: c.plan_hash.clone(),
                forced_plan_hash: c.forced_plan_hash.clone(),
            }),
            Event::PlanProposed(p) => {
                Arc::make_mut(&mut self.plan_proposed_at).push(at);
                let plan = p.plan.clone();
                let snap = self.snapshot_arc_by_hash(&plan.snapshot_hash);
                let breached = match (self.targets.get(&plan.target_hash), &snap) {
                    (Some(t), Some(s)) => breached_set(t, s),
                    _ => BTreeSet::new(),
                };
                let trading_date = snap
                    .as_ref()
                    .map(|s| s.trading_date)
                    .unwrap_or_else(|| crate::nytime::ny_date(at));
                if let Some(s) = snap {
                    Arc::make_mut(&mut self.plan_snapshots).insert(plan.snapshot_hash.clone(), s);
                }
                self.plans.insert(
                    plan.plan_id.clone(),
                    PlanRec {
                        plan,
                        state: PlanState::Proposed,
                        trading_date,
                        proposed_seq: seq,
                        proposed_at: at,
                        breached,
                    },
                );
            }
            Event::PlanState(p) => {
                if let Some(rec) = self.plans.get_mut(&p.plan_id) {
                    rec.state = p.state;
                    if p.state == PlanState::Skipped {
                        self.skip = Some(SkipMemory {
                            reason: rec.plan.reason,
                            breached: rec.breached.clone(),
                            trading_date: rec.trading_date,
                        });
                    }
                }
            }
            Event::OrderObserved(o) => {
                // `ABSENT` is what the owner accepted for an order that the lists do not show (O10): they showed no new fill
                if o.state != OrderState::Absent {
                    Arc::make_mut(&mut self.order_fills).insert(o.order_id.clone(), o.filled_qty);
                }
                let prev_ordered = self.orders.get(&o.order_id).and_then(|r| r.ordered_at);
                let first_shown_fill = self
                    .orders
                    .get(&o.order_id)
                    .map_or(o.filled_qty, |r| r.first_shown_fill);
                let recorded_at = self
                    .orders
                    .get(&o.order_id)
                    .map_or_else(|| self.seen_at(at), |r| r.recorded_at);
                self.orders.insert(
                    o.order_id.clone(),
                    OrderRec {
                        order_id: o.order_id.clone(),
                        origin: o.origin,
                        tracked: Tracked {
                            state: o.state,
                            filled_qty: o.filled_qty,
                        },
                        recorded_at,
                        symbol: o.symbol.clone(),
                        side: o.side,
                        qty: o.qty,
                        ordered_at: prev_ordered,
                        first_shown_fill,
                    },
                );
            }
            Event::FillObserved(f) => {
                let rec = FillRec {
                    event: f.clone(),
                    seq,
                    order_id: f.order_id.clone(),
                    at: f.observed_at,
                    diff_vs_ref_bp: f.diff_vs_ref_bp,
                    diff_vs_close_bp: f.diff_vs_close_bp,
                    close_written_at: f.diff_vs_close_bp.map(|_| at),
                };
                let key = (f.order_id.clone(), f.observed_at);
                match self.fill_index.get(&key).copied() {
                    // R8: a later row for the same fill may only add what the earlier one lacked. Anything else it says differently
                    // is not applied and is counted as a difference (the replay reports it).
                    Some(i) => {
                        let believed = self.close_diff_bp(&self.fills[i]);
                        if adds_only(&self.fills[i].event, believed, f) {
                            // a believed close difference keeps the time it was first written
                            let written = if believed.is_some() {
                                self.fills[i].close_written_at
                            } else {
                                rec.close_written_at
                            };
                            let old_seq = self.fills[i].seq;
                            Arc::make_mut(&mut self.fills)[i] = FillRec {
                                close_written_at: written,
                                ..rec
                            };
                            let by_seq = Arc::make_mut(&mut self.fill_by_seq);
                            by_seq.remove(&old_seq);
                            by_seq.insert(seq, i);
                        } else {
                            self.fill_conflicts += 1;
                        }
                    }
                    None => {
                        let i = self.fills.len();
                        Arc::make_mut(&mut self.fills).push(rec);
                        Arc::make_mut(&mut self.fill_index).insert(key, i);
                        Arc::make_mut(&mut self.fill_by_seq).insert(seq, i);
                    }
                }
            }
            Event::ManualMatched(m) => {
                let leg = (m.plan_id.clone(), m.leg_no);
                self.matched_legs.insert(leg.clone());
                let rev = Arc::make_mut(&mut self.order_to_matched_leg);
                if let Some(old_oid) = self
                    .matched_order_of
                    .insert(leg.clone(), m.order_id.clone())
                    && old_oid != m.order_id
                    && rev.get(&old_oid) == Some(&leg)
                {
                    rev.remove(&old_oid);
                }
                rev.insert(m.order_id.clone(), leg);
                if let Some(o) = self.orders.get_mut(&m.order_id) {
                    o.origin = Origin::Manual;
                }
            }
            Event::ExternalOrder(e) => {
                self.external_ids.insert(e.order_id.clone());
                Arc::make_mut(&mut self.order_fills).insert(e.order_id.clone(), e.filled_qty);
                let first_shown_fill = self
                    .orders
                    .get(&e.order_id)
                    .map_or(e.filled_qty, |r| r.first_shown_fill);
                self.orders.insert(
                    e.order_id.clone(),
                    OrderRec {
                        order_id: e.order_id.clone(),
                        origin: Origin::External,
                        tracked: Tracked {
                            state: e.state,
                            filled_qty: e.filled_qty,
                        },
                        recorded_at: self.seen_at(at),
                        symbol: e.symbol.clone(),
                        side: e.side,
                        qty: e.qty,
                        ordered_at: Some(e.ordered_at),
                        first_shown_fill,
                    },
                );
            }
            Event::Halt(h) => {
                self.halt.apply(seq, at, ev);
                Arc::make_mut(&mut self.halt_history).push(HaltNote {
                    at,
                    codes: h.codes.clone(),
                });
            }
            Event::OrderAck(a) => {
                self.halt.apply(seq, at, ev);
                // O10: the owner accepted what the broker shows for this order, so that is the fill that the lists last showed, also
                // when the ledger had the same one and the rebase wrote no event. An order that the lists do not show (`ABSENT`)
                // keeps the fill that they last showed.
                // The baseline stays what the last `RECONCILE` saw (R5). The ack did not look at the holdings, so whether they moved
                // with a fill that came or was taken back since is for the next check to compare: a fill that the ack put into the
                // baseline would hide holdings that did not follow, or a change of the other way that cancels it. After a
                // `RECONCILE` that saw the fill the baseline has it already. Where an older ledger does not name that fill
                // (`unrecordedFills`), it counts once more until the next `RECONCILE`, and the holdings are reported.
                if let Some(o) = self.orders.get(&a.order_id)
                    && o.tracked.state != OrderState::Absent
                {
                    Arc::make_mut(&mut self.order_fills)
                        .insert(a.order_id.clone(), o.tracked.filled_qty);
                }
            }
            Event::Resume(_) => {
                self.halt.apply(seq, at, ev);
                self.last_resume_at = Some(at);
                self.resumes.push((seq, at));
            }
            // R5: the ack lifts the block and leaves the baseline at the last `RECONCILE`. Older ledgers name the last `SNAPSHOT`
            // here, which may hold a change that no `RECONCILE` reported, so the name is not followed for them either.
            Event::PositionAck(_) => self.halt.apply(seq, at, ev),
            Event::PasskeyEnrolled(c) => {
                self.credentials.insert(c.credential_id.clone(), false);
            }
            Event::PasskeyRevoked(c) => {
                self.credentials.insert(c.credential_id.clone(), true);
            }
            Event::SessionsRevoked(_) => self.sessions_revoked_at = Some(at),
            Event::NotifySent(n) => {
                self.notify_sent.insert(n.k.clone(), at);
            }
            Event::Error(e) => self.errors.push(ErrorRec {
                seq,
                at,
                code: e.code,
            }),
            Event::Reserved(_) => {}
        }
    }

    fn apply_reconcile(&mut self, seq: u64, at: Millis, r: &ReconcileEvent) {
        self.halt.apply(seq, at, &Event::Reconcile(r.clone()));
        let rec = ReconcileRec {
            seq,
            at,
            ok: r.ok,
            codes: r.codes.clone(),
        };
        self.has_reconcile = true;
        // The listed fills that the ledger did not know: the holdings were compared with them, so the baseline takes them too. An
        // older ledger has none here, and its baseline takes the fills of the order events.
        if !r.unrecorded_fills.is_empty() {
            Arc::make_mut(&mut self.order_fills).extend(
                r.unrecorded_fills
                    .iter()
                    .map(|(id, filled)| (id.clone(), *filled)),
            );
        }
        // no other reconcile has this code
        if r.codes.contains(&Code::UnknownOrder) {
            self.first_halt = Some(FirstHalt {
                at,
                fills: Arc::clone(&self.order_fills),
            });
        }
        // Every reconcile, including one that stopped at the first-reconcile rule (L8), is the baseline of the next: what it saw is
        // what the next one is compared with. Whether an unexplained change is accepted is the owner's (`POSITION_ACK`).
        if let Some(s) = self.snapshot_arc_by_hash(&r.snapshot_hash) {
            self.baseline = Some(self.make_baseline(&s));
        }
        self.last_reconcile = Some(rec.clone());
        Arc::make_mut(&mut self.reconciles).push(rec);
    }
}

impl LedgerState for LedgerView {
    fn staged(&self, now: Millis, events: &[Event]) -> Box<dyn LedgerState> {
        let mut staged = self.clone();
        for (i, ev) in events.iter().enumerate() {
            staged.apply(self.head_seq + 1 + i as u64, now, ev);
        }
        Box::new(staged)
    }

    fn has_reconciled(&self) -> bool {
        self.has_reconcile
    }

    fn created_at(&self) -> Option<Millis> {
        self.created_at
    }

    fn creation_trading_date(&self) -> Option<TradingDate> {
        self.genesis.as_ref().map(|g| g.creation_trading_date)
    }

    fn external_order_ids(&self) -> &BTreeSet<String> {
        &self.external_ids
    }

    fn order(&self, order_id: &str) -> Option<&OrderRec> {
        self.orders.get(order_id)
    }

    fn ledger_orders(&self) -> Vec<LedgerOrder> {
        self.orders
            .values()
            .map(|o| LedgerOrder {
                order_id: o.order_id.clone(),
                tracked: o.tracked,
                listed_fill: self
                    .order_fills
                    .get(&o.order_id)
                    .copied()
                    .unwrap_or(o.tracked.filled_qty),
                recorded_at: o.recorded_at,
            })
            .collect()
    }

    fn listed_fill_qty(&self, order_id: &str) -> Option<u64> {
        let o = self.orders.get(order_id)?;
        Some(
            self.order_fills
                .get(order_id)
                .copied()
                .unwrap_or(o.tracked.filled_qty),
        )
    }

    fn unlisted_unbaselined_orders(&self, listed: &BTreeSet<&str>) -> Vec<(&OrderRec, u64)> {
        let in_baseline = |id: &str| {
            self.baseline
                .as_ref()
                .and_then(|b| b.order_fills.get(id))
                .copied()
        };
        self.orders
            .values()
            .filter(|o| !listed.contains(o.order_id.as_str()))
            .filter_map(|o| {
                let listed_fill = self
                    .order_fills
                    .get(&o.order_id)
                    .copied()
                    .unwrap_or(o.tracked.filled_qty);
                (in_baseline(&o.order_id) != Some(listed_fill)).then_some((o, listed_fill))
            })
            .collect()
    }

    fn recorded_fill_qty(&self, order_id: &str) -> u64 {
        self.orders
            .get(order_id)
            .map_or(0, |o| o.tracked.filled_qty)
    }

    fn baseline(&self) -> Option<&Baseline> {
        self.baseline.as_ref()
    }

    fn fills_awaiting_close(&self, now: Millis) -> Vec<&FillRec> {
        const HORIZON_MS: i64 = 8 * 86_400_000;
        self.fills
            .iter()
            .filter(|f| now.0 - f.at.0 <= HORIZON_MS && self.close_diff_bp(f).is_none())
            .collect()
    }

    /// A fill is compared with the close of its own day, and a wrong day gives a wrong number that is never corrected, so:
    /// the day of its order (placed that day, from the order's time or from the plan it was matched to) counts only if the
    /// fill was seen on that same day. A fill first seen on a later day has no certain day here (the live path knows the
    /// broker's fill time and uses it).
    fn fill_day(&self, rec: &FillRec) -> Option<TradingDate> {
        let seen = crate::nytime::ny_date(rec.at);
        let order_day = self
            .orders
            .get(&rec.order_id)
            .and_then(|o| o.ordered_at)
            .map(crate::nytime::ny_date)
            .or_else(|| self.matched_plan_day(&rec.order_id))?;
        (order_day == seen).then_some(seen)
    }

    fn proposed_plans(&self) -> Vec<&PlanRec> {
        LedgerView::proposed_plans(self).collect()
    }

    fn live_plans(&self) -> Vec<&PlanRec> {
        self.plans
            .values()
            .filter(|p| matches!(p.state, PlanState::Proposed | PlanState::Executing))
            .collect()
    }

    fn plan(&self, plan_id: &str) -> Option<&PlanRec> {
        self.plans.get(plan_id)
    }

    fn listed_plans(&self) -> Vec<ListedPlan> {
        self.plans
            .values()
            .map(|p| ListedPlan {
                plan_id: p.plan.plan_id.clone(),
                state: p.state,
                reason: p.plan.reason,
            })
            .collect()
    }

    fn matched_legs(&self) -> &BTreeSet<(String, u32)> {
        &self.matched_legs
    }

    fn matched_orders(&self, plan_id: &str) -> Vec<(u32, Option<&OrderRec>)> {
        self.matched_order_of
            .iter()
            .filter(|((p, _), _)| p == plan_id)
            .map(|((_, leg_no), oid)| (*leg_no, self.orders.get(oid)))
            .collect()
    }

    fn matched_ref_price(&self, order_id: &str) -> Option<Decimal> {
        let (plan_id, leg_no) = self.matched_leg_of(order_id)?;
        self.leg_ref_price(plan_id, leg_no)
    }

    fn leg_ref_price(&self, plan_id: &str, leg_no: u32) -> Option<Decimal> {
        self.plans
            .get(plan_id)?
            .plan
            .legs
            .iter()
            .find(|l| l.leg_no == leg_no)
            .map(|l| l.ref_price_usd)
    }

    fn skip(&self) -> Option<&SkipMemory> {
        self.skip.as_ref()
    }

    fn pending_target(&self) -> Option<&PendingTarget> {
        self.pending.as_ref()
    }

    fn effective_target(&self) -> Option<&Target> {
        LedgerView::effective_target(self)
    }

    fn has_unknown_orders(&self) -> bool {
        LedgerView::has_unknown_orders(self)
    }

    fn oldest_live_order_day(&self) -> Option<TradingDate> {
        self.orders
            .values()
            .filter(|o| !o.tracked.state.is_terminal())
            .map(|o| self.order_day(o, crate::nytime::ny_date))
            .min()
    }

    fn oldest_unbaselined_order_kst_day(&self) -> Option<TradingDate> {
        let baseline_fill = |id: &str| self.baseline.as_ref().and_then(|b| b.order_fills.get(id));
        self.orders
            .keys()
            .filter(|id| baseline_fill(id) != self.order_fills.get(*id))
            .filter_map(|id| self.order_kst_day(id))
            .min()
    }

    fn order_kst_day(&self, order_id: &str) -> Option<TradingDate> {
        let order = self.orders.get(order_id)?;
        Some(self.order_day(order, |at| {
            TradingDate::parse(&crate::nytime::kst_date_string(at)).expect("kst date")
        }))
    }

    fn position_unexplained(&self) -> bool {
        self.halt.position_unexplained
    }

    fn reconcile_mark(&self) -> Option<ReconcileMark> {
        LedgerView::reconcile_mark(self)
    }

    fn last_notified(&self, key: &str) -> Option<Millis> {
        self.notify_sent.get(key).copied()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pbl_account::event::{FillObserved, ManualMatched, OrderObserved};
    use pbl_account::snapshot::{Cash, Holding, PrevClose, Quote, Session, SessionState};

    fn dec(s: &str) -> Decimal {
        Decimal::parse(s).unwrap()
    }

    fn minimal_snapshot(at: Millis) -> (String, Snapshot) {
        let day = crate::nytime::ny_date(at);
        let mut parts = BTreeMap::new();
        parts.insert("holdings".to_string(), at);
        let snap = Snapshot {
            taken_at: at,
            trading_date: day,
            session: Session {
                state: SessionState::Open,
                close_at: Some(Millis(at.0 + 3_600_000)),
                cutoff_at: Some(Millis(at.0 + 1_800_000)),
            },
            holdings: vec![Holding {
                symbol: "AAA".into(),
                qty: 10,
                sellable_qty: 10,
                avg_price_usd: Some(dec("100.00")),
            }],
            cash: Cash {
                usd_buying_power: dec("1000.00"),
                krw_buying_power: Decimal::ZERO,
            },
            open_orders: vec![],
            quotes: vec![Quote {
                symbol: "AAA".into(),
                price_usd: dec("100.00"),
                quote_at: Some(at),
            }],
            prev_close: vec![PrevClose {
                symbol: "AAA".into(),
                close_usd: dec("100.00"),
            }],
            fx_usd_krw: dec("1350.00"),
            commission_rate: None,
            parts,
        };
        let hash = pbl_account::canon::hex(&snap.hash().unwrap());
        (hash, snap)
    }

    #[test]
    fn reverse_match_index_tracks_reassignment() {
        let mut v = LedgerView::default();
        let t = Millis(1_700_000_000_000);
        v.apply(
            1,
            t,
            &Event::ManualMatched(ManualMatched {
                order_id: "O1".into(),
                plan_id: "P1".into(),
                leg_no: 1,
            }),
        );
        assert_eq!(v.matched_leg_of("O1"), Some(("P1", 1)));
        // Reassign leg (P1, 1) to O2: O1 must no longer resolve to (P1, 1).
        v.apply(
            2,
            t,
            &Event::ManualMatched(ManualMatched {
                order_id: "O2".into(),
                plan_id: "P1".into(),
                leg_no: 1,
            }),
        );
        assert_eq!(v.matched_leg_of("O1"), None);
        assert_eq!(v.matched_leg_of("O2"), Some(("P1", 1)));
    }

    #[test]
    fn fill_indices_track_updates_and_suppression() {
        let mut v = LedgerView::default();
        let obs = Millis(1_700_000_000_000);
        let fill1 = FillObserved {
            order_id: "O1".into(),
            filled_qty: 5,
            avg_price_usd: dec("100.00"),
            fee_usd: None,
            settlement_date: None,
            observed_at: obs,
            diff_vs_ref_bp: Some(2),
            diff_vs_close_bp: None,
        };
        v.apply(10, obs, &Event::FillObserved(fill1.clone()));
        assert!(!v.is_superseded_fill("O1", obs, 10));
        assert_eq!(v.close_diff_of_row(10), None);

        let fill2 = FillObserved {
            diff_vs_close_bp: Some(-4),
            ..fill1
        };
        v.apply(20, Millis(obs.0 + 60_000), &Event::FillObserved(fill2));
        assert!(v.is_superseded_fill("O1", obs, 10));
        assert!(!v.is_superseded_fill("O1", obs, 20));
        assert_eq!(v.close_diff_of_row(10), None);
        assert_eq!(v.close_diff_of_row(20), Some(-4));
        assert_eq!(v.fills.len(), 1);
    }

    #[test]
    fn order_fills_cow_isolates_baseline_and_staged_view() {
        let mut v = LedgerView::default();
        let t = Millis(1_700_000_000_000);
        let (snap_hash, snap) = minimal_snapshot(t);
        v.apply(
            1,
            t,
            &Event::Snapshot(Box::new(pbl_account::event::SnapshotEvent {
                snapshot_hash: snap_hash.clone(),
                snapshot: snap,
            })),
        );
        v.apply(
            2,
            t,
            &Event::OrderObserved(OrderObserved {
                order_id: "O1".into(),
                origin: Origin::External,
                symbol: "AAA".into(),
                side: Side::Buy,
                qty: 10,
                filled_qty: 3,
                state: OrderState::Partial,
                avg_fill_price_usd: None,
                plan_id: None,
                leg_no: None,
            }),
        );
        v.apply(
            3,
            t,
            &Event::Reconcile(ReconcileEvent {
                snapshot_hash: snap_hash,
                ok: true,
                codes: vec![],
                positions: vec![],
                cash_delta_usd: Decimal::ZERO,
                unrecorded_fills: BTreeMap::new(),
            }),
        );
        // Baseline must stay at 3 even after order_fills advances to 7.
        v.apply(
            4,
            Millis(t.0 + 1000),
            &Event::OrderObserved(OrderObserved {
                order_id: "O1".into(),
                origin: Origin::External,
                symbol: "AAA".into(),
                side: Side::Buy,
                qty: 10,
                filled_qty: 7,
                state: OrderState::Partial,
                avg_fill_price_usd: None,
                plan_id: None,
                leg_no: None,
            }),
        );
        assert_eq!(v.baseline.as_ref().unwrap().order_fills.get("O1"), Some(&3));
        assert_eq!(v.order_fills.get("O1"), Some(&7));

        let staged = v.staged(
            Millis(t.0 + 2000),
            &[Event::OrderObserved(OrderObserved {
                order_id: "O1".into(),
                origin: Origin::External,
                symbol: "AAA".into(),
                side: Side::Buy,
                qty: 10,
                filled_qty: 10,
                state: OrderState::Filled,
                avg_fill_price_usd: None,
                plan_id: None,
                leg_no: None,
            })],
        );
        assert_eq!(staged.listed_fill_qty("O1"), Some(10));
        assert_eq!(v.order_fills.get("O1"), Some(&7));
    }

    #[test]
    fn fills_awaiting_close_skips_beyond_horizon() {
        let mut v = LedgerView::default();
        let old = Millis(1_700_000_000_000);
        let recent = Millis(old.0 + 10 * 86_400_000);
        let f = |id: &str, at: Millis| {
            Event::FillObserved(FillObserved {
                order_id: id.into(),
                filled_qty: 1,
                avg_price_usd: dec("10.00"),
                fee_usd: None,
                settlement_date: None,
                observed_at: at,
                diff_vs_ref_bp: None,
                diff_vs_close_bp: None,
            })
        };
        v.apply(1, old, &f("OLD", old));
        v.apply(2, recent, &f("NEW", recent));
        let awaiting = v.fills_awaiting_close(Millis(recent.0 + 1000));
        assert_eq!(awaiting.len(), 1);
        assert_eq!(awaiting[0].order_id, "NEW");
    }
}
