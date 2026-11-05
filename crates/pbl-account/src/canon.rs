//! JCS (RFC 8785) serialisation and the domain-separated SHA-256 hashes of section 8.3 and L2.

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const DOMAIN_TARGET: &str = "pbl/target/v1";
pub const DOMAIN_SNAPSHOT: &str = "pbl/snapshot/v1";
pub const DOMAIN_PLAN: &str = "pbl/plan/v1";
pub const DOMAIN_APPROVE: &str = "pbl/approve/v1";
pub const DOMAIN_LEDGER: &str = "pbl/ledger/v1";

pub type Hash = [u8; 32];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CanonError {
    /// A JSON number that is not an integer. Hashed objects carry money as strings and counts as integers only.
    Float,
    /// An integer above 2^53: the JCS writer goes through an f64 and would hash a different number than the object holds.
    IntegerTooLarge,
    Serialize(String),
}

impl std::fmt::Display for CanonError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CanonError::Float => f.write_str("a floating-point number in a hashed object"),
            CanonError::IntegerTooLarge => f.write_str("an integer above 2^53 in a hashed object"),
            CanonError::Serialize(e) => write!(f, "cannot serialise: {e}"),
        }
    }
}

const MAX_SAFE: u64 = 1 << 53;

fn check_numbers(v: &Value) -> Result<(), CanonError> {
    match v {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                if i.unsigned_abs() > MAX_SAFE {
                    Err(CanonError::IntegerTooLarge)
                } else {
                    Ok(())
                }
            } else if let Some(u) = n.as_u64() {
                if u > MAX_SAFE {
                    Err(CanonError::IntegerTooLarge)
                } else {
                    Ok(())
                }
            } else {
                Err(CanonError::Float)
            }
        }
        Value::Array(a) => a.iter().try_for_each(check_numbers),
        Value::Object(o) => o.values().try_for_each(check_numbers),
        _ => Ok(()),
    }
}

/// JCS bytes of `value`. Refuses any non-integer number, so a float can never reach a hash.
pub fn jcs<T: Serialize>(value: &T) -> Result<Vec<u8>, CanonError> {
    let v = serde_json::to_value(value).map_err(|e| CanonError::Serialize(e.to_string()))?;
    check_numbers(&v)?;
    serde_json_canonicalizer::to_vec(&v).map_err(|e| CanonError::Serialize(e.to_string()))
}

/// `SHA-256(domain ‖ 0x00 ‖ JCS(value))`. The contract says the domain string is put in front; the separator byte keeps
/// two domains where one is a prefix of the other from colliding.
pub fn hash_domain<T: Serialize>(domain: &str, value: &T) -> Result<Hash, CanonError> {
    let body = jcs(value)?;
    let mut h = Sha256::new();
    h.update(domain.as_bytes());
    h.update([0u8]);
    h.update(&body);
    Ok(h.finalize().into())
}

/// The chain hash of one ledger event (L2): `SHA-256("pbl/ledger/v1" ‖ 0x00 ‖ u64be(seq) ‖ ts ‖ 0x00 ‖ kind ‖ 0x00 ‖
/// u16be(v) ‖ payload ‖ prev)`.
pub fn ledger_hash(seq: u64, ts: &str, kind: &str, v: u16, payload: &[u8], prev: &Hash) -> Hash {
    let mut h = Sha256::new();
    h.update(DOMAIN_LEDGER.as_bytes());
    h.update([0u8]);
    h.update(seq.to_be_bytes());
    h.update(ts.as_bytes());
    h.update([0u8]);
    h.update(kind.as_bytes());
    h.update([0u8]);
    h.update(v.to_be_bytes());
    h.update(payload);
    h.update(prev);
    h.finalize().into()
}

/// The `prev` of the first event.
pub const GENESIS_PREV: Hash = [0u8; 32];

pub fn hex(h: &[u8]) -> String {
    h.iter().map(|b| format!("{b:02x}")).collect()
}

