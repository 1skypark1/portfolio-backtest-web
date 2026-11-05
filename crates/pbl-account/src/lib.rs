//! Account-side pure logic (docs/CONTRACT.md section 8): JCS and hashing, observations, plan sizing (P5-P10), plan and
//! order state machines, reconcile rules (R3-R7, L8), event types, halt/resume rules and the admin protocol.
//!
//! Nothing here touches the network, files or a clock. Time arrives as an argument ([`time::Millis`]), randomness as
//! bytes ([`ids`]), and every amount is an integer: money is [`money::Decimal`] (a count of 1e-6 units), quantities are
//! whole shares, weights are basis points. No `f64` takes part in a money decision (section 8.3). The shared band
//! decision of `pbl-core` works on `f64` fractions, so it is not called here; the integer band decision in [`plan`] is
//! checked against it in the tests instead.
//!
//! # Logging
//! The derived `Debug` of the data types here (`Snapshot`, `Plan`, `Leg`, `Outcome`, `PlanInput`, `Event`, `HaltRecord`,
//! `Decimal`) prints account data. Section 8.2 allows only codes, event numbers and hash prefixes
//! ([`canon::prefix8`]) in a log line, so log those, never `{:?}` of these. Error types (`PlanError`, `EventError`,
//! `FrameError`, `ResumeRefusal`) carry no data except order ids in `ResumeRefusal::UnackedOrders`, which is for the
//! owner's terminal.
#![forbid(unsafe_code)]

pub mod admin;
pub mod canon;
pub mod code;
pub mod config;
pub mod event;
pub mod halt;
pub mod ids;
pub mod money;
pub mod order;
pub mod plan;
pub mod plan_state;
pub mod reconcile;
pub mod snapshot;
pub mod target;
pub mod time;
