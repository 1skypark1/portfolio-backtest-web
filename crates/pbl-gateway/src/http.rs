//! The HTTP side: the read API of section 8.12, passkey login and enrollment, and the static app (W6).
//!
//! Every request first passes [`guard`]: the `Host` must be the configured Serve address (W4), a Serve identity header that
//! names someone else is refused (W5), and a request that changes state must carry the Serve `Origin` and `X-PBL-Request: 1`.
//! The API then needs a session cookie (W3), except login and enrollment themselves. Nothing here can lift a halt: resume
//! exists only on the admin socket (H4).

use crate::api;
use crate::authn::{Authn, AuthnError};
use crate::engine::Gateway;
use crate::life_plan::{LifePlan, LifePlanError, MAX_PLAN};
use crate::ops::ShownChange;
use crate::push::WebPush;
use crate::session::{AuthState, COOKIE_NAME};
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::rejection::BytesRejection;
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use flate2::Compression;
use flate2::write::GzEncoder;
use pbl_account::code::Code;
use pbl_account::event::HaltBy;
use pbl_account::target::Target;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{File, Metadata};
use std::io::{Read, Write};
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path as FsPath, PathBuf};
use std::sync::{Arc, Mutex};

pub struct App {
    pub gw: Arc<Gateway>,
    /// Canonical path to the gateway's private storage.
    pub storage_dir: PathBuf,
    pub auth: AuthState,
    pub authn: Box<dyn Authn>,
    pub webpush: Arc<WebPush>,
    pub life_plan: Arc<LifePlan>,
}

/// An answer that is not a success. The body is `{"error": "<section 8.14 code or a fixed word>"}` and nothing else.
pub struct ApiErr(StatusCode, &'static str);

impl IntoResponse for ApiErr {
    fn into_response(self) -> Response {
        (self.0, axum::Json(json!({"error": self.1}))).into_response()
    }
}

fn err(code: Code) -> ApiErr {
    match code {
        Code::SessionRequired => ApiErr(StatusCode::UNAUTHORIZED, "SESSION_REQUIRED"),
        Code::UvRequired => ApiErr(StatusCode::FORBIDDEN, "UV_REQUIRED"),
        Code::OriginMismatch => ApiErr(StatusCode::FORBIDDEN, "ORIGIN_MISMATCH"),
        Code::CredentialRevoked => ApiErr(StatusCode::FORBIDDEN, "CREDENTIAL_REVOKED"),
        Code::EnrollCodeInvalid => ApiErr(StatusCode::FORBIDDEN, "ENROLL_CODE_INVALID"),
        _ => ApiErr(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL"),
    }
}

fn bad(word: &'static str) -> ApiErr {
    ApiErr(StatusCode::BAD_REQUEST, word)
}

/// The Content-Security-Policy of every response (W6): same-origin only, no external script, wasm allowed for the lab's
/// engine, nothing may frame the page.
pub const CSP: &str = "default-src 'self'; connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'; \
style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self'; object-src 'none'; base-uri 'none'; \
form-action 'self'; frame-ancestors 'none'";
const DATA_CSP: &str = "sandbox; default-src 'none'";

fn header_str<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    h.get(name).and_then(|v| v.to_str().ok())
}

async fn guard(State(app): State<Arc<App>>, req: Request, next: Next) -> Response {
    let s = &app.gw.settings;
    let h = req.headers();
    let host_ok = s
        .host()
        .is_some_and(|want| header_str(h, "host") == Some(want.as_str()));
    // W5: a Serve identity naming someone else is refused. The header can be forged locally, so its absence changes nothing
    // and its presence never grants anything.
    let owner_ok = match (&s.owner_login, header_str(h, "tailscale-user-login")) {
        (Some(want), Some(got)) => want == got,
        _ => true,
    };
    let is_api = req.uri().path().starts_with("/api/");
    let is_data = req.uri().path().starts_with(DATA_PREFIX);
    let state_change = !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    let origin = header_str(h, "origin");
    let origin_ok = match origin {
        Some(o) => o == s.origin,
        None => !(is_api && state_change),
    };
    let marker_ok = !(is_api && state_change) || header_str(h, "x-pbl-request") == Some("1");
    let mut resp = if !host_ok || !owner_ok || !origin_ok || !marker_ok {
        err(Code::OriginMismatch).into_response()
    } else {
        next.run(req).await
    };
    let hd = resp.headers_mut();
    let policy = if is_data && s.data_dir.is_some() {
        DATA_CSP
    } else {
        CSP
    };
    hd.insert("content-security-policy", HeaderValue::from_static(policy));
    hd.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    hd.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    hd.insert(
        "cross-origin-opener-policy",
        HeaderValue::from_static("same-origin"),
    );
    hd.insert("x-frame-options", HeaderValue::from_static("DENY"));
    if is_api || (is_data && !hd.contains_key(header::CACHE_CONTROL)) {
        hd.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    resp
}

fn cookie_token(h: &HeaderMap) -> Option<String> {
    let raw = header_str(h, "cookie")?;
    raw.split(';').find_map(|p| {
        let (k, v) = p.trim().split_once('=')?;
        (k == COOKIE_NAME).then(|| v.to_string())
    })
}

struct Session {
    hash: String,
}

fn require_session(app: &App, h: &HeaderMap) -> Result<Session, ApiErr> {
    let now = app.gw.clock.now().0;
    let revoked = app
        .gw
        .core
        .lock()
        .unwrap()
        .view
        .sessions_revoked_at
        .map(|m| m.0);
    let token = cookie_token(h).ok_or_else(|| err(Code::SessionRequired))?;
    let hash = app
        .auth
        .check(&token, now, revoked)
        .ok_or_else(|| err(Code::SessionRequired))?;
    Ok(Session { hash })
}

fn set_cookie(token: &str, max_age_secs: i64) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{COOKIE_NAME}={token}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age={max_age_secs}"
    ))
    .expect("cookie value is ascii")
}

