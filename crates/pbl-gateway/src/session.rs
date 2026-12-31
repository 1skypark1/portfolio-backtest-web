//! Sessions, enrollment codes and the credential store (section 8.12 W3, 8.4 T3).
//!
//! The server keeps only the SHA-256 of a session token (W3), in `sessions.json` (0600); every start revokes all sessions (`run.rs`), so a restart logs the owner out.
//! A session is valid until its expiry, a `SESSIONS_REVOKED` event after it was made, or the revoking of the credential it
//! came from. A step-up (a fresh passkey signature, T3) lives on the session for two minutes and is used once.
//!
//! A passkey registered with an enrollment code is not active yet (SEC2 of the M6 review): it waits, in memory only, until the
//! owner approves its fingerprint from the Mac (`passkey enroll`, admin socket). Rejected, mismatched, expired after five
//! minutes, replaced by a new code or lost in a restart, it is discarded. The code is used up when a passkey starts waiting,
//! so one code yields at most one candidate.

use crate::authn::StoredCred;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const COOKIE_NAME: &str = "__Host-pbl";
pub const STEP_UP_MS: i64 = 2 * 60_000;
pub const ENROLL_CODE_MS: i64 = 10 * 60_000;
/// How long a registered passkey waits for the owner's approval.
pub const PENDING_MS: i64 = 5 * 60_000;
const MAX_SESSIONS: usize = 32;
const MAX_ENROLL_FAILS: u8 = 5;
const LOGIN_FAIL_WINDOW_MS: i64 = 60_000;
const LOGIN_FAIL_MAX: usize = 5;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct SessionRec {
    hash: String,
    credential: String,
    created_ms: i64,
    expires_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct CredRec {
    id: String,
    json: String,
    revoked: bool,
}

struct EnrollCode {
    hash: [u8; 32],
    expires_ms: i64,
    fails: u8,
}

struct Pending {
    cred: StoredCred,
    fingerprint: String,
    expires_ms: i64,
}

pub struct AuthState {
    dir: PathBuf,
    sessions: Mutex<Vec<SessionRec>>,
    steps: Mutex<Vec<(String, i64)>>,
    creds: Mutex<Vec<CredRec>>,
    /// Lock order: `enroll`, then `pending`.
    enroll: Mutex<Option<EnrollCode>>,
    pending: Mutex<Option<Pending>>,
    fails: Mutex<Vec<i64>>,
}

/// The short fingerprint of a credential that the Mac and the phone both show before the owner approves it: SHA-256 of the
/// credential id as the phone sends it (base64url without padding), first 8 bytes, lowercase hex in groups of four.
pub fn fingerprint(credential_id: &str) -> String {
    let h = hex(&sha(credential_id)[..8]);
    [&h[0..4], &h[4..8], &h[8..12], &h[12..16]].join("-")
}

/// The enrollment code is wrong, expired, burned or used.
#[derive(Debug, PartialEq, Eq)]
pub struct CodeInvalid;

/// Checks a code against the issued one without using it; five wrong tries burn it.
fn code_matches(slot: &mut Option<EnrollCode>, code: &str, now_ms: i64) -> bool {
    let Some(c) = slot.as_mut() else {
        return false;
    };
    if c.expires_ms <= now_ms {
        *slot = None;
        return false;
    }
    if same(&c.hash, &sha(code)) {
        return true;
    }
    c.fails += 1;
    if c.fails >= MAX_ENROLL_FAILS {
        *slot = None;
    }
    false
}

fn sha(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Constant-time comparison of two equal-length digests.
fn same(a: &[u8; 32], b: &[u8; 32]) -> bool {
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn write_private(path: &Path, text: &str) {
    let tmp = path.with_extension("tmp");
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    if let Ok(mut f) = opts.open(&tmp) {
        use std::io::Write;
        if f.write_all(text.as_bytes()).is_ok() && f.sync_all().is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }
}

impl AuthState {
    pub fn open(dir: &Path) -> AuthState {
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).ok();
        let sessions = read("sessions.json")
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let creds = read("passkeys.json")
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        AuthState {
            dir: dir.to_path_buf(),
            sessions: Mutex::new(sessions),
            steps: Mutex::new(Vec::new()),
            creds: Mutex::new(creds),
            enroll: Mutex::new(None),
            pending: Mutex::new(None),
            fails: Mutex::new(Vec::new()),
        }
    }

    fn save_sessions(&self, s: &[SessionRec]) {
        if let Ok(t) = serde_json::to_string(s) {
            write_private(&self.dir.join("sessions.json"), &t);
        }
    }

    fn save_creds(&self, c: &[CredRec]) {
        if let Ok(t) = serde_json::to_string(c) {
            write_private(&self.dir.join("passkeys.json"), &t);
        }
    }

    // ---- credentials

    pub fn active_creds(&self) -> Vec<StoredCred> {
        self.creds
            .lock()
            .unwrap()
            .iter()
            .filter(|c| !c.revoked)
            .map(|c| StoredCred {
                id: c.id.clone(),
                json: c.json.clone(),
            })
            .collect()
    }

    pub fn all_creds(&self) -> Vec<(String, bool)> {
        self.creds
            .lock()
            .unwrap()
            .iter()
            .map(|c| (c.id.clone(), c.revoked))
            .collect()
    }

    pub fn is_active(&self, id: &str) -> bool {
        self.creds
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.id == id && !c.revoked)
    }

    /// Registers a credential. A revoked id stays revoked: it is never brought back by enrolling the same authenticator again.
    pub fn add_cred(&self, cred: StoredCred) {
        let mut c = self.creds.lock().unwrap();
        if c.iter().any(|x| x.id == cred.id && x.revoked) {
            return;
        }
        c.retain(|x| x.id != cred.id);
        c.push(CredRec {
            id: cred.id,
            json: cred.json,
            revoked: false,
        });
        self.save_creds(&c);
    }

    pub fn update_cred(&self, cred: StoredCred) {
        let mut c = self.creds.lock().unwrap();
        if let Some(x) = c.iter_mut().find(|x| x.id == cred.id) {
            x.json = cred.json;
        }
        self.save_creds(&c);
    }

    /// Applies the revocations the ledger holds (`PASSKEY_REVOKED`). The ledger is the record: a revocation whose file write was
    /// lost must still hold after a restart.
    pub fn sync_revoked<'a>(&self, revoked: impl Iterator<Item = &'a String>) {
        for id in revoked {
            self.revoke_cred(id);
        }
    }

    /// Revokes a credential and every session that came from it.
    pub fn revoke_cred(&self, id: &str) -> bool {
        let mut c = self.creds.lock().unwrap();
        let Some(x) = c.iter_mut().find(|x| x.id == id) else {
            return false;
        };
        x.revoked = true;
        self.save_creds(&c);
        let mut s = self.sessions.lock().unwrap();
        s.retain(|r| r.credential != id);
        self.save_sessions(&s);
        true
    }

    // ---- sessions

    /// Starts a session for a verified login; returns the token that goes into the cookie.
    pub fn start_session(&self, credential: &str, now_ms: i64, days: u32) -> String {
        let token = URL_SAFE_NO_PAD.encode(crate::engine::random::<32>());
        let mut s = self.sessions.lock().unwrap();
        s.retain(|r| r.expires_ms > now_ms);
        s.push(SessionRec {
            hash: hex(&sha(&token)),
            credential: credential.to_string(),
            created_ms: now_ms,
            expires_ms: now_ms + i64::from(days) * 86_400_000,
        });
        while s.len() > MAX_SESSIONS {
            s.remove(0);
        }
        self.save_sessions(&s);
        token
    }

    /// The session behind a token: `Some(session hash)` when valid at `now_ms` and not revoked after it was made.
    pub fn check(&self, token: &str, now_ms: i64, revoked_at: Option<i64>) -> Option<String> {
        let h = sha(token);
        // copy what is needed and let go of the sessions lock before looking at credentials: `revoke_cred` takes the two in the
        // other order, so holding both here could deadlock a request against a revocation
        let rec = {
            let s = self.sessions.lock().unwrap();
            s.iter()
                .find(|r| hex_to_hash(&r.hash).is_some_and(|x| same(&x, &h)))?
                .clone()
        };
        if rec.expires_ms <= now_ms || revoked_at.is_some_and(|r| rec.created_ms <= r) {
            return None;
        }
        if !self.is_active(&rec.credential) {
            return None;
        }
        Some(rec.hash)
    }

    pub fn end_session(&self, session_hash: &str) {
        let mut s = self.sessions.lock().unwrap();
        s.retain(|r| r.hash != session_hash);
        self.save_sessions(&s);
    }

    pub fn clear_sessions(&self) {
        let mut s = self.sessions.lock().unwrap();
        s.clear();
        self.save_sessions(&s);
        self.steps.lock().unwrap().clear();
    }

    pub fn session_count(&self) -> usize {
        self.sessions.lock().unwrap().len()
    }

    // ---- step-up (T3)

    pub fn grant_step_up(&self, session_hash: &str, now_ms: i64) {
        let mut st = self.steps.lock().unwrap();
        st.retain(|(h, until)| *until > now_ms && h != session_hash);
        st.push((session_hash.to_string(), now_ms + STEP_UP_MS));
    }

    /// True once per grant.
    pub fn take_step_up(&self, session_hash: &str, now_ms: i64) -> bool {
        let mut st = self.steps.lock().unwrap();
        let before = st.len();
        let ok = st
            .iter()
            .any(|(h, until)| h == session_hash && *until > now_ms);
        st.retain(|(h, _)| h != session_hash);
        ok && st.len() < before
    }

    // ---- enrollment codes

    /// A new one-time code, valid 10 minutes. Replaces an earlier one and discards a passkey waiting for approval. Returns the
    /// code and its expiry.
    pub fn issue_enroll_code(&self, now_ms: i64) -> (String, i64) {
        // 8 random bytes in Crockford base32 would do; hex keeps it easy to type from a terminal
        let code = hex(&crate::engine::random::<8>());
        let expires = now_ms + ENROLL_CODE_MS;
        let mut e = self.enroll.lock().unwrap();
        *e = Some(EnrollCode {
            hash: sha(&code),
            expires_ms: expires,
            fails: 0,
        });
        *self.pending.lock().unwrap() = None;
        (code, expires)
    }

    /// Checks a code without using it. Five wrong tries burn the code.
    pub fn check_enroll_code(&self, code: &str, now_ms: i64) -> bool {
        code_matches(&mut self.enroll.lock().unwrap(), code, now_ms)
    }

    /// Puts a verified registration in the waiting place and uses the code up, in one step: of two registrations racing on
    /// the same code only one waits. Returns its fingerprint; `Err` when the code is not (or no longer) valid.
    pub fn hold_pending(
        &self,
        code: &str,
        cred: StoredCred,
        now_ms: i64,
    ) -> Result<String, CodeInvalid> {
        let mut e = self.enroll.lock().unwrap();
        if !code_matches(&mut e, code, now_ms) {
            return Err(CodeInvalid);
        }
        *e = None;
        let fp = fingerprint(&cred.id);
        *self.pending.lock().unwrap() = Some(Pending {
            cred,
            fingerprint: fp.clone(),
            expires_ms: now_ms + PENDING_MS,
        });
        Ok(fp)
    }

    /// The waiting passkey's fingerprint and expiry; an expired one is dropped here.
    pub fn pending(&self, now_ms: i64) -> Option<(String, i64)> {
        let mut p = self.pending.lock().unwrap();
        if p.as_ref().is_some_and(|x| x.expires_ms <= now_ms) {
            *p = None;
        }
        p.as_ref().map(|x| (x.fingerprint.clone(), x.expires_ms))
    }

    /// Takes the waiting passkey for activation when `fingerprint` is the one the owner saw. Whatever the answer, nothing is
    /// left waiting: a mismatch or an expired one is discarded.
    pub fn take_pending(&self, fingerprint: &str, now_ms: i64) -> Result<StoredCred, &'static str> {
        let Some(p) = self.pending.lock().unwrap().take() else {
            return Err("no-pending-passkey");
        };
        if p.expires_ms <= now_ms {
            return Err("no-pending-passkey");
        }
        if p.fingerprint != fingerprint {
            return Err("fingerprint-mismatch");
        }
        Ok(p.cred)
    }

    pub fn reject_pending(&self) {
        *self.pending.lock().unwrap() = None;
    }

    pub fn is_revoked(&self, id: &str) -> bool {
        self.creds
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.id == id && c.revoked)
    }

    pub fn has_enroll_code(&self, now_ms: i64) -> bool {
        self.enroll
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|c| c.expires_ms > now_ms)
    }

    // ---- login failure limiter

    /// False while too many logins failed within the last minute.
    pub fn login_allowed(&self, now_ms: i64) -> bool {
        let mut f = self.fails.lock().unwrap();
        f.retain(|t| now_ms - *t < LOGIN_FAIL_WINDOW_MS);
        f.len() < LOGIN_FAIL_MAX
    }

    pub fn note_login_failure(&self, now_ms: i64) {
        self.fails.lock().unwrap().push(now_ms);
    }
}

