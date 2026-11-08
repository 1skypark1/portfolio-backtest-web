//! The result shape the TypeScript side mirrors. This test writes one sample `CompareResult` (a result with every
//! optional part present, a failure with a gap, a warning) to `src/engine/resultShape.generated.ts`, where TypeScript
//! checks it against `src/engine/types.ts` with `satisfies`. Add, remove or rename a result field in Rust and this test
//! fails until the file is regenerated (`PBL_UPDATE_SHAPE=1 cargo test -p pbl-engine --test ts_shape`); regenerating
//! makes `npm run typecheck` fail until `types.ts` matches. Numbers are written as 0 and arrays shortened to one item,
//! so a change of arithmetic rarely touches the file. Dates and message texts are copied as they are, so a change that
//! moves one of those needs a regeneration too (`PBL_UPDATE_SHAPE=1`).

use pbl_engine::{
    BacktestFailure, BacktestOptions, BacktestWarning, CompareResult, DAILY_SERIES, FailureReason,
    NullGap, Portfolio, PreparedDataset, WarningCode, compare_backtests,
};
use serde_json::{Value, json};

const TARGET: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../src/engine/resultShape.generated.ts"
);

fn dataset() -> PreparedDataset {
    // Fifty-nine consecutive days across two month ends, so the monthly rule rebalances and a year of tax is estimated.
    let dates: Vec<String> = (0..59)
        .map(|i| {
            let (month, day) = if i < 31 { (1, i + 1) } else { (2, i - 30) };
            format!("2023-{month:02}-{day:02}")
        })
        .collect();
    let days = dates.len();
    let returns = |amp: f64| -> Vec<Value> {
        (0..days)
            .map(|i| {
                if i == 0 {
                    Value::Null
                } else {
                    json!(if i % 2 == 0 { amp } else { -amp / 2.0 })
                }
            })
            .collect()
    };
    let last = dates[days - 1].clone();
    let doc = json!({
        "schemaVersion": 1, "generatedAt": "t", "dates": dates,
        "assets": {
            "A": { "returns": returns(0.02), "distributions": { "i": [2], "y": [0.01] },
                "segments": [{ "start": "2023-01-01", "end": last, "level": "ACTUAL_ETF", "sourceId": "a", "sourceLabel": "A", "note": "n", "staleDays": 3 }],
                "actualFrom": "2023-01-01" },
            "B": { "returns": returns(0.005), "distributions": { "i": [], "y": [] },
                "segments": [{ "start": "2023-01-01", "end": last, "level": "ACTUAL_ETF", "sourceId": "b", "sourceLabel": "B" }],
                "actualFrom": "2023-01-01" }
        },
        "riskFree": { "returns": vec![json!(0); days], "sourceId": "r", "sourceLabel": "rf" },
        "fx": { "usdkrw": vec![json!(1000); days], "sourceLabel": "fx" },
        "cpi": { "months": ["2023-01"], "values": [100], "sourceLabel": "c", "seasonallyAdjusted": true }
    });
    PreparedDataset::from_value(&doc).expect("valid dataset")
}

/// Numbers become 0; an array keeps one item, with the objects of the array merged into one so that a field only some
/// items carry (a segment's `note`) is in the sample: the shape without the arithmetic.
fn shape(value: &Value) -> Value {
    match value {
        Value::Number(_) => json!(0),
        Value::Array(items) => {
            let mut merged = serde_json::Map::new();
            for item in items.iter().filter_map(Value::as_object) {
                for (key, value) in item {
                    let shaped = shape(value);
                    let slot = merged.entry(key.clone()).or_insert(Value::Null);
                    if slot.is_null() {
                        *slot = shaped;
                    }
                }
            }
            if merged.is_empty() {
                Value::Array(items.iter().take(1).map(shape).collect())
            } else {
                Value::Array(vec![Value::Object(merged)])
            }
        }
        Value::Object(map) => {
            Value::Object(map.iter().map(|(k, v)| (k.clone(), shape(v))).collect())
        }
        other => other.clone(),
    }
}

fn sample() -> Value {
    let portfolios: Vec<Portfolio> = serde_json::from_value(json!([
        { "id": "p", "name": "p", "weights": { "B": 40, "A": 60 } }
    ]))
    .expect("portfolios");
    let options: BacktestOptions = serde_json::from_value(json!({
        "start": "2023-01-01", "end": "2023-02-28", "dataMode": "extended", "initialUsd": 100,
        "monthlyContributionUsd": 10, "rebalance": { "kind": "calendar", "period": "monthly" },
        "reinvestDistributions": true, "feeBps": 5, "slippageBps": 0, "taxRatePct": 22,
        "fxMode": "fxApplied", "real": false, "taxMode": "korea", "taxDeductionKrw": 0
    }))
    .expect("options");
    let mut compared: CompareResult = compare_backtests(&dataset(), &portfolios, &options);
    assert_eq!(compared.results.len(), 1, "{:?}", compared.failures);
    let result = &compared.results[0];
    assert!(!result.rebalances.is_empty(), "the sample has a rebalance");
    assert!(
        result.tax_estimate.is_some(),
        "the sample has a tax estimate"
    );
    let mut failure = BacktestFailure::new("q", FailureReason::NullGap, "m");
    failure.gaps.push(NullGap {
        series: String::from("asset"),
        id: String::from("A"),
        start: String::from("2023-01-31"),
        end: String::from("2023-02-03"),
        days: 1,
    });
    compared.failures = vec![failure];
    compared.warnings = vec![BacktestWarning {
        code: WarningCode::TaxIsEstimate,
        message: String::from("m"),
    }];
    serde_json::to_value(&compared).expect("serialised")
}

fn render() -> String {
    let body = serde_json::to_string_pretty(&shape(&sample())).expect("text");
    let series = serde_json::to_string(&DAILY_SERIES).expect("text");
    format!(
        "// GENERATED by crates/pbl-engine/tests/ts_shape.rs from the Rust result types. Do not edit.\n\
         // Regenerate: PBL_UPDATE_SHAPE=1 cargo test -p pbl-engine --test ts_shape\n\
         // `satisfies` fails `npm run typecheck` when src/engine/types.ts and the Rust result disagree.\n\
         import type {{ CompareResult, DailySeriesKey }} from './types'\n\
         import type {{ OnTheWire }} from './wire'\n\n\
         export const resultShape = {body} satisfies OnTheWire<CompareResult>\n\n\
         // The per-day series (DAILY_SERIES): exactly the typed-array fields of a result in types.ts.\n\
         export const dailySeriesKeys = {series} as const satisfies readonly DailySeriesKey[]\n\n\
         type Missing = Exclude<DailySeriesKey, (typeof dailySeriesKeys)[number]>\n\
         export const everySeriesIsListed: [Missing] extends [never] ? true : Missing = true\n"
    )
}

#[test]
fn the_typescript_result_shape_sample_is_current() {
    let fresh = render();
    if std::env::var_os("PBL_UPDATE_SHAPE").is_some() {
        std::fs::write(TARGET, &fresh).expect("write the sample");
        return;
    }
    let committed = std::fs::read_to_string(TARGET).unwrap_or_default();
    assert!(
        committed == fresh,
        "src/engine/resultShape.generated.ts is out of date with the Rust result types. Regenerate it with \
         `PBL_UPDATE_SHAPE=1 cargo test -p pbl-engine --test ts_shape`, then make src/engine/types.ts match \
         (`npm run typecheck`)."
    );
}
