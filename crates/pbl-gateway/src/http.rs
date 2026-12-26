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
use pbl_account::code::Code;
use pbl_account::event::HaltBy;
use pbl_account::target::Target;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs::{File, Metadata};
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path as FsPath, PathBuf};
use std::sync::Arc;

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
    if is_api || is_data {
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
    if app.webpush.subscribe(text) {
        Ok(no_content())
    } else {
        Err(bad("invalid_subscription"))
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

/// Opens a request path under `root`, returning the verified handle and resolved path for MIME selection. Refuses parent segments,
/// absolute or backslash forms, percent escapes, NUL, dot files, and symlinks that resolve outside.
fn resolve_static(root: &FsPath, request_path: &str) -> Option<(File, PathBuf)> {
    let rel = request_path.strip_prefix('/').unwrap_or(request_path);
    resolve_file(root, if rel.is_empty() { "index.html" } else { rel }, None)
}

fn resolve_file(root: &FsPath, rel: &str, private_dir: Option<&FsPath>) -> Option<(File, PathBuf)> {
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
    let resolved = verified_static_path(&root, &request, &file.metadata().ok()?)?;
    Some((file, resolved))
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

async fn static_files(State(app): State<Arc<App>>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    if path.starts_with("/api/") {
        return ApiErr(StatusCode::NOT_FOUND, "not_found").into_response();
    }
    if !matches!(*req.method(), Method::GET | Method::HEAD) {
        return ApiErr(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed").into_response();
    }
    let settings = &app.gw.settings;
    let separate_data = settings
        .data_dir
        .as_deref()
        .zip(path.strip_prefix(DATA_PREFIX));
    let file = match separate_data {
        Some((root, rel)) => resolve_file(root, rel, Some(&app.storage_dir)),
        None => settings
            .app_dir
            .as_deref()
            .and_then(|root| resolve_static(FsPath::new(root), &path)),
    };
    let Some((file, resolved)) = file else {
        return ApiErr(StatusCode::NOT_FOUND, "not_found").into_response();
    };
    let mut bytes = Vec::new();
    if file.take(MAX_STATIC + 1).read_to_end(&mut bytes).is_err() || bytes.len() as u64 > MAX_STATIC
    {
        return ApiErr(StatusCode::NOT_FOUND, "not_found").into_response();
    }
    let mut resp = Response::new(if *req.method() == Method::HEAD {
        Body::empty()
    } else {
        Body::from(bytes)
    });
    // The separately updated data root must not supply executable content at the app's origin.
    let media_type = match (separate_data, content_type(&resolved)) {
        (Some(_), media_type) if media_type != "application/json" => "application/octet-stream",
        (_, media_type) => media_type,
    };
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(media_type));
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    resp
}

const BODY_LIMIT: usize = 64 * 1024;
const _: () = assert!(MAX_PLAN < BODY_LIMIT);

pub fn router(app: Arc<App>) -> Router {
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
        .fallback(static_files)
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree() -> PathBuf {
        let dir = crate::settings::tests_support::tempdir("static");
        std::fs::write(dir.join("index.html"), "<html></html>").unwrap();
        std::fs::create_dir(dir.join("data")).unwrap();
        std::fs::write(dir.join("data/x.json"), "{}").unwrap();
        std::fs::write(dir.join(".secret"), "no").unwrap();
        let outside = crate::settings::tests_support::tempdir("outside");
        std::fs::write(outside.join("leak.txt"), "leak").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("leak.txt"), dir.join("link.txt")).unwrap();
        dir
    }

    #[test]
    fn static_paths_stay_under_the_root() {
        let root = tree();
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
        let root = tree();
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
}