/// First 8 hex characters: the only form of a hash a log line or redacted diagnostic may carry (section 8.2).
pub fn prefix8(h: &Hash) -> String {
    hex(&h[..4])
}

pub fn parse_hex_hash(s: &str) -> Option<Hash> {
    if s.len() != 64
        || !s
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn jcs_sorts_keys_and_drops_spaces() {
        let b = jcs(&json!({"b": 1, "a": [true, null, "x"]})).unwrap();
        assert_eq!(
            String::from_utf8(b).unwrap(),
            r#"{"a":[true,null,"x"],"b":1}"#
        );
    }

    #[test]
    fn floats_are_refused_anywhere() {
        assert_eq!(jcs(&json!({"a": [1.5]})), Err(CanonError::Float));
        assert_eq!(jcs(&json!({"a": {"b": 2.0}})), Err(CanonError::Float));
        assert!(jcs(&json!({"a": -3, "b": 1u64 << 53})).is_ok());
        assert_eq!(
            jcs(&json!({"b": (1u64 << 53) + 1})),
            Err(CanonError::IntegerTooLarge)
        );
        assert_eq!(
            jcs(&json!({"b": u64::MAX})),
            Err(CanonError::IntegerTooLarge)
        );
        assert_eq!(
            jcs(&json!({"b": -((1i64 << 53) + 1)})),
            Err(CanonError::IntegerTooLarge)
        );
    }

    #[test]
    fn domain_separates_hashes() {
        let v = json!({"a": 1});
        assert_ne!(
            hash_domain(DOMAIN_TARGET, &v).unwrap(),
            hash_domain(DOMAIN_PLAN, &v).unwrap()
        );
        assert_eq!(
            hash_domain(DOMAIN_PLAN, &v).unwrap(),
            hash_domain(DOMAIN_PLAN, &json!({"a": 1})).unwrap()
        );
    }

    #[test]
    fn sha256_known_answer() {
        // SHA-256 of "pbl/plan/v1" 0x00 "{}" computed independently with `printf 'pbl/plan/v1\0{}' | shasum -a 256`.
        let h = hash_domain(DOMAIN_PLAN, &json!({})).unwrap();
        assert_eq!(
            hex(&h),
            "efe45586df23bac114c4a0a2b165ec08420f7919993313125f33df81ebf674da"
        );
    }

    #[test]
    fn ledger_hash_layout() {
        let a = ledger_hash(
            1,
            "2000-01-03T00:00:00.000Z",
            "GENESIS",
            1,
            b"{}",
            &GENESIS_PREV,
        );
        let b = ledger_hash(
            2,
            "2000-01-03T00:00:00.000Z",
            "GENESIS",
            1,
            b"{}",
            &GENESIS_PREV,
        );
        let c = ledger_hash(
            1,
            "2000-01-03T00:00:00.000Z",
            "GENESIS",
            2,
            b"{}",
            &GENESIS_PREV,
        );
        assert!(a != b && a != c);
        // Manual layout check.
        let mut raw = Vec::new();
        raw.extend_from_slice(b"pbl/ledger/v1\0");
        raw.extend_from_slice(&1u64.to_be_bytes());
        raw.extend_from_slice(b"2000-01-03T00:00:00.000Z\0GENESIS\0");
        raw.extend_from_slice(&1u16.to_be_bytes());
        raw.extend_from_slice(b"{}");
        raw.extend_from_slice(&GENESIS_PREV);
        let expect: Hash = Sha256::digest(&raw).into();
        assert_eq!(a, expect);
    }

    #[test]
    fn hex_roundtrip() {
        let h = hash_domain(DOMAIN_PLAN, &json!({"k": "v"})).unwrap();
        assert_eq!(parse_hex_hash(&hex(&h)), Some(h));
        assert_eq!(prefix8(&h).len(), 8);
        assert!(parse_hex_hash("ABC").is_none());
    }
}
