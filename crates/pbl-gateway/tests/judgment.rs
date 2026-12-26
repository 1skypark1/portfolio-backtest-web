//! The reconcile judgment as a value function (section 8.5 R2-R9, 8.11 L3, L8): a ledger state built by folding events, an
//! observation and the order lists go in; the ordered event list and the report facts come out. No fake broker server, no
//! temporary ledger and no token lock.

use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::config::{Caps, Config};
use pbl_account::event::{
    CheckEvent, ErrorEvent, Event, ExternalOrder, FillObserved, Genesis, Halt, HaltBy, NotifySent,
    OrderObserved, PlanProposed, PlanStateEvent, PositionAck, ReconcileEvent, SnapshotEvent,
    TargetProposed, TargetRef,
};
use pbl_account::money::Decimal;
use pbl_account::order::{ListKind, OrderState, Origin};
use pbl_account::plan::{Leg, OrderType, Plan, Reason, TimeInForce, Variant};
use pbl_account::plan_state::PlanState;
use pbl_account::reconcile::BrokerOrder;
use pbl_account::snapshot::{
    Cash, Holding, PrevClose, Quote, Session, SessionState, Side, Snapshot,
};
use pbl_account::target::{Policy, Rule, Target, TargetAsset};
use pbl_account::time::{Millis, TradingDate};
use pbl_gateway::broker::{FillInfo, Observation, OrderLists, ReadFail};
use pbl_gateway::judgment::{
    ChangeWait, CloseAsk, FillWait, FillWaits, ListedChange, PlanJudgment, PlanJudgmentInput,
    ReconcileJudgment, ReconcileJudgmentInput, check_record, closes_to_ask, judge_observation,
    judge_plan, judge_read_failure, judge_reads, judge_reconcile, judge_settlement, judge_target,
    order_window,
};
use pbl_gateway::view::LedgerView;
use pbl_notify::Kind as Notify;
use std::collections::BTreeMap;

fn t(s: &str) -> Millis {
    Millis::parse(s).unwrap()
}

fn d(s: &str) -> Decimal {
    Decimal::parse(s).unwrap()
}

fn day(s: &str) -> TradingDate {
    TradingDate::parse(s).unwrap()
}

/// Monday 2000-01-03, 14:30 UTC taken, close 21:00 UTC.
const DAY: &str = "2000-01-03";
const CREATED: &str = "2000-01-03T14:00:00.000Z";
const TAKEN: &str = "2000-01-03T14:30:00.000Z";

fn cfg() -> Config {
    Config {
        caps: Caps {
            max_legs: None,
            max_notional_usd: None,
        },
        ..Config::default()
    }
}

fn snapshot_at(taken: &str, holdings: &[(&str, u64)]) -> Snapshot {
    let taken = t(taken);
    let mut parts = BTreeMap::new();
    for p in ["holdings", "cash", "orders", "quotes"] {
        parts.insert(p.to_string(), taken);
    }
    Snapshot {
        taken_at: taken,
        trading_date: day(DAY),
        session: Session {
            state: SessionState::Open,
            close_at: Some(t("2000-01-03T21:00:00.000Z")),
            cutoff_at: Some(t("2000-01-03T20:00:00.000Z")),
        },
        holdings: holdings
            .iter()
            .map(|(s, q)| Holding {
                symbol: (*s).into(),
                qty: *q,
                sellable_qty: *q,
                avg_price_usd: None,
            })
            .collect(),
        cash: Cash {
            usd_buying_power: d("1000"),
            krw_buying_power: Decimal::ZERO,
        },
        open_orders: vec![],
        quotes: holdings
            .iter()
            .map(|(s, _)| Quote {
                symbol: (*s).into(),
                price_usd: d("100"),
                quote_at: Some(taken),
            })
            .collect(),
        prev_close: holdings
            .iter()
            .map(|(s, _)| PrevClose {
                symbol: (*s).into(),
                close_usd: d("100"),
            })
            .collect(),
        fx_usd_krw: d("1380.5"),
        commission_rate: None,
        parts,
    }
}

fn hash_of(s: &Snapshot) -> String {
    canon::hex(&s.hash().unwrap())
}

/// Folds events into a view the way the ledger fold does: one after the other, numbered from 1.
fn fold(events: &[(&str, Event)]) -> LedgerView {
    let mut v = LedgerView::default();
    for (i, (at, ev)) in events.iter().enumerate() {
        v.apply(i as u64 + 1, t(at), ev);
    }
    v
}

fn genesis() -> (&'static str, Event) {
    (
        CREATED,
        Event::Genesis(Genesis {
            recovered: false,
            creation_trading_date: day(DAY),
        }),
    )
}

fn snapshot_event(s: &Snapshot) -> Event {
    Event::Snapshot(Box::new(SnapshotEvent {
        snapshot_hash: hash_of(s),
        snapshot: s.clone(),
    }))
}

fn ok_reconcile(s: &Snapshot) -> Event {
    Event::Reconcile(ReconcileEvent {
        snapshot_hash: hash_of(s),
        ok: true,
        codes: vec![],
        positions: vec![],
        cash_delta_usd: Decimal::ZERO,
        unrecorded_fills: BTreeMap::new(),
    })
}

/// A ledger that has had its first reconcile and holds `held` at the baseline (taken at `TAKEN`).
fn reconciled(held: &[(&str, u64)], more: Vec<(&str, Event)>) -> LedgerView {
    let base = snapshot_at(TAKEN, held);
    let mut events = vec![
        genesis(),
        ("2000-01-03T14:31:00.000Z", snapshot_event(&base)),
        ("2000-01-03T14:31:00.000Z", ok_reconcile(&base)),
    ];
    events.extend(more);
    fold(&events)
}

fn broker_order(id: &str, sym: &str, side: Side, qty: u64, filled: u64, at: &str) -> BrokerOrder {
    BrokerOrder {
        order_id: id.into(),
        symbol: sym.into(),
        side,
        qty,
        filled_qty: filled,
        list: if filled == qty {
            ListKind::Closed
        } else {
            ListKind::Open
        },
        limit_price_usd: None,
        ordered_at: t(at),
        trading_date: day(&at[..10]),
    }
}

struct Run {
    view: LedgerView,
    snap: Snapshot,
    lists: OrderLists,
    now: Millis,
    unexplained_waits: BTreeMap<String, ChangeWait>,
    late_orders: BTreeMap<String, u64>,
    fill_waits: FillWaits,
}

impl Run {
    fn new(view: LedgerView, held: &[(&str, u64)], now: &str) -> Run {
        Run {
            view,
            snap: snapshot_at(now, held),
            lists: OrderLists::default(),
            now: t(now),
            unexplained_waits: BTreeMap::new(),
            late_orders: BTreeMap::new(),
            fill_waits: BTreeMap::new(),
        }
    }

    fn judge(&self) -> ReconcileJudgment {
        let hash = hash_of(&self.snap);
        let config = cfg();
        judge_reconcile(&ReconcileJudgmentInput {
            view: &self.view,
            config: &config,
            snapshot: &self.snap,
            snapshot_hash: &hash,
            lists: &self.lists,
            now: self.now,
            unexplained_waits: &self.unexplained_waits,
            late_orders: &self.late_orders,
            fill_waits: &self.fill_waits,
        })
    }

    fn ask(&self) -> CloseAsk {
        closes_to_ask(&self.view, &self.snap, &self.lists, self.now)
    }
}

fn kinds(j: &ReconcileJudgment) -> Vec<String> {
    j.events.iter().map(|e| e.to_parts().unwrap().0).collect()
}

fn fill_info(avg: &str) -> FillInfo {
    FillInfo {
        avg_price: Some(d(avg)),
        ..FillInfo::default()
    }
}

fn plan_with_leg(plan_id: &str, sym: &str, qty: u64, ref_price: &str) -> Plan {
    let notional = d(ref_price);
    Plan {
        rule_version: "1".into(),
        plan_id: plan_id.into(),
        target_hash: "t".repeat(64),
        snapshot_hash: "s".repeat(64),
        holdings_hash: "h".repeat(64),
        reason: Reason::Calendar,
        variant: Variant::Full,
        funded: true,
        short_usd: Decimal::ZERO,
        legs: vec![Leg {
            leg_no: 1,
            symbol: sym.into(),
            side: Side::Buy,
            qty,
            order_type: OrderType::Limit,
            time_in_force: TimeInForce::Cls,
            limit_price_usd: d("101"),
            ref_price_usd: notional,
            ref_price_at: t(TAKEN),
            est_notional_usd: d("303"),
            est_fee_usd: Decimal::ZERO,
        }],
        caps: Caps {
            max_legs: None,
            max_notional_usd: None,
        },
        cutoff_at: t("2000-01-03T20:00:00.000Z"),
        created_at: t(TAKEN),
        plan_hash: "p".repeat(64),
    }
}

#[test]
fn the_first_reconcile_waits_for_the_list_grace() {
    let view = fold(&[genesis()]);
    let mut run = Run::new(view, &[], "2000-01-03T14:01:59.000Z");
    run.lists.orders = vec![broker_order("O1", "AAA", Side::Buy, 3, 0, TAKEN)];
    let j = run.judge();
    assert!(j.events.is_empty());
    assert_eq!(j.reconcile_ok, None);
    assert!(!j.deferred);
}

#[test]
fn the_first_reconcile_is_halt_then_external_orders_then_reconcile_in_one_list() {
    let view = fold(&[genesis()]);
    let mut run = Run::new(view, &[("AAA", 0)], "2000-01-03T14:02:00.000Z");
    run.lists.orders = vec![
        broker_order("O2", "BBB", Side::Sell, 1, 0, "2000-01-03T14:00:30.000Z"),
        broker_order("O1", "AAA", Side::Buy, 3, 0, "2000-01-03T14:00:10.000Z"),
    ];
    let j = run.judge();
    assert_eq!(
        kinds(&j),
        [
            "HALT",
            "EXTERNAL_ORDER",
            "EXTERNAL_ORDER",
            "RECONCILE",
            "NOTIFY_SENT"
        ]
    );
    let Event::Halt(h) = &j.events[0] else {
        panic!()
    };
    assert_eq!(h.codes, [Code::UnknownOrder]);
    assert_eq!(
        h.order_ids.as_deref(),
        Some(&["O1".to_string(), "O2".into()][..])
    );
    let Event::Reconcile(r) = &j.events[3] else {
        panic!()
    };
    assert!(!r.ok);
    assert_eq!(j.reconcile_ok, Some(false));
    assert_eq!(j.notify, [Notify::Attention]);
}

#[test]
fn the_first_reconcile_with_nothing_to_tell_apart_falls_through_to_the_regular_one() {
    // no orders at all: the regular reconcile writes an OK RECONCILE (nothing to baseline against yet)
    let view = fold(&[genesis()]);
    let run = Run::new(view, &[], "2000-01-03T14:05:00.000Z");
    let j = run.judge();
    assert_eq!(kinds(&j), ["RECONCILE"]);
    assert_eq!(j.reconcile_ok, Some(true));
    assert!(j.notify.is_empty());
}

#[test]
fn an_order_the_ledger_does_not_know_is_external_with_its_fill_row_first() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 7)], "2000-01-03T15:00:00.000Z");
    let b = broker_order("X1", "AAA", Side::Buy, 2, 2, "2000-01-03T14:45:00.000Z");
    run.lists.fills.insert("X1".into(), fill_info("100.5"));
    run.lists.orders = vec![b];
    let j = run.judge();
    assert_eq!(kinds(&j), ["FILL_OBSERVED", "EXTERNAL_ORDER", "RECONCILE"]);
    assert_eq!(j.reconcile_ok, Some(true));
    let Event::FillObserved(f) = &j.events[0] else {
        panic!()
    };
    assert_eq!((f.filled_qty, f.avg_price_usd), (2, d("100.5")));
    assert_eq!(f.observed_at, run.now);
    assert_eq!(f.diff_vs_ref_bp, None);
    let Event::ExternalOrder(e) = &j.events[1] else {
        panic!()
    };
    assert_eq!((e.order_id.as_str(), e.state), ("X1", OrderState::Filled));
}

