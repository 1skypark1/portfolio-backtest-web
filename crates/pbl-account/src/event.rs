//! Ledger event types (L10) and their conversion to and from `(kind, v, JCS payload)`.
//!
//! The ledger stores only those three parts and does not know the schema; this module is the schema. `from_parts`
//! refuses a payload whose bytes are not the canonical JCS form of what they parse to, so a payload that was edited by
//! hand (even with the chain rebuilt) does not read as valid.

use crate::canon::{self, CanonError};
use crate::code::Code;
use crate::config::Config;
use crate::money::Decimal;
use crate::order::{OrderState, Origin};
use crate::plan::Plan;
use crate::plan_state::PlanState;
use crate::snapshot::{Side, Snapshot};
use crate::target::Target;
use crate::time::{Millis, TradingDate};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The version of every payload except the `RECONCILE` below.
pub const CURRENT_VERSION: u16 = 1;

/// A `RECONCILE` with `unrecordedFills` (section 8.3: a new field raises the version of its kind). Without the field it is still
/// written as version 1.
pub const RECONCILE_WITH_FILLS_VERSION: u16 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HaltBy {
    OwnerPhone,
    OwnerMac,
    System,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PositionRow {
    pub symbol: String,
    pub delta_qty: i64,
    /// Net fill quantity of every order seen in between (signed by side).
    pub explained_qty: i64,
    /// The orders whose fills make up `explainedQty` (section 8.3), ascending.
    pub explained_by: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Genesis {
    pub recovered: bool,
    /// The last New York trading day at or before the creation time (L8), computed by the caller from the calendar.
    pub creation_trading_date: TradingDate,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetProposed {
    pub target: Target,
    pub target_hash: String,
    pub effective_at: Millis,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetRef {
    pub target_hash: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SnapshotEvent {
    pub snapshot_hash: String,
    pub snapshot: Snapshot,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReconcileEvent {
    pub snapshot_hash: String,
    pub ok: bool,
    pub codes: Vec<Code>,
    pub positions: Vec<PositionRow>,
    pub cash_delta_usd: Decimal,
    /// `orderId → filled quantity`: the fills on the order lists that differ from the last ones the ledger knew, and that no order
    /// event of the same decision records (R5). They are of an order of a `RECONCILE_MISMATCH` (also when the lists go back to the
    /// fill of its order event), or of a candidate (R4), which the ledger does not hold and which is named at every reconcile. The
    /// first reconcile, when it has targets (L8), does not compare with the ledger: it names every listed order that it writes no
    /// `EXTERNAL_ORDER` for, also one already recorded. The next baseline takes these fills. Left out when there are none, so that a
    /// gateway from before this field still reads every other `RECONCILE`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub unrecorded_fills: BTreeMap<String, u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckEvent {
    pub codes: Vec<Code>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_hash: Option<String>,
    /// The forced test plan of the shadow run (section 8.11): a full restore computed even without a breach.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forced_plan_hash: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanProposed {
    pub plan: Plan,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanStateEvent {
    pub plan_id: String,
    pub state: PlanState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<Code>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OrderObserved {
    pub order_id: String,
    pub origin: Origin,
    pub symbol: String,
    pub side: Side,
    pub qty: u64,
    pub filled_qty: u64,
    pub state: OrderState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avg_fill_price_usd: Option<Decimal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leg_no: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FillObserved {
    pub order_id: String,
    pub filled_qty: u64,
    pub avg_price_usd: Decimal,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fee_usd: Option<Decimal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settlement_date: Option<TradingDate>,
    pub observed_at: Millis,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff_vs_ref_bp: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff_vs_close_bp: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManualMatched {
    pub order_id: String,
    pub plan_id: String,
    pub leg_no: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExternalOrder {
    pub order_id: String,
    pub symbol: String,
    pub side: Side,
    pub qty: u64,
    pub filled_qty: u64,
    pub state: OrderState,
    pub ordered_at: Millis,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Halt {
    pub codes: Vec<Code>,
    pub by: HaltBy,
    /// Orders that each need a per-order `ORDER_ACK` before a resume (L8, `RECONCILE_MISMATCH`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order_ids: Option<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Resume {
    pub codes: Vec<Code>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PositionAck {
    /// Older ledgers only: the latest observation at the time of the ack. Not written any more and not read by the fold (R5): what
    /// the owner accepted is what the `RECONCILE`s before this event reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot_hash: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OrderAck {
    pub order_id: String,
    pub code: Code,
    pub halt_seq: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialRef {
    pub credential_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionsRevoked {}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NotifySent {
    pub k: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ErrorEvent {
    pub code: Code,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfigSet {
    pub config: Config,
}

/// An event kind that exists from M7 on. Its payload is kept as parsed JSON until that stage defines it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reserved {
    pub kind: String,
    pub payload: serde_json::Value,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Event {
    Genesis(Genesis),
    ConfigSet(ConfigSet),
    TargetProposed(TargetProposed),
    TargetEffective(TargetRef),
    TargetCanceled(TargetRef),
    Snapshot(Box<SnapshotEvent>),
    Reconcile(ReconcileEvent),
    Check(CheckEvent),
    PlanProposed(Box<PlanProposed>),
    PlanState(PlanStateEvent),
    OrderObserved(OrderObserved),
    FillObserved(FillObserved),
    ManualMatched(ManualMatched),
    ExternalOrder(ExternalOrder),
    Halt(Halt),
    Resume(Resume),
    PositionAck(PositionAck),
    OrderAck(OrderAck),
    PasskeyEnrolled(CredentialRef),
    PasskeyRevoked(CredentialRef),
    SessionsRevoked(SessionsRevoked),
    NotifySent(NotifySent),
    Error(ErrorEvent),
    Reserved(Reserved),
}

/// Kinds of M7, reserved so a ledger written later still reads (L10).
pub const RESERVED_KINDS: [&str; 6] = [
    "APPROVAL_CHALLENGE",
    "APPROVAL_ACCEPTED",
    "APPROVAL_REJECTED",
    "ORDER_INTENDED",
    "ORDER_RESPONSE",
    "ORDER_RESOLVED",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EventError {
    UnknownKind(String),
    UnsupportedVersion {
        kind: String,
        v: u16,
    },
    /// The payload does not parse as this kind. No parser text is kept: it can quote the offending values.
    Payload,
    NotCanonical,
    Canon(CanonError),
}

impl From<CanonError> for EventError {
    fn from(e: CanonError) -> Self {
        EventError::Canon(e)
    }
}

fn parse<T: DeserializeOwned + Serialize>(bytes: &[u8]) -> Result<T, EventError> {
    let v: T = serde_json::from_slice(bytes).map_err(|_| EventError::Payload)?;
    if canon::jcs(&v)? != bytes {
        return Err(EventError::NotCanonical);
    }
    Ok(v)
}

fn parse_unchecked_canon<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, EventError> {
    serde_json::from_slice(bytes).map_err(|_| EventError::Payload)
}

macro_rules! kinds {
    ($( $var:ident($ty:ty) = $name:literal ),* $(,)?) => {
        impl Event {
            pub fn kind(&self) -> &str {
                match self { $( Event::$var(_) => $name, )* Event::Reserved(r) => &r.kind }
            }
            pub fn version(&self) -> u16 {
                match self {
                    Event::Reconcile(r) if !r.unrecorded_fills.is_empty() => RECONCILE_WITH_FILLS_VERSION,
                    _ => CURRENT_VERSION,
                }
            }
            /// `(kind, v, JCS payload)`.
            pub fn to_parts(&self) -> Result<(String, u16, Vec<u8>), EventError> {
                let bytes = match self {
                    $( Event::$var(p) => canon::jcs(p)?, )*
                    Event::Reserved(r) => canon::jcs(&r.payload)?,
                };
                Ok((self.kind().to_string(), self.version(), bytes))
            }
            pub fn from_parts(kind: &str, v: u16, payload: &[u8]) -> Result<Event, EventError> {
                let known = v == CURRENT_VERSION || (kind == "RECONCILE" && v == RECONCILE_WITH_FILLS_VERSION);
                if !known {
                    return Err(EventError::UnsupportedVersion { kind: kind.to_string(), v });
                }
                let event = match kind {
                    $( $name => Ok(Event::$var(parse::<$ty>(payload)?.into())), )*
                    k if RESERVED_KINDS.contains(&k) => {
                        let payload_v: serde_json::Value = parse(payload)?;
                        Ok(Event::Reserved(Reserved { kind: k.to_string(), payload: payload_v }))
                    }
                    other => Err(EventError::UnknownKind(other.to_string())),
                }?;
                // the payload has exactly the fields of its version
                if event.version() != v {
                    return Err(EventError::Payload);
                }
                Ok(event)
            }
            /// Decodes a payload already verified by the L2 SHA-256 chain and L5 anchor, skipping
            /// the redundant `canon::jcs` DOM allocation and re-serialization. Still validates
            /// `kind`, `v`, `deny_unknown_fields`, all field types, and `event.version() == v`.
            /// Callers that accept untrusted payloads or verify canonical encoding must use
            /// [`Event::from_parts`].
            pub fn from_parts_unchecked_canon(
                kind: &str,
                v: u16,
                payload: &[u8],
            ) -> Result<Event, EventError> {
                let known = v == CURRENT_VERSION || (kind == "RECONCILE" && v == RECONCILE_WITH_FILLS_VERSION);
                if !known {
                    return Err(EventError::UnsupportedVersion { kind: kind.to_string(), v });
                }
                let event = match kind {
                    $( $name => Ok(Event::$var(parse_unchecked_canon::<$ty>(payload)?.into())), )*
                    k if RESERVED_KINDS.contains(&k) => {
                        let payload_v: serde_json::Value = parse_unchecked_canon(payload)?;
                        Ok(Event::Reserved(Reserved { kind: k.to_string(), payload: payload_v }))
                    }
                    other => Err(EventError::UnknownKind(other.to_string())),
                }?;
                // the payload has exactly the fields of its version
                if event.version() != v {
                    return Err(EventError::Payload);
                }
                Ok(event)
            }
            pub const KINDS: &'static [&'static str] = &[ $( $name, )* ];
        }
    };
}

kinds! {
    Genesis(Genesis) = "GENESIS",
    ConfigSet(ConfigSet) = "CONFIG_SET",
    TargetProposed(TargetProposed) = "TARGET_PROPOSED",
    TargetEffective(TargetRef) = "TARGET_EFFECTIVE",
    TargetCanceled(TargetRef) = "TARGET_CANCELED",
    Snapshot(SnapshotEvent) = "SNAPSHOT",
    Reconcile(ReconcileEvent) = "RECONCILE",
    Check(CheckEvent) = "CHECK",
    PlanProposed(PlanProposed) = "PLAN_PROPOSED",
    PlanState(PlanStateEvent) = "PLAN_STATE",
    OrderObserved(OrderObserved) = "ORDER_OBSERVED",
    FillObserved(FillObserved) = "FILL_OBSERVED",
    ManualMatched(ManualMatched) = "MANUAL_MATCHED",
    ExternalOrder(ExternalOrder) = "EXTERNAL_ORDER",
    Halt(Halt) = "HALT",
    Resume(Resume) = "RESUME",
    PositionAck(PositionAck) = "POSITION_ACK",
    OrderAck(OrderAck) = "ORDER_ACK",
    PasskeyEnrolled(CredentialRef) = "PASSKEY_ENROLLED",
    PasskeyRevoked(CredentialRef) = "PASSKEY_REVOKED",
    SessionsRevoked(SessionsRevoked) = "SESSIONS_REVOKED",
    NotifySent(NotifySent) = "NOTIFY_SENT",
    Error(ErrorEvent) = "ERROR",
}

#[cfg(test)]
mod tests {
    use super::*;

    fn samples() -> Vec<Event> {
        vec![
            Event::Genesis(Genesis {
                recovered: false,
                creation_trading_date: TradingDate::parse("2000-01-03").unwrap(),
            }),
            Event::Halt(Halt {
                codes: vec![Code::UnknownOrder],
                by: HaltBy::System,
                order_ids: Some(vec!["O1".into()]),
            }),
            Event::Resume(Resume {
                codes: vec![Code::OwnerHalt],
            }),
            Event::PositionAck(PositionAck {
                snapshot_hash: None,
            }),
            Event::OrderAck(OrderAck {
                order_id: "O1".into(),
                code: Code::UnknownOrder,
                halt_seq: 7,
            }),
            Event::Reconcile(ReconcileEvent {
                snapshot_hash: "aa".repeat(32),
                ok: false,
                codes: vec![Code::PositionUnexplained],
                positions: vec![PositionRow {
                    symbol: "AAA".into(),
                    delta_qty: 3,
                    explained_qty: 1,
                    explained_by: vec!["O1".to_string()],
                }],
                cash_delta_usd: Decimal::parse("-1.5").unwrap(),
                unrecorded_fills: [("O1".to_string(), 1)].into(),
            }),
            Event::NotifySent(NotifySent {
                k: "attention".into(),
            }),
            Event::Error(ErrorEvent {
                code: Code::LedgerWriteFailed,
            }),
            Event::PlanState(PlanStateEvent {
                plan_id: "P".into(),
                state: PlanState::Skipped,
                code: None,
            }),
            Event::PlanProposed(Box::new(PlanProposed {
                plan: {
                    let t = crate::target::fixtures::target(
                        &[("AAA", 6000), ("BBB", 4000)],
                        crate::target::Policy::Full,
                        500,
                    );
                    let s = crate::snapshot::fixtures::snapshot(
                        &[("AAA", 100, "10.00"), ("BBB", 20, "10.00")],
                        "500",
                    );
                    let cfg = Config::default();
                    let ctx = crate::plan::GateContext {
                        last_reconcile: Some(crate::plan::ReconcileMark {
                            at: crate::snapshot::fixtures::t("2000-01-03T14:25:00.000Z"),
                            ok: true,
                        }),
                        open_orders_reread: Some(vec![]),
                        ..Default::default()
                    };
                    let out = crate::plan::make_plan(
                        &crate::plan::PlanInput {
                            target: &t,
                            snapshot: &s,
                            config: &cfg,
                            reason: crate::plan::Reason::Band,
                            contribution_usd: None,
                            now: crate::snapshot::fixtures::t("2000-01-03T14:30:05.000Z"),
                            context: &ctx,
                        },
                        &mut || "P".repeat(26),
                    )
                    .unwrap();
                    match out {
                        crate::plan::Outcome::Plans { mut plans, .. } => plans.remove(0),
                        other => panic!("{other:?}"),
                    }
                },
            })),
            Event::Snapshot(Box::new(SnapshotEvent {
                snapshot_hash: "ab".repeat(32),
                snapshot: crate::snapshot::fixtures::snapshot(&[("AAA", 3, "10.00")], "5"),
            })),
            Event::TargetProposed(TargetProposed {
                target: crate::target::fixtures::target(
                    &[("AAA", 6000), ("BBB", 4000)],
                    crate::target::Policy::Full,
                    500,
                ),
                target_hash: "cd".repeat(32),
                effective_at: Millis(1_000),
            }),
            Event::TargetEffective(TargetRef {
                target_hash: "cd".repeat(32),
            }),
            Event::TargetCanceled(TargetRef {
                target_hash: "cd".repeat(32),
            }),
            Event::Check(CheckEvent {
                codes: vec![Code::StaleQuote],
                plan_hash: None,
                forced_plan_hash: Some("ef".repeat(32)),
            }),
            Event::OrderObserved(OrderObserved {
                order_id: "O1".into(),
                origin: Origin::Manual,
                symbol: "AAA".into(),
                side: Side::Buy,
                qty: 5,
                filled_qty: 2,
                state: OrderState::Partial,
                avg_fill_price_usd: Decimal::parse("10.05").ok(),
                plan_id: Some("P".into()),
                leg_no: Some(1),
            }),
            Event::FillObserved(FillObserved {
                order_id: "O1".into(),
                filled_qty: 2,
                avg_price_usd: Decimal::parse("10.05").unwrap(),
                fee_usd: Decimal::parse("0.01").ok(),
                settlement_date: TradingDate::parse("2000-01-05"),
                observed_at: Millis(7),
                diff_vs_ref_bp: Some(-5),
                diff_vs_close_bp: None,
            }),
            Event::ManualMatched(ManualMatched {
                order_id: "O1".into(),
                plan_id: "P".into(),
                leg_no: 1,
            }),
            Event::ExternalOrder(ExternalOrder {
                order_id: "O2".into(),
                symbol: "BBB".into(),
                side: Side::Sell,
                qty: 1,
                filled_qty: 1,
                state: OrderState::Filled,
                ordered_at: Millis(5),
            }),
            Event::PasskeyEnrolled(CredentialRef {
                credential_id: "c1".into(),
            }),
            Event::PasskeyRevoked(CredentialRef {
                credential_id: "c1".into(),
            }),
            Event::SessionsRevoked(SessionsRevoked {}),
            Event::ConfigSet(ConfigSet {
                config: Config::default(),
            }),
        ]
    }

    #[test]
    fn every_sample_roundtrips_through_parts() {
        for e in samples() {
            let (k, v, bytes) = e.to_parts().unwrap();
            assert_eq!(Event::from_parts(&k, v, &bytes), Ok(e.clone()), "{k}");
            assert!(Event::KINDS.contains(&k.as_str()));
        }
    }

    #[test]
    fn halt_payload_is_exact_jcs() {
        let e = Event::Halt(Halt {
            codes: vec![Code::UnknownOrder],
            by: HaltBy::OwnerMac,
            order_ids: None,
        });
        let (_, _, bytes) = e.to_parts().unwrap();
        assert_eq!(
            String::from_utf8(bytes).unwrap(),
            r#"{"by":"owner-mac","codes":["UNKNOWN_ORDER"]}"#
        );
    }

    /// A `RECONCILE` has the same bytes and version as before `unrecordedFills` unless it names a fill, so a gateway from before the
    /// field reads every ledger whose checks met no such order, and an older ledger reads as one that names none.
    #[test]
    fn a_reconcile_names_unrecorded_fills_only_when_there_are_some() {
        let old =
            br#"{"cashDeltaUsd":"0","codes":[],"ok":true,"positions":[],"snapshotHash":"aa"}"#;
        let e = Event::from_parts("RECONCILE", 1, old).unwrap();
        let Event::Reconcile(mut r) = e.clone() else {
            panic!("{e:?}")
        };
        assert!(r.unrecorded_fills.is_empty());
        assert_eq!(e.to_parts().unwrap(), ("RECONCILE".into(), 1, old.to_vec()));

        r.unrecorded_fills.insert("O1".into(), 2);
        let new = br#"{"cashDeltaUsd":"0","codes":[],"ok":true,"positions":[],"snapshotHash":"aa","unrecordedFills":{"O1":2}}"#;
        let e = Event::Reconcile(r);
        assert_eq!(e.to_parts().unwrap(), ("RECONCILE".into(), 2, new.to_vec()));
        assert_eq!(Event::from_parts("RECONCILE", 2, new), Ok(e));
        // each version has exactly its own fields
        assert_eq!(
            Event::from_parts("RECONCILE", 1, new),
            Err(EventError::Payload)
        );
        assert_eq!(
            Event::from_parts("RECONCILE", 2, old),
            Err(EventError::Payload)
        );
        assert!(matches!(
            Event::from_parts("RECONCILE", 3, new),
            Err(EventError::UnsupportedVersion { v: 3, .. })
        ));
        let empty = br#"{"cashDeltaUsd":"0","codes":[],"ok":true,"positions":[],"snapshotHash":"aa","unrecordedFills":{}}"#;
        assert_eq!(
            Event::from_parts("RECONCILE", 2, empty),
            Err(EventError::NotCanonical)
        );
    }

    #[test]
    fn non_canonical_or_unknown_payloads_are_refused() {
        let spaced = br#"{"codes": ["OWNER_HALT"]}"#;
        assert_eq!(
            Event::from_parts("RESUME", 1, spaced),
            Err(EventError::NotCanonical)
        );
        assert!(matches!(
            Event::from_parts("RESUME", 1, br#"{"codes":["NOPE"]}"#),
            Err(EventError::Payload)
        ));
        assert!(matches!(
            Event::from_parts("RESUME", 1, br#"{"codes":[],"extra":1}"#),
            Err(EventError::Payload)
        ));
        assert_eq!(
            Event::from_parts("RESUME", 2, b"{}"),
            Err(EventError::UnsupportedVersion {
                kind: "RESUME".into(),
                v: 2
            })
        );
        assert_eq!(
            Event::from_parts("WHAT", 1, b"{}"),
            Err(EventError::UnknownKind("WHAT".into()))
        );
    }

    #[test]
    fn reserved_m7_kinds_read_back() {
        let e = Event::from_parts("ORDER_INTENDED", 1, br#"{"a":1}"#).unwrap();
        assert!(matches!(e, Event::Reserved(_)));
        assert_eq!(
            e.to_parts().unwrap(),
            ("ORDER_INTENDED".into(), 1, br#"{"a":1}"#.to_vec())
        );
    }

    #[test]
    fn samples_cover_every_kind() {
        let kinds: std::collections::BTreeSet<String> =
            samples().iter().map(|e| e.kind().to_string()).collect();
        let missing: Vec<_> = Event::KINDS
            .iter()
            .filter(|k| !kinds.contains(**k))
            .collect();
        assert!(missing.is_empty(), "{missing:?}");
    }

    #[test]
    fn all_l10_kinds_are_present() {
        let m6: std::collections::BTreeSet<_> = Event::KINDS.iter().copied().collect();
        for k in [
            "GENESIS",
            "CONFIG_SET",
            "TARGET_PROPOSED",
            "TARGET_EFFECTIVE",
            "TARGET_CANCELED",
            "SNAPSHOT",
            "RECONCILE",
            "CHECK",
            "PLAN_PROPOSED",
            "PLAN_STATE",
            "ORDER_OBSERVED",
            "FILL_OBSERVED",
            "MANUAL_MATCHED",
            "EXTERNAL_ORDER",
            "HALT",
            "RESUME",
            "POSITION_ACK",
            "ORDER_ACK",
            "PASSKEY_ENROLLED",
            "PASSKEY_REVOKED",
            "SESSIONS_REVOKED",
            "NOTIFY_SENT",
            "ERROR",
        ] {
            assert!(m6.contains(k), "{k}");
        }
        assert_eq!(m6.len() + RESERVED_KINDS.len(), 29);
    }

    #[test]
    fn unchecked_canon_matches_valid_and_still_rejects_malformed() {
        for e in samples() {
            let (k, v, bytes) = e.to_parts().unwrap();
            assert_eq!(
                Event::from_parts_unchecked_canon(&k, v, &bytes),
                Ok(e.clone()),
                "{k}"
            );
        }
        // Strict `from_parts` rejects non-canonical whitespace.
        let spaced = br#"{"codes": ["OWNER_HALT"]}"#;
        assert_eq!(
            Event::from_parts("RESUME", 1, spaced),
            Err(EventError::NotCanonical)
        );
        // Fast path still enforces schema/version/unknown-field checks.
        assert!(matches!(
            Event::from_parts_unchecked_canon("RESUME", 1, br#"{"codes":["NOPE"]}"#),
            Err(EventError::Payload)
        ));
        assert!(matches!(
            Event::from_parts_unchecked_canon("RESUME", 1, br#"{"codes":[],"extra":1}"#),
            Err(EventError::Payload)
        ));
        assert_eq!(
            Event::from_parts_unchecked_canon("RESUME", 2, b"{}"),
            Err(EventError::UnsupportedVersion {
                kind: "RESUME".into(),
                v: 2
            })
        );
        assert_eq!(
            Event::from_parts_unchecked_canon("WHAT", 1, b"{}"),
            Err(EventError::UnknownKind("WHAT".into()))
        );
    }
}
