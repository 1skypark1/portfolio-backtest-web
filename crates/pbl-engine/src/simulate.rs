//! The daily loop of docs/CONTRACT.md section 4: ① positions times (1 + return), ② distributions, ③ contribution,
//! ④ rebalance, ⑤ record.
//!
//! The loop runs in *engine units*: dollars, or with `fxApplied` dollars at the start-date FX rate (positions move by
//! `(1 + r) * fx_t / fx_(t-1) - 1`), always nominal. Every amount that leaves the loop is multiplied by the day's
//! display factor `d_t = cpi_start / cpi_t` (1 without `real`), which is how a nominal amount becomes start-date prices
//! (해석 확정 1). Tax and its average-cost basis stay nominal in these units, so `real` taxes the nominal gain
//! (해석 확정 4) and `fxApplied` taxes the won-denominated gain.

use crate::calendar::month_number;
use crate::contribution::shortfall_purchases;
use crate::dataset::{PreparedAsset, PreparedDataset};
use crate::rebalance::{TRADE_EPSILON, post_trade_weights, solve_post_trade_value};
use crate::tax_korea::{KoreaOutcome, KoreaParams, KoreaState, year_of};
use crate::types::{RebalanceEvent, RebalanceTrigger};

/// One asset's weight limits in percent of the portfolio, already validated (`None` is no limit on that side).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct AssetBounds {
    pub min_pct: Option<f64>,
    pub max_pct: Option<f64>,
}

/// A validated rebalance rule in the form the loop uses.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Rule {
    None,
    /// Months between executions are the calendar period (1, 3, 6, 12); executes on the last trading day of months
    /// whose number is a multiple of `step`.
    Calendar {
        step: i64,
    },
    /// Every `months` months counted from the start month, on the last trading day of the month.
    Interval {
        months: i64,
    },
    Band {
        band: f64,
        full: bool,
    },
    Composite {
        band: f64,
        full: bool,
    },
}

#[derive(Debug, Clone, Copy)]
pub struct SimParams {
    pub initial: f64,
    pub contribution: f64,
    /// `(feeBps + slippageBps) / 10000`
    pub cost_rate: f64,
    /// `taxRatePct / 100`
    pub tax_rate: f64,
    pub reinvest: bool,
    pub fx_applied: bool,
    /// `contributionPolicy = shortfall`: contributions fill the assets furthest below target.
    pub shortfall: bool,
    /// `taxMode = korea`: tax and cost basis in nominal won (interpretations 14 and 15). `None` is the simple model.
    pub korea: Option<KoreaParams>,
}

pub struct SimInput<'a> {
    pub prepared: &'a PreparedDataset,
    pub assets: &'a [&'a PreparedAsset],
    /// Target weights as decimals, summing to 1.
    pub target: &'a [f64],
    /// Limits aligned with `target`. They change only the band decision (`band` and `composite`).
    pub bounds: &'a [AssetBounds],
    pub start: usize,
    pub end: usize,
    pub params: SimParams,
    pub rule: Rule,
    /// Display factor by date index (`cpi_start / cpi_i`), present only with `real`.
    pub deflator: Option<&'a [f64]>,
}

#[derive(Debug)]
pub struct Simulation {
    pub value: Vec<f64>,
    pub twr: Vec<f64>,
    pub daily_returns: Vec<f64>,
    /// Daily excess return over the risk-free rate, in display terms. 0 on rows up to the first funded row.
    pub excess: Vec<f64>,
    pub weights: Vec<f64>,
    pub cash_weight: Vec<f64>,
    pub events: Vec<RebalanceEvent>,
    pub pnl: Vec<f64>,
    pub cash_pnl: f64,
    pub invested: f64,
    pub total_cost: f64,
    pub total_tax: f64,
    /// First row with capital: 0, or with no initial capital the first contribution day.
    pub funded_row: usize,
    /// Row at which the portfolio was worth nothing after steps ① and ②.
    pub total_loss_row: Option<usize>,
    /// External cash flows in display units: (day number, amount), the initial purchase first.
    pub flows: Vec<(i64, f64)>,
    /// `korea` only: yearly totals, unrealised gain, and the trade record the FIFO reference columns read.
    pub korea: Option<KoreaOutcome>,
}

