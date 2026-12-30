//! Runs the shared case matrix through the Rust engine for cross-checking against the independent calculator.
//!
//! ```text
//! cargo run --release --locked -p pbl-engine --bin run_cases -- [--cases <path>] [--out <path>] [--data <path>] [--full]
//! cargo run --release --locked -p pbl-engine --bin run_cases -- --from-results <path> [--cases <path>] [--out <path>]
//! cargo run --release --locked -p pbl-engine --bin run_cases -- --forecast [--cases <path>] [--out <path>] [--data <path>]
//! ```
//!
//! `--from-results <path>` does not run the engine. It reads outcomes another producer wrote (the browser tests write
//! the wasm engine's results, assembled from JSON and typed arrays, in the shape of CONTRACT section 4), reads each as a
//! `BacktestOutcome` strictly (a missing or unknown field is an error naming the case) and writes them in the same
//! protocol, to `engine_output_wasm.json` unless `--out` says otherwise. This is the one place a result becomes a
//! comparison record; no other language converts results.
//!
//! `--full` writes every outcome as the engine serialises it (`serde_json::to_value`: daily series, events, warnings)
//! instead of the reduced protocol, to `engine_output_rust_full.json` unless `--out` says otherwise. It is the
//! evidence that a change left existing results identical (docs/m3/contract-4-draft.md section 6, item 2).
//!
//! `--forecast` runs the forecast matrix (CONTRACT section 10, `scripts/verify_forecast.py --write-cases`) instead and
//! writes each whole outcome as the engine serialises it, to `forecast_output_rust.json` unless `--out` says otherwise.
//! `verify_forecast.py --compare` reads it: nothing is reduced here, so a field one side lacks is a difference.
//!
//! Every field of a result is either in the comparison record or named, with a reason, in [`RESULT_FIELDS`]; a test fails
//! when a result type gains, loses or renames a field and the table does not say how the comparison treats it.
//!
//! Defaults are relative to the workspace root: `data/verification/engine_cases.json`,
//! `data/verification/engine_output_rust.json`, `public/data/dataset.json`. The output is written atomically
//! (temporary file, then rename) with full double precision.
#![forbid(unsafe_code)]

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use pbl_engine::forecast::{ForecastFailure, ForecastFailureReason};
use pbl_engine::{
    BacktestFailure, BacktestOptions, BacktestOutcome, BacktestResult, DatasetError, FailureReason,
    ForecastOutcome, PeriodReturn, Portfolio, PreparedDataset, RollingSeries, run_backtest,
    run_forecast,
};
use serde_json::{Map, Value, json};

fn workspace_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// `--name value` from the command line, or `fallback` under the workspace root.
fn argument(name: &str, fallback: &str) -> PathBuf {
    let flag = format!("--{name}");
    let args: Vec<String> = env::args().collect();
    match args.iter().position(|a| *a == flag) {
        Some(at) if at + 1 < args.len() && !args[at + 1].is_empty() => PathBuf::from(&args[at + 1]),
        _ => workspace_root().join(fallback),
    }
}

fn has_flag(name: &str) -> bool {
    let flag = format!("--{name}");
    env::args().any(|a| a == flag)
}

fn period_record(rows: &[PeriodReturn]) -> Value {
    let mut out = Map::new();
    for row in rows {
        out.insert(row.period.clone(), json!(row.ret));
    }
    Value::Object(out)
}

/// Whether each listed period is partial, keyed like `period_record`.
fn partial_record(rows: &[PeriodReturn]) -> Value {
    let mut out = Map::new();
    for row in rows {
        out.insert(row.period.clone(), json!(row.partial));
    }
    Value::Object(out)
}

fn rolling_record(series: &RollingSeries) -> Value {
    json!({ "window": series.window, "dates": series.dates, "cagr": series.cagr, "volatility": series.volatility })
}

/// The correlation matrix as `a|b` keys, so it compares like any other map.
fn correlation_record(result: &BacktestResult) -> Value {
    let ids = &result.correlation.asset_ids;
    let mut out = Map::new();
    for (row, a) in ids.iter().enumerate() {
        for (column, b) in ids.iter().enumerate() {
            out.insert(
                format!("{a}|{b}"),
                json!(result.correlation.matrix[row][column]),
            );
        }
    }
    Value::Object(out)
}

/// The record the case matrix assigns: every case carries the full one (`"record": "extended"`). The matrix builder
/// (`scripts/verify_engine.py --write-cases`) is the only place that writes it; this binary only reads it. No case carries a
/// reduced record; the only exemption is the named legacy output of the comparison.
fn record_kind(case: &Value) -> Result<&'static str, String> {
    match case.get("record").and_then(Value::as_str) {
        Some("extended") => Ok("extended"),
        other => Err(format!(
            "`record` must be \"extended\", got {other:?} (regenerate the matrix with scripts/verify_engine.py --write-cases)"
        )),
    }
}

