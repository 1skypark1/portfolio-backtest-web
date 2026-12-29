//! Statistics of docs/CONTRACT.md section 4 ("지표 (TWR 지수 기준)"): CAGR, volatility, drawdown, Sharpe, Sortino,
//! Calmar, XIRR, period returns, rolling windows, monthly correlation and data reliability.

use crate::dataset::{PreparedAsset, PreparedDataset};
use crate::types::{
    CorrelationMatrix, DATA_LEVELS, Metrics, OrderedMap, PeriodReturn, Reliability,
    ReliabilitySegment, RollingSeries,
};

pub const TRADING_DAYS_PER_YEAR: f64 = 252.0;
/// Calendar days per year for the CAGR (and the rolling CAGR).
pub const DAYS_PER_YEAR_CAGR: f64 = 365.25;
/// XIRR counts actual days over 365.
pub const DAYS_PER_YEAR_XIRR: f64 = 365.0;
/// A sample deviation at or under this share of the largest value is rounding, not variation (해석 확정 9).
pub const CONSTANT_SERIES_RATIO: f64 = 1e-13;
/// Largest |ln(1+rate)| searched. Past about 700 the rate prints as -1 anyway.
const XIRR_LOG_LIMIT: f64 = 16_777_216.0;

/// Mean and sample standard deviation (`None` with fewer than two values).
pub fn mean_and_std(values: &[f64]) -> (f64, Option<f64>) {
    let count = values.len();
    if count == 0 {
        return (f64::NAN, None);
    }
    let mean = values.iter().sum::<f64>() / count as f64;
    if count < 2 {
        return (mean, None);
    }
    let squares: f64 = values.iter().map(|v| (v - mean) * (v - mean)).sum();
    (mean, Some((squares / (count - 1) as f64).sqrt()))
}

#[derive(Debug, Clone, PartialEq)]
pub struct Drawdown {
    pub drawdown: Vec<f64>,
    pub mdd: f64,
    /// Row positions in the series.
    pub peak: usize,
    pub trough: usize,
    pub recovery: Option<usize>,
}

/// Drawdown of the TWR index. `from` is the first row with capital: earlier rows have no drawdown and cannot be the peak.
pub fn compute_drawdown(twr: &[f64], from: usize) -> Drawdown {
    let mut drawdown = vec![0.0; twr.len()];
    let mut peak_value = twr[from];
    let mut peak_at = from;
    let mut mdd = 0.0;
    let mut mdd_peak = from;
    let mut mdd_trough = from;
    for (i, &v) in twr.iter().enumerate().skip(from) {
        if v > peak_value {
            peak_value = v;
            peak_at = i;
        }
        let dd = v / peak_value - 1.0;
        drawdown[i] = dd;
        if dd < mdd {
            mdd = dd;
            mdd_peak = peak_at;
            mdd_trough = i;
        }
    }
    let mut recovery = None;
    if mdd < 0.0 {
        let level = twr[mdd_peak];
        recovery = (mdd_trough + 1..twr.len()).find(|&i| twr[i] >= level);
    }
    Drawdown {
        drawdown,
        mdd,
        peak: mdd_peak,
        trough: mdd_trough,
        recovery,
    }
}

/// Net present value of the flows at `l = ln(1 + rate)`. For negative `l` the terms grow with their date, so the sum is
/// scaled by `exp(l * horizon)`: every exponent stays at or below 0, nothing overflows, and the sign (all that matters
/// to the root search) is unchanged.
fn npv(years: &[f64], amounts: &[f64], horizon: f64, l: f64) -> f64 {
    let shift = if l < 0.0 { horizon } else { 0.0 };
    years
        .iter()
        .zip(amounts)
        .map(|(y, a)| a * (-l * (y - shift)).exp())
        .sum()
}

