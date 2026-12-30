//! Public entry points: [`run_backtest`] and [`compare_backtests`] over a [`PreparedDataset`].
//!
//! The engine never returns a partial result. Every refusal is a [`BacktestFailure`] with one of the reasons of
//! docs/CONTRACT.md section 4 and a Korean message ready to display. Checks run in a fixed order: options, then the
//! portfolio (weights, assets, rule), then the date range, then null gaps, then the CPI, then the loop (total loss) and
//! finally the finiteness of every number that leaves.

use std::collections::HashSet;

use crate::calendar::{is_calendar_date, lower_bound, month_label, upper_bound};
use crate::dataset::{CpiStatus, PreparedAsset, PreparedDataset};
use crate::metrics::{
    MetricsInput, compute_correlation, compute_drawdown, compute_metrics, compute_period_returns,
    compute_reliability, compute_reliability_actual_share, compute_rolling,
};
use crate::simulate::{
    AssetBounds, Rule, SimInput, SimParams, Simulation, first_funded_row, simulate,
    simulate_with_options,
};
use crate::tax_estimate::{FifoReference, fifo_reference};
use crate::tax_korea::{KoreaOutcome, KoreaParams};
use crate::types::{
    BacktestFailure, BacktestOptions, BacktestOutcome, BacktestResult, BacktestWarning,
    CompareResult, FailureReason, NullGap, OkStatus, OrderedMap, PERIODS, Portfolio, RebalanceRule,
    Rolling, TaxEstimate, TaxTotal, TaxYear, UnrealizedGain, WarningCode,
};

pub(crate) const WEIGHT_SUM_TOLERANCE: f64 = 1e-9;
const ROLLING_3Y: usize = 756;
const ROLLING_5Y: usize = 1260;

fn non_negative_finite(x: f64) -> bool {
    x.is_finite() && x >= 0.0
}

/// A rule the loop can run, or the Korean reason it cannot.
pub(crate) fn parse_rule(rule: &RebalanceRule) -> Result<Rule, String> {
    match rule {
        RebalanceRule::None => Ok(Rule::None),
        RebalanceRule::Calendar { period } => match PERIODS.iter().position(|p| p == period) {
            Some(at) => Ok(Rule::Calendar {
                step: [1, 3, 6, 12][at],
            }),
            None => Err(format!("알 수 없는 주기: {period}")),
        },
        RebalanceRule::Interval { months } => {
            if months.is_finite() && months.fract() == 0.0 && *months >= 1.0 && *months < 1.0e9 {
                Ok(Rule::Interval {
                    months: *months as i64,
                })
            } else {
                Err(format!(
                    "지정 주기는 1 이상 10억 미만의 정수 개월이어야 합니다: {months}"
                ))
            }
        }
        RebalanceRule::Band { band_pct, policy }
        | RebalanceRule::Composite { band_pct, policy } => {
            if !non_negative_finite(*band_pct) {
                return Err(format!("밴드 폭은 0 이상의 숫자여야 합니다: {band_pct}"));
            }
            let full = match policy.as_str() {
                "full" => true,
                "partial" => false,
                other => return Err(format!("알 수 없는 밴드 정책: {other}")),
            };
            let band = band_pct / 100.0;
            Ok(if matches!(rule, RebalanceRule::Band { .. }) {
                Rule::Band { band, full }
            } else {
                Rule::Composite { band, full }
            })
        }
        RebalanceRule::Unknown { kind } => {
            if kind == "(없음)" {
                Err(String::from("리밸런싱 규칙이 없습니다."))
            } else {
                Err(format!("알 수 없는 규칙: {kind}"))
            }
        }
    }
}

fn options_error(options: &BacktestOptions) -> Option<String> {
    if !is_calendar_date(&options.start) || !is_calendar_date(&options.end) {
        return Some(format!(
            "날짜는 달력에 있는 YYYY-MM-DD여야 합니다: {}, {}",
            options.start, options.end
        ));
    }
    if options.start > options.end {
        return Some(format!(
            "시작일({})이 종료일({})보다 늦습니다.",
            options.start, options.end
        ));
    }
    if !non_negative_finite(options.initial_usd) {
        return Some(String::from("초기금은 0 이상의 숫자여야 합니다."));
    }
    if !non_negative_finite(options.monthly_contribution_usd) {
        return Some(String::from("월 납입액은 0 이상의 숫자여야 합니다."));
    }
    if options.initial_usd == 0.0 && options.monthly_contribution_usd == 0.0 {
        return Some(String::from("초기금과 월 납입액이 모두 0입니다."));
    }
    if !non_negative_finite(options.fee_bps) || !non_negative_finite(options.slippage_bps) {
        return Some(String::from(
            "수수료와 슬리피지는 0 이상의 숫자여야 합니다.",
        ));
    }
    if !non_negative_finite(options.tax_rate_pct) {
        return Some(String::from("세율은 0 이상의 숫자여야 합니다."));
    }
    if (options.fee_bps + options.slippage_bps) / 10_000.0 + options.tax_rate_pct / 100.0 >= 1.0 {
        return Some(String::from(
            "거래비용률과 세율의 합이 100% 이상이면 계산할 수 없습니다.",
        ));
    }
    if options.data_mode != "extended" && options.data_mode != "actualOnly" {
        return Some(format!("알 수 없는 데이터 모드: {}", options.data_mode));
    }
    if options.fx_mode != "none" && options.fx_mode != "fxApplied" {
        return Some(format!("알 수 없는 환율 모드: {}", options.fx_mode));
    }
    // Shape of the M3 options is checked whatever `taxMode` is, so the refusal never depends on another option.
    if options.contribution_policy != "target" && options.contribution_policy != "shortfall" {
        return Some(format!(
            "알 수 없는 납입 정책: {}",
            options.contribution_policy
        ));
    }
    if options.tax_mode != "simple" && options.tax_mode != "korea" {
        return Some(format!("알 수 없는 세금 모드: {}", options.tax_mode));
    }
    if !non_negative_finite(options.tax_deduction_krw) {
        return Some(String::from("연간 공제액은 0 이상의 숫자여야 합니다."));
    }
    if !(options.dividend_withholding_pct.is_finite()
        && (0.0..100.0).contains(&options.dividend_withholding_pct))
    {
        return Some(String::from(
            "분배금 원천징수율은 0 이상 100 미만의 숫자여야 합니다.",
        ));
    }
    None
}

const BOUNDS_TOLERANCE: f64 = 1e-9;

/// Validates `Portfolio::bounds` against the held assets and their target percentages (CONTRACT section 4,
/// interpretation 12.3). Returns the bounds aligned with `asset_ids`; an absent or empty `bounds` is all `None`.
pub(crate) fn parse_bounds(
    bounds: &Option<serde_json::Value>,
    asset_ids: &[String],
    target_pct: &[f64],
) -> Result<Vec<AssetBounds>, String> {
    let mut out = vec![AssetBounds::default(); asset_ids.len()];
    let Some(value) = bounds else {
        return Ok(out);
    };
    let Some(object) = value.as_object() else {
        return Err(String::from("상하한은 자산별 객체여야 합니다."));
    };
    for (id, entry) in object {
        let Some(at) = asset_ids.iter().position(|a| a == id) else {
            return Err(format!(
                "상하한의 키는 비중이 0보다 큰 보유 자산이어야 합니다: {id}"
            ));
        };
        let Some(fields) = entry.as_object() else {
            return Err(format!("{id} 상하한은 객체여야 합니다."));
        };
        if let Some(unknown) = fields.keys().find(|k| *k != "minPct" && *k != "maxPct") {
            return Err(format!("{id} 상하한에 알 수 없는 키가 있습니다: {unknown}"));
        }
        let read = |key: &str| -> Result<Option<f64>, String> {
            match fields.get(key) {
                None => Ok(None),
                Some(v) => match v.as_f64() {
                    Some(x) if x.is_finite() => Ok(Some(x)),
                    _ => Err(format!("{id}의 {key}가 올바른 숫자가 아닙니다.")),
                },
            }
        };
        let min = read("minPct")?;
        let max = read("maxPct")?;
        let target = target_pct[at];
        if let Some(min) = min
            && !(min >= 0.0 && min <= target + BOUNDS_TOLERANCE)
        {
            return Err(format!(
                "{id}의 minPct({min})는 0 이상이고 목표 비중({target}) 이하여야 합니다."
            ));
        }
        if let Some(max) = max
            && !(max <= 100.0 && max >= target - BOUNDS_TOLERANCE)
        {
            return Err(format!(
                "{id}의 maxPct({max})는 100 이하이고 목표 비중({target}) 이상이어야 합니다."
            ));
        }
        out[at] = AssetBounds {
            min_pct: min,
            max_pct: max,
        };
    }
    Ok(out)
}

/// A portfolio resolved against the dataset: held assets in weight-key order, decimal targets, the rule in force.
struct Held<'a> {
    id: &'a str,
    name: &'a str,
    rule: RebalanceRule,
    parsed_rule: Rule,
    asset_ids: Vec<String>,
    assets: Vec<&'a PreparedAsset>,
    target: Vec<f64>,
    /// Per-asset limits aligned with `asset_ids` (all `None` without `bounds`).
    bounds: Vec<AssetBounds>,
}

