//! The monthly loop (CONTRACT 10.3, 10.6): returns, income, spending, investing or withdrawing, rebalancing, with the
//! taxes of 10.7 where the plan has them; and on top of it the milestone of 10.13 and the search over retirement ages of
//! 10.12.

use std::ops::Range;
use std::sync::Arc;

use pbl_core::band::is_breached;
use pbl_core::schedule::calendar_due;
use pbl_core::target::moves_nothing;

use super::cashflow::{self, StepFlows, Years};
use super::housing;
use super::input::{AgeBound, CrashKind, Flow, Growth, Item, Options, Plan, Tax};
use super::material::{Factors, block_start};
use super::{
    AgeSuccess, FinancialIndependence, ForecastFailure, ForecastFailureReason as Reason,
    RetirementSearch, Row, Run, RunTax, TaxPaid, Trace, TraceStep, stats,
};
use crate::simulate::Rule;
use crate::tax_korea::{gain_tax, realized_gain};

/// A shortfall up to this many won still counts as paid (10.6 step 6).
const SHORTFALL_TOLERANCE_KRW: f64 = 0.01;

/// The only asset the return adjustment leaves alone: ultra-short treasuries.
const UNADJUSTED_ASSET: &str = "SGOV";

/// Everything about a step that does not depend on the path, for one retirement age. Index 0 is point 0, where nothing
/// moves.
pub struct Timeline {
    /// `T`: the last step and point.
    pub steps: usize,
    /// `t_R`: the step that starts the retirement, `T + 1` without one.
    pub retirement: usize,
    pub price_level: Vec<f64>,
    /// The income items of each step, and the expense items.
    pub income: Vec<f64>,
    pub spending: Vec<f64>,
    pub housing: Arc<housing::Schedule>,
    /// `I`: the income items, deposits returned and what a sale leaves.
    pub inflow: Vec<f64>,
    /// `O`: the expense items, what the home costs and what moving in or out takes.
    pub outflow: Vec<f64>,
    /// The most that goes into the investment item; infinite without `monthlyInvestment`.
    invest_cap: Vec<f64>,
    /// `contributions[item][t]`: what that pension is to get in step `t` (nothing from retirement on).
    contributions: Vec<Vec<f64>>,
    /// The first step that may take an item out; 0 for an investment, so it is open from the start.
    pub open_from: Vec<i64>,
    /// The steps a crash overwrites (10.8); empty without one. Steps past the end are never reached.
    crash: Range<usize>,
    /// The points that get a result row: 0 and every birthday (the last one is the end age).
    row_points: Vec<usize>,
}

/// Nominal multiple at point `t` of an amount typed in today's money.
pub fn growth_at(annual_pct: f64, t: usize) -> f64 {
    (1.0 + annual_pct / 100.0).powf(t as f64 / 12.0)
}

/// The first step of the age `age`; it can be before the plan starts.
fn first_step_of(plan: &Plan, age: i64) -> i64 {
    12 * age - plan.age_months + 1
}

/// The step an age bound stands for when the retirement starts in step `retirement`.
pub fn bound_step(plan: &Plan, bound: AgeBound, retirement: i64) -> i64 {
    match bound {
        AgeBound::Age(age) => first_step_of(plan, age),
        AgeBound::Retirement => retirement,
    }
}

/// The items among `flows` that step `t` holds when the retirement starts in step `retirement`, summed in input order.
fn flows_in(plan: &Plan, flows: &[Flow], t: usize, retirement: i64) -> f64 {
    let step = t as i64;
    let bound = |b: AgeBound| bound_step(plan, b, retirement);
    flows
        .iter()
        .filter(|f| {
            f.from.is_none_or(|b| bound(b) <= step)
                && f.to.is_none_or(|b| step < bound(b))
                && (!f.work || step < retirement)
        })
        .fold(0.0, |sum, f| {
            sum + f.amount * growth_at(f.growth_pct.unwrap_or(plan.inflation_pct), t)
        })
}

/// What the investments must be worth at each point `0 ..= T - 1` to count as independent: the multiple of a year of what
/// the next step would cost if the retirement started there (10.13): its expense items and what the home costs that month
/// (nothing one-off). `None` where that is nothing.
fn independence_targets(plan: &Plan, timeline: &Timeline) -> Vec<Option<f64>> {
    (0..timeline.steps)
        .map(|t| {
            let need = timeline.housing.monthly(t + 1).into_iter().fold(
                flows_in(plan, &plan.expenses, t + 1, t as i64 + 1),
                |sum, x| sum + x,
            );
            (need > 0.0).then_some(plan.fi_multiple * 12.0 * need * (1.0 - 1e-12))
        })
        .collect()
}

impl Timeline {
    /// The timeline of the plan with its retirement moved to `retirement_age`.
    pub fn new(plan: &Plan, retirement_age: i64) -> Timeline {
        let steps = (12 * plan.end_age - plan.age_months) as usize;
        let homes = Arc::new(housing::Schedule::new(plan, steps));
        Timeline::new_with_housing(plan, retirement_age, homes)
    }

