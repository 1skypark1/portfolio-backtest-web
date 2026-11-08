//! Serde types of the engine. Field names follow docs/CONTRACT.md section 3 (data) and section 4 (API); the JSON keys
//! are the camelCase names the TypeScript engine used, so one JSON shape serves the UI, the vectors and the
//! reconciliation protocol.
//!
//! Inputs are deliberately lenient where the contract wants a *reason* instead of a parse error: a data mode, fx mode,
//! rebalance period or band policy that is not one of the known strings reaches the engine as a string and comes back
//! as `invalid_options` / `invalid_rule`.
//!
//! JSON `null` in a lenient `f64` field (see `lenient_f64` and `lenient_weights`) is read as `NaN`, because
//! `JSON.stringify` writes `NaN` and `Infinity` as `null`. Every such field must therefore be covered by an
//! `is_finite` check before its value is used; the option and weight tests in `engine.rs` and the null cases of
//! `each_malformed_part_is_refused` in `dataset.rs` pin this down. The dataset arrays do not use it: a null there is
//! `Option::None` and becomes `NaN` only inside `PreparedDataset`, behind the `null_gap` check.
//!
//! Display metadata of a dataset (`generatedAt`, `sourceId`, `sourceLabel`, `seasonallyAdjusted`, `note`, `staleDays`)
//! is optional and lenient: a missing or mistyped value reads as `None` and never fails a numerically valid dataset
//! (CONTRACT section 4, "필수 필드").

use std::fmt;

use serde::de::{MapAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

/* ------------------------------------------------------------------ ordered map */

/// A JSON object that keeps its key order. The order of `Portfolio::weights` decides the order of every per-asset
/// array in a result, so a sorted map would change numbers (summation order) and column order.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct OrderedMap<V>(pub Vec<(String, V)>);

impl<V> OrderedMap<V> {
    pub fn new() -> Self {
        OrderedMap(Vec::new())
    }

    pub fn get(&self, key: &str) -> Option<&V> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.0.iter().any(|(k, _)| k == key)
    }

    /// Sets a key. An existing key keeps its position, like a JavaScript object.
    pub fn insert(&mut self, key: String, value: V) {
        match self.0.iter_mut().find(|(k, _)| *k == key) {
            Some(slot) => slot.1 = value,
            None => self.0.push((key, value)),
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = (&String, &V)> {
        self.0.iter().map(|(k, v)| (k, v))
    }

    pub fn keys(&self) -> impl Iterator<Item = &String> {
        self.0.iter().map(|(k, _)| k)
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl<V: Serialize> Serialize for OrderedMap<V> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for (key, value) in &self.0 {
            map.serialize_entry(key, value)?;
        }
        map.end()
    }
}

impl<'de, V: Deserialize<'de>> Deserialize<'de> for OrderedMap<V> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct MapVisitor<V>(std::marker::PhantomData<V>);
        impl<'de, V: Deserialize<'de>> Visitor<'de> for MapVisitor<V> {
            type Value = OrderedMap<V>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut access: A) -> Result<Self::Value, A::Error> {
                let mut out = OrderedMap::new();
                while let Some((key, value)) = access.next_entry::<String, V>()? {
                    out.insert(key, value);
                }
                Ok(out)
            }
        }
        deserializer.deserialize_map(MapVisitor(std::marker::PhantomData))
    }
}

/* ------------------------------------------------------------------ lenient numbers */

/// A number that may arrive as JSON `null`. `JSON.stringify` writes `NaN` and `Infinity` as `null`, so the wasm layer
/// reads `null` back as `NaN`: the engine then refuses it with `invalid_options` / `invalid_weights` instead of the
/// request failing to parse.
fn lenient_f64<'de, D: Deserializer<'de>>(deserializer: D) -> Result<f64, D::Error> {
    Ok(Option::<f64>::deserialize(deserializer)?.unwrap_or(f64::NAN))
}

/// Keeps a field's JSON as given. Together with `#[serde(default)]` an absent field is `None` and an explicit `null` is
/// `Some(Value::Null)`, which `Option<Value>` alone would fold into the same `None`.
fn keep_value<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<serde_json::Value>, D::Error> {
    Ok(Some(serde_json::Value::deserialize(deserializer)?))
}

/// A string option where `null` is not "absent": it reads as a marker no valid value equals, so the engine refuses it
/// with `invalid_options` (same reason as [`lenient_f64`]).
fn lenient_string<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(deserializer)?.unwrap_or_else(|| String::from("null")))
}