/// The executed events, the tax estimate and the warning codes (a set, so order and wording are not compared).
fn extended_record(result: &BacktestResult) -> Value {
    let events: Vec<Value> = result
        .rebalances
        .iter()
        .map(|e| {
            json!({
                "date": e.date,
                "dateIndex": e.date_index,
                "trigger": e.trigger,
                "decisionDate": e.decision_date,
                "preWeights": e.pre_weights,
                "preCashWeight": e.pre_cash_weight,
                "postWeights": e.post_weights,
                "postCashWeight": e.post_cash_weight,
                "trades": e.trades,
                "turnover": e.turnover,
                "cost": e.cost,
                "tax": e.tax,
                "preValue": e.pre_value,
                "postValue": e.post_value,
                "realizedGainKrw": e.realized_gain_krw,
                "taxKrw": e.tax_krw,
            })
        })
        .collect();
    let mut codes: Vec<&str> = result.warnings.iter().map(|w| w.code.as_str()).collect();
    codes.sort_unstable();
    codes.dedup();
    json!({
        "rebalances": events,
        "taxEstimate": result.tax_estimate,
        "warningCodes": codes,
    })
}

/// A result as the comparison record. `kind` is the case's `record` (see [`record_kind`]).
fn to_protocol(outcome: &BacktestOutcome, kind: &str) -> Value {
    match outcome {
        BacktestOutcome::Failure(failure) => json!({
            "status": "failure",
            "reason": failure.reason.as_str(),
            "message": failure.message,
            "gaps": failure.gaps,
        }),
        BacktestOutcome::Ok(result) => {
            let m = &result.metrics;
            let mut by_level = Map::new();
            for (level, share) in result.reliability.by_level.iter() {
                by_level.insert(level.clone(), json!(share));
            }
            let mut contribution = Map::new();
            for (id, pnl) in result.contribution_usd.iter() {
                contribution.insert(id.clone(), json!(pnl));
            }
            let mut out = json!({
                "status": "ok",
                "record": kind,
                "start": result.start,
                "end": result.end,
                "finalValue": result.final_value,
                "twrEnd": m.twr_end,
                "cagr": m.cagr,
                "volatility": m.volatility,
                "mdd": m.mdd,
                "mddTroughDate": m.mdd_trough_date,
                "mddPeakDate": m.mdd_peak_date,
                "mddRecoveryDate": m.mdd_recovery_date,
                "mddRecoveryDays": m.mdd_recovery_days,
                "sharpe": m.sharpe,
                "sortino": m.sortino,
                "calmar": m.calmar,
                "tradeCount": result.trade_count,
                "totalCost": result.total_cost,
                "totalTax": result.total_tax,
                "annualReturns": period_record(&result.annual_returns),
                "monthlyReturns": period_record(&result.monthly_returns),
                "periodPartial": {
                    "annualReturns": partial_record(&result.annual_returns),
                    "monthlyReturns": partial_record(&result.monthly_returns),
                },
                "rolling": {
                    "3y": rolling_record(&result.rolling.three_year),
                    "5y": rolling_record(&result.rolling.five_year),
                },
                "mwr": m.mwr,
                "invested": result.invested,
                "longestLosingMonths": m.longest_losing_months,
                "contributionUsd": Value::Object(contribution),
                "contributionCash": result.contribution_cash,
                "correlationMonths": result.correlation.months,
                "correlation": correlation_record(result),
                "reliabilityByLevel": Value::Object(by_level),
            });
            if let (Value::Object(base), Value::Object(more)) = (&mut out, extended_record(result))
            {
                base.extend(more);
            }
            out
        }
    }
}

/// The key set of a result against the comparison record (CONTRACT section 4, 해석 확정 19.7). `RESULT_FIELDS` names every
/// field of a serialised `BacktestResult`, nested, and says where the comparison record carries it (`Same`, `As`) or why it
/// does not (`Skip`, with a reason). The tests fail when a result type gains, loses or renames a field and this table is not
/// changed with it, and when the comparison record carries a key no result field accounts for.
#[cfg(test)]
mod coverage {
    use super::*;
    use std::collections::BTreeSet;