/// First row with capital. With initial capital it is the start row; with none, the first trading day of a month after
/// the start (the first contribution). The caller has already checked that such a row exists inside the range.
pub fn first_funded_row(
    prepared: &PreparedDataset,
    start: usize,
    end: usize,
    initial: f64,
) -> usize {
    if initial > 0.0 {
        return 0;
    }
    let months = prepared.month_indices();
    let mut funded = start + 1;
    while funded <= end && months[funded] == months[funded - 1] {
        funded += 1;
    }
    funded - start
}

/// A breach waiting for the next close: the decision row, the assets outside the band then.
struct Pending {
    index: usize,
    breached: Vec<bool>,
}

struct Execution {
    trigger: RebalanceTrigger,
    full: bool,
    decision: Option<usize>,
    breached: Vec<bool>,
}

pub fn simulate(input: &SimInput) -> Simulation {
    let SimInput {
        prepared,
        assets,
        target,
        bounds,
        start: s,
        end: e,
        params,
        rule,
        deflator,
    } = *input;
    let SimParams {
        initial,
        contribution,
        cost_rate: c,
        tax_rate,
        reinvest,
        fx_applied,
        shortfall,
        korea: korea_params,
    } = params;
    let n = e - s + 1;
    let k = target.len();
    let dates = prepared.dates();
    let months = prepared.month_indices();
    let days = prepared.day_numbers();
    let fx = prepared.fx();
    let rf = prepared.risk_free();
    let display = |i: usize| deflator.map_or(1.0, |d| d[i]);

    let funded = first_funded_row(prepared, s, e, initial);
    let mut korea =
        korea_params.map(|p| KoreaState::new(k, year_of(&dates[s]), year_of(&dates[e]), p));
    // Won per engine unit: the day's rate, or with `fxApplied` (engine unit = dollars at the start rate) the start rate.
    let kappa = |i: usize| if fx_applied { fx[s] } else { fx[i] };

    let mut sim = Simulation {
        value: vec![0.0; n],
        twr: vec![0.0; n],
        daily_returns: vec![0.0; n],
        excess: vec![0.0; n],
        weights: vec![0.0; n * k],
        cash_weight: vec![0.0; n],
        events: Vec::new(),
        pnl: vec![0.0; k],
        cash_pnl: 0.0,
        invested: 0.0,
        total_cost: 0.0,
        total_tax: 0.0,
        funded_row: funded,
        total_loss_row: None,
        flows: Vec::new(),
        korea: None,
    };

    let mut holdings = vec![0.0; k];
    let mut basis = vec![0.0; k];
    let mut cash = 0.0;
    let mut total = 0.0;

    // Start date: the opening purchase at the close, costs paid out of the initial amount (not a trade, 해석 확정 8).
    sim.twr[0] = 1.0 / (1.0 + c);
    if initial > 0.0 {
        let bought = initial / (1.0 + c);
        for a in 0..k {
            holdings[a] = target[a] * bought;
            basis[a] = holdings[a];
        }
        total = holdings.iter().sum();
        sim.invested = initial;
        sim.total_cost = c * bought;
        sim.flows.push((days[s], initial));
        sim.value[0] = total;
        for (a, held) in holdings.iter().enumerate() {
            sim.weights[a] = held / total;
        }
        if let Some(kr) = korea.as_mut() {
            kr.begin_day(0, kappa(s), k);
            for (a, held) in holdings.iter().enumerate() {
                kr.basis[a] = held * kappa(s);
            }
            kr.today().contribution.copy_from_slice(&holdings);
        }
    } else {
        sim.weights[..k].copy_from_slice(target);
    }

    let mut pending: Option<Pending> = None;
    let mut previous_total = total;

    for d in 1..n {
        let i = s + d;
        let day = display(i);
        let day_before = display(i - 1);

        // Before the first capital arrives there is nothing to value: no return, flat index, target weights.
        if d < funded {
            sim.twr[d] = sim.twr[0];
            sim.weights[d * k..(d + 1) * k].copy_from_slice(target);
            continue;
        }

        let year_i = if korea.is_some() {
            year_of(&dates[i])
        } else {
            0
        };
        if let Some(kr) = korea.as_mut() {
            kr.begin_day(d, kappa(i), k);
        }
        let mut market = 0.0;
        let mut excess_sum = 0.0;
        let mut fx_ratio = 1.0;
        let mut flow_gross = 0.0;
        let mut day_cost = 0.0;

        if d > funded {
            // ① positions times (1 + return); with fxApplied the won return of a dollar position.
            if fx_applied {
                fx_ratio = fx[i] / fx[i - 1];
            }
            let risk_free = rf[i];
            for a in 0..k {
                let r = assets[a].returns[i];
                let movement = if fx_applied {
                    (1.0 + r) * fx_ratio - 1.0
                } else {
                    r
                };
                if let Some(kr) = korea.as_mut() {
                    kr.today().movement[a] = movement;
                }
                let held = holdings[a];
                let gain = held * movement;
                market += gain;
                excess_sum += held * (movement - risk_free);
                sim.pnl[a] += if deflator.is_some() {
                    held * ((1.0 + movement) * day - day_before)
                } else {
                    gain
                };
                holdings[a] = held + gain;
            }
            let cash_gain = cash * (fx_ratio - 1.0);
            market += cash_gain;
            excess_sum += cash * ((fx_ratio - 1.0) - risk_free);
            sim.cash_pnl += if deflator.is_some() {
                cash * (fx_ratio * day - day_before)
            } else {
                cash_gain
            };
            cash += cash_gain;

            // ② distributions: reinvested ones are a purchase at the cost basis; otherwise they pile up as cash.
            for a in 0..k {
                let y = assets[a].yields[i];
                if y != 0.0 {
                    let paid = holdings[a] * y / (1.0 + y);
                    if let Some(kr) = korea.as_mut() {
                        kr.distribute(a, year_i, y, paid, kappa(i), reinvest);
                    }
                    if reinvest {
                        basis[a] += paid;
                    } else {
                        holdings[a] -= paid;
                        cash += paid;
                    }
                }
            }
            total = holdings.iter().sum::<f64>() + cash;
            if total <= 0.0 {
                sim.total_loss_row = Some(d);
                return sim;
            }
        }
        let before_flow = total;

        // ③ contribution on the first trading day of a month: bought at the target weights, the cost on the money in.
        if contribution > 0.0 && months[i] != months[i - 1] {
            flow_gross = if fx_applied {
                contribution * fx[i] / fx[s]
            } else {
                contribution
            };
            let net = flow_gross / (1.0 + c);
            let buys: Vec<f64> = if shortfall {
                shortfall_purchases(&holdings, target, net)
            } else {
                target.iter().map(|t| t * net).collect()
            };
            for a in 0..k {
                holdings[a] += buys[a];
                basis[a] += buys[a];
            }
            if let Some(kr) = korea.as_mut() {
                for (a, buy) in buys.iter().enumerate() {
                    kr.basis[a] += buy * kappa(i);
                }
                kr.today().contribution.copy_from_slice(&buys);
            }
            day_cost += c * net;
            sim.invested += flow_gross * day;
            sim.total_cost += c * net * day;
            sim.flows.push((days[i], flow_gross * day));
            total = holdings.iter().sum::<f64>() + cash;
        }

        // ④ rebalance, if the rule asks for one today.
        let due = due_today(&rule, prepared, s, i, &mut pending);
        if let Some(execution) = due
            && let Some((event, cost, tax)) = execute(
                &execution,
                dates,
                i,
                day,
                target,
                &mut holdings,
                &mut basis,
                &mut cash,
                total,
                c,
                tax_rate,
                korea.as_mut().map(|kr| (kr, year_i, kappa(i))),
            )
        {
            day_cost += cost + tax;
            sim.total_cost += event.cost;
            sim.total_tax += event.tax;
            sim.events.push(event);
            total = holdings.iter().sum::<f64>() + cash;
            // Costs and tax that take the whole value are a total loss on this day, whatever the end date (해석 확정 10).
            if total <= 0.0 {
                sim.total_loss_row = Some(d);
                return sim;
            }
        }

        // ⑤ record.
        sim.value[d] = total * day;
        let weights = &mut sim.weights[d * k..(d + 1) * k];
        for a in 0..k {
            weights[a] = holdings[a] / total;
        }
        sim.cash_weight[d] = cash / total;

        if d == funded {
            sim.twr[d] = sim.twr[0];
        } else {
            // Daily return (해석 확정 9): market move and cost kept apart, the cost measured on the money it left.
            let m = market / previous_total;
            let cost_share = (1.0 + m) * day_cost / (before_flow + flow_gross);
            let mut r = m - cost_share;
            let mut excess = excess_sum / previous_total - cost_share;
            if deflator.is_some() {
                let ratio = day / day_before;
                r += (1.0 + r) * (ratio - 1.0);
                excess *= ratio;
            }
            sim.daily_returns[d] = r;
            sim.excess[d] = excess;
            sim.twr[d] = sim.twr[d - 1] * (1.0 + r);
        }
        previous_total = total;

        // Decisions made on this close are executed on the next one.
        pending = decide(&rule, prepared, i, &holdings, total, target, bounds);
    }
    sim.korea = korea.map(|kr| {
        let rate_end = kappa(e);
        let unrealized = (0..k).map(|a| holdings[a] * rate_end - kr.basis[a]).sum();
        kr.finish(unrealized)
    });
    sim
}