#[test]
fn a_manual_order_that_fits_a_plan_leg_is_recorded_fill_order_then_match() {
    let plan = plan_with_leg("PL1", "AAA", 3, "100");
    let view = reconciled(
        &[("AAA", 5)],
        vec![(
            "2000-01-03T14:40:00.000Z",
            Event::PlanProposed(Box::new(PlanProposed { plan })),
        )],
    );
    let mut run = Run::new(view, &[("AAA", 8)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![broker_order(
        "M1",
        "AAA",
        Side::Buy,
        3,
        3,
        "2000-01-03T14:45:00.000Z",
    )];
    run.lists.fills.insert("M1".into(), fill_info("101"));
    let j = run.judge();
    assert_eq!(
        kinds(&j),
        [
            "FILL_OBSERVED",
            "ORDER_OBSERVED",
            "MANUAL_MATCHED",
            "RECONCILE"
        ]
    );
    let Event::FillObserved(f) = &j.events[0] else {
        panic!()
    };
    assert_eq!(
        f.diff_vs_ref_bp,
        Some(100),
        "101 against the leg's reference price 100"
    );
    let Event::OrderObserved(o) = &j.events[1] else {
        panic!()
    };
    assert_eq!(o.origin, Origin::Manual);
    assert_eq!(
        (o.plan_id.as_deref(), o.leg_no),
        (Some("PL1"), Some(1)),
        "the order carries the leg it was matched to"
    );
    let Event::ManualMatched(m) = &j.events[2] else {
        panic!()
    };
    assert_eq!((m.plan_id.as_str(), m.leg_no), ("PL1", 1));
    assert_eq!(j.reconcile_ok, Some(true));
}

#[test]
fn r5_a_change_the_lists_do_not_explain_is_waited_for_then_judged() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 8)], "2000-01-03T15:00:00.000Z");

    // first seen: the wait starts, nothing is written as the reconcile
    let j = run.judge();
    assert!(j.deferred);
    assert_eq!(j.reconcile_ok, None);
    assert!(j.events.is_empty());
    assert_eq!(j.unexplained_waits["AAA"].since, run.now);

    // still inside listGraceSec (120 s): the wait is kept, from the first sighting
    let first_seen = run.now;
    run.unexplained_waits = j.unexplained_waits;
    run.now = t("2000-01-03T15:01:59.000Z");
    let j = run.judge();
    assert!(j.deferred);
    assert_eq!(j.unexplained_waits["AAA"].since, first_seen);

    // the grace has passed: the change is POSITION_UNEXPLAINED and the reconcile is written
    run.now = t("2000-01-03T15:02:00.000Z");
    let j = run.judge();
    assert!(!j.deferred);
    assert_eq!(j.reconcile_ok, Some(false));
    let Event::Reconcile(r) = &j.events[0] else {
        panic!()
    };
    assert_eq!(r.codes, [Code::PositionUnexplained]);
    assert_eq!(j.unexplained_waits["AAA"].since, first_seen);

    // once the lists explain it (or it reverses) the wait starts over the next time
    run.snap = snapshot_at("2000-01-03T15:03:00.000Z", &[("AAA", 5)]);
    run.unexplained_waits = j.unexplained_waits;
    run.now = t("2000-01-03T15:03:00.000Z");
    let j = run.judge();
    assert!(j.unexplained_waits.is_empty());
    assert_eq!(j.reconcile_ok, Some(true));
}

#[test]
fn r5_a_listed_order_missing_after_the_grace_halts_before_the_reconcile() {
    let view = reconciled(
        &[("AAA", 5)],
        vec![(
            "2000-01-03T14:35:00.000Z",
            Event::OrderObserved(OrderObserved {
                order_id: "O1".into(),
                origin: Origin::Ours,
                symbol: "AAA".into(),
                side: Side::Buy,
                qty: 3,
                filled_qty: 0,
                state: OrderState::Accepted,
                avg_fill_price_usd: None,
                plan_id: None,
                leg_no: None,
            }),
        )],
    );
    // the broker does not list O1 any more, 25 minutes after the ledger recorded it
    let run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
    let j = run.judge();
    assert_eq!(kinds(&j), ["HALT", "NOTIFY_SENT", "RECONCILE"]);
    let Event::Halt(h) = &j.events[0] else {
        panic!()
    };
    assert_eq!(h.codes, [Code::ReconcileMismatch]);
    assert_eq!(h.order_ids.as_deref(), Some(&["O1".to_string()][..]));
    let Event::Reconcile(r) = &j.events[2] else {
        panic!()
    };
    assert_eq!(r.codes, [Code::ReconcileMismatch]);
    assert_eq!(j.reconcile_ok, Some(false));
    assert_eq!(j.notify, [Notify::Attention]);
}

/// Ledgers written before `unrecordedFills`: the baseline after a mismatch has the fill of the order events, as it did when they were
/// written. The order ack leaves it there (O10). Such a ledger cannot say that the holdings had the fill already, so the next
/// check reads the order, finds its fill without a change of the holdings and reports that once (issue #95): a false report, not a
/// lost one.
#[test]
fn r5_a_mismatch_of_an_older_ledger_is_reported_once_after_the_ack() {
    let order = |filled: u64, state: OrderState| {
        Event::OrderObserved(OrderObserved {
            order_id: "O1".into(),
            origin: Origin::External,
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 3,
            filled_qty: filled,
            state,
            avg_fill_price_usd: None,
            plan_id: None,
            leg_no: None,
        })
    };
    let seen = snapshot_at("2000-01-03T15:00:00.000Z", &[("AAA", 6)]);
    let mut old = ok_reconcile(&seen);
    if let Event::Reconcile(r) = &mut old {
        r.ok = false;
        r.codes = vec![Code::ReconcileMismatch];
    }
    let at = "2000-01-03T15:00:00.000Z";
    let mut view = reconciled(
        &[("AAA", 5)],
        vec![
            (
                "2000-01-03T14:35:00.000Z",
                order(0, OrderState::ClosedUnfilled),
            ),
            (at, snapshot_event(&seen)),
            (at, old),
        ],
    );
    let fill = |v: &LedgerView| v.baseline.as_ref().unwrap().order_fills["O1"];
    assert_eq!(fill(&view), 0);

    let ack = Event::OrderAck(pbl_account::event::OrderAck {
        order_id: "O1".into(),
        code: Code::ReconcileMismatch,
        halt_seq: 5,
    });
    for ev in [order(1, OrderState::ClosedPartial), ack] {
        view.apply(view.head_seq + 1, t("2000-01-03T15:05:00.000Z"), &ev);
    }
    assert_eq!(fill(&view), 0);
    assert_eq!(view.order_fills["O1"], 1);

    let mut run = Run::new(view, &[("AAA", 6)], "2000-01-03T15:10:00.000Z");
    let mut listed = closed_newer_order(1);
    (listed.order_id, listed.qty) = ("O1".into(), 3);
    run.lists.orders = vec![listed];
    let j = run.judge();
    assert!(j.deferred);
    run.next(j, "2000-01-03T15:12:00.000Z", &[("AAA", 6)]);
    let j = run.judge();
    let Some(Event::Reconcile(r)) = j.events.last() else {
        panic!("{:?}", kinds(&j))
    };
    assert_eq!(r.codes, [Code::PositionUnexplained]);
    run.next(j, "2000-01-03T15:12:10.000Z", &[("AAA", 6)]);
    assert_eq!(fill(&run.view), 1, "from its RECONCILE");
    assert_eq!(run.judge().reconcile_ok, Some(true));
}

/// The `ORDER_ACK` of an order that the lists do not show has the same form in every ledger, and an older one folds with the same
/// meaning: the fill that the lists last showed stays in the baseline (O10).
#[test]
fn r5_an_absent_order_of_an_older_ledger_keeps_its_listed_fill_in_the_baseline() {
    let order = |filled: u64, state: OrderState| {
        Event::OrderObserved(OrderObserved {
            order_id: "O1".into(),
            origin: Origin::External,
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 3,
            filled_qty: filled,
            state,
            avg_fill_price_usd: None,
            plan_id: None,
            leg_no: None,
        })
    };
    let at = "2000-01-03T15:00:00.000Z";
    let seen = snapshot_at(at, &[("AAA", 6)]);
    let mut mismatch = ok_reconcile(&seen);
    if let Event::Reconcile(r) = &mut mismatch {
        r.ok = false;
        r.codes = vec![Code::ReconcileMismatch];
    }
    let ack = Event::OrderAck(pbl_account::event::OrderAck {
        order_id: "O1".into(),
        code: Code::ReconcileMismatch,
        halt_seq: 5,
    });
    let acked = "2000-01-03T15:05:00.000Z";
    let view = reconciled(
        &[("AAA", 5)],
        vec![
            ("2000-01-03T14:35:00.000Z", order(1, OrderState::Partial)),
            (at, snapshot_event(&seen)),
            (at, mismatch),
            (acked, order(0, OrderState::Absent)),
            (acked, ack),
        ],
    );
    let tracked = view.orders["O1"].tracked;
    assert_eq!((tracked.state, tracked.filled_qty), (OrderState::Absent, 0));
    assert_eq!(view.baseline.as_ref().unwrap().order_fills["O1"], 1);
    assert_eq!(view.order_fills["O1"], 1);
}

#[test]
fn n4_an_attention_notice_sent_a_moment_ago_is_not_queued_again() {
    let view = reconciled(
        &[("AAA", 5)],
        vec![
            (
                "2000-01-03T14:35:00.000Z",
                Event::OrderObserved(OrderObserved {
                    order_id: "O1".into(),
                    origin: Origin::Ours,
                    symbol: "AAA".into(),
                    side: Side::Buy,
                    qty: 3,
                    filled_qty: 0,
                    state: OrderState::Accepted,
                    avg_fill_price_usd: None,
                    plan_id: None,
                    leg_no: None,
                }),
            ),
            (
                "2000-01-03T14:59:00.000Z",
                Event::NotifySent(NotifySent {
                    k: Notify::Attention.key().to_string(),
                }),
            ),
        ],
    );
    let run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
    let j = run.judge();
    assert_eq!(kinds(&j), ["HALT", "RECONCILE"]);
    assert!(j.notify.is_empty());
}

#[test]
fn r8_a_close_that_arrives_later_is_added_to_the_fill_row_written_before() {
    let ext = Event::ExternalOrder(ExternalOrder {
        order_id: "X1".into(),
        symbol: "AAA".into(),
        side: Side::Buy,
        qty: 2,
        filled_qty: 2,
        state: OrderState::Filled,
        ordered_at: t("2000-01-03T14:45:00.000Z"),
    });
    let fill = Event::FillObserved(FillObserved {
        order_id: "X1".into(),
        filled_qty: 2,
        avg_price_usd: d("101"),
        fee_usd: None,
        settlement_date: None,
        observed_at: t("2000-01-03T14:50:00.000Z"),
        diff_vs_ref_bp: None,
        diff_vs_close_bp: None,
    });
    let view = reconciled(
        &[("AAA", 5)],
        vec![
            ("2000-01-03T14:50:00.000Z", ext),
            ("2000-01-03T14:50:00.000Z", fill),
        ],
    );
    let mut run = Run::new(view, &[("AAA", 7)], "2000-01-03T21:30:00.000Z");
    run.lists.closes.insert(("AAA".into(), day(DAY)), d("100"));
    let j = run.judge();
    // the reconcile, then the same fill again with the close difference filled in
    assert_eq!(kinds(&j), ["RECONCILE", "FILL_OBSERVED"]);
    let Event::FillObserved(f) = &j.events[1] else {
        panic!()
    };
    assert_eq!(f.diff_vs_close_bp, Some(100));
    assert_eq!(f.observed_at, t("2000-01-03T14:50:00.000Z"));

    // no close known: nothing to add
    run.lists.closes.clear();
    assert_eq!(kinds(&run.judge()), ["RECONCILE"]);
}

#[test]
fn a_fill_recorded_by_this_judgment_is_read_by_its_own_close_updates() {
    // The broker names another fill day than the order's day, so the row is written without a close; the order's own day (the
    // day the fill is seen on) has a close. Committed one by one, the close update read the fill just written: the list has to
    // include it.
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 7)], "2000-01-03T21:30:00.000Z");
    run.lists.orders = vec![broker_order(
        "X1",
        "AAA",
        Side::Buy,
        2,
        2,
        "2000-01-03T14:45:00.000Z",
    )];
    run.lists.fills.insert(
        "X1".into(),
        FillInfo {
            filled_at: Some(t("2000-01-04T15:00:00.000Z")),
            ..fill_info("101")
        },
    );
    run.lists.closes.insert(("AAA".into(), day(DAY)), d("100"));
    let j = run.judge();
    assert_eq!(
        kinds(&j),
        [
            "FILL_OBSERVED",
            "EXTERNAL_ORDER",
            "RECONCILE",
            "FILL_OBSERVED"
        ]
    );
    let (Event::FillObserved(first), Event::FillObserved(again)) = (&j.events[0], &j.events[3])
    else {
        panic!()
    };
    assert_eq!(first.diff_vs_close_bp, None);
    assert_eq!(again.diff_vs_close_bp, Some(100));
    assert_eq!(first.observed_at, again.observed_at);
}

/// A ledger with the external order `X1` (2 AAA, ordered at `ordered`) and its fill row seen at `seen`, without a close.
fn with_fill_awaiting_close(ordered: &str, seen: &str) -> LedgerView {
    let ext = Event::ExternalOrder(ExternalOrder {
        order_id: "X1".into(),
        symbol: "AAA".into(),
        side: Side::Buy,
        qty: 2,
        filled_qty: 2,
        state: OrderState::Filled,
        ordered_at: t(ordered),
    });
    let fill = Event::FillObserved(FillObserved {
        order_id: "X1".into(),
        filled_qty: 2,
        avg_price_usd: d("101"),
        fee_usd: None,
        settlement_date: None,
        observed_at: t(seen),
        diff_vs_ref_bp: None,
        diff_vs_close_bp: None,
    });
    reconciled(&[("AAA", 7)], vec![(seen, ext), (seen, fill)])
}

