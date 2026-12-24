//! Properties the goldens do not state (CONTRACT 10.4, 10.5, 10.11, 10.17), over synthetic data only.

use pbl_engine::{ForecastOutcome, PreparedDataset, run_forecast};
use serde_json::{Value, json};

/// Monthly rows from 2000-01: one session per month, so material month `i` is row `i + 1`.
fn dataset(returns: &[f64], fx: &[f64]) -> PreparedDataset {
    let months = returns.len();
    let dates: Vec<String> = (0..months)
        .map(|m| format!("{}-{:02}-28", 2000 + m / 12, m % 12 + 1))
        .collect();
    let asset = |values: &[f64]| {
        let values: Vec<Value> = values
            .iter()
            .enumerate()
            .map(|(i, v)| if i == 0 { Value::Null } else { json!(v) })
            .collect();
        json!({
            "returns": values,
            "distributions": { "i": [], "y": [] },
            "segments": [{ "start": dates[0], "end": dates[months - 1], "level": "ACTUAL_ETF" }],
            "actualFrom": dates[0],
        })
    };
    let zeros = vec![0.0; months];
    PreparedDataset::from_value(&json!({
        "schemaVersion": 1,
        "dates": dates,
        "assets": { "A": asset(returns), "B": asset(&zeros), "SGOV": asset(&zeros) },
        "riskFree": { "returns": zeros },
        "fx": { "usdkrw": fx },
        "cpi": { "months": ["2000-01"], "values": [100] },
    }))
    .expect("synthetic dataset")
}

/// Thirty months that move in both directions, with a moving exchange rate.
fn bumpy() -> PreparedDataset {
    let returns: Vec<f64> = (0..30)
        .map(|i| [0.06, -0.09, 0.03, 0.11, -0.04, 0.01, -0.02][i % 7])
        .collect();
    let fx: Vec<f64> = (0..30)
        .map(|i| [1000.0, 1100.0, 950.0, 1200.0][i % 4])
        .collect();
    dataset(&returns, &fx)
}

fn plan() -> Value {
    json!({
        "kind": "life-plan", "schemaVersion": 1, "asOf": "2026-12",
        "currentAge": 40, "currentAgeMonths": 3, "endAge": 70, "retirementAge": 55,
        "inflationPct": 2, "returnAdjustPct": 0, "successThresholdPct": 90, "fiMultiple": 25,
        "cash": { "amountKrw": 5_000_000, "annualRatePct": 1 },
        "assets": [{ "id": "etf", "name": "ETF", "kind": "investment", "amountKrw": 100_000_000,
            "growth": { "kind": "portfolio", "weights": { "A": 60, "B": 40 }, "rebalance": { "kind": "calendar", "period": "annual" } } }],
        "incomes": [{ "id": "s", "name": "save", "kind": "work", "monthlyKrw": 1_500_000 }],
        "expenses": [{ "id": "e", "name": "life", "monthlyKrw": 2_500_000, "from": "retirement" }],
    })
}

fn options() -> Value {
    json!({ "paths": 200, "seed": 20261224 })
}

fn run(prepared: &PreparedDataset, plan: &Value, options: &Value) -> Value {
    serde_json::to_value(run_forecast(prepared, plan, options)).expect("serialise")
}

fn with(mut value: Value, pointer: &str, new: Value) -> Value {
    let (parent, key) = pointer.rsplit_once('/').expect("pointer");
    let parent = value.pointer_mut(parent).expect("parent");
    match parent {
        Value::Array(items) => items[key.parse::<usize>().expect("index")] = new,
        other => other[key] = new,
    }
    value
}

fn rows(result: &Value) -> &Vec<Value> {
    result["base"]["main"]["rows"].as_array().expect("rows")
}

#[test]
fn the_same_input_gives_the_same_result_bit_for_bit() {
    let data = bumpy();
    let a = run_forecast(&data, &plan(), &options());
    let b = run_forecast(&data, &plan(), &options());
    assert!(matches!(a, ForecastOutcome::Ok(_)));
    assert_eq!(a, b);
}

