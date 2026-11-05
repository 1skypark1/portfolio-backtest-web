//! Golden-vector runner. Reads every `vectors/golden/*.json`, runs the engine and compares with `expected`.
//! The comparison rules are those of vectors/golden/README.md ("기대값 비교"), including `expectedFailure`.
//!
//! M3 vectors carry a tag `m3-<family>` (bounds, options, shortfall, korea, fifo). `every_golden_vector_matches` covers
//! the vectors without such a tag; each family has its own test (`m3_<family>_goldens_match`) so that a family whose
//! rule is not built yet fails by itself and the others stay visible.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use pbl_engine::{BacktestOptions, BacktestOutcome, Portfolio, PreparedDataset, run_backtest};
use serde_json::{Map, Value};

const DEFAULT_TOLERANCE: f64 = 1e-9;

fn workspace_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// One place where the engine result does not match `expected`. `path` uses the `tolerance` syntax.
struct Mismatch {
    path: String,
    message: String,
}

fn strip_indices(path: &str) -> String {
    let mut out = String::new();
    let mut skipping = false;
    for ch in path.chars() {
        match (skipping, ch) {
            (false, '[') => skipping = true,
            (true, ']') => skipping = false,
            (false, c) => out.push(c),
            (true, _) => {}
        }
    }
    out
}

fn tolerance_for(tolerance: Option<&Map<String, Value>>, path: &str) -> f64 {
    let Some(table) = tolerance else {
        return DEFAULT_TOLERANCE;
    };
    let stripped = strip_indices(path);
    [path, stripped.as_str(), "default"]
        .iter()
        .find_map(|key| table.get(*key).and_then(Value::as_f64))
        .unwrap_or(DEFAULT_TOLERANCE)
}

/// `expected` is matched as a subset: every key it names must match, extra keys in `actual` are ignored.
fn compare(
    actual: Option<&Value>,
    expected: &Value,
    path: &str,
    tolerance: Option<&Map<String, Value>>,
    out: &mut Vec<Mismatch>,
) {
    let mut fail = |message: String| {
        out.push(Mismatch {
            path: path.to_string(),
            message: format!("{path}: {message}"),
        })
    };
    match expected {
        Value::Null => {
            if !matches!(actual, Some(Value::Null)) {
                fail(format!("expected null, got {actual:?}"));
            }
        }
        Value::Number(number) => {
            let want = number.as_f64().expect("finite expected number");
            match actual.and_then(Value::as_f64) {
                Some(got) if got.is_finite() => {
                    let tol = tolerance_for(tolerance, path);
                    if (got - want).abs() > tol * want.abs().max(1.0) {
                        fail(format!("expected {want}, got {got} (tol {tol})"));
                    }
                }
                _ => fail(format!("expected {want}, got {actual:?}")),
            }
        }
        Value::String(_) | Value::Bool(_) => {
            if actual != Some(expected) {
                fail(format!("expected {expected}, got {actual:?}"));
            }
        }
        Value::Array(items) => match actual {
            Some(Value::Array(list)) => {
                if list.len() != items.len() {
                    fail(format!(
                        "expected length {}, got {}",
                        items.len(),
                        list.len()
                    ));
                    return;
                }
                for (i, item) in items.iter().enumerate() {
                    compare(
                        Some(&list[i]),
                        item,
                        &format!("{path}[{i}]"),
                        tolerance,
                        out,
                    );
                }
            }
            _ => fail(String::from("expected an array")),
        },
        Value::Object(fields) => match actual {
            Some(Value::Object(object)) => {
                for (key, value) in fields {
                    let here = if path.is_empty() {
                        key.clone()
                    } else {
                        format!("{path}.{key}")
                    };
                    match object.get(key) {
                        None => out.push(Mismatch {
                            path: here.clone(),
                            message: format!("{here}: missing in the result"),
                        }),
                        Some(found) => compare(Some(found), value, &here, tolerance, out),
                    }
                }
            }
            _ => fail(String::from("expected an object")),
        },
    }
}

struct Vector {
    id: String,
    tags: Vec<String>,
    dataset: Value,
    portfolio: Value,
    options: Value,
    expected: Value,
    tolerance: Option<Map<String, Value>>,
    expected_failure: Option<Value>,
    raw: Value,
}

