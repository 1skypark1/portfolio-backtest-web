//! The check judgment: what the ledger should record after a check has read the broker (section 8.5 R2-R9, 8.11 L3, L8).
//!
//! A judgment is a value function. It takes the ledger state ([`LedgerView`]), the observation, the order lists, the clock
//! reading and the configuration, and returns the events to commit, in the order they must be committed, plus the report
//! facts. It holds no [`crate::core::Core`], does no I/O and reads no clock, so a rule is tested by folding events into a view,
//! calling it and asserting the list (no fake HTTP server, temporary ledger or token lock). The check loop commits the list in
//! one ledger transaction and notifies.
//!
//! So far this is the reconcile judgment: orders and fills the lists show (R4, R8), the external and the manually matched order
//! (P13), the mismatch halt (R5), the wait for a position change the lists do not explain yet (R7) and the first reconcile (L8).
//! The R7 and R8 pieces sit here because they are events of the same ordered list. Which closes R8 asks the broker for, and
//! which answered days it may use, is decided here too ([`closes_to_ask`]); the check loop only makes the read. The plan
//! settlement (P11, P13) and the plan phase are still decided in the check loop. The first and the regular reconcile have the
//! same shape: events out.

use crate::broker::{FillInfo, OrderLists};
use crate::view::{LedgerView, OrderRec};
use pbl_account::code::Code;
use pbl_account::config::Config;
use pbl_account::event::{
    Event, ExternalOrder, FillObserved, ManualMatched, NotifySent, OrderObserved, PlanStateEvent,
    ReconcileEvent,
};
use pbl_account::halt::mismatch_halt;
use pbl_account::money::Decimal;
use pbl_account::order::{OrderState, Origin, observed_state};
use pbl_account::plan_state::{PlanState, expired_at};
use pbl_account::reconcile::{
    BrokerOrder, Classified, LedgerOrder, PlanView, ReconcileInput, first_reconcile,
    first_reconcile_due, plan_fully_matched, reconcile,
};
use pbl_account::snapshot::Snapshot;
use pbl_account::time::{Millis, TradingDate};
use pbl_notify::Kind as Notify;
use std::collections::{BTreeMap, BTreeSet};

