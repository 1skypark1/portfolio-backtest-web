//! The monthly loop (CONTRACT 10.3, 10.6): returns, income, spending, investing or withdrawing, rebalancing; and on top
//! of it the milestone of 10.13 and the search over retirement ages of 10.12.

use std::borrow::Cow;

use pbl_core::band::{breached_assets, is_breached};
use pbl_core::schedule::calendar_due;
use pbl_core::target::{moves_nothing, post_trade_weights};

use super::input::{AgeBound, Flow, Growth, Item, Options, Plan};
use super::material::{Factors, block_start};
use super::{
    AgeSuccess, FinancialIndependence, ForecastFailure, ForecastFailureReason as Reason,
    RetirementSearch, Row, Run, Trace, TraceStep, stats,
};
use crate::simulate::Rule;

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
    retirement: usize,
    pub price_level: Vec<f64>,
    income: Vec<f64>,
    outflow: Vec<f64>,
    /// The most that goes into the investment item; infinite without `monthlyInvestment`.
    invest_cap: Vec<f64>,
    /// `contributions[item][t]`: what that pension is to get in step `t` (nothing from retirement on).
    contributions: Vec<Vec<f64>>,
    /// The first step that may take an item out; 0 for an investment, so it is open from the start.
    open_from: Vec<i64>,
    /// The points that get a result row: 0 and every birthday (the last one is the end age).
    row_points: Vec<usize>,
}

/// Nominal multiple at point `t` of an amount typed in today's money.
fn growth_at(annual_pct: f64, t: usize) -> f64 {
    (1.0 + annual_pct / 100.0).powf(t as f64 / 12.0)
}

/// The first step of the age `age`; it can be before the plan starts.
fn first_step_of(plan: &Plan, age: i64) -> i64 {
    12 * age - plan.age_months + 1
}

