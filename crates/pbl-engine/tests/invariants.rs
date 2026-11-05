//! Money-accounting invariant suite over `vectors/invariants/cases.json`. The spec is vectors/invariants/invariants.md.
//! Each invariant below is numbered like the spec; a failure prints `INV-xx [case id] label: actual vs expected`.
//!
//! `cases.json` is read, never regenerated (README "재현"). Variants (`scale`, `future`, `trunc`, ...) are rebuilt here
//! from their definitions in invariants.md.

// The checks are index-heavy ports of the spec's formulas and some deliberately reject NaN (`!(x <= y)`).
#![allow(clippy::needless_range_loop, clippy::neg_cmp_op_on_partial_ord)]

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use pbl_engine::calendar::{day_number, month_number};
use pbl_engine::{
    BacktestOptions, BacktestOutcome, BacktestResult, Dataset, FailureReason, OrderedMap,
    Portfolio, PreparedDataset, RebalanceEvent, RebalanceRule, RebalanceTrigger, compare_backtests,
    run_backtest,
};
use serde_json::{Map, Value};

fn workspace_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/* ============================================================== suite */

#[derive(Debug, Clone)]
struct ExpectedFailure {
    invariant: String,
    case_id: String,
    label: String,
    note: String,
}

struct Case {
    id: String,
    dataset: String,
    portfolio: Portfolio,
    options: BacktestOptions,
    expect_failure: Option<String>,
}

struct Suite {
    datasets: BTreeMap<String, (Dataset, PreparedDataset)>,
    cases: Vec<Case>,
    expected_failures: Vec<ExpectedFailure>,
}

fn load_suite() -> Suite {
    let path = workspace_root().join("vectors/invariants/cases.json");
    let text =
        fs::read_to_string(&path).unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()));
    let raw: Value = serde_json::from_str(&text).expect("cases.json is JSON");
    let mut datasets = BTreeMap::new();
    for (id, value) in raw["datasets"].as_object().expect("datasets object") {
        let dataset: Dataset =
            serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("dataset {id}: {e}"));
        let prepared =
            PreparedDataset::from_dataset(&dataset).unwrap_or_else(|e| panic!("dataset {id}: {e}"));
        datasets.insert(id.clone(), (dataset, prepared));
    }
    let cases = raw["cases"]
        .as_array()
        .expect("cases array")
        .iter()
        .map(|c| Case {
            id: c["id"].as_str().expect("id").to_string(),
            dataset: c["dataset"].as_str().expect("dataset").to_string(),
            portfolio: serde_json::from_value(c["portfolio"].clone()).expect("portfolio"),
            options: serde_json::from_value(c["options"].clone()).expect("options"),
            expect_failure: c["expectFailure"].as_str().map(str::to_string),
        })
        .collect();
    let expected_failures = raw["expectedFailures"]
        .as_array()
        .expect("expectedFailures array")
        .iter()
        .map(|x| ExpectedFailure {
            invariant: x["invariant"].as_str().unwrap_or_default().to_string(),
            case_id: x["caseId"].as_str().unwrap_or_default().to_string(),
            label: x["label"].as_str().unwrap_or_default().to_string(),
            note: x["note"].as_str().unwrap_or_default().to_string(),
        })
        .collect();
    Suite {
        datasets,
        cases,
        expected_failures,
    }
}

/* ============================================================== checking toolkit */

struct Violation {
    label: String,
    text: String,
}

struct Reporter {
    items: Vec<Violation>,
    max_err: f64,
}

impl Reporter {
    fn new() -> Self {
        Reporter {
            items: Vec::new(),
            max_err: 0.0,
        }
    }

    fn fail(&mut self, text: String) {
        let label = match text.find(": ") {
            Some(at) => text[..at].to_string(),
            None => text.clone(),
        };
        self.items.push(Violation { label, text });
    }

    fn near(&mut self, label: &str, actual: f64, expected: f64, tol: f64) {
        let err = (actual - expected).abs() / 1.0f64.max(actual.abs()).max(expected.abs());
        if err.is_nan() || err > tol {
            self.fail(format!(
                "{label}: actual {actual}, expected {expected} (err {err:e} > {tol})"
            ));
        } else {
            self.max_err = self.max_err.max(err);
        }
    }

    fn that(&mut self, condition: bool, label: &str, detail: &str) {
        if !condition {
            self.fail(if detail.is_empty() {
                label.to_string()
            } else {
                format!("{label}: {detail}")
            });
        }
    }

    fn absent(&mut self, label: &str, value: f64, tol: f64) {
        self.near(label, value, 0.0, tol);
    }
}

struct Ctx<'a> {
    case: &'a Case,
    ds: &'a Dataset,
    prepared: &'a PreparedDataset,
    outcome: BacktestOutcome,
    /// `(fee + slippage) / 10000` and the tax rate as decimals.
    rate: f64,
    tax: f64,
    rule: RebalanceRule,
    /// Dataset index of the result start and end.
    s: usize,
    e: usize,
    row_of: HashMap<String, usize>,
    ds_index: HashMap<String, usize>,
    k: usize,
    n: usize,
}

impl Ctx<'_> {
    fn res(&self) -> &BacktestResult {
        self.outcome.ok().expect("applies only to successful cases")
    }

    fn ok(&self) -> bool {
        self.outcome.is_ok()
    }

    fn opts(&self) -> &BacktestOptions {
        &self.case.options
    }
}

fn build_ctx<'a>(case: &'a Case, suite: &'a Suite) -> Ctx<'a> {
    let (ds, prepared) = &suite.datasets[&case.dataset];
    let outcome = run_backtest(prepared, &case.portfolio, &case.options);
    let ds_index: HashMap<String, usize> = ds
        .dates
        .iter()
        .enumerate()
        .map(|(i, d)| (d.clone(), i))
        .collect();
    let (mut s, mut e, mut k, mut n) = (0, 0, 0, 0);
    let mut row_of = HashMap::new();
    if let Some(r) = outcome.ok() {
        s = ds_index[&r.start];
        e = ds_index[&r.end];
        k = r.asset_ids.len();
        n = r.dates.len();
        for (i, d) in r.dates.iter().enumerate() {
            row_of.insert(d.clone(), i);
        }
    }
    Ctx {
        case,
        ds,
        prepared,
        outcome,
        rate: (case.options.fee_bps + case.options.slippage_bps) / 10_000.0,
        tax: case.options.tax_rate_pct / 100.0,
        rule: case
            .portfolio
            .rebalance
            .clone()
            .unwrap_or_else(|| case.options.rebalance.clone()),
        s,
        e,
        row_of,
        ds_index,
        k,
        n,
    }
}

fn run_with(
    prepared: &PreparedDataset,
    portfolio: &Portfolio,
    options: &BacktestOptions,
) -> BacktestOutcome {
    run_backtest(prepared, portfolio, options)
}

fn with_options(ctx: &Ctx, patch: impl FnOnce(&mut BacktestOptions)) -> BacktestOutcome {
    let mut options = ctx.case.options.clone();
    patch(&mut options);
    run_with(ctx.prepared, &ctx.case.portfolio, &options)
}

fn month_of(date: &str) -> &str {
    &date[..7]
}

fn month_idx(date: &str) -> i64 {
    date[..4].parse::<i64>().expect("year") * 12 + date[5..7].parse::<i64>().expect("month") - 1
}

/* ------------------------------------------------------------------ helpers shared by invariants */

const REORDER_TOL: f64 = 1e-12;
const REORDER_ASSET_TOL: f64 = 1e-10;
const TOL: f64 = 1e-9;
/// A row that ends on target weights without a trade is within the engine's 1e-10 no-trade threshold.
const SCHEDULE_TOL: f64 = 2e-10;

fn is_flow_row(ctx: &Ctx, d: usize) -> bool {
    let dates = &ctx.res().dates;
    d >= 1
        && ctx.opts().monthly_contribution_usd > 0.0
        && month_of(&dates[d]) != month_of(&dates[d - 1])
}

/// Contribution in display units on row d, for runs that are not real.
fn flow_display(ctx: &Ctx, d: usize) -> f64 {
    let c = ctx.opts().monthly_contribution_usd;
    if ctx.opts().fx_mode != "fxApplied" {
        return c;
    }
    let fx = &ctx.ds.fx.usdkrw;
    c * fx[ctx.s + d].unwrap_or(f64::NAN) / fx[ctx.s].unwrap_or(f64::NAN)
}

fn first_funded_row(ctx: &Ctx) -> usize {
    if ctx.opts().initial_usd > 0.0 {
        return 0;
    }
    ctx.res().value.iter().position(|v| *v > 0.0).unwrap_or(0)
}

fn held_yield(ctx: &Ctx, id: &str, i: usize) -> f64 {
    let d = &ctx.ds.assets.get(id).expect("asset").distributions;
    d.i.iter()
        .position(|x| *x == i as f64)
        .map_or(0.0, |at| d.y[at])
}

fn asset_return(ctx: &Ctx, id: &str, i: usize) -> f64 {
    ctx.ds.assets.get(id).expect("asset").returns[i].unwrap_or(f64::NAN)
}

fn distributions_in_range(ctx: &Ctx) -> bool {
    for id in &ctx.res().asset_ids {
        let d = &ctx.ds.assets.get(id).expect("asset").distributions;
        for (j, index) in d.i.iter().enumerate() {
            if *index > ctx.s as f64 && *index <= ctx.e as f64 && d.y[j] != 0.0 {
                return true;
            }
        }
    }
    false
}

fn events_to_probe<'a>(ctx: &'a Ctx<'_>) -> Vec<&'a RebalanceEvent> {
    let Some(r) = ctx.outcome.ok() else {
        return Vec::new();
    };
    let events = &r.rebalances;
    if events.is_empty() {
        return Vec::new();
    }
    let picks: BTreeSet<usize> = [0, (events.len() - 1) / 2, events.len() - 1]
        .into_iter()
        .collect();
    picks.into_iter().map(|i| &events[i]).collect()
}

/// Rows at which INV-22 cuts the future: 60% of the range, and the day before the first, the middle and the last event.
fn future_cut_rows(ctx: &Ctx) -> Vec<usize> {
    let mut rows: BTreeSet<usize> = BTreeSet::new();
    rows.insert((0.6 * (ctx.n - 1) as f64).floor() as usize);
    for ev in events_to_probe(ctx) {
        rows.insert(ctx.row_of[&ev.date] - 1);
    }
    rows.into_iter().collect()
}

/// Rows at which INV-23 ends the run: 60% of the range, and the day of the first, the middle and the last event.
fn trunc_cut_rows(ctx: &Ctx) -> Vec<usize> {
    let mut rows: BTreeSet<usize> = BTreeSet::new();
    rows.insert((0.6 * (ctx.n - 1) as f64).floor() as usize);
    for ev in events_to_probe(ctx) {
        rows.insert(ctx.row_of[&ev.date]);
    }
    rows.into_iter().collect()
}