fn load_vectors() -> Vec<(String, Vector)> {
    let dir = workspace_root().join("vectors/golden");
    let mut files: Vec<PathBuf> = fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", dir.display()))
        .map(|entry| entry.expect("directory entry").path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    files
        .into_iter()
        .map(|path| {
            let text = fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()));
            let raw: Value = serde_json::from_str(&text)
                .unwrap_or_else(|e| panic!("{} is not JSON: {e}", path.display()));
            let file = path
                .file_name()
                .expect("file name")
                .to_string_lossy()
                .to_string();
            let field = |key: &str| raw.get(key).cloned().unwrap_or(Value::Null);
            let vector = Vector {
                id: field("id").as_str().unwrap_or_default().to_string(),
                tags: field("tags")
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default(),
                dataset: field("dataset"),
                portfolio: field("portfolio"),
                options: field("options"),
                expected: field("expected"),
                tolerance: raw.get("tolerance").and_then(Value::as_object).cloned(),
                expected_failure: raw.get("expectedFailure").cloned(),
                raw,
            };
            (file, vector)
        })
        .collect()
}

/// A portfolio or options object that does not even parse is reported as a mismatch (the contract wants a bad
/// `bounds` or a `null` option to reach the engine's own validation, so a parse failure here is a finding).
fn run_vector(vector: &Vector) -> Result<BacktestOutcome, String> {
    let portfolio: Portfolio = serde_json::from_value(vector.portfolio.clone())
        .map_err(|e| format!("the portfolio does not parse: {e}"))?;
    let options: BacktestOptions = serde_json::from_value(vector.options.clone())
        .map_err(|e| format!("the options do not parse: {e}"))?;
    Ok(match PreparedDataset::from_value(&vector.dataset) {
        Ok(prepared) => run_backtest(&prepared, &portfolio, &options),
        Err(error) => BacktestOutcome::Failure(error.into_failure(&portfolio.id)),
    })
}

/// Every mismatch between the engine result and `expected`, with no cap (the expectedFailure rule compares the full set).
fn mismatches(vector: &Vector) -> Vec<Mismatch> {
    let outcome = match run_vector(vector) {
        Ok(outcome) => outcome,
        Err(message) => {
            return vec![Mismatch {
                path: String::new(),
                message,
            }];
        }
    };
    let actual = serde_json::to_value(&outcome).expect("outcome serialises");
    let mut out = Vec::new();
    compare(
        Some(&actual),
        &vector.expected,
        "",
        vector.tolerance.as_ref(),
        &mut out,
    );
    if !out.is_empty()
        && let BacktestOutcome::Failure(failure) = &outcome
    {
        out.push(Mismatch {
            path: String::new(),
            message: format!(
                "(engine failed with {}: {})",
                failure.reason.as_str(),
                failure.message
            ),
        });
    }
    out
}

/// Null when `expectedFailure` is a non-empty list of distinct, non-empty mismatch paths such as `["metrics.cagr"]`.
fn expected_failure_error(list: &Value) -> Option<&'static str> {
    let Some(items) = list.as_array().filter(|a| !a.is_empty()) else {
        return Some("must be a non-empty list of mismatch paths, not a boolean or an empty list");
    };
    if !items
        .iter()
        .all(|p| p.as_str().is_some_and(|s| !s.is_empty()))
    {
        return Some("every entry must be a non-empty string");
    }
    let distinct: BTreeSet<&str> = items.iter().filter_map(Value::as_str).collect();
    if distinct.len() != items.len() {
        return Some("paths must be distinct");
    }
    None
}

struct Verdict {
    problems: Vec<String>,
    documented: Vec<String>,
}

/// Without `expectedFailure` every mismatch is a problem. With it, the set of mismatching paths must equal the listed
/// set exactly: `not in expectedFailure` is a regression hidden behind a known disagreement, `now matches` a listed
/// path that no longer disagrees.
fn judge(listed: Option<&Value>, found: &[Mismatch]) -> Verdict {
    let Some(listed) = listed else {
        return Verdict {
            problems: found.iter().map(|m| m.message.clone()).collect(),
            documented: Vec::new(),
        };
    };
    let listed_paths: BTreeSet<String> = listed
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let actual_paths: BTreeSet<&str> = found
        .iter()
        .filter(|m| !m.path.is_empty())
        .map(|m| m.path.as_str())
        .collect();
    let mut problems = Vec::new();
    for m in found {
        if !m.path.is_empty() && !listed_paths.contains(&m.path) {
            problems.push(format!("not in expectedFailure: {}", m.message));
        }
    }
    for path in &listed_paths {
        if !actual_paths.contains(path.as_str()) {
            problems.push(format!("{path}: listed in expectedFailure but now matches the hand calculation: remove it from the list"));
        }
    }
    let documented = found
        .iter()
        .filter(|m| m.path.is_empty() || listed_paths.contains(&m.path))
        .map(|m| m.message.clone())
        .collect();
    Verdict {
        problems,
        documented,
    }
}

