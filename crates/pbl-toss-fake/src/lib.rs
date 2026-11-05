//! Fake Toss server for tests (docs/CONTRACT.md section 8, M6 S5).
//!
//! Serves the read endpoints M6 uses, from a mutable synthetic world, on 127.0.0.1 only. Response shapes follow
//! `docs/m6/toss-shape.json` and the field names measured in `docs/m5/results.md`; every value is invented. It shares no
//! code with `pbl-toss`: the two are written from the same description so that each checks the other.
//!
//! ```text
//! let server = pbl_toss_fake::start(Scenario::baseline()).await;   // 127.0.0.1:<port>
//! let ctl = server.control();                                      // inject, observe
//! ```
//!
//! * [`Scenario`] / [`Toggles`]: starting world and assumption toggles (A1, A5, A6, A9, A10, A13, A17).
//! * [`Control`]: change the world while the gateway runs (orders, fills, quotes, splits, clock), add [`Fault`]s,
//!   register hooks that run between two reads, and read the counters (`token_issues`, `post_order_count`, request log).
//! * [`scenarios`]: the M6 read scenarios F1 to F13, F26 and F27 as ready-made worlds and stage helpers.
//!
//! Order creation is not implemented (M7). `POST /api/v1/orders` answers 501 and is counted, so an M6 gateway test can
//! assert the count stays 0.

mod control;
mod dec;
mod model;
mod routes;
pub mod scenarios;
mod server;
pub mod timeutil;

pub use control::Control;
pub use dec::Dec;
pub use model::*;
pub use server::{Server, start};
