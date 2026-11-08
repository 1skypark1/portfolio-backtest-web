//! `BacktestOutcome::from_value` reads a result another producer wrote (the wasm assembly in the browser tests) as
//! strictly as the types allow: what the engine wrote reads back unchanged, a missing or unknown field fails and
//! names where, and a rule with a part it does not have fails.

use pbl_engine::{BacktestOptions, BacktestOutcome, Portfolio, PreparedDataset, run_backtest};
use serde_json::{Value, json};

fn dataset() -> PreparedDataset {
    // About 130 weekdays from 2023-01-02, so that month-end rebalances, yearly tax rows and rolling-free results all
    // have content; the two assets move apart so a calendar rebalance trades.
    let mut dates = Vec::new();
    let (mut year, mut month, mut day) = (2023, 1, 2);
    let days_in = |y: i32, m: i32| match m {
        2 => {
            if y % 4 == 0 {
                29
            } else {
                28
            }
        }
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    let mut weekday = 0;
    while dates.len() < 130 {
        if weekday % 7 < 5 {
            dates.push(format!("{year:04}-{month:02}-{day:02}"));
        }
        weekday += 1;
        day += 1;
        if day > days_in(year, month) {
            day = 1;
            month += 1;
            if month > 12 {
                month = 1;
                year += 1;
            }
        }
    }
    let n = dates.len();
    let a: Vec<Value> = (0..n)
        .map(|i| {
            if i == 0 {
                Value::Null
            } else {
                json!(0.004 * (((i * 7) % 5) as f64 - 1.5))
            }
        })
        .collect();
    let b: Vec<Value> = (0..n)
        .map(|i| {
            if i == 0 {
                Value::Null
            } else {
                json!(0.002 * (((i * 3) % 4) as f64 - 1.0))
            }
        })
        .collect();
    let flat: Vec<Value> = (0..n)
        .map(|i| if i == 0 { Value::Null } else { json!(0.0) })
        .collect();
    let first = dates[0].clone();
    let last = dates[n - 1].clone();
    let doc = json!({
        "schemaVersion": 1, "generatedAt": "t", "dates": dates,
        "assets": {
            "A": { "returns": a, "distributions": { "i": [40, 90], "y": [0.01, 0.01] },
                "segments": [{ "start": first, "end": last, "level": "ACTUAL_ETF", "sourceId": "a", "sourceLabel": "A" }],
                "actualFrom": first },
            "B": { "returns": b, "distributions": { "i": [], "y": [] },
                "segments": [{ "start": first, "end": last, "level": "PROXY_ASSET", "sourceId": "b", "sourceLabel": "B", "note": "n" }],
                "actualFrom": null }
        },
        "riskFree": { "returns": flat, "sourceId": "r", "sourceLabel": "rf" },
        "fx": { "usdkrw": vec![1000; n], "sourceLabel": "fx" },
        "cpi": { "months": ["2023-01"], "values": [100], "sourceLabel": "c", "seasonallyAdjusted": true }
    });
    PreparedDataset::from_value(&doc).expect("valid dataset")
}

fn outcome(tax_mode: &str) -> BacktestOutcome {
    let portfolio: Portfolio = serde_json::from_value(json!({
        "id": "p", "name": "p", "weights": { "B": 40, "A": 60 }
    }))
    .expect("portfolio");
    let options: BacktestOptions = serde_json::from_value(json!({
        "start": "2023-01-03", "end": "2023-06-30", "dataMode": "extended", "initialUsd": 100,
        "monthlyContributionUsd": 10, "rebalance": { "kind": "calendar", "period": "monthly" },
        "reinvestDistributions": true, "feeBps": 5, "slippageBps": 0, "taxRatePct": 0,
        "fxMode": "none", "real": false, "taxMode": tax_mode
    }))
    .expect("options");
    run_backtest(&dataset(), &portfolio, &options)
}

fn written(tax_mode: &str) -> Value {
    serde_json::to_value(outcome(tax_mode)).expect("serialise")
}

fn node_at<'a>(value: &'a mut Value, path: &[&str]) -> &'a mut Value {
    let mut node = value;
    for key in path {
        node = match key.parse::<usize>() {
            Ok(at) => &mut node[at],
            Err(_) => &mut node[*key],
        };
    }
    node
}

fn error_of(value: &Value) -> String {
    BacktestOutcome::from_value(value).expect_err("must not read")
}

#[test]
fn what_the_engine_wrote_reads_back_unchanged() {
    for mode in ["simple", "korea"] {
        let before = outcome(mode);
        assert!(before.is_ok());
        let after = BacktestOutcome::from_value(&written(mode)).expect("reads");
        assert_eq!(before, after, "taxMode {mode}");
    }
}