const OPTION_KEYS: [&str; 16] = [
    "start",
    "end",
    "dataMode",
    "initialUsd",
    "monthlyContributionUsd",
    "rebalance",
    "reinvestDistributions",
    "feeBps",
    "slippageBps",
    "taxRatePct",
    "fxMode",
    "real",
    // M3
    "contributionPolicy",
    "taxMode",
    "taxDeductionKrw",
    "dividendWithholdingPct",
];

#[test]
fn vector_files_are_well_formed() {
    let vectors = load_vectors();
    assert!(
        vectors.iter().filter(|(_, v)| !is_m3(v)).count() >= 32,
        "expected the 32 golden vectors of M1/M2, found {}",
        vectors.iter().filter(|(_, v)| !is_m3(v)).count()
    );
    let mut ids = BTreeSet::new();
    for (file, vector) in &vectors {
        assert_eq!(
            format!("{}.json", vector.id),
            *file,
            "id matches the file name"
        );
        assert!(ids.insert(vector.id.clone()), "duplicate id {}", vector.id);
        for key in [
            "description",
            "derivation",
            "dataset",
            "portfolio",
            "options",
            "expected",
        ] {
            assert!(
                vector.raw.get(key).is_some(),
                "{}: missing {key}",
                vector.id
            );
        }
        let status = vector
            .expected
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or_default();
        assert!(
            status == "ok" || status == "failure",
            "{}: status",
            vector.id
        );
        if status == "failure" {
            assert!(
                vector.expected.get("reason").is_some_and(Value::is_string),
                "{}: failure needs a reason",
                vector.id
            );
        }
        assert!(
            vector.raw["derivation"]
                .as_array()
                .is_some_and(|d| !d.is_empty()),
            "{} needs a derivation",
            vector.id
        );
        if let Some(list) = &vector.expected_failure {
            assert_eq!(
                expected_failure_error(list),
                None,
                "{}: expectedFailure",
                vector.id
            );
        }
        for key in vector.options.as_object().expect("options object").keys() {
            assert!(
                OPTION_KEYS.contains(&key.as_str()),
                "{}: unknown option key {key}",
                vector.id
            );
        }
        let options = &vector.options;
        if status == "ok" && options["fxMode"] == "none" && options["real"] == false {
            for key in ["invested", "contributionUsd", "contributionCash"] {
                assert!(
                    vector.expected.get(key).is_some(),
                    "{}: expected.{key} (money identity)",
                    vector.id
                );
            }
        }
    }
}

fn is_m3(vector: &Vector) -> bool {
    vector.tags.iter().any(|t| t.starts_with("m3-"))
}

#[test]
fn every_golden_vector_matches() {
    let vectors = load_vectors();
    let mut failed = Vec::new();
    let mut known = Vec::new();
    for (_, vector) in vectors.iter().filter(|(_, v)| !is_m3(v)) {
        let verdict = judge(vector.expected_failure.as_ref(), &mismatches(vector));
        if !verdict.problems.is_empty() {
            failed.push(format!(
                "{}\n    {}",
                vector.id,
                verdict.problems.join("\n    ")
            ));
        }
        if vector.expected_failure.is_some() {
            known.push(format!("{}: {}", vector.id, verdict.documented.join("; ")));
        }
    }
    if !known.is_empty() {
        eprintln!(
            "golden: {} documented disagreement(s) between the hand calculation and the engine:\n  {}",
            known.len(),
            known.join("\n  ")
        );
    }
    assert!(
        failed.is_empty(),
        "{} of {} golden vectors fail:\n  {}",
        failed.len(),
        vectors.iter().filter(|(_, v)| !is_m3(v)).count(),
        failed.join("\n  ")
    );
}

