//! Hand-computed forecast goldens (`vectors/forecast/*.json`, CONTRACT section 10). The comparison rules are those of
//! vectors/forecast/README.md: `expected` is a subset, numbers follow the tolerance table of section 10.15 chosen by field
//! name (10.18 item 13), warnings are compared as a set of codes, and `message` and `gaps` are not compared.

use std::fs;
use std::path::Path;

use pbl_engine::{PreparedDataset, run_forecast};
use serde_json::Value;

/// Fields that must match exactly (CONTRACT 10.18 item 13 lists the integer ones).
const EXACT: [&str; 19] = [
    "step",
    "path",
    "paths",
    "seed",
    "months",
    "ageMonths",
    "failedPaths",
    "failedStep",
    "successes",
    "purchaseShortfallPaths",
    "reachedPaths",
    "p25Step",
    "p50Step",
    "p75Step",
    "earliestAge",
    "age",
    "days",
    "blockStarts",
    "year",
];

fn is_money(path: &[&str]) -> bool {
    path.iter().any(|key| key.ends_with("Krw"))
}

fn compare(actual: Option<&Value>, expected: &Value, path: &mut Vec<&str>, out: &mut Vec<String>) {
    let label = path.join(".");
    match expected {
        Value::Object(fields) => {
            let Some(object) = actual.and_then(Value::as_object) else {
                out.push(format!("{label}: expected an object, got {actual:?}"));
                return;
            };
            for (key, value) in fields {
                if key == "message" || key == "gaps" {
                    continue;
                }
                if key == "warnings" {
                    compare_warnings(object.get(key), value, &label, out);
                    continue;
                }
                path.push(Box::leak(key.clone().into_boxed_str()));
                compare(object.get(key), value, path, out);
                path.pop();
            }
        }
        Value::Array(items) => {
            let Some(array) = actual.and_then(Value::as_array) else {
                out.push(format!("{label}: expected an array, got {actual:?}"));
                return;
            };
            if array.len() != items.len() {
                out.push(format!(
                    "{label}: length {} != {}",
                    array.len(),
                    items.len()
                ));
                return;
            }
            for (i, value) in items.iter().enumerate() {
                compare(array.get(i), value, path, out);
            }
        }
        Value::Number(number) => {
            let want = number.as_f64().expect("finite");
            let Some(got) = actual.and_then(Value::as_f64) else {
                out.push(format!("{label}: expected {want}, got {actual:?}"));
                return;
            };
            let key = path.last().copied().unwrap_or("");
            let limit = if EXACT.contains(&key) {
                0.0
            } else if is_money(path) {
                (1e-9 * want.abs()).max(0.01)
            } else {
                1e-9 * want.abs().max(1.0)
            };
            if (got - want).abs() > limit {
                out.push(format!("{label}: expected {want}, got {got}"));
            }
        }
        other => {
            if actual != Some(other) {
                out.push(format!("{label}: expected {other}, got {actual:?}"));
            }
        }
    }
}

fn compare_warnings(actual: Option<&Value>, expected: &Value, label: &str, out: &mut Vec<String>) {
    let codes = |v: &Value| -> Vec<String> {
        let mut codes: Vec<String> = v
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|w| w["code"].as_str().map(String::from))
            .collect();
        codes.sort();
        codes
    };
    let got = actual.map(codes).unwrap_or_default();
    if actual.is_none() || got != codes(expected) {
        out.push(format!(
            "{label}.warnings: expected {:?}, got {got:?}",
            codes(expected)
        ));
    }
}

#[test]
fn every_forecast_golden_matches() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vectors/forecast");
    let mut files: Vec<_> = fs::read_dir(dir)
        .expect("vectors/forecast")
        .map(|e| e.expect("entry").path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    let mut ran = 0;
    let mut failed = Vec::new();
    for file in files {
        let vector: Value =
            serde_json::from_str(&fs::read_to_string(&file).expect("read")).expect("json");
        let id = vector["id"].as_str().expect("id").to_string();
        let prepared = PreparedDataset::from_value(&vector["dataset"]).expect("synthetic dataset");
        let outcome = run_forecast(&prepared, &vector["plan"], &vector["options"]);
        let actual = serde_json::to_value(&outcome).expect("serialise");
        let mut out = Vec::new();
        compare(
            Some(&actual),
            &vector["expected"],
            &mut Vec::new(),
            &mut out,
        );
        ran += 1;
        if !out.is_empty() {
            failed.push(format!(
                "{id}: {}",
                out.iter().take(4).cloned().collect::<Vec<_>>().join(" | ")
            ));
        }
    }
    assert!(ran >= 117, "only {ran} goldens ran");
    assert!(
        failed.is_empty(),
        "{} of {ran} goldens differ:\n{}",
        failed.len(),
        failed.join("\n")
    );
}
