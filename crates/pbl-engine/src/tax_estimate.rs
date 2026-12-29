//! First-in-first-out reference columns of the `korea` estimate (docs/CONTRACT.md section 4, interpretation 16).
//!
//! A pure function of the trade record the loop leaves behind: it never changes the path, which stays on the
//! moving-average basis. Each asset keeps a queue of lots `(value v, won cost C)` with cumulative scale factors
//! `value_scale` and `cost_scale` so daily market moves and distributions run in O(1) instead of rescaling every lot.
//! The true values always add up to the position, a market move scales every lot alike, a sale consumes the oldest
//! lots first, and a lot worth nothing (after a `-100%` day) is consumed first and realises its whole cost as a loss.

use std::collections::VecDeque;

use crate::tax_korea::{KoreaOutcome, TradeLedger, year_of};

const SCALE_MIN: f64 = 1e-100;
const SCALE_MAX: f64 = 1e100;

#[derive(Debug, Clone, Copy)]
struct Lot {
    /// Stored value in unscaled units; true value is `value * value_scale`.
    value: f64,
    /// Stored won cost in unscaled units; true cost is `cost * cost_scale`.
    cost: f64,
}

#[derive(Debug, Clone, Default)]
struct AssetLots {
    queue: VecDeque<Lot>,
    value_scale: f64,
    cost_scale: f64,
    /// Running sum of stored (unscaled) `lot.cost`; true total cost is `cost_sum * cost_scale`.
    cost_sum: f64,
}

impl AssetLots {
    fn new() -> Self {
        AssetLots {
            queue: VecDeque::new(),
            value_scale: 1.0,
            cost_scale: 1.0,
            cost_sum: 0.0,
        }
    }

    #[inline]
    fn reset_scales_if_empty(&mut self) {
        if self.queue.is_empty() {
            self.value_scale = 1.0;
            self.cost_scale = 1.0;
            self.cost_sum = 0.0;
        }
    }

    #[inline]
    fn push(&mut self, value: f64, cost: f64) {
        self.reset_scales_if_empty();
        let raw_value = value / self.value_scale;
        let raw_cost = cost / self.cost_scale;
        self.queue.push_back(Lot {
            value: raw_value,
            cost: raw_cost,
        });
        self.cost_sum += raw_cost;
    }

    fn renormalize_values(&mut self) {
        let s = self.value_scale;
        for lot in self.queue.iter_mut() {
            lot.value *= s;
        }
        self.value_scale = 1.0;
    }

    fn renormalize_costs(&mut self) {
        let s = self.cost_scale;
        let mut sum = 0.0;
        for lot in self.queue.iter_mut() {
            lot.cost *= s;
            sum += lot.cost;
        }
        self.cost_scale = 1.0;
        self.cost_sum = sum;
    }

    #[inline]
    fn scale_values(&mut self, factor: f64) {
        if self.queue.is_empty() {
            return;
        }
        if factor == 0.0 {
            for lot in self.queue.iter_mut() {
                lot.value = 0.0;
            }
            self.value_scale = 1.0;
            return;
        }
        self.value_scale *= factor;
        if !self.value_scale.is_finite()
            || self.value_scale > SCALE_MAX
            || self.value_scale < SCALE_MIN
        {
            self.renormalize_values();
        }
    }

    #[inline]
    fn shrink_costs(&mut self, paid_krw: f64, clipped: &mut bool) {
        if self.queue.is_empty() {
            if paid_krw < 0.0 {
                *clipped = true;
            }
            return;
        }
        let cost = self.cost_sum * self.cost_scale;
        if cost + paid_krw < 0.0 {
            *clipped = true;
        }
        if cost > 0.0 {
            let keep = (cost + paid_krw).max(0.0) / cost;
            if keep == 0.0 {
                for lot in self.queue.iter_mut() {
                    lot.cost = 0.0;
                }
                self.cost_scale = 1.0;
                self.cost_sum = 0.0;
            } else {
                self.cost_scale *= keep;
                if !self.cost_scale.is_finite()
                    || self.cost_scale > SCALE_MAX
                    || self.cost_scale < SCALE_MIN
                {
                    self.renormalize_costs();
                }
            }
        }
    }