/// XIRR (actual/365) for flows ordered by day, solved in `l = ln(1 + rate)` where short losses annualising to
/// `1 - 1e-12` are ordinary numbers. `None` when no sign change brackets a root (a payment on the last day outweighing
/// the final value included), or when the rate is too large to represent. A rate that is -1 to double precision is -1.
pub fn xirr(day_numbers: &[i64], amounts: &[f64]) -> Option<f64> {
    let count = day_numbers.len();
    if count < 2 {
        return None;
    }
    let first = day_numbers[0];
    let years: Vec<f64> = day_numbers
        .iter()
        .map(|d| (d - first) as f64 / DAYS_PER_YEAR_XIRR)
        .collect();
    let has_positive = amounts.iter().any(|a| *a > 0.0);
    let has_negative = amounts.iter().any(|a| *a < 0.0);
    let horizon = years[count - 1];
    if !has_positive || !has_negative || horizon == 0.0 {
        return None;
    }
    // NPV falls as `l` rises (the last flow is the positive final value).
    let mut low = -1.0;
    let mut high = 1.0;
    while npv(&years, amounts, horizon, low) <= 0.0 && low > -XIRR_LOG_LIMIT {
        low *= 2.0;
    }
    while npv(&years, amounts, horizon, high) >= 0.0 && high < XIRR_LOG_LIMIT {
        high *= 2.0;
    }
    if npv(&years, amounts, horizon, low) <= 0.0 || npv(&years, amounts, horizon, high) >= 0.0 {
        return None;
    }
    for _ in 0..400 {
        let middle = 0.5 * (low + high);
        if middle <= low || middle >= high {
            break;
        }
        if npv(&years, amounts, horizon, middle) > 0.0 {
            low = middle;
        } else {
            high = middle;
        }
    }
    let rate = (0.5 * (low + high)).exp_m1();
    if rate.is_finite() { Some(rate) } else { None }
}

pub struct PeriodSeries {
    pub annual: Vec<PeriodReturn>,
    pub monthly: Vec<PeriodReturn>,
    pub longest_losing_months: usize,
}

/// Period return = last index of the period over the last index of the previous period, minus 1, with the first
/// funded row as the first base. A period holding only that row has no return and is not listed (해석 확정 6).
/// `twr` is the index from the first funded row on; `s` is that row's date index and `e` the last date index.
pub fn compute_period_returns(
    prepared: &PreparedDataset,
    twr: &[f64],
    s: usize,
    e: usize,
) -> PeriodSeries {
    let months = prepared.month_indices();
    let dates = prepared.dates();
    let n = prepared.len();
    let mut annual = Vec::new();
    let mut monthly = Vec::new();
    let mut month_base = twr[0];
    let mut year_base = twr[0];
    let mut streak = 0usize;
    let mut longest = 0usize;
    let mut first_month = true;
    let mut first_year = true;
    for i in s + 1..=e {
        let month = months[i];
        let year = month.div_euclid(12);
        let has_next = i + 1 < n;
        let next_month = if has_next { months[i + 1] } else { -1 };
        let ends_month = i == e || next_month != month;
        if !ends_month {
            continue;
        }
        let level = twr[i - s];
        let ret = level / month_base - 1.0;
        // A period is whole when the base is the prior period's close and the calendar confirms its last day.
        let closed_month = has_next && next_month != month;
        let started_inside = first_month && months[s] == month;
        monthly.push(PeriodReturn {
            period: dates[i][..7].to_string(),
            ret,
            partial: started_inside || !closed_month,
        });
        if ret < 0.0 {
            streak += 1;
            longest = longest.max(streak);
        } else {
            streak = 0;
        }
        month_base = level;
        first_month = false;

        let ends_year = i == e || !has_next || next_month.div_euclid(12) != year;
        if ends_year {
            let closed_year = has_next && next_month.div_euclid(12) != year;
            let year_started_inside = first_year && months[s].div_euclid(12) == year;
            annual.push(PeriodReturn {
                period: dates[i][..4].to_string(),
                ret: level / year_base - 1.0,
                partial: year_started_inside || !closed_year,
            });
            year_base = level;
            first_year = false;
        }
    }
    PeriodSeries {
        annual,
        monthly,
        longest_losing_months: longest,
    }
}

