//! wasm-bindgen wrapper over `pbl-engine`, for the browser Worker (docs/ROADMAP.md, "Rust 배치").
//!
//! The boundary keeps big arrays out of JSON text:
//!
//! * `Engine::load` takes the dataset as JSON text, validates it once (`PreparedDataset`) and keeps it. A dataset the
//!   engine cannot use throws an `Error` whose message is the Korean `invalid_dataset` message.
//! * `Engine::compare` takes the portfolios and the options as JSON text and returns a [`Comparison`] that stays on
//!   the Rust side. `Comparison::meta` is the JSON of everything except the per-day series of each result and the
//!   shared `dates`; `Comparison::series` hands one series out as a `Float64Array` the caller owns (wasm-bindgen
//!   copies a returned `Vec<f64>` out of linear memory, so no JS array ever views wasm memory).
//! * `Comparison::free` (generated) releases the results; the caller frees it once it has read what it needs.
//! * `Engine::forecast` takes a life plan and its options as JSON text and returns the whole outcome as JSON text. It is
//!   small (percentiles per birthday, not paths), so it needs no typed arrays. A refusal is an outcome, not an error.
//!   The engine keeps the base plan's retirement search until another one is asked or a dataset is loaded.
//!
//! Every function that does real work is plain Rust returning `Result<_, String>` (`try_*`) and is tested natively.
//! The `#[wasm_bindgen]` methods only convert the `String` into a thrown `Error`.
#![deny(unsafe_code)]

use pbl_engine::{
    BacktestFailure, BacktestOptions, BacktestResult, BacktestWarning, DAILY_SERIES, ExploreJob,
    FailureReason, Portfolio, PreparedDataset, ResultMeta, SearchCache, compare_backtests,
    evaluate_summaries, finish_search_shards, run_forecast_cached, run_search_shard,
};
use serde::Serialize;
use std::cell::RefCell;
use wasm_bindgen::prelude::*;

/// The dataset check of `Engine::load` without keeping anything: the message that explains why the dataset cannot be
/// used, or `undefined`. The page uses it to refuse a malformed `dataset.json` with a clear message.
#[wasm_bindgen(js_name = validateDataset)]
pub fn validate_dataset(dataset_json: &str) -> Option<String> {
    PreparedDataset::from_json_str(dataset_json)
        .err()
        .map(|error| error.message)
}

/// The names of the per-day series of a result, in the Rust engine's order: the one list the TypeScript side reads.
#[wasm_bindgen(js_name = dailySeriesKeys)]
pub fn daily_series_keys() -> Vec<String> {
    DAILY_SERIES.iter().map(|key| (*key).to_string()).collect()
}

fn try_finish_search(shards_json: &str) -> Result<String, String> {
    let shards = serde_json::from_str(shards_json)
        .map_err(|e| format!("나눠 센 탐색 결과를 읽지 못했습니다: {e}"))?;
    let sides = finish_search_shards(shards)?;
    serde_json::to_string(&sides).map_err(|e| format!("전망 결과를 쓰지 못했습니다: {e}"))
}

/// The retirement-age search from the `searchShard` results of all its shards, as `{ main, lowered }` in JSON
/// (CONTRACT 10.12). It needs neither a dataset nor the plan.
#[wasm_bindgen(js_name = finishSearch)]
pub fn finish_search(shards_json: &str) -> Result<String, JsError> {
    try_finish_search(shards_json).map_err(|m| JsError::new(&m))
}

#[wasm_bindgen]
#[derive(Default)]
pub struct Engine {
    prepared: Option<PreparedDataset>,
    /// Belongs to `prepared`; a load empties it.
    searched: RefCell<SearchCache>,
}

impl Engine {
    /// Validates and keeps a dataset. On failure nothing is kept (a dataset loaded earlier is dropped too, so a failed
    /// load never leaves a run answering from older numbers).
    pub fn try_load(&mut self, dataset_json: &str) -> Result<(), String> {
        self.prepared = None;
        self.searched = RefCell::default();
        let prepared = PreparedDataset::from_json_str(dataset_json).map_err(|e| e.message)?;
        self.prepared = Some(prepared);
        Ok(())
    }