#[test]
fn r8_closes_are_asked_only_for_a_day_that_has_closed() {
    let view = with_fill_awaiting_close("2000-01-03T14:45:00.000Z", "2000-01-03T14:50:00.000Z");
    // before today's close: today's candle is not a close yet, nothing is asked
    let run = Run::new(view.clone(), &[("AAA", 7)], "2000-01-03T20:59:59.000Z");
    let ask = run.ask();
    assert!(ask.symbols.is_empty());
    assert!(!ask.allows(day(DAY)));

    // at the close: the symbol is asked for, and today's candle may be used
    let run = Run::new(view, &[("AAA", 7)], "2000-01-03T21:00:00.000Z");
    let ask = run.ask();
    assert_eq!(ask.symbols, ["AAA"]);
    assert!(ask.allows(day(DAY)));
    assert!(ask.allows(day("1999-12-31")), "an earlier day has closed");
    assert!(!ask.allows(day("2000-01-04")), "a later day has not");
}

#[test]
fn r8_only_the_answered_days_that_have_closed_are_kept() {
    // a fill of the day before, seen on its day: that day has closed even though today has not
    let view = with_fill_awaiting_close("1999-12-31T15:00:00.000Z", "1999-12-31T15:10:00.000Z");
    let run = Run::new(view, &[("AAA", 7)], "2000-01-03T20:30:00.000Z");
    let ask = run.ask();
    assert_eq!(ask.symbols, ["AAA"]);
    let answered = BTreeMap::from([
        (("AAA".to_string(), day("1999-12-31")), d("99")),
        (("AAA".to_string(), day(DAY)), d("100")),
    ]);
    let kept = ask.read(|_| answered);
    assert_eq!(
        kept.into_keys().collect::<Vec<_>>(),
        [("AAA".to_string(), day("1999-12-31"))],
        "today's candle before the close is dropped"
    );
}

#[test]
fn r8_a_fill_this_check_will_record_asks_for_its_close() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 7)], "2000-01-03T21:30:00.000Z");
    run.lists.orders = vec![broker_order(
        "X1",
        "AAA",
        Side::Buy,
        2,
        2,
        "2000-01-03T14:45:00.000Z",
    )];
    run.lists.fills.insert("X1".into(), fill_info("101"));
    assert_eq!(run.ask().symbols, ["AAA"]);

    // a fill the ledger already holds in full asks for nothing
    let mut run = Run::new(
        with_fill_awaiting_close("2000-01-03T14:45:00.000Z", "2000-01-03T14:50:00.000Z"),
        &[("AAA", 7)],
        "2000-01-03T21:30:00.000Z",
    );
    run.view = {
        // the same fill with its close already written
        let mut v = run.view.clone();
        v.apply(
            v.head_seq + 1,
            t("2000-01-03T21:10:00.000Z"),
            &Event::FillObserved(FillObserved {
                order_id: "X1".into(),
                filled_qty: 2,
                avg_price_usd: d("101"),
                fee_usd: None,
                settlement_date: None,
                observed_at: t("2000-01-03T14:50:00.000Z"),
                diff_vs_ref_bp: None,
                diff_vs_close_bp: Some(100),
            }),
        );
        v
    };
    run.lists.orders = vec![broker_order(
        "X1",
        "AAA",
        Side::Buy,
        2,
        2,
        "2000-01-03T14:45:00.000Z",
    )];
    run.lists.fills.insert("X1".into(), fill_info("101"));
    assert!(run.ask().symbols.is_empty());
}

#[test]
fn r8_a_fill_seen_after_its_day_never_asks_for_a_close() {
    // seen on the next day: the fill day is unknown (the broker gave none and the order's day is not the day it was seen)
    let view = with_fill_awaiting_close("2000-01-03T14:45:00.000Z", "2000-01-04T15:00:00.000Z");
    let run = Run::new(view, &[("AAA", 7)], "2000-01-04T21:30:00.000Z");
    assert!(run.ask().symbols.is_empty());
}

#[test]
fn r7_each_symbol_waits_from_its_own_first_sighting_and_the_first_one_out_of_grace_ends_the_wait() {
    let view = reconciled(&[("AAA", 5), ("BBB", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 8), ("BBB", 5)], "2000-01-03T15:00:00.000Z");
    let j = run.judge();
    assert!(j.deferred);
    let aaa_seen = run.now;

    // BBB changes a minute later: its wait starts then, AAA keeps its start
    run.unexplained_waits = j.unexplained_waits;
    run.snap = snapshot_at("2000-01-03T15:01:00.000Z", &[("AAA", 8), ("BBB", 6)]);
    run.now = t("2000-01-03T15:01:00.000Z");
    let j = run.judge();
    assert!(j.deferred);
    let bbb_seen = run.now;
    let since: Vec<_> = j
        .unexplained_waits
        .iter()
        .map(|(symbol, w)| (symbol.as_str(), w.since))
        .collect();
    assert_eq!(since, [("AAA", aaa_seen), ("BBB", bbb_seen)]);

    // AAA's grace is over while BBB's is not: the wait ends for both, one reconcile judges both
    run.unexplained_waits = j.unexplained_waits;
    run.snap = snapshot_at("2000-01-03T15:02:00.000Z", &[("AAA", 8), ("BBB", 6)]);
    run.now = t("2000-01-03T15:02:00.000Z");
    let j = run.judge();
    assert!(!j.deferred);
    assert_eq!(kinds(&j), ["RECONCILE"]);
    let Event::Reconcile(r) = &j.events[0] else {
        panic!()
    };
    assert_eq!(r.codes, [Code::PositionUnexplained]);
    let unexplained: Vec<_> = r
        .positions
        .iter()
        .filter(|p| p.delta_qty != p.explained_qty)
        .map(|p| p.symbol.as_str())
        .collect();
    assert_eq!(unexplained, ["AAA", "BBB"]);
    assert_eq!(
        j.unexplained_waits["BBB"].since, bbb_seen,
        "the start stays while the change does"
    );
}

#[test]
fn r7_does_not_wait_when_the_same_reconcile_has_another_code() {
    // an order the ledger tracks is gone from the lists past the grace (R3) while AAA changed without an order
    let view = reconciled(
        &[("AAA", 5)],
        vec![(
            "2000-01-03T14:35:00.000Z",
            Event::OrderObserved(OrderObserved {
                order_id: "O1".into(),
                origin: Origin::Ours,
                symbol: "BBB".into(),
                side: Side::Buy,
                qty: 3,
                filled_qty: 0,
                state: OrderState::Accepted,
                avg_fill_price_usd: None,
                plan_id: None,
                leg_no: None,
            }),
        )],
    );
    let run = Run::new(view, &[("AAA", 8)], "2000-01-03T15:00:00.000Z");
    let j = run.judge();
    assert!(
        !j.deferred,
        "a written reconcile would absorb the change into the next baseline"
    );
    let Some(Event::Reconcile(r)) = j.events.iter().find(|e| matches!(e, Event::Reconcile(_)))
    else {
        panic!("{:?}", kinds(&j))
    };
    assert_eq!(
        r.codes,
        [Code::ReconcileMismatch, Code::PositionUnexplained]
    );
    // the wait start is still recorded: the next reconcile compares with this one's baseline
    assert_eq!(j.unexplained_waits["AAA"].since, run.now);
}

#[test]
fn r7_a_restart_forgets_the_wait_and_starts_it_again() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 8)], "2000-01-03T15:10:00.000Z");
    // the change was first seen ten minutes ago, before a restart that emptied the memory
    run.unexplained_waits = BTreeMap::new();
    let j = run.judge();
    assert!(
        j.deferred,
        "only the verdict is late: the wait starts at the first check after the restart"
    );
    assert_eq!(j.unexplained_waits["AAA"].since, run.now);
}

#[test]
fn r7_a_list_that_catches_up_ends_the_wait_without_a_verdict() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 8)], "2000-01-03T15:00:00.000Z");
    let j = run.judge();
    assert!(j.deferred);

    // the next check lists the order that bought the 3 shares
    run.unexplained_waits = j.unexplained_waits;
    run.now = t("2000-01-03T15:01:00.000Z");
    run.snap = snapshot_at("2000-01-03T15:01:00.000Z", &[("AAA", 8)]);
    run.lists.orders = vec![broker_order(
        "X1",
        "AAA",
        Side::Buy,
        3,
        3,
        "2000-01-03T14:55:00.000Z",
    )];
    run.lists.fills.insert("X1".into(), fill_info("100"));
    let j = run.judge();
    assert!(!j.deferred);
    assert_eq!(j.reconcile_ok, Some(true));
    assert_eq!(kinds(&j), ["FILL_OBSERVED", "EXTERNAL_ORDER", "RECONCILE"]);
    assert!(j.unexplained_waits.is_empty());
}

/// Two buys (or two sells) of 2 shares, each in the holdings before the lists show it. The second one waits from its own first
/// sight, and only when the lists have explained all of the first one.
#[test]
fn r7_the_wait_starts_over_when_the_lists_explain_the_change_it_began_for() {
    for (side, first, second) in [(Side::Buy, 7, 9), (Side::Sell, 3, 1)] {
        for (listed, waits) in [(2, true), (1, false)] {
            let view = reconciled(&[("AAA", 5)], vec![]);
            let mut run = Run::new(view, &[("AAA", first)], "2000-01-03T15:00:00.000Z");
            let j = run.judge();
            assert!(j.deferred);

            run.next(j, "2000-01-03T15:30:00.000Z", &[("AAA", second)]);
            run.lists.orders = vec![broker_order(
                "X1",
                "AAA",
                side,
                2,
                listed,
                "2000-01-03T14:59:50.000Z",
            )];
            let j = run.judge();
            assert_eq!(j.deferred, waits, "{side:?} with {listed} of 2 listed");
            if waits {
                assert_eq!(j.unexplained_waits["AAA"].since, run.now);
            }
        }
    }
}

/// The mirror image: the lists show a fill first, and the holdings settle it. What is unexplained then is a later change, whether the
/// lists or the holdings show that one first.
#[test]
fn r7_the_wait_starts_over_when_the_holdings_settle_the_change_it_began_for() {
    for (side, first, held, listed) in [
        (Side::Buy, 5, 6, 2),
        (Side::Buy, 5, 7, 1),
        (Side::Sell, 5, 4, 2),
        (Side::Sell, 5, 3, 1),
    ] {
        let view = reconciled(&[("AAA", 5)], vec![]);
        let mut run = Run::new(view, &[("AAA", first)], "2000-01-03T15:00:00.000Z");
        let order = |f| broker_order("X1", "AAA", side, 5, f, "2000-01-03T14:59:50.000Z");
        run.lists.orders = vec![order(1)];
        let j = run.judge();
        assert!(j.deferred);

        run.next(j, "2000-01-03T15:30:00.000Z", &[("AAA", held)]);
        run.lists.orders = vec![order(listed)];
        let j = run.judge();
        assert!(j.deferred, "{side:?}, {held} held with {listed} listed");
        run.next(j, "2000-01-03T16:00:00.000Z", &[("AAA", held)]);
        assert_eq!(
            run.judge().reconcile_ok,
            Some(false),
            "and then it is reported"
        );
    }
}

/// A transfer is not settled by an order the other way: no fill was on the lists first, so the holdings did not catch up with one.
#[test]
fn r7_an_order_the_other_way_does_not_start_the_wait_of_a_transfer_over() {
    for (side, transferred) in [(Side::Buy, 4), (Side::Sell, 6)] {
        let view = reconciled(&[("AAA", 5)], vec![]);
        let mut run = Run::new(view, &[("AAA", transferred)], "2000-01-03T15:00:00.000Z");
        let j = run.judge();
        assert!(j.deferred);

        // the lists and the holdings both show the order by the next check
        run.next(j, "2000-01-03T15:30:00.000Z", &[("AAA", 5)]);
        run.lists.orders = vec![broker_order(
            "X1",
            "AAA",
            side,
            1,
            1,
            "2000-01-03T15:20:00.000Z",
        )];
        assert_eq!(run.judge().reconcile_ok, Some(false), "{side:?}");
    }
}

/// After `X1` is placed and before the baseline reads the holdings.
const IN_THE_BASELINE: &str = "2000-01-03T14:29:30.000Z";

/// The order `X1`, placed before the baseline that did not see it, now listed with `filled` of 5 shares.
fn late_order(filled: u64) -> BrokerOrder {
    broker_order(
        "X1",
        "AAA",
        Side::Buy,
        5,
        filled,
        "2000-01-03T14:29:00.000Z",
    )
}

impl Run {
    /// The broker's time of the last fill of [`late_order`].
    fn late_order_filled_at(&mut self, at: Option<&str>) {
        let info = FillInfo {
            filled_at: at.map(t),
            ..FillInfo::default()
        };
        self.lists.fills.insert("X1".into(), info);
    }

