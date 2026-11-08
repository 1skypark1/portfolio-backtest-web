//! The reconcile judgment as a value function (section 8.5 R2-R9, 8.11 L3, L8): a ledger state built by folding events, an
//! observation and the order lists go in; the ordered event list and the report facts come out. No fake broker server, no
//! temporary ledger and no token lock.

use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::config::{Caps, Config};
use pbl_account::event::{
    Event, ExternalOrder, FillObserved, Genesis, NotifySent, OrderObserved, PlanProposed,
    ReconcileEvent, SnapshotEvent,
};
use pbl_account::money::Decimal;
use pbl_account::order::{ListKind, OrderState, Origin};
use pbl_account::plan::{Leg, OrderType, Plan, Reason, TimeInForce, Variant};
use pbl_account::reconcile::BrokerOrder;
use pbl_account::snapshot::{
    Cash, Holding, PrevClose, Quote, Session, SessionState, Side, Snapshot,
};
use pbl_account::time::{Millis, TradingDate};
use pbl_gateway::broker::{FillInfo, OrderLists};
use pbl_gateway::judgment::{ReconcileJudgment, ReconcileJudgmentInput, judge_reconcile};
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
    since: BTreeMap<String, Millis>,
}

impl Run {
    fn new(view: LedgerView, held: &[(&str, u64)], now: &str) -> Run {
        Run {
            view,
            snap: snapshot_at(now, held),
            lists: OrderLists::default(),
            now: t(now),
            since: BTreeMap::new(),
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
            unexplained_since: &self.since,
        })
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
    assert_eq!(j.unexplained_since["AAA"], run.now);

    // still inside listGraceSec (120 s): the wait is kept, from the first sighting
    let first_seen = run.now;
    run.since = j.unexplained_since;
    run.now = t("2000-01-03T15:01:59.000Z");
    let j = run.judge();
    assert!(j.deferred);
    assert_eq!(j.unexplained_since["AAA"], first_seen);

    // the grace has passed: the change is POSITION_UNEXPLAINED and the reconcile is written
    run.now = t("2000-01-03T15:02:00.000Z");
    let j = run.judge();
    assert!(!j.deferred);
    assert_eq!(j.reconcile_ok, Some(false));
    let Event::Reconcile(r) = &j.events[0] else {
        panic!()
    };
    assert_eq!(r.codes, [Code::PositionUnexplained]);
    assert_eq!(j.unexplained_since["AAA"], first_seen);

    // once the lists explain it (or it reverses) the wait starts over the next time
    run.snap = snapshot_at("2000-01-03T15:03:00.000Z", &[("AAA", 5)]);
    run.since = j.unexplained_since;
    run.now = t("2000-01-03T15:03:00.000Z");
    let j = run.judge();
    assert!(j.unexplained_since.is_empty());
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
        &[("AAA", 7)],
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
            filled_day: Some(day("2000-01-04")),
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
    assert_eq!(a.unexplained_since, b.unexplained_since);
}