fn resolve_portfolio<'a>(
    prepared: &'a PreparedDataset,
    portfolio: &'a Portfolio,
    options: &BacktestOptions,
) -> Result<Held<'a>, BacktestFailure> {
    let mut sum = 0.0;
    let mut asset_ids = Vec::new();
    let mut percents = Vec::new();
    for (id, weight) in portfolio.weights.iter() {
        if !non_negative_finite(*weight) {
            return Err(BacktestFailure::new(
                &portfolio.id,
                FailureReason::InvalidWeights,
                format!("{id} 비중이 올바르지 않습니다: {weight}"),
            ));
        }
        sum += weight;
        if *weight > 0.0 {
            asset_ids.push(id.clone());
            percents.push(*weight);
        }
    }
    if asset_ids.is_empty() {
        return Err(BacktestFailure::new(
            &portfolio.id,
            FailureReason::InvalidWeights,
            "비중이 있는 자산이 없습니다.",
        ));
    }
    if (sum - 100.0).abs() > WEIGHT_SUM_TOLERANCE {
        return Err(BacktestFailure::new(
            &portfolio.id,
            FailureReason::InvalidWeights,
            format!("비중 합이 100이 아닙니다: {sum}"),
        ));
    }
    let mut assets = Vec::with_capacity(asset_ids.len());
    for id in &asset_ids {
        match prepared.asset(id) {
            Some(asset) => assets.push(asset),
            None => {
                return Err(BacktestFailure::new(
                    &portfolio.id,
                    FailureReason::UnknownAsset,
                    format!("데이터셋에 없는 자산입니다: {id}"),
                ));
            }
        }
    }
    let rule = portfolio
        .rebalance
        .clone()
        .unwrap_or_else(|| options.rebalance.clone());
    let parsed_rule = parse_rule(&rule).map_err(|message| {
        BacktestFailure::new(&portfolio.id, FailureReason::InvalidRule, message)
    })?;
    let target_pct: Vec<f64> = percents.iter().map(|w| w / sum * 100.0).collect();
    let bounds = parse_bounds(&portfolio.bounds, &asset_ids, &target_pct).map_err(|message| {
        BacktestFailure::new(&portfolio.id, FailureReason::InvalidBounds, message)
    })?;
    Ok(Held {
        id: &portfolio.id,
        name: &portfolio.name,
        rule,
        parsed_rule,
        asset_ids,
        assets,
        target: percents.iter().map(|w| w / sum).collect(),
        bounds,
    })
}

struct Range {
    s: usize,
    e: usize,
    warnings: Vec<BacktestWarning>,
}

fn warning(code: WarningCode, message: String) -> BacktestWarning {
    BacktestWarning { code, message }
}

/// Why an asset cannot take part in an actualOnly run ending at `end`, or `None`. The first actual close is the
/// purchase, so a return needs one more session on or before the end.
fn actual_history_error(
    prepared: &PreparedDataset,
    asset: &PreparedAsset,
    end: &str,
) -> Option<String> {
    let id = &asset.id;
    let Some(actual_from) = &asset.actual_from else {
        return Some(format!(
            "{id}에는 실제 상품 데이터가 없어 실제 구간 모드로 계산할 수 없습니다."
        ));
    };
    if lower_bound(prepared.dates(), actual_from) + 1 >= upper_bound(prepared.dates(), end) {
        return Some(format!(
            "{id}의 실제 데이터({actual_from}~)로는 종료일 {end}까지 수익률을 계산할 거래일이 없습니다."
        ));
    }
    None
}

/// Adjusts to trading days (start forward, end backward) and applies the actualOnly floor to a whole group of assets.
fn resolve_range(
    prepared: &PreparedDataset,
    group: &[&PreparedAsset],
    options: &BacktestOptions,
    owner_id: &str,
) -> Result<Range, BacktestFailure> {
    let dates = prepared.dates();
    let mut warnings = Vec::new();
    let mut requested = options.start.clone();
    if options.data_mode == "actualOnly" {
        let mut latest = String::new();
        let mut latest_id = "";
        for asset in group {
            if let Some(message) = actual_history_error(prepared, asset, &options.end) {
                return Err(BacktestFailure::new(
                    owner_id,
                    FailureReason::NoActualData,
                    message,
                ));
            }
            let actual_from = asset.actual_from.as_deref().unwrap_or_default();
            if actual_from > latest.as_str() {
                latest = actual_from.to_string();
                latest_id = &asset.id;
            }
        }
        if latest > requested {
            warnings.push(warning(
                WarningCode::ActualOnlyStart,
                format!("실제 구간 모드: {latest_id}의 첫 실제 종가일 {latest}로 공통 시작일을 옮겼습니다(요청 {}).", options.start),
            ));
            requested = latest;
        }
    }
    let s = lower_bound(dates, &requested);
    let e = upper_bound(dates, &options.end) as isize - 1;
    if s >= dates.len() || e < 0 || (e as usize) < s + 1 {
        return Err(BacktestFailure::new(
            owner_id,
            FailureReason::EmptyRange,
            format!(
                "{requested}~{} 구간에 수익률을 계산할 거래일이 부족합니다(시작일과 그다음 거래일이 필요합니다).",
                options.end
            ),
        ));
    }
    let e = e as usize;
    let (first, last) = (&dates[0], &dates[dates.len() - 1]);
    if requested.as_str() < first.as_str() {
        warnings.push(warning(WarningCode::StartBeforeData, format!("시작일 {requested}은 데이터 범위({first}~{last}) 밖이라 데이터 첫날 {}로 옮겼습니다.", dates[s])));
    } else if dates[s] != requested {
        warnings.push(warning(
            WarningCode::StartAdjusted,
            format!(
                "시작일 {requested}은 거래일이 아니라 다음 거래일 {}로 맞췄습니다.",
                dates[s]
            ),
        ));
    }
    if options.end.as_str() > last.as_str() {
        warnings.push(warning(
            WarningCode::EndAfterData,
            format!(
                "종료일 {}은 데이터 범위({first}~{last}) 밖이라 데이터 마지막 날 {}로 옮겼습니다.",
                options.end, dates[e]
            ),
        ));
    } else if dates[e] != options.end {
        warnings.push(warning(
            WarningCode::EndAdjusted,
            format!(
                "종료일 {}은 거래일이 아니라 직전 거래일 {}로 맞췄습니다.",
                options.end, dates[e]
            ),
        ));
    }
    Ok(Range { s, e, warnings })
}