    pub enum Field {
        /// Compared, under the same path in the record.
        Same,
        /// Compared, under this path in the record (the record is a reduced shape of the result).
        As(&'static str),
        /// Not compared. The reason is one line: derived from a compared field, an echo of an input, display text.
        Skip(&'static str),
        /// Carried in the record, under the same path, for the person reading a difference, but not compared.
        Shown(&'static str),
    }
    use Field::{As, Same, Shown, Skip};

    const ECHO: &str = "echo of the case's portfolio; the matrix names it and every compared list is aligned with it";
    const SHOWN: &str = "display text or location of a refusal, written to the record and shown beside a difference; the reason code is what is compared";
    const DAILY: &str = "daily series (DAILY_SERIES): summarised by finalValue, twrEnd, mdd and the rolling samples; the wasm reader checks their lengths and ends against the metadata";
    const SEGMENT: &str = "reliability segment, computed from the dataset and the window; only its weighted sum reliabilityByLevel is compared (known limit, CONTRACT 해석 확정 19.5)";

    /// A refused run (`BacktestFailure`): the comparison reads the reason; the rest is for the person.
    pub const FAILURE_FIELDS: &[(&str, Field)] = &[
        ("status", Same),
        ("portfolioId", Skip(ECHO)),
        ("reason", Same),
        ("message", Shown(SHOWN)),
        ("gaps[].series", Shown(SHOWN)),
        ("gaps[].id", Shown(SHOWN)),
        ("gaps[].start", Shown(SHOWN)),
        ("gaps[].end", Shown(SHOWN)),
        ("gaps[].days", Shown(SHOWN)),
    ];

    /// Paths whose keys are data (asset ids, level names, period labels), so the path itself is the leaf. Result side.
    pub const OPEN_RESULT: &[&str] = &["contributionUsd", "reliability.byLevel", "rebalanceRule"];
    /// The same on the record side.
    pub const OPEN_RECORD: &[&str] = &[
        "annualReturns",
        "monthlyReturns",
        "periodPartial.annualReturns",
        "periodPartial.monthlyReturns",
        "contributionUsd",
        "correlation",
        "reliabilityByLevel",
    ];

    pub const RESULT_FIELDS: &[(&str, Field)] = &[
        ("status", Same),
        ("portfolioId", Skip(ECHO)),
        ("portfolioName", Skip(ECHO)),
        ("start", Same),
        ("end", Same),
        (
            "rebalanceRule",
            Skip(
                "echo of the rule in the options after the portfolio override; the events it produces are compared",
            ),
        ),
        (
            "assetIds",
            Skip(
                "the held assets in weight order; they name the keys of the compared maps and align every compared list",
            ),
        ),
        ("targetWeights", Skip(ECHO)),
        ("dates", Skip(DAILY)),
        ("value", Skip(DAILY)),
        ("twr", Skip(DAILY)),
        ("drawdown", Skip(DAILY)),
        ("dailyReturns", Skip(DAILY)),
        ("weights", Skip(DAILY)),
        ("cashWeight", Skip(DAILY)),
        ("rebalances[].date", Same),
        ("rebalances[].dateIndex", Same),
        ("rebalances[].trigger", Same),
        ("rebalances[].decisionDate", Same),
        ("rebalances[].preWeights", Same),
        ("rebalances[].preCashWeight", Same),
        ("rebalances[].postWeights", Same),
        ("rebalances[].postCashWeight", Same),
        ("rebalances[].trades", Same),
        ("rebalances[].turnover", Same),
        ("rebalances[].cost", Same),
        ("rebalances[].tax", Same),
        ("rebalances[].preValue", Same),
        ("rebalances[].postValue", Same),
        ("rebalances[].realizedGainKrw", Same),
        ("rebalances[].taxKrw", Same),
        ("tradeCount", Same),
        ("totalCost", Same),
        ("totalTax", Same),
        ("invested", Same),
        ("finalValue", Same),
        ("metrics.cagr", As("cagr")),
        ("metrics.volatility", As("volatility")),
        ("metrics.mdd", As("mdd")),
        ("metrics.mddPeakDate", As("mddPeakDate")),
        ("metrics.mddTroughDate", As("mddTroughDate")),
        ("metrics.mddRecoveryDate", As("mddRecoveryDate")),
        ("metrics.mddRecoveryDays", As("mddRecoveryDays")),
        ("metrics.sharpe", As("sharpe")),
        ("metrics.sortino", As("sortino")),
        ("metrics.calmar", As("calmar")),
        ("metrics.mwr", As("mwr")),
        ("metrics.twrEnd", As("twrEnd")),
        ("metrics.longestLosingMonths", As("longestLosingMonths")),
        ("annualReturns[].period", As("annualReturns")),
        ("annualReturns[].return", As("annualReturns")),
        ("annualReturns[].partial", As("periodPartial.annualReturns")),
        ("monthlyReturns[].period", As("monthlyReturns")),
        ("monthlyReturns[].return", As("monthlyReturns")),
        (
            "monthlyReturns[].partial",
            As("periodPartial.monthlyReturns"),
        ),
        ("rolling.threeYear.window", As("rolling.3y.window")),
        ("rolling.threeYear.dates", As("rolling.3y.dates")),
        ("rolling.threeYear.cagr", As("rolling.3y.cagr")),
        ("rolling.threeYear.volatility", As("rolling.3y.volatility")),
        ("rolling.fiveYear.window", As("rolling.5y.window")),
        ("rolling.fiveYear.dates", As("rolling.5y.dates")),
        ("rolling.fiveYear.cagr", As("rolling.5y.cagr")),
        ("rolling.fiveYear.volatility", As("rolling.5y.volatility")),
        ("contributionUsd", Same),
        ("contributionCash", Same),
        ("correlation.assetIds", As("correlation")),
        ("correlation.months", As("correlationMonths")),
        ("correlation.matrix", As("correlation")),
        ("reliability.byLevel", As("reliabilityByLevel")),
        ("reliability.segments[].start", Skip(SEGMENT)),
        ("reliability.segments[].end", Skip(SEGMENT)),
        ("reliability.segments[].level", Skip(SEGMENT)),
        ("reliability.segments[].sourceId", Skip(SEGMENT)),
        ("reliability.segments[].sourceLabel", Skip(SEGMENT)),
        ("reliability.segments[].note", Skip(SEGMENT)),
        ("reliability.segments[].staleDays", Skip(SEGMENT)),
        ("reliability.segments[].assetId", Skip(SEGMENT)),
        ("reliability.segments[].days", Skip(SEGMENT)),
        ("reliability.segments[].usedStart", Skip(SEGMENT)),
        ("reliability.segments[].usedEnd", Skip(SEGMENT)),
        ("warnings[].code", As("warningCodes")),
        (
            "warnings[].message",
            Skip("Korean display text; the code is compared as a set"),
        ),
        ("taxEstimate.estimate", Same),
        ("taxEstimate.ratePct", Same),
        ("taxEstimate.deductionKrw", Same),
        ("taxEstimate.withholdingPct", Same),
        ("taxEstimate.byYear[].year", Same),
        ("taxEstimate.byYear[].realizedGainKrw", Same),
        ("taxEstimate.byYear[].taxableKrw", Same),
        ("taxEstimate.byYear[].taxKrw", Same),
        ("taxEstimate.byYear[].fifoRealizedGainKrw", Same),
        ("taxEstimate.byYear[].fifoTaxKrw", Same),
        ("taxEstimate.byYear[].dividendKrw", Same),
        ("taxEstimate.byYear[].withholdingKrw", Same),
        ("taxEstimate.total.taxKrw", Same),
        ("taxEstimate.total.fifoTaxKrw", Same),
        ("taxEstimate.total.withholdingKrw", Same),
        ("taxEstimate.unrealizedGainKrw.movingAverage", Same),
        ("taxEstimate.unrealizedGainKrw.fifo", Same),
        ("taxEstimate.basisClipped", Same),
    ];

    /// Every key path of a JSON value: objects by key, arrays of objects as `path[]` with the keys of all items, any other
    /// array and scalar as a leaf. A path in `open` is a leaf whatever is under it.
    pub fn key_paths(value: &Value, open: &[&str]) -> BTreeSet<String> {
        fn walk(path: &str, value: &Value, open: &[&str], out: &mut BTreeSet<String>) {
            let child = |key: &str| {
                if path.is_empty() {
                    key.to_string()
                } else {
                    format!("{path}.{key}")
                }
            };
            match value {
                Value::Object(map) if !map.is_empty() && !open.contains(&path) => {
                    for (key, item) in map {
                        walk(&child(key), item, open, out);
                    }
                }
                Value::Array(items)
                    if !items.is_empty() && items.iter().all(|item| item.is_object()) =>
                {
                    for item in items {
                        walk(&format!("{path}[]"), item, open, out);
                    }
                }
                _ => {
                    out.insert(path.to_string());
                }
            }
        }
        let mut out = BTreeSet::new();
        walk("", value, open, &mut out);
        out
    }

    /// What is wrong between the result's key paths, the record's key paths and the table. Empty when they agree.
    pub fn problems(
        table: &[(&str, Field)],
        result_paths: &BTreeSet<String>,
        record_paths: &BTreeSet<String>,
    ) -> Vec<String> {
        let mut problems = Vec::new();
        let mut listed = BTreeSet::new();
        let mut claimed = BTreeSet::new();
        for (path, field) in table {
            if !listed.insert(*path) {
                problems.push(format!("result field {path} is listed twice"));
            }
            match field {
                Same => {
                    claimed.insert(path.to_string());
                }
                As(record) => {
                    claimed.insert(record.to_string());
                }
                Skip(reason) if reason.trim().is_empty() => {
                    problems.push(format!(
                        "result field {path} is not compared and has no reason"
                    ));
                }
                Skip(_) => {}
                Shown(reason) if reason.trim().is_empty() => {
                    problems.push(format!(
                        "result field {path} is not compared and has no reason"
                    ));
                }
                Shown(_) => {
                    claimed.insert(path.to_string());
                }
            }
            if !result_paths.contains(*path) {
                problems.push(format!(
                    "result field {path} is in the table but not in the sample result (renamed, removed, or the sample lacks it)"
                ));
            }
        }
        for path in result_paths {
            if !listed.contains(path.as_str()) {
                problems.push(format!(
                    "result field {path} is neither in the comparison record nor in the not-compared list (RESULT_FIELDS)"
                ));
            }
        }
        for path in &claimed {
            if !record_paths.contains(path) {
                problems.push(format!(
                    "the table says the record carries {path}, but it does not"
                ));
            }
        }
        for path in record_paths {
            if !claimed.contains(path) {
                problems.push(format!(
                    "the record carries {path}, which no result field accounts for"
                ));
            }
        }
        problems
    }
}

/// Applies one `{path, value}` (set) or `{path, delete: true}` (remove) to a dataset copy, the way the TypeScript runner does.
fn apply_mutation(root: &mut Value, mutation: &Value) -> Result<(), String> {
    let path = mutation
        .get("path")
        .and_then(Value::as_array)
        .filter(|p| !p.is_empty())
        .ok_or("mutation without a path")?;
    let (last, walk) = path.split_last().ok_or("mutation without a path")?;
    let mut node = root;
    for key in walk {
        node = step(node, key)?;
    }
    let delete = mutation
        .get("delete")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    match (node, last) {
        (Value::Array(items), Value::Number(n)) => {
            let at = n
                .as_u64()
                .ok_or("array index must be a non-negative integer")? as usize;
            if delete {
                if at >= items.len() {
                    return Err(format!("cannot delete index {at}: out of range"));
                }
                items.remove(at);
            } else if at < items.len() {
                items[at] = mutation.get("value").cloned().unwrap_or(Value::Null);
            } else if at == items.len() {
                items.push(mutation.get("value").cloned().unwrap_or(Value::Null));
            } else {
                return Err(format!("cannot set index {at}: out of range"));
            }
        }
        (Value::Object(fields), Value::String(key)) => {
            if delete {
                fields.remove(key);
            } else {
                fields.insert(
                    key.clone(),
                    mutation.get("value").cloned().unwrap_or(Value::Null),
                );
            }
        }
        _ => {
            return Err(String::from(
                "mutation path does not match the dataset shape",
            ));
        }
    }
    Ok(())
}

fn step<'a>(node: &'a mut Value, key: &Value) -> Result<&'a mut Value, String> {
    match (node, key) {
        (Value::Array(items), Value::Number(n)) => {
            let at = n
                .as_u64()
                .ok_or("array index must be a non-negative integer")? as usize;
            items
                .get_mut(at)
                .ok_or_else(|| format!("index {at} out of range"))
        }
        (Value::Object(fields), Value::String(name)) => {
            fields.get_mut(name).ok_or_else(|| format!("no key {name}"))
        }
        _ => Err(String::from(
            "mutation path does not match the dataset shape",
        )),
    }
}

fn run_case(
    case: &Value,
    base: &Value,
    base_prepared: &Result<PreparedDataset, DatasetError>,
) -> Result<BacktestOutcome, String> {
    let portfolio_value = case.get("portfolio").cloned().unwrap_or(Value::Null);
    let portfolio_id = portfolio_value
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let portfolio: Portfolio = match serde_json::from_value(portfolio_value) {
        Ok(p) => p,
        Err(error) => {
            return Ok(BacktestOutcome::Failure(BacktestFailure::new(
                &portfolio_id,
                FailureReason::InvalidWeights,
                format!("포트폴리오 형식이 올바르지 않습니다: {error}"),
            )));
        }
    };
    let options: BacktestOptions =
        match serde_json::from_value(case.get("options").cloned().unwrap_or(Value::Null)) {
            Ok(o) => o,
            Err(error) => {
                return Ok(BacktestOutcome::Failure(BacktestFailure::new(
                    &portfolio.id,
                    FailureReason::InvalidOptions,
                    format!("옵션 형식이 올바르지 않습니다: {error}"),
                )));
            }
        };
    let mut mutated = None;
    Ok(
        match case_dataset(case, base, base_prepared, &mut mutated)? {
            Ok(prepared) => run_backtest(prepared, &portfolio, &options),
            Err(error) => BacktestOutcome::Failure(error.into_failure(&portfolio.id)),
        },
    )
}

/// The dataset a case runs on: the base one, or a mutated copy of it.
fn case_dataset<'a>(
    case: &Value,
    base: &Value,
    base_prepared: &'a Result<PreparedDataset, DatasetError>,
    mutated: &'a mut Option<Result<PreparedDataset, DatasetError>>,
) -> Result<&'a Result<PreparedDataset, DatasetError>, String> {
    match case.get("mutations").and_then(Value::as_array) {
        Some(mutations) if !mutations.is_empty() => {
            let mut copy = base.clone();
            for mutation in mutations {
                apply_mutation(&mut copy, mutation)?;
            }
            Ok(mutated.insert(PreparedDataset::from_value(&copy)))
        }
        _ => Ok(base_prepared),
    }
}