#[test]
fn a_market_without_variation_is_the_compound_formula() {
    // Every month +1% in KRW: no path can differ and V(t) = V0 * 1.01^t + saving * (1.01^t - 1) / 0.01.
    let data = dataset(&[0.01; 40], &[1000.0; 40]);
    let flat = with(
        with(plan(), "/inflationPct", json!(0)),
        "/retirementAge",
        json!(70),
    );
    let flat = with(flat, "/cash/amountKrw", json!(0));
    let flat = with(flat, "/assets/0/growth/weights", json!({ "A": 100 }));
    let result = run(&data, &flat, &json!({ "paths": 20, "seed": 1 }));
    for row in rows(&result) {
        let t = row["step"].as_f64().expect("step");
        let factor = 1.01_f64.powf(t);
        let want = 100_000_000.0 * factor + 1_500_000.0 * (factor - 1.0) / 0.01;
        for band in ["p5", "p50", "p95"] {
            let got = row["spendableKrw"][band].as_f64().expect("band");
            assert!(
                (got - want).abs() <= 1e-9 * want,
                "step {t}: {got} != {want}"
            );
        }
    }
    assert_eq!(result["base"]["main"]["success"]["value"], json!(1.0));
}

#[test]
fn every_surviving_step_balances() {
    let data = bumpy();
    let traced = json!({ "paths": 20, "seed": 3, "tracePaths": [0, 7, 19] });
    let plan = with(
        plan(),
        "/assets/0/growth/rebalance",
        json!({ "kind": "band", "bandPct": 3, "policy": "partial" }),
    );
    let result = run(&data, &plan, &traced);
    let material = |month: &str| -> usize {
        let year: usize = month[..4].parse().expect("year");
        let number: usize = month[5..].parse().expect("month");
        (year - 2000) * 12 + number - 1
    };
    let returns: Vec<f64> = (0..30)
        .map(|i| [0.06, -0.09, 0.03, 0.11, -0.04, 0.01, -0.02][i % 7])
        .collect();
    let fx: Vec<f64> = (0..30)
        .map(|i| [1000.0, 1100.0, 950.0, 1200.0][i % 4])
        .collect();
    for trace in result["base"]["main"]["traces"].as_array().expect("traces") {
        let steps = trace["steps"].as_array().expect("steps");
        let failed = trace["failedStep"].as_u64();
        for pair in steps.windows(2) {
            let (before, after) = (&pair[0], &pair[1]);
            if after["step"].as_u64() == failed {
                assert_eq!(after["cashKrw"], json!(0.0));
                continue;
            }
            let n = |v: &Value| v.as_f64().expect("number");
            let total = |s: &Value| {
                n(&s["cashKrw"])
                    + s["assetsKrw"]
                        .as_array()
                        .expect("assets")
                        .iter()
                        .map(n)
                        .sum::<f64>()
            };
            let m = material(after["material"].as_str().expect("material"));
            // The item's return depends on its mix, so bound the gain by the two assets it holds (B never moves).
            let cash_gain = n(&before["cashKrw"]) * (1.01_f64.powf(1.0 / 12.0) - 1.0);
            let item = n(&before["assetsKrw"][0]);
            let a_factor = (1.0 + returns[m]) * fx[m] / fx[m - 1];
            let b_factor = fx[m] / fx[m - 1];
            let gain = total(after)
                - total(before)
                - (n(&after["inflowKrw"]) - n(&after["outflowKrw"]))
                - cash_gain;
            let (low, high) = (
                item * (a_factor.min(b_factor) - 1.0),
                item * (a_factor.max(b_factor) - 1.0),
            );
            assert!(
                gain >= low - 1.0 && gain <= high + 1.0,
                "{gain} outside {low}..{high}"
            );
        }
    }
}

#[test]
fn more_paths_and_a_later_end_keep_the_earlier_part() {
    let data = bumpy();
    let a = run(
        &data,
        &plan(),
        &json!({ "paths": 3, "seed": 9, "tracePaths": [2] }),
    );
    let b = run(
        &data,
        &plan(),
        &json!({ "paths": 40, "seed": 9, "tracePaths": [2] }),
    );
    assert_eq!(a["base"]["main"]["traces"], b["base"]["main"]["traces"]);
    let longer = run(
        &data,
        &with(plan(), "/endAge", json!(75)),
        &json!({ "paths": 3, "seed": 9, "tracePaths": [2] }),
    );
    let short = a["base"]["main"]["traces"][0]["steps"]
        .as_array()
        .expect("steps");
    let long = longer["base"]["main"]["traces"][0]["steps"]
        .as_array()
        .expect("steps");
    assert_eq!(&long[..short.len()], &short[..]);
}