    pub fn try_forecast(&self, plan_json: &str, options_json: &str) -> Result<String, String> {
        let Some(prepared) = &self.prepared else {
            return Err(String::from("데이터셋이 로드되지 않았습니다."));
        };
        let read = |text: &str| {
            serde_json::from_str::<serde_json::Value>(text)
                .map_err(|e| format!("전망 요청 형식이 올바르지 않습니다: {e}"))
        };
        let outcome = run_forecast_cached(
            prepared,
            &read(plan_json)?,
            &read(options_json)?,
            &mut self.searched.borrow_mut(),
        );
        serde_json::to_string(&outcome).map_err(|e| format!("전망 결과를 쓰지 못했습니다: {e}"))
    }

    pub fn try_search_shard(
        &self,
        plan_json: &str,
        options_json: &str,
        path_start: usize,
        path_end: usize,
    ) -> Result<String, String> {
        let Some(prepared) = &self.prepared else {
            return Err(String::from("데이터셋이 로드되지 않았습니다."));
        };
        let read = |text: &str| {
            serde_json::from_str::<serde_json::Value>(text)
                .map_err(|e| format!("전망 요청 형식이 올바르지 않습니다: {e}"))
        };
        let outcome = run_search_shard(
            prepared,
            &read(plan_json)?,
            &read(options_json)?,
            path_start,
            path_end,
        );
        serde_json::to_string(&outcome).map_err(|e| format!("전망 결과를 쓰지 못했습니다: {e}"))
    }

    pub fn try_compare(
        &self,
        portfolios_json: &str,
        options_json: &str,
    ) -> Result<Comparison, String> {
        let Some(prepared) = &self.prepared else {
            return Err(String::from("데이터셋이 로드되지 않았습니다."));
        };
        let portfolios: Vec<Portfolio> = serde_json::from_str(portfolios_json)
            .map_err(|e| format!("포트폴리오 요청 형식이 올바르지 않습니다: {e}"))?;
        let compared = match serde_json::from_str::<BacktestOptions>(options_json) {
            Ok(options) => compare_backtests(prepared, &portfolios, &options),
            // Options of the wrong shape (a number where a date belongs) are `invalid_options`, like any other bad
            // option, so the caller gets a reason per portfolio instead of an exception.
            Err(error) => {
                let message = format!("옵션의 형식이 올바르지 않습니다: {error}");
                let request: serde_json::Value =
                    serde_json::from_str(options_json).unwrap_or_default();
                let text = |key: &str| request[key].as_str().unwrap_or_default().to_string();
                pbl_engine::CompareResult {
                    start: text("start"),
                    end: text("end"),
                    results: Vec::new(),
                    failures: portfolios
                        .iter()
                        .map(|p| {
                            BacktestFailure::new(
                                &p.id,
                                FailureReason::InvalidOptions,
                                message.clone(),
                            )
                        })
                        .collect(),
                    warnings: Vec::new(),
                }
            }
        };
        Ok(Comparison {
            start: compared.start,
            end: compared.end,
            results: compared.results,
            failures: compared.failures,
            warnings: compared.warnings,
        })
    }

    pub fn try_evaluate_summaries(&self, jobs_json: &str) -> Result<String, String> {
        let Some(prepared) = &self.prepared else {
            return Err(String::from("데이터셋이 로드되지 않았습니다."));
        };
        let jobs: Vec<ExploreJob> = serde_json::from_str(jobs_json)
            .map_err(|e| format!("탐색 요청 형식이 올바르지 않습니다: {e}"))?;
        let summaries = evaluate_summaries(prepared, &jobs);
        serde_json::to_string(&summaries).map_err(|e| format!("탐색 결과를 쓰지 못했습니다: {e}"))
    }
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Engine {
        Engine::default()
    }

