//! A judgment with several events (a manual match) is committed by the check as one ledger transaction (section 8.11 L3, X6):
//! all of it or none of it, and the live fold is what a restart folds. The judgment runs on the real `Core`'s view; the commit
//! is the one the check loop makes.

mod common;

use common::{T0, create_ledger, tempdir};
use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::config::{Caps, Config};
use pbl_account::event::{Event, PlanProposed, ReconcileEvent, SnapshotEvent};
use pbl_account::money::Decimal;
use pbl_account::order::ListKind;
use pbl_account::plan::{Leg, OrderType, Plan, Reason, TimeInForce, Variant};
use pbl_account::reconcile::BrokerOrder;
use pbl_account::snapshot::{
    Cash, Holding, PrevClose, Quote, Session, SessionState, Side, Snapshot,
};
use pbl_account::time::Millis;
use pbl_gateway::broker::{FillInfo, OrderLists};
use pbl_gateway::core::{CommitError, Core, Rejection};
use pbl_gateway::judgment::{ReconcileJudgmentInput, closes_to_ask, judge_reconcile};
use pbl_gateway::nytime;
use std::collections::BTreeMap;

fn d(s: &str) -> Decimal {
    Decimal::parse(s).unwrap()
}

fn snapshot(at: i64, qty: u64) -> Snapshot {
    let taken = Millis(at);
    let parts = ["holdings", "cash", "orders", "quotes"]
        .iter()
        .map(|p| (p.to_string(), taken))
        .collect::<BTreeMap<_, _>>();
    Snapshot {
        taken_at: taken,
        trading_date: nytime::ny_date(Millis(T0)),
        session: Session {
            state: SessionState::Open,
            close_at: Some(Millis(T0 + 5 * 3_600_000)),
            cutoff_at: Some(Millis(T0 + 4 * 3_600_000)),
        },
        holdings: vec![Holding {
            symbol: "AAA".into(),
            qty,
            sellable_qty: qty,
            avg_price_usd: None,
        }],
        cash: Cash {
            usd_buying_power: d("1000"),
            krw_buying_power: Decimal::ZERO,
        },
        open_orders: vec![],
        quotes: vec![Quote {
            symbol: "AAA".into(),
            price_usd: d("100"),
            quote_at: Some(taken),
        }],
        prev_close: vec![PrevClose {
            symbol: "AAA".into(),
            close_usd: d("100"),
        }],
        fx_usd_krw: d("1380.5"),
        commission_rate: None,
        parts,
    }
}

fn snapshot_event(s: &Snapshot) -> (String, Event) {
    let hash = canon::hex(&s.hash().unwrap());
    (
        hash.clone(),
        Event::Snapshot(Box::new(SnapshotEvent {
            snapshot_hash: hash,
            snapshot: s.clone(),
        })),
    )
}

fn plan(snapshot_hash: &str) -> Plan {
    Plan {
        rule_version: "1".into(),
        plan_id: "PL1".into(),
        target_hash: "t".repeat(64),
        snapshot_hash: snapshot_hash.into(),
        holdings_hash: "h".repeat(64),
        reason: Reason::Calendar,
        variant: Variant::Full,
        funded: true,
        short_usd: Decimal::ZERO,
        legs: vec![Leg {
            leg_no: 1,
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 3,
            order_type: OrderType::Limit,
            time_in_force: TimeInForce::Cls,
            limit_price_usd: d("101"),
            ref_price_usd: d("100"),
            ref_price_at: Millis(T0),
            est_notional_usd: d("303"),
            est_fee_usd: Decimal::ZERO,
        }],
        caps: Caps {
            max_legs: None,
            max_notional_usd: None,
        },
        cutoff_at: Millis(T0 + 4 * 3_600_000),
        created_at: Millis(T0),
        plan_hash: "p".repeat(64),
    }
}

