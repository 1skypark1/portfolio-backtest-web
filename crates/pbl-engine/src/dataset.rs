//! Dataset validation and preparation (docs/CONTRACT.md section 4, "데이터셋 검사").
//!
//! A [`PreparedDataset`] is checked once and then read-only, so one instance serves any number of runs (the wasm layer
//! loads it once and runs many comparisons against it). Missing values become `NaN` inside the prepared arrays so that
//! a forgotten null check poisons a result instead of quietly behaving as 0; the engine refuses a range that contains
//! one (`null_gap`) before any arithmetic, so no `NaN` reaches an output.

use std::collections::HashMap;
use std::fmt;

use crate::calendar::{self, is_calendar_date, is_calendar_month, lower_bound, upper_bound};
use crate::types::{BacktestFailure, Dataset, FailureReason, Segment};

/// Why a dataset cannot be used. The message is Korean, ready to display (`invalid_dataset`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DatasetError {
    pub message: String,
}

impl fmt::Display for DatasetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for DatasetError {}

impl DatasetError {
    /// The `invalid_dataset` failure a run reports for a portfolio when its dataset cannot be used.
    pub fn into_failure(&self, portfolio_id: &str) -> BacktestFailure {
        BacktestFailure::new(
            portfolio_id,
            FailureReason::InvalidDataset,
            self.message.clone(),
        )
    }
}

fn err<T>(message: String) -> Result<T, DatasetError> {
    Err(DatasetError { message })
}

/// A segment with the index range of the trading days it covers.
#[derive(Debug, Clone)]
pub struct PreparedSegment {
    pub segment: Segment,
    /// First and last date index covered (inclusive).
    pub from: usize,
    pub to: usize,
}

#[derive(Debug, Clone)]
pub struct PreparedAsset {
    pub id: String,
    /// `NaN` where the dataset has null.
    pub returns: Vec<f64>,
    /// Dense distribution yield by date index; 0 where there is none.
    pub yields: Vec<f64>,
    pub segments: Vec<PreparedSegment>,
    pub actual_from: Option<String>,
}

/// How the CPI of a date's month was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CpiStatus {
    Exact,
    /// The month is absent between two published months; the earlier value is used.
    MissingMonth,
    /// The month is after the latest published one; the last value is used.
    AfterLatest,
    /// The month is before the first published one.
    BeforeFirst,
}

#[derive(Debug, Clone)]
pub struct PreparedCpi {
    /// CPI by date index; `NaN` before the first CPI month.
    pub values: Vec<f64>,
    pub status: Vec<CpiStatus>,
    /// The CPI month actually used, as a month index, by date index.
    pub used_month: Vec<i64>,
}

#[derive(Debug, Clone)]
pub struct PreparedDataset {
    dates: Vec<String>,
    day_number: Vec<i64>,
    month_index: Vec<i64>,
    assets: Vec<PreparedAsset>,
    asset_index: HashMap<String, usize>,
    risk_free: Vec<f64>,
    fx: Vec<f64>,
    cpi: PreparedCpi,
}

fn is_return(value: &Option<f64>) -> bool {
    match value {
        None => true,
        Some(v) => v.is_finite() && *v >= -1.0,
    }
}

fn show(value: &Option<f64>) -> String {
    match value {
        None => String::from("null"),
        Some(v) => v.to_string(),
    }
}

fn first_bad<T>(values: &[T], good: impl Fn(&T) -> bool) -> Option<usize> {
    values.iter().position(|v| !good(v))
}

fn to_nan(values: &[Option<f64>]) -> Vec<f64> {
    values.iter().map(|v| v.unwrap_or(f64::NAN)).collect()
}

