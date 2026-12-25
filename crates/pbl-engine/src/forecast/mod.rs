//! The forecast ("전망"): a life plan projected month by month over resampled history (docs/CONTRACT.md section 10).
//!
//! [`run_forecast`] takes the plan and the options as loose JSON, because which violation is reported first depends on
//! the declared field order (10.4). It never returns a partial result.

use serde::Serialize;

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

/// The retirement search of the last base plan that was searched. A request that adds scenarios to it repeats that search,
/// which takes many times as long as the rest, and the same plan and paths give the same answer (10.1). It belongs to one
/// dataset.
#[derive(Debug, Default)]
pub struct SearchCache(Option<Searched>);

#[derive(Debug)]
struct Searched {
    key: String,
    main: RetirementSearch,
    lowered: RetirementSearch,
}

/// Everything the base plan's search depends on: the plan without its scenarios, and the paths.
fn search_key(plan: &serde_json::Value, options: &input::Options) -> String {
    let mut plan = plan.clone();
    if let Some(map) = plan.as_object_mut() {
        map.remove("scenarios");
    }
    format!("{} {} {plan}", options.paths, options.seed)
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
    let known = cache.0.as_ref().filter(|s| Some(&s.key) == key.as_ref());
    let base = run_plan(
        &plan,
        &months,
        dataset,
        &options,
        None,
        known.map(|s| (&s.main, &s.lowered)),
    )?;
    if let (Some(key), Some(main), Some(lowered)) =
        (key, &base.main.retirement, &base.lowered.retirement)
    {
        cache.0 = Some(Searched {
            key,
            main: main.clone(),
            lowered: lowered.clone(),
        });
    }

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
        .then(|| cashflow::next12(plan, &timeline, &factors, simulate::month_label));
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