#[test]
fn a_failure_reads_back_too() {
    let failure = json!({"status":"failure","portfolioId":"p","reason":"null_gap","message":"m",
        "gaps":[{"series":"asset","id":"A","start":"2023-01-01","end":"2023-01-02","days":2}]});
    assert!(BacktestOutcome::from_value(&failure).is_ok());
    let mut extra = failure.clone();
    extra["gaps"][0]["note"] = json!("x");
    assert!(error_of(&extra).contains("note"));
    let mut top = failure.clone();
    top["invented"] = json!(1);
    assert!(error_of(&top).contains("invented"));
    let mut missing = failure.clone();
    missing.as_object_mut().unwrap().remove("portfolioId");
    assert!(error_of(&missing).contains("portfolioId"));
}

#[test]
fn a_band_width_written_as_an_integer_reads_like_the_float_the_engine_wrote() {
    // JSON.parse and JSON.stringify turn 5.0 into 5.
    let portfolio: Portfolio =
        serde_json::from_value(json!({"id": "p", "name": "p", "weights": {"B": 40, "A": 60}}))
            .unwrap();
    let options: BacktestOptions = serde_json::from_value(json!({
        "start": "2023-01-03", "end": "2023-06-30", "dataMode": "extended", "initialUsd": 100,
        "monthlyContributionUsd": 10, "rebalance": { "kind": "band", "bandPct": 5, "policy": "partial" },
        "reinvestDistributions": true, "feeBps": 5, "slippageBps": 0, "taxRatePct": 0, "fxMode": "none", "real": false
    })).unwrap();
    let outcome = run_backtest(&dataset(), &portfolio, &options);
    let mut value = serde_json::to_value(&outcome).unwrap();
    value["rebalanceRule"] = json!({"kind": "band", "bandPct": 5, "policy": "partial"});
    assert_eq!(BacktestOutcome::from_value(&value).unwrap(), outcome);
    value["rebalanceRule"]["invented"] = json!(1);
    assert!(error_of(&value).contains("rebalanceRule"));
}

#[test]
fn a_series_of_the_wrong_length_is_refused() {
    let mut value = written("simple");
    value["twr"].as_array_mut().unwrap().pop();
    assert!(error_of(&value).contains("twr"));
    let mut value = written("simple");
    value["weights"].as_array_mut().unwrap().pop();
    assert!(error_of(&value).contains("weights"));
}

#[test]
fn an_unknown_field_is_refused_at_every_depth() {
    for (path, name) in [
        (vec![], "invented"),
        (vec!["metrics"], "invented"),
        (vec!["rolling"], "invented"),
        (vec!["rolling", "threeYear"], "invented"),
        (vec!["correlation"], "invented"),
        (vec!["reliability"], "invented"),
        (vec!["reliability", "segments", "0"], "invented"),
        (vec!["annualReturns", "0"], "invented"),
        (vec!["warnings", "0"], "invented"),
        (vec!["taxEstimate"], "invented"),
        (vec!["taxEstimate", "total"], "invented"),
        (vec!["taxEstimate", "byYear", "0"], "invented"),
        (vec!["rebalances", "0"], "invented"),
    ] {
        let mut value = written("korea");
        let node = node_at(&mut value, &path);
        assert!(node.is_object(), "{path:?} is an object");
        node[name] = json!(1);
        assert!(error_of(&value).contains(name), "{path:?}");
    }
}

#[test]
fn a_missing_field_is_refused_and_named() {
    for (path, name) in [
        (vec![], "rolling"),
        (vec![], "warnings"),
        (vec![], "dates"),
        (vec!["metrics"], "mwr"),
        (vec!["metrics"], "mddRecoveryDate"),
        (vec!["rolling", "fiveYear"], "volatility"),
        (vec!["annualReturns", "0"], "partial"),
        (vec!["rebalances", "0"], "decisionDate"),
        (vec!["taxEstimate"], "basisClipped"),
    ] {
        let mut value = written("korea");
        let node = node_at(&mut value, &path);
        assert!(
            node.as_object_mut().and_then(|o| o.remove(name)).is_some(),
            "{path:?}.{name} should exist"
        );
        assert!(error_of(&value).contains(name), "{path:?}.{name}");
    }
}

#[test]
fn a_rule_with_a_part_it_does_not_have_is_refused() {
    let mut value = written("simple");
    value["rebalanceRule"]["invented"] = json!(1);
    assert!(error_of(&value).contains("rebalanceRule"));
    let mut value = written("simple");
    value["rebalanceRule"] = json!({"kind": "calendar"});
    assert!(error_of(&value).contains("rebalanceRule"));
}

#[test]
fn a_status_that_is_neither_is_refused() {
    assert!(error_of(&json!({"status": "maybe"})).contains("status"));
    assert!(error_of(&json!({})).contains("status"));
}

#[test]
fn a_series_routed_to_the_wrong_name_is_refused() {
    for (a, b) in [
        ("twr", "drawdown"),
        ("value", "twr"),
        ("cashWeight", "drawdown"),
    ] {
        let mut value = written("simple");
        let (x, y) = (value[a].clone(), value[b].clone());
        value[a] = y;
        value[b] = x;
        assert!(BacktestOutcome::from_value(&value).is_err(), "{a} <-> {b}");
    }
}
