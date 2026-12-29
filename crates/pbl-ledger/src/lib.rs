//! Append-only hash-chained SQLite ledger (docs/CONTRACT.md section 8.11, L1-L8).
//!
//! The crate knows no event schema: a caller hands in `kind`, `v` and an already canonical (JCS) payload as bytes and gets the
//! same bytes back. What it guarantees is the container: gapless `seq`, the L2 hash chain, durable commits (L3), append-only
//! triggers (L4), the anchor file (L5), the clock rule (L6), a single exclusive writer (L7) and "never create implicitly" (L8).
//!
//! Policy that needs broker data or event meaning (the L8 first reconciliation, H1 halt state, projections' contents) lives in
//! the gateway; this crate only offers the generic reads it needs (`events_since`, `last_of_kind`, `has_kind`).
#![forbid(unsafe_code)]

use rusqlite::{Connection, OpenFlags, params};
use sha2::{Digest, Sha256};
use std::cell::Cell;
use std::fmt;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const LEDGER_FILE: &str = "ledger.db";
pub const ANCHOR_FILE: &str = "ledger.anchor";
/// The gateway's halts that this ledger refused (L3). The gateway reads and writes it; here it only belongs to the ledger it lies
/// beside: `init` does not start a new ledger under it and `init_recover` archives it with the old one (L8).
pub const HELD_HALTS_FILE: &str = "ledger.halts";
const ANCHOR_TMP: &str = "ledger.anchor.tmp";
const HASH_DOMAIN: &[u8] = b"pbl/ledger/v1";
const ANCHOR_MAGIC: &str = "pbl-ledger-anchor v1";
/// L6: a clock earlier than the previous event by more than this many milliseconds halts the writer.
pub const CLOCK_SKEW_LIMIT_MS: i64 = 5_000;
pub const GENESIS_KIND: &str = "GENESIS";

pub type Hash = [u8; 32];
/// `prev` of the first event.
pub const GENESIS_PREV: Hash = [0u8; 32];

/// One stored event. `ts` is `YYYY-MM-DDTHH:MM:SS.mmmZ` (UTC, fixed width, so text order is time order).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Event {
    pub seq: u64,
    pub ts: String,
    pub kind: String,
    pub v: u16,
    pub payload: Vec<u8>,
    pub prev: Hash,
    pub hash: Hash,
}

/// One event to append: the caller's `kind`, `v` and canonical payload bytes (see [`Ledger::append_all`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NewEvent<'a> {
    pub kind: &'a str,
    pub v: u16,
    pub payload: &'a [u8],
}

#[derive(Debug)]
pub enum LedgerError {
    /// L8: no ledger file. `LEDGER_MISSING`.
    Missing,
    /// `init` refused because a ledger (or a leftover) is already there.
    AlreadyExists(PathBuf),
    /// Chain, schema or file damage. `LEDGER_CHAIN_BROKEN`.
    ChainBroken(String),
    /// Anchor missing, unreadable, ahead of the ledger or disagreeing with it. `LEDGER_ANCHOR_MISMATCH`.
    AnchorMismatch(String),
    /// The write failed. The events of a commit that answers this may still be in the file, now or at the next `open`.
    /// `LEDGER_WRITE_FAILED`.
    WriteFailed(String),
    /// Only the anchor write failed: the events before it are committed (L5). `LEDGER_WRITE_FAILED`.
    AnchorFailed(String),
    /// L6. `CLOCK_SKEW`.
    ClockSkew { now_ms: i64, last_ms: i64 },
    /// Another process holds the ledger lock (L7).
    Locked,
    /// Caller passed something the format cannot hold (empty or NUL-bearing kind, `GENESIS` via `append`, time out of range).
    InvalidInput(String),
    /// The file could not be opened or locked for a reason that says nothing about its content (read-only mode,
    /// permissions, I/O error). Not a reason to `--recover`.
    OpenFailed(String),
}

impl LedgerError {
    /// The section 8.14 code this error stops the gateway with, if it maps to one.
    pub fn code(&self) -> &'static str {
        match self {
            LedgerError::Missing => "LEDGER_MISSING",
            LedgerError::AlreadyExists(_) => "CONFIG_INVALID",
            LedgerError::ChainBroken(_) => "LEDGER_CHAIN_BROKEN",
            LedgerError::AnchorMismatch(_) => "LEDGER_ANCHOR_MISMATCH",
            LedgerError::WriteFailed(_) | LedgerError::AnchorFailed(_) => "LEDGER_WRITE_FAILED",
            LedgerError::ClockSkew { .. } => "CLOCK_SKEW",
            LedgerError::Locked => "LEDGER_LOCKED",
            LedgerError::InvalidInput(_) => "LEDGER_INVALID_INPUT",
            LedgerError::OpenFailed(_) => "CONFIG_INVALID",
        }
    }
}

impl fmt::Display for LedgerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LedgerError::Missing => write!(f, "LEDGER_MISSING: no ledger file"),
            LedgerError::AlreadyExists(p) => write!(f, "ledger already exists: {}", p.display()),
            LedgerError::ChainBroken(m) => write!(f, "LEDGER_CHAIN_BROKEN: {m}"),
            LedgerError::AnchorMismatch(m) => write!(f, "LEDGER_ANCHOR_MISMATCH: {m}"),
            LedgerError::WriteFailed(m) => write!(f, "LEDGER_WRITE_FAILED: {m}"),
            LedgerError::AnchorFailed(m) => write!(f, "LEDGER_WRITE_FAILED: anchor: {m}"),
            LedgerError::ClockSkew { now_ms, last_ms } => {
                write!(
                    f,
                    "CLOCK_SKEW: now {now_ms} ms is more than 5 s before the last event {last_ms} ms"
                )
            }
            LedgerError::Locked => write!(f, "LEDGER_LOCKED: another process holds the ledger"),
            LedgerError::InvalidInput(m) => write!(f, "invalid input: {m}"),
            LedgerError::OpenFailed(m) => write!(f, "ledger could not be opened: {m}"),
        }
    }
}

impl std::error::Error for LedgerError {}

