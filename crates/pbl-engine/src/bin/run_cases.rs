//! Runs the shared case matrix through the Rust engine for cross-checking against the independent calculator.
//!
//! ```text
//! cargo run --release --locked -p pbl-engine --bin run_cases -- [--cases <path>] [--out <path>] [--data <path>] [--full]
//! cargo run --release --locked -p pbl-engine --bin run_cases -- --from-results <path> [--cases <path>] [--out <path>]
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
//! Defaults are relative to the workspace root: `data/verification/engine_cases.json`,
//! `data/verification/engine_output_rust.json`, `public/data/dataset.json`. The output is written atomically
//! (temporary file, then rename) with full double precision.
#![forbid(unsafe_code)]

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use pbl_engine::{
    BacktestFailure, BacktestOptions, BacktestOutcome, BacktestResult, DatasetError, FailureReason,
    PeriodReturn, Portfolio, PreparedDataset, RollingSeries, run_backtest,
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
    json!({ "dates": series.dates, "cagr": series.cagr, "volatility": series.volatility })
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

/// The record kind the case matrix assigns (`"record": "base" | "extended"`). The matrix builder
/// (`scripts/verify_engine.py --write-cases`) is the only place that classifies a case; this binary only reads it.
fn record_kind(case: &Value) -> Result<&'static str, String> {
    match case.get("record").and_then(Value::as_str) {
        Some("base") => Ok("base"),
        Some("extended") => Ok("extended"),
        other => Err(format!(
            "`record` must be \"base\" or \"extended\", got {other:?} (regenerate the matrix with scripts/verify_engine.py --write-cases)"
        )),
    }
}

/// The extra record of an `extended` case: executed events, the tax estimate and the warning codes (a set, so order and
/// wording are not compared).
fn extended_record(result: &BacktestResult) -> Value {
    let events: Vec<Value> = result
        .rebalances
        .iter()
        .map(|e| {
            json!({
                "date": e.date,
                "trigger": e.trigger,
                "decisionDate": e.decision_date,
                "trades": e.trades,
                "cost": e.cost,
                "tax": e.tax,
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
            if kind == "extended"
                && let (Value::Object(base), Value::Object(more)) =
                    (&mut out, extended_record(result))
            {
                base.extend(more);
            }
            out
        }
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
    let mutated: Result<PreparedDataset, DatasetError>;
    let prepared = match case.get("mutations").and_then(Value::as_array) {
        Some(mutations) if !mutations.is_empty() => {
            let mut copy = base.clone();
            for mutation in mutations {
                apply_mutation(&mut copy, mutation)?;
            }
            mutated = PreparedDataset::from_value(&copy);
            &mutated
        }
        _ => base_prepared,
    };
    Ok(match prepared {
        Ok(prepared) => run_backtest(prepared, &portfolio, &options),
        Err(error) => BacktestOutcome::Failure(error.into_failure(&portfolio.id)),
    })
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
        known.insert(id);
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
    let read = |path: &Path| -> Result<Value, String> {
        let text =
            fs::read_to_string(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
        serde_json::from_str(&text).map_err(|e| format!("{} is not JSON: {e}", path.display()))
    };
    let cases_doc = read(cases_path)?;
    let cases = cases_doc
        .get("cases")
        .and_then(Value::as_array)
        .ok_or("the case matrix has no `cases` list")?;
    let results_doc = read(results_path)?;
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
        assert_eq!(record_kind(&json!({"record": "base"})), Ok("base"));
        assert_eq!(record_kind(&json!({"record": "extended"})), Ok("extended"));
        // Options that used to imply an extended record no longer do: only the matrix says so.
        let unmarked = json!({"options": {"taxMode": "korea"}, "portfolio": {"bounds": {}}});
        assert!(record_kind(&unmarked).is_err());
        assert!(record_kind(&json!({"record": "full"})).is_err());
        assert!(record_kind(&json!({"record": 1})).is_err());
    }

    fn failure_json(id: &str) -> Value {
        json!({"status": "failure", "portfolioId": id, "reason": "empty_range", "message": "m", "gaps": []})
    }

    #[test]
    fn converting_results_needs_exactly_the_cases_of_the_matrix() {
        let cases = vec![json!({"id": "a", "record": "base"})];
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
