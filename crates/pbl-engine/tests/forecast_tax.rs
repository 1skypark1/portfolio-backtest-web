//! Taxes of the forecast (CONTRACT 10.7, issue #133), over synthetic data only. Expected values come from the contract
//! and from the lab's Korean tax goldens, never from the forecast itself.

use std::fs;
use std::path::Path;

use pbl_engine::{
    BacktestOptions, BacktestOutcome, Portfolio, PreparedDataset, run_backtest, run_forecast,
};
use serde_json::{Value, json};

/// Monthly rows from 2000-01: one session per month, so material month `i` is row `i + 1`. `a` and `b` are the returns
/// of A and B; `yields` are A's distribution yields by row.
fn dataset(a: &[f64], b: &[f64], fx: &[f64], yields: &[(usize, f64)]) -> PreparedDataset {
    let months = a.len();
    let dates: Vec<String> = (0..months)
        .map(|m| format!("{}-{:02}-28", 2000 + m / 12, m % 12 + 1))
        .collect();
    let asset = |values: &[f64], yields: &[(usize, f64)]| {
        let values: Vec<Value> = values
            .iter()
            .enumerate()
            .map(|(i, v)| if i == 0 { Value::Null } else { json!(v) })
            .collect();
        json!({
            "returns": values,
            "distributions": { "i": yields.iter().map(|y| y.0).collect::<Vec<_>>(),
                               "y": yields.iter().map(|y| y.1).collect::<Vec<_>>() },
            "segments": [{ "start": dates[0], "end": dates[months - 1], "level": "ACTUAL_ETF" }],
            "actualFrom": dates[0],
        })
    };
    let zeros = vec![0.0; months];
    PreparedDataset::from_value(&json!({
        "schemaVersion": 1,
        "dates": dates,
        "assets": { "A": asset(a, yields), "B": asset(b, &[]), "SGOV": asset(&zeros, &[]) },
        "riskFree": { "returns": zeros },
        "fx": { "usdkrw": fx },
        "cpi": { "months": ["2000-01"], "values": [100] },
    }))
    .expect("synthetic dataset")
}

/// A market that never moves, with no distributions.
fn still() -> PreparedDataset {
    dataset(&[0.0; 40], &[0.0; 40], &[1000.0; 40], &[])
}

fn tax() -> Value {
    json!({ "capitalGainsPct": 22, "deductionKrw": 2_500_000, "withholdingPct": 15, "pensionPct": 5.5 })
}

/// Fifty years old with `months` more, ending at 51: `12 - months` steps.
fn plan(months: u32) -> Value {
    json!({
        "kind": "life-plan", "schemaVersion": 1, "asOf": "2026-12",
        "currentAge": 50, "currentAgeMonths": months, "endAge": 51, "retirementAge": 51,
        "inflationPct": 0, "returnAdjustPct": 0, "successThresholdPct": 90, "fiMultiple": 25,
        "cash": { "amountKrw": 0, "annualRatePct": 0 },
        "assets": [], "incomes": [], "expenses": [], "tax": tax(),
    })
}

fn investment(id: &str, amount: f64, weights: Value, rule: Value) -> Value {
    json!({ "id": id, "name": id, "kind": "investment", "amountKrw": amount,
        "growth": { "kind": "portfolio", "weights": weights, "rebalance": rule } })
}

fn pension(id: &str, amount: f64, access: u32) -> Value {
    let mut item = investment(id, amount, json!({ "B": 100 }), json!({ "kind": "none" }));
    item["kind"] = json!("pension");
    item["accessAge"] = json!(access);
    item
}

fn expense(monthly: f64) -> Value {
    json!({ "id": "x", "name": "x", "monthlyKrw": monthly })
}

fn run(data: &PreparedDataset, plan: &Value, options: &Value) -> Value {
    serde_json::to_value(run_forecast(data, plan, options)).expect("serialise")
}

fn traced(data: &PreparedDataset, plan: &Value) -> (Value, Vec<Value>) {
    let result = run(
        data,
        plan,
        &json!({ "paths": 1, "seed": 1, "tracePaths": [0] }),
    );
    let steps = result["base"]["main"]["traces"][0]["steps"]
        .as_array()
        .unwrap_or_else(|| panic!("{result}"))
        .clone();
    (result, steps)
}

