//! The forecast ("전망"): a life plan projected month by month over resampled history (docs/CONTRACT.md section 10).
//!
//! [`run_forecast`] takes the plan and the options as loose JSON, because which violation is reported first depends on
//! the declared field order (10.4). It never returns a partial result.

use serde::{Deserialize, Serialize};

use crate::dataset::PreparedDataset;

mod cashflow;
mod housing;
mod input;
mod material;
mod simulate;
mod stats;

pub use cashflow::{Dividend, NextMonth, YearFlows, YearRow};
pub use stats::{Bands, Probability};

/// Why a forecast was refused (10.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ForecastFailureReason {
    InvalidDataset,
    InvalidOptions,
    UnsupportedVersion,
    InvalidPlan,
    UnsupportedField,
    InvalidWeights,
    UnknownAsset,
    InvalidRule,
    InvalidBounds,
    InsufficientHistory,
    NullGap,
    CrashUnavailable,
    NonFiniteResult,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GapSeries {
    Asset,
    Fx,
}

/// One run of null rows inside the material; `id` is an asset id or `usdkrw`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MaterialGap {
    pub series: GapSeries,
    pub id: String,
    pub start: String,
    pub end: String,
    pub days: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ForecastFailure {
    pub reason: ForecastFailureReason,
    pub path: Option<String>,
    pub message: String,
    pub gaps: Vec<MaterialGap>,
}

impl ForecastFailure {
    pub(crate) fn new(
        reason: ForecastFailureReason,
        path: Option<&str>,
        message: impl Into<String>,
    ) -> Self {
        ForecastFailure {
            reason,
            path: path.map(String::from),
            message: message.into(),
            gaps: Vec::new(),
        }
    }

