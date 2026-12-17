//! The admin protocol on the Unix socket (section 8.2 "관리"): requests from `pbl`, answers from the gateway.
//!
//! One JSON object per line. Nothing here opens a socket; [`encode`] and [`decode`] are the whole framing.

use crate::code::Code;
use crate::time::Millis;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::fmt;

/// Longest frame accepted in either direction.
pub const MAX_FRAME: usize = 64 * 1024;

/// A value that must not appear in logs or `Debug` output (client id and secret, enrollment codes).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Secret(String);

impl Secret {
    pub fn new(s: impl Into<String>) -> Secret {
        Secret(s.into())
    }

    /// The only way to read the value; call it where the value is used and nowhere else.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "cmd",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    /// The status command, with or without the redacted form.
    Status {
        redacted: bool,
    },
    /// Halt from the Mac (`by = owner-mac`).
    Halt {},
    /// Lift a halt; `codes` must be every code accumulated since the last resume.
    Resume {
        codes: Vec<Code>,
        confirm_single_issuer: bool,
    },
    /// List the orders that still need a per-order ack.
    AckList {},
    /// Ack one order.
    AckOrder {
        order_id: String,
    },
    /// Accept the holding changes reported as `POSITION_UNEXPLAINED` (R5).
    AckPosition {},
    /// Import the broker credentials into the service user's Keychain, never to a file or a log.
    KeyImport {
        client_id: Secret,
        client_secret: Secret,
    },
    /// Issue a one-time passkey enrollment code valid for 10 minutes. A passkey the phone registers with it waits, inactive,
    /// until the owner approves it from the Mac (SEC2); a new code discards a waiting one.
    PasskeyEnrollCode {},
    /// The passkey waiting for approval, if any: its fingerprint, which the phone shows too.
    PasskeyPending {},
    /// Activate the waiting passkey. `fingerprint` is the one the owner was shown; a different or expired one is refused and
    /// the waiting passkey is discarded.
    PasskeyApprove {
        fingerprint: String,
    },
    /// Discard the waiting passkey.
    PasskeyReject {},
    PasskeyList {},
    PasskeyRevoke {
        credential_id: String,
    },
    SessionsRevoke {},
    /// Create the ledger; `recover` keeps the old one read-only (L8).
    LedgerInit {
        recover: bool,
    },
    LedgerVerify {},
    ShadowReport {
        redacted: bool,
    },
    ShadowVerify {},
    /// The gateway makes the read calls; the CLI never holds a token.
    TossShapeCheck {},
}

impl Request {
    /// Requests that only the owner may start, from their own terminal (AGENTS.md "소유자만 실행"). An agent prepares
    /// the evidence and the owner runs these.
    pub fn owner_only(&self) -> bool {
        matches!(
            self,
            Request::Resume { .. }
                | Request::AckList {}
                | Request::AckOrder { .. }
                | Request::AckPosition {}
                | Request::KeyImport { .. }
                | Request::PasskeyEnrollCode {}
                | Request::PasskeyApprove { .. }
                | Request::PasskeyReject {}
                | Request::PasskeyRevoke { .. }
                | Request::LedgerInit { .. }
        )
    }

    /// Requests that change state; the gateway commits an event for each.
    pub fn mutates(&self) -> bool {
        matches!(
            self,
            Request::Halt {}
                | Request::Resume { .. }
                | Request::AckOrder { .. }
                | Request::AckPosition {}
                | Request::KeyImport { .. }
                | Request::PasskeyEnrollCode {}
                | Request::PasskeyApprove { .. }
                | Request::PasskeyReject {}
                | Request::PasskeyRevoke { .. }
                | Request::SessionsRevoke {}
                | Request::LedgerInit { .. }
        )
    }
}