    /// Validates the dataset once and keeps it for every later `compare`.
    pub fn load(&mut self, dataset_json: &str) -> Result<(), JsError> {
        self.try_load(dataset_json).map_err(|m| JsError::new(&m))
    }

    /// The forecast of `plan_json` (CONTRACT section 10) as a `ForecastOutcome` in JSON.
    pub fn forecast(&self, plan_json: &str, options_json: &str) -> Result<String, JsError> {
        self.try_forecast(plan_json, options_json)
            .map_err(|m| JsError::new(&m))
    }

    /// One path shard of the retirement-age search (CONTRACT section 10.12) as JSON.
    #[wasm_bindgen(js_name = searchShard)]
    pub fn search_shard(
        &self,
        plan_json: &str,
        options_json: &str,
        path_start: usize,
        path_end: usize,
    ) -> Result<String, JsError> {
        self.try_search_shard(plan_json, options_json, path_start, path_end)
            .map_err(|m| JsError::new(&m))
    }

    /// Runs a comparison on common dates. A portfolio the engine refuses is a failure inside the result, not an error;
    /// an `Error` means the request itself could not be read or no dataset is loaded.
    pub fn compare(
        &self,
        portfolios_json: &str,
        options_json: &str,
    ) -> Result<Comparison, JsError> {
        self.try_compare(portfolios_json, options_json)
            .map_err(|m| JsError::new(&m))
    }

    /// Evaluates a batch of summary-only exploration jobs in one call, returning JSON of `(ExploreSummary | null)[]`.
    #[wasm_bindgen(js_name = evaluateSummaries)]
    pub fn evaluate_summaries(&self, jobs_json: &str) -> Result<String, JsError> {
        self.try_evaluate_summaries(jobs_json)
            .map_err(|m| JsError::new(&m))
    }
}

/// A finished comparison, held on the Rust side until the caller frees it.
#[wasm_bindgen]
pub struct Comparison {
    start: String,
    end: String,
    results: Vec<BacktestResult>,
    failures: Vec<BacktestFailure>,
    warnings: Vec<BacktestWarning>,
}

/// `CompareResult` as JSON, minus the per-day series. `dates` is written once: every result shares it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CompareMeta<'a> {
    start: &'a str,
    end: &'a str,
    dates: &'a [String],
    results: Vec<ResultMeta<'a>>,
    failures: &'a [BacktestFailure],
    warnings: &'a [BacktestWarning],
}

impl Comparison {
    pub fn meta_json(&self) -> String {
        let meta = CompareMeta {
            start: &self.start,
            end: &self.end,
            dates: self.results.first().map_or(&[], |r| r.dates.as_slice()),
            results: self.results.iter().map(BacktestResult::meta).collect(),
            failures: &self.failures,
            warnings: &self.warnings,
        };
        // Serialising plain structs of strings and finite numbers cannot fail (the engine never returns NaN).
        serde_json::to_string(&meta).unwrap_or_else(|_| String::from("{}"))
    }

    /// One series of result `index` by its JSON name, copied. An index out of range is an empty series; a name that is
    /// not in [`DAILY_SERIES`] is an error.
    pub fn series_of(&self, index: usize, key: &str) -> Result<Vec<f64>, String> {
        if !DAILY_SERIES.contains(&key) {
            return Err(format!("{key}은(는) 결과의 일별 시계열이 아닙니다."));
        }
        Ok(self
            .results
            .get(index)
            .and_then(|result| result.daily_series(key))
            .map(<[f64]>::to_vec)
            .unwrap_or_default())
    }
}

#[wasm_bindgen]
impl Comparison {
    /// JSON text: see [`CompareMeta`]. Parsed by the TypeScript adapter.
    pub fn meta(&self) -> String {
        self.meta_json()
    }

    #[wasm_bindgen(js_name = resultCount)]
    pub fn result_count(&self) -> usize {
        self.results.len()
    }

