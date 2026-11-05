//! Plan creation: the gate (P2, P3), band decision (P4), sizing (P5-P9) and the invariants (P10).
//!
//! # Integer arithmetic
//! Values are [`Decimal`] micro-units, shares are whole numbers and weights are bp. Every target value is held as a
//! fraction `N_a / D` with one denominator `D` shared by all assets of a plan, so two shortfalls compare by their
//! numerators and no product of two big numbers is ever formed. `T0 = Σ holdings value (+ the cash being invested)` is
//! bounded by [`MAX_TOTAL`] and every price by [`MAX_PRICE`], which keeps all intermediates well below 2^127.
//!
//! # Choices the contract leaves open (reported to the conductor)
//! * The fee in P6/P10(c) is `ceil(notional × feeRatePpm / 1e6)` per buy leg, taken from the budget `buyingPower −
//!   feeReserve`.
//! * P7 step 3: when the largest shortfall cannot be afforded, the next largest that qualifies is tried; the loop ends
//!   when none qualifies.
//! * P10 (e) and (f) measure weights against the fixed total `T0`, with holdings valued at the reference price.
//! * A holding outside the target blocks planning (`SNAPSHOT_INCONSISTENT`) until the allow-list of M7 exists.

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
    pub est_notional_usd: Decimal,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    pub rule_version: u32,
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

/// What `planHash` covers (A1): everything except the random `planId`, the clock `createdAt` and itself, so the same
/// inputs always give the same hash (P1).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlanDigest<'a> {
    rule_version: u32,
    target_hash: &'a str,
    snapshot_hash: &'a str,
    holdings_hash: &'a str,
    reason: Reason,
    variant: Variant,
    funded: bool,
    short_usd: Decimal,
    legs: &'a [Leg],
    caps: &'a Caps,
    cutoff_at: Millis,
}

