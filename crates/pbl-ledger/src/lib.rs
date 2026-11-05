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
use std::fmt;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const LEDGER_FILE: &str = "ledger.db";
pub const ANCHOR_FILE: &str = "ledger.anchor";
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
    /// Commit or anchor write failed. `LEDGER_WRITE_FAILED`.
    WriteFailed(String),
    /// L6. `CLOCK_SKEW`.
    ClockSkew { now_ms: i64, last_ms: i64 },
    /// Another process holds the ledger lock (L7).
    Locked,
    /// Caller passed something the format cannot hold (empty or NUL-bearing kind, time out of range).
    InvalidInput(String),
}

impl LedgerError {
    /// The section 8.14 code this error stops the gateway with, if it maps to one.
    pub fn code(&self) -> &'static str {
        match self {
            LedgerError::Missing => "LEDGER_MISSING",
            LedgerError::AlreadyExists(_) => "CONFIG_INVALID",
            LedgerError::ChainBroken(_) => "LEDGER_CHAIN_BROKEN",
            LedgerError::AnchorMismatch(_) => "LEDGER_ANCHOR_MISMATCH",
            LedgerError::WriteFailed(_) => "LEDGER_WRITE_FAILED",
            LedgerError::ClockSkew { .. } => "CLOCK_SKEW",
            LedgerError::Locked => "LEDGER_LOCKED",
            LedgerError::InvalidInput(_) => "LEDGER_INVALID_INPUT",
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
            LedgerError::ClockSkew { now_ms, last_ms } => {
                write!(
                    f,
                    "CLOCK_SKEW: now {now_ms} ms is more than 5 s before the last event {last_ms} ms"
                )
            }
            LedgerError::Locked => write!(f, "LEDGER_LOCKED: another process holds the ledger"),
            LedgerError::InvalidInput(m) => write!(f, "invalid input: {m}"),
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

fn sql_open_err(e: rusqlite::Error) -> LedgerError {
    if is_locked(&e) {
        LedgerError::Locked
    } else {
        LedgerError::ChainBroken(format!("sqlite: {e}"))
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

const SCHEMA: &str = "
CREATE TABLE events(
  seq INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  v INTEGER NOT NULL,
  payload BLOB NOT NULL,
  prev BLOB NOT NULL,
  hash BLOB NOT NULL
);
CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
";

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

fn row_hash(r: &rusqlite::Row<'_>, idx: usize, what: &str, seq: i64) -> Result<Hash, LedgerError> {
    let b: Vec<u8> = r
        .get(idx)
        .map_err(|e| LedgerError::ChainBroken(format!("seq {seq}: {what}: {e}")))?;
    <Hash>::try_from(b.as_slice())
        .map_err(|_| LedgerError::ChainBroken(format!("seq {seq}: {what} is not 32 bytes")))
}

/// Last state a verification saw.
#[derive(Clone, Debug)]
struct Tip {
    seq: u64,
    hash: Hash,
    ts_ms: i64,
}

/// Verify the entire chain: required objects, gapless seq from 1, GENESIS first, prev links, recomputed hashes,
/// well-formed non-decreasing timestamps. Returns the tip, or `None` for a table with no events.
fn verify_chain(conn: &Connection) -> Result<Option<Tip>, LedgerError> {
    let objs: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE name IN ('events','events_no_update','events_no_delete')")
        .and_then(|mut s| s.query_map([], |r| r.get::<_, String>(0))?.collect())
        .map_err(sql_open_err)?;
    for need in ["events", "events_no_update", "events_no_delete"] {
        if !objs.iter().any(|o| o == need) {
            return Err(LedgerError::ChainBroken(format!(
                "schema object `{need}` is missing"
            )));
        }
    }
    let mut stmt = conn
        .prepare("SELECT seq, ts, kind, v, payload, prev, hash, typeof(seq), typeof(v) FROM events ORDER BY seq")
        .map_err(sql_open_err)?;
    let mut rows = stmt.query([]).map_err(sql_open_err)?;
    let mut expect_seq: u64 = 1;
    let mut prev = GENESIS_PREV;
    let mut last_ms: i64 = 0;
    let mut tip: Option<Tip> = None;
    while let Some(r) = rows.next().map_err(sql_open_err)? {
        let seq: i64 = r
            .get(0)
            .map_err(|e| LedgerError::ChainBroken(format!("seq: {e}")))?;
        let ts: String = r
            .get(1)
            .map_err(|e| LedgerError::ChainBroken(format!("seq {seq}: ts: {e}")))?;
        let kind: String = r
            .get(2)
            .map_err(|e| LedgerError::ChainBroken(format!("seq {seq}: kind: {e}")))?;
        let v: i64 = r
            .get(3)
            .map_err(|e| LedgerError::ChainBroken(format!("seq {seq}: v: {e}")))?;
        let payload: Vec<u8> = r
            .get(4)
            .map_err(|e| LedgerError::ChainBroken(format!("seq {seq}: payload: {e}")))?;
        let prev_col = row_hash(r, 5, "prev", seq)?;
        let hash_col = row_hash(r, 6, "hash", seq)?;
        let (t_seq, t_v): (String, String) =
            (r.get(7).unwrap_or_default(), r.get(8).unwrap_or_default());
        if t_seq != "integer" || t_v != "integer" {
            return Err(LedgerError::ChainBroken(format!(
                "seq {seq}: column type changed"
            )));
        }
        if seq < 1 || seq as u64 != expect_seq {
            return Err(LedgerError::ChainBroken(format!(
                "seq gap or reorder: expected {expect_seq}, found {seq}"
            )));
        }
        if expect_seq == 1 && kind != GENESIS_KIND {
            return Err(LedgerError::ChainBroken(format!(
                "first event is `{kind}`, not {GENESIS_KIND}"
            )));
        }
        let v16 = u16::try_from(v)
            .map_err(|_| LedgerError::ChainBroken(format!("seq {seq}: v out of range")))?;
        if prev_col != prev {
            return Err(LedgerError::ChainBroken(format!(
                "seq {seq}: prev does not match the previous hash"
            )));
        }
        let ms = parse_ts(&ts)
            .ok_or_else(|| LedgerError::ChainBroken(format!("seq {seq}: malformed ts")))?;
        if ms < last_ms {
            return Err(LedgerError::ChainBroken(format!(
                "seq {seq}: ts goes backwards"
            )));
        }
        let want = compute_hash(seq as u64, &ts, &kind, v16, &payload, &prev_col);
        if want != hash_col {
            return Err(LedgerError::ChainBroken(format!(
                "seq {seq}: hash mismatch (content altered)"
            )));
        }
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
}

/// What `open` found, for the gateway to log.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenReport {
    pub events: u64,
    pub tip_seq: u64,
    pub tip_hash: Hash,
    /// The anchor trailed the tip (crash between commit and anchor); `open` rewrote it, `verify_readonly` only reports it.
    pub anchor_repaired: bool,
}

fn validate_kind(kind: &str) -> Result<(), LedgerError> {
    if kind.is_empty() || kind.contains('\0') {
        return Err(LedgerError::InvalidInput(
            "kind must be non-empty and free of NUL".into(),
        ));
    }
    Ok(())
}

impl Ledger {
    pub fn ledger_path(dir: &Path) -> PathBuf {
        dir.join(LEDGER_FILE)
    }

    /// Create a brand-new ledger holding only `GENESIS` (L8: the owner's `pbl ledger init`, never implicit).
    /// Refuses if the ledger file or an anchor already exists. `genesis_payload` is the caller's JCS bytes.
    pub fn init(
        dir: &Path,
        now_ms: i64,
        genesis_v: u16,
        genesis_payload: &[u8],
    ) -> Result<Ledger, LedgerError> {
        let ts = format_ts(now_ms)
            .ok_or_else(|| LedgerError::InvalidInput("time out of range".into()))?;
        let path = Self::ledger_path(dir);
        for p in [&path, &dir.join(ANCHOR_FILE)] {
            if fs::symlink_metadata(p).is_ok() {
                return Err(LedgerError::AlreadyExists(p.clone()));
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
        conn.execute_batch(SCHEMA).map_err(sql_write_err)?;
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
        })
    }

    /// `pbl ledger init --recover`: keep the old ledger (and its anchor and WAL files) under a `.broken-<ts>` name, read-only,
    /// never deleted, then create a new ledger. The gateway must be stopped. The caller sets `recovered=true` in the payload.
    pub fn init_recover(
        dir: &Path,
        now_ms: i64,
        genesis_v: u16,
        genesis_payload: &[u8],
    ) -> Result<Ledger, LedgerError> {
        let ts = format_ts(now_ms)
            .ok_or_else(|| LedgerError::InvalidInput("time out of range".into()))?;
        let stamp: String = ts.chars().filter(|c| c.is_ascii_digit()).collect();
        let old = Self::ledger_path(dir);
        if fs::symlink_metadata(&old).is_err() {
            return Err(LedgerError::Missing);
        }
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
        ]
        .into_iter()
        .map(|(a, b)| (dir.join(a), dir.join(b)))
        .filter(|(a, _)| fs::symlink_metadata(a).is_ok())
        .collect();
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
        let path = Self::ledger_path(dir);
        if fs::symlink_metadata(&path).is_err() {
            return Err(LedgerError::Missing);
        }
        let conn = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(sql_open_err)?;
        configure(&conn).map_err(sql_open_err)?;
        // Force the lock now rather than at the first write.
        conn.execute_batch("BEGIN EXCLUSIVE; COMMIT;")
            .map_err(sql_open_err)?;
        let tip = verify_chain(&conn)?
            .ok_or_else(|| LedgerError::ChainBroken("no events (not even GENESIS)".into()))?;
        let aseq = check_anchor(dir, &conn, &tip)?;
        let repaired = aseq != tip.seq;
        if repaired {
            write_anchor(dir, tip.seq, &tip.hash)
                .map_err(|e| LedgerError::WriteFailed(format!("anchor: {e}")))?;
        }
        let report = OpenReport {
            events: tip.seq,
            tip_seq: tip.seq,
            tip_hash: tip.hash,
            anchor_repaired: repaired,
        };
        Ok((
            Ledger {
                conn,
                dir: dir.to_path_buf(),
                tip,
            },
            report,
        ))
    }

    /// Verify without writing (CLI use while the gateway is stopped, L7). Fails with `Locked` if a writer is alive.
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
        })
    }