/// A ledger that has a plan with one leg and an OK reconcile, then a check at `T0 + 120 s` that finds a manual order that
/// fits the leg. Returns the core and the judgment's event list.
fn world(tag: &str) -> (Core, Vec<Event>) {
    let dir = tempdir(tag);
    create_ledger(&dir, T0);
    let mut core = Core::open(&dir).unwrap();
    let base = snapshot(T0 + 60_000, 5);
    let (base_hash, base_event) = snapshot_event(&base);
    core.commit_all(
        Millis(T0 + 60_000),
        &[
            base_event,
            Event::Reconcile(ReconcileEvent {
                snapshot_hash: base_hash.clone(),
                ok: true,
                codes: vec![],
                positions: vec![],
                cash_delta_usd: Decimal::ZERO,
                unrecorded_fills: BTreeMap::new(),
            }),
            Event::PlanProposed(Box::new(PlanProposed {
                plan: plan(&base_hash),
            })),
        ],
    )
    .unwrap();

    let now = Millis(T0 + 120_000);
    let snap = snapshot(now.0, 8);
    let (hash, event) = snapshot_event(&snap);
    core.commit(now, &event).unwrap();
    let lists = OrderLists {
        orders: vec![BrokerOrder {
            order_id: "M1".into(),
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 3,
            filled_qty: 3,
            list: ListKind::Closed,
            limit_price_usd: None,
            ordered_at: Millis(T0 + 90_000),
            trading_date: nytime::ny_date(Millis(T0)),
        }],
        fills: BTreeMap::from([(
            "M1".to_string(),
            FillInfo {
                avg_price: Some(d("100.5")),
                ..FillInfo::default()
            },
        )]),
        ..OrderLists::default()
    };
    let config = Config::default();
    let judged = judge_reconcile(&ReconcileJudgmentInput {
        view: &core.view,
        config: &config,
        snapshot: &snap,
        snapshot_hash: &hash,
        lists: &lists,
        now,
        unexplained_waits: &BTreeMap::new(),
        late_orders: &BTreeMap::new(),
        fill_waits: &BTreeMap::new(),
    });
    let kinds: Vec<_> = judged.events.iter().map(|e| e.kind()).collect();
    assert_eq!(
        kinds,
        [
            "FILL_OBSERVED",
            "ORDER_OBSERVED",
            "MANUAL_MATCHED",
            "RECONCILE"
        ]
    );
    (core, judged.events)
}

#[test]
fn a_manual_match_judgment_is_committed_whole_and_a_restart_folds_the_same_state() {
    let (mut core, events) = world("jc-whole");
    let before = core.tip().0;
    let now = Millis(T0 + 120_000);
    let seqs = core.commit_all(now, &events).unwrap();
    assert_eq!(seqs, (before + 1..=before + 4).collect::<Vec<_>>());
    assert!(
        core.view.matched_legs.contains(&("PL1".to_string(), 1)),
        "the match is in force"
    );
    assert_eq!(core.view.order_fills["M1"], 3);
    let (dir, live_head) = (core.dir().to_path_buf(), core.view.head_seq);
    drop(core);
    let reopened = Core::open(&dir).unwrap();
    assert_eq!(reopened.view.head_seq, live_head);
    assert!(reopened.view.matched_legs.contains(&("PL1".to_string(), 1)));
    assert_eq!(reopened.view.order_fills["M1"], 3);
    assert_eq!(reopened.view.fills.len(), 1);
}

#[test]
fn a_manual_match_judgment_the_ledger_refuses_leaves_nothing_of_it() {
    let (mut core, events) = world("jc-none");
    let (tip, head) = (core.tip(), core.view.head_seq);
    // a time the ledger cannot hold is refused before any row is written
    let e = core
        .commit_all(Millis(253_402_300_800_000), &events)
        .unwrap_err();
    assert!(
        e == CommitError::Rejected(Rejection::Ledger(Code::LedgerWriteFailed)),
        "{e:?}"
    );
    assert_eq!(core.tip(), tip);
    assert_eq!(core.view.head_seq, head);
    assert!(core.view.matched_legs.is_empty(), "no half of the match");
    assert!(core.view.orders.is_empty());
    assert!(core.view.fills.is_empty());
    assert_eq!(core.memory_halt_codes(), vec![Code::LedgerWriteFailed]);
    let dir = core.dir().to_path_buf();
    drop(core);
    let reopened = Core::open(&dir).unwrap();
    assert!(reopened.view.matched_legs.is_empty());
    assert!(reopened.view.orders.is_empty());
}