    /// The same failure with its path inside `prefix`, for a scenario. A reason about the data has no path.
    fn under(mut self, prefix: &str) -> Self {
        self.path = self.path.map(|path| format!("{prefix}.{path}"));
        self
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Material {
    pub first_month: String,
    pub last_month: String,
    pub months: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ForecastWarning {
    pub code: &'static str,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub step: usize,
    pub month: String,
    pub age_months: i64,
    pub price_level: f64,
    pub failed_paths: usize,
    pub spendable_krw: Bands,
    pub investment_krw: Bands,
    pub principal_krw: Bands,
    pub net_worth_krw: Bands,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceStep {
    pub step: usize,
    pub material: Option<String>,
    pub inflow_krw: f64,
    pub outflow_krw: f64,
    pub tax_krw: f64,
    pub cash_krw: f64,
    pub assets_krw: Vec<f64>,
    pub spendable_krw: f64,
    pub net_worth_krw: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trace {
    pub path: usize,
    pub block_starts: Vec<usize>,
    pub failed_step: Option<usize>,
    pub steps: Vec<TraceStep>,
}

/// One candidate retirement age and the share of paths that last to the end age with it (10.12).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AgeSuccess {
    pub age: i64,
    pub success: Probability,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetirementSearch {
    pub threshold_pct: f64,
    /// The first candidate that reaches the threshold; `None` when no candidate does.
    pub earliest_age: Option<i64>,
    pub by_age: Vec<AgeSuccess>,
}

/// When the investments first cover `multiple` years of spending (10.13). A step is a point of the plan.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinancialIndependence {
    pub multiple: f64,
    pub reached_paths: usize,
    #[serde(rename = "p25Step")]
    pub p25_step: Option<usize>,
    #[serde(rename = "p50Step")]
    pub p50_step: Option<usize>,
    #[serde(rename = "p75Step")]
    pub p75_step: Option<usize>,
}

/// The tax one path paid over all its steps, as percentiles over the paths (10.10 item 5). The percentiles of the three
/// kinds need not add up to the percentile of the total.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaxPaid {
    pub withholding_krw: Bands,
    pub capital_gains_tax_krw: Bands,
    pub pension_tax_krw: Bands,
    pub total_krw: Bands,
}

/// The tax paid, in nominal won and in today's money.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RunTax {
    pub nominal: TaxPaid,
    pub real: TaxPaid,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Run {
    pub success: Probability,
    /// Paths that ran out of money in a step that buys a home (10.9).
    #[serde(rename = "purchaseShortfallPaths")]
    pub purchase_shortfall_paths: usize,
    pub rows: Vec<Row>,
    pub fi: FinancialIndependence,
    /// Only when the plan has `tax`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tax: Option<RunTax>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retirement: Option<RetirementSearch>,
    /// The cash flow of every calendar year, with the `cashflow` option.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub years: Option<Vec<YearRow>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub traces: Option<Vec<Trace>>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioRun {
    pub status: &'static str,
    pub scenario_id: Option<String>,
    /// The plan's own `returnAdjustPct`.
    pub main: Run,
    /// `returnAdjustPct` minus two percentage points, always computed with it.
    pub lowered: Run,
    pub warnings: Vec<ForecastWarning>,
    /// Only a scenario with a historical crash.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crash: Option<CrashReturns>,
    /// The next twelve months, with the `cashflow` option. Neither the return adjustment nor a path changes it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next12: Option<Vec<NextMonth>>,
}

/// What the months of a historical crash did, with the real exchange rate whatever `fx` chose (10.8 item 3).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReturns {
    pub fx_change: f64,
    pub assets: Vec<CrashAsset>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashAsset {
    pub asset_id: String,
    pub usd_return: f64,
    pub krw_return: f64,
}

/// A chosen scenario in its place: its run, or why it has none (10.4 steps 6 and 7).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum ScenarioOutcome {
    Ok(Box<ScenarioRun>),
    Failure {
        status: &'static str,
        #[serde(flatten)]
        failure: ForecastFailure,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ForecastResult {
    pub paths: usize,
    pub seed: u64,
    pub material: Material,
    pub base: ScenarioRun,
    /// In the order of `scenarioIds`.
    pub scenarios: Vec<ScenarioOutcome>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum ForecastOutcome {
    Ok(Box<ForecastResult>),
    Failure(Box<ForecastFailure>),
}

/// How far `lowered` moves `returnAdjustPct`.
const LOWERED_BY_PCT: f64 = 2.0;

pub fn run_forecast(
    dataset: &PreparedDataset,
    plan: &serde_json::Value,
    options: &serde_json::Value,
) -> ForecastOutcome {
    run_forecast_cached(dataset, plan, options, &mut SearchCache::default())
}

/// The retirement search of the last base plan that was searched, plus the base `ScenarioRun` when available so a
/// scenario comparison request with `skipBase: true` does not recompute the base plan (`main` + `lowered`).
#[derive(Debug, Default)]
pub struct SearchCache(Option<Searched>);

#[derive(Debug)]
struct Searched {
    key: String,
    has_by_age: bool,
    main: RetirementSearch,
    lowered: RetirementSearch,
    base_key: Option<String>,
    base: Option<ScenarioRun>,
}

/// Everything the base plan's search depends on: the plan without its scenarios, and the paths.
fn search_key(plan: &serde_json::Value, options: &input::Options) -> String {
    let mut plan = plan.clone();
    if let Some(map) = plan.as_object_mut() {
        map.remove("scenarios");
    }
    format!("{} {} {plan}", options.paths, options.seed)
}

/// Everything the base plan's full `ScenarioRun` depends on.
fn base_run_key(search_key: &str, options: &input::Options) -> String {
    format!(
        "{} {} {:?} {}",
        options.retirement_search, options.cashflow, options.trace_paths, search_key
    )
}

/// One path shard of the retirement-age search (CONTRACT 10.12). [`finish_search_shards`] turns disjoint shards covering
/// `0..paths` into the exact single-threaded result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchShardResult {
    #[serde(skip_deserializing)]
    pub status: &'static str,
    pub ages: Vec<i64>,
    pub main_successes: Vec<usize>,
    pub lowered_successes: Vec<usize>,
    pub path_start: usize,
    pub path_end: usize,
    pub paths: usize,
    pub threshold_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum SearchShardOutcome {
    Ok(SearchShardResult),
    Failure {
        status: &'static str,
        #[serde(flatten)]
        failure: ForecastFailure,
    },
}

/// The base plan's search on both sides, finished.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SearchSides {
    pub main: RetirementSearch,
    pub lowered: RetirementSearch,
}

/// Sums the counts of `shards`, in any order, and finishes them as one search. It gives no number unless the shards
/// answer the same question and cover `0..paths` without a gap or an overlap.
pub fn finish_search_shards(mut shards: Vec<SearchShardResult>) -> Result<SearchSides, String> {
    let refused = |why: &str| Err(format!("나눠 센 탐색 결과가 서로 맞지 않습니다: {why}"));
    shards.sort_by_key(|s| (s.path_start, s.path_end));
    let Some(first) = shards.first() else {
        return refused("조각이 없습니다.");
    };
    let (ages, paths, threshold_pct) = (first.ages.clone(), first.paths, first.threshold_pct);
    let mut main = vec![0; ages.len()];
    let mut lowered = vec![0; ages.len()];
    let mut covered = 0;
    for shard in &shards {
        if shard.ages != ages
            || shard.paths != paths
            || shard.threshold_pct.to_bits() != threshold_pct.to_bits()
        {
            return refused("조각마다 나이, 경로 수, 기준이 다릅니다.");
        }
        if shard.path_start != covered || shard.path_end < covered || shard.path_end > paths {
            return refused("경로에 빈틈이나 겹침이 있습니다.");
        }
        covered = shard.path_end;
        let size = shard.path_end - shard.path_start;
        for (sum, counts) in [
            (&mut main, &shard.main_successes),
            (&mut lowered, &shard.lowered_successes),
        ] {
            if counts.len() != ages.len() || counts.iter().any(|&n| n > size) {
                return refused("성공 횟수가 나이나 경로 수와 맞지 않습니다.");
            }
            sum.iter_mut().zip(counts).for_each(|(s, &n)| *s += n);
        }
    }
    if covered != paths || paths == 0 {
        return refused("전체 경로를 덮지 않습니다.");
    }
    let finish =
        |counts: &[usize]| simulate::finish_search(ages.clone(), counts, paths, threshold_pct);
    Ok(SearchSides {
        main: finish(&main),
        lowered: finish(&lowered),
    })
}

/// Runs the retirement-age search for `path_start..path_end` on the base plan (both `main` and `lowered`).
pub fn run_search_shard(
    dataset: &PreparedDataset,
    plan_json: &serde_json::Value,
    options_json: &serde_json::Value,
    path_start: usize,
    path_end: usize,
) -> SearchShardOutcome {
    match search_shard(dataset, plan_json, options_json, path_start, path_end) {
        Ok(result) => SearchShardOutcome::Ok(result),
        Err(failure) => SearchShardOutcome::Failure {
            status: "failure",
            failure,
        },
    }
}

fn search_shard(
    dataset: &PreparedDataset,
    plan_json: &serde_json::Value,
    options_json: &serde_json::Value,
    path_start: usize,
    path_end: usize,
) -> Result<SearchShardResult, ForecastFailure> {
    let options = input::options(options_json)?;
    if path_start > path_end || path_end > options.paths {
        return Err(ForecastFailure::new(
            ForecastFailureReason::InvalidOptions,
            Some("options.paths"),
            "경로 분할 범위가 올바르지 않습니다.",
        ));
    }
    let plan = input::plan(plan_json, dataset)?;
    let months = material::Months::of(dataset)?;
    let factors = months.factors(dataset, &plan.asset_ids)?;
    let _ = crash_returns(&plan, &factors)?;
    let timeline = simulate::Timeline::new(&plan, plan.retirement_age);
    let run_side = |adjust_pct: f64| {
        let input = simulate::Input {
            plan: &plan,
            timeline: &timeline,
            factors: &factors,
            options: &options,
            adjust_pct,
            searched: None,
        };
        let market = simulate::Market::new(&input);
        simulate::search_range(&input, &market, path_start, path_end)
    };
    let current_age = plan.age_months / 12;
    let ages: Vec<i64> = (current_age..plan.end_age).collect();
    let main_successes = run_side(plan.return_adjust_pct);
    let lowered_successes = run_side(plan.return_adjust_pct - LOWERED_BY_PCT);
    Ok(SearchShardResult {
        status: "ok",
        ages,
        main_successes,
        lowered_successes,
        path_start,
        path_end,
        paths: options.paths,
        threshold_pct: plan.success_threshold_pct,
    })
}

/// [`run_forecast`], keeping the base plan's retirement search for the next call.
pub fn run_forecast_cached(
    dataset: &PreparedDataset,
    plan: &serde_json::Value,
    options: &serde_json::Value,
    cache: &mut SearchCache,
) -> ForecastOutcome {
    match forecast(dataset, plan, options, cache) {
        Ok(result) => ForecastOutcome::Ok(Box::new(result)),
        Err(failure) => ForecastOutcome::Failure(Box::new(failure)),
    }
}

fn forecast(
    dataset: &PreparedDataset,
    plan_json: &serde_json::Value,
    options: &serde_json::Value,
    cache: &mut SearchCache,
) -> Result<ForecastResult, ForecastFailure> {
    // 10.4: the dataset is already checked (`PreparedDataset`), then options, version and plan, then the material.
    let options = input::options(options)?;
    let plan = input::plan(plan_json, dataset)?;
    let chosen = input::chosen(&plan, &options)?;
    let months = material::Months::of(dataset)?;

    let key = options
        .retirement_search
        .then(|| search_key(plan_json, &options));
    let base_key = key.as_ref().map(|k| base_run_key(k, &options));
    let known = cache
        .0
        .as_ref()
        .filter(|s| Some(&s.key) == key.as_ref() && (options.earliest_age_only || s.has_by_age));
    let base = if options.skip_base
        && let Some(cached_base) = known.and_then(|s| {
            (s.base_key == base_key)
                .then_some(s.base.as_ref())
                .flatten()
        }) {
        cached_base.clone()
    } else {
        let computed = run_plan(
            &plan,
            &months,
            dataset,
            &options,
            None,
            known.map(|s| (&s.main, &s.lowered)),
        )?;
        if let (Some(key), Some(main), Some(lowered)) =
            (key, &computed.main.retirement, &computed.lowered.retirement)
        {
            let has_by_age = !main.by_age.is_empty() || !lowered.by_age.is_empty();
            let preserve_existing_full = cache
                .0
                .as_ref()
                .is_some_and(|s| s.key == key && s.has_by_age && !has_by_age);
            if !preserve_existing_full {
                cache.0 = Some(Searched {
                    key,
                    has_by_age,
                    main: main.clone(),
                    lowered: lowered.clone(),
                    base_key,
                    base: Some(computed.clone()),
                });
            }
        }
        computed
    };

    let scenarios = chosen
        .iter()
        .map(|&i| {
            let scenario = &plan.scenarios[i];
            input::scenario(plan_json, &scenario.changes, dataset)
                .and_then(|merged| {
                    run_plan(
                        &merged,
                        &months,
                        dataset,
                        &options,
                        Some(&scenario.id),
                        None,
                    )
                })
                .map_or_else(
                    |failure| ScenarioOutcome::Failure {
                        status: "failure",
                        failure: failure.under(&format!("scenarios[{i}].changes")),
                    },
                    |run| ScenarioOutcome::Ok(Box::new(run)),
                )
        })
        .collect();
    Ok(ForecastResult {
        paths: options.paths,
        seed: options.seed,
        material: months.summary(),
        base,
        scenarios,
    })
}

/// The base plan or a scenario, from its material to its warnings. `searched` is its retirement search, if known.
fn run_plan(
    plan: &input::Plan,
    months: &material::Months,
    dataset: &PreparedDataset,
    options: &input::Options,
    scenario_id: Option<&str>,
    searched: Option<(&RetirementSearch, &RetirementSearch)>,
) -> Result<ScenarioRun, ForecastFailure> {
    let factors = months.factors(dataset, &plan.asset_ids)?;
    let crash = crash_returns(plan, &factors)?;
    let timeline = simulate::Timeline::new(plan, plan.retirement_age);
    let run = |adjust_pct: f64, searched: Option<&RetirementSearch>| {
        simulate::run(&simulate::Input {
            plan,
            timeline: &timeline,
            factors: &factors,
            options,
            adjust_pct,
            searched,
        })
    };
    let next12 = options
        .cashflow
        .then(|| cashflow::next12(plan, &timeline, &factors));
    if !cashflow::is_finite(next12.as_deref().unwrap_or(&[]), &[]) {
        return Err(simulate::non_finite());
    }
    let main = run(plan.return_adjust_pct, searched.map(|s| s.0))?;
    let lowered = run(
        plan.return_adjust_pct - LOWERED_BY_PCT,
        searched.map(|s| s.1),
    )?;
    Ok(ScenarioRun {
        status: "ok",
        scenario_id: scenario_id.map(String::from),
        main,
        lowered,
        warnings: warnings(plan, months.len()),
        crash,
        next12,
    })
}

/// The `crash` of the result, or `crash_unavailable` when the material lacks a month of the episode (10.4 step 6). It is
/// reported, and checked, over the whole episode even when the plan never reaches it (10.18 item 2).
fn crash_returns(
    plan: &input::Plan,
    factors: &material::Factors<'_>,
) -> Result<Option<CrashReturns>, ForecastFailure> {
    let Some(input::CrashKind::Historical { episode, .. }) = plan.crash.map(|c| c.kind) else {
        return Ok(None);
    };
    let (first, last) = episode.months();
    let rows = factors.months_between(first, last).ok_or_else(|| {
        ForecastFailure::new(
            ForecastFailureReason::CrashUnavailable,
            Some("crash.episode"),
            format!("이 위기 구간({first}~{last})의 달이 재료에 모두 있지 않습니다."),
        )
    })?;
    let product = |of: &dyn Fn(usize) -> f64| rows.clone().fold(1.0, |p, m| p * of(m)) - 1.0;
    let fx_change = product(&|m| factors.fx_ratio[m]);
    let assets: Vec<CrashAsset> = factors
        .asset_ids
        .iter()
        .enumerate()
        .map(|(a, id)| CrashAsset {
            asset_id: id.clone(),
            usd_return: product(&|m| factors.asset_growth[m][a]),
            krw_return: product(&|m| factors.growth[m][a]),
        })
        .collect();
    let finite = fx_change.is_finite()
        && assets
            .iter()
            .all(|a| a.usd_return.is_finite() && a.krw_return.is_finite());
    if !finite {
        return Err(simulate::non_finite());
    }
    Ok(Some(CrashReturns { fx_change, assets }))
}

/// 10.10.
fn warnings(plan: &input::Plan, months: usize) -> Vec<ForecastWarning> {
    let mut out = Vec::new();
    let mut add = |code, message: &str| {
        if !out.iter().any(|w: &ForecastWarning| w.code == code) {
            out.push(ForecastWarning {
                code,
                message: String::from(message),
            });
        }
    };
    if months < 120 {
        add(
            "short_history",
            "과거 재추출의 재료가 10년보다 짧습니다. 결과를 믿기 어렵습니다.",
        );
    }
    if plan.tax.is_some() {
        add(
            "tax_is_estimate",
            "세금은 추정입니다. 실제 세금과 다를 수 있습니다.",
        );
        let assumed = plan.assets.iter().any(|item| {
            !item.is_pension()
                && item.amount > 0.0
                && item.cost_basis.is_none()
                && matches!(item.growth, input::Growth::Mix { .. })
        });
        if assumed {
            add(
                "cost_basis_assumed",
                "취득가를 적지 않은 투자자산은 지금 평가액이 취득가라고 보고, 지금까지의 차익이 없다고 계산했습니다.",
            );
        }
    }
    for item in &plan.assets {
        use crate::simulate::Rule;
        let input::Growth::Mix {
            rule,
            bounds,
            proxy,
            ..
        } = &item.growth
        else {
            add(
                "fixed_return",
                "고정 수익률 자산은 오르내림이 빠져 위험이 작게 보입니다.",
            );
            continue;
        };
        if *proxy {
            add(
                "proxy_asset",
                "대체 가정: 데이터가 없는 자산을 ETF 하나로 대신해 계산했습니다.",
            );
        }
        match rule {
            Rule::Band { .. } => add(
                "band_month_end",
                "밴드 규칙은 월말에만 판정하고 실행합니다. 달 안의 이탈은 보이지 않습니다.",
            ),
            Rule::Composite { .. } => add(
                "composite_month_end",
                "복합 규칙은 월말에만 판정하고, 1·7월 복원은 6·12월 말로 옮깁니다.",
            ),
            _ => {}
        }
        let banded = matches!(rule, Rule::Band { .. } | Rule::Composite { .. });
        let bounded = bounds
            .iter()
            .any(|b| b.min_pct.is_some() || b.max_pct.is_some());
        if !banded && bounded {
            add(
                "bounds_unused",
                "종목별 상하한은 밴드·복합 규칙에서만 쓰입니다. 이 규칙에서는 적용하지 않았습니다.",
            );
        }
    }
    out
}

#[cfg(test)]
mod kernel_tests {
    use super::*;
    use serde_json::json;

    fn synth_dataset() -> PreparedDataset {
        let mut dates = Vec::new();
        let mut rets_a = Vec::new();
        let mut rets_b = Vec::new();
        let mut rf = Vec::new();
        let mut fx = Vec::new();
        let mut cpi_months = Vec::new();
        let mut cpi_values = Vec::new();
        let mut first = true;
        for y in 2020..2025 {
            for m in 1..=12 {
                cpi_months.push(format!("{y:04}-{m:02}"));
                cpi_values.push(100.0 + ((y - 2020) * 12 + m) as f64 * 0.2);
                for d in [1, 15, 28] {
                    dates.push(format!("{y:04}-{m:02}-{d:02}"));
                    if first {
                        rets_a.push(None);
                        rets_b.push(None);
                        rf.push(None);
                        first = false;
                    } else {
                        let swing = if (m + d) % 3 == 0 { -0.02 } else { 0.025 };
                        rets_a.push(Some(swing));
                        rets_b.push(Some(0.005));
                        rf.push(Some(0.0001));
                    }
                    fx.push(1200.0 + ((m * 3 + d) % 50) as f64);
                }
            }
        }
        let json = json!({
            "schemaVersion": 1,
            "generatedAt": "test",
            "dates": dates,
            "assets": {
                "A": {
                    "returns": rets_a,
                    "distributions": { "i": [], "y": [] },
                    "segments": [{ "start": dates[0], "end": dates[dates.len() - 1], "level": "ACTUAL_ETF", "sourceId": "a", "sourceLabel": "A" }],
                    "actualFrom": dates[0]
                },
                "B": {
                    "returns": rets_b,
                    "distributions": { "i": [], "y": [] },
                    "segments": [{ "start": dates[0], "end": dates[dates.len() - 1], "level": "ACTUAL_ETF", "sourceId": "b", "sourceLabel": "B" }],
                    "actualFrom": dates[0]
                }
            },
            "riskFree": { "returns": rf, "sourceId": "r", "sourceLabel": "rf" },
            "fx": { "usdkrw": fx, "sourceLabel": "fx" },
            "cpi": { "months": cpi_months, "values": cpi_values, "sourceLabel": "cpi", "seasonallyAdjusted": true }
        });
        PreparedDataset::from_json_str(&json.to_string()).expect("valid dataset")
    }

    fn synth_plan(threshold_pct: f64) -> serde_json::Value {
        json!({
            "kind": "life-plan",
            "schemaVersion": 1,
            "asOf": "2026-11",
            "currentAge": 50,
            "currentAgeMonths": 0,
            "endAge": 62,
            "retirementAge": 55,
            "inflationPct": 2.0,
            "returnAdjustPct": 0.0,
            "successThresholdPct": threshold_pct,
            "fiMultiple": 25,
            "cash": { "amountKrw": 10_000_000, "annualRatePct": 2.0 },
            "assets": [
                {
                    "id": "inv",
                    "name": "Inv",
                    "kind": "investment",
                    "amountKrw": 150_000_000,
                    "costBasisKrw": 120_000_000,
                    "growth": {
                        "kind": "portfolio",
                        "weights": { "A": 60, "B": 40 },
                        "rebalance": { "kind": "band", "bandPct": 5, "policy": "full" }
                    }
                }
            ],
            "incomes": [{ "id": "w", "name": "Work", "kind": "work", "monthlyKrw": 4_000_000 }],
            "expenses": [{ "id": "e", "name": "Living", "monthlyKrw": 3_000_000 }],
            "tax": { "capitalGainsPct": 22, "deductionKrw": 2_500_000, "withholdingPct": 15, "pensionPct": 5.5 },
            "scenarios": [
                { "id": "s1", "name": "Crash", "changes": { "crash": { "kind": "custom", "at": "retirement", "dropPct": 40, "months": 6 } } }
            ]
        })
    }

    #[test]
    fn earliest_age_only_matches_full_scan_and_handles_edge_thresholds() {
        let dataset = synth_dataset();
        for threshold in [10.0, 50.0, 80.0, 90.0, 100.0] {
            let plan = synth_plan(threshold);
            let full_opts = json!({
                "paths": 64,
                "seed": 42,
                "scenarioIds": ["s1"],
                "retirementSearch": true
            });
            let early_opts = json!({
                "paths": 64,
                "seed": 42,
                "scenarioIds": ["s1"],
                "retirementSearch": true,
                "earliestAgeOnly": true
            });
            let ForecastOutcome::Ok(full) = run_forecast(&dataset, &plan, &full_opts) else {
                panic!("full forecast failed");
            };
            let ForecastOutcome::Ok(early) = run_forecast(&dataset, &plan, &early_opts) else {
                panic!("early forecast failed");
            };
            assert_eq!(
                early.base.main.retirement.as_ref().unwrap().earliest_age,
                full.base.main.retirement.as_ref().unwrap().earliest_age,
                "base main threshold={threshold}"
            );
            assert_eq!(
                early.base.lowered.retirement.as_ref().unwrap().earliest_age,
                full.base.lowered.retirement.as_ref().unwrap().earliest_age,
                "base lowered threshold={threshold}"
            );
            assert!(
                early
                    .base
                    .main
                    .retirement
                    .as_ref()
                    .unwrap()
                    .by_age
                    .is_empty(),
                "earliestAgeOnly should omit byAge"
            );
            let ScenarioOutcome::Ok(sf) = &full.scenarios[0] else {
                panic!("scenario full failed");
            };
            let ScenarioOutcome::Ok(se) = &early.scenarios[0] else {
                panic!("scenario early failed");
            };
            assert_eq!(
                se.main.retirement.as_ref().unwrap().earliest_age,
                sf.main.retirement.as_ref().unwrap().earliest_age,
                "scenario main threshold={threshold}"
            );
            assert_eq!(
                se.lowered.retirement.as_ref().unwrap().earliest_age,
                sf.lowered.retirement.as_ref().unwrap().earliest_age,
                "scenario lowered threshold={threshold}"
            );
        }
    }

    #[test]
    fn search_shards_sum_to_single_threaded_counts_bit_for_bit() {
        let dataset = synth_dataset();
        let plan = synth_plan(80.0);
        let opts = json!({
            "paths": 100,
            "seed": 20261224,
            "retirementSearch": true
        });
        let ForecastOutcome::Ok(full) = run_forecast(&dataset, &plan, &opts) else {
            panic!("full forecast failed");
        };
        let want = SearchSides {
            main: full.base.main.retirement.unwrap(),
            lowered: full.base.lowered.retirement.unwrap(),
        };
        // In any order, and with shards of unequal length.
        let shards: Vec<SearchShardResult> = [(67, 100), (0, 34), (34, 67)]
            .into_iter()
            .map(
                |(start, end)| match run_search_shard(&dataset, &plan, &opts, start, end) {
                    SearchShardOutcome::Ok(shard) => shard,
                    SearchShardOutcome::Failure { .. } => panic!("shard {start}..{end} failed"),
                },
            )
            .collect();
        assert_eq!(finish_search_shards(shards.clone()), Ok(want));
        assert!(finish_search_shards(shards[..2].to_vec()).is_err());
        assert!(finish_search_shards(Vec::new()).is_err());
    }

    #[test]
    fn the_early_exit_count_is_the_first_one_that_reaches_the_threshold() {
        // 55.00000000000001 percent of 100 is more than 55 paths; a threshold above 100 percent is reached by none.
        for (threshold, paths) in [
            (90.0, 5000),
            (55.00000000000001, 100),
            (100.0, 3),
            (0.0, 7),
            (101.0, 4),
        ] {
            let required = simulate::required_successes(threshold, paths);
            let first = (0..=paths).find(|&n| stats::reaches(n, paths, threshold));
            assert_eq!(
                required,
                first.unwrap_or(paths + 1),
                "{threshold} of {paths}"
            );
        }
    }

    #[test]
    fn skip_base_reuses_cached_base_plan_identically() {
        let dataset = synth_dataset();
        let plan = synth_plan(80.0);
        let mut cache = SearchCache::default();
        let base_opts = json!({
            "paths": 48,
            "seed": 7,
            "retirementSearch": true
        });
        let ForecastOutcome::Ok(first) =
            run_forecast_cached(&dataset, &plan, &base_opts, &mut cache)
        else {
            panic!("first forecast failed");
        };
        let scen_opts = json!({
            "paths": 48,
            "seed": 7,
            "scenarioIds": ["s1"],
            "retirementSearch": true,
            "earliestAgeOnly": true,
            "skipBase": true
        });
        let ForecastOutcome::Ok(second) =
            run_forecast_cached(&dataset, &plan, &scen_opts, &mut cache)
        else {
            panic!("second forecast failed");
        };
        assert_eq!(second.base, first.base);
        assert_eq!(second.scenarios.len(), 1);
    }

    #[test]
    fn earliest_age_only_does_not_poison_search_cache_for_full_search() {
        let dataset = synth_dataset();
        let plan = synth_plan(80.0);
        let mut cache = SearchCache::default();
        let early_opts = json!({
            "paths": 48,
            "seed": 19,
            "retirementSearch": true,
            "earliestAgeOnly": true
        });
        let full_opts = json!({
            "paths": 48,
            "seed": 19,
            "retirementSearch": true,
            "earliestAgeOnly": false
        });
        let ForecastOutcome::Ok(early) =
            run_forecast_cached(&dataset, &plan, &early_opts, &mut cache)
        else {
            panic!("early forecast failed");
        };
        assert!(
            early
                .base
                .main
                .retirement
                .as_ref()
                .unwrap()
                .by_age
                .is_empty()
        );
        let ForecastOutcome::Ok(full_cached) =
            run_forecast_cached(&dataset, &plan, &full_opts, &mut cache)
        else {
            panic!("full cached forecast failed");
        };
        let ForecastOutcome::Ok(full_uncached) = run_forecast(&dataset, &plan, &full_opts) else {
            panic!("full uncached forecast failed");
        };
        assert!(
            !full_cached
                .base
                .main
                .retirement
                .as_ref()
                .unwrap()
                .by_age
                .is_empty(),
            "full search after earliestAgeOnly must return populated byAge"
        );
        assert_eq!(full_cached.base, full_uncached.base);
    }
}
