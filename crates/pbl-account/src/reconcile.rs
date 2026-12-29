//! Reconcile rules (section 8.9: R3-R7) and the first reconcile of a new ledger (L8).
//!
//! Everything is a function of what the caller read: the ledger's view of its orders, the broker's lists, the previous
//! reconcile's observation and `now`. The caller reads the lists to the end first; a read that could not finish never
//! reaches this module (R9).

use crate::code::Code;
use crate::config::Config;
use crate::event::{Event, ExternalOrder, Halt, HaltBy, PositionRow, ReconcileEvent};
use crate::money::Decimal;
use crate::order::{ListKind, Mismatch, Observed, OrderState, Tracked, apply_observation};
use crate::plan::Plan;
use crate::plan_state::PlanState;
use crate::snapshot::Side;
use crate::time::{Millis, TradingDate};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// An order as the broker lists it. `trading_date` is the New York trading day of `ordered_at`, which the caller derives
/// from the calendar (the broker's `from`/`to` filters work in KST days, A9).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BrokerOrder {
    pub order_id: String,
    pub symbol: String,
    pub side: Side,
    pub qty: u64,
    pub filled_qty: u64,
    pub list: ListKind,
    pub limit_price_usd: Option<Decimal>,
    pub ordered_at: Millis,
    pub trading_date: TradingDate,
}

impl BrokerOrder {
    pub fn observed(&self) -> Observed {
        Observed {
            list: self.list,
            qty: self.qty,
            filled_qty: self.filled_qty,
        }
    }
}

/// An order the ledger holds with an `orderId`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LedgerOrder {
    pub order_id: String,
    pub tracked: Tracked,
    /// The filled quantity that the order lists last showed, as far as the ledger says. After a mismatch it is the one that
    /// `RECONCILE.unrecordedFills` names, and not the one in `tracked`.
    pub listed_fill: u64,
    /// When the ledger first saw it (the observation of the check that recorded it), for the listing grace (R7).
    pub recorded_at: Millis,
}

