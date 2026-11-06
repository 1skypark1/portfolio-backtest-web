//! The owner CLI: a thin layer over the admin socket. It parses a command, sends one request to the gateway and prints
//! what came back. Calculation and judgement stay in `pbl-account` and the gateway (docs/CONTRACT.md section 8.2).

pub mod args;
pub mod client;
pub mod local;
pub mod render;
pub mod run;