    /// The next judgment at `now`: the events and waits of the last one are in force.
    fn next(&mut self, j: ReconcileJudgment, now: &str, held: &[(&str, u64)]) {
        for ev in &j.events {
            self.view.apply(self.view.head_seq + 1, self.now, ev);
        }
        self.unexplained_waits = j.unexplained_waits;
        self.late_orders = j.late_orders;
        self.fill_waits = j.fill_waits;
        self.now = t(now);
        self.snap = snapshot_at(now, held);
        self.view.apply(
            self.view.head_seq + 1,
            self.now,
            &snapshot_event(&self.snap),
        );
    }
}

#[test]
fn r7_a_late_fill_waits_to_the_end_of_the_grace_and_no_longer() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![late_order(5)];
    run.late_order_filled_at(Some(IN_THE_BASELINE));
    let j = run.judge();
    assert!(j.deferred);
    assert_eq!(j.reconcile_ok, None);
    assert_eq!(kinds(&j), ["EXTERNAL_ORDER"]);

    run.next(j, "2000-01-03T15:01:59.000Z", &[("AAA", 5)]);
    let j = run.judge();
    assert!(j.deferred);
    assert!(j.events.is_empty());

    run.next(j, "2000-01-03T15:02:00.000Z", &[("AAA", 5)]);
    let j = run.judge();
    assert_eq!(j.reconcile_ok, Some(true));
    assert_eq!(kinds(&j), ["RECONCILE"]);

    run.next(j, "2000-01-03T15:02:01.000Z", &[("AAA", 5)]);
    let j = run.judge();
    assert_eq!(j.reconcile_ok, Some(true), "the baseline has the order now");
    assert!(j.late_orders.is_empty());
}

#[test]
fn r7_an_older_order_without_a_fill_and_a_newer_one_that_the_holdings_show_wait_for_nothing() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![late_order(0)];
    let j = run.judge();
    assert_eq!(j.reconcile_ok, Some(true), "no fill, no wait");

    // placed after the baseline: the fill counts in full and explains the holding
    let mut newer = late_order(5);
    newer.ordered_at = t("2000-01-03T14:30:00.001Z");
    run.lists.orders = vec![newer];
    run.snap = snapshot_at("2000-01-03T15:00:00.000Z", &[("AAA", 10)]);
    assert_eq!(run.judge().reconcile_ok, Some(true));
}

/// BBB's change is out of its wait, so the `RECONCILE` is written and takes the fill of AAA's order, first seen a minute ago, into
/// the baseline. The rest of that fill's wait goes on. A sell is ahead of the holdings while they still have its shares.
#[test]
fn r7_a_fill_that_another_symbols_report_takes_into_the_baseline_waits_on() {
    for (side, shares_arrived) in [(Side::Buy, 7), (Side::Sell, 3)] {
        let view = reconciled(&[("AAA", 5), ("BBB", 5)], vec![]);
        let mut run = Run::new(view, &[("AAA", 5), ("BBB", 6)], "2000-01-03T15:00:00.000Z");
        let j = run.judge();
        assert!(j.deferred);

        let order = broker_order("X1", "AAA", side, 2, 2, "2000-01-03T15:00:30.000Z");
        let held = [("AAA", 5), ("BBB", 6)];
        run.next(j, "2000-01-03T15:01:00.000Z", &held);
        run.lists.orders = vec![order];
        let j = run.judge();
        assert!(j.deferred);
        run.next(j, "2000-01-03T15:02:00.000Z", &held);
        let j = run.judge();
        assert_eq!(
            j.reconcile_ok,
            Some(false),
            "BBB is reported, and AAA with it"
        );

        run.next(j, "2000-01-03T15:02:59.000Z", &held);
        let j = run.judge();
        assert!(
            j.deferred,
            "nothing is unexplained now, but the fill was seen 119 s ago"
        );
        assert!(j.events.is_empty());
        run.next(j, "2000-01-03T15:03:00.000Z", &held);
        assert_eq!(run.judge().reconcile_ok, Some(true));

        // the same order with its shares in the holdings never waits
        let view = reconciled(&[("AAA", 5)], vec![]);
        let mut run = Run::new(view, &[("AAA", shares_arrived)], "2000-01-03T15:01:00.000Z");
        run.lists.orders = vec![broker_order(
            "X1",
            "AAA",
            side,
            2,
            2,
            "2000-01-03T15:00:30.000Z",
        )];
        let j = run.judge();
        assert_eq!(j.reconcile_ok, Some(true));
        assert!(j.fill_waits.is_empty());
    }
}

#[test]
fn r5_more_of_a_late_fill_is_a_change_since_the_baseline() {
    // 2 shares at first sight, 5 when the wait is over: the 3 came after the baseline, so the holdings must show them
    for (held, explained) in [(8, true), (5, false)] {
        let view = reconciled(&[("AAA", 5)], vec![]);
        let mut run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
        run.lists.orders = vec![late_order(2)];
        run.late_order_filled_at(Some(IN_THE_BASELINE));
        let j = run.judge();
        assert!(j.deferred);

        run.next(j, "2000-01-03T15:02:00.000Z", &[("AAA", held)]);
        run.lists.orders = vec![late_order(5)];
        let j = run.judge();
        // 3 more shares in the holdings can have the first 2 among them, so the rest has its wait either way (R7)
        assert!(j.deferred);
        run.next(j, "2000-01-03T15:04:00.000Z", &[("AAA", held)]);
        assert_eq!(run.judge().reconcile_ok, Some(explained), "and then R5");
    }
}

/// Each share that the lists show first has its own wait. One share that arrives can be of either fill, so it ends neither wait.
#[test]
fn r7_more_of_a_late_fill_does_not_end_the_wait_for_the_first_of_it() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![late_order(2)];
    run.late_order_filled_at(Some(IN_THE_BASELINE));
    let j = run.judge();
    assert!(j.deferred);
    run.next(j, "2000-01-03T15:00:10.000Z", &[("AAA", 5)]);
    run.lists.orders = vec![late_order(3)];
    let j = run.judge();
    assert!(j.deferred);

    run.next(j, "2000-01-03T15:00:20.000Z", &[("AAA", 6)]);
    let j = run.judge();
    assert!(j.deferred, "the first 2 were seen 20 s ago");
    run.next(j, "2000-01-03T15:02:00.000Z", &[("AAA", 6)]);
    let j = run.judge();
    assert!(j.deferred, "the third was seen 110 s ago");
    run.next(j, "2000-01-03T15:02:10.000Z", &[("AAA", 6)]);
    assert_eq!(run.judge().reconcile_ok, Some(true));
}

#[test]
fn r5_a_late_fill_that_the_lists_take_back_explains_no_change() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![late_order(2)];
    let j = run.judge();

    // the baseline never had this fill on its lists, so its loss cannot vouch for the two shares that are gone
    run.next(j, "2000-01-03T15:01:00.000Z", &[("AAA", 3)]);
    run.lists.orders = vec![late_order(0)];
    let j = run.judge();
    let Some(Event::Reconcile(r)) = j.events.last() else {
        panic!("{:?}", kinds(&j))
    };
    assert_eq!(
        r.codes,
        [Code::ReconcileMismatch, Code::PositionUnexplained]
    );
}

/// The holdings may have had the shares of a late fill all along, so they get their time to follow it down (R7), also when the sum of
/// the fills says that nothing changed since the baseline.
#[test]
fn r7_a_late_fill_that_the_lists_take_back_is_waited_for() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![late_order(2)];
    let j = run.judge();
    assert!(j.deferred);

    // the first wait is nearly over
    run.next(j, "2000-01-03T15:01:50.000Z", &[("AAA", 5)]);
    run.lists.orders = vec![late_order(1)];
    let j = run.judge();
    assert_eq!(j.reconcile_ok, Some(false), "a mismatch is not put off");

    run.next(j, "2000-01-03T15:03:49.000Z", &[("AAA", 5)]);
    rebased(&mut run);
    let j = run.judge();
    assert!(j.deferred, "taken back 119 s ago");
    run.next(j, "2000-01-03T15:03:50.000Z", &[("AAA", 5)]);
    assert_eq!(run.judge().reconcile_ok, Some(true));
}

/// An order placed after the baseline of `reconciled` and closed with `filled` of 5 shares.
fn closed_newer_order(filled: u64) -> BrokerOrder {
    let mut b = late_order(filled);
    b.ordered_at = t("2000-01-03T14:40:00.000Z");
    b.list = ListKind::Closed;
    b
}

/// What the ack of the one order on the lists writes for it.
fn rebased(run: &mut Run) {
    let b = &run.lists.orders[0];
    let ev = Event::OrderObserved(OrderObserved {
        order_id: b.order_id.clone(),
        origin: Origin::External,
        symbol: b.symbol.clone(),
        side: b.side,
        qty: b.qty,
        filled_qty: b.filled_qty,
        state: pbl_account::order::observed_state(&b.observed()).unwrap(),
        avg_fill_price_usd: None,
        plan_id: None,
        leg_no: None,
    });
    run.view.apply(run.view.head_seq + 1, run.now, &ev);
}

/// The lists go back to a quantity that has been waited for on the way up. That wait says nothing of the holdings coming down.
#[test]
fn r7_a_take_back_does_not_use_the_wait_of_an_earlier_fill_of_the_same_quantity() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
    let open = |run: &mut Run, filled: u64| {
        let mut b = closed_newer_order(filled);
        b.list = ListKind::Open;
        run.lists.orders = vec![b];
    };
    open(&mut run, 1);
    let j = run.judge();
    assert!(j.deferred);
    run.next(j, "2000-01-03T15:01:30.000Z", &[("AAA", 5)]);
    open(&mut run, 2);
    let j = run.judge();
    assert!(j.deferred);

    // both shares arrive, and the lists take one back
    run.next(j, "2000-01-03T15:01:40.000Z", &[("AAA", 7)]);
    open(&mut run, 1);
    let j = run.judge();
    assert_eq!(j.reconcile_ok, Some(false));

    run.next(j, "2000-01-03T15:03:39.000Z", &[("AAA", 7)]);
    rebased(&mut run);
    let j = run.judge();
    assert!(j.deferred, "taken back 119 s ago, first seen 219 s ago");
    run.next(j, "2000-01-03T15:03:40.000Z", &[("AAA", 7)]);
    assert_eq!(run.judge().reconcile_ok, Some(true));
}

/// The fill that was taken back comes back, and a second mismatch takes it into the baseline at once. The holdings may have followed
/// it down, so its first sight from before does not count.
#[test]
fn r7_a_fill_that_comes_back_does_not_use_the_wait_from_before_it_was_taken_back() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![closed_newer_order(2)];
    let j = run.judge();
    assert!(j.deferred);
    run.next(j, "2000-01-03T15:01:00.000Z", &[("AAA", 6)]);
    run.lists.orders = vec![closed_newer_order(1)];
    let j = run.judge();
    assert_eq!(j.reconcile_ok, Some(false));

    run.next(j, "2000-01-03T15:01:10.000Z", &[("AAA", 6)]);
    rebased(&mut run);
    run.lists.orders = vec![closed_newer_order(2)];
    let j = run.judge();
    assert_eq!(j.reconcile_ok, Some(false), "a closed order changed");

    run.next(j, "2000-01-03T15:03:09.000Z", &[("AAA", 6)]);
    rebased(&mut run);
    let j = run.judge();
    assert!(j.deferred, "it came back 119 s ago");
    run.next(j, "2000-01-03T15:03:10.000Z", &[("AAA", 6)]);
    assert_eq!(run.judge().reconcile_ok, Some(true));
}

/// After a restart the broker's time is that of the later fill. Nothing says any more that the baseline had the first 2, so all 5 must show.
#[test]
fn r5_a_restart_counts_a_late_order_that_filled_on_as_newer() {
    for (held, explained) in [(8, false), (10, true)] {
        let view = reconciled(&[("AAA", 5)], vec![]);
        let mut run = Run::new(view, &[("AAA", 5)], "2000-01-03T15:00:00.000Z");
        run.lists.orders = vec![late_order(2)];
        run.late_order_filled_at(Some(IN_THE_BASELINE));
        let j = run.judge();
        run.next(j, "2000-01-03T15:02:00.000Z", &[("AAA", held)]);
        run.late_orders.clear();
        run.fill_waits.clear();
        run.lists.orders = vec![late_order(5)];
        run.late_order_filled_at(Some("2000-01-03T15:01:00.000Z"));
        let j = run.judge();
        assert_eq!(j.deferred, !explained, "{held}");
        run.next(j, "2000-01-03T15:04:00.000Z", &[("AAA", held)]);
        assert_eq!(run.judge().reconcile_ok, Some(explained), "{held}");
    }
}