// ---------------------------------------------------------------------------------------------------------------
// R3 / R7

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Finding {
    /// Not on the OPEN or CLOSED list after the grace period.
    Missing,
    Illegal(Mismatch),
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OrderCheck {
    /// Orders that get an order event, with the state it records: those that moved legally, and those that the lists show with the
    /// ledger's own fill again after they last showed another one (a mismatch). Without the event only a `RECONCILE` would say so,
    /// and a check that waits (R7) writes none.
    pub updates: Vec<(String, Tracked)>,
    pub findings: Vec<(String, Finding)>,
}

/// R3: a ledger order that is not final must be listed once `listGraceSec` has passed (R7) and must follow O9. A final
/// order is checked only if the broker lists it; it may drop off the list.
pub fn check_ledger_orders(
    ledger: &[LedgerOrder],
    broker: &[BrokerOrder],
    now: Millis,
    cfg: &Config,
) -> OrderCheck {
    let by_id: BTreeMap<&str, &BrokerOrder> =
        broker.iter().map(|b| (b.order_id.as_str(), b)).collect();
    let mut out = OrderCheck::default();
    for l in ledger {
        match by_id.get(l.order_id.as_str()) {
            Some(b) => match apply_observation(Some(l.tracked), &b.observed()) {
                Ok(next) => {
                    if next != l.tracked || b.filled_qty != l.listed_fill {
                        out.updates.push((l.order_id.clone(), next));
                    }
                }
                Err(m) => out.findings.push((l.order_id.clone(), Finding::Illegal(m))),
            },
            None => {
                let in_grace = now.0 - l.recorded_at.0 < i64::from(cfg.list_grace_sec) * 1000;
                if !l.tracked.state.is_terminal() && !in_grace {
                    out.findings.push((l.order_id.clone(), Finding::Missing));
                }
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------
// R4 / P13

/// A ledger order without an `orderId` that the broker's list may still show: `INTENDED` or `UNKNOWN` (U2).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Candidate {
    pub symbol: String,
    pub side: Side,
    pub qty: u64,
    pub limit_price_usd: Option<Decimal>,
    pub intended_at: Millis,
}

/// A plan as P13 sees it.
#[derive(Clone, Debug)]
pub struct PlanView {
    pub plan_id: String,
    pub state: PlanState,
    /// Only a funded plan is a binding candidate (P13): an unfunded plan cannot be approved (A1), and binding a manual order
    /// is M6's approval.
    pub funded: bool,
    pub trading_date: TradingDate,
    /// The plan's `cutoffAt`: only an order placed before it is bound to the plan (P13).
    pub cutoff_at: Millis,
    pub legs: Vec<LegView>,
}

#[derive(Clone, Debug)]
pub struct LegView {
    pub leg_no: u32,
    pub symbol: String,
    pub side: Side,
    pub qty: u64,
}

impl PlanView {
    pub fn from_plan(plan: &Plan, state: PlanState, trading_date: TradingDate) -> PlanView {
        PlanView {
            plan_id: plan.plan_id.clone(),
            state,
            funded: plan.funded,
            trading_date,
            cutoff_at: plan.cutoff_at,
            legs: plan
                .legs
                .iter()
                .map(|l| LegView {
                    leg_no: l.leg_no,
                    symbol: l.symbol.clone(),
                    side: l.side,
                    qty: l.qty,
                })
                .collect(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Classified {
    /// Fits an `INTENDED`/`UNKNOWN` ledger order (U2); not classified here.
    Candidate {
        order_id: String,
    },
    /// P13: same symbol, side and quantity as a leg of a `PROPOSED` plan of the order's trading day, placed before its cutoff.
    ManualMatched {
        order_id: String,
        plan_id: String,
        leg_no: u32,
    },
    /// P13: same symbol and side as a leg but a different quantity. The ledger records `EXTERNAL_ORDER`; what the
    /// screen shows as `different` is decided apart from this (P11).
    ManualDifferent {
        order_id: String,
        plan_id: String,
        leg_no: u32,
    },
    External {
        order_id: String,
    },
}

/// How long after the intent a candidate order may have been created.
pub const CANDIDATE_WINDOW_SECS: i64 = 600;

fn fits_candidate(c: &Candidate, b: &BrokerOrder) -> bool {
    c.symbol == b.symbol
        && c.side == b.side
        && c.qty == b.qty
        && match (c.limit_price_usd, b.limit_price_usd) {
            (Some(x), Some(y)) => x == y,
            _ => true,
        }
        && b.ordered_at >= c.intended_at
        && b.ordered_at.0 - c.intended_at.0 <= CANDIDATE_WINDOW_SECS * 1000
}

/// R4: orders on the broker's list with no `orderId` in the ledger. Orders are taken oldest first, and a leg goes to the
/// first funded `PROPOSED` plan in `plans` that has it, so the caller passes plans in a fixed order (oldest first). An
/// unfunded plan is neither bound nor compared with (P13): the owner's sells of a short-of-dollars rebalance go to its
/// `sellsOnly`, not to the unfunded `full` proposed before it. An order binds only to a plan of its trading day that it was
/// placed before the cutoff of (P13): the post-close check sees orders placed after the cutoff too, and they are not the
/// plan's.
/// `known` holds the ledger's `orderId`s and
/// `already_matched` the `(planId, legNo)` pairs earlier reconciles matched, so a second manual order cannot take a leg
/// that is already taken.
pub fn classify_unledgered(
    broker: &[BrokerOrder],
    known: &BTreeSet<String>,
    candidates: &[Candidate],
    plans: &[PlanView],
    already_matched: &BTreeSet<(String, u32)>,
) -> Vec<Classified> {
    let mut used: BTreeSet<(String, u32)> = already_matched.clone();
    let mut out = Vec::new();
    let mut sorted: Vec<&BrokerOrder> = broker
        .iter()
        .filter(|b| !known.contains(&b.order_id))
        .collect();
    sorted.sort_by(|a, b| {
        a.ordered_at
            .cmp(&b.ordered_at)
            .then(a.order_id.cmp(&b.order_id))
    });
    for b in sorted {
        if candidates.iter().any(|c| fits_candidate(c, b)) {
            out.push(Classified::Candidate {
                order_id: b.order_id.clone(),
            });
            continue;
        }
        let mut matched = None;
        let mut different = None;
        for p in plans.iter().filter(|p| {
            p.state == PlanState::Proposed
                && p.funded
                && p.trading_date == b.trading_date
                && b.ordered_at < p.cutoff_at
        }) {
            for l in p.legs.iter().filter(|l| {
                l.symbol == b.symbol
                    && l.side == b.side
                    && !used.contains(&(p.plan_id.clone(), l.leg_no))
            }) {
                if l.qty == b.qty {
                    matched.get_or_insert((p.plan_id.clone(), l.leg_no));
                } else {
                    different.get_or_insert((p.plan_id.clone(), l.leg_no));
                }
            }
        }
        out.push(if let Some((plan_id, leg_no)) = matched {
            used.insert((plan_id.clone(), leg_no));
            Classified::ManualMatched {
                order_id: b.order_id.clone(),
                plan_id,
                leg_no,
            }
        } else if let Some((plan_id, leg_no)) = different {
            Classified::ManualDifferent {
                order_id: b.order_id.clone(),
                plan_id,
                leg_no,
            }
        } else {
            Classified::External {
                order_id: b.order_id.clone(),
            }
        });
    }
    out
}

/// P13: the plan is `DONE` when every leg is matched and (checked by the caller) the reconcile after the fills is OK.
pub fn plan_fully_matched(plan: &PlanView, matched: &[(String, u32)]) -> bool {
    !plan.legs.is_empty()
        && plan.legs.iter().all(|l| {
            matched
                .iter()
                .any(|(p, n)| *p == plan.plan_id && *n == l.leg_no)
        })
}

// ---------------------------------------------------------------------------------------------------------------
// R5 / R6

/// What the previous reconcile saw.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Baseline {
    pub at: Millis,
    pub holdings: BTreeMap<String, u64>,
    pub usd_cash: Decimal,
    /// `orderId → filled quantity` of every order seen then.
    pub order_fills: Arc<BTreeMap<String, u64>>,
}

impl Baseline {
    /// How much of a listed order's fill the baseline holdings are taken to have already. An order created after the baseline has none
    /// of it there. For an older one that the baseline did not see ([`missed_orders`]) the caller decides and puts its answer in
    /// `order_fills` first: the gateway takes a fill to be there only when the broker dates it before the baseline (#123). Without that
    /// answer the whole fill counts as there.
    pub fn fill_of(&self, b: &BrokerOrder) -> u64 {
        match self.order_fills.get(&b.order_id) {
            Some(f) => *f,
            None if b.ordered_at > self.at => 0,
            None => b.filled_qty,
        }
    }
}

/// Net fill change of one symbol and the orders it comes from.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Fills {
    pub net: i64,
    pub orders: Vec<String>,
}

/// Net fill change per symbol since the baseline ([`Baseline::fill_of`]), signed by side.
pub fn fill_deltas<'a>(
    baseline: &Baseline,
    broker: impl IntoIterator<Item = &'a BrokerOrder>,
) -> BTreeMap<String, Fills> {
    let mut out: BTreeMap<String, Fills> = BTreeMap::new();
    for b in broker {
        let moved = to_i64(b.filled_qty) - to_i64(baseline.fill_of(b));
        if moved != 0 {
            let e = out.entry(b.symbol.clone()).or_default();
            e.net += if b.side == Side::Buy { moved } else { -moved };
            e.orders.push(b.order_id.clone());
        }
    }
    out
}

/// The orders that the baseline did not see although they were placed before it, with the fill they show now.
pub fn missed_orders<'a>(
    baseline: &Baseline,
    broker: impl IntoIterator<Item = &'a BrokerOrder>,
) -> BTreeMap<String, u64> {
    let mut out: BTreeMap<String, u64> = BTreeMap::new();
    for b in broker
        .into_iter()
        .filter(|b| b.ordered_at <= baseline.at && !baseline.order_fills.contains_key(&b.order_id))
    {
        let filled = out.entry(b.order_id.clone()).or_default();
        *filled = b.filled_qty.max(*filled);
    }
    out
}

/// `RECONCILE.unrecordedFills`: the fill of each listed order that gets no order event with this reconcile (`recorded` names the
/// others), unless it is the last listed fill that the ledger knew (`ledger` is empty at the first reconcile, L8). The holdings
/// are compared with what the lists show now, so the next baseline must take these, or the same fill explains a second change
/// (R5).
fn unrecorded_fills(
    broker: &[BrokerOrder],
    ledger: &[LedgerOrder],
    recorded: &BTreeSet<&str>,
) -> BTreeMap<String, u64> {
    let known: BTreeMap<&str, u64> = ledger
        .iter()
        .map(|l| (l.order_id.as_str(), l.listed_fill))
        .collect();
    broker
        .iter()
        .filter(|b| !recorded.contains(b.order_id.as_str()))
        .filter(|b| known.get(b.order_id.as_str()) != Some(&b.filled_qty))
        .map(|b| (b.order_id.clone(), b.filled_qty))
        .collect()
}

/// R5: the holdings change per symbol must equal the net fills. Returns every symbol that moved or filled, with the
/// change and the part the fills explain.
pub fn explain_positions(
    baseline: &Baseline,
    now: &BTreeMap<String, u64>,
    fills: &BTreeMap<String, Fills>,
) -> Vec<PositionRow> {
    let symbols: BTreeSet<&String> = baseline
        .holdings
        .keys()
        .chain(now.keys())
        .chain(fills.keys())
        .collect();
    symbols
        .into_iter()
        .filter_map(|s| {
            let delta =
                to_i64(*now.get(s).unwrap_or(&0)) - to_i64(*baseline.holdings.get(s).unwrap_or(&0));
            let explained = fills.get(s).map_or(0, |f| f.net);
            let mut explained_by = fills.get(s).map_or_else(Vec::new, |f| f.orders.clone());
            explained_by.sort();
            (delta != 0 || explained != 0).then(|| PositionRow {
                symbol: s.clone(),
                delta_qty: delta,
                explained_qty: explained,
                explained_by,
            })
        })
        .collect()
}

fn to_i64(x: u64) -> i64 {
    i64::try_from(x).unwrap_or(i64::MAX / 4)
}

/// The first New York day the CLOSED-list query covers (R4), before the caller turns it into KST days and reaches back to the
/// orders whose listed fill is not in the baseline yet: the earlier of the previous reconcile's trading day and the
/// earliest non-final ledger order's day; with no previous reconcile, the ledger's creation day (L8). Never open-ended:
/// leaving `from` out reads the whole account history.
pub fn closed_query_from(
    previous_reconcile_day: Option<TradingDate>,
    earliest_open_order_day: Option<TradingDate>,
    creation_day: TradingDate,
) -> TradingDate {
    match (previous_reconcile_day, earliest_open_order_day) {
        (Some(p), Some(o)) => p.min(o),
        (Some(p), None) => p,
        (None, Some(o)) => o.min(creation_day),
        (None, None) => creation_day,
    }
}

/// R6: cash is not reconciled; the change is only recorded.
pub fn cash_delta(prev: Option<Decimal>, now: Decimal) -> Decimal {
    prev.map_or(Decimal::ZERO, |p| {
        now.checked_sub(p).unwrap_or(Decimal::ZERO)
    })
}

// ---------------------------------------------------------------------------------------------------------------
// The whole reconcile (R9)

pub struct ReconcileInput<'a> {
    pub now: Millis,
    pub config: &'a Config,
    pub ledger_orders: &'a [LedgerOrder],
    pub candidates: &'a [Candidate],
    pub plans: &'a [PlanView],
    /// `(planId, legNo)` already matched by `MANUAL_MATCHED` events.
    pub matched_legs: &'a BTreeSet<(String, u32)>,
    pub broker_orders: &'a [BrokerOrder],
    /// Orders of the ledger that the lists do not show now, as they last showed them. Only R5 reads them: their fill is compared with
    /// the baseline's like that of a listed order, because the next baseline takes it.
    pub unlisted_orders: &'a [BrokerOrder],
    /// The previous reconcile's observation. `None` makes this observation the first.
    pub baseline: Option<&'a Baseline>,
    pub holdings_now: &'a BTreeMap<String, u64>,
    pub usd_cash_now: Decimal,
    pub snapshot_hash: String,
}

#[derive(Debug, PartialEq, Eq)]
pub struct ReconcileOutput {
    pub event: ReconcileEvent,
    pub order_check: OrderCheck,
    pub classified: Vec<Classified>,
}

pub fn reconcile(input: &ReconcileInput<'_>) -> ReconcileOutput {
    let order_check = check_ledger_orders(
        input.ledger_orders,
        input.broker_orders,
        input.now,
        input.config,
    );
    let known: BTreeSet<String> = input
        .ledger_orders
        .iter()
        .map(|l| l.order_id.clone())
        .collect();
    let classified = classify_unledgered(
        input.broker_orders,
        &known,
        input.candidates,
        input.plans,
        input.matched_legs,
    );
    let mut codes = Vec::new();
    if !order_check.findings.is_empty() {
        codes.push(Code::ReconcileMismatch);
    }
    let (positions, cash) = match input.baseline {
        Some(base) => {
            let last_shown = input.broker_orders.iter().chain(input.unlisted_orders);
            let fills = fill_deltas(base, last_shown);
            let rows = explain_positions(base, input.holdings_now, &fills);
            if rows.iter().any(|r| r.delta_qty != r.explained_qty) {
                codes.push(Code::PositionUnexplained);
            }
            (rows, cash_delta(Some(base.usd_cash), input.usd_cash_now))
        }
        None => (Vec::new(), Decimal::ZERO),
    };
    let moved = order_check.updates.iter().map(|(id, _)| id.as_str());
    let first_seen = classified.iter().filter_map(|c| match c {
        Classified::Candidate { .. } => None,
        Classified::ManualMatched { order_id, .. }
        | Classified::ManualDifferent { order_id, .. }
        | Classified::External { order_id } => Some(order_id.as_str()),
    });
    let recorded: BTreeSet<&str> = moved.chain(first_seen).collect();
    let unrecorded = unrecorded_fills(input.broker_orders, input.ledger_orders, &recorded);
    ReconcileOutput {
        event: ReconcileEvent {
            snapshot_hash: input.snapshot_hash.clone(),
            ok: codes.is_empty(),
            codes,
            positions,
            cash_delta_usd: cash,
            unrecorded_fills: unrecorded,
        },
        order_check,
        classified,
    }
}

// ---------------------------------------------------------------------------------------------------------------
// L8

/// The first reconcile applies only when the ledger holds no `RECONCILE` yet, and only after `listGraceSec` since it was
/// created.
pub fn first_reconcile_due(
    ledger_has_reconcile: bool,
    created_at: Millis,
    now: Millis,
    cfg: &Config,
) -> bool {
    !ledger_has_reconcile && now.0 - created_at.0 >= i64::from(cfg.list_grace_sec) * 1000
}

/// L8: what to commit when a new ledger meets orders it cannot tell apart from its own. Targets are every open order and
/// every order made on or after the creation trading day, whether or not the ledger has its `orderId`. `seen_open` holds the
/// orders that the OPEN list showed in this check: one of them is a target even when its latest row is on CLOSED.
#[derive(Debug, PartialEq, Eq)]
pub struct FirstReconcile {
    pub targets: Vec<String>,
    /// In commit order: `HALT`, one `EXTERNAL_ORDER` per target not yet recorded, then `RECONCILE{ok=false}`.
    pub events: Vec<Event>,
}

pub fn first_reconcile(
    creation_date: TradingDate,
    broker: &[BrokerOrder],
    seen_open: &BTreeSet<String>,
    already_external: &BTreeSet<String>,
    snapshot_hash: String,
) -> Option<FirstReconcile> {
    let mut targets: Vec<&BrokerOrder> = broker
        .iter()
        .filter(|b| {
            b.list == ListKind::Open
                || seen_open.contains(&b.order_id)
                || b.trading_date >= creation_date
        })
        .collect();
    if targets.is_empty() {
        return None;
    }
    targets.sort_by(|a, b| a.order_id.cmp(&b.order_id));
    let ids: Vec<String> = targets.iter().map(|b| b.order_id.clone()).collect();
    let mut recorded: BTreeSet<&str> = BTreeSet::new();
    let mut events = vec![Event::Halt(Halt {
        codes: vec![Code::UnknownOrder],
        by: HaltBy::System,
        order_ids: Some(ids.clone()),
    })];
    for b in &targets {
        if !already_external.contains(&b.order_id) {
            recorded.insert(&b.order_id);
            let state = crate::order::observed_state(&b.observed()).unwrap_or(OrderState::Accepted);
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
    events.push(Event::Reconcile(ReconcileEvent {
        snapshot_hash,
        ok: false,
        codes: vec![Code::UnknownOrder],
        positions: Vec::new(),
        cash_delta_usd: Decimal::ZERO,
        unrecorded_fills: unrecorded_fills(broker, &[], &recorded),
    }));
    Some(FirstReconcile {
        targets: ids,
        events,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::fixtures::t;

    fn day(s: &str) -> TradingDate {
        TradingDate::parse(s).unwrap()
    }

    fn bo(
        id: &str,
        sym: &str,
        side: Side,
        qty: u64,
        filled: u64,
        list: ListKind,
        at: &str,
    ) -> BrokerOrder {
        BrokerOrder {
            order_id: id.into(),
            symbol: sym.into(),
            side,
            qty,
            filled_qty: filled,
            list,
            limit_price_usd: None,
            ordered_at: t(at),
            trading_date: day(&at[..10]),
        }
    }

    fn lo(id: &str, state: OrderState, filled: u64, rec: &str) -> LedgerOrder {
        LedgerOrder {
            order_id: id.into(),
            tracked: Tracked {
                state,
                filled_qty: filled,
            },
            listed_fill: filled,
            recorded_at: t(rec),
        }
    }

    #[test]
    fn r3_missing_after_grace_only() {
        let cfg = Config::default();
        let l = [lo(
            "O1",
            OrderState::Accepted,
            0,
            "2000-01-03T14:00:00.000Z",
        )];
        // 119 s after recording: inside the grace (R7)
        assert!(
            check_ledger_orders(&l, &[], t("2000-01-03T14:01:59.000Z"), &cfg)
                .findings
                .is_empty()
        );
        let c = check_ledger_orders(&l, &[], t("2000-01-03T14:02:00.000Z"), &cfg);
        assert_eq!(c.findings, vec![("O1".into(), Finding::Missing)]);
        // a final order may drop off the list
        let f = [lo("O1", OrderState::Filled, 5, "2000-01-03T14:00:00.000Z")];
        assert!(
            check_ledger_orders(&f, &[], t("2000-01-03T18:00:00.000Z"), &cfg)
                .findings
                .is_empty()
        );
    }

    #[test]
    fn r3_updates_and_o9_violations() {
        let cfg = Config::default();
        let now = t("2000-01-03T16:00:00.000Z");
        let l = [
            lo("O1", OrderState::Accepted, 0, "2000-01-03T14:00:00.000Z"),
            lo("O2", OrderState::Partial, 4, "2000-01-03T14:00:00.000Z"),
            lo("O3", OrderState::Filled, 5, "2000-01-03T14:00:00.000Z"),
        ];
        let b = [
            bo(
                "O1",
                "AAA",
                Side::Buy,
                5,
                5,
                ListKind::Closed,
                "2000-01-03T14:00:00.000Z",
            ),
            bo(
                "O2",
                "AAA",
                Side::Buy,
                10,
                3,
                ListKind::Open,
                "2000-01-03T14:00:00.000Z",
            ),
            bo(
                "O3",
                "BBB",
                Side::Sell,
                5,
                5,
                ListKind::Closed,
                "2000-01-03T14:00:00.000Z",
            ),
        ];
        let c = check_ledger_orders(&l, &b, now, &cfg);
        assert_eq!(
            c.updates,
            vec![(
                "O1".into(),
                Tracked {
                    state: OrderState::Filled,
                    filled_qty: 5
                }
            )]
        );
        assert_eq!(
            c.findings,
            vec![("O2".into(), Finding::Illegal(Mismatch::FilledDecreased))]
        );
    }

    #[test]
    fn r4_classification() {
        let plan = PlanView {
            plan_id: "P1".into(),
            state: PlanState::Proposed,
            funded: true,
            trading_date: day("2000-01-03"),
            cutoff_at: t("2000-01-03T20:00:00.000Z"),
            legs: vec![
                LegView {
                    leg_no: 1,
                    symbol: "AAA".into(),
                    side: Side::Buy,
                    qty: 5,
                },
                LegView {
                    leg_no: 2,
                    symbol: "BBB".into(),
                    side: Side::Sell,
                    qty: 3,
                },
            ],
        };
        let known: BTreeSet<String> = ["KNOWN".to_string()].into();
        let broker = [
            bo(
                "KNOWN",
                "AAA",
                Side::Buy,
                5,
                0,
                ListKind::Open,
                "2000-01-03T15:00:00.000Z",
            ),
            bo(
                "M1",
                "AAA",
                Side::Buy,
                5,
                0,
                ListKind::Open,
                "2000-01-03T15:01:00.000Z",
            ),
            bo(
                "M2",
                "AAA",
                Side::Buy,
                5,
                0,
                ListKind::Open,
                "2000-01-03T15:02:00.000Z",
            ), // second order for the same leg
            bo(
                "D1",
                "BBB",
                Side::Sell,
                2,
                0,
                ListKind::Open,
                "2000-01-03T15:03:00.000Z",
            ),
            bo(
                "E1",
                "CCC",
                Side::Buy,
                1,
                0,
                ListKind::Open,
                "2000-01-03T15:04:00.000Z",
            ),
            bo(
                "E2",
                "AAA",
                Side::Buy,
                5,
                0,
                ListKind::Open,
                "2000-01-04T15:04:00.000Z",
            ), // another day
        ];
        let got = classify_unledgered(
            &broker,
            &known,
            &[],
            std::slice::from_ref(&plan),
            &BTreeSet::new(),
        );
        assert_eq!(
            got,
            vec![
                Classified::ManualMatched {
                    order_id: "M1".into(),
                    plan_id: "P1".into(),
                    leg_no: 1
                },
                Classified::External {
                    order_id: "M2".into()
                },
                Classified::ManualDifferent {
                    order_id: "D1".into(),
                    plan_id: "P1".into(),
                    leg_no: 2
                },
                Classified::External {
                    order_id: "E1".into()
                },
                Classified::External {
                    order_id: "E2".into()
                },
            ]
        );
    }

    /// P13: the cutoff is when the legs must be bound, so an order placed at or after it is not bound to the plan, even when
    /// the first check that sees it (the post-close check) comes later.
    #[test]
    fn an_order_placed_at_or_after_the_plans_cutoff_is_not_bound() {
        let plan = PlanView {
            plan_id: "P1".into(),
            state: PlanState::Proposed,
            funded: true,
            trading_date: day("2000-01-03"),
            cutoff_at: t("2000-01-03T20:00:00.000Z"),
            legs: vec![LegView {
                leg_no: 1,
                symbol: "AAA".into(),
                side: Side::Buy,
                qty: 5,
            }],
        };
        let classify = |at: &str| {
            classify_unledgered(
                &[bo("M1", "AAA", Side::Buy, 5, 0, ListKind::Open, at)],
                &BTreeSet::new(),
                &[],
                std::slice::from_ref(&plan),
                &BTreeSet::new(),
            )
        };
        assert_eq!(
            classify("2000-01-03T19:59:59.999Z"),
            vec![Classified::ManualMatched {
                order_id: "M1".into(),
                plan_id: "P1".into(),
                leg_no: 1
            }]
        );
        for late in ["2000-01-03T20:00:00.000Z", "2000-01-03T20:50:00.000Z"] {
            assert_eq!(
                classify(late),
                vec![Classified::External {
                    order_id: "M1".into()
                }],
                "{late}"
            );
        }
        // a different quantity after the cutoff is not shown against the leg either
        let late_different = classify_unledgered(
            &[bo(
                "D1",
                "AAA",
                Side::Buy,
                4,
                0,
                ListKind::Open,
                "2000-01-03T20:10:00.000Z",
            )],
            &BTreeSet::new(),
            &[],
            std::slice::from_ref(&plan),
            &BTreeSet::new(),
        );
        assert_eq!(
            late_different,
            vec![Classified::External {
                order_id: "D1".into()
            }]
        );
    }

    /// P13: only funded plans are binding candidates. A short-of-dollars rebalance proposes an unfunded `full` (buys and sells)
    /// and then its `sellsOnly` (the same sells); the owner's sell goes to the `sellsOnly` leg although the `full` came first,
    /// a buy of the unfunded plan is bound to nothing, and an order of another quantity is not compared with it either.
    #[test]
    fn an_unfunded_plan_is_not_a_binding_candidate() {
        let leg = |leg_no, symbol: &str, side, qty| LegView {
            leg_no,
            symbol: symbol.into(),
            side,
            qty,
        };
        let full = PlanView {
            plan_id: "FULL".into(),
            state: PlanState::Proposed,
            funded: false,
            trading_date: day("2000-01-03"),
            cutoff_at: t("2000-01-03T20:00:00.000Z"),
            legs: vec![leg(1, "AAA", Side::Buy, 5), leg(2, "BBB", Side::Sell, 3)],
        };
        let sells_only = PlanView {
            plan_id: "SELLS".into(),
            funded: true,
            legs: vec![leg(1, "BBB", Side::Sell, 3)],
            ..full.clone()
        };
        let at = "2000-01-03T16:00:00.000Z";
        let broker = [
            bo("S1", "BBB", Side::Sell, 3, 0, ListKind::Open, at),
            bo("B1", "AAA", Side::Buy, 5, 0, ListKind::Open, at),
            bo("B2", "AAA", Side::Buy, 4, 0, ListKind::Open, at),
        ];
        let got = classify_unledgered(
            &broker,
            &BTreeSet::new(),
            &[],
            &[full.clone(), sells_only],
            &BTreeSet::new(),
        );
        assert_eq!(
            got,
            vec![
                Classified::External {
                    order_id: "B1".into()
                },
                Classified::External {
                    order_id: "B2".into()
                },
                Classified::ManualMatched {
                    order_id: "S1".into(),
                    plan_id: "SELLS".into(),
                    leg_no: 1
                },
            ]
        );
        // alone, the unfunded plan binds and compares nothing; funded, the same plan binds its sell as before
        let alone = classify_unledgered(
            &broker[..1],
            &BTreeSet::new(),
            &[],
            std::slice::from_ref(&full),
            &BTreeSet::new(),
        );
        assert_eq!(
            alone,
            vec![Classified::External {
                order_id: "S1".into()
            }]
        );
        let funded = PlanView {
            funded: true,
            ..full
        };
        let got = classify_unledgered(
            &broker[..1],
            &BTreeSet::new(),
            &[],
            &[funded],
            &BTreeSet::new(),
        );
        assert_eq!(
            got,
            vec![Classified::ManualMatched {
                order_id: "S1".into(),
                plan_id: "FULL".into(),
                leg_no: 2
            }]
        );
    }

    #[test]
    fn a_leg_matched_in_an_earlier_reconcile_is_not_matched_again() {
        let plan = PlanView {
            plan_id: "P1".into(),
            state: PlanState::Proposed,
            funded: true,
            trading_date: day("2000-01-03"),
            cutoff_at: t("2000-01-03T20:00:00.000Z"),
            legs: vec![LegView {
                leg_no: 1,
                symbol: "AAA".into(),
                side: Side::Buy,
                qty: 5,
            }],
        };
        let broker = [bo(
            "DUP",
            "AAA",
            Side::Buy,
            5,
            0,
            ListKind::Open,
            "2000-01-03T16:00:00.000Z",
        )];
        let taken: BTreeSet<(String, u32)> = [("P1".to_string(), 1)].into();
        let got = classify_unledgered(&broker, &BTreeSet::new(), &[], &[plan], &taken);
        assert_eq!(
            got,
            vec![Classified::External {
                order_id: "DUP".into()
            }]
        );
    }

    #[test]
    fn closed_query_window() {
        let (a, b, c) = (day("2000-01-05"), day("2000-01-04"), day("2000-01-03"));
        assert_eq!(closed_query_from(Some(a), Some(b), c), b);
        assert_eq!(closed_query_from(Some(a), None, c), a);
        assert_eq!(closed_query_from(None, Some(a), c), c);
        assert_eq!(closed_query_from(None, None, c), c);
    }

    #[test]
    fn r4_candidates_are_not_classified() {
        let c = Candidate {
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 5,
            limit_price_usd: Decimal::parse("10.10").ok(),
            intended_at: t("2000-01-03T15:00:00.000Z"),
        };
        let mut ok = bo(
            "X1",
            "AAA",
            Side::Buy,
            5,
            0,
            ListKind::Open,
            "2000-01-03T15:05:00.000Z",
        );
        ok.limit_price_usd = Decimal::parse("10.10").ok();
        let mut late = ok.clone();
        late.order_id = "X2".into();
        late.ordered_at = t("2000-01-03T15:10:01.000Z");
        let mut wrong_price = ok.clone();
        wrong_price.order_id = "X3".into();
        wrong_price.limit_price_usd = Decimal::parse("10.20").ok();
        let got = classify_unledgered(
            &[ok, late, wrong_price],
            &BTreeSet::new(),
            &[c],
            &[],
            &BTreeSet::new(),
        );
        assert_eq!(
            got,
            vec![
                Classified::Candidate {
                    order_id: "X1".into()
                },
                Classified::External {
                    order_id: "X3".into()
                },
                Classified::External {
                    order_id: "X2".into()
                }
            ]
        );
    }

    #[test]
    fn p13_plan_done_needs_every_leg() {
        let p = PlanView {
            plan_id: "P1".into(),
            state: PlanState::Proposed,
            funded: true,
            trading_date: day("2000-01-03"),
            cutoff_at: t("2000-01-03T20:00:00.000Z"),
            legs: vec![
                LegView {
                    leg_no: 1,
                    symbol: "A".into(),
                    side: Side::Buy,
                    qty: 1,
                },
                LegView {
                    leg_no: 2,
                    symbol: "B".into(),
                    side: Side::Sell,
                    qty: 1,
                },
            ],
        };
        assert!(!plan_fully_matched(&p, &[("P1".into(), 1)]));
        assert!(plan_fully_matched(
            &p,
            &[("P1".into(), 1), ("P1".into(), 2)]
        ));
        assert!(!plan_fully_matched(
            &p,
            &[("P2".into(), 1), ("P2".into(), 2)]
        ));
    }

    fn base() -> Baseline {
        Baseline {
            at: t("2000-01-03T14:00:00.000Z"),
            holdings: [("AAA".to_string(), 10u64)].into(),
            usd_cash: Decimal::parse("100").unwrap(),
            order_fills: Arc::new([("O1".to_string(), 0u64)].into()),
        }
    }

    #[test]
    fn r5_fills_explain_holdings() {
        let b = base();
        // O1 (known, was 0 filled) is now 3 filled: a buy of 3 explains +3. N1 is new and filled 2 as a sell: explains -2.
        let broker = [
            bo(
                "O1",
                "AAA",
                Side::Buy,
                5,
                3,
                ListKind::Open,
                "2000-01-03T13:00:00.000Z",
            ),
            bo(
                "N1",
                "AAA",
                Side::Sell,
                2,
                2,
                ListKind::Closed,
                "2000-01-03T15:00:00.000Z",
            ),
        ];
        let fills = fill_deltas(&b, &broker);
        assert_eq!(fills["AAA"].net, 1);
        let now: BTreeMap<String, u64> = [("AAA".to_string(), 11u64)].into();
        let rows = explain_positions(&b, &now, &fills);
        assert_eq!(
            rows,
            vec![PositionRow {
                symbol: "AAA".into(),
                delta_qty: 1,
                explained_qty: 1,
                explained_by: vec!["N1".to_string(), "O1".to_string()],
            }]
        );
        // A split-like change nothing explains:
        let now2: BTreeMap<String, u64> = [("AAA".to_string(), 21u64)].into();
        assert!(
            explain_positions(&b, &now2, &fills)
                .iter()
                .any(|r| r.delta_qty != r.explained_qty)
        );
        // An old closed order seen for the first time does not count again.
        let old = [bo(
            "OLD",
            "AAA",
            Side::Buy,
            4,
            4,
            ListKind::Closed,
            "2000-01-03T09:00:00.000Z",
        )];
        assert!(fill_deltas(&b, &old).is_empty());
    }

    #[test]
    fn full_reconcile_codes() {
        let cfg = Config::default();
        let b = base();
        let holdings: BTreeMap<String, u64> = [("AAA".to_string(), 10u64)].into();
        let mk = |holdings: &BTreeMap<String, u64>, orders: &[LedgerOrder]| {
            reconcile(&ReconcileInput {
                now: t("2000-01-03T16:00:00.000Z"),
                config: &cfg,
                ledger_orders: orders,
                candidates: &[],
                plans: &[],
                matched_legs: &BTreeSet::new(),
                broker_orders: &[],
                unlisted_orders: &[],
                baseline: Some(&b),
                holdings_now: holdings,
                usd_cash_now: Decimal::parse("90").unwrap(),
                snapshot_hash: "aa".repeat(32),
            })
        };
        let ok = mk(&holdings, &[]);
        assert!(ok.event.ok && ok.event.codes.is_empty());
        assert_eq!(ok.event.cash_delta_usd.to_string(), "-10"); // R6: recorded, never a failure
        let moved: BTreeMap<String, u64> = [("AAA".to_string(), 12u64)].into();
        assert_eq!(mk(&moved, &[]).event.codes, vec![Code::PositionUnexplained]);
        let l = [lo(
            "O9",
            OrderState::Accepted,
            0,
            "2000-01-03T14:00:00.000Z",
        )];
        assert_eq!(mk(&holdings, &l).event.codes, vec![Code::ReconcileMismatch]);
        // no baseline: the first observation is the baseline, nothing to explain
        let first = reconcile(&ReconcileInput {
            now: t("2000-01-03T16:00:00.000Z"),
            config: &cfg,
            ledger_orders: &[],
            candidates: &[],
            plans: &[],
            matched_legs: &BTreeSet::new(),
            broker_orders: &[],
            unlisted_orders: &[],
            baseline: None,
            holdings_now: &moved,
            usd_cash_now: Decimal::ZERO,
            snapshot_hash: "aa".repeat(32),
        });
        assert!(first.event.ok);
    }

    /// R5: the event names a listed fill when no order event with it records the fill and it is not the last one the ledger knew.
    #[test]
    fn r5_the_event_names_the_listed_fills_that_the_ledger_did_not_know() {
        let at = "2000-01-03T13:00:00.000Z";
        let order =
            |id: &str, filled: u64, list: ListKind| bo(id, "AAA", Side::Buy, 5, filled, list, at);
        let known = |id: &str, state: OrderState, filled: u64| lo(id, state, filled, at);
        let mut back = known("BACK", OrderState::ClosedUnfilled, 0);
        back.listed_fill = 1; // an earlier mismatch showed a fill
        let ledger = [
            known("SAME", OrderState::ClosedPartial, 2),
            known("MOVED", OrderState::Partial, 1),
            known("CLOSED", OrderState::ClosedUnfilled, 0),
            known("TAKEN", OrderState::Partial, 3),
            known("GONE", OrderState::Accepted, 0),
            back,
        ];
        let intended = [Candidate {
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 5,
            limit_price_usd: None,
            intended_at: t("2000-01-03T15:00:00.000Z"),
        }];
        let mut candidate = order("CAND", 4, ListKind::Open);
        candidate.ordered_at = t("2000-01-03T15:01:00.000Z");
        let broker = [
            order("SAME", 2, ListKind::Closed),
            order("MOVED", 2, ListKind::Open),
            order("CLOSED", 1, ListKind::Closed),
            order("TAKEN", 2, ListKind::Open),
            order("BACK", 0, ListKind::Closed),
            order("NEW", 3, ListKind::Closed),
            candidate,
        ];
        let out = reconcile(&ReconcileInput {
            now: t("2000-01-03T16:00:00.000Z"),
            config: &Config::default(),
            ledger_orders: &ledger,
            candidates: &intended,
            plans: &[],
            matched_legs: &BTreeSet::new(),
            broker_orders: &broker,
            unlisted_orders: &[],
            baseline: Some(&base()),
            holdings_now: &BTreeMap::new(),
            usd_cash_now: Decimal::ZERO,
            snapshot_hash: "aa".repeat(32),
        });
        let named: Vec<(&str, u64)> = out
            .event
            .unrecorded_fills
            .iter()
            .map(|(id, filled)| (id.as_str(), *filled))
            .collect();
        assert_eq!(named, [("CAND", 4), ("CLOSED", 1), ("TAKEN", 2)]);
        // the lists are back at the ledger's own fill: an order event says so, also when no `RECONCILE` is written (R7)
        let events: Vec<&str> = out
            .order_check
            .updates
            .iter()
            .map(|(id, _)| id.as_str())
            .collect();
        assert_eq!(events, ["MOVED", "BACK"]);
    }

    #[test]
    fn l8_first_reconcile() {
        let creation = day("2000-01-03");
        let broker = [
            bo(
                "OPEN1",
                "AAA",
                Side::Buy,
                1,
                0,
                ListKind::Open,
                "1999-12-20T15:00:00.000Z",
            ),
            bo(
                "NEW1",
                "BBB",
                Side::Sell,
                1,
                1,
                ListKind::Closed,
                "2000-01-03T15:00:00.000Z",
            ),
            bo(
                "OLD1",
                "CCC",
                Side::Buy,
                1,
                1,
                ListKind::Closed,
                "1999-12-30T15:00:00.000Z",
            ),
        ];
        let fr = first_reconcile(
            creation,
            &broker,
            &BTreeSet::new(),
            &BTreeSet::new(),
            "aa".repeat(32),
        )
        .unwrap();
        assert_eq!(fr.targets, vec!["NEW1".to_string(), "OPEN1".to_string()]);
        let kinds: Vec<&str> = fr.events.iter().map(|e| e.kind()).collect();
        assert_eq!(
            kinds,
            vec!["HALT", "EXTERNAL_ORDER", "EXTERNAL_ORDER", "RECONCILE"]
        );
        let Event::Halt(h) = &fr.events[0] else {
            panic!()
        };
        assert_eq!(
            (h.codes.clone(), h.order_ids.clone()),
            (vec![Code::UnknownOrder], Some(fr.targets.clone()))
        );
        let Event::Reconcile(r) = &fr.events[3] else {
            panic!()
        };
        assert!(!r.ok);
        // After a crash mid-way the EXTERNAL_ORDER already written is not written again.
        let again = first_reconcile(
            creation,
            &broker,
            &BTreeSet::new(),
            &["NEW1".to_string()].into(),
            "aa".repeat(32),
        )
        .unwrap();
        assert_eq!(
            again
                .events
                .iter()
                .filter(|e| e.kind() == "EXTERNAL_ORDER")
                .count(),
            1
        );
        // Nothing to worry about: no events.
        assert!(
            first_reconcile(
                creation,
                &broker[2..],
                &BTreeSet::new(),
                &BTreeSet::new(),
                "aa".repeat(32)
            )
            .is_none()
        );
    }

    #[test]
    fn l8_an_order_seen_open_is_a_target_on_closed_too() {
        let old = bo(
            "OLD1",
            "CCC",
            Side::Buy,
            1,
            1,
            ListKind::Closed,
            "1999-12-30T15:00:00.000Z",
        );
        let fr = first_reconcile(
            day("2000-01-03"),
            &[old],
            &["OLD1".to_string()].into(),
            &BTreeSet::new(),
            "aa".repeat(32),
        )
        .unwrap();
        assert_eq!(fr.targets, vec!["OLD1".to_string()]);
    }

    #[test]
    fn l8_due_rules() {
        let cfg = Config::default();
        let c = t("2000-01-03T14:00:00.000Z");
        assert!(!first_reconcile_due(
            false,
            c,
            t("2000-01-03T14:01:59.000Z"),
            &cfg
        ));
        assert!(first_reconcile_due(
            false,
            c,
            t("2000-01-03T14:02:00.000Z"),
            &cfg
        ));
        assert!(!first_reconcile_due(
            true,
            c,
            t("2000-01-03T20:00:00.000Z"),
            &cfg
        ));
    }
}
