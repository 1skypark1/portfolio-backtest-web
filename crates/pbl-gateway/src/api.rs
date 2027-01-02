//! The response bodies of section 8.12. Each one is built field by field from the ledger view (W1): nothing from the broker
//! passes through, and no order id, account number, token or file path is ever put in (W2).

use crate::engine::Gateway;
use crate::schedule::SchedState;
use crate::view::{LedgerView, PlanRec, snapshot_total};
use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::event::{Event, HaltBy};
use pbl_account::money::Decimal;
use pbl_account::plan::{
    GateContext, Outcome, Plan, PlanInput, Reason, ReconcileMark, Variant, make_plan,
};
use pbl_account::plan_state::PlanState;
use pbl_account::snapshot::{Side, Snapshot, is_won_symbol};
use pbl_account::target::Target;
use pbl_account::time::Millis;
use serde_json::{Value, json};

fn ts(m: Millis) -> String {
    m.to_string()
}

fn money(d: Decimal) -> String {
    d.to_string_min2()
}

/// A percentage for the screen, two decimals. The only place a float appears, and never in a money decision.
fn pct(numer: i128, denom: i128) -> f64 {
    if denom <= 0 {
        return 0.0;
    }
    ((numer * 10_000 / denom) as f64) / 100.0
}

fn bp_pct(bp: u32) -> f64 {
    f64::from(bp) / 100.0
}

fn halted_by(by: HaltBy) -> &'static str {
    match by {
        HaltBy::OwnerPhone => "owner-phone",
        HaltBy::OwnerMac => "owner-mac",
        HaltBy::System => "system",
    }
}

pub fn status(gw: &Gateway) -> Value {
    let now = gw.clock.now();
    let cfg = gw.config();
    let next = gw.sched.lock().unwrap().next(now, &gw.timing(&cfg)).0;
    let core = gw.core.lock().unwrap();
    let v = &core.view;
    let codes: Vec<&'static str> = core.all_halt_codes().iter().map(|c| c.as_str()).collect();
    let last_halt = v.halt.last_halt();
    let quote_age = v.last_snapshot.as_ref().and_then(|(_, s, _)| {
        s.quotes
            .iter()
            .filter_map(|q| q.quote_at)
            .max()
            .map(|at| (now.0 - at.0).max(0) / 1000)
    });
    let (head_seq, head_hash) = core.tip();
    let chain_ok = !core
        .all_halt_codes()
        .iter()
        .any(|c| matches!(c, Code::LedgerChainBroken | Code::LedgerAnchorMismatch));
    json!({
        "mode": "readOnly",
        "liveOrders": v.last_snapshot.as_ref().map_or(0, |(_, s, _)| s.open_orders.len()),
        "halted": core.is_halted(),
        "haltCodes": codes,
        "haltedAt": last_halt.map(|h| ts(h.at)),
        "haltedBy": last_halt.map(|h| halted_by(h.by)),
        "lastSnapshotAt": v.last_snapshot.as_ref().map(|(_, _, at)| ts(*at)),
        "quoteAgeSec": quote_age,
        "nextCheckAt": ts(next),
        "ledger": {
            "chainOk": chain_ok,
            "headSeq": head_seq,
            "headHashPrefix": canon::prefix8(&head_hash),
            "lastReconcileAt": v.last_reconcile.as_ref().map(|r| ts(r.at)),
            "reconcileOk": v.last_reconcile.as_ref().map(|r| r.ok),
        },
        "targetPending": v.pending.as_ref().map(|p| json!({"effectiveAt": ts(p.effective_at)})),
    })
}