/// The outcome of one forecast case. The plan and the options go to the engine as they are written.
fn run_forecast_case(
    case: &Value,
    base: &Value,
    base_prepared: &Result<PreparedDataset, DatasetError>,
) -> Result<ForecastOutcome, String> {
    let mut mutated = None;
    let plan = case.get("plan").ok_or("no plan")?;
    let options = case.get("options").ok_or("no options")?;
    Ok(
        match case_dataset(case, base, base_prepared, &mut mutated)? {
            Ok(prepared) => run_forecast(prepared, plan, options),
            // What the wasm boundary answers for a dataset the engine refuses (src/engine-client/wasmEngine.ts).
            Err(error) => ForecastOutcome::Failure(Box::new(ForecastFailure {
                reason: ForecastFailureReason::InvalidDataset,
                path: None,
                message: error.to_string(),
                gaps: Vec::new(),
            })),
        },
    )
}

fn run_forecast_cases(cases_path: &Path, data_path: &Path, out_path: &Path) -> Result<(), String> {
    let base = read_json(data_path)?;
    let base_prepared = PreparedDataset::from_value(&base);
    let cases_doc = read_json(cases_path)?;
    let cases = cases_doc
        .get("cases")
        .and_then(Value::as_array)
        .ok_or("the case matrix has no `cases` list")?;
    let mut results = Vec::with_capacity(cases.len());
    for case in cases {
        let id = case
            .get("id")
            .and_then(Value::as_str)
            .ok_or("a case has no id")?;
        let outcome = run_forecast_case(case, &base, &base_prepared)
            .map_err(|e| format!("case {id}: {e}"))?;
        let record = serde_json::to_value(&outcome).map_err(|e| format!("case {id}: {e}"))?;
        results.push((id.to_string(), record));
    }
    let count = results.len();
    write_document(out_path, results)?;
    println!("{count} forecast cases. Wrote {}", out_path.display());
    Ok(())
}