fn number(value: &Value) -> f64 {
    value
        .as_f64()
        .unwrap_or_else(|| panic!("not a number: {value}"))
}

fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= (1e-9 * expected.abs()).max(0.01),
        "{actual} != {expected}"
    );
}

fn codes(result: &Value) -> Vec<String> {
    result["base"]["warnings"]
        .as_array()
        .expect("warnings")
        .iter()
        .map(|w| w["code"].as_str().expect("code").to_string())
        .collect()
}

/// The lab's golden run: its events, in engine units with fx 1000 throughout.
fn lab(id: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../vectors/golden")
        .join(format!("{id}.json"));
    let vector: Value =
        serde_json::from_str(&fs::read_to_string(path).expect("golden")).expect("json");
    let data = PreparedDataset::from_value(&vector["dataset"]).expect("dataset");
    let portfolio: Portfolio =
        serde_json::from_value(vector["portfolio"].clone()).expect("portfolio");
    let options: BacktestOptions =
        serde_json::from_value(vector["options"].clone()).expect("options");
    match run_backtest(&data, &portfolio, &options) {
        BacktestOutcome::Ok(result) => serde_json::to_value(result).expect("serialise"),
        other => panic!("{other:?}"),
    }
}

#[test]
fn the_same_trades_give_the_same_tax_as_the_labs_korean_estimate() {
    // One sale with the 2.5M deduction: A +100 %, B -50 % in a single month, restored to 50/50 (lab golden
    // korea_tax_single_sale_deduction, which starts with 24,000 USD at 1000 won).
    let lab_run = lab("korea_tax_single_sale_deduction");
    let data = dataset(&[0.0, 1.0, 0.0], &[0.0, -0.5, 0.0], &[1000.0; 3], &[]);
    let mut p = plan(11);
    p["assets"] = json!([investment(
        "p",
        24_000_000.0,
        json!({ "A": 50, "B": 50 }),
        json!({ "kind": "calendar", "period": "monthly" })
    )]);
    let (result, steps) = traced(&data, &p);
    let event = &lab_run["rebalances"][0];
    close(number(&steps[1]["taxKrw"]), number(&event["taxKrw"]));
    close(
        number(&steps[1]["assetsKrw"][0]),
        number(&event["postValue"]) * 1000.0,
    );
    close(
        number(&result["base"]["main"]["tax"]["nominal"]["capitalGainsTaxKrw"]["p50"]),
        number(&lab_run["taxEstimate"]["total"]["taxKrw"]),
    );

    // A loss sale later in the same year refunds (korea_tax_refund_raises_post_value): two different months, so the
    // path must draw the gain first. With two material months a block is the sequence s, s + 1, s + 2, ...
    let lab_run = lab("korea_tax_refund_raises_post_value");
    let data = dataset(
        &[0.0, 1.0, -0.6, 0.0],
        &[0.0, 0.0, -0.9, 0.0],
        &[1000.0; 4],
        &[],
    );
    let mut p = plan(10);
    p["tax"]["deductionKrw"] = json!(0);
    p["assets"] = json!([investment(
        "p",
        100_000_000.0,
        json!({ "A": 50, "B": 50 }),
        json!({ "kind": "calendar", "period": "monthly" })
    )]);
    let seed = (0..100)
        .find(|seed| {
            let result = run(
                &data,
                &p,
                &json!({ "paths": 1, "seed": seed, "tracePaths": [0] }),
            );
            result["base"]["main"]["traces"][0]["blockStarts"] == json!([0])
        })
        .expect("a seed that draws the gain first");
    let result = run(
        &data,
        &p,
        &json!({ "paths": 1, "seed": seed, "tracePaths": [0] }),
    );
    let steps = result["base"]["main"]["traces"][0]["steps"]
        .as_array()
        .expect("steps");
    for (step, event) in [1, 2]
        .into_iter()
        .zip(lab_run["rebalances"].as_array().expect("events"))
    {
        close(number(&steps[step]["taxKrw"]), number(&event["taxKrw"]));
        close(
            number(&steps[step]["assetsKrw"][0]),
            number(&event["postValue"]) * 1000.0,
        );
    }
    assert!(number(&steps[2]["taxKrw"]) < 0.0, "a refund");
}

