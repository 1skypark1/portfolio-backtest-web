//! Orchestration: parse, guard, prompt, send, render. The terminal and the output streams are injected so the tests
//! drive it with a fake socket and a scripted terminal.

use crate::args::{self, Command, Parsed};
use crate::client;
use crate::local;
use crate::render;
use pbl_account::admin::{Request, Secret};
use std::ffi::OsString;
use std::io::{self, BufRead, IsTerminal, Read, Write};
use std::path::PathBuf;
use std::process::{Command as Proc, Stdio};
use std::time::Duration;

pub struct Config {
    pub default_socket: Option<PathBuf>,
    /// The storage folder for the commands that work in it: `$PBL_DIR`, else the service user's pbl folder.
    pub default_dir: Option<PathBuf>,
    pub timeout: Duration,
    /// How often `passkey enroll` asks whether the phone has registered.
    pub poll: Duration,
    /// Wall clock in epoch milliseconds, read once at start.
    pub now_ms: i64,
    /// The running user's id, asked for only when a command needs it (`None`: unknown, so such commands refuse).
    pub uid: fn() -> Option<u32>,
}

pub trait Terminal {
    /// True when stdin is the owner's interactive terminal.
    fn is_interactive(&self) -> bool;
    /// Reads one line without echo. The prompt names the field, never a value.
    fn read_secret(&mut self, prompt: &str) -> io::Result<String>;
    /// Reads several lines with echo off for the whole sequence (so typed-ahead input is never echoed in between).
    fn read_secrets(&mut self, prompts: &[&str]) -> io::Result<Vec<String>> {
        prompts.iter().map(|p| self.read_secret(p)).collect()
    }
    /// Reads one answer with echo on (a confirmation, not a secret).
    fn read_line(&mut self, prompt: &str) -> io::Result<String>;
}

/// `--socket` is handled by the caller; this is the fallback: `$PBL_ADMIN_SOCKET`, else the service user's folder.
pub fn default_socket(env_socket: Option<OsString>, home: Option<OsString>) -> Option<PathBuf> {
    if let Some(s) = env_socket.filter(|s| !s.is_empty()) {
        return Some(PathBuf::from(s));
    }
    service_folder(home).map(|f| f.join("admin.sock"))
}

/// The service user's pbl folder under `$HOME`: where the gateway keeps the ledger and where its socket is made.
fn service_folder(home: Option<OsString>) -> Option<PathBuf> {
    home.filter(|h| !h.is_empty())
        .map(|h| PathBuf::from(h).join("Library/Application Support/pbl"))
}

/// `--dir` is handled by the caller; this is the fallback: `$PBL_DIR`, else the service user's folder.
pub fn default_dir(env_dir: Option<OsString>, home: Option<OsString>) -> Option<PathBuf> {
    if let Some(d) = env_dir.filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(d));
    }
    service_folder(home)
}

/// Commands that work in the storage folder and never touch the socket.
fn is_local(cmd: &Command) -> bool {
    matches!(
        cmd,
        Command::LedgerInit { .. } | Command::LedgerVerify { offline: true }
    )
}

fn request_for(cmd: &Command) -> Option<Request> {
    Some(match cmd {
        Command::Status { redacted } => Request::Status {
            redacted: *redacted,
        },
        Command::Halt => Request::Halt {},
        Command::SessionsRevoke => Request::SessionsRevoke {},
        Command::Resume {
            codes,
            confirm_single_issuer,
        } => Request::Resume {
            codes: codes.clone(),
            confirm_single_issuer: *confirm_single_issuer,
        },
        Command::AckList => Request::AckList {},
        Command::AckOrder(id) => Request::AckOrder {
            order_id: id.clone(),
        },
        Command::AckPosition => Request::AckPosition {},
        Command::KeyImport => return None,
        Command::PasskeyEnroll => Request::PasskeyEnrollCode {},
        Command::PasskeyList => Request::PasskeyList {},
        Command::PasskeyRevoke(id) => Request::PasskeyRevoke {
            credential_id: id.clone(),
        },
        // handled in the folder, see `is_local`
        Command::LedgerInit { .. } | Command::LedgerVerify { offline: true } => return None,
        Command::LedgerVerify { offline: false } => Request::LedgerVerify {},
        Command::ShadowReport { redacted } => Request::ShadowReport {
            redacted: *redacted,
        },
        Command::ShadowVerify => Request::ShadowVerify {},
        Command::TossShapeCheck => Request::TossShapeCheck {},
    })
}

/// Commands the owner runs from their own terminal (AGENTS.md); the key command has no request until the prompts are
/// answered.
fn owner_only(cmd: &Command) -> bool {
    matches!(cmd, Command::KeyImport | Command::LedgerInit { .. })
        || request_for(cmd).is_some_and(|r| r.owner_only())
}