fn last_trading_day_of_month(ds: &Dataset, i: usize) -> bool {
    i + 1 < ds.dates.len() && month_of(&ds.dates[i + 1]) != month_of(&ds.dates[i])
}

fn first_trading_day_of_month(ds: &Dataset, i: usize) -> bool {
    i > 0 && month_of(&ds.dates[i - 1]) != month_of(&ds.dates[i])
}

/// Rows d in 1..n-1 on which a calendar or interval rule is allowed to trade (INV-04 and INV-30).
fn scheduled_rows(ctx: &Ctx) -> Vec<usize> {
    if !ctx.ok() {
        return Vec::new();
    }
    let r = ctx.res();
    let mut rows = Vec::new();
    for d in 1..ctx.n {
        let i = ctx.s + d;
        if !last_trading_day_of_month(ctx.ds, i) {
            continue;
        }
        let date = &ctx.ds.dates[i];
        match &ctx.rule {
            RebalanceRule::Calendar { period } => {
                let step = match period.as_str() {
                    "monthly" => 1,
                    "quarterly" => 3,
                    "semiannual" => 6,
                    _ => 12,
                };
                if month_number(date) % step == 0 {
                    rows.push(d);
                }
            }
            RebalanceRule::Interval { months } => {
                if (month_idx(date) - month_idx(&r.start)) % (*months as i64) == 0 {
                    rows.push(d);
                }
            }
            _ => return Vec::new(),
        }
    }
    rows
}

fn is_band_or_composite(rule: &RebalanceRule) -> bool {
    matches!(
        rule,
        RebalanceRule::Band { .. } | RebalanceRule::Composite { .. }
    )
}

fn rule_policy_and_band(rule: &RebalanceRule) -> Option<(&str, f64)> {
    match rule {
        RebalanceRule::Band { band_pct, policy }
        | RebalanceRule::Composite { band_pct, policy } => Some((policy.as_str(), *band_pct)),
        _ => None,
    }
}

/// Rows d in 1..n-1 on which a composite rule restores everything: the first trading day of January or July.
fn restore_rows(ctx: &Ctx) -> Vec<usize> {
    if !ctx.ok() || !matches!(ctx.rule, RebalanceRule::Composite { .. }) {
        return Vec::new();
    }
    (1..ctx.n)
        .filter(|d| {
            let i = ctx.s + d;
            let month = month_number(&ctx.ds.dates[i]);
            first_trading_day_of_month(ctx.ds, i) && (month == 1 || month == 7)
        })
        .collect()
}

/// Rows d in 1..n-1 whose close a band or composite rule judges.
fn decision_rows(ctx: &Ctx) -> Vec<usize> {
    if !ctx.ok() || !is_band_or_composite(&ctx.rule) {
        return Vec::new();
    }
    let band = matches!(ctx.rule, RebalanceRule::Band { .. });
    (1..ctx.n)
        .filter(|d| band || last_trading_day_of_month(ctx.ds, ctx.s + d))
        .collect()
}

/// The asset indices whose closing weight on row d is more than the band away from the target (INV-05's set B).
fn breached_at(ctx: &Ctx, d: usize) -> Vec<usize> {
    let Some((_, band_pct)) = rule_policy_and_band(&ctx.rule) else {
        return Vec::new();
    };
    let r = ctx.res();
    let band = band_pct / 100.0;
    (0..ctx.k)
        .filter(|&a| (r.weights[d * ctx.k + a] - r.target_weights[a]).abs() > band)
        .collect()
}

fn required_event_rows(ctx: &Ctx) -> Vec<usize> {
    decision_rows(ctx)
        .into_iter()
        .filter(|&d| d + 1 < ctx.n && !breached_at(ctx, d).is_empty())
        .collect()
}

fn is_fixed_schedule(ctx: &Ctx) -> bool {
    matches!(
        ctx.rule,
        RebalanceRule::None | RebalanceRule::Calendar { .. } | RebalanceRule::Interval { .. }
    )
}

/* ------------------------------------------------------------------ structural comparison */

fn plain<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("serialises")
}

/// Lists differences between two plain values; numbers within `tol` (relative to max(1,|a|,|b|)) are equal.
fn diff_values(
    a: &Value,
    b: &Value,
    tol: f64,
    path: &str,
    out: &mut Vec<String>,
    skip: &HashSet<&str>,
    seen: &mut f64,
) {
    if out.len() >= 5 {
        return;
    }
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (x.as_f64().expect("finite"), y.as_f64().expect("finite"));
            if x == y {
                return;
            }
            let err = (x - y).abs() / 1.0f64.max(x.abs()).max(y.abs());
            if err.is_nan() || err > tol {
                out.push(format!("{path}: {x} vs {y} (err {err:e})"));
            } else {
                *seen = seen.max(err);
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                out.push(format!("{path}: length {} vs {}", x.len(), y.len()));
                return;
            }
            for i in 0..x.len() {
                if out.len() >= 5 {
                    break;
                }
                diff_values(&x[i], &y[i], tol, &format!("{path}[{i}]"), out, skip, seen);
            }
        }
        (Value::Object(x), Value::Object(y)) => {
            let mut keys: Vec<&String> = x.keys().collect();
            for key in y.keys() {
                if !x.contains_key(key) {
                    keys.push(key);
                }
            }
            for key in keys {
                if skip.contains(key.as_str()) {
                    continue;
                }
                let (left, right) = (
                    x.get(key).unwrap_or(&Value::Null),
                    y.get(key).unwrap_or(&Value::Null),
                );
                diff_values(left, right, tol, &format!("{path}.{key}"), out, skip, seen);
            }
        }
        _ => {
            if a != b {
                out.push(format!("{path}: {a} vs {b}"));
            }
        }
    }
}

fn same_results(
    rep: &mut Reporter,
    label: &str,
    a: &BacktestOutcome,
    b: &BacktestOutcome,
    tol: f64,
    skip: &[&str],
) {
    if a.is_ok() != b.is_ok() {
        rep.that(
            false,
            &format!("{label}: status"),
            &format!("{} vs {}", a.is_ok(), b.is_ok()),
        );
        return;
    }
    let mut out = Vec::new();
    let mut seen = 0.0;
    let skip: HashSet<&str> = skip.iter().copied().collect();
    diff_values(&plain(a), &plain(b), tol, label, &mut out, &skip, &mut seen);
    for line in out {
        rep.that(false, &line, "");
    }
    rep.max_err = rep.max_err.max(seen);
}

fn same_ok_results(
    rep: &mut Reporter,
    label: &str,
    a: &BacktestResult,
    b: &BacktestResult,
    tol: f64,
    skip: &[&str],
) {
    let (a, b) = (
        BacktestOutcome::Ok(Box::new(a.clone())),
        BacktestOutcome::Ok(Box::new(b.clone())),
    );
    same_results(rep, label, &a, &b, tol, skip);
}

fn div_field(value: &mut Value, divisor: f64) {
    match value {
        Value::Array(items) => items.iter_mut().for_each(|v| div_field(v, divisor)),
        Value::Number(n) => *value = serde_json::json!(n.as_f64().expect("finite") / divisor),
        _ => {}
    }
}

/// Everything in `result` as plain data with the money fields divided by `divisor`. Used by the scale invariant.
fn scaled(result: &BacktestResult, divisor: f64) -> Value {
    let mut copy = plain(result);
    for key in [
        "value",
        "finalValue",
        "invested",
        "totalCost",
        "totalTax",
        "contributionCash",
    ] {
        div_field(&mut copy[key], divisor);
    }
    if let Some(map) = copy["contributionUsd"].as_object_mut() {
        for value in map.values_mut() {
            div_field(value, divisor);
        }
    }
    if let Some(events) = copy["rebalances"].as_array_mut() {
        for event in events {
            for key in ["trades", "turnover", "cost", "tax", "preValue", "postValue"] {
                div_field(&mut event[key], divisor);
            }
        }
    }
    copy
}

/// A prefix check that must be exact: the same arithmetic ran on the same inputs.
fn prefix_diffs(
    rep: &mut Reporter,
    future: bool,
    base: &BacktestResult,
    other: &BacktestResult,
    cut_row: usize,
    cut_index: usize,
    ds: &Dataset,
) {
    let k = base.asset_ids.len();
    let fields: [(&str, &[f64], &[f64]); 5] = [
        ("value", &base.value[..=cut_row], &other.value[..=cut_row]),
        ("twr", &base.twr[..=cut_row], &other.twr[..=cut_row]),
        (
            "dailyReturns",
            &base.daily_returns[..=cut_row],
            &other.daily_returns[..=cut_row],
        ),
        (
            "cashWeight",
            &base.cash_weight[..=cut_row],
            &other.cash_weight[..=cut_row],
        ),
        (
            "weights",
            &base.weights[..(cut_row + 1) * k],
            &other.weights[..(cut_row + 1) * k],
        ),
    ];
    for (name, a, b) in fields {
        let at = a.iter().zip(b).position(|(x, y)| x != y);
        rep.that(
            at.is_none(),
            &format!("prefix {name}"),
            &format!("first difference at row {at:?}"),
        );
    }
    let known = |r: &BacktestResult| -> Value {
        plain(
            &r.rebalances
                .iter()
                .filter(|ev| ev.date_index <= cut_index)
                .collect::<Vec<_>>(),
        )
    };
    let mut event_diffs = Vec::new();
    let mut seen = 0.0;
    diff_values(
        &known(base),
        &known(other),
        0.0,
        "events",
        &mut event_diffs,
        &HashSet::new(),
        &mut seen,
    );
    rep.that(
        event_diffs.is_empty(),
        "prefix rebalance events up to the cut",
        event_diffs.first().map_or("", String::as_str),
    );
    if !future {
        rep.that(
            other.rebalances.iter().all(|ev| ev.date_index <= cut_index),
            "a truncated run has no event after its end",
            "",
        );
        return;
    }
    let next = |r: &BacktestResult| -> Vec<(String, RebalanceTrigger, Option<String>)> {
        r.rebalances
            .iter()
            .filter(|ev| ev.date_index == cut_index + 1)
            .map(|ev| (ev.date.clone(), ev.trigger, ev.decision_date.clone()))
            .collect()
    };
    rep.that(
        next(base) == next(other),
        &format!(
            "events on {} (decided on the cut close)",
            ds.dates[cut_index + 1]
        ),
        "",
    );
}