fn hex_to_hash(s: &str) -> Option<[u8; 32]> {
    if s.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(s.get(2 * i..2 * i + 2)?, 16).ok()?;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::tests_support::{TempDir, tempdir};

    struct State {
        auth: AuthState,
        _dir: TempDir,
    }

    impl std::ops::Deref for State {
        type Target = AuthState;
        fn deref(&self) -> &AuthState {
            &self.auth
        }
    }

    fn state() -> State {
        let dir = tempdir("session");
        let auth = AuthState::open(&dir);
        State { auth, _dir: dir }
    }

    #[test]
    fn a_session_lives_its_days_and_dies_with_its_credential() {
        let a = state();
        a.add_cred(StoredCred {
            id: "c1".into(),
            json: "{}".into(),
        });
        let t = a.start_session("c1", 1_000, 7);
        assert!(a.check(&t, 1_001, None).is_some());
        assert!(a.check("not-the-token", 1_001, None).is_none());
        assert!(
            a.check(&t, 1_000 + 7 * 86_400_000, None).is_none(),
            "expired at the end of day 7"
        );
        // revoked after it was made
        assert!(a.check(&t, 1_001, Some(1_000)).is_none());
        assert!(a.check(&t, 1_001, Some(999)).is_some());
        // credential revoked: the session goes with it
        assert!(a.revoke_cred("c1"));
        assert!(a.check(&t, 1_002, None).is_none());
        assert_eq!(a.session_count(), 0);
    }

    #[test]
    fn a_revoked_credential_is_not_revived_by_enrolling_it_again() {
        let a = state();
        a.add_cred(StoredCred {
            id: "c1".into(),
            json: "{}".into(),
        });
        assert!(a.revoke_cred("c1"));
        a.add_cred(StoredCred {
            id: "c1".into(),
            json: "{}".into(),
        });
        assert!(!a.is_active("c1"));
    }

    #[test]
    fn only_a_hash_is_stored() {
        let a = state();
        a.add_cred(StoredCred {
            id: "c1".into(),
            json: "{}".into(),
        });
        let t = a.start_session("c1", 0, 1);
        let text = std::fs::read_to_string(a.dir.join("sessions.json")).unwrap();
        assert!(!text.contains(&t));
        // and it survives a restart
        let b = AuthState::open(&a.dir);
        assert!(b.check(&t, 1, None).is_some());
    }

    #[test]
    fn a_step_up_is_used_once_and_expires() {
        let a = state();
        a.grant_step_up("s", 0);
        assert!(a.take_step_up("s", 1_000));
        assert!(!a.take_step_up("s", 1_001));
        a.grant_step_up("s", 0);
        assert!(!a.take_step_up("s", STEP_UP_MS + 1));
        assert!(!a.take_step_up("other", 1));
    }

    #[test]
    fn an_enroll_code_expires_and_five_wrong_tries_burn_it() {
        let a = state();
        let (code, exp) = a.issue_enroll_code(0);
        assert_eq!(exp, ENROLL_CODE_MS);
        assert!(a.check_enroll_code(&code, 1));
        assert!(
            !a.check_enroll_code(&code, ENROLL_CODE_MS),
            "gone at the ten-minute mark"
        );
        let (code, _) = a.issue_enroll_code(0);
        for _ in 0..5 {
            assert!(!a.check_enroll_code("wrong", 1));
        }
        assert!(!a.check_enroll_code(&code, 2), "burned");
        let (code, _) = a.issue_enroll_code(0);
        assert!(a.hold_pending(&code, cred("c0"), 0).is_ok());
        assert!(
            !a.check_enroll_code(&code, 1),
            "used up by the passkey it holds"
        );
    }

    fn cred(id: &str) -> StoredCred {
        StoredCred {
            id: id.into(),
            json: "{}".into(),
        }
    }

    #[test]
    fn the_fingerprint_is_the_same_on_the_mac_and_the_phone() {
        // the same vectors are in src/features/account/webauthn.test.ts
        assert_eq!(fingerprint("cred-1"), "d9b9-0742-146d-c286");
        assert_eq!(fingerprint("AQIDBAUGBwgJCgsMDQ4PEA"), "9c6c-8a0e-30b9-ecba");
    }

    /// SEC2: the code alone does not make an active credential; the Mac approves the one it was shown.
    #[test]
    fn a_registered_passkey_waits_until_the_mac_approves_it() {
        let a = state();
        let (code, _) = a.issue_enroll_code(0);
        let fp = a.hold_pending(&code, cred("c1"), 10).unwrap();
        assert_eq!(fp, fingerprint("c1"));
        assert!(
            !a.is_active("c1") && a.active_creds().is_empty(),
            "not usable yet"
        );
        assert_eq!(a.pending(11), Some((fp.clone(), 10 + PENDING_MS)));
        // the code went with it: no second credential on the same code
        assert!(a.hold_pending(&code, cred("c2"), 12).is_err());
        assert!(!a.check_enroll_code(&code, 12));
        let got = a.take_pending(&fp, 20).unwrap();
        assert_eq!(got.id, "c1");
        assert_eq!(a.pending(21), None, "taken once");
        assert!(a.take_pending(&fp, 21).is_err());
    }

    #[test]
    fn a_waiting_passkey_is_discarded_on_mismatch_reject_expiry_or_a_new_code() {
        let a = state();
        let (code, _) = a.issue_enroll_code(0);
        a.hold_pending(&code, cred("c1"), 0).unwrap();
        assert_eq!(
            a.take_pending("0000-0000-0000-0000", 1).unwrap_err(),
            "fingerprint-mismatch"
        );
        assert_eq!(a.pending(2), None, "a mismatch discards it");

        let (code, _) = a.issue_enroll_code(0);
        a.hold_pending(&code, cred("c1"), 0).unwrap();
        a.reject_pending();
        assert_eq!(
            a.take_pending(&fingerprint("c1"), 1).unwrap_err(),
            "no-pending-passkey"
        );

        let (code, _) = a.issue_enroll_code(0);
        a.hold_pending(&code, cred("c1"), 0).unwrap();
        assert_eq!(a.pending(PENDING_MS), None, "gone when its time is up");
        assert_eq!(
            a.take_pending(&fingerprint("c1"), PENDING_MS).unwrap_err(),
            "no-pending-passkey"
        );

        let (code, _) = a.issue_enroll_code(0);
        a.hold_pending(&code, cred("c1"), 0).unwrap();
        let _ = a.issue_enroll_code(1);
        assert_eq!(a.pending(2), None, "a new code starts over");

        // a wrong code holds nothing and counts as a failed try
        let (code, _) = a.issue_enroll_code(0);
        for _ in 0..5 {
            assert!(a.hold_pending("wrong", cred("c9"), 1).is_err());
        }
        assert!(a.hold_pending(&code, cred("c9"), 2).is_err(), "burned");
        assert_eq!(a.pending(3), None);
    }

    #[test]
    fn logins_are_limited_after_repeated_failures() {
        let a = state();
        for _ in 0..5 {
            assert!(a.login_allowed(0));
            a.note_login_failure(0);
        }
        assert!(!a.login_allowed(1_000));
        assert!(a.login_allowed(LOGIN_FAIL_WINDOW_MS + 1));
    }
}