    /// Builds a timeline reusing an already-computed `housing::Schedule`.
    pub fn new_with_housing(
        plan: &Plan,
        retirement_age: i64,
        homes: Arc<housing::Schedule>,
    ) -> Timeline {
        let steps = (12 * plan.end_age - plan.age_months) as usize;
        let retirement = first_step_of(plan, retirement_age).max(1);
        let moving = |f: &dyn Fn(usize) -> f64| -> Vec<f64> {
            (0..=steps)
                .map(|t| if t == 0 { 0.0 } else { f(t) })
                .collect()
        };
        let income = moving(&|t| flows_in(plan, &plan.incomes, t, retirement));
        let spending = moving(&|t| flows_in(plan, &plan.expenses, t, retirement));
        // In the order of 10.6 steps 2 and 3.
        let inflow = moving(&|t| income[t] + homes.deposit_returned[t] + homes.sold[t].max(0.0));
        let outflow = moving(&|t| {
            spending[t]
                + homes.rent[t]
                + homes.upkeep[t]
                + homes.repayment[t]
                + homes.deposit_paid[t]
                + homes.bought[t]
                + (-homes.sold[t]).max(0.0)
        });
        Timeline {
            steps,
            retirement: retirement as usize,
            price_level: (0..=steps)
                .map(|t| growth_at(plan.inflation_pct, t))
                .collect(),
            income,
            spending,
            housing: homes,
            inflow,
            outflow,
            invest_cap: moving(&|t| {
                plan.monthly_investment.as_ref().map_or(f64::INFINITY, |c| {
                    c.amount * growth_at(c.growth_pct.unwrap_or(plan.inflation_pct), t)
                })
            }),
            contributions: plan
                .assets
                .iter()
                .map(|item| {
                    item.contribution.as_ref().map_or_else(Vec::new, |c| {
                        let growth = c.growth_pct.unwrap_or(plan.inflation_pct);
                        moving(&|t| {
                            if (t as i64) < retirement {
                                c.amount * growth_at(growth, t)
                            } else {
                                0.0
                            }
                        })
                    })
                })
                .collect(),
            open_from: plan
                .assets
                .iter()
                .map(|item| item.access_age.map_or(0, |age| first_step_of(plan, age)))
                .collect(),
            crash: plan.crash.map_or(0..0, |crash| {
                let start = bound_step(plan, crash.at, retirement).max(1) as usize;
                start..start + crash.kind.steps()
            }),
            row_points: (0..=steps)
                .filter(|&t| t == 0 || (plan.age_months + t as i64) % 12 == 0)
                .collect(),
        }
    }
}

pub struct Input<'a> {
    pub plan: &'a Plan,
    pub timeline: &'a Timeline,
    pub factors: &'a Factors<'a>,
    pub options: &'a Options,
    /// The `returnAdjustPct` of this run.
    pub adjust_pct: f64,
    /// The retirement search of this very plan and these paths, if it is already known.
    pub searched: Option<&'a RetirementSearch>,
}

/// What one step took: the tax paid, and the gross amount sold out of the investments and pensions. Also the tax summed
/// over steps.
#[derive(Clone, Copy, Default)]
struct Paid {
    withholding: f64,
    gains: f64,
    pension: f64,
    withdrawn: f64,
}

impl Paid {
    fn total(&self) -> f64 {
        self.withholding + self.gains + self.pension
    }

    fn add(&mut self, step: Paid, price_level: f64) {
        self.withholding += step.withholding / price_level;
        self.gains += step.gains / price_level;
        self.pension += step.pension / price_level;
    }
}

/// One item along one path: an investment or a pension.
struct Holding {
    values: Vec<f64>,
    /// `B_a`: what each asset of an investment cost. Only tax reads it, so without tax it is empty.
    basis: Vec<f64>,
    /// `C`: the money put in, shrunk by the share sold.
    principal: f64,
}

impl Clone for Holding {
    fn clone(&self) -> Holding {
        Holding {
            values: self.values.clone(),
            basis: self.basis.clone(),
            principal: self.principal,
        }
    }

    /// Reuses the buffer: the search copies a path's state once per candidate age.
    fn clone_from(&mut self, source: &Holding) {
        self.values.clone_from(&source.values);
        self.basis.clone_from(&source.basis);
        self.principal = source.principal;
    }
}

impl Holding {
    fn value(&self) -> f64 {
        self.values.iter().sum()
    }

    fn buy(&mut self, item: &Item, amount: f64) {
        for (value, weight) in self.values.iter_mut().zip(item.target()) {
            *value += amount * weight;
        }
        if !self.basis.is_empty() {
            for (basis, weight) in self.basis.iter_mut().zip(item.target()) {
                *basis += amount * weight;
            }
        }
        self.principal += amount;
    }

    /// Sells up to `need` won and returns what is still missing. A worthless item is skipped and keeps its principal.
    fn sell(&mut self, need: f64, withdrawn: &mut f64) -> f64 {
        let value = self.value();
        if value <= 0.0 || need <= 0.0 {
            return need;
        }
        if value <= need {
            self.values.fill(0.0);
            self.principal = 0.0;
            *withdrawn += value;
            return need - value;
        }
        *withdrawn += need;
        self.keep(1.0 - need / value);
        0.0
    }

    /// Sells the rest of every asset alike, keeping the share `kept` of the item.
    fn keep(&mut self, kept: f64) {
        self.values.iter_mut().for_each(|v| *v *= kept);
        self.basis.iter_mut().for_each(|b| *b *= kept);
        self.principal *= kept;
    }

    /// Sells as much as pays `need` won after the tax of the sale and returns what is still missing (10.7 items 3 and
    /// 5). A fixed investment pays no tax on a sale.
    fn sell_taxed(
        &mut self,
        item: &Item,
        need: f64,
        tax: &Tax,
        year_gain: &mut f64,
        paid: &mut Paid,
    ) -> f64 {
        let value = self.value();
        if value <= 0.0 || need <= 0.0 {
            return need;
        }
        if item.is_pension() {
            let net = value * (1.0 - tax.pension_rate);
            if net <= need {
                paid.withdrawn += value;
                paid.pension += value * tax.pension_rate;
                self.keep(0.0);
                return need - net;
            }
            let gross = need / (1.0 - tax.pension_rate);
            paid.withdrawn += gross;
            paid.pension += gross - need;
            self.keep((1.0 - gross / value).max(0.0));
            return 0.0;
        }
        if matches!(item.growth, Growth::Fixed { .. }) {
            return self.sell(need, &mut paid.withdrawn);
        }
        let due = |x: f64| gain_tax(tax.gains_rate, tax.deduction, x);
        let cost: f64 = self.basis.iter().sum();
        // The share of every won sold that is gain.
        let share = (value - cost) / value;
        let before = due(*year_gain);
        let after = due(*year_gain + (value - cost));
        let net = value - (after - before);
        if net <= need {
            paid.withdrawn += value;
            paid.gains += after - before;
            *year_gain += value - cost;
            self.keep(0.0);
            return need - net;
        }
        // `net(g) = g - [f(X + g share) - f(X)]` rises strictly with `g` and is linear on each side of the deduction.
        let free = need - before;
        let gross = if free >= 0.0 && *year_gain + free * share <= tax.deduction {
            free
        } else {
            (need - before + tax.gains_rate * (*year_gain - tax.deduction))
                / (1.0 - tax.gains_rate * share)
        };
        paid.withdrawn += gross;
        let gain = gross * share;
        paid.gains += due(*year_gain + gain) - before;
        *year_gain += gain;
        self.keep((1.0 - gross / value).max(0.0));
        0.0
    }