/// Weights are judged against the value of the target holdings at the current quote (no cash), as the planner does.
pub fn account(gw: &Gateway) -> Value {
    let now = gw.clock.now();
    let cfg = gw.config();
    let timing = gw.timing(&cfg);
    let (sched_date, sched_open, failing_since) = {
        let sched = gw.sched.lock().unwrap();
        (sched.date, sched.open, sched.failing_since)
    };
    let core = gw.core.lock().unwrap();
    let v = &core.view;
    let target = v.effective_target();
    // Whether `band` below is a verdict: a rule without a band judges no weight, whatever limits are written on its assets.
    let band_rule = target.is_some_and(|t| t.rule.band_bp().is_some());
    let Some((_, snap, _)) = v.last_snapshot.as_ref() else {
        return json!({
            "asOf": Value::Null, "stale": true, "totalUsd": "0.00", "totalKrw": "0.00", "fxUsdKrw": "0.00",
            "cashUsd": "0.00", "cashKrw": "0.00", "bandRule": band_rule, "positions": [], "curve": []
        });
    };
    let total = snapshot_total(snap).unwrap_or(Decimal::ZERO);
    let fx = snap.fx_usd_krw.micros();
    let total_krw = total.micros() * fx / 1_000_000;
    let value_of = |symbol: &str, qty: u64| snap.value_usd(symbol, qty).unwrap_or(Decimal::ZERO);
    let target_value: i128 = target.map_or(0, |t| {
        t.assets
            .iter()
            .map(|a| {
                let qty = snap.holding(&a.symbol).map_or(0, |h| h.qty);
                value_of(&a.symbol, qty).micros()
            })
            .sum()
    });
    let mut positions = Vec::new();
    for h in &snap.holdings {
        let known = snap.value_usd(&h.symbol, h.qty);
        let value = known.unwrap_or(Decimal::ZERO);
        let val = value.micros();
        // a holding of unknown value shows no price either
        let price = known.map_or(Decimal::ZERO, |_| value_of(&h.symbol, 1));
        let asset = target.and_then(|t| t.index_of(&h.symbol).map(|i| (t, i)));
        let (weight, tpct, lo, up, band) = match asset {
            Some((t, i)) => {
                let a = &t.assets[i];
                let band_bp = t.rule.band_bp().unwrap_or(0);
                let lower = a.lower_bp.unwrap_or(a.weight_bp.saturating_sub(band_bp));
                let upper = a.upper_bp.unwrap_or(a.weight_bp + band_bp);
                let label = if t.breached_one(i, val, target_value) {
                    if val * 10_000 > i128::from(a.weight_bp) * target_value {
                        "above"
                    } else {
                        "below"
                    }
                } else {
                    "inside"
                };
                (
                    pct(val, target_value),
                    bp_pct(a.weight_bp),
                    bp_pct(lower),
                    bp_pct(upper),
                    label,
                )
            }
            None => (0.0, 0.0, 0.0, 0.0, "untracked"),
        };
        positions.push(json!({
            "symbol": h.symbol, "qty": h.qty, "priceUsd": money(price),
            "valueUsd": money(value),
            "weightPct": weight, "targetPct": tpct, "lowerPct": lo, "upperPct": up, "band": band,
        }));
    }
    // target assets that are not held yet still show, at zero
    if let Some(t) = target {
        for (i, a) in t.assets.iter().enumerate() {
            if snap.holding(&a.symbol).is_none() {
                let band_bp = t.rule.band_bp().unwrap_or(0);
                let price = value_of(&a.symbol, 1);
                positions.push(json!({
                    "symbol": a.symbol, "qty": 0, "priceUsd": money(price), "valueUsd": "0.00",
                    "weightPct": 0.0, "targetPct": bp_pct(a.weight_bp),
                    "lowerPct": bp_pct(a.lower_bp.unwrap_or(a.weight_bp.saturating_sub(band_bp))),
                    "upperPct": bp_pct(a.upper_bp.unwrap_or(a.weight_bp + band_bp)),
                    "band": if t.breached_one(i, 0, target_value) { "below" } else { "inside" },
                }));
            }
        }
    }
    // Old is an observation whose next look is owed and still missing one check interval later, not one that waits for the open.
    // A look that fails before that (the one at the start) is missing from its first failure on; one that stored this very
    // observation and did not complete is not.
    let open = sched_open.filter(|_| sched_date == Some(snap.trading_date));
    let owed = SchedState::owed_after(
        snap.taken_at,
        snap.trading_date,
        open,
        snap.session.close_at,
        &timing,
    );
    let owed = failing_since
        .filter(|f| *f > snap.taken_at)
        .map_or(owed, |f| f.min(owed));
    let grace = i64::from(timing.interval_min) * 60_000;
    let curve: Vec<Value> = v
        .curve
        .iter()
        .map(|(d, t)| json!({"date": d.to_string(), "totalUsd": money(*t)}))
        .collect();
    json!({
        "asOf": ts(snap.taken_at),
        "stale": now.0 > owed.0 + grace,
        "totalUsd": money(total),
        "totalKrw": money(Decimal::from_micros(total_krw).unwrap_or(Decimal::ZERO)),
        "fxUsdKrw": money(snap.fx_usd_krw),
        "cashUsd": money(snap.cash.usd_buying_power),
        "cashKrw": money(snap.cash.krw_buying_power),
        "bandRule": band_rule,
        "positions": positions,
        "curve": curve,
    })
}

