//! Error, halt, block, defer and reject codes (section 8.14).

use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;

/// What a code does when it is raised.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    /// Global, survives restarts, lifted only by `pbl resume` on the Mac.
    Halt,
    /// Blocks this plan only; looked at again on the next check.
    Block,
    /// Transient; reads retry on their own.
    Defer,
    /// Refuses one request from the app; no state changes.
    Reject,
    /// The gateway does not start.
    NoStart,
    /// Shown, nothing else.
    Display,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Stage {
    M6,
    M7,
}

macro_rules! codes {
    ($( $v:ident = $s:literal, $k:ident, $st:ident; )*) => {
        #[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Serialize, Deserialize)]
        pub enum Code { $( #[serde(rename = $s)] $v, )* }
        impl Code {
            pub const ALL: &'static [Code] = &[ $( Code::$v, )* ];
            pub fn as_str(self) -> &'static str { match self { $( Code::$v => $s, )* } }
            /// The kind in the stage the gateway runs in now. Codes whose kind changes with the stage use [`Code::kind_in`].
            pub fn kind(self) -> Kind { self.kind_in(Stage::M6) }
            pub fn stage(self) -> Stage { match self { $( Code::$v => Stage::$st, )* } }
            fn base_kind(self) -> Kind { match self { $( Code::$v => Kind::$k, )* } }
        }
        impl FromStr for Code {
            type Err = UnknownCode;
            fn from_str(s: &str) -> Result<Self, UnknownCode> {
                match s { $( $s => Ok(Code::$v), )* _ => Err(UnknownCode) }
            }
        }
    };
}

codes! {
    OwnerHalt = "OWNER_HALT", Halt, M6;
    IpNotAllowed = "IP_NOT_ALLOWED", Halt, M6;
    AuthInvalid = "AUTH_INVALID", Halt, M6;
    ClockSkew = "CLOCK_SKEW", Halt, M6;
    LedgerChainBroken = "LEDGER_CHAIN_BROKEN", Halt, M6;
    LedgerAnchorMismatch = "LEDGER_ANCHOR_MISMATCH", Halt, M6;
    LedgerWriteFailed = "LEDGER_WRITE_FAILED", Halt, M6;
    ReconcileMismatch = "RECONCILE_MISMATCH", Halt, M6;
    UnknownOrder = "UNKNOWN_ORDER", Halt, M6;
    PositionUnexplained = "POSITION_UNEXPLAINED", Block, M6;
    PlanInvariant = "PLAN_INVARIANT", Halt, M6;
    UnclassifiedResponse = "UNCLASSIFIED_RESPONSE", Defer, M6;
    OrderUnknown = "ORDER_UNKNOWN", Halt, M7;
    BuyRejected = "BUY_REJECTED", Halt, M7;
    PlanPartial = "PLAN_PARTIAL", Halt, M7;
    IdempotencyConflict = "IDEMPOTENCY_CONFLICT", Halt, M7;
    MarketClosed = "MARKET_CLOSED", Block, M6;
    PastCutoff = "PAST_CUTOFF", Block, M6;
    StaleQuote = "STALE_QUOTE", Block, M6;
    SnapshotInconsistent = "SNAPSHOT_INCONSISTENT", Block, M6;
    OpenOrdersPresent = "OPEN_ORDERS_PRESENT", Block, M6;
    ReconcileStale = "RECONCILE_STALE", Block, M6;
    TargetPending = "TARGET_PENDING", Display, M6;
    CapExceeded = "CAP_EXCEEDED", Display, M6;
    NotAllowlisted = "NOT_ALLOWLISTED", Block, M7;
    SnapshotDrift = "SNAPSHOT_DRIFT", Block, M7;
    RateLimited = "RATE_LIMITED", Defer, M6;
    BrokerUnavailable = "BROKER_UNAVAILABLE", Defer, M6;
    SessionRequired = "SESSION_REQUIRED", Reject, M6;
    UvRequired = "UV_REQUIRED", Reject, M6;
    OriginMismatch = "ORIGIN_MISMATCH", Reject, M6;
    CredentialRevoked = "CREDENTIAL_REVOKED", Reject, M6;
    EnrollCodeInvalid = "ENROLL_CODE_INVALID", Reject, M6;
    ApprovalExpired = "APPROVAL_EXPIRED", Reject, M7;
    ApprovalReplayed = "APPROVAL_REPLAYED", Reject, M7;
    PlanNotApprovable = "PLAN_NOT_APPROVABLE", Reject, M7;
    ConfigInvalid = "CONFIG_INVALID", NoStart, M6;
    LedgerMissing = "LEDGER_MISSING", NoStart, M6;
    TokenLockHeld = "TOKEN_LOCK_HELD", NoStart, M6;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnknownCode;

impl Code {
    /// `POSITION_UNEXPLAINED` blocks in M6 and halts in M7; `CAP_EXCEEDED` is shown in M6 and blocks in M7;
    /// `UNCLASSIFIED_RESPONSE` defers a read in M6 and halts an order in M7.
    pub fn kind_in(self, stage: Stage) -> Kind {
        match (self, stage) {
            (Code::PositionUnexplained, Stage::M7) => Kind::Halt,
            (Code::CapExceeded, Stage::M7) => Kind::Block,
            (Code::UnclassifiedResponse, Stage::M7) => Kind::Halt,
            _ => self.base_kind(),
        }
    }

    /// Reads stop too (H3).
    pub fn stops_reads(self) -> bool {
        matches!(self, Code::IpNotAllowed | Code::AuthInvalid)
    }

    /// Codes that put the account in the halted state when raised in `stage`.
    pub fn halts(self, stage: Stage) -> bool {
        self.kind_in(stage) == Kind::Halt
    }
}

impl fmt::Display for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strings_roundtrip_and_are_unique() {
        let mut seen = std::collections::BTreeSet::new();
        for c in Code::ALL {
            assert_eq!(c.as_str().parse::<Code>(), Ok(*c));
            assert!(seen.insert(c.as_str()));
            assert_eq!(
                serde_json::to_string(c).unwrap(),
                format!("\"{}\"", c.as_str())
            );
        }
        assert_eq!(seen.len(), 39);
        assert!("NOPE".parse::<Code>().is_err());
    }

    #[test]
    fn stage_dependent_kinds() {
        assert_eq!(Code::PositionUnexplained.kind_in(Stage::M6), Kind::Block);
        assert_eq!(Code::PositionUnexplained.kind_in(Stage::M7), Kind::Halt);
        assert_eq!(Code::CapExceeded.kind_in(Stage::M6), Kind::Display);
        assert_eq!(Code::CapExceeded.kind_in(Stage::M7), Kind::Block);
        assert_eq!(Code::UnclassifiedResponse.kind_in(Stage::M7), Kind::Halt);
        assert_eq!(Code::ReconcileMismatch.kind(), Kind::Halt);
        assert!(
            Code::IpNotAllowed.stops_reads()
                && Code::AuthInvalid.stops_reads()
                && !Code::ClockSkew.stops_reads()
        );
    }
}