    fn rebalance(
        &mut self,
        item: &Item,
        step: usize,
        month_number: i64,
        taxes: Option<(&Tax, &mut f64, &mut Paid)>,
        scratch: &mut RebalanceScratch,
    ) {
        let Growth::Mix {
            target,
            bounds,
            rule,
            ..
        } = &item.growth
        else {
            return;
        };
        let value = self.value();
        if value <= 0.0 {
            return;
        }
        let banded = |scratch: &mut RebalanceScratch, band: f64, full: bool| -> Option<bool> {
            // Asked before the list is built: most months nothing is outside, and the search asks many times.
            let outside = self
                .values
                .iter()
                .zip(target)
                .zip(bounds)
                .any(|((h, &t), b)| is_breached(h / value, t, b, band));
            if !outside {
                return None;
            }
            if full {
                // Full restore lands on `target` directly with zero allocations.
                return Some(true);
            }
            let len = target.len();
            scratch.breached.clear();
            scratch.held.clear();
            let mut count = 0;
            for ((&h, &t), b) in self.values.iter().zip(target).zip(bounds) {
                let w = h / value;
                let breached = is_breached(w, t, b, band);
                count += usize::from(breached);
                scratch.breached.push(breached);
                scratch.held.push(w);
            }
            if count == 0 || count == len {
                return Some(true);
            }
            let mut target_breached = 0.0;
            let mut held_other = 0.0;
            let mut target_other = 0.0;
            for ((&t, &h), &breached) in target.iter().zip(&scratch.held).zip(&scratch.breached) {
                if breached {
                    target_breached += t;
                } else {
                    held_other += h;
                    target_other += t;
                }
            }
            let remainder = 1.0 - target_breached;
            scratch.weights.clear();
            for ((&t, &h), &breached) in target.iter().zip(&scratch.held).zip(&scratch.breached) {
                let w = if breached {
                    t
                } else if held_other > 0.0 {
                    h / held_other * remainder
                } else {
                    t / target_other * remainder
                };
                scratch.weights.push(w);
            }
            Some(false)
        };
        let use_target = match *rule {
            Rule::None => None,
            Rule::Calendar { step: every } => {
                calendar_due(true, month_number, every).then_some(true)
            }
            Rule::Interval { months } => (step as i64 % months == 0).then_some(true),
            Rule::Band { band, full } => banded(scratch, band, full),
            // The restores on the first session of January and July move to the month end just before them.
            Rule::Composite { band, full } => {
                if month_number == 6 || month_number == 12 {
                    Some(true)
                } else {
                    banded(scratch, band, full)
                }
            }
        };
        let Some(use_target) = use_target else {
            return;
        };
        let weights: &[f64] = if use_target {
            target.as_slice()
        } else {
            scratch.weights.as_slice()
        };
        if moves_nothing(value, &self.values, weights) {
            return;
        }
        match taxes {
            // Only an investment's ETF trades are taxed (10.7 item 4); the tax comes out of the item itself.
            Some((tax, year_gain, paid)) if !item.is_pension() => {
                self.trade_taxed(value, weights, tax, year_gain, paid)
            }
            _ => {
                for (held, weight) in self.values.iter_mut().zip(weights.iter()) {
                    *held = weight * value;
                }
                // Untaxed trades of a pension have no cost to keep track of.
            }
        }
    }

    /// Trades to `weights`, paying the tax on the gain the sales realise out of what is left.
    fn trade_taxed(
        &mut self,
        value: f64,
        weights: &[f64],
        tax: &Tax,
        year_gain: &mut f64,
        paid: &mut Paid,
    ) {
        let due = |x: f64| gain_tax(tax.gains_rate, tax.deduction, x);
        let before = due(*year_gain);
        let mut after = value;
        let mut gain = realized_gain(&self.values, &self.basis, weights, value, 1.0);
        // Without tax on the whole trade the value stays what it is, which is the only root then.
        if due(*year_gain + gain) != before {
            after = post_trade_exact(&self.values, &self.basis, weights, value, tax, *year_gain);
            gain = realized_gain(&self.values, &self.basis, weights, after, 1.0);
        }
        paid.gains += due(*year_gain + gain) - before;
        *year_gain += gain;
        for ((held, basis), weight) in self.values.iter_mut().zip(&mut self.basis).zip(weights) {
            let target = weight * after;
            // A sale takes the sold share of the cost with it; a purchase adds what it paid.
            *basis = if target < *held {
                *basis * (target / *held)
            } else {
                *basis + (target - *held)
            };
            *held = target;
        }
    }
}

/// The value `v` left after trading to `weights` when the tax on the realised gain comes out of it:
/// `v = total - [f(X + gain(v)) - f(X)]` (10.7 item 4). The lab's equation without costs (`post_trade_value`), solved
/// exactly instead of by bisection because the forecast asks millions of times: `gain` is linear in `v` between the
/// values `h_a / w_a` where an asset turns from a sale into a purchase, and `f` bends only once.
fn post_trade_exact(
    values: &[f64],
    basis: &[f64],
    weights: &[f64],
    total: f64,
    tax: &Tax,
    x: f64,
) -> f64 {
    let (rate, deduction) = (tax.gains_rate, tax.deduction);
    let before = gain_tax(rate, deduction, x);
    let residual = |v: f64| {
        let gain = realized_gain(values, basis, weights, v, 1.0);
        total - (gain_tax(rate, deduction, x + gain) - before) - v
    };
    // The piece the root lies in. A refund is at most the tax already paid this year.
    let (mut low, mut high) = (0.0, total + before);
    for (&h, &w) in values.iter().zip(weights) {
        let bend = h / w;
        if bend > low && bend < high {
            if residual(bend) > 0.0 {
                low = bend;
            } else {
                high = bend;
            }
        }
    }
    // On it, the gain is `fixed - slope * v`.
    let middle = 0.5 * (low + high);
    let (mut fixed, mut slope) = (0.0, 0.0);
    for ((&h, &w), &b) in values.iter().zip(weights).zip(basis) {
        if h > 0.0 && h > w * middle {
            let share = 1.0 - b / h;
            fixed += h * share;
            slope += w * share;
        }
    }
    let taxed = (total + before - rate * (x + fixed - deduction)) / (1.0 - rate * slope);
    if x + fixed - slope * taxed >= deduction {
        taxed
    } else {
        total + before
    }
}

