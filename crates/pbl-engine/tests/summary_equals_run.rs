//! The exploration summary repeats the first part of a run. On every case of `vectors/invariants/cases.json` and the
//! golden vectors, `evaluate_summary` must refuse when `run_backtest` refuses, and every value it returns must equal the
//! full result's to the bit (spec #225).

mod common;

use std::fs;

use common::Case;
use pbl_engine::{
    BacktestOutcome, BacktestResult, ExploreSummary, ExploreSummaryMetrics, FailureReason,
    RebalanceRule, evaluate_summary, run_backtest,
};
use serde_json::Value;

/// How many cases of one suite were compared, and how many of the computed ones use each option.
#[derive(Debug, Default)]
struct Coverage {
    computed: usize,
    refused: usize,
    /// Cases whose full result changes when the per-asset bounds are taken away.
    bounds: usize,
    /// A band or composite rule.
    band: usize,
    real: usize,
}

impl Coverage {
    fn count(&mut self, case: &Case, full: &BacktestResult) {
        self.computed += 1;
        let rule = case
            .portfolio
            .rebalance
            .as_ref()
            .unwrap_or(&case.options.rebalance);
        let band = matches!(
            rule,
            RebalanceRule::Band { .. } | RebalanceRule::Composite { .. }
        );
        self.band += usize::from(band);
        self.bounds += usize::from(bounds_change_the_result(case, full));
        self.real += usize::from(case.options.real);
    }

    fn assert_at_least(&self, floor: &Coverage) {
        let Coverage {
            computed,
            refused,
            bounds,
            band,
            real,
        } = *floor;
        assert!(
            self.computed >= computed
                && self.refused >= refused
                && self.bounds >= bounds
                && self.band >= band
                && self.real >= real,
            "fewer cases than before: {self:?}, expected at least {floor:?}"
        );
    }
}

/// A bound that never binds, or an empty entry, leaves the result as it is and says nothing about the summary.
/// Warnings are left out: a rule that does not read bounds only warns about them.
fn bounds_change_the_result(case: &Case, full: &BacktestResult) -> bool {
    if case.portfolio.bounds.is_none() {
        return false;
    }
    let mut unbounded = case.portfolio.clone();
    unbounded.bounds = None;
    match run_backtest(&case.prepared, &unbounded, &case.options) {
        BacktestOutcome::Ok(mut result) => {
            result.warnings.clone_from(&full.warnings);
            *result != *full
        }
        BacktestOutcome::Failure(_) => true,
    }
}

/// Every field of the summary that differs from the full result. Both structs are taken apart in full, so a field
/// added to the summary does not compile until it is compared here.
fn differences(summary: ExploreSummary, full: &BacktestResult) -> Vec<String> {
    let ExploreSummary {
        portfolio_id,
        metrics:
            ExploreSummaryMetrics {
                cagr,
                mdd,
                sharpe,
                calmar,
                twr_end,
            },
        actual_share,
    } = summary;
    let mut out = Vec::new();
    if portfolio_id != full.portfolio_id {
        out.push(format!(
            "portfolioId: summary {portfolio_id:?}, full {:?}",
            full.portfolio_id
        ));
    }
    let full_share = full
        .reliability
        .by_level
        .get("ACTUAL_ETF")
        .copied()
        .expect("ACTUAL_ETF share");
    for (name, ours, theirs) in [
        ("cagr", Some(cagr), Some(full.metrics.cagr)),
        ("mdd", Some(mdd), Some(full.metrics.mdd)),
        ("sharpe", sharpe, full.metrics.sharpe),
        ("calmar", calmar, full.metrics.calmar),
        ("twrEnd", Some(twr_end), Some(full.metrics.twr_end)),
        ("actualShare", Some(actual_share), Some(full_share)),
    ] {
        if ours.map(f64::to_bits) != theirs.map(f64::to_bits) {
            out.push(format!("{name}: summary {ours:?}, full {theirs:?}"));
        }
    }
    out
}

fn compare(cases: &[Case]) -> Coverage {
    let mut coverage = Coverage::default();
    let mut mismatches = Vec::new();
    for case in cases {
        let full = run_backtest(&case.prepared, &case.portfolio, &case.options);
        let summary = evaluate_summary(&case.prepared, &case.portfolio, &case.options);
        let found = match (full, summary) {
            (BacktestOutcome::Ok(result), Some(summary)) => {
                coverage.count(case, &result);
                differences(summary, &result)
            }
            (BacktestOutcome::Failure(_), None) => {
                coverage.refused += 1;
                Vec::new()
            }
            (BacktestOutcome::Ok(_), None) => {
                vec![String::from("summary refused, full computed")]
            }
            (BacktestOutcome::Failure(failure), Some(summary)) => vec![format!(
                "full refused ({failure:?}), summary computed {summary:?}"
            )],
        };
        mismatches.extend(found.iter().map(|m| format!("{}: {m}", case.label)));
    }
    assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
    coverage
}

#[test]
fn the_summary_equals_the_full_result_on_the_invariant_cases() {
    let coverage = compare(&common::invariant_cases());
    println!("invariant cases: {coverage:?}");
    coverage.assert_at_least(&Coverage {
        computed: 192,
        refused: 16,
        bounds: 10,
        band: 80,
        real: 34,
    });
}

#[test]
fn the_summary_equals_the_full_result_on_the_golden_vectors() {
    let golden = common::golden_cases();
    let coverage = compare(&golden.cases);
    println!(
        "golden vectors: {coverage:?}, unreadable {}: {:?}",
        golden.unreadable.len(),
        golden.unreadable
    );
    // Both are dataset refusals. Another name here is a vector that silently stopped being compared.
    assert_eq!(
        golden.unreadable,
        [
            "fail_invalid_dataset_dates_not_ascending.json",
            "fail_invalid_dataset_return_below_minus_one.json",
        ]
    );
    coverage.assert_at_least(&Coverage {
        computed: 48,
        refused: 20,
        bounds: 4,
        band: 10,
        real: 3,
    });
}

/// Real values also decide a refusal: a run that starts before the first CPI month cannot be deflated. No vector does
/// that, so this case is made from a real-value golden vector by dropping its first CPI month.
#[test]
fn the_summary_refuses_real_values_the_full_run_cannot_deflate() {
    let name = "real_money_deflated_at_event_date.json";
    let path = common::workspace_root().join("vectors/golden").join(name);
    let mut vector: Value =
        serde_json::from_str(&fs::read_to_string(path).expect("vector")).expect("vector is JSON");
    assert_eq!(vector["options"]["real"], Value::Bool(true));
    for series in ["months", "values"] {
        vector["dataset"]["cpi"][series]
            .as_array_mut()
            .expect("cpi series")
            .remove(0);
    }
    let mut case = common::read_vector(name.to_owned(), &vector).expect("readable");

    let BacktestOutcome::Failure(failure) =
        run_backtest(&case.prepared, &case.portfolio, &case.options)
    else {
        panic!("the full run must refuse a start before the first CPI month");
    };
    assert_eq!(failure.reason, FailureReason::CpiUnavailable);
    assert_eq!(
        evaluate_summary(&case.prepared, &case.portfolio, &case.options),
        None
    );

    // The same input in nominal values runs, so the refusal comes from the option alone.
    case.options.real = false;
    assert_eq!(compare(std::slice::from_ref(&case)).computed, 1);
}
