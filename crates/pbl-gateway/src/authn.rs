//! The WebAuthn ceremony behind a small trait. [`WebauthnAuthn`] wraps `webauthn-rs` (user verification required, the Serve
//! origin and RP ID from the settings); tests use [`FakeAuthn`], which accepts a made-up assertion, so the HTTP, session and
//! enrollment rules can be tested without a hardware authenticator.
//!
//! Pending ceremonies are kept in memory, keyed by their challenge, for five minutes (a replayed or unknown challenge finds
//! nothing). The browser's response carries the challenge inside `clientDataJSON`, which is how a response finds its state.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use webauthn_rs::prelude::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AuthnError {
    /// The response does not verify (bad signature, wrong origin or RP ID, replayed challenge, unknown credential).
    Rejected,
    /// The authenticator did not verify the user (UV=0): section 8.12 W3 needs UV.
    NoUserVerification,
    /// There is no registered credential to log in with.
    NoCredentials,
    Internal,
}

/// A registered credential as the gateway stores it: the id and the public-key record (no secret).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredCred {
    pub id: String,
    pub json: String,
}

pub struct LoginOk {
    pub credential_id: String,
    /// The credential record after the counter update, when the verification changed it.
    pub updated: Option<StoredCred>,
}

pub trait Authn: Send + Sync {
    /// The `PublicKeyCredentialRequestOptions` JSON for a login (or a step-up) over `creds`.
    fn login_options(&self, creds: &[StoredCred], now_ms: i64) -> Result<Value, AuthnError>;
    /// Verifies the browser's assertion. Fails unless the user was verified (UV=1).
    fn login_verify(
        &self,
        response: &Value,
        creds: &[StoredCred],
        now_ms: i64,
    ) -> Result<LoginOk, AuthnError>;
    fn enroll_options(&self, existing: &[StoredCred], now_ms: i64) -> Result<Value, AuthnError>;
    fn enroll_verify(&self, response: &Value, now_ms: i64) -> Result<StoredCred, AuthnError>;
}

const PENDING_TTL_MS: i64 = 5 * 60_000;
const PENDING_MAX: usize = 16;

fn challenge_of(response: &Value) -> Option<String> {
    let cd = response.get("response")?.get("clientDataJSON")?.as_str()?;
    let bytes = URL_SAFE_NO_PAD.decode(cd.trim_end_matches('=')).ok()?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    v.get("challenge")?
        .as_str()
        .map(|s| s.trim_end_matches('=').to_string())
}

struct Pending<T> {
    map: Mutex<HashMap<String, (T, i64)>>,
}

impl<T> Pending<T> {
    fn new() -> Self {
        Pending {
            map: Mutex::new(HashMap::new()),
        }
    }
    fn put(&self, challenge: String, state: T, now_ms: i64) {
        let mut m = self.map.lock().unwrap();
        m.retain(|_, (_, at)| now_ms - *at < PENDING_TTL_MS);
        if m.len() >= PENDING_MAX {
            // the oldest goes; a flood of option requests cannot grow the table
            if let Some(k) = m
                .iter()
                .min_by_key(|(_, (_, at))| *at)
                .map(|(k, _)| k.clone())
            {
                m.remove(&k);
            }
        }
        m.insert(challenge, (state, now_ms));
    }
    /// A state is used once: taking it removes it.
    fn take(&self, challenge: &str, now_ms: i64) -> Option<T> {
        let (s, at) = self.map.lock().unwrap().remove(challenge)?;
        (now_ms - at < PENDING_TTL_MS).then_some(s)
    }
}

pub struct WebauthnAuthn {
    w: Webauthn,
    logins: Pending<PasskeyAuthentication>,
    enrolls: Pending<PasskeyRegistration>,
}