#[test]
fn a_withdrawal_sells_enough_to_pay_its_own_tax() {
    // Contract 10.7: V 100M, basis 60M, deduction 2.5M, 22 %, 10M needed: sell 10,361,842.1053, tax 361,842.1053.
    let data = still();
    let mut p = plan(11);
    let mut item = investment(
        "e",
        100_000_000.0,
        json!({ "B": 100 }),
        json!({ "kind": "none" }),
    );
    item["costBasisKrw"] = json!(60_000_000);
    p["assets"] = json!([item]);
    p["expenses"] = json!([expense(10_000_000.0)]);
    let (_, steps) = traced(&data, &p);
    close(
        number(&steps[1]["assetsKrw"][0]),
        100_000_000.0 - 10_361_842.105_263_158,
    );
    close(number(&steps[1]["taxKrw"]), 361_842.105_263_158);
    close(number(&steps[1]["cashKrw"]), 0.0);
}

#[test]
fn a_sale_under_the_deduction_pays_nothing_and_a_new_year_starts_from_zero() {
    let data = still();
    // 2 M of gain a month (basis 0): the first 2.5M of each calendar year are free, the rest taxed at 22 %.
    let mut p = plan(10);
    p["asOf"] = json!("2026-11"); // steps 2026-12 and 2027-01
    let mut item = investment(
        "e",
        100_000_000.0,
        json!({ "B": 100 }),
        json!({ "kind": "none" }),
    );
    item["costBasisKrw"] = json!(0);
    p["assets"] = json!([item]);
    p["expenses"] = json!([expense(2_000_000.0)]);
    let (_, steps) = traced(&data, &p);
    close(number(&steps[1]["taxKrw"]), 0.0);
    close(number(&steps[2]["taxKrw"]), 0.0);
    // Both in one year: the second month is 4M - 2.5M = 1.5M taxable.
    p["asOf"] = json!("2027-01");
    let (_, steps) = traced(&data, &p);
    close(number(&steps[1]["taxKrw"]), 0.0);
    assert!(number(&steps[2]["taxKrw"]) > 0.0);
}

#[test]
fn distributions_are_withheld_from_the_path_and_join_the_basis() {
    // A rises 10 % a month and pays 1 % of its value at the month end: 100M is 110M with 1,089,108.91 distributed, of
    // which 15 % leaves the path.
    let data = dataset(
        &[0.0, 0.1, 0.1, 0.1],
        &[0.0; 4],
        &[1000.0; 4],
        &[(1, 0.01), (2, 0.01), (3, 0.01)],
    );
    let mut p = plan(11);
    p["tax"]["deductionKrw"] = json!(0);
    p["assets"] = json!([investment(
        "e",
        100_000_000.0,
        json!({ "A": 100 }),
        json!({ "kind": "none" })
    )]);
    let (result, steps) = traced(&data, &p);
    let distributed = 110_000_000.0 * 0.01 / 1.01;
    let withheld = 0.15 * distributed;
    close(number(&steps[1]["taxKrw"]), withheld);
    close(number(&steps[1]["assetsKrw"][0]), 110_000_000.0 - withheld);
    close(
        number(&result["base"]["main"]["tax"]["nominal"]["withholdingKrw"]["p50"]),
        withheld,
    );
    // Without a cost basis the start is at cost, and what is left of the distribution is bought back: selling for 10M
    // realises gain on the price move only.
    p["expenses"] = json!([expense(10_000_000.0)]);
    let (_, steps) = traced(&data, &p);
    let value = 110_000_000.0 - withheld;
    let basis = 100_000_000.0 + distributed - withheld;
    let share = (value - basis) / value;
    let gross = 10_000_000.0 / (1.0 - 0.22 * share);
    close(number(&steps[1]["taxKrw"]), withheld + 0.22 * share * gross);
    close(number(&steps[1]["assetsKrw"][0]), value - gross);
}