fn collect_gaps(
    dates: &[String],
    series: &[f64],
    from: usize,
    to: usize,
    kind: &str,
    id: &str,
    out: &mut Vec<NullGap>,
) {
    let mut i = from;
    while i <= to {
        if !series[i].is_nan() {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < to && series[j + 1].is_nan() {
            j += 1;
        }
        out.push(NullGap {
            series: kind.to_string(),
            id: id.to_string(),
            start: dates[i].clone(),
            end: dates[j].clone(),
            days: j - i + 1,
        });
        i = j + 1;
    }
}

/// Null inside the analysis range. Returns apply on `(start, end]`: the start return is never used, because the
/// purchase happens at that close. FX levels are needed on the start date too, as the base of the first ratio.
fn find_null_gaps(
    prepared: &PreparedDataset,
    held: &Held,
    fx_applied: bool,
    korea: bool,
    s: usize,
    e: usize,
) -> Vec<NullGap> {
    let mut gaps = Vec::new();
    let dates = prepared.dates();
    for (a, asset) in held.assets.iter().enumerate() {
        collect_gaps(
            dates,
            &asset.returns,
            s + 1,
            e,
            "asset",
            &held.asset_ids[a],
            &mut gaps,
        );
    }
    collect_gaps(
        dates,
        prepared.risk_free(),
        s + 1,
        e,
        "riskFree",
        "riskFree",
        &mut gaps,
    );
    // `korea` converts every purchase and sale to won on its own day, so it needs the rate whatever `fxMode` is.
    if fx_applied || korea {
        collect_gaps(dates, prepared.fx(), s, e, "fx", "usdkrw", &mut gaps);
    }
    gaps
}

fn gap_message(gaps: &[NullGap]) -> String {
    let parts: Vec<String> = gaps
        .iter()
        .map(|g| {
            if g.start == g.end {
                format!("{} {}", g.id, g.start)
            } else {
                format!("{} {}~{} ({}거래일)", g.id, g.start, g.end, g.days)
            }
        })
        .collect();
    format!(
        "분석 구간에 데이터 없음(null)이 있어 결과를 만들지 않습니다: {}",
        parts.join(", ")
    )
}

/// The display factor `cpi_start / cpi_i` for `i` in `[s, e]`, and the CPI warnings.
fn build_deflator(
    prepared: &PreparedDataset,
    s: usize,
    e: usize,
    owner_id: &str,
) -> Result<(Vec<f64>, Vec<BacktestWarning>), BacktestFailure> {
    let cpi = prepared.cpi();
    let months = prepared.month_indices();
    if cpi.status[s] == CpiStatus::BeforeFirst {
        return Err(BacktestFailure::new(
            owner_id,
            FailureReason::CpiUnavailable,
            format!(
                "시작일 {}은 CPI 첫 달 이전이라 실질 환산을 할 수 없습니다.",
                prepared.dates()[s]
            ),
        ));
    }
    let mut deflator = vec![0.0; prepared.len()];
    let base = cpi.values[s];
    let mut missing = Vec::new();
    let mut after = Vec::new();
    let mut last_seen = i64::MIN;
    for i in s..=e {
        deflator[i] = base / cpi.values[i];
        let month = months[i];
        if month == last_seen {
            continue;
        }
        last_seen = month;
        match cpi.status[i] {
            CpiStatus::MissingMonth => missing.push(format!(
                "{}({} 값 사용)",
                month_label(month),
                month_label(cpi.used_month[i])
            )),
            CpiStatus::AfterLatest => after.push(month_label(month)),
            _ => {}
        }
    }
    let mut warnings = Vec::new();
    if !missing.is_empty() {
        warnings.push(warning(
            WarningCode::CpiMissingMonth,
            format!(
                "CPI가 발표되지 않은 달은 직전 달 값을 썼습니다: {}",
                missing.join(", ")
            ),
        ));
    }
    if !after.is_empty() {
        warnings.push(warning(
            WarningCode::CpiAfterLatest,
            format!(
                "CPI 최신월({}) 이후 {}은 마지막 값을 유지했습니다.",
                month_label(cpi.used_month[e]),
                after.join(", ")
            ),
        ));
    }
    Ok((deflator, warnings))
}

/// The `korea` estimate of a finished loop (interpretations 15 and 16).
fn build_tax_estimate(
    outcome: &KoreaOutcome,
    options: &BacktestOptions,
    fifo: &FifoReference,
) -> TaxEstimate {
    let pct = options.dividend_withholding_pct / 100.0;
    let by_year: Vec<TaxYear> = outcome
        .years
        .iter()
        .enumerate()
        .map(|(at, row)| TaxYear {
            year: outcome.start_year + at as i32,
            realized_gain_krw: row.realized_krw,
            taxable_krw: (row.realized_krw - options.tax_deduction_krw).max(0.0),
            tax_krw: row.tax_krw,
            fifo_realized_gain_krw: Some(fifo.realized_krw[at]),
            fifo_tax_krw: Some(fifo.tax_krw[at]),
            dividend_krw: row.dividend_krw,
            withholding_krw: row.dividend_krw * pct,
        })
        .collect();
    let total = TaxTotal {
        tax_krw: by_year.iter().map(|y| y.tax_krw).sum(),
        fifo_tax_krw: Some(fifo.tax_krw.iter().sum()),
        withholding_krw: by_year.iter().map(|y| y.withholding_krw).sum(),
    };
    TaxEstimate {
        estimate: true,
        rate_pct: options.tax_rate_pct,
        deduction_krw: options.tax_deduction_krw,
        withholding_pct: options.dividend_withholding_pct,
        by_year,
        total,
        unrealized_gain_krw: UnrealizedGain {
            moving_average: outcome.unrealized_moving_average_krw,
            fifo: Some(fifo.unrealized_krw),
        },
        basis_clipped: outcome.basis_clipped || fifo.clipped,
    }
}

fn first_non_finite(fields: &[(&str, &[f64])], optional: &[(&str, Option<f64>)]) -> Option<String> {
    for (name, values) in fields {
        if values.iter().any(|v| !v.is_finite()) {
            return Some((*name).to_string());
        }
    }
    for (name, value) in optional {
        if matches!(value, Some(v) if !v.is_finite()) {
            return Some((*name).to_string());
        }
    }
    None
}

fn run_resolved(
    prepared: &PreparedDataset,
    held: &Held,
    options: &BacktestOptions,
    range: &Range,
) -> BacktestOutcome {
    let (s, e) = (range.s, range.e);
    let dates = prepared.dates();
    let fx_applied = options.fx_mode == "fxApplied";
    let fail = |reason: FailureReason, message: String| {
        BacktestOutcome::Failure(BacktestFailure::new(held.id, reason, message))
    };

    let gaps = find_null_gaps(
        prepared,
        held,
        fx_applied,
        options.tax_mode == "korea",
        s,
        e,
    );
    if !gaps.is_empty() {
        let mut refused = BacktestFailure::new(held.id, FailureReason::NullGap, gap_message(&gaps));
        refused.gaps = gaps;
        return BacktestOutcome::Failure(refused);
    }

    // With no initial capital the first contribution acts as the opening purchase, so a return must follow it.
    if options.initial_usd == 0.0 && first_funded_row(prepared, s, e, 0.0) + s >= e {
        return fail(
            FailureReason::EmptyRange,
            format!(
                "초기금이 0이면 첫 납입일 다음 거래일부터 수익률이 생깁니다. {}~{} 구간에는 그런 거래일이 없습니다.",
                dates[s], dates[e]
            ),
        );
    }

    let mut warnings = range.warnings.clone();
    // Limits only change the band decision; any other rule ignores them and says so (interpretation 12.2).
    if held
        .bounds
        .iter()
        .any(|b| b.min_pct.is_some() || b.max_pct.is_some())
        && !matches!(held.parsed_rule, Rule::Band { .. } | Rule::Composite { .. })
    {
        warnings.push(warning(
            WarningCode::BoundsUnused,
            String::from(
                "종목별 상하한은 밴드·복합 규칙에서만 쓰입니다. 이 규칙에서는 적용하지 않았습니다.",
            ),
        ));
    }
    let mut deflator: Option<Vec<f64>> = None;
    if options.real {
        match build_deflator(prepared, s, e, held.id) {
            Ok((values, cpi_warnings)) => {
                deflator = Some(values);
                warnings.extend(cpi_warnings);
            }
            Err(refused) => return BacktestOutcome::Failure(refused),
        }
    }

    let params = SimParams {
        initial: options.initial_usd,
        contribution: options.monthly_contribution_usd,
        cost_rate: (options.fee_bps + options.slippage_bps) / 10_000.0,
        tax_rate: options.tax_rate_pct / 100.0,
        reinvest: options.reinvest_distributions,
        fx_applied,
        shortfall: options.contribution_policy == "shortfall",
        korea: (options.tax_mode == "korea").then_some(KoreaParams {
            rate: options.tax_rate_pct / 100.0,
            deduction_krw: options.tax_deduction_krw,
            withholding_pct: options.dividend_withholding_pct,
        }),
    };
    let sim: Simulation = simulate(&SimInput {
        prepared,
        assets: &held.assets,
        target: &held.target,
        bounds: &held.bounds,
        start: s,
        end: e,
        params,
        rule: held.parsed_rule,
        deflator: deflator.as_deref(),
    });
    if let Some(row) = sim.total_loss_row {
        return fail(
            FailureReason::TotalLoss,
            format!(
                "{} 종가에 평가액이 0 이하가 되어 그 뒤의 수익률을 정의할 수 없습니다. 결과를 만들지 않습니다.",
                dates[s + row]
            ),
        );
    }
    let funded = sim.funded_row;
    // The start date counts too: it is a session with no capital, so the number is how far the statistics moved.
    if options.initial_usd == 0.0 {
        warnings.push(warning(
            WarningCode::ZeroCapitalDays,
            format!(
                "초기금이 0이라 첫 납입일 {} 전 {funded}거래일은 수익률이 없어 지표에서 뺐습니다.",
                dates[s + funded]
            ),
        ));
    }

    let funded_twr = &sim.twr[funded..];
    let funded_daily = &sim.daily_returns[funded..];
    let drawdown = compute_drawdown(&sim.twr, funded);
    let periods = compute_period_returns(prepared, funded_twr, s + funded, e);
    let final_value = sim.value[sim.value.len() - 1];
    let metrics = compute_metrics(
        &MetricsInput {
            prepared,
            s,
            e,
            twr: &sim.twr,
            daily_returns: &sim.daily_returns,
            excess: &sim.excess,
            final_value,
            flows: &sim.flows,
            longest_losing_months: periods.longest_losing_months,
            funded_row: funded,
        },
        &drawdown,
    );

    let mut contribution_usd = OrderedMap::new();
    for (id, pnl) in held.asset_ids.iter().zip(&sim.pnl) {
        contribution_usd.insert(id.clone(), *pnl);
    }

    let rolling = Rolling {
        three_year: compute_rolling(
            prepared,
            funded_twr,
            funded_daily,
            s + funded,
            e,
            ROLLING_3Y,
        ),
        five_year: compute_rolling(
            prepared,
            funded_twr,
            funded_daily,
            s + funded,
            e,
            ROLLING_5Y,
        ),
    };

    let annual: Vec<f64> = periods.annual.iter().map(|p| p.ret).collect();
    let monthly: Vec<f64> = periods.monthly.iter().map(|p| p.ret).collect();
    let rolling_cagr: Vec<f64> = rolling
        .three_year
        .cagr
        .iter()
        .chain(&rolling.five_year.cagr)
        .copied()
        .collect();
    let event_numbers: Vec<f64> = sim
        .events
        .iter()
        .flat_map(|ev| {
            [
                ev.pre_cash_weight,
                ev.turnover,
                ev.cost,
                ev.tax,
                ev.pre_value,
                ev.post_value,
            ]
            .into_iter()
            .chain(ev.pre_weights.iter().copied())
            .chain(ev.post_weights.iter().copied())
            .chain(ev.trades.iter().copied())
        })
        .collect();
    let tax_estimate = sim.korea.as_ref().map(|outcome| {
        let fifo = fifo_reference(
            outcome,
            &dates[s..=e],
            held.assets.len(),
            options.reinvest_distributions,
            options.tax_deduction_krw,
            options.tax_rate_pct / 100.0,
            outcome.ledger.last_kappa(),
        );
        build_tax_estimate(outcome, options, &fifo)
    });
    if tax_estimate.is_some() {
        warnings.push(warning(
            WarningCode::TaxIsEstimate,
            String::from(
                "한국 세제 계산은 추정입니다. 이동평균 원가와 거래일 환율 기준이며 세무 자문이 아닙니다.",
            ),
        ));
    }
    let estimate_numbers: Vec<f64> = tax_estimate
        .iter()
        .flat_map(|t| {
            t.by_year
                .iter()
                .flat_map(|y| {
                    [
                        y.realized_gain_krw,
                        y.taxable_krw,
                        y.tax_krw,
                        y.dividend_krw,
                        y.withholding_krw,
                    ]
                    .into_iter()
                    .chain(y.fifo_realized_gain_krw)
                    .chain(y.fifo_tax_krw)
                })
                .chain([
                    t.total.tax_krw,
                    t.total.withholding_krw,
                    t.unrealized_gain_krw.moving_average,
                ])
                .chain(t.unrealized_gain_krw.fifo)
                .chain(t.total.fifo_tax_krw)
        })
        .chain(
            sim.events
                .iter()
                .flat_map(|ev| ev.realized_gain_krw.into_iter().chain(ev.tax_krw)),
        )
        .collect();
    let scalars = [
        final_value,
        sim.invested,
        sim.total_cost,
        sim.total_tax,
        sim.cash_pnl,
        metrics.cagr,
        metrics.mdd,
    ];
    let broken = first_non_finite(
        &[
            ("finalValue", &scalars[0..1]),
            ("invested", &scalars[1..2]),
            ("totalCost", &scalars[2..3]),
            ("totalTax", &scalars[3..4]),
            ("contributionCash", &scalars[4..5]),
            ("contributionUsd", &sim.pnl),
            ("value", &sim.value),
            ("twr", &sim.twr),
            ("dailyReturns", &sim.daily_returns),
            ("annualReturns", &annual),
            ("monthlyReturns", &monthly),
            ("rollingCagr", &rolling_cagr),
            ("cagr", &scalars[5..6]),
            ("mdd", &scalars[6..7]),
            // Not statistics, but they leave the engine too: no NaN or infinity may reach an output.
            ("weights", &sim.weights),
            ("cashWeight", &sim.cash_weight),
            ("drawdown", &drawdown.drawdown),
            ("rebalances", &event_numbers),
            ("taxEstimate", &estimate_numbers),
        ],
        &[
            ("volatility", metrics.volatility),
            ("sharpe", metrics.sharpe),
            ("sortino", metrics.sortino),
            ("calmar", metrics.calmar),
            ("mwr", metrics.mwr),
        ],
    );
    if let Some(name) = broken {
        return fail(
            FailureReason::NonFiniteResult,
            format!(
                "계산 결과 {name}에 유한하지 않은 값이 나와 결과를 만들지 않습니다. 구간이 너무 짧거나 수익률이 극단적인 경우입니다."
            ),
        );
    }

    // The monthly correlation compounds each asset's daily move in the terms the result is shown in.
    let mut day_factor = vec![1.0; prepared.len()];
    for i in s + 1..=e {
        if fx_applied {
            day_factor[i] *= prepared.fx()[i] / prepared.fx()[i - 1];
        }
        if let Some(deflator) = &deflator {
            day_factor[i] *= deflator[i] / deflator[i - 1];
        }
    }
    let correlation = compute_correlation(
        prepared,
        &held.asset_ids,
        &held.assets,
        s + funded,
        e,
        &day_factor,
    );
    let reliability = compute_reliability(
        prepared,
        &held.asset_ids,
        &held.assets,
        &held.target,
        s + funded,
        e,
    );

    BacktestOutcome::Ok(Box::new(BacktestResult {
        status: OkStatus::Ok,
        portfolio_id: held.id.to_string(),
        portfolio_name: held.name.to_string(),
        start: dates[s].clone(),
        end: dates[e].clone(),
        rebalance_rule: held.rule.clone(),
        asset_ids: held.asset_ids.clone(),
        target_weights: held.target.clone(),
        dates: dates[s..=e].to_vec(),
        value: sim.value,
        twr: sim.twr,
        drawdown: drawdown.drawdown,
        daily_returns: sim.daily_returns,
        weights: sim.weights,
        cash_weight: sim.cash_weight,
        trade_count: sim.events.len(),
        rebalances: sim.events,
        total_cost: sim.total_cost,
        total_tax: sim.total_tax,
        invested: sim.invested,
        final_value,
        metrics,
        annual_returns: periods.annual,
        monthly_returns: periods.monthly,
        rolling,
        contribution_usd,
        contribution_cash: sim.cash_pnl,
        correlation,
        reliability,
        warnings,
        tax_estimate,
    }))
}

/// Runs one portfolio. Returns a failure rather than a partial result.
pub fn run_backtest(
    prepared: &PreparedDataset,
    portfolio: &Portfolio,
    options: &BacktestOptions,
) -> BacktestOutcome {
    if let Some(message) = options_error(options) {
        return BacktestOutcome::Failure(BacktestFailure::new(
            &portfolio.id,
            FailureReason::InvalidOptions,
            message,
        ));
    }
    let held = match resolve_portfolio(prepared, portfolio, options) {
        Ok(held) => held,
        Err(refused) => return BacktestOutcome::Failure(refused),
    };
    let range = match resolve_range(prepared, &held.assets, options, &portfolio.id) {
        Ok(range) => range,
        Err(refused) => return BacktestOutcome::Failure(refused),
    };
    run_resolved(prepared, &held, options, &range)
}

/// Runs a comparison on common dates. Portfolios that fail validation are reported and do not move the common start.
/// With `actualOnly` the start is the latest `actualFrom` across all remaining portfolios. A null gap refuses only the
/// portfolio that holds the asset; the others keep the same dates.
pub fn compare_backtests(
    prepared: &PreparedDataset,
    portfolios: &[Portfolio],
    options: &BacktestOptions,
) -> CompareResult {
    let fallback = |failures: Vec<BacktestFailure>| CompareResult {
        start: options.start.clone(),
        end: options.end.clone(),
        results: Vec::new(),
        failures,
        warnings: Vec::new(),
    };
    if let Some(message) = options_error(options) {
        return fallback(
            portfolios
                .iter()
                .map(|p| {
                    BacktestFailure::new(&p.id, FailureReason::InvalidOptions, message.clone())
                })
                .collect(),
        );
    }

    let mut failures: Vec<Option<BacktestFailure>> = vec![None; portfolios.len()];
    let mut helds: Vec<Option<Held>> = Vec::with_capacity(portfolios.len());
    let mut group: Vec<&PreparedAsset> = Vec::new();
    let mut in_group: HashSet<&str> = HashSet::new();
    for (index, portfolio) in portfolios.iter().enumerate() {
        let held = match resolve_portfolio(prepared, portfolio, options) {
            Ok(held) => held,
            Err(refused) => {
                failures[index] = Some(refused);
                helds.push(None);
                continue;
            }
        };
        // An asset with no actual return by the end refuses its own portfolio, not the rest of the comparison.
        if options.data_mode == "actualOnly"
            && let Some(message) = held
                .assets
                .iter()
                .find_map(|asset| actual_history_error(prepared, asset, &options.end))
        {
            failures[index] = Some(BacktestFailure::new(
                &portfolio.id,
                FailureReason::NoActualData,
                message,
            ));
            helds.push(None);
            continue;
        }
        for asset in &held.assets {
            if in_group.insert(asset.id.as_str()) {
                group.push(asset);
            }
        }
        helds.push(Some(held));
    }

    let collect = |failures: Vec<Option<BacktestFailure>>| -> Vec<BacktestFailure> {
        failures.into_iter().flatten().collect()
    };
    if helds.iter().all(Option::is_none) {
        return fallback(collect(failures));
    }

    let range = match resolve_range(prepared, &group, options, "") {
        Ok(range) => range,
        Err(refused) => {
            for (index, held) in helds.iter().enumerate() {
                if let Some(held) = held {
                    let mut copy = refused.clone();
                    copy.portfolio_id = held.id.to_string();
                    failures[index] = Some(copy);
                }
            }
            return fallback(collect(failures));
        }
    };

    let mut results = Vec::new();
    let mut warnings: Vec<BacktestWarning> = Vec::new();
    let mut remember = |list: &[BacktestWarning]| {
        for w in list {
            if !warnings
                .iter()
                .any(|seen| seen.code == w.code && seen.message == w.message)
            {
                warnings.push(w.clone());
            }
        }
    };
    remember(&range.warnings);
    for (index, held) in helds.iter().enumerate() {
        let Some(held) = held else { continue };
        match run_resolved(prepared, held, options, &range) {
            BacktestOutcome::Failure(refused) => failures[index] = Some(refused),
            BacktestOutcome::Ok(result) => {
                remember(&result.warnings);
                results.push(*result);
            }
        }
    }
    CompareResult {
        start: prepared.dates()[range.s].clone(),
        end: prepared.dates()[range.e].clone(),
        results,
        failures: collect(failures),
        warnings,
    }
}

/// Compact metrics returned by [`evaluate_summary`] / [`evaluate_summaries`] for exploration and walk-forward.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExploreSummaryMetrics {
    pub cagr: f64,
    pub mdd: f64,
    pub sharpe: Option<f64>,
    pub calmar: Option<f64>,
    pub twr_end: f64,
}