/// `weights` with the same `null` -> `NaN` reading as [`lenient_f64`].
fn lenient_weights<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<OrderedMap<f64>, D::Error> {
    let loose = OrderedMap::<Option<f64>>::deserialize(deserializer)?;
    Ok(OrderedMap(
        loose
            .0
            .into_iter()
            .map(|(key, value)| (key, value.unwrap_or(f64::NAN)))
            .collect(),
    ))
}

/// Optional display metadata: a value of the wrong type reads as `None` instead of failing the whole dataset.
fn lenient_meta<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: serde::de::DeserializeOwned,
{
    let loose = serde_json::Value::deserialize(deserializer)?;
    Ok(T::deserialize(loose).ok())
}

/// `schemaVersion` as the contract writes it, `=== 1`: JSON `1` and `1.0` are the same number. Any other number is
/// kept as given (so the message can name it) and a value that is not a number is a parse error, which
/// `PreparedDataset` reports as an unsupported schema version first.
fn schema_version<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    let number = f64::deserialize(deserializer)?;
    if number == 1.0 {
        Ok(1)
    } else if number.is_finite() && number >= 0.0 && number.fract() == 0.0 && number < 1.0e15 {
        Ok(number as u64)
    } else {
        Err(serde::de::Error::custom("unsupported schemaVersion"))
    }
}

/* ------------------------------------------------------------------ dataset (section 3) */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DataLevel {
    ActualEtf,
    OfficialIndex,
    BacktestedIndex,
    ProxyAsset,
    Synthetic,
}

/// The five reliability levels in the order of `Reliability::by_level`.
pub const DATA_LEVELS: [DataLevel; 5] = [
    DataLevel::ActualEtf,
    DataLevel::OfficialIndex,
    DataLevel::BacktestedIndex,
    DataLevel::ProxyAsset,
    DataLevel::Synthetic,
];

impl DataLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            DataLevel::ActualEtf => "ACTUAL_ETF",
            DataLevel::OfficialIndex => "OFFICIAL_INDEX",
            DataLevel::BacktestedIndex => "BACKTESTED_INDEX",
            DataLevel::ProxyAsset => "PROXY_ASSET",
            DataLevel::Synthetic => "SYNTHETIC",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub start: String,
    pub end: String,
    pub level: DataLevel,
    #[serde(
        default,
        deserialize_with = "lenient_meta",
        skip_serializing_if = "Option::is_none"
    )]
    pub source_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "lenient_meta",
        skip_serializing_if = "Option::is_none"
    )]
    pub source_label: Option<String>,
    #[serde(
        default,
        deserialize_with = "lenient_meta",
        skip_serializing_if = "Option::is_none"
    )]
    pub note: Option<String>,
    #[serde(
        default,
        deserialize_with = "lenient_meta",
        skip_serializing_if = "Option::is_none"
    )]
    pub stale_days: Option<serde_json::Number>,
}

/// Sparse distribution yields: `y[j]` is the yield `D/close` on date index `i[j]`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Distributions {
    /// Date indices. Integers; kept as numbers so that a non-integer index is reported as `invalid_dataset`.
    pub i: Vec<f64>,
    pub y: Vec<f64>,
}

fn required_option<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetSeries {
    /// Same length as `dates`; `None` is a missing value and is never read as 0.
    pub returns: Vec<Option<f64>>,
    pub distributions: Distributions,
    pub segments: Vec<Segment>,
    /// The key must be present (a missing key is a malformed dataset); its value may be null.
    #[serde(deserialize_with = "required_option")]
    pub actual_from: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiskFree {
    pub returns: Vec<Option<f64>>,
    #[serde(
        default,
        deserialize_with = "lenient_meta",
        skip_serializing_if = "Option::is_none"
    )]
    pub source_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "lenient_meta",
        skip_serializing_if = "Option::is_none"
    )]
    pub source_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fx {
    pub usdkrw: Vec<Option<f64>>,
    #[serde(
        default,
        deserialize_with = "lenient_meta",
        skip_serializing_if = "Option::is_none"
    )]
    pub source_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cpi {
    pub months: Vec<String>,
    pub values: Vec<f64>,
    #[serde(
        default,
        deserialize_with = "lenient_meta",
        skip_serializing_if = "Option::is_none"
    )]
    pub source_label: Option<String>,
    #[serde(
        default,
        deserialize_with = "lenient_meta",
        skip_serializing_if = "Option::is_none"
    )]
    pub seasonally_adjusted: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dataset {
    #[serde(deserialize_with = "schema_version")]
    pub schema_version: u64,
    #[serde(
        default,
        deserialize_with = "lenient_meta",
        skip_serializing_if = "Option::is_none"
    )]
    pub generated_at: Option<String>,
    pub dates: Vec<String>,
    pub assets: OrderedMap<AssetSeries>,
    pub risk_free: RiskFree,
    pub fx: Fx,
    pub cpi: Cpi,
}