/// #123: a check sees the order unfilled, its events do not reach the ledger, and the gateway starts again. The share that the lists
/// show then counts as the baseline's only when the broker's time, which can be cut to the second, is from before the baseline.
#[test]
fn r5_a_late_fill_is_in_the_baseline_only_when_the_broker_dates_it_before() {
    for (filled_at, in_baseline) in [
        (Some("2000-01-03T14:29:59.001Z"), true),
        (Some("2000-01-03T14:29:59.002Z"), false),
        (Some("2000-01-03T15:00:00.000Z"), false),
        (None, false),
    ] {
        for held in [5, 6] {
            let view = reconciled(&[("AAA", 5)], vec![]);
            let mut run = Run::new(view, &[("AAA", 5)], "2000-01-03T14:59:00.000Z");
            run.lists.orders = vec![late_order(0)];
            assert_eq!(run.judge().reconcile_ok, Some(true)); // lost

            run.lists.orders = vec![late_order(1)];
            run.late_order_filled_at(filled_at);
            run.now = t("2000-01-03T15:01:00.000Z");
            let j = run.judge();
            assert!(j.deferred, "{filled_at:?} {held}");

            run.next(j, "2000-01-03T15:03:00.000Z", &[("AAA", held)]);
            let j = run.judge();
            let shown = (held == 5) == in_baseline;
            if held == 5 || shown {
                assert_eq!(j.reconcile_ok, Some(shown), "{filled_at:?} {held}");
            } else {
                assert!(j.deferred, "a change of its own: {filled_at:?}");
            }
        }
    }
}

#[test]
fn r5_an_order_first_seen_without_a_fill_is_not_a_late_fill() {
    // another symbol holds the reconcile back, so the baseline does not get the order although it was seen unfilled
    let view = reconciled(&[("AAA", 5), ("BBB", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 5), ("BBB", 6)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![late_order(0)];
    let j = run.judge();
    assert!(j.deferred);

    run.next(j, "2000-01-03T15:01:00.000Z", &[("AAA", 10), ("BBB", 5)]);
    run.lists.orders = vec![late_order(5)];
    assert_eq!(
        run.judge().reconcile_ok,
        Some(true),
        "the fill explains AAA"
    );
}

#[test]
fn l8_an_order_the_first_reconcile_listed_is_not_late_afterwards() {
    // O1 is a target; X0 is from the day before, so it is listed but not recorded (L8)
    let mut run = Run::new(
        fold(&[genesis()]),
        &[("AAA", 5)],
        "2000-01-03T14:05:00.000Z",
    );
    let mut yesterday = late_order(5);
    yesterday.order_id = "X0".into();
    yesterday.ordered_at = t("2000-01-02T15:00:00.000Z");
    yesterday.trading_date = day("2000-01-02");
    run.lists.orders = vec![
        broker_order("O1", "BBB", Side::Buy, 3, 0, "2000-01-03T14:01:00.000Z"),
        yesterday,
    ];
    run.lists.fills.insert(
        "X0".into(),
        FillInfo {
            filled_at: Some(t("2000-01-02T15:00:00.000Z")),
            ..fill_info("101")
        },
    );
    run.view
        .apply(run.view.head_seq + 1, run.now, &snapshot_event(&run.snap));
    let j = run.judge();
    assert_eq!(j.reconcile_ok, Some(false));
    assert_eq!(kinds(&j)[..2], ["HALT", "EXTERNAL_ORDER"]);

    let Some(Event::Reconcile(r)) = j.events.iter().find(|e| e.kind() == "RECONCILE") else {
        panic!("{:?}", kinds(&j))
    };
    assert_eq!(r.unrecorded_fills, BTreeMap::from([("X0".into(), 5)]));
    assert!(
        j.late_orders.is_empty(),
        "the ledger says it, so a restart keeps it"
    );

    run.next(j, "2000-01-03T14:05:30.000Z", &[("AAA", 5)]);
    let j = run.judge();
    assert_eq!(j.reconcile_ok, Some(true), "the owner can resume (H4)");
}

/// A new ledger and one order from the day before, filled, on the CLOSED list. The broker says `filled_at` of the fill.
fn first_reconcile_with_an_older_fill(filled_at: Option<&str>) -> Run {
    let mut run = Run::new(
        fold(&[genesis()]),
        &[("AAA", 5)],
        "2000-01-03T14:05:00.000Z",
    );
    let mut older = late_order(5);
    older.ordered_at = t("2000-01-02T15:00:00.000Z");
    older.trading_date = day("2000-01-02");
    let info = FillInfo {
        filled_at: filled_at.map(t),
        ..fill_info("101")
    };
    run.lists.fills.insert(older.order_id.clone(), info);
    run.lists.orders = vec![older];
    run
}

#[test]
fn l8_an_older_fill_waits_unless_the_broker_says_it_is_from_before_the_ledger() {
    for (filled_at, waits) in [
        (None, true),
        (Some("2000-01-03T14:01:00.000Z"), true),
        (Some("2000-01-02T15:00:00.000Z"), false),
    ] {
        let j = first_reconcile_with_an_older_fill(filled_at).judge();
        assert_eq!(j.deferred, waits, "{filled_at:?}");
        assert_eq!(
            kinds(&j).contains(&"RECONCILE".into()),
            !waits,
            "{filled_at:?}"
        );
    }
}

/// The ledger took nothing of the first reconcile (a failed write), so it runs again with the waits of the first try.
#[test]
fn l8_a_first_reconcile_that_runs_again_keeps_the_wait_and_sees_a_take_back() {
    for (shown, waits_from) in [(2, "14:05:00"), (1, "14:06:00"), (0, "14:06:00")] {
        let mut run = Run::new(
            fold(&[genesis()]),
            &[("AAA", 5)],
            "2000-01-03T14:05:00.000Z",
        );
        let target = |filled| {
            broker_order(
                "O1",
                "AAA",
                Side::Buy,
                3,
                filled,
                "2000-01-03T14:01:00.000Z",
            )
        };
        run.lists.orders = vec![target(2)];
        run.fill_waits = run.judge().fill_waits;

        run.now = t("2000-01-03T14:06:00.000Z");
        run.lists.orders = vec![target(shown)];
        let j = run.judge();
        assert_eq!(j.reconcile_ok, Some(false));
        let of_order: Vec<_> = j.fill_waits["O1"]
            .iter()
            .map(|(q, w)| (*q, w.since))
            .collect();
        let since = t(&format!("2000-01-03T{waits_from}.000Z"));
        assert_eq!(of_order, [(shown, since)]);
    }
}

#[test]
fn r7_a_late_fill_waits_once_even_when_another_wait_holds_the_reconcile() {
    let view = reconciled(&[("AAA", 5), ("BBB", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 5), ("BBB", 5)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![late_order(5)];
    run.late_order_filled_at(Some(IN_THE_BASELINE));
    let j = run.judge();
    assert!(j.deferred);

    // the late fill had its time; BBB moves now and holds the reconcile back
    run.next(j, "2000-01-03T15:02:00.000Z", &[("AAA", 5), ("BBB", 6)]);
    let j = run.judge();
    assert!(j.deferred);

    // BBB is back: nothing is left to wait for
    run.next(j, "2000-01-03T15:03:00.000Z", &[("AAA", 5), ("BBB", 5)]);
    assert_eq!(run.judge().reconcile_ok, Some(true));
}

#[test]
fn r7_a_change_out_of_its_wait_is_reported_while_a_late_fill_still_waits() {
    let view = reconciled(&[("AAA", 5), ("BBB", 5)], vec![]);
    let held = [("AAA", 5), ("BBB", 8)];
    let mut run = Run::new(view, &held, "2000-01-03T15:00:00.000Z");
    let j = run.judge();
    assert!(j.deferred);

    run.next(j, "2000-01-03T15:02:00.000Z", &held);
    run.lists.orders = vec![late_order(5)];
    let j = run.judge();
    assert_eq!(
        j.reconcile_ok,
        Some(false),
        "a wait does not hold a verdict"
    );
    let Some(Event::Reconcile(r)) = j.events.last() else {
        panic!("{:?}", kinds(&j))
    };
    assert_eq!(r.codes, [Code::PositionUnexplained]);

    // the owner accepts BBB at once; AAA's holding still has its time
    run.next(j, "2000-01-03T15:03:00.000Z", &held);
    let ack = Event::PositionAck(PositionAck {
        snapshot_hash: None,
    });
    run.view.apply(run.view.head_seq + 1, run.now, &ack);
    let j = run.judge();
    assert!(j.deferred);
    run.next(j, "2000-01-03T15:04:00.000Z", &held);
    assert_eq!(run.judge().reconcile_ok, Some(true));
}

/// A ledger with plan `PL1` (3 AAA at reference 100) whose leg is matched to the manual order `M1`, 1 share filled at 100.5.
fn matched_order_partly_filled() -> LedgerView {
    reconciled(
        &[("AAA", 5)],
        vec![
            (
                "2000-01-03T14:40:00.000Z",
                Event::PlanProposed(Box::new(PlanProposed {
                    plan: plan_with_leg("PL1", "AAA", 3, "100"),
                })),
            ),
            (
                "2000-01-03T14:50:00.000Z",
                Event::FillObserved(FillObserved {
                    order_id: "M1".into(),
                    filled_qty: 1,
                    avg_price_usd: d("100.5"),
                    fee_usd: None,
                    settlement_date: None,
                    observed_at: t("2000-01-03T14:50:00.000Z"),
                    diff_vs_ref_bp: Some(50),
                    diff_vs_close_bp: None,
                }),
            ),
            (
                "2000-01-03T14:50:00.000Z",
                Event::OrderObserved(OrderObserved {
                    order_id: "M1".into(),
                    origin: Origin::Manual,
                    symbol: "AAA".into(),
                    side: Side::Buy,
                    qty: 3,
                    filled_qty: 1,
                    state: OrderState::Partial,
                    avg_fill_price_usd: Some(d("100.5")),
                    plan_id: Some("PL1".into()),
                    leg_no: Some(1),
                }),
            ),
            (
                "2000-01-03T14:50:00.000Z",
                Event::ManualMatched(pbl_account::event::ManualMatched {
                    order_id: "M1".into(),
                    plan_id: "PL1".into(),
                    leg_no: 1,
                }),
            ),
            (
                "2000-01-03T14:50:00.000Z",
                Event::Reconcile(ReconcileEvent {
                    snapshot_hash: hash_of(&snapshot_at("2000-01-03T14:50:00.000Z", &[("AAA", 6)])),
                    ok: true,
                    codes: vec![],
                    positions: vec![],
                    cash_delta_usd: Decimal::ZERO,
                    unrecorded_fills: BTreeMap::new(),
                }),
            ),
        ],
    )
}

#[test]
fn r8_a_fill_that_grows_is_a_new_row_against_the_leg_reference_price() {
    let mut run = Run::new(
        matched_order_partly_filled(),
        &[("AAA", 8)],
        "2000-01-03T15:00:00.000Z",
    );
    run.lists.orders = vec![broker_order(
        "M1",
        "AAA",
        Side::Buy,
        3,
        3,
        "2000-01-03T14:45:00.000Z",
    )];
    run.lists.fills.insert("M1".into(), fill_info("101"));
    let j = run.judge();
    assert_eq!(kinds(&j), ["FILL_OBSERVED", "ORDER_OBSERVED", "RECONCILE"]);
    let Event::FillObserved(f) = &j.events[0] else {
        panic!()
    };
    assert_eq!((f.filled_qty, f.avg_price_usd), (3, d("101")));
    assert_eq!(
        f.diff_vs_ref_bp,
        Some(100),
        "101 against the matched leg's 100"
    );
    assert_eq!(f.diff_vs_close_bp, None, "the day has not closed");
    assert_eq!(f.observed_at, run.now);
}

#[test]
fn r8_a_fill_the_ledger_already_holds_is_not_written_again() {
    let mut run = Run::new(
        matched_order_partly_filled(),
        &[("AAA", 6)],
        "2000-01-03T15:00:00.000Z",
    );
    run.lists.orders = vec![broker_order(
        "M1",
        "AAA",
        Side::Buy,
        3,
        1,
        "2000-01-03T14:45:00.000Z",
    )];
    run.lists.fills.insert("M1".into(), fill_info("100.5"));
    let j = run.judge();
    assert!(
        !kinds(&j).contains(&"FILL_OBSERVED".to_string()),
        "{:?}",
        kinds(&j)
    );
}

#[test]
fn r8_a_fill_without_an_average_price_waits_for_one() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 7)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![broker_order(
        "X1",
        "AAA",
        Side::Buy,
        2,
        2,
        "2000-01-03T14:45:00.000Z",
    )];
    run.lists.fills.insert("X1".into(), FillInfo::default());
    assert_eq!(kinds(&run.judge()), ["EXTERNAL_ORDER", "RECONCILE"]);
}

#[test]
fn r8_a_fill_first_seen_after_its_close_carries_the_close_from_the_first_row() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 7)], "2000-01-03T21:30:00.000Z");
    run.lists.orders = vec![broker_order(
        "X1",
        "AAA",
        Side::Buy,
        2,
        2,
        "2000-01-03T14:45:00.000Z",
    )];
    run.lists.fills.insert("X1".into(), fill_info("99"));
    run.lists.closes.insert(("AAA".into(), day(DAY)), d("100"));
    let j = run.judge();
    assert_eq!(kinds(&j), ["FILL_OBSERVED", "EXTERNAL_ORDER", "RECONCILE"]);
    let Event::FillObserved(f) = &j.events[0] else {
        panic!()
    };
    assert_eq!(f.diff_vs_close_bp, Some(-100), "99 against the close 100");
}

