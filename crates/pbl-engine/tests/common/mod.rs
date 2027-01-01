//! The cases of `vectors/invariants/cases.json` and `vectors/golden/*.json`, read for the tests that run the same input
//! two ways and compare the answers.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use pbl_engine::{BacktestOptions, Dataset, Portfolio, PreparedDataset};
use serde_json::Value;

pub struct Case {
    pub label: String,
    pub prepared: Rc<PreparedDataset>,
    pub portfolio: Portfolio,
    pub options: BacktestOptions,
}

pub struct GoldenCases {
    pub cases: Vec<Case>,
    /// Vectors whose dataset, portfolio or options are refused while being read, so no engine function sees them.
    /// The golden suite covers those refusals.
    pub unreadable: Vec<String>,
}

pub fn workspace_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// Every invariant case. All of them must be readable.
pub fn invariant_cases() -> Vec<Case> {
    let path = workspace_root().join("vectors/invariants/cases.json");
    let suite: Value = serde_json::from_str(&fs::read_to_string(path).expect("cases.json"))
        .expect("cases.json is JSON");
    let mut prepared = BTreeMap::new();
    for (id, doc) in suite["datasets"].as_object().expect("datasets") {
        let dataset: Dataset = serde_json::from_value(doc.clone()).expect("dataset");
        prepared.insert(
            id.clone(),
            Rc::new(PreparedDataset::from_dataset(&dataset).expect("valid dataset")),
        );
    }
    suite["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .map(|case| Case {
            label: case["id"].as_str().expect("id").to_owned(),
            prepared: Rc::clone(&prepared[case["dataset"].as_str().expect("dataset id")]),
            portfolio: serde_json::from_value(case["portfolio"].clone()).expect("portfolio"),
            options: serde_json::from_value(case["options"].clone()).expect("options"),
        })
        .collect()
}

pub fn golden_cases() -> GoldenCases {
    let dir = workspace_root().join("vectors/golden");
    let mut paths: Vec<PathBuf> = fs::read_dir(dir)
        .expect("golden dir")
        .map(|entry| entry.expect("entry").path())
        .filter(|path| path.extension().is_some_and(|e| e == "json"))
        .collect();
    paths.sort();
    let mut out = GoldenCases {
        cases: Vec::new(),
        unreadable: Vec::new(),
    };
    for path in paths {
        let label = path
            .file_name()
            .expect("name")
            .to_string_lossy()
            .into_owned();
        let vector: Value = serde_json::from_str(&fs::read_to_string(&path).expect("vector"))
            .expect("vector is JSON");
        match read_vector(label.clone(), &vector) {
            Some(case) => out.cases.push(case),
            None => out.unreadable.push(label),
        }
    }
    out
}

/// One golden vector as a case, or `None` if its dataset, portfolio or options are refused while being read.
pub fn read_vector(label: String, vector: &Value) -> Option<Case> {
    let dataset: Dataset = serde_json::from_value(vector["dataset"].clone()).ok()?;
    Some(Case {
        label,
        prepared: Rc::new(PreparedDataset::from_dataset(&dataset).ok()?),
        portfolio: serde_json::from_value(vector["portfolio"].clone()).ok()?,
        options: serde_json::from_value(vector["options"].clone()).ok()?,
    })
}