/// Everything the reconcile judgment decides from.
pub struct ReconcileJudgmentInput<'a> {
    pub view: &'a LedgerView,
    pub config: &'a Config,
    /// The observation the lists were read with, already stamped with its cutoff.
    pub snapshot: &'a Snapshot,
    pub snapshot_hash: &'a str,
    pub lists: &'a OrderLists,
    pub now: Millis,
    /// When a position change that the lists do not explain was first seen, per symbol (R7). Kept in memory by the caller.
    pub unexplained_since: &'a BTreeMap<String, Millis>,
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
    /// A holding change that no listed order explains yet is waited for (R7): no `RECONCILE` is in `events`.
    pub deferred: bool,
    /// The wait start of each symbol after this judgment (R7).
    pub unexplained_since: BTreeMap<String, Millis>,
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
/// answer leaves the field empty for now; the next check after the close asks again.
pub fn closes_to_ask(
    view: &LedgerView,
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
        if let (Some(o), Some(day)) = (view.orders.get(&f.order_id), view.fill_day(f))
            && closed.contains(day)
        {
            symbols.insert(o.symbol.clone());
        }
    }
    for b in &lists.orders {
        let known = view.order_fills.get(&b.order_id).copied().unwrap_or(0);
        let day = lists
            .fills
            .get(&b.order_id)
            .and_then(|i| live_fill_day(b, i, now));
        if b.filled_qty > known && day.is_some_and(|d| closed.contains(d)) {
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
    info.filled_day.or_else(|| {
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
        unexplained_since,
    } = *input;
    let mut since = unexplained_since.clone();
    let mut j = ReconcileJudgment::default();

    if !view.has_reconcile {
        let created = view.created_at.unwrap_or(now);
        if !first_reconcile_due(false, created, now, cfg) {
            j.unexplained_since = since;
            return j;
        }
        let creation_date = view
            .genesis
            .as_ref()
            .map(|g| g.creation_trading_date)
            .unwrap_or(snap.trading_date);
        if let Some(fr) = first_reconcile(
            creation_date,
            &lists.orders,
            &view.external_ids,
            hash.to_string(),
        ) {
            // `HALT`, `EXTERNAL_ORDER`s, `RECONCILE`: designed to be safe when only a prefix reaches the ledger, and now all or none
            j.events = fr.events;
            attention(view, now, &mut j);
            j.reconcile_ok = Some(false);
            j.unexplained_since = since;
            return j;
        }
    }

    let ledger_orders: Vec<LedgerOrder> = view
        .orders
        .values()
        .map(|o| LedgerOrder {
            order_id: o.order_id.clone(),
            tracked: o.tracked,
            recorded_at: o.recorded_at,
        })
        .collect();
    let mut proposed: Vec<_> = view.proposed_plans().collect();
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
    let mut out = reconcile(&ReconcileInput {
        now,
        config: cfg,
        ledger_orders: &ledger_orders,
        candidates: &[],
        plans: &plans,
        matched_legs: &view.matched_legs,
        broker_orders: &lists.orders,
        baseline: view.baseline.as_ref(),
        holdings_now: &holdings_now,
        usd_cash_now: snap.cash.usd_buying_power,
        snapshot_hash: hash.to_string(),
    });

    let by_id: BTreeMap<&str, &BrokerOrder> = lists
        .orders
        .iter()
        .map(|b| (b.order_id.as_str(), b))
        .collect();
    let mut events: Vec<Event> = Vec::new();
    // legal moves of orders the ledger already holds
    for (id, tracked) in &out.order_check.updates {
        let (Some(b), Some(rec)) = (by_id.get(id.as_str()), view.orders.get(id)) else {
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
                let ref_price = view
                    .plans
                    .get(plan_id)
                    .and_then(|p| p.plan.legs.iter().find(|l| l.leg_no == *leg_no))
                    .map(|l| l.ref_price_usd);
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
    // `listGraceSec` has passed since it was first seen; only then it is `POSITION_UNEXPLAINED`. While it waits, nothing is
    // written as the reconcile and no plan is made (`RECONCILE_STALE`).
    if defer_unexplained(&mut out.event, cfg, now, &mut since) {
        j.deferred = true;
    } else {
        j.reconcile_ok = Some(out.event.ok);
        j.events.push(Event::Reconcile(out.event));
    }
    close_updates(view, &lists.closes, now, &mut j.events);
    j.unexplained_since = since;
    j
}

/// P13 and P11 after the reconcile, read from the ledger state with the reconcile's list in force: a plan whose every leg is
/// matched to a fully filled order, with an OK reconcile, is done (an order that closed unfilled or partly leaves the plan open
/// until its cutoff); a plan past its cutoff expires. The events go into one ledger transaction.
pub fn judge_settlement(view: &LedgerView, now: Millis, reconcile_ok: bool) -> Vec<Event> {
    let mut events = Vec::new();
    for rec in view.proposed_plans() {
        let id = &rec.plan.plan_id;
        let pv = PlanView::from_plan(&rec.plan, rec.state, rec.trading_date);
        let matched: Vec<(String, u32)> = view
            .matched_order_of
            .keys()
            .filter(|(p, _)| p == id)
            .cloned()
            .collect();
        let all_final = matched.iter().all(|k| {
            view.matched_order_of
                .get(k)
                .and_then(|oid| view.orders.get(oid))
                .is_some_and(|o| o.tracked.state == OrderState::Filled)
        });
        let state = if reconcile_ok && plan_fully_matched(&pv, &matched) && all_final {
            PlanState::Done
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

/// N4: whether a notice of this kind may go out now, given when the ledger last recorded one.
pub(crate) fn may_notify(view: &LedgerView, kind: Notify, now: Millis) -> bool {
    let last = view
        .notify_sent
        .get(kind.key())
        .map(|m| m.0.div_euclid(1000));
    pbl_notify::may_send(last, now.0.div_euclid(1000))
}

/// Queues an attention notice if N4 allows it. Its `NOTIFY_SENT` record goes into the list now (appended after the events
/// before it) and the notice is sent only once the list is committed (the record comes first).
fn attention(view: &LedgerView, now: Millis, j: &mut ReconcileJudgment) {
    let kind = Notify::Attention;
    if j.notify.contains(&kind) {
        return;
    }
    if may_notify(view, kind, now) {
        j.events.push(Event::NotifySent(NotifySent {
            k: kind.key().to_string(),
        }));
        j.notify.push(kind);
    }
}

/// Starts, keeps or ends the wait of each unexplained symbol. When the position change is the only thing wrong and every
/// unexplained symbol is still inside its wait, the event is emptied (it is not written) and `true` is returned.
fn defer_unexplained(
    ev: &mut ReconcileEvent,
    cfg: &Config,
    now: Millis,
    since: &mut BTreeMap<String, Millis>,
) -> bool {
    let grace_ms = i64::from(cfg.list_grace_sec) * 1000;
    let unexplained: BTreeSet<&String> = ev
        .positions
        .iter()
        .filter(|r| r.delta_qty != r.explained_qty)
        .map(|r| &r.symbol)
        .collect();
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

fn fill_if_new(
    view: &LedgerView,
    rec: &OrderRec,
    b: &BrokerOrder,
    lists: &OrderLists,
    now: Millis,
    events: &mut Vec<Event>,
) {
    let known = view.order_fills.get(&b.order_id).copied().unwrap_or(0);
    if b.filled_qty > known {
        // the plan's reference price, when this order was matched to a leg
        let ref_price = view
            .matched_order_of
            .iter()
            .find(|(_, oid)| **oid == rec.order_id)
            .and_then(|((plan_id, leg_no), _)| {
                view.plans
                    .get(plan_id)
                    .and_then(|p| p.plan.legs.iter().find(|l| l.leg_no == *leg_no))
                    .map(|l| l.ref_price_usd)
            });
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
    view: &LedgerView,
    closes: &BTreeMap<(String, TradingDate), Decimal>,
    now: Millis,
    events: &mut Vec<Event>,
) {
    if closes.is_empty() {
        return;
    }
    let mut staged = view.clone();
    for (i, ev) in events.iter().enumerate() {
        staged.apply(view.head_seq + 1 + i as u64, now, ev);
    }
    let todo: Vec<FillObserved> = staged
        .fills_awaiting_close(now)
        .into_iter()
        .filter_map(|f| {
            let symbol = staged.orders.get(&f.order_id)?.symbol.clone();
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