/* ------------------------------------------------------------------ inputs (section 4) */

pub const PERIODS: [&str; 4] = ["monthly", "quarterly", "semiannual", "annual"];

/// A rebalance rule. `period` and `policy` are strings so that an unknown value reaches the engine and is refused with
/// `invalid_rule`; `Unknown` carries a rule whose `kind` is not recognised (or missing).
#[derive(Debug, Clone, PartialEq)]
pub enum RebalanceRule {
    None,
    /// `period`: `monthly`, `quarterly`, `semiannual` or `annual`.
    Calendar {
        period: String,
    },
    Interval {
        months: f64,
    },
    /// `policy`: `full` or `partial`.
    Band {
        band_pct: f64,
        policy: String,
    },
    Composite {
        band_pct: f64,
        policy: String,
    },
    Unknown {
        kind: String,
    },
}

impl Serialize for RebalanceRule {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            RebalanceRule::None => {
                let mut map = serializer.serialize_map(Some(1))?;
                map.serialize_entry("kind", "none")?;
                map.end()
            }
            RebalanceRule::Calendar { period } => {
                let mut map = serializer.serialize_map(Some(2))?;
                map.serialize_entry("kind", "calendar")?;
                map.serialize_entry("period", period)?;
                map.end()
            }
            RebalanceRule::Interval { months } => {
                let mut map = serializer.serialize_map(Some(2))?;
                map.serialize_entry("kind", "interval")?;
                // Whole months print as integers like the TypeScript engine did.
                if months.fract() == 0.0 && months.abs() < 9.0e15 {
                    map.serialize_entry("months", &(*months as i64))?;
                } else {
                    map.serialize_entry("months", months)?;
                }
                map.end()
            }
            RebalanceRule::Band { band_pct, policy }
            | RebalanceRule::Composite { band_pct, policy } => {
                let kind = if matches!(self, RebalanceRule::Band { .. }) {
                    "band"
                } else {
                    "composite"
                };
                let mut map = serializer.serialize_map(Some(3))?;
                map.serialize_entry("kind", kind)?;
                map.serialize_entry("bandPct", band_pct)?;
                map.serialize_entry("policy", policy)?;
                map.end()
            }
            RebalanceRule::Unknown { kind } => {
                let mut map = serializer.serialize_map(Some(1))?;
                map.serialize_entry("kind", kind)?;
                map.end()
            }
        }
    }
}

impl<'de> Deserialize<'de> for RebalanceRule {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        Ok(RebalanceRule::from_value(&value))
    }
}