fn is_locked(e: &rusqlite::Error) -> bool {
    matches!(
        e,
        rusqlite::Error::SqliteFailure(f, _)
            if f.code == rusqlite::ErrorCode::DatabaseBusy || f.code == rusqlite::ErrorCode::DatabaseLocked
    )
}

/// Classify a sqlite error met while opening or reading. Only real corruption means "the ledger cannot be trusted"
/// (whose remedy is `--recover`); a lock is `Locked`; anything else (read-only file, I/O error, permissions) says nothing
/// about the ledger's content and must not send the owner to archive a good ledger.
fn sql_open_err(e: rusqlite::Error) -> LedgerError {
    if is_locked(&e) {
        return LedgerError::Locked;
    }
    match &e {
        rusqlite::Error::SqliteFailure(f, _)
            if matches!(
                f.code,
                rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt
            ) =>
        {
            LedgerError::ChainBroken(format!("sqlite: {e}"))
        }
        rusqlite::Error::SqliteFailure(..) => LedgerError::OpenFailed(format!("sqlite: {e}")),
        _ => LedgerError::ChainBroken(format!("sqlite: {e}")),
    }
}

fn sql_write_err(e: rusqlite::Error) -> LedgerError {
    LedgerError::WriteFailed(format!("sqlite: {e}"))
}

// ---------------------------------------------------------------- time

/// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Format epoch milliseconds (0..=253402300799999) as `YYYY-MM-DDTHH:MM:SS.mmmZ`.
pub fn format_ts(ms: i64) -> Option<String> {
    if !(0..=253_402_300_799_999).contains(&ms) {
        return None;
    }
    let secs = ms.div_euclid(1000);
    let milli = ms.rem_euclid(1000);
    let (y, mo, d) = civil_from_days(secs.div_euclid(86_400));
    let sod = secs.rem_euclid(86_400);
    Some(format!(
        "{y:04}-{mo:02}-{d:02}T{:02}:{:02}:{:02}.{milli:03}Z",
        sod / 3600,
        sod % 3600 / 60,
        sod % 60
    ))
}

/// Inverse of [`format_ts`]; `None` for anything that is not exactly that fixed format or not a real date.
pub fn parse_ts(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 24
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
        || b[19] != b'.'
        || b[23] != b'Z'
    {
        return None;
    }
    let num = |a: usize, z: usize| -> Option<i64> {
        let part = s.get(a..z)?;
        if part.bytes().all(|c| c.is_ascii_digit()) {
            part.parse().ok()
        } else {
            None
        }
    };
    let (y, mo, d, h, mi, se, ms) = (
        num(0, 4)?,
        num(5, 7)?,
        num(8, 10)?,
        num(11, 13)?,
        num(14, 16)?,
        num(17, 19)?,
        num(20, 23)?,
    );
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 59 {
        return None;
    }
    let days = days_from_civil(y, mo, d);
    if civil_from_days(days) != (y, mo, d) {
        return None; // e.g. Feb 30
    }
    Some(((days * 86_400 + h * 3600 + mi * 60 + se) * 1000) + ms)
}

// ---------------------------------------------------------------- hashing

/// L2: `SHA-256("pbl/ledger/v1" ‖ 0x00 ‖ u64be(seq) ‖ ts ‖ 0x00 ‖ kind ‖ 0x00 ‖ u16be(v) ‖ payload ‖ prev)`.
pub fn compute_hash(seq: u64, ts: &str, kind: &str, v: u16, payload: &[u8], prev: &Hash) -> Hash {
    let mut h = Sha256::new();
    h.update(HASH_DOMAIN);
    h.update([0u8]);
    h.update(seq.to_be_bytes());
    h.update(ts.as_bytes());
    h.update([0u8]);
    h.update(kind.as_bytes());
    h.update([0u8]);
    h.update(v.to_be_bytes());
    h.update(payload);
    h.update(prev);
    let out = h.finalize();
    let mut r = [0u8; 32];
    r.copy_from_slice(&out);
    r
}

pub fn to_hex(h: &Hash) -> String {
    h.iter().map(|b| format!("{b:02x}")).collect()
}

fn from_hex(s: &str) -> Option<Hash> {
    if s.len() != 64 || !s.is_ascii() {
        return None;
    }
    let mut r = [0u8; 32];
    for (i, slot) in r.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(r)
}

// ---------------------------------------------------------------- anchor

fn anchor_text(seq: u64, hash: &Hash) -> String {
    format!("{ANCHOR_MAGIC}\n{seq}\n{}\n", to_hex(hash))
}

fn parse_anchor(text: &str) -> Option<(u64, Hash)> {
    let mut lines = text.lines();
    if lines.next()? != ANCHOR_MAGIC {
        return None;
    }
    let seq: u64 = lines.next()?.parse().ok()?;
    let hash = from_hex(lines.next()?)?;
    if lines.next().is_some() || seq == 0 {
        return None;
    }
    Some((seq, hash))
}

fn sync_dir(dir: &Path) -> std::io::Result<()> {
    fs::File::open(dir)?.sync_all()
}

#[cfg(unix)]
fn create_private_file(path: &Path) -> std::io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

#[cfg(not(unix))]
fn create_private_file(path: &Path) -> std::io::Result<fs::File> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
}

/// L5: write to a temp file, fsync it, rename over the anchor, fsync the directory. (`File::sync_all` is `F_FULLFSYNC` on macOS.)
fn write_anchor(dir: &Path, seq: u64, hash: &Hash) -> std::io::Result<()> {
    let tmp = dir.join(ANCHOR_TMP);
    let _ = fs::remove_file(&tmp);
    let mut f = create_private_file(&tmp)?;
    f.write_all(anchor_text(seq, hash).as_bytes())?;
    f.sync_all()?;
    drop(f);
    fs::rename(&tmp, dir.join(ANCHOR_FILE))?;
    sync_dir(dir)
}

// ---------------------------------------------------------------- schema and verification

