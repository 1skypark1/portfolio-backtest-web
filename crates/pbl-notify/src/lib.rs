//! Push notifications N1-N6 (docs/CONTRACT.md section 8.13).
//!
//! - `Kind` and `payload` build the fixed notification body (N1-N3). `payload` takes no account data.
//! - `encrypt_aes128gcm` is RFC 8291 (Web Push message encryption, aes128gcm), `vapid_authorization` is RFC 8292.
//! - `Sender` posts to a stored subscription endpoint, only to the allow-listed push hosts over HTTPS (N5).
//! - `may_send` is the N4 rate rule. The gateway commits `NOTIFY_SENT{k}` to the ledger *before* calling `Sender::send`.
//!   `service_down` and `service_back` are outside both: there may be no gateway then, and the keeper limits them (N7).
//!
//! No key, subscription or endpoint is ever written to a log or error value here.

use std::time::Duration;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes128Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use hkdf::Hkdf;
use p256::ecdsa::signature::Signer;
use p256::{PublicKey, SecretKey, ecdsa};
use sha2::Sha256;

/// N4: the same `k` is sent at most once per this many seconds.
pub const MIN_RESEND_SECS: i64 = 6 * 60 * 60;

/// Record size written into the aes128gcm header. One record holds the whole (tiny) message.
const RECORD_SIZE: u32 = 4096;
/// Largest plaintext that fits one record with the padding delimiter and the 16-byte tag.
const MAX_PLAINTEXT: usize = RECORD_SIZE as usize - 16 - 1;

// ---------------------------------------------------------------------------------------------
// N1-N3: fixed payloads
// ---------------------------------------------------------------------------------------------

/// The notification kinds. Adding one needs a contract change (the table in section 8.13).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    PlanReady,
    Attention,
    /// The service does not run properly: its starts fail, it keeps crashing, or it is gone while launchd's answer is
    /// unknown (the keeper sends it with `pbl-gateway --notify`, outside the ledger).
    ServiceDown,
    /// The service is up again after a long outage (the same way), and the keeper's test alert.
    ServiceBack,
}

impl Kind {
    pub const ALL: [Kind; 4] = [
        Kind::PlanReady,
        Kind::Attention,
        Kind::ServiceDown,
        Kind::ServiceBack,
    ];

    /// The `k` value. For the kinds under N4 it is also the key of `NOTIFY_SENT{k}`.
    pub fn key(self) -> &'static str {
        match self {
            Kind::PlanReady => "plan_ready",
            Kind::Attention => "attention",
            Kind::ServiceDown => "service_down",
            Kind::ServiceBack => "service_back",
        }
    }
}

/// N1/N2: the serialized body for a kind. Compact JSON with exactly the keys `k`, `t`, `u`, in that order.
/// Takes no account data by construction.
pub fn payload(kind: Kind) -> &'static [u8] {
    match kind {
        Kind::PlanReady => {
            r#"{"k":"plan_ready","t":"검토할 계획이 있습니다","u":"/#/rebalance"}"#.as_bytes()
        }
        Kind::Attention => {
            r#"{"k":"attention","t":"확인할 일이 있습니다","u":"/#/home"}"#.as_bytes()
        }
        Kind::ServiceDown => {
            r#"{"k":"service_down","t":"서비스가 제대로 돌지 않습니다","u":"/#/home"}"#.as_bytes()
        }
        Kind::ServiceBack => {
            r#"{"k":"service_back","t":"서비스가 꺼졌다가 다시 켜졌습니다","u":"/#/home"}"#
                .as_bytes()
        }
    }
}

/// N4 rate rule: true when `kind` may be sent now, given the time of its last `NOTIFY_SENT` (unix seconds).
/// A last-sent time in the future (clock moved back) blocks the send rather than allowing it.
pub fn may_send(last_sent_unix: Option<i64>, now_unix: i64) -> bool {
    match last_sent_unix {
        None => true,
        Some(last) => now_unix >= last && now_unix - last >= MIN_RESEND_SECS,
    }
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/// Error values carry a fixed reason only, never a key, endpoint or response body.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NotifyError {
    /// The subscription JSON or one of its keys is malformed.
    BadSubscription,
    /// The endpoint is not an allowed push host (N5).
    EndpointNotAllowed,
    /// The VAPID private key is malformed.
    BadVapidKey,
    /// The VAPID subject is not a `mailto:` or `https:` URI.
    BadVapidSubject,
    /// The plaintext does not fit one record.
    PayloadTooLarge,
    /// The OS random source failed.
    Random,
    /// Encryption failed.
    Crypto,
    /// The connection or request failed before a status was received.
    Transport,
    /// The push service said the subscription is gone (404 or 410). The caller should drop it.
    SubscriptionGone,
    /// The push service answered with another non-success status.
    Rejected(u16),
}