fn variant_str(v: Variant) -> &'static str {
    match v {
        Variant::Full => "full",
        Variant::SellsOnly => "sellsOnly",
        Variant::BuysOnly => "buysOnly",
    }
}

fn reason_str(r: Reason) -> &'static str {
    match r {
        Reason::Band => "band",
        Reason::Calendar => "calendar",
        Reason::Contribution => "contribution",
    }
}

fn state_str(s: PlanState) -> String {
    serde_json::to_value(s)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default()
}

/// The plan the screen shows: the newest executing one, of any day and any variant (while it is there no new plan is made,
/// P11); else the newest open one of today that is not a `sellsOnly`, else today's newest skipped or done one that is not, else
/// today's newest skipped or done `sellsOnly`.
fn current_plan(v: &LedgerView) -> Option<&PlanRec> {
    if let Some(p) = v
        .plans
        .values()
        .filter(|p| p.state == PlanState::Executing)
        .max_by_key(|p| p.proposed_seq)
    {
        return Some(p);
    }
    let today = v.last_snapshot.as_ref().map(|(_, s, _)| s.trading_date)?;
    let pick = |states: &[PlanState], sells_only: bool| {
        v.plans
            .values()
            .filter(|p| p.trading_date == today && states.contains(&p.state))
            .filter(|p| (p.plan.variant == Variant::SellsOnly) == sells_only)
            .max_by_key(|p| p.proposed_seq)
    };
    // the unfunded `full` or the `buysOnly`/`full` plan leads; a `sellsOnly` alternative is listed under it. A `sellsOnly` is
    // shown on its own only when nothing else is: the day the unfunded `full` expired unbound and the `sellsOnly` was done (P13)
    let ended = [PlanState::Skipped, PlanState::Done];
    pick(&[PlanState::Proposed], false)
        .or_else(|| pick(&ended, false))
        .or_else(|| pick(&ended, true))
}

/// The leg of `plan` that binding counts for the screen's `match` (section 8.5 P11, P13): the leg itself for a funded plan.
/// Nothing is bound to an unfunded plan, so its buy has none, and its sell shows the same leg (symbol, side, quantity) of the
/// `sellsOnly` proposed from the same observation, where the owner's sell is bound, unless that `sellsOnly` was skipped.
fn bound_leg(
    v: &LedgerView,
    plan: &pbl_account::plan::Plan,
    l: &pbl_account::plan::Leg,
) -> Option<(String, u32)> {
    if plan.funded {
        return Some((plan.plan_id.clone(), l.leg_no));
    }
    if l.side != Side::Sell {
        return None;
    }
    v.plans
        .values()
        .filter(|p| {
            p.plan.variant == Variant::SellsOnly
                && p.plan.snapshot_hash == plan.snapshot_hash
                && p.plan.reason == plan.reason
                // a skipped `sellsOnly` takes no binding, so the sell is compared with nothing (P12, P13)
                && p.state != PlanState::Skipped
        })
        .find_map(|p| {
            p.plan
                .legs
                .iter()
                .find(|s| s.symbol == l.symbol && s.side == l.side && s.qty == l.qty)
                .map(|s| (p.plan.plan_id.clone(), s.leg_no))
        })
}

