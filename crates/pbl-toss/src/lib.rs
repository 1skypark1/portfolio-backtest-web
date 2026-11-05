//! Read-only Toss client (docs/CONTRACT.md section 8, M6 S4).
//!
//! What lives here:
//! - token issue/refresh under an exclusive file lock (`token`, `client`): one issuer only, because a new token invalidates the old one;
//! - per-group client-side rate limits (`limiter`) that honour 429 `Retry-After`;
//! - read-error classification (`error`) that keeps only the status, the code and the request id;
//! - secret redaction (`secret`) and a host allow-list (`host`);
//! - tolerant response types (`dto`): unknown enum values and unknown fields are accepted.
//!
//! What does not live here: any order, amend or cancel path. The only non-GET request is the token POST.
//! This crate shares no code with `pbl-toss-fake`.

mod client;
mod clock;
mod dto;
mod error;
mod host;
mod limiter;
mod secret;
mod token;

pub use client::{
    AccountSeq, CandlesQuery, OrdersQuery, QueryStatus, ReadApi, Reply, ResponseMeta,
    SingleIssuerConfirmed, TossClient, TransactionsQuery,
};
pub use clock::{Clock, ManualClock, SystemClock};
pub use dto::*;
pub use error::{ErrorClass, ReadError, TransportKind, classify_http_error};
pub use host::{Config, ConfigError, HostPolicy};
pub use limiter::{RateGroup, RateLimiter};
pub use secret::{ClientCredentials, Secret};
pub use token::{TokenLock, TokenLockError};