/// Gapless cover of `dates` with no overlap (section 2). The reliability shares add up to 1 only if this holds.
fn prepare_segments(
    id: &str,
    segments: &[Segment],
    dates: &[String],
) -> Result<Vec<PreparedSegment>, DatasetError> {
    if segments.is_empty() {
        return err(format!("{id} segments가 없습니다."));
    }
    let mut next = 0usize;
    let mut out = Vec::with_capacity(segments.len());
    for segment in segments {
        let (start, end) = (&segment.start, &segment.end);
        if !is_calendar_date(start) || !is_calendar_date(end) || start > end {
            return err(format!(
                "{id} 세그먼트 날짜가 올바르지 않습니다: {start}~{end}"
            ));
        }
        let from = lower_bound(dates, start);
        let to_exclusive = upper_bound(dates, end);
        if from >= to_exclusive {
            return err(format!("{id} 세그먼트 {start}~{end}에 거래일이 없습니다."));
        }
        if from != next {
            let how = if from > next { "끊어져" } else { "겹쳐" };
            return err(format!(
                "{id} 세그먼트 {start}~{end}가 앞 세그먼트와 {how} 있습니다."
            ));
        }
        next = to_exclusive;
        out.push(PreparedSegment {
            segment: segment.clone(),
            from,
            to: to_exclusive - 1,
        });
    }
    if next != dates.len() {
        let last = dates.last().map_or("", String::as_str);
        return err(format!(
            "{id} 세그먼트가 마지막 거래일 {last}까지 덮지 않습니다."
        ));
    }
    Ok(out)
}

fn prepare_asset(
    id: &str,
    series: &crate::types::AssetSeries,
    dates: &[String],
) -> Result<PreparedAsset, DatasetError> {
    let n = dates.len();
    if series.returns.len() != n {
        return err(format!(
            "{id} returns 길이({})가 dates 길이({n})와 다릅니다.",
            series.returns.len()
        ));
    }
    if let Some(at) = first_bad(&series.returns, is_return) {
        return err(format!(
            "{id} returns[{at}]가 null이나 -1 이상의 숫자가 아닙니다: {}",
            show(&series.returns[at])
        ));
    }
    let distributions = &series.distributions;
    if distributions.i.len() != distributions.y.len() {
        return err(format!("{id} distributions의 i와 y 길이가 다릅니다."));
    }
    let mut yields = vec![0.0; n];
    let mut previous: i64 = -1;
    for &index in &distributions.i {
        if !index.is_finite() || index.fract() != 0.0 || index < 0.0 || index >= n as f64 {
            return err(format!(
                "{id} distributions 인덱스 {index}가 범위를 벗어났습니다."
            ));
        }
        let index = index as i64;
        // A repeated index would silently keep only the last amount.
        if index <= previous {
            return err(format!(
                "{id} distributions 인덱스는 오름차순이고 겹치면 안 됩니다: {index}"
            ));
        }
        previous = index;
    }
    if let Some(at) = first_bad(&distributions.y, |y| y.is_finite() && *y > -1.0) {
        return err(format!(
            "{id} distributions.y[{at}]가 -1보다 큰 숫자가 아닙니다: {}",
            distributions.y[at]
        ));
    }
    for (index, y) in distributions.i.iter().zip(&distributions.y) {
        yields[*index as usize] = *y;
    }
    if let Some(actual_from) = &series.actual_from
        && !is_calendar_date(actual_from)
    {
        return err(format!(
            "{id} actualFrom은 날짜나 null이어야 합니다: {actual_from}"
        ));
    }
    let segments = prepare_segments(id, &series.segments, dates)?;
    Ok(PreparedAsset {
        id: id.to_string(),
        returns: to_nan(&series.returns),
        yields,
        segments,
        actual_from: series.actual_from.clone(),
    })
}