/// Section 8.5 P11: the owner placed `o` for the leg `l` of `rec`, with another quantity. It is of the leg's symbol and side,
/// bound to no plan, placed on the plan's trading day from its `createdAt` up to its cutoff, and it is live or bought or sold
/// something: one that ended without a fill leaves the leg to place. The broker's order time decides, however late the lists showed the
/// order; an order whose time the ledger lacks is not compared.
fn placed_differently(
    v: &LedgerView,
    rec: &PlanRec,
    l: &pbl_account::plan::Leg,
    o: &crate::view::OrderRec,
) -> bool {
    let plan = &rec.plan;
    let in_time = o.ordered_at.is_some_and(|at| {
        crate::nytime::ny_date(at) == rec.trading_date
            && plan.created_at <= at
            && at < plan.cutoff_at
    });
    // an order the owner accepted as gone (`ABSENT`, O10) has no fill of its own, but the lists may have shown one
    let filled = o.tracked.filled_qty > 0 || v.order_fills.get(&o.order_id).is_some_and(|q| *q > 0);
    o.origin == pbl_account::order::Origin::External
        && o.symbol == l.symbol
        && o.side == l.side
        && o.qty != l.qty
        && in_time
        && (filled || !o.tracked.state.is_terminal())
}

pub fn plans_current(gw: &Gateway) -> Value {
    let cfg = gw.config();
    let core = gw.core.lock().unwrap();
    let v = &core.view;
    let Some(rec) = current_plan(v) else {
        return json!({"plan": Value::Null});
    };
    let plan = &rec.plan;
    let snap = v.plan_snapshot(&plan.plan_id);
    let target = v.targets.get(&plan.target_hash);

    let mut sell = 0i128;
    let mut buy = 0i128;
    let mut fee = 0i128;
    let mut slip = 0i128;
    let mut buy_need = 0i128;
    let mut legs = Vec::new();
    for l in &plan.legs {
        let n = l.est_notional_usd.micros();
        fee += l.est_fee_usd.micros();
        slip += (l.limit_price_usd.micros() - l.ref_price_usd.micros()).abs() * i128::from(l.qty);
        match l.side {
            Side::Sell => sell += n,
            Side::Buy => {
                buy += n;
                buy_need += n + l.est_fee_usd.micros();
            }
        }
        // "matched" when a manual order was bound to the leg; "different" when an order that is bound to no plan stands in its
        // place with another quantity (P11). An unfunded plan's buy is compared with nothing (P13).
        let bound = bound_leg(v, plan, l);
        let matched = bound.as_ref().is_some_and(|b| v.matched_legs.contains(b));
        let different = !matched
            && bound.is_some()
            && v.orders.values().any(|o| placed_differently(v, rec, l, o));
        legs.push(json!({
            "legNo": l.leg_no, "symbol": l.symbol,
            "side": if l.side == Side::Buy { "BUY" } else { "SELL" },
            "qty": l.qty, "orderType": "LIMIT",
            "timeInForce": if matches!(l.time_in_force, pbl_account::plan::TimeInForce::Cls) { "CLS" } else { "DAY" },
            "limitPriceUsd": money(l.limit_price_usd), "estNotionalUsd": money(l.est_notional_usd),
            "match": if matched { "matched" } else if different { "different" } else { "none" },
        }));
    }
    let have = snap.map_or(0, |s| {
        (s.cash.usd_buying_power.micros() - cfg.fee_reserve_usd.micros()).max(0)
    });
    // weights after the plan, against the fixed total the planner measures with (P4 T0, P10)
    let after: Vec<Value> = match (snap, target) {
        (Some(s), Some(t)) => {
            let value = |sym: &str| -> i128 {
                let price = plan
                    .legs
                    .iter()
                    .find(|l| l.symbol == sym)
                    .map(|l| l.ref_price_usd.micros())
                    .or_else(|| s.quote(sym).map(|q| q.price_usd.micros()))
                    .unwrap_or(0);
                i128::from(s.holding(sym).map_or(0, |h| h.qty)) * price
            };
            let t0: i128 = t.assets.iter().map(|a| value(&a.symbol)).sum::<i128>() + have;
            t.assets
                .iter()
                .map(|a| {
                    let mut val = value(&a.symbol);
                    for l in plan.legs.iter().filter(|l| l.symbol == a.symbol) {
                        let d = i128::from(l.qty) * l.ref_price_usd.micros();
                        val += if l.side == Side::Buy { d } else { -d };
                    }
                    json!({"symbol": a.symbol, "weightPct": pct(val, t0)})
                })
                .collect()
        }
        _ => Vec::new(),
    };
    let alternatives: Vec<Value> = v
        .plans
        .values()
        .filter(|p| {
            p.plan.snapshot_hash == plan.snapshot_hash
                && p.plan.plan_id != plan.plan_id
                && p.plan.reason == plan.reason
                // one that was skipped, done, expired or superseded is no longer a way to go
                && p.state == PlanState::Proposed
        })
        .map(|p| {
            json!({"variant": variant_str(p.plan.variant), "planId": p.plan.plan_id, "funded": p.plan.funded})
        })
        .collect();
    let m = |x: i128| money(Decimal::from_micros(x).unwrap_or(Decimal::ZERO));
    json!({"plan": {
        "planId": plan.plan_id,
        "planHashPrefix": canon::parse_hex_hash(&plan.plan_hash).map(|h| canon::prefix8(&h)).unwrap_or_default(),
        "state": state_str(rec.state),
        "variant": variant_str(plan.variant),
        "funded": plan.funded,
        "reason": reason_str(plan.reason),
        "createdAt": ts(plan.created_at),
        "cutoffAt": ts(plan.cutoff_at),
        "legs": legs,
        "totals": {"sellUsd": m(sell), "buyUsd": m(buy), "feeUsd": m(fee), "slippageUsd": m(slip)},
        "dollars": {"haveUsd": m(have), "needUsd": m(buy_need), "shortUsd": money(plan.short_usd)},
        "after": after,
        "alternatives": alternatives,
    }})
}