/// What a path holds at a recorded point.
#[derive(Clone, Copy, Default)]
struct Point {
    spendable: f64,
    investment: f64,
    principal: f64,
    net_worth: f64,
}

/// The values of every path at one row point.
struct RowValues {
    spendable: Vec<f64>,
    investment: Vec<f64>,
    principal: Vec<f64>,
    net_worth: Vec<f64>,
    failed: usize,
}

pub fn non_finite() -> ForecastFailure {
    ForecastFailure::new(
        Reason::NonFiniteResult,
        None,
        "계산 결과가 유한한 수가 아닙니다. 입력과 데이터를 확인하세요.",
    )
}

/// The tax of every path, one value per path for each kind.
#[derive(Default)]
struct TaxValues {
    withholding: Vec<f64>,
    gains: Vec<f64>,
    pension: Vec<f64>,
    total: Vec<f64>,
}

impl TaxValues {
    fn push(&mut self, paid: Paid) {
        self.withholding.push(paid.withholding);
        self.gains.push(paid.gains);
        self.pension.push(paid.pension);
        self.total.push(paid.total());
    }

    fn bands(&mut self) -> TaxPaid {
        TaxPaid {
            withholding_krw: stats::bands(&mut self.withholding),
            capital_gains_tax_krw: stats::bands(&mut self.gains),
            pension_tax_krw: stats::bands(&mut self.pension),
            total_krw: stats::bands(&mut self.total),
        }
    }
}

/// Every number the run hands back (10.4 step 7). Path states that no percentile or record shows are not looked at.
fn is_finite(rows: &[Row], tax: Option<&RunTax>, traces: &[Trace]) -> bool {
    let finite = |values: &[f64]| values.iter().all(|v| v.is_finite());
    let bands = |b: &stats::Bands| finite(&[b.p5, b.p25, b.p50, b.p75, b.p95]);
    rows.iter().all(|r| {
        r.price_level.is_finite()
            && bands(&r.spendable_krw)
            && bands(&r.investment_krw)
            && bands(&r.principal_krw)
            && bands(&r.net_worth_krw)
    }) && tax.iter().flat_map(|t| [&t.nominal, &t.real]).all(|t| {
        bands(&t.withholding_krw)
            && bands(&t.capital_gains_tax_krw)
            && bands(&t.pension_tax_krw)
            && bands(&t.total_krw)
    }) && traces.iter().flat_map(|t| &t.steps).all(|s| {
        finite(&[
            s.inflow_krw,
            s.outflow_krw,
            s.tax_krw,
            s.cash_krw,
            s.spendable_krw,
            s.net_worth_krw,
        ]) && finite(&s.assets_krw)
    })
}

pub fn month_label(index: i64) -> String {
    format!(
        "{:04}-{:02}",
        index.div_euclid(12),
        index.rem_euclid(12) + 1
    )
}

/// Reusable scratch buffers for partial band rebalancing.
#[derive(Default)]
struct RebalanceScratch {
    breached: Vec<bool>,
    held: Vec<f64>,
    weights: Vec<f64>,
}

/// The cash and the items of one path at one point.
struct State {
    cash: f64,
    holdings: Vec<Holding>,
    /// `X`: the gain realised so far this calendar year, shared by every item.
    year_gain: f64,
}

/// What an investment starts having cost: what is typed, else its value. Nothing held has no cost (10.18 item 26).
fn start_cost(item: &Item) -> f64 {
    if item.amount == 0.0 {
        0.0
    } else {
        item.cost_basis.unwrap_or(item.amount)
    }
}

impl State {
    /// Point 0: every amount split over its target weights.
    fn initial(plan: &Plan) -> State {
        let taxed = plan.tax.is_some();
        State {
            cash: plan.cash,
            holdings: plan
                .assets
                .iter()
                .map(|item| Holding {
                    values: item.target().iter().map(|w| item.amount * w).collect(),
                    basis: item
                        .target()
                        .iter()
                        .filter(|_| taxed)
                        .map(|w| start_cost(item) * w)
                        .collect(),
                    principal: item.amount,
                })
                .collect(),
            year_gain: 0.0,
        }
    }

    fn copy_from(&mut self, source: &State) {
        self.cash = source.cash;
        self.holdings.clone_from(&source.holdings);
        self.year_gain = source.year_gain;
    }

    /// Point `t` of a path that has not failed: it can spend what the next step may take out.
    fn point(&self, plan: &Plan, timeline: &Timeline, t: usize) -> Point {
        let mut now = Point {
            spendable: self.cash,
            net_worth: self.cash,
            ..Point::default()
        };
        for ((item, holding), &open_from) in plan
            .assets
            .iter()
            .zip(&self.holdings)
            .zip(&timeline.open_from)
        {
            let value = holding.value();
            now.net_worth += value;
            if item.is_pension() {
                if open_from <= t as i64 + 1 {
                    now.spendable += value;
                }
            } else {
                now.spendable += value;
                now.investment += value;
                now.principal += holding.principal;
            }
        }
        // The home is in the net worth only (10.9 item 7).
        now.net_worth += timeline.housing.equity[t];
        now
    }
}

/// What every path of one run shares. A step takes a row of `growth`: rows `0 .. months` are the material months, and the
/// rows of a crash come after them, so that the months a crash overwrites need nothing else (10.8).
pub(crate) struct Market<'a> {
    plan: &'a Plan,
    factors: &'a Factors<'a>,
    /// Contiguous row-major `growth[r * stride + a]`, `returnAdjustPct` included where it applies.
    growth: Vec<f64>,
    stride: usize,
    /// The material month a row takes its distributions and its name from.
    source: Vec<usize>,
    /// The number of material months.
    months: usize,
    /// A custom crash has one row per material month; a historical one has one per step of the crash.
    custom_crash: bool,
    cash_factor: f64,
    fixed_factors: Vec<f64>,
}