impl WebauthnAuthn {
    pub fn new(rp_id: &str, origin: &str) -> Result<WebauthnAuthn, AuthnError> {
        let url = Url::parse(origin).map_err(|_| AuthnError::Internal)?;
        let w = WebauthnBuilder::new(rp_id, &url)
            .map_err(|_| AuthnError::Internal)?
            .rp_name("Portfolio Backtest Lab")
            .build()
            .map_err(|_| AuthnError::Internal)?;
        Ok(WebauthnAuthn {
            w,
            logins: Pending::new(),
            enrolls: Pending::new(),
        })
    }

    fn user_id() -> Uuid {
        use sha2::{Digest, Sha256};
        let h = Sha256::digest(b"pbl/owner/v1");
        Uuid::from_bytes(h[..16].try_into().expect("16 bytes"))
    }
}

fn passkeys(creds: &[StoredCred]) -> Vec<Passkey> {
    creds
        .iter()
        .filter_map(|c| serde_json::from_str::<Passkey>(&c.json).ok())
        .collect()
}

fn cred_id_string(id: &CredentialID) -> String {
    URL_SAFE_NO_PAD.encode(id.as_ref() as &[u8])
}

impl Authn for WebauthnAuthn {
    fn login_options(&self, creds: &[StoredCred], now_ms: i64) -> Result<Value, AuthnError> {
        let keys = passkeys(creds);
        if keys.is_empty() {
            return Err(AuthnError::NoCredentials);
        }
        let (options, state) = self
            .w
            .start_passkey_authentication(&keys)
            .map_err(|_| AuthnError::Internal)?;
        let json = serde_json::to_value(&options).map_err(|_| AuthnError::Internal)?;
        let challenge = json
            .pointer("/publicKey/challenge")
            .and_then(Value::as_str)
            .ok_or(AuthnError::Internal)?
            .trim_end_matches('=')
            .to_string();
        self.logins.put(challenge, state, now_ms);
        Ok(json)
    }

    fn login_verify(
        &self,
        response: &Value,
        creds: &[StoredCred],
        now_ms: i64,
    ) -> Result<LoginOk, AuthnError> {
        let challenge = challenge_of(response).ok_or(AuthnError::Rejected)?;
        let state = self
            .logins
            .take(&challenge, now_ms)
            .ok_or(AuthnError::Rejected)?;
        let credential: PublicKeyCredential =
            serde_json::from_value(response.clone()).map_err(|_| AuthnError::Rejected)?;
        let result = self
            .w
            .finish_passkey_authentication(&credential, &state)
            .map_err(|e| match e {
                // the library enforces UV itself (policy `required`); say so, so the API answers `UV_REQUIRED`
                WebauthnError::UserNotVerified => AuthnError::NoUserVerification,
                _ => AuthnError::Rejected,
            })?;
        if !result.user_verified() {
            return Err(AuthnError::NoUserVerification);
        }
        let id = cred_id_string(result.cred_id());
        let stored = creds
            .iter()
            .find(|c| c.id == id)
            .ok_or(AuthnError::Rejected)?;
        let mut key: Passkey =
            serde_json::from_str(&stored.json).map_err(|_| AuthnError::Internal)?;
        let updated = match key.update_credential(&result) {
            Some(true) => serde_json::to_string(&key).ok().map(|json| StoredCred {
                id: id.clone(),
                json,
            }),
            _ => None,
        };
        Ok(LoginOk {
            credential_id: id,
            updated,
        })
    }

    fn enroll_options(&self, existing: &[StoredCred], now_ms: i64) -> Result<Value, AuthnError> {
        let exclude: Vec<CredentialID> = passkeys(existing)
            .iter()
            .map(|p| p.cred_id().clone())
            .collect();
        let (options, state) = self
            .w
            .start_passkey_registration(
                Self::user_id(),
                "owner",
                "Portfolio Backtest Lab owner",
                if exclude.is_empty() {
                    None
                } else {
                    Some(exclude)
                },
            )
            .map_err(|_| AuthnError::Internal)?;
        let json = serde_json::to_value(&options).map_err(|_| AuthnError::Internal)?;
        let challenge = json
            .pointer("/publicKey/challenge")
            .and_then(Value::as_str)
            .ok_or(AuthnError::Internal)?
            .trim_end_matches('=')
            .to_string();
        self.enrolls.put(challenge, state, now_ms);
        Ok(json)
    }

