//! Ledger creation and offline verification, done in the storage folder instead of over the admin socket.
//!
//! The gateway refuses to start without a ledger (L8) and answers `gateway-running` to a creation request while it runs, so
//! the socket cannot be the way a first ledger comes to exist. These functions are the only code in the CLI that touches
//! the real ledger; both are reached from `run` only after the owner-terminal guard (creation) or read-only (verify).
//!
//! Safety, in order: the trading date is plausible, the folder is the private folder the gateway would accept, no gateway
//! answers on its socket, and the token lock (the first thing a starting gateway takes) is held here for the whole
//! creation so none can start in between. Messages are fixed strings: no path, hash or file text reaches the terminal.

use crate::render::Rendered;
use pbl_account::event::{Event, Genesis};
use pbl_account::time::TradingDate;
use pbl_ledger::{Ledger, LedgerError};
use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};

/// The gateway's socket and lock names inside the storage folder (`pbl-gateway::admin::SOCKET_FILE`, `run::start`).
const SOCKET_FILE: &str = "admin.sock";
const TOKEN_LOCK_FILE: &str = "token.lock";
/// New York is never behind UTC-5, so "now minus five hours" is a date that is not later than the real one there.
const NEW_YORK_FLOOR_OFFSET_MS: i64 = 5 * 3_600_000;
const DAY_MS: i64 = 86_400_000;
/// Longest run without a trading day is a long weekend plus a holiday; ten days leaves room and still catches typos.
const MAX_DAYS_BACK: i64 = 10;

fn done(out: String) -> Rendered {
    Rendered {
        out,
        err: String::new(),
        code: 0,
    }
}

fn refuse(code: i32, msg: &str) -> Rendered {
    Rendered {
        out: String::new(),
        err: format!("{msg}\n"),
        code,
    }
}

/// Days since 1970-01-01 (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The date is a weekday, not after today in New York, and not more than ten days back. The owner supplies it because the
/// CLI has no market calendar; the checks catch a typo or a wrong day, not a holiday.
fn check_date(date: &TradingDate, now_ms: i64) -> Result<(), &'static str> {
    // `TradingDate` prints as YYYY-MM-DD and only holds valid dates.
    let s = date.to_string();
    let num = |r: std::ops::Range<usize>| s[r].parse::<i64>().unwrap_or(0);
    let days = days_from_civil(num(0..4), num(5..7), num(8..10));
    // 1970-01-01 was a Thursday; 0 = Sunday.
    let weekday = (days + 4).rem_euclid(7);
    if weekday == 0 || weekday == 6 {
        return Err("the trading date must be a weekday");
    }
    let today = (now_ms - NEW_YORK_FLOOR_OFFSET_MS).div_euclid(DAY_MS);
    if days > today || days < today - MAX_DAYS_BACK {
        return Err(
            "the trading date must be the last New York trading day on or before today (not in the future, at most 10 days back)",
        );
    }
    Ok(())
}

/// The folder the gateway accepts (`settings::check_storage`) plus owner-writable and owned by the running user, so the
/// files made here are ones the service user can open. Never created here.
fn check_dir(dir: &Path, uid: Option<u32>) -> Result<PathBuf, &'static str> {
    let canon = dir
        .canonicalize()
        .map_err(|_| "the storage folder does not exist (it is never created by this command)")?;
    if canon.ancestors().any(|a| a.join(".git").exists()) {
        return Err("the storage folder must not be inside a git checkout");
    }
    let meta = fs::metadata(&canon).map_err(|_| "cannot read the storage folder")?;
    if !meta.is_dir() {
        return Err("the storage folder is not a folder");
    }
    let uid = uid.ok_or("cannot tell which user is running this command")?;
    if meta.uid() != uid {
        return Err("the storage folder belongs to another user; run this as the service user");
    }
    let mode = meta.permissions().mode();
    if mode & 0o077 != 0 || mode & 0o700 != 0o700 {
        return Err("the storage folder must be mode 0700 (owner only)");
    }
    Ok(canon)
}

/// A socket that accepts a connection means a live gateway. A leftover socket file that refuses is dead. Anything else
/// (permission denied, not a socket, ...) cannot be told apart from a live one, so it blocks.
fn check_no_gateway(dir: &Path) -> Result<(), &'static str> {
    let sock = dir.join(SOCKET_FILE);
    let meta = match fs::symlink_metadata(&sock) {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("cannot look at the socket path in the storage folder"),
    };
    // `connect()` on something that is not a socket fails differently per platform (Linux: ECONNREFUSED), so only a real
    // socket file may be judged dead by a refused connection.
    if !meta.file_type().is_socket() {
        return Err(
            "cannot tell whether a gateway is running (its socket path is not a socket); stop it and remove the file",
        );
    }
    match UnixStream::connect(&sock) {
        Ok(_) => Err("a gateway is running on this folder (gateway-running); stop it first"),
        Err(e) if e.kind() == ErrorKind::ConnectionRefused => Ok(()),
        Err(_) => Err(
            "cannot tell whether a gateway is running (its socket file is unusable); stop it and remove the file",
        ),
    }
}

