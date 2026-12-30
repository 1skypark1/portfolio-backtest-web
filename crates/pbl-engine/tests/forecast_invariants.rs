//! Properties the goldens do not state (CONTRACT 10.4, 10.5, 10.11, 10.17), over synthetic data only.

use pbl_engine::{ForecastOutcome, PreparedDataset, run_forecast};
use serde_json::{Value, json};

/// Monthly rows from 2000-01: one session per month, so material month `i` is row `i + 1`.
fn dataset(returns: &[f64], fx: &[f64]) -> PreparedDataset {
    dataset_paying(returns, fx, &[])
}

/// The same, with asset `A` paying the yield in each of the named rows.
fn dataset_paying(returns: &[f64], fx: &[f64], paid: &[(usize, f64)]) -> PreparedDataset {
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
    let mut paying = asset(returns);
    paying["distributions"] = json!({
        "i": paid.iter().map(|&(i, _)| i).collect::<Vec<_>>(),
        "y": paid.iter().map(|&(_, y)| y).collect::<Vec<_>>(),
    });
    PreparedDataset::from_value(&json!({
        "schemaVersion": 1,
        "dates": dates,
        "assets": { "A": paying, "B": asset(&zeros), "SGOV": asset(&zeros) },
        "riskFree": { "returns": zeros },
        "fx": { "usdkrw": fx },
        "cpi": { "months": ["2000-01"], "values": [100] },
    }))
    .expect("synthetic dataset")
}

/// The thirty months of [`bumpy`] with `A` paying every third month.
fn bumpy_paying() -> PreparedDataset {
    let paid: Vec<(usize, f64)> = (1..30).step_by(3).map(|i| (i, 0.01)).collect();
    dataset_paying(&bumpy_returns(), &bumpy_fx(), &paid)
}

fn bumpy_returns() -> Vec<f64> {
    (0..30)
        .map(|i| [0.06, -0.09, 0.03, 0.11, -0.04, 0.01, -0.02][i % 7])
        .collect()
}

fn bumpy_fx() -> Vec<f64> {
    (0..30)
        .map(|i| [1000.0, 1100.0, 950.0, 1200.0][i % 4])
        .collect()
}