/// A variant that must succeed. A failure of a variant the base survived is itself a violation.
fn variant(
    ctx: &Ctx,
    rep: &mut Reporter,
    label: &str,
    patch: impl FnOnce(&mut BacktestOptions),
    skip_reasons: &[FailureReason],
) -> Option<BacktestResult> {
    match with_options(ctx, patch) {
        BacktestOutcome::Ok(result) => Some(*result),
        BacktestOutcome::Failure(failure) => {
            if !skip_reasons.contains(&failure.reason) {
                rep.that(
                    false,
                    &format!("{label}: variant failed"),
                    &format!("{} {}", failure.reason.as_str(), failure.message),
                );
            }
            None
        }
    }
}

/// INV-24 helper: `result` as plain data with every per-asset column in the order of `ids` and the reliability
/// segments sorted by (asset id, first used day).
fn aligned_to(result: &BacktestResult, ids: &[String]) -> Value {
    let k = result.asset_ids.len();
    let column: Vec<usize> = ids
        .iter()
        .map(|id| {
            result
                .asset_ids
                .iter()
                .position(|x| x == id)
                .expect("same asset set")
        })
        .collect();
    let reorder = |x: &[f64]| -> Vec<f64> { column.iter().map(|&c| x[c]).collect() };
    let mut copy = result.clone();
    copy.asset_ids = ids.to_vec();
    copy.target_weights = reorder(&result.target_weights);
    let mut weights = Vec::with_capacity(result.weights.len());
    for d in 0..result.dates.len() {
        for &c in &column {
            weights.push(result.weights[d * k + c]);
        }
    }
    copy.weights = weights;
    for event in &mut copy.rebalances {
        event.pre_weights = reorder(&event.pre_weights);
        event.post_weights = reorder(&event.post_weights);
        event.trades = reorder(&event.trades);
    }
    let corr_column: Vec<usize> = ids
        .iter()
        .map(|id| {
            result
                .correlation
                .asset_ids
                .iter()
                .position(|x| x == id)
                .expect("asset")
        })
        .collect();
    copy.correlation.matrix = corr_column
        .iter()
        .map(|&i| {
            corr_column
                .iter()
                .map(|&j| result.correlation.matrix[i][j])
                .collect()
        })
        .collect();
    copy.correlation.asset_ids = ids.to_vec();
    copy.reliability
        .segments
        .sort_by(|x, y| (&x.asset_id, &x.used_start).cmp(&(&y.asset_id, &y.used_start)));
    plain(&copy)
}

fn per_asset_part(x: &Value) -> Value {
    let events: Vec<Value> = x["rebalances"]
        .as_array()
        .expect("events")
        .iter()
        .map(|ev| serde_json::json!({ "preWeights": ev["preWeights"], "postWeights": ev["postWeights"], "trades": ev["trades"] }))
        .collect();
    serde_json::json!({
        "targetWeights": x["targetWeights"], "weights": x["weights"], "contributionUsd": x["contributionUsd"],
        "matrix": x["correlation"]["matrix"], "events": events
    })
}

/* ============================================================== the invariants */

type Applies = fn(&Ctx) -> bool;
type Check = fn(&Ctx, &mut Reporter);

struct Invariant {
    id: &'static str,
    applies: Applies,
    check: Check,
}

fn ok_only(ctx: &Ctx) -> bool {
    ctx.ok()
}
fn initial_positive(ctx: &Ctx) -> bool {
    ctx.opts().initial_usd > 0.0
}
fn not_real(ctx: &Ctx) -> bool {
    !ctx.opts().real
}
fn always(_: &Ctx) -> bool {
    true
}

fn inv01(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let pnl: f64 = r.contribution_usd.iter().map(|(_, v)| *v).sum::<f64>() + r.contribution_cash;
    rep.near(
        "finalValue",
        r.final_value,
        r.invested - r.total_cost - r.total_tax + pnl,
        TOL,
    );
}

fn inv02(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let event_cost: f64 = r.rebalances.iter().map(|ev| ev.cost).sum();
    let event_tax: f64 = r.rebalances.iter().map(|ev| ev.tax).sum();
    rep.near(
        "totalCost",
        r.total_cost,
        (ctx.rate / (1.0 + ctx.rate)) * r.invested + event_cost,
        TOL,
    );
    rep.near("totalTax", r.total_tax, event_tax, TOL);
    rep.that(
        r.total_cost >= 0.0 && r.total_tax >= 0.0,
        "totalCost and totalTax are not negative",
        &format!("{}, {}", r.total_cost, r.total_tax),
    );
    if ctx.rate == 0.0 {
        rep.absent("totalCost with c = 0", r.total_cost, 1e-12);
    }
    if ctx.tax == 0.0 {
        rep.that(
            r.total_tax == 0.0,
            "totalTax with taxRatePct = 0 is exactly 0",
            &r.total_tax.to_string(),
        );
    }
}

fn has_events(ctx: &Ctx) -> bool {
    ctx.outcome.ok().is_some_and(|r| !r.rebalances.is_empty())
}

fn inv03(ctx: &Ctx, rep: &mut Reporter) {
    for ev in &ctx.res().rebalances {
        let at = format!("event {}", ev.date);
        rep.near(
            &format!("{at} postValue"),
            ev.post_value,
            ev.pre_value - ev.cost - ev.tax,
            TOL,
        );
        let turnover: f64 = ev.trades.iter().map(|t| t.abs()).sum();
        rep.near(&format!("{at} turnover"), ev.turnover, turnover, TOL);
        rep.near(&format!("{at} cost"), ev.cost, ctx.rate * ev.turnover, TOL);
        rep.near(
            &format!("{at} sum(trades)"),
            ev.trades.iter().sum(),
            ev.pre_cash_weight * ev.pre_value - ev.cost - ev.tax,
            TOL,
        );
        let sold: f64 = ev
            .trades
            .iter()
            .map(|t| if *t < 0.0 { -t } else { 0.0 })
            .sum();
        rep.that(
            ev.tax >= 0.0,
            &format!("{at} tax is not negative"),
            &ev.tax.to_string(),
        );
        rep.that(
            ev.tax <= ctx.tax * sold + 1e-10 * 1.0f64.max(ev.pre_value),
            &format!("{at} tax <= t * sold"),
            &format!("{} vs {}", ev.tax, ctx.tax * sold),
        );
        rep.that(
            ev.cost >= 0.0,
            &format!("{at} cost is not negative"),
            &ev.cost.to_string(),
        );
        rep.that(
            ev.turnover > 1e-12 * ev.pre_value,
            &format!("{at} is a real trade"),
            &format!("turnover {}", ev.turnover),
        );
        if ctx.rate == 0.0 && ctx.tax == 0.0 {
            rep.near(
                &format!("{at} value kept with no cost, no tax"),
                ev.post_value,
                ev.pre_value,
                1e-12,
            );
        }
        if ctx.tax == 0.0 {
            rep.that(
                ev.tax == 0.0,
                &format!("{at} tax is 0 with taxRatePct = 0"),
                &ev.tax.to_string(),
            );
        }
        rep.near(
            &format!("{at} sum(preWeights) + preCashWeight"),
            ev.pre_weights.iter().sum::<f64>() + ev.pre_cash_weight,
            1.0,
            1e-11,
        );
    }
}

fn inv04(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let ds = ctx.ds;
    rep.that(
        r.rebalance_rule == ctx.rule,
        "result rule is the override or the option rule",
        "",
    );
    rep.that(
        r.trade_count == r.rebalances.len(),
        "tradeCount = number of events",
        &format!("{} vs {}", r.trade_count, r.rebalances.len()),
    );
    if matches!(ctx.rule, RebalanceRule::None) {
        rep.that(r.rebalances.is_empty(), "rule none has no events", "");
    }
    let mut previous: i64 = -1;
    for ev in &r.rebalances {
        let at = format!("event {}", ev.date);
        let i = ctx.ds_index.get(&ev.date).copied();
        rep.that(i == Some(ev.date_index), &format!("{at} dateIndex"), "");
        rep.that(
            ev.date_index > ctx.s && ev.date_index <= ctx.e,
            &format!("{at} inside (start, end]"),
            "",
        );
        rep.that(
            ev.date_index as i64 > previous,
            &format!("{at} strictly increasing"),
            "",
        );
        previous = ev.date_index as i64;
        let i0 = ev.date_index;
        let last_of_month =
            i0 + 1 < ds.dates.len() && month_of(&ds.dates[i0 + 1]) != month_of(&ds.dates[i0]);
        let first_of_month = month_of(&ds.dates[i0 - 1]) != month_of(&ds.dates[i0]);
        let prev_day = &ds.dates[i0 - 1];
        match &ctx.rule {
            RebalanceRule::Calendar { period } => {
                let step = match period.as_str() {
                    "monthly" => 1,
                    "quarterly" => 3,
                    "semiannual" => 6,
                    _ => 12,
                };
                rep.that(
                    ev.trigger == RebalanceTrigger::Calendar && ev.decision_date.is_none(),
                    &format!("{at} calendar trigger"),
                    "",
                );
                rep.that(
                    last_of_month && month_number(&ev.date) % step == 0,
                    &format!("{at} last trading day of a period month"),
                    "",
                );
            }
            RebalanceRule::Interval { months } => {
                rep.that(
                    ev.trigger == RebalanceTrigger::Interval && ev.decision_date.is_none(),
                    &format!("{at} interval trigger"),
                    "",
                );
                let every = *months as i64;
                rep.that(
                    last_of_month && (month_idx(&ev.date) - month_idx(&r.start)) % every == 0,
                    &format!(
                        "{at} last trading day, a multiple of {every} months from the start month"
                    ),
                    "",
                );
            }
            RebalanceRule::Band { .. } => {
                rep.that(
                    ev.trigger == RebalanceTrigger::Band
                        && ev.decision_date.as_deref() == Some(prev_day.as_str()),
                    &format!("{at} band: decided on the previous trading day"),
                    &format!("decision {:?}", ev.decision_date),
                );
            }
            RebalanceRule::Composite { .. } => {
                if ev.trigger == RebalanceTrigger::CompositeBand {
                    rep.that(
                        ev.decision_date.as_deref() == Some(prev_day.as_str())
                            && month_of(prev_day) != month_of(&ev.date),
                        &format!("{at} composite_band: decided on a month-end close"),
                        &format!("decision {:?}", ev.decision_date),
                    );
                    let month = month_number(&ev.date);
                    rep.that(
                        !(first_of_month && (month == 1 || month == 7)),
                        &format!("{at} a restore day is a composite_restore"),
                        "",
                    );
                } else {
                    let month = month_number(&ev.date);
                    rep.that(
                        ev.trigger == RebalanceTrigger::CompositeRestore
                            && first_of_month
                            && (month == 1 || month == 7),
                        &format!(
                            "{at} composite_restore on the first trading day of January or July"
                        ),
                        "",
                    );
                    rep.that(
                        ev.decision_date.is_none()
                            || ev.decision_date.as_deref() == Some(prev_day.as_str()),
                        &format!("{at} restore decisionDate"),
                        "",
                    );
                }
            }
            _ => {}
        }
    }
}