/// Counts, codes, times and hash prefixes only (section 8.2 "진단 반출"): no amounts, symbols, quantities or order ids.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StatusRedacted {
    pub halted: bool,
    pub halt_codes: Vec<Code>,
    pub chain_ok: bool,
    pub head_seq: u64,
    pub head_hash_prefix: String,
    pub last_reconcile_at: Option<Millis>,
    pub reconcile_ok: Option<bool>,
    pub last_snapshot_at: Option<Millis>,
    pub pending_acks: u32,
    pub live_orders: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShadowReportRedacted {
    pub since: Millis,
    pub checks_expected: u32,
    pub checks_done: u32,
    pub errors: u32,
    pub plans_made: u32,
    pub blocks: Vec<CodeCount>,
    pub replay_diffs: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CodeCount {
    pub code: Code,
    pub count: u32,
}

/// The ack listing runs in the owner's terminal and does show order ids, so it is not a redacted diagnostic.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AckItem {
    pub order_id: String,
    pub halt_seq: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasskeyItem {
    pub credential_id: String,
    pub revoked: bool,
}

/// A passkey registered from the phone and not yet approved. The fingerprint is not a secret: it identifies the credential
/// so the owner can compare the Mac and the phone.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PendingPasskey {
    pub fingerprint: String,
    /// After this the gateway discards it.
    pub expires_at: Millis,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "res",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Response {
    Ok {},
    /// The request was understood and refused; `code` is the closest section 8.14 code when there is one and `reason`
    /// a fixed identifier (never free text with data in it).
    Refused {
        code: Option<Code>,
        reason: String,
    },
    Status(StatusRedacted),
    AckList {
        items: Vec<AckItem>,
    },
    PasskeyList {
        items: Vec<PasskeyItem>,
    },
    EnrollCode {
        code: Secret,
        expires_at: Millis,
    },
    PasskeyPending {
        pending: Option<PendingPasskey>,
    },
    ShadowReport(ShadowReportRedacted),
    /// Result of ledger verify, shadow verify or the shape check: how many differences were found.
    Verified {
        diffs: u32,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameError {
    TooLong,
    /// Not valid JSON for this message. No parser text is kept: it can quote the offending values.
    Malformed,
    Empty,
}

/// One frame: JSON followed by `\n`.
pub fn encode<T: Serialize>(msg: &T) -> Result<Vec<u8>, FrameError> {
    let mut v = serde_json::to_vec(msg).map_err(|_| FrameError::Malformed)?;
    if v.len() + 1 > MAX_FRAME {
        return Err(FrameError::TooLong);
    }
    v.push(b'\n');
    Ok(v)
}

/// Parses one frame (with or without the trailing newline).
pub fn decode<T: DeserializeOwned>(line: &[u8]) -> Result<T, FrameError> {
    if line.len() > MAX_FRAME {
        return Err(FrameError::TooLong);
    }
    let line = line.strip_suffix(b"\n").unwrap_or(line);
    if line.is_empty() {
        return Err(FrameError::Empty);
    }
    serde_json::from_slice(line).map_err(|_| FrameError::Malformed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all_requests() -> Vec<Request> {
        vec![
            Request::Status { redacted: true },
            Request::Halt {},
            Request::Resume {
                codes: vec![Code::OwnerHalt],
                confirm_single_issuer: false,
            },
            Request::AckList {},
            Request::AckOrder {
                order_id: "O1".into(),
            },
            Request::AckPosition {},
            Request::KeyImport {
                client_id: Secret::new("id"),
                client_secret: Secret::new("sec"),
            },
            Request::PasskeyEnrollCode {},
            Request::PasskeyPending {},
            Request::PasskeyApprove {
                fingerprint: "d9b9-0742-146d-c286".into(),
            },
            Request::PasskeyReject {},
            Request::PasskeyList {},
            Request::PasskeyRevoke {
                credential_id: "c".into(),
            },
            Request::SessionsRevoke {},
            Request::LedgerInit { recover: true },
            Request::LedgerVerify {},
            Request::ShadowReport { redacted: true },
            Request::ShadowVerify {},
            Request::TossShapeCheck {},
        ]
    }

    #[test]
    fn frames_roundtrip() {
        for r in all_requests() {
            let bytes = encode(&r).unwrap();
            assert_eq!(bytes.last(), Some(&b'\n'));
            assert_eq!(bytes.iter().filter(|b| **b == b'\n').count(), 1);
            assert_eq!(decode::<Request>(&bytes), Ok(r));
        }
        let resp = Response::AckList {
            items: vec![AckItem {
                order_id: "O".into(),
                halt_seq: 3,
            }],
        };
        assert_eq!(decode::<Response>(&encode(&resp).unwrap()), Ok(resp));
        let resp = Response::PasskeyPending {
            pending: Some(PendingPasskey {
                fingerprint: "d9b9-0742-146d-c286".into(),
                expires_at: Millis(5),
            }),
        };
        assert_eq!(decode::<Response>(&encode(&resp).unwrap()), Ok(resp));
        assert_eq!(
            String::from_utf8(
                encode(&Request::PasskeyApprove {
                    fingerprint: "ab".into()
                })
                .unwrap()
            )
            .unwrap(),
            "{\"cmd\":\"passkeyApprove\",\"fingerprint\":\"ab\"}\n"
        );
    }

    #[test]
    fn wire_shape_is_stable() {
        assert_eq!(
            String::from_utf8(
                encode(&Request::Resume {
                    codes: vec![Code::OwnerHalt],
                    confirm_single_issuer: true
                })
                .unwrap()
            )
            .unwrap(),
            "{\"cmd\":\"resume\",\"codes\":[\"OWNER_HALT\"],\"confirmSingleIssuer\":true}\n"
        );
        assert_eq!(
            String::from_utf8(encode(&Response::Ok {}).unwrap()).unwrap(),
            "{\"res\":\"ok\"}\n"
        );
    }

    #[test]
    fn extra_fields_are_refused_on_commands_without_fields() {
        assert!(decode::<Request>(br#"{"cmd":"halt","extra":1}"#).is_err());
        assert!(decode::<Request>(br#"{"cmd":"ackList","x":true}"#).is_err());
        assert!(decode::<Response>(br#"{"res":"ok","x":1}"#).is_err());
        assert!(decode::<Request>(br#"{"cmd":"halt"}"#).is_ok());
    }

    #[test]
    fn unknown_commands_and_fields_are_refused() {
        assert!(decode::<Request>(br#"{"cmd":"arm"}"#).is_err());
        assert!(decode::<Request>(br#"{"cmd":"status","redacted":true,"extra":1}"#).is_err());
        assert_eq!(decode::<Request>(b"\n"), Err(FrameError::Empty));
        assert_eq!(
            decode::<Request>(&vec![b' '; MAX_FRAME + 1]),
            Err(FrameError::TooLong)
        );
    }

    #[test]
    fn secrets_never_print() {
        let r = Request::KeyImport {
            client_id: Secret::new("tsck_test_x"),
            client_secret: Secret::new("topsecret"),
        };
        let dbg = format!("{r:?}");
        assert!(
            !dbg.contains("tsck_test") && !dbg.contains("topsecret"),
            "{dbg}"
        );
        assert!(dbg.contains("***"));
        let resp = Response::EnrollCode {
            code: Secret::new("123456"),
            expires_at: Millis(0),
        };
        assert!(!format!("{resp:?}").contains("123456"));
    }

    #[test]
    fn owner_only_matches_agents_md() {
        let owner: Vec<String> = all_requests()
            .into_iter()
            .filter(Request::owner_only)
            .map(|r| {
                format!("{r:?}")
                    .split([' ', '('])
                    .next()
                    .unwrap()
                    .to_string()
            })
            .collect();
        assert_eq!(
            owner,
            [
                "Resume",
                "AckList",
                "AckOrder",
                "AckPosition",
                "KeyImport",
                "PasskeyEnrollCode",
                "PasskeyApprove",
                "PasskeyReject",
                "PasskeyRevoke",
                "LedgerInit"
            ]
        );
        // The only owner-only request that does not mutate is the ack listing, which shows order ids (L8).
        assert!(
            all_requests()
                .iter()
                .filter(|r| !r.mutates())
                .all(|r| !r.owner_only() || matches!(r, Request::AckList {}))
        );
    }
}