fn build_cpi(months: &[String], values: &[f64], month_index: &[i64]) -> PreparedCpi {
    let n = month_index.len();
    let published: Vec<i64> = months.iter().map(|m| calendar::month_index(m)).collect();
    let mut out = PreparedCpi {
        values: vec![f64::NAN; n],
        status: vec![CpiStatus::BeforeFirst; n],
        used_month: vec![0; n],
    };
    let mut k: isize = -1;
    for (i, &m) in month_index.iter().enumerate() {
        while ((k + 1) as usize) < published.len() && published[(k + 1) as usize] <= m {
            k += 1;
        }
        if k < 0 {
            out.used_month[i] = m;
            continue;
        }
        let k = k as usize;
        out.values[i] = values[k];
        out.used_month[i] = published[k];
        out.status[i] = if published[k] == m {
            CpiStatus::Exact
        } else if k == published.len() - 1 {
            CpiStatus::AfterLatest
        } else {
            CpiStatus::MissingMonth
        };
    }
    out
}

/// The refusal for a document the typed form cannot read. A wrong `schemaVersion` is named first: a file from another
/// schema usually lacks fields too, and the version is the useful part of the message.
fn unreadable<T>(
    loose: Option<&serde_json::Value>,
    reading_error: &str,
) -> Result<T, DatasetError> {
    if let Some(version) = loose.and_then(|v| v.get("schemaVersion"))
        && version.as_f64() != Some(1.0)
    {
        let shown = match version {
            serde_json::Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        return err(format!("지원하지 않는 schemaVersion입니다: {shown}"));
    }
    err(format!(
        "데이터셋 형식이 올바르지 않습니다: {reading_error}"
    ))
}

impl PreparedDataset {
    /// Validates a typed dataset (every check of CONTRACT section 4 "데이터셋 검사", on every asset and series, held or not).
    pub fn from_dataset(dataset: &Dataset) -> Result<Self, DatasetError> {
        if dataset.schema_version != 1 {
            return err(format!(
                "지원하지 않는 schemaVersion입니다: {}",
                dataset.schema_version
            ));
        }
        let dates = &dataset.dates;
        if dates.is_empty() {
            return err(String::from("dates가 비어 있습니다."));
        }
        for (i, date) in dates.iter().enumerate() {
            if !is_calendar_date(date) {
                return err(format!("dates[{i}]가 올바른 날짜가 아닙니다: {date}"));
            }
            // Every range search is a binary search over this order.
            if i > 0 && date.as_str() <= dates[i - 1].as_str() {
                return err(format!(
                    "dates는 겹침 없는 오름차순이어야 합니다: {}, {date}",
                    dates[i - 1]
                ));
            }
        }
        let n = dates.len();
        let mut assets = Vec::with_capacity(dataset.assets.len());
        let mut asset_index = HashMap::new();
        for (id, series) in dataset.assets.iter() {
            asset_index.insert(id.clone(), assets.len());
            assets.push(prepare_asset(id, series, dates)?);
        }
        let risk_free = &dataset.risk_free.returns;
        if risk_free.len() != n {
            return err(String::from("riskFree 길이가 dates와 다릅니다."));
        }
        if let Some(at) = first_bad(risk_free, is_return) {
            return err(format!(
                "riskFree[{at}]가 null이나 -1 이상의 숫자가 아닙니다: {}",
                show(&risk_free[at])
            ));
        }
        let fx = &dataset.fx.usdkrw;
        if fx.len() != n {
            return err(String::from("fx 길이가 dates와 다릅니다."));
        }
        if let Some(at) = first_bad(fx, |v| v.is_none_or(|x| x.is_finite() && x > 0.0)) {
            return err(format!(
                "fx[{at}]가 null이나 양수가 아닙니다: {}",
                show(&fx[at])
            ));
        }
        let cpi = &dataset.cpi;
        if cpi.months.len() != cpi.values.len() {
            return err(format!(
                "cpi months({})와 values({}) 길이가 다릅니다.",
                cpi.months.len(),
                cpi.values.len()
            ));
        }
        for (m, month) in cpi.months.iter().enumerate() {
            if !is_calendar_month(month) {
                return err(format!("cpi.months[{m}]가 올바른 달이 아닙니다: {month}"));
            }
            if m > 0 && month.as_str() <= cpi.months[m - 1].as_str() {
                return err(format!(
                    "cpi.months는 겹침 없는 오름차순이어야 합니다: {}, {month}",
                    cpi.months[m - 1]
                ));
            }
        }
        if let Some(at) = first_bad(&cpi.values, |v| v.is_finite() && *v > 0.0) {
            return err(format!(
                "cpi.values[{at}]가 양수가 아닙니다: {}",
                cpi.values[at]
            ));
        }

        let day_number: Vec<i64> = dates.iter().map(|d| calendar::day_number(d)).collect();
        let month_index: Vec<i64> = dates.iter().map(|d| calendar::month_index(d)).collect();
        let cpi = build_cpi(&cpi.months, &cpi.values, &month_index);
        Ok(PreparedDataset {
            dates: dates.clone(),
            day_number,
            month_index,
            assets,
            asset_index,
            risk_free: to_nan(risk_free),
            fx: to_nan(fx),
            cpi,
        })
    }

    /// Validates loose JSON. A shape the typed form cannot read (a missing field, a null where a number is required, an
    /// unknown reliability level) is `invalid_dataset` like any other malformed dataset.
    pub fn from_value(value: &serde_json::Value) -> Result<Self, DatasetError> {
        match Dataset::deserialize_from(value) {
            Ok(dataset) => PreparedDataset::from_dataset(&dataset),
            Err(error) => unreadable(Some(value), &error.to_string()),
        }
    }

    /// Validates a `dataset.json` text.
    pub fn from_json_str(text: &str) -> Result<Self, DatasetError> {
        match serde_json::from_str::<Dataset>(text) {
            Ok(dataset) => PreparedDataset::from_dataset(&dataset),
            Err(error) => {
                let loose = serde_json::from_str::<serde_json::Value>(text).ok();
                unreadable(loose.as_ref(), &error.to_string())
            }
        }
    }

    /// Number of trading days.
    pub fn len(&self) -> usize {
        self.dates.len()
    }

    pub fn is_empty(&self) -> bool {
        self.dates.is_empty()
    }

    pub fn dates(&self) -> &[String] {
        &self.dates
    }

    /// UTC day number (days since 1970-01-01) by date index.
    pub fn day_numbers(&self) -> &[i64] {
        &self.day_number
    }

    /// `year * 12 + (month - 1)` by date index.
    pub fn month_indices(&self) -> &[i64] {
        &self.month_index
    }

    pub fn assets(&self) -> &[PreparedAsset] {
        &self.assets
    }

    pub fn asset(&self, id: &str) -> Option<&PreparedAsset> {
        self.asset_index.get(id).map(|&i| &self.assets[i])
    }

    pub fn risk_free(&self) -> &[f64] {
        &self.risk_free
    }

    pub fn fx(&self) -> &[f64] {
        &self.fx
    }

    pub fn cpi(&self) -> &PreparedCpi {
        &self.cpi
    }

    /// The last trading day of its month, judged on the whole calendar. The final row has no known next session, so it
    /// is never a month end (the holiday calendar is known in advance, but only as far as the data goes).
    pub fn is_last_of_month(&self, i: usize) -> bool {
        i + 1 < self.dates.len() && self.month_index[i + 1] != self.month_index[i]
    }

    pub fn is_first_of_month(&self, i: usize) -> bool {
        i > 0 && self.month_index[i - 1] != self.month_index[i]
    }
}

impl Dataset {
    fn deserialize_from(value: &serde_json::Value) -> Result<Dataset, serde_json::Error> {
        serde::Deserialize::deserialize(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn base() -> serde_json::Value {
        json!({
            "schemaVersion": 1, "generatedAt": "t",
            "dates": ["2023-02-01", "2023-02-02", "2023-02-03"],
            "assets": { "A": {
                "returns": [null, 0.1, 0.1],
                "distributions": { "i": [2], "y": [0.01] },
                "segments": [{ "start": "2023-02-01", "end": "2023-02-03", "level": "ACTUAL_ETF", "sourceId": "a", "sourceLabel": "A" }],
                "actualFrom": "2023-02-01" } },
            "riskFree": { "returns": [null, 0, 0], "sourceId": "r", "sourceLabel": "rf" },
            "fx": { "usdkrw": [1000, null, 1010], "sourceLabel": "fx" },
            "cpi": { "months": ["2023-01"], "values": [100], "sourceLabel": "c", "seasonallyAdjusted": true }
        })
    }

    fn edit(path: &[&str], value: serde_json::Value) -> serde_json::Value {
        let mut doc = base();
        let mut node = &mut doc;
        for key in path {
            node = match (key.parse::<usize>(), node.is_array()) {
                (Ok(i), true) => &mut node[i],
                _ => &mut node[*key],
            };
        }
        *node = value;
        doc
    }

    #[test]
    fn a_good_dataset_prepares() {
        let prepared = PreparedDataset::from_value(&base()).expect("valid");
        assert_eq!(prepared.len(), 3);
        let a = prepared.asset("A").expect("asset A");
        assert!(a.returns[0].is_nan(), "null becomes NaN");
        assert_eq!(a.yields, vec![0.0, 0.0, 0.01]);
        assert!(prepared.fx()[1].is_nan());
        assert_eq!(prepared.cpi().status[0], CpiStatus::AfterLatest);
        assert!(!prepared.is_last_of_month(1), "same month");
    }

    #[test]
    fn each_malformed_part_is_refused() {
        let cases: Vec<(&str, serde_json::Value)> = vec![
            ("schema", edit(&["schemaVersion"], json!(2))),
            ("date", edit(&["dates", "1"], json!("2023-02-30"))),
            ("order", edit(&["dates", "1"], json!("2023-02-01"))),
            (
                "return below -1",
                edit(&["assets", "A", "returns", "1"], json!(-1.5)),
            ),
            (
                "distribution null",
                edit(&["assets", "A", "distributions", "y", "0"], json!(null)),
            ),
            (
                "distribution -1",
                edit(&["assets", "A", "distributions", "y", "0"], json!(-1)),
            ),
            (
                "distribution index",
                edit(&["assets", "A", "distributions", "i", "0"], json!(7)),
            ),
            (
                "distribution fraction",
                edit(&["assets", "A", "distributions", "i", "0"], json!(1.5)),
            ),
            (
                "segment end",
                edit(
                    &["assets", "A", "segments", "0", "end"],
                    json!("2023-02-02"),
                ),
            ),
            (
                "segment level",
                edit(&["assets", "A", "segments", "0", "level"], json!("GUESS")),
            ),
            ("fx zero", edit(&["fx", "usdkrw", "0"], json!(0))),
            ("cpi value", edit(&["cpi", "values", "0"], json!(0))),
            ("cpi null", edit(&["cpi", "values", "0"], json!(null))),
            ("cpi month", edit(&["cpi", "months", "0"], json!("2023-13"))),
            (
                "actualFrom date",
                edit(&["assets", "A", "actualFrom"], json!("2023-02-30")),
            ),
        ];
        for (name, doc) in cases {
            assert!(
                PreparedDataset::from_value(&doc).is_err(),
                "{name} must be refused"
            );
        }
        let mut missing = base();
        missing["assets"]["A"]
            .as_object_mut()
            .expect("object")
            .remove("actualFrom");
        assert!(
            PreparedDataset::from_value(&missing).is_err(),
            "a missing actualFrom key is refused"
        );
        let mut no_rf = base();
        no_rf.as_object_mut().expect("object").remove("riskFree");
        assert!(PreparedDataset::from_value(&no_rf).is_err());
    }

    fn without(path: &[&str]) -> serde_json::Value {
        let mut doc = base();
        let (last, walk) = path.split_last().expect("path");
        let mut node = &mut doc;
        for key in walk {
            node = match (key.parse::<usize>(), node.is_array()) {
                (Ok(i), true) => &mut node[i],
                _ => &mut node[*key],
            };
        }
        node.as_object_mut().expect("object").remove(*last);
        doc
    }

    /// Display metadata is optional (CONTRACT section 4, "필수 필드"): leaving it out never fails a valid dataset.
    #[test]
    fn omitted_display_metadata_is_accepted() {
        let omissions: [&[&str]; 9] = [
            &["generatedAt"],
            &["riskFree", "sourceId"],
            &["riskFree", "sourceLabel"],
            &["fx", "sourceLabel"],
            &["cpi", "sourceLabel"],
            &["cpi", "seasonallyAdjusted"],
            &["assets", "A", "segments", "0", "sourceId"],
            &["assets", "A", "segments", "0", "sourceLabel"],
            &["assets", "A", "segments", "0", "note"],
        ];
        for path in omissions {
            let doc = without(path);
            // The key may be absent from `base()` already (`note`); the point is that the dataset prepares either way.
            let prepared = PreparedDataset::from_value(&doc);
            assert!(prepared.is_ok(), "{path:?} may be omitted: {prepared:?}");
            let text = serde_json::to_string(&doc).expect("json");
            assert!(PreparedDataset::from_json_str(&text).is_ok(), "{path:?}");
        }
        // staleDays only ever appears on a segment; leaving it out is the usual case and a number is kept.
        let mut with_stale = base();
        with_stale["assets"]["A"]["segments"][0]["staleDays"] = json!(3);
        assert!(PreparedDataset::from_value(&with_stale).is_ok());
        // Everything optional gone at once.
        let mut bare = base();
        bare.as_object_mut().expect("object").remove("generatedAt");
        bare["riskFree"] = json!({ "returns": [null, 0, 0] });
        bare["fx"] = json!({ "usdkrw": [1000, null, 1010] });
        bare["cpi"] = json!({ "months": ["2023-01"], "values": [100] });
        bare["assets"]["A"]["segments"] =
            json!([{ "start": "2023-02-01", "end": "2023-02-03", "level": "ACTUAL_ETF" }]);
        assert!(PreparedDataset::from_value(&bare).is_ok());
    }

    /// A wrong type in a metadata field is not a reason to refuse numbers that are valid.
    #[test]
    fn mistyped_display_metadata_is_accepted() {
        let mistyped: [(&[&str], serde_json::Value); 11] = [
            (&["generatedAt"], json!(20231101)),
            (&["generatedAt"], json!(null)),
            (&["riskFree", "sourceId"], json!(7)),
            (&["riskFree", "sourceLabel"], json!({ "a": 1 })),
            (&["fx", "sourceLabel"], json!(["x"])),
            (&["cpi", "sourceLabel"], json!(false)),
            (&["cpi", "seasonallyAdjusted"], json!("yes")),
            (&["cpi", "seasonallyAdjusted"], json!(null)),
            (&["assets", "A", "segments", "0", "sourceId"], json!(1)),
            (&["assets", "A", "segments", "0", "note"], json!(5)),
            (
                &["assets", "A", "segments", "0", "staleDays"],
                json!("many"),
            ),
        ];
        for (path, value) in mistyped {
            let doc = edit(path, value.clone());
            let prepared = PreparedDataset::from_value(&doc);
            assert!(prepared.is_ok(), "{path:?} = {value}: {prepared:?}");
            let text = serde_json::to_string(&doc).expect("json");
            assert!(
                PreparedDataset::from_json_str(&text).is_ok(),
                "{path:?} = {value}"
            );
        }
    }

    /// What is required stays required: the numbers, the segment level and the segment dates.
    #[test]
    fn required_fields_are_still_required() {
        let required: [&[&str]; 11] = [
            &["dates"],
            &["assets"],
            &["riskFree", "returns"],
            &["fx", "usdkrw"],
            &["cpi", "months"],
            &["cpi", "values"],
            &["assets", "A", "returns"],
            &["assets", "A", "distributions"],
            &["assets", "A", "segments"],
            &["assets", "A", "segments", "0", "level"],
            &["assets", "A", "segments", "0", "start"],
        ];
        for path in required {
            assert!(
                PreparedDataset::from_value(&without(path)).is_err(),
                "{path:?} is required"
            );
        }
        assert!(PreparedDataset::from_value(&without(&["schemaVersion"])).is_err());
        assert!(
            PreparedDataset::from_value(&without(&["assets", "A", "segments", "0", "end"]))
                .is_err()
        );
    }

    #[test]
    fn schema_version_one_point_zero_is_one() {
        let text = serde_json::to_string(&base())
            .expect("json")
            .replace("\"schemaVersion\":1,", "\"schemaVersion\":1.0,");
        assert!(text.contains("\"schemaVersion\":1.0,"), "{text}");
        assert!(PreparedDataset::from_json_str(&text).is_ok(), "text form");
        let value: serde_json::Value = serde_json::from_str(&text).expect("json");
        assert!(PreparedDataset::from_value(&value).is_ok(), "value form");
        for other in [
            json!(2),
            json!(0),
            json!(1.5),
            json!("1"),
            json!(true),
            json!(null),
            json!(-1),
        ] {
            let doc = edit(&["schemaVersion"], other.clone());
            let error = PreparedDataset::from_value(&doc).expect_err("refused");
            assert!(
                error.message.contains("지원하지 않는 schemaVersion"),
                "{other}: {error}"
            );
        }
    }

    #[test]
    fn cpi_status_follows_the_published_months() {
        let months: Vec<String> = ["2023-01", "2023-03"]
            .iter()
            .map(|m| m.to_string())
            .collect();
        // 2022-12 (before), 2023-01 (exact), 2023-02 (missing), 2023-03 (exact), 2023-04 (after).
        let index = [
            calendar::month_index("2022-12-31"),
            calendar::month_index("2023-01-05"),
            calendar::month_index("2023-02-05"),
            calendar::month_index("2023-03-05"),
            calendar::month_index("2023-04-05"),
        ];
        let cpi = build_cpi(&months, &[100.0, 102.0], &index);
        assert_eq!(
            cpi.status,
            vec![
                CpiStatus::BeforeFirst,
                CpiStatus::Exact,
                CpiStatus::MissingMonth,
                CpiStatus::Exact,
                CpiStatus::AfterLatest
            ]
        );
        assert_eq!(
            cpi.values[2], 100.0,
            "a missing month uses the previous value"
        );
        assert_eq!(cpi.values[4], 102.0);
        assert!(cpi.values[0].is_nan());
    }

    #[test]
    fn a_wrong_schema_version_is_named_even_when_other_fields_are_missing() {
        for text in [r#"{"schemaVersion":2}"#, r#"{"schemaVersion":"x"}"#] {
            let error = PreparedDataset::from_json_str(text).expect_err("refused");
            assert!(
                error.message.contains("지원하지 않는 schemaVersion"),
                "{error}"
            );
            let value: serde_json::Value = serde_json::from_str(text).expect("json");
            let error = PreparedDataset::from_value(&value).expect_err("refused");
            assert!(
                error.message.contains("지원하지 않는 schemaVersion"),
                "{error}"
            );
        }
        let error = PreparedDataset::from_json_str("null").expect_err("refused");
        assert!(
            error
                .message
                .starts_with("데이터셋 형식이 올바르지 않습니다"),
            "{error}"
        );
        let error = PreparedDataset::from_json_str("[]").expect_err("refused");
        assert!(
            error
                .message
                .starts_with("데이터셋 형식이 올바르지 않습니다"),
            "{error}"
        );
        let truncated = PreparedDataset::from_json_str(r#"{"schemaVersion":1,"dates":["#);
        assert!(truncated.is_err());
    }
}
