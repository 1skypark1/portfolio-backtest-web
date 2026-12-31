//! The admin socket (section 8.2 "관리"): the commands only the owner's terminal may send, over a Unix socket in the service
//! user's folder (mode 0600, one JSON object per line). There is no HTTP path to any of this.
//!
//! Who may connect is decided twice: the folder is 0700 and the socket 0600, and every connection's peer user id must be the
//! one that owns the folder. Every request is answered with one line and the connection closes.

use crate::core::CommitError;
use crate::engine::Gateway;
use crate::http::App;
use crate::shadow;
use pbl_account::admin::{
    AckItem, MAX_FRAME, PasskeyItem, PendingPasskey, Request, Response, Secret, StatusRedacted,
    decode, encode,
};
use pbl_account::code::Code;
use pbl_account::event::{CredentialRef, Event, HaltBy, SessionsRevoked};
use pbl_account::time::Millis;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};

pub const SOCKET_FILE: &str = "admin.sock";

/// What `KeyImport` does with the credentials: store them in the Keychain and bring the broker client up. Kept behind a trait
/// so the socket logic is testable without a Keychain or a network.
pub trait KeyHandler: Send + Sync {
    fn import(&self, client_id: &str, client_secret: &str) -> Result<(), &'static str>;
}

pub struct Admin {
    pub app: Arc<App>,
    pub keys: Arc<dyn KeyHandler>,
}

fn refused(code: Option<Code>, reason: &str) -> Response {
    Response::Refused {
        code,
        reason: reason.to_string(),
    }
}

fn from_refusal(r: crate::ops::Refusal) -> Response {
    Response::Refused {
        code: r.code,
        reason: r.reason.to_string(),
    }
}

/// Activates the passkey waiting for approval when `fingerprint` is the one the owner was shown (SEC2). The ledger records it
/// before it can be used; a revoked credential is not brought back. An approval of which only the anchor failed is committed (L3),
/// so it is in force and the halt tells of the failure. One that is unsure or rejected is refused and activates nothing.
pub fn approve_enrollment(app: &App, fingerprint: &str) -> Response {
    // the expiry is judged at the time of the request, not after a wait for the core lock
    let asked_at = app.gw.clock.now();
    let cred = match app.auth.take_pending(fingerprint, asked_at.0) {
        Ok(c) => c,
        Err(reason) => return refused(None, reason),
    };
    if app.auth.is_revoked(&cred.id) {
        return refused(Some(Code::CredentialRevoked), "credential-revoked");
    }
    {
        let mut core = app.gw.core.lock().unwrap();
        let now = app.gw.clock.now(); // under the lock, like the actions in `ops`
        let recorded = core.commit(
            now,
            &Event::PasskeyEnrolled(CredentialRef {
                credential_id: cred.id.clone(),
            }),
        );
        match recorded {
            Ok(_) | Err(CommitError::Unanchored) => {}
            Err(CommitError::Unsure(_) | CommitError::Rejected(_)) => {
                return refused(Some(Code::LedgerWriteFailed), "ledger-write-failed");
            }
        }
    }
    app.auth.add_cred(cred);
    crate::logline("ENROLL APPROVED");
    Response::Ok {}
}

pub fn status(gw: &Gateway) -> StatusRedacted {
    let core = gw.core.lock().unwrap();
    let (seq, hash) = core.tip();
    let v = &core.view;
    StatusRedacted {
        halted: core.is_halted(),
        halt_codes: core.all_halt_codes(),
        chain_ok: !core
            .all_halt_codes()
            .iter()
            .any(|c| matches!(c, Code::LedgerChainBroken | Code::LedgerAnchorMismatch)),
        head_seq: seq,
        head_hash_prefix: pbl_account::canon::prefix8(&hash),
        last_reconcile_at: v.last_reconcile.as_ref().map(|r| r.at),
        reconcile_ok: v.last_reconcile.as_ref().map(|r| r.ok),
        last_snapshot_at: v.last_snapshot.as_ref().map(|(_, _, at)| *at),
        pending_acks: v.halt.pending_acks().len() as u32,
        live_orders: v
            .last_snapshot
            .as_ref()
            .map_or(0, |(_, s, _)| s.open_orders.len() as u32),
    }
}

impl Admin {
    /// The broker calendar's trading days for the shadow report, or the refusal to give.
    fn calendar_days(
        &self,
        from: pbl_account::time::TradingDate,
        to: pbl_account::time::TradingDate,
    ) -> Result<Vec<shadow::TradingDay>, Response> {
        let gw = &self.app.gw;
        if let Some(c) = gw.reads_stopped() {
            return Err(refused(Some(c), "reads-stopped"));
        }
        let Some(broker) = gw.broker.read().unwrap().clone() else {
            return Err(refused(Some(Code::BrokerUnavailable), "no-broker"));
        };
        let token = gw.token.lock().unwrap().clone();
        if let Some(t) = token
            && let Err(f) = t.authenticate()
        {
            return Err(refused(Some(f.code()), "calendar-unreadable"));
        }
        let cal = |date: &str| {
            broker
                .api()
                .market_calendar_us(Some(date))
                .map(|r| r.value)
                .map_err(|e| crate::broker::classify(&e))
        };
        shadow::trading_days(&cal, from, to)
            .map_err(|f| refused(Some(f.code()), "calendar-unreadable"))
    }