// SQLite stores these statements verbatim in sqlite_master.sql, and `check_schema` compares against them byte for byte.
const TABLE_SQL: &str = "CREATE TABLE events(
  seq INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  v INTEGER NOT NULL,
  payload BLOB NOT NULL,
  prev BLOB NOT NULL,
  hash BLOB NOT NULL
)";
const TRIGGER_UPDATE_SQL: &str = "CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END";
const TRIGGER_DELETE_SQL: &str = "CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END";
/// L4 rebuildable side projection mapping `(kind, seq)` for O(log N + K) `last_of_kind` and kind-filtered log queries.
/// Lives outside `events` so `check_schema` and the append-only triggers remain untouched.
const PROJ_KIND_SEQ_SQL: &str = "CREATE TABLE IF NOT EXISTS proj_kind_seq(
  kind TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY(kind, seq)
) WITHOUT ROWID";

fn create_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(&format!(
        "{TABLE_SQL};\n{TRIGGER_UPDATE_SQL};\n{TRIGGER_DELETE_SQL};\n"
    ))
}

fn rebuild_kind_index(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(PROJ_KIND_SEQ_SQL)?;
    conn.execute("DELETE FROM proj_kind_seq", [])?;
    conn.execute(
        "INSERT INTO proj_kind_seq(kind, seq) SELECT kind, seq FROM events",
        [],
    )?;
    Ok(())
}

/// Ensures `proj_kind_seq` exists and matches the verified chain tip. Rebuilds it automatically
/// if missing, dropped, or out of sync with `events`.
fn ensure_kind_index(conn: &Connection, tip_seq: u64) -> Result<(), LedgerError> {
    let tx = conn.unchecked_transaction().map_err(sql_write_err)?;
    tx.execute_batch(PROJ_KIND_SEQ_SQL).map_err(sql_write_err)?;
    let (count, max_seq): (i64, i64) = tx
        .query_row(
            "SELECT COUNT(*), COALESCE(MAX(seq), 0) FROM proj_kind_seq",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(sql_write_err)?;
    if count as u64 != tip_seq || max_seq as u64 != tip_seq {
        rebuild_kind_index(&tx).map_err(sql_write_err)?;
    }
    tx.commit().map_err(sql_write_err)
}

/// The event table and its two triggers must be exactly what `create_schema` made, and nothing else may hang off `events`
/// (an extra `BEFORE INSERT ... RAISE(IGNORE)` trigger would make INSERT a silent no-op).
fn check_schema(conn: &Connection) -> Result<(), LedgerError> {
    let rows: Vec<(String, String, Option<String>)> = conn
        .prepare("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'events' OR name = 'events' ORDER BY name")
        .and_then(|mut s| {
            s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect()
        })
        .map_err(sql_open_err)?;
    let want = [
        ("table", "events", TABLE_SQL),
        ("trigger", "events_no_delete", TRIGGER_DELETE_SQL),
        ("trigger", "events_no_update", TRIGGER_UPDATE_SQL),
    ];
    if rows.len() != want.len() {
        return Err(LedgerError::ChainBroken(format!(
            "schema around `events` has {} objects, expected {} (missing or extra trigger/index/view)",
            rows.len(),
            want.len()
        )));
    }
    for ((t, n, s), (wt, wn, ws)) in rows.iter().zip(want) {
        if t != wt || n != wn || s.as_deref() != Some(ws) {
            return Err(LedgerError::ChainBroken(format!(
                "schema object `{n}` is not the one the ledger created"
            )));
        }
    }
    Ok(())
}

fn configure(conn: &Connection) -> rusqlite::Result<()> {
    conn.busy_timeout(std::time::Duration::from_millis(0))?;
    // L7: hold the lock for the life of the connection.
    conn.pragma_update(None, "locking_mode", "EXCLUSIVE")?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "FULL")?;
    // L3: macOS only honours these; elsewhere they are no-ops.
    conn.pragma_update(None, "fullfsync", 1)?;
    conn.pragma_update(None, "checkpoint_fullfsync", 1)?;
    Ok(())
}

/// Last state a verification saw.
#[derive(Clone, Debug)]
struct Tip {
    seq: u64,
    hash: Hash,
    ts_ms: i64,
}

/// Error from [`Ledger::open_with`]: either a ledger error or a visitor error.
#[derive(Debug)]
pub enum OpenWithError<E> {
    Ledger(LedgerError),
    Visitor(E),
}