fn inv05(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let k = ctx.k;
    for ev in &r.rebalances {
        let at = format!("event {}", ev.date);
        for a in 0..k {
            let position = ev.pre_weights[a] * ev.pre_value + ev.trades[a];
            rep.near(
                &format!("{at} position {} / postValue", r.asset_ids[a]),
                position / ev.post_value,
                ev.post_weights[a],
                1e-10,
            );
        }
        rep.near(
            &format!("{at} sum(postWeights)"),
            ev.post_weights.iter().sum(),
            1.0,
            1e-11,
        );
        rep.that(
            ev.post_cash_weight == 0.0,
            &format!("{at} postCashWeight is 0"),
            "",
        );
        let row = ctx.row_of[&ev.date];
        for a in 0..k {
            rep.near(
                &format!("{at} weights row {}", r.asset_ids[a]),
                r.weights[row * k + a],
                ev.post_weights[a],
                1e-10,
            );
        }
        rep.that(
            r.cash_weight[row] == 0.0,
            &format!("{at} cash weight row is 0 after the sweep"),
            &r.cash_weight[row].to_string(),
        );
        let policy_full = match ev.trigger {
            RebalanceTrigger::Band | RebalanceTrigger::CompositeBand => {
                rule_policy_and_band(&ctx.rule).is_some_and(|(p, _)| p == "full")
            }
            _ => true,
        };
        let mut expected = r.target_weights.clone();
        if !policy_full && let Some((_, band_pct)) = rule_policy_and_band(&ctx.rule) {
            let band = band_pct / 100.0;
            let decision_row = ctx.row_of[ev
                .decision_date
                .as_ref()
                .expect("a partial event has a decision date")];
            let breached: Vec<bool> = (0..k)
                .map(|a| (r.weights[decision_row * k + a] - r.target_weights[a]).abs() > band)
                .collect();
            let count = breached.iter().filter(|b| **b).count();
            if count > 0 && count < k {
                let target_breached: f64 = (0..k)
                    .filter(|&a| breached[a])
                    .map(|a| r.target_weights[a])
                    .sum();
                let held_other: f64 = (0..k)
                    .filter(|&a| !breached[a])
                    .map(|a| ev.pre_weights[a])
                    .sum();
                let target_other: f64 = (0..k)
                    .filter(|&a| !breached[a])
                    .map(|a| r.target_weights[a])
                    .sum();
                expected = (0..k)
                    .map(|a| {
                        if breached[a] {
                            r.target_weights[a]
                        } else if held_other > 0.0 {
                            ev.pre_weights[a] / held_other * (1.0 - target_breached)
                        } else {
                            r.target_weights[a] / target_other * (1.0 - target_breached)
                        }
                    })
                    .collect();
            }
        }
        for a in 0..k {
            rep.near(
                &format!("{at} postWeights {} vs rule", r.asset_ids[a]),
                ev.post_weights[a],
                expected[a],
                1e-10,
            );
        }
    }
}

fn inv06(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let k = ctx.k;
    let mut negative: Option<usize> = None;
    let mut bad_sum: Option<usize> = None;
    for d in 0..ctx.n {
        let mut sum = r.cash_weight[d];
        for a in 0..k {
            let w = r.weights[d * k + a];
            sum += w;
            if w < -1e-12 && negative.is_none() {
                negative = Some(d);
            }
        }
        if !((sum - 1.0).abs() <= 1e-11) && bad_sum.is_none() {
            bad_sum = Some(d);
        }
        if ctx.opts().reinvest_distributions && r.cash_weight[d] != 0.0 {
            rep.that(
                false,
                &format!("cash weight row {d} is 0 with reinvestment on"),
                &r.cash_weight[d].to_string(),
            );
        }
        if !(r.value[d] >= 0.0) || !r.value[d].is_finite() {
            rep.that(
                false,
                &format!("value row {d} finite and >= 0"),
                &r.value[d].to_string(),
            );
        }
    }
    rep.that(
        negative.is_none(),
        "asset weights are not negative",
        &format!("row {negative:?}"),
    );
    rep.that(
        bad_sum.is_none(),
        "weights + cash sum to 1",
        &format!("row {bad_sum:?}"),
    );
}

fn inv07_applies(ctx: &Ctx) -> bool {
    ctx.ok() && matches!(ctx.rule, RebalanceRule::None) && !ctx.opts().real
}

fn inv07(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let k = ctx.k;
    let o = ctx.opts();
    let fx_on = o.fx_mode == "fxApplied";
    let fx = &ctx.ds.fx.usdkrw;
    let target = &r.target_weights;
    let mut h: Vec<f64> = target
        .iter()
        .map(|t| t * o.initial_usd / (1.0 + ctx.rate))
        .collect();
    let mut cash = 0.0;
    let mut cash_pnl = 0.0;
    let mut invested = o.initial_usd;
    let mut pnl = vec![0.0; k];
    rep.near(
        "value[0]",
        r.value[0],
        o.initial_usd / (1.0 + ctx.rate),
        TOL,
    );
    for d in 1..ctx.n {
        let i = ctx.s + d;
        // Under fxApplied every position and the cash held back from reinvestment move with the exchange rate.
        let rho = if fx_on {
            fx[i].unwrap_or(f64::NAN) / fx[i - 1].unwrap_or(f64::NAN)
        } else {
            1.0
        };
        for a in 0..k {
            let ret = asset_return(ctx, &r.asset_ids[a], i);
            let gain = h[a] * (ret * rho + (rho - 1.0));
            pnl[a] += gain;
            h[a] += gain;
        }
        let cash_gain = cash * (rho - 1.0);
        cash_pnl += cash_gain;
        cash += cash_gain;
        if !o.reinvest_distributions {
            for a in 0..k {
                let y = held_yield(ctx, &r.asset_ids[a], i);
                if y == 0.0 {
                    continue;
                }
                let paid = h[a] * y / (1.0 + y);
                h[a] -= paid;
                cash += paid;
            }
        }
        if is_flow_row(ctx, d) {
            let flow = flow_display(ctx, d);
            let net = flow / (1.0 + ctx.rate);
            for a in 0..k {
                h[a] += target[a] * net;
            }
            invested += flow;
        }
        rep.near(
            &format!("value[{d}]"),
            r.value[d],
            h.iter().sum::<f64>() + cash,
            TOL,
        );
    }
    rep.near("invested", r.invested, invested, TOL);
    rep.near(
        "totalCost",
        r.total_cost,
        ctx.rate / (1.0 + ctx.rate) * invested,
        TOL,
    );
    rep.absent("totalTax", r.total_tax, 1e-12);
    rep.near("contributionCash", r.contribution_cash, cash_pnl, TOL);
    for a in 0..k {
        rep.near(
            &format!("contributionUsd {}", r.asset_ids[a]),
            *r.contribution_usd.get(&r.asset_ids[a]).expect("asset"),
            pnl[a],
            TOL,
        );
    }
}

fn inv08(ctx: &Ctx, rep: &mut Reporter) {
    let mut expected = ctx.opts().initial_usd;
    for d in 1..ctx.n {
        if is_flow_row(ctx, d) {
            expected += flow_display(ctx, d);
        }
    }
    rep.near("invested", ctx.res().invested, expected, TOL);
}

fn inv09(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let funded = first_funded_row(ctx);
    let mut cost_on_day: HashMap<usize, f64> = HashMap::new();
    for ev in &r.rebalances {
        cost_on_day.insert(ctx.row_of[&ev.date], ev.cost + ev.tax);
    }
    for d in funded + 1..ctx.n {
        let flow = is_flow_row(ctx, d);
        if flow && ctx.opts().real {
            continue;
        }
        let previous = r.value[d - 1];
        let value = r.value[d];
        let expected = if !flow {
            value / previous - 1.0
        } else {
            let f = flow_display(ctx, d);
            let k = f * ctx.rate / (1.0 + ctx.rate) + cost_on_day.get(&d).copied().unwrap_or(0.0);
            let pre = value + k - f;
            (pre / previous) * (value / (pre + f)) - 1.0
        };
        rep.near(
            &format!("dailyReturns[{d}]"),
            r.daily_returns[d],
            expected,
            1e-11,
        );
    }
    for d in 0..=funded {
        rep.that(
            r.daily_returns[d] == 0.0,
            &format!("dailyReturns[{d}] is 0 up to the first funded row"),
            &r.daily_returns[d].to_string(),
        );
    }
}

fn inv10(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let funded = first_funded_row(ctx);
    rep.near("twr[0]", r.twr[0], 1.0 / (1.0 + ctx.rate), 1e-14);
    for d in 1..ctx.n {
        let expected = if d <= funded {
            r.twr[0]
        } else {
            r.twr[d - 1] * (1.0 + r.daily_returns[d])
        };
        rep.near(&format!("twr[{d}]"), r.twr[d], expected, 1e-13);
    }
    rep.that(
        r.metrics.twr_end == r.twr[ctx.n - 1],
        "metrics.twrEnd is the last twr",
        &format!("{} vs {}", r.metrics.twr_end, r.twr[ctx.n - 1]),
    );
}

fn inv11_applies(ctx: &Ctx) -> bool {
    ctx.ok() && initial_positive(ctx) && ctx.opts().monthly_contribution_usd == 0.0
}

fn inv11(ctx: &Ctx, rep: &mut Reporter) {
    rep.near(
        "twrEnd",
        ctx.res().metrics.twr_end,
        ctx.res().final_value / ctx.opts().initial_usd,
        TOL,
    );
}

fn inv12_applies(ctx: &Ctx) -> bool {
    ctx.outcome
        .ok()
        .is_some_and(|r| !ctx.opts().real && r.metrics.mwr.is_some_and(|m| m > -0.999_999))
}

fn inv12(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let m = r.metrics.mwr.expect("applies");
    let end_day = day_number(&r.end) as f64;
    let mut sum = if ctx.opts().initial_usd > 0.0 {
        ctx.opts().initial_usd * (1.0 + m).powf((end_day - day_number(&r.start) as f64) / 365.0)
    } else {
        0.0
    };
    for d in 1..ctx.n {
        if is_flow_row(ctx, d) {
            sum += flow_display(ctx, d)
                * (1.0 + m).powf((end_day - day_number(&r.dates[d]) as f64) / 365.0);
        }
    }
    rep.near("sum of grown flows vs finalValue", sum, r.final_value, 1e-9);
}

fn inv13_applies(ctx: &Ctx) -> bool {
    ctx.ok() && initial_positive(ctx)
}

