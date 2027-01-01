//! Portfolio backtest engine, written from docs/CONTRACT.md sections 2-4; [`forecast`] follows section 10.
//!
//! * [`PreparedDataset`] validates a dataset once (CONTRACT "데이터셋 검사") and is read-only afterwards, so one instance
//!   serves any number of runs.
//! * [`run_backtest`] and [`compare_backtests`] never return a partial result: a refusal is a [`BacktestFailure`] with a
//!   [`FailureReason`] and a Korean message.
//! * Time series are plain `Vec<f64>` (see the accessors on [`BacktestResult`]); everything also serialises with serde
//!   under the camelCase names of the former TypeScript engine.
//!
//! No `unsafe`, no panics on bad input, no clock and no time zone: dates are strings and UTC day numbers.
#![forbid(unsafe_code)]

pub mod calendar;
pub mod dataset;
pub mod engine;
pub mod forecast;
pub mod metrics;
pub mod rebalance;
pub mod simulate;
pub mod tax_estimate;
pub mod tax_korea;
pub mod types;

pub use dataset::{DatasetError, PreparedDataset};
pub use engine::{
    ExploreJob, ExploreSummary, ExploreSummaryMetrics, compare_backtests, evaluate_summaries,
    evaluate_summary, run_backtest,
};
pub use forecast::{
    ForecastOutcome, SearchCache, SearchShardOutcome, SearchShardResult, SearchSides,
    finish_search_shards, run_forecast, run_forecast_cached, run_search_shard,
};
pub use types::*;