fn no_content() -> Response {
    StatusCode::NO_CONTENT.into_response()
}

fn json_ok(v: Value) -> Response {
    axum::Json(v).into_response()
}

// ---------------------------------------------------------------------------------------------------------------
// read API

async fn get_status(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    Ok(json_ok(api::status(&app.gw)))
}

async fn get_account(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    Ok(json_ok(api::account(&app.gw)))
}

async fn get_plans_current(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    Ok(json_ok(api::plans_current(&app.gw)))
}

async fn get_contribution(
    State(app): State<Arc<App>>,
    h: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    let usd = q.get("usd").ok_or_else(|| bad("invalid_amount"))?;
    api::contribution(&app.gw, usd)
        .map(json_ok)
        .map_err(|word| match word {
            // the request is sound; the target in effect is not
            "invalid_target" => ApiErr(StatusCode::CONFLICT, word),
            _ => bad(word),
        })
}

async fn get_log(
    State(app): State<Arc<App>>,
    h: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    let before = match q.get("before") {
        Some(b) => Some(b.parse::<u64>().map_err(|_| bad("invalid_cursor"))?),
        None => None,
    };
    let kind = q.get("kind").map(String::as_str);
    if let Some(k) = kind
        && !pbl_account::event::Event::KINDS.contains(&k)
    {
        return Err(bad("invalid_kind"));
    }
    Ok(json_ok(api::log(&app.gw, kind, before)))
}

async fn get_target(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    Ok(json_ok(api::target(&app.gw)))
}

async fn get_fills(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    Ok(json_ok(api::fills_summary(&app.gw)))
}

async fn get_tax(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    // optional route (section 8.12), not built in M6
    Err(ApiErr(StatusCode::NOT_FOUND, "not_implemented"))
}

// ---------------------------------------------------------------------------------------------------------------
// owner actions from the phone

async fn post_halt(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    app.gw
        .owner_halt(HaltBy::OwnerPhone)
        .map_err(|_| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, "LEDGER_WRITE_FAILED"))?;
    Ok(no_content())
}

async fn post_skip(
    State(app): State<Arc<App>>,
    h: HeaderMap,
    Path(plan_id): Path<String>,
) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    match app.gw.skip_plan(&plan_id) {
        Ok(()) => Ok(no_content()),
        Err(r) if r.reason == "unknown-plan" => Err(ApiErr(StatusCode::NOT_FOUND, "unknown-plan")),
        Err(r) if r.reason == "plan-not-open" => Err(ApiErr(StatusCode::CONFLICT, "plan-not-open")),
        Err(_) => Err(ApiErr(
            StatusCode::INTERNAL_SERVER_ERROR,
            "LEDGER_WRITE_FAILED",
        )),
    }
}

