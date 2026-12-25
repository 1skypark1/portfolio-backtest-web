//! Scenarios and crashes (CONTRACT 10.4 step 6, 10.8, 10.10, issue #134), over synthetic data only. The values of each
//! rule are the goldens' and the cross-check's; here are the properties between runs.

use pbl_engine::{PreparedDataset, SearchCache, run_forecast, run_forecast_cached};
use serde_json::{Value, json};

/// Monthly rows from 2000-01 to 2026-12, one session per month, so that every episode is in the material. Asset A and B
/// move in both directions, A pays every third month, and the exchange rate moves.
fn dataset() -> PreparedDataset {
    let months = 27 * 12;
    let dates: Vec<String> = (0..months)
        .map(|m| format!("{}-{:02}-28", 2000 + m / 12, m % 12 + 1))
        .collect();
    let asset = |pattern: &[f64], paid: bool| {
        let returns: Vec<Value> = (0..months)
            .map(|i| match i {
                0 => Value::Null,
                i => json!(pattern[i % pattern.len()]),
            })
            .collect();
        let rows: Vec<usize> = if paid {
            (1..months).step_by(3).collect()
        } else {
            Vec::new()
        };
        json!({
            "returns": returns,
            "distributions": { "i": rows, "y": rows.iter().map(|_| 0.004).collect::<Vec<_>>() },
            "segments": [{ "start": dates[0], "end": dates[months - 1], "level": "ACTUAL_ETF" }],
            "actualFrom": dates[0],
        })
    };
    let fx: Vec<f64> = (0..months)
        .map(|i| [1000.0, 1100.0, 950.0, 1200.0, 1050.0][i % 5])
        .collect();
    PreparedDataset::from_value(&json!({
        "schemaVersion": 1,
        "dates": dates,
        "assets": {
            "A": asset(&[0.06, -0.09, 0.03, 0.11, -0.04, 0.01, -0.02], true),
            "B": asset(&[0.01, -0.01, 0.02], false),
            "SGOV": asset(&[0.003], true),
        },
        "riskFree": { "returns": vec![0.0; months] },
        "fx": { "usdkrw": fx },
        "cpi": { "months": ["2000-01"], "values": [100] },
    }))
    .expect("synthetic dataset")
}

fn portfolio(weights: Value, rule: Value) -> Value {
    json!({ "kind": "portfolio", "weights": weights, "rebalance": rule })
}

fn plan() -> Value {
    json!({
        "kind": "life-plan", "schemaVersion": 1, "asOf": "2026-12",
        "currentAge": 40, "currentAgeMonths": 3, "endAge": 70, "retirementAge": 55,
        "inflationPct": 2, "returnAdjustPct": 1, "successThresholdPct": 80, "fiMultiple": 25,
        "cash": { "amountKrw": 5_000_000, "annualRatePct": 1 },
        "assets": [
            { "id": "etf", "name": "ETF", "kind": "investment", "amountKrw": 200_000_000, "costBasisKrw": 120_000_000,
              "growth": portfolio(json!({ "A": 60, "B": 20, "SGOV": 20 }), json!({ "kind": "calendar", "period": "annual" })) },
            { "id": "pen", "name": "pension", "kind": "pension", "amountKrw": 50_000_000, "accessAge": 57,
              "growth": portfolio(json!({ "B": 100 }), json!({ "kind": "none" })),
              "contribution": { "monthlyKrw": 300_000, "source": "household" } },
        ],
        "incomes": [{ "id": "s", "name": "save", "kind": "work", "monthlyKrw": 4_000_000 }],
        "expenses": [{ "id": "e", "name": "life", "monthlyKrw": 2_500_000 }],
        "tax": { "capitalGainsPct": 22, "deductionKrw": 2_500_000, "withholdingPct": 15, "pensionPct": 5.5 },
        "scenarios": [],
    })
}

fn historical(at: Value, episode: &str, fx: &str) -> Value {
    json!({ "kind": "historical", "at": at, "episode": episode, "fx": fx })
}

fn custom(at: Value, drop: f64, months: u32) -> Value {
    json!({ "kind": "custom", "at": at, "dropPct": drop, "months": months })
}

/// The plan with one scenario per change set, and options that ask for all of them.
fn asking(changes: &[Value], paths: u32, search: bool) -> (Value, Value) {
    let mut plan = plan();
    plan["scenarios"] = changes
        .iter()
        .enumerate()
        .map(|(i, changes)| json!({ "id": format!("s{i}"), "name": "s", "changes": changes }))
        .collect();
    let ids: Vec<String> = (0..changes.len()).map(|i| format!("s{i}")).collect();
    let options = json!({ "paths": paths, "seed": 20261224, "scenarioIds": ids, "retirementSearch": search,
        "cashflow": true, "tracePaths": [0, 3] });
    (plan, options)
}

fn run(data: &PreparedDataset, plan: &Value, options: &Value) -> Value {
    let out = serde_json::to_value(run_forecast(data, plan, options)).expect("serialise");
    assert_eq!(out["status"], "ok", "{out}");
    out
}

/// A scenario run without the fields that name it.
fn anonymous(run: &Value) -> Value {
    let mut run = run.clone();
    let map = run.as_object_mut().expect("run");
    map.remove("scenarioId");
    run
}