/// Verify the entire chain: required objects, gapless seq from 1, GENESIS first, prev links, recomputed hashes,
/// well-formed non-decreasing timestamps. Invokes `on_event` strictly after each row's hash and metadata are verified.
/// Returns the tip, or `None` for a table with no events.
fn verify_chain_with<E>(
    conn: &Connection,
    mut on_event: impl FnMut(u64, i64, &str, u16, &[u8]) -> Result<(), E>,
) -> Result<Option<Tip>, OpenWithError<E>> {
    check_schema(conn).map_err(OpenWithError::Ledger)?;
    let mut stmt = conn
        .prepare("SELECT seq, ts, kind, v, payload, prev, hash, typeof(seq), typeof(v) FROM events ORDER BY seq")
        .map_err(|e| OpenWithError::Ledger(sql_open_err(e)))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| OpenWithError::Ledger(sql_open_err(e)))?;
    let mut expect_seq: u64 = 1;
    let mut prev = GENESIS_PREV;
    let mut last_ms: i64 = 0;
    let mut tip: Option<Tip> = None;
    let ref_err = |what: &str, seq: i64, e: rusqlite::types::FromSqlError| {
        OpenWithError::Ledger(LedgerError::ChainBroken(format!("seq {seq}: {what}: {e}")))
    };
    while let Some(r) = rows
        .next()
        .map_err(|e| OpenWithError::Ledger(sql_open_err(e)))?
    {
        let seq: i64 = r
            .get_ref(0)
            .map_err(|e| OpenWithError::Ledger(LedgerError::ChainBroken(format!("seq: {e}"))))?
            .as_i64()
            .map_err(|e| OpenWithError::Ledger(LedgerError::ChainBroken(format!("seq: {e}"))))?;
        let ts: &str = r
            .get_ref(1)
            .map_err(|e| {
                OpenWithError::Ledger(LedgerError::ChainBroken(format!("seq {seq}: ts: {e}")))
            })?
            .as_str()
            .map_err(|e| ref_err("ts", seq, e))?;
        let kind: &str = r
            .get_ref(2)
            .map_err(|e| {
                OpenWithError::Ledger(LedgerError::ChainBroken(format!("seq {seq}: kind: {e}")))
            })?
            .as_str()
            .map_err(|e| ref_err("kind", seq, e))?;
        let v: i64 = r
            .get_ref(3)
            .map_err(|e| {
                OpenWithError::Ledger(LedgerError::ChainBroken(format!("seq {seq}: v: {e}")))
            })?
            .as_i64()
            .map_err(|e| ref_err("v", seq, e))?;
        let payload: &[u8] = r
            .get_ref(4)
            .map_err(|e| {
                OpenWithError::Ledger(LedgerError::ChainBroken(format!("seq {seq}: payload: {e}")))
            })?
            .as_blob()
            .map_err(|e| ref_err("payload", seq, e))?;
        let prev_bytes: &[u8] = r
            .get_ref(5)
            .map_err(|e| {
                OpenWithError::Ledger(LedgerError::ChainBroken(format!("seq {seq}: prev: {e}")))
            })?
            .as_blob()
            .map_err(|e| ref_err("prev", seq, e))?;
        let prev_col = <Hash>::try_from(prev_bytes).map_err(|_| {
            OpenWithError::Ledger(LedgerError::ChainBroken(format!(
                "seq {seq}: prev is not 32 bytes"
            )))
        })?;
        let hash_bytes: &[u8] = r
            .get_ref(6)
            .map_err(|e| {
                OpenWithError::Ledger(LedgerError::ChainBroken(format!("seq {seq}: hash: {e}")))
            })?
            .as_blob()
            .map_err(|e| ref_err("hash", seq, e))?;
        let hash_col = <Hash>::try_from(hash_bytes).map_err(|_| {
            OpenWithError::Ledger(LedgerError::ChainBroken(format!(
                "seq {seq}: hash is not 32 bytes"
            )))
        })?;
        let t_seq = r
            .get_ref(7)
            .ok()
            .and_then(|v| v.as_str().ok())
            .unwrap_or("");
        let t_v = r
            .get_ref(8)
            .ok()
            .and_then(|v| v.as_str().ok())
            .unwrap_or("");
        if t_seq != "integer" || t_v != "integer" {
            return Err(OpenWithError::Ledger(LedgerError::ChainBroken(format!(
                "seq {seq}: column type changed"
            ))));
        }
        if seq < 1 || seq as u64 != expect_seq {
            return Err(OpenWithError::Ledger(LedgerError::ChainBroken(format!(
                "seq gap or reorder: expected {expect_seq}, found {seq}"
            ))));
        }
        if (expect_seq == 1) != (kind == GENESIS_KIND) {
            return Err(OpenWithError::Ledger(LedgerError::ChainBroken(format!(
                "seq {seq}: `{kind}` where {} is required",
                if expect_seq == 1 {
                    "GENESIS as the first event"
                } else {
                    "anything but a second GENESIS"
                }
            ))));
        }
        if kind.is_empty() || kind.contains('\0') {
            return Err(OpenWithError::Ledger(LedgerError::ChainBroken(format!(
                "seq {seq}: kind is empty or holds NUL"
            ))));
        }
        let v16 = u16::try_from(v).map_err(|_| {
            OpenWithError::Ledger(LedgerError::ChainBroken(format!(
                "seq {seq}: v out of range"
            )))
        })?;
        if prev_col != prev {
            return Err(OpenWithError::Ledger(LedgerError::ChainBroken(format!(
                "seq {seq}: prev does not match the previous hash"
            ))));
        }
        let ms = parse_ts(ts).ok_or_else(|| {
            OpenWithError::Ledger(LedgerError::ChainBroken(format!("seq {seq}: malformed ts")))
        })?;
        if ms < last_ms {
            return Err(OpenWithError::Ledger(LedgerError::ChainBroken(format!(
                "seq {seq}: ts goes backwards"
            ))));
        }
        let want = compute_hash(seq as u64, ts, kind, v16, payload, &prev_col);
        if want != hash_col {
            return Err(OpenWithError::Ledger(LedgerError::ChainBroken(format!(
                "seq {seq}: hash mismatch (content altered)"
            ))));
        }
        on_event(seq as u64, ms, kind, v16, payload).map_err(OpenWithError::Visitor)?;
        prev = hash_col;
        last_ms = ms;
        tip = Some(Tip {
            seq: seq as u64,
            hash: hash_col,
            ts_ms: ms,
        });
        expect_seq += 1;
    }
    Ok(tip)
}

fn verify_chain(conn: &Connection) -> Result<Option<Tip>, LedgerError> {
    verify_chain_with(conn, |_, _, _, _, _| Ok::<(), std::convert::Infallible>(())).map_err(|e| {
        match e {
            OpenWithError::Ledger(l) => l,
            OpenWithError::Visitor(never) => match never {},
        }
    })
}

fn event_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Event> {
    let prev: Vec<u8> = r.get(5)?;
    let hash: Vec<u8> = r.get(6)?;
    let bad = |what: &str| {
        rusqlite::Error::InvalidColumnType(0, what.into(), rusqlite::types::Type::Blob)
    };
    Ok(Event {
        seq: r.get::<_, i64>(0)? as u64,
        ts: r.get(1)?,
        kind: r.get(2)?,
        v: r.get::<_, i64>(3)? as u16,
        payload: r.get(4)?,
        prev: <Hash>::try_from(prev.as_slice()).map_err(|_| bad("prev"))?,
        hash: <Hash>::try_from(hash.as_slice()).map_err(|_| bad("hash"))?,
    })
}

const EVENT_COLS: &str = "seq, ts, kind, v, payload, prev, hash";
const EVENT_COLS_E: &str = "e.seq, e.ts, e.kind, e.v, e.payload, e.prev, e.hash";