/// `GET /contribution?usd=`: what P4's contribution sizing would buy with that amount, from the last observation. `invalid_target`
/// when the target in effect is one that no plan is made for (T1).
pub fn contribution(gw: &Gateway, usd: &str) -> Result<Value, &'static str> {
    let amount = Decimal::parse(usd).map_err(|_| "invalid_amount")?;
    if amount.micros() <= 0 || amount.micros() > 1_000_000_000 * 1_000_000 {
        return Err("invalid_amount");
    }
    let cfg = gw.config();
    let core = gw.core.lock().unwrap();
    let v = &core.view;
    let (Some((_, snap, _)), Some(target)) =
        (v.last_snapshot.clone(), v.effective_target().cloned())
    else {
        return Ok(contribution_empty(usd, None, amount));
    };
    if core.is_halted() {
        return Ok(contribution_empty(usd, Some(snap.taken_at), amount));
    }
    if target.has_won_symbol() {
        return Err("invalid_target");
    }
    let observed_at = snap.taken_at;
    let mut snap = (*snap).clone();
    // The preview is arithmetic on the last observation, and the owner looks at it when the US market is closed. The gate would
    // refuse a snapshot taken after the close or before the open, so the inputs it checks are set to "just observed during the
    // session"; prices and holdings, which are what the sizing uses, are untouched.
    snap.session.state = pbl_account::snapshot::SessionState::Open;
    snap.session.close_at = Some(Millis(
        observed_at.0 + (i64::from(cfg.lead_min) + 60) * 60_000,
    ));
    for q in &mut snap.quotes {
        q.quote_at = Some(observed_at);
    }
    for t in snap.parts.values_mut() {
        *t = observed_at;
    }
    // the preview ignores freshness and reconcile age: it is arithmetic on the last observation, not a plan to approve
    let ctx = GateContext {
        halt_codes: vec![],
        unknown_orders: false,
        position_unexplained: false,
        last_reconcile: Some(ReconcileMark {
            at: snap.taken_at,
            ok: true,
        }),
        open_orders_reread: Some(snap.open_orders.clone()),
    };
    let mut ids = || "preview".to_string();
    let out = make_plan(
        &PlanInput {
            target: &target,
            snapshot: &snap,
            config: &cfg,
            reason: Reason::Contribution,
            contribution_usd: Some(amount),
            now: snap.taken_at,
            context: &ctx,
        },
        &mut ids,
    );
    let Ok(Outcome::Plans { plans, .. }) = out else {
        return Ok(contribution_empty(usd, Some(snap.taken_at), amount));
    };
    let plan: &Plan = &plans[0];
    Ok(contribution_body(usd, &snap, &target, plan, amount))
}

