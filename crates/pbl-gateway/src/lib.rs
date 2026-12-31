//! The gateway service: reconcile, plans, read API, sessions, admin socket (docs/CONTRACT.md section 8, M6 S8).
//!
//! # Logging
//! `pbl-account` types print account data in `Debug`; nothing here logs them. A log line carries a code, an event number or
//! a hash prefix ([`pbl_account::canon::prefix8`]). A start refusal may also identify a configured field by a
//! fixed name alongside its reason code (section 8.2).
#![forbid(unsafe_code)]

pub mod admin;
pub mod api;
pub mod authn;
pub mod broker;
pub mod clock;
pub mod core;
pub mod engine;
pub mod held_halts;
pub mod http;
pub mod judgment;
pub mod keys;
pub mod launchd;
pub mod life_plan;
pub mod nytime;
pub mod ops;
pub mod push;
pub mod reading;
pub mod run;
pub mod schedule;
pub mod session;
pub mod settings;
pub mod shadow;
pub mod shape;
pub mod view;

/// One log line: a code or an event number, never account data (section 8.2).
pub fn logline(msg: &str) {
    eprintln!("pbl-gateway: {msg}");
}