#[test]
fn a_scenario_that_changes_nothing_is_the_base_plan_bit_for_bit() {
    let data = dataset();
    let (plan, options) = asking(&[json!({})], 100, true);
    let out = run(&data, &plan, &options);
    assert_eq!(anonymous(&out["scenarios"][0]), anonymous(&out["base"]));
    assert_eq!(out["scenarios"][0]["scenarioId"], "s0");
}

#[test]
fn a_change_of_the_base_plan_reaches_every_scenario() {
    let data = dataset();
    let (mut plan, options) = asking(&[json!({ "retirementAge": 60 })], 100, false);
    let before = run(&data, &plan, &options);
    plan["expenses"][0]["monthlyKrw"] = json!(3_500_000);
    let after = run(&data, &plan, &options);
    let rows = |out: &Value| out["scenarios"][0]["main"]["rows"].clone();
    assert_ne!(rows(&before), rows(&after));
}

/// The traced steps of one run of `result`'s first scenario or base plan.
fn steps(run: &Value) -> &Vec<Value> {
    run["main"]["traces"][0]["steps"].as_array().expect("steps")
}

#[test]
fn a_crash_overwrites_its_months_and_moves_no_draw() {
    let data = dataset();
    let (plan, options) = asking(
        &[
            json!({ "crash": historical(json!(45), "gfc", "actual") }),
            json!({ "crash": custom(json!(45), 40.0, 6) }),
        ],
        50,
        false,
    );
    let out = run(&data, &plan, &options);
    let base = steps(&out["base"]);
    let start = 12 * 45 - (12 * 40 + 3) + 1;
    for (i, k) in [(0, 16), (1, 6)] {
        let scenario = steps(&out["scenarios"][i]);
        for (t, (a, b)) in base.iter().zip(scenario).enumerate() {
            let inside = t >= start && t < start + k;
            if !inside {
                assert_eq!(a["material"], b["material"], "step {t}");
            }
            if t < start {
                assert_eq!(a, b, "step {t}");
            }
        }
    }
    // The historical window names the months of the episode; the custom one keeps the drawn months.
    let months: Vec<&str> = steps(&out["scenarios"][0])[start..start + 16]
        .iter()
        .map(|s| s["material"].as_str().expect("month"))
        .collect();
    assert_eq!((months[0], months[15]), ("2007-11", "2009-02"));
    assert_eq!(
        steps(&out["scenarios"][1])[start]["material"],
        base[start]["material"]
    );
    assert!(out["scenarios"][0]["crash"]["fxChange"].is_number());
    assert!(out["scenarios"][1].get("crash").is_none());
}

#[test]
fn the_search_of_a_crash_is_every_candidate_run_on_its_own() {
    let data = dataset();
    let crashes = [
        custom(json!("retirement"), 45.0, 3),
        historical(json!("retirement"), "dotcom", "actual"),
        historical(json!(50), "covid", "flat"),
        custom(json!(41), 90.0, 24),
    ];
    let paths = 60;
    for crash in crashes {
        let (plan, options) = asking(&[json!({ "crash": crash })], paths, true);
        let out = run(&data, &plan, &options);
        let search = &out["scenarios"][0]["main"]["retirement"]["byAge"];
        let by_age = search.as_array().expect("ages");
        assert_eq!(by_age.len(), 30);
        for candidate in by_age {
            let age = candidate["age"].clone();
            let (plan, options) = asking(
                &[json!({ "crash": crash, "retirementAge": age })],
                paths,
                false,
            );
            let alone = run(&data, &plan, &options);
            assert_eq!(
                candidate["success"], alone["scenarios"][0]["main"]["success"],
                "{crash} at {age}"
            );
        }
    }
}

#[test]
fn a_scenario_that_cannot_be_computed_stays_in_its_place() {
    let data = dataset();
    let (plan, options) = asking(
        &[
            json!({ "crash": custom(json!(45), 40.0, 6), "retirementAge": 80 }),
            json!({ "crash": custom(json!(45), 40.0, 6) }),
        ],
        20,
        false,
    );
    let out = run(&data, &plan, &options);
    let failed = &out["scenarios"][0];
    assert_eq!(failed["status"], "failure");
    assert_eq!(failed["reason"], "invalid_plan");
    assert_eq!(failed["path"], "scenarios[0].changes.retirementAge");
    assert_eq!(out["scenarios"][1]["status"], "ok");
}

#[test]
fn the_kept_search_answers_like_a_new_one_and_only_for_its_own_plan() {
    let data = dataset();
    let mut cache = SearchCache::default();
    let (mut plan, options) = asking(&[json!({ "crash": custom(json!(45), 40.0, 6) })], 60, true);
    let mut alone = options.clone();
    alone["scenarioIds"] = json!([]);
    let ask = |cache: &mut SearchCache, plan: &Value, options: &Value| {
        serde_json::to_value(run_forecast_cached(&data, plan, options, cache)).expect("serialise")
    };
    let _ = ask(&mut cache, &plan, &alone);
    assert_eq!(
        ask(&mut cache, &plan, &options),
        run(&data, &plan, &options)
    );
    plan["expenses"][0]["monthlyKrw"] = json!(3_500_000);
    assert_eq!(
        ask(&mut cache, &plan, &options),
        run(&data, &plan, &options)
    );
}