    /// Sells `amount` (engine units) from the oldest lots at `kappa` won per unit. Returns the realised won gain.
    fn sell(&mut self, amount: f64, kappa: f64) -> f64 {
        let mut remaining = amount;
        let mut gain = 0.0;
        let vs = self.value_scale;
        let cs = self.cost_scale;
        while remaining > 0.0 {
            let Some(front) = self.queue.front_mut() else {
                break;
            };
            let front_value = front.value * vs;
            if front_value <= remaining {
                gain += front_value * kappa - front.cost * cs;
                remaining -= front_value;
                self.cost_sum -= front.cost;
                self.queue.pop_front();
            } else {
                let share = remaining / front_value;
                let cost_part = share * front.cost;
                gain += remaining * kappa - cost_part * cs;
                front.value -= remaining / vs;
                front.cost -= cost_part;
                self.cost_sum -= cost_part;
                remaining = 0.0;
            }
        }
        self.reset_scales_if_empty();
        gain
    }

    fn unrealized(&self, end_kappa: f64) -> f64 {
        let vs = self.value_scale;
        let cs = self.cost_scale;
        self.queue
            .iter()
            .map(|lot| lot.value * vs * end_kappa - lot.cost * cs)
            .sum()
    }
}

/// FIFO results by calendar year (aligned with `KoreaOutcome::years`) and the unrealised gain at the last close.
#[derive(Debug, Clone, PartialEq)]
pub struct FifoReference {
    pub realized_krw: Vec<f64>,
    pub tax_krw: Vec<f64>,
    pub unrealized_krw: f64,
    /// A negative distribution clipped the lot costs at zero.
    pub clipped: bool,
}

fn apply_day(
    lots: &mut [AssetLots],
    gains: &mut [f64],
    clipped: &mut bool,
    ledger: &TradeLedger,
    day: usize,
    reinvest: bool,
    year: usize,
) {
    let k = ledger.k;
    let base = day * k;
    let kappa = ledger.kappas[day];
    for (a, asset_lots) in lots.iter_mut().enumerate() {
        let idx = base + a;
        // ① a market move scales every lot alike.
        asset_lots.scale_values(1.0 + ledger.movement[idx]);
        // ② a distribution: cash out (or reinvested as a fresh lot), or a negative yield.
        let y = ledger.yield_rate[idx];
        if y > 0.0 {
            asset_lots.scale_values(1.0 / (1.0 + y));
            if reinvest {
                let paid = ledger.paid[idx];
                asset_lots.push(paid, paid * kappa);
            }
        } else if y < 0.0 {
            if reinvest {
                // The position is unchanged and the cost basis shrinks by what was "paid", stopping at zero.
                asset_lots.shrink_costs(ledger.paid[idx] * kappa, clipped);
            } else {
                asset_lots.scale_values(1.0 / (1.0 + y));
            }
        }
        // ③ a purchase.
        let contribution = ledger.contribution[idx];
        if contribution > 0.0 {
            asset_lots.push(contribution, contribution * kappa);
        }
        // ④ the rebalance trade.
        let trade = ledger.trade[idx];
        if trade > 0.0 {
            asset_lots.push(trade, trade * kappa);
        } else if trade < 0.0 {
            gains[year] += asset_lots.sell(-trade, kappa);
        }
    }
}