    fn enroll_verify(&self, response: &Value, now_ms: i64) -> Result<StoredCred, AuthnError> {
        let challenge = challenge_of(response).ok_or(AuthnError::Rejected)?;
        let state = self
            .enrolls
            .take(&challenge, now_ms)
            .ok_or(AuthnError::Rejected)?;
        let credential: RegisterPublicKeyCredential =
            serde_json::from_value(response.clone()).map_err(|_| AuthnError::Rejected)?;
        let key = self
            .w
            .finish_passkey_registration(&credential, &state)
            .map_err(|_| AuthnError::Rejected)?;
        Ok(StoredCred {
            id: cred_id_string(key.cred_id()),
            json: serde_json::to_string(&key).map_err(|_| AuthnError::Internal)?,
        })
    }
}

/// A stand-in for tests. Options carry a random challenge; a response is `{"id": <credential id>, "uv": bool, "challenge":
/// <challenge>}` and verifies when the challenge is pending (once), the credential is registered and `uv` is true.
pub struct FakeAuthn {
    logins: Pending<()>,
    enrolls: Pending<()>,
}

impl Default for FakeAuthn {
    fn default() -> Self {
        FakeAuthn {
            logins: Pending::new(),
            enrolls: Pending::new(),
        }
    }
}

fn fake_challenge() -> String {
    let b = crate::engine::random::<16>();
    URL_SAFE_NO_PAD.encode(b)
}

impl Authn for FakeAuthn {
    fn login_options(&self, creds: &[StoredCred], now_ms: i64) -> Result<Value, AuthnError> {
        if creds.is_empty() {
            return Err(AuthnError::NoCredentials);
        }
        let c = fake_challenge();
        self.logins.put(c.clone(), (), now_ms);
        Ok(
            serde_json::json!({"publicKey": {"challenge": c, "rpId": "fake", "userVerification": "required",
            "allowCredentials": creds.iter().map(|c| serde_json::json!({"type":"public-key","id":c.id})).collect::<Vec<_>>()}}),
        )
    }

    fn login_verify(
        &self,
        response: &Value,
        creds: &[StoredCred],
        now_ms: i64,
    ) -> Result<LoginOk, AuthnError> {
        let challenge = response
            .get("challenge")
            .and_then(Value::as_str)
            .ok_or(AuthnError::Rejected)?;
        self.logins
            .take(challenge, now_ms)
            .ok_or(AuthnError::Rejected)?;
        let id = response
            .get("id")
            .and_then(Value::as_str)
            .ok_or(AuthnError::Rejected)?;
        if !creds.iter().any(|c| c.id == id) {
            return Err(AuthnError::Rejected);
        }
        if response.get("uv").and_then(Value::as_bool) != Some(true) {
            return Err(AuthnError::NoUserVerification);
        }
        Ok(LoginOk {
            credential_id: id.to_string(),
            updated: None,
        })
    }

    fn enroll_options(&self, _existing: &[StoredCred], now_ms: i64) -> Result<Value, AuthnError> {
        let c = fake_challenge();
        self.enrolls.put(c.clone(), (), now_ms);
        Ok(serde_json::json!({"publicKey": {"challenge": c, "rp": {"id": "fake"}}}))
    }

