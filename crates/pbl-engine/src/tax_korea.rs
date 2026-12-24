//! The `korea` tax path (docs/CONTRACT.md section 4, interpretations 14, 15 and 17).
//!
//! Realised gains are measured in nominal won: the cost basis `B_a` of each asset is a won moving average, every
//! purchase is converted at that day's `kappa` (won per engine unit, `fx_t` or with `fxApplied` the start-date rate).
//! Gains net within one calendar year, the tax of a sale is the increment `f(X after) - f(X before)` with
//! `f(X) = rate * max(0, X - deduction)`, and a loss sale can therefore refund tax paid earlier that year.

/// `taxRatePct`, `taxDeductionKrw` and `dividendWithholdingPct` in the units the loop uses (rate as a fraction).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct KoreaParams {
    pub rate: f64,
    pub deduction_krw: f64,
    pub withholding_pct: f64,
}

/// One calendar year of the estimate, in nominal won.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct YearRow {
    pub realized_krw: f64,
    pub tax_krw: f64,
    pub dividend_krw: f64,
}

/// `f(X) = rate * max(0, X - deduction)`: the won tax on a year's cumulative realised gain.
pub fn gain_tax(rate: f64, deduction_krw: f64, x: f64) -> f64 {
    rate * (x - deduction_krw).max(0.0)
}

/// Realised gain in won of selling `holdings[a] - weights[a] * v` (where positive) of each asset, on a won moving
/// average cost `basis`; `kappa` is won per unit of `holdings` (1 where they are already in won).
pub fn realized_gain(holdings: &[f64], basis: &[f64], weights: &[f64], v: f64, kappa: f64) -> f64 {
    let mut gain = 0.0;
    for a in 0..holdings.len() {
        let sold = holdings[a] - weights[a] * v;
        if sold > 0.0 && holdings[a] > 0.0 {
            gain += sold * (kappa - basis[a] / holdings[a]);
        }
    }
    gain
}

/// The value left after trading to `weights` when the trades' costs and the tax on the realised gain come out of it:
/// solves `V' = V - c * sum|w_a V' - h_a| - tax(V')` with `tax(V') = (f(X + gain(V')) - f(X)) / kappa`.
///
/// The residual `R(v) = V - cost(v) - tax(v) - v` is strictly decreasing while `c + rate < 1`, but the root can lie
/// above `V` when a loss sale refunds tax, so the bracket is `[0, V + f(X) / kappa]` (the refund never exceeds the tax
/// already paid this year). Plain bisection: a fixed-point iteration can fail to converge for a large loss.
#[allow(clippy::too_many_arguments)]
pub fn post_trade_value(
    total: f64,
    holdings: &[f64],
    basis: &[f64],
    weights: &[f64],
    cost_rate: f64,
    kappa: f64,
    rate: f64,
    deduction_krw: f64,
    x: f64,
) -> f64 {
    if cost_rate == 0.0 && rate == 0.0 {
        return total;
    }
    let paid_before = gain_tax(rate, deduction_krw, x);
    let f = |v: f64| {
        let traded: f64 = (0..holdings.len())
            .map(|a| (weights[a] * v - holdings[a]).abs())
            .sum();
        let gain = realized_gain(holdings, basis, weights, v, kappa);
        let tax = (gain_tax(rate, deduction_krw, x + gain) - paid_before) / kappa;
        total - cost_rate * traded - tax - v
    };
    let mut low = 0.0;
    let mut high = total + paid_before / kappa;
    for _ in 0..300 {
        let mid = 0.5 * (low + high);
        if mid <= low || mid >= high {
            break;
        }
        if f(mid) > 0.0 {
            low = mid;
        } else {
            high = mid;
        }
    }
    0.5 * (low + high)
}