#[test]
fn more_starting_money_never_makes_a_path_worse() {
    let data = bumpy();
    let poor = run(&data, &plan(), &options());
    for richer in [
        with(plan(), "/cash/amountKrw", json!(80_000_000)),
        with(plan(), "/assets/0/amountKrw", json!(180_000_000)),
    ] {
        let rich = run(&data, &richer, &options());
        for (a, b) in rows(&poor).iter().zip(rows(&rich)) {
            assert!(b["failedPaths"].as_u64() <= a["failedPaths"].as_u64());
            for band in ["p5", "p25", "p50", "p75", "p95"] {
                assert!(b["spendableKrw"][band].as_f64() >= a["spendableKrw"][band].as_f64());
            }
        }
    }
}

#[test]
fn lowering_the_return_never_helps_and_is_the_plan_two_points_down() {
    let data = bumpy();
    let result = run(&data, &plan(), &options());
    let down = run(
        &data,
        &with(plan(), "/returnAdjustPct", json!(-2)),
        &options(),
    );
    assert_eq!(result["base"]["lowered"], down["base"]["main"]);
    let value = |run: &str| {
        result["base"][run]["success"]["value"]
            .as_f64()
            .expect("value")
    };
    assert!(value("lowered") <= value("main"));
}

/// 10.2: the same month moves every asset and the exchange rate. With `B` flat in dollars, its won value follows the
/// exchange rate of the month that also gave `A` its return.
#[test]
fn one_drawn_month_moves_every_asset_and_the_exchange_rate_together() {
    let data = bumpy();
    let plan = with(
        plan(),
        "/assets/0/growth/rebalance",
        json!({ "kind": "none" }),
    );
    let plan = with(plan, "/retirementAge", json!(70));
    let plan = with(plan, "/incomes", json!([]));
    let result = run(
        &data,
        &plan,
        &json!({ "paths": 1, "seed": 5, "tracePaths": [0] }),
    );
    let steps = result["base"]["main"]["traces"][0]["steps"]
        .as_array()
        .expect("steps");
    let returns: Vec<f64> = (0..30)
        .map(|i| [0.06, -0.09, 0.03, 0.11, -0.04, 0.01, -0.02][i % 7])
        .collect();
    let fx: Vec<f64> = (0..30)
        .map(|i| [1000.0, 1100.0, 950.0, 1200.0][i % 4])
        .collect();
    let (mut a, mut b) = (60_000_000.0, 40_000_000.0);
    for step in &steps[1..] {
        let month = step["material"].as_str().expect("material");
        let m = (month[..4].parse::<usize>().expect("year") - 2000) * 12
            + month[5..].parse::<usize>().expect("month")
            - 1;
        a *= (1.0 + returns[m]) * fx[m] / fx[m - 1];
        b *= fx[m] / fx[m - 1];
        let got = step["assetsKrw"][0].as_f64().expect("value");
        assert!(
            (got - (a + b)).abs() < 1e-6 * got.max(1.0),
            "{got} != {}",
            a + b
        );
    }
}

#[test]
fn what_later_tickets_open_is_refused_in_its_place() {
    let data = bumpy();
    let mut cases = vec![
        (with(plan(), "/tax", json!(null)), options(), "tax"),
        (with(plan(), "/housing", json!(false)), options(), "housing"),
        (
            with(plan(), "/scenarios", json!([])),
            options(),
            "scenarios",
        ),
        (
            with(plan(), "/assets/0/kind", json!("pension")),
            options(),
            "assets[0].kind",
        ),
        (
            with(plan(), "/assets/0/growth/kind", json!("fixed")),
            options(),
            "assets[0].growth.kind",
        ),
        (
            with(plan(), "/assets/0/growth/kind", json!("proxy")),
            options(),
            "assets[0].growth.kind",
        ),
        (
            with(plan(), "/assets/0/costBasisKrw", json!(1)),
            options(),
            "assets[0].costBasisKrw",
        ),
    ];
    let mut two = plan();
    let second = two["assets"][0].clone();
    two["assets"].as_array_mut().expect("assets").push(second);
    cases.push((two, options(), "assets[1]"));
    for key in ["scenarioIds", "retirementSearch", "cashflow"] {
        cases.push((
            plan(),
            with(options(), &format!("/{key}"), json!(false)),
            key,
        ));
    }
    for (plan, options, path) in cases {
        let result = run(&data, &plan, &options);
        let path = if result["path"]
            .as_str()
            .is_some_and(|p| p.starts_with("options."))
        {
            format!("options.{path}")
        } else {
            path.to_string()
        };
        assert_eq!(
            result["reason"],
            json!("unsupported_field"),
            "{path}: {result}"
        );
        assert_eq!(result["path"], json!(path), "{result}");
    }
    // A key of the other kind of item is not a later ticket's: it is refused as unknown, after the declared fields.
    let odd = with(plan(), "/assets/0/accessAge", json!(60));
    let result = run(&data, &odd, &options());
    assert_eq!(
        (&result["reason"], &result["path"]),
        (&json!("invalid_plan"), &json!("assets[0].accessAge"))
    );
}