/// L5 check at open: the anchor names an event that exists with the same hash. An anchor *behind* the tip is the legal
/// result of a crash between a commit and its anchor update; one *ahead* of it, missing, or disagreeing is not.
fn check_anchor(dir: &Path, conn: &Connection, tip: &Tip) -> Result<u64, LedgerError> {
    let text = fs::read_to_string(dir.join(ANCHOR_FILE))
        .map_err(|e| LedgerError::AnchorMismatch(format!("anchor unreadable: {e}")))?;
    let (aseq, ahash) = parse_anchor(&text)
        .ok_or_else(|| LedgerError::AnchorMismatch("anchor is malformed".into()))?;
    if aseq > tip.seq {
        return Err(LedgerError::AnchorMismatch(format!(
            "anchor seq {aseq} is beyond the ledger tip {} (tail removed?)",
            tip.seq
        )));
    }
    let hash: Vec<u8> = conn
        .query_row(
            "SELECT hash FROM events WHERE seq = ?1",
            [aseq as i64],
            |r| r.get(0),
        )
        .map_err(|e| {
            LedgerError::AnchorMismatch(format!("anchor seq {aseq} not in the ledger: {e}"))
        })?;
    if hash.as_slice() != ahash {
        return Err(LedgerError::AnchorMismatch(format!(
            "anchor hash differs from the ledger at seq {aseq}"
        )));
    }
    Ok(aseq)
}

// ---------------------------------------------------------------- the ledger

pub struct Ledger {
    conn: Connection,
    dir: PathBuf,
    tip: Tip,
    /// The last event whose commit returned, when its anchor write failed: what [`Ledger::retry_anchor`] still has to write. An
    /// event whose commit reported an error is not taken, also when it is in the file: it may not survive a power loss (L3), and an
    /// anchor ahead of the ledger refuses the next start.
    unanchored: Cell<Option<(u64, Hash)>>,
    /// The tip is an event whose commit reported an error. It is not anchored until a later commit has succeeded, for the same reason.
    tip_unsure: bool,
}

/// What `open` found, for the gateway to log.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenReport {
    pub events: u64,
    pub tip_seq: u64,
    pub tip_hash: Hash,
    /// The anchor trailed the tip (crash between commit and anchor); `open` rewrote it, `verify_readonly` only reports it.
    pub anchor_repaired: bool,
    /// How many events the anchor trailed the tip by: 0 normally; after a crash between a commit and its anchor write, the
    /// number of events that commit held (1 for `append`, the batch length for `append_all`). A larger value needs repeated
    /// anchor-write failures or a forged tail; the gateway should log it.
    pub anchor_lag: u64,
}

fn validate_kind(kind: &str) -> Result<(), LedgerError> {
    if kind.is_empty() || kind.contains('\0') {
        return Err(LedgerError::InvalidInput(
            "kind must be non-empty and free of NUL".into(),
        ));
    }
    if kind == GENESIS_KIND {
        return Err(LedgerError::InvalidInput(
            "GENESIS is written only by init".into(),
        ));
    }
    Ok(())
}

/// Try to take the exclusive lock on an existing ledger file, then let go. Busy means a live writer. Any other error
/// (corrupt, unreadable) is not a lock problem, so the caller carries on.
fn probe_not_locked(path: &Path) -> Result<(), LedgerError> {
    if fs::symlink_metadata(path).is_err() {
        return Ok(());
    }
    let conn = match Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) {
        Ok(c) => c,
        Err(e) if is_locked(&e) => return Err(LedgerError::Locked),
        Err(_) => return Ok(()),
    };
    let _ = conn.busy_timeout(std::time::Duration::from_millis(0));
    match conn.execute_batch("BEGIN EXCLUSIVE; COMMIT;") {
        Err(e) if is_locked(&e) => Err(LedgerError::Locked),
        _ => Ok(()),
    }
}

impl Ledger {
    pub fn ledger_path(dir: &Path) -> PathBuf {
        dir.join(LEDGER_FILE)
    }

