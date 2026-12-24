//! The real WebAuthn path (webauthn-rs) against a software authenticator built here: a P-256 key, hand-encoded CBOR and the
//! byte layouts of the WebAuthn spec. Checks that user verification, origin, RP ID, challenge reuse and signatures are all
//! enforced, and that the HTTP login, enrollment and target step-up work with real signatures.

mod common;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use common::*;
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use pbl_gateway::authn::{Authn, AuthnError, StoredCred, WebauthnAuthn};
use pbl_gateway::http::{App, router};
use pbl_gateway::push::WebPush;
use pbl_gateway::session::AuthState;
use pbl_toss_fake::Scenario;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;

const RP: &str = "pbl.example.ts.net";

// ---- a minimal CBOR writer (definite lengths, small values)

fn head(major: u8, n: u64) -> Vec<u8> {
    let m = major << 5;
    match n {
        0..=23 => vec![m | n as u8],
        24..=255 => vec![m | 24, n as u8],
        256..=65_535 => vec![m | 25, (n >> 8) as u8, n as u8],
        _ => unreachable!("test values are small"),
    }
}
fn uint(n: u64) -> Vec<u8> {
    head(0, n)
}
fn nint(n: u64) -> Vec<u8> {
    head(1, n - 1)
}
fn bytes(b: &[u8]) -> Vec<u8> {
    [head(2, b.len() as u64), b.to_vec()].concat()
}
fn text(s: &str) -> Vec<u8> {
    [head(3, s.len() as u64), s.as_bytes().to_vec()].concat()
}
fn map(entries: Vec<(Vec<u8>, Vec<u8>)>) -> Vec<u8> {
    let mut out = head(5, entries.len() as u64);
    for (k, v) in entries {
        out.extend(k);
        out.extend(v);
    }
    out
}

struct Authenticator {
    key: SigningKey,
    cred_id: Vec<u8>,
    counter: u32,
}

impl Authenticator {
    fn new() -> Authenticator {
        // a random scalar below the group order, with overwhelming probability
        let mut raw = [0u8; 32];
        raw[0] = 0x01;
        getrandom::fill(&mut raw[1..]).unwrap();
        let mut id = [0u8; 16];
        getrandom::fill(&mut id).unwrap();
        Authenticator {
            key: SigningKey::from_bytes((&raw).into()).unwrap(),
            cred_id: id.to_vec(),
            counter: 0,
        }
    }

    fn id(&self) -> String {
        B64.encode(&self.cred_id)
    }

    fn cose_key(&self) -> Vec<u8> {
        let point = self.key.verifying_key().to_sec1_point(false);
        map(vec![
            (uint(1), uint(2)),
            (uint(3), nint(7)),
            (nint(1), uint(1)),
            (nint(2), bytes(point.x().unwrap())),
            (nint(3), bytes(point.y().unwrap())),
        ])
    }

    fn client_data(kind: &str, challenge: &str, origin: &str) -> Vec<u8> {
        serde_json::to_vec(
            &json!({"type": kind, "challenge": challenge, "origin": origin, "crossOrigin": false}),
        )
        .unwrap()
    }

    /// `flags`: bit 0 user present, bit 2 user verified.
    fn register(&mut self, challenge: &str, origin: &str, rp: &str, flags: u8) -> Value {
        let mut auth = Sha256::digest(rp.as_bytes()).to_vec();
        auth.push(flags | 0x40); // attested credential data follows
        auth.extend(self.counter.to_be_bytes());
        auth.extend([0u8; 16]); // aaguid
        auth.extend((self.cred_id.len() as u16).to_be_bytes());
        auth.extend(&self.cred_id);
        auth.extend(self.cose_key());
        let att = map(vec![
            (text("fmt"), text("none")),
            (text("attStmt"), map(vec![])),
            (text("authData"), bytes(&auth)),
        ]);
        let cd = Self::client_data("webauthn.create", challenge, origin);
        json!({
            "id": self.id(), "rawId": self.id(), "type": "public-key",
            "response": {"attestationObject": B64.encode(att), "clientDataJSON": B64.encode(cd)},
            "extensions": {}
        })
    }