#[test]
fn a_pension_withdrawal_pays_the_pension_rate() {
    let data = still();
    let mut p = plan(11);
    p["assets"] = json!([pension("p", 10_000_000.0, 50)]);
    p["expenses"] = json!([expense(945_000.0)]);
    let (result, steps) = traced(&data, &p);
    close(number(&steps[1]["assetsKrw"][0]), 9_000_000.0);
    close(number(&steps[1]["taxKrw"]), 55_000.0);
    close(
        number(&result["base"]["main"]["tax"]["nominal"]["pensionTaxKrw"]["p50"]),
        55_000.0,
    );
}

#[test]
fn the_cost_basis_warning_is_only_for_an_etf_investment_without_one() {
    let data = still();
    let mut p = plan(11);
    let etf = investment("e", 100.0, json!({ "B": 100 }), json!({ "kind": "none" }));
    p["assets"] = json!([etf]);
    let result = run(&data, &p, &json!({ "paths": 1, "seed": 1 }));
    let found = codes(&result);
    assert!(found.contains(&"tax_is_estimate".to_string()), "{found:?}");
    assert!(
        found.contains(&"cost_basis_assumed".to_string()),
        "{found:?}"
    );

    for change in [
        |p: &mut Value| p["assets"][0]["costBasisKrw"] = json!(100),
        |p: &mut Value| p["assets"][0]["amountKrw"] = json!(0),
        |p: &mut Value| p["assets"][0]["growth"] = json!({ "kind": "fixed", "annualRatePct": 1 }),
        |p: &mut Value| {
            p["assets"][0]["kind"] = json!("pension");
            p["assets"][0]["accessAge"] = json!(50);
        },
    ] {
        let mut other = p.clone();
        change(&mut other);
        let result = run(&data, &other, &json!({ "paths": 1, "seed": 1 }));
        assert!(
            !codes(&result).contains(&"cost_basis_assumed".to_string()),
            "{other}"
        );
    }

    p.as_object_mut().expect("plan").remove("tax");
    let result = run(&data, &p, &json!({ "paths": 1, "seed": 1 }));
    let found = codes(&result);
    assert!(
        !found
            .iter()
            .any(|c| c == "tax_is_estimate" || c == "cost_basis_assumed"),
        "{found:?}"
    );
    assert!(result["base"]["main"].get("tax").is_none());
}

#[test]
fn a_tax_setting_is_read_in_its_place() {
    let data = still();
    let cases: Vec<(Value, &str)> = vec![
        (json!(null), "tax"),
        (json!({}), "tax.capitalGainsPct"),
        (json!({ "capitalGainsPct": 100 }), "tax.capitalGainsPct"),
        (
            json!({ "capitalGainsPct": 22, "deductionKrw": -1 }),
            "tax.deductionKrw",
        ),
        (
            json!({ "capitalGainsPct": 22, "deductionKrw": 0, "withholdingPct": 15 }),
            "tax.pensionPct",
        ),
        (
            json!({ "capitalGainsPct": 22, "deductionKrw": 0, "withholdingPct": 15, "pensionPct": 5, "x": 1 }),
            "tax.x",
        ),
    ];
    for (tax, path) in cases {
        let mut p = plan(11);
        p["tax"] = tax;
        let result = run(&data, &p, &json!({ "paths": 1, "seed": 1 }));
        assert_eq!(result["reason"], json!("invalid_plan"), "{result}");
        assert_eq!(result["path"], json!(path), "{result}");
    }
    let mut p = plan(11);
    let mut item = investment("e", 1.0, json!({ "B": 100 }), json!({ "kind": "none" }));
    item["costBasisKrw"] = json!(-1);
    p["assets"] = json!([item]);
    let result = run(&data, &p, &json!({ "paths": 1, "seed": 1 }));
    assert_eq!(result["path"], json!("assets[0].costBasisKrw"), "{result}");
}