/// The rebalance due on the close of date `i` (step ④), and whether the checks pending from yesterday's close are used up.
fn due_today(
    rule: &Rule,
    prepared: &PreparedDataset,
    s: usize,
    i: usize,
    pending: &mut Option<Pending>,
) -> Option<Execution> {
    let waiting = pending.take();
    let dates = prepared.dates();
    let months = prepared.month_indices();
    match *rule {
        Rule::None => None,
        Rule::Calendar { step } => {
            if prepared.is_last_of_month(i) && month_number(&dates[i]) % step == 0 {
                Some(Execution {
                    trigger: RebalanceTrigger::Calendar,
                    full: true,
                    decision: None,
                    breached: Vec::new(),
                })
            } else {
                None
            }
        }
        Rule::Interval { months: every } => {
            if prepared.is_last_of_month(i) && (months[i] - months[s]) % every == 0 {
                Some(Execution {
                    trigger: RebalanceTrigger::Interval,
                    full: true,
                    decision: None,
                    breached: Vec::new(),
                })
            } else {
                None
            }
        }
        Rule::Band { full, .. } => waiting.map(|p| Execution {
            trigger: RebalanceTrigger::Band,
            full,
            decision: Some(p.index),
            breached: p.breached,
        }),
        Rule::Composite { full, .. } => {
            let month = month_number(&dates[i]);
            let restore = prepared.is_first_of_month(i) && (month == 1 || month == 7);
            match (restore, waiting) {
                // A restore day wins over the month-end check that lands on it; the check's date is kept.
                (true, waiting) => Some(Execution {
                    trigger: RebalanceTrigger::CompositeRestore,
                    full: true,
                    decision: waiting.map(|p| p.index),
                    breached: Vec::new(),
                }),
                (false, Some(p)) => Some(Execution {
                    trigger: RebalanceTrigger::CompositeBand,
                    full,
                    decision: Some(p.index),
                    breached: p.breached,
                }),
                (false, None) => None,
            }
        }
    }
}