/// Rolling CAGR and volatility over `window` daily returns, sampled on trading month-ends. `twr` and `daily` start at
/// the first funded row (date index `s`). Uses shifted Neumaier-compensated prefix sums for O(1) variance per month-end,
/// falling back to two-pass `mean_and_std` whenever a window contains non-finite values or shows heavy cancellation.
pub fn compute_rolling(
    prepared: &PreparedDataset,
    twr: &[f64],
    daily: &[f64],
    s: usize,
    e: usize,
    window: usize,
) -> RollingSeries {
    let mut out = RollingSeries {
        window,
        dates: Vec::new(),
        cagr: Vec::new(),
        volatility: Vec::new(),
    };
    let count = e - s;
    if count < window {
        return out;
    }
    let days = prepared.day_numbers();
    let sqrt_252 = TRADING_DAYS_PER_YEAR.sqrt();

    // Shift by the mean of finite values to avoid cancellation when the series carries a large constant offset.
    let mut finite_count = 0usize;
    let mut finite_sum = 0.0;
    for &v in &daily[1..=count] {
        if v.is_finite() {
            finite_sum += v;
            finite_count += 1;
        }
    }
    let shift = if finite_count > 0 {
        finite_sum / finite_count as f64
    } else {
        0.0
    };

    // Neumaier-compensated prefix sums of `(x - shift)` and `(x - shift)^2`.
    let mut prefix_sum = vec![0.0f64; count + 1];
    let mut prefix_sq = vec![0.0f64; count + 1];
    let mut non_finite = vec![0usize; count + 1];
    let (mut s1, mut c1) = (0.0f64, 0.0f64);
    let (mut s2, mut c2) = (0.0f64, 0.0f64);
    let mut nf = 0usize;
    for row in 1..=count {
        let v = daily[row];
        if v.is_finite() {
            let d = v - shift;
            let t1 = s1 + d;
            if s1.abs() >= d.abs() {
                c1 += (s1 - t1) + d;
            } else {
                c1 += (d - t1) + s1;
            }
            s1 = t1;
            let sq = d * d;
            let t2 = s2 + sq;
            if s2.abs() >= sq.abs() {
                c2 += (s2 - t2) + sq;
            } else {
                c2 += (sq - t2) + s2;
            }
            s2 = t2;
        } else {
            nf += 1;
        }
        prefix_sum[row] = s1 + c1;
        prefix_sq[row] = s2 + c2;
        non_finite[row] = nf;
    }

    for row in window..=count {
        let i = s + row;
        if !prepared.is_last_of_month(i) {
            continue;
        }
        let from = row - window;
        let elapsed = (days[i] - days[s + from]) as f64;
        let std = rolling_window_std(
            &daily[from + 1..=row],
            window,
            prefix_sum[row] - prefix_sum[from],
            prefix_sq[row] - prefix_sq[from],
            non_finite[row] - non_finite[from],
            shift,
        );
        out.dates.push(prepared.dates()[i].clone());
        out.cagr
            .push((twr[row] / twr[from]).powf(DAYS_PER_YEAR_CAGR / elapsed) - 1.0);
        out.volatility.push(std.unwrap_or(f64::NAN) * sqrt_252);
    }
    out
}

/// Sample standard deviation for one rolling window using precomputed shifted sums, falling back to exact two-pass
/// `mean_and_std` on non-finite entries, non-positive variance, or heavy cancellation (`ss <= 1e-3 * sum_sq`).
#[inline]
fn rolling_window_std(
    slice: &[f64],
    window: usize,
    sum_d: f64,
    sum_sq: f64,
    non_finite_in_window: usize,
    shift: f64,
) -> Option<f64> {
    if window < 2 {
        return None;
    }
    if non_finite_in_window > 0 || !sum_d.is_finite() || !sum_sq.is_finite() {
        return mean_and_std(slice).1;
    }
    let w = window as f64;
    let mean_d = sum_d / w;
    let ss = sum_sq - sum_d * mean_d;
    let shift_sq = shift * shift;
    if !ss.is_finite()
        || ss < 0.0
        || (sum_sq > 0.0 && ss <= 1e-3 * sum_sq)
        || (shift_sq > 0.0 && ss <= 1e-4 * w * shift_sq)
    {
        return mean_and_std(slice).1;
    }
    Some((ss / (window - 1) as f64).sqrt())
}

