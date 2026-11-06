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