#[test]
fn r8_a_later_row_may_only_add_what_the_earlier_one_lacked() {
    let row = |close: Option<i64>, avg: &str| {
        Event::FillObserved(FillObserved {
            order_id: "X1".into(),
            filled_qty: 2,
            avg_price_usd: d(avg),
            fee_usd: None,
            settlement_date: None,
            observed_at: t("2000-01-03T14:50:00.000Z"),
            diff_vs_ref_bp: None,
            diff_vs_close_bp: close,
        })
    };
    // the close added: the same fill, counted once, with the close
    let mut v = fold(&[genesis(), ("2000-01-03T14:50:00.000Z", row(None, "101"))]);
    v.apply(3, t("2000-01-03T21:30:00.000Z"), &row(Some(100), "101"));
    assert_eq!(v.fills.len(), 1);
    assert_eq!(v.fills[0].diff_vs_close_bp, Some(100));
    assert_eq!(v.fill_conflicts, 0);

    // a close that changes, or another price: not applied, a replay difference
    v.apply(4, t("2000-01-03T21:40:00.000Z"), &row(Some(90), "101"));
    v.apply(5, t("2000-01-03T21:40:00.000Z"), &row(Some(100), "102"));
    assert_eq!(v.fills.len(), 1);
    assert_eq!(v.fills[0].diff_vs_close_bp, Some(100));
    assert_eq!(v.fills[0].event.avg_price_usd, d("101"));
    assert_eq!(v.fill_conflicts, 2);
}

#[test]
fn the_judgment_is_a_function_of_its_input() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let mut run = Run::new(view, &[("AAA", 7)], "2000-01-03T15:00:00.000Z");
    run.lists.orders = vec![broker_order(
        "X1",
        "AAA",
        Side::Buy,
        2,
        0,
        "2000-01-03T14:45:00.000Z",
    )];
    let (a, b) = (run.judge(), run.judge());
    assert_eq!(a.events, b.events);
    assert_eq!(a.unexplained_waits, b.unexplained_waits);
}

// ---- plan settlement (P11, P13)

/// A ledger with plan `PL1` (3 AAA, cutoff 20:00) whose leg is matched to the manual order `M1`, in `state` with `filled`.
fn plan_matched_to(state: OrderState, filled: u64) -> LedgerView {
    reconciled(
        &[("AAA", 5)],
        vec![
            (
                "2000-01-03T14:40:00.000Z",
                Event::PlanProposed(Box::new(PlanProposed {
                    plan: plan_with_leg("PL1", "AAA", 3, "100"),
                })),
            ),
            (
                "2000-01-03T14:50:00.000Z",
                Event::OrderObserved(OrderObserved {
                    order_id: "M1".into(),
                    origin: Origin::Manual,
                    symbol: "AAA".into(),
                    side: Side::Buy,
                    qty: 3,
                    filled_qty: filled,
                    state,
                    avg_fill_price_usd: None,
                    plan_id: Some("PL1".into()),
                    leg_no: Some(1),
                }),
            ),
            (
                "2000-01-03T14:50:00.000Z",
                Event::ManualMatched(pbl_account::event::ManualMatched {
                    order_id: "M1".into(),
                    plan_id: "PL1".into(),
                    leg_no: 1,
                }),
            ),
        ],
    )
}

fn plan_state(plan_id: &str, state: PlanState) -> Event {
    Event::PlanState(PlanStateEvent {
        plan_id: plan_id.into(),
        state,
        code: None,
    })
}

const BEFORE_CUTOFF: &str = "2000-01-03T15:00:00.000Z";
const AT_CUTOFF: &str = "2000-01-03T20:00:00.000Z";
/// Between the cutoff (15:00 New York) and the close (16:00).
const BEFORE_CLOSE: &str = "2000-01-03T20:30:00.000Z";
/// The first check after the close (R2, 30 minutes after it).
const AFTER_CLOSE: &str = "2000-01-03T21:30:00.000Z";

/// `view` with `events` folded in at `at`, as the check loop commits a judgment's list.
fn committed(mut view: LedgerView, at: &str, events: &[Event]) -> LedgerView {
    let head = view.head_seq;
    for (i, ev) in events.iter().enumerate() {
        view.apply(head + 1 + i as u64, t(at), ev);
    }
    view
}

/// The bound order `M1` as a later check observes it.
fn order_now(state: OrderState, filled: u64) -> Event {
    Event::OrderObserved(OrderObserved {
        order_id: "M1".into(),
        origin: Origin::Manual,
        symbol: "AAA".into(),
        side: Side::Buy,
        qty: 3,
        filled_qty: filled,
        state,
        avg_fill_price_usd: None,
        plan_id: Some("PL1".into()),
        leg_no: Some(1),
    })
}

#[test]
fn p13_a_plan_whose_every_leg_is_matched_to_a_filled_order_is_done_after_an_ok_reconcile() {
    let view = plan_matched_to(OrderState::Filled, 3);
    assert_eq!(
        judge_settlement(&view, t(BEFORE_CUTOFF), true),
        [plan_state("PL1", PlanState::Done)]
    );
}

#[test]
fn p13_a_reconcile_that_is_not_ok_leaves_a_filled_plan_executing_until_one_is() {
    let view = plan_matched_to(OrderState::Filled, 3);
    let bound = judge_settlement(&view, t(BEFORE_CUTOFF), false);
    assert_eq!(bound, [plan_state("PL1", PlanState::Executing)]);
    let view = committed(view, BEFORE_CUTOFF, &bound);
    assert_eq!(judge_settlement(&view, t(AFTER_CLOSE), false), []);
    assert_eq!(
        judge_settlement(&view, t(AFTER_CLOSE), true),
        [plan_state("PL1", PlanState::Done)]
    );
}

#[test]
fn p13_a_plan_whose_every_leg_is_bound_to_a_live_order_is_executing() {
    let view = plan_matched_to(OrderState::Accepted, 0);
    assert_eq!(
        judge_settlement(&view, t(BEFORE_CUTOFF), true),
        [plan_state("PL1", PlanState::Executing)]
    );
    // a filled order with a reconcile that is not OK: bound, not done yet
    let view = plan_matched_to(OrderState::Filled, 3);
    assert_eq!(
        judge_settlement(&view, t(BEFORE_CUTOFF), false),
        [plan_state("PL1", PlanState::Executing)]
    );
}

#[test]
fn p11_an_executing_plan_does_not_expire_at_its_cutoff_and_is_done_when_the_fill_shows_after_the_close()
 {
    let view = plan_matched_to(OrderState::Accepted, 0);
    let bound = judge_settlement(&view, t(BEFORE_CUTOFF), true);
    let view = committed(view, BEFORE_CUTOFF, &bound);
    assert_eq!(view.plans["PL1"].state, PlanState::Executing);
    // past the cutoff and before the close, the order is still live: nothing changes
    assert_eq!(judge_settlement(&view, t(AT_CUTOFF), true), []);
    assert_eq!(judge_settlement(&view, t(BEFORE_CLOSE), true), []);
    // the first check after the close sees the fill
    let view = committed(view, AFTER_CLOSE, &[order_now(OrderState::Filled, 3)]);
    assert_eq!(judge_settlement(&view, t(AFTER_CLOSE), false), []);
    assert_eq!(
        judge_settlement(&view, t(AFTER_CLOSE), true),
        [plan_state("PL1", PlanState::Done)]
    );
}

#[test]
fn p13_an_executing_plan_whose_bound_order_ends_unfilled_or_partly_filled_expires_at_that_check() {
    // every terminal state but FILLED: closed unfilled or partly filled, and (after an ack) rejected or absent
    for (state, filled) in [
        (OrderState::ClosedUnfilled, 0),
        (OrderState::ClosedPartial, 1),
        (OrderState::Rejected, 0),
        (OrderState::Absent, 0),
    ] {
        let view = plan_matched_to(OrderState::Accepted, 0);
        let bound = judge_settlement(&view, t(BEFORE_CUTOFF), true);
        let view = committed(view, BEFORE_CUTOFF, &bound);
        let view = committed(view, AFTER_CLOSE, &[order_now(state, filled)]);
        assert_eq!(
            judge_settlement(&view, t(AFTER_CLOSE), true),
            [plan_state("PL1", PlanState::Expired)],
            "{state:?}"
        );
    }
    // a bound order that already ended partly filled when every leg is bound: the plan expires at once, before its cutoff
    let view = plan_matched_to(OrderState::ClosedPartial, 1);
    assert_eq!(
        judge_settlement(&view, t(BEFORE_CUTOFF), true),
        [plan_state("PL1", PlanState::Expired)]
    );
}

#[test]
fn p11_an_unmatched_plan_expires_at_its_cutoff_and_a_settled_one_is_not_settled_again() {
    let mut view = reconciled(
        &[("AAA", 5)],
        vec![
            (
                "2000-01-03T14:40:00.000Z",
                Event::PlanProposed(Box::new(PlanProposed {
                    plan: plan_with_leg("PL1", "AAA", 3, "100"),
                })),
            ),
            (
                "2000-01-03T14:41:00.000Z",
                Event::PlanProposed(Box::new(PlanProposed {
                    plan: plan_with_leg("PL2", "AAA", 2, "100"),
                })),
            ),
        ],
    );
    assert_eq!(
        judge_settlement(&view, t("2000-01-03T19:59:59.999Z"), true),
        []
    );
    let settled = judge_settlement(&view, t(AT_CUTOFF), true);
    assert_eq!(
        settled,
        [
            plan_state("PL1", PlanState::Expired),
            plan_state("PL2", PlanState::Expired)
        ]
    );
    let head = view.head_seq;
    for (i, ev) in settled.iter().enumerate() {
        view.apply(head + 1 + i as u64, t(AT_CUTOFF), ev);
    }
    assert_eq!(judge_settlement(&view, t(AT_CUTOFF), true), []);
}

#[test]
fn p13_a_plan_with_a_leg_left_unmatched_is_not_done() {
    let mut plan = plan_with_leg("PL1", "AAA", 3, "100");
    let mut second = plan.legs[0].clone();
    second.leg_no = 2;
    second.symbol = "BBB".into();
    plan.legs.push(second);
    let mut events = vec![(
        "2000-01-03T14:40:00.000Z",
        Event::PlanProposed(Box::new(PlanProposed { plan })),
    )];
    // leg 1 is matched to a filled order, leg 2 to nothing
    events.push((
        "2000-01-03T14:50:00.000Z",
        Event::OrderObserved(OrderObserved {
            order_id: "M1".into(),
            origin: Origin::Manual,
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 3,
            filled_qty: 3,
            state: OrderState::Filled,
            avg_fill_price_usd: None,
            plan_id: Some("PL1".into()),
            leg_no: Some(1),
        }),
    ));
    events.push((
        "2000-01-03T14:50:00.000Z",
        Event::ManualMatched(pbl_account::event::ManualMatched {
            order_id: "M1".into(),
            plan_id: "PL1".into(),
            leg_no: 1,
        }),
    ));
    let view = reconciled(&[("AAA", 5)], events);
    assert_eq!(judge_settlement(&view, t(BEFORE_CUTOFF), true), []);
    // not every leg is bound by the cutoff: it expires, and the bound order stays in the ledger
    assert_eq!(
        judge_settlement(&view, t(AT_CUTOFF), true),
        [plan_state("PL1", PlanState::Expired)]
    );
    assert!(view.orders.contains_key("M1"));
}

