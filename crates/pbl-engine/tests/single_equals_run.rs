//! A comparison of one portfolio is a single run: `compare_backtests(&[p])` returns exactly what `run_backtest(p)`
//! returns (CONTRACT section 4). The page runs its SCHD sensitivity variants as one-portfolio comparisons through the
//! wasm engine, which has no separate single-run entry point, so this is what makes that equal to the former runs.
//! Checked on every case of `vectors/invariants/cases.json` (208 cases, successes and refusals) and the 68 golden vectors that can be read.

mod common;

use pbl_engine::{
    BacktestOptions, BacktestOutcome, Portfolio, PreparedDataset, compare_backtests, run_backtest,
};

fn same(label: &str, prepared: &PreparedDataset, portfolio: &Portfolio, options: &BacktestOptions) {
    let single = run_backtest(prepared, portfolio, options);
    let compared = compare_backtests(prepared, std::slice::from_ref(portfolio), options);
    match single {
        BacktestOutcome::Ok(result) => {
            assert_eq!(
                compared.failures,
                vec![],
                "{label}: refused in a comparison"
            );
            assert_eq!(compared.results.len(), 1, "{label}");
            assert_eq!(
                compared.results[0], *result,
                "{label}: the result differs from the single run"
            );
            assert_eq!(compared.start, result.start, "{label}");
            assert_eq!(compared.end, result.end, "{label}");
        }
        BacktestOutcome::Failure(failure) => {
            assert!(compared.results.is_empty(), "{label}: ran in a comparison");
            assert_eq!(compared.failures.len(), 1, "{label}");
            assert_eq!(
                compared.failures[0], failure,
                "{label}: the refusal differs from the single run"
            );
        }
    }
}

#[test]
fn a_comparison_of_one_equals_a_single_run_on_the_invariant_cases() {
    let cases = common::invariant_cases();
    assert!(cases.len() >= 152);
    for case in &cases {
        same(&case.label, &case.prepared, &case.portfolio, &case.options);
    }
}

#[test]
fn a_comparison_of_one_equals_a_single_run_on_the_golden_vectors() {
    // A vector whose dataset is refused has nothing to compare; the golden suite covers that.
    let cases = common::golden_cases().cases;
    for case in &cases {
        same(&case.label, &case.prepared, &case.portfolio, &case.options);
    }
    let checked = cases.len();
    assert!(checked >= 25, "only {checked} golden vectors were checked");
}