/// Thirty months that move both ways, with distributions and a moving exchange rate.
fn bumpy() -> PreparedDataset {
    let a: Vec<f64> = (0..30)
        .map(|i| [0.06, -0.09, 0.03, 0.11, -0.04, 0.01, -0.02][i % 7])
        .collect();
    let b: Vec<f64> = (0..30)
        .map(|i| [-0.03, 0.05, 0.0, -0.07, 0.08][i % 5])
        .collect();
    let fx: Vec<f64> = (0..30)
        .map(|i| [1000.0, 1100.0, 950.0, 1200.0][i % 4])
        .collect();
    let yields: Vec<(usize, f64)> = (1..30).step_by(3).map(|i| (i, 0.012)).collect();
    dataset(&a, &b, &fx, &yields)
}

/// A household with every kind of money that tax touches: rebalancing gains, distributions, sales, pensions.
fn busy(rule: Value) -> Value {
    let mut p = plan(0);
    p["currentAge"] = json!(50);
    p["endAge"] = json!(62);
    p["retirementAge"] = json!(55);
    p["inflationPct"] = json!(2);
    p["cash"] = json!({ "amountKrw": 10_000_000, "annualRatePct": 1 });
    let mut first = investment(
        "a",
        300_000_000.0,
        json!({ "A": 60, "B": 40 }),
        rule.clone(),
    );
    first["costBasisKrw"] = json!(150_000_000);
    let second = investment("c", 50_000_000.0, json!({ "A": 50, "B": 50 }), rule);
    let mut pen = pension("p", 80_000_000.0, 55);
    pen["growth"]["weights"] = json!({ "A": 100 });
    pen["contribution"] = json!({ "monthlyKrw": 300_000, "source": "household" });
    p["assets"] = json!([first, second, pen]);
    p["incomes"] = json!([{ "id": "w", "name": "w", "kind": "work", "monthlyKrw": 5_000_000 }]);
    p["expenses"] = json!([expense(3_500_000.0)]);
    p
}

fn rules() -> Vec<(&'static str, Value)> {
    vec![
        (
            "calendar",
            json!({ "kind": "calendar", "period": "monthly" }),
        ),
        (
            "band",
            json!({ "kind": "band", "bandPct": 3, "policy": "partial" }),
        ),
        (
            "composite",
            json!({ "kind": "composite", "bandPct": 4, "policy": "full" }),
        ),
    ]
}

#[test]
fn money_balances_every_step_with_tax() {
    // Value change = returns before withholding + I - O - tax (10.17 item 3): B's factor bounds the gain, so the
    // tax taken out must leave the books explained. Checked by rebuilding the change from a plan with no rebalancing
    // trades' tax: here the direct identity on cash and assets with a still market.
    let data = still();
    let mut p = busy(json!({ "kind": "calendar", "period": "monthly" }));
    p["assets"][0]["costBasisKrw"] = json!(0);
    p["cash"] = json!({ "amountKrw": 10_000_000, "annualRatePct": 0 });
    p["currentAge"] = json!(50);
    let (result, steps) = traced(&data, &p);
    let total = |s: &Value| {
        number(&s["cashKrw"])
            + s["assetsKrw"]
                .as_array()
                .expect("assets")
                .iter()
                .map(number)
                .sum::<f64>()
    };
    let mut paid = 0.0;
    for pair in steps.windows(2) {
        let (before, after) = (&pair[0], &pair[1]);
        let change = total(after) - total(before);
        let flows =
            number(&after["inflowKrw"]) - number(&after["outflowKrw"]) - number(&after["taxKrw"]);
        close(change, flows);
        paid += number(&after["taxKrw"]);
    }
    assert!(paid > 0.0, "sales realised gains: {paid}");
    let totals = &result["base"]["main"]["tax"]["nominal"];
    close(number(&totals["totalKrw"]["p50"]), paid);
    close(
        number(&totals["totalKrw"]["p50"]),
        number(&totals["withholdingKrw"]["p50"])
            + number(&totals["capitalGainsTaxKrw"]["p50"])
            + number(&totals["pensionTaxKrw"]["p50"]),
    );
}