pub struct MetricsInput<'a> {
    pub prepared: &'a PreparedDataset,
    /// Date index of the result start.
    pub s: usize,
    pub e: usize,
    pub twr: &'a [f64],
    pub daily_returns: &'a [f64],
    pub excess: &'a [f64],
    pub final_value: f64,
    /// External cash flows (day number, display amount), oldest first.
    pub flows: &'a [(i64, f64)],
    pub longest_losing_months: usize,
    pub funded_row: usize,
}

pub fn compute_metrics(input: &MetricsInput, drawdown: &Drawdown) -> Metrics {
    let MetricsInput {
        prepared,
        s,
        e,
        twr,
        daily_returns,
        excess,
        final_value,
        flows,
        longest_losing_months,
        funded_row,
    } = *input;
    let dates = prepared.dates();
    let days = prepared.day_numbers();
    let last = twr.len() - 1;
    let twr_end = twr[last];
    let first_index = s + funded_row;
    let elapsed = (days[e] - days[first_index]) as f64;
    let cagr = twr_end.powf(DAYS_PER_YEAR_CAGR / elapsed) - 1.0;

    let returns = &daily_returns[funded_row + 1..];
    let (_, std) = mean_and_std(returns);
    let volatility = std.map(|s| s * TRADING_DAYS_PER_YEAR.sqrt());

    let (mdd_recovery_date, mdd_recovery_days) = match drawdown.recovery {
        Some(row) => (
            Some(dates[s + row].clone()),
            Some(days[s + row] - days[s + drawdown.trough]),
        ),
        None => (None, None),
    };

    let excesses = &excess[funded_row + 1..];
    let (mean_excess, std_excess) = mean_and_std(excesses);
    let largest = excesses.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let varies = matches!(std_excess, Some(sd) if sd > CONSTANT_SERIES_RATIO * largest);
    let (sharpe, sortino) = if varies {
        let sd = std_excess.unwrap_or(f64::NAN);
        let annual_mean = mean_excess * TRADING_DAYS_PER_YEAR;
        let sharpe = Some(annual_mean / (sd * TRADING_DAYS_PER_YEAR.sqrt()));
        let downside: f64 = excesses.iter().map(|v| v.min(0.0) * v.min(0.0)).sum();
        let downside_deviation =
            (downside / (excesses.len() - 1) as f64).sqrt() * TRADING_DAYS_PER_YEAR.sqrt();
        let sortino = if downside_deviation > 0.0 {
            Some(annual_mean / downside_deviation)
        } else {
            None
        };
        (sharpe, sortino)
    } else {
        (None, None)
    };
    let calmar = if drawdown.mdd < 0.0 {
        Some(cagr / drawdown.mdd.abs())
    } else {
        None
    };

    let mut flow_days: Vec<i64> = flows.iter().map(|f| f.0).collect();
    let mut amounts: Vec<f64> = flows.iter().map(|f| -f.1).collect();
    flow_days.push(days[e]);
    amounts.push(final_value);
    let mwr = xirr(&flow_days, &amounts);

    Metrics {
        cagr,
        volatility,
        mdd: drawdown.mdd,
        mdd_peak_date: dates[s + drawdown.peak].clone(),
        mdd_trough_date: dates[s + drawdown.trough].clone(),
        mdd_recovery_date,
        mdd_recovery_days,
        sharpe,
        sortino,
        calmar,
        mwr,
        twr_end,
        longest_losing_months,
    }
}

/// The Pearson coefficient from a co-moment and the two variance sums. Tiny returns can underflow the product of the
/// variances to 0 (or a huge one overflow it); a coefficient that cannot be formed is undefined (`None`), never NaN or
/// infinite.
fn coefficient(co_moment: f64, variance_a: f64, variance_b: f64) -> Option<f64> {
    let product = variance_a * variance_b;
    if !(product > 0.0 && product.is_finite()) {
        return None;
    }
    let value = co_moment / product.sqrt();
    value.is_finite().then_some(value)
}