    fn assert(
        &mut self,
        challenge: &str,
        origin: &str,
        rp: &str,
        flags: u8,
        signer: Option<&SigningKey>,
    ) -> Value {
        self.counter += 1;
        let mut auth = Sha256::digest(rp.as_bytes()).to_vec();
        auth.push(flags);
        auth.extend(self.counter.to_be_bytes());
        let cd = Self::client_data("webauthn.get", challenge, origin);
        let signed = [auth.clone(), Sha256::digest(&cd).to_vec()].concat();
        let sig: Signature = signer.unwrap_or(&self.key).sign(&signed);
        json!({
            "id": self.id(), "rawId": self.id(), "type": "public-key",
            "response": {
                "authenticatorData": B64.encode(&auth), "clientDataJSON": B64.encode(cd),
                "signature": B64.encode(sig.to_der().as_bytes()), "userHandle": Value::Null
            },
            "extensions": {}
        })
    }
}

fn authn() -> WebauthnAuthn {
    WebauthnAuthn::new(RP, ORIGIN).unwrap()
}

fn challenge(options: &Value) -> String {
    options["publicKey"]["challenge"]
        .as_str()
        .unwrap()
        .to_string()
}

const UP_UV: u8 = 0x05;
const UP_ONLY: u8 = 0x01;

/// Enrolls `dev` and returns the stored credential.
fn enroll(a: &WebauthnAuthn, dev: &mut Authenticator, now: i64) -> StoredCred {
    let o = a.enroll_options(&[], now).unwrap();
    let r = dev.register(&challenge(&o), ORIGIN, RP, UP_UV);
    a.enroll_verify(&r, now + 1)
        .expect("a well-formed registration verifies")
}

#[test]
fn a_real_registration_and_login_verify() {
    let a = authn();
    let mut dev = Authenticator::new();
    let cred = enroll(&a, &mut dev, 1_000);
    assert_eq!(cred.id, dev.id());
    let o = a.login_options(std::slice::from_ref(&cred), 2_000).unwrap();
    // the options ask for user verification
    assert_eq!(o["publicKey"]["userVerification"], "required");
    let resp = dev.assert(&challenge(&o), ORIGIN, RP, UP_UV, None);
    let ok = a
        .login_verify(&resp, std::slice::from_ref(&cred), 2_001)
        .expect("login");
    assert_eq!(ok.credential_id, dev.id());
}

#[test]
fn login_without_user_verification_is_refused() {
    let a = authn();
    let mut dev = Authenticator::new();
    let cred = enroll(&a, &mut dev, 1_000);
    let o = a.login_options(std::slice::from_ref(&cred), 2_000).unwrap();
    let resp = dev.assert(&challenge(&o), ORIGIN, RP, UP_ONLY, None);
    assert_eq!(
        a.login_verify(&resp, std::slice::from_ref(&cred), 2_001)
            .err(),
        Some(AuthnError::NoUserVerification)
    );
}

#[test]
fn registration_without_user_verification_is_refused() {
    let a = authn();
    let mut dev = Authenticator::new();
    let o = a.enroll_options(&[], 1_000).unwrap();
    let r = dev.register(&challenge(&o), ORIGIN, RP, UP_ONLY);
    assert!(a.enroll_verify(&r, 1_001).is_err());
}

#[test]
fn the_wrong_origin_rp_id_or_challenge_is_refused() {
    let a = authn();
    let mut dev = Authenticator::new();
    let cred = enroll(&a, &mut dev, 1_000);
    let tries: Vec<(&str, &str, bool)> = vec![
        ("https://evil.example", RP, false),
        (ORIGIN, "evil.example", false),
        (ORIGIN, RP, true), // challenge swapped below
    ];
    for (origin, rp, swap) in tries {
        let o = a.login_options(std::slice::from_ref(&cred), 2_000).unwrap();
        let ch = challenge(&o);
        let signed_ch = if swap {
            B64.encode([7u8; 32])
        } else {
            ch.clone()
        };
        let mut resp = dev.assert(&signed_ch, origin, rp, UP_UV, None);
        if swap {
            // the response claims the pending challenge in clientData but signed another: build clientData with ch, sign over the wrong one
            let cd = Authenticator::client_data("webauthn.get", &ch, ORIGIN);
            resp["response"]["clientDataJSON"] = json!(B64.encode(cd));
        }
        assert!(
            a.login_verify(&resp, std::slice::from_ref(&cred), 2_001)
                .is_err(),
            "{origin} {rp} {swap}"
        );
    }
}