    /// Re-verify chain and anchor of the open ledger (for periodic checks and before H4 resume).
    pub fn verify(&self) -> Result<(), LedgerError> {
        let tip = verify_chain(&self.conn)?
            .ok_or_else(|| LedgerError::ChainBroken("no events".into()))?;
        if tip.seq != self.tip.seq || tip.hash != self.tip.hash {
            return Err(LedgerError::ChainBroken(
                "ledger tip differs from what this writer committed".into(),
            ));
        }
        let aseq = check_anchor(&self.dir, &self.conn, &tip)?;
        if aseq != tip.seq {
            return Err(LedgerError::AnchorMismatch(format!(
                "anchor seq {aseq} trails tip {}",
                tip.seq
            )));
        }
        Ok(())
    }

    /// Append one event (L2, L3, L5, L6). The event time is the later of `now_ms` and the previous event's time; a clock more
    /// than 5 s earlier than the previous event is `ClockSkew` and nothing is written. On `WriteFailed` the caller halts;
    /// if the failure was only the anchor, the event is committed and the next `open` repairs the anchor.
    pub fn append(
        &mut self,
        now_ms: i64,
        kind: &str,
        v: u16,
        payload: &[u8],
    ) -> Result<Event, LedgerError> {
        validate_kind(kind)?;
        if now_ms < self.tip.ts_ms - CLOCK_SKEW_LIMIT_MS {
            return Err(LedgerError::ClockSkew {
                now_ms,
                last_ms: self.tip.ts_ms,
            });
        }
        let ms = now_ms.max(self.tip.ts_ms);
        let ts =
            format_ts(ms).ok_or_else(|| LedgerError::InvalidInput("time out of range".into()))?;
        let seq = self.tip.seq + 1;
        let prev = self.tip.hash;
        let hash = compute_hash(seq, &ts, kind, v, payload, &prev);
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
        tx.execute(
            "INSERT INTO events(seq, ts, kind, v, payload, prev, hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![seq as i64, ts, kind, v, payload, prev.as_slice(), hash.as_slice()],
        )
        .map_err(sql_write_err)?;
        tx.commit().map_err(sql_write_err)?;
        self.tip = Tip {
            seq,
            hash,
            ts_ms: ms,
        };
        write_anchor(&self.dir, seq, &hash)
            .map_err(|e| LedgerError::WriteFailed(format!("anchor: {e}")))?;
        Ok(Event {
            seq,
            ts,
            kind: kind.to_string(),
            v,
            payload: payload.to_vec(),
            prev,
            hash,
        })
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

    /// Latest event of a kind (e.g. the last `RESUME` for H1, the last `RECONCILE` for L8).
    pub fn last_of_kind(&self, kind: &str) -> Result<Option<Event>, LedgerError> {
        match self.conn.query_row(
            &format!("SELECT {EVENT_COLS} FROM events WHERE kind = ?1 ORDER BY seq DESC LIMIT 1"),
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
        let n: i64 = tx
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE name IN ('events','events_no_update','events_no_delete')",
                [],
                |r| r.get(0),
            )
            .map_err(sql_write_err)?;
        if n != 3 {
            return Err(LedgerError::ChainBroken(
                "projection changed ledger schema objects".into(),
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