/// #30 and the upgrade before the first rebalance: a ledger written before the rule may hold a manual order bound to an unfunded
/// plan. That binding stands. The order is known to the ledger, so the next reconcile binds it to nothing again (not to the
/// funded plan with the same leg either), its fill keeps the leg's reference price, and settlement reads the ledger's bindings
/// whatever `funded` says: the unfunded plan is done as it would have been, and the funded one expires unbound at the cutoff.
#[test]
fn p13_an_old_binding_to_an_unfunded_plan_stands_after_the_upgrade() {
    let mut unfunded = plan_with_leg("PL1", "AAA", 3, "100");
    unfunded.funded = false;
    let funded = plan_with_leg("PL2", "AAA", 3, "100");
    let view = reconciled(
        &[("AAA", 5)],
        vec![
            (
                "2000-01-03T14:40:00.000Z",
                Event::PlanProposed(Box::new(PlanProposed { plan: unfunded })),
            ),
            (
                "2000-01-03T14:40:00.000Z",
                Event::PlanProposed(Box::new(PlanProposed { plan: funded })),
            ),
            (
                "2000-01-03T14:50:00.000Z",
                Event::OrderObserved(OrderObserved {
                    order_id: "M1".into(),
                    origin: Origin::Manual,
                    symbol: "AAA".into(),
                    side: Side::Buy,
                    qty: 3,
                    filled_qty: 0,
                    state: OrderState::Accepted,
                    avg_fill_price_usd: None,
                    plan_id: Some("PL1".into()),
                    leg_no: Some(1),
                }),
            ),
            (
                "2000-01-03T14:50:00.000Z",
                Event::ManualMatched(pbl_account::event::ManualMatched {
                    order_id: "M1".into(),
                    plan_id: "PL1".into(),
                    leg_no: 1,
                }),
            ),
        ],
    );
    let mut run = Run::new(view.clone(), &[("AAA", 8)], BEFORE_CUTOFF);
    run.lists.orders = vec![broker_order(
        "M1",
        "AAA",
        Side::Buy,
        3,
        3,
        "2000-01-03T14:45:00.000Z",
    )];
    run.lists.fills.insert("M1".into(), fill_info("101"));
    let j = run.judge();
    assert_eq!(j.reconcile_ok, Some(true), "{:?}", kinds(&j));
    let k = kinds(&j);
    assert!(
        !k.iter()
            .any(|k| k == "MANUAL_MATCHED" || k == "EXTERNAL_ORDER"),
        "{k:?}"
    );
    let fill = j
        .events
        .iter()
        .find_map(|e| match e {
            Event::FillObserved(f) => Some(f.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(fill.diff_vs_ref_bp, Some(100), "PL1's reference price");
    let view = committed(view, BEFORE_CUTOFF, &j.events);
    let settled = judge_settlement(&view, t(BEFORE_CUTOFF), true);
    assert_eq!(settled, [plan_state("PL1", PlanState::Done)]);
    let view = committed(view, BEFORE_CUTOFF, &settled);
    assert_eq!(
        judge_settlement(&view, t(AT_CUTOFF), true),
        [plan_state("PL2", PlanState::Expired)]
    );
}

// ---- the plan phase (P3-P12)

/// AAA and BBB at half each, band 5%: 10 AAA and no BBB is outside the band.
fn half_half() -> Target {
    let a = |s: &str| TargetAsset {
        symbol: s.into(),
        weight_bp: 5000,
        lower_bp: None,
        upper_bp: None,
    };
    Target {
        assets: vec![a("AAA"), a("BBB")],
        rule: Rule::Band {
            band_bp: 500,
            policy: Policy::Full,
        },
        cooldown_hours: 0,
    }
}

/// A reconciled ledger with `half_half` in force, holding 10 AAA, and the snapshot it was reconciled with.
fn planning_world(more: Vec<(&str, Event)>) -> (LedgerView, Snapshot) {
    let target = half_half();
    let hash = canon::hex(&target.hash().unwrap());
    let mut snap = snapshot_at(TAKEN, &[("AAA", 10)]);
    snap.commission_rate = pbl_account::money::Rate::parse("0.00015");
    snap.quotes.push(Quote {
        symbol: "BBB".into(),
        price_usd: d("100"),
        quote_at: Some(t(TAKEN)),
    });
    snap.prev_close.push(PrevClose {
        symbol: "BBB".into(),
        close_usd: d("100"),
    });
    let mut events = vec![
        genesis(),
        (
            "2000-01-03T14:10:00.000Z",
            Event::TargetProposed(TargetProposed {
                target: target.clone(),
                target_hash: hash.clone(),
                effective_at: t("2000-01-03T14:10:00.000Z"),
            }),
        ),
        (
            "2000-01-03T14:10:00.000Z",
            Event::TargetEffective(TargetRef { target_hash: hash }),
        ),
        (TAKEN, snapshot_event(&snap)),
        (TAKEN, ok_reconcile(&snap)),
    ];
    events.extend(more);
    (fold(&events), snap)
}

fn judge_plan_at(
    view: &LedgerView,
    snap: &Snapshot,
    makes_plans: bool,
    halt_codes: &[Code],
) -> PlanJudgment {
    let config = cfg();
    let mut n = 0;
    let mut new_id = || {
        n += 1;
        format!("PLAN{n}")
    };
    judge_plan(
        &PlanJudgmentInput {
            view,
            config: &config,
            snapshot: snap,
            facts: None,
            reread: &[],
            halt_codes,
            reconcile_deferred: false,
            makes_plans,
            now: t(TAKEN),
        },
        &mut new_id,
    )
}

fn plan_kinds(j: &PlanJudgment) -> Vec<String> {
    j.events.iter().map(|e| e.to_parts().unwrap().0).collect()
}

#[test]
fn p4_a_breach_proposes_a_plan_and_queues_the_plan_notice_after_it() {
    let (view, snap) = planning_world(vec![]);
    let j = judge_plan_at(&view, &snap, true, &[]);
    assert_eq!(
        plan_kinds(&j),
        ["PLAN_PROPOSED", "NOTIFY_SENT"],
        "{:?}",
        j.codes
    );
    assert_eq!(j.proposed, ["PLAN1"]);
    assert_eq!(j.notify, [Notify::PlanReady]);
    assert!(j.plan_hash.is_some());
}

#[test]
fn p11_the_same_plan_again_is_not_proposed_and_a_changed_one_supersedes_it() {
    let (view, snap) = planning_world(vec![]);
    let first = judge_plan_at(&view, &snap, true, &[]);
    let mut view = view;
    let head = view.head_seq;
    for (i, ev) in first.events.iter().enumerate() {
        view.apply(head + 1 + i as u64, t(TAKEN), ev);
    }
    let again = judge_plan_at(&view, &snap, true, &[]);
    assert_eq!(plan_kinds(&again), Vec::<String>::new(), "unchanged legs");
    assert!(again.proposed.is_empty());

    // more AAA: other legs, so the earlier plan is superseded before the new one is proposed
    let mut more = snap.clone();
    more.holdings[0].qty = 12;
    more.holdings[0].sellable_qty = 12;
    let changed = judge_plan_at(&view, &more, true, &[]);
    let k = plan_kinds(&changed);
    assert_eq!(k[0], "PLAN_STATE", "{k:?}");
    assert!(
        k.len() > 1 && k[1..].iter().all(|x| x == "PLAN_PROPOSED"),
        "{k:?}"
    );
    let Event::PlanState(s) = &changed.events[0] else {
        panic!()
    };
    assert_eq!(
        (s.plan_id.as_str(), s.state),
        ("PLAN1", PlanState::Superseded)
    );
    assert_eq!(changed.proposed.len(), k.len() - 1);
    assert!(changed.notify.is_empty(), "the breached set did not change");
}

#[test]
fn p11_while_a_plan_is_executing_a_breach_seen_again_proposes_nothing_and_supersedes_nothing() {
    let (view, snap) = planning_world(vec![]);
    let first = judge_plan_at(&view, &snap, true, &[]);
    assert_eq!(first.proposed, ["PLAN1"]);
    // every leg bound: the plan is executing
    let mut events = first.events.clone();
    events.push(plan_state("PLAN1", PlanState::Executing));
    let view = committed(view, TAKEN, &events);

    // more AAA: the breach is seen again with other legs, which would otherwise supersede the plan (see above)
    let mut more = snap.clone();
    more.holdings[0].qty = 12;
    more.holdings[0].sellable_qty = 12;
    let j = judge_plan_at(&view, &more, true, &[]);
    assert_eq!(plan_kinds(&j), Vec::<String>::new());
    assert!(j.proposed.is_empty());
    assert!(j.notify.is_empty());
    assert_eq!(j.codes, Vec::<Code>::new(), "no block code");
    // the plan is still computed for the check's record (P1)
    assert!(j.plan_hash.is_some());

    // once it has ended, the next check proposes again
    let view = committed(view, TAKEN, &[plan_state("PLAN1", PlanState::Done)]);
    let j = judge_plan_at(&view, &more, true, &[]);
    assert!(!j.proposed.is_empty(), "{:?}", j.codes);
}

#[test]
fn a_halt_in_force_blocks_the_plan_and_is_reported() {
    let (view, snap) = planning_world(vec![]);
    let j = judge_plan_at(&view, &snap, true, &[Code::LedgerWriteFailed]);
    assert!(j.events.is_empty());
    assert!(j.codes.contains(&Code::LedgerWriteFailed), "{:?}", j.codes);
}

#[test]
fn a_check_that_does_not_plan_reports_the_halts_in_force() {
    let (view, snap) = planning_world(vec![]);
    let j = judge_plan_at(&view, &snap, false, &[Code::PositionUnexplained]);
    assert!(j.events.is_empty());
    assert_eq!(j.codes, [Code::PositionUnexplained]);
    assert_eq!(judge_plan_at(&view, &snap, false, &[]).codes, []);
}

// ---- the target (T2) and the observation (P2)

#[test]
fn t2_a_pending_target_becomes_effective_at_its_time() {
    let target = half_half();
    let hash = canon::hex(&target.hash().unwrap());
    let view = fold(&[
        genesis(),
        (
            "2000-01-03T14:10:00.000Z",
            Event::TargetProposed(TargetProposed {
                target,
                target_hash: hash.clone(),
                effective_at: t("2000-01-03T15:00:00.000Z"),
            }),
        ),
    ]);
    assert_eq!(judge_target(&view, t("2000-01-03T14:59:59.999Z")), []);
    assert_eq!(
        judge_target(&view, t("2000-01-03T15:00:00.000Z")),
        [Event::TargetEffective(TargetRef { target_hash: hash })]
    );
    assert_eq!(judge_target(&fold(&[genesis()]), t(TAKEN)), []);
}

fn observation(stable: bool) -> Observation {
    let mut snapshot = snapshot_at(TAKEN, &[("AAA", 5)]);
    snapshot.session.cutoff_at = None;
    Observation {
        snapshot,
        reread: vec![],
        facts: None,
        open_at: None,
        holdings_stable: stable,
        date_header_seen: true,
    }
}

#[test]
fn p2_an_observation_whose_holdings_moved_while_it_was_read_is_not_used() {
    assert_eq!(
        judge_observation(&observation(false), &[("AAA".into(), 5)], &cfg()).unwrap_err(),
        Code::SnapshotInconsistent
    );
}

#[test]
fn p2_a_stable_observation_is_stamped_with_its_cutoff_and_hashed() {
    let obs = observation(true);
    let s = judge_observation(&obs, &[("AAA".into(), 5)], &cfg()).unwrap();
    assert_eq!(
        s.snapshot.session.cutoff_at,
        obs.snapshot.session.cutoff(&cfg())
    );
    assert!(s.snapshot.session.cutoff_at.is_some());
    assert_eq!(s.hash, hash_of(&s.snapshot));
    assert_eq!(s.record(), snapshot_event(&s.snapshot));
}

#[test]
fn p2_holdings_read_again_after_the_lists_must_equal_the_first_read() {
    let obs = observation(true);
    assert_eq!(
        judge_observation(&obs, &[("AAA".into(), 6)], &cfg()).unwrap_err(),
        Code::SnapshotInconsistent,
        "a fill landed between the reads"
    );
    assert_eq!(
        judge_observation(&obs, &[], &cfg()).unwrap_err(),
        Code::SnapshotInconsistent
    );
}

// ---- what a check reads (R4)

#[test]
fn r4_the_closed_list_window_starts_a_day_before_the_last_reconcile_and_ends_a_day_after_today_in_kst()
 {
    // reconciled on 2000-01-03 (New York); now is 2000-01-05 23:30 in Seoul
    let view = reconciled(&[("AAA", 5)], vec![]);
    let w = order_window(&view, &FillWaits::new(), t("2000-01-05T14:30:00.000Z"));
    assert_eq!(
        (w.from_kst.as_str(), w.to_kst.as_str()),
        ("2000-01-02", "2000-01-06")
    );
}

#[test]
fn r4_a_live_order_older_than_the_last_reconcile_widens_the_window_back_to_its_day() {
    let live = Event::ExternalOrder(ExternalOrder {
        order_id: "X1".into(),
        symbol: "AAA".into(),
        side: Side::Buy,
        qty: 2,
        filled_qty: 0,
        state: OrderState::Accepted,
        ordered_at: t("1999-12-30T15:00:00.000Z"),
    });
    let view = reconciled(&[("AAA", 5)], vec![("2000-01-03T14:40:00.000Z", live)]);
    assert_eq!(
        order_window(&view, &FillWaits::new(), t("2000-01-05T14:30:00.000Z")).from_kst,
        "1999-12-29"
    );
}

/// `X1` as an external order of 1999-12-30 in New York and 1999-12-31 in Seoul, closed with `filled` of 5 shares.
fn old_closed_order(filled: u64) -> Event {
    closed_order("X1", filled, "1999-12-30T15:00:00.000Z")
}

fn closed_order(id: &str, filled: u64, ordered_at: &str) -> Event {
    Event::ExternalOrder(ExternalOrder {
        order_id: id.into(),
        symbol: "AAA".into(),
        side: Side::Buy,
        qty: 5,
        filled_qty: filled,
        state: OrderState::ClosedPartial,
        ordered_at: t(ordered_at),
    })
}

fn window_from(view: &LedgerView) -> String {
    order_window(view, &FillWaits::new(), t("2000-01-05T14:30:00.000Z")).from_kst
}

#[test]
fn r4_an_order_whose_fill_is_not_in_the_baseline_widens_the_window_to_its_kst_day_and_no_further() {
    let mut view = reconciled(
        &[("AAA", 5)],
        vec![("2000-01-03T14:40:00.000Z", old_closed_order(2))],
    );
    assert_eq!(window_from(&view), "1999-12-31");

    // the next reconcile takes the fill into the baseline
    let snap = snapshot_at("2000-01-03T15:00:00.000Z", &[("AAA", 5)]);
    for ev in [snapshot_event(&snap), ok_reconcile(&snap)] {
        view.apply(view.head_seq + 1, t("2000-01-03T15:00:00.000Z"), &ev);
    }
    assert_eq!(window_from(&view), "2000-01-02");
}

/// The baseline has the fill, so the ledger alone does not hold the window open.
#[test]
fn r4_an_order_whose_fill_waits_widens_the_window_to_its_kst_day_until_the_wait_is_over() {
    let mut view = reconciled(
        &[("AAA", 5)],
        vec![("2000-01-03T14:40:00.000Z", old_closed_order(2))],
    );
    let at = t("2000-01-03T15:00:00.000Z");
    let snap = snapshot_at("2000-01-03T15:00:00.000Z", &[("AAA", 5)]);
    let reconcile = Event::Reconcile(ReconcileEvent {
        snapshot_hash: hash_of(&snap),
        ok: true,
        codes: vec![],
        positions: vec![],
        cash_delta_usd: Decimal::ZERO,
        unrecorded_fills: BTreeMap::from([("L8".to_string(), 2)]),
    });
    for ev in [snapshot_event(&snap), reconcile] {
        view.apply(view.head_seq + 1, at, &ev);
    }
    let window = |ids: &[&str]| {
        let wait = FillWait {
            since: at,
            began_for: ListedChange::NewFill,
            ambiguous: false,
        };
        let waits: FillWaits = ids
            .iter()
            .map(|id| (id.to_string(), BTreeMap::from([(2, wait)])))
            .collect();
        order_window(&view, &waits, t("2000-01-05T14:30:00.000Z")).from_kst
    };
    assert_eq!(window(&[]), "2000-01-02");
    assert_eq!(window(&["X1"]), "1999-12-31");
    // an order that only the first reconcile saw (L8): the ledger has no day for it, so as far back as that one read
    assert_eq!(window(&["X1", "L8"]), "1999-12-26");
    // one that the ledger has nothing of, because the write failed, must not open the window back to the start of the ledger
    assert_eq!(window(&["LOST"]), "2000-01-02");
}

#[test]
fn r4_the_window_starts_at_the_earliest_of_its_bounds() {
    let recorded = "2000-01-04T15:00:00.000Z";
    // a waiting order of today does not move the start past the day before the last reconcile
    let today = closed_order("X2", 2, "2000-01-04T14:40:00.000Z");
    let view = reconciled(&[("AAA", 5)], vec![(recorded, today.clone())]);
    assert_eq!(window_from(&view), "2000-01-02");

    // of several waiting orders the oldest counts, in whichever order they are recorded: the 29th and the 31st in Seoul
    let older = closed_order("X3", 2, "1999-12-28T15:00:00.000Z");
    for orders in [
        [old_closed_order(2), older.clone(), today.clone()],
        [today, older, old_closed_order(2)],
    ] {
        let orders = orders.into_iter().map(|e| (recorded, e)).collect();
        let view = reconciled(&[("AAA", 5)], orders);
        assert_eq!(window_from(&view), "1999-12-29");
    }
}

#[test]
fn r4_the_fill_of_a_mismatch_is_in_the_baseline_and_does_not_hold_the_window_open() {
    let mut view = reconciled(
        &[("AAA", 5)],
        vec![("2000-01-03T14:40:00.000Z", old_closed_order(2))],
    );
    let snap = snapshot_at("2000-01-03T15:00:00.000Z", &[("AAA", 6)]);
    let mismatch = Event::Reconcile(ReconcileEvent {
        snapshot_hash: hash_of(&snap),
        ok: false,
        codes: vec![Code::ReconcileMismatch],
        positions: vec![],
        cash_delta_usd: Decimal::ZERO,
        unrecorded_fills: BTreeMap::from([("X1".to_string(), 3)]),
    });
    for ev in [snapshot_event(&snap), mismatch] {
        view.apply(view.head_seq + 1, t("2000-01-03T15:00:00.000Z"), &ev);
    }
    assert_eq!(view.orders["X1"].tracked.filled_qty, 2, "not acked yet");
    assert_eq!(window_from(&view), "2000-01-02");
}

/// The ledger has no order time for an order matched to a plan (P13): it was placed on the plan's day.
#[test]
fn r4_a_matched_order_widens_the_window_to_the_day_of_its_plan() {
    // first recorded at 01:00 in Seoul on the 4th; the order itself may be from before midnight
    let recorded = "2000-01-03T16:00:00.000Z";
    let observed = |state, filled| {
        Event::OrderObserved(OrderObserved {
            order_id: "M1".into(),
            origin: Origin::Manual,
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 3,
            filled_qty: filled,
            state,
            avg_fill_price_usd: None,
            plan_id: Some("PL1".into()),
            leg_no: Some(1),
        })
    };
    let matched = Event::ManualMatched(pbl_account::event::ManualMatched {
        order_id: "M1".into(),
        plan_id: "PL1".into(),
        leg_no: 1,
    });
    let plan = Event::PlanProposed(Box::new(PlanProposed {
        plan: plan_with_leg("PL1", "AAA", 3, "100"),
    }));
    let later = "2000-01-06T15:00:00.000Z";
    let snap = snapshot_at(later, &[("AAA", 5)]);
    let view = reconciled(
        &[("AAA", 5)],
        vec![
            ("2000-01-03T14:40:00.000Z", plan),
            (recorded, observed(OrderState::Accepted, 0)),
            (recorded, matched),
            (later, snapshot_event(&snap)),
            (later, ok_reconcile(&snap)),
            (later, observed(OrderState::Filled, 3)),
        ],
    );
    let w = order_window(&view, &FillWaits::new(), t("2000-01-06T15:10:00.000Z"));
    assert_eq!(w.from_kst, "2000-01-03");
}

#[test]
fn r4_before_any_reconcile_the_window_covers_the_week_before_the_creation_day() {
    // created on 2000-01-03: seven days, and one for the New York trading days
    let view = fold(&[genesis()]);
    let w = order_window(&view, &FillWaits::new(), t(TAKEN));
    assert_eq!(
        (w.from_kst.as_str(), w.to_kst.as_str()),
        ("1999-12-26", "2000-01-04")
    );
}

#[test]
fn h3_reads_stop_for_a_halt_that_stops_reads_and_otherwise_read_the_target_symbols() {
    let (view, _) = planning_world(vec![]);
    let reads = judge_reads(&view, &[], &FillWaits::new(), t(TAKEN));
    assert!(!reads.stopped);
    assert_eq!(reads.symbols, ["AAA", "BBB"]);
    assert_eq!(
        reads.window,
        order_window(&view, &FillWaits::new(), t(TAKEN))
    );
    assert!(judge_reads(&view, &[Code::AuthInvalid], &FillWaits::new(), t(TAKEN)).stopped);
    assert!(judge_reads(&view, &[Code::IpNotAllowed], &FillWaits::new(), t(TAKEN)).stopped);
    assert!(
        !judge_reads(
            &view,
            &[Code::PositionUnexplained],
            &FillWaits::new(),
            t(TAKEN)
        )
        .stopped
    );
    assert!(
        judge_reads(&fold(&[genesis()]), &[], &FillWaits::new(), t(TAKEN))
            .symbols
            .is_empty()
    );
}

// ---- a read that failed (H1, H3, H6)

#[test]
fn h1_a_read_failure_that_halts_writes_the_halt_with_its_notice_once() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let j = judge_read_failure(&view, &[], ReadFail::Halt(Code::AuthInvalid), t(TAKEN));
    assert_eq!(
        j.events,
        [
            Event::Halt(Halt {
                codes: vec![Code::AuthInvalid],
                by: HaltBy::System,
                order_ids: None,
            }),
            Event::NotifySent(NotifySent {
                k: Notify::Attention.key().to_string()
            }),
        ]
    );
    assert_eq!(j.notify, [Notify::Attention]);
    assert_eq!(j.halted_by_check, [Code::AuthInvalid]);
    assert!(j.codes.is_empty());

    // already in force: not written twice, still reported
    let again = judge_read_failure(
        &view,
        &[Code::AuthInvalid],
        ReadFail::Halt(Code::AuthInvalid),
        t(TAKEN),
    );
    assert!(again.events.is_empty() && again.notify.is_empty());
    assert_eq!(again.halted_by_check, [Code::AuthInvalid]);
}

#[test]
fn a_deferred_read_failure_is_a_check_with_its_code_and_an_unclassified_answer_is_also_an_error() {
    let view = reconciled(&[("AAA", 5)], vec![]);
    let check = |code| {
        Event::Check(CheckEvent {
            codes: vec![code],
            plan_hash: None,
            forced_plan_hash: None,
        })
    };
    let j = judge_read_failure(&view, &[], ReadFail::Defer(Code::RateLimited), t(TAKEN));
    assert_eq!(j.events, [check(Code::RateLimited)]);
    assert_eq!(j.codes, [Code::RateLimited]);
    let j = judge_read_failure(
        &view,
        &[],
        ReadFail::Defer(Code::UnclassifiedResponse),
        t(TAKEN),
    );
    assert_eq!(
        j.events,
        [
            Event::Error(ErrorEvent {
                code: Code::UnclassifiedResponse
            }),
            check(Code::UnclassifiedResponse)
        ]
    );
    assert!(j.notify.is_empty() && j.halted_by_check.is_empty());
}

#[test]
fn a_checks_record_carries_each_code_once_in_order() {
    let c = check_record(
        &[Code::StaleQuote, Code::ReconcileStale, Code::StaleQuote],
        Some("p".into()),
        None,
    );
    let mut want = vec![Code::StaleQuote, Code::ReconcileStale];
    want.sort();
    assert_eq!(c.codes, want);
    assert_eq!(c.plan_hash.as_deref(), Some("p"));
}

// ---- more of the plan phase

#[test]
fn the_forced_plan_is_computed_without_a_breach_and_proposes_nothing() {
    let (view, mut snap) = planning_world(vec![]);
    // 27 AAA and 23 BBB: 54% and 46%, inside the band but off the target, so a full restore has trades
    snap.holdings.push(Holding {
        symbol: "BBB".into(),
        qty: 23,
        sellable_qty: 23,
        avg_price_usd: None,
    });
    snap.holdings[0].qty = 27;
    snap.holdings[0].sellable_qty = 27;
    snap.cash.usd_buying_power = Decimal::ZERO;
    let j = judge_plan_at(&view, &snap, true, &[]);
    assert!(j.events.is_empty(), "{:?}", plan_kinds(&j));
    assert!(j.plan_hash.is_none());
    assert!(j.forced_plan_hash.is_some(), "{:?}", j.codes);
}

#[test]
fn p4_with_nothing_due_money_waiting_in_the_account_is_a_contribution_plan() {
    let (view, mut snap) = planning_world(vec![]);
    snap.holdings.push(Holding {
        symbol: "BBB".into(),
        qty: 5,
        sellable_qty: 5,
        avg_price_usd: None,
    });
    snap.holdings[0].qty = 5;
    snap.holdings[0].sellable_qty = 5;
    snap.cash.usd_buying_power = d("1000");
    let j = judge_plan_at(&view, &snap, true, &[]);
    assert_eq!(
        plan_kinds(&j),
        ["PLAN_PROPOSED", "NOTIFY_SENT"],
        "{:?}",
        j.codes
    );
    let Event::PlanProposed(p) = &j.events[0] else {
        panic!()
    };
    assert_eq!(p.plan.reason, Reason::Contribution);
}

/// Issue #190: such a target is blocked for what it holds, also when the broker did not say what kind of day it is.
#[test]
fn p2_a_recorded_target_with_a_korean_symbol_says_so_without_the_day_facts() {
    let mut target = half_half();
    target.assets[0].symbol = "005930".into();
    target.rule = Rule::Calendar {
        period: pbl_account::target::Period::Monthly,
    };
    let hash = canon::hex(&target.hash().unwrap());
    let at = "2000-01-03T14:35:00.000Z";
    let (view, snap) = planning_world(vec![
        (
            at,
            Event::TargetProposed(TargetProposed {
                target,
                target_hash: hash.clone(),
                effective_at: t(at),
            }),
        ),
        (at, Event::TargetEffective(TargetRef { target_hash: hash })),
    ]);
    let j = judge_plan_at(&view, &snap, true, &[]);
    assert_eq!(j.codes, [Code::ConfigInvalid]);
    assert!(j.events.is_empty() && j.halted_by_check.is_empty());
    let j = judge_plan_at(&view, &snap, true, &[Code::OwnerHalt]);
    assert_eq!(j.codes, [Code::OwnerHalt]);
}