    /// Runs one request. Blocking: a resume or an ack reads the broker, so this runs on a blocking thread.
    pub fn handle(&self, req: Request) -> Response {
        let gw = &self.app.gw;
        let now = gw.clock.now();
        match req {
            Request::Status { .. } => Response::Status(status(gw)),
            Request::Halt {} => match gw.owner_halt(HaltBy::OwnerMac) {
                Ok(()) => Response::Ok {},
                Err(r) => from_refusal(r),
            },
            Request::Resume {
                codes,
                confirm_single_issuer,
            } => match gw.resume(&codes, confirm_single_issuer) {
                Ok(_) => Response::Ok {},
                Err(r) => from_refusal(r),
            },
            Request::AckList {} => Response::AckList {
                items: gw
                    .ack_list()
                    .into_iter()
                    .map(|(order_id, halt_seq)| AckItem { order_id, halt_seq })
                    .collect(),
            },
            Request::AckOrder { order_id } => match gw.ack_order(&order_id) {
                Ok(()) => Response::Ok {},
                Err(r) => from_refusal(r),
            },
            Request::AckPosition {} => match gw.ack_position() {
                Ok(()) => Response::Ok {},
                Err(r) => from_refusal(r),
            },
            Request::KeyImport {
                client_id,
                client_secret,
            } => match self.keys.import(client_id.expose(), client_secret.expose()) {
                Ok(()) => Response::Ok {},
                Err(reason) => refused(None, reason),
            },
            Request::PasskeyEnrollCode {} => {
                let (code, expires) = self.app.auth.issue_enroll_code(now.0);
                Response::EnrollCode {
                    code: Secret::new(code),
                    expires_at: Millis(expires),
                }
            }
            Request::PasskeyPending {} => Response::PasskeyPending {
                pending: self.app.auth.pending(now.0).map(|(fingerprint, expires)| {
                    PendingPasskey {
                        fingerprint,
                        expires_at: Millis(expires),
                    }
                }),
            },
            Request::PasskeyApprove { fingerprint } => approve_enrollment(&self.app, &fingerprint),
            Request::PasskeyReject {} => {
                self.app.auth.reject_pending();
                crate::logline("ENROLL REJECTED");
                Response::Ok {}
            }
            Request::PasskeyList {} => Response::PasskeyList {
                items: self
                    .app
                    .auth
                    .all_creds()
                    .into_iter()
                    .map(|(credential_id, revoked)| PasskeyItem {
                        credential_id,
                        revoked,
                    })
                    .collect(),
            },
            Request::PasskeyRevoke { credential_id } => {
                if !self.app.auth.revoke_cred(&credential_id) {
                    return refused(None, "unknown-credential");
                }
                let mut core = gw.core.lock().unwrap();
                let now = gw.clock.now(); // under the lock, like the actions in `ops`
                match core.commit(now, &Event::PasskeyRevoked(CredentialRef { credential_id })) {
                    Ok(_) => Response::Ok {},
                    Err(_) => refused(Some(Code::LedgerWriteFailed), "ledger-write-failed"),
                }
            }
            Request::SessionsRevoke {} => {
                self.app.auth.clear_sessions();
                let mut core = gw.core.lock().unwrap();
                let now = gw.clock.now();
                match core.commit(now, &Event::SessionsRevoked(SessionsRevoked {})) {
                    Ok(_) => Response::Ok {},
                    Err(_) => refused(Some(Code::LedgerWriteFailed), "ledger-write-failed"),
                }
            }
            // The gateway holds the ledger open and exclusive (L7), and a running gateway means the ledger exists (L8): a ledger is
            // created and recovered with the gateway stopped, directly on the folder.
            Request::LedgerInit { .. } => refused(None, "gateway-running"),
            Request::LedgerVerify {} => {
                let core = gw.core.lock().unwrap();
                Response::Verified {
                    diffs: u32::from(!core.verify_chain()),
                }
            }
            Request::ShadowReport { .. } => {
                // the scheduled days are the broker calendar's, read now and outside the core lock (D5 supplement 2)
                let range = {
                    let core = gw.core.lock().unwrap();
                    shadow::shadow_start(&core.view)
                        .map(|s| (crate::nytime::ny_date(s), crate::nytime::ny_date(now)))
                };
                let days = match range {
                    None => Vec::new(),
                    Some((from, to)) => match self.calendar_days(from, to) {
                        Ok(d) => d,
                        Err(r) => return r,
                    },
                };
                let core = gw.core.lock().unwrap();
                // a replay that cannot run is an error in the report (DA3), never a zero
                let diffs = shadow::replay(&core).ok().map(|r| r.diffs);
                Response::ShadowReport(shadow::report(&core, now, &days, diffs).redacted)
            }
            Request::ShadowVerify {} => {
                let core = gw.core.lock().unwrap();
                match shadow::replay(&core) {
                    Ok(r) => Response::Verified { diffs: r.diffs },
                    Err(c) => refused(Some(c), "ledger-unreadable"),
                }
            }
            Request::TossShapeCheck {} => {
                let Some(broker) = gw.broker.read().unwrap().clone() else {
                    return refused(Some(Code::BrokerUnavailable), "no-broker");
                };
                if let Some(c) = gw.reads_stopped() {
                    return refused(Some(c), "reads-stopped");
                }
                let token = gw.token.lock().unwrap().clone();
                if let Some(t) = token
                    && let Err(f) = t.authenticate()
                {
                    return refused(Some(f.code()), "read-failed");
                }
                let symbol = {
                    let core = gw.core.lock().unwrap();
                    core.view
                        .effective_target()
                        .and_then(|t| t.assets.first().map(|a| a.symbol.clone()))
                };
                let report = crate::shape::check(&broker, symbol.as_deref(), &*gw.clock);
                for n in &report.notes {
                    crate::logline(&format!("SHAPE {n}"));
                }
                Response::Verified {
                    diffs: report.diffs,
                }
            }
        }
    }
}

