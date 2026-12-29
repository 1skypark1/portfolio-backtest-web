//! Cash flow (CONTRACT 10.14): the dividends the latest year of distributions would pay on today's holdings, and the
//! income, spending, dividends, withdrawals and tax of every calendar year.

use serde::Serialize;

use super::input::{AgeBound, Growth, Plan};
use super::material::Factors;
use super::simulate::{Timeline, bound_step, month_label};
use super::stats;

/// One of the next twelve months. The dividends are one entry per investment item, `None` where they are unknown.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NextMonth {
    pub step: usize,
    pub month: String,
    pub income_krw: f64,
    pub spending_krw: f64,
    pub loan_krw: f64,
    pub housing_one_off_krw: f64,
    pub dividends: Vec<Option<Dividend>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dividend {
    pub gross_krw: f64,
    pub net_krw: f64,
}

/// The flows of one calendar year. Income, spending, loan and the one-off of housing are the planned amounts; dividends,
/// withdrawals and tax are the median over the paths.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YearFlows {
    pub income_krw: f64,
    pub spending_krw: f64,
    pub loan_krw: f64,
    pub housing_one_off_krw: f64,
    /// `None` when no investment distributes anything that is known.
    pub dividend_krw: Option<f64>,
    pub withdrawal_krw: f64,
    pub tax_krw: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YearRow {
    pub year: i64,
    /// The steps of the plan in this calendar year.
    pub months: usize,
    pub failed_paths: usize,
    /// Dividends over spending, nominal; `None` without spending or without dividends to compare.
    pub coverage: Option<f64>,
    /// Some investments have a fixed return, whose dividends are not known.
    pub dividend_partial: bool,
    pub nominal: YearFlows,
    pub real: YearFlows,
    /// `retirement`, `pensionStart`, `loanEnd`, in that order, each at most once.
    pub marks: Vec<&'static str>,
}

/// For every investment item, whether its dividends are known (it holds ETFs).
fn investments_hold_etfs(plan: &Plan) -> impl Iterator<Item = bool> {
    plan.assets
        .iter()
        .filter(|item| !item.is_pension())
        .map(|item| matches!(item.growth, Growth::Mix { .. }))
}

/// The planned spending of step `t`: the expense items, the rent and the upkeep; the loan is shown apart (10.14).
fn spending(timeline: &Timeline, t: usize) -> f64 {
    timeline.spending[t] + timeline.housing.rent[t] + timeline.housing.upkeep[t]
}

/// The next `min(12, T)` months: the planned amounts, and the latest year of distributions paid on point 0's holdings.
pub fn next12(plan: &Plan, timeline: &Timeline, factors: &Factors<'_>) -> Vec<NextMonth> {
    (1..=timeline.steps.min(12))
        .map(|t| {
            let calendar = (plan.as_of + t as i64).rem_euclid(12);
            // The one of the latest twelve material months that shares the step's calendar month.
            let recent = factors
                .recent
                .iter()
                .find(|month| month.calendar_month == calendar);
            let dividends = plan
                .assets
                .iter()
                .filter(|item| !item.is_pension())
                .map(|item| {
                    let Growth::Mix { assets, target, .. } = &item.growth else {
                        return None;
                    };
                    let recent = recent?;
                    let mut gross = 0.0;
                    for (&a, &weight) in assets.iter().zip(target) {
                        let held = item.amount * weight;
                        gross += (held * recent.paid_per_won[a]?).max(0.0);
                    }
                    let rate = plan.tax.map_or(0.0, |tax| tax.withholding);
                    Some(Dividend {
                        gross_krw: gross,
                        net_krw: gross * (1.0 - rate),
                    })
                })
                .collect();
            NextMonth {
                step: t,
                month: month_label(plan.as_of + t as i64),
                income_krw: timeline.income[t],
                spending_krw: spending(timeline, t),
                loan_krw: timeline.housing.repayment[t],
                housing_one_off_krw: timeline.housing.one_off(t),
                dividends,
            }
        })
        .collect()
}

/// What one step of one path adds to its calendar year.
#[derive(Debug, Clone, Copy, Default)]
pub struct StepFlows {
    pub dividend: f64,
    pub withdrawal: f64,
    pub tax: f64,
}

impl StepFlows {
    fn add(&mut self, step: StepFlows, price_level: f64) {
        self.dividend += step.dividend / price_level;
        self.withdrawal += step.withdrawal / price_level;
        self.tax += step.tax / price_level;
    }
}

/// One calendar year of the plan: what does not depend on the path, and the per-path sums to take the median of.
struct Year {
    year: i64,
    first: usize,
    last: usize,
    /// Nominal, then in today's money (each step divided by its price level).
    income: [f64; 2],
    spending: [f64; 2],
    loan: [f64; 2],
    one_off: [f64; 2],
    marks: Vec<&'static str>,
    failed: usize,
    /// `[nominal, real]` of the dividends, withdrawals and tax of every path.
    values: [[Vec<f64>; 3]; 2],
}

/// Collects the yearly rows of one run while its paths are walked.
pub struct Years {
    years: Vec<Year>,
    /// The index of the year of each step; index 0 is unused.
    year_of: Vec<usize>,
    /// The sums of the path being walked, `[nominal, real]` per year.
    path: Vec<[StepFlows; 2]>,
}