fn contribution_empty(usd: &str, as_of: Option<Millis>, amount: Decimal) -> Value {
    json!({
        "usd": usd,
        "asOf": as_of.map(ts),
        "legs": [],
        "leftUsd": money(amount),
    })
}

fn contribution_body(
    usd: &str,
    snap: &Snapshot,
    target: &Target,
    plan: &Plan,
    amount: Decimal,
) -> Value {
    let held: i128 = target
        .assets
        .iter()
        .map(|a| {
            i128::from(snap.holding(&a.symbol).map_or(0, |h| h.qty))
                * snap.quote(&a.symbol).map_or(0, |q| q.price_usd.micros())
        })
        .sum();
    let t0 = held + amount.micros();
    let mut spent = 0i128;
    let mut legs = Vec::new();
    for l in plan.legs.iter().filter(|l| l.side == Side::Buy) {
        let cost = l.est_notional_usd.micros() + l.est_fee_usd.micros();
        spent += cost;
        let have =
            i128::from(snap.holding(&l.symbol).map_or(0, |h| h.qty)) * l.ref_price_usd.micros();
        let after = have + i128::from(l.qty) * l.ref_price_usd.micros();
        legs.push(json!({
            "symbol": l.symbol, "qty": l.qty,
            "costUsd": money(Decimal::from_micros(cost).unwrap_or(Decimal::ZERO)),
            "weightAfterPct": pct(after, t0),
        }));
    }
    json!({
        "usd": usd,
        "asOf": ts(snap.taken_at),
        "legs": legs,
        "leftUsd": money(Decimal::from_micros((amount.micros() - spent).max(0)).unwrap_or(Decimal::ZERO)),
    })
}

/// A one-word code for a ledger row. Only codes and fixed words: never an amount, a symbol or an id.
fn row_code(ev: &Event) -> String {
    let first = |codes: &[Code], none: &str| {
        codes
            .first()
            .map_or_else(|| none.to_string(), |c| c.as_str().to_string())
    };
    match ev {
        Event::Check(c) => first(&c.codes, "OK"),
        Event::Reconcile(r) => first(&r.codes, "OK"),
        Event::Halt(h) => first(&h.codes, "HALT"),
        Event::Resume(r) => first(&r.codes, "RESUME"),
        Event::Error(e) => e.code.as_str().to_string(),
        Event::PlanProposed(p) => reason_str(p.plan.reason).to_string(),
        Event::PlanState(p) => state_str(p.state),
        Event::OrderObserved(o) => serde_json::to_value(o.state)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_default(),
        Event::ExternalOrder(_) => "EXTERNAL".to_string(),
        Event::ManualMatched(_) => "MATCHED".to_string(),
        Event::NotifySent(n) => n.k.to_ascii_uppercase(),
        Event::OrderAck(a) => a.code.as_str().to_string(),
        other => other.kind().to_string(),
    }
}