fn inv13(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let days = (day_number(&r.end) - day_number(&r.start)) as f64;
    rep.near(
        "cagr",
        r.metrics.cagr,
        r.metrics.twr_end.powf(365.25 / days) - 1.0,
        1e-9,
    );
    let returns = &r.daily_returns[1..];
    if returns.len() < 2 {
        rep.that(
            r.metrics.volatility.is_none(),
            "volatility is null with fewer than two returns",
            "",
        );
    } else {
        let mean = returns.iter().sum::<f64>() / returns.len() as f64;
        let variance = returns.iter().map(|b| (b - mean) * (b - mean)).sum::<f64>()
            / (returns.len() - 1) as f64;
        rep.near(
            "volatility",
            r.metrics.volatility.unwrap_or(f64::NAN),
            variance.sqrt() * 252.0f64.sqrt(),
            1e-9,
        );
    }
    let mut peak = r.twr[0];
    let mut mdd = 0.0f64;
    for d in 0..ctx.n {
        peak = peak.max(r.twr[d]);
        let dd = r.twr[d] / peak - 1.0;
        rep.near(&format!("drawdown[{d}]"), r.drawdown[d], dd, 1e-12);
        mdd = mdd.min(dd);
    }
    rep.near("mdd", r.metrics.mdd, mdd, 1e-12);
}

fn inv14(ctx: &Ctx, rep: &mut Reporter) {
    let factor = 7.0;
    let o = ctx.opts();
    let Some(big) = variant(
        ctx,
        rep,
        "x7",
        |o2| {
            o2.initial_usd = o.initial_usd * factor;
            o2.monthly_contribution_usd = o.monthly_contribution_usd * factor;
        },
        &[],
    ) else {
        return;
    };
    let mut out = Vec::new();
    let mut seen = 0.0;
    diff_values(
        &scaled(ctx.res(), 1.0),
        &scaled(&big, factor),
        1e-10,
        "result",
        &mut out,
        &HashSet::from(["warnings"]),
        &mut seen,
    );
    for line in out {
        rep.that(false, &line, "");
    }
    rep.max_err = rep.max_err.max(seen);
}

fn inv15_applies(ctx: &Ctx) -> bool {
    ctx.ok() && ctx.opts().slippage_bps > 0.0
}

fn inv15(ctx: &Ctx, rep: &mut Reporter) {
    let o = ctx.opts();
    let total = o.fee_bps + o.slippage_bps;
    let a = variant(
        ctx,
        rep,
        "fee only",
        |x| {
            x.fee_bps = total;
            x.slippage_bps = 0.0;
        },
        &[],
    );
    let b = variant(
        ctx,
        rep,
        "slippage only",
        |x| {
            x.fee_bps = 0.0;
            x.slippage_bps = total;
        },
        &[],
    );
    if let Some(a) = a {
        same_ok_results(rep, "fee-only vs base", ctx.res(), &a, 1e-12, &[]);
    }
    if let Some(b) = b {
        same_ok_results(rep, "slippage-only vs base", ctx.res(), &b, 1e-12, &[]);
    }
}

fn inv16_applies(ctx: &Ctx) -> bool {
    ctx.ok() && is_fixed_schedule(ctx) && ctx.rate > 0.0
}

fn inv16(ctx: &Ctx, rep: &mut Reporter) {
    let o = ctx.opts();
    let zero = variant(
        ctx,
        rep,
        "c=0",
        |x| {
            x.fee_bps = 0.0;
            x.slippage_bps = 0.0;
        },
        &[],
    );
    let high = variant(ctx, rep, "c+25bps", |x| x.fee_bps = o.fee_bps + 25.0, &[]);
    let fv = ctx.res().final_value;
    let none = matches!(ctx.rule, RebalanceRule::None);
    if let Some(zero) = &zero {
        rep.that(
            zero.final_value > fv,
            "finalValue with c = 0 exceeds finalValue with c > 0",
            &format!("{} vs {fv}", zero.final_value),
        );
        if none {
            rep.near(
                "rule none: finalValue * (1 + c) = finalValue(c = 0)",
                fv * (1.0 + ctx.rate),
                zero.final_value,
                TOL,
            );
        }
    }
    if let Some(high) = &high {
        rep.that(
            high.final_value < fv,
            "finalValue falls when fee rises by 25 bps",
            &format!("{} vs {fv}", high.final_value),
        );
        if let (Some(zero), true) = (&zero, none) {
            rep.near(
                "rule none: finalValue(c + 25bps) * (1 + c + 25bps) = finalValue(c = 0)",
                high.final_value * (1.0 + ctx.rate + 0.0025),
                zero.final_value,
                TOL,
            );
        }
    }
}

fn inv17_applies(ctx: &Ctx) -> bool {
    ctx.ok() && ctx.tax > 0.0
}

fn inv17(ctx: &Ctx, rep: &mut Reporter) {
    let o = ctx.opts();
    let zero = variant(ctx, rep, "t=0", |x| x.tax_rate_pct = 0.0, &[]);
    let high = variant(
        ctx,
        rep,
        "t+10",
        |x| x.tax_rate_pct = o.tax_rate_pct + 10.0,
        &[],
    );
    let r = ctx.res();
    let s = 1.0f64.max(r.final_value);
    if let Some(zero) = &zero {
        rep.that(
            zero.total_tax == 0.0 && zero.rebalances.iter().all(|ev| ev.tax == 0.0),
            "taxRatePct = 0 gives totalTax = 0 and no event tax",
            &zero.total_tax.to_string(),
        );
        if is_fixed_schedule(ctx) {
            rep.that(
                zero.final_value >= r.final_value - 1e-10 * s,
                "finalValue(t=0) >= finalValue(t)",
                &format!("{} vs {}", zero.final_value, r.final_value),
            );
            if r.total_tax > 1e-9 * s {
                rep.that(
                    zero.final_value > r.final_value + 1e-12 * s,
                    "finalValue(t=0) > finalValue(t) when tax was paid",
                    &format!(
                        "{} vs {}, tax {}",
                        zero.final_value, r.final_value, r.total_tax
                    ),
                );
            }
        }
    }
    if let Some(high) = &high
        && is_fixed_schedule(ctx)
    {
        rep.that(
            high.final_value <= r.final_value + 1e-10 * s,
            "finalValue(t + 10) <= finalValue(t)",
            &format!("{} vs {}", high.final_value, r.final_value),
        );
        rep.that(
            high.total_tax >= r.total_tax - 1e-10 * s,
            "totalTax(t + 10) >= totalTax(t)",
            &format!("{} vs {}", high.total_tax, r.total_tax),
        );
    }
}

fn inv18_applies(ctx: &Ctx) -> bool {
    if !ctx.ok() || ctx.opts().fx_mode != "none" {
        return false;
    }
    for id in &ctx.res().asset_ids {
        for i in ctx.s + 1..=ctx.e {
            if (1.0 + asset_return(ctx, id, i)) / (1.0 + held_yield(ctx, id, i)) - 1.0 > 1e-12 {
                return false;
            }
        }
    }
    true
}

fn inv18(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    rep.absent("totalTax", r.total_tax / 1.0f64.max(r.invested), 1e-9);
    for ev in &r.rebalances {
        rep.absent(
            &format!("event {} tax", ev.date),
            ev.tax / 1.0f64.max(ev.pre_value),
            1e-9,
        );
    }
}

fn inv19_applies(ctx: &Ctx) -> bool {
    ctx.ok() && !distributions_in_range(ctx)
}

fn inv19(ctx: &Ctx, rep: &mut Reporter) {
    let reinvest = ctx.opts().reinvest_distributions;
    if let Some(flipped) = variant(
        ctx,
        rep,
        "flipped reinvest",
        |x| x.reinvest_distributions = !reinvest,
        &[],
    ) {
        same_ok_results(rep, "flipped vs base", ctx.res(), &flipped, 1e-12, &[]);
    }
}

fn inv20_applies(ctx: &Ctx) -> bool {
    ctx.ok() && ctx.opts().reinvest_distributions && ctx.tax == 0.0 && distributions_in_range(ctx)
}

fn inv20(ctx: &Ctx, rep: &mut Reporter) {
    let mut stripped = ctx.ds.clone();
    for (_, asset) in stripped.assets.0.iter_mut() {
        asset.distributions.i.clear();
        asset.distributions.y.clear();
    }
    let prepared = PreparedDataset::from_dataset(&stripped).expect("stripped dataset is valid");
    let out = run_with(&prepared, &ctx.case.portfolio, ctx.opts());
    same_results(
        rep,
        "no-distribution dataset vs base",
        &ctx.outcome,
        &out,
        1e-12,
        &[],
    );
}

fn inv21(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let froms: Vec<Option<&String>> = r
        .asset_ids
        .iter()
        .map(|id| ctx.ds.assets.get(id).expect("asset").actual_from.as_ref())
        .collect();
    if ctx.opts().data_mode == "actualOnly" {
        for f in &froms {
            rep.that(
                f.is_some_and(|f| *f <= r.start),
                "actualOnly start is on or after every actualFrom",
                &format!("{f:?} vs {}", r.start),
            );
        }
    }
    // The first trading day on or after the requested start, before any actualOnly shift.
    let requested = ctx
        .ds
        .dates
        .iter()
        .find(|d| **d >= ctx.opts().start)
        .unwrap_or(&ctx.ds.dates[0]);
    if froms.iter().all(|f| f.is_some_and(|f| f <= requested)) {
        let flip = if ctx.opts().data_mode == "actualOnly" {
            "extended"
        } else {
            "actualOnly"
        };
        if let Some(flipped) = variant(
            ctx,
            rep,
            "flipped dataMode",
            |x| x.data_mode = flip.to_string(),
            &[],
        ) {
            same_ok_results(rep, "flipped dataMode vs base", r, &flipped, 0.0, &[]);
        }
    }
}

fn inv22_applies(ctx: &Ctx) -> bool {
    ctx.ok() && ctx.n >= 4
}

fn inv22(ctx: &Ctx, rep: &mut Reporter) {
    for cut_row in future_cut_rows(ctx) {
        let cut_index = ctx.s + cut_row;
        let mut copy = ctx.ds.clone();
        for (_, asset) in copy.assets.0.iter_mut() {
            for i in cut_index + 1..copy.dates.len() {
                if let Some(v) = asset.returns[i] {
                    asset.returns[i] = Some(-0.5 * v + 0.001);
                }
            }
            for (j, y) in asset.distributions.y.iter_mut().enumerate() {
                if asset.distributions.i[j] > cut_index as f64 {
                    *y *= 0.5;
                }
            }
        }
        for i in cut_index + 1..copy.dates.len() {
            if let Some(v) = copy.risk_free.returns[i] {
                copy.risk_free.returns[i] = Some(v * 3.0 + 0.0001);
            }
            if let Some(v) = copy.fx.usdkrw[i] {
                copy.fx.usdkrw[i] = Some(v * 1.25);
            }
        }
        let cut_month = month_of(&copy.dates[cut_index]).to_string();
        for j in 0..copy.cpi.values.len() {
            if copy.cpi.months[j] > cut_month {
                copy.cpi.values[j] *= 1.5;
            }
        }
        let prepared = PreparedDataset::from_dataset(&copy).expect("rewritten dataset is valid");
        match run_with(&prepared, &ctx.case.portfolio, ctx.opts()) {
            BacktestOutcome::Ok(out) => {
                let mut sub = Reporter::new();
                prefix_diffs(&mut sub, true, ctx.res(), &out, cut_row, cut_index, ctx.ds);
                for item in sub.items {
                    rep.that(false, &format!("cut row {cut_row} {}", item.text), "");
                }
            }
            BacktestOutcome::Failure(failure) => {
                rep.that(
                    false,
                    &format!("rewritten dataset after row {cut_row} still runs"),
                    &format!("{}: {}", failure.reason.as_str(), failure.message),
                );
            }
        }
    }
}