impl RebalanceRule {
    /// Reads a rule from loose JSON. Anything that is not a well-formed known rule becomes `Unknown` or keeps its
    /// malformed parameters (a NaN band width, a text period) for the engine to refuse.
    pub fn from_value(value: &serde_json::Value) -> RebalanceRule {
        let Some(object) = value.as_object() else {
            return RebalanceRule::Unknown {
                kind: String::from("(없음)"),
            };
        };
        let text = |key: &str| match object.get(key) {
            Some(serde_json::Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
            None => String::from("(없음)"),
        };
        let number = |key: &str| {
            object
                .get(key)
                .and_then(serde_json::Value::as_f64)
                .unwrap_or(f64::NAN)
        };
        match object.get("kind").and_then(serde_json::Value::as_str) {
            Some("none") => RebalanceRule::None,
            Some("calendar") => RebalanceRule::Calendar {
                period: text("period"),
            },
            Some("interval") => RebalanceRule::Interval {
                months: number("months"),
            },
            Some("band") => RebalanceRule::Band {
                band_pct: number("bandPct"),
                policy: text("policy"),
            },
            Some("composite") => RebalanceRule::Composite {
                band_pct: number("bandPct"),
                policy: text("policy"),
            },
            Some(other) => RebalanceRule::Unknown {
                kind: other.to_string(),
            },
            None => RebalanceRule::Unknown {
                kind: String::from("(없음)"),
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Portfolio {
    pub id: String,
    pub name: String,
    /// Percent weights by asset id, summing to 100. Zero-weight entries are ignored.
    #[serde(deserialize_with = "lenient_weights")]
    pub weights: OrderedMap<f64>,
    /// Overrides `BacktestOptions::rebalance` for this portfolio when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rebalance: Option<RebalanceRule>,
    /// Per-asset `minPct` / `maxPct` (CONTRACT section 4, interpretation 12). Kept as loose JSON so a malformed shape
    /// is refused as `invalid_bounds` by the engine instead of failing the whole portfolio parse (`invalid_weights`).
    #[serde(
        default,
        deserialize_with = "keep_value",
        skip_serializing_if = "Option::is_none"
    )]
    pub bounds: Option<serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestOptions {
    pub start: String,
    pub end: String,
    /// `extended` or `actualOnly`.
    pub data_mode: String,
    #[serde(deserialize_with = "lenient_f64")]
    pub initial_usd: f64,
    #[serde(deserialize_with = "lenient_f64")]
    pub monthly_contribution_usd: f64,
    pub rebalance: RebalanceRule,
    pub reinvest_distributions: bool,
    #[serde(deserialize_with = "lenient_f64")]
    pub fee_bps: f64,
    #[serde(deserialize_with = "lenient_f64")]
    pub slippage_bps: f64,
    #[serde(deserialize_with = "lenient_f64")]
    pub tax_rate_pct: f64,
    /// `none` or `fxApplied`.
    pub fx_mode: String,
    pub real: bool,
    /// `target` or `shortfall`. Absent reads as `target`.
    #[serde(
        default = "default_contribution_policy",
        deserialize_with = "lenient_string",
        skip_serializing_if = "is_default_contribution_policy"
    )]
    pub contribution_policy: String,
    /// `simple` or `korea`. Absent reads as `simple`.
    #[serde(
        default = "default_tax_mode",
        deserialize_with = "lenient_string",
        skip_serializing_if = "is_default_tax_mode"
    )]
    pub tax_mode: String,
    /// Annual deduction in KRW; only `korea` uses it. Absent reads as 2,500,000.
    #[serde(
        default = "default_tax_deduction_krw",
        deserialize_with = "lenient_f64",
        skip_serializing_if = "is_default_tax_deduction_krw"
    )]
    pub tax_deduction_krw: f64,
    /// Dividend withholding estimate in percent; only the `korea` estimate uses it. Absent reads as 15.
    #[serde(
        default = "default_dividend_withholding_pct",
        deserialize_with = "lenient_f64",
        skip_serializing_if = "is_default_dividend_withholding_pct"
    )]
    pub dividend_withholding_pct: f64,
}

pub const DEFAULT_TAX_DEDUCTION_KRW: f64 = 2_500_000.0;
pub const DEFAULT_DIVIDEND_WITHHOLDING_PCT: f64 = 15.0;

fn default_contribution_policy() -> String {
    String::from("target")
}
fn default_tax_mode() -> String {
    String::from("simple")
}
fn default_tax_deduction_krw() -> f64 {
    DEFAULT_TAX_DEDUCTION_KRW
}
fn default_dividend_withholding_pct() -> f64 {
    DEFAULT_DIVIDEND_WITHHOLDING_PCT
}
fn is_default_contribution_policy(value: &str) -> bool {
    value == "target"
}
fn is_default_tax_mode(value: &str) -> bool {
    value == "simple"
}
fn is_default_tax_deduction_krw(value: &f64) -> bool {
    *value == DEFAULT_TAX_DEDUCTION_KRW
}
fn is_default_dividend_withholding_pct(value: &f64) -> bool {
    *value == DEFAULT_DIVIDEND_WITHHOLDING_PCT
}

/* ------------------------------------------------------------------ failures */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureReason {
    InvalidDataset,
    InvalidOptions,
    InvalidWeights,
    UnknownAsset,
    InvalidRule,
    InvalidBounds,
    EmptyRange,
    NoActualData,
    NullGap,
    CpiUnavailable,
    TotalLoss,
    NonFiniteResult,
}

impl FailureReason {
    pub fn as_str(self) -> &'static str {
        match self {
            FailureReason::InvalidDataset => "invalid_dataset",
            FailureReason::InvalidOptions => "invalid_options",
            FailureReason::InvalidWeights => "invalid_weights",
            FailureReason::UnknownAsset => "unknown_asset",
            FailureReason::InvalidRule => "invalid_rule",
            FailureReason::InvalidBounds => "invalid_bounds",
            FailureReason::EmptyRange => "empty_range",
            FailureReason::NoActualData => "no_actual_data",
            FailureReason::NullGap => "null_gap",
            FailureReason::CpiUnavailable => "cpi_unavailable",
            FailureReason::TotalLoss => "total_loss",
            FailureReason::NonFiniteResult => "non_finite_result",
        }
    }
}