/// What happened to the positions on one trading day, for the FIFO reference columns (interpretation 16). All
/// per-asset vectors are in engine units and aligned with the held assets; `row` is the day offset from the start.
#[derive(Debug, Clone, PartialEq)]
pub struct DayRecord {
    pub row: usize,
    /// Won per engine unit on this day.
    pub kappa: f64,
    /// Market move applied in step ① (`fxApplied` includes the currency).
    pub movement: Vec<f64>,
    /// Distribution yield `y` of step ②.
    pub yield_rate: Vec<f64>,
    /// `h * y / (1 + y)` of step ②, signed. Paid out as cash or reinvested depending on the option.
    pub paid: Vec<f64>,
    /// Purchase of step ③ (or the opening purchase on the first row).
    pub contribution: Vec<f64>,
    /// Signed trade of step ④. Zero when no rebalance happened.
    pub trade: Vec<f64>,
}

/// What the loop leaves behind for the result assembly.
#[derive(Debug, Clone, PartialEq)]
pub struct KoreaOutcome {
    pub start_year: i32,
    pub years: Vec<YearRow>,
    /// `sum_a (h_a * kappa_end - B_a)` at the last close, assets only.
    pub unrealized_moving_average_krw: f64,
    pub basis_clipped: bool,
    pub ledger: Vec<DayRecord>,
}

/// The calendar year of a `YYYY-MM-DD` date.
pub fn year_of(date: &str) -> i32 {
    date.get(0..4).and_then(|y| y.parse().ok()).unwrap_or(0)
}

pub struct KoreaState {
    pub params: KoreaParams,
    /// Won moving-average cost basis per asset.
    pub basis: Vec<f64>,
    start_year: i32,
    year: i32,
    /// Realised gain so far in `year`.
    x: f64,
    years: Vec<YearRow>,
    basis_clipped: bool,
    ledger: Vec<DayRecord>,
}

impl KoreaState {
    pub fn new(k: usize, start_year: i32, end_year: i32, params: KoreaParams) -> Self {
        let rows = (end_year - start_year + 1).max(1) as usize;
        KoreaState {
            params,
            basis: vec![0.0; k],
            start_year,
            year: start_year,
            x: 0.0,
            years: vec![YearRow::default(); rows],
            basis_clipped: false,
            ledger: Vec::new(),
        }
    }

    /// Won tax on a year's cumulative realised gain.
    pub fn tax_of(&self, x: f64) -> f64 {
        gain_tax(self.params.rate, self.params.deduction_krw, x)
    }

    fn row(&mut self, year: i32) -> &mut YearRow {
        let at = ((year - self.start_year).max(0) as usize).min(self.years.len() - 1);
        &mut self.years[at]
    }

    /// Opens the record of a new day (the loop calls this once per funded row).
    pub fn begin_day(&mut self, row: usize, kappa: f64, k: usize) {
        self.ledger.push(DayRecord {
            row,
            kappa,
            movement: vec![0.0; k],
            yield_rate: vec![0.0; k],
            paid: vec![0.0; k],
            contribution: vec![0.0; k],
            trade: vec![0.0; k],
        });
    }

    pub fn today(&mut self) -> &mut DayRecord {
        self.ledger.last_mut().expect("begin_day was called")
    }

    /// A distribution of `paid` engine units (signed) on a date of `year`. Only a positive one is money received.
    pub fn distribute(
        &mut self,
        a: usize,
        year: i32,
        y: f64,
        paid: f64,
        kappa: f64,
        reinvest: bool,
    ) {
        if y > 0.0 {
            self.row(year).dividend_krw += paid * kappa;
        }
        if reinvest {
            let next = self.basis[a] + paid * kappa;
            if next < 0.0 {
                self.basis_clipped = true;
            }
            self.basis[a] = next.max(0.0);
        }
        let record = self.today();
        record.yield_rate[a] = y;
        record.paid[a] = paid;
    }