/// Runs the vectors of one M3 family. `minimum` keeps a family from passing vacuously if its files go missing.
fn check_family(tag: &str, minimum: usize) {
    let vectors = load_vectors();
    let family: Vec<&Vector> = vectors
        .iter()
        .map(|(_, v)| v)
        .filter(|v| v.tags.iter().any(|t| t == tag))
        .collect();
    assert!(
        family.len() >= minimum,
        "{tag}: expected at least {minimum} golden vectors, found {}",
        family.len()
    );
    let mut failed = Vec::new();
    for vector in &family {
        let verdict = judge(vector.expected_failure.as_ref(), &mismatches(vector));
        if !verdict.problems.is_empty() {
            // A family the engine does not build yet fails every field of every vector; the first lines say why.
            let mut problems = verdict.problems.clone();
            problems.sort_by_key(|p| !p.starts_with("(engine failed"));
            let shown: Vec<&str> = problems.iter().take(3).map(String::as_str).collect();
            let more = problems.len().saturating_sub(shown.len());
            let tail = if more > 0 {
                format!("\n    ... and {more} more mismatch(es)")
            } else {
                String::new()
            };
            failed.push(format!("{}\n    {}{tail}", vector.id, shown.join("\n    ")));
        }
    }
    assert!(
        failed.is_empty(),
        "{tag}: {} of {} golden vectors fail:\n  {}",
        failed.len(),
        family.len(),
        failed.join("\n  ")
    );
}

#[test]
fn m3_vectors_belong_to_exactly_one_known_family() {
    let known = [
        "m3-bounds",
        "m3-options",
        "m3-shortfall",
        "m3-korea",
        "m3-fifo",
    ];
    let vectors = load_vectors();
    let mut counts = std::collections::BTreeMap::new();
    for (_, vector) in &vectors {
        let families: Vec<&String> = vector
            .tags
            .iter()
            .filter(|t| t.starts_with("m3-"))
            .collect();
        if is_m3(vector) {
            assert_eq!(
                families.len(),
                1,
                "{}: exactly one m3-<family> tag, got {families:?}",
                vector.id
            );
            assert!(
                known.contains(&families[0].as_str()),
                "{}: unknown family {}",
                vector.id,
                families[0]
            );
        }
        for family in families {
            *counts.entry(family.clone()).or_insert(0usize) += 1;
        }
    }
    eprintln!("m3 golden families: {counts:?}");
}

// Bounds in the band decision (M3-3a). The validation vectors (`invalid_bounds`) are in this family too.
#[test]
fn m3_bounds_goldens_match() {
    check_family("m3-bounds", 12);
}

// Option validation of the M3 fields (`invalid_options`).
#[test]
fn m3_options_goldens_match() {
    check_family("m3-options", 5);
}

// Shortfall contributions (M3-3b).
#[test]
fn m3_shortfall_goldens_match() {
    check_family("m3-shortfall", 6);
}

// Korean tax on the moving-average basis (M3-3c).
#[test]
fn m3_korea_goldens_match() {
    check_family("m3-korea", 12);
}

// FIFO reference columns (M3-3d).
#[test]
fn m3_fifo_goldens_match() {
    check_family("m3-fifo", 3);
}

// The runner's own rule for `expectedFailure`, proven on synthetic cases because no real vector uses it right now.
// Every vector below is a one-asset buy and hold whose true result is value [100, 110, 121], finalValue 121, twrEnd 1.21.
fn synthetic(expected: Value, expected_failure: Option<Value>) -> Vector {
    let dataset = serde_json::json!({
        "schemaVersion": 1, "generatedAt": "golden-vector",
        "dates": ["2023-02-01", "2023-02-02", "2023-02-03"],
        "assets": { "A": {
            "returns": [null, 0.1, 0.1], "distributions": { "i": [], "y": [] },
            "segments": [{ "start": "2023-02-01", "end": "2023-02-03", "level": "ACTUAL_ETF", "sourceId": "golden:A", "sourceLabel": "A" }],
            "actualFrom": "2023-02-01" } },
        "riskFree": { "returns": [null, 0, 0], "sourceId": "golden:rf", "sourceLabel": "rf" },
        "fx": { "usdkrw": [1000, 1000, 1000], "sourceLabel": "fx" },
        "cpi": { "months": ["2023-02"], "values": [100], "sourceLabel": "cpi", "seasonallyAdjusted": true }
    });
    let options = serde_json::json!({
        "start": "2023-02-01", "end": "2023-02-03", "dataMode": "extended", "initialUsd": 100, "monthlyContributionUsd": 0,
        "rebalance": { "kind": "none" }, "reinvestDistributions": true, "feeBps": 0, "slippageBps": 0, "taxRatePct": 0,
        "fxMode": "none", "real": false
    });
    Vector {
        id: String::from("synthetic"),
        tags: Vec::new(),
        dataset,
        portfolio: serde_json::json!({ "id": "p", "name": "p", "weights": { "A": 100 } }),
        options,
        expected,
        tolerance: None,
        expected_failure,
        raw: Value::Null,
    }
}

fn right() -> Value {
    serde_json::json!({ "status": "ok", "value": [100, 110, 121], "finalValue": 121, "metrics": { "twrEnd": 1.21 } })
}