fn inv23(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    for cut_row in trunc_cut_rows(ctx) {
        let end = r.dates[cut_row].clone();
        let Some(short) = variant(
            ctx,
            rep,
            &format!("truncated at row {cut_row}"),
            |x| x.end = end,
            &[FailureReason::EmptyRange, FailureReason::NoActualData],
        ) else {
            continue;
        };
        let mut sub = Reporter::new();
        prefix_diffs(&mut sub, false, r, &short, cut_row, ctx.s + cut_row, ctx.ds);
        for item in sub.items {
            rep.that(false, &format!("cut row {cut_row} {}", item.text), "");
        }
    }
}

fn inv24(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let portfolio = &ctx.case.portfolio;
    let mut reversed = portfolio.clone();
    reversed.weights.0.reverse();
    // The first dataset asset (by code-unit order of its id) that the portfolio does not hold; none when it holds them all.
    let mut spare_ids: Vec<&String> = ctx
        .ds
        .assets
        .keys()
        .filter(|id| !portfolio.weights.contains_key(id))
        .collect();
    spare_ids.sort();
    let mut padded = portfolio.clone();
    if let Some(spare) = spare_ids.first() {
        padded.weights.0.insert(0, ((*spare).clone(), 0.0));
    }
    let (BacktestOutcome::Ok(a), BacktestOutcome::Ok(b)) = (
        run_with(ctx.prepared, &reversed, ctx.opts()),
        run_with(ctx.prepared, &padded, ctx.opts()),
    ) else {
        rep.that(false, "reordered portfolios still run", "");
        return;
    };
    same_ok_results(rep, "zero-weight padded vs base", r, &b, REORDER_TOL, &[]);
    // The reversed run holds the same assets in another order: put its columns in the order of the base run, then compare.
    let same_set = r.asset_ids.len() == a.asset_ids.len()
        && r.asset_ids.iter().all(|id| a.asset_ids.contains(id));
    rep.that(same_set, "same asset set", "");
    if !same_set {
        return;
    }
    let left = aligned_to(r, &r.asset_ids);
    let right = aligned_to(&a, &r.asset_ids);
    let mut out = Vec::new();
    let (mut seen_asset, mut seen_rest) = (0.0, 0.0);
    diff_values(
        &per_asset_part(&left),
        &per_asset_part(&right),
        REORDER_ASSET_TOL,
        "reversed per-asset",
        &mut out,
        &HashSet::new(),
        &mut seen_asset,
    );
    let per_asset_keys: HashSet<&str> = HashSet::from([
        "weights",
        "targetWeights",
        "contributionUsd",
        "preWeights",
        "postWeights",
        "trades",
        "matrix",
    ]);
    diff_values(
        &left,
        &right,
        REORDER_TOL,
        "reversed",
        &mut out,
        &per_asset_keys,
        &mut seen_rest,
    );
    for line in out {
        rep.that(false, &line, "");
    }
    rep.max_err = rep.max_err.max(seen_asset).max(seen_rest);
}

fn inv25(ctx: &Ctx, rep: &mut Reporter) {
    let mut ids: Vec<&String> = ctx.ds.assets.keys().collect();
    ids.sort();
    let ids: Vec<&String> = ids.into_iter().take(3).collect();
    let mut own = ctx.case.portfolio.clone();
    own.id = String::from("own");
    let equal = Portfolio {
        id: String::from("eq"),
        name: String::from("eq"),
        weights: OrderedMap(
            ids.iter()
                .map(|id| ((*id).clone(), 100.0 / ids.len() as f64))
                .collect(),
        ),
        rebalance: None,
        bounds: None,
    };
    let mut over = ctx.case.portfolio.clone();
    over.id = String::from("ov");
    over.rebalance = Some(RebalanceRule::Band {
        band_pct: 5.0,
        policy: String::from("full"),
    });
    let portfolios = vec![own, equal, over];
    let cmp = compare_backtests(ctx.prepared, &portfolios, ctx.opts());
    for p in &portfolios {
        let mut options = ctx.opts().clone();
        options.start = cmp.start.clone();
        let single = run_with(ctx.prepared, p, &options);
        let in_compare = cmp.results.iter().find(|x| x.portfolio_id == p.id);
        let refused = cmp.failures.iter().find(|f| f.portfolio_id == p.id);
        if let Some(found) = in_compare {
            same_results(
                rep,
                &format!("compare {}", p.id),
                &BacktestOutcome::Ok(Box::new(found.clone())),
                &single,
                0.0,
                &["warnings"],
            );
        } else if let Some(refused) = refused {
            let same = single.failure().is_some_and(|f| f.reason == refused.reason);
            rep.that(
                same,
                &format!("compare {} refused as {}", p.id, refused.reason.as_str()),
                &format!(
                    "single run: {}",
                    single.failure().map_or("ok", |f| f.reason.as_str())
                ),
            );
        } else {
            rep.that(
                false,
                &format!("compare {} appears in neither list", p.id),
                "",
            );
        }
    }
    rep.that(
        cmp.results.len() + cmp.failures.len() == portfolios.len(),
        "every portfolio is accounted for",
        "",
    );
}

fn inv26(ctx: &Ctx, rep: &mut Reporter) {
    let dataset = ctx.ds.clone();
    let prepared = PreparedDataset::from_dataset(&dataset).expect("clone is valid");
    let again = run_with(&prepared, &ctx.case.portfolio.clone(), &ctx.opts().clone());
    same_results(rep, "rerun", &ctx.outcome, &again, 0.0, &[]);
}

fn inv27(ctx: &Ctx, rep: &mut Reporter) {
    let out = &ctx.outcome;
    match &ctx.case.expect_failure {
        None => rep.that(
            out.is_ok(),
            "expected a result",
            &out.failure()
                .map(|f| format!("{}: {}", f.reason.as_str(), f.message))
                .unwrap_or_default(),
        ),
        Some(reason) => rep.that(
            out.failure().is_some_and(|f| f.reason.as_str() == reason),
            &format!("expected failure {reason}"),
            out.failure().map_or("got a result", |f| f.reason.as_str()),
        ),
    }
    if let Some(failure) = out.failure() {
        let value = plain(out);
        let keys: BTreeSet<&str> = value
            .as_object()
            .expect("object")
            .keys()
            .map(String::as_str)
            .collect();
        rep.that(
            keys == BTreeSet::from(["gaps", "message", "portfolioId", "reason", "status"]),
            "a failure has only status, portfolioId, reason, message and gaps",
            &format!("{keys:?}"),
        );
        rep.that(!failure.message.is_empty(), "a failure has a message", "");
        rep.that(
            (failure.reason == FailureReason::NullGap) == !failure.gaps.is_empty(),
            "gaps are listed exactly for null_gap",
            "",
        );
        return;
    }
    let r = ctx.res();
    for id in &r.asset_ids {
        for i in ctx.s + 1..=ctx.e {
            rep.that(
                !asset_return(ctx, id, i).is_nan(),
                &format!("no null return of {id} inside the range"),
                &ctx.ds.dates[i],
            );
        }
    }
    for i in ctx.s + 1..=ctx.e {
        rep.that(
            ctx.ds.risk_free.returns[i].is_some(),
            "no null risk-free return inside the range",
            &ctx.ds.dates[i],
        );
    }
    if ctx.opts().fx_mode == "fxApplied" {
        for i in ctx.s..=ctx.e {
            rep.that(
                ctx.ds.fx.usdkrw[i].is_some(),
                "no null fx level inside the range",
                &ctx.ds.dates[i],
            );
        }
    }
    for (name, v) in [
        ("finalValue", r.final_value),
        ("invested", r.invested),
        ("totalCost", r.total_cost),
        ("totalTax", r.total_tax),
        ("contributionCash", r.contribution_cash),
    ] {
        rep.that(v.is_finite(), &format!("{name} is finite"), &v.to_string());
    }
}

fn inv28_applies(ctx: &Ctx) -> bool {
    ctx.ok()
        && ctx.k == 1
        && !matches!(ctx.rule, RebalanceRule::None)
        && (ctx.opts().reinvest_distributions || !distributions_in_range(ctx))
}

fn inv28(ctx: &Ctx, rep: &mut Reporter) {
    let mut portfolio = ctx.case.portfolio.clone();
    portfolio.rebalance = Some(RebalanceRule::None);
    let none = run_with(ctx.prepared, &portfolio, ctx.opts());
    let r = ctx.res();
    rep.that(
        r.rebalances.is_empty() && r.trade_count == 0,
        "no rebalance event with one asset",
        &format!("{} events", r.rebalances.len()),
    );
    if !none.is_ok() {
        rep.that(false, "rule none run", "");
        return;
    }
    same_results(
        rep,
        "vs rule none",
        &ctx.outcome,
        &none,
        1e-12,
        &["rebalanceRule"],
    );
}

fn inv29_applies(ctx: &Ctx) -> bool {
    ctx.ok() && ctx.opts().fx_mode == "none" && !ctx.opts().real && ctx.tax > 0.0 && has_events(ctx)
}

fn inv29(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let k = ctx.k;
    let o = ctx.opts();
    let mut basis: Vec<f64> = r
        .target_weights
        .iter()
        .map(|t| t * o.initial_usd / (1.0 + ctx.rate))
        .collect();
    let events: HashMap<usize, &RebalanceEvent> = r
        .rebalances
        .iter()
        .map(|ev| (ctx.row_of[&ev.date], ev))
        .collect();
    for d in 1..ctx.n {
        let i = ctx.s + d;
        for a in 0..k {
            let y = held_yield(ctx, &r.asset_ids[a], i);
            if y != 0.0 && o.reinvest_distributions {
                let marked = r.weights[(d - 1) * k + a]
                    * r.value[d - 1]
                    * (1.0 + asset_return(ctx, &r.asset_ids[a], i));
                basis[a] += marked * y / (1.0 + y);
            }
            if is_flow_row(ctx, d) {
                basis[a] += r.target_weights[a] * o.monthly_contribution_usd / (1.0 + ctx.rate);
            }
        }
        let Some(ev) = events.get(&d) else { continue };
        let mut sold = 0.0;
        for a in 0..k {
            let held = ev.pre_weights[a] * ev.pre_value;
            let trade = ev.trades[a];
            if trade < 0.0 {
                sold += -trade
                    * if held > 0.0 {
                        0.0f64.max(1.0 - basis[a] / held)
                    } else {
                        0.0
                    };
                basis[a] *= (held + trade) / held;
            } else {
                basis[a] += trade;
            }
        }
        rep.near(
            &format!("event {} tax", ev.date),
            ev.tax,
            ctx.tax * sold,
            1e-9,
        );
    }
}