/// Replays the trade record with FIFO lots. `dates` are the result's trading days from the start, so that
/// `dates[row]` is the date of a record; `rate` is a fraction.
pub fn fifo_reference(
    outcome: &KoreaOutcome,
    dates: &[String],
    assets: usize,
    reinvest: bool,
    deduction_krw: f64,
    rate: f64,
    end_kappa: f64,
) -> FifoReference {
    let mut lots: Vec<AssetLots> = (0..assets).map(|_| AssetLots::new()).collect();
    let mut gains = vec![0.0; outcome.years.len()];
    let mut clipped = false;
    let last_year = gains.len() - 1;
    let ledger = &outcome.ledger;
    for day in 0..ledger.len() {
        let row = ledger.rows[day];
        let year = (year_of(&dates[row]) - outcome.start_year).max(0) as usize;
        let year = year.min(last_year);
        apply_day(
            &mut lots,
            &mut gains,
            &mut clipped,
            ledger,
            day,
            reinvest,
            year,
        );
    }
    let unrealized_krw = lots.iter().map(|asset| asset.unrealized(end_kappa)).sum();
    let tax_krw = gains
        .iter()
        .map(|x| rate * (x - deduction_krw).max(0.0))
        .collect();
    FifoReference {
        realized_krw: gains,
        tax_krw,
        unrealized_krw,
        clipped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tax_korea::YearRow;

    /// Naive O(L) FIFO reference used purely in tests to prove O(1)-scaled FIFO equivalence.
    fn naive_fifo(
        outcome: &KoreaOutcome,
        dates: &[String],
        assets: usize,
        reinvest: bool,
        deduction_krw: f64,
        rate: f64,
        end_kappa: f64,
    ) -> FifoReference {
        #[derive(Clone, Copy)]
        struct NaiveLot {
            value: f64,
            cost: f64,
        }
        let mut lots: Vec<VecDeque<NaiveLot>> = vec![VecDeque::new(); assets];
        let mut gains = vec![0.0; outcome.years.len()];
        let mut clipped = false;
        let last_year = gains.len() - 1;
        let l = &outcome.ledger;
        for day in 0..l.len() {
            let year = (year_of(&dates[l.rows[day]]) - outcome.start_year).max(0) as usize;
            let year = year.min(last_year);
            let kappa = l.kappas[day];
            for (a, q) in lots.iter_mut().enumerate() {
                let idx = day * l.k + a;
                let factor = 1.0 + l.movement[idx];
                for lot in q.iter_mut() {
                    lot.value *= factor;
                }
                let y = l.yield_rate[idx];
                if y > 0.0 {
                    for lot in q.iter_mut() {
                        lot.value /= 1.0 + y;
                    }
                    if reinvest {
                        q.push_back(NaiveLot {
                            value: l.paid[idx],
                            cost: l.paid[idx] * kappa,
                        });
                    }
                } else if y < 0.0 {
                    if reinvest {
                        let cost: f64 = q.iter().map(|lot| lot.cost).sum();
                        if cost + l.paid[idx] * kappa < 0.0 {
                            clipped = true;
                        }
                        if cost > 0.0 {
                            let keep = (cost + l.paid[idx] * kappa).max(0.0) / cost;
                            for lot in q.iter_mut() {
                                lot.cost *= keep;
                            }
                        }
                    } else {
                        for lot in q.iter_mut() {
                            lot.value /= 1.0 + y;
                        }
                    }
                }
                let c = l.contribution[idx];
                if c > 0.0 {
                    q.push_back(NaiveLot {
                        value: c,
                        cost: c * kappa,
                    });
                }
                let t = l.trade[idx];
                if t > 0.0 {
                    q.push_back(NaiveLot {
                        value: t,
                        cost: t * kappa,
                    });
                } else if t < 0.0 {
                    let mut rem = -t;
                    while rem > 0.0 {
                        let Some(front) = q.front_mut() else { break };
                        if front.value <= rem {
                            gains[year] += front.value * kappa - front.cost;
                            rem -= front.value;
                            q.pop_front();
                        } else {
                            let share = rem / front.value;
                            gains[year] += rem * kappa - share * front.cost;
                            front.value -= rem;
                            front.cost -= share * front.cost;
                            rem = 0.0;
                        }
                    }
                }
            }
        }
        let unrealized_krw = lots
            .iter()
            .flat_map(|q| q.iter())
            .map(|lot| lot.value * end_kappa - lot.cost)
            .sum();
        let tax_krw = gains
            .iter()
            .map(|x| rate * (x - deduction_krw).max(0.0))
            .collect();
        FifoReference {
            realized_krw: gains,
            tax_krw,
            unrealized_krw,
            clipped,
        }
    }

    fn assert_close(a: f64, b: f64, label: &str) {
        let denom = a.abs().max(b.abs()).max(1.0);
        let rel = (a - b).abs() / denom;
        assert!(rel < 1e-12, "{label}: {a} vs {b} (rel={rel:e})");
    }

    #[test]
    fn scaled_fifo_matches_naive_across_reinvestments_sells_neg_yield_and_zero_day() {
        let mut ledger = TradeLedger::with_capacity(12, 2);
        let dates: Vec<String> = (0..12).map(|d| format!("2023-01-{:02}", d + 1)).collect();
        // Day 0: buy lots
        ledger.push_day(0, 1300.0);
        ledger.set_contributions(&[100.0, 200.0]);
        // Day 1: positive yield + reinvest
        ledger.push_day(1, 1310.0);
        ledger.set_movement(0, 0.02);
        ledger.set_movement(1, -0.01);
        ledger.set_distribution(0, 0.01, 1.01);
        ledger.set_distribution(1, 0.005, 0.98);
        // Day 2: partial sell of asset 0, buy asset 1
        ledger.push_day(2, 1320.0);
        ledger.set_movement(0, 0.03);
        ledger.set_movement(1, 0.04);
        ledger.set_trade(0, -50.0);
        ledger.set_trade(1, 50.0);
        // Day 3: negative yield clipping cost basis of asset 0
        ledger.push_day(3, 1300.0);
        ledger.set_distribution(0, -0.02, -500.0);
        // Day 4: add fresh lot after clipping
        ledger.push_day(4, 1350.0);
        ledger.set_contributions(&[80.0, 20.0]);
        // Day 5: -100% crash on asset 1, then recover with new contribution on day 6
        ledger.push_day(5, 1350.0);
        ledger.set_movement(1, -1.0);
        ledger.push_day(6, 1360.0);
        ledger.set_contributions(&[0.0, 100.0]);
        // Day 7: sell asset 1 (consumes zero-value lot first!)
        ledger.push_day(7, 1370.0);
        ledger.set_trade(1, -40.0);
        // Day 8: sell more than asset 0 holds to drain queue empty
        ledger.push_day(8, 1380.0);
        ledger.set_trade(0, -1000.0);
        // Day 9: re-enter asset 0
        ledger.push_day(9, 1390.0);
        ledger.set_contributions(&[50.0, 0.0]);
        let outcome = KoreaOutcome {
            start_year: 2023,
            years: vec![YearRow::default()],
            unrealized_moving_average_krw: 0.0,
            basis_clipped: false,
            ledger,
        };
        for reinvest in [true, false] {
            let fast = fifo_reference(&outcome, &dates, 2, reinvest, 0.0, 0.22, 1400.0);
            let ref_ = naive_fifo(&outcome, &dates, 2, reinvest, 0.0, 0.22, 1400.0);
            assert_eq!(
                fast.clipped, ref_.clipped,
                "clipped mismatch reinvest={reinvest}"
            );
            assert_close(fast.realized_krw[0], ref_.realized_krw[0], "realized");
            assert_close(fast.tax_krw[0], ref_.tax_krw[0], "tax");
            assert_close(fast.unrealized_krw, ref_.unrealized_krw, "unrealized");
        }
    }

    #[test]
    fn scaled_fifo_renormalizes_safely_past_scale_bounds() {
        let mut ledger = TradeLedger::with_capacity(4, 1);
        let dates: Vec<String> = (0..4).map(|d| format!("2023-02-{:02}", d + 1)).collect();
        ledger.push_day(0, 1000.0);
        ledger.set_contributions(&[1.0]);
        // Huge positive move triggers renormalization above SCALE_MAX
        ledger.push_day(1, 1000.0);
        ledger.set_movement(0, 1e105);
        // Huge negative yield triggers cost renormalization below SCALE_MIN
        ledger.push_day(2, 1000.0);
        ledger.set_distribution(0, -0.5, -0.999_999_999_999_9);
        ledger.push_day(3, 1000.0);
        ledger.set_trade(0, -0.5e105);

        let outcome = KoreaOutcome {
            start_year: 2023,
            years: vec![YearRow::default()],
            unrealized_moving_average_krw: 0.0,
            basis_clipped: false,
            ledger,
        };
        let fast = fifo_reference(&outcome, &dates, 1, true, 0.0, 0.22, 1000.0);
        let ref_ = naive_fifo(&outcome, &dates, 1, true, 0.0, 0.22, 1000.0);
        assert_close(fast.realized_krw[0], ref_.realized_krw[0], "realized");
        assert_close(fast.unrealized_krw, ref_.unrealized_krw, "unrealized");
    }
}