impl std::fmt::Display for NotifyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            NotifyError::BadSubscription => write!(f, "bad subscription"),
            NotifyError::EndpointNotAllowed => write!(f, "endpoint not allowed"),
            NotifyError::BadVapidKey => write!(f, "bad VAPID key"),
            NotifyError::BadVapidSubject => write!(f, "bad VAPID subject"),
            NotifyError::PayloadTooLarge => write!(f, "payload too large"),
            NotifyError::Random => write!(f, "random source failed"),
            NotifyError::Crypto => write!(f, "encryption failed"),
            NotifyError::Transport => write!(f, "transport failure"),
            NotifyError::SubscriptionGone => write!(f, "subscription gone"),
            NotifyError::Rejected(s) => write!(f, "rejected with status {s}"),
        }
    }
}

impl std::error::Error for NotifyError {}

// ---------------------------------------------------------------------------------------------
// Subscription and endpoint policy
// ---------------------------------------------------------------------------------------------

/// A browser push subscription as stored by the gateway.
#[derive(Clone, PartialEq, Eq)]
pub struct Subscription {
    pub endpoint: String,
    /// The user agent's P-256 public key, uncompressed SEC1 (65 bytes).
    pub p256dh: Vec<u8>,
    /// The 16-byte authentication secret.
    pub auth: Vec<u8>,
}

// The derived Debug would print the endpoint, which is a bearer capability. Keep it out of logs.
impl std::fmt::Debug for Subscription {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Subscription(..)")
    }
}

impl Subscription {
    /// Parses the standard `PushSubscription.toJSON()` shape: `{"endpoint":..,"keys":{"p256dh":..,"auth":..}}`.
    /// Validates the key material and the endpoint against the production host policy.
    pub fn from_json(json: &str) -> Result<Self, NotifyError> {
        let v: serde_json::Value =
            serde_json::from_str(json).map_err(|_| NotifyError::BadSubscription)?;
        let endpoint = v
            .get("endpoint")
            .and_then(|x| x.as_str())
            .ok_or(NotifyError::BadSubscription)?;
        let keys = v.get("keys").ok_or(NotifyError::BadSubscription)?;
        let dec = |name: &str| -> Result<Vec<u8>, NotifyError> {
            let s = keys
                .get(name)
                .and_then(|x| x.as_str())
                .ok_or(NotifyError::BadSubscription)?;
            B64.decode(s.trim_end_matches('='))
                .map_err(|_| NotifyError::BadSubscription)
        };
        Self::new(endpoint.to_string(), dec("p256dh")?, dec("auth")?)
    }

    /// Builds a subscription after checking the key lengths, that the key is a point on P-256, and the endpoint host.
    pub fn new(endpoint: String, p256dh: Vec<u8>, auth: Vec<u8>) -> Result<Self, NotifyError> {
        if auth.len() != 16 || p256dh.len() != 65 || PublicKey::from_sec1_bytes(&p256dh).is_err() {
            return Err(NotifyError::BadSubscription);
        }
        HostPolicy::Production.check(&endpoint)?;
        Ok(Subscription {
            endpoint,
            p256dh,
            auth,
        })
    }
}

/// Which endpoints the sender may contact (N5).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostPolicy {
    /// HTTPS to the Apple, FCM and Mozilla push services only (narrower than the M5 probe, which allowed *.push.apple.com: fails closed).
    Production,
    /// Plain HTTP to a loopback stub. Only compiled for tests.
    #[cfg(test)]
    LoopbackStub,
}