fn inv30_applies(ctx: &Ctx) -> bool {
    ctx.ok()
        && matches!(
            ctx.rule,
            RebalanceRule::Calendar { .. } | RebalanceRule::Interval { .. }
        )
}

fn inv30(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    for d in scheduled_rows(ctx) {
        for a in 0..ctx.k {
            rep.near(
                &format!("scheduled row {} weight {}", r.dates[d], r.asset_ids[a]),
                r.weights[d * ctx.k + a],
                r.target_weights[a],
                SCHEDULE_TOL,
            );
        }
        rep.near(
            &format!("scheduled row {} cash weight", r.dates[d]),
            r.cash_weight[d],
            0.0,
            SCHEDULE_TOL,
        );
    }
}

fn inv31_applies(ctx: &Ctx) -> bool {
    ctx.ok() && is_band_or_composite(&ctx.rule)
}

fn inv31(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let decisions: HashSet<usize> = decision_rows(ctx).into_iter().collect();
    let event_at: HashMap<usize, &RebalanceEvent> = r
        .rebalances
        .iter()
        .map(|ev| (ctx.row_of[&ev.date], ev))
        .collect();
    for ev in &r.rebalances {
        let row = ctx.row_of[&ev.date];
        let at = format!("event {}", ev.date);
        match &ev.decision_date {
            Some(decision) => {
                let d = ctx.row_of.get(decision).copied();
                let follows = d.is_some_and(|d| {
                    d + 1 == row && decisions.contains(&d) && !breached_at(ctx, d).is_empty()
                });
                rep.that(
                    follows,
                    &format!("{at} follows a breached decision close"),
                    &format!("decision {decision}"),
                );
            }
            None => {
                // Only a restore day that no breach was waiting for has no decision date.
                let previous = row - 1;
                rep.that(
                    ev.trigger == RebalanceTrigger::CompositeRestore,
                    &format!("{at} without a decision date is a composite restore"),
                    &format!("{:?}", ev.trigger),
                );
                rep.that(
                    !(decisions.contains(&previous) && !breached_at(ctx, previous).is_empty()),
                    &format!("{at} a breach was waiting but the event has no decision date"),
                    "",
                );
            }
        }
    }
    for d in required_event_rows(ctx) {
        let ev = event_at.get(&(d + 1));
        let triggers: &[RebalanceTrigger] = if matches!(ctx.rule, RebalanceRule::Band { .. }) {
            &[RebalanceTrigger::Band]
        } else {
            &[
                RebalanceTrigger::CompositeBand,
                RebalanceTrigger::CompositeRestore,
            ]
        };
        let good = ev.is_some_and(|ev| {
            triggers.contains(&ev.trigger)
                && ev.decision_date.as_deref() == Some(r.dates[d].as_str())
        });
        rep.that(
            good,
            &format!(
                "breached close {} is followed by an event on {}",
                r.dates[d],
                r.dates[d + 1]
            ),
            &ev.map_or(String::from("no event"), |ev| {
                format!("{:?}, decision {:?}", ev.trigger, ev.decision_date)
            }),
        );
    }
    for d in restore_rows(ctx) {
        for a in 0..ctx.k {
            rep.near(
                &format!("restore row {} weight {}", r.dates[d], r.asset_ids[a]),
                r.weights[d * ctx.k + a],
                r.target_weights[a],
                SCHEDULE_TOL,
            );
        }
        rep.near(
            &format!("restore row {} cash weight", r.dates[d]),
            r.cash_weight[d],
            0.0,
            SCHEDULE_TOL,
        );
    }
}

fn invariants() -> Vec<Invariant> {
    vec![
        Invariant {
            id: "INV-01",
            applies: ok_only,
            check: inv01,
        },
        Invariant {
            id: "INV-02",
            applies: ok_only,
            check: inv02,
        },
        Invariant {
            id: "INV-03",
            applies: has_events,
            check: inv03,
        },
        Invariant {
            id: "INV-04",
            applies: ok_only,
            check: inv04,
        },
        Invariant {
            id: "INV-05",
            applies: has_events,
            check: inv05,
        },
        Invariant {
            id: "INV-06",
            applies: ok_only,
            check: inv06,
        },
        Invariant {
            id: "INV-07",
            applies: inv07_applies,
            check: inv07,
        },
        Invariant {
            id: "INV-08",
            applies: |c| c.ok() && not_real(c),
            check: inv08,
        },
        Invariant {
            id: "INV-09",
            applies: ok_only,
            check: inv09,
        },
        Invariant {
            id: "INV-10",
            applies: ok_only,
            check: inv10,
        },
        Invariant {
            id: "INV-11",
            applies: inv11_applies,
            check: inv11,
        },
        Invariant {
            id: "INV-12",
            applies: inv12_applies,
            check: inv12,
        },
        Invariant {
            id: "INV-13",
            applies: inv13_applies,
            check: inv13,
        },
        Invariant {
            id: "INV-14",
            applies: ok_only,
            check: inv14,
        },
        Invariant {
            id: "INV-15",
            applies: inv15_applies,
            check: inv15,
        },
        Invariant {
            id: "INV-16",
            applies: inv16_applies,
            check: inv16,
        },
        Invariant {
            id: "INV-17",
            applies: inv17_applies,
            check: inv17,
        },
        Invariant {
            id: "INV-18",
            applies: inv18_applies,
            check: inv18,
        },
        Invariant {
            id: "INV-19",
            applies: inv19_applies,
            check: inv19,
        },
        Invariant {
            id: "INV-20",
            applies: inv20_applies,
            check: inv20,
        },
        Invariant {
            id: "INV-21",
            applies: ok_only,
            check: inv21,
        },
        Invariant {
            id: "INV-22",
            applies: inv22_applies,
            check: inv22,
        },
        Invariant {
            id: "INV-23",
            applies: inv22_applies,
            check: inv23,
        },
        Invariant {
            id: "INV-24",
            applies: ok_only,
            check: inv24,
        },
        Invariant {
            id: "INV-25",
            applies: always,
            check: inv25,
        },
        Invariant {
            id: "INV-26",
            applies: always,
            check: inv26,
        },
        Invariant {
            id: "INV-27",
            applies: always,
            check: inv27,
        },
        Invariant {
            id: "INV-28",
            applies: inv28_applies,
            check: inv28,
        },
        Invariant {
            id: "INV-29",
            applies: inv29_applies,
            check: inv29,
        },
        Invariant {
            id: "INV-30",
            applies: inv30_applies,
            check: inv30,
        },
        Invariant {
            id: "INV-31",
            applies: inv31_applies,
            check: inv31,
        },
    ]
}

/* ============================================================== runner */

struct Found {
    invariant: &'static str,
    case_id: String,
    label: String,
    message: String,
}

struct Run {
    found: Vec<Found>,
    applied: usize,
    max_err: f64,
}

fn run_invariant(inv: &Invariant, contexts: &[Ctx]) -> Run {
    let mut run = Run {
        found: Vec::new(),
        applied: 0,
        max_err: 0.0,
    };
    for ctx in contexts {
        if !(inv.applies)(ctx) {
            continue;
        }
        run.applied += 1;
        let mut rep = Reporter::new();
        (inv.check)(ctx, &mut rep);
        run.max_err = run.max_err.max(rep.max_err);
        for item in rep.items {
            run.found.push(Found {
                invariant: inv.id,
                case_id: ctx.case.id.clone(),
                label: item.label,
                message: item.text,
            });
        }
    }
    run
}

fn suite() -> &'static Suite {
    static SUITE: OnceLock<Suite> = OnceLock::new();
    SUITE.get_or_init(load_suite)
}

fn contexts() -> Vec<Ctx<'static>> {
    suite()
        .cases
        .iter()
        .map(|c| build_ctx(c, suite()))
        .collect()
}

/// Checks one invariant over every case, against the expected failures of `cases.json`.
fn check_invariant(id: &str) {
    let contexts = contexts();
    let invs = invariants();
    let inv = invs.iter().find(|i| i.id == id).expect("known invariant");
    let run = run_invariant(inv, &contexts);
    let entries: Vec<&ExpectedFailure> = suite()
        .expected_failures
        .iter()
        .filter(|x| x.invariant == id)
        .collect();
    let covered = |v: &Found| {
        entries
            .iter()
            .any(|x| x.case_id == v.case_id && x.label == v.label)
    };
    let unexpected: Vec<String> = run
        .found
        .iter()
        .filter(|v| !covered(v))
        .take(30)
        .map(|v| format!("{} [{}] {}", v.invariant, v.case_id, v.message))
        .collect();
    let missing: Vec<String> = entries
        .iter()
        .filter(|x| {
            !run.found
                .iter()
                .any(|v| v.case_id == x.case_id && v.label == x.label)
        })
        .map(|x| format!("{} [{}] {}", x.invariant, x.case_id, x.label))
        .collect();
    assert!(
        unexpected.is_empty(),
        "{} violation(s) not in expectedFailures:\n{}",
        unexpected.len(),
        unexpected.join("\n")
    );
    assert!(
        missing.is_empty(),
        "expectedFailures that no longer fail (remove them):\n{}",
        missing.join("\n")
    );
}

macro_rules! invariant_tests {
    ($($name:ident => $id:literal),* $(,)?) => {
        $(
            #[test]
            fn $name() {
                check_invariant($id);
            }
        )*
    };
}