pub fn log(gw: &Gateway, kind: Option<&str>, before: Option<u64>) -> Value {
    const PAGE: usize = 50;
    let core = gw.core.lock().unwrap();
    let head = core.view.head_seq;
    let mut items = Vec::new();
    let mut cursor = before.unwrap_or(head + 1).min(head + 1);
    let mut next = Value::Null;
    // walk backwards through the chain in windows until a page is full or the start is reached
    'outer: while cursor > 1 {
        let (rows, next_cursor) = if let Some(k) = kind {
            let Ok(batch) = core.log_events_of_kind_before(k, cursor, PAGE + 1) else {
                break;
            };
            if batch.is_empty() {
                break;
            }
            let min_seq = batch.last().map(|(seq, _, _)| *seq).unwrap_or(1);
            (batch, min_seq)
        } else {
            let from = cursor.saturating_sub((PAGE + 1) as u64).max(1);
            let Ok(batch) = core.log_events(from - 1, (cursor - from) as usize) else {
                break;
            };
            (batch.into_iter().rev().collect(), from)
        };
        for (seq, at, ev) in rows {
            // a fill written again with its close difference is the same fill: only its latest row is shown, on whatever page it is
            if let Event::FillObserved(f) = &ev
                && core
                    .view
                    .is_superseded_fill(&f.order_id, f.observed_at, seq)
            {
                continue;
            }
            if items.len() == PAGE {
                next = json!(items.last().and_then(|i: &Value| i["seq"].as_u64()));
                break 'outer;
            }
            let mut item =
                json!({"seq": seq, "at": ts(at), "kind": ev.kind(), "code": row_code(&ev)});
            let obj = item.as_object_mut().expect("object");
            match &ev {
                Event::PlanProposed(p) => {
                    if let Some(l) = p.plan.legs.first() {
                        obj.insert("symbol".into(), json!(l.symbol));
                        obj.insert(
                            "side".into(),
                            json!(if l.side == Side::Buy { "BUY" } else { "SELL" }),
                        );
                        obj.insert("qty".into(), json!(l.qty));
                        obj.insert("priceUsd".into(), json!(money(l.limit_price_usd)));
                    }
                }
                Event::OrderObserved(o) => {
                    obj.insert("symbol".into(), json!(o.symbol));
                    obj.insert(
                        "side".into(),
                        json!(if o.side == Side::Buy { "BUY" } else { "SELL" }),
                    );
                    obj.insert("qty".into(), json!(o.filled_qty));
                    if let Some(p) = o.avg_fill_price_usd {
                        obj.insert("priceUsd".into(), json!(money(p)));
                    }
                }
                Event::ExternalOrder(o) => {
                    obj.insert("symbol".into(), json!(o.symbol));
                    obj.insert(
                        "side".into(),
                        json!(if o.side == Side::Buy { "BUY" } else { "SELL" }),
                    );
                    obj.insert("qty".into(), json!(o.qty));
                }
                Event::FillObserved(f) => {
                    obj.insert("qty".into(), json!(f.filled_qty));
                    obj.insert("priceUsd".into(), json!(money(f.avg_price_usd)));
                    let side = core.view.orders.get(&f.order_id).map(|o| o.side);
                    if let Some(o) = core.view.orders.get(&f.order_id) {
                        obj.insert("symbol".into(), json!(o.symbol));
                    }
                    if let Some(s) = side {
                        obj.insert(
                            "side".into(),
                            json!(if s == Side::Buy { "BUY" } else { "SELL" }),
                        );
                    }
                    if let Some(d) = f.diff_vs_ref_bp {
                        // adverse is positive (as in the fills summary): the ledger keeps (avg - ref) / ref, a sell flips it
                        let adverse = if side == Some(Side::Sell) { -d } else { d };
                        obj.insert("diffPct".into(), json!(adverse as f64 / 100.0));
                    }
                    // what the ledger believes of the shown (latest) row: a value written before the close is not shown (R8)
                    if let Some(d) = core.view.close_diff_of_row(seq) {
                        // the same sign as `diffPct`: adverse is positive
                        let adverse = if side == Some(Side::Sell) { -d } else { d };
                        obj.insert("closeDiffPct".into(), json!(adverse as f64 / 100.0));
                    }
                }
                _ => {}
            }
            // The ledger's price is in the symbol's own currency, and a row has no rate: a won price is left out, not sent as dollars.
            // So is a close difference an older gateway wrote for a Korean fill: that close may be the day before's (R8, #194).
            if obj
                .get("symbol")
                .and_then(Value::as_str)
                .is_some_and(is_won_symbol)
            {
                obj.remove("priceUsd");
                obj.remove("closeDiffPct");
            }
            items.push(item);
        }
        cursor = next_cursor;
    }
    json!({"items": items, "next": next})
}