    /// The value after a trade to `weights` (see [`post_trade_value`]), with this year's running gain.
    pub fn solve(
        &self,
        total: f64,
        holdings: &[f64],
        weights: &[f64],
        cost_rate: f64,
        kappa: f64,
    ) -> f64 {
        post_trade_value(
            total,
            holdings,
            &self.basis,
            weights,
            cost_rate,
            kappa,
            self.params.rate,
            self.params.deduction_krw,
            self.x,
        )
    }

    /// Books a sale event of `date_year`: returns `(realised won, tax won)` and moves the year's running gain.
    pub fn book_event(
        &mut self,
        year: i32,
        holdings: &[f64],
        weights: &[f64],
        v: f64,
        kappa: f64,
    ) -> (f64, f64) {
        if year != self.year {
            self.year = year;
            self.x = 0.0;
        }
        let gain = realized_gain(holdings, &self.basis, weights, v, kappa);
        let tax = self.tax_of(self.x + gain) - self.tax_of(self.x);
        self.x += gain;
        let row = self.row(year);
        row.realized_krw += gain;
        row.tax_krw += tax;
        (gain, tax)
    }

    /// Prepares the event's year without booking (the solver reads `x`, which must belong to the event's year).
    pub fn enter_year(&mut self, year: i32) {
        if year != self.year {
            self.year = year;
            self.x = 0.0;
        }
    }

    pub fn finish(self, unrealized_moving_average_krw: f64) -> KoreaOutcome {
        KoreaOutcome {
            start_year: self.start_year,
            years: self.years,
            unrealized_moving_average_krw,
            basis_clipped: self.basis_clipped,
            ledger: self.ledger,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(deduction: f64) -> KoreaState {
        KoreaState::new(
            2,
            2023,
            2023,
            KoreaParams {
                rate: 0.22,
                deduction_krw: deduction,
                withholding_pct: 15.0,
            },
        )
    }

    #[test]
    fn single_sale_with_deduction_matches_the_contract_example() {
        // Contract example korea_tax_single_sale_deduction: A 24,000 (basis 12,000 USD at 1000 won), B 6,000.
        let mut s = state(2_500_000.0);
        s.basis = [12_000.0 * 1000.0, 3_000.0 * 1000.0].to_vec();
        s.enter_year(2023);
        let h = [24_000.0, 6_000.0];
        let v = s.solve(30_000.0, &h, &[0.5, 0.5], 0.0, 1000.0);
        assert!((v - 27_910.0 / 0.945).abs() < 1e-9, "{v}");
        let (gain, tax) = s.book_event(2023, &h, &[0.5, 0.5], v, 1000.0);
        assert!((gain / 1000.0 - 4_616.402116402).abs() < 1e-6, "{gain}");
        assert!((tax / 1000.0 - 465.608465608).abs() < 1e-6, "{tax}");
    }

    #[test]
    fn a_loss_sale_refunds_and_the_post_value_can_exceed_the_pre_value() {
        // 10,000,000 won already realised this year (tax 2,200,000 won paid). A is worth 10,000 USD on a basis of
        // 20,000,000 won; selling down to a 25% weight realises (A - 0.25 v) * (1000 - 2000) won, a refund.
        let mut s = state(0.0);
        s.basis = [20_000.0 * 1000.0, 10_000.0 * 1000.0].to_vec();
        s.enter_year(2023);
        s.x = 10_000_000.0;
        let h = [10_000.0, 10_000.0];
        let w = [0.25, 0.75];
        let v = s.solve(20_000.0, &h, &w, 0.0, 1000.0);
        // v = 20,000 + 0.22 * (10,000 - 0.25 v)  =>  v = 22,200 / 1.055
        assert!((v - 22_200.0 / 1.055).abs() < 1e-9, "{v}");
        assert!(v > 20_000.0);
        let (gain, tax) = s.book_event(2023, &h, &w, v, 1000.0);
        assert!(gain < 0.0 && tax < 0.0, "{gain} {tax}");
    }
}