fn read_json(path: &Path) -> Result<Value, String> {
    let text =
        fs::read_to_string(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("{} is not JSON: {e}", path.display()))
}

/// Atomically writes `{"results": {id: record}}` (temporary file, then rename).
fn write_document(out_path: &Path, results: Vec<(String, Value)>) -> Result<(), String> {
    let mut by_id = Map::new();
    for (id, value) in results {
        by_id.insert(id, value);
    }
    let mut document = Map::new();
    document.insert(String::from("results"), Value::Object(by_id));
    let mut text =
        serde_json::to_string_pretty(&Value::Object(document)).map_err(|e| e.to_string())?;
    text.push('\n');
    let temp = PathBuf::from(format!("{}.tmp", out_path.display()));
    fs::write(&temp, text).map_err(|e| format!("cannot write {}: {e}", temp.display()))?;
    fs::rename(&temp, out_path).map_err(|e| {
        format!(
            "cannot move {} to {}: {e}",
            temp.display(),
            out_path.display()
        )
    })
}

/// The records of `outcomes` (case id to the outcome JSON a producer wrote), one per case of the matrix and nothing
/// else: a case without an outcome, an outcome without a case and an outcome that does not read are errors.
fn convert_outcomes(
    cases: &[Value],
    outcomes: &Map<String, Value>,
) -> Result<Vec<(String, Value)>, String> {
    let mut records = Vec::with_capacity(cases.len());
    let mut known = std::collections::HashSet::new();
    for case in cases {
        let id = case
            .get("id")
            .and_then(Value::as_str)
            .ok_or("a case has no id")?;
        if !known.insert(id) {
            return Err(format!("duplicate case id: {id}"));
        }
        let raw = outcomes
            .get(id)
            .ok_or_else(|| format!("case {id}: no outcome in the results file"))?;
        let outcome = BacktestOutcome::from_value(raw)
            .map_err(|e| format!("case {id}: the outcome does not read: {e}"))?;
        let kind = record_kind(case).map_err(|e| format!("case {id}: {e}"))?;
        records.push((id.to_string(), to_protocol(&outcome, kind)));
    }
    if let Some(extra) = outcomes.keys().find(|id| !known.contains(id.as_str())) {
        return Err(format!("{extra}: an outcome without a case in the matrix"));
    }
    Ok(records)
}