fn secret_value(v: &str) -> Result<Secret, &'static str> {
    let v = v.trim();
    if v.is_empty() {
        return Err("empty value; nothing was sent");
    }
    Ok(Secret::new(v))
}

fn prompt_pair(term: &mut dyn Terminal) -> Result<(Secret, Secret), &'static str> {
    let mut v = term
        .read_secrets(&["broker client id: ", "broker client secret: "])
        .map_err(|_| "could not read the value from the terminal")?;
    if v.len() != 2 {
        return Err("could not read the value from the terminal");
    }
    let secret = v.pop().unwrap_or_default();
    let id = v.pop().unwrap_or_default();
    Ok((secret_value(&id)?, secret_value(&secret)?))
}

pub fn run(
    argv: &[String],
    cfg: &Config,
    term: &mut dyn Terminal,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> i32 {
    let inv = match args::parse(argv) {
        Ok(Parsed::Help) => {
            let _ = out.write_all(args::USAGE.as_bytes());
            return 0;
        }
        Ok(Parsed::Run(i)) => i,
        Err(e) => {
            let _ = writeln!(err, "pbl: {}\n", e.0);
            let _ = err.write_all(args::USAGE.as_bytes());
            return 2;
        }
    };
    let cmd = inv.command;
    if owner_only(&cmd) && !term.is_interactive() {
        let _ = writeln!(
            err,
            "pbl: this command runs only from the owner's terminal (stdin must be a terminal)"
        );
        return 2;
    }
    if is_local(&cmd) {
        let Some(dir) = inv.dir.or_else(|| cfg.default_dir.clone()) else {
            let _ = writeln!(
                err,
                "pbl: no storage folder: pass --dir PATH or set PBL_DIR"
            );
            return 2;
        };
        let r = match cmd {
            Command::LedgerInit {
                recover,
                trading_date,
            } => local::ledger_init(&dir, recover, trading_date, (cfg.uid)(), cfg.now_ms),
            _ => local::ledger_verify(&dir),
        };
        let _ = out.write_all(r.out.as_bytes());
        let _ = err.write_all(r.err.as_bytes());
        return r.code;
    }
    let Some(socket) = inv.socket.or_else(|| cfg.default_socket.clone()) else {
        let _ = writeln!(
            err,
            "pbl: no admin socket: pass --socket PATH or set PBL_ADMIN_SOCKET"
        );
        return 2;
    };
    if cmd == Command::PasskeyEnroll {
        return enroll(&socket, cfg, term, out, err);
    }
    let req = match request_for(&cmd) {
        Some(r) => r,
        None => match prompt_pair(term) {
            Ok((client_id, client_secret)) => Request::KeyImport {
                client_id,
                client_secret,
            },
            Err(m) => {
                let _ = writeln!(err, "pbl: {m}");
                return 2;
            }
        },
    };
    let resp = match client::request(&socket, &req, cfg.timeout) {
        Ok(r) => r,
        Err(e) => {
            let _ = writeln!(err, "pbl: {e}");
            return 1;
        }
    };
    let r = render::render(&cmd, resp);
    let _ = out.write_all(r.out.as_bytes());
    let _ = err.write_all(r.err.as_bytes());
    r.code
}

/// `passkey enroll` (SEC2): issue the code, wait for the phone to register a passkey with it, show that passkey's fingerprint
/// (the phone shows the same one) and activate it only when the owner types `yes`. Anything else, an unreadable answer or a
/// fingerprint of the wrong form discards it. Without a registration before the code expires nothing is added.
fn enroll(
    socket: &std::path::Path,
    cfg: &Config,
    term: &mut dyn Terminal,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> i32 {
    let call = |req: &Request| client::request(socket, req, cfg.timeout);
    let expires_at = match call(&Request::PasskeyEnrollCode {}) {
        Ok(pbl_account::admin::Response::EnrollCode { code, expires_at }) => {
            let r = render::render(
                &Command::PasskeyEnroll,
                pbl_account::admin::Response::EnrollCode { code, expires_at },
            );
            let _ = out.write_all(r.out.as_bytes());
            let _ = err.write_all(r.err.as_bytes());
            if r.code != 0 {
                return r.code;
            }
            expires_at
        }
        Ok(other) => {
            let r = render::render(&Command::PasskeyEnroll, other);
            let _ = out.write_all(r.out.as_bytes());
            let _ = err.write_all(r.err.as_bytes());
            return if r.code == 0 { 1 } else { r.code };
        }
        Err(e) => {
            let _ = writeln!(err, "pbl: {e}");
            return 1;
        }
    };
    let _ = writeln!(
        out,
        "Enter the code on the phone. Waiting for its registration (Ctrl-C stops; nothing is added)..."
    );
    let _ = out.flush();
    let left = u64::try_from(expires_at.0.saturating_sub(cfg.now_ms)).unwrap_or(0);
    let deadline = std::time::Instant::now() + Duration::from_millis(left);
    let fingerprint = loop {
        match call(&Request::PasskeyPending {}) {
            Ok(pbl_account::admin::Response::PasskeyPending { pending: Some(p) }) => {
                break p.fingerprint;
            }
            Ok(pbl_account::admin::Response::PasskeyPending { pending: None }) => {}
            Ok(other) => {
                let r = render::render(&Command::PasskeyEnroll, other);
                let _ = err.write_all(r.err.as_bytes());
                return 1;
            }
            Err(e) => {
                let _ = writeln!(err, "pbl: {e}");
                return 1;
            }
        }
        if std::time::Instant::now() >= deadline {
            let _ = writeln!(
                err,
                "pbl: the code expired before a passkey was registered; nothing was added"
            );
            return 1;
        }
        std::thread::sleep(cfg.poll);
    };
    let discard = |out: &mut dyn Write, err: &mut dyn Write, why: &str| -> i32 {
        match call(&Request::PasskeyReject {}) {
            Ok(pbl_account::admin::Response::Ok {}) => {
                let _ = writeln!(out, "{why}: the passkey was discarded");
            }
            _ => {
                let _ = writeln!(
                    err,
                    "pbl: {why}; the gateway did not confirm the discard, it drops the passkey within five minutes"
                );
            }
        }
        1
    };
    if !render::fingerprint_ok(&fingerprint) {
        let _ = writeln!(
            err,
            "pbl: the gateway sent a fingerprint of the wrong form; it was not shown"
        );
        return discard(out, err, "not approved");
    }
    let _ = writeln!(
        out,
        "A passkey was registered.\nfingerprint: {fingerprint}\nThe phone shows the fingerprint of the passkey it made. Approve only if the two are the same."
    );
    let _ = out.flush();
    let answer = term.read_line("Same fingerprint on the phone? Type yes to approve: ");
    if !answer.is_ok_and(|a| a.trim() == "yes") {
        return discard(out, err, "not approved");
    }
    match call(&Request::PasskeyApprove { fingerprint }) {
        Ok(pbl_account::admin::Response::Ok {}) => {
            let _ = writeln!(out, "approved: the passkey is active; log in on the phone");
            0
        }
        Ok(other) => {
            let r = render::render(&Command::PasskeyEnroll, other);
            let _ = err.write_all(r.err.as_bytes());
            1
        }
        Err(e) => {
            let _ = writeln!(err, "pbl: {e}");
            1
        }
    }
}

/// The real terminal. Hidden input uses `stty -echo` (no libc dependency); if echo cannot be turned off the prompt fails.
pub struct StdTerminal;

struct EchoOff;

fn stty(arg: &str) -> io::Result<bool> {
    Ok(Proc::new("/bin/stty")
        .arg(arg)
        .stdin(Stdio::inherit())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?
        .success())
}

impl EchoOff {
    fn new() -> io::Result<EchoOff> {
        if stty("-echo")? {
            Ok(EchoOff)
        } else {
            Err(io::Error::other("cannot turn off terminal echo"))
        }
    }
}

impl Drop for EchoOff {
    fn drop(&mut self) {
        let _ = stty("echo");
    }
}

impl Terminal for StdTerminal {
    fn is_interactive(&self) -> bool {
        io::stdin().is_terminal()
    }

    fn read_secret(&mut self, prompt: &str) -> io::Result<String> {
        Ok(self.read_secrets(&[prompt])?.remove(0))
    }

    fn read_secrets(&mut self, prompts: &[&str]) -> io::Result<Vec<String>> {
        let mut e = io::stderr();
        let guard = EchoOff::new()?;
        let mut lines = vec![];
        let mut res = Ok(());
        for p in prompts {
            let _ = write!(e, "{p}");
            let _ = e.flush();
            let mut line = String::new();
            let r = io::stdin().lock().take(4096).read_line(&mut line);
            let _ = writeln!(e);
            if let Err(x) = r {
                res = Err(x);
                break;
            }
            lines.push(line);
        }
        drop(guard);
        res?;
        Ok(lines)
    }

    fn read_line(&mut self, prompt: &str) -> io::Result<String> {
        let mut e = io::stderr();
        let _ = write!(e, "{prompt}");
        let _ = e.flush();
        let mut line = String::new();
        io::stdin().lock().take(4096).read_line(&mut line)?;
        Ok(line)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn socket_default_order() {
        let h = Some(OsString::from("/Users/svc"));
        assert_eq!(
            default_socket(Some("/x/a.sock".into()), h.clone()),
            Some(PathBuf::from("/x/a.sock"))
        );
        assert_eq!(
            default_socket(Some("".into()), h),
            Some(PathBuf::from(
                "/Users/svc/Library/Application Support/pbl/admin.sock"
            ))
        );
        assert_eq!(default_socket(None, None), None);
    }
}
