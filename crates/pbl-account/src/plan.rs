//! Plan creation: the gate (P2, P3), band decision (P4), sizing (P5-P9) and the invariants (P10).
//!
//! # Integer arithmetic
//! Values are [`Decimal`] micro-units (µ), shares are whole numbers and weights are bp. A target amount that needs a
//! division (`T0 × weightBp / 10000`, the `partial` shares, the shortfall level `μ·t_a`) is computed as an exact
//! fraction and rounded down to µ once; everything after that is integer arithmetic on µ. `T0` and every price are
//! bounded ([`MAX_TOTAL`], [`MAX_PRICE`]), which keeps every product below 2^127. No `f64` takes part.
//!
//! The reading of section 8.5 these rules follow is recorded in `docs/decisions.md`, "M6 S2·S6: §8.5 해석 확정".

use crate::canon::{self, CanonError, Hash};
use crate::code::Code;
use crate::config::{Caps, Config};
use crate::money::{Decimal, SCALE, div_ceil, div_floor};
use crate::snapshot::{Side, Snapshot};
use crate::target::{Policy, Target};
use crate::time::Millis;
use serde::{Deserialize, Serialize};

pub const TICK_MICROS: i128 = 10_000;
pub const MAX_TOTAL: i128 = 1_000_000_000_000_000; // 1e9 USD
pub const MAX_PRICE: i128 = 1_000_000_000_000_000; // 1e9 USD

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Band,
    Calendar,
    Contribution,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Variant {
    Full,
    SellsOnly,
    BuysOnly,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum OrderType {
    Limit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum TimeInForce {
    Cls,
    Day,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Leg {
    pub leg_no: u32,
    pub symbol: String,
    pub side: Side,
    pub qty: u64,
    pub order_type: OrderType,
    pub time_in_force: TimeInForce,
    pub limit_price_usd: Decimal,
    pub ref_price_usd: Decimal,
    pub ref_price_at: Millis,
    /// Quantity × limit price (buy: tick rounded up, sell: tick rounded down).
    pub est_notional_usd: Decimal,
    /// `ceil(estNotionalUsd × feeRatePpm / 10⁶)` µ, on sells too.
    pub est_fee_usd: Decimal,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    pub rule_version: String,
    pub plan_id: String,
    pub target_hash: String,
    pub snapshot_hash: String,
    pub holdings_hash: String,
    pub reason: Reason,
    pub variant: Variant,
    pub funded: bool,
    pub short_usd: Decimal,
    pub legs: Vec<Leg>,
    pub caps: Caps,
    pub cutoff_at: Millis,
    pub created_at: Millis,
    pub plan_hash: String,
}

/// What `planHash` covers (section 8.3): `ruleVersion`, `targetHash`, `snapshotHash`, `holdingsHash`, `reason`,
/// `variant`, `legs`, `caps`, `cutoffAt`. Not `planId`, `createdAt`, nor `funded` and `shortUsd`, which follow from the
/// hashed inputs (P1).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlanDigest<'a> {
    rule_version: &'a str,
    target_hash: &'a str,
    snapshot_hash: &'a str,
    holdings_hash: &'a str,
    reason: Reason,
    variant: Variant,
    legs: &'a [Leg],
    caps: &'a Caps,
    cutoff_at: Millis,
}

impl Plan {
    pub fn compute_hash(&self) -> Result<Hash, CanonError> {
        canon::hash_domain(
            canon::DOMAIN_PLAN,
            &PlanDigest {
                rule_version: &self.rule_version,
                target_hash: &self.target_hash,
                snapshot_hash: &self.snapshot_hash,
                holdings_hash: &self.holdings_hash,
                reason: self.reason,
                variant: self.variant,
                legs: &self.legs,
                caps: &self.caps,
                cutoff_at: self.cutoff_at,
            },
        )
    }

    pub fn hash_matches(&self) -> bool {
        self.compute_hash()
            .is_ok_and(|h| canon::hex(&h) == self.plan_hash)
    }

    pub fn buy_legs(&self) -> impl Iterator<Item = &Leg> {
        self.legs.iter().filter(|l| l.side == Side::Buy)
    }

    pub fn sell_legs(&self) -> impl Iterator<Item = &Leg> {
        self.legs.iter().filter(|l| l.side == Side::Sell)
    }
}

/// The last completed reconcile (R9), if any.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReconcileMark {
    pub at: Millis,
    pub ok: bool,
}

/// State from the ledger that P2 needs; the gateway folds it from events.
#[derive(Clone, Debug, Default)]
pub struct GateContext {
    /// Halt codes outstanding (H1). Any entry means halted.
    pub halt_codes: Vec<Code>,
    pub unknown_orders: bool,
    /// R5 without `POSITION_ACK`.
    pub position_unexplained: bool,
    pub last_reconcile: Option<ReconcileMark>,
    /// The open-order list read again after the other parts (P2); `None` means it was not re-read.
    pub open_orders_reread: Option<Vec<crate::snapshot::OpenOrder>>,
}

#[derive(Clone, Debug)]
pub struct PlanInput<'a> {
    pub target: &'a Target,
    pub snapshot: &'a Snapshot,
    pub config: &'a Config,
    pub reason: Reason,
    /// For `Contribution`: the amount `C` to invest. `None` uses the whole P6 (a real contribution plan); a value is
    /// the `GET /contribution?usd=` preview and replaces P6 as the spending limit.
    pub contribution_usd: Option<Decimal>,
    pub now: Millis,
    pub context: &'a GateContext,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// Halted state or an unresolved unknown order: nothing is planned (P2 last bullet).
    Halted(Vec<Code>),
    /// This check produces no plan; the codes say why (block codes, plus `UNCLASSIFIED_RESPONSE` when the broker's
    /// commission rate is missing, P8).
    Blocked(Vec<Code>),
    /// Nothing to do.
    NoAction,
    /// One or two plans (`full` plus `sellsOnly` when the full one is unfunded). `display` carries codes that are only
    /// shown (`CAP_EXCEEDED` in M6).
    Plans {
        plans: Vec<Plan>,
        display: Vec<Code>,
        /// What `check_invariants` needs to re-check these plans (shadow verification, the pre-send check in M7).
        check: InvariantContext,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlanError {
    InvalidInput(&'static str),
    TooLarge,
    Canon(CanonError),
    /// P10: the plan is discarded and the account halts with `PLAN_INVARIANT`.
    Invariant(Violation),
}

impl PlanError {
    pub fn code(&self) -> Code {
        match self {
            PlanError::Invariant(_) | PlanError::Canon(_) => Code::PlanInvariant,
            PlanError::TooLarge => Code::SnapshotInconsistent,
            PlanError::InvalidInput("target" | "config" | "rule") => Code::ConfigInvalid,
            PlanError::InvalidInput(_) => Code::SnapshotInconsistent,
        }
    }
}

impl From<CanonError> for PlanError {
    fn from(e: CanonError) -> Self {
        PlanError::Canon(e)
    }
}

/// Which P10 clause failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Violation {
    A,
    B,
    C,
    D,
    E,
    F,
    /// `partial` plans: a leg moves away from, or far past, its §4 destination amount.
    Destination,
    /// A leg for a symbol that is not in the target (P10 (i); (h) is the M7 allow-list).
    I,
}

// ---------------------------------------------------------------------------------------------------------------
// P2 / P3

/// Block codes for this check (P2). Empty means a plan may be made. The caller handles halted state first.
pub fn gate(
    snapshot: &Snapshot,
    target: &Target,
    cfg: &Config,
    ctx: &GateContext,
    now: Millis,
) -> Vec<Code> {
    let mut codes = Vec::new();
    // first, so that the record of the check shows it: a new target lifts it, not the next check
    if target.has_won_symbol() {
        codes.push(Code::ConfigInvalid);
    }
    codes.extend(gate_observation(snapshot, target, cfg, ctx, now));
    codes
}

/// The part of [`gate`] that does not look at what the target holds.
fn gate_observation(
    snapshot: &Snapshot,
    target: &Target,
    cfg: &Config,
    ctx: &GateContext,
    now: Millis,
) -> Vec<Code> {
    let mut codes = Vec::new();
    let cutoff = snapshot.session.cutoff(cfg);
    if snapshot.session.state != crate::snapshot::SessionState::Open || cutoff.is_none() {
        codes.push(Code::MarketClosed);
    } else if cutoff.is_some_and(|c| now >= c) {
        codes.push(Code::PastCutoff);
    }
    let stale =
        target.assets.iter().any(
            |a| match snapshot.quote(&a.symbol).and_then(|q| q.quote_at) {
                None => true,
                Some(at) => now.0 - at.0 > i64::from(cfg.max_quote_age_sec) * 1000,
            },
        );
    if stale {
        codes.push(Code::StaleQuote);
    }
    let reread_differs = match &ctx.open_orders_reread {
        Some(r) => !snapshot.open_orders_unchanged(r),
        None => true,
    };
    let missing_price = target.assets.iter().any(|a| {
        snapshot.quote(&a.symbol).is_none() || snapshot.prev_close_of(&a.symbol).is_none()
    });
    if !snapshot.spread_ok(cfg) || reread_differs || !snapshot.is_well_formed() || missing_price {
        codes.push(Code::SnapshotInconsistent);
    }
    if snapshot
        .open_orders
        .iter()
        .any(|o| target.index_of(&o.symbol).is_some())
    {
        codes.push(Code::OpenOrdersPresent);
    }
    match ctx.last_reconcile {
        Some(r) if r.ok && now.0 - r.at.0 <= i64::from(cfg.max_reconcile_age_sec) * 1000 => {}
        _ => codes.push(Code::ReconcileStale),
    }
    if ctx.position_unexplained {
        codes.push(Code::PositionUnexplained);
    }
    // P8: without the broker's rate there is no fee estimate, so no plan. No block code fits better. A buying power below
    // zero is an unusable broker value of the same kind.
    if snapshot.fee_rate_ppm().is_none() || !snapshot.cash_is_usable() {
        codes.push(Code::UnclassifiedResponse);
    }
    codes
}

// ---------------------------------------------------------------------------------------------------------------
// Sizing helpers

pub fn buy_limit(reference: Decimal, slip_bp: u32) -> i128 {
    let raised = div_ceil(reference.micros() * (10_000 + i128::from(slip_bp)), 10_000);
    div_ceil(raised, TICK_MICROS) * TICK_MICROS
}

pub fn sell_limit(reference: Decimal, slip_bp: u32) -> i128 {
    let lowered = div_floor(reference.micros() * (10_000 - i128::from(slip_bp)), 10_000);
    div_floor(lowered, TICK_MICROS) * TICK_MICROS
}

/// `ceil(notional × ppm / 10⁶)` µ.
pub fn fee_micros(notional: i128, ppm: u32) -> i128 {
    div_ceil(notional * i128::from(ppm), SCALE)
}

/// Notional plus fee of a buy leg: what P7 step 1 and P10 (c) count.
fn buy_cost(qty: i128, limit: i128, ppm: u32) -> i128 {
    let n = qty * limit;
    n + fee_micros(n, ppm)
}

struct AssetCalc {
    symbol: String,
    qty: u64,
    sellable: u64,
    ref_price: Decimal,
    ref_at: Millis,
    /// qty × refPrice.
    value: i128,
    buy_limit: i128,
    sell_limit: i128,
}

/// `T0 × weightBp / 10⁴` for every asset, rounded down to µ.
fn full_destinations(target: &Target, t0: i128) -> Vec<i128> {
    target
        .assets
        .iter()
        .map(|a| div_floor(t0 * i128::from(a.weight_bp), 10_000))
        .collect()
}

/// §4 `partial` destination amounts (section 8.5 P4): breached assets go to `T0 × w`, the others share the rest of
/// `T0` in proportion to what they hold at the reference price. Equal to `full` when nothing or everything is breached,
/// or when the unbreached assets hold nothing.
fn partial_destinations(
    target: &Target,
    values: &[i128],
    t0: i128,
    breached: &[bool],
) -> Vec<i128> {
    let full = full_destinations(target, t0);
    let n = breached.iter().filter(|b| **b).count();
    let held_other: i128 = (0..values.len())
        .filter(|&a| !breached[a])
        .map(|a| values[a])
        .sum();
    if n == 0 || n == breached.len() || held_other == 0 {
        return full;
    }
    let breached_sum: i128 = (0..values.len())
        .filter(|&a| breached[a])
        .map(|a| full[a])
        .sum();
    let rest = t0 - breached_sum;
    (0..values.len())
        .map(|a| {
            if breached[a] {
                full[a]
            } else {
                div_floor(rest * values[a], held_other)
            }
        })
        .collect()
}

/// §4 shortfall-first contribution: find `μ` with `Σ max(0, μ·t_a − h_a) = N` by water-filling, exactly in integers.
/// Assets that already hold at least `μ·t_a` keep their value; the others go to `⌊μ·t_a⌋` µ.
fn shortfall_destinations(target: &Target, values: &[i128], invest: i128) -> Vec<i128> {
    let n = values.len();
    let w = |a: usize| i128::from(target.assets[a].weight_bp);
    let mut order: Vec<usize> = (0..n).collect();
    // ascending by h_a / w_a
    order.sort_by(|&x, &y| (values[x] * w(y)).cmp(&(values[y] * w(x))).then(x.cmp(&y)));
    let mut best = 1;
    let (mut h_sum, mut w_sum) = (0i128, 0i128);
    for (k, &a) in order.iter().enumerate() {
        h_sum += values[a];
        w_sum += w(a);
        // μ_k = (N + H_k) / W_k must reach the k-th ratio: (N+H_k)·w_a ≥ h_a·W_k
        if (invest + h_sum) * w(a) >= values[a] * w_sum {
            best = k + 1;
        }
    }
    let included = &order[..best];
    let h_k: i128 = included.iter().map(|&a| values[a]).sum();
    let w_k: i128 = included.iter().map(|&a| w(a)).sum();
    (0..n)
        .map(|a| {
            if included.contains(&a) {
                div_floor((invest + h_k) * w(a), w_k)
            } else {
                values[a]
            }
        })
        .collect()
}

struct Sized {
    buy: Vec<u64>,
    sell: Vec<u64>,
}

fn total_need(calcs: &[AssetCalc], sz: &Sized, ppm: u32) -> i128 {
    calcs
        .iter()
        .zip(&sz.buy)
        .map(|(c, q)| {
            if *q > 0 {
                buy_cost(i128::from(*q), c.buy_limit, ppm)
            } else {
                0
            }
        })
        .sum()
}

/// P7 step 1 (and the sells of P5): whole shares toward the destination amounts.
fn step_one(calcs: &[AssetCalc], dest: &[i128], allow_sells: bool) -> Sized {
    let n = calcs.len();
    let (mut buy, mut sell) = (vec![0u64; n], vec![0u64; n]);
    for (a, c) in calcs.iter().enumerate() {
        let diff = dest[a] - c.value;
        if diff > 0 && c.buy_limit > 0 {
            buy[a] = div_floor(diff, c.buy_limit) as u64;
        } else if diff < 0 && allow_sells && c.sell_limit > 0 {
            let q = div_floor(-diff, c.ref_price.micros());
            sell[a] = q.min(i128::from(c.qty)).min(i128::from(c.sellable)) as u64;
        }
    }
    Sized { buy, sell }
}

/// P7 steps 2 and 3: with money left, add one share at a time to the asset furthest below its destination. A candidate
/// whose share would not reduce its deviation, or would push the total over `budget`, is skipped; with none left, stop.
fn add_remainder(
    calcs: &[AssetCalc],
    dest: &[i128],
    sz: &mut Sized,
    budget: i128,
    ppm: u32,
    guard: Option<(&Target, i128)>,
) {
    loop {
        let need = total_need(calcs, sz, ppm);
        let mut order: Vec<(i128, usize)> = (0..calcs.len())
            .map(|a| {
                (
                    dest[a] - calcs[a].value - i128::from(sz.buy[a]) * calcs[a].ref_price.micros(),
                    a,
                )
            })
            .filter(|(s, _)| *s > 0)
            .collect();
        // largest shortfall first, ties by symbol ascending
        order.sort_by(|x, y| {
            y.0.cmp(&x.0)
                .then(calcs[x.1].symbol.cmp(&calcs[y.1].symbol))
        });
        let mut added = false;
        for (shortfall, a) in order {
            let c = &calcs[a];
            // One more share must bring the asset closer to its destination: shortfall > refPrice / 2.
            if c.buy_limit <= 0 || 2 * shortfall <= c.ref_price.micros() {
                continue;
            }
            let q = i128::from(sz.buy[a]);
            // P10 (f): the share may not take an asset that is in range out of it (matters when the bounds are not
            // symmetric around the target). Skipped like any other share that does not qualify.
            if let Some((target, t0)) = guard {
                // (f) compares the range before the plan (the holding as observed) with the range after it.
                let next = c.value + (q + 1) * c.ref_price.micros();
                if !target.breached_one(a, c.value, t0) && target.breached_one(a, next, t0) {
                    continue;
                }
            }
            let before = if q > 0 {
                buy_cost(q, c.buy_limit, ppm)
            } else {
                0
            };
            let after = buy_cost(q + 1, c.buy_limit, ppm);
            if need - before + after > budget {
                continue;
            }
            sz.buy[a] += 1;
            added = true;
            break;
        }
        if !added {
            return;
        }
    }
}

/// Drops shares until the buys fit: a safety net for a contribution plan that the per-leg fee rounding pushed over
/// (the contribution size `N` leaves room for it, so this does not run on valid input).
fn trim_to_budget(calcs: &[AssetCalc], dest: &[i128], sz: &mut Sized, budget: i128, ppm: u32) {
    while total_need(calcs, sz, ppm) > budget {
        // the asset that sits furthest above its destination gives a share back first
        let pick = (0..calcs.len())
            .filter(|&a| sz.buy[a] > 0)
            .min_by_key(|&a| {
                let over =
                    calcs[a].value + i128::from(sz.buy[a]) * calcs[a].ref_price.micros() - dest[a];
                (-over, calcs[a].symbol.clone())
            });
        let Some(a) = pick else { return };
        sz.buy[a] -= 1;
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Plan building

/// The plans of a check, or why there are none (P2-P10).
pub fn make_plan(
    input: &PlanInput<'_>,
    new_plan_id: &mut dyn FnMut() -> String,
) -> Result<Outcome, PlanError> {
    build_plans(input, gate, new_plan_id)
}

/// What [`make_plan`] gave before P2 refused a target with a Korean symbol. Only for deriving the plan hashes that an older gateway
/// recorded (P1): such a plan reads won as dollars and is never shown or proposed.
pub fn replay_plan(
    input: &PlanInput<'_>,
    new_plan_id: &mut dyn FnMut() -> String,
) -> Result<Outcome, PlanError> {
    build_plans(input, gate_observation, new_plan_id)
}

type Gate = fn(&Snapshot, &Target, &Config, &GateContext, Millis) -> Vec<Code>;

fn build_plans(
    input: &PlanInput<'_>,
    gate: Gate,
    new_plan_id: &mut dyn FnMut() -> String,
) -> Result<Outcome, PlanError> {
    let (target, snap, cfg) = (input.target, input.snapshot, input.config);
    target
        .check_form()
        .map_err(|_| PlanError::InvalidInput("target"))?;
    if !cfg.is_valid() {
        return Err(PlanError::InvalidInput("config"));
    }
    if !input.context.halt_codes.is_empty() || input.context.unknown_orders {
        let mut codes = input.context.halt_codes.clone();
        if input.context.unknown_orders && !codes.contains(&Code::OrderUnknown) {
            codes.push(Code::OrderUnknown);
        }
        return Ok(Outcome::Halted(codes));
    }
    let blocked = gate(snap, target, cfg, input.context, input.now);
    if !blocked.is_empty() {
        return Ok(Outcome::Blocked(blocked));
    }
    let ppm = snap
        .fee_rate_ppm()
        .ok_or(PlanError::InvalidInput("commissionRate"))?;

    // gate() has checked that every target symbol has a dated quote and a previous close. Holdings outside the target are
    // not part of the plan (section 8.5 P4): they are left out of every total and never traded.
    let mut calcs = Vec::with_capacity(target.assets.len());
    let mut prev_values = Vec::with_capacity(target.assets.len());
    for a in &target.assets {
        let q = snap
            .quote(&a.symbol)
            .ok_or(PlanError::InvalidInput("quote"))?;
        let pc = snap
            .prev_close_of(&a.symbol)
            .ok_or(PlanError::InvalidInput("prevClose"))?;
        let (qty, sellable) = snap
            .holding(&a.symbol)
            .map_or((0, 0), |h| (h.qty, h.sellable_qty));
        if q.price_usd.micros() > MAX_PRICE || pc.close_usd.micros() > MAX_PRICE {
            return Err(PlanError::TooLarge);
        }
        prev_values.push(i128::from(qty) * pc.close_usd.micros());
        calcs.push(AssetCalc {
            symbol: a.symbol.clone(),
            qty,
            sellable,
            ref_price: q.price_usd,
            ref_at: q.quote_at.ok_or(PlanError::InvalidInput("quoteAt"))?,
            value: i128::from(qty) * q.price_usd.micros(),
            buy_limit: buy_limit(q.price_usd, cfg.slip_bp),
            sell_limit: sell_limit(q.price_usd, cfg.slip_bp),
        });
    }
    let values: Vec<i128> = calcs.iter().map(|c| c.value).collect();
    let held: i128 = values.iter().sum();
    let p6 = (snap.cash.usd_buying_power.micros() - cfg.fee_reserve_usd.micros()).max(0);
    if held > MAX_TOTAL || p6 > MAX_TOTAL {
        return Err(PlanError::TooLarge);
    }

    // What the buys may spend (`budget`), the total the weights are measured against (`t0`), the §4 destination amounts.
    let (dest, t0, budget, allow_sells, variant, partial) = match input.reason {
        Reason::Band => {
            let policy = target
                .rule
                .policy()
                .ok_or(PlanError::InvalidInput("rule"))?;
            let breached = target.breached(&prev_values);
            if !breached.iter().any(|b| *b) {
                return Ok(Outcome::NoAction);
            }
            let t0 = held + p6;
            match policy {
                Policy::Full => (
                    full_destinations(target, t0),
                    t0,
                    p6,
                    true,
                    Variant::Full,
                    false,
                ),
                Policy::Partial => (
                    partial_destinations(target, &values, t0, &breached),
                    t0,
                    p6,
                    true,
                    Variant::Full,
                    true,
                ),
            }
        }
        Reason::Calendar => {
            let t0 = held + p6;
            (
                full_destinations(target, t0),
                t0,
                p6,
                true,
                Variant::Full,
                false,
            )
        }
        Reason::Contribution => {
            let c = input.contribution_usd.map_or(p6, |c| c.micros());
            if c > MAX_TOTAL {
                return Err(PlanError::TooLarge);
            }
            // keep room for the fee and the per-leg rounding of it
            let invest =
                div_floor(c * SCALE, SCALE + i128::from(ppm)) - 10 * target.assets.len() as i128;
            if invest <= 0 {
                return Ok(Outcome::NoAction);
            }
            (
                shortfall_destinations(target, &values, invest),
                held + c,
                c,
                false,
                Variant::BuysOnly,
                false,
            )
        }
    };

    let mut sz = step_one(&calcs, &dest, allow_sells);
    let need = total_need(&calcs, &sz, ppm);
    let funded = need <= budget;
    if funded {
        let guard = (!partial && target.rule.band_bp().is_some()).then_some((target, t0));
        add_remainder(&calcs, &dest, &mut sz, budget, ppm, guard);
    } else if variant == Variant::BuysOnly {
        trim_to_budget(&calcs, &dest, &mut sz, budget, ppm);
    }
    // A contribution preview (`?usd=`) puts the requested amount in the place of P6 everywhere, so `budget` is the limit.
    let need = total_need(&calcs, &sz, ppm);
    let funded = if variant == Variant::BuysOnly {
        need <= budget
    } else {
        funded
    };
    let has_buys = sz.buy.iter().any(|q| *q > 0);
    let has_sells = sz.sell.iter().any(|q| *q > 0);
    if !has_buys && (!has_sells || variant == Variant::BuysOnly) {
        return Ok(Outcome::NoAction);
    }

    let cutoff_at = snap
        .session
        .cutoff(cfg)
        .ok_or(PlanError::InvalidInput("cutoff"))?;
    let target_hash = canon::hex(&target.hash()?);
    let snapshot_hash = canon::hex(&snap.hash()?);
    let holdings_hash = canon::hex(&snap.holdings_hash()?);
    let build = |variant: Variant,
                 funded: bool,
                 short: i128,
                 with_buys: bool,
                 with_sells: bool,
                 id: String|
     -> Result<Plan, PlanError> {
        let mut legs = Vec::new();
        let mut no = 0u32;
        let mut push = |a: usize, side: Side, qty: u64, limit: i128| -> Result<(), PlanError> {
            no += 1;
            let notional = i128::from(qty) * limit;
            legs.push(Leg {
                leg_no: no,
                symbol: calcs[a].symbol.clone(),
                side,
                qty,
                order_type: OrderType::Limit,
                time_in_force: TimeInForce::Cls,
                limit_price_usd: Decimal::from_micros(limit).map_err(|_| PlanError::TooLarge)?,
                ref_price_usd: calcs[a].ref_price,
                ref_price_at: calcs[a].ref_at,
                est_notional_usd: Decimal::from_micros(notional)
                    .map_err(|_| PlanError::TooLarge)?,
                est_fee_usd: Decimal::from_micros(fee_micros(notional, ppm))
                    .map_err(|_| PlanError::TooLarge)?,
            });
            Ok(())
        };
        // O7: buys first, then sells, each by ascending symbol (the assets are already in symbol order).
        if with_buys {
            for (a, c) in calcs.iter().enumerate() {
                if sz.buy[a] > 0 {
                    push(a, Side::Buy, sz.buy[a], c.buy_limit)?;
                }
            }
        }
        if with_sells {
            for (a, c) in calcs.iter().enumerate() {
                if sz.sell[a] > 0 {
                    push(a, Side::Sell, sz.sell[a], c.sell_limit)?;
                }
            }
        }
        let mut plan = Plan {
            rule_version: cfg.rule_version.clone(),
            plan_id: id,
            target_hash: target_hash.clone(),
            snapshot_hash: snapshot_hash.clone(),
            holdings_hash: holdings_hash.clone(),
            reason: input.reason,
            variant,
            funded,
            short_usd: Decimal::from_micros(short).map_err(|_| PlanError::TooLarge)?,
            legs,
            caps: cfg.caps.clone(),
            cutoff_at,
            created_at: input.now,
            plan_hash: String::new(),
        };
        plan.plan_hash = canon::hex(&plan.compute_hash()?);
        Ok(plan)
    };

    let mut plans = Vec::new();
    if variant == Variant::BuysOnly {
        let short = if funded {
            Decimal::ZERO
        } else {
            Decimal::from_micros((need - budget).max(0))
                .and_then(Decimal::ceil_cent)
                .map_err(|_| PlanError::TooLarge)?
        };
        plans.push(build(
            Variant::BuysOnly,
            funded,
            short.micros(),
            true,
            false,
            new_plan_id(),
        )?);
    } else if funded {
        plans.push(build(Variant::Full, true, 0, true, true, new_plan_id())?);
    } else {
        let short = Decimal::from_micros(need - budget)
            .and_then(Decimal::ceil_cent)
            .map_err(|_| PlanError::TooLarge)?;
        plans.push(build(
            Variant::Full,
            false,
            short.micros(),
            true,
            true,
            new_plan_id(),
        )?);
        if has_sells {
            plans.push(build(
                Variant::SellsOnly,
                true,
                0,
                false,
                true,
                new_plan_id(),
            )?);
        }
    }

    let ctx = InvariantContext {
        t0,
        budget,
        partial_destinations: partial.then(|| dest.clone()),
    };
    let mut display = Vec::new();
    for p in &plans {
        for f in check_invariants(p, snap, target, cfg, &ctx)? {
            if !display.contains(&f) {
                display.push(f);
            }
        }
    }
    Ok(Outcome::Plans {
        plans,
        display,
        check: ctx,
    })
}

// ---------------------------------------------------------------------------------------------------------------
// P10

/// What the invariant check needs besides the plan and the inputs: the fixed total `T0` the weights are measured
/// against, the amount the buys may spend, and (for `partial` plans) the §4 destination amounts per target asset.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InvariantContext {
    pub t0: i128,
    pub budget: i128,
    pub partial_destinations: Option<Vec<i128>>,
}

/// The context `check_invariants` needs for the plan a [`PlanInput`] describes: the fixed total `T0`, the spending
/// limit and, for a `partial` band plan, the destination amounts. [`make_plan`] builds the same one; this is for
/// re-checking a plan that was produced earlier (shadow verification, the pre-send check in M7, test vectors).
pub fn invariant_context(input: &PlanInput<'_>) -> Result<InvariantContext, PlanError> {
    let (target, snap, cfg) = (input.target, input.snapshot, input.config);
    let mut values = Vec::with_capacity(target.assets.len());
    let mut prev_values = Vec::with_capacity(target.assets.len());
    for a in &target.assets {
        let q = snap
            .quote(&a.symbol)
            .ok_or(PlanError::InvalidInput("quote"))?;
        let pc = snap
            .prev_close_of(&a.symbol)
            .ok_or(PlanError::InvalidInput("prevClose"))?;
        let qty = snap.holding(&a.symbol).map_or(0, |h| h.qty);
        if q.price_usd.micros() > MAX_PRICE || pc.close_usd.micros() > MAX_PRICE {
            return Err(PlanError::TooLarge);
        }
        values.push(i128::from(qty) * q.price_usd.micros());
        prev_values.push(i128::from(qty) * pc.close_usd.micros());
    }
    let held: i128 = values.iter().sum();
    let p6 = (snap.cash.usd_buying_power.micros() - cfg.fee_reserve_usd.micros()).max(0);
    if held > MAX_TOTAL || p6 > MAX_TOTAL {
        return Err(PlanError::TooLarge);
    }
    Ok(match input.reason {
        Reason::Contribution => {
            let c = input.contribution_usd.map_or(p6, |c| c.micros());
            InvariantContext {
                t0: held + c,
                budget: c,
                partial_destinations: None,
            }
        }
        Reason::Calendar => InvariantContext {
            t0: held + p6,
            budget: p6,
            partial_destinations: None,
        },
        Reason::Band => {
            let t0 = held + p6;
            let partial = target.rule.policy() == Some(Policy::Partial);
            InvariantContext {
                t0,
                budget: p6,
                partial_destinations: partial.then(|| {
                    let breached = target.breached(&prev_values);
                    partial_destinations(target, &values, t0, &breached)
                }),
            }
        }
    })
}

/// Every violated clause of P10 (a)-(f) and the `partial` destination check, in the order a, b, c, d, i, e, f, destination,
/// plus whether the caps (g) are exceeded. `partial` plans are checked against their destination amounts instead of (e)
/// and (f). A plan can violate several clauses at once; [`check_invariants`] reports the first.
pub fn all_violations(
    plan: &Plan,
    snap: &Snapshot,
    target: &Target,
    ctx: &InvariantContext,
) -> Result<(Vec<Violation>, bool), PlanError> {
    if ctx
        .partial_destinations
        .as_ref()
        .is_some_and(|d| d.len() != target.assets.len())
    {
        return Err(PlanError::InvalidInput("destinations"));
    }
    let mut bad = Vec::new();
    // (a) positive whole quantities
    if plan
        .legs
        .iter()
        .any(|l| l.qty == 0 || !l.limit_price_usd.is_positive())
    {
        bad.push(Violation::A);
    }
    // (b) sells within holdings and sellable quantity
    if plan.sell_legs().any(|l| {
        l.qty
            > snap
                .holding(&l.symbol)
                .map_or(0, |h| h.qty.min(h.sellable_qty))
    }) {
        bad.push(Violation::B);
    }
    // (c) funded plans: buy notional plus buy fees within the spending limit
    if plan.funded {
        let cost: i128 = plan
            .buy_legs()
            .map(|l| l.est_notional_usd.micros() + l.est_fee_usd.micros())
            .sum();
        if cost > ctx.budget {
            bad.push(Violation::C);
        }
    }
    // (d) no symbol on both sides
    if plan
        .buy_legs()
        .any(|b| plan.sell_legs().any(|s| s.symbol == b.symbol))
    {
        bad.push(Violation::D);
    }
    let before: Vec<i128> = target
        .assets
        .iter()
        .map(|a| held_value(snap, &a.symbol, plan))
        .collect::<Option<_>>()
        .ok_or(PlanError::InvalidInput("quote"))?;
    // P10 (i): a leg outside the target. The other clauses still look at the legs inside it.
    if plan
        .legs
        .iter()
        .any(|l| target.index_of(&l.symbol).is_none())
    {
        bad.push(Violation::I);
    }
    if let Some(dest) = &ctx.partial_destinations {
        // `partial`: every leg moves toward its destination and overshoots it by less than one share.
        let off = plan.legs.iter().any(|l| {
            let Some(i) = target.index_of(&l.symbol) else {
                return false;
            };
            let moved = i128::from(l.qty) * l.ref_price_usd.micros();
            let r = l.ref_price_usd.micros();
            !match l.side {
                Side::Buy => dest[i] > before[i] && before[i] + moved - dest[i] < r,
                Side::Sell => dest[i] < before[i] && dest[i] - (before[i] - moved) < r,
            }
        });
        if off {
            bad.push(Violation::Destination);
        }
    } else {
        // (e) Σ|w − target| does not grow, (f) nothing in range is pushed out of range. Fixed total T0.
        let mut after = before.clone();
        for l in &plan.legs {
            let Some(i) = target.index_of(&l.symbol) else {
                continue;
            };
            let delta = i128::from(l.qty) * l.ref_price_usd.micros();
            match l.side {
                Side::Buy => after[i] += delta,
                Side::Sell => after[i] -= delta,
            }
        }
        let dev = |vals: &[i128]| -> i128 {
            target
                .assets
                .iter()
                .zip(vals)
                .map(|(a, v)| (v * 10_000 - i128::from(a.weight_bp) * ctx.t0).abs())
                .sum()
        };
        if dev(&after) > dev(&before) {
            bad.push(Violation::E);
        }
        // (f) applies only to rules that have a judgment formula (P10 note).
        if target.rule.band_bp().is_some() {
            let was = target.breached_in(&before, ctx.t0);
            let now = target.breached_in(&after, ctx.t0);
            if was.iter().zip(&now).any(|(w, n)| !*w && *n) {
                bad.push(Violation::F);
            }
        }
    }
    // (g) caps: displayed in M6
    let notional: i128 = plan.legs.iter().map(|l| l.est_notional_usd.micros()).sum();
    let over = plan
        .caps
        .max_legs
        .is_some_and(|m| plan.legs.len() as u64 > u64::from(m))
        || plan
            .caps
            .max_notional_usd
            .is_some_and(|m| notional > m.micros());
    Ok((bad, over))
}

/// Checks (a)-(g) on a finished plan. Returns the codes that are only displayed (`CAP_EXCEEDED`); an `Err` is the first
/// violation, to halt on.
pub fn check_invariants(
    plan: &Plan,
    snap: &Snapshot,
    target: &Target,
    cfg: &Config,
    ctx: &InvariantContext,
) -> Result<Vec<Code>, PlanError> {
    let _ = cfg;
    let (bad, over) = all_violations(plan, snap, target, ctx)?;
    if let Some(first) = bad.into_iter().next() {
        return Err(PlanError::Invariant(first));
    }
    Ok(if over {
        vec![Code::CapExceeded]
    } else {
        vec![]
    })
}

fn held_value(snap: &Snapshot, symbol: &str, plan: &Plan) -> Option<i128> {
    let price = plan
        .legs
        .iter()
        .find(|l| l.symbol == symbol)
        .map(|l| l.ref_price_usd.micros())
        .or_else(|| snap.quote(symbol).map(|q| q.price_usd.micros()))?;
    Some(i128::from(snap.holding(symbol).map_or(0, |h| h.qty)) * price)
}

#[cfg(test)]
mod tests;