/// Thirty months that move in both directions, with a moving exchange rate.
fn bumpy() -> PreparedDataset {
    dataset(&bumpy_returns(), &bumpy_fx())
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
fn nothing_is_left_that_is_not_computed() {
    let data = bumpy();
    let result = run(&data, &with(plan(), "/housing", json!(false)), &options());
    assert_eq!(result["reason"], json!("invalid_plan"), "{result}");
    assert_eq!(result["path"], json!("housing"), "{result}");
}

/// A market that never moves, no inflation, and no income or expense: the plan below is only what a test adds.
fn still() -> (PreparedDataset, Value) {
    let data = dataset(&[0.0; 40], &[1000.0; 40]);
    let plan = json!({
        "kind": "life-plan", "schemaVersion": 1, "asOf": "2026-12",
        "currentAge": 50, "currentAgeMonths": 0, "endAge": 52, "retirementAge": 50,
        "inflationPct": 0, "returnAdjustPct": 0, "successThresholdPct": 90, "fiMultiple": 25,
        "cash": { "amountKrw": 0, "annualRatePct": 0 },
        "assets": [], "incomes": [], "expenses": [],
    });
    (data, plan)
}

fn investment(id: &str, amount: u64) -> Value {
    json!({ "id": id, "name": id, "kind": "investment", "amountKrw": amount,
        "growth": { "kind": "portfolio", "weights": { "B": 100 }, "rebalance": { "kind": "none" } } })
}

fn pension(id: &str, amount: u64, access: u32) -> Value {
    json!({ "id": id, "name": id, "kind": "pension", "amountKrw": amount, "accessAge": access,
        "growth": { "kind": "portfolio", "weights": { "B": 100 }, "rebalance": { "kind": "none" } } })
}

fn expense(monthly: u64) -> Value {
    json!({ "id": "x", "name": "x", "monthlyKrw": monthly })
}

fn trace(data: &PreparedDataset, plan: &Value) -> Vec<Value> {
    let result = run(
        data,
        plan,
        &json!({ "paths": 1, "seed": 1, "tracePaths": [0] }),
    );
    result["base"]["main"]["traces"][0]["steps"]
        .as_array()
        .unwrap_or_else(|| panic!("{result}"))
        .clone()
}

fn codes(result: &Value) -> Vec<&str> {
    result["base"]["warnings"]
        .as_array()
        .expect("warnings")
        .iter()
        .map(|w| w["code"].as_str().expect("code"))
        .collect()
}

fn balances(step: &Value) -> (f64, Vec<f64>) {
    (
        step["cashKrw"].as_f64().expect("cash"),
        step["assetsKrw"]
            .as_array()
            .expect("assets")
            .iter()
            .map(|v| v.as_f64().expect("value"))
            .collect(),
    )
}

#[test]
fn money_is_taken_from_cash_then_investments_then_open_pensions_in_input_order() {
    let (data, mut plan) = still();
    // The first pension is open from the start and listed before the investments, but is still the last to be used.
    plan["cash"]["amountKrw"] = json!(100);
    plan["assets"] = json!([
        pension("p", 100, 50),
        investment("a", 100),
        investment("b", 100)
    ]);
    plan["expenses"] = json!([expense(150)]);
    let steps = trace(&data, &plan);
    assert_eq!(balances(&steps[1]), (0.0, vec![100.0, 50.0, 100.0]));
    assert_eq!(balances(&steps[2]), (0.0, vec![100.0, 0.0, 0.0]));
    assert_eq!(balances(&steps[3]), (0.0, vec![0.0, 0.0, 0.0]));
    assert_eq!(
        run(
            &data,
            &plan,
            &json!({ "paths": 1, "seed": 1, "tracePaths": [0] })
        )["base"]["main"]["traces"][0]["failedStep"],
        json!(3)
    );
}

#[test]
fn a_locked_pension_counts_in_net_worth_only_and_cannot_stop_a_failure() {
    let (data, mut plan) = still();
    plan["cash"]["amountKrw"] = json!(250);
    plan["assets"] = json!([pension("p", 1000, 51)]);
    plan["expenses"] = json!([expense(100)]);
    let result = run(
        &data,
        &plan,
        &json!({ "paths": 1, "seed": 1, "tracePaths": [0] }),
    );
    let trace = &result["base"]["main"]["traces"][0];
    assert_eq!(trace["failedStep"], json!(3), "{result}");
    let first = &rows(&result)[0];
    assert_eq!(first["spendableKrw"]["p50"], json!(250.0));
    assert_eq!(first["netWorthKrw"]["p50"], json!(1250.0));
    assert_eq!(first["investmentKrw"]["p50"], json!(0.0));
}

#[test]
fn a_pension_opens_in_the_step_that_starts_at_its_access_age() {
    let (data, mut plan) = still();
    plan["cash"]["amountKrw"] = json!(1200);
    plan["assets"] = json!([pension("p", 1000, 51)]);
    plan["expenses"] = json!([expense(100)]);
    let steps = trace(&data, &plan);
    // Step 13 starts at exactly 51 years, the first that may sell it; the cash lasted exactly 12 months.
    assert_eq!(balances(&steps[12]), (0.0, vec![1000.0]));
    assert_eq!(balances(&steps[13]), (0.0, vec![900.0]));
    let result = run(&data, &plan, &json!({ "paths": 1, "seed": 1 }));
    // Spendable at point 12 (the 51st birthday) already includes the pension: it can be taken in the next step.
    assert_eq!(rows(&result)[1]["spendableKrw"]["p50"], json!(1000.0));
}

#[test]
fn contributions_stop_at_retirement_and_only_the_employer_adds_in_a_month_with_nothing_left() {
    let (data, mut plan) = still();
    plan["retirementAge"] = json!(51);
    plan["cash"]["amountKrw"] = json!(10_000);
    let mut own = pension("own", 0, 65);
    own["contribution"] = json!({ "monthlyKrw": 300, "source": "household" });
    let mut work = pension("work", 0, 65);
    work["contribution"] = json!({ "monthlyKrw": 50, "source": "employer" });
    plan["assets"] = json!([own, work, investment("a", 0)]);
    plan["incomes"] = json!([{ "id": "w", "name": "w", "kind": "work", "monthlyKrw": 200 }]);
    plan["expenses"] = json!([expense(100)]);
    let steps = trace(&data, &plan);
    // Income 200, spending 100: the household pension takes the 100 left (not 300), nothing is left to invest.
    assert_eq!(balances(&steps[1]), (10_000.0, vec![100.0, 50.0, 0.0]));
    assert_eq!(steps[1]["inflowKrw"], json!(200.0));
    assert_eq!(steps[1]["outflowKrw"], json!(100.0));
    // Step 13 is retired: no income, no contribution, spending from cash.
    assert_eq!(balances(&steps[13]), (9_900.0, vec![1200.0, 600.0, 0.0]));

    // With less income than spending, the employer still pays in and the household does not.
    plan["incomes"][0]["monthlyKrw"] = json!(60);
    let steps = trace(&data, &plan);
    assert_eq!(balances(&steps[1]), (9_960.0, vec![0.0, 50.0, 0.0]));
}

#[test]
fn household_contributions_come_before_the_monthly_investment_and_the_rest_stays_in_cash() {
    let (data, mut plan) = still();
    plan["retirementAge"] = json!(52);
    let mut own = pension("own", 0, 65);
    own["contribution"] = json!({ "monthlyKrw": 30, "source": "household" });
    plan["assets"] = json!([own, investment("a", 0), investment("b", 0)]);
    plan["surplusAssetId"] = json!("b");
    plan["monthlyInvestment"] = json!({ "amountKrw": 50 });
    plan["incomes"] = json!([{ "id": "w", "name": "w", "kind": "work", "monthlyKrw": 100 }]);
    let steps = trace(&data, &plan);
    assert_eq!(balances(&steps[2]), (40.0, vec![60.0, 0.0, 100.0]));
}

#[test]
fn a_fixed_return_compounds_without_the_return_adjustment_or_the_exchange_rate() {
    let fx: Vec<f64> = (0..40).map(|i| [1000.0, 1200.0][i % 2]).collect();
    let data = dataset(&[0.3; 40], &fx);
    let (_, mut plan) = still();
    plan["assets"] = json!([{ "id": "d", "name": "d", "kind": "investment", "amountKrw": 1_000_000,
        "growth": { "kind": "fixed", "annualRatePct": 3 } }]);
    let result = run(&data, &plan, &json!({ "paths": 5, "seed": 2 }));
    for name in ["main", "lowered"] {
        let last = result["base"][name]["rows"]
            .as_array()
            .expect("rows")
            .last()
            .expect("row");
        let want = 1_000_000.0 * 1.03_f64.powf(2.0);
        for band in ["p5", "p95"] {
            let got = last["spendableKrw"][band].as_f64().expect("band");
            assert!((got - want).abs() < 1e-6, "{name} {got} != {want}");
        }
    }
    assert!(codes(&result).contains(&"fixed_return"), "{result}");
}

#[test]
fn a_proxy_is_one_asset_held_whole_with_a_warning() {
    let data = bumpy();
    let proxy = with(
        plan(),
        "/assets/0/growth",
        json!({ "kind": "proxy", "assetId": "A" }),
    );
    let whole = with(
        plan(),
        "/assets/0/growth",
        json!({ "kind": "portfolio", "weights": { "A": 100 }, "rebalance": { "kind": "none" } }),
    );
    let a = run(&data, &proxy, &options());
    let b = run(&data, &whole, &options());
    assert_eq!(a["base"]["main"], b["base"]["main"]);
    assert_eq!(a["base"]["lowered"], b["base"]["lowered"]);
    assert!(codes(&a).contains(&"proxy_asset"), "{a}");
    assert!(!codes(&b).contains(&"proxy_asset"), "{b}");
}

#[test]
fn a_proxy_of_an_unknown_asset_is_refused_where_it_is_named() {
    let data = bumpy();
    let plan = with(
        plan(),
        "/assets/0/growth",
        json!({ "kind": "proxy", "assetId": "ZZZ" }),
    );
    let result = run(&data, &plan, &options());
    assert_eq!(
        (&result["reason"], &result["path"]),
        (&json!("unknown_asset"), &json!("assets[0].growth.assetId"))
    );
}

#[test]
fn a_pension_field_is_checked_in_its_place() {
    let data = bumpy();
    let base = |item: Value| with(plan(), "/assets/0", item);
    let mut no_age = pension("p", 1, 60);
    no_age.as_object_mut().expect("object").remove("accessAge");
    let mut source = pension("p", 1, 60);
    source["contribution"] = json!({ "monthlyKrw": 1, "source": "me" });
    let mut cost = pension("p", 1, 60);
    cost["costBasisKrw"] = json!(1);
    let mut old = investment("a", 1);
    old["accessAge"] = json!(60);
    for (item, path) in [
        (no_age, "assets[0].accessAge"),
        (source, "assets[0].contribution.source"),
        (cost, "assets[0].costBasisKrw"),
        (old, "assets[0].accessAge"),
    ] {
        let result = run(&data, &base(item), &options());
        assert_eq!(
            (&result["reason"], &result["path"]),
            (&json!("invalid_plan"), &json!(path))
        );
    }
    let named = with(base(pension("p", 1, 60)), "/surplusAssetId", json!("p"));
    let result = run(&data, &named, &options());
    assert_eq!(result["path"], json!("surplusAssetId"), "{result}");
}

#[test]
fn money_balances_every_step_with_several_items_and_contributions() {
    let (data, mut plan) = still();
    plan["retirementAge"] = json!(51);
    plan["cash"] = json!({ "amountKrw": 5_000_000, "annualRatePct": 0 });
    let mut own = pension("own", 1_000_000, 51);
    own["contribution"] = json!({ "monthlyKrw": 200_000, "source": "household" });
    let mut work = pension("work", 2_000_000, 60);
    work["contribution"] = json!({ "monthlyKrw": 100_000, "growthPct": 3, "source": "employer" });
    plan["assets"] = json!([investment("a", 3_000_000), own, work]);
    plan["incomes"] = json!([{ "id": "w", "name": "w", "kind": "work", "monthlyKrw": 600_000 }]);
    plan["expenses"] = json!([expense(500_000)]);
    let steps = trace(&data, &plan);
    let total = |s: &Value| {
        let (cash, items) = balances(s);
        cash + items.iter().sum::<f64>()
    };
    for (i, pair) in steps.windows(2).enumerate() {
        let (before, after) = (&pair[0], &pair[1]);
        let t = (i + 1) as f64;
        let n = |v: &Value| v.as_f64().expect("number");
        // Returns are zero here, so only the flows and the employer's money move the total.
        let employer = if i < 12 {
            100_000.0 * 1.03_f64.powf(t / 12.0)
        } else {
            0.0
        };
        let want = total(before) + n(&after["inflowKrw"]) - n(&after["outflowKrw"]) + employer;
        assert!(
            (total(after) - want).abs() < 1e-6,
            "step {}: {} != {want}",
            i + 1,
            total(after)
        );
    }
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

#[test]
fn the_employers_money_is_bought_after_the_months_return() {
    let (data, mut plan) = still();
    let mut work = pension("work", 1_000_000, 65);
    work["growth"] = json!({ "kind": "fixed", "annualRatePct": 12 });
    work["contribution"] = json!({ "monthlyKrw": 100_000, "source": "employer" });
    plan["retirementAge"] = json!(52);
    plan["assets"] = json!([work]);
    let held = balances(&trace(&data, &plan)[1]).1[0];
    let expected = 1_000_000.0 * 1.12_f64.powf(1.0 / 12.0) + 100_000.0;
    assert!((held - expected).abs() < 1e-6, "{held} != {expected}");
}

#[test]
fn a_later_item_warns_like_the_first_one() {
    let (data, mut plan) = still();
    let mut fixed = investment("f", 100);
    fixed["growth"] = json!({ "kind": "fixed", "annualRatePct": 3 });
    let mut proxy = investment("p", 100);
    proxy["growth"] = json!({ "kind": "proxy", "assetId": "B" });
    plan["assets"] = json!([investment("a", 100), fixed, proxy]);
    let result = run(&data, &plan, &json!({ "paths": 1, "seed": 1 }));
    let codes = codes(&result);
    assert!(codes.contains(&"fixed_return"), "{codes:?}");
    assert!(codes.contains(&"proxy_asset"), "{codes:?}");
}

// ------------------------------------------------------------------ retirement search and financial independence (#132)

/// Plans that make a candidate's later steps differ in every way the search shares a prefix across.
fn search_plans() -> Vec<(&'static str, Value)> {
    let base = |rule: Value, retirement_bound: bool| {
        let mut plan = with(plan(), "/assets/0/growth/rebalance", rule);
        plan = with(plan, "/currentAge", json!(50));
        plan = with(plan, "/retirementAge", json!(55));
        plan = with(plan, "/endAge", json!(62));
        plan = with(plan, "/cash/amountKrw", json!(20_000_000));
        if retirement_bound {
            plan = with(
                plan,
                "/incomes",
                json!([
                    { "id": "work", "name": "work", "kind": "work", "monthlyKrw": 4_000_000 },
                    { "id": "gig", "name": "gig", "kind": "other", "monthlyKrw": 500_000, "from": "retirement", "to": 60 },
                    { "id": "nps", "name": "nps", "kind": "pension", "monthlyKrw": 700_000, "from": 58 },
                ]),
            );
            plan = with(
                plan,
                "/expenses",
                json!([
                    { "id": "pre", "name": "pre", "monthlyKrw": 2_000_000, "to": "retirement" },
                    { "id": "post", "name": "post", "monthlyKrw": 2_600_000, "from": "retirement" },
                ]),
            );
        }
        plan
    };
    let band = json!({ "kind": "band", "bandPct": 3, "policy": "partial" });
    let mut pension_item = pension("pen", 30_000_000, 56);
    pension_item["contribution"] = json!({ "monthlyKrw": 300_000, "source": "household" });
    let mut employer = pension("irp", 10_000_000, 55);
    employer["contribution"] = json!({ "monthlyKrw": 200_000, "source": "employer" });
    let pensions = with(
        base(band.clone(), true),
        "/assets",
        json!([plan()["assets"][0].clone(), pension_item, employer,]),
    );
    let pensions = with(
        pensions,
        "/monthlyInvestment",
        json!({ "amountKrw": 600_000 }),
    );
    // Ends broke for most candidates, some before their own retirement.
    let broke = with(
        base(json!({ "kind": "interval", "months": 5 }), true),
        "/incomes/0/monthlyKrw",
        json!(1_000_000),
    );
    let composite = json!({ "kind": "composite", "bandPct": 4, "policy": "full" });
    // Broke before retiring, and only then does a pension start that would carry the household: a path that
    // broke stays broke for every later candidate.
    let revived = |end: u32| {
        let mut plan = with(plan(), "/assets", json!([]));
        plan = with(plan, "/currentAge", json!(40));
        plan = with(plan, "/currentAgeMonths", json!(0));
        plan = with(plan, "/retirementAge", json!(43));
        plan = with(plan, "/endAge", json!(end));
        plan = with(plan, "/inflationPct", json!(0));
        plan = with(plan, "/cash/amountKrw", json!(0));
        plan = with(
            plan,
            "/incomes",
            json!([
                { "id": "work", "name": "work", "kind": "work", "monthlyKrw": 1_000_000 },
                { "id": "nps", "name": "nps", "kind": "pension", "monthlyKrw": 2_000_000, "from": 42 },
            ]),
        );
        with(
            plan,
            "/expenses",
            json!([
                { "id": "living", "name": "living", "monthlyKrw": 900_000 },
                { "id": "gap", "name": "gap", "monthlyKrw": 5_000_000, "from": 41, "to": 42 },
            ]),
        )
    };
    // Tax on (#133), born mid-year: the gains realised since January and every cost basis are part of the shared
    // walk.
    let taxed = |mut plan: Value| {
        plan["currentAgeMonths"] = json!(5);
        plan["tax"] = json!({ "capitalGainsPct": 22, "deductionKrw": 2_500_000, "withholdingPct": 15, "pensionPct": 5.5 });
        plan
    };
    let monthly = json!({ "kind": "calendar", "period": "monthly" });
    let taxed_pensions = taxed(pensions.clone());
    let taxed_rebalanced = taxed(with(
        with(
            base(monthly, true),
            "/assets/0/amountKrw",
            json!(600_000_000),
        ),
        "/incomes/0/monthlyKrw",
        json!(2_500_000),
    ));
    // An item that holds nothing but has a typed cost (10.18 item 26), then receives the surplus.
    let mut empty = plan()["assets"][0].clone();
    empty["amountKrw"] = json!(0);
    empty["costBasisKrw"] = json!(900_000_000);
    let empty_then_bought = taxed(with(
        base(json!({ "kind": "none" }), true),
        "/assets",
        json!([empty]),
    ));
    // Homes (#135): rent with renewals, a purchase whose loan outlives the candidates' retirements, then a sale.
    let homes = |plan: Value, price: u64| {
        let mut plan = plan;
        plan["housing"] = json!({ "stays": [
            { "kind": "monthlyRent", "depositKrw": 100_000_000, "monthlyRentKrw": 800_000, "growthPct": 5 },
            { "kind": "own", "from": 53, "priceKrw": price, "acquisitionCostPct": 2, "holdingCostPct": 0.3,
              "loan": { "amountKrw": price / 2, "annualRatePct": 4, "months": 90 } },
            { "kind": "jeonse", "from": 58, "depositKrw": 200_000_000, "monthlyRentKrw": 0 },
        ] });
        plan
    };
    let taxed_homes = homes(taxed_pensions.clone(), 500_000_000);
    // A price most paths cannot raise at 53: broke at the purchase for every candidate that retires later.
    let dear_home = homes(base(json!({ "kind": "none" }), true), 900_000_000);
    vec![
        ("homes", taxed_homes),
        ("dear-home", dear_home),
        ("empty-then-bought", empty_then_bought),
        ("taxed-pensions", taxed_pensions),
        ("taxed-rebalanced", taxed_rebalanced),
        ("revived", revived(60)),
        ("revived-short", revived(44)),
        ("band", base(band, true)),
        (
            "calendar",
            base(json!({ "kind": "calendar", "period": "quarterly" }), false),
        ),
        ("composite", base(composite, true)),
        ("pensions", pensions),
        ("broke", broke),
    ]
}

#[test]
fn the_search_is_every_candidate_run_on_its_own() {
    let data = bumpy_paying();
    // With the cash flow, which reads the state the search also walks (#136).
    let options = json!({ "paths": 60, "seed": 11, "cashflow": true, "scenarioIds": ["s1"] });
    let mut searched = options.clone();
    searched["retirementSearch"] = json!(true);
    let mut mixed = 0;
    for (name, mut plan) in search_plans() {
        // A crash at retirement moves with the candidate, and must still change nothing before it (#134).
        plan["scenarios"] = json!([{ "id": "s1", "name": "crash", "changes": {
            "crash": { "at": "retirement", "kind": "custom", "dropPct": 40, "months": 7 }
        } }]);
        let result = run(&data, &plan, &searched);
        assert_eq!(result["status"], "ok", "{name}: {result}");
        assert_eq!(result["scenarios"][0]["status"], "ok", "{name}: {result}");
        for at in ["/base", "/scenarios/0"] {
            let current = plan["currentAge"].as_i64().expect("age");
            let end = plan["endAge"].as_i64().expect("age");
            for which in ["main", "lowered"] {
                let by_age = result.pointer(at).expect("run")[which]["retirement"]["byAge"]
                    .as_array()
                    .expect("byAge");
                assert_eq!(by_age.len() as i64, end - current, "{name} {at} {which}");
            }
            let mut earliest = [None, None];
            for (i, age) in (current..end).enumerate() {
                let own = run(
                    &data,
                    &with(plan.clone(), "/retirementAge", json!(age)),
                    &options,
                );
                for (w, which) in ["main", "lowered"].into_iter().enumerate() {
                    let found = &result.pointer(at).expect("run")[which]["retirement"]["byAge"][i];
                    assert_eq!(found["age"], json!(age), "{name}");
                    assert_eq!(
                        found["success"],
                        own.pointer(at).expect("run")[which]["success"],
                        "{name} {at} {which} {age}"
                    );
                    let successes = own.pointer(at).expect("run")[which]["success"]["successes"]
                        .as_u64()
                        .expect("count");
                    if successes > 0 && successes < 60 {
                        mixed += 1;
                    }
                    if earliest[w].is_none() && successes * 100 >= 90 * 60 {
                        earliest[w] = Some(age);
                    }
                }
            }
            for (w, which) in ["main", "lowered"].into_iter().enumerate() {
                let found = &result.pointer(at).expect("run")[which]["retirement"];
                assert_eq!(found["thresholdPct"], json!(90.0), "{name}");
                assert_eq!(
                    found["earliestAge"],
                    json!(earliest[w]),
                    "{name} {at} {which}"
                );
            }
        }
        // The search changes nothing else.
        let alone = run(&data, &plan, &options);
        assert_eq!(
            result["base"]["main"]["rows"], alone["base"]["main"]["rows"],
            "{name}"
        );
        assert!(alone["base"]["main"].get("retirement").is_none(), "{name}");
    }
    // Otherwise the comparison would only have seen certain success and certain failure.
    assert!(
        mixed >= 10,
        "only {mixed} candidates had paths on both sides"
    );
}

#[test]
fn the_threshold_compares_counts_and_the_earliest_age_is_the_first_that_reaches_it() {
    let (data, plan) = still();
    // Nothing moves: 120M of cash against 1M a month from retirement, and 1M of work income before it.
    let plan = with(plan, "/assets", json!([]));
    let plan = with(plan, "/cash/amountKrw", json!(120_000_000));
    let plan = with(plan, "/currentAge", json!(50));
    let plan = with(plan, "/endAge", json!(65));
    let plan = with(plan, "/retirementAge", json!(65));
    let plan = with(
        plan,
        "/incomes",
        json!([{ "id": "w", "name": "w", "kind": "work", "monthlyKrw": 1_000_000 }]),
    );
    let plan = with(
        plan,
        "/expenses",
        json!([{ "id": "e", "name": "e", "monthlyKrw": 1_000_000 }]),
    );
    let options = json!({ "paths": 4, "seed": 1, "retirementSearch": true });
    let result = run(&data, &plan, &options);
    let search = &result["base"]["main"]["retirement"];
    // 120 months of spending are covered: retiring at 55 leaves exactly 120 months to 65.
    assert_eq!(search["earliestAge"], json!(55));
    assert_eq!(search["byAge"][4]["success"]["successes"], json!(0));
    assert_eq!(search["byAge"][5]["success"]["successes"], json!(4));
    // None reaches it: nothing to draw on and nothing earned.
    let none = with(plan.clone(), "/cash/amountKrw", json!(0));
    let none = with(none, "/incomes", json!([]));
    let result = run(&data, &none, &options);
    assert_eq!(
        result["base"]["main"]["retirement"]["earliestAge"],
        Value::Null
    );
    // Enough for the whole life: retiring now already works.
    let rich = with(plan, "/cash/amountKrw", json!(1_000_000_000));
    let result = run(&data, &rich, &options);
    assert_eq!(
        result["base"]["main"]["retirement"]["earliestAge"],
        json!(50)
    );
}

#[test]
fn financial_independence_is_the_first_point_the_investments_cover_the_multiple() {
    let data = bumpy();
    let plan = with(plan(), "/fiMultiple", json!(8));
    let plan = with(plan, "/incomes/0/monthlyKrw", json!(6_000_000));
    let plan = with(plan, "/currentAge", json!(45));
    let plan = with(plan, "/endAge", json!(62));
    let plan = with(plan, "/retirementAge", json!(52));
    let plan = with(plan, "/inflationPct", json!(3));
    let plan = with(
        plan,
        "/assets",
        json!([plan_assets_first(), pension("pen", 900_000_000, 55)]),
    );
    let plan = with(
        plan,
        "/expenses",
        json!([
            { "id": "pre", "name": "pre", "monthlyKrw": 4_000_000, "to": "retirement" },
            { "id": "post", "name": "post", "monthlyKrw": 1_500_000, "from": "retirement" },
            { "id": "late", "name": "late", "monthlyKrw": 500_000, "from": 58 },
        ]),
    );
    let paths: Vec<usize> = (0..40).collect();
    let options = json!({ "paths": 40, "seed": 5, "tracePaths": paths });
    let result = run(&data, &plan, &options);
    let steps = 12 * (62 - 45) - 3;
    // U(t+1): retirement at step t+1, so "from retirement" counts and "until retirement" does not.
    let needed = |t: usize| {
        let step = t + 1;
        let inflation = 1.03_f64.powf(step as f64 / 12.0);
        let age_months = 12 * 45 + 3 + step - 1;
        let late = if age_months >= 12 * 58 {
            500_000.0
        } else {
            0.0
        };
        8.0 * 12.0 * ((1_500_000.0 + late) * inflation)
    };
    for which in ["main", "lowered"] {
        let traces = result["base"][which]["traces"].as_array().expect("traces");
        let mut firsts: Vec<usize> = Vec::new();
        for trace in traces {
            let first = trace["steps"].as_array().expect("steps").iter().find(|s| {
                let t = s["step"].as_u64().expect("step") as usize;
                t < steps
                    && trace["failedStep"].as_u64() != Some(t as u64)
                    && s["assetsKrw"][0].as_f64().expect("value") >= needed(t) * (1.0 - 1e-12)
            });
            if let Some(step) = first {
                firsts.push(step["step"].as_u64().expect("step") as usize);
            }
        }
        firsts.sort_unstable();
        let at = |pct: usize| {
            firsts
                .iter()
                .enumerate()
                .find(|(i, _)| (i + 1) * 100 >= pct * 40)
                .map(|(_, &t)| t)
        };
        let fi = &result["base"][which]["fi"];
        assert_eq!(fi["multiple"], json!(8.0), "{which}");
        assert_eq!(fi["reachedPaths"], json!(firsts.len()), "{which}");
        for (key, pct) in [("p25Step", 25), ("p50Step", 50), ("p75Step", 75)] {
            assert_eq!(fi[key], json!(at(pct)), "{which} {key}");
        }
        assert!(
            at(25).is_some(),
            "the case must reach the multiple on some paths"
        );
    }
    // With nothing to spend there is nothing to reach.
    let free = with(plan, "/expenses", json!([]));
    let result = run(&data, &free, &options);
    assert_eq!(result["base"]["main"]["fi"]["reachedPaths"], json!(0));
    assert_eq!(result["base"]["main"]["fi"]["p25Step"], Value::Null);
}

fn plan_assets_first() -> Value {
    plan()["assets"][0].clone()
}

#[test]
fn the_search_option_is_a_boolean_read_in_its_place() {
    let data = bumpy();
    for bad in [json!(null), json!(1), json!("true"), json!([])] {
        let mut options = options();
        options["retirementSearch"] = bad.clone();
        options["cashflow"] = json!(true);
        let result = run(&data, &plan(), &options);
        assert_eq!(result["reason"], "invalid_options", "{bad}");
        assert_eq!(result["path"], "options.retirementSearch", "{bad}");
    }
    let mut off = options();
    off["retirementSearch"] = json!(false);
    let result = run(&data, &plan(), &off);
    assert_eq!(result["status"], "ok");
    assert!(result["base"]["main"].get("retirement").is_none());
}

// ------------------------------------------------------------------ cash flow (#136)

#[test]
fn asking_for_the_cash_flow_changes_no_other_number() {
    let data = bumpy_paying();
    let options = json!({ "paths": 40, "seed": 3, "tracePaths": [0, 7] });
    let mut with_flows = options.clone();
    with_flows["cashflow"] = json!(true);
    for (name, plan) in search_plans() {
        let plain = run(&data, &plan, &options);
        let mut flows = run(&data, &plan, &with_flows);
        assert!(flows["base"]["next12"].is_array(), "{name}");
        flows["base"]
            .as_object_mut()
            .expect("base")
            .remove("next12");
        for which in ["main", "lowered"] {
            let run = flows["base"][which].as_object_mut().expect("run");
            assert!(run.remove("years").is_some(), "{name}");
        }
        assert_eq!(flows, plain, "{name}");
    }
}

#[test]
fn the_years_of_one_path_add_up_its_steps() {
    let data = bumpy_paying();
    let options = json!({ "paths": 1, "seed": 5, "cashflow": true, "tracePaths": [0] });
    let close = |a: f64, b: f64| (a - b).abs() <= 1e-6_f64.max(1e-9 * b.abs());
    let mut taxed = 0;
    for (name, plan) in search_plans() {
        let result = run(&data, &plan, &options);
        let main = &result["base"]["main"];
        let steps = main["traces"][0]["steps"].as_array().expect("steps");
        let as_of = 2026 * 12 + 11;
        let mut first = 1;
        for year in main["years"].as_array().expect("years") {
            let months = year["months"].as_u64().expect("months") as usize;
            let number = year["year"].as_i64().expect("year");
            let held: Vec<&Value> = steps
                .iter()
                .filter(|s| {
                    let t = s["step"].as_i64().expect("step");
                    t > 0 && (as_of + t).div_euclid(12) == number
                })
                .collect();
            let sum = |key: &str| {
                held.iter()
                    .map(|s| s[key].as_f64().expect(key))
                    .sum::<f64>()
            };
            let nominal = |key: &str| year["nominal"][key].as_f64().expect(key);
            // The trace stops at the step the path fails in, whose tax it writes as nothing.
            assert!(close(nominal("taxKrw"), sum("taxKrw")), "{name} {number}");
            taxed += usize::from(nominal("taxKrw") != 0.0);
            if held.len() == months && year["failedPaths"] == json!(0) {
                // What comes in as deposits and sales, and goes out on them, is the one-off of housing (#135).
                let net = nominal("spendingKrw") + nominal("loanKrw") + nominal("housingOneOffKrw")
                    - nominal("incomeKrw");
                assert!(
                    close(net, sum("outflowKrw") - sum("inflowKrw")),
                    "{name} {number}"
                );
                if plan.get("housing").is_none() {
                    assert!(
                        close(nominal("incomeKrw"), sum("inflowKrw")),
                        "{name} {number}"
                    );
                }
            }
            first += months;
        }
        let last = result["base"]["main"]["rows"].as_array().expect("rows");
        assert_eq!(
            json!(first - 1),
            last.last().expect("row")["step"],
            "{name}"
        );
    }
    assert!(taxed > 0, "no year paid tax, so nothing was compared");
}

#[test]
fn nothing_held_has_no_cost_whatever_is_typed() {
    let data = bumpy_paying();
    let (_, plan) = search_plans()
        .into_iter()
        .find(|(name, _)| *name == "empty-then-bought")
        .expect("empty-then-bought");
    assert_eq!(plan["assets"][0]["amountKrw"], json!(0));
    assert!(
        plan["assets"][0]["costBasisKrw"]
            .as_f64()
            .is_some_and(|v| v > 0.0)
    );
    let mut without = plan.clone();
    assert!(
        without["assets"][0]
            .as_object_mut()
            .expect("asset")
            .remove("costBasisKrw")
            .is_some()
    );
    let options = json!({ "paths": 40, "seed": 3, "cashflow": true, "tracePaths": [0] });
    let with_cost = run(&data, &plan, &options);
    let without_cost = run(&data, &without, &options);
    assert_eq!(with_cost["status"], "ok", "{with_cost}");
    assert_eq!(without_cost["status"], "ok", "{without_cost}");
    assert!(
        with_cost["base"]["main"]["traces"][0]["steps"]
            .as_array()
            .expect("steps")
            .iter()
            .any(|s| s["assetsKrw"][0].as_f64().expect("value") > 0.0)
    );
    assert_eq!(with_cost["base"], without_cost["base"]);
}