async fn post_target(
    State(app): State<Arc<App>>,
    h: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Response, ApiErr> {
    let session = require_session(&app, &h)?;
    let target: Target = serde_json::from_slice(&body).map_err(|_| bad("invalid_target"))?;
    if target.validate().is_err() {
        return Err(bad("invalid_target"));
    }
    // T3: a session is not enough; this request needs its own fresh passkey signature (UV=1)
    if !app.auth.take_step_up(&session.hash, app.gw.clock.now().0) {
        return Err(err(Code::UvRequired));
    }
    match app.gw.propose_target(target) {
        Ok(at) => Ok(json_ok(json!({"effectiveAt": at.to_string()}))),
        Err(r) if r.reason == "target-unchanged" => {
            Err(ApiErr(StatusCode::CONFLICT, "target-unchanged"))
        }
        Err(r) if r.reason == "invalid-target" => Err(bad("invalid_target")),
        Err(_) => Err(ApiErr(
            StatusCode::INTERNAL_SERVER_ERROR,
            "LEDGER_WRITE_FAILED",
        )),
    }
}

/// The request names the change its screen showed; without that nothing is cancelled (T2).
async fn delete_pending(
    State(app): State<Arc<App>>,
    h: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    let shown = q
        .get("targetHashPrefix")
        .zip(q.get("effectiveAt"))
        .and_then(|(hash, at)| ShownChange::parse(hash, at))
        .ok_or_else(|| bad("invalid_pending"))?;
    match app.gw.cancel_pending_target(&shown) {
        Ok(()) => Ok(no_content()),
        Err(r) if matches!(r.reason, "nothing-pending" | "pending-changed") => {
            Err(ApiErr(StatusCode::CONFLICT, r.reason))
        }
        Err(_) => Err(ApiErr(
            StatusCode::INTERNAL_SERVER_ERROR,
            "LEDGER_WRITE_FAILED",
        )),
    }
}

/// `GET /push/key`: the public VAPID key the app subscribes with. Without a key (the Keychain was unavailable at start) there is
/// nothing to subscribe to, so the answer is 404 and the app shows that notifications are off; it never gets a made-up key.
async fn get_push_key(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    match app.webpush.public_key() {
        Some(k) => Ok(json_ok(json!({"publicKey": k}))),
        None => Err(ApiErr(StatusCode::NOT_FOUND, "no-push-key")),
    }
}

async fn post_subscribe(
    State(app): State<Arc<App>>,
    h: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    let text = std::str::from_utf8(&body).map_err(|_| bad("invalid_subscription"))?;
    match app.webpush.subscribe(text) {
        Ok(()) => Ok(no_content()),
        Err(crate::push::SubscribeError::Invalid) => Err(bad("invalid_subscription")),
        Err(crate::push::SubscribeError::WriteFailed) => Err(ApiErr(
            StatusCode::INTERNAL_SERVER_ERROR,
            "push-write-failed",
        )),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// the life plan (W8): its own file, never the ledger, so nothing here can halt or delay a check

fn life_plan_err(e: LifePlanError) -> ApiErr {
    match e {
        LifePlanError::Conflict => ApiErr(StatusCode::CONFLICT, "version-conflict"),
        LifePlanError::NotAnObject => bad("invalid_plan"),
        LifePlanError::TooLarge => ApiErr(StatusCode::PAYLOAD_TOO_LARGE, "plan-too-large"),
        LifePlanError::Unreadable => {
            crate::logline("LIFE_PLAN_UNREADABLE");
            ApiErr(StatusCode::INTERNAL_SERVER_ERROR, "life-plan-unreadable")
        }
        LifePlanError::WriteFailed => {
            crate::logline("LIFE_PLAN_WRITE_FAILED");
            ApiErr(StatusCode::INTERNAL_SERVER_ERROR, "life-plan-write-failed")
        }
    }
}

fn version_param(q: &HashMap<String, String>) -> Result<u64, ApiErr> {
    q.get("version")
        .filter(|v| v.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| bad("invalid_version"))
}

/// File work off the async threads.
async fn life_plan_blocking<T: Send + 'static>(
    app: &App,
    work: impl FnOnce(&LifePlan) -> Result<T, LifePlanError> + Send + 'static,
) -> Result<T, ApiErr> {
    let store = app.life_plan.clone();
    tokio::task::spawn_blocking(move || work(&store))
        .await
        .map_err(|_| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL"))?
        .map_err(life_plan_err)
}

async fn get_life_plan(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    let (version, plan) = match life_plan_blocking(&app, LifePlan::read).await? {
        Some(saved) => (saved.version, saved.plan),
        None => (0, "null".to_string()),
    };
    // the stored text goes out as it came in, so it is spliced rather than re-serialised
    Ok((
        [(header::CONTENT_TYPE, "application/json")],
        format!("{{\"version\":{version},\"plan\":{plan}}}"),
    )
        .into_response())
}

async fn put_life_plan(
    State(app): State<Arc<App>>,
    h: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    body: Result<Bytes, BytesRejection>,
) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    let base = version_param(&q)?;
    // the router's own body limit is above the plan's, so a body it refuses is too large a plan
    let body = body.map_err(|_| life_plan_err(LifePlanError::TooLarge))?;
    let now = app.gw.clock.now().0;
    let version = life_plan_blocking(&app, move |p| p.write(base, &body, now)).await?;
    Ok(json_ok(json!({"version": version})))
}

async fn delete_life_plan(
    State(app): State<Arc<App>>,
    h: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiErr> {
    require_session(&app, &h)?;
    let base = version_param(&q)?;
    life_plan_blocking(&app, move |p| p.delete(base)).await?;
    Ok(no_content())
}

// ---------------------------------------------------------------------------------------------------------------
// login and enrollment

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VerifyBody {
    credential: Value,
    #[serde(default)]
    purpose: Option<String>,
}

async fn post_auth_options(State(app): State<Arc<App>>) -> Result<Response, ApiErr> {
    let now = app.gw.clock.now().0;
    if !app.auth.login_allowed(now) {
        return Err(ApiErr(StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED"));
    }
    let creds = app.auth.active_creds();
    match app.authn.login_options(&creds, now) {
        Ok(v) => Ok(json_ok(v)),
        Err(AuthnError::NoCredentials) => Err(err(Code::CredentialRevoked)),
        Err(_) => Err(ApiErr(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL")),
    }
}

async fn post_auth_verify(
    State(app): State<Arc<App>>,
    h: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Response, ApiErr> {
    let now = app.gw.clock.now().0;
    if !app.auth.login_allowed(now) {
        return Err(ApiErr(StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED"));
    }
    let b: VerifyBody = serde_json::from_slice(&body).map_err(|_| bad("invalid_body"))?;
    let creds = app.auth.active_creds();
    let ok = match app.authn.login_verify(&b.credential, &creds, now) {
        Ok(ok) => ok,
        Err(e) => {
            app.auth.note_login_failure(now);
            return Err(match e {
                AuthnError::NoUserVerification => err(Code::UvRequired),
                _ => err(Code::SessionRequired),
            });
        }
    };
    if !app.auth.is_active(&ok.credential_id) {
        app.auth.note_login_failure(now);
        return Err(err(Code::CredentialRevoked));
    }
    if let Some(u) = ok.updated {
        app.auth.update_cred(u);
    }
    match b.purpose.as_deref() {
        None | Some("login") => {
            let token =
                app.auth
                    .start_session(&ok.credential_id, now, app.gw.settings.session_days);
            let mut resp = no_content();
            resp.headers_mut().insert(
                header::SET_COOKIE,
                set_cookie(&token, i64::from(app.gw.settings.session_days) * 86_400),
            );
            Ok(resp)
        }
        Some("target") => {
            // a step-up belongs to an existing session
            let session = require_session(&app, &h)?;
            app.auth.grant_step_up(&session.hash, now);
            Ok(no_content())
        }
        Some(_) => Err(bad("invalid_purpose")),
    }
}

async fn post_logout(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response, ApiErr> {
    let session = require_session(&app, &h)?;
    app.auth.end_session(&session.hash);
    let mut resp = no_content();
    resp.headers_mut()
        .insert(header::SET_COOKIE, set_cookie("", 0));
    Ok(resp)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EnrollOptionsBody {
    code: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EnrollVerifyBody {
    code: String,
    credential: Value,
}

async fn post_enroll_options(
    State(app): State<Arc<App>>,
    body: axum::body::Bytes,
) -> Result<Response, ApiErr> {
    let now = app.gw.clock.now().0;
    let b: EnrollOptionsBody = serde_json::from_slice(&body).map_err(|_| bad("invalid_body"))?;
    if !app.auth.check_enroll_code(&b.code, now) {
        return Err(err(Code::EnrollCodeInvalid));
    }
    let existing = app.auth.active_creds();
    app.authn
        .enroll_options(&existing, now)
        .map(json_ok)
        .map_err(|_| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL"))
}

async fn post_enroll_verify(
    State(app): State<Arc<App>>,
    body: axum::body::Bytes,
) -> Result<Response, ApiErr> {
    let now = app.gw.clock.now();
    let b: EnrollVerifyBody = serde_json::from_slice(&body).map_err(|_| bad("invalid_body"))?;
    if !app.auth.check_enroll_code(&b.code, now.0) {
        return Err(err(Code::EnrollCodeInvalid));
    }
    let cred = app
        .authn
        .enroll_verify(&b.credential, now.0)
        .map_err(|_| err(Code::EnrollCodeInvalid))?;
    // SEC2: the credential is not active yet. It waits for the owner to approve its fingerprint at the Mac (`passkey enroll`),
    // which is also when the ledger records it. Holding it uses the code up.
    app.auth
        .hold_pending(&b.code, cred, now.0)
        .map_err(|_| err(Code::EnrollCodeInvalid))?;
    crate::logline("ENROLL PENDING");
    // announce the registration on the phones that already get notifications: one the owner did not make shows up
    let mut out = Vec::new();
    {
        let mut core = app.gw.core.lock().unwrap();
        // under the lock, like the actions in `ops`; the code and the passkey above are judged at the time of the request
        let now = app.gw.clock.now();
        app.gw
            .queue_notify(&mut core, &mut out, pbl_notify::Kind::Attention, now);
    }
    if !out.is_empty() {
        let gw = app.gw.clone();
        let _ = tokio::task::spawn_blocking(move || gw.send_notifications(out)).await;
    }
    Ok(no_content())
}

// ---------------------------------------------------------------------------------------------------------------
// static files (W6)

fn content_type(path: &FsPath) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "wasm" => "application/wasm",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn resolve_file(
    root: &FsPath,
    rel: &str,
    private_dir: Option<&FsPath>,
) -> Option<(File, Metadata, PathBuf)> {
    if rel.is_empty() || rel.contains(['%', '\\', '\0']) {
        return None;
    }
    let mut relative = PathBuf::new();
    for c in FsPath::new(rel).components() {
        match c {
            Component::Normal(seg) if !seg.to_str()?.starts_with('.') => relative.push(seg),
            _ => return None,
        }
    }
    let root = root.canonicalize().ok()?;
    // A separate data root can appear or change after startup. Check it before serving each request.
    if private_dir.is_some_and(|dir| root.starts_with(dir) || dir.starts_with(&root)) {
        return None;
    }
    let request = root.join(relative);
    let initial = request.canonicalize().ok()?;
    // Avoid opening a path already known to be outside the root or to name a non-regular file.
    if !initial.starts_with(&root) || !initial.is_file() {
        return None;
    }
    let file = File::open(initial).ok()?;
    let opened = file.metadata().ok()?;
    let resolved = verified_static_path(&root, &request, &opened)?;
    Some((file, opened, resolved))
}

#[cfg(test)]
fn resolve_static(root: &FsPath, request_path: &str) -> Option<(File, PathBuf)> {
    let rel = request_path.strip_prefix('/').unwrap_or(request_path);
    resolve_file(root, if rel.is_empty() { "index.html" } else { rel }, None)
        .map(|(file, _, resolved)| (file, resolved))
}

fn verified_static_path(root: &FsPath, request: &FsPath, opened: &Metadata) -> Option<PathBuf> {
    if !opened.is_file() || opened.len() > MAX_STATIC {
        return None;
    }
    let resolved = request.canonicalize().ok()?;
    if !resolved.starts_with(root) {
        return None;
    }
    // Inspect the named inode without following a new symlink at the leaf, then recheck the path.
    let named = resolved.symlink_metadata().ok()?;
    (named.is_file()
        && named.dev() == opened.dev()
        && named.ino() == opened.ino()
        && request.canonicalize().ok()? == resolved)
        .then_some(resolved)
}

const DATA_PREFIX: &str = "/data/";
const MAX_STATIC: u64 = 32 * 1024 * 1024;
const MAX_CACHE_BYTES: usize = 64 * 1024 * 1024;
const GZIP_MIN_BYTES: usize = 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileFingerprint {
    dev: u64,
    ino: u64,
    len: u64,
    mtime: i64,
    mtime_nsec: i64,
}

impl FileFingerprint {
    fn from_meta(meta: &Metadata) -> Self {
        Self {
            dev: meta.dev(),
            ino: meta.ino(),
            len: meta.len(),
            mtime: meta.mtime(),
            mtime_nsec: meta.mtime_nsec(),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct CacheKey {
    resolved: PathBuf,
    separate_data: bool,
}

struct CachedStatic {
    fingerprint: FileFingerprint,
    media_type: &'static str,
    compressible: bool,
    raw: Bytes,
    gzip: Option<Bytes>,
    etag: HeaderValue,
    etag_str: String,
    bytes_used: usize,
}

struct CacheSlot {
    entry: Arc<CachedStatic>,
    last_used: u64,
}

#[derive(Default)]
struct StaticCacheInner {
    entries: HashMap<CacheKey, CacheSlot>,
    total_bytes: usize,
    clock: u64,
}

#[derive(Default)]
struct StaticCache {
    inner: Mutex<StaticCacheInner>,
    /// Serializes cold-cache disk reads and gzip compression so concurrent misses share one fill.
    fill_lock: Mutex<()>,
}

impl StaticCache {
    fn get(&self, key: &CacheKey, fingerprint: FileFingerprint) -> Option<Arc<CachedStatic>> {
        let mut inner = self.inner.lock().unwrap();
        inner.clock += 1;
        let now = inner.clock;
        let slot = inner.entries.get_mut(key)?;
        if slot.entry.fingerprint == fingerprint {
            slot.last_used = now;
            Some(slot.entry.clone())
        } else {
            None
        }
    }

    fn insert(&self, key: CacheKey, entry: Arc<CachedStatic>) {
        if entry.bytes_used > MAX_CACHE_BYTES {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        if let Some(old) = inner.entries.remove(&key) {
            inner.total_bytes = inner.total_bytes.saturating_sub(old.entry.bytes_used);
        }
        while inner.total_bytes + entry.bytes_used > MAX_CACHE_BYTES && !inner.entries.is_empty() {
            let Some(evict_key) = inner
                .entries
                .iter()
                .min_by_key(|(_, slot)| slot.last_used)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(removed) = inner.entries.remove(&evict_key) {
                inner.total_bytes = inner.total_bytes.saturating_sub(removed.entry.bytes_used);
            }
        }
        inner.clock += 1;
        let now = inner.clock;
        inner.total_bytes += entry.bytes_used;
        inner.entries.insert(
            key,
            CacheSlot {
                entry,
                last_used: now,
            },
        );
    }
}

fn is_compressible(media_type: &str) -> bool {
    media_type.starts_with("text/")
        || matches!(
            media_type,
            "application/json"
                | "application/manifest+json"
                | "application/javascript"
                | "application/wasm"
                | "image/svg+xml"
        )
}

fn strong_etag(raw: &[u8]) -> (String, HeaderValue) {
    let digest = Sha256::digest(raw);
    let mut s = String::with_capacity(34);
    s.push('"');
    for b in &digest[..16] {
        use std::fmt::Write as _;
        let _ = write!(&mut s, "{b:02x}");
    }
    s.push('"');
    let hv = HeaderValue::from_str(&s).expect("hex etag is ascii");
    (s, hv)
}

fn etag_matches(if_none_match: Option<&str>, etag: &str) -> bool {
    let Some(raw) = if_none_match else {
        return false;
    };
    raw.split(',').any(|part| {
        let candidate = part.trim();
        if candidate == "*" {
            return true;
        }
        let candidate = candidate.strip_prefix("W/").unwrap_or(candidate);
        candidate == etag
    })
}

fn accepts_gzip(accept_encoding: Option<&str>) -> bool {
    let Some(raw) = accept_encoding else {
        return false;
    };
    let mut gzip_q: Option<f32> = None;
    let mut star_q: Option<f32> = None;
    for part in raw.split(',') {
        let mut pieces = part.split(';');
        let Some(coding) = pieces.next().map(|s| s.trim().to_ascii_lowercase()) else {
            continue;
        };
        let mut q = 1.0_f32;
        for param in pieces {
            if let Some((k, v)) = param.trim().split_once('=')
                && k.trim().eq_ignore_ascii_case("q")
            {
                q = v
                    .trim()
                    .parse::<f32>()
                    .ok()
                    .filter(|x| (0.0..=1.0).contains(x))
                    .unwrap_or(0.0);
            }
        }
        if coding == "gzip" {
            gzip_q = Some(q);
        } else if coding == "*" {
            star_q = Some(q);
        }
    }
    gzip_q.or(star_q).is_some_and(|q| q > 0.0)
}

fn is_immutable_asset(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/assets/") else {
        return false;
    };
    let file_name = rest.rsplit('/').next().unwrap_or(rest);
    let Some((stem, ext)) = file_name.rsplit_once('.') else {
        return false;
    };
    if ext.is_empty() || stem.len() < 9 {
        return false;
    }
    let sep_idx = stem.len() - 9;
    stem.as_bytes()[sep_idx] == b'-'
        && stem.as_bytes()[sep_idx + 1..]
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
}

fn cache_control_for(path: &str, is_separate_data: bool) -> &'static str {
    if is_separate_data || path.starts_with(DATA_PREFIX) {
        "private, no-cache"
    } else if is_immutable_asset(path) {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    }
}

fn compress_gzip(raw: &[u8]) -> Option<Bytes> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(raw).ok()?;
    let compressed = encoder.finish().ok()?;
    (compressed.len() < raw.len()).then(|| Bytes::from(compressed))
}

fn load_static(
    cache: &StaticCache,
    root: &FsPath,
    rel: &str,
    private_dir: Option<&FsPath>,
    separate_data: bool,
) -> Option<Arc<CachedStatic>> {
    let (file, opened, resolved) = resolve_file(root, rel, private_dir)?;
    let fingerprint = FileFingerprint::from_meta(&opened);
    let key = CacheKey {
        resolved: resolved.clone(),
        separate_data,
    };
    if let Some(hit) = cache.get(&key, fingerprint) {
        return Some(hit);
    }
    let _fill_guard = cache.fill_lock.lock().unwrap();
    if let Some(hit) = cache.get(&key, fingerprint) {
        return Some(hit);
    }
    let mut bytes = Vec::new();
    if file.take(MAX_STATIC + 1).read_to_end(&mut bytes).is_err() || bytes.len() as u64 > MAX_STATIC
    {
        return None;
    }
    let raw = Bytes::from(bytes);
    // The separately updated data root must not supply executable content at the app's origin.
    let media_type = match (separate_data, content_type(&resolved)) {
        (true, media_type) if media_type != "application/json" => "application/octet-stream",
        (_, media_type) => media_type,
    };
    let compressible = is_compressible(media_type);
    let gzip = if compressible && raw.len() >= GZIP_MIN_BYTES {
        compress_gzip(&raw)
    } else {
        None
    };
    let (etag_str, etag) = strong_etag(&raw);
    let bytes_used = raw.len() + gzip.as_ref().map_or(0, Bytes::len);
    let entry = Arc::new(CachedStatic {
        fingerprint,
        media_type,
        compressible,
        raw,
        gzip,
        etag,
        etag_str,
        bytes_used,
    });
    cache.insert(key, entry.clone());
    Some(entry)
}

async fn static_files(app: Arc<App>, cache: Arc<StaticCache>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    if path.starts_with("/api/") {
        return ApiErr(StatusCode::NOT_FOUND, "not_found").into_response();
    }
    let is_head = *req.method() == Method::HEAD;
    if !matches!(*req.method(), Method::GET | Method::HEAD) {
        return ApiErr(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed").into_response();
    }
    let settings = &app.gw.settings;
    let (root, rel, private_dir, separate_data) = match settings
        .data_dir
        .as_deref()
        .zip(path.strip_prefix(DATA_PREFIX))
    {
        Some((root, rel)) => (
            root.to_path_buf(),
            rel.to_string(),
            Some(app.storage_dir.clone()),
            true,
        ),
        None => {
            let Some(root) = settings.app_dir.as_deref() else {
                return ApiErr(StatusCode::NOT_FOUND, "not_found").into_response();
            };
            let rel = path.strip_prefix('/').unwrap_or(&path);
            let rel = if rel.is_empty() { "index.html" } else { rel };
            (PathBuf::from(root), rel.to_string(), None, false)
        }
    };
    let if_none_match = header_str(req.headers(), "if-none-match").map(str::to_owned);
    let wants_gzip = accepts_gzip(header_str(req.headers(), "accept-encoding"));

    let loaded = tokio::task::spawn_blocking(move || {
        load_static(&cache, &root, &rel, private_dir.as_deref(), separate_data)
    })
    .await
    .ok()
    .flatten();
    let Some(entry) = loaded else {
        return ApiErr(StatusCode::NOT_FOUND, "not_found").into_response();
    };

    let cc = HeaderValue::from_static(cache_control_for(&path, separate_data));
    if etag_matches(if_none_match.as_deref(), &entry.etag_str) {
        let mut resp = Response::new(Body::empty());
        *resp.status_mut() = StatusCode::NOT_MODIFIED;
        let hd = resp.headers_mut();
        hd.insert(header::ETAG, entry.etag.clone());
        hd.insert(header::CACHE_CONTROL, cc);
        if entry.compressible {
            hd.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
        }
        return resp;
    }

    let (body_bytes, is_gzip) = match (wants_gzip, entry.gzip.as_ref()) {
        (true, Some(gz)) => (gz, true),
        _ => (&entry.raw, false),
    };
    let mut resp = Response::new(if is_head {
        Body::empty()
    } else {
        Body::from(body_bytes.clone())
    });
    let hd = resp.headers_mut();
    hd.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(entry.media_type),
    );
    hd.insert(header::CACHE_CONTROL, cc);
    hd.insert(header::ETAG, entry.etag.clone());
    if let Ok(len) = HeaderValue::from_str(&body_bytes.len().to_string()) {
        hd.insert(header::CONTENT_LENGTH, len);
    }
    if is_gzip {
        hd.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    if entry.compressible {
        hd.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    }
    resp
}

const BODY_LIMIT: usize = 64 * 1024;
const _: () = assert!(MAX_PLAN < BODY_LIMIT);

pub fn router(app: Arc<App>) -> Router {
    let static_cache = Arc::new(StaticCache::default());
    let fallback_app = app.clone();
    Router::new()
        .route("/api/v1/status", get(get_status))
        .route("/api/v1/account", get(get_account))
        .route("/api/v1/plans/current", get(get_plans_current))
        .route("/api/v1/plans/{plan_id}/skip", post(post_skip))
        .route("/api/v1/contribution", get(get_contribution))
        .route("/api/v1/log", get(get_log))
        .route("/api/v1/fills/summary", get(get_fills))
        .route("/api/v1/tax/estimate", get(get_tax))
        .route("/api/v1/halt", post(post_halt))
        .route("/api/v1/target", get(get_target).post(post_target))
        .route("/api/v1/target/pending", delete(delete_pending))
        .route("/api/v1/auth/options", post(post_auth_options))
        .route("/api/v1/auth/verify", post(post_auth_verify))
        .route("/api/v1/auth/logout", post(post_logout))
        .route("/api/v1/enroll/options", post(post_enroll_options))
        .route("/api/v1/enroll/verify", post(post_enroll_verify))
        .route("/api/v1/push/key", get(get_push_key))
        .route("/api/v1/push/subscribe", post(post_subscribe))
        .route(
            "/api/v1/life-plan",
            get(get_life_plan)
                .put(put_life_plan)
                .delete(delete_life_plan),
        )
        .fallback(move |req: Request| {
            let app = fallback_app.clone();
            let cache = static_cache.clone();
            async move { static_files(app, cache, req).await }
        })
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::tests_support::{TempDir, tempdir};

    /// The served folder and, beside it, the one its symlink points out to.
    fn tree() -> (TempDir, TempDir) {
        let dir = tempdir("static");
        std::fs::write(dir.join("index.html"), "<html></html>").unwrap();
        std::fs::create_dir(dir.join("data")).unwrap();
        std::fs::write(dir.join("data/x.json"), "{}").unwrap();
        std::fs::write(dir.join(".secret"), "no").unwrap();
        let outside = tempdir("outside");
        std::fs::write(outside.join("leak.txt"), "leak").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("leak.txt"), dir.join("link.txt")).unwrap();
        (dir, outside)
    }

    #[test]
    fn static_paths_stay_under_the_root() {
        let (root, _outside) = tree();
        assert!(resolve_static(&root, "/").is_some());
        assert!(resolve_static(&root, "/index.html").is_some());
        assert!(resolve_static(&root, "/data/x.json").is_some());
        for bad in [
            "/../etc/passwd",
            "/data/../../etc/passwd",
            "/%2e%2e/x",
            "/data/%2e%2e/index.html",
            "/..\\x",
            "//etc/passwd",
            "/.secret",
            "/data/./../x",
            "/missing.html",
            "/data",
            "/link.txt",
            "/a\0b",
        ] {
            assert!(resolve_static(&root, bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn an_opened_file_must_match_the_resolved_path() {
        let (root, _outside) = tree();
        let path = root.join("data/x.json");
        let mut opened = File::open(&path).unwrap();
        let meta = opened.metadata().unwrap();
        assert_eq!(
            verified_static_path(&root, &path, &meta),
            Some(path.clone())
        );

        let replacement = root.join("replacement.json");
        std::fs::write(&replacement, "[]").unwrap();
        std::fs::rename(&replacement, &path).unwrap();
        assert_eq!(verified_static_path(&root, &path, &meta), None);
        let mut bytes = String::new();
        opened.read_to_string(&mut bytes).unwrap();
        assert_eq!(bytes, "{}");
    }

    #[test]
    fn the_policy_has_no_external_source() {
        assert!(CSP.starts_with("default-src 'self'"));
        assert!(CSP.contains("connect-src 'self'"));
        assert!(!CSP.contains("http:") && !CSP.contains("https:") && !CSP.contains('*'));
        assert!(!CSP.contains("'unsafe-eval'"));
        assert!(CSP.contains("frame-ancestors 'none'"));
    }

    #[test]
    fn cache_helpers_classify_assets_etag_and_gzip() {
        assert!(is_immutable_asset("/assets/index-DaHEWX83.js"));
        assert!(is_immutable_asset("/assets/EChart-D9pgCI3S.js"));
        assert!(is_immutable_asset("/assets/index-DP_KKptH.css"));
        assert!(is_immutable_asset("/assets/pbl_wasm_bg-JKPy2CJ-.wasm"));
        assert!(is_immutable_asset("/assets/worker-B6E3hk5T.js"));
        assert!(!is_immutable_asset("/assets/plain.js"));
        assert!(!is_immutable_asset("/assets/app-bar.js"));
        assert!(!is_immutable_asset("/index-DaHEWX83.js"));
        assert!(!is_immutable_asset("/data/market-DaHEWX83.json"));

        assert_eq!(
            cache_control_for("/assets/index-DaHEWX83.js", false),
            "public, max-age=31536000, immutable"
        );
        assert_eq!(
            cache_control_for("/data/market.json", false),
            "private, no-cache"
        );
        assert_eq!(
            cache_control_for("/data/market.json", true),
            "private, no-cache"
        );
        assert_eq!(cache_control_for("/index.html", false), "no-cache");
        assert_eq!(cache_control_for("/sw.js", false), "no-cache");

        assert!(etag_matches(Some("\""), "\"") && etag_matches(Some("*"), "\"abc\""));
        assert!(etag_matches(Some("\"old\", W/\"abc\""), "\"abc\""));
        assert!(!etag_matches(Some("\"old\", \"other\""), "\"abc\""));
        assert!(!etag_matches(None, "\"abc\""));

        assert!(accepts_gzip(Some("gzip, deflate, br")));
        assert!(accepts_gzip(Some("br, gzip;q=0.5")));
        assert!(accepts_gzip(Some("*")));
        assert!(!accepts_gzip(Some("gzip;q=0")));
        assert!(!accepts_gzip(Some("gzip;q=0.000, *;q=1")));
        assert!(!accepts_gzip(Some("br, deflate")));
        assert!(!accepts_gzip(None));
    }
}