    /// Create a brand-new ledger holding only `GENESIS` (L8: the owner's `pbl ledger init`, never implicit).
    /// Refuses if the ledger file, an anchor or held halts already exist. `genesis_payload` is the caller's JCS bytes.
    pub fn init(
        dir: &Path,
        now_ms: i64,
        genesis_v: u16,
        genesis_payload: &[u8],
    ) -> Result<Ledger, LedgerError> {
        let ts = format_ts(now_ms)
            .ok_or_else(|| LedgerError::InvalidInput("time out of range".into()))?;
        let path = Self::ledger_path(dir);
        // A leftover WAL or shm without the ledger file would be replayed into the new file, so they block too.
        for p in [
            path.clone(),
            dir.join(ANCHOR_FILE),
            dir.join(format!("{LEDGER_FILE}-wal")),
            dir.join(format!("{LEDGER_FILE}-shm")),
            // the old ledger's halts must not halt the new one, nor be dropped without a word
            dir.join(HELD_HALTS_FILE),
        ] {
            if fs::symlink_metadata(&p).is_ok() {
                return Err(LedgerError::AlreadyExists(p));
            }
        }
        if !dir.exists() {
            fs::create_dir_all(dir)
                .map_err(|e| LedgerError::WriteFailed(format!("create dir: {e}")))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
                    .map_err(|e| LedgerError::WriteFailed(format!("chmod dir: {e}")))?;
            }
        }
        create_private_file(&path)
            .map_err(|e| LedgerError::WriteFailed(format!("create ledger: {e}")))?;
        let conn = Connection::open(&path).map_err(sql_write_err)?;
        configure(&conn).map_err(sql_write_err)?;
        create_schema(&conn).map_err(sql_write_err)?;
        let hash = compute_hash(
            1,
            &ts,
            GENESIS_KIND,
            genesis_v,
            genesis_payload,
            &GENESIS_PREV,
        );
        conn.execute(
            "INSERT INTO events(seq, ts, kind, v, payload, prev, hash) VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6)",
            params![ts, GENESIS_KIND, genesis_v, genesis_payload, GENESIS_PREV.as_slice(), hash.as_slice()],
        )
        .map_err(sql_write_err)?;
        conn.execute_batch(PROJ_KIND_SEQ_SQL)
            .map_err(sql_write_err)?;
        conn.execute(
            "INSERT INTO proj_kind_seq(kind, seq) VALUES (?1, 1)",
            [GENESIS_KIND],
        )
        .map_err(sql_write_err)?;
        sync_dir(dir).map_err(|e| LedgerError::WriteFailed(format!("fsync dir: {e}")))?;
        write_anchor(dir, 1, &hash)
            .map_err(|e| LedgerError::WriteFailed(format!("anchor: {e}")))?;
        Ok(Ledger {
            conn,
            dir: dir.to_path_buf(),
            tip: Tip {
                seq: 1,
                hash,
                ts_ms: now_ms,
            },
            unanchored: Cell::new(None),
            tip_unsure: false,
        })
    }

    /// `pbl ledger init --recover`: keep the old ledger (and its anchor, WAL and held-halts files) under a `.broken-<ts>` name,
    /// read-only, never deleted, then create a new ledger. The gateway must be stopped. The caller sets `recovered=true` in the payload.
    pub fn init_recover(
        dir: &Path,
        now_ms: i64,
        genesis_v: u16,
        genesis_payload: &[u8],
    ) -> Result<Ledger, LedgerError> {
        let ts = format_ts(now_ms)
            .ok_or_else(|| LedgerError::InvalidInput("time out of range".into()))?;
        let stamp: String = ts.chars().filter(|c| c.is_ascii_digit()).collect();
        // L7: renaming a live writer's files would let it keep appending into the "archive" and clobber the new anchor.
        probe_not_locked(&Self::ledger_path(dir))?;
        let moves: Vec<(PathBuf, PathBuf)> = [
            (LEDGER_FILE.to_string(), format!("ledger.broken-{stamp}.db")),
            (
                format!("{LEDGER_FILE}-wal"),
                format!("ledger.broken-{stamp}.db-wal"),
            ),
            (
                format!("{LEDGER_FILE}-shm"),
                format!("ledger.broken-{stamp}.db-shm"),
            ),
            (
                ANCHOR_FILE.to_string(),
                format!("ledger.broken-{stamp}.anchor"),
            ),
            (
                HELD_HALTS_FILE.to_string(),
                format!("ledger.broken-{stamp}.halts"),
            ),
        ]
        .into_iter()
        .map(|(a, b)| (dir.join(a), dir.join(b)))
        .filter(|(a, _)| fs::symlink_metadata(a).is_ok())
        .collect();
        // Whatever subset of {db, wal, shm, anchor, halts} survived is archived; an orphan anchor (ledger lost) is a valid case.
        if moves.is_empty() {
            return Err(LedgerError::Missing);
        }
        for (_, to) in &moves {
            if fs::symlink_metadata(to).is_ok() {
                return Err(LedgerError::AlreadyExists(to.clone()));
            }
        }
        for (from, to) in &moves {
            fs::rename(from, to).map_err(|e| {
                LedgerError::WriteFailed(format!("archive {}: {e}", from.display()))
            })?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(to, fs::Permissions::from_mode(0o400));
            }
        }
        sync_dir(dir).map_err(|e| LedgerError::WriteFailed(format!("fsync dir: {e}")))?;
        Self::init(dir, now_ms, genesis_v, genesis_payload)
    }

    /// Open for the gateway (L5, L7, L8): never creates. Takes the exclusive lock, verifies the whole chain, then the anchor.
    pub fn open(dir: &Path) -> Result<(Ledger, OpenReport), LedgerError> {
        Self::open_with(dir, |_, _, _, _, _| Ok::<(), std::convert::Infallible>(())).map_err(|e| {
            match e {
                OpenWithError::Ledger(l) => l,
                OpenWithError::Visitor(never) => match never {},
            }
        })
    }

    /// Like [`Ledger::open`], but invokes `on_event(seq, ts_ms, kind, v, payload)` for each event during the single
    /// chain-verification scan. The caller must discard any accumulated state if this returns `Err` (for example, if
    /// the anchor check after the scan fails).
    pub fn open_with<E>(
        dir: &Path,
        on_event: impl FnMut(u64, i64, &str, u16, &[u8]) -> Result<(), E>,
    ) -> Result<(Ledger, OpenReport), OpenWithError<E>> {
        let path = Self::ledger_path(dir);
        if fs::symlink_metadata(&path).is_err() {
            return Err(OpenWithError::Ledger(LedgerError::Missing));
        }
        let conn = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| OpenWithError::Ledger(sql_open_err(e)))?;
        // SQLite silently falls back to read-only when the file mode forbids writing; that is not a broken ledger.
        if conn.is_readonly("main").unwrap_or(true) {
            return Err(OpenWithError::Ledger(LedgerError::OpenFailed(
                "ledger file opened read-only (check its permissions)".into(),
            )));
        }
        configure(&conn).map_err(|e| OpenWithError::Ledger(sql_open_err(e)))?;
        // Force the lock now rather than at the first write.
        conn.execute_batch("BEGIN EXCLUSIVE; COMMIT;")
            .map_err(|e| OpenWithError::Ledger(sql_open_err(e)))?;
        let tip = verify_chain_with(&conn, on_event)?.ok_or_else(|| {
            OpenWithError::Ledger(LedgerError::ChainBroken(
                "no events (not even GENESIS)".into(),
            ))
        })?;
        let aseq = check_anchor(dir, &conn, &tip).map_err(OpenWithError::Ledger)?;
        let repaired = aseq != tip.seq;
        if repaired {
            write_anchor(dir, tip.seq, &tip.hash).map_err(|e| {
                OpenWithError::Ledger(LedgerError::WriteFailed(format!("anchor: {e}")))
            })?;
        }
        ensure_kind_index(&conn, tip.seq).map_err(OpenWithError::Ledger)?;
        let report = OpenReport {
            events: tip.seq,
            tip_seq: tip.seq,
            tip_hash: tip.hash,
            anchor_repaired: repaired,
            anchor_lag: tip.seq - aseq,
        };
        Ok((
            Ledger {
                conn,
                dir: dir.to_path_buf(),
                tip,
                unanchored: Cell::new(None),
                tip_unsure: false,
            },
            report,
        ))
    }

    /// Verify without touching the ledger or anchor bytes (CLI use while the gateway is stopped, L7). SQLite may still create
    /// or remove the `-shm` side file when a crashed writer left a WAL. Fails with `Locked` if a writer is alive.
    pub fn verify_readonly(dir: &Path) -> Result<OpenReport, LedgerError> {
        let path = Self::ledger_path(dir);
        if fs::symlink_metadata(&path).is_err() {
            return Err(LedgerError::Missing);
        }
        let conn = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(sql_open_err)?;
        conn.busy_timeout(std::time::Duration::from_millis(0))
            .map_err(sql_open_err)?;
        let tip = verify_chain(&conn)?
            .ok_or_else(|| LedgerError::ChainBroken("no events (not even GENESIS)".into()))?;
        let aseq = check_anchor(dir, &conn, &tip)?;
        Ok(OpenReport {
            events: tip.seq,
            tip_seq: tip.seq,
            tip_hash: tip.hash,
            anchor_repaired: aseq != tip.seq,
            anchor_lag: tip.seq - aseq,
        })
    }

    /// Re-verify chain and anchor of the open ledger (for periodic checks and before H4 resume). An anchor that trails the
    /// tip (an earlier anchor write failed after its commit) is rewritten, as `open` would; ahead, missing or wrong is an error. Behind
    /// a tip whose commit reported an error it is left where it is, and that is no error (L5).
    pub fn verify(&self) -> Result<(), LedgerError> {
        let tip = verify_chain(&self.conn)?
            .ok_or_else(|| LedgerError::ChainBroken("no events".into()))?;
        if tip.seq != self.tip.seq || tip.hash != self.tip.hash {
            return Err(LedgerError::ChainBroken(
                "ledger tip differs from what this writer committed".into(),
            ));
        }
        let aseq = check_anchor(&self.dir, &self.conn, &tip)?;
        if aseq != tip.seq && !self.tip_unsure {
            self.anchor(tip.seq, tip.hash)?;
        }
        Ok(())
    }

    /// Writes the anchor (L5), and remembers the event for [`Ledger::retry_anchor`] when that fails.
    fn anchor(&self, seq: u64, hash: Hash) -> Result<(), LedgerError> {
        let written = write_anchor(&self.dir, seq, &hash);
        self.unanchored.set(written.is_err().then_some((seq, hash)));
        written.map_err(|e| LedgerError::AnchorFailed(e.to_string()))
    }

    /// Tries the anchor write that failed after the last commit again. It adds no event, and it does nothing when the anchor is not
    /// behind. Until it succeeds, the loss of the events after the anchor would go unseen at the next `open`.
    pub fn retry_anchor(&self) -> Result<(), LedgerError> {
        match self.unanchored.get() {
            Some((seq, hash)) => self.anchor(seq, hash),
            None => Ok(()),
        }
    }

    /// Append one event (L2, L3, L5, L6). The event time is the later of `now_ms` and the previous event's time; a clock more
    /// than 5 s earlier than the previous event is `ClockSkew` and nothing is written. On `WriteFailed` the caller halts;
    /// on `AnchorFailed` too, but the event is committed and the next `open` repairs the anchor.
    pub fn append(
        &mut self,
        now_ms: i64,
        kind: &str,
        v: u16,
        payload: &[u8],
    ) -> Result<Event, LedgerError> {
        let mut stored = self.append_all(now_ms, &[NewEvent { kind, v, payload }])?;
        Ok(stored.remove(0))
    }

    /// Append several events in one transaction (L3: one judgment's events commit together). Each event gets the next `seq`,
    /// the L2 link to the one before it and the L6 time, so the stored events are exactly what `append` one by one at the same
    /// `now_ms` would store. Either all of them are committed or none: any refusal or write failure leaves the ledger as it
    /// was. The anchor (L5) is written once, after the commit, with the last event; if only that write fails the events are
    /// committed, the error is `AnchorFailed` and the next `open` repairs the anchor (its lag is then the batch length).
    /// A `COMMIT` that reports a failure (`WriteFailed`) decides nothing: the tip moves when the batch can be read back, and
    /// when it cannot, its frames may still be in the WAL, where the next `open` finds them unless a later commit came first.
    /// An empty batch writes nothing.
    pub fn append_all(
        &mut self,
        now_ms: i64,
        events: &[NewEvent<'_>],
    ) -> Result<Vec<Event>, LedgerError> {
        if events.is_empty() {
            return Ok(Vec::new());
        }
        for e in events {
            validate_kind(e.kind)?;
        }
        if now_ms < self.tip.ts_ms - CLOCK_SKEW_LIMIT_MS {
            return Err(LedgerError::ClockSkew {
                now_ms,
                last_ms: self.tip.ts_ms,
            });
        }
        // Every event of the batch has the same time: the later of `now_ms` and the tip's time (L6 per event, as `ms` never
        // falls below the previous event's time).
        let ms = now_ms.max(self.tip.ts_ms);
        let ts =
            format_ts(ms).ok_or_else(|| LedgerError::InvalidInput("time out of range".into()))?;
        let mut stored = Vec::with_capacity(events.len());
        let (mut seq, mut prev) = (self.tip.seq, self.tip.hash);
        for e in events {
            seq += 1;
            let hash = compute_hash(seq, &ts, e.kind, e.v, e.payload, &prev);
            stored.push(Event {
                seq,
                ts: ts.clone(),
                kind: e.kind.to_string(),
                v: e.v,
                payload: e.payload.to_vec(),
                prev,
                hash,
            });
            prev = hash;
        }
        let (last_seq, last_hash) = (seq, prev);
        let tx = self.conn.transaction().map_err(sql_write_err)?;
        let (db_seq, db_hash): (i64, Vec<u8>) = tx
            .query_row(
                "SELECT seq, hash FROM events ORDER BY seq DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(sql_write_err)?;
        if db_seq as u64 != self.tip.seq || db_hash.as_slice() != self.tip.hash {
            return Err(LedgerError::ChainBroken(
                "ledger tip changed under the writer".into(),
            ));
        }
        // Any early return below drops `tx`, which rolls back every insert of the batch.
        for e in &stored {
            let changed = tx
                .execute(
                    "INSERT INTO events(seq, ts, kind, v, payload, prev, hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![e.seq as i64, e.ts, e.kind, e.v, e.payload, e.prev.as_slice(), e.hash.as_slice()],
                )
                .map_err(sql_write_err)?;
            // A silent-drop trigger would make INSERT a no-op that still "commits".
            if changed != 1 || tx.last_insert_rowid() != e.seq as i64 {
                return Err(LedgerError::WriteFailed(
                    "insert did not add exactly the new event".into(),
                ));
            }
            tx.execute(
                "INSERT INTO proj_kind_seq(kind, seq) VALUES (?1, ?2)",
                params![e.kind, e.seq as i64],
            )
            .map_err(sql_write_err)?;
        }
        if let Err(e) = tx.commit() {
            // The commit frame may have reached disk before the error (fsync failure). If the file now ends with exactly this
            // batch (one transaction: all of it or none), adopt it so the next append does not misreport a sound ledger.
            let landed: Option<(i64, Vec<u8>)> = self
                .conn
                .query_row(
                    "SELECT seq, hash FROM events ORDER BY seq DESC LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();
            if let Some((s, h)) = landed
                && s as u64 == last_seq
                && h.as_slice() == last_hash
            {
                self.tip = Tip {
                    seq: last_seq,
                    hash: last_hash,
                    ts_ms: ms,
                };
                self.tip_unsure = true;
            }
            return Err(sql_write_err(e));
        }
        self.tip = Tip {
            seq: last_seq,
            hash: last_hash,
            ts_ms: ms,
        };
        self.tip_unsure = false;
        self.anchor(last_seq, last_hash)?;
        Ok(stored)
    }

    pub fn tip(&self) -> (u64, Hash) {
        (self.tip.seq, self.tip.hash)
    }

    pub fn tip_time_ms(&self) -> i64 {
        self.tip.ts_ms
    }

    pub fn get(&self, seq: u64) -> Result<Option<Event>, LedgerError> {
        match self.conn.query_row(
            &format!("SELECT {EVENT_COLS} FROM events WHERE seq = ?1"),
            [seq as i64],
            event_from_row,
        ) {
            Ok(e) => Ok(Some(e)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(sql_open_err(e)),
        }
    }

    /// Events with `seq > after`, ascending, at most `limit`.
    pub fn events_since(&self, after: u64, limit: usize) -> Result<Vec<Event>, LedgerError> {
        let mut s = self
            .conn
            .prepare(&format!(
                "SELECT {EVENT_COLS} FROM events WHERE seq > ?1 ORDER BY seq LIMIT ?2"
            ))
            .map_err(sql_open_err)?;
        let rows = s
            .query_map(params![after as i64, limit as i64], event_from_row)
            .map_err(sql_open_err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(sql_open_err)
    }

    /// Up to `limit` events of `kind` with `seq < before`, descending by `seq`.
    /// Uses the L4 rebuildable `proj_kind_seq` projection.
    pub fn events_of_kind_before(
        &self,
        kind: &str,
        before: u64,
        limit: usize,
    ) -> Result<Vec<Event>, LedgerError> {
        let mut s = self
            .conn
            .prepare(&format!(
                "SELECT {EVENT_COLS_E} FROM proj_kind_seq p JOIN events e ON e.seq = p.seq \
                 WHERE p.kind = ?1 AND p.seq < ?2 ORDER BY p.seq DESC LIMIT ?3"
            ))
            .map_err(sql_open_err)?;
        let before_i64 = i64::try_from(before).unwrap_or(i64::MAX);
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let rows = s
            .query_map(params![kind, before_i64, limit_i64], event_from_row)
            .map_err(sql_open_err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(sql_open_err)
    }

    /// Rebuilds the L4 `proj_kind_seq` side projection from `events`.
    pub fn rebuild_kind_projection(&mut self) -> Result<(), LedgerError> {
        let tx = self.conn.transaction().map_err(sql_write_err)?;
        rebuild_kind_index(&tx).map_err(sql_write_err)?;
        tx.commit().map_err(sql_write_err)
    }

    /// Latest event of a kind (e.g. the last `RESUME` for H1, the last `RECONCILE` for L8).
    pub fn last_of_kind(&self, kind: &str) -> Result<Option<Event>, LedgerError> {
        match self.conn.query_row(
            &format!(
                "SELECT {EVENT_COLS_E} FROM proj_kind_seq p JOIN events e ON e.seq = p.seq \
                 WHERE p.kind = ?1 ORDER BY p.seq DESC LIMIT 1"
            ),
            [kind],
            event_from_row,
        ) {
            Ok(e) => Ok(Some(e)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(sql_open_err(e)),
        }
    }

    pub fn has_kind(&self, kind: &str) -> Result<bool, LedgerError> {
        Ok(self.last_of_kind(kind)?.is_some())
    }

    /// L4: run `f` in a transaction on the same file for projection tables. These are rebuildable caches outside the chain.
    /// The append-only triggers and a post-check protect the event table: a closure that drops it or its triggers is rolled back.
    pub fn with_projection<T>(
        &mut self,
        f: impl FnOnce(&rusqlite::Transaction<'_>) -> rusqlite::Result<T>,
    ) -> Result<T, LedgerError> {
        let tx = self.conn.transaction().map_err(sql_write_err)?;
        let out = f(&tx).map_err(sql_write_err)?;
        // The closure must not have touched the chain: same schema, same tip. Anything else is rolled back (tx dropped).
        check_schema(&tx)?;
        let (s, h): (i64, Vec<u8>) = tx
            .query_row(
                "SELECT seq, hash FROM events ORDER BY seq DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(sql_write_err)?;
        if s as u64 != self.tip.seq || h.as_slice() != self.tip.hash {
            return Err(LedgerError::ChainBroken(
                "projection closure changed the event table".into(),
            ));
        }
        tx.commit().map_err(sql_write_err)?;
        Ok(out)
    }

    pub fn pragma_value(&self, name: &str) -> Result<String, LedgerError> {
        self.conn
            .query_row(&format!("PRAGMA {name}"), [], |r| {
                r.get::<_, rusqlite::types::Value>(0)
            })
            .map(|v| match v {
                rusqlite::types::Value::Integer(i) => i.to_string(),
                rusqlite::types::Value::Text(t) => t,
                other => format!("{other:?}"),
            })
            .map_err(sql_open_err)
    }
}

#[cfg(test)]
mod tests;