    fn enroll_verify(&self, response: &Value, now_ms: i64) -> Result<StoredCred, AuthnError> {
        let challenge = response
            .get("challenge")
            .and_then(Value::as_str)
            .ok_or(AuthnError::Rejected)?;
        self.enrolls
            .take(challenge, now_ms)
            .ok_or(AuthnError::Rejected)?;
        let id = response
            .get("id")
            .and_then(Value::as_str)
            .ok_or(AuthnError::Rejected)?;
        Ok(StoredCred {
            id: id.to_string(),
            json: "{}".to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_real_ceremony_refuses_garbage_and_unknown_challenges() {
        let a = WebauthnAuthn::new("pbl.example.ts.net", "https://pbl.example.ts.net").unwrap();
        // no credential, no login
        assert_eq!(a.login_options(&[], 0), Err(AuthnError::NoCredentials));
        // enrollment options are a standard creation request with the verification demands
        let opts = a.enroll_options(&[], 1_000).unwrap();
        assert!(opts.pointer("/publicKey/challenge").is_some());
        assert_eq!(
            opts.pointer("/publicKey/rp/id").and_then(Value::as_str),
            Some("pbl.example.ts.net")
        );
        // a response with no/unknown challenge, or no parseable body, is rejected
        assert_eq!(
            a.enroll_verify(&serde_json::json!({}), 2_000).err(),
            Some(AuthnError::Rejected)
        );
        let cd = URL_SAFE_NO_PAD.encode(br#"{"type":"webauthn.create","challenge":"AAAA","origin":"https://pbl.example.ts.net"}"#);
        let forged = serde_json::json!({"id":"x","rawId":"x","type":"public-key","response":{"clientDataJSON":cd,"attestationObject":"AA"}});
        assert_eq!(
            a.enroll_verify(&forged, 2_000).err(),
            Some(AuthnError::Rejected)
        );
        // a state is single use and expires: the real challenge with a made-up body still fails, and a second try finds nothing
        let ch = opts
            .pointer("/publicKey/challenge")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        let cd = URL_SAFE_NO_PAD.encode(format!(r#"{{"type":"webauthn.create","challenge":"{ch}","origin":"https://pbl.example.ts.net"}}"#));
        let body = serde_json::json!({"id":"x","rawId":"x","type":"public-key","response":{"clientDataJSON":cd,"attestationObject":"AA"}});
        assert_eq!(
            a.enroll_verify(&body, 3_000).err(),
            Some(AuthnError::Rejected)
        );
        assert_eq!(
            a.enroll_verify(&body, 3_001).err(),
            Some(AuthnError::Rejected)
        );
        let opts = a.enroll_options(&[], 10_000).unwrap();
        let ch = opts
            .pointer("/publicKey/challenge")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        let cd = URL_SAFE_NO_PAD.encode(format!(r#"{{"type":"webauthn.create","challenge":"{ch}","origin":"https://pbl.example.ts.net"}}"#));
        let body = serde_json::json!({"id":"x","rawId":"x","type":"public-key","response":{"clientDataJSON":cd,"attestationObject":"AA"}});
        assert_eq!(
            a.enroll_verify(&body, 10_000 + PENDING_TTL_MS + 1).err(),
            Some(AuthnError::Rejected)
        );
    }

    #[test]
    fn the_fake_ceremony_is_single_use_and_wants_uv() {
        let a = FakeAuthn::default();
        let cred = StoredCred {
            id: "c1".into(),
            json: "{}".into(),
        };
        let o = a.login_options(std::slice::from_ref(&cred), 0).unwrap();
        let ch = o
            .pointer("/publicKey/challenge")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        let no_uv = serde_json::json!({"id":"c1","uv":false,"challenge":ch});
        assert_eq!(
            a.login_verify(&no_uv, std::slice::from_ref(&cred), 1).err(),
            Some(AuthnError::NoUserVerification)
        );
        // the failed attempt used the challenge up
        let ok = serde_json::json!({"id":"c1","uv":true,"challenge":ch});
        assert_eq!(
            a.login_verify(&ok, std::slice::from_ref(&cred), 2).err(),
            Some(AuthnError::Rejected)
        );
    }
}