/// Summary-only backtest outcome for exploration and walk-forward: omits all per-day series, rolling windows,
/// period returns, monthly correlation, and FIFO reference columns.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExploreSummary {
    pub portfolio_id: String,
    pub metrics: ExploreSummaryMetrics,
    /// `reliability.byLevel.ACTUAL_ETF`.
    pub actual_share: f64,
}

/// One job in [`evaluate_summaries`].
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExploreJob {
    pub portfolio: Portfolio,
    pub options: BacktestOptions,
}

/// Evaluates one portfolio and returns only the summary fields read by exploration and walk-forward, or `None` if
/// the engine refuses the run (matching `run_backtest` failure conditions exactly).
pub fn evaluate_summary(
    prepared: &PreparedDataset,
    portfolio: &Portfolio,
    options: &BacktestOptions,
) -> Option<ExploreSummary> {
    if options_error(options).is_some() {
        return None;
    }
    let held = resolve_portfolio(prepared, portfolio, options).ok()?;
    let range = resolve_range(prepared, &held.assets, options, &portfolio.id).ok()?;
    let (s, e) = (range.s, range.e);
    let fx_applied = options.fx_mode == "fxApplied";
    let gaps = find_null_gaps(
        prepared,
        &held,
        fx_applied,
        options.tax_mode == "korea",
        s,
        e,
    );
    if !gaps.is_empty() {
        return None;
    }
    if options.initial_usd == 0.0 && first_funded_row(prepared, s, e, 0.0) + s >= e {
        return None;
    }
    let deflator = if options.real {
        Some(build_deflator(prepared, s, e, held.id).ok()?.0)
    } else {
        None
    };
    let params = SimParams {
        initial: options.initial_usd,
        contribution: options.monthly_contribution_usd,
        cost_rate: (options.fee_bps + options.slippage_bps) / 10_000.0,
        tax_rate: options.tax_rate_pct / 100.0,
        reinvest: options.reinvest_distributions,
        fx_applied,
        shortfall: options.contribution_policy == "shortfall",
        korea: (options.tax_mode == "korea").then_some(KoreaParams {
            rate: options.tax_rate_pct / 100.0,
            deduction_krw: options.tax_deduction_krw,
            withholding_pct: options.dividend_withholding_pct,
        }),
    };
    let sim: Simulation = simulate_with_options(
        &SimInput {
            prepared,
            assets: &held.assets,
            target: &held.target,
            bounds: &held.bounds,
            start: s,
            end: e,
            params,
            rule: held.parsed_rule,
            deflator: deflator.as_deref(),
        },
        false,
    );
    if sim.total_loss_row.is_some() {
        return None;
    }
    let funded = sim.funded_row;
    let drawdown = compute_drawdown(&sim.twr, funded);
    let final_value = sim.value[sim.value.len() - 1];
    let metrics = compute_metrics(
        &MetricsInput {
            prepared,
            s,
            e,
            twr: &sim.twr,
            daily_returns: &sim.daily_returns,
            excess: &sim.excess,
            final_value,
            flows: &sim.flows,
            longest_losing_months: 0,
            funded_row: funded,
        },
        &drawdown,
    );
    let scalars = [
        final_value,
        sim.invested,
        sim.total_cost,
        sim.total_tax,
        sim.cash_pnl,
        metrics.cagr,
        metrics.mdd,
        metrics.twr_end,
    ];
    let broken = first_non_finite(
        &[
            ("scalars", &scalars),
            ("contributionUsd", &sim.pnl),
            ("value", &sim.value),
            ("twr", &sim.twr),
            ("dailyReturns", &sim.daily_returns),
            ("weights", &sim.weights),
            ("cashWeight", &sim.cash_weight),
            ("drawdown", &drawdown.drawdown),
        ],
        &[
            ("volatility", metrics.volatility),
            ("sharpe", metrics.sharpe),
            ("sortino", metrics.sortino),
            ("calmar", metrics.calmar),
            ("mwr", metrics.mwr),
        ],
    );
    if broken.is_some() {
        return None;
    }
    let actual_share = compute_reliability_actual_share(&held.assets, &held.target, s + funded, e);
    Some(ExploreSummary {
        portfolio_id: held.id.to_string(),
        metrics: ExploreSummaryMetrics {
            cagr: metrics.cagr,
            mdd: metrics.mdd,
            sharpe: metrics.sharpe,
            calmar: metrics.calmar,
            twr_end: metrics.twr_end,
        },
        actual_share,
    })
}