#[test]
fn a_signature_from_another_key_or_a_replayed_response_is_refused() {
    let a = authn();
    let mut dev = Authenticator::new();
    let cred = enroll(&a, &mut dev, 1_000);
    let other = Authenticator::new();
    let o = a.login_options(std::slice::from_ref(&cred), 2_000).unwrap();
    let forged = dev.assert(&challenge(&o), ORIGIN, RP, UP_UV, Some(&other.key));
    assert_eq!(
        a.login_verify(&forged, std::slice::from_ref(&cred), 2_001)
            .err(),
        Some(AuthnError::Rejected)
    );
    // the failed attempt used the challenge up; a good signature on it is now too late
    let late = dev.assert(&challenge(&o), ORIGIN, RP, UP_UV, None);
    assert!(
        a.login_verify(&late, std::slice::from_ref(&cred), 2_002)
            .is_err()
    );
    // a replay of a good response
    let o = a.login_options(std::slice::from_ref(&cred), 3_000).unwrap();
    let good = dev.assert(&challenge(&o), ORIGIN, RP, UP_UV, None);
    assert!(
        a.login_verify(&good, std::slice::from_ref(&cred), 3_001)
            .is_ok()
    );
    assert!(
        a.login_verify(&good, std::slice::from_ref(&cred), 3_002)
            .is_err()
    );
    // an expired challenge
    let o = a.login_options(std::slice::from_ref(&cred), 4_000).unwrap();
    let resp = dev.assert(&challenge(&o), ORIGIN, RP, UP_UV, None);
    assert!(
        a.login_verify(&resp, std::slice::from_ref(&cred), 4_000 + 5 * 60_000 + 1)
            .is_err()
    );
}

#[test]
fn a_credential_that_is_not_registered_does_not_log_in() {
    let a = authn();
    let mut dev = Authenticator::new();
    let cred = enroll(&a, &mut dev, 1_000);
    let mut stranger = Authenticator::new();
    let o = a.login_options(std::slice::from_ref(&cred), 2_000).unwrap();
    let resp = stranger.assert(&challenge(&o), ORIGIN, RP, UP_UV, None);
    assert!(
        a.login_verify(&resp, std::slice::from_ref(&cred), 2_001)
            .is_err()
    );
    // and with no registered credential there is no login at all
    assert_eq!(
        a.login_options(&[], 3_000).err(),
        Some(AuthnError::NoCredentials)
    );
}

// ---- over HTTP with the real ceremony