/// What a restart must fold the same as the live check did: the fill rows (with the close added later), the fill quantities,
/// the rows a replay would count as differences, and the reconcile in force.
#[derive(Debug, PartialEq)]
struct FillState {
    head_seq: u64,
    fills: Vec<(u64, pbl_account::event::FillObserved)>,
    order_fills: BTreeMap<String, u64>,
    fill_conflicts: u32,
    last_reconcile: Option<(Millis, bool)>,
}

fn fill_state(core: &Core) -> FillState {
    let v = &core.view;
    FillState {
        head_seq: v.head_seq,
        fills: v.fills.iter().map(|f| (f.seq, f.event.clone())).collect(),
        order_fills: (*v.order_fills).clone(),
        fill_conflicts: v.fill_conflicts,
        last_reconcile: v.last_reconcile.as_ref().map(|r| (r.at, r.ok)),
    }
}

#[test]
fn r8_a_fill_row_and_its_later_close_fold_the_same_live_and_after_a_restart() {
    let dir = tempdir("jc-r8");
    create_ledger(&dir, T0);
    let mut core = Core::open(&dir).unwrap();
    let base = snapshot(T0 + 60_000, 5);
    let (base_hash, base_event) = snapshot_event(&base);
    core.commit_all(
        Millis(T0 + 60_000),
        &[
            base_event,
            Event::Reconcile(ReconcileEvent {
                snapshot_hash: base_hash,
                ok: true,
                codes: vec![],
                positions: vec![],
                cash_delta_usd: Decimal::ZERO,
                unrecorded_fills: BTreeMap::new(),
            }),
        ],
    )
    .unwrap();
    let config = Config::default();
    let lists = || OrderLists {
        orders: vec![BrokerOrder {
            order_id: "X1".into(),
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 2,
            filled_qty: 2,
            list: ListKind::Closed,
            limit_price_usd: None,
            ordered_at: Millis(T0 + 90_000),
            trading_date: nytime::ny_date(Millis(T0)),
        }],
        fills: BTreeMap::from([(
            "X1".to_string(),
            FillInfo {
                avg_price: Some(d("101")),
                ..FillInfo::default()
            },
        )]),
        ..OrderLists::default()
    };
    // one check: read, judge, commit the list (what the check loop does)
    let check = |core: &mut Core, at: i64, closes| {
        let now = Millis(at);
        let snap = snapshot(at, 7);
        let (hash, event) = snapshot_event(&snap);
        core.commit(now, &event).unwrap();
        let mut lists = lists();
        lists.closes = closes_to_ask(&core.view, &snap, &lists, now).read(|_| closes);
        let judged = judge_reconcile(&ReconcileJudgmentInput {
            view: &core.view,
            config: &config,
            snapshot: &snap,
            snapshot_hash: &hash,
            lists: &lists,
            now,
            unexplained_waits: &BTreeMap::new(),
            late_orders: &BTreeMap::new(),
            fill_waits: &BTreeMap::new(),
        });
        core.commit_all(now, &judged.events).unwrap();
        judged
            .events
            .iter()
            .map(|e| e.kind().to_string())
            .collect::<Vec<_>>()
    };
    let day = nytime::ny_date(Millis(T0));
    let closes = || BTreeMap::from([(("AAA".to_string(), day), d("100"))]);

    // during the day: the fill row without a close (the candle of today is not a close yet)
    let kinds = check(&mut core, T0 + 120_000, closes());
    assert_eq!(kinds, ["FILL_OBSERVED", "EXTERNAL_ORDER", "RECONCILE"]);
    // after the close: the same fill again with the close difference
    let kinds = check(&mut core, T0 + 5 * 3_600_000 + 1_800_000, closes());
    assert_eq!(kinds, ["RECONCILE", "FILL_OBSERVED"]);
    let live = fill_state(&core);
    assert_eq!(live.fills.len(), 1, "one fill, counted once");
    assert_eq!(live.fills[0].1.diff_vs_close_bp, Some(100));
    assert_eq!(live.fill_conflicts, 0);

    drop(core);
    let reopened = Core::open(&dir).unwrap();
    assert_eq!(fill_state(&reopened), live);
}