impl<'a> Market<'a> {
    pub(crate) fn new(input: &Input<'a>) -> Market<'a> {
        let monthly = |pct: f64| (1.0 + pct / 100.0).powf(1.0 / 12.0);
        let adjust = monthly(input.adjust_pct);
        let adjustments: Vec<f64> = input
            .factors
            .asset_ids
            .iter()
            .map(|id| if id == UNADJUSTED_ASSET { 1.0 } else { adjust })
            .collect();
        let factors = input.factors;
        let stride = factors.asset_ids.len();
        let months = factors.growth.len();
        let extra_rows = match input.plan.crash.map(|crash| crash.kind) {
            Some(CrashKind::Historical { episode, .. }) => {
                let (first, last) = episode.months();
                factors.months_between(first, last).map_or(0, |r| r.len())
            }
            Some(CrashKind::Custom { .. }) => months,
            None => 0,
        };
        let mut growth = Vec::with_capacity((months + extra_rows) * stride);
        for month in &factors.growth {
            for (&g, &a) in month.iter().zip(&adjustments) {
                growth.push(g * a);
            }
        }
        let mut source: Vec<usize> = (0..months).collect();
        let mut custom_crash = false;
        match input.plan.crash.map(|crash| crash.kind) {
            // The months of history as they were, without the adjustment; `flat` also leaves the exchange rate alone.
            Some(CrashKind::Historical { episode, flat_fx }) => {
                let (first, last) = episode.months();
                // `crash_unavailable` has been ruled out by then.
                for m in factors.months_between(first, last).unwrap_or(0..0) {
                    let row = if flat_fx {
                        &factors.asset_growth[m]
                    } else {
                        &factors.growth[m]
                    };
                    growth.extend_from_slice(row);
                    source.push(m);
                }
            }
            // The same fall in won every step for every asset but the exempt one, over the drawn month's distributions.
            Some(CrashKind::Custom { drop, months: k }) => {
                custom_crash = true;
                let fall = (1.0 - drop).powf(1.0 / k as f64);
                for m in 0..months {
                    let base = m * stride;
                    for (a, id) in factors.asset_ids.iter().enumerate() {
                        let drawn = growth[base + a];
                        growth.push(if id == UNADJUSTED_ASSET { drawn } else { fall });
                    }
                    source.push(m);
                }
            }
            None => {}
        }
        Market {
            plan: input.plan,
            factors,
            growth,
            stride,
            source,
            months,
            custom_crash,
            cash_factor: monthly(input.plan.cash_rate_pct),
            fixed_factors: input
                .plan
                .assets
                .iter()
                .map(|item| match item.growth {
                    Growth::Fixed { annual_rate_pct } => monthly(annual_rate_pct),
                    Growth::Mix { .. } => 1.0,
                })
                .collect(),
        }
    }

    #[inline]
    fn growth_row(&self, row: usize) -> &[f64] {
        let start = row * self.stride;
        &self.growth[start..start + self.stride]
    }

    /// Fills `drawn[1..=steps]` with the material month drawn for each step without integer div/mod.
    fn fill_drawn(&self, options: &Options, path: usize, steps: usize, drawn: &mut [usize]) {
        let mut t = 1;
        let mut block = 0;
        while t <= steps {
            let mut m = block_start(options.seed, path, block, self.months);
            let end = (t + 11).min(steps);
            while t <= end {
                drawn[t] = m;
                t += 1;
                m += 1;
                if m == self.months {
                    m = 0;
                }
            }
            block += 1;
        }
    }

    /// Fills `rows[1..=steps]` from precomputed `drawn`, applying `timeline.crash`.
    fn fill_rows_from_drawn(&self, timeline: &Timeline, drawn: &[usize], rows: &mut [usize]) {
        let steps = timeline.steps;
        rows[1..=steps].copy_from_slice(&drawn[1..=steps]);
        let start = timeline.crash.start.max(1);
        let end = timeline.crash.end.min(steps + 1);
        if start < end {
            if self.custom_crash {
                for t in start..end {
                    rows[t] = self.months + drawn[t];
                }
            } else {
                for (t, row) in rows.iter_mut().enumerate().take(end).skip(start) {
                    *row = self.months + (t - timeline.crash.start);
                }
            }
        }
    }

    /// The row step `t` uses from precomputed `drawn`.
    #[inline]
    fn row_at(&self, drawn: &[usize], timeline: &Timeline, t: usize) -> usize {
        if !timeline.crash.contains(&t) {
            drawn[t]
        } else if self.custom_crash {
            self.months + drawn[t]
        } else {
            self.months + (t - timeline.crash.start)
        }
    }

    /// What the investments are about to be paid in a step of row `row`, after withholding: the
    /// distributions already inside the month's return (10.14 item 2). Asked before the step, which it does not change.
    fn dividends(&self, state: &State, row: usize) -> f64 {
        let yields = self.factors.yields_row(self.source[row]);
        let growth = self.growth_row(row);
        let rate = self.plan.tax.map_or(0.0, |tax| tax.withholding);
        let mut total = 0.0;
        for (item, holding) in self.plan.assets.iter().zip(&state.holdings) {
            let Growth::Mix { assets, .. } = &item.growth else {
                continue;
            };
            if item.is_pension() {
                continue;
            }
            for (&value, &a) in holding.values.iter().zip(assets) {
                let y = yields[a];
                if y != 0.0 {
                    let distributed = (value * growth[a] * y / (1.0 + y)).max(0.0);
                    total += distributed - distributed * rate;
                }
            }
        }
        total
    }

    /// Step `t`, taxed if the plan has `tax`.
    #[inline]
    fn advance(
        &self,
        state: &mut State,
        timeline: &Timeline,
        t: usize,
        row: usize,
        scratch: &mut RebalanceScratch,
    ) -> (bool, Paid) {
        if self.plan.tax.is_some() {
            self.step::<true>(state, timeline, t, row, scratch)
        } else {
            self.step::<false>(state, timeline, t, row, scratch)
        }
    }

    /// Step `t` (10.6). Returns whether the path ran out of money in it, which leaves it with nothing, and the tax it
    /// paid (nothing for a step the path fails in, 10.10 item 5).
    fn step<const TAXED: bool>(
        &self,
        state: &mut State,
        timeline: &Timeline,
        t: usize,
        row: usize,
        scratch: &mut RebalanceScratch,
    ) -> (bool, Paid) {
        let plan = self.plan;
        let yields = self.factors.yields_row(self.source[row]);
        let growth = self.growth_row(row);
        // A constant of the whole run, so that the untaxed months carry no trace of the taxed ones.
        let tax = if TAXED { plan.tax.as_ref() } else { None };
        let State {
            cash,
            holdings,
            year_gain,
        } = state;
        let month_number = (plan.as_of + t as i64).rem_euclid(12) + 1;
        let mut paid = Paid::default();
        if month_number == 1 {
            *year_gain = 0.0;
        }
        // 1. Returns. A distribution is already inside the total return, and untaxed it changes nothing.
        *cash *= self.cash_factor;
        for ((item, holding), fixed) in plan
            .assets
            .iter()
            .zip(holdings.iter_mut())
            .zip(&self.fixed_factors)
        {
            match &item.growth {
                Growth::Mix { assets, .. } => {
                    for (value, &a) in holding.values.iter_mut().zip(assets) {
                        *value *= growth[a];
                    }
                    // Withheld out of the position; what is reinvested of the distribution is a purchase.
                    if let Some(tax) = tax {
                        for ((value, basis), &a) in holding
                            .values
                            .iter_mut()
                            .zip(&mut holding.basis)
                            .zip(assets)
                        {
                            let y = yields[a];
                            // Most assets distribute in few months, and nothing changes in the others.
                            if y == 0.0 {
                                continue;
                            }
                            let distributed = *value * y / (1.0 + y);
                            let withheld = distributed.max(0.0) * tax.withholding;
                            *value -= withheld;
                            *basis = (*basis + distributed - withheld).max(0.0);
                            paid.withholding += withheld;
                        }
                    }
                }
                Growth::Fixed { .. } => holding.values.iter_mut().for_each(|v| *v *= fixed),
            }
        }
        // 2. Income, and the employer's pension money, which does not pass through it.
        let (inflow, outflow) = (timeline.inflow[t], timeline.outflow[t]);
        for ((item, holding), amounts) in plan
            .assets
            .iter()
            .zip(holdings.iter_mut())
            .zip(&timeline.contributions)
        {
            if item.contribution.as_ref().is_some_and(|c| c.employer) {
                holding.buy(item, amounts[t]);
            }
        }
        // 3 to 5. Spending, then use what is left or take out what is missing.
        let surplus = inflow - outflow;
        let mut failed = false;
        if surplus >= 0.0 {
            let mut left = surplus;
            for ((item, holding), amounts) in plan
                .assets
                .iter()
                .zip(holdings.iter_mut())
                .zip(&timeline.contributions)
            {
                if item.contribution.as_ref().is_some_and(|c| !c.employer) {
                    let paid = amounts[t].min(left);
                    holding.buy(item, paid);
                    left -= paid;
                }
            }
            if let Some(at) = plan.surplus {
                let invested = timeline.invest_cap[t].min(left);
                holdings[at].buy(&plan.assets[at], invested);
                left -= invested;
            }
            *cash += left;
        } else {
            let mut need = outflow - inflow;
            if *cash >= need {
                *cash -= need;
                need = 0.0;
            } else {
                need -= *cash;
                *cash = 0.0;
            }
            // Investments first, then pensions that are open, each in the order typed.
            for pensions in [false, true] {
                for ((item, holding), &open_from) in plan
                    .assets
                    .iter()
                    .zip(holdings.iter_mut())
                    .zip(&timeline.open_from)
                {
                    if item.is_pension() == pensions && open_from <= t as i64 {
                        need = match tax {
                            Some(tax) => holding.sell_taxed(item, need, tax, year_gain, &mut paid),
                            None => holding.sell(need, &mut paid.withdrawn),
                        };
                    }
                }
            }
            failed = need > SHORTFALL_TOLERANCE_KRW;
        }
        // 6 and 7. A failed path is worth nothing from here on.
        if failed {
            *cash = 0.0;
            for holding in holdings {
                holding.values.fill(0.0);
                holding.principal = 0.0;
            }
            paid = Paid::default();
        } else {
            for (item, holding) in plan.assets.iter().zip(holdings) {
                let taxes = tax.map(|tax| (tax, &mut *year_gain, &mut paid));
                holding.rebalance(item, t, month_number, taxes, scratch);
            }
        }
        (failed, paid)
    }
}

fn block_starts(options: &Options, path: usize, steps: usize, months: usize) -> Vec<usize> {
    (0..steps.div_ceil(12))
        .map(|b| block_start(options.seed, path, b, months))
        .collect()
}

/// The first point whose cumulative count reaches `pct` percent of the paths; `reached[t]` counts the first arrivals.
fn arrival_step(reached: &[usize], pct: usize, paths: usize) -> Option<usize> {
    let mut total = 0;
    reached.iter().position(|&n| {
        total += n;
        total * 100 >= pct * paths
    })
}

/// Smallest `required` that [`stats::reaches`] the threshold; above `paths` when no count does.
pub(crate) fn required_successes(threshold_pct: f64, paths: usize) -> usize {
    let mut required = ((threshold_pct * paths as f64 / 100.0).ceil() as usize).min(paths);
    while required > 0 && stats::reaches(required - 1, paths, threshold_pct) {
        required -= 1;
    }
    while required <= paths && !stats::reaches(required, paths, threshold_pct) {
        required += 1;
    }
    required
}

/// Runs the retirement-age search for `path_start..path_end` and returns per-age success counts for `currentAge..endAge`.
/// Uses pre-retirement prefix sharing and a hoisted `housing::Schedule`.
pub(crate) fn search_range(
    input: &Input<'_>,
    market: &Market<'_>,
    path_start: usize,
    path_end: usize,
) -> Vec<usize> {
    let Input { plan, options, .. } = *input;
    let current_age = plan.age_months / 12;
    let ages = current_age..plan.end_age;
    let housing = Arc::clone(&input.timeline.housing);
    let timelines: Vec<Timeline> = ages
        .map(|age| Timeline::new_with_housing(plan, age, Arc::clone(&housing)))
        .collect();
    let mut successes = vec![0; timelines.len()];
    let mut walked = State::initial(plan);
    let mut rest = State::initial(plan);
    let start = State::initial(plan);
    let mut scratch = RebalanceScratch::default();
    let steps = input.timeline.steps;
    let mut drawn = vec![0; steps + 1];
    let fixed_crash = !matches!(plan.crash.map(|c| c.at), Some(AgeBound::Retirement));
    let mut fixed_rows = if fixed_crash {
        vec![0; steps + 1]
    } else {
        Vec::new()
    };
    for path in path_start..path_end {
        market.fill_drawn(options, path, steps, &mut drawn);
        if fixed_crash && let Some(first_tl) = timelines.first() {
            market.fill_rows_from_drawn(first_tl, &drawn, &mut fixed_rows);
        }
        walked.copy_from(&start);
        let (mut done, mut broke) = (0, false);
        for (timeline, count) in timelines.iter().zip(&mut successes) {
            while !broke && done + 1 < timeline.retirement {
                done += 1;
                let row = if fixed_crash {
                    fixed_rows[done]
                } else {
                    market.row_at(&drawn, timeline, done)
                };
                broke = market
                    .advance(&mut walked, timeline, done, row, &mut scratch)
                    .0;
            }
            if broke {
                // Out of money before this retirement, so before every later one too.
                break;
            }
            rest.copy_from(&walked);
            let failed = if fixed_crash {
                (timeline.retirement..=timeline.steps).any(|t| {
                    market
                        .advance(&mut rest, timeline, t, fixed_rows[t], &mut scratch)
                        .0
                })
            } else {
                (timeline.retirement..=timeline.steps).any(|t| {
                    let row = market.row_at(&drawn, timeline, t);
                    market.advance(&mut rest, timeline, t, row, &mut scratch).0
                })
            };
            *count += usize::from(!failed);
        }
    }
    successes
}

/// Exact early-exit search when only `earliestAge` is needed (no `byAge`). Loops age-outer, path-inner, aborting an age
/// as soon as `failures > paths - required` or `successes >= required`, and returning at the first passing age.
/// Zero monotonicity assumption: 100% bit-for-bit identical to CONTRACT 10.12.
fn search_earliest_age(input: &Input<'_>, market: &Market<'_>) -> RetirementSearch {
    let Input { plan, options, .. } = *input;
    let threshold = plan.success_threshold_pct;
    let required = required_successes(threshold, options.paths);
    let max_failures = options.paths.saturating_sub(required);
    let current_age = plan.age_months / 12;
    if required == 0 {
        return RetirementSearch {
            threshold_pct: threshold,
            earliest_age: (current_age < plan.end_age).then_some(current_age),
            by_age: Vec::new(),
        };
    }
    let housing = Arc::clone(&input.timeline.housing);
    let start = State::initial(plan);
    let mut state = State::initial(plan);
    let mut scratch = RebalanceScratch::default();
    let steps = input.timeline.steps;
    let mut drawn = vec![0; steps + 1];
    let mut rows = vec![0; steps + 1];
    for age in current_age..plan.end_age {
        if required > options.paths {
            continue;
        }
        let timeline = Timeline::new_with_housing(plan, age, Arc::clone(&housing));
        let (mut successes, mut failures) = (0usize, 0usize);
        for path in 0..options.paths {
            market.fill_drawn(options, path, steps, &mut drawn);
            market.fill_rows_from_drawn(&timeline, &drawn, &mut rows);
            state.copy_from(&start);
            let failed = (1..=timeline.steps).any(|t| {
                market
                    .advance(&mut state, &timeline, t, rows[t], &mut scratch)
                    .0
            });
            if failed {
                failures += 1;
                if failures > max_failures {
                    break;
                }
            } else {
                successes += 1;
                if successes >= required {
                    return RetirementSearch {
                        threshold_pct: threshold,
                        earliest_age: Some(age),
                        by_age: Vec::new(),
                    };
                }
            }
        }
    }
    RetirementSearch {
        threshold_pct: threshold,
        earliest_age: None,
        by_age: Vec::new(),
    }
}

/// How many paths succeed with each candidate age, `currentAge ..= endAge - 1` (10.12). Every candidate is the plan with
/// only its retirement moved, and a step before both retirements is the same for two candidates, so each path is walked
/// once up to each retirement in turn and only the rest is run per candidate. What a later ticket ties to the retirement
/// must likewise change nothing before it; a crash at retirement starts in the retirement's own step, so it does not.
fn search(input: &Input<'_>, market: &Market<'_>) -> RetirementSearch {
    if input.options.earliest_age_only {
        return search_earliest_age(input, market);
    }
    let Input { plan, options, .. } = *input;
    let successes = search_range(input, market, 0, options.paths);
    finish_search(
        plan.age_months / 12..plan.end_age,
        &successes,
        options.paths,
        plan.success_threshold_pct,
    )
}

/// What the success counts over all `paths`, one for each of `ages` in order, say (10.12). One worker's search and the
/// counts summed over shards both end here.
pub(crate) fn finish_search(
    ages: impl IntoIterator<Item = i64>,
    successes: &[usize],
    paths: usize,
    threshold_pct: f64,
) -> RetirementSearch {
    let by_age: Vec<AgeSuccess> = ages
        .into_iter()
        .zip(successes)
        .map(|(age, &n)| AgeSuccess {
            age,
            success: stats::probability(n, paths),
        })
        .collect();
    RetirementSearch {
        threshold_pct,
        // The first one wins even if a later one falls short again.
        earliest_age: by_age
            .iter()
            .find(|c| stats::reaches(c.success.successes, paths, threshold_pct))
            .map(|c| c.age),
        by_age,
    }
}

pub fn run(input: &Input<'_>) -> Result<Run, ForecastFailure> {
    let Input {
        plan,
        timeline,
        factors,
        options,
        ..
    } = *input;
    let market = Market::new(input);
    let mut rows: Vec<RowValues> = timeline
        .row_points
        .iter()
        .map(|_| RowValues {
            spendable: Vec::with_capacity(options.paths),
            investment: Vec::with_capacity(options.paths),
            principal: Vec::with_capacity(options.paths),
            net_worth: Vec::with_capacity(options.paths),
            failed: 0,
        })
        .collect();
    let wanted = options.trace_paths.as_deref().unwrap_or(&[]);
    let mut traces: Vec<Option<Trace>> = wanted.iter().map(|_| None).collect();
    let mut successes = 0;
    let targets = independence_targets(plan, timeline);
    let mut shortfalls = 0;
    // How many paths first reach the target at each point.
    let mut reached = vec![0; targets.len()];
    // Every path's tax over all its steps: nominal, and in today's money (each step divided by its price level).
    let mut taxes: Option<[TaxValues; 2]> = plan.tax.map(|_| Default::default());

    let mut years = options
        .cashflow
        .then(|| Years::new(plan, timeline, options.paths));

    let start = State::initial(plan);
    let mut state = State::initial(plan);
    let mut scratch = RebalanceScratch::default();
    let mut drawn = vec![0; timeline.steps + 1];
    let mut row_of_step = vec![0; timeline.steps + 1];
    let mut steps = Vec::new();

    for path in 0..options.paths {
        if let Some(years) = years.as_mut() {
            years.start_path();
        }
        let trace_at = wanted.iter().position(|&p| p == path);
        market.fill_drawn(options, path, timeline.steps, &mut drawn);
        market.fill_rows_from_drawn(timeline, &drawn, &mut row_of_step);
        state.copy_from(&start);
        steps.clear();
        let (mut nominal, mut real) = (Paid::default(), Paid::default());
        let record = |steps: &mut Vec<TraceStep>,
                      t: usize,
                      row: Option<usize>,
                      flows: (f64, f64),
                      tax: f64,
                      state: &State,
                      now: Point| {
            steps.push(TraceStep {
                step: t,
                material: row.map(|r| factors.labels[market.source[r]].clone()),
                inflow_krw: flows.0,
                outflow_krw: flows.1,
                tax_krw: tax,
                cash_krw: state.cash,
                assets_krw: state.holdings.iter().map(Holding::value).collect(),
                spendable_krw: now.spendable,
                net_worth_krw: now.net_worth,
            });
        };
        let mut failed_step = None;
        let mut arrived = false;
        let mut next_row = 0;
        let mut keep = |rows: &mut Vec<RowValues>, t: usize, now: Point, failed: bool| {
            // A failed path holds nothing and the target is above nothing, so it cannot arrive after failing.
            if !arrived
                && !failed
                && targets
                    .get(t)
                    .copied()
                    .flatten()
                    .is_some_and(|target| now.investment >= target)
            {
                arrived = true;
                reached[t] += 1;
            }
            if timeline.row_points.get(next_row) == Some(&t) {
                let row = &mut rows[next_row];
                row.spendable.push(now.spendable);
                row.investment.push(now.investment);
                row.principal.push(now.principal);
                row.net_worth.push(now.net_worth);
                row.failed += usize::from(failed);
                next_row += 1;
            }
        };
        keep(&mut rows, 0, state.point(plan, timeline, 0), false);
        if trace_at.is_some() {
            let now = state.point(plan, timeline, 0);
            record(&mut steps, 0, None, (0.0, 0.0), 0.0, &state, now);
        }

        for (t, &row) in row_of_step
            .iter()
            .enumerate()
            .take(timeline.steps + 1)
            .skip(1)
        {
            if failed_step.is_some() {
                keep(&mut rows, t, Point::default(), true);
                continue;
            }
            let dividend = years
                .as_ref()
                .map_or(0.0, |_| market.dividends(&state, row));
            let (failed, paid) = market.advance(&mut state, timeline, t, row, &mut scratch);
            if let Some(years) = years.as_mut().filter(|_| !failed) {
                let flows = StepFlows {
                    dividend,
                    withdrawal: paid.withdrawn,
                    tax: paid.total(),
                };
                years.step(t, flows, timeline.price_level[t]);
            }
            if plan.tax.is_some() {
                nominal.add(paid, 1.0);
                real.add(paid, timeline.price_level[t]);
            }
            if failed {
                failed_step = Some(t);
                shortfalls += usize::from(timeline.housing.purchase[t]);
            }
            // A failed path holds nothing, the home included (10.6 step 6).
            let now = if failed {
                Point::default()
            } else {
                state.point(plan, timeline, t)
            };
            keep(&mut rows, t, now, failed);
            if trace_at.is_some() {
                let flows = (timeline.inflow[t], timeline.outflow[t]);
                record(&mut steps, t, Some(row), flows, paid.total(), &state, now);
            }
        }
        successes += usize::from(failed_step.is_none());
        if let Some(years) = years.as_mut() {
            years.end_path(failed_step);
        }
        if let Some([n, r]) = taxes.as_mut() {
            n.push(nominal);
            r.push(real);
        }
        if let Some(at) = trace_at {
            traces[at] = Some(Trace {
                path,
                block_starts: block_starts(options, path, timeline.steps, factors.growth.len()),
                failed_step,
                steps: std::mem::take(&mut steps),
            });
        }
    }

    let traces: Vec<Trace> = traces.into_iter().flatten().collect();
    let rows: Vec<Row> = timeline
        .row_points
        .iter()
        .zip(&mut rows)
        .map(|(&t, values)| {
            let spendable = stats::bands(&mut values.spendable);
            Row {
                step: t,
                month: month_label(plan.as_of + t as i64),
                age_months: plan.age_months + t as i64,
                price_level: timeline.price_level[t],
                failed_paths: values.failed,
                spendable_krw: spendable,
                investment_krw: stats::bands(&mut values.investment),
                principal_krw: stats::bands(&mut values.principal),
                net_worth_krw: stats::bands(&mut values.net_worth),
            }
        })
        .collect();
    let tax = taxes.map(|[mut nominal, mut real]| RunTax {
        nominal: nominal.bands(),
        real: real.bands(),
    });
    let years = years.map(|years| years.finish(plan));
    if !is_finite(&rows, tax.as_ref(), &traces)
        || !cashflow::is_finite(&[], years.as_deref().unwrap_or(&[]))
    {
        return Err(non_finite());
    }
    let arrival = |pct| arrival_step(&reached, pct, options.paths);
    Ok(Run {
        success: stats::probability(successes, options.paths),
        purchase_shortfall_paths: shortfalls,
        rows,
        tax,
        fi: FinancialIndependence {
            multiple: plan.fi_multiple,
            reached_paths: reached.iter().sum(),
            p25_step: arrival(25),
            p50_step: arrival(50),
            p75_step: arrival(75),
        },
        retirement: options.retirement_search.then(|| {
            input
                .searched
                .cloned()
                .unwrap_or_else(|| search(input, &market))
        }),
        years,
        traces: options.trace_paths.is_some().then_some(traces),
    })
}