#[test]
fn hostile_values_are_refused_without_panicking() {
    let data = bumpy();
    for bad in [
        json!(null),
        json!("1"),
        json!(-1),
        json!(1e14),
        json!(true),
        json!({}),
    ] {
        let result = run(
            &data,
            &with(plan(), "/cash/amountKrw", bad.clone()),
            &options(),
        );
        assert_eq!(result["reason"], json!("invalid_plan"), "{bad}: {result}");
    }
    for bad in [json!(null), json!([]), json!("x")] {
        assert_eq!(
            run(&data, &bad, &options())["reason"],
            json!("invalid_plan")
        );
        assert_eq!(
            run(&data, &plan(), &bad)["reason"],
            json!("invalid_options")
        );
    }
}

#[test]
fn a_result_that_overflows_is_refused_instead_of_written_as_null() {
    let data = dataset(&[1e200; 40], &[1000.0; 40]);
    let result = run(&data, &plan(), &json!({ "paths": 5, "seed": 1 }));
    assert_eq!(result["reason"], json!("non_finite_result"), "{result}");
}

/// 10.4 step 7: only the numbers handed back are checked. Here a path overflows only if both of its two years hold the
/// one huge month, about one path in a hundred, so no percentile shows it and only a record of that path does.
#[test]
fn an_overflow_that_no_number_of_the_result_shows_is_not_a_failure() {
    let mut returns = vec![0.0; 120];
    returns[60] = 1e200;
    let data = dataset(&returns, &[1000.0; 120]);
    let plan = with(plan(), "/assets/0/growth/weights", json!({ "A": 100 }));
    let plan = with(plan, "/currentAgeMonths", json!(0));
    let plan = with(plan, "/endAge", json!(42));
    let plan = with(plan, "/retirementAge", json!(42));
    let result = run(&data, &plan, &json!({ "paths": 2000, "seed": 1 }));
    assert_eq!(result["status"], json!("ok"), "{result}");
    let last = rows(&result).last().expect("row");
    assert!(last["spendableKrw"]["p95"].as_f64().expect("p95") > 1e200);

    // The same paths, asked for the record of one that overflowed.
    let overflowed = (0..2000).find(|&path| {
        let traced = json!({ "paths": 2000, "seed": 1, "tracePaths": [path] });
        run(&data, &plan, &traced)["reason"] == json!("non_finite_result")
    });
    assert!(overflowed.is_some(), "no path holds the huge month twice");
}

#[test]
fn a_bounds_entry_without_a_limit_does_not_warn() {
    let data = bumpy();
    let codes = |bounds: Value| {
        let plan = with(plan(), "/assets/0/growth/bounds", bounds);
        let result = run(&data, &plan, &options());
        result["base"]["warnings"]
            .as_array()
            .unwrap_or_else(|| panic!("{result}"))
            .iter()
            .map(|w| w["code"].as_str().expect("code").to_string())
            .collect::<Vec<_>>()
    };
    let unused = String::from("bounds_unused");
    assert!(!codes(json!({})).contains(&unused));
    assert!(!codes(json!({ "A": {} })).contains(&unused));
    assert!(codes(json!({ "A": { "maxPct": 80 } })).contains(&unused));
}

/// 10.4 `NullGap`: `start` and `end` are the dates of the first and last row of the run.
#[test]
fn a_null_gap_names_the_first_and_last_row_of_its_run() {
    let mut returns = vec![0.01; 30];
    returns[10..13].fill(f64::NAN); // written as null
    let data = dataset(&returns, &[1000.0; 30]);
    let result = run(&data, &plan(), &options());
    assert_eq!(result["reason"], json!("null_gap"), "{result}");
    assert_eq!(
        result["gaps"],
        json!([{ "series": "asset", "id": "A", "start": "2000-11-28", "end": "2001-01-28", "days": 3 }])
    );
}