/// Takes the gateway's token lock the way `TokenLock::acquire` does (created 0600, exclusive, advisory). A starting gateway
/// takes it before it opens the ledger, so holding it here keeps one from starting mid-creation. A held lock does not
/// prove a gateway runs (the gateway can drop it after a failed broker start); the socket check and the ledger's own
/// lock probe in `--recover` cover that case.
fn take_token_lock(dir: &Path) -> Result<File, &'static str> {
    let path = dir.join(TOKEN_LOCK_FILE);
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .mode(0o600)
        .open(&path)
        .map_err(|_| "cannot open the token lock file in the storage folder")?;
    file.set_permissions(fs::Permissions::from_mode(0o600))
        .map_err(|_| "cannot set the token lock file mode")?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(std::fs::TryLockError::WouldBlock) => {
            Err("the token lock is held, so a gateway is running; stop it first")
        }
        Err(_) => Err("cannot take the token lock"),
    }
}

fn ledger_refusal(e: &LedgerError, recover: bool) -> String {
    match e {
        LedgerError::Missing => {
            "there is no ledger to archive (--recover needs the old files)".into()
        }
        LedgerError::AlreadyExists(_) if recover => {
            "an archive name or a leftover file is already in the way; nothing was overwritten, check the folder".into()
        }
        LedgerError::AlreadyExists(_) => {
            "a ledger or a leftover file already exists; nothing was overwritten (use --recover to archive it)"
                .into()
        }
        // `init_recover` renames the old files before it creates the new ledger, so a late failure can leave them archived.
        other if recover => format!(
            "ledger error: {}; the old files may already be archived (ledger.broken-*): check the folder before running this again",
            other.code()
        ),
        LedgerError::Locked => "another process holds the ledger; stop the gateway first".into(),
        other => format!("ledger error: {}", other.code()),
    }
}

/// `ledger init [--recover] --trading-date D`. The caller has already checked that stdin is the owner's terminal.
pub fn ledger_init(
    dir: &Path,
    recover: bool,
    trading_date: TradingDate,
    uid: Option<u32>,
    now_ms: i64,
) -> Rendered {
    if let Err(m) = check_date(&trading_date, now_ms) {
        return refuse(2, m);
    }
    let canon = match check_dir(dir, uid) {
        Ok(c) => c,
        Err(m) => return refuse(1, m),
    };
    if let Err(m) = check_no_gateway(&canon) {
        return refuse(1, m);
    }
    let _lock = match take_token_lock(&canon) {
        Ok(l) => l,
        Err(m) => return refuse(1, m),
    };
    let genesis = Event::Genesis(Genesis {
        recovered: recover,
        creation_trading_date: trading_date,
    });
    let Ok((kind, v, payload)) = genesis.to_parts() else {
        return refuse(1, "could not encode the first ledger event");
    };
    if kind != pbl_ledger::GENESIS_KIND {
        return refuse(1, "the first ledger event has an unexpected kind");
    }
    let made = if recover {
        Ledger::init_recover(&canon, now_ms, v, &payload)
    } else {
        Ledger::init(&canon, now_ms, v, &payload)
    };
    match made {
        // Drop the writer, then read the folder back the way the owner's verify does.
        Ok(l) => drop(l),
        Err(e) => return refuse(1, &ledger_refusal(&e, recover)),
    }
    match Ledger::verify_readonly(&canon) {
        Ok(r) if r.events == 1 && r.anchor_lag == 0 => done(if recover {
            "ledger created; the previous files were archived next to it (read-only, nothing deleted)\n"
                .into()
        } else {
            "ledger created\n".into()
        }),
        _ => refuse(
            1,
            "the new ledger did not verify when read back; do not start the gateway",
        ),
    }
}

/// `ledger verify --offline`: chain and anchor, read-only, counts and codes only.
pub fn ledger_verify(dir: &Path) -> Rendered {
    let canon = match dir.canonicalize() {
        Ok(c) => c,
        Err(_) => return refuse(1, "the storage folder does not exist"),
    };
    match Ledger::verify_readonly(&canon) {
        Ok(r) => {
            let mut out = format!("ok: {} events\n", r.events);
            if r.anchor_lag > 0 {
                out.push_str(&format!(
                    "the anchor trails the tip by {}; the gateway repairs it when it starts\n",
                    r.anchor_lag
                ));
            }
            done(out)
        }
        Err(LedgerError::Locked) => refuse(
            1,
            "the ledger is in use (the gateway is running); verify through it by leaving out --offline",
        ),
        Err(e) => refuse(1, &format!("ledger problem: {}", e.code())),
    }
}