/// A band check on the close of date `i`: the assets more than the band away from their target, if any.
fn decide(
    rule: &Rule,
    prepared: &PreparedDataset,
    i: usize,
    holdings: &[f64],
    total: f64,
    target: &[f64],
    bounds: &[AssetBounds],
) -> Option<Pending> {
    let band = match *rule {
        Rule::Band { band, .. } => band,
        Rule::Composite { band, .. } if prepared.is_last_of_month(i) => band,
        _ => return None,
    };
    // The weight denominator is `total`, which holds the reinvest-off cash too (해석 확정 11).
    // A side with a limit uses it (strictly); a side without keeps the band around the target, which together are
    // exactly `|w - target| > band` when there are no limits (interpretation 12).
    let breached: Vec<bool> = (0..target.len())
        .map(|a| {
            let w = holdings[a] / total;
            let above = match bounds[a].max_pct {
                Some(max) => w > max / 100.0,
                None => w - target[a] > band,
            };
            let below = match bounds[a].min_pct {
                Some(min) => w < min / 100.0,
                None => target[a] - w > band,
            };
            above || below
        })
        .collect();
    if breached.iter().any(|b| *b) {
        Some(Pending { index: i, breached })
    } else {
        None
    }
}

/// Trades to the post-trade weights. Returns the event (display units) with the cost and tax in engine units, or `None`
/// when the check moves (almost) nothing: that is not an event and costs nothing.
#[allow(clippy::too_many_arguments)]
fn execute(
    execution: &Execution,
    dates: &[String],
    i: usize,
    day: f64,
    target: &[f64],
    holdings: &mut [f64],
    basis: &mut [f64],
    cash: &mut f64,
    total: f64,
    cost_rate: f64,
    tax_rate: f64,
    mut korea: Option<(&mut KoreaState, i32, f64)>,
) -> Option<(RebalanceEvent, f64, f64)> {
    let k = target.len();
    let pre_weights: Vec<f64> = holdings.iter().map(|h| h / total).collect();
    let post_weights = post_trade_weights(
        target,
        &pre_weights,
        if execution.full {
            None
        } else {
            Some(&execution.breached)
        },
    );

    let drift: f64 = (0..k)
        .map(|a| (post_weights[a] * total - holdings[a]).abs())
        .sum();
    if drift <= TRADE_EPSILON * total {
        return None;
    }

    let (trades, turnover, cost, tax, krw) = if let Some((kr, year, kappa)) = korea.as_mut() {
        kr.enter_year(*year);
        let value = kr.solve(total, holdings, &post_weights, cost_rate, *kappa);
        let trades: Vec<f64> = (0..k)
            .map(|a| post_weights[a] * value - holdings[a])
            .collect();
        let turnover: f64 = trades.iter().map(|t| t.abs()).sum();
        let (gain, tax_krw) = kr.book_event(*year, holdings, &post_weights, value, *kappa);
        (
            trades,
            turnover,
            cost_rate * turnover,
            tax_krw / *kappa,
            Some((gain, tax_krw)),
        )
    } else {
        let gain_ratio: Vec<f64> = (0..k)
            .map(|a| {
                if holdings[a] > 0.0 {
                    (1.0 - basis[a] / holdings[a]).max(0.0)
                } else {
                    0.0
                }
            })
            .collect();
        let value = solve_post_trade_value(
            total,
            holdings,
            &post_weights,
            &gain_ratio,
            cost_rate,
            tax_rate,
        );
        let trades: Vec<f64> = (0..k)
            .map(|a| post_weights[a] * value - holdings[a])
            .collect();
        let turnover: f64 = trades.iter().map(|t| t.abs()).sum();
        let cost = cost_rate * turnover;
        let sold: f64 = (0..k)
            .map(|a| {
                if trades[a] < 0.0 {
                    -trades[a] * gain_ratio[a]
                } else {
                    0.0
                }
            })
            .sum();
        (trades, turnover, cost, tax_rate * sold, None)
    };
    let post_value = total - cost - tax;

    let pre_cash_weight = *cash / total;
    for a in 0..k {
        let held = holdings[a];
        let next = post_weights[a] * post_value;
        if trades[a] < 0.0 {
            basis[a] *= next / held;
        } else {
            basis[a] += trades[a];
        }
        if let Some((kr, _, kappa)) = korea.as_mut() {
            if trades[a] < 0.0 {
                kr.basis[a] *= next / held;
            } else {
                kr.basis[a] += trades[a] * *kappa;
            }
            kr.today().trade[a] = trades[a];
        }
        holdings[a] = next;
    }
    *cash = 0.0;

    let event = RebalanceEvent {
        date: dates[i].clone(),
        date_index: i,
        trigger: execution.trigger,
        decision_date: execution.decision.map(|d| dates[d].clone()),
        pre_weights,
        pre_cash_weight,
        post_weights,
        post_cash_weight: 0.0,
        trades: trades.iter().map(|t| t * day).collect(),
        turnover: turnover * day,
        cost: cost * day,
        tax: tax * day,
        pre_value: total * day,
        post_value: post_value * day,
        realized_gain_krw: krw.map(|(gain, _)| gain),
        tax_krw: krw.map(|(_, tax_krw)| tax_krw),
    };
    Some((event, cost, tax))
}
