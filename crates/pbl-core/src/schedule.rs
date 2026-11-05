//! Which days a date-based rebalance rule acts on (docs/CONTRACT.md section 4, "달력 리밸런싱" and "composite").
//!
//! The caller reads the calendar facts (is this the last trading day of its month, which month is it) from its own
//! calendar, a dataset or a broker's, and these functions only combine them.

/// A `calendar` rule acts on the last trading day of a month whose number is a multiple of `step` (monthly 1,
/// quarterly 3, semiannual 6, annual 12).
pub fn calendar_due(is_last_of_month: bool, month_number: i64, step: i64) -> bool {
    is_last_of_month && month_number % step == 0
}

/// An `interval` rule acts on the last trading day of every `every`-th month counted from the start month
/// (`month_index` and `start_month_index` are month counts on one scale).
pub fn interval_due(
    is_last_of_month: bool,
    month_index: i64,
    start_month_index: i64,
    every: i64,
) -> bool {
    is_last_of_month && (month_index - start_month_index) % every == 0
}

/// A `composite` rule checks the band on the last trading day of every month.
pub fn composite_check_due(is_last_of_month: bool) -> bool {
    is_last_of_month
}

/// A `composite` rule restores the whole portfolio on the first trading day of January and July.
pub fn composite_restore_due(is_first_of_month: bool, month_number: i64) -> bool {
    is_first_of_month && (month_number == 1 || month_number == 7)
}