/// The folder owner's user id, which the socket's peer must have.
fn folder_owner(dir: &Path) -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(dir).ok().map(|m| m.uid())
}

/// Binds the socket (0600). A live socket from another gateway refuses the start; a stale file is replaced.
pub async fn bind(dir: &Path) -> Result<UnixListener, Code> {
    use std::os::unix::fs::{FileTypeExt, PermissionsExt};
    let path = dir.join(SOCKET_FILE);
    if let Ok(m) = std::fs::symlink_metadata(&path) {
        if !m.file_type().is_socket() {
            return Err(Code::ConfigInvalid);
        }
        if UnixStream::connect(&path).await.is_ok() {
            return Err(Code::ConfigInvalid);
        }
        std::fs::remove_file(&path).map_err(|_| Code::ConfigInvalid)?;
    }
    let l = UnixListener::bind(&path).map_err(|_| Code::ConfigInvalid)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
        .map_err(|_| Code::ConfigInvalid)?;
    Ok(l)
}

async fn serve_one(admin: Arc<Admin>, stream: UnixStream, owner_uid: u32) {
    // only the user that owns the folder may talk to it
    let Ok(cred) = stream.peer_cred() else { return };
    if cred.uid() != owner_uid {
        return;
    }
    let (rd, mut wr) = stream.into_split();
    let mut rd = BufReader::new(rd.take((MAX_FRAME + 1) as u64));
    let mut line = Vec::new();
    let read = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        rd.read_until(b'\n', &mut line),
    )
    .await;
    let reply = match read {
        Ok(Ok(n)) if n > 0 => match decode::<Request>(&line) {
            Ok(req) => {
                let a = admin.clone();
                match tokio::task::spawn_blocking(move || a.handle(req)).await {
                    Ok(r) => r,
                    Err(_) => refused(None, "internal"),
                }
            }
            Err(_) => refused(None, "malformed-request"),
        },
        _ => return,
    };
    if let Ok(bytes) = encode(&reply) {
        let _ = wr.write_all(&bytes).await;
    }
}

/// Accepts connections until the listener is dropped.
pub async fn serve(admin: Arc<Admin>, listener: UnixListener, dir: PathBuf) {
    let Some(owner) = folder_owner(&dir) else {
        return;
    };
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            return;
        };
        tokio::spawn(serve_one(admin.clone(), stream, owner));
    }
}

/// A client call, for the CLI and the tests: one request, one answer.
pub async fn call(dir: &Path, req: &Request) -> Result<Response, Code> {
    let mut s = UnixStream::connect(dir.join(SOCKET_FILE))
        .await
        .map_err(|_| Code::ConfigInvalid)?;
    let bytes = encode(req).map_err(|_| Code::ConfigInvalid)?;
    s.write_all(&bytes).await.map_err(|_| Code::ConfigInvalid)?;
    let mut buf = Vec::new();
    s.take((MAX_FRAME + 1) as u64)
        .read_to_end(&mut buf)
        .await
        .map_err(|_| Code::ConfigInvalid)?;
    decode(&buf).map_err(|_| Code::ConfigInvalid)
}