#[test]
fn todays_money_divides_every_step_before_adding() {
    let data = bumpy();
    let p = busy(json!({ "kind": "calendar", "period": "annual" }));
    let result = run(
        &data,
        &p,
        &json!({ "paths": 1, "seed": 5, "tracePaths": [0] }),
    );
    let run_ = &result["base"]["main"];
    let steps = run_["traces"][0]["steps"].as_array().expect("steps");
    let (mut nominal, mut real) = (0.0, 0.0);
    for s in &steps[1..] {
        let t = number(&s["step"]);
        nominal += number(&s["taxKrw"]);
        real += number(&s["taxKrw"]) / 1.02_f64.powf(t / 12.0);
    }
    close(number(&run_["tax"]["nominal"]["totalKrw"]["p50"]), nominal);
    close(number(&run_["tax"]["real"]["totalKrw"]["p50"]), real);
}

#[test]
fn zero_rates_are_the_plan_without_tax() {
    let data = bumpy();
    for (name, rule) in rules() {
        let taxed = {
            let mut p = busy(rule);
            p["tax"] = json!({ "capitalGainsPct": 0, "deductionKrw": 0, "withholdingPct": 0, "pensionPct": 0 });
            p
        };
        let mut untaxed = taxed.clone();
        untaxed.as_object_mut().expect("plan").remove("tax");
        let options = json!({ "paths": 40, "seed": 9 });
        let (a, b) = (run(&data, &taxed, &options), run(&data, &untaxed, &options));
        for which in ["main", "lowered"] {
            let (ra, rb) = (&a["base"][which], &b["base"][which]);
            assert_eq!(ra["success"], rb["success"], "{name}");
            for (x, y) in ra["rows"]
                .as_array()
                .expect("rows")
                .iter()
                .zip(rb["rows"].as_array().expect("rows"))
            {
                for series in [
                    "spendableKrw",
                    "investmentKrw",
                    "principalKrw",
                    "netWorthKrw",
                ] {
                    for band in ["p5", "p25", "p50", "p75", "p95"] {
                        close(number(&x[series][band]), number(&y[series][band]));
                    }
                }
            }
            assert_eq!(
                number(&ra["tax"]["nominal"]["totalKrw"]["p95"]),
                0.0,
                "{name}"
            );
        }
    }
}

#[test]
fn the_search_is_every_candidate_run_on_its_own_with_tax() {
    let data = bumpy();
    let options = json!({ "paths": 40, "seed": 11 });
    let mut searched = options.clone();
    searched["retirementSearch"] = json!(true);
    let mut mixed = 0;
    // Born mid-year, a retirement falls in July: the gains realised since January are part of the shared walk.
    for ((name, rule), months) in rules()
        .into_iter()
        .flat_map(|rule| [(rule.clone(), 0), (rule, 5)])
    {
        let mut p = busy(rule);
        p["currentAgeMonths"] = json!(months);
        p["incomes"][0]["monthlyKrw"] = json!(2_500_000);
        let result = run(&data, &p, &searched);
        assert_eq!(result["status"], "ok", "{name}: {result}");
        for (i, age) in (50..62).enumerate() {
            let mut own = p.clone();
            own["retirementAge"] = json!(age);
            let own = run(&data, &own, &options);
            for which in ["main", "lowered"] {
                let found = &result["base"][which]["retirement"]["byAge"][i];
                assert_eq!(
                    found["success"], own["base"][which]["success"],
                    "{name} {which} {age}"
                );
                let successes = number(&own["base"][which]["success"]["successes"]);
                if successes > 0.0 && successes < 40.0 {
                    mixed += 1;
                }
            }
        }
    }
    assert!(
        mixed >= 5,
        "only {mixed} candidates had paths on both sides"
    );
}

#[test]
fn the_same_input_gives_the_same_taxed_result_bit_for_bit() {
    let data = bumpy();
    let p = busy(json!({ "kind": "band", "bandPct": 3, "policy": "full" }));
    let options = json!({ "paths": 50, "seed": 4, "tracePaths": [3] });
    let first = run_forecast(&data, &p, &options);
    let second = run_forecast(&data, &p, &options);
    assert!(
        matches!(first, pbl_engine::ForecastOutcome::Ok(_)),
        "{first:?}"
    );
    assert_eq!(first, second);
}