invariant_tests! {
    inv_01_money_identity => "INV-01",
    inv_02_cost_and_tax_ledger => "INV-02",
    inv_03_rebalance_event_ledger => "INV-03",
    inv_04_schedule_and_event_form => "INV-04",
    inv_05_post_trade_weights => "INV-05",
    inv_06_daily_weights => "INV-06",
    inv_07_buy_and_hold_oracle => "INV-07",
    inv_08_invested => "INV-08",
    inv_09_daily_return_identity => "INV-09",
    inv_10_twr_chain => "INV-10",
    inv_11_twr_without_flows => "INV-11",
    inv_12_mwr_is_a_root => "INV-12",
    inv_13_metrics_recomputed => "INV-13",
    inv_14_scale_invariance => "INV-14",
    inv_15_fee_and_slippage_interchangeable => "INV-15",
    inv_16_cost_monotonicity => "INV-16",
    inv_17_tax => "INV-17",
    inv_18_no_gain_no_tax => "INV-18",
    inv_19_reinvest_flag_without_distributions => "INV-19",
    inv_20_distribution_records_without_tax => "INV-20",
    inv_21_extended_equals_actual_only => "INV-21",
    inv_22_future_rewrite => "INV-22",
    inv_23_end_truncation => "INV-23",
    inv_24_asset_order_and_zero_weights => "INV-24",
    inv_25_compare_equals_single => "INV-25",
    inv_26_determinism => "INV-26",
    inv_27_outcome_class => "INV-27",
    inv_28_one_asset => "INV-28",
    inv_29_average_cost_tax_replay => "INV-29",
    inv_30_fixed_schedule_complete => "INV-30",
    inv_31_band_and_composite_complete => "INV-31",
}

#[test]
fn cases_json_is_well_formed() {
    let suite = suite();
    assert_eq!(suite.datasets.len(), 8, "eight datasets");
    assert_eq!(suite.cases.len(), 152, "152 cases");
    let ids: BTreeSet<&str> = suite.cases.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids.len(), suite.cases.len(), "case ids are unique");
    for c in &suite.cases {
        assert!(
            suite.datasets.contains_key(&c.dataset),
            "{} names a dataset",
            c.id
        );
    }
    let invariant_ids: BTreeSet<&str> = invariants().iter().map(|i| i.id).collect();
    assert_eq!(invariant_ids.len(), 31, "31 invariants");
    let mut seen = BTreeSet::new();
    for x in &suite.expected_failures {
        assert!(
            invariant_ids.contains(x.invariant.as_str()),
            "unknown invariant {}",
            x.invariant
        );
        assert!(
            ids.contains(x.case_id.as_str()),
            "unknown case {}",
            x.case_id
        );
        assert!(
            !x.label.is_empty() && !x.note.is_empty(),
            "{} [{}] needs a label and a note",
            x.invariant,
            x.case_id
        );
        assert!(
            seen.insert((x.invariant.clone(), x.case_id.clone(), x.label.clone())),
            "duplicate expected failure"
        );
    }
}

#[test]
fn reader_keeps_key_order_and_roundtrips_doubles() {
    // README "읽는 쪽의 전제 둘": preserve_order and float_roundtrip.
    let value: Value =
        serde_json::from_str(r#"{"z":1,"a":2,"m":{"y":0.1,"b":0.30000000000000004}}"#)
            .expect("json");
    let keys: Vec<&String> = value.as_object().expect("object").keys().collect();
    assert_eq!(keys, ["z", "a", "m"]);
    assert_eq!(value["m"]["b"].as_f64(), Some(0.30000000000000004));
    let portfolio: Portfolio =
        serde_json::from_str(r#"{"id":"p","name":"p","weights":{"SPY":60,"AGG":40}}"#)
            .expect("portfolio");
    assert_eq!(
        portfolio.weights.keys().cloned().collect::<Vec<_>>(),
        ["SPY", "AGG"]
    );
    let _: Map<String, Value> = Map::new();
}

#[test]
fn coverage_every_invariant_applies_to_enough_cases() {
    let contexts = contexts();
    let need: [(&str, usize); 31] = [
        ("INV-01", 80),
        ("INV-02", 80),
        ("INV-03", 40),
        ("INV-04", 80),
        ("INV-05", 40),
        ("INV-06", 80),
        ("INV-07", 15),
        ("INV-08", 60),
        ("INV-09", 80),
        ("INV-10", 80),
        ("INV-11", 10),
        ("INV-12", 30),
        ("INV-13", 60),
        ("INV-14", 80),
        ("INV-15", 15),
        ("INV-16", 10),
        ("INV-17", 20),
        ("INV-18", 5),
        ("INV-19", 8),
        ("INV-20", 8),
        ("INV-21", 30),
        ("INV-22", 80),
        ("INV-23", 80),
        ("INV-24", 80),
        ("INV-25", 100),
        ("INV-26", 100),
        ("INV-27", 100),
        ("INV-28", 3),
        ("INV-29", 25),
        ("INV-30", 40),
        ("INV-31", 40),
    ];
    let invs = invariants();
    let mut short = Vec::new();
    for (id, min) in need {
        let inv = invs.iter().find(|i| i.id == id).expect("invariant");
        let count = contexts.iter().filter(|c| (inv.applies)(c)).count();
        if count < min {
            short.push(format!("{id}: {count} < {min}"));
        }
    }
    assert!(short.is_empty(), "{short:?}");
}

#[test]
fn coverage_the_cases_exercise_what_the_invariants_guard() {
    let contexts = contexts();
    let results: Vec<&BacktestResult> = contexts.iter().filter_map(|c| c.outcome.ok()).collect();
    let count = |f: &dyn Fn(&BacktestResult) -> bool| results.iter().filter(|r| f(r)).count();
    let with_events = count(&|r| !r.rebalances.is_empty());
    let with_cost = count(&|r| r.total_cost > 0.0);
    let with_tax = count(&|r| r.total_tax > 0.0);
    let with_sells = count(&|r| {
        r.rebalances
            .iter()
            .any(|ev| ev.trades.iter().any(|t| *t < 0.0))
    });
    let reinvest_off_cash = count(&|r| r.cash_weight.iter().any(|w| *w != 0.0));
    let partial_events = count(&|r| {
        r.rebalances.iter().any(|ev| {
            matches!(
                ev.trigger,
                RebalanceTrigger::Band | RebalanceTrigger::CompositeBand
            )
        })
    });
    let restore_events = count(&|r| {
        r.rebalances
            .iter()
            .any(|ev| ev.trigger == RebalanceTrigger::CompositeRestore)
    });
    let zero_capital = count(&|r| {
        r.warnings
            .iter()
            .any(|w| w.code.as_str() == "zero_capital_days")
    });
    let real_warnings = count(&|r| {
        r.warnings
            .iter()
            .any(|w| w.code.as_str() == "cpi_missing_month")
    });
    let failures = contexts.len() - results.len();

    let sum = |f: &dyn Fn(&Ctx) -> usize| contexts.iter().map(f).sum::<usize>();
    let scheduled_rows_total = sum(&|c| scheduled_rows(c).len());
    let breached_decision_rows = sum(&|c| required_event_rows(c).len());
    let quiet_decision_rows = sum(&|c| {
        decision_rows(c)
            .into_iter()
            .filter(|&d| d + 1 < c.n && breached_at(c, d).is_empty())
            .count()
    });
    let restore_rows_total = sum(&|c| restore_rows(c).len());
    let cases_with_breach = contexts
        .iter()
        .filter(|c| !required_event_rows(c).is_empty())
        .count();
    let probed_events = sum(&|c| {
        if c.ok() && c.n >= 4 {
            events_to_probe(c).len()
        } else {
            0
        }
    });
    let probed_band_cases = contexts
        .iter()
        .filter(|c| {
            c.ok()
                && c.n >= 4
                && events_to_probe(c)
                    .iter()
                    .any(|ev| ev.decision_date.is_some())
        })
        .count();
    let fx_cash_replay_cases = contexts
        .iter()
        .filter(|c| {
            c.outcome.ok().is_some_and(|r| {
                matches!(c.rule, RebalanceRule::None)
                    && !c.opts().real
                    && c.opts().fx_mode == "fxApplied"
                    && !c.opts().reinvest_distributions
                    && r.cash_weight.iter().any(|w| *w != 0.0)
            })
        })
        .count();
    println!(
        "coverage: scheduledRows {scheduled_rows_total}, breachedDecisionRows {breached_decision_rows}, quietDecisionRows {quiet_decision_rows}, restoreRows {restore_rows_total}, casesWithBreach {cases_with_breach}, probedEvents {probed_events}, probedBandCases {probed_band_cases}, fxCashReplayCases {fx_cash_replay_cases}"
    );
    assert!(
        scheduled_rows_total >= 400,
        "scheduled rows {scheduled_rows_total}"
    );
    assert!(
        breached_decision_rows >= 200,
        "breached decision rows {breached_decision_rows}"
    );
    assert!(
        quiet_decision_rows >= 5000,
        "quiet decision rows {quiet_decision_rows}"
    );
    assert!(
        restore_rows_total >= 30,
        "restore rows {restore_rows_total}"
    );
    assert!(
        cases_with_breach >= 25,
        "cases with a breach {cases_with_breach}"
    );
    assert!(probed_events >= 200, "probed events {probed_events}");
    assert!(
        probed_band_cases >= 25,
        "probed band cases {probed_band_cases}"
    );
    assert!(
        fx_cash_replay_cases >= 4,
        "fx cash replay cases {fx_cash_replay_cases}"
    );
    assert!(with_events >= 60, "withEvents {with_events}");
    assert!(with_cost >= 50, "withCost {with_cost}");
    assert!(with_tax >= 25, "withTax {with_tax}");
    assert!(with_sells >= 40, "withSells {with_sells}");
    assert!(
        reinvest_off_cash >= 10,
        "reinvestOffCash {reinvest_off_cash}"
    );
    assert!(partial_events >= 15, "partialEvents {partial_events}");
    assert!(restore_events >= 3, "restoreEvents {restore_events}");
    assert!(zero_capital >= 5, "zeroCapital {zero_capital}");
    assert!(real_warnings >= 1, "realWarnings {real_warnings}");
    assert!(failures >= 8, "failures {failures}");
}

/// Runs every invariant, prints the applicability and the largest tolerance use, and demands exactly the listed violations.
#[test]
fn summary_prints_applicability_and_finds_only_expected_violations() {
    let contexts = contexts();
    let invs = invariants();
    let mut unexpected_total = 0;
    let mut matched: BTreeSet<(String, String, String)> = BTreeSet::new();
    let mut lines = Vec::new();
    for inv in &invs {
        let run = run_invariant(inv, &contexts);
        lines.push(format!(
            "{} cases={} maxErr={:.1e}",
            inv.id, run.applied, run.max_err
        ));
        for v in &run.found {
            let covered = suite().expected_failures.iter().any(|x| {
                x.invariant == v.invariant && x.case_id == v.case_id && x.label == v.label
            });
            if covered {
                matched.insert((v.invariant.to_string(), v.case_id.clone(), v.label.clone()));
            } else {
                unexpected_total += 1;
            }
        }
    }
    println!(
        "{} cases, {} invariants\n{}",
        contexts.len(),
        invs.len(),
        lines.join("\n")
    );
    assert_eq!(unexpected_total, 0, "violations outside expectedFailures");
    assert_eq!(
        matched.len(),
        suite().expected_failures.len(),
        "every expected failure was found"
    );
}