async fn real_web() -> (Web, Authenticator) {
    let h = start(Scenario::baseline_fixed(T0)).await;
    let app = Arc::new(App {
        gw: h.gw.clone(),
        storage_dir: h.dir.clone(),
        auth: AuthState::open(&h.dir),
        authn: Box::new(authn()),
        webpush: Arc::new(WebPush::open(&h.dir)),
        life_plan: Arc::new(pbl_gateway::life_plan::LifePlan::new(&h.dir)),
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let r = router(app.clone());
    tokio::spawn(async move {
        axum::serve(listener, r).await.unwrap();
    });
    let app_dir = tempdir("app");
    (
        Web {
            h,
            app,
            addr,
            app_dir,
        },
        Authenticator::new(),
    )
}

async fn real_login(
    w: &Web,
    dev: &mut Authenticator,
    purpose: Option<&str>,
    cookie: Option<&str>,
    flags: u8,
) -> Resp {
    let o = w.req("POST", "/api/v1/auth/options", None, None).await;
    assert_eq!(o.status, 200, "{}", o.text());
    let resp = dev.assert(&challenge(&o.json()), ORIGIN, RP, flags, None);
    let mut body = json!({"credential": resp});
    if let Some(p) = purpose {
        body["purpose"] = json!(p);
    }
    w.req(
        "POST",
        "/api/v1/auth/verify",
        cookie,
        Some(&body.to_string()),
    )
    .await
}

#[tokio::test(flavor = "multi_thread")]
async fn http_enrollment_login_and_target_step_up_with_real_signatures() {
    let (w, mut dev) = real_web().await;
    // enrollment with the owner's one-time code
    let (code, _) = w.app.auth.issue_enroll_code(w.h.clock_ms());
    let o = w
        .req(
            "POST",
            "/api/v1/enroll/options",
            None,
            Some(&json!({"code": code}).to_string()),
        )
        .await;
    assert_eq!(o.status, 200, "{}", o.text());
    let reg = dev.register(&challenge(&o.json()), ORIGIN, RP, UP_UV);
    let v = w
        .req(
            "POST",
            "/api/v1/enroll/verify",
            None,
            Some(&json!({"code": code, "credential": reg}).to_string()),
        )
        .await;
    assert_eq!(v.status, 204, "{}", v.text());
    // SEC2: registered but not usable until the Mac approves it
    assert_eq!(w.h.count("PASSKEY_ENROLLED"), 0);
    assert!(w.app.auth.active_creds().is_empty());
    let (fp, _) = w.app.auth.pending(w.h.clock_ms()).unwrap();
    // the fingerprint the phone shows is computed from the credential id it sent
    let sent = reg["rawId"].as_str().or(reg["id"].as_str()).unwrap();
    assert_eq!(fp, pbl_gateway::session::fingerprint(sent));
    w.approve_pending();
    assert_eq!(w.h.count("PASSKEY_ENROLLED"), 1);

    // UV=0 gets no session
    let r = real_login(&w, &mut dev, None, None, UP_ONLY).await;
    assert_eq!(r.status, 403, "{}", r.text());
    assert_eq!(r.json()["error"], "UV_REQUIRED");
    assert!(r.header("set-cookie").is_none());
    // UV=1 does
    let r = real_login(&w, &mut dev, None, None, UP_UV).await;
    assert_eq!(r.status, 204, "{}", r.text());
    let cookie = r
        .header("set-cookie")
        .unwrap()
        .strip_prefix("__Host-pbl=")
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    assert_eq!(
        w.req("GET", "/api/v1/status", Some(&cookie), None)
            .await
            .status,
        200
    );

    // a target change needs its own signature (T3)
    let t = serde_json::to_string(&target_3()).unwrap();
    assert_eq!(
        w.req("POST", "/api/v1/target", Some(&cookie), Some(&t))
            .await
            .status,
        403
    );
    // a step-up signed without user verification does not count
    let r = real_login(&w, &mut dev, Some("target"), Some(&cookie), UP_ONLY).await;
    assert_eq!(r.status, 403, "{}", r.text());
    assert_eq!(
        w.req("POST", "/api/v1/target", Some(&cookie), Some(&t))
            .await
            .status,
        403
    );
    let r = real_login(&w, &mut dev, Some("target"), Some(&cookie), UP_UV).await;
    assert_eq!(r.status, 204, "{}", r.text());
    assert_eq!(
        w.req("POST", "/api/v1/target", Some(&cookie), Some(&t))
            .await
            .status,
        200
    );
    // the signature was single use
    assert_eq!(
        w.req("POST", "/api/v1/target", Some(&cookie), Some(&t))
            .await
            .status,
        403
    );

    // revoking the credential ends the session and refuses the next login
    assert!(w.app.auth.revoke_cred(&dev.id()));
    assert_eq!(
        w.req("GET", "/api/v1/status", Some(&cookie), None)
            .await
            .status,
        401
    );
    let o = w.req("POST", "/api/v1/auth/options", None, None).await;
    assert_eq!(o.status, 403, "no active credential is left to log in with");
}
