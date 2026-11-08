//! `BacktestResult::meta` must carry every serialised field except `dates` and the six per-day series, in the same
//! order, with the same values. The wasm layer relies on it to send the series as typed arrays instead of JSON.

use pbl_engine::{BacktestOptions, DAILY_SERIES, Portfolio, PreparedDataset, run_backtest};
use serde_json::{Value, json};

fn dataset() -> PreparedDataset {
    let dates = ["2023-01-31", "2023-02-01", "2023-02-02", "2023-02-03"];
    let doc = json!({
        "schemaVersion": 1, "generatedAt": "t", "dates": dates,
        "assets": {
            "A": { "returns": [null, 0.01, -0.02, 0.03], "distributions": { "i": [2], "y": [0.01] },
                "segments": [{ "start": "2023-01-31", "end": "2023-02-03", "level": "ACTUAL_ETF", "sourceId": "a", "sourceLabel": "A" }],
                "actualFrom": "2023-01-31" },
            "B": { "returns": [null, 0.0, 0.01, 0.0], "distributions": { "i": [], "y": [] },
                "segments": [{ "start": "2023-01-31", "end": "2023-02-02", "level": "PROXY_ASSET", "sourceId": "b", "sourceLabel": "B", "note": "n" },
                             { "start": "2023-02-03", "end": "2023-02-03", "level": "ACTUAL_ETF", "sourceId": "b2", "sourceLabel": "B2" }],
                "actualFrom": "2023-02-03" }
        },
        "riskFree": { "returns": [null, 0, 0, 0], "sourceId": "r", "sourceLabel": "rf" },
        "fx": { "usdkrw": [1000, 1000, 1000, 1000], "sourceLabel": "fx" },
        "cpi": { "months": ["2023-01"], "values": [100], "sourceLabel": "c", "seasonallyAdjusted": true }
    });
    PreparedDataset::from_value(&doc).expect("valid dataset")
}

#[test]
fn meta_is_the_result_without_dates_and_series() {
    let portfolio: Portfolio = serde_json::from_value(json!({
        "id": "p", "name": "p", "weights": { "B": 40, "A": 60 }
    }))
    .expect("portfolio");
    let options: BacktestOptions = serde_json::from_value(json!({
        "start": "2023-01-31", "end": "2023-02-03", "dataMode": "extended", "initialUsd": 100,
        "monthlyContributionUsd": 10, "rebalance": { "kind": "calendar", "period": "monthly" },
        "reinvestDistributions": true, "feeBps": 5, "slippageBps": 0, "taxRatePct": 0,
        "fxMode": "none", "real": false
    }))
    .expect("options");
    let outcome = run_backtest(&dataset(), &portfolio, &options);
    let result = outcome.ok().expect("a result");

    let Value::Object(full) = serde_json::to_value(result).expect("full") else {
        panic!("a result is an object");
    };
    let Value::Object(meta) = serde_json::to_value(result.meta()).expect("meta") else {
        panic!("a meta is an object");
    };
    let expected: Vec<&String> = full
        .keys()
        .filter(|k| *k != "dates" && !DAILY_SERIES.contains(&k.as_str()))
        .collect();
    let actual: Vec<&String> = meta.keys().collect();
    assert_eq!(
        actual, expected,
        "meta keeps the key set and order of BacktestResult"
    );
    for key in expected {
        assert_eq!(meta[key], full[key], "{key}");
    }
    // The list names exactly the per-day series: each is an array of numbers in the result and reachable by name.
    for key in DAILY_SERIES {
        assert!(full[key].is_array(), "{key} is a series of the result");
        let series = result.daily_series(key).expect("reachable by name");
        assert_eq!(
            series.len(),
            full[key].as_array().map_or(0, Vec::len),
            "{key}"
        );
    }
    assert!(result.daily_series("dates").is_none());
    let moved: Vec<&String> = full
        .keys()
        .filter(|k| !meta.contains_key(*k) && *k != "dates")
        .collect();
    assert_eq!(
        moved,
        DAILY_SERIES.iter().collect::<Vec<_>>(),
        "the fields meta leaves out are DAILY_SERIES, in order"
    );
}

#[test]
fn non_finite_numbers_arrive_as_null_and_are_refused_with_a_reason() {
    // JSON.stringify writes NaN and Infinity as null.
    let options: BacktestOptions = serde_json::from_value(json!({
        "start": "2023-01-31", "end": "2023-02-03", "dataMode": "extended", "initialUsd": null,
        "monthlyContributionUsd": 0, "rebalance": { "kind": "none" },
        "reinvestDistributions": true, "feeBps": 0, "slippageBps": 0, "taxRatePct": 0,
        "fxMode": "none", "real": false
    }))
    .expect("null is read as NaN");
    assert!(options.initial_usd.is_nan());
    let portfolio: Portfolio = serde_json::from_value(json!({
        "id": "p", "name": "p", "weights": { "A": 100 }
    }))
    .expect("portfolio");
    let failure = run_backtest(&dataset(), &portfolio, &options);
    assert_eq!(
        failure.failure().expect("refused").reason.as_str(),
        "invalid_options"
    );

    let loose: Portfolio = serde_json::from_value(json!({
        "id": "q", "name": "q", "weights": { "A": null, "B": 100 }
    }))
    .expect("null weight is read as NaN");
    assert!(loose.weights.get("A").expect("A").is_nan());
}