impl Plan {
    pub fn compute_hash(&self) -> Result<Hash, CanonError> {
        canon::hash_domain(
            canon::DOMAIN_PLAN,
            &PlanDigest {
                rule_version: self.rule_version,
                target_hash: &self.target_hash,
                snapshot_hash: &self.snapshot_hash,
                holdings_hash: &self.holdings_hash,
                reason: self.reason,
                variant: self.variant,
                funded: self.funded,
                short_usd: self.short_usd,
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
    /// For `Contribution`: the amount to invest, at most the P6 budget. `None` invests the whole budget.
    pub contribution_usd: Option<Decimal>,
    pub now: Millis,
    pub context: &'a GateContext,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// Halted state or an unresolved unknown order: nothing is planned (P2 last bullet).
    Halted(Vec<Code>),
    /// This check produces no plan; the codes say why (all are 'block' codes).
    Blocked(Vec<Code>),
    /// Nothing to do.
    NoAction,
    /// One or two plans (`full` plus `sellsOnly` when the full one is unfunded). `display` carries codes that are only
    /// shown (`CAP_EXCEEDED` in M6).
    Plans {
        plans: Vec<Plan>,
        display: Vec<Code>,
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
            PlanError::InvalidInput("target" | "config") => Code::ConfigInvalid,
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
    let cutoff = snapshot.session.cutoff(cfg);
    if snapshot.session.state != crate::snapshot::SessionState::Regular || cutoff.is_none() {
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
    let outside_target = snapshot
        .holdings
        .iter()
        .any(|h| h.qty > 0 && target.index_of(&h.symbol).is_none());
    let missing_price = target.assets.iter().any(|a| {
        snapshot.quote(&a.symbol).is_none() || snapshot.prev_close_of(&a.symbol).is_none()
    });
    if !snapshot.spread_ok(cfg)
        || reread_differs
        || !snapshot.is_well_formed()
        || outside_target
        || missing_price
    {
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

pub fn fee_micros(notional: i128, ppm: u32) -> i128 {
    div_ceil(notional * i128::from(ppm), SCALE)
}

fn leg_cost(qty: i128, limit: i128, ppm: u32) -> i128 {
    let n = qty * limit;
    n + fee_micros(n, ppm)
}

struct AssetCalc {
    symbol: String,
    qty: u64,
    sellable: u64,
    ref_price: Decimal,
    ref_at: Millis,
    /// qty × ref, in micros.
    value: i128,
}

/// Target values as `numerators[a] / den` (one shared denominator).
struct Desired {
    den: i128,
    num: Vec<i128>,
}

fn full_desired(target: &Target, total: i128) -> Desired {
    Desired {
        den: 10_000,
        num: target
            .assets
            .iter()
            .map(|a| total * i128::from(a.weight_bp))
            .collect(),
    }
}

/// `post_trade_weights` of `pbl-core` in exact form: breached assets go to target, the rest share what remains in
/// proportion to what they hold now (to their targets if they hold nothing).
fn partial_desired(target: &Target, values: &[i128], total: i128, breached: &[bool]) -> Desired {
    let n = breached.iter().filter(|b| **b).count();
    if n == 0 || n == breached.len() {
        return full_desired(target, total);
    }
    let w = |a: usize| i128::from(target.assets[a].weight_bp);
    let target_breached: i128 = (0..breached.len()).filter(|&a| breached[a]).map(w).sum();
    let remainder = 10_000 - target_breached;
    let held_other: i128 = (0..breached.len())
        .filter(|&a| !breached[a])
        .map(|a| values[a])
        .sum();
    if held_other > 0 {
        let den = held_other * 10_000;
        let num = (0..breached.len())
            .map(|a| {
                if breached[a] {
                    total * w(a) * held_other
                } else {
                    values[a] * total * remainder
                }
            })
            .collect();
        Desired { den, num }
    } else {
        let target_other: i128 = (0..breached.len()).filter(|&a| !breached[a]).map(w).sum();
        let den = target_other * 10_000;
        let num = (0..breached.len())
            .map(|a| {
                if breached[a] {
                    total * w(a) * target_other
                } else {
                    total * w(a) * remainder
                }
            })
            .collect();
        Desired { den, num }
    }
}

/// Shortfall-first contribution (section 4, "부족분 우선"): find `μ` with `Σ max(0, μ·t_a − h_a) = N` by water-filling.
/// Assets that already hold at least `μ·t_a` keep their value, the others are raised to it. Exact in integers.
fn shortfall_desired(target: &Target, values: &[i128], invest: i128) -> Desired {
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
    let included: Vec<usize> = order[..best].to_vec();
    let h_k: i128 = included.iter().map(|&a| values[a]).sum();
    let w_k: i128 = included.iter().map(|&a| w(a)).sum();
    let num = (0..n)
        .map(|a| {
            if included.contains(&a) {
                (invest + h_k) * w(a)
            } else {
                values[a] * w_k
            }
        })
        .collect();
    Desired { den: w_k, num }
}

struct Sized {
    buy: Vec<u64>,
    sell: Vec<u64>,
    buy_limit: Vec<i128>,
    sell_limit: Vec<i128>,
    /// `N_a − D·value_a − D·qty·L` : what is still missing after the whole-share buys, at the limit price.
    shortfall_after: Vec<i128>,
}

fn size_trades(calcs: &[AssetCalc], want: &Desired, cfg: &Config, allow_sells: bool) -> Sized {
    let n = calcs.len();
    let (mut buy, mut sell) = (vec![0u64; n], vec![0u64; n]);
    let (mut bl, mut sl) = (vec![0i128; n], vec![0i128; n]);
    let mut short = vec![0i128; n];
    for (a, c) in calcs.iter().enumerate() {
        bl[a] = buy_limit(c.ref_price, cfg.slip_bp);
        sl[a] = sell_limit(c.ref_price, cfg.slip_bp);
        let s = want.num[a] - want.den * c.value;
        if s > 0 && bl[a] > 0 {
            buy[a] = div_floor(s, want.den * bl[a]) as u64;
        } else if s < 0 && allow_sells && sl[a] > 0 {
            let q = div_floor(-s, want.den * c.ref_price.micros());
            sell[a] = q.min(i128::from(c.qty)).min(i128::from(c.sellable)) as u64;
        }
        short[a] = s - want.den * i128::from(buy[a]) * bl[a];
    }
    Sized {
        buy,
        sell,
        buy_limit: bl,
        sell_limit: sl,
        shortfall_after: short,
    }
}

fn total_buy_cost(sz: &Sized, cfg: &Config) -> i128 {
    sz.buy
        .iter()
        .zip(&sz.buy_limit)
        .map(|(q, l)| {
            if *q > 0 {
                leg_cost(i128::from(*q), *l, cfg.fee_rate_ppm)
            } else {
                0
            }
        })
        .sum()
}

/// P7 step 2 and 3: spend what is left one share at a time on the largest shortfall.
fn add_remainder(sz: &mut Sized, calcs: &[AssetCalc], den: i128, budget: i128, cfg: &Config) {
    loop {
        let spent = total_buy_cost(sz, cfg);
        let mut order: Vec<usize> = (0..calcs.len()).filter(|&a| sz.sell[a] == 0).collect();
        // largest remaining shortfall first, ties by symbol ascending
        order.sort_by(|&x, &y| {
            sz.shortfall_after[y]
                .cmp(&sz.shortfall_after[x])
                .then(calcs[x].symbol.cmp(&calcs[y].symbol))
        });
        let mut added = false;
        for a in order {
            let l = sz.buy_limit[a];
            // The share must reduce the deviation: shortfall > L/2.
            if l <= 0 || 2 * sz.shortfall_after[a] <= l * den {
                continue;
            }
            let q = i128::from(sz.buy[a]);
            let extra = leg_cost(q + 1, l, cfg.fee_rate_ppm)
                - if q > 0 {
                    leg_cost(q, l, cfg.fee_rate_ppm)
                } else {
                    0
                };
            if spent + extra > budget {
                continue;
            }
            sz.buy[a] += 1;
            sz.shortfall_after[a] -= den * l;
            added = true;
            break;
        }
        if !added {
            return;
        }
    }
}

/// Drops shares until the buys fit the budget: used only when rounding of the per-leg fee pushed a funded plan over.
fn trim_to_budget(sz: &mut Sized, calcs: &[AssetCalc], den: i128, budget: i128, cfg: &Config) {
    while total_buy_cost(sz, cfg) > budget {
        let pick = (0..calcs.len())
            .filter(|&a| sz.buy[a] > 0)
            .max_by(|&x, &y| {
                // smallest remaining shortfall (most overshoot) goes first; ties by symbol: the ascending symbol is picked last by max_by, so it is dropped last
                sz.shortfall_after[y]
                    .cmp(&sz.shortfall_after[x])
                    .then(calcs[y].symbol.cmp(&calcs[x].symbol))
            });
        let Some(a) = pick else { return };
        sz.buy[a] -= 1;
        sz.shortfall_after[a] += den * sz.buy_limit[a];
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Plan building

pub fn make_plan(
    input: &PlanInput<'_>,
    new_plan_id: &mut dyn FnMut() -> String,
) -> Result<Outcome, PlanError> {
    let (target, snap, cfg) = (input.target, input.snapshot, input.config);
    target
        .validate()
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

    // gate() has checked that every target symbol has a dated quote and a previous close.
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
        let value = i128::from(qty) * q.price_usd.micros();
        prev_values.push(i128::from(qty) * pc.close_usd.micros());
        calcs.push(AssetCalc {
            symbol: a.symbol.clone(),
            qty,
            sellable,
            ref_price: q.price_usd,
            ref_at: q.quote_at.ok_or(PlanError::InvalidInput("quoteAt"))?,
            value,
        });
    }
    let values: Vec<i128> = calcs.iter().map(|c| c.value).collect();
    let held: i128 = values.iter().sum();
    let budget = (snap.cash.usd_buying_power.micros() - cfg.fee_reserve_usd.micros()).max(0);
    if held > MAX_TOTAL || budget > MAX_TOTAL {
        return Err(PlanError::TooLarge);
    }

    // What the buys may spend: the P6 budget, or the contribution when one smaller than the budget was asked for.
    let mut spend_cap = budget;
    let (want, t0, allow_sells, variant) = match input.reason {
        Reason::Band => {
            let breached = target.breached(&prev_values);
            if !breached.iter().any(|b| *b) || held == 0 {
                return Ok(Outcome::NoAction);
            }
            let want = if target.rule.policy == Policy::Full {
                full_desired(target, held)
            } else {
                partial_desired(target, &values, held, &breached)
            };
            (want, held, true, Variant::Full)
        }
        Reason::Calendar => {
            if held == 0 {
                return Ok(Outcome::NoAction);
            }
            (full_desired(target, held), held, true, Variant::Full)
        }
        Reason::Contribution => {
            let gross = input
                .contribution_usd
                .map_or(budget, |c| c.micros().min(budget));
            // keep room for the fee and the per-leg rounding of it
            let invest = div_floor(gross * SCALE, SCALE + i128::from(cfg.fee_rate_ppm))
                - 10 * target.assets.len() as i128;
            if invest <= 0 {
                return Ok(Outcome::NoAction);
            }
            spend_cap = gross;
            (
                shortfall_desired(target, &values, invest),
                held + invest,
                false,
                Variant::BuysOnly,
            )
        }
    };

    let mut sz = size_trades(&calcs, &want, cfg, allow_sells);
    let need = total_buy_cost(&sz, cfg);
    let funded = need <= spend_cap || variant == Variant::BuysOnly;
    if funded {
        trim_to_budget(&mut sz, &calcs, want.den, spend_cap, cfg);
        add_remainder(&mut sz, &calcs, want.den, spend_cap, cfg);
    }
    let has_buys = sz.buy.iter().any(|q| *q > 0);
    let has_sells = sz.sell.iter().any(|q| *q > 0);
    if !has_buys && !has_sells {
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
        let mut push = |a: usize, side: Side, qty: u64, limit: i128| {
            no += 1;
            legs.push(Leg {
                leg_no: no,
                symbol: calcs[a].symbol.clone(),
                side,
                qty,
                order_type: OrderType::Limit,
                time_in_force: TimeInForce::Cls,
                limit_price_usd: Decimal::from_micros(limit).expect("bounded"),
                ref_price_usd: calcs[a].ref_price,
                ref_price_at: calcs[a].ref_at,
                est_notional_usd: Decimal::from_micros(i128::from(qty) * limit).expect("bounded"),
            });
        };
        if with_buys {
            for a in 0..calcs.len() {
                if sz.buy[a] > 0 {
                    push(a, Side::Buy, sz.buy[a], sz.buy_limit[a]);
                }
            }
        }
        if with_sells {
            for a in 0..calcs.len() {
                if sz.sell[a] > 0 {
                    push(a, Side::Sell, sz.sell[a], sz.sell_limit[a]);
                }
            }
        }
        let mut plan = Plan {
            rule_version: cfg.rule_version,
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
        plans.push(build(
            Variant::BuysOnly,
            true,
            0,
            true,
            false,
            new_plan_id(),
        )?);
    } else if funded {
        plans.push(build(Variant::Full, true, 0, true, true, new_plan_id())?);
    } else {
        plans.push(build(
            Variant::Full,
            false,
            need - budget,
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

    let mut display = Vec::new();
    for p in &plans {
        let flags = check_invariants(p, snap, target, cfg, t0, spend_cap)?;
        for f in flags {
            if !display.contains(&f) {
                display.push(f);
            }
        }
    }
    Ok(Outcome::Plans { plans, display })
}

// ---------------------------------------------------------------------------------------------------------------
// P10

/// Checks (a)-(g) on a finished plan. `t0` is the fixed total used for weights (see the module notes) and `budget` the
/// P6 amount. Returns the codes that are only displayed (`CAP_EXCEEDED`); an `Err` is a violation to halt on.
pub fn check_invariants(
    plan: &Plan,
    snap: &Snapshot,
    target: &Target,
    cfg: &Config,
    t0: i128,
    budget: i128,
) -> Result<Vec<Code>, PlanError> {
    let bad = |v: Violation| Err(PlanError::Invariant(v));
    // (a) positive whole quantities
    if plan
        .legs
        .iter()
        .any(|l| l.qty == 0 || !l.limit_price_usd.is_positive())
    {
        return bad(Violation::A);
    }
    // (b) sells within holdings and sellable quantity
    for l in plan.sell_legs() {
        let h = snap.holding(&l.symbol);
        let cap = h.map_or(0, |h| h.qty.min(h.sellable_qty));
        if l.qty > cap {
            return bad(Violation::B);
        }
    }
    // (c) funded plans: buy notional plus fee estimate within the budget
    if plan.funded {
        let cost: i128 = plan
            .buy_legs()
            .map(|l| {
                leg_cost(
                    i128::from(l.qty),
                    l.limit_price_usd.micros(),
                    cfg.fee_rate_ppm,
                )
            })
            .sum();
        if cost > budget {
            return bad(Violation::C);
        }
    }
    // (d) no symbol on both sides
    if plan
        .buy_legs()
        .any(|b| plan.sell_legs().any(|s| s.symbol == b.symbol))
    {
        return bad(Violation::D);
    }
    // (e) Σ|w − target| does not grow, (f) nothing in range is pushed out of range. Holdings at the reference price.
    let before: Vec<i128> = target
        .assets
        .iter()
        .map(|a| held_value(snap, &a.symbol, plan))
        .collect::<Option<_>>()
        .ok_or(PlanError::InvalidInput("quote"))?;
    let mut after = before.clone();
    for l in &plan.legs {
        let Some(i) = target.index_of(&l.symbol) else {
            return bad(Violation::A);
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
            .map(|(a, v)| (v * 10_000 - i128::from(a.weight_bp) * t0).abs())
            .sum()
    };
    if dev(&after) > dev(&before) {
        return bad(Violation::E);
    }
    let was = target.breached_in(&before, t0);
    let now = target.breached_in(&after, t0);
    if was.iter().zip(&now).any(|(w, n)| !*w && *n) {
        return bad(Violation::F);
    }
    // (g) caps: displayed in M6
    let notional: i128 = plan.legs.iter().map(|l| l.est_notional_usd.micros()).sum();
    let mut flags = Vec::new();
    if plan.legs.len() as u64 > u64::from(plan.caps.max_legs)
        || notional > plan.caps.max_notional_usd.micros()
    {
        flags.push(Code::CapExceeded);
    }
    Ok(flags)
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
