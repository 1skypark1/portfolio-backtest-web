//! The monthly loop (CONTRACT 10.3, 10.6): returns, income, spending, investing or withdrawing, rebalancing.

use pbl_core::band::breached_assets;
use pbl_core::schedule::calendar_due;
use pbl_core::target::{moves_nothing, post_trade_weights};

use super::input::{AgeBound, Flow, Growth, Item, Options, Plan};
use super::material::{Factors, block_start};
use super::{ForecastFailure, ForecastFailureReason as Reason, Row, Run, Trace, TraceStep, stats};
use crate::simulate::Rule;

/// A shortfall up to this many won still counts as paid (10.6 step 6).
const SHORTFALL_TOLERANCE_KRW: f64 = 0.01;

/// The only asset the return adjustment leaves alone: ultra-short treasuries.
const UNADJUSTED_ASSET: &str = "SGOV";

/// Everything about a step that does not depend on the path. Index 0 is point 0, where nothing moves.
pub struct Timeline {
    /// `T`: the last step and point.
    pub steps: usize,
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

impl Timeline {
    pub fn new(plan: &Plan) -> Timeline {
        let steps = (12 * plan.end_age - plan.age_months) as usize;
        let first_step_of = |age: i64| 12 * age - plan.age_months + 1;
        let retirement = first_step_of(plan.retirement_age).max(1);
        let bound = |b: AgeBound| match b {
            AgeBound::Age(age) => first_step_of(age),
            AgeBound::Retirement => retirement,
        };
        let total = |flows: &[Flow], t: usize| {
            let step = t as i64;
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
        };
        let moving = |f: &dyn Fn(usize) -> f64| -> Vec<f64> {
            (0..=steps)
                .map(|t| if t == 0 { 0.0 } else { f(t) })
                .collect()
        };
        Timeline {
            steps,
            price_level: (0..=steps)
                .map(|t| growth_at(plan.inflation_pct, t))
                .collect(),
            income: moving(&|t| total(&plan.incomes, t)),
            outflow: moving(&|t| total(&plan.expenses, t)),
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
                .map(|item| item.access_age.map_or(0, first_step_of))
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
            let breached = breached_assets(&self.values, value, target, bounds, band);
            breached.contains(&true).then(|| {
                let held: Vec<f64> = self.values.iter().map(|h| h / value).collect();
                post_trade_weights(target, &held, (!full).then_some(&breached[..]))
            })
        };
        let restore = || Some(target.clone());
        let weights = match *rule {
            Rule::None => None,
            Rule::Calendar { step: every } => {
                calendar_due(true, month_number, every).then(|| target.clone())
            }
            Rule::Interval { months } => (step as i64 % months == 0).then(|| target.clone()),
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
        for (held, weight) in self.values.iter_mut().zip(&weights) {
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

pub fn run(input: &Input<'_>) -> Result<Run, ForecastFailure> {
    let Input {
        plan,
        timeline,
        factors,
        options,
        adjust_pct,
    } = *input;
    let months = factors.growth.len();
    let adjust = (1.0 + adjust_pct / 100.0).powf(1.0 / 12.0);
    let adjustments: Vec<f64> = factors
        .asset_ids
        .iter()
        .map(|id| if id == UNADJUSTED_ASSET { 1.0 } else { adjust })
        .collect();
    let cash_factor = (1.0 + plan.cash_rate_pct / 100.0).powf(1.0 / 12.0);
    let fixed_factors: Vec<f64> = plan
        .assets
        .iter()
        .map(|item| match item.growth {
            Growth::Fixed { annual_rate_pct } => (1.0 + annual_rate_pct / 100.0).powf(1.0 / 12.0),
            Growth::Mix { .. } => 1.0,
        })
        .collect();
    let blocks = timeline.steps.div_ceil(12);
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

    for path in 0..options.paths {
        let trace_at = wanted.iter().position(|&p| p == path);
        let block_starts: Vec<usize> = (0..blocks)
            .map(|b| block_start(options.seed, path, b, months))
            .collect();
        let mut cash = plan.cash;
        let mut holdings: Vec<Holding> = plan
            .assets
            .iter()
            .map(|item| Holding {
                values: item.target().iter().map(|w| item.amount * w).collect(),
                principal: item.amount,
            })
            .collect();
        // Point `t` can spend what the next step may take out.
        let point = |t: usize, cash: f64, holdings: &[Holding]| {
            let mut now = Point {
                spendable: cash,
                net_worth: cash,
                ..Point::default()
            };
            for ((item, holding), &open_from) in
                plan.assets.iter().zip(holdings).zip(&timeline.open_from)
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
        };
        let mut steps = Vec::new();
        let record = |steps: &mut Vec<TraceStep>,
                      t: usize,
                      material: Option<usize>,
                      flows: (f64, f64),
                      cash: f64,
                      holdings: &[Holding]| {
            let now = point(t, cash, holdings);
            steps.push(TraceStep {
                step: t,
                material: material.map(|m| factors.labels[m].clone()),
                inflow_krw: flows.0,
                outflow_krw: flows.1,
                tax_krw: 0.0,
                cash_krw: cash,
                assets_krw: holdings.iter().map(Holding::value).collect(),
                spendable_krw: now.spendable,
                net_worth_krw: now.net_worth,
            });
        };
        let mut failed_step = None;
        let mut next_row = 0;
        let mut keep = |rows: &mut Vec<RowValues>, t: usize, now: Point, failed: bool| {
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
        keep(&mut rows, 0, point(0, cash, &holdings), false);
        if trace_at.is_some() {
            record(&mut steps, 0, None, (0.0, 0.0), cash, &holdings);
        }

        for t in 1..=timeline.steps {
            if failed_step.is_some() {
                keep(&mut rows, t, Point::default(), true);
                continue;
            }
            let material = (block_starts[(t - 1) / 12] + (t - 1) % 12) % months;
            // 1. Returns. A distribution is already inside the total return, and untaxed it changes nothing.
            cash *= cash_factor;
            for ((item, holding), fixed) in
                plan.assets.iter().zip(&mut holdings).zip(&fixed_factors)
            {
                match &item.growth {
                    Growth::Mix { assets, .. } => {
                        for (value, &a) in holding.values.iter_mut().zip(assets) {
                            *value *= factors.growth[material][a] * adjustments[a];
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
                .zip(&mut holdings)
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
                    .zip(&mut holdings)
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
                cash += left;
            } else {
                let mut need = outflow - income;
                if cash >= need {
                    cash -= need;
                    need = 0.0;
                } else {
                    need -= cash;
                    cash = 0.0;
                }
                // Investments first, then pensions that are open, each in the order typed.
                for pensions in [false, true] {
                    for ((item, holding), &open_from) in plan
                        .assets
                        .iter()
                        .zip(&mut holdings)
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
                failed_step = Some(t);
                cash = 0.0;
                for holding in &mut holdings {
                    holding.values.fill(0.0);
                    holding.principal = 0.0;
                }
            } else {
                let month_number = (plan.as_of + t as i64).rem_euclid(12) + 1;
                for (item, holding) in plan.assets.iter().zip(&mut holdings) {
                    holding.rebalance(item, t, month_number);
                }
            }
            keep(&mut rows, t, point(t, cash, &holdings), failed);
            if trace_at.is_some() {
                record(
                    &mut steps,
                    t,
                    Some(material),
                    (income, outflow),
                    cash,
                    &holdings,
                );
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
    Ok(Run {
        success: stats::probability(successes, options.paths),
        rows,
        traces: options.trace_paths.is_some().then_some(traces),
    })
}