/// The steps that start the retirement and a pension or end a loan (10.14 item 2, `marks`).
fn mark_steps(plan: &Plan, timeline: &Timeline) -> [(&'static str, Vec<usize>); 3] {
    let inside = |step: i64| (step >= 1 && step <= timeline.steps as i64).then_some(step as usize);
    let retirement = timeline.retirement as i64;
    let pension_incomes = plan
        .incomes
        .iter()
        .filter(|f| f.pension)
        .filter_map(|f| f.from)
        .map(|from: AgeBound| bound_step(plan, from, retirement));
    let pension_assets = plan
        .assets
        .iter()
        .zip(&timeline.open_from)
        .filter(|(item, _)| item.is_pension())
        .map(|(_, &step)| step);
    [
        ("retirement", inside(retirement).into_iter().collect()),
        (
            "pensionStart",
            pension_incomes
                .chain(pension_assets)
                .filter_map(inside)
                .collect(),
        ),
        ("loanEnd", timeline.housing.loan_ends.clone()),
    ]
}

impl Years {
    pub fn new(plan: &Plan, timeline: &Timeline, paths: usize) -> Years {
        let mut years: Vec<Year> = Vec::new();
        let mut year_of = vec![0];
        for t in 1..=timeline.steps {
            let year = (plan.as_of + t as i64).div_euclid(12);
            if years.last().is_none_or(|y| y.year != year) {
                let v = || Vec::with_capacity(paths);
                years.push(Year {
                    year,
                    first: t,
                    last: t,
                    income: [0.0; 2],
                    spending: [0.0; 2],
                    loan: [0.0; 2],
                    one_off: [0.0; 2],
                    marks: Vec::new(),
                    failed: 0,
                    values: [[v(), v(), v()], [v(), v(), v()]],
                });
            }
            let at = years.len() - 1;
            year_of.push(at);
            let current = &mut years[at];
            current.last = t;
            for (k, level) in [1.0, timeline.price_level[t]].into_iter().enumerate() {
                current.income[k] += timeline.income[t] / level;
                current.spending[k] += spending(timeline, t) / level;
                current.loan[k] += timeline.housing.repayment[t] / level;
                current.one_off[k] += timeline.housing.one_off(t) / level;
            }
        }
        for (mark, steps) in mark_steps(plan, timeline) {
            for t in steps {
                let marks = &mut years[year_of[t]].marks;
                if !marks.contains(&mark) {
                    marks.push(mark);
                }
            }
        }
        let path = vec![Default::default(); years.len()];
        Years {
            years,
            year_of,
            path,
        }
    }

    pub fn start_path(&mut self) {
        self.path.fill(Default::default());
    }

    pub fn step(&mut self, t: usize, flows: StepFlows, price_level: f64) {
        let sums = &mut self.path[self.year_of[t]];
        sums[0].add(flows, 1.0);
        sums[1].add(flows, price_level);
    }

    /// A step the path failed in, and every one after it, added nothing.
    pub fn end_path(&mut self, failed_step: Option<usize>) {
        for (year, sums) in self.years.iter_mut().zip(&self.path) {
            year.failed += usize::from(failed_step.is_some_and(|t| t <= year.last));
            for (values, sum) in year.values.iter_mut().zip(sums) {
                values[0].push(sum.dividend);
                values[1].push(sum.withdrawal);
                values[2].push(sum.tax);
            }
        }
    }

    pub fn finish(self, plan: &Plan) -> Vec<YearRow> {
        let investments = investments_hold_etfs(plan).count();
        let etf = investments_hold_etfs(plan).filter(|&etf| etf).count();
        let unknown = investments > 0 && etf == 0;
        let partial = etf > 0 && etf < investments;
        self.years
            .into_iter()
            .map(|mut year| {
                let [nominal, real] = [0, 1].map(|k| {
                    let [dividend, withdrawal, tax] = &mut year.values[k];
                    YearFlows {
                        income_krw: year.income[k],
                        spending_krw: year.spending[k],
                        loan_krw: year.loan[k],
                        housing_one_off_krw: year.one_off[k],
                        dividend_krw: (!unknown).then(|| stats::median(dividend)),
                        withdrawal_krw: stats::median(withdrawal),
                        tax_krw: stats::median(tax),
                    }
                });
                YearRow {
                    year: year.year,
                    months: year.last - year.first + 1,
                    failed_paths: year.failed,
                    coverage: nominal
                        .dividend_krw
                        .filter(|_| nominal.spending_krw > 0.0)
                        .map(|d| d / nominal.spending_krw),
                    dividend_partial: partial,
                    nominal,
                    real,
                    marks: year.marks,
                }
            })
            .collect()
    }
}

/// Every number of the cash flow (10.4 step 7).
pub fn is_finite(next12: &[NextMonth], years: &[YearRow]) -> bool {
    let flows = |f: &YearFlows| {
        [
            f.income_krw,
            f.spending_krw,
            f.loan_krw,
            f.housing_one_off_krw,
            f.withdrawal_krw,
            f.tax_krw,
        ]
        .into_iter()
        .chain(f.dividend_krw)
        .all(f64::is_finite)
    };
    next12.iter().all(|m| {
        [
            m.income_krw,
            m.spending_krw,
            m.loan_krw,
            m.housing_one_off_krw,
        ]
        .into_iter()
        .chain(
            m.dividends
                .iter()
                .flatten()
                .flat_map(|d| [d.gross_krw, d.net_krw]),
        )
        .all(f64::is_finite)
    }) && years
        .iter()
        .all(|y| flows(&y.nominal) && flows(&y.real) && y.coverage.is_none_or(f64::is_finite))
}
