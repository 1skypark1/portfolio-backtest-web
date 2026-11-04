//! A comparison of one portfolio is a single run: `compare_backtests(&[p])` returns exactly what `run_backtest(p)`
//! returns (CONTRACT section 4). The page runs its SCHD sensitivity variants as one-portfolio comparisons through the
//! wasm engine, which has no separate single-run entry point, so this is what makes that equal to the former runs.
//! Checked on every case of `vectors/invariants/cases.json` (152 cases, successes and refusals) and the golden vectors.

use std::fs;
use std::path::{Path, PathBuf};

use pbl_engine::{
    BacktestOptions, BacktestOutcome, Dataset, Portfolio, PreparedDataset, compare_backtests,
    run_backtest,
};
use serde_json::Value;

fn workspace_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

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
    let path = workspace_root().join("vectors/invariants/cases.json");
    let suite: Value = serde_json::from_str(&fs::read_to_string(path).expect("cases.json"))
        .expect("cases.json is JSON");
    let mut prepared = std::collections::BTreeMap::new();
    for (id, doc) in suite["datasets"].as_object().expect("datasets") {
        let dataset: Dataset = serde_json::from_value(doc.clone()).expect("dataset");
        prepared.insert(
            id.clone(),
            PreparedDataset::from_dataset(&dataset).expect("valid dataset"),
        );
    }
    let cases = suite["cases"].as_array().expect("cases");
    assert!(cases.len() >= 152);
    for case in cases {
        let id = case["id"].as_str().expect("id");
        let portfolio: Portfolio =
            serde_json::from_value(case["portfolio"].clone()).expect("portfolio");
        let options: BacktestOptions =
            serde_json::from_value(case["options"].clone()).expect("options");
        let dataset = &prepared[case["dataset"].as_str().expect("dataset id")];
        same(id, dataset, &portfolio, &options);
    }
}

#[test]
fn a_comparison_of_one_equals_a_single_run_on_the_golden_vectors() {
    let dir = workspace_root().join("vectors/golden");
    let mut checked = 0;
    for entry in fs::read_dir(dir).expect("golden dir") {
        let path = entry.expect("entry").path();
        if path.extension().is_none_or(|e| e != "json") {
            continue;
        }
        let vector: Value = serde_json::from_str(&fs::read_to_string(&path).expect("vector"))
            .expect("vector is JSON");
        // A vector whose dataset is refused has nothing to compare; the golden suite covers that.
        let Ok(dataset) = serde_json::from_value::<Dataset>(vector["dataset"].clone()) else {
            continue;
        };
        let Ok(prepared) = PreparedDataset::from_dataset(&dataset) else {
            continue;
        };
        let Ok(portfolio) = serde_json::from_value::<Portfolio>(vector["portfolio"].clone()) else {
            continue;
        };
        let Ok(options) = serde_json::from_value::<BacktestOptions>(vector["options"].clone())
        else {
            continue;
        };
        same(&path.display().to_string(), &prepared, &portfolio, &options);
        checked += 1;
    }
    assert!(checked >= 25, "only {checked} golden vectors were checked");
}