/// One contiguous run of null inside the analysis range, clipped to that range.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NullGap {
    /// `asset`, `riskFree` or `fx`.
    pub series: String,
    /// Asset id, or `riskFree` / `usdkrw`.
    pub id: String,
    pub start: String,
    pub end: String,
    pub days: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FailureStatus {
    Failure,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OkStatus {
    Ok,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct BacktestFailure {
    pub status: FailureStatus,
    pub portfolio_id: String,
    pub reason: FailureReason,
    /// Korean, ready to display.
    pub message: String,
    /// Non-empty only for `null_gap`.
    pub gaps: Vec<NullGap>,
}

impl BacktestFailure {
    pub fn new(portfolio_id: &str, reason: FailureReason, message: impl Into<String>) -> Self {
        BacktestFailure {
            status: FailureStatus::Failure,
            portfolio_id: portfolio_id.to_string(),
            reason,
            message: message.into(),
            gaps: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WarningCode {
    StartAdjusted,
    EndAdjusted,
    StartBeforeData,
    EndAfterData,
    ActualOnlyStart,
    CpiAfterLatest,
    CpiMissingMonth,
    ZeroCapitalDays,
    BoundsUnused,
    TaxIsEstimate,
}

impl WarningCode {
    pub fn as_str(self) -> &'static str {
        match self {
            WarningCode::StartAdjusted => "start_adjusted",
            WarningCode::EndAdjusted => "end_adjusted",
            WarningCode::StartBeforeData => "start_before_data",
            WarningCode::EndAfterData => "end_after_data",
            WarningCode::ActualOnlyStart => "actual_only_start",
            WarningCode::CpiAfterLatest => "cpi_after_latest",
            WarningCode::CpiMissingMonth => "cpi_missing_month",
            WarningCode::ZeroCapitalDays => "zero_capital_days",
            WarningCode::BoundsUnused => "bounds_unused",
            WarningCode::TaxIsEstimate => "tax_is_estimate",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BacktestWarning {
    pub code: WarningCode,
    /// Korean, ready to display.
    pub message: String,
}

/* ------------------------------------------------------------------ results */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RebalanceTrigger {
    Calendar,
    Interval,
    Band,
    /// composite: month-end band check executed the next trading day.
    CompositeBand,
    /// composite: unconditional full restore on the first trading day of January or July.
    CompositeRestore,
}

/// One executed rebalance. Weights and trades are aligned with `BacktestResult::asset_ids`; money fields are in the
/// result's display units.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct RebalanceEvent {
    pub date: String,
    pub date_index: usize,
    pub trigger: RebalanceTrigger,
    /// Close used for the decision (band and composite_band). `None` for scheduled executions.
    #[serde(deserialize_with = "required_option")]
    pub decision_date: Option<String>,
    pub pre_weights: Vec<f64>,
    pub pre_cash_weight: f64,
    pub post_weights: Vec<f64>,
    pub post_cash_weight: f64,
    /// Signed execution amount per asset. Positive buys, negative sells.
    pub trades: Vec<f64>,
    /// Sum of absolute trades.
    pub turnover: f64,
    pub cost: f64,
    pub tax: f64,
    pub pre_value: f64,
    pub post_value: f64,
    /// `taxMode = korea` only: realised gain of this event in nominal KRW, signed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub realized_gain_krw: Option<f64>,
    /// `taxMode = korea` only: tax of this event in nominal KRW, negative for a refund.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tax_krw: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    /// Calendar-day CAGR of the TWR index.
    pub cagr: f64,
    /// Annualised sample standard deviation; `None` with fewer than two daily returns.
    #[serde(deserialize_with = "required_option")]
    pub volatility: Option<f64>,
    /// Largest peak-to-trough fall of the daily TWR index, as a negative decimal (0 if none).
    pub mdd: f64,
    pub mdd_peak_date: String,
    pub mdd_trough_date: String,
    /// First date back at the peak; `None` when not yet recovered or when there was no drawdown.
    #[serde(deserialize_with = "required_option")]
    pub mdd_recovery_date: Option<String>,
    /// Calendar days from trough to recovery.
    #[serde(deserialize_with = "required_option")]
    pub mdd_recovery_days: Option<i64>,
    #[serde(deserialize_with = "required_option")]
    pub sharpe: Option<f64>,
    #[serde(deserialize_with = "required_option")]
    pub sortino: Option<f64>,
    #[serde(deserialize_with = "required_option")]
    pub calmar: Option<f64>,
    /// XIRR over the external cash flows, actual/365.
    #[serde(deserialize_with = "required_option")]
    pub mwr: Option<f64>,
    pub twr_end: f64,
    pub longest_losing_months: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PeriodReturn {
    /// `YYYY` or `YYYY-MM`.
    pub period: String,
    #[serde(rename = "return")]
    pub ret: f64,
    /// True when the period does not cover a whole calendar period of returns.
    pub partial: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RollingSeries {
    /// Window length in trading days (756 or 1260).
    pub window: usize,
    /// Month-end sample dates.
    pub dates: Vec<String>,
    pub cagr: Vec<f64>,
    pub volatility: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct Rolling {
    pub three_year: RollingSeries,
    pub five_year: RollingSeries,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct CorrelationMatrix {
    pub asset_ids: Vec<String>,
    /// Number of monthly observations used.
    pub months: usize,
    /// `None` where a series has zero variance or there are fewer than two months.
    pub matrix: Vec<Vec<Option<f64>>>,
}

/// `ReliabilitySegment` as it is read: serde cannot reject unknown fields next to `flatten`, so the reader names every
/// field of the flattened `Segment` itself.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StrictReliabilitySegment {
    start: String,
    end: String,
    level: DataLevel,
    #[serde(default)]
    source_id: Option<String>,
    #[serde(default)]
    source_label: Option<String>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    stale_days: Option<serde_json::Number>,
    asset_id: String,
    days: usize,
    used_start: String,
    used_end: String,
}

impl TryFrom<StrictReliabilitySegment> for ReliabilitySegment {
    type Error = String;
    fn try_from(raw: StrictReliabilitySegment) -> Result<Self, String> {
        Ok(ReliabilitySegment {
            segment: Segment {
                start: raw.start,
                end: raw.end,
                level: raw.level,
                source_id: raw.source_id,
                source_label: raw.source_label,
                note: raw.note,
                stale_days: raw.stale_days,
            },
            asset_id: raw.asset_id,
            days: raw.days,
            used_start: raw.used_start,
            used_end: raw.used_end,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "StrictReliabilitySegment")]
pub struct ReliabilitySegment {
    #[serde(flatten)]
    pub segment: Segment,
    pub asset_id: String,
    /// Return days of this segment inside the analysis range.
    pub days: usize,
    pub used_start: String,
    pub used_end: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct Reliability {
    /// Share of (asset level days x target weight), summing to 1. Keys are the five data levels.
    pub by_level: OrderedMap<f64>,
    pub segments: Vec<ReliabilitySegment>,
}

/// One calendar year of the `korea` tax estimate (CONTRACT section 4, interpretation 15). The `fifo*` fields are
/// reference values added by the FIFO step; they are absent, never zero, until it exists.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct TaxYear {
    pub year: i32,
    pub realized_gain_krw: f64,
    pub taxable_krw: f64,
    pub tax_krw: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fifo_realized_gain_krw: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fifo_tax_krw: Option<f64>,
    pub dividend_krw: f64,
    pub withholding_krw: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct TaxTotal {
    pub tax_krw: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fifo_tax_krw: Option<f64>,
    pub withholding_krw: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct UnrealizedGain {
    pub moving_average: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fifo: Option<f64>,
}

/// The `korea` estimate. Always an estimate: the screen must say so.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct TaxEstimate {
    pub estimate: bool,
    pub rate_pct: f64,
    pub deduction_krw: f64,
    pub withholding_pct: f64,
    pub by_year: Vec<TaxYear>,
    pub total: TaxTotal,
    pub unrealized_gain_krw: UnrealizedGain,
    /// True when a negative distribution clipped the moving-average basis or the FIFO lot costs at zero (14.2).
    pub basis_clipped: bool,
}

/// A completed backtest. Money is in the display units of CONTRACT section 4 (해석 확정 1): USD, or USD at the
/// start-date FX rate with `fxApplied`, further deflated to start-date prices with `real`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct BacktestResult {
    pub status: OkStatus,
    pub portfolio_id: String,
    pub portfolio_name: String,
    pub start: String,
    pub end: String,
    /// The rule actually used, after the per-portfolio override.
    pub rebalance_rule: RebalanceRule,
    /// Held assets, in the order every per-asset array uses.
    pub asset_ids: Vec<String>,
    pub target_weights: Vec<f64>,

    pub dates: Vec<String>,
    pub value: Vec<f64>,
    /// TWR index; `twr[0] = 1/(1+c)`.
    pub twr: Vec<f64>,
    pub drawdown: Vec<f64>,
    pub daily_returns: Vec<f64>,
    /// Row-major daily end-of-day weights: `weights[d * asset_ids.len() + a]`.
    pub weights: Vec<f64>,
    pub cash_weight: Vec<f64>,

    pub rebalances: Vec<RebalanceEvent>,
    pub trade_count: usize,
    pub total_cost: f64,
    pub total_tax: f64,
    pub invested: f64,
    pub final_value: f64,

    pub metrics: Metrics,
    pub annual_returns: Vec<PeriodReturn>,
    pub monthly_returns: Vec<PeriodReturn>,
    pub rolling: Rolling,
    pub contribution_usd: OrderedMap<f64>,
    pub contribution_cash: f64,
    pub correlation: CorrelationMatrix,
    pub reliability: Reliability,
    pub warnings: Vec<BacktestWarning>,
    /// `taxMode = korea` only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tax_estimate: Option<TaxEstimate>,
}

/// The per-day series of a result, as named in its JSON: the one list. The wasm layer sends exactly these as typed
/// arrays and `ResultMeta` leaves exactly these (and `dates`) out; the TypeScript side asks the wasm module for the
/// list instead of keeping its own (`tests/result_meta.rs` ties the list to the result's fields).
pub const DAILY_SERIES: [&str; 6] = [
    "value",
    "twr",
    "drawdown",
    "dailyReturns",
    "weights",
    "cashWeight",
];

impl BacktestResult {
    /// One per-day series by its JSON name (see [`DAILY_SERIES`]); `weights` is row-major, `dates * assets` values.
    pub fn daily_series(&self, key: &str) -> Option<&[f64]> {
        match key {
            "value" => Some(&self.value),
            "twr" => Some(&self.twr),
            "drawdown" => Some(&self.drawdown),
            "dailyReturns" => Some(&self.daily_returns),
            "weights" => Some(&self.weights),
            "cashWeight" => Some(&self.cash_weight),
            _ => None,
        }
    }
}

/// Everything in a [`BacktestResult`] except the `dates` and the six per-day series. The wasm layer serialises this
/// as JSON and hands the series over as typed arrays, so a long run never goes through JSON text. Field names and
/// order match `BacktestResult`; `tests/result_meta.rs` fails when the two drift apart.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultMeta<'a> {
    pub status: OkStatus,
    pub portfolio_id: &'a str,
    pub portfolio_name: &'a str,
    pub start: &'a str,
    pub end: &'a str,
    pub rebalance_rule: &'a RebalanceRule,
    pub asset_ids: &'a [String],
    pub target_weights: &'a [f64],
    pub rebalances: &'a [RebalanceEvent],
    pub trade_count: usize,
    pub total_cost: f64,
    pub total_tax: f64,
    pub invested: f64,
    pub final_value: f64,
    pub metrics: &'a Metrics,
    pub annual_returns: &'a [PeriodReturn],
    pub monthly_returns: &'a [PeriodReturn],
    pub rolling: &'a Rolling,
    pub contribution_usd: &'a OrderedMap<f64>,
    pub contribution_cash: f64,
    pub correlation: &'a CorrelationMatrix,
    pub reliability: &'a Reliability,
    pub warnings: &'a [BacktestWarning],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tax_estimate: &'a Option<TaxEstimate>,
}

impl BacktestResult {
    /// The result without `dates` and the per-day series (see [`ResultMeta`]).
    pub fn meta(&self) -> ResultMeta<'_> {
        ResultMeta {
            status: self.status,
            portfolio_id: &self.portfolio_id,
            portfolio_name: &self.portfolio_name,
            start: &self.start,
            end: &self.end,
            rebalance_rule: &self.rebalance_rule,
            asset_ids: &self.asset_ids,
            target_weights: &self.target_weights,
            rebalances: &self.rebalances,
            trade_count: self.trade_count,
            total_cost: self.total_cost,
            total_tax: self.total_tax,
            invested: self.invested,
            final_value: self.final_value,
            metrics: &self.metrics,
            annual_returns: &self.annual_returns,
            monthly_returns: &self.monthly_returns,
            rolling: &self.rolling,
            contribution_usd: &self.contribution_usd,
            contribution_cash: self.contribution_cash,
            correlation: &self.correlation,
            reliability: &self.reliability,
            warnings: &self.warnings,
            tax_estimate: &self.tax_estimate,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum BacktestOutcome {
    Ok(Box<BacktestResult>),
    Failure(BacktestFailure),
}

/// JSON equality where a number is its value: `5` and `5.0` are the same (a JavaScript round trip writes `5.0` as `5`).
fn same_json(a: &serde_json::Value, b: &serde_json::Value) -> bool {
    use serde_json::Value;
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same_json(p, q))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).is_some_and(|w| same_json(v, w)))
        }
        _ => a == b,
    }
}

impl BacktestOutcome {
    /// Reads an outcome written by another producer (the wasm layer's assembly in the browser tests) as strictly as
    /// the types allow: a field that is missing, a field that is not in the types, or a `rebalanceRule` with a part the
    /// rule does not have is an error that names where; so is a per-day series whose length does not fit the dates.
    /// Nothing is defaulted except the fields the engine itself omits when they are absent: `realizedGainKrw`, `taxKrw`,
    /// `taxEstimate`, the `fifo*` fields and the optional metadata of a reliability segment (`sourceId`, `sourceLabel`,
    /// `note`, `staleDays`). The first four are caught by the comparison (it requires them in a `korea` record); the
    /// segment metadata is in no comparison record, so a producer that drops it is not noticed (CONTRACT 해석 확정 19.5).
    pub fn from_value(value: &serde_json::Value) -> Result<BacktestOutcome, String> {
        match value.get("status").and_then(serde_json::Value::as_str) {
            Some("ok") => {
                let result: BacktestResult =
                    serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
                // `RebalanceRule` reads loosely (an unknown rule must reach the engine as `invalid_rule`), so here
                // it must write back exactly what it was read from.
                let written =
                    serde_json::to_value(&result.rebalance_rule).map_err(|e| e.to_string())?;
                if !value
                    .get("rebalanceRule")
                    .is_some_and(|raw| same_json(raw, &written))
                {
                    return Err(format!(
                        "rebalanceRule is not a well-formed rule: {}",
                        value
                            .get("rebalanceRule")
                            .map_or(String::from("(없음)"), ToString::to_string)
                    ));
                }
                let days = result.dates.len();
                let assets = result.asset_ids.len();
                let series = [
                    ("value", result.value.len(), days),
                    ("twr", result.twr.len(), days),
                    ("drawdown", result.drawdown.len(), days),
                    ("dailyReturns", result.daily_returns.len(), days),
                    ("cashWeight", result.cash_weight.len(), days),
                    ("weights", result.weights.len(), days * assets),
                ];
                if let Some((name, got, want)) = series.iter().find(|(_, got, want)| got != want) {
                    return Err(format!("{name} has {got} values, expected {want}"));
                }
                // The per-day series reach a browser as typed arrays separate from the metadata, so a swapped or
                // misrouted series has the right length. Each one is tied to a number of the metadata that the
                // comparison does check.
                let near = |a: f64, b: f64| (a - b).abs() <= 1e-12 * a.abs().max(b.abs()).max(1.0);
                if let (Some(last_twr), Some(last_value)) = (result.twr.last(), result.value.last())
                {
                    if !near(*last_twr, result.metrics.twr_end) {
                        return Err(String::from("twr does not end at metrics.twrEnd"));
                    }
                    if !near(*last_value, result.final_value) {
                        return Err(String::from("value does not end at finalValue"));
                    }
                }
                let deepest = result.drawdown.iter().copied().fold(0.0_f64, f64::min);
                if !near(deepest, result.metrics.mdd) {
                    return Err(String::from("drawdown does not reach metrics.mdd"));
                }
                if assets > 0 {
                    for (day, row) in result.weights.chunks(assets).enumerate() {
                        let total: f64 = row.iter().sum::<f64>() + result.cash_weight[day];
                        if (total - 1.0).abs() > 1e-9 {
                            return Err(format!(
                                "weights and cashWeight of day {day} sum to {total}, not 1"
                            ));
                        }
                    }
                }
                Ok(BacktestOutcome::Ok(Box::new(result)))
            }
            Some("failure") => serde_json::from_value(value.clone())
                .map(BacktestOutcome::Failure)
                .map_err(|e| e.to_string()),
            other => Err(format!(
                "status must be \"ok\" or \"failure\", got {other:?}"
            )),
        }
    }

    pub fn ok(&self) -> Option<&BacktestResult> {
        match self {
            BacktestOutcome::Ok(result) => Some(result),
            BacktestOutcome::Failure(_) => None,
        }
    }

    pub fn failure(&self) -> Option<&BacktestFailure> {
        match self {
            BacktestOutcome::Ok(_) => None,
            BacktestOutcome::Failure(failure) => Some(failure),
        }
    }

    pub fn is_ok(&self) -> bool {
        matches!(self, BacktestOutcome::Ok(_))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareResult {
    /// The common start and end, or the requested dates when no common range exists.
    pub start: String,
    pub end: String,
    /// Successful runs, in input order. All share `start`, `end` and `dates`.
    pub results: Vec<BacktestResult>,
    /// Refused portfolios, in input order. A refusal never affects the other portfolios' numbers.
    pub failures: Vec<BacktestFailure>,
    /// Warnings across the comparison, de-duplicated.
    pub warnings: Vec<BacktestWarning>,
}
