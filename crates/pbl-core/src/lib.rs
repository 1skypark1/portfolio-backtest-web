//! Rules shared by the backtest engine and the live-account side (docs/ROADMAP.md, "Rust 배치"; docs/decisions.md,
//! "M6 S1").
//!
//! Each rule is a pure function of numbers: no dataset, no calendar of its own, no clock, no I/O. The backtest and a
//! real account differ in where the numbers come from (a dataset row or a broker quote), not in what they mean, so the
//! meaning lives here once (docs/CONTRACT.md section 4):
//!
//! * [`band`]: when an asset counts as outside its band or limits.
//! * [`schedule`]: which days a calendar, interval or composite rule acts on.
//! * [`target`]: the weights a rebalance lands on and the amounts that have to move to get there.
//! * [`contribution`]: where a contribution goes under the `shortfall` policy.
//!
//! The arithmetic is moved from `pbl-engine` as it was, expression by expression, so the engine's output does not
//! change by a bit. Cost and tax are not here: the equation that solves the post-trade value with them (and the Korean
//! tax state) belongs to the simulation, because a real account gets its fills and taxes from the broker.
//!
//! Preconditions the engine guarantees before it calls in, and a live-account caller must guarantee too (nothing here
//! checks them, and a violation gives NaN or a panic, not an error): slices aligned in length (target, holdings, bounds,
//! weights), every target positive (drop zero-weight assets first), and a portfolio total above zero. With a zero total
//! `is_breached` is quietly false and `moves_nothing` quietly true.
#![forbid(unsafe_code)]

pub mod band;
pub mod contribution;
pub mod schedule;
pub mod target;
