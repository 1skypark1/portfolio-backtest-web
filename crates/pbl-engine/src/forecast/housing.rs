//! Homes (CONTRACT 10.9): rent with its deposit, a purchase with its loan and upkeep, and the sale that ends a home.
//! Nothing here depends on the path or on the retirement age, so it is one schedule per plan.

use super::input::{AgeBound, Home, Loan, Plan};
use super::simulate::{bound_step, growth_at};

/// What the homes of a plan do in every step. Index 0 is point 0, where nothing moves.
#[derive(Clone)]
pub struct Schedule {
    pub rent: Vec<f64>,
    pub upkeep: Vec<f64>,
    /// The repayment of the loan.
    pub repayment: Vec<f64>,
    /// A new deposit, or what a renewal adds to it.
    pub deposit_paid: Vec<f64>,
    /// The deposit back on leaving, or what a renewal gives back of it.
    pub deposit_returned: Vec<f64>,
    /// The household's own money in a purchase.
    pub bought: Vec<f64>,
    /// A sale after paying off the loan; negative when the sale does not cover it.
    pub sold: Vec<f64>,
    /// At each point, what is tied up in the home: the deposit, or the home less what is owed on it.
    pub equity: Vec<f64>,
    /// The steps that buy a home.
    pub purchase: Vec<bool>,
    /// The steps in which a loan ends, by its last repayment or by the sale.
    pub loan_ends: Vec<usize>,
}

/// The repayment and what is still owed after `j` repayments of a loan of `amount` won.
struct Annuity {
    amount: f64,
    rate: f64,
    months: usize,
    payment: f64,
}

impl Annuity {
    fn new(loan: &Loan, amount: f64) -> Annuity {
        let monthly = loan.annual_rate_pct / 1200.0;
        // A rate so small that 1 + i is 1 has no annuity formula (10.18 item 37).
        let rate = if 1.0 + monthly == 1.0 { 0.0 } else { monthly };
        let months = loan.months;
        let payment = if rate == 0.0 {
            amount / months as f64
        } else {
            amount * rate / (1.0 - (1.0 + rate).powf(-(months as f64)))
        };
        Annuity {
            amount,
            rate,
            months,
            payment,
        }
    }

    fn owed(&self, j: usize) -> f64 {
        if j >= self.months {
            0.0
        } else if self.rate == 0.0 {
            self.amount - j as f64 * self.payment
        } else {
            let grown = (1.0 + self.rate).powf(j as f64);
            self.amount * grown - self.payment * (grown - 1.0) / self.rate
        }
    }
}

impl Schedule {
    pub fn new(plan: &Plan, steps: usize) -> Schedule {
        let zeros = || vec![0.0; steps + 1];
        let mut out = Schedule {
            rent: zeros(),
            upkeep: zeros(),
            repayment: zeros(),
            deposit_paid: zeros(),
            deposit_returned: zeros(),
            bought: zeros(),
            sold: zeros(),
            equity: zeros(),
            purchase: vec![false; steps + 1],
            loan_ends: Vec::new(),
        };
        // The step each stay starts in; the first one is lived in already.
        let starts: Vec<usize> = plan
            .stays
            .iter()
            .map(|stay| {
                stay.from.map_or(0, |age| {
                    bound_step(plan, AgeBound::Age(age), 0).max(1) as usize
                })
            })
            .collect();
        for (i, stay) in plan.stays.iter().enumerate() {
            let start = starts[i];
            let next = starts.get(i + 1).copied();
            // Monthly costs run to the step that moves out, which still pays the old home's (10.9).
            let last = next.unwrap_or(steps);
            match &stay.home {
                Home::Rented {
                    deposit,
                    rent,
                    growth_pct,
                } => {
                    let pct = growth_pct.unwrap_or(plan.inflation_pct);
                    // The point the running contract started at: amounts are fixed until it is renewed.
                    let mut contract = start;
                    let held = deposit * growth_at(pct, start);
                    if start > 0 {
                        out.deposit_paid[start] += held;
                    }
                    out.equity[start] = held;
                    for t in start + 1..=last {
                        out.rent[t] = rent * growth_at(pct, contract);
                        let moving = next == Some(t);
                        if t == contract + 24 && !moving {
                            let change =
                                deposit * growth_at(pct, t) - deposit * growth_at(pct, contract);
                            if change > 0.0 {
                                out.deposit_paid[t] += change;
                            } else {
                                out.deposit_returned[t] += -change;
                            }
                            contract = t;
                        }
                        if !moving {
                            out.equity[t] = deposit * growth_at(pct, contract);
                        }
                    }
                    if let Some(t) = next {
                        out.deposit_returned[t] += deposit * growth_at(pct, contract);
                    }
                }
                Home::Owned {
                    price,
                    growth_pct,
                    acquisition_cost_pct,
                    upkeep_pct,
                    loan,
                } => {
                    let pct = growth_pct.unwrap_or(plan.inflation_pct);
                    let value = |t: usize| price * growth_at(pct, t);
                    // The loan is typed against today's price and grows with it up to the purchase.
                    let annuity = loan
                        .as_ref()
                        .map(|loan| Annuity::new(loan, loan.amount * growth_at(pct, start)));
                    let owed = |j: usize| annuity.as_ref().map_or(0.0, |a| a.owed(j));
                    if start > 0 {
                        out.bought[start] += value(start) * (1.0 + acquisition_cost_pct / 100.0)
                            - annuity.as_ref().map_or(0.0, |a| a.amount);
                        out.purchase[start] = true;
                    }
                    out.equity[start] = value(start) - owed(0);
                    for t in start + 1..=last {
                        let paid = t - start;
                        if let Some(a) = annuity.as_ref().filter(|a| paid <= a.months) {
                            out.repayment[t] = a.payment;
                        }
                        out.upkeep[t] = value(t) * upkeep_pct / 1200.0;
                        if next != Some(t) {
                            out.equity[t] = value(t) - owed(paid);
                        }
                    }
                    if let Some(t) = next {
                        out.sold[t] = value(t) - owed(t - start);
                    }
                    if let Some(a) = &annuity {
                        let end = (start + a.months).min(next.unwrap_or(usize::MAX));
                        if end <= steps {
                            out.loan_ends.push(end);
                        }
                    }
                }
            }
        }
        out
    }

    /// What leaves in step `t` for the home every month.
    pub fn monthly(&self, t: usize) -> [f64; 3] {
        [self.rent[t], self.upkeep[t], self.repayment[t]]
    }

    /// The one-off money of step `t` as it leaves the household: a purchase and deposits, less what came back (10.14).
    pub fn one_off(&self, t: usize) -> f64 {
        self.bought[t] + self.deposit_paid[t] - self.deposit_returned[t] - self.sold[t]
    }
}