/// Evaluates a batch of summary-only exploration jobs in order.
pub fn evaluate_summaries(
    prepared: &PreparedDataset,
    jobs: &[ExploreJob],
) -> Vec<Option<ExploreSummary>> {
    jobs.iter()
        .map(|job| evaluate_summary(prepared, &job.portfolio, &job.options))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const DATES: [&str; 8] = [
        "2023-01-30",
        "2023-01-31",
        "2023-02-01",
        "2023-02-02",
        "2023-02-03",
        "2023-02-06",
        "2023-02-28",
        "2023-03-01",
    ];

    fn asset(returns: Value, actual_from: Value) -> Value {
        json!({
            "returns": returns,
            "distributions": { "i": [], "y": [] },
            "segments": [{ "start": "2023-01-30", "end": "2023-03-01", "level": "ACTUAL_ETF", "sourceId": "t", "sourceLabel": "t" }],
            "actualFrom": actual_from,
        })
    }

    fn dataset(assets: Value, cpi: Value) -> PreparedDataset {
        let value = json!({
            "schemaVersion": 1, "generatedAt": "t", "dates": DATES, "assets": assets,
            "riskFree": { "returns": [null, 0, 0, 0, 0, 0, 0, 0], "sourceId": "r", "sourceLabel": "rf" },
            "fx": { "usdkrw": [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000], "sourceLabel": "fx" },
            "cpi": cpi,
        });
        PreparedDataset::from_value(&value).expect("valid dataset")
    }

    fn plain_cpi() -> Value {
        json!({ "months": ["2023-01", "2023-02", "2023-03"], "values": [100, 101, 102], "sourceLabel": "c", "seasonallyAdjusted": true })
    }

    fn two_assets() -> PreparedDataset {
        dataset(
            json!({
                "A": asset(json!([null, 0.01, 0.02, -0.01, 0.0, 0.03, 0.01, 0.0]), json!("2023-01-30")),
                "B": asset(json!([null, 0.0, 0.01, 0.01, 0.02, -0.02, 0.0, 0.01]), json!("2023-02-02")),
            }),
            plain_cpi(),
        )
    }

    fn portfolio(weights: Value) -> Portfolio {
        serde_json::from_value(json!({ "id": "p", "name": "p", "weights": weights }))
            .expect("portfolio")
    }

    fn options(patch: Value) -> BacktestOptions {
        let mut base = json!({
            "start": "2023-01-30", "end": "2023-03-01", "dataMode": "extended", "initialUsd": 100, "monthlyContributionUsd": 0,
            "rebalance": { "kind": "none" }, "reinvestDistributions": true, "feeBps": 0, "slippageBps": 0,
            "taxRatePct": 0, "fxMode": "none", "real": false,
        });
        for (key, value) in patch.as_object().expect("patch object") {
            base[key] = value.clone();
        }
        serde_json::from_value(base).expect("options")
    }

    fn reason(outcome: &BacktestOutcome) -> &'static str {
        outcome.failure().map_or("ok", |f| f.reason.as_str())
    }

    fn codes(outcome: &BacktestOutcome) -> Vec<&'static str> {
        outcome
            .ok()
            .expect("ok")
            .warnings
            .iter()
            .map(|w| w.code.as_str())
            .collect()
    }

    #[test]
    fn options_are_refused_with_invalid_options() {
        let prepared = two_assets();
        let p = portfolio(json!({ "A": 100 }));
        for (name, patch) in [
            (
                "start after end",
                json!({ "start": "2023-03-01", "end": "2023-01-30" }),
            ),
            ("impossible date", json!({ "start": "2023-02-30" })),
            ("negative initial", json!({ "initialUsd": -1 })),
            ("nothing invested", json!({ "initialUsd": 0 })),
            ("negative fee", json!({ "feeBps": -1 })),
            (
                "fee and tax reach 100%",
                json!({ "feeBps": 5000, "taxRatePct": 50 }),
            ),
            ("data mode", json!({ "dataMode": "bogus" })),
            ("fx mode", json!({ "fxMode": "bogus" })),
        ] {
            assert_eq!(
                reason(&run_backtest(&prepared, &p, &options(patch))),
                "invalid_options",
                "{name}"
            );
        }
    }

    #[test]
    fn m3_options_are_checked_and_explicit_defaults_equal_absent() {
        let prepared = two_assets();
        let p = portfolio(json!({ "A": 100 }));
        for (name, patch) in [
            ("policy text", json!({ "contributionPolicy": "bogus" })),
            ("policy null", json!({ "contributionPolicy": null })),
            ("tax mode text", json!({ "taxMode": "bogus" })),
            ("tax mode null", json!({ "taxMode": null })),
            ("deduction negative", json!({ "taxDeductionKrw": -1 })),
            ("deduction null", json!({ "taxDeductionKrw": null })),
            ("withholding 100", json!({ "dividendWithholdingPct": 100 })),
            (
                "withholding negative",
                json!({ "dividendWithholdingPct": -1 }),
            ),
            (
                "withholding null",
                json!({ "dividendWithholdingPct": null }),
            ),
        ] {
            assert_eq!(
                reason(&run_backtest(&prepared, &p, &options(patch))),
                "invalid_options",
                "{name}"
            );
        }
        // The explicit defaults are the absent fields.
        let plain = run_backtest(&prepared, &p, &options(json!({})));
        let explicit = run_backtest(
            &prepared,
            &p,
            &options(json!({
                "contributionPolicy": "target", "taxMode": "simple",
                "taxDeductionKrw": 2_500_000, "dividendWithholdingPct": 15
            })),
        );
        assert!(plain.is_ok());
        assert_eq!(plain, explicit);
    }

    #[test]
    fn bounds_are_checked_after_the_rule() {
        let prepared = two_assets();
        let o = options(json!({}));
        let with = |bounds: Value| {
            let mut p = portfolio(json!({ "A": 60, "B": 40 }));
            p.bounds = Some(bounds);
            reason(&run_backtest(&prepared, &p, &o))
        };
        // Empty bounds, and entries without a side, are valid and have no effect.
        assert_eq!(with(json!({})), "ok");
        assert_eq!(with(json!({ "A": {} })), "ok");
        for (name, bounds) in [
            ("null", json!(null)),
            ("array", json!([])),
            ("entry not an object", json!({ "A": 5 })),
            ("min null", json!({ "A": { "minPct": null } })),
            ("min text", json!({ "A": { "minPct": "10" } })),
            ("unknown key", json!({ "A": { "maxPCT": 65 } })),
            ("unknown asset", json!({ "ZZ": { "maxPct": 90 } })),
            ("target above max", json!({ "A": { "maxPct": 55 } })),
            ("target below min", json!({ "B": { "minPct": 45 } })),
            ("max above 100", json!({ "A": { "maxPct": 101 } })),
            ("min negative", json!({ "A": { "minPct": -1 } })),
        ] {
            assert_eq!(with(bounds), "invalid_bounds", "{name}");
        }
        // Valid limits, including a target sitting exactly on its limit.
        assert_eq!(with(json!({ "A": { "maxPct": 65 } })), "ok");
        assert_eq!(with(json!({ "A": { "minPct": 60, "maxPct": 60 } })), "ok");
        // A zero-weight asset cannot carry bounds; an invalid rule is reported before the bounds.
        let mut zero = portfolio(json!({ "A": 100, "B": 0 }));
        zero.bounds = Some(json!({ "B": { "maxPct": 10 } }));
        assert_eq!(
            reason(&run_backtest(&prepared, &zero, &o)),
            "invalid_bounds"
        );
        let mut both = portfolio(json!({ "A": 100 }));
        both.bounds = Some(json!({ "ZZ": {} }));
        both.rebalance = Some(RebalanceRule::from_value(&json!({ "kind": "weekly" })));
        assert_eq!(reason(&run_backtest(&prepared, &both, &o)), "invalid_rule");
    }

    #[test]
    fn portfolios_are_refused_with_the_matching_reason() {
        let prepared = two_assets();
        let o = options(json!({}));
        assert_eq!(
            reason(&run_backtest(&prepared, &portfolio(json!({ "A": 90 })), &o)),
            "invalid_weights"
        );
        assert_eq!(
            reason(&run_backtest(
                &prepared,
                &portfolio(json!({ "A": 110, "B": -10 })),
                &o
            )),
            "invalid_weights"
        );
        assert_eq!(
            reason(&run_backtest(&prepared, &portfolio(json!({ "A": 0 })), &o)),
            "invalid_weights"
        );
        assert_eq!(
            reason(&run_backtest(
                &prepared,
                &portfolio(json!({ "ZZ": 100 })),
                &o
            )),
            "unknown_asset"
        );
        let mut bad_rule = portfolio(json!({ "A": 100 }));
        for rule in [
            json!({ "kind": "weekly" }),
            json!({ "kind": "calendar", "period": "weekly" }),
            json!({ "kind": "interval", "months": 0 }),
            json!({ "kind": "interval", "months": 1.5 }),
            json!({ "kind": "band", "bandPct": -1, "policy": "full" }),
            json!({ "kind": "composite", "bandPct": 5, "policy": "half" }),
        ] {
            bad_rule.rebalance = Some(RebalanceRule::from_value(&rule));
            assert_eq!(
                reason(&run_backtest(&prepared, &bad_rule, &o)),
                "invalid_rule",
                "{rule}"
            );
        }
        // A zero weight is ignored, not an asset.
        let held = run_backtest(&prepared, &portfolio(json!({ "ZZ": 0, "A": 100 })), &o);
        assert_eq!(
            held.ok()
                .expect("zero-weight entries are ignored")
                .asset_ids,
            ["A"]
        );
    }

    #[test]
    fn the_range_is_adjusted_to_trading_days_and_says_so() {
        let prepared = two_assets();
        let p = portfolio(json!({ "A": 100 }));
        let run = |patch: Value| run_backtest(&prepared, &p, &options(patch));
        // Saturday 2023-02-04 starts on Monday the 6th; Sunday the 26th ends on the 6th too (the next session is the
        // 28th): one row only, which is an empty range.
        let out = run(json!({ "start": "2023-02-04", "end": "2023-02-26" }));
        assert_eq!(reason(&out), "empty_range");
        let out = run(json!({ "start": "2023-02-04", "end": "2023-02-27" }));
        assert_eq!(reason(&out), "empty_range");
        let out = run(json!({ "start": "2023-02-03", "end": "2023-02-27" }));
        assert_eq!(codes(&out), ["end_adjusted"]);
        let out = run(json!({ "start": "1999-01-01", "end": "2099-01-01" }));
        assert_eq!(codes(&out), ["start_before_data", "end_after_data"]);
        let out = run(json!({ "start": "2023-02-04", "end": "2023-03-01" }));
        assert_eq!(codes(&out), ["start_adjusted"]);
        let out = run(json!({}));
        assert!(codes(&out).is_empty());
    }

    #[test]
    fn actual_only_moves_the_common_start_to_the_latest_actual_from() {
        let prepared = two_assets();
        let both = portfolio(json!({ "A": 50, "B": 50 }));
        let out = run_backtest(
            &prepared,
            &both,
            &options(json!({ "dataMode": "actualOnly" })),
        );
        let result = out.ok().expect("ok");
        assert_eq!(result.start, "2023-02-02");
        assert_eq!(codes(&out), ["actual_only_start"]);
        // An end date before any actual return refuses the portfolio.
        let early = run_backtest(
            &prepared,
            &both,
            &options(json!({ "dataMode": "actualOnly", "end": "2023-02-02" })),
        );
        assert_eq!(reason(&early), "no_actual_data");
        let none = dataset(
            json!({ "A": asset(json!([null, 0, 0, 0, 0, 0, 0, 0]), json!(null)) }),
            plain_cpi(),
        );
        let out = run_backtest(
            &none,
            &portfolio(json!({ "A": 100 })),
            &options(json!({ "dataMode": "actualOnly" })),
        );
        assert_eq!(reason(&out), "no_actual_data");
    }

    #[test]
    fn a_null_inside_the_range_is_listed_as_a_gap_and_the_start_return_is_not_needed() {
        let prepared = dataset(
            json!({ "A": asset(json!([null, 0.01, null, null, 0.0, 0.03, 0.01, 0.0]), json!("2023-01-30")) }),
            plain_cpi(),
        );
        let out = run_backtest(
            &prepared,
            &portfolio(json!({ "A": 100 })),
            &options(json!({})),
        );
        let failure = out.failure().expect("null gap");
        assert_eq!(failure.reason, FailureReason::NullGap);
        assert_eq!(failure.gaps.len(), 1);
        let gap = &failure.gaps[0];
        assert_eq!(
            (
                gap.series.as_str(),
                gap.id.as_str(),
                gap.start.as_str(),
                gap.end.as_str(),
                gap.days
            ),
            ("asset", "A", "2023-02-01", "2023-02-02", 2)
        );
        // Starting after the gap works, and returns[start] (the null at the front) is never read.
        let after = run_backtest(
            &prepared,
            &portfolio(json!({ "A": 100 })),
            &options(json!({ "start": "2023-02-03" })),
        );
        assert!(after.is_ok());
    }

    #[test]
    fn real_mode_reports_the_cpi_months_it_had_to_fill() {
        let missing = dataset(
            json!({ "A": asset(json!([null, 0.01, 0.02, -0.01, 0.0, 0.03, 0.01, 0.0]), json!("2023-01-30")) }),
            json!({ "months": ["2023-01", "2023-03"], "values": [100, 102], "sourceLabel": "c", "seasonallyAdjusted": true }),
        );
        let p = portfolio(json!({ "A": 100 }));
        let out = run_backtest(&missing, &p, &options(json!({ "real": true })));
        assert_eq!(codes(&out), ["cpi_missing_month"]);
        let latest = dataset(
            json!({ "A": asset(json!([null, 0.01, 0.02, -0.01, 0.0, 0.03, 0.01, 0.0]), json!("2023-01-30")) }),
            json!({ "months": ["2023-01"], "values": [100], "sourceLabel": "c", "seasonallyAdjusted": true }),
        );
        let out = run_backtest(&latest, &p, &options(json!({ "real": true })));
        assert_eq!(codes(&out), ["cpi_after_latest"]);
        // With CPI flat the real run equals the nominal run.
        let nominal = run_backtest(&latest, &p, &options(json!({})));
        let real = out.ok().expect("ok");
        assert_eq!(real.final_value, nominal.ok().expect("ok").final_value);
        let before = dataset(
            json!({ "A": asset(json!([null, 0.01, 0.02, -0.01, 0.0, 0.03, 0.01, 0.0]), json!("2023-01-30")) }),
            json!({ "months": ["2023-02"], "values": [100], "sourceLabel": "c", "seasonallyAdjusted": true }),
        );
        assert_eq!(
            reason(&run_backtest(
                &before,
                &p,
                &options(json!({ "real": true }))
            )),
            "cpi_unavailable"
        );
    }

    #[test]
    fn costs_that_take_the_whole_value_at_a_rebalance_are_a_total_loss_whatever_the_end_date() {
        // A -99% payout on 01-31 (reinvestment off) leaves A at 100 times its value against negative cash; the month-end
        // restore at 50% fees then costs more than the portfolio is worth.
        let mut a = asset(
            json!([null, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
            json!("2023-01-30"),
        );
        a["distributions"] = json!({ "i": [1], "y": [-0.99] });
        let prepared = dataset(
            json!({
                "A": a,
                "B": asset(json!([null, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
            }),
            plain_cpi(),
        );
        for end in ["2023-01-31", "2023-02-02", "2023-03-01"] {
            let out = run_backtest(
                &prepared,
                &portfolio(json!({ "A": 50, "B": 50 })),
                &options(json!({
                    "end": end, "reinvestDistributions": false, "feeBps": 5000,
                    "rebalance": { "kind": "calendar", "period": "monthly" },
                })),
            );
            assert_eq!(reason(&out), "total_loss", "end {end}");
        }
    }

    #[test]
    fn a_portfolio_that_is_worth_nothing_cannot_have_returns() {
        let prepared = dataset(
            json!({ "A": asset(json!([null, 0.01, -1.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")) }),
            plain_cpi(),
        );
        let out = run_backtest(
            &prepared,
            &portfolio(json!({ "A": 100 })),
            &options(json!({})),
        );
        assert_eq!(reason(&out), "total_loss");
        assert!(
            out.failure()
                .expect("failure")
                .message
                .contains("2023-02-01")
        );
    }

    #[test]
    fn no_initial_capital_starts_at_the_first_contribution() {
        let prepared = two_assets();
        let p = portfolio(json!({ "A": 100 }));
        let o = options(json!({ "initialUsd": 0, "monthlyContributionUsd": 100 }));
        let out = run_backtest(&prepared, &p, &o);
        let result = out.ok().expect("ok");
        // 2023-01-30 and -31 hold no capital; the first contribution is on 2023-02-01.
        assert_eq!(
            result.warnings.last().map(|w| w.code.as_str()),
            Some("zero_capital_days")
        );
        assert!(
            result
                .warnings
                .last()
                .expect("warning")
                .message
                .contains("2023-02-01")
        );
        assert_eq!(result.value[0], 0.0);
        assert_eq!(result.value[2], 100.0);
        assert_eq!(&result.daily_returns[..3], &[0.0, 0.0, 0.0]);
        // No contribution day after the start: nothing to compute.
        let short =
            options(json!({ "initialUsd": 0, "monthlyContributionUsd": 100, "end": "2023-02-01" }));
        assert_eq!(reason(&run_backtest(&prepared, &p, &short)), "empty_range");
    }

    #[test]
    fn buy_and_hold_with_cost_has_the_start_purchase_in_the_index() {
        let prepared = two_assets();
        let p = portfolio(json!({ "A": 60, "B": 40 }));
        let out = run_backtest(&prepared, &p, &options(json!({ "feeBps": 100 })));
        let r = out.ok().expect("ok");
        // 100 buys 100 / 1.01 and nothing else happens: twrEnd = finalValue / initial (해석 확정 2).
        assert!((r.value[0] - 100.0 / 1.01).abs() < 1e-12);
        assert!((r.metrics.twr_end - r.final_value / 100.0).abs() < 1e-12);
        assert!((r.total_cost - 100.0 / 1.01 * 0.01).abs() < 1e-12);
        assert_eq!(r.trade_count, 0);
    }

    #[test]
    fn compare_shares_dates_and_isolates_a_portfolio_that_cannot_run() {
        let prepared = dataset(
            json!({
                "A": asset(json!([null, 0.01, 0.02, -0.01, 0.0, 0.03, 0.01, 0.0]), json!("2023-01-30")),
                "B": asset(json!([null, 0.0, 0.01, 0.01, 0.02, null, 0.0, 0.01]), json!("2023-02-02")),
            }),
            plain_cpi(),
        );
        let mut a = portfolio(json!({ "A": 100 }));
        a.id = String::from("a");
        let mut b = portfolio(json!({ "B": 100 }));
        b.id = String::from("b");
        let mut unknown = portfolio(json!({ "ZZ": 100 }));
        unknown.id = String::from("z");
        let result = compare_backtests(
            &prepared,
            &[b.clone(), a.clone(), unknown.clone()],
            &options(json!({ "dataMode": "actualOnly" })),
        );
        // z is refused before the common start is chosen; b (null gap) is refused after it, a still runs on b's start.
        assert_eq!(
            (result.start.as_str(), result.end.as_str()),
            ("2023-02-02", "2023-03-01")
        );
        assert_eq!(result.results.len(), 1);
        assert_eq!(result.results[0].portfolio_id, "a");
        assert_eq!(result.results[0].start, "2023-02-02");
        let failures: Vec<(&str, &str)> = result
            .failures
            .iter()
            .map(|f| (f.portfolio_id.as_str(), f.reason.as_str()))
            .collect();
        assert_eq!(
            failures,
            [("b", "null_gap"), ("z", "unknown_asset")],
            "failures stay in input order"
        );
        assert_eq!(
            result
                .warnings
                .iter()
                .filter(|w| w.code == WarningCode::ActualOnlyStart)
                .count(),
            1,
            "warnings are de-duplicated"
        );

        // Nothing resolvable: the requested dates come back.
        let none = compare_backtests(&prepared, &[unknown], &options(json!({})));
        assert_eq!(
            (none.start.as_str(), none.end.as_str()),
            ("2023-01-30", "2023-03-01")
        );
        assert!(none.results.is_empty() && none.failures.len() == 1);
        // Invalid options refuse everyone.
        let refused = compare_backtests(&prepared, &[a, b], &options(json!({ "initialUsd": -5 })));
        assert!(
            refused
                .failures
                .iter()
                .all(|f| f.reason == FailureReason::InvalidOptions)
                && refused.failures.len() == 2
        );
    }

    #[test]
    fn a_max_limit_triggers_where_the_band_does_not_and_a_calendar_rule_warns() {
        // Target 60/40, band 10 (50..70). A gains 10% a day: 0.66628 at the third close is above a 65% limit, but
        // 0.68712 at the fourth is still inside the band, so only the limited run rebalances (on the fourth close).
        let prepared = dataset(
            json!({
                "A": asset(json!([null, 0.1, 0.1, 0.1, 0.1, 0.0, 0.0, 0.0]), json!("2023-01-30")),
                "B": asset(json!([null, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
            }),
            plain_cpi(),
        );
        let o =
            options(json!({ "rebalance": { "kind": "band", "bandPct": 10, "policy": "full" } }));
        let plain = portfolio(json!({ "A": 60, "B": 40 }));
        let mut limited = plain.clone();
        limited.bounds = Some(json!({ "A": { "maxPct": 65 } }));
        let without = run_backtest(&prepared, &plain, &o);
        assert!(without.ok().expect("ok").rebalances.is_empty());
        let with = run_backtest(&prepared, &limited, &o);
        let r = with.ok().expect("ok");
        assert_eq!(r.rebalances.len(), 1);
        assert_eq!(r.rebalances[0].decision_date.as_deref(), Some("2023-02-02"));
        assert!(
            r.warnings
                .iter()
                .all(|w| w.code.as_str() != "bounds_unused")
        );
        // Empty limits change nothing.
        let mut empty = plain.clone();
        empty.bounds = Some(json!({}));
        assert_eq!(run_backtest(&prepared, &empty, &o), without);
        // A calendar rule ignores the limits and warns; the numbers equal the run without them.
        let calendar = options(json!({ "rebalance": { "kind": "calendar", "period": "monthly" } }));
        let ignored = run_backtest(&prepared, &limited, &calendar);
        assert_eq!(codes(&ignored), ["bounds_unused"]);
        let mut expected = run_backtest(&prepared, &plain, &calendar);
        let BacktestOutcome::Ok(result) = &mut expected else {
            panic!("ok");
        };
        result
            .warnings
            .extend(ignored.ok().expect("ok").warnings.clone());
        assert_eq!(ignored, expected);
    }

    #[test]
    fn a_weight_exactly_on_its_limit_is_not_a_breach() {
        // A gains 50%: 75 / 125 = 0.6 and B's 50 / 125 = 0.4 sit exactly on limits of 60 and 40 (strict
        // inequalities, interpretation 12), although the 5 point band around the 50/50 target would fire.
        let prepared = |a: f64| {
            dataset(
                json!({
                    "A": asset(json!([null, a, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
                    "B": asset(json!([null, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
                }),
                plain_cpi(),
            )
        };
        let o = options(json!({ "rebalance": { "kind": "band", "bandPct": 5, "policy": "full" } }));
        let mut p = portfolio(json!({ "A": 50, "B": 50 }));
        p.bounds = Some(json!({ "A": { "maxPct": 60 }, "B": { "minPct": 40 } }));
        let on_the_limit = run_backtest(&prepared(0.5), &p, &o);
        assert!(on_the_limit.ok().expect("ok").rebalances.is_empty());
        // A hair beyond the limit is a breach.
        let beyond = run_backtest(&prepared(0.5 + 1e-9), &p, &o);
        assert_eq!(beyond.ok().expect("ok").rebalances.len(), 1);
    }

    #[test]
    fn shortfall_contributions_run_through_the_loop() {
        // A doubles, then 30 comes in on 2023-02-01: the target policy splits it 15/15, shortfall puts all of it into B.
        let prepared = dataset(
            json!({
                "A": asset(json!([null, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
                "B": asset(json!([null, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
            }),
            plain_cpi(),
        );
        let p = portfolio(json!({ "A": 50, "B": 50 }));
        let weights_on_the_third_row = |policy: &str| {
            let o = options(
                json!({ "end": "2023-02-01", "initialUsd": 100, "monthlyContributionUsd": 30, "contributionPolicy": policy }),
            );
            let out = run_backtest(&prepared, &p, &o);
            let r = out.ok().expect("ok");
            (r.weights[4], r.final_value)
        };
        let (target_a, target_value) = weights_on_the_third_row("target");
        let (short_a, short_value) = weights_on_the_third_row("shortfall");
        assert!((target_a - 115.0 / 180.0).abs() < 1e-12, "{target_a}");
        assert!((short_a - 100.0 / 180.0).abs() < 1e-12, "{short_a}");
        assert!((target_value - 180.0).abs() < 1e-9 && (short_value - 180.0).abs() < 1e-9);
    }

    #[test]
    fn korea_tax_follows_the_contract_examples() {
        // Contract example korea_tax_single_sale_deduction: 24,000 -> A 24,000 (basis 12,000), B 6,000 on 2023-01-31.
        let prepared = dataset(
            json!({
                "A": asset(json!([null, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
                "B": asset(json!([null, -0.5, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
            }),
            plain_cpi(),
        );
        let p = portfolio(json!({ "A": 50, "B": 50 }));
        let base = json!({
            "initialUsd": 24000, "end": "2023-01-31", "taxRatePct": 22,
            "rebalance": { "kind": "calendar", "period": "monthly" },
        });
        let patch = |extra: Value| {
            let mut v = base.clone();
            for (key, value) in extra.as_object().expect("object") {
                v[key] = value.clone();
            }
            options(v)
        };
        let out = run_backtest(&prepared, &p, &patch(json!({ "taxMode": "korea" })));
        let r = out.ok().expect("ok");
        let ev = &r.rebalances[0];
        assert!(
            (ev.post_value - 27_910.0 / 0.945).abs() < 1e-6,
            "{}",
            ev.post_value
        );
        assert!((ev.tax - 465.608_465_608).abs() < 1e-6, "{}", ev.tax);
        assert!((ev.tax_krw.expect("krw") - 465_608.465_608).abs() < 1e-3);
        assert!((ev.realized_gain_krw.expect("gain") - 4_616_402.116_402).abs() < 1e-3);
        assert_eq!(r.total_tax, ev.tax);
        let estimate = r.tax_estimate.as_ref().expect("estimate");
        assert_eq!(estimate.by_year.len(), 1);
        assert!((estimate.by_year[0].taxable_krw - 2_116_402.116_402).abs() < 1e-3);
        assert!((estimate.by_year[0].tax_krw - estimate.total.tax_krw).abs() < 1e-9);
        assert!(
            r.warnings
                .iter()
                .any(|w| w.code.as_str() == "tax_is_estimate")
        );
        // The same sale in the simple model has no deduction: 1,047.62 USD of tax.
        let simple = run_backtest(&prepared, &p, &patch(json!({})));
        let sv = simple.ok().expect("ok");
        assert!((sv.rebalances[0].tax - 1_047.619_047_619).abs() < 1e-6);
        assert!(sv.tax_estimate.is_none());
    }

    #[test]
    fn korea_refund_raises_the_post_trade_value_above_the_pre_trade_value() {
        // Contract example korea_tax_refund_raises_post_value: gain on 01-31, a loss on 02-28 refunds part of it.
        let prepared = dataset(
            json!({
                "A": asset(json!([null, 1.0, 0.0, 0.0, 0.0, 0.0, -0.6, 0.0]), json!("2023-01-30")),
                "B": asset(json!([null, 0.0, 0.0, 0.0, 0.0, 0.0, -0.9, 0.0]), json!("2023-01-30")),
            }),
            plain_cpi(),
        );
        let p = portfolio(json!({ "A": 50, "B": 50 }));
        let o = options(json!({
            "initialUsd": 100000, "end": "2023-02-28", "taxRatePct": 22, "taxMode": "korea",
            "taxDeductionKrw": 0, "rebalance": { "kind": "calendar", "period": "monthly" },
        }));
        let out = run_backtest(&prepared, &p, &o);
        let r = out.ok().expect("ok");
        assert_eq!(r.rebalances.len(), 2);
        let first = &r.rebalances[0];
        assert!(
            (first.post_value - 147_089.947_089_9).abs() < 1e-4,
            "{}",
            first.post_value
        );
        assert!((first.tax - 2_910.052_910_05).abs() < 1e-5);
        let second = &r.rebalances[1];
        assert!((second.tax + 590.507_1).abs() < 1e-3, "{}", second.tax);
        assert!(second.post_value > second.pre_value);
        assert!(
            (second.post_value - 37_362.993_9).abs() < 1e-3,
            "{}",
            second.post_value
        );
        let year = &r.tax_estimate.as_ref().expect("estimate").by_year[0];
        assert!(
            (year.tax_krw - 2_319_545.82).abs() < 1e-2,
            "{}",
            year.tax_krw
        );
        // finalValue = invested - totalCost - totalTax + contributions: refunds enter with their sign.
        assert!(r.total_tax > 0.0);
    }

    #[test]
    fn fifo_reference_differs_from_the_moving_average_without_moving_the_path() {
        // Contract example korea_fifo_vs_moving_average: two lots in A, the first bought at half the later price.
        let prepared = dataset(
            json!({
                "A": asset(json!([null, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
                "B": asset(json!([null, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
            }),
            plain_cpi(),
        );
        let p = portfolio(json!({ "A": 50, "B": 50 }));
        let o = options(json!({
            "start": "2023-01-31", "end": "2023-02-28", "initialUsd": 20000, "monthlyContributionUsd": 20000,
            "taxRatePct": 22, "taxMode": "korea", "taxDeductionKrw": 1000000,
            "rebalance": { "kind": "calendar", "period": "monthly" },
        }));
        let out = run_backtest(&prepared, &p, &o);
        let r = out.ok().expect("ok");
        assert_eq!(r.rebalances.len(), 1);
        let ev = &r.rebalances[0];
        assert!(
            (ev.post_value - 49_847.750_9).abs() < 1e-3,
            "{}",
            ev.post_value
        );
        assert!((ev.realized_gain_krw.expect("gain") - 1_692_041.52).abs() < 1e-2);
        assert!((ev.tax_krw.expect("tax") - 152_249.13).abs() < 1e-2);
        let t = r.tax_estimate.as_ref().expect("estimate");
        let year = &t.by_year[0];
        assert!((year.fifo_realized_gain_krw.expect("fifo") - 2_538_062.28).abs() < 1e-2);
        assert!((year.fifo_tax_krw.expect("fifo tax") - 338_373.70).abs() < 1e-2);
        // Realised plus unrealised is the same under both methods.
        let fifo_total = year.fifo_realized_gain_krw.unwrap() + t.unrealized_gain_krw.fifo.unwrap();
        let ma_total = year.realized_gain_krw + t.unrealized_gain_krw.moving_average;
        assert!(
            (fifo_total - ma_total).abs() < 1e-6,
            "{fifo_total} {ma_total}"
        );
    }

    #[test]
    fn korea_needs_the_exchange_rate_even_with_fx_none() {
        let value = json!({
            "schemaVersion": 1, "generatedAt": "t", "dates": DATES,
            "assets": { "A": asset(json!([null, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")) },
            "riskFree": { "returns": [null, 0, 0, 0, 0, 0, 0, 0], "sourceId": "r", "sourceLabel": "rf" },
            "fx": { "usdkrw": [1000, 1000, null, 1000, 1000, 1000, 1000, 1000], "sourceLabel": "fx" },
            "cpi": plain_cpi(),
        });
        let prepared = PreparedDataset::from_value(&value).expect("valid");
        let p = portfolio(json!({ "A": 100 }));
        assert_eq!(
            reason(&run_backtest(
                &prepared,
                &p,
                &options(json!({ "taxMode": "korea" }))
            )),
            "null_gap"
        );
        assert_eq!(
            reason(&run_backtest(&prepared, &p, &options(json!({})))),
            "ok"
        );
    }

    #[test]
    fn a_band_waits_one_close_and_rebalances_on_the_execution_day_weights() {
        // A jumps 40% on the 1st: its weight leaves the 5 point band at that close and the trade happens on the 2nd.
        let prepared = dataset(
            json!({
                "A": asset(json!([null, 0.0, 0.4, 0.0, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
                "B": asset(json!([null, 0.0, 0.0, 0.1, 0.0, 0.0, 0.0, 0.0]), json!("2023-01-30")),
            }),
            plain_cpi(),
        );
        let p = portfolio(json!({ "A": 50, "B": 50 }));
        let o = options(json!({ "rebalance": { "kind": "band", "bandPct": 5, "policy": "full" } }));
        let out = run_backtest(&prepared, &p, &o);
        let r = out.ok().expect("ok");
        assert_eq!(r.rebalances.len(), 1);
        let ev = &r.rebalances[0];
        assert_eq!(
            (ev.date.as_str(), ev.decision_date.as_deref()),
            ("2023-02-02", Some("2023-02-01"))
        );
        // At the 2nd's close B also rose 10%: weights are 50*1.4 : 50*1.1 = 70 : 55 of 125.
        assert!((ev.pre_weights[0] - 70.0 / 125.0).abs() < 1e-12);
        assert!((ev.post_weights[0] - 0.5).abs() < 1e-15);
        assert!((ev.trades[0] + (70.0 - 62.5)).abs() < 1e-9);
    }

    #[test]
    fn evaluate_summary_matches_run_backtest_across_normal_korea_and_failing_cases() {
        let prepared = dataset(
            json!({
                "A": asset(json!([null, 0.01, -0.02, 0.03, 0.01, -0.005, 0.02, 0.01]), json!("2023-01-30")),
                "B": asset(json!([null, 0.0, 0.01, -0.01, 0.005, 0.01, -0.005, 0.02]), json!("2023-01-30")),
            }),
            plain_cpi(),
        );
        let p_ok = portfolio(json!({ "A": 60, "B": 40 }));
        let p_bad = portfolio(json!({ "ZZZ": 100 }));
        let opts_cases = [
            options(json!({})),
            options(json!({ "taxMode": "korea", "fxMode": "fxApplied", "taxRatePct": 22 })),
            options(
                json!({ "taxMode": "korea", "rebalance": { "kind": "calendar", "period": "monthly" }, "monthlyContributionUsd": 100 }),
            ),
            options(json!({ "start": "2023-02-01", "end": "2023-01-30" })),
        ];
        for o in &opts_cases {
            for p in [&p_ok, &p_bad] {
                let full = run_backtest(&prepared, p, o);
                let summary = evaluate_summary(&prepared, p, o);
                match (full.ok(), summary) {
                    (Some(r), Some(s)) => {
                        assert_eq!(s.portfolio_id, r.portfolio_id);
                        assert_eq!(s.metrics.cagr, r.metrics.cagr);
                        assert_eq!(s.metrics.mdd, r.metrics.mdd);
                        assert_eq!(s.metrics.sharpe, r.metrics.sharpe);
                        assert_eq!(s.metrics.calmar, r.metrics.calmar);
                        assert_eq!(s.metrics.twr_end, r.metrics.twr_end);
                        assert_eq!(
                            s.actual_share,
                            *r.reliability.by_level.get("ACTUAL_ETF").unwrap()
                        );
                    }
                    (None, None) => {}
                    (full_res, sum_res) => {
                        panic!(
                            "mismatch: full={:?}, summary={sum_res:?}",
                            full_res.is_some()
                        )
                    }
                }
            }
        }
    }
}
