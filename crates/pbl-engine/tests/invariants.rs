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
    /// M3 cases (c153 and later) name the rule family they exercise: `bounds`, `shortfall` or `korea`. The first 152
    /// cases have none and are what `inv_01` ... `inv_34` run on. Each family has its own tests so that a family whose
    /// rule is not built yet fails by itself.
    family: Option<String>,
    /// The case as written in `cases.json`. The M3 checks read `bounds` and the M3 options from here, so they do not
    /// depend on how the engine's types hold them.
    portfolio_raw: Value,
    options_raw: Value,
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
            family: c["family"].as_str().map(str::to_string),
            portfolio_raw: c["portfolio"].clone(),
            options_raw: c["options"].clone(),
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

    /// Like `near`, with the error measured against `max(scale, |actual|, |expected|)`. For differences of large
    /// numbers (won amounts, cost bases) where the rounding of the terms, not of the result, sets the noise.
    fn near_s(&mut self, label: &str, actual: f64, expected: f64, tol: f64, scale: f64) {
        let err = (actual - expected).abs() / scale.max(1.0).max(actual.abs()).max(expected.abs());
        if err.is_nan() || err > tol {
            self.fail(format!(
                "{label}: actual {actual}, expected {expected} (err {err:e} > {tol}, scale {scale:e})"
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

/// Won amounts of the `korea` mode (`taxEstimate`, the events' `realizedGainKrw` and `taxKrw`) in the symmetry
/// invariants that change the order of an addition or multiply by a factor (INV-14, INV-24).
const KRW_TOL: f64 = 1e-8;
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

/// `bounds[id]` of the case as `(minPct, maxPct)`. Only numbers count; the cases that carry malformed bounds are
/// refused and never reach a check that calls this.
fn bounds_of(ctx: &Ctx, id: &str) -> (Option<f64>, Option<f64>) {
    let entry = &ctx.case.portfolio_raw["bounds"][id];
    (entry["minPct"].as_f64(), entry["maxPct"].as_f64())
}

fn has_bounds(ctx: &Ctx) -> bool {
    ctx.case.portfolio_raw["bounds"]
        .as_object()
        .is_some_and(|m| {
            m.values()
                .any(|b| b.get("minPct").is_some() || b.get("maxPct").is_some())
        })
}

/// Whether weight `w` of asset `a` is a breach by the side-wise definition of CONTRACT 12 / 밴드: above the upper
/// threshold (`maxPct/100` when set, else target + band) or below the lower one (`minPct/100`, else target - band).
/// With no bounds this is `|w - target| > band` (the same two inequalities).
fn breach_by_side(ctx: &Ctx, a: usize, w: f64, band: f64) -> bool {
    let r = ctx.res();
    let (min, max) = bounds_of(ctx, &r.asset_ids[a]);
    let target = r.target_weights[a];
    let up = match max {
        Some(m) => w > m / 100.0,
        None => w - target > band,
    };
    let down = match min {
        Some(m) => w < m / 100.0,
        None => target - w > band,
    };
    up || down
}

/// The asset indices whose closing weight on row d is a breach (INV-05's set B), with per-asset bounds.
fn breached_at(ctx: &Ctx, d: usize) -> Vec<usize> {
    let Some((_, band_pct)) = rule_policy_and_band(&ctx.rule) else {
        return Vec::new();
    };
    let r = ctx.res();
    let band = band_pct / 100.0;
    (0..ctx.k)
        .filter(|&a| breach_by_side(ctx, a, r.weights[d * ctx.k + a], band))
        .collect()
}

fn required_event_rows(ctx: &Ctx) -> Vec<usize> {
    decision_rows(ctx)
        .into_iter()
        .filter(|&d| d + 1 < ctx.n && !breached_at(ctx, d).is_empty())
        .collect()
}

/// INV-31 clause 3 without an event: on the row after a breached decision row `d`, the weights are already where the
/// trade would have put them (within the engine's no-trade threshold) and no cash is left to sweep. The would-be
/// post-trade weights are the target for `full` and for a restore row, and for `partial` the breached assets at their
/// target with the others sharing the rest in proportion to their weights on that row (CONTRACT 밴드, 해석 확정 11).
fn on_post_trade_weights(ctx: &Ctx, d: usize) -> bool {
    let r = ctx.res();
    let k = ctx.k;
    let next = d + 1;
    let Some((policy, _)) = rule_policy_and_band(&ctx.rule) else {
        return false;
    };
    let restore = restore_rows(ctx).contains(&next);
    let row: Vec<f64> = (0..k).map(|a| r.weights[next * k + a]).collect();
    let breached = breached_at(ctx, d);
    let mut want = r.target_weights.clone();
    if policy == "partial" && !restore && !breached.is_empty() && breached.len() < k {
        let target_breached: f64 = breached.iter().map(|&a| r.target_weights[a]).sum();
        let others: Vec<usize> = (0..k).filter(|a| !breached.contains(a)).collect();
        let held_other: f64 = others.iter().map(|&a| row[a]).sum();
        let target_other: f64 = others.iter().map(|&a| r.target_weights[a]).sum();
        for &a in &others {
            want[a] = if held_other > 0.0 {
                row[a] / held_other * (1.0 - target_breached)
            } else {
                r.target_weights[a] / target_other * (1.0 - target_breached)
            };
        }
    }
    let close = |x: f64, y: f64| (x - y).abs() / 1.0f64.max(x.abs()).max(y.abs()) <= SCHEDULE_TOL;
    (0..k).all(|a| close(row[a], want[a])) && close(r.cash_weight[next], 0.0)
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
            // `korea` events carry won amounts, which scale like the money fields.
            for key in ["realizedGainKrw", "taxKrw"] {
                if let Some(field) = event.get_mut(key) {
                    div_field(field, divisor);
                }
            }
        }
    }
    if let Some(estimate) = copy.get_mut("taxEstimate") {
        if let Some(field) = estimate.get_mut("deductionKrw") {
            div_field(field, divisor);
        }
        if let Some(rows) = estimate.get_mut("byYear").and_then(Value::as_array_mut) {
            for row in rows {
                for key in [
                    "realizedGainKrw",
                    "taxableKrw",
                    "taxKrw",
                    "fifoRealizedGainKrw",
                    "fifoTaxKrw",
                    "dividendKrw",
                    "withholdingKrw",
                ] {
                    if let Some(field) = row.get_mut(key) {
                        div_field(field, divisor);
                    }
                }
            }
        }
        let groups: [(&str, &[&str]); 2] = [
            ("total", &["taxKrw", "fifoTaxKrw", "withholdingKrw"]),
            ("unrealizedGainKrw", &["movingAverage", "fifo"]),
        ];
        for (group, keys) in groups {
            if let Some(map) = estimate.get_mut(group) {
                for key in keys {
                    if let Some(field) = map.get_mut(key) {
                        div_field(field, divisor);
                    }
                }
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
    // `korea`: the yearly rows of the years before the cut's year are complete before the cut and cannot change.
    // (The cut's own year differs: its later events and distributions are rewritten or missing.)
    let cut_year: i64 = ds.dates[cut_index][..4].parse().expect("year");
    let completed = |r: &BacktestResult| -> Option<Value> {
        let rows = plain(r)["taxEstimate"]["byYear"].as_array()?.clone();
        Some(Value::Array(
            rows.into_iter()
                .filter(|row| row["year"].as_i64().is_some_and(|y| y < cut_year))
                .collect(),
        ))
    };
    if let (Some(a), Some(b)) = (completed(base), completed(other)) {
        let mut year_diffs = Vec::new();
        let mut seen = 0.0;
        diff_values(
            &a,
            &b,
            0.0,
            "completed years",
            &mut year_diffs,
            &HashSet::new(),
            &mut seen,
        );
        rep.that(
            year_diffs.is_empty(),
            "prefix taxEstimate rows of the years before the cut",
            year_diffs.first().map_or("", String::as_str),
        );
    }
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

/// The won amounts of a `korea` result as plain data: `taxEstimate` and each event's `realizedGainKrw`, `taxKrw`
/// (null when the result has none, which compares equal to null).
fn korea_part(x: &Value) -> Value {
    let events: Vec<Value> = x["rebalances"]
        .as_array()
        .map(|events| {
            events
                .iter()
                .map(|e| serde_json::json!({ "realizedGainKrw": e["realizedGainKrw"], "taxKrw": e["taxKrw"] }))
                .collect()
        })
        .unwrap_or_default();
    serde_json::json!({ "taxEstimate": x["taxEstimate"], "events": events })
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
    // `korea` taxes can be refunds, and a refund converted at another day's exchange rate can leave a negative sum in
    // dollars (CONTRACT 15.6); INV-38 looks at the won amounts instead.
    rep.that(
        r.total_cost >= 0.0 && (r.total_tax >= 0.0 || ctx.opts().tax_mode == "korea"),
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
        // 0 <= tax <= t * sold holds for the simple model only: `korea` nets gains and losses over a year and refunds.
        if ctx.opts().tax_mode == "simple" {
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
        }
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
                .map(|a| breach_by_side(ctx, a, r.weights[decision_row * k + a], band))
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
    // The replay buys by the target; `shortfall` contributions are INV-35/36. Rule none has no sale, so the tax mode
    // does not matter.
    ctx.ok()
        && matches!(ctx.rule, RebalanceRule::None)
        && !ctx.opts().real
        && ctx.opts().contribution_policy == "target"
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
            // The `korea` deduction is an absolute won amount: it scales with the money or the run is not the same.
            if o.tax_mode == "korea" {
                o2.tax_deduction_krw = o.tax_deduction_krw * factor;
            }
        },
        &[],
    ) else {
        return;
    };
    let mut out = Vec::new();
    let mut seen = 0.0;
    let (left, right) = (scaled(ctx.res(), 1.0), scaled(&big, factor));
    let skip: HashSet<&str> =
        HashSet::from(["warnings", "taxEstimate", "realizedGainKrw", "taxKrw"]);
    diff_values(&left, &right, 1e-10, "result", &mut out, &skip, &mut seen);
    // Won amounts are differences of large terms (price times rate minus basis): the rounding of the terms, not of the
    // result, sets their noise, so they get the looser KRW_TOL.
    diff_values(
        &korea_part(&left),
        &korea_part(&right),
        KRW_TOL,
        "korea",
        &mut out,
        &HashSet::new(),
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
    // `simple` only: the monotonicity of `korea` in the cost is not proven (a refund can make a cost raise the
    // final value). Contribution policies are all in: both buy amounts are monotone in N, so a contribution cannot
    // reverse the order (verification plan, "기존 불변식의 적용 조건 변경").
    ctx.ok() && is_fixed_schedule(ctx) && ctx.rate > 0.0 && ctx.opts().tax_mode == "simple"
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
    // `simple` only: a `korea` refund and the won basis make the sign and the monotonicity differ.
    ctx.ok() && ctx.tax > 0.0 && ctx.opts().tax_mode == "simple"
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
    // `simple` only: `korea` measures the gain in won, so a flat dollar price with a moving exchange rate is taxed.
    if !ctx.ok() || ctx.opts().fx_mode != "none" || ctx.opts().tax_mode != "simple" {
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
    // `simple` only: in `korea` the distribution records also set `dividendKrw` and the won basis.
    ctx.ok()
        && ctx.opts().reinvest_distributions
        && ctx.tax == 0.0
        && ctx.opts().tax_mode == "simple"
        && distributions_in_range(ctx)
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
        // won amounts: compared below with KRW_TOL (a sum over the assets in another order moves them by the rounding
        // of their large terms)
        "taxEstimate",
        "realizedGainKrw",
        "taxKrw",
    ]);
    diff_values(
        &korea_part(&left),
        &korea_part(&right),
        KRW_TOL,
        "reversed korea",
        &mut out,
        &HashSet::new(),
        &mut seen_rest,
    );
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
    // `korea` needs the exchange rate for the won basis whatever the fx mode (CONTRACT 14.4).
    if ctx.opts().fx_mode == "fxApplied" || ctx.opts().tax_mode == "korea" {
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
    if let Some(estimate) = plain(r).get("taxEstimate") {
        let mut stack = vec![estimate.clone()];
        while let Some(value) = stack.pop() {
            match value {
                Value::Number(n) => rep.that(
                    n.as_f64().is_some_and(f64::is_finite),
                    "taxEstimate numbers are finite",
                    &n.to_string(),
                ),
                Value::Array(items) => stack.extend(items),
                Value::Object(map) => stack.extend(map.into_values()),
                // A non-finite number serialises as null; the estimate has no legitimate null.
                Value::Null => rep.that(false, "taxEstimate has no null (non-finite number)", ""),
                _ => {}
            }
        }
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
    // With bounds the rule none run adds `bounds_unused`, which the band or composite run does not have.
    let skip: &[&str] = if has_bounds(ctx) {
        &["rebalanceRule", "warnings"]
    } else {
        &["rebalanceRule"]
    };
    same_results(rep, "vs rule none", &ctx.outcome, &none, 1e-12, skip);
}

fn inv29_applies(ctx: &Ctx) -> bool {
    // The replay adds `target * C / (1 + c)` at every contribution and reads the simple model's tax, so it covers
    // `simple` with `target` contributions. `korea` and `shortfall` are INV-40.
    ctx.ok()
        && ctx.opts().fx_mode == "none"
        && !ctx.opts().real
        && ctx.tax > 0.0
        && ctx.opts().tax_mode == "simple"
        && ctx.opts().contribution_policy == "target"
        && has_events(ctx)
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
        let good = match ev {
            Some(ev) => {
                triggers.contains(&ev.trigger)
                    && ev.decision_date.as_deref() == Some(r.dates[d].as_str())
            }
            // No event is correct when the day's own flows left the weights at the post-trade weights (a `shortfall`
            // contribution can clear a breach, CONTRACT 12.6): the trade would have been below the threshold.
            None => on_post_trade_weights(ctx, d),
        };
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

/* ============================================================== M3: INV-32 ... INV-43 */
//
// Written from CONTRACT section 4 (M3 types, 해석 확정 12-17) and docs/m3/verification-plan.md without reading the
// engine. The checks read the public serialised result (`plain`, camelCase) for everything M3 adds (`taxEstimate`,
// `realizedGainKrw`, `taxKrw`) and the case as written in cases.json for `bounds` and the M3 options.

fn is_korea(ctx: &Ctx) -> bool {
    ctx.opts().tax_mode == "korea"
}

fn is_shortfall(ctx: &Ctx) -> bool {
    ctx.opts().contribution_policy == "shortfall"
}

/// Won per engine unit on dataset index `i` (해석 확정 14.1): the day's rate for `none`, the start rate for `fxApplied`.
fn kappa(ctx: &Ctx, i: usize) -> f64 {
    let at = if ctx.opts().fx_mode == "fxApplied" {
        ctx.s
    } else {
        i
    };
    ctx.ds.fx.usdkrw[at].unwrap_or(f64::NAN)
}

/// Step-1 movement of an asset on dataset index `i`: its return, with the exchange rate for `fxApplied`.
fn market_move(ctx: &Ctx, id: &str, i: usize) -> f64 {
    let r = asset_return(ctx, id, i);
    if ctx.opts().fx_mode == "fxApplied" {
        let fx = &ctx.ds.fx.usdkrw;
        (1.0 + r) * fx[i].unwrap_or(f64::NAN) / fx[i - 1].unwrap_or(f64::NAN) - 1.0
    } else {
        r
    }
}

/// Holdings of row `d` rebuilt from row `d - 1`: `(after step 1, after step 2)`, in engine units, for runs that are not
/// `real`. Step 2 pays the distribution out of the position only when the run does not reinvest.
fn holdings_after_market(ctx: &Ctx, d: usize) -> (Vec<f64>, Vec<f64>) {
    let r = ctx.res();
    let k = ctx.k;
    let i = ctx.s + d;
    if r.value[d - 1] <= 0.0 {
        return (vec![0.0; k], vec![0.0; k]);
    }
    let mut marked = Vec::with_capacity(k);
    let mut after = Vec::with_capacity(k);
    for a in 0..k {
        let id = &r.asset_ids[a];
        let held = r.weights[(d - 1) * k + a] * r.value[d - 1] * (1.0 + market_move(ctx, id, i));
        let y = held_yield(ctx, id, i);
        marked.push(held);
        after.push(if y != 0.0 && !ctx.opts().reinvest_distributions {
            held / (1.0 + y)
        } else {
            held
        });
    }
    (marked, after)
}

/// The level fill of 해석 확정 13 solved independently by bisection: `buy_a = max(0, mu t_a - h_a)` with
/// `sum buy_a = n`. The engine solves it in closed form after sorting; the two should agree to rounding.
fn level_fill(h: &[f64], t: &[f64], n: f64) -> Vec<f64> {
    let total: f64 = h.iter().sum();
    let (mut lo, mut hi) = (0.0, total + n);
    let bought = |mu: f64| -> f64 {
        h.iter()
            .zip(t)
            .map(|(held, target)| (mu * target - held).max(0.0))
            .sum()
    };
    for _ in 0..200 {
        let mid = 0.5 * (lo + hi);
        if bought(mid) < n {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let mu = 0.5 * (lo + hi);
    h.iter()
        .zip(t)
        .map(|(held, target)| (mu * target - held).max(0.0))
        .collect()
}

/// The purchase the contribution of flow row `d` makes in each asset, in engine units, for either policy.
fn contribution_buys(ctx: &Ctx, d: usize) -> Vec<f64> {
    let n = flow_display(ctx, d) / (1.0 + ctx.rate);
    let target = &ctx.res().target_weights;
    if is_shortfall(ctx) {
        level_fill(&holdings_after_market(ctx, d).1, target, n)
    } else {
        target.iter().map(|t| t * n).collect()
    }
}

fn year_of(date: &str) -> i64 {
    date[..4].parse().expect("year")
}

/// A number of the serialised result; a missing or non-numeric field is `NaN`, which every `near` check reports as a
/// violation (with its own label).
fn json_f64(value: &Value, _label: &str) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

/// A portfolio of the case with `bounds` replaced (or removed when `bounds` is `None`).
fn portfolio_with_bounds(ctx: &Ctx, bounds: Option<Value>) -> Portfolio {
    let mut raw = ctx.case.portfolio_raw.clone();
    let object = raw.as_object_mut().expect("portfolio object");
    match bounds {
        Some(value) => {
            object.insert(String::from("bounds"), value);
        }
        None => {
            object.remove("bounds");
        }
    }
    serde_json::from_value(raw).expect("portfolio with replaced bounds parses")
}

/// `{id: {minPct: max(0, target% - spread), maxPct: min(100, target% + spread)}}` for every held asset: a band written
/// as bounds. The clamps keep the bounds valid (a value outside [0, 100] is `invalid_bounds`); the clamped side could
/// never be breached anyway.
fn spread_bounds(ctx: &Ctx, spread: f64) -> Value {
    let weights = ctx.case.portfolio_raw["weights"]
        .as_object()
        .expect("weights");
    let total: f64 = weights.values().filter_map(Value::as_f64).sum();
    let mut out = Map::new();
    for (id, w) in weights {
        let w = w.as_f64().expect("weight");
        if w > 0.0 {
            let target_pct = w / total * 100.0;
            out.insert(
                id.clone(),
                serde_json::json!({
                    "minPct": (target_pct - spread).max(0.0),
                    "maxPct": (target_pct + spread).min(100.0),
                }),
            );
        }
    }
    Value::Object(out)
}

fn warning_codes(result: &BacktestResult) -> Vec<String> {
    let mut codes: Vec<String> = result
        .warnings
        .iter()
        .map(|w| w.code.as_str().to_string())
        .collect();
    codes.sort();
    codes
}

/* ------------------------------------------------------------------ INV-32 */

/// Cases that use none of the M3 fields (no `bounds`, none of the four options): the 152 base cases.
fn inv32_applies(ctx: &Ctx) -> bool {
    let options = &ctx.case.options_raw;
    ctx.case.portfolio_raw.get("bounds").is_none()
        && [
            "contributionPolicy",
            "taxMode",
            "taxDeductionKrw",
            "dividendWithholdingPct",
        ]
        .iter()
        .all(|key| options.get(*key).is_none())
}

/// New fields absent = the explicit defaults (`target`, `simple`, `bounds: {}`), to the last bit. In `simple` the
/// `korea`-only values (deduction, withholding) have no effect either.
fn inv32(ctx: &Ctx, rep: &mut Reporter) {
    let mut portfolio = ctx.case.portfolio_raw.clone();
    portfolio["bounds"] = serde_json::json!({});
    let mut options = ctx.case.options_raw.clone();
    options["contributionPolicy"] = serde_json::json!("target");
    options["taxMode"] = serde_json::json!("simple");
    options["taxDeductionKrw"] = serde_json::json!(2_500_000);
    options["dividendWithholdingPct"] = serde_json::json!(15);
    let variants = [
        ("explicit defaults", options.clone()),
        ("simple ignores the korea values", {
            let mut other = options.clone();
            other["taxDeductionKrw"] = serde_json::json!(0);
            other["dividendWithholdingPct"] = serde_json::json!(0);
            other
        }),
    ];
    for (label, options) in variants {
        let parsed = (
            serde_json::from_value::<Portfolio>(portfolio.clone()),
            serde_json::from_value::<BacktestOptions>(options),
        );
        let (Ok(portfolio), Ok(options)) = parsed else {
            rep.that(
                false,
                &format!("{label}: parse"),
                "the explicit form does not parse",
            );
            continue;
        };
        let again = run_with(ctx.prepared, &portfolio, &options);
        same_results(rep, label, &ctx.outcome, &again, 0.0, &[]);
    }
}

/* ------------------------------------------------------------------ INV-33 */

fn inv33_applies(ctx: &Ctx) -> bool {
    ctx.ok() && is_band_or_composite(&ctx.rule)
}

/// Bounds equal to the band on every held asset (`target% -/+ bandPct`, clamped to [0, 100]) change nothing: the run
/// equals the run without bounds. Cases with a decision row whose deviation is within 1e-12 of the band are left out:
/// there `w < minPct/100` and `target - w > band` may differ in the last bit.
fn inv33(ctx: &Ctx, rep: &mut Reporter) {
    let Some((_, band_pct)) = rule_policy_and_band(&ctx.rule) else {
        return;
    };
    let plain_run = run_with(ctx.prepared, &portfolio_with_bounds(ctx, None), ctx.opts());
    let BacktestOutcome::Ok(base) = &plain_run else {
        rep.that(false, "the run without bounds", "failed");
        return;
    };
    let knife_edge = decision_rows(ctx).into_iter().any(|d| {
        (0..ctx.k).any(|a| {
            let deviation = (base.weights[d * ctx.k + a] - base.target_weights[a]).abs();
            (deviation - band_pct / 100.0).abs() < 1e-12
        })
    });
    if knife_edge {
        return;
    }
    let as_bounds = run_with(
        ctx.prepared,
        &portfolio_with_bounds(ctx, Some(spread_bounds(ctx, band_pct))),
        ctx.opts(),
    );
    same_results(
        rep,
        "band written as bounds vs no bounds",
        &plain_run,
        &as_bounds,
        0.0,
        &[],
    );
}

/* ------------------------------------------------------------------ INV-34 */

fn inv34_applies(ctx: &Ctx) -> bool {
    ctx.ok() && !is_band_or_composite(&ctx.rule)
}

/// `none`, `calendar` and `interval` do not judge, so bounds change no number; the only difference is the warning
/// `bounds_unused`.
fn inv34(ctx: &Ctx, rep: &mut Reporter) {
    let plain_run = run_with(ctx.prepared, &portfolio_with_bounds(ctx, None), ctx.opts());
    let with = run_with(
        ctx.prepared,
        &portfolio_with_bounds(ctx, Some(spread_bounds(ctx, 5.0))),
        ctx.opts(),
    );
    let (BacktestOutcome::Ok(a), BacktestOutcome::Ok(b)) = (&plain_run, &with) else {
        rep.that(false, "both runs succeed", "one of them failed");
        return;
    };
    same_results(
        rep,
        "bounds vs none (numbers)",
        &plain_run,
        &with,
        0.0,
        &["warnings"],
    );
    let mut want = warning_codes(a);
    want.push(String::from("bounds_unused"));
    want.sort();
    rep.that(
        warning_codes(b) == want,
        "the warnings gain exactly bounds_unused",
        &format!("{:?} vs {:?}", warning_codes(b), want),
    );
}

/* ------------------------------------------------------------------ INV-35, INV-36 */

/// Flow rows on which no event happens: the contribution is the only thing that moved the holdings after step 2, so
/// the row's weights show the purchase directly.
fn event_free_flow_rows(ctx: &Ctx) -> Vec<usize> {
    let r = ctx.res();
    let event_rows: HashSet<usize> = r.rebalances.iter().map(|ev| ctx.row_of[&ev.date]).collect();
    (1..ctx.n)
        .filter(|&d| is_flow_row(ctx, d) && !event_rows.contains(&d))
        .collect()
}

fn inv35_applies(ctx: &Ctx) -> bool {
    ctx.ok() && is_shortfall(ctx) && !ctx.opts().real && !event_free_flow_rows(ctx).is_empty()
}

/// A shortfall contribution never sells and spends exactly `C / (1 + c)`: `delta_a = weights[d][a] * value[d] - h_a`
/// is at least 0 and sums to the net purchase.
fn inv35(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    for d in event_free_flow_rows(ctx) {
        let (_, h) = holdings_after_market(ctx, d);
        let value = r.value[d];
        let scale = 1.0f64.max(value);
        let n = flow_display(ctx, d) / (1.0 + ctx.rate);
        let mut sum = 0.0;
        for a in 0..ctx.k {
            let delta = r.weights[d * ctx.k + a] * value - h[a];
            sum += delta;
            rep.that(
                delta >= -TOL * scale,
                &format!("row {} {} is not sold", r.dates[d], r.asset_ids[a]),
                &delta.to_string(),
            );
        }
        rep.near_s(
            &format!("row {} purchases sum to C/(1+c)", r.dates[d]),
            sum,
            n,
            TOL,
            scale,
        );
    }
}

/// The purchases equal an independent bisection of the level fill, and a bought asset ends at or under its target
/// share of `H + N` (해석 확정 13.2a).
fn inv36(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    for d in event_free_flow_rows(ctx) {
        let (_, h) = holdings_after_market(ctx, d);
        let value = r.value[d];
        let scale = 1.0f64.max(value);
        let n = flow_display(ctx, d) / (1.0 + ctx.rate);
        let want = level_fill(&h, &r.target_weights, n);
        let after_total: f64 = h.iter().sum::<f64>() + n;
        for a in 0..ctx.k {
            let delta = r.weights[d * ctx.k + a] * value - h[a];
            rep.near_s(
                &format!(
                    "row {} {} purchase vs level fill",
                    r.dates[d], r.asset_ids[a]
                ),
                delta,
                want[a],
                TOL,
                scale,
            );
            if delta > 1e-9 * scale {
                rep.that(
                    (h[a] + delta) / after_total <= r.target_weights[a] + 1e-9,
                    &format!(
                        "row {} {} bought past its target",
                        r.dates[d], r.asset_ids[a]
                    ),
                    &format!(
                        "{} of {}",
                        (h[a] + delta) / after_total,
                        r.target_weights[a]
                    ),
                );
            }
        }
    }
}

/* ------------------------------------------------------------------ INV-37 */

fn inv37_applies(ctx: &Ctx) -> bool {
    let o = ctx.opts();
    ctx.ok()
        && o.contribution_policy == "target"
        && (o.monthly_contribution_usd == 0.0 || ctx.k == 1 || o.initial_usd == 0.0)
}

/// Where the level fill has nothing to decide it equals the target purchase: no contribution at all (exactly the same
/// run), one asset, and an empty portfolio before the first contribution (the prefix up to and including the first
/// funded row).
fn inv37(ctx: &Ctx, rep: &mut Reporter) {
    let o = ctx.opts();
    let Some(shortfall) = variant(
        ctx,
        rep,
        "shortfall",
        |x| x.contribution_policy = String::from("shortfall"),
        &[],
    ) else {
        return;
    };
    let r = ctx.res();
    if o.monthly_contribution_usd == 0.0 {
        same_ok_results(
            rep,
            "no contribution: shortfall vs target",
            r,
            &shortfall,
            0.0,
            &[],
        );
        return;
    }
    if ctx.k == 1 {
        same_ok_results(
            rep,
            "one asset: shortfall vs target",
            r,
            &shortfall,
            1e-12,
            &[],
        );
        return;
    }
    let f = first_funded_row(ctx);
    let k = ctx.k;
    for (name, a, b) in [
        ("value", &r.value[..=f], &shortfall.value[..=f]),
        ("twr", &r.twr[..=f], &shortfall.twr[..=f]),
        (
            "dailyReturns",
            &r.daily_returns[..=f],
            &shortfall.daily_returns[..=f],
        ),
        (
            "weights",
            &r.weights[..(f + 1) * k],
            &shortfall.weights[..(f + 1) * k],
        ),
    ] {
        for (j, (x, y)) in a.iter().zip(b).enumerate() {
            rep.near(
                &format!("through the first contribution: {name}[{j}]"),
                *x,
                *y,
                1e-12,
            );
        }
    }
}

/* ------------------------------------------------------------------ korea: replay, INV-38 ... INV-43 */

fn f_tax(ctx: &Ctx, x: f64) -> f64 {
    ctx.tax * (x - ctx.opts().tax_deduction_krw).max(0.0)
}

/// One event of the replay: the realized gain in won recomputed from the trades and the rebuilt basis, the size of its
/// terms (the scale of the rounding noise), and the won tax the yearly formula gives for it.
struct EventReplay {
    index: usize,
    realized: f64,
    size: f64,
    kappa: f64,
    want_tax_krw: f64,
}

/// What INV-40 rebuilds from the result: the events' won amounts, the yearly dividends in won, whether the basis was
/// clipped, the unrealized gain, and the worst gain/loss of any single sold asset relative to the size of its terms
/// (INV-39 needs it non-negative).
struct BasisReplay {
    events: Vec<EventReplay>,
    dividend_by_year: BTreeMap<i64, f64>,
    clipped: bool,
    min_relative_gain: f64,
    unrealized: f64,
    unrealized_size: f64,
}

/// Rebuilds the won moving-average basis `B_a` from the result (CONTRACT 해석 확정 14) with nothing but the result's own
/// rows (`weights`, `value`, the events' pre-trade holdings and trades) and the dataset. It reads no `korea` field of
/// the result, so it can run on any result; the yearly tax uses the deduction and rate of the options.
fn basis_replay(ctx: &Ctx) -> BasisReplay {
    let r = ctx.res();
    let k = ctx.k;
    let o = ctx.opts();
    let mut out = BasisReplay {
        events: Vec::new(),
        dividend_by_year: BTreeMap::new(),
        clipped: false,
        min_relative_gain: 0.0,
        unrealized: 0.0,
        unrealized_size: 0.0,
    };
    let kappa_start = kappa(ctx, ctx.s);
    let mut basis: Vec<f64> = r
        .target_weights
        .iter()
        .map(|t| t * o.initial_usd / (1.0 + ctx.rate) * kappa_start)
        .collect();
    let event_at: HashMap<usize, usize> = r
        .rebalances
        .iter()
        .enumerate()
        .map(|(j, ev)| (ctx.row_of[&ev.date], j))
        .collect();
    let mut cumulative: BTreeMap<i64, f64> = BTreeMap::new();
    for d in 1..ctx.n {
        let i = ctx.s + d;
        let kap = kappa(ctx, i);
        let year = year_of(&r.dates[d]);
        if r.value[d - 1] > 0.0 {
            let (marked, _) = holdings_after_market(ctx, d);
            for a in 0..k {
                let y = held_yield(ctx, &r.asset_ids[a], i);
                if y == 0.0 {
                    continue;
                }
                let paid = marked[a] * y / (1.0 + y);
                if y > 0.0 {
                    *out.dividend_by_year.entry(year).or_insert(0.0) += paid * kap;
                }
                if o.reinvest_distributions {
                    basis[a] += paid * kap;
                    if basis[a] < 0.0 {
                        basis[a] = 0.0;
                        out.clipped = true;
                    }
                }
            }
        }
        if is_flow_row(ctx, d) {
            let buys = contribution_buys(ctx, d);
            for a in 0..k {
                basis[a] += buys[a] * kap;
            }
        }
        let Some(&j) = event_at.get(&d) else { continue };
        let ev = &r.rebalances[j];
        let mut realized = 0.0;
        let mut size = 0.0;
        for a in 0..k {
            let held = ev.pre_weights[a] * ev.pre_value;
            let trade = ev.trades[a];
            if trade < 0.0 {
                let sold = -trade;
                let gain = sold * kap - (sold / held) * basis[a];
                let terms = sold * kap + (sold / held) * basis[a];
                out.min_relative_gain = out.min_relative_gain.min(gain / 1.0f64.max(terms));
                realized += gain;
                size += terms;
                basis[a] *= (held + trade) / held;
            } else {
                basis[a] += trade * kap;
            }
        }
        let before = *cumulative.get(&year).unwrap_or(&0.0);
        *cumulative.entry(year).or_insert(0.0) += realized;
        out.events.push(EventReplay {
            index: j,
            realized,
            size,
            kappa: kap,
            want_tax_krw: f_tax(ctx, before + realized) - f_tax(ctx, before),
        });
    }
    // Unrealized gain of the assets only (cash is not taxed, 계약 "타입" 문단): sum of (h_a * kappa_end - B_a).
    let end_kap = kappa(ctx, ctx.e);
    for a in 0..k {
        let held = r.weights[(ctx.n - 1) * k + a] * r.value[ctx.n - 1];
        out.unrealized += held * end_kap - basis[a];
        out.unrealized_size += (held * end_kap).abs() + basis[a].abs();
    }
    out
}

/// INV-40: the replay against the result's own `korea` fields.
struct Replay {
    rep: Reporter,
    clipped: bool,
    min_relative_gain: f64,
    dividend_by_year: BTreeMap<i64, f64>,
}

fn replay(ctx: &Ctx) -> Replay {
    let r = ctx.res();
    let o = ctx.opts();
    let v = plain(r);
    let events_json = v["rebalances"].as_array().cloned().unwrap_or_default();
    let basis = basis_replay(ctx);
    let mut rep = Reporter::new();
    for e in &basis.events {
        let ev = &r.rebalances[e.index];
        let at = format!("event {}", ev.date);
        let got_gain = json_f64(&events_json[e.index]["realizedGainKrw"], "realizedGainKrw");
        let got_tax_krw = json_f64(&events_json[e.index]["taxKrw"], "taxKrw");
        rep.near_s(
            &format!("{at} realizedGainKrw"),
            got_gain,
            e.realized,
            TOL,
            e.size,
        );
        rep.near_s(
            &format!("{at} taxKrw"),
            got_tax_krw,
            e.want_tax_krw,
            TOL,
            e.size,
        );
        if !o.real {
            rep.near_s(
                &format!("{at} tax = taxKrw / kappa"),
                ev.tax,
                e.want_tax_krw / e.kappa,
                TOL,
                ev.pre_value,
            );
        }
    }
    if !o.real {
        let got = json_f64(
            &v["taxEstimate"]["unrealizedGainKrw"]["movingAverage"],
            "unrealizedGainKrw.movingAverage",
        );
        rep.near_s(
            "unrealizedGainKrw.movingAverage",
            got,
            basis.unrealized,
            TOL,
            basis.unrealized_size,
        );
    }
    let flag = v["taxEstimate"]["basisClipped"].as_bool();
    // The flag also reports a clip of the FIFO lots, which can differ from the moving average once lots were sold, so a
    // true flag without a clip in this replay is allowed when the FIFO columns exist.
    let has_fifo = v["taxEstimate"]["unrealizedGainKrw"].get("fifo").is_some();
    rep.that(
        !basis.clipped || flag == Some(true),
        "basisClipped is true when the basis was clipped",
        &format!("replay clipped, flag {flag:?}"),
    );
    rep.that(
        basis.clipped || flag == Some(false) || has_fifo,
        "basisClipped is false when nothing was clipped",
        &format!("replay did not clip, flag {flag:?}"),
    );
    Replay {
        rep,
        clipped: basis.clipped,
        min_relative_gain: basis.min_relative_gain,
        dividend_by_year: basis.dividend_by_year,
    }
}

fn korea_ok(ctx: &Ctx) -> bool {
    ctx.ok() && is_korea(ctx)
}

fn inv38_applies(ctx: &Ctx) -> bool {
    korea_ok(ctx)
}

/// Yearly tax: per calendar year the event taxes add up to `f(sum of realized gains)` (so the deduction is used once a
/// year, losses net inside the year, nothing carries over), `byYear` says the same, and every year from the start year
/// to the end year has a row.
fn inv38(ctx: &Ctx, rep: &mut Reporter) {
    let r = ctx.res();
    let v = plain(r);
    let estimate = &v["taxEstimate"];
    if estimate.is_null() {
        rep.that(false, "taxEstimate is present in a korea result", "");
        return;
    }
    let o = ctx.opts();
    rep.that(
        estimate["estimate"] == true,
        "taxEstimate.estimate is true",
        "",
    );
    rep.near(
        "taxEstimate.ratePct",
        json_f64(&estimate["ratePct"], "ratePct"),
        o.tax_rate_pct,
        1e-12,
    );
    rep.near(
        "taxEstimate.deductionKrw",
        json_f64(&estimate["deductionKrw"], "deductionKrw"),
        o.tax_deduction_krw,
        1e-12,
    );
    let rows = estimate["byYear"].as_array().cloned().unwrap_or_default();
    let years: Vec<i64> = rows.iter().filter_map(|row| row["year"].as_i64()).collect();
    let want_years: Vec<i64> = (year_of(&r.dates[0])..=year_of(&r.dates[ctx.n - 1])).collect();
    rep.that(
        years == want_years,
        "byYear has a row for every year from the start to the end",
        &format!("{years:?} vs {want_years:?}"),
    );
    let events = v["rebalances"].as_array().cloned().unwrap_or_default();
    let mut total = 0.0;
    let mut total_scale = 0.0;
    for row in &rows {
        let Some(year) = row["year"].as_i64() else {
            continue;
        };
        let mine: Vec<&Value> = events
            .iter()
            .filter(|ev| ev["date"].as_str().is_some_and(|d| year_of(d) == year))
            .collect();
        let gains: Vec<f64> = mine
            .iter()
            .map(|ev| {
                json_f64(
                    &ev["realizedGainKrw"],
                    &format!("{year} event realizedGainKrw"),
                )
            })
            .collect();
        let taxes: Vec<f64> = mine
            .iter()
            .map(|ev| json_f64(&ev["taxKrw"], &format!("{year} event taxKrw")))
            .collect();
        let realized: f64 = gains.iter().sum();
        let scale: f64 = gains.iter().map(|g| g.abs()).sum();
        let want_tax = f_tax(ctx, realized);
        rep.near_s(
            &format!("{year} realizedGainKrw"),
            json_f64(&row["realizedGainKrw"], "realized"),
            realized,
            TOL,
            scale,
        );
        rep.near_s(
            &format!("{year} taxableKrw = max(0, realized - deduction)"),
            json_f64(&row["taxableKrw"], "taxable"),
            (realized - o.tax_deduction_krw).max(0.0),
            TOL,
            scale,
        );
        let year_tax = json_f64(&row["taxKrw"], "taxKrw");
        rep.near_s(
            &format!("{year} byYear taxKrw = f(realized)"),
            year_tax,
            want_tax,
            TOL,
            scale,
        );
        rep.near_s(
            &format!("{year} the event taxes add up to f(realized)"),
            taxes.iter().sum(),
            want_tax,
            TOL,
            scale,
        );
        rep.that(
            year_tax >= -1e-9,
            &format!("{year} yearly won tax is not negative"),
            &year_tax.to_string(),
        );
        // Running: each event's tax is the change of f over the year's cumulative gain (the deduction is not per event).
        let mut running = 0.0;
        for (gain, tax) in gains.iter().zip(&taxes) {
            let want = f_tax(ctx, running + gain) - f_tax(ctx, running);
            rep.near_s(
                &format!("{year} event taxKrw is f(X + gain) - f(X)"),
                *tax,
                want,
                TOL,
                scale,
            );
            running += gain;
        }
        total += year_tax;
        total_scale += scale;
        if let (Some(fifo_gain), Some(fifo_tax)) = (
            row["fifoRealizedGainKrw"].as_f64(),
            row["fifoTaxKrw"].as_f64(),
        ) {
            rep.near_s(
                &format!("{year} fifoTaxKrw = f(fifoRealized)"),
                fifo_tax,
                f_tax(ctx, fifo_gain),
                TOL,
                fifo_gain.abs(),
            );
        }
    }
    rep.near_s(
        "total.taxKrw is the sum of the yearly rows",
        json_f64(&estimate["total"]["taxKrw"], "total.taxKrw"),
        total,
        TOL,
        total_scale,
    );
}

fn inv39_applies(ctx: &Ctx) -> bool {
    let o = ctx.opts();
    korea_ok(ctx) && o.fx_mode == "fxApplied" && !o.real && o.tax_deduction_krw == 0.0 && {
        let rp = replay(ctx);
        !rp.clipped && rp.min_relative_gain >= -1e-9
    }
}

/// Same trades, `fxApplied`, no deduction, no basis clip and no loss on any sold asset: `korea` and `simple` give the
/// same events and path (해석 확정 15.5). The condition is per asset, not per event: `simple` clamps each asset's gain
/// at 0 while `korea` nets them.
fn inv39(ctx: &Ctx, rep: &mut Reporter) {
    let Some(simple) = variant(
        ctx,
        rep,
        "simple",
        |x| x.tax_mode = String::from("simple"),
        &[],
    ) else {
        return;
    };
    same_ok_results(
        rep,
        "korea vs simple",
        ctx.res(),
        &simple,
        1e-9,
        &["warnings", "taxEstimate", "realizedGainKrw", "taxKrw"],
    );
}

fn inv40_applies(ctx: &Ctx) -> bool {
    korea_ok(ctx) && !ctx.opts().real
}

/// The won moving-average replay (see `replay`): realized gains, won taxes, the dollar tax, the unrealized gain and the
/// clip flag all follow from the result's own rows.
fn inv40(ctx: &Ctx, rep: &mut Reporter) {
    let rp = replay(ctx);
    rep.items.extend(rp.rep.items);
    rep.max_err = rep.max_err.max(rp.rep.max_err);
}

fn fifo_present(estimate: &Value) -> bool {
    estimate["unrealizedGainKrw"].get("fifo").is_some()
        && estimate["byYear"].as_array().is_some_and(|rows| {
            rows.iter()
                .all(|r| r.get("fifoRealizedGainKrw").is_some() && r.get("fifoTaxKrw").is_some())
        })
}

fn inv41_applies(ctx: &Ctx) -> bool {
    korea_ok(ctx) && plain(ctx.res())["taxEstimate"]["basisClipped"] == false
}

/// FIFO reference columns: realized + unrealized is the same under both methods (it is `sales + end value - total
/// cost`), and with one event, no contribution and no reinvested distribution every asset has a single lot, so the two
/// methods give the same realized gain, tax and unrealized gain.
fn inv41(ctx: &Ctx, rep: &mut Reporter) {
    let v = plain(ctx.res());
    let estimate = &v["taxEstimate"];
    if !fifo_present(estimate) {
        rep.that(
            false,
            "the FIFO reference columns are present",
            "byYear[].fifoRealizedGainKrw/fifoTaxKrw and unrealizedGainKrw.fifo",
        );
        return;
    }
    let rows = estimate["byYear"].as_array().cloned().unwrap_or_default();
    let realized: f64 = rows
        .iter()
        .filter_map(|r| r["realizedGainKrw"].as_f64())
        .sum();
    let fifo_realized: f64 = rows
        .iter()
        .filter_map(|r| r["fifoRealizedGainKrw"].as_f64())
        .sum();
    let unrealized = estimate["unrealizedGainKrw"]["movingAverage"]
        .as_f64()
        .unwrap_or(f64::NAN);
    let fifo_unrealized = estimate["unrealizedGainKrw"]["fifo"]
        .as_f64()
        .unwrap_or(f64::NAN);
    let scale = rows
        .iter()
        .filter_map(|r| r["realizedGainKrw"].as_f64().map(f64::abs))
        .sum::<f64>()
        + rows
            .iter()
            .filter_map(|r| r["fifoRealizedGainKrw"].as_f64().map(f64::abs))
            .sum::<f64>()
        + unrealized.abs()
        + fifo_unrealized.abs();
    rep.near_s(
        "realized + unrealized is the same for both methods",
        realized + unrealized,
        fifo_realized + fifo_unrealized,
        TOL,
        scale,
    );
    let o = ctx.opts();
    let one_lot = ctx.res().rebalances.len() == 1
        && o.monthly_contribution_usd == 0.0
        && (!o.reinvest_distributions || !distributions_in_range(ctx));
    if one_lot {
        for row in &rows {
            let year = row["year"].as_i64().unwrap_or(0);
            rep.near_s(
                &format!("{year} single lot: fifo realized = moving average"),
                row["fifoRealizedGainKrw"].as_f64().unwrap_or(f64::NAN),
                row["realizedGainKrw"].as_f64().unwrap_or(f64::NAN),
                TOL,
                scale,
            );
            rep.near_s(
                &format!("{year} single lot: fifo tax = moving average tax"),
                row["fifoTaxKrw"].as_f64().unwrap_or(f64::NAN),
                row["taxKrw"].as_f64().unwrap_or(f64::NAN),
                TOL,
                scale,
            );
        }
        rep.near_s(
            "single lot: fifo unrealized = moving average",
            fifo_unrealized,
            unrealized,
            TOL,
            scale,
        );
    }
}

fn inv42_applies(ctx: &Ctx) -> bool {
    korea_ok(ctx)
}

/// Blanks the three places the withholding estimate shows up so the rest of two results can be compared exactly.
fn blank_withholding(value: &mut Value) {
    let Some(estimate) = value.get_mut("taxEstimate") else {
        return;
    };
    estimate["withholdingPct"] = Value::Null;
    if let Some(rows) = estimate.get_mut("byYear").and_then(Value::as_array_mut) {
        for row in rows {
            row["withholdingKrw"] = Value::Null;
        }
    }
    estimate["total"]["withholdingKrw"] = Value::Null;
}

/// The withholding estimate is display only: `withholdingKrw = dividendKrw * pct / 100`, `dividendKrw` is the sum of
/// the positive distributions in won (rebuilt by the replay), and changing the percentage changes nothing else, to the
/// last bit.
fn inv42(ctx: &Ctx, rep: &mut Reporter) {
    let o = ctx.opts();
    let v = plain(ctx.res());
    let estimate = &v["taxEstimate"];
    rep.near(
        "taxEstimate.withholdingPct",
        json_f64(&estimate["withholdingPct"], "withholdingPct"),
        o.dividend_withholding_pct,
        1e-12,
    );
    let rows = estimate["byYear"].as_array().cloned().unwrap_or_default();
    let mut total = 0.0;
    let mut total_scale = 0.0;
    let rp = if o.real { None } else { Some(replay(ctx)) };
    for row in &rows {
        let year = row["year"].as_i64().unwrap_or(0);
        let dividend = json_f64(&row["dividendKrw"], "dividendKrw");
        let held_back = json_f64(&row["withholdingKrw"], "withholdingKrw");
        rep.that(
            dividend >= 0.0,
            &format!("{year} dividendKrw is not negative"),
            &dividend.to_string(),
        );
        rep.near_s(
            &format!("{year} withholdingKrw = dividendKrw * pct / 100"),
            held_back,
            dividend * o.dividend_withholding_pct / 100.0,
            1e-12,
            dividend,
        );
        if let Some(rp) = &rp {
            let want = rp.dividend_by_year.get(&year).copied().unwrap_or(0.0);
            rep.near_s(
                &format!("{year} dividendKrw vs the positive distributions"),
                dividend,
                want,
                TOL,
                want,
            );
        }
        total += held_back;
        total_scale += held_back.abs();
    }
    rep.near_s(
        "total.withholdingKrw is the sum of the yearly rows",
        json_f64(&estimate["total"]["withholdingKrw"], "total.withholdingKrw"),
        total,
        1e-12,
        total_scale,
    );
    let other_pct = if o.dividend_withholding_pct == 0.0 {
        27.5
    } else {
        0.0
    };
    let Some(other) = variant(
        ctx,
        rep,
        "other withholding percentage",
        |x| x.dividend_withholding_pct = other_pct,
        &[],
    ) else {
        return;
    };
    let (mut a, mut b) = (v.clone(), plain(&other));
    blank_withholding(&mut a);
    blank_withholding(&mut b);
    let mut diffs = Vec::new();
    let mut seen = 0.0;
    diff_values(
        &a,
        &b,
        0.0,
        "result",
        &mut diffs,
        &HashSet::new(),
        &mut seen,
    );
    for line in diffs {
        rep.that(
            false,
            &format!("withholding leaks into the path: {line}"),
            "",
        );
    }
}

fn inv43_applies(ctx: &Ctx) -> bool {
    korea_ok(ctx) && has_events(ctx)
}

/// The post-trade equation as it shows in each event: `postValue = preValue - cost - tax` with the signed tax, the
/// dollar tax is the won tax over the day's rate (times the day's display factor; for `real` only the sign and the
/// ledger are checked), and a refund makes the post-trade value larger than `preValue - cost`.
fn inv43(ctx: &Ctx, rep: &mut Reporter) {
    let v = plain(ctx.res());
    let events = v["rebalances"].as_array().cloned().unwrap_or_default();
    for (ev, json) in ctx.res().rebalances.iter().zip(&events) {
        let at = format!("event {}", ev.date);
        rep.near(
            &format!("{at} postValue = preValue - cost - tax"),
            ev.post_value,
            ev.pre_value - ev.cost - ev.tax,
            TOL,
        );
        let tax_krw = json_f64(&json["taxKrw"], &format!("{at} taxKrw"));
        if !ctx.opts().real {
            rep.near_s(
                &format!("{at} tax = taxKrw / kappa"),
                ev.tax,
                tax_krw / kappa(ctx, ev.date_index),
                TOL,
                ev.pre_value,
            );
        }
        rep.that(
            ev.tax == 0.0 || tax_krw == 0.0 || (ev.tax < 0.0) == (tax_krw < 0.0),
            &format!("{at} tax and taxKrw have the same sign"),
            &format!("{} vs {tax_krw}", ev.tax),
        );
        if tax_krw < 0.0 {
            rep.that(
                ev.post_value > ev.pre_value - ev.cost,
                &format!("{at} a refund raises the post-trade value above preValue - cost"),
                &format!("{} vs {}", ev.post_value, ev.pre_value - ev.cost),
            );
        }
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
        Invariant {
            id: "INV-32",
            applies: inv32_applies,
            check: inv32,
        },
        Invariant {
            id: "INV-33",
            applies: inv33_applies,
            check: inv33,
        },
        Invariant {
            id: "INV-34",
            applies: inv34_applies,
            check: inv34,
        },
        Invariant {
            id: "INV-35",
            applies: inv35_applies,
            check: inv35,
        },
        Invariant {
            id: "INV-36",
            applies: inv35_applies,
            check: inv36,
        },
        Invariant {
            id: "INV-37",
            applies: inv37_applies,
            check: inv37,
        },
        Invariant {
            id: "INV-38",
            applies: inv38_applies,
            check: inv38,
        },
        Invariant {
            id: "INV-39",
            applies: inv39_applies,
            check: inv39,
        },
        Invariant {
            id: "INV-40",
            applies: inv40_applies,
            check: inv40,
        },
        Invariant {
            id: "INV-41",
            applies: inv41_applies,
            check: inv41,
        },
        Invariant {
            id: "INV-42",
            applies: inv42_applies,
            check: inv42,
        },
        Invariant {
            id: "INV-43",
            applies: inv43_applies,
            check: inv43,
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

/// The 152 cases of M1/M2 (no family). `inv_01` ... `inv_34` and the coverage tests run on these.
fn contexts() -> Vec<Ctx<'static>> {
    suite()
        .cases
        .iter()
        .filter(|c| c.family.is_none())
        .map(|c| build_ctx(c, suite()))
        .collect()
}

/// The cases of one M3 family (`bounds`, `shortfall`, `korea`).
fn family_contexts(family: &str) -> Vec<Ctx<'static>> {
    suite()
        .cases
        .iter()
        .filter(|c| c.family.as_deref() == Some(family))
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
    // INV-32 on the 152 cases of M1/M2 (passes as soon as the new fields parse).
    inv_32_absent_fields_equal_explicit_defaults => "INV-32",
}

/* ------------------------------------------------------------------ M3 tests
 *
 * One test per rule family, so the integration branch shows which rule is missing: the bounds tests (M3-3a) can pass
 * while `m3_shortfall_*` (M3-3b) and `m3_korea_*` (M3-3c) fail, and `m3_fifo_*` (M3-3d) waits for the FIFO columns.
 * Every one of them first demands that the cases which expect a result got one; a refusal of a rule the engine does
 * not build yet is reported with the engine's own reason instead of the case silently dropping out of an invariant.
 */

fn first_lines(lines: &[String], limit: usize) -> String {
    let mut shown: Vec<&str> = lines.iter().take(limit).map(String::as_str).collect();
    let extra = lines.len().saturating_sub(limit);
    let tail = format!("... and {extra} more");
    if extra > 0 {
        shown.push(&tail);
    }
    shown.join("\n")
}

/// Runs the invariants `ids` over `contexts`; a violation, or a case that expects a result and got none, fails.
fn check_on(what: &str, ids: &[&str], contexts: &[Ctx]) {
    let refused: Vec<String> = contexts
        .iter()
        .filter(|c| c.case.expect_failure.is_none() && !c.ok())
        .map(|c| {
            let failure = c.outcome.failure();
            format!(
                "[{}] expected a result, got {}: {}",
                c.case.id,
                failure.map_or("?", |f| f.reason.as_str()),
                failure.map_or("", |f| f.message.as_str())
            )
        })
        .collect();
    assert!(
        refused.is_empty(),
        "{what}: {} of {} cases did not run:\n{}",
        refused.len(),
        contexts.len(),
        first_lines(&refused, 4)
    );
    let invs = invariants();
    let mut violations = Vec::new();
    for id in ids {
        let inv = invs.iter().find(|i| i.id == *id).expect("known invariant");
        let run = run_invariant(inv, contexts);
        violations.extend(
            run.found
                .iter()
                .map(|v| format!("{} [{}] {}", v.invariant, v.case_id, v.message)),
        );
    }
    assert!(
        violations.is_empty(),
        "{what}: {} violation(s):\n{}",
        violations.len(),
        first_lines(&violations, 20)
    );
}

fn ids_up_to(last: usize) -> Vec<&'static str> {
    invariants()
        .iter()
        .map(|i| i.id)
        .filter(|id| id[4..].parse::<usize>().expect("number") <= last)
        .collect()
}

fn with_family(base_too: bool, family: &str) -> Vec<Ctx<'static>> {
    let mut all = if base_too { contexts() } else { Vec::new() };
    all.extend(family_contexts(family));
    all
}

// INV-33 and INV-34 run on the 152 base cases and on the bounds family (M3-3a, passes now). The same invariants run
// again on the shortfall and korea families inside their `m3_*_cases_satisfy_*` tests.
#[test]
fn inv_33_a_band_written_as_bounds_changes_nothing() {
    check_on("INV-33", &["INV-33"], &with_family(true, "bounds"));
}

#[test]
fn inv_34_bounds_on_a_fixed_schedule_only_warn() {
    check_on("INV-34", &["INV-34"], &with_family(true, "bounds"));
}

#[test]
fn m3_bounds_cases_satisfy_inv_01_to_34() {
    check_on("bounds family", &ids_up_to(34), &family_contexts("bounds"));
}

#[test]
fn m3_shortfall_inv_35_no_sale_and_exact_total() {
    check_on("INV-35", &["INV-35"], &family_contexts("shortfall"));
}

#[test]
fn m3_shortfall_inv_36_level_fill_oracle() {
    check_on("INV-36", &["INV-36"], &family_contexts("shortfall"));
}

#[test]
fn m3_shortfall_inv_37_equals_target_where_there_is_nothing_to_decide() {
    check_on("INV-37", &["INV-37"], &contexts());
}

#[test]
fn m3_shortfall_cases_satisfy_inv_01_to_36() {
    let mut ids = ids_up_to(34);
    ids.extend(["INV-35", "INV-36"]);
    check_on("shortfall family", &ids, &family_contexts("shortfall"));
}

#[test]
fn m3_korea_inv_38_yearly_tax() {
    check_on("INV-38", &["INV-38"], &family_contexts("korea"));
}

#[test]
fn m3_korea_inv_39_equals_simple_without_deduction_and_losses() {
    check_on("INV-39", &["INV-39"], &family_contexts("korea"));
}

#[test]
fn m3_korea_inv_40_won_basis_replay() {
    check_on("INV-40", &["INV-40"], &family_contexts("korea"));
}

#[test]
fn m3_korea_inv_42_withholding_estimate_stays_out_of_the_path() {
    check_on("INV-42", &["INV-42"], &family_contexts("korea"));
}

#[test]
fn m3_korea_inv_43_post_trade_equation_in_the_events() {
    check_on("INV-43", &["INV-43"], &family_contexts("korea"));
}

#[test]
fn m3_korea_cases_satisfy_inv_01_to_43_except_the_fifo_columns() {
    let mut ids = ids_up_to(34);
    ids.extend(["INV-38", "INV-39", "INV-40", "INV-42", "INV-43"]);
    check_on("korea family", &ids, &family_contexts("korea"));
}

#[test]
fn m3_fifo_inv_41_conservation_and_single_lot() {
    check_on("INV-41", &["INV-41"], &family_contexts("korea"));
}

#[test]
fn cases_json_is_well_formed() {
    let suite = suite();
    assert_eq!(suite.datasets.len(), 9, "eight M1 datasets and D09 (M3)");
    let base = suite.cases.iter().filter(|c| c.family.is_none()).count();
    assert_eq!(base, 152, "152 cases of M1/M2");
    let count = |family: &str| {
        suite
            .cases
            .iter()
            .filter(|c| c.family.as_deref() == Some(family))
            .count()
    };
    assert_eq!(
        (count("bounds"), count("shortfall"), count("korea")),
        (18, 14, 24),
        "the M3 cases by family"
    );
    assert_eq!(suite.cases.len(), 152 + 18 + 14 + 24);
    for c in suite.cases.iter().filter(|c| c.family.is_some()) {
        assert!(
            c.options_raw.is_object() && c.portfolio_raw.is_object(),
            "{}",
            c.id
        );
    }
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
    assert_eq!(invariant_ids.len(), 43, "43 invariants");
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
    // INV-35 and later need the M3 rules and run on the M3 families (`m3_*` tests); this summary covers the invariants
    // of the base suite plus INV-32 ... INV-34, which hold on the 152 base cases.
    let invs: Vec<Invariant> = invariants()
        .into_iter()
        .filter(|i| i.id[4..].parse::<usize>().expect("number") <= 34)
        .collect();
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

// Self-tests of the M3 helpers against engine behaviour that exists today (they pass before M3-3b and M3-3c land, so
// a failure of an `m3_*` invariant test cannot be blamed on the helpers).

#[test]
fn m3_helpers_basis_replay_reproduces_the_simple_tax_on_fx_applied_cases() {
    // On `fxApplied` runs the won basis is the dollar basis times the start rate, so with no loss anywhere in the run
    // the `simple` event tax is `rate * realized / kappa`.
    let mut cases = 0;
    let mut events = 0;
    let mut worst: f64 = 0.0;
    for c in contexts() {
        let o = c.opts();
        if !c.ok() || o.real || o.fx_mode != "fxApplied" || c.tax == 0.0 || !has_events(&c) {
            continue;
        }
        let bp = basis_replay(&c);
        if bp.min_relative_gain < -1e-12 {
            continue;
        }
        cases += 1;
        let r = c.res();
        for e in &bp.events {
            let ev = &r.rebalances[e.index];
            let want = c.tax * e.realized / e.kappa;
            worst = worst.max((ev.tax - want).abs() / ev.pre_value.max(1.0));
            events += 1;
        }
    }
    println!("basis replay: {cases} cases, {events} events, worst {worst:e}");
    assert!(cases >= 3 && events >= 15, "{cases} cases, {events} events");
    assert!(worst < 1e-9);
}

#[test]
fn m3_helpers_rebuilt_holdings_reproduce_the_target_contribution() {
    // INV-35/36 read a contribution as `weights[d] * value[d] - h_a` with `h_a` rebuilt from the previous row. On the
    // base cases (target policy) that difference must be `target * C / (1 + c)`.
    let mut rows = 0;
    let mut worst: f64 = 0.0;
    for c in contexts() {
        if !c.ok() || c.opts().real || c.opts().contribution_policy != "target" {
            continue;
        }
        let r = c.res();
        for d in event_free_flow_rows(&c) {
            if r.value[d - 1] <= 0.0 {
                continue;
            }
            let (_, h) = holdings_after_market(&c, d);
            let n = flow_display(&c, d) / (1.0 + c.rate);
            let want = contribution_buys(&c, d);
            for a in 0..c.k {
                let delta = r.weights[d * c.k + a] * r.value[d] - h[a];
                let err = (delta - want[a]).abs() / r.value[d].max(1.0);
                worst = worst.max(err);
                assert!(
                    err < 1e-9,
                    "{} row {d} asset {a}: {delta} vs {} (n {n})",
                    c.case.id,
                    want[a]
                );
            }
            rows += 1;
        }
    }
    println!("rebuilt holdings: {rows} flow rows, worst {worst:e}");
    assert!(rows > 100);
}

/* ------------------------------------------------------------------ M3 coverage
 *
 * Like `coverage_*` above, these keep the M3 cases honest: the invariants must apply to enough of them, and the cases
 * must contain what the invariants guard (bounds that change the events, shortfall rows with a partial fill, refunds,
 * a clipped basis, ...). The lower bounds are below what the cases give today.
 */

fn applies_count(id: &str, contexts: &[Ctx]) -> usize {
    let invs = invariants();
    let inv = invs.iter().find(|i| i.id == id).expect("invariant");
    contexts.iter().filter(|c| (inv.applies)(c)).count()
}

fn assert_ran(what: &str, contexts: &[Ctx]) {
    let refused: Vec<String> = contexts
        .iter()
        .filter(|c| c.case.expect_failure.is_none() && !c.ok())
        .map(|c| {
            let failure = c.outcome.failure();
            format!(
                "[{}] {}: {}",
                c.case.id,
                failure.map_or("?", |f| f.reason.as_str()),
                failure.map_or("", |f| f.message.as_str())
            )
        })
        .collect();
    assert!(
        refused.is_empty(),
        "{what}: {} cases did not run:\n{}",
        refused.len(),
        first_lines(&refused, 4)
    );
}

#[test]
fn m3_bounds_coverage_the_cases_make_the_bounds_matter() {
    let contexts = family_contexts("bounds");
    assert_ran("bounds family", &contexts);
    let changed = contexts
        .iter()
        .filter(|c| c.ok() && is_band_or_composite(&c.rule))
        .filter(|c| {
            let plain_run = run_with(c.prepared, &portfolio_with_bounds(c, None), c.opts());
            let dates = |o: &BacktestOutcome| -> Option<Vec<String>> {
                o.ok()
                    .map(|r| r.rebalances.iter().map(|e| e.date.clone()).collect())
            };
            dates(&plain_run) != dates(&c.outcome)
        })
        .count();
    let unused = contexts
        .iter()
        .filter(|c| c.ok() && warning_codes(c.res()).contains(&String::from("bounds_unused")))
        .count();
    let invalid = contexts
        .iter()
        .filter(|c| c.case.expect_failure.as_deref() == Some("invalid_bounds"))
        .count();
    let by_policy = |policy: &str| {
        contexts
            .iter()
            .filter(|c| rule_policy_and_band(&c.rule).is_some_and(|(p, _)| p == policy) && c.ok())
            .count()
    };
    println!(
        "bounds coverage: changedEvents {changed}, boundsUnused {unused}, invalid {invalid}, full {}, partial {}, INV-33 {}, INV-34 {}",
        by_policy("full"),
        by_policy("partial"),
        applies_count("INV-33", &contexts),
        applies_count("INV-34", &contexts)
    );
    assert!(
        changed >= 8,
        "cases whose events the bounds change: {changed}"
    );
    assert!(unused >= 3, "bounds_unused cases: {unused}");
    assert!(invalid >= 4, "invalid_bounds cases: {invalid}");
    assert!(by_policy("full") >= 3 && by_policy("partial") >= 3);
    assert!(applies_count("INV-33", &contexts) >= 8);
    assert!(applies_count("INV-34", &contexts) >= 3);
}

#[test]
fn m3_shortfall_coverage_the_cases_fill_partly_and_fully() {
    let contexts = family_contexts("shortfall");
    assert_ran("shortfall family", &contexts);
    let (mut rows, mut partial, mut full, mut with_event) = (0, 0, 0, 0);
    for c in contexts.iter().filter(|c| c.ok() && is_shortfall(c)) {
        let r = c.res();
        for d in event_free_flow_rows(c) {
            if c.opts().real {
                continue;
            }
            rows += 1;
            let (_, h) = holdings_after_market(c, d);
            let bought = (0..c.k)
                .filter(|&a| {
                    r.weights[d * c.k + a] * r.value[d] - h[a] > 1e-9 * r.value[d].max(1.0)
                })
                .count();
            if bought == c.k {
                full += 1;
            } else {
                partial += 1;
            }
        }
        let events: HashSet<usize> = r.rebalances.iter().map(|e| c.row_of[&e.date]).collect();
        with_event += (1..c.n)
            .filter(|&d| is_flow_row(c, d) && events.contains(&d))
            .count();
    }
    let reinvest_off_cash = contexts
        .iter()
        .filter(|c| {
            c.outcome
                .ok()
                .is_some_and(|r| r.cash_weight.iter().any(|w| *w != 0.0))
        })
        .count();
    let zero_initial = contexts
        .iter()
        .filter(|c| c.ok() && c.opts().initial_usd == 0.0)
        .count();
    println!(
        "shortfall coverage: eventFreeFlowRows {rows} (partial fill {partial}, every asset bought {full}), flowRowsWithEvent {with_event}, cashCases {reinvest_off_cash}, zeroInitial {zero_initial}, INV-35 {}",
        applies_count("INV-35", &contexts)
    );
    assert!(rows >= 150, "event-free flow rows: {rows}");
    assert!(
        partial >= 30,
        "rows where some asset is not bought: {partial}"
    );
    assert!(full >= 3, "rows where every asset is bought: {full}");
    assert!(
        with_event >= 5,
        "flow rows that also have an event: {with_event}"
    );
    assert!(
        reinvest_off_cash >= 2,
        "cases with reinvest-off cash: {reinvest_off_cash}"
    );
    assert!(zero_initial >= 1);
    assert!(applies_count("INV-35", &contexts) >= 10);
}

#[test]
fn m3_korea_coverage_the_cases_reach_refunds_clips_and_year_boundaries() {
    let contexts = family_contexts("korea");
    assert_ran("korea family", &contexts);
    let ran: Vec<&Ctx> = contexts.iter().filter(|c| c.ok()).collect();
    let estimates: Vec<Value> = ran.iter().map(|c| plain(c.res())).collect();
    let count = |f: &dyn Fn(&Ctx, &Value) -> bool| {
        ran.iter().zip(&estimates).filter(|(c, v)| f(c, v)).count()
    };
    let taxed = count(&|c, _| c.res().rebalances.iter().any(|e| e.tax > 0.0));
    let refunds = count(&|_, v| {
        v["rebalances"].as_array().is_some_and(|evs| {
            evs.iter()
                .any(|e| e["taxKrw"].as_f64().is_some_and(|t| t < 0.0))
        })
    });
    let multi_year = count(&|_, v| {
        v["taxEstimate"]["byYear"]
            .as_array()
            .is_some_and(|r| r.len() >= 2)
    });
    let clipped = count(&|_, v| v["taxEstimate"]["basisClipped"] == true);
    let fx_applied = count(&|c, _| c.opts().fx_mode == "fxApplied");
    let real = count(&|c, _| c.opts().real);
    let reinvest_off = count(&|c, _| !c.opts().reinvest_distributions);
    let dividends = count(&|_, v| {
        v["taxEstimate"]["byYear"].as_array().is_some_and(|r| {
            r.iter()
                .any(|y| y["dividendKrw"].as_f64().is_some_and(|d| d > 0.0))
        })
    });
    let huge_deduction = count(&|c, v| {
        c.opts().tax_deduction_krw >= 1e11
            && c.res().rebalances.len() > 3
            && v["taxEstimate"]["total"]["taxKrw"] == 0.0
    });
    let one_lot =
        count(&|c, _| c.res().rebalances.len() == 1 && c.opts().monthly_contribution_usd == 0.0);
    let shortfall_korea = count(&|c, _| is_shortfall(c));
    println!(
        "korea coverage: ran {}, taxed {taxed}, refunds {refunds}, multiYear {multi_year}, clipped {clipped}, fxApplied {fx_applied}, real {real}, reinvestOff {reinvest_off}, dividends {dividends}, hugeDeduction {huge_deduction}, oneLot {one_lot}, shortfall {shortfall_korea}, INV-39 {}, INV-40 {}, INV-43 {}",
        ran.len(),
        applies_count("INV-39", &contexts),
        applies_count("INV-40", &contexts),
        applies_count("INV-43", &contexts)
    );
    assert!(ran.len() >= 20);
    assert!(taxed >= 12, "cases with a positive tax: {taxed}");
    assert!(refunds >= 2, "cases with a refund: {refunds}");
    assert!(
        multi_year >= 15,
        "cases over two or more years: {multi_year}"
    );
    assert!(clipped >= 1, "cases whose basis was clipped: {clipped}");
    assert!(fx_applied >= 4 && real >= 1 && reinvest_off >= 3 && dividends >= 3);
    assert!(
        huge_deduction >= 1,
        "cases where a huge deduction zeroes every tax"
    );
    assert!(one_lot >= 1, "single-event cases without contributions");
    assert!(shortfall_korea >= 2);
    assert!(applies_count("INV-39", &contexts) >= 3);
    assert!(applies_count("INV-40", &contexts) >= 15);
    assert!(applies_count("INV-43", &contexts) >= 15);
}
