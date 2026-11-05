//! First-in-first-out reference columns of the `korea` estimate (docs/CONTRACT.md section 4, interpretation 16).
//!
//! A pure function of the trade record the loop leaves behind: it never changes the path, which stays on the
//! moving-average basis. Each asset keeps a queue of lots `(value v, won cost C)`. The values always add up to the
//! position, a market move scales every lot alike, a sale consumes the oldest lots first, and a lot worth nothing
//! (after a `-100%` day) is consumed first and realises its whole cost as a loss.

use std::collections::VecDeque;

use crate::tax_korea::{DayRecord, KoreaOutcome, year_of};

#[derive(Debug, Clone, Copy)]
struct Lot {
    value: f64,
    cost: f64,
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

/// Sells `amount` (engine units) from the oldest lots at `kappa` won per unit. Returns the realised won gain.
fn sell(lots: &mut VecDeque<Lot>, amount: f64, kappa: f64) -> f64 {
    let mut remaining = amount;
    let mut gain = 0.0;
    while remaining > 0.0 {
        let Some(front) = lots.front_mut() else { break };
        if front.value <= remaining {
            gain += front.value * kappa - front.cost;
            remaining -= front.value;
            lots.pop_front();
        } else {
            let share = remaining / front.value;
            gain += remaining * kappa - share * front.cost;
            front.value -= remaining;
            front.cost -= share * front.cost;
            remaining = 0.0;
        }
    }
    gain
}

fn apply_day(
    lots: &mut [VecDeque<Lot>],
    gains: &mut [f64],
    clipped: &mut bool,
    record: &DayRecord,
    reinvest: bool,
    year: usize,
) {
    let kappa = record.kappa;
    for (a, queue) in lots.iter_mut().enumerate() {
        // ① a market move scales every lot alike.
        let factor = 1.0 + record.movement[a];
        for lot in queue.iter_mut() {
            lot.value *= factor;
        }
        // ② a distribution: cash out (or reinvested as a fresh lot), or a negative yield.
        let y = record.yield_rate[a];
        if y > 0.0 {
            for lot in queue.iter_mut() {
                lot.value /= 1.0 + y;
            }
            if reinvest {
                queue.push_back(Lot {
                    value: record.paid[a],
                    cost: record.paid[a] * kappa,
                });
            }
        } else if y < 0.0 {
            if reinvest {
                // The position is unchanged and the cost basis shrinks by what was "paid", stopping at zero.
                let cost: f64 = queue.iter().map(|l| l.cost).sum();
                if cost + record.paid[a] * kappa < 0.0 {
                    *clipped = true;
                }
                if cost > 0.0 {
                    let keep = (cost + record.paid[a] * kappa).max(0.0) / cost;
                    for lot in queue.iter_mut() {
                        lot.cost *= keep;
                    }
                }
            } else {
                for lot in queue.iter_mut() {
                    lot.value /= 1.0 + y;
                }
            }
        }
        // ③ a purchase.
        if record.contribution[a] > 0.0 {
            queue.push_back(Lot {
                value: record.contribution[a],
                cost: record.contribution[a] * kappa,
            });
        }
        // ④ the rebalance trade.
        let trade = record.trade[a];
        if trade > 0.0 {
            queue.push_back(Lot {
                value: trade,
                cost: trade * kappa,
            });
        } else if trade < 0.0 {
            gains[year] += sell(queue, -trade, kappa);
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
    let mut lots: Vec<VecDeque<Lot>> = vec![VecDeque::new(); assets];
    let mut gains = vec![0.0; outcome.years.len()];
    let mut clipped = false;
    let last_year = gains.len() - 1;
    for record in &outcome.ledger {
        let year = (year_of(&dates[record.row]) - outcome.start_year).max(0) as usize;
        let year = year.min(last_year);
        apply_day(&mut lots, &mut gains, &mut clipped, record, reinvest, year);
    }
    let unrealized_krw = lots
        .iter()
        .flat_map(|queue| queue.iter())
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