/// The items among `flows` that step `t` holds when the retirement starts in step `retirement`, summed in input order.
fn flows_in(plan: &Plan, flows: &[Flow], t: usize, retirement: i64) -> f64 {
    let step = t as i64;
    let bound = |b: AgeBound| match b {
        AgeBound::Age(age) => first_step_of(plan, age),
        AgeBound::Retirement => retirement,
    };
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
/// the next step would cost if the retirement started there (10.13). `None` where that is nothing.
fn independence_targets(plan: &Plan, steps: usize) -> Vec<Option<f64>> {
    (0..steps)
        .map(|t| {
            let need = flows_in(plan, &plan.expenses, t + 1, t as i64 + 1);
            (need > 0.0).then_some(plan.fi_multiple * 12.0 * need * (1.0 - 1e-12))
        })
        .collect()
}

impl Timeline {
    /// The timeline of the plan with its retirement moved to `retirement_age`.
    pub fn new(plan: &Plan, retirement_age: i64) -> Timeline {
        let steps = (12 * plan.end_age - plan.age_months) as usize;
        let retirement = first_step_of(plan, retirement_age).max(1);
        let moving = |f: &dyn Fn(usize) -> f64| -> Vec<f64> {
            (0..=steps)
                .map(|t| if t == 0 { 0.0 } else { f(t) })
                .collect()
        };
        Timeline {
            steps,
            retirement: retirement as usize,
            price_level: (0..=steps)
                .map(|t| growth_at(plan.inflation_pct, t))
                .collect(),
            income: moving(&|t| flows_in(plan, &plan.incomes, t, retirement)),
            outflow: moving(&|t| flows_in(plan, &plan.expenses, t, retirement)),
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
}

/// One item along one path: an investment or a pension.
struct Holding {
    values: Vec<f64>,
    /// `C`: the money put in, shrunk by the share sold.
    principal: f64,
}

impl Clone for Holding {
    fn clone(&self) -> Holding {
        Holding {
            values: self.values.clone(),
            principal: self.principal,
        }
    }

    /// Reuses the buffer: the search copies a path's state once per candidate age.
    fn clone_from(&mut self, source: &Holding) {
        self.values.clone_from(&source.values);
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
        self.principal += amount;
    }

    /// Sells up to `need` won and returns what is still missing. A worthless item is skipped and keeps its principal.
    fn sell(&mut self, need: f64) -> f64 {
        let value = self.value();
        if value <= 0.0 || need <= 0.0 {
            return need;
        }
        if value <= need {
            self.values.fill(0.0);
            self.principal = 0.0;
            return need - value;
        }
        let kept = 1.0 - need / value;
        self.values.iter_mut().for_each(|v| *v *= kept);
        self.principal *= kept;
        0.0
    }

    fn rebalance(&mut self, item: &Item, step: usize, month_number: i64) {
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
        let banded = |band: f64, full: bool| {
            // Asked before the list is built: most months nothing is outside, and the search asks many times.
            let outside = self
                .values
                .iter()
                .zip(target)
                .zip(bounds)
                .any(|((h, &t), b)| is_breached(h / value, t, b, band));
            outside.then(|| {
                let breached = breached_assets(&self.values, value, target, bounds, band);
                let held: Vec<f64> = self.values.iter().map(|h| h / value).collect();
                Cow::Owned(post_trade_weights(
                    target,
                    &held,
                    (!full).then_some(&breached[..]),
                ))
            })
        };
        // Borrowed: a restore runs often enough in the search to be worth not copying the target.
        let restore = || Some(Cow::Borrowed(target.as_slice()));
        let weights = match *rule {
            Rule::None => None,
            Rule::Calendar { step: every } => calendar_due(true, month_number, every)
                .then(restore)
                .flatten(),
            Rule::Interval { months } => (step as i64 % months == 0).then(restore).flatten(),
            Rule::Band { band, full } => banded(band, full),
            // The restores on the first session of January and July move to the month end just before them.
            Rule::Composite { band, full } => {
                if month_number == 6 || month_number == 12 {
                    restore()
                } else {
                    banded(band, full)
                }
            }
        };
        let Some(weights) = weights else {
            return;
        };
        if moves_nothing(value, &self.values, &weights) {
            return;
        }
        for (held, weight) in self.values.iter_mut().zip(weights.iter()) {
            *held = weight * value;
        }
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

fn non_finite() -> ForecastFailure {
    ForecastFailure::new(
        Reason::NonFiniteResult,
        None,
        "계산 결과가 유한한 수가 아닙니다. 입력과 데이터를 확인하세요.",
    )
}

/// Every number the run hands back (10.4 step 7). Path states that no percentile or record shows are not looked at.
fn is_finite(rows: &[Row], traces: &[Trace]) -> bool {
    let finite = |values: &[f64]| values.iter().all(|v| v.is_finite());
    let bands = |b: &stats::Bands| finite(&[b.p5, b.p25, b.p50, b.p75, b.p95]);
    rows.iter().all(|r| {
        r.price_level.is_finite()
            && bands(&r.spendable_krw)
            && bands(&r.investment_krw)
            && bands(&r.principal_krw)
            && bands(&r.net_worth_krw)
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

fn month_label(index: i64) -> String {
    format!(
        "{:04}-{:02}",
        index.div_euclid(12),
        index.rem_euclid(12) + 1
    )
}

/// The cash and the items of one path at one point.
struct State {
    cash: f64,
    holdings: Vec<Holding>,
}

impl State {
    /// Point 0: every amount split over its target weights.
    fn initial(plan: &Plan) -> State {
        State {
            cash: plan.cash,
            holdings: plan
                .assets
                .iter()
                .map(|item| Holding {
                    values: item.target().iter().map(|w| item.amount * w).collect(),
                    principal: item.amount,
                })
                .collect(),
        }
    }

    fn copy_from(&mut self, source: &State) {
        self.cash = source.cash;
        self.holdings.clone_from(&source.holdings);
    }

    /// Point `t` can spend what the next step may take out.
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
        now
    }
}

/// What every path of one run shares.
struct Market<'a> {
    plan: &'a Plan,
    factors: &'a Factors<'a>,
    /// What material month `m` multiplies used asset `a` by, `returnAdjustPct` included: `growth[m][a]`.
    growth: Vec<Vec<f64>>,
    cash_factor: f64,
    fixed_factors: Vec<f64>,
}

impl<'a> Market<'a> {
    fn new(input: &Input<'a>) -> Market<'a> {
        let monthly = |pct: f64| (1.0 + pct / 100.0).powf(1.0 / 12.0);
        let adjust = monthly(input.adjust_pct);
        let adjustments: Vec<f64> = input
            .factors
            .asset_ids
            .iter()
            .map(|id| if id == UNADJUSTED_ASSET { 1.0 } else { adjust })
            .collect();
        Market {
            plan: input.plan,
            factors: input.factors,
            growth: input
                .factors
                .growth
                .iter()
                .map(|month| month.iter().zip(&adjustments).map(|(g, a)| g * a).collect())
                .collect(),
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

    /// The material month step `t` uses on a path with these block starts.
    fn material(&self, block_starts: &[usize], t: usize) -> usize {
        (block_starts[(t - 1) / 12] + (t - 1) % 12) % self.factors.growth.len()
    }

    /// Step `t` (10.6). Returns whether the path ran out of money in it, which leaves it with nothing.
    fn step(&self, state: &mut State, timeline: &Timeline, t: usize, material: usize) -> bool {
        let plan = self.plan;
        let State { cash, holdings } = state;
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
                        *value *= self.growth[material][a];
                    }
                }
                Growth::Fixed { .. } => holding.values.iter_mut().for_each(|v| *v *= fixed),
            }
        }
        // 2. Income, and the employer's pension money, which does not pass through it.
        let (income, outflow) = (timeline.income[t], timeline.outflow[t]);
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
        let surplus = income - outflow;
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
            let mut need = outflow - income;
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
                        need = holding.sell(need);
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
        } else {
            let month_number = (plan.as_of + t as i64).rem_euclid(12) + 1;
            for (item, holding) in plan.assets.iter().zip(holdings) {
                holding.rebalance(item, t, month_number);
            }
        }
        failed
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

/// How many paths succeed with each candidate age, `currentAge ..= endAge - 1` (10.12). Every candidate is the plan with
/// only its retirement moved, and a step before both retirements is the same for two candidates, so each path is walked
/// once up to each retirement in turn and only the rest is run per candidate. What a later ticket ties to the retirement
/// must likewise change nothing before it.
fn search(input: &Input<'_>, market: &Market<'_>) -> RetirementSearch {
    let Input { plan, options, .. } = *input;
    let current_age = plan.age_months / 12;
    let timelines: Vec<Timeline> = (current_age..plan.end_age)
        .map(|age| Timeline::new(plan, age))
        .collect();
    let mut successes = vec![0; timelines.len()];
    let mut walked = State::initial(plan);
    let mut rest = State::initial(plan);
    let start = State::initial(plan);
    for path in 0..options.paths {
        let starts = block_starts(
            options,
            path,
            input.timeline.steps,
            input.factors.growth.len(),
        );
        walked.copy_from(&start);
        let (mut done, mut broke) = (0, false);
        for (timeline, count) in timelines.iter().zip(&mut successes) {
            while !broke && done + 1 < timeline.retirement {
                done += 1;
                let material = market.material(&starts, done);
                broke = market.step(&mut walked, timeline, done, material);
            }
            if broke {
                // Out of money before this retirement, so before every later one too.
                continue;
            }
            rest.copy_from(&walked);
            let failed = (timeline.retirement..=timeline.steps)
                .any(|t| market.step(&mut rest, timeline, t, market.material(&starts, t)));
            *count += usize::from(!failed);
        }
    }
    let threshold = plan.success_threshold_pct;
    let ages = current_age..plan.end_age;
    RetirementSearch {
        threshold_pct: threshold,
        // Compared without a division, and the first one wins even if a later one falls short again.
        earliest_age: ages
            .clone()
            .zip(&successes)
            .find(|&(_, &n)| n as f64 * 100.0 >= threshold * options.paths as f64)
            .map(|(age, _)| age),
        by_age: ages
            .zip(&successes)
            .map(|(age, &n)| AgeSuccess {
                age,
                success: stats::probability(n, options.paths),
            })
            .collect(),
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
    let targets = independence_targets(plan, timeline.steps);
    // How many paths first reach the target at each point.
    let mut reached = vec![0; targets.len()];

    for path in 0..options.paths {
        let trace_at = wanted.iter().position(|&p| p == path);
        let block_starts = block_starts(options, path, timeline.steps, factors.growth.len());
        let mut state = State::initial(plan);
        let mut steps = Vec::new();
        let record = |steps: &mut Vec<TraceStep>,
                      t: usize,
                      material: Option<usize>,
                      flows: (f64, f64),
                      state: &State| {
            let now = state.point(plan, timeline, t);
            steps.push(TraceStep {
                step: t,
                material: material.map(|m| factors.labels[m].clone()),
                inflow_krw: flows.0,
                outflow_krw: flows.1,
                tax_krw: 0.0,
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
            record(&mut steps, 0, None, (0.0, 0.0), &state);
        }

        for t in 1..=timeline.steps {
            if failed_step.is_some() {
                keep(&mut rows, t, Point::default(), true);
                continue;
            }
            let material = market.material(&block_starts, t);
            let failed = market.step(&mut state, timeline, t, material);
            if failed {
                failed_step = Some(t);
            }
            keep(&mut rows, t, state.point(plan, timeline, t), failed);
            if trace_at.is_some() {
                let flows = (timeline.income[t], timeline.outflow[t]);
                record(&mut steps, t, Some(material), flows, &state);
            }
        }
        successes += usize::from(failed_step.is_none());
        if let Some(at) = trace_at {
            traces[at] = Some(Trace {
                path,
                block_starts,
                failed_step,
                steps,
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
    if !is_finite(&rows, &traces) {
        return Err(non_finite());
    }
    let arrival = |pct| arrival_step(&reached, pct, options.paths);
    Ok(Run {
        success: stats::probability(successes, options.paths),
        rows,
        fi: FinancialIndependence {
            multiple: plan.fi_multiple,
            reached_paths: reached.iter().sum(),
            p25_step: arrival(25),
            p50_step: arrival(50),
            p75_step: arrival(75),
        },
        retirement: options.retirement_search.then(|| search(input, &market)),
        traces: options.trace_paths.is_some().then_some(traces),
    })
}