fn with(mut base: Value, key: &str, value: Value) -> Value {
    base[key] = value;
    base
}

fn run_judged(vector: &Vector) -> Verdict {
    judge(vector.expected_failure.as_ref(), &mismatches(vector))
}

#[test]
fn expected_failure_must_be_a_list_of_distinct_paths() {
    use serde_json::json;
    assert!(expected_failure_error(&json!(true)).is_some());
    assert!(expected_failure_error(&json!([])).is_some());
    assert!(expected_failure_error(&json!([""])).is_some());
    assert!(expected_failure_error(&json!([1])).is_some());
    assert!(expected_failure_error(&json!(["finalValue", "finalValue"])).is_some());
    assert!(expected_failure_error(&json!(["finalValue", "metrics.cagr"])).is_none());
}

#[test]
fn an_unflagged_case_passes_when_right_and_fails_when_wrong() {
    assert!(run_judged(&synthetic(right(), None)).problems.is_empty());
    let verdict = run_judged(&synthetic(
        with(right(), "finalValue", serde_json::json!(999)),
        None,
    ));
    assert_eq!(verdict.problems.len(), 1);
}

#[test]
fn expected_failure_passes_when_the_mismatching_paths_are_exactly_the_listed_ones() {
    let mut expected = with(right(), "finalValue", serde_json::json!(999));
    expected["metrics"] = serde_json::json!({ "twrEnd": 5 });
    let vector = synthetic(
        expected,
        Some(serde_json::json!(["finalValue", "metrics.twrEnd"])),
    );
    let verdict = run_judged(&vector);
    assert!(verdict.problems.is_empty(), "{:?}", verdict.problems);
    assert_eq!(verdict.documented.len(), 2);
}

#[test]
fn expected_failure_fails_on_a_mismatch_outside_the_list() {
    let mut expected = with(right(), "finalValue", serde_json::json!(999));
    expected["metrics"] = serde_json::json!({ "twrEnd": 5 });
    let verdict = run_judged(&synthetic(
        expected,
        Some(serde_json::json!(["finalValue"])),
    ));
    assert_eq!(verdict.problems.len(), 1);
    assert!(verdict.problems[0].contains("metrics.twrEnd"));
    // A wrong element of an array is its own path: the index belongs to the path.
    let mut element = with(right(), "finalValue", serde_json::json!(999));
    element["value"] = serde_json::json!([100, 110, 122]);
    let verdict = run_judged(&synthetic(element, Some(serde_json::json!(["finalValue"]))));
    assert_eq!(verdict.problems.len(), 1);
    assert!(verdict.problems[0].contains("value[2]"));
}

#[test]
fn expected_failure_fails_when_a_listed_mismatch_disappears() {
    let verdict = run_judged(&synthetic(
        with(right(), "finalValue", serde_json::json!(999)),
        Some(serde_json::json!(["finalValue", "metrics.twrEnd"])),
    ));
    assert_eq!(verdict.problems.len(), 1);
    assert!(
        verdict.problems[0].contains("metrics.twrEnd")
            && verdict.problems[0].contains("now matches")
    );
    // A flag on a case that fully agrees is the same failure.
    assert!(
        !run_judged(&synthetic(right(), Some(serde_json::json!(["finalValue"]))))
            .problems
            .is_empty()
    );
}

#[test]
fn a_missing_key_and_a_failed_run_count_as_mismatches_too() {
    let missing = synthetic(
        with(right(), "nonexistentField", serde_json::json!(1)),
        Some(serde_json::json!(["nonexistentField"])),
    );
    assert!(run_judged(&missing).problems.is_empty());
    let mut failed = synthetic(
        serde_json::json!({ "status": "ok", "finalValue": 121 }),
        Some(serde_json::json!(["status", "finalValue"])),
    );
    failed.options["initialUsd"] = serde_json::json!(-1);
    assert!(run_judged(&failed).problems.is_empty());
}

#[test]
fn tolerance_paths_resolve_exact_then_stripped_then_default() {
    let table = serde_json::json!({ "default": 1e-3, "rebalances.cost": 1e-6, "rebalances[0].cost": 1e-12 });
    let table = table.as_object().expect("object");
    assert_eq!(tolerance_for(Some(table), "rebalances[0].cost"), 1e-12);
    assert_eq!(tolerance_for(Some(table), "rebalances[1].cost"), 1e-6);
    assert_eq!(tolerance_for(Some(table), "value[2]"), 1e-3);
    assert_eq!(tolerance_for(None, "value[2]"), DEFAULT_TOLERANCE);
}