/// Pearson correlation of per-asset monthly returns over the sessions `first + 1 ..= last`. Each asset's day compounds
/// `(1 + r) * factor` (`factor` carries the FX ratio and the CPI deflation of that day), so correlations are in the
/// terms the result is shown in. Partial first and last months count as observations.
pub fn compute_correlation(
    prepared: &PreparedDataset,
    asset_ids: &[String],
    assets: &[&PreparedAsset],
    first: usize,
    last: usize,
    day_factor: &[f64],
) -> CorrelationMatrix {
    let months = prepared.month_indices();
    let k = assets.len();
    let mut series: Vec<Vec<f64>> = vec![Vec::new(); k];
    let mut i = first + 1;
    while i <= last {
        let month = months[i];
        let mut growth = vec![1.0; k];
        while i <= last && months[i] == month {
            for a in 0..k {
                growth[a] *= (1.0 + assets[a].returns[i]) * day_factor[i];
            }
            i += 1;
        }
        for a in 0..k {
            series[a].push(growth[a] - 1.0);
        }
    }
    let observations = series.first().map_or(0, Vec::len);
    let means: Vec<f64> = series
        .iter()
        .map(|x| x.iter().sum::<f64>() / observations as f64)
        .collect();
    let co_moment = |a: usize, b: usize| -> f64 {
        series[a]
            .iter()
            .zip(&series[b])
            .map(|(x, y)| (x - means[a]) * (y - means[b]))
            .sum()
    };
    let variances: Vec<f64> = (0..k).map(|a| co_moment(a, a)).collect();
    let mut matrix = vec![vec![None; k]; k];
    for a in 0..k {
        for b in 0..k {
            matrix[a][b] = if observations < 2 || variances[a] == 0.0 || variances[b] == 0.0 {
                None
            } else if a == b {
                Some(1.0)
            } else {
                coefficient(co_moment(a, b), variances[a], variances[b])
            };
        }
    }
    CorrelationMatrix {
        asset_ids: asset_ids.to_vec(),
        months: observations,
        matrix,
    }
}

/// Share of (asset level days x target weight) over the sessions `first + 1 ..= last`, by level, and the segments used.
pub fn compute_reliability(
    prepared: &PreparedDataset,
    asset_ids: &[String],
    assets: &[&PreparedAsset],
    target: &[f64],
    first: usize,
    last: usize,
) -> Reliability {
    let dates = prepared.dates();
    let total = (last - first) as f64;
    let mut shares = [0.0f64; 5];
    let mut segments = Vec::new();
    for (a, asset) in assets.iter().enumerate() {
        for prepared_segment in &asset.segments {
            let from = prepared_segment.from.max(first + 1);
            let to = prepared_segment.to.min(last);
            if from > to {
                continue;
            }
            let days = to - from + 1;
            let level = DATA_LEVELS
                .iter()
                .position(|l| *l == prepared_segment.segment.level)
                .unwrap_or(0);
            shares[level] += days as f64 / total * target[a];
            segments.push(ReliabilitySegment {
                segment: prepared_segment.segment.clone(),
                asset_id: asset_ids[a].clone(),
                days,
                used_start: dates[from].clone(),
                used_end: dates[to].clone(),
            });
        }
    }
    let mut by_level = OrderedMap::new();
    for (level, share) in DATA_LEVELS.iter().zip(shares) {
        by_level.insert(level.as_str().to_string(), share);
    }
    Reliability { by_level, segments }
}