    /// One per-day series of result `index` (a name from `dailySeriesKeys`) as a `Float64Array` the caller owns.
    pub fn series(&self, index: usize, key: &str) -> Result<Vec<f64>, JsError> {
        self.series_of(index, key).map_err(|m| JsError::new(&m))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn dataset_json() -> String {
        json!({
            "schemaVersion": 1, "generatedAt": "t",
            "dates": ["2023-01-31", "2023-02-01", "2023-02-02", "2023-02-03"],
            "assets": {
                "A": { "returns": [null, 0.01, -0.02, 0.03], "distributions": { "i": [], "y": [] },
                    "segments": [{ "start": "2023-01-31", "end": "2023-02-03", "level": "ACTUAL_ETF", "sourceId": "a", "sourceLabel": "A" }],
                    "actualFrom": "2023-01-31" },
                "B": { "returns": [null, 0.0, 0.01, 0.0], "distributions": { "i": [], "y": [] },
                    "segments": [{ "start": "2023-01-31", "end": "2023-02-03", "level": "ACTUAL_ETF", "sourceId": "b", "sourceLabel": "B" }],
                    "actualFrom": "2023-01-31" }
            },
            "riskFree": { "returns": [null, 0, 0, 0], "sourceId": "r", "sourceLabel": "rf" },
            "fx": { "usdkrw": [1000, 1000, 1000, 1000], "sourceLabel": "fx" },
            "cpi": { "months": ["2023-01"], "values": [100], "sourceLabel": "c", "seasonallyAdjusted": true }
        })
        .to_string()
    }

    fn options(initial: Value) -> String {
        json!({
            "start": "2023-01-31", "end": "2023-02-03", "dataMode": "extended", "initialUsd": initial,
            "monthlyContributionUsd": 0, "rebalance": { "kind": "none" }, "reinvestDistributions": true,
            "feeBps": 0, "slippageBps": 0, "taxRatePct": 0, "fxMode": "none", "real": false
        })
        .to_string()
    }

    fn portfolios() -> String {
        json!([
            { "id": "p", "name": "p", "weights": { "B": 40, "A": 60 } },
            { "id": "bad", "name": "bad", "weights": { "A": 60 } },
            { "id": "ghost", "name": "ghost", "weights": { "ZZZ": 100 } }
        ])
        .to_string()
    }

    fn loaded() -> Engine {
        let mut engine = Engine::new();
        engine.try_load(&dataset_json()).expect("dataset loads");
        engine
    }

    #[test]
    fn a_forecast_goes_in_as_json_and_comes_out_as_an_outcome() {
        let engine = loaded();
        let plan = json!({ "kind": "life-plan", "schemaVersion": 2 }).to_string();
        let refused: Value = serde_json::from_str(
            &engine
                .try_forecast(&plan, &json!({ "paths": 1, "seed": 1 }).to_string())
                .expect("outcome"),
        )
        .expect("json");
        assert_eq!(refused["status"], "failure");
        assert_eq!(refused["reason"], "unsupported_version");
        assert!(engine.try_forecast("{", "{}").is_err());
        assert!(Engine::new().try_forecast("{}", "{}").is_err());
    }

    #[test]
    fn a_comparison_splits_into_json_and_series() {
        let comparison = loaded()
            .try_compare(&portfolios(), &options(json!(100)))
            .expect("compare");
        let meta: Value = serde_json::from_str(&comparison.meta_json()).expect("meta is JSON");
        assert_eq!(meta["start"], "2023-01-31");
        assert_eq!(meta["dates"].as_array().expect("dates").len(), 4);
        let results = meta["results"].as_array().expect("results");
        assert_eq!(results.len(), 1);
        let first = results[0].as_object().expect("a result");
        for key in std::iter::once("dates").chain(DAILY_SERIES) {
            assert!(
                !first.contains_key(key),
                "{key} travels as a typed array or once"
            );
        }
        assert_eq!(
            first["assetIds"],
            json!(["B", "A"]),
            "weight order decides the column order"
        );
        let failures = meta["failures"].as_array().expect("failures");
        let reasons: Vec<&str> = failures
            .iter()
            .map(|f| f["reason"].as_str().expect("reason"))
            .collect();
        assert_eq!(reasons, ["invalid_weights", "unknown_asset"]);

        assert_eq!(comparison.results.len(), 1);
        for key in DAILY_SERIES {
            let series = comparison.series_of(0, key).expect("a series");
            let days = if key == "weights" { 8 } else { 4 };
            assert_eq!(series.len(), days, "{key}: dates (x assets for weights)");
        }
        assert!(
            comparison
                .series_of(5, "value")
                .expect("a series")
                .is_empty()
        );
        assert!(comparison.series_of(0, "valu").is_err());
        assert_eq!(daily_series_keys(), DAILY_SERIES);
        let value = comparison.series_of(0, "value").expect("a series");
        assert_eq!(value[0], 100.0);
        assert_eq!(
            value[3],
            meta["results"][0]["finalValue"]
                .as_f64()
                .expect("finalValue")
        );
    }

    #[test]
    fn a_bad_dataset_is_refused_with_the_korean_message_and_forgets_the_old_one() {
        let mut engine = loaded();
        let broken = dataset_json().replace("\"2023-02-01\"", "\"2023-02-30\"");
        let message = engine.try_load(&broken).expect_err("refused");
        assert!(message.contains("올바른 날짜가 아닙니다"), "{message}");
        assert_eq!(
            validate_dataset(&broken).as_deref(),
            Some(message.as_str()),
            "validateDataset gives the message load throws"
        );
        assert_eq!(validate_dataset(&dataset_json()), None);
        let error = engine
            .try_compare(&portfolios(), &options(json!(100)))
            .err()
            .expect("nothing is loaded");
        assert!(error.contains("로드되지 않았습니다"), "{error}");
        assert!(Engine::new().try_compare("[]", "{}").is_err());
        let wrong = validate_dataset(r#"{"schemaVersion":2}"#).expect("refused");
        assert!(wrong.contains("schemaVersion"), "{wrong}");
    }

    #[test]
    fn a_request_that_cannot_be_read_is_an_error_but_non_finite_numbers_are_failures() {
        let engine = loaded();
        assert!(engine.try_compare("{", &options(json!(100))).is_err());
        // Options of the wrong shape are refused per portfolio, with the reason.
        let wrong = engine
            .try_compare(&portfolios(), r#"{"start":20230131,"end":"2023-02-03"}"#)
            .expect("a reason, not an error");
        let wrong_meta: Value = serde_json::from_str(&wrong.meta_json()).expect("meta");
        let reasons: Vec<&str> = wrong_meta["failures"]
            .as_array()
            .expect("failures")
            .iter()
            .map(|f| f["reason"].as_str().expect("reason"))
            .collect();
        assert_eq!(reasons, ["invalid_options"; 3]);
        assert_eq!(wrong_meta["end"], "2023-02-03");
        // JSON.stringify turns NaN into null; the engine refuses it with a reason instead of the request failing.
        let comparison = engine
            .try_compare(&portfolios(), &options(Value::Null))
            .expect("null reads as NaN");
        let meta: Value = serde_json::from_str(&comparison.meta_json()).expect("meta");
        assert!(meta["results"].as_array().expect("results").is_empty());
        let failures = meta["failures"].as_array().expect("failures");
        assert_eq!(failures.len(), 3);
        assert!(failures.iter().all(|f| f["reason"] == "invalid_options"));
        assert_eq!(meta["dates"], json!([]));
    }

    #[test]
    fn one_loaded_dataset_serves_many_comparisons() {
        let engine = loaded();
        let a = engine
            .try_compare(&portfolios(), &options(json!(100)))
            .expect("a");
        let b = engine
            .try_compare(&portfolios(), &options(json!(100)))
            .expect("b");
        assert_eq!(a.meta_json(), b.meta_json());
        assert_eq!(a.series_of(0, "twr"), b.series_of(0, "twr"));
    }
}