impl HostPolicy {
    fn check(self, endpoint: &str) -> Result<(), NotifyError> {
        match self {
            HostPolicy::Production => {
                let rest = endpoint
                    .strip_prefix("https://")
                    .ok_or(NotifyError::EndpointNotAllowed)?;
                let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
                // No userinfo, no port, no empty host: only a bare host name is accepted.
                if authority.is_empty() || authority.contains(['@', ':', '\\', ' ']) {
                    return Err(NotifyError::EndpointNotAllowed);
                }
                let host = authority.to_ascii_lowercase();
                let allowed = matches!(
                    host.as_str(),
                    "web.push.apple.com"
                        | "fcm.googleapis.com"
                        | "updates.push.services.mozilla.com"
                );
                if allowed {
                    Ok(())
                } else {
                    Err(NotifyError::EndpointNotAllowed)
                }
            }
            #[cfg(test)]
            HostPolicy::LoopbackStub => {
                let rest = endpoint
                    .strip_prefix("http://127.0.0.1:")
                    .ok_or(NotifyError::EndpointNotAllowed)?;
                let port = rest.split('/').next().unwrap_or("");
                if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) {
                    Ok(())
                } else {
                    Err(NotifyError::EndpointNotAllowed)
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// RFC 8291 encryption
// ---------------------------------------------------------------------------------------------

fn random_bytes<const N: usize>() -> Result<[u8; N], NotifyError> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|_| NotifyError::Random)?;
    Ok(b)
}

fn random_secret_key() -> Result<SecretKey, NotifyError> {
    // A uniformly random 32-byte string is a valid P-256 scalar except with negligible probability; retry then.
    for _ in 0..8 {
        let b = random_bytes::<32>()?;
        if let Ok(k) = SecretKey::from_slice(&b) {
            return Ok(k);
        }
    }
    Err(NotifyError::Random)
}

/// Encrypts `plaintext` for `sub` with a fresh salt and sender key (RFC 8291, aes128gcm content coding).
/// Returns the complete request body: the RFC 8188 header followed by the one encrypted record.
pub fn encrypt(sub: &Subscription, plaintext: &[u8]) -> Result<Vec<u8>, NotifyError> {
    let salt = random_bytes::<16>()?;
    let sender = random_secret_key()?;
    encrypt_with(&sub.p256dh, &sub.auth, plaintext, &sender, &salt)
}

/// RFC 8291 encryption with an explicit sender key and salt. Public so the RFC test vector can drive it;
/// production code uses [`encrypt`].
pub fn encrypt_with(
    ua_public: &[u8],
    auth_secret: &[u8],
    plaintext: &[u8],
    sender: &SecretKey,
    salt: &[u8; 16],
) -> Result<Vec<u8>, NotifyError> {
    if ua_public.len() != 65 || auth_secret.len() != 16 {
        return Err(NotifyError::BadSubscription);
    }
    if plaintext.len() > MAX_PLAINTEXT {
        return Err(NotifyError::PayloadTooLarge);
    }
    let ua_pub = PublicKey::from_sec1_bytes(ua_public).map_err(|_| NotifyError::BadSubscription)?;
    let as_pub_point = sender.public_key().to_sec1_bytes();
    let as_pub: &[u8] = &as_pub_point;
    if as_pub.len() != 65 {
        return Err(NotifyError::Crypto);
    }

    let shared = sender.diffie_hellman(&ua_pub);

    // IKM = HKDF(salt = auth_secret, ikm = ECDH, info = "WebPush: info\0" || ua_public || as_public, 32)
    let mut key_info = Vec::with_capacity(14 + 65 + 65);
    key_info.extend_from_slice(b"WebPush: info\0");
    key_info.extend_from_slice(ua_public);
    key_info.extend_from_slice(as_pub);
    let hk = Hkdf::<Sha256>::new(Some(auth_secret), shared.raw_secret_bytes());
    let mut ikm = [0u8; 32];
    hk.expand(&key_info, &mut ikm)
        .map_err(|_| NotifyError::Crypto)?;

    // CEK and nonce from HKDF(salt, IKM) per RFC 8188.
    let hk = Hkdf::<Sha256>::new(Some(salt), &ikm);
    let mut cek = [0u8; 16];
    let mut nonce = [0u8; 12];
    hk.expand(b"Content-Encoding: aes128gcm\0", &mut cek)
        .map_err(|_| NotifyError::Crypto)?;
    hk.expand(b"Content-Encoding: nonce\0", &mut nonce)
        .map_err(|_| NotifyError::Crypto)?;

    // Single (last) record: plaintext followed by the 0x02 delimiter.
    let mut record = Vec::with_capacity(plaintext.len() + 1);
    record.extend_from_slice(plaintext);
    record.push(0x02);

    let cipher = Aes128Gcm::new_from_slice(&cek).map_err(|_| NotifyError::Crypto)?;
    let nonce =
        Nonce::<aes_gcm::aead::consts::U12>::try_from(&nonce[..]).map_err(|_| NotifyError::Crypto);
    let nonce = nonce.map_err(|_| NotifyError::Crypto)?;
    let ct = cipher
        .encrypt(&nonce, record.as_slice())
        .map_err(|_| NotifyError::Crypto)?;

    // RFC 8188 header: salt(16) || record size (u32 BE) || idlen (1) || keyid (the sender public key).
    let mut out = Vec::with_capacity(16 + 4 + 1 + 65 + ct.len());
    out.extend_from_slice(salt);
    out.extend_from_slice(&RECORD_SIZE.to_be_bytes());
    out.push(65);
    out.extend_from_slice(as_pub);
    out.extend_from_slice(&ct);
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// RFC 8292 VAPID
// ---------------------------------------------------------------------------------------------

/// The server's VAPID identity. The private key is read from the Keychain by the gateway and handed over as raw bytes.
pub struct VapidKey {
    signing: ecdsa::SigningKey,
    subject: String,
}

impl VapidKey {
    /// `private_key` is the raw 32-byte P-256 scalar. `subject` is the `mailto:` or `https:` contact URI (RFC 8292 `sub`).
    pub fn from_private_bytes(private_key: &[u8], subject: &str) -> Result<Self, NotifyError> {
        let signing =
            ecdsa::SigningKey::from_slice(private_key).map_err(|_| NotifyError::BadVapidKey)?;
        if !(subject.starts_with("mailto:") || subject.starts_with("https://")) {
            return Err(NotifyError::BadVapidSubject);
        }
        Ok(VapidKey {
            signing,
            subject: subject.to_string(),
        })
    }

    /// Generates a fresh key. Used by the owner-side setup, not by sending.
    pub fn generate_private_bytes() -> Result<[u8; 32], NotifyError> {
        let k = random_secret_key()?;
        let mut out = [0u8; 32];
        out.copy_from_slice(&k.to_bytes());
        Ok(out)
    }

    /// The uncompressed public key, base64url without padding: the value browsers call `applicationServerKey`.
    pub fn public_key_b64(&self) -> String {
        let point = PublicKey::from(self.signing.verifying_key()).to_sec1_bytes();
        B64.encode(point)
    }

    /// The `Authorization` header value for a push to `endpoint`, valid until `exp_unix` (RFC 8292: at most 24 hours ahead).
    /// Form: `vapid t=<jwt>, k=<public key>`.
    pub fn authorization(&self, endpoint: &str, exp_unix: u64) -> Result<String, NotifyError> {
        let aud = origin_of(endpoint).ok_or(NotifyError::EndpointNotAllowed)?;
        let header = B64.encode(r#"{"typ":"JWT","alg":"ES256"}"#);
        let claims = serde_json::json!({ "aud": aud, "exp": exp_unix, "sub": self.subject });
        let claims = B64.encode(claims.to_string());
        let signing_input = format!("{header}.{claims}");
        let sig: ecdsa::Signature = self.signing.sign(signing_input.as_bytes());
        let sig = B64.encode(sig.to_bytes());
        Ok(format!(
            "vapid t={signing_input}.{sig}, k={}",
            self.public_key_b64()
        ))
    }
}

/// `scheme://host[:port]` of an endpoint URL, as the JWT `aud` claim wants it.
fn origin_of(endpoint: &str) -> Option<String> {
    let (scheme, rest) = endpoint.split_once("://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() {
        return None;
    }
    Some(format!("{scheme}://{authority}"))
}

// ---------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------

/// Sends notifications to stored subscriptions. Holds the VAPID identity and one HTTP agent.
pub struct Sender {
    vapid: VapidKey,
    agent: ureq::Agent,
    policy: HostPolicy,
}

impl Sender {
    /// A sender for production: HTTPS to the allowed push hosts only.
    pub fn new(vapid: VapidKey) -> Self {
        Self::with_policy(vapid, HostPolicy::Production)
    }

    fn with_policy(vapid: VapidKey, policy: HostPolicy) -> Self {
        use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
        // Both settings are required: the default root store panics on the first HTTPS call in this build.
        let tls = TlsConfig::builder()
            .provider(TlsProvider::NativeTls)
            .root_certs(RootCerts::PlatformVerifier)
            .build();
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .tls_config(tls)
            .http_status_as_error(false)
            .max_redirects(0)
            .proxy(None)
            .timeout_global(Some(Duration::from_secs(15)))
            .build()
            .into();
        Sender {
            vapid,
            agent,
            policy,
        }
    }

    /// Encrypts and posts the fixed payload for `kind`. `now_unix` sets the VAPID expiry (12 hours).
    /// This function does no ledger work: for a kind under N4 the caller has already committed `NOTIFY_SENT{k}`.
    pub fn send(&self, sub: &Subscription, kind: Kind, now_unix: u64) -> Result<(), NotifyError> {
        self.policy.check(&sub.endpoint)?;
        let body = encrypt(sub, payload(kind))?;
        let auth = self
            .vapid
            .authorization(&sub.endpoint, now_unix + 12 * 60 * 60)?;
        let resp = self
            .agent
            .post(&sub.endpoint)
            .header("Authorization", &auth)
            .header("Content-Encoding", "aes128gcm")
            .header("Content-Type", "application/octet-stream")
            .header("TTL", "86400")
            .header("Urgency", "high")
            .send(&body[..])
            .map_err(|_| NotifyError::Transport)?;
        match resp.status().as_u16() {
            200..=299 => Ok(()),
            404 | 410 => Err(NotifyError::SubscriptionGone),
            s => Err(NotifyError::Rejected(s)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn b64(s: &str) -> Vec<u8> {
        B64.decode(s).unwrap()
    }

    // N6: byte-exact serialization of every kind against the contract table.
    #[test]
    fn payload_bytes_match_contract_table() {
        assert_eq!(
            payload(Kind::PlanReady),
            "{\"k\":\"plan_ready\",\"t\":\"검토할 계획이 있습니다\",\"u\":\"/#/rebalance\"}"
                .as_bytes()
        );
        assert_eq!(
            payload(Kind::Attention),
            "{\"k\":\"attention\",\"t\":\"확인할 일이 있습니다\",\"u\":\"/#/home\"}".as_bytes()
        );
        assert_eq!(
            payload(Kind::ServiceDown),
            "{\"k\":\"service_down\",\"t\":\"서비스가 제대로 돌지 않습니다\",\"u\":\"/#/home\"}"
                .as_bytes()
        );
        assert_eq!(
            payload(Kind::ServiceBack),
            "{\"k\":\"service_back\",\"t\":\"서비스가 꺼졌다가 다시 켜졌습니다\",\"u\":\"/#/home\"}"
                .as_bytes()
        );
        assert_eq!(Kind::ALL.len(), 4);
    }

    #[test]
    fn every_kind_has_exactly_keys_k_t_u_and_k_matches() {
        for kind in Kind::ALL {
            let v: serde_json::Value = serde_json::from_slice(payload(kind)).unwrap();
            let keys: Vec<&str> = v.as_object().unwrap().keys().map(|s| s.as_str()).collect();
            assert_eq!(keys, ["k", "t", "u"]);
            assert_eq!(v["k"], kind.key());
        }
    }

    // N3: no digits, so no amounts, quantities, codes, times or counts can be in a body.
    #[test]
    fn payloads_contain_no_digits() {
        for kind in Kind::ALL {
            assert!(!payload(kind).iter().any(|b| b.is_ascii_digit()));
        }
    }

    #[test]
    fn rate_rule_is_six_hours() {
        assert!(may_send(None, 100));
        assert!(!may_send(Some(1000), 1000 + MIN_RESEND_SECS - 1));
        assert!(may_send(Some(1000), 1000 + MIN_RESEND_SECS));
        assert!(
            !may_send(Some(1000), 999),
            "clock moved back must not allow a send"
        );
    }

    // RFC 8291 Appendix A.
    #[test]
    fn rfc8291_test_vector() {
        let plaintext = b"When I grow up, I want to be a watermelon";
        let as_priv =
            SecretKey::from_slice(&b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw")).unwrap();
        let ua_pub = b64(
            "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        );
        let auth = b64("BTBZMqHH6r4Tts7J_aSIgg");
        let salt: [u8; 16] = b64("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap();
        let expected = b64(
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
        );
        let got = encrypt_with(&ua_pub, &auth, plaintext, &as_priv, &salt).unwrap();
        assert_eq!(got, expected);
        // the sender public key in the RFC matches the private key
        assert_eq!(
            sender_pub(&as_priv),
            b64(
                "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"
            )
        );
    }

    fn sender_pub(k: &SecretKey) -> Vec<u8> {
        k.public_key().to_sec1_bytes().to_vec()
    }

    // Decrypts a body the way a user agent does, to check that fresh random encryption round-trips.
    fn decrypt_as_ua(ua_priv: &SecretKey, auth: &[u8], body: &[u8]) -> Vec<u8> {
        let salt = &body[..16];
        assert_eq!(
            u32::from_be_bytes(body[16..20].try_into().unwrap()),
            RECORD_SIZE
        );
        assert_eq!(body[20], 65);
        let as_pub = &body[21..86];
        let ct = &body[86..];
        let ua_pub = ua_priv.public_key().to_sec1_bytes();
        let shared = ua_priv.diffie_hellman(&PublicKey::from_sec1_bytes(as_pub).unwrap());
        let mut info = b"WebPush: info\0".to_vec();
        info.extend_from_slice(&ua_pub);
        info.extend_from_slice(as_pub);
        let mut ikm = [0u8; 32];
        Hkdf::<Sha256>::new(Some(auth), shared.raw_secret_bytes())
            .expand(&info, &mut ikm)
            .unwrap();
        let hk = Hkdf::<Sha256>::new(Some(salt), &ikm);
        let mut cek = [0u8; 16];
        let mut nonce = [0u8; 12];
        hk.expand(b"Content-Encoding: aes128gcm\0", &mut cek)
            .unwrap();
        hk.expand(b"Content-Encoding: nonce\0", &mut nonce).unwrap();
        let cipher = Aes128Gcm::new_from_slice(&cek).unwrap();
        let n = Nonce::<aes_gcm::aead::consts::U12>::try_from(&nonce[..]).unwrap();
        let mut pt = cipher.decrypt(&n, ct).unwrap();
        assert_eq!(pt.pop(), Some(0x02));
        pt
    }

    fn test_subscription(endpoint: &str) -> (Subscription, SecretKey, [u8; 16]) {
        let ua = random_secret_key().unwrap();
        let auth = random_bytes::<16>().unwrap();
        let sub = Subscription {
            endpoint: endpoint.to_string(),
            p256dh: ua.public_key().to_sec1_bytes().to_vec(),
            auth: auth.to_vec(),
        };
        (sub, ua, auth)
    }

    #[test]
    fn random_encryption_round_trips_and_differs_each_time() {
        let (sub, ua, auth) = test_subscription("https://web.push.apple.com/x");
        let a = encrypt(&sub, payload(Kind::PlanReady)).unwrap();
        let b = encrypt(&sub, payload(Kind::PlanReady)).unwrap();
        assert_ne!(a, b);
        assert_eq!(decrypt_as_ua(&ua, &auth, &a), payload(Kind::PlanReady));
    }

    #[test]
    fn oversized_plaintext_is_refused() {
        let (sub, _, _) = test_subscription("https://web.push.apple.com/x");
        assert_eq!(
            encrypt(&sub, &vec![b'a'; MAX_PLAINTEXT + 1]),
            Err(NotifyError::PayloadTooLarge)
        );
        assert!(encrypt(&sub, &vec![b'a'; MAX_PLAINTEXT]).is_ok());
    }

    // RFC 8292 JWT structure and signature, verified with the public key in the header.
    #[test]
    fn vapid_jwt_verifies() {
        use p256::ecdsa::signature::Verifier;
        let key = VapidKey::from_private_bytes(
            &VapidKey::generate_private_bytes().unwrap(),
            "mailto:ops@example.invalid",
        )
        .unwrap();
        let h = key
            .authorization("https://fcm.googleapis.com/fcm/send/abc", 1_700_000_000)
            .unwrap();
        let rest = h.strip_prefix("vapid t=").unwrap();
        let (jwt, k) = rest.split_once(", k=").unwrap();
        assert_eq!(k, key.public_key_b64());
        let parts: Vec<&str> = jwt.split('.').collect();
        assert_eq!(parts.len(), 3);
        assert_eq!(b64(parts[0]), br#"{"typ":"JWT","alg":"ES256"}"#);
        let claims: serde_json::Value = serde_json::from_slice(&b64(parts[1])).unwrap();
        assert_eq!(claims["aud"], "https://fcm.googleapis.com");
        assert_eq!(claims["exp"], 1_700_000_000u64);
        assert_eq!(claims["sub"], "mailto:ops@example.invalid");
        let vk = ecdsa::VerifyingKey::from_sec1_bytes(&b64(k)).unwrap();
        let sig = ecdsa::Signature::from_slice(&b64(parts[2])).unwrap();
        assert!(
            vk.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig)
                .is_ok()
        );
    }

    #[test]
    fn vapid_rejects_bad_inputs() {
        assert!(matches!(
            VapidKey::from_private_bytes(&[0u8; 32], "mailto:a@b.invalid"),
            Err(NotifyError::BadVapidKey)
        ));
        let k = VapidKey::generate_private_bytes().unwrap();
        assert!(matches!(
            VapidKey::from_private_bytes(&k, "ops"),
            Err(NotifyError::BadVapidSubject)
        ));
    }

    #[test]
    fn production_host_policy() {
        let ok = |e: &str| HostPolicy::Production.check(e).is_ok();
        assert!(ok("https://web.push.apple.com/abc"));
        assert!(ok("https://fcm.googleapis.com/fcm/send/abc"));
        assert!(ok("https://updates.push.services.mozilla.com/wpush/v2/abc"));
        assert!(ok("https://WEB.PUSH.APPLE.COM/abc"));
        assert!(!ok("http://web.push.apple.com/abc"));
        assert!(!ok("https://evil.example/abc"));
        assert!(!ok("https://web.push.apple.com.evil.example/abc"));
        assert!(!ok("https://web.push.apple.com@evil.example/abc"));
        assert!(!ok("https://web.push.apple.com:8443/abc"));
        assert!(!ok("https://fcm.googleapis.com\\@evil.example/"));
        assert!(!ok("https://"));
        assert!(!ok("https://evil.example/?https://web.push.apple.com/"));
    }

    #[test]
    fn subscription_json_parsing() {
        let ua = random_secret_key().unwrap();
        let p = B64.encode(ua.public_key().to_sec1_bytes());
        let a = B64.encode(random_bytes::<16>().unwrap());
        let good = format!(
            r#"{{"endpoint":"https://web.push.apple.com/x","keys":{{"p256dh":"{p}","auth":"{a}"}}}}"#
        );
        let sub = Subscription::from_json(&good).unwrap();
        assert_eq!(format!("{sub:?}"), "Subscription(..)");
        let bad_host = good.replace("web.push.apple.com", "evil.example");
        assert_eq!(
            Subscription::from_json(&bad_host),
            Err(NotifyError::EndpointNotAllowed)
        );
        assert_eq!(
            Subscription::from_json(&good.replace(&p, "AAAA")),
            Err(NotifyError::BadSubscription)
        );
        assert_eq!(
            Subscription::from_json("{}"),
            Err(NotifyError::BadSubscription)
        );
    }

    /// One-shot local HTTP stub: answers `status`, returns the raw request bytes.
    fn stub(status: u16) -> (String, std::thread::JoinHandle<Vec<u8>>) {
        stub_with(status, String::new())
    }

    fn stub_with(status: u16, extra: String) -> (String, std::thread::JoinHandle<Vec<u8>>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "http://127.0.0.1:{}/push/abc",
            l.local_addr().unwrap().port()
        );
        let h = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = s.read(&mut chunk).unwrap();
                buf.extend_from_slice(&chunk[..n]);
                if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..p]).to_ascii_lowercase();
                    let len: usize = head
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length:"))
                        .map(|v| v.trim().parse().unwrap())
                        .unwrap_or(0);
                    if buf.len() >= p + 4 + len {
                        break;
                    }
                }
                if n == 0 {
                    break;
                }
            }
            let _ = write!(
                s,
                "HTTP/1.1 {status} X\r\n{extra}content-length: 0\r\nconnection: close\r\n\r\n"
            );
            buf
        });
        (url, h)
    }

    fn test_sender() -> Sender {
        let k = VapidKey::from_private_bytes(
            &VapidKey::generate_private_bytes().unwrap(),
            "mailto:ops@example.invalid",
        )
        .unwrap();
        Sender::with_policy(k, HostPolicy::LoopbackStub)
    }

    #[test]
    fn send_posts_encrypted_body_with_vapid_headers_to_stub() {
        let (url, h) = stub(201);
        let (sub, ua, auth) = test_subscription(&url);
        test_sender()
            .send(&sub, Kind::Attention, 1_700_000_000)
            .unwrap();
        let raw = h.join().unwrap();
        let p = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let head = String::from_utf8_lossy(&raw[..p]).to_ascii_lowercase();
        assert!(head.starts_with("post /push/abc"));
        assert!(head.contains("content-encoding: aes128gcm"));
        assert!(head.contains("authorization: vapid t="));
        assert!(head.contains("ttl: 86400"));
        assert_eq!(
            decrypt_as_ua(&ua, &auth, &raw[p + 4..]),
            payload(Kind::Attention)
        );
    }

    #[test]
    fn send_maps_statuses() {
        for (status, want) in [
            (410, NotifyError::SubscriptionGone),
            (404, NotifyError::SubscriptionGone),
            (429, NotifyError::Rejected(429)),
            (500, NotifyError::Rejected(500)),
        ] {
            let (url, h) = stub(status);
            let (sub, _, _) = test_subscription(&url);
            assert_eq!(
                test_sender().send(&sub, Kind::PlanReady, 1).unwrap_err(),
                want
            );
            h.join().unwrap();
        }
    }

    #[test]
    fn send_refuses_disallowed_endpoint_without_connecting() {
        let k = VapidKey::from_private_bytes(
            &VapidKey::generate_private_bytes().unwrap(),
            "mailto:ops@example.invalid",
        )
        .unwrap();
        let s = Sender::new(k);
        let (sub, _, _) = test_subscription("https://evil.example/x");
        assert_eq!(
            s.send(&sub, Kind::PlanReady, 1),
            Err(NotifyError::EndpointNotAllowed)
        );
    }

    #[test]
    fn production_sender_sets_both_tls_options_and_no_proxy() {
        // The default root store panics on first HTTPS use, so both settings must be present.
        use ureq::tls::{RootCerts, TlsProvider};
        let k = VapidKey::from_private_bytes(
            &VapidKey::generate_private_bytes().unwrap(),
            "mailto:ops@example.invalid",
        )
        .unwrap();
        let s = Sender::new(k);
        let cfg = s.agent.config();
        assert!(matches!(
            cfg.tls_config().provider(),
            TlsProvider::NativeTls
        ));
        assert!(matches!(
            cfg.tls_config().root_certs(),
            RootCerts::PlatformVerifier
        ));
        assert_eq!(cfg.max_redirects(), 0);
        assert!(cfg.proxy().is_none());
    }

    #[test]
    fn redirects_are_not_followed() {
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        target.set_nonblocking(true).unwrap();
        let loc = format!(
            "http://127.0.0.1:{}/other",
            target.local_addr().unwrap().port()
        );
        let (url, h) = stub_with(302, format!("location: {loc}\r\n"));
        let (sub, _, _) = test_subscription(&url);
        assert_eq!(
            test_sender().send(&sub, Kind::PlanReady, 1).unwrap_err(),
            NotifyError::Rejected(302)
        );
        h.join().unwrap();
        std::thread::sleep(Duration::from_millis(200));
        assert!(
            target.accept().is_err(),
            "redirect target must not be contacted"
        );
    }

    #[test]
    fn encrypt_with_checks_input_lengths() {
        let sk = random_secret_key().unwrap();
        let ua = random_secret_key().unwrap();
        let full = ua.public_key().to_sec1_bytes();
        assert!(encrypt_with(&full, &[0u8; 15], b"x", &sk, &[0u8; 16]).is_err());
        assert!(encrypt_with(&full[..33], &[0u8; 16], b"x", &sk, &[0u8; 16]).is_err());
    }
}