/// Zero-allocation computation of `reliability.byLevel.ACTUAL_ETF` for summary-only exploration.
pub fn compute_reliability_actual_share(
    assets: &[&PreparedAsset],
    target: &[f64],
    first: usize,
    last: usize,
) -> f64 {
    let total = (last - first) as f64;
    let mut share = 0.0f64;
    for (a, asset) in assets.iter().enumerate() {
        for prepared_segment in &asset.segments {
            if prepared_segment.segment.level != crate::types::DataLevel::ActualEtf {
                continue;
            }
            let from = prepared_segment.from.max(first + 1);
            let to = prepared_segment.to.min(last);
            if from > to {
                continue;
            }
            let days = to - from + 1;
            share += days as f64 / total * target[a];
        }
    }
    share
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_coefficient_that_cannot_be_formed_is_none() {
        // Returns of 1e-160 scale: each variance sum is about 1e-320 (subnormal) and their product underflows to 0.
        let x = [1.0e-160, -1.0e-160, 2.0e-160, -2.0e-160];
        let y = [2.0e-160, -1.0e-160, 1.0e-160, -2.0e-160];
        let co = |a: &[f64], b: &[f64]| -> f64 {
            let (ma, mb) = (a.iter().sum::<f64>() / 4.0, b.iter().sum::<f64>() / 4.0);
            a.iter().zip(b).map(|(p, q)| (p - ma) * (q - mb)).sum()
        };
        let (vx, vy) = (co(&x, &x), co(&y, &y));
        assert!(
            vx > 0.0 && vy > 0.0,
            "the variances themselves are not zero"
        );
        assert_eq!(vx * vy, 0.0, "but their product underflows");
        assert_eq!(coefficient(co(&x, &y), vx, vy), None);
        // A product that overflows, and a plain zero variance, are undefined too.
        assert_eq!(coefficient(1.0, 1.0e200, 1.0e200), None);
        assert_eq!(coefficient(0.0, 0.0, 1.0), None);
        assert_eq!(coefficient(f64::NAN, 1.0, 1.0), None);
        // An ordinary pair still gives its coefficient.
        let value = coefficient(1.0, 1.0, 4.0).expect("defined");
        assert!((value - 0.5).abs() < 1e-15, "{value}");
    }

    #[test]
    fn sample_statistics() {
        let (mean, std) = mean_and_std(&[1.0, 2.0, 3.0, 4.0]);
        assert_eq!(mean, 2.5);
        assert!((std.expect("two or more") - (5.0f64 / 3.0).sqrt()).abs() < 1e-15);
        assert_eq!(mean_and_std(&[1.0]).1, None);
        assert_eq!(mean_and_std(&[]).1, None);
    }

    #[test]
    fn drawdown_finds_peak_trough_and_recovery() {
        let dd = compute_drawdown(&[1.0, 1.2, 0.9, 1.0, 1.25, 1.1], 0);
        assert!((dd.mdd - (0.9 / 1.2 - 1.0)).abs() < 1e-15);
        assert_eq!((dd.peak, dd.trough, dd.recovery), (1, 2, Some(4)));
        assert!((dd.drawdown[5] - (1.1 / 1.25 - 1.0)).abs() < 1e-15);
        let flat = compute_drawdown(&[1.0, 1.0, 1.1], 0);
        assert_eq!((flat.mdd, flat.recovery), (0.0, None));
        let unrecovered = compute_drawdown(&[1.0, 0.5, 0.6], 0);
        assert_eq!(unrecovered.recovery, None);
        // Rows before the first funded row cannot be the peak and carry no drawdown.
        let late = compute_drawdown(&[5.0, 1.0, 0.8, 1.0], 1);
        assert_eq!((late.peak, late.trough, late.recovery), (1, 2, Some(3)));
        assert_eq!(late.drawdown[0], 0.0);
    }

    #[test]
    fn xirr_of_one_flow_is_the_annualised_return() {
        // 100 grows to 110 over 365 days: 10%.
        let rate = xirr(&[0, 365], &[-100.0, 110.0]).expect("root");
        assert!((rate - 0.10).abs() < 1e-12, "{rate}");
        // Two years: 100 to 121 is 10% a year.
        let rate = xirr(&[0, 730], &[-100.0, 121.0]).expect("root");
        assert!((rate - 0.10).abs() < 1e-12, "{rate}");
    }

    #[test]
    fn xirr_solves_flows_that_are_not_a_single_pair() {
        let days = [0, 100, 200, 365];
        let amounts = [-1000.0, -500.0, -500.0, 2200.0];
        let rate = xirr(&days, &amounts).expect("root");
        let years: Vec<f64> = days.iter().map(|d| *d as f64 / 365.0).collect();
        let residual: f64 = years
            .iter()
            .zip(&amounts)
            .map(|(y, a)| a * (1.0 + rate).powf(-y))
            .sum();
        assert!(residual.abs() < 1e-9, "{residual}");
    }

    #[test]
    fn xirr_has_no_root_when_the_last_day_payment_outweighs_the_value() {
        assert_eq!(xirr(&[0, 100, 100], &[-100.0, -50.0, 40.0]), None);
        assert_eq!(xirr(&[0, 0], &[-100.0, 110.0]), None, "no elapsed time");
        assert_eq!(xirr(&[0, 10], &[100.0, 110.0]), None, "no sign change");
    }

    #[test]
    fn xirr_keeps_a_near_total_loss_distinct_from_minus_one() {
        // Losing all but 1e-9 of it in a year is a rate extremely close to -1, but not equal to it.
        let rate = xirr(&[0, 365], &[-100.0, 1e-7]).expect("root");
        assert!(rate > -1.0 && rate < -0.999_999_99, "{rate}");
        assert!((rate + 1.0 - 1e-9).abs() < 1e-15, "{rate}");
        // So little is left that the annual rate is -1 to double precision.
        let gone = xirr(&[0, 1], &[-1e300, 1e-300]).expect("root");
        assert_eq!(gone, -1.0);
    }

    #[test]
    fn xirr_that_cannot_be_represented_is_none() {
        // Doubling in one day is 2^365 a year, far beyond the double range.
        assert_eq!(xirr(&[0, 1], &[-1.0, 1e300]), None);
    }

    #[test]
    fn rolling_window_std_matches_two_pass_across_edge_cases() {
        let cases: Vec<(&str, Vec<f64>)> = vec![
            ("constant", vec![0.005; 100]),
            ("constant_huge_offset", vec![1.0e8; 100]),
            (
                "tiny_variance_huge_offset",
                (0..100).map(|i| 1.0e8 + (i as f64) * 1.0e-6).collect(),
            ),
            (
                "huge_variance",
                (0..100)
                    .map(|i| if i % 2 == 0 { 1.0e6 } else { -1.0e6 })
                    .collect(),
            ),
            (
                "mixed_daily_returns",
                (0..200)
                    .map(|i| 0.0004 + 0.012 * ((i as f64) * 0.13).sin())
                    .collect(),
            ),
            (
                "with_nan",
                (0..100)
                    .map(|i| if i == 42 { f64::NAN } else { 0.001 * i as f64 })
                    .collect(),
            ),
        ];
        for (name, series) in cases {
            let n = series.len();
            let finite: Vec<f64> = series.iter().copied().filter(|v| v.is_finite()).collect();
            let shift = if finite.is_empty() {
                0.0
            } else {
                finite.iter().sum::<f64>() / finite.len() as f64
            };
            let mut ps = vec![0.0; n + 1];
            let mut pq = vec![0.0; n + 1];
            let mut nf = vec![0usize; n + 1];
            let (mut s1, mut c1, mut s2, mut c2, mut bad) =
                (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0usize);
            for (i, &v) in series.iter().enumerate() {
                if v.is_finite() {
                    let d = v - shift;
                    let t1 = s1 + d;
                    c1 += if s1.abs() >= d.abs() {
                        (s1 - t1) + d
                    } else {
                        (d - t1) + s1
                    };
                    s1 = t1;
                    let sq = d * d;
                    let t2 = s2 + sq;
                    c2 += if s2.abs() >= sq.abs() {
                        (s2 - t2) + sq
                    } else {
                        (sq - t2) + s2
                    };
                    s2 = t2;
                } else {
                    bad += 1;
                }
                ps[i + 1] = s1 + c1;
                pq[i + 1] = s2 + c2;
                nf[i + 1] = bad;
            }
            for win in [2usize, 20, 60] {
                for end in win..=n {
                    let from = end - win;
                    let fast = rolling_window_std(
                        &series[from..end],
                        win,
                        ps[end] - ps[from],
                        pq[end] - pq[from],
                        nf[end] - nf[from],
                        shift,
                    );
                    let expected = mean_and_std(&series[from..end]).1;
                    match (fast, expected) {
                        (Some(a), Some(b)) if a.is_nan() && b.is_nan() => {}
                        (Some(a), Some(b)) => {
                            let scale = b.abs().max(1.0);
                            assert!(
                                (a - b).abs() <= 1e-12 * scale,
                                "{name} win={win} end={end}: {a} vs {b}"
                            );
                        }
                        (None, None) => {}
                        _ => panic!("{name} win={win} end={end}: {fast:?} vs {expected:?}"),
                    }
                }
            }
        }
    }
}