fn convert_results(cases_path: &Path, results_path: &Path, out_path: &Path) -> Result<(), String> {
    let cases_doc = read_json(cases_path)?;
    let cases = cases_doc
        .get("cases")
        .and_then(Value::as_array)
        .ok_or("the case matrix has no `cases` list")?;
    let results_doc = read_json(results_path)?;
    let outcomes = results_doc
        .get("results")
        .and_then(Value::as_object)
        .ok_or("the results file has no `results` object")?;
    let records = convert_outcomes(cases, outcomes)?;
    let count = records.len();
    write_document(out_path, records)?;
    println!(
        "{count} outcomes read strictly. Wrote {}",
        out_path.display()
    );
    Ok(())
}

fn run() -> Result<(), String> {
    if has_flag("forecast") {
        if has_flag("full") || has_flag("from-results") {
            return Err(String::from(
                "--forecast cannot be combined with --full or --from-results",
            ));
        }
        return run_forecast_cases(
            &argument("cases", "vectors/forecast-crosscheck/cases.json"),
            &argument("data", "public/data/dataset.json"),
            &argument("out", "data/verification/forecast_output_rust.json"),
        );
    }
    let cases_path = argument("cases", "data/verification/engine_cases.json");
    let full = has_flag("full");
    let from_results = has_flag("from-results");
    let out_path = argument(
        "out",
        if full {
            "data/verification/engine_output_rust_full.json"
        } else if from_results {
            "data/verification/engine_output_wasm.json"
        } else {
            "data/verification/engine_output_rust.json"
        },
    );
    let data_path = argument("data", "public/data/dataset.json");
    if from_results {
        if full {
            return Err(String::from("--from-results and --full cannot be combined"));
        }
        return convert_results(
            &cases_path,
            &argument("from-results", "data/verification/wasm_results.json"),
            &out_path,
        );
    }
    if !cases_path.exists() {
        return Err(format!("case matrix not found: {}", cases_path.display()));
    }
    let data_text = fs::read_to_string(&data_path)
        .map_err(|e| format!("cannot read {}: {e}", data_path.display()))?;
    let base: Value = serde_json::from_str(&data_text)
        .map_err(|e| format!("{} is not JSON: {e}", data_path.display()))?;
    let base_prepared = PreparedDataset::from_value(&base);
    let cases_text = fs::read_to_string(&cases_path)
        .map_err(|e| format!("cannot read {}: {e}", cases_path.display()))?;
    let cases_doc: Value = serde_json::from_str(&cases_text)
        .map_err(|e| format!("{} is not JSON: {e}", cases_path.display()))?;
    let cases = cases_doc
        .get("cases")
        .and_then(Value::as_array)
        .ok_or("the case matrix has no `cases` list")?;

    let mut results: Vec<(String, Value)> = Vec::with_capacity(cases.len());
    let mut ok = 0usize;
    for case in cases {
        let id = case
            .get("id")
            .and_then(Value::as_str)
            .ok_or("a case has no id")?
            .to_string();
        let outcome =
            run_case(case, &base, &base_prepared).map_err(|e| format!("case {id}: {e}"))?;
        if outcome.is_ok() {
            ok += 1;
        }
        let record = if full {
            serde_json::to_value(&outcome).map_err(|e| format!("case {id}: {e}"))?
        } else {
            let kind = record_kind(case).map_err(|e| format!("case {id}: {e}"))?;
            to_protocol(&outcome, kind)
        };
        results.push((id, record));
    }
    write_document(&out_path, results)?;
    println!(
        "{} cases, {} ok, {} failure. Wrote {}",
        cases.len(),
        ok,
        cases.len() - ok,
        out_path.display()
    );
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_record_kind_is_read_from_the_case_and_never_guessed() {
        assert_eq!(record_kind(&json!({"record": "extended"})), Ok("extended"));
        // Options that used to imply an extended record no longer do: only the matrix says so.
        let unmarked = json!({"options": {"taxMode": "korea"}, "portfolio": {"bounds": {}}});
        assert!(record_kind(&unmarked).is_err());
        // No case can ask for a reduced record; only the named legacy output of the comparison is exempt.
        assert!(record_kind(&json!({"record": "base"})).is_err());
        assert!(record_kind(&json!({"record": "full"})).is_err());
        assert!(record_kind(&json!({"record": 1})).is_err());
    }

    /// A result with every optional part present: a monthly rebalance in `korea` mode (events with gain and tax, a tax
    /// estimate with the first-in-first-out columns, the estimate warning), two assets with reliability segments.
    fn sample_outcome() -> BacktestOutcome {
        use pbl_engine::{BacktestOptions, Portfolio, PreparedDataset};
        let dates: Vec<String> = (0..59)
            .map(|i| {
                let (month, day) = if i < 31 { (1, i + 1) } else { (2, i - 30) };
                format!("2023-{month:02}-{day:02}")
            })
            .collect();
        let days = dates.len();
        let returns = |amp: f64| -> Vec<Value> {
            (0..days)
                .map(|i| {
                    if i == 0 {
                        Value::Null
                    } else {
                        json!(if i % 2 == 0 { amp } else { -amp / 2.0 })
                    }
                })
                .collect()
        };
        let last = dates[days - 1].clone();
        let doc = json!({
            "schemaVersion": 1, "generatedAt": "t", "dates": dates,
            "assets": {
                "A": { "returns": returns(0.02), "distributions": { "i": [2], "y": [0.01] },
                    "segments": [{ "start": "2023-01-01", "end": last, "level": "ACTUAL_ETF", "sourceId": "a", "sourceLabel": "A", "note": "n", "staleDays": 3 }],
                    "actualFrom": "2023-01-01" },
                "B": { "returns": returns(0.005), "distributions": { "i": [], "y": [] },
                    "segments": [{ "start": "2023-01-01", "end": last, "level": "ACTUAL_ETF", "sourceId": "b", "sourceLabel": "B" }],
                    "actualFrom": "2023-01-01" }
            },
            "riskFree": { "returns": vec![json!(0); days], "sourceId": "r", "sourceLabel": "rf" },
            "fx": { "usdkrw": vec![json!(1000); days], "sourceLabel": "fx" },
            "cpi": { "months": ["2023-01"], "values": [100], "sourceLabel": "c", "seasonallyAdjusted": true }
        });
        let prepared = PreparedDataset::from_value(&doc).expect("valid dataset");
        let portfolio: Portfolio = serde_json::from_value(json!({
            "id": "p", "name": "p", "weights": { "B": 40, "A": 60 }
        }))
        .expect("portfolio");
        let options: BacktestOptions = serde_json::from_value(json!({
            "start": "2023-01-01", "end": "2023-02-28", "dataMode": "extended", "initialUsd": 100,
            "monthlyContributionUsd": 10, "rebalance": { "kind": "calendar", "period": "monthly" },
            "reinvestDistributions": true, "feeBps": 5, "slippageBps": 0, "taxRatePct": 22,
            "fxMode": "fxApplied", "real": false, "taxMode": "korea", "taxDeductionKrw": 0
        }))
        .expect("options");
        run_backtest(&prepared, &portfolio, &options)
    }

    fn result_paths(outcome: &BacktestOutcome) -> std::collections::BTreeSet<String> {
        let result = serde_json::to_value(outcome).expect("serialised");
        coverage::key_paths(&result, coverage::OPEN_RESULT)
    }

    fn record_paths(outcome: &BacktestOutcome) -> std::collections::BTreeSet<String> {
        let mut paths =
            coverage::key_paths(&to_protocol(outcome, "extended"), coverage::OPEN_RECORD);
        // `record` echoes the matrix's tag for the case, so no result field accounts for it.
        assert!(paths.remove("record"));
        paths
    }

    #[test]
    fn every_result_field_is_in_the_comparison_record_or_named_with_a_reason() {
        let outcome = sample_outcome();
        let problems = coverage::problems(
            coverage::RESULT_FIELDS,
            &result_paths(&outcome),
            &record_paths(&outcome),
        );
        assert!(problems.is_empty(), "{}", problems.join("\n"));
    }

    #[test]
    fn every_field_of_a_refused_run_is_in_the_record_or_named_with_a_reason() {
        use pbl_engine::{FailureReason, NullGap};
        let mut failure = BacktestFailure::new("p", FailureReason::NullGap, "m");
        failure.gaps.push(NullGap {
            series: String::from("asset"),
            id: String::from("A"),
            start: String::from("2023-01-31"),
            end: String::from("2023-02-03"),
            days: 1,
        });
        let outcome = BacktestOutcome::Failure(failure);
        let result = coverage::key_paths(&serde_json::to_value(&outcome).unwrap(), &[]);
        let record = coverage::key_paths(&to_protocol(&outcome, "extended"), &[]);
        let problems = coverage::problems(coverage::FAILURE_FIELDS, &result, &record);
        assert!(problems.is_empty(), "{}", problems.join("\n"));
        // A field the failure type gains is caught the same way.
        let mut added = result.clone();
        added.insert(String::from("probe"));
        assert_eq!(
            coverage::problems(coverage::FAILURE_FIELDS, &added, &record).len(),
            1
        );
    }

    #[test]
    fn a_result_field_nobody_decided_on_fails_the_key_set_test() {
        use std::collections::BTreeSet;
        let outcome = sample_outcome();
        let record = record_paths(&outcome);
        let mut added = result_paths(&outcome);
        added.insert(String::from("metrics.probe"));
        added.insert(String::from("rebalances[].probe"));
        let problems = coverage::problems(coverage::RESULT_FIELDS, &added, &record);
        assert_eq!(problems.len(), 2, "{problems:?}");
        assert!(problems[0].contains("metrics.probe") && problems[0].contains("RESULT_FIELDS"));
        // A renamed or removed field leaves a stale entry.
        let mut removed: BTreeSet<String> = result_paths(&outcome);
        assert!(removed.remove("metrics.mddRecoveryDays"));
        let problems = coverage::problems(coverage::RESULT_FIELDS, &removed, &record);
        assert!(
            problems
                .iter()
                .any(|p| p.contains("metrics.mddRecoveryDays") && p.contains("not in the sample"))
        );
        // A key the record gains that no result field accounts for, and a path the table claims but the record lacks.
        let mut wider = record.clone();
        wider.insert(String::from("probe"));
        let problems = coverage::problems(coverage::RESULT_FIELDS, &result_paths(&outcome), &wider);
        assert_eq!(
            problems,
            vec![String::from(
                "the record carries probe, which no result field accounts for"
            )]
        );
        let mut narrower = record;
        assert!(narrower.remove("mddRecoveryDays"));
        let problems =
            coverage::problems(coverage::RESULT_FIELDS, &result_paths(&outcome), &narrower);
        assert_eq!(
            problems,
            vec![String::from(
                "the table says the record carries mddRecoveryDays, but it does not"
            )]
        );
    }

    #[test]
    fn a_field_that_is_not_compared_needs_a_reason_and_a_field_is_listed_once() {
        let outcome = sample_outcome();
        let (result, record) = (result_paths(&outcome), record_paths(&outcome));
        let silent = [("status", coverage::Field::Skip("  "))];
        let problems = coverage::problems(&silent, &result, &record);
        assert!(
            problems
                .iter()
                .any(|p| p == "result field status is not compared and has no reason")
        );
        let twice = [
            ("status", coverage::Field::Same),
            ("status", coverage::Field::Same),
        ];
        let problems = coverage::problems(&twice, &result, &record);
        assert!(
            problems
                .iter()
                .any(|p| p == "result field status is listed twice")
        );
        // Every reason in the real table is a sentence, not a placeholder.
        for (path, field) in coverage::RESULT_FIELDS {
            if let coverage::Field::Skip(reason) = field {
                assert!(reason.len() > 20, "{path}: {reason}");
            }
        }
        for (path, field) in coverage::FAILURE_FIELDS {
            if let coverage::Field::Skip(reason) | coverage::Field::Shown(reason) = field {
                assert!(reason.len() > 20, "{path}: {reason}");
            }
        }
    }

    #[test]
    fn the_sample_result_carries_the_new_event_fields_and_the_recovery_days() {
        let outcome = sample_outcome();
        let record = to_protocol(&outcome, "extended");
        let event = &record["rebalances"][0];
        for key in [
            "dateIndex",
            "preWeights",
            "preCashWeight",
            "postWeights",
            "postCashWeight",
            "turnover",
            "preValue",
            "postValue",
        ] {
            assert!(event.get(key).is_some(), "{key}");
        }
        assert!(record.get("mddRecoveryDays").is_some());
        assert_eq!(record["rolling"]["3y"]["window"], 756);
        assert_eq!(record["rolling"]["5y"]["window"], 1260);
        assert!(event["realizedGainKrw"].is_number() && event["taxKrw"].is_number());
    }

    fn failure_json(id: &str) -> Value {
        json!({"status": "failure", "portfolioId": id, "reason": "empty_range", "message": "m", "gaps": []})
    }

    #[test]
    fn converting_results_needs_exactly_the_cases_of_the_matrix() {
        let cases = vec![json!({"id": "a", "record": "extended"})];
        let mut outcomes = Map::new();
        // A case without an outcome.
        assert!(
            convert_outcomes(&cases, &outcomes)
                .unwrap_err()
                .contains("case a")
        );
        outcomes.insert(String::from("a"), failure_json("p"));
        let records = convert_outcomes(&cases, &outcomes).unwrap();
        assert_eq!(records[0].1["reason"], "empty_range");
        // An outcome without a case.
        outcomes.insert(String::from("b"), failure_json("p"));
        assert!(
            convert_outcomes(&cases, &outcomes)
                .unwrap_err()
                .contains("b:")
        );
        // An outcome that does not read names its case.
        outcomes.remove("b");
        outcomes.insert(
            String::from("a"),
            json!({"status": "failure", "reason": "empty_range"}),
        );
        assert!(
            convert_outcomes(&cases, &outcomes)
                .unwrap_err()
                .contains("case a: the outcome does not read")
        );
    }
}