fn target_view(t: &Target, hash: &str, times: (Option<Millis>, Millis)) -> Value {
    let mut v = json!({
        "assets": t.assets,
        "rule": t.rule,
        "cooldownHours": t.cooldown_hours,
        "targetHashPrefix": canon::parse_hex_hash(hash).map(|h| canon::prefix8(&h)).unwrap_or_default(),
        "effectiveAt": ts(times.1),
    });
    if let Some(p) = times.0 {
        v["proposedAt"] = json!(ts(p));
    }
    v
}

/// `GET /target`: the target in force and the change waiting (T2), from the ledger.
pub fn target(gw: &Gateway) -> Value {
    let core = gw.core.lock().unwrap();
    let v = &core.view;
    let current = v.target.as_ref().map(|(hash, t)| {
        // valid since the TARGET_EFFECTIVE event that made it so
        let at = v.target_effective_at.unwrap_or_default();
        target_view(t, hash, (None, at))
    });
    let pending = v
        .pending
        .as_ref()
        .map(|p| target_view(&p.target, &p.hash, (Some(p.proposed_at), p.effective_at)));
    json!({"current": current, "pending": pending})
}

pub fn fills_summary(gw: &Gateway) -> Value {
    let cfg = gw.config();
    let core = gw.core.lock().unwrap();
    let v = &core.view;
    // adverse is positive: a buy above the reference and a sell below it both cost something. The ledger keeps the raw
    // difference (avg - ref); the summary flips the sign for sells so that the mean can be set against the assumed slippage.
    let diffs: Vec<i64> = v
        .fills
        .iter()
        .filter_map(|f| {
            let raw = f.diff_vs_ref_bp?;
            let sell = v
                .orders
                .get(&f.order_id)
                .is_some_and(|o| o.side == Side::Sell);
            Some(if sell { -raw } else { raw })
        })
        .collect();
    let mean = if diffs.is_empty() {
        0.0
    } else {
        (diffs.iter().sum::<i64>() as f64 / diffs.len() as f64).round() / 100.0
    };
    // the same against the day's close, over the fills that have one (the close exists only after the day's close, R8). A
    // Korean fill is left out as in the log (#194).
    let close_diffs: Vec<i64> = v
        .fills
        .iter()
        .filter_map(|f| {
            let raw = v.close_diff_bp(f)?;
            let order = v.orders.get(&f.order_id);
            if order.is_some_and(|o| is_won_symbol(&o.symbol)) {
                return None;
            }
            let sell = order.is_some_and(|o| o.side == Side::Sell);
            Some(if sell { -raw } else { raw })
        })
        .collect();
    let since = v
        .fills
        .first()
        .map(|f| crate::nytime::ny_date(f.at).to_string())
        .or_else(|| {
            v.genesis
                .as_ref()
                .map(|g| g.creation_trading_date.to_string())
        })
        .unwrap_or_default();
    let mut out = json!({
        "count": v.fills.len(),
        "since": since,
        "meanDiffPct": mean,
        "assumedSlipPct": f64::from(cfg.slip_bp) / 100.0,
    });
    if !close_diffs.is_empty() {
        out["meanCloseDiffPct"] = json!(
            (close_diffs.iter().sum::<i64>() as f64 / close_diffs.len() as f64).round() / 100.0
        );
    }
    out
}
