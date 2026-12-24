//! The owner's life plan (docs/CONTRACT.md section 8.12, W8; ADR 0005): one file in the storage folder, outside the ledger.
//!
//! The gateway does not interpret the plan. It checks that it is a JSON object, stores the bytes as received and numbers each
//! save. Nothing here touches the ledger, the state lock or a halt, and no error carries any of the content.

use serde_json::{Map, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// The largest plan accepted (W8).
pub const MAX_PLAN: usize = 32 * 1024;

const FILE: &str = "life-plan.json";
const TMP: &str = "life-plan.json.tmp";
const HEAD: &str = "{\"version\":";
const MID: &str = ",\"plan\":";
/// A stored file is the plan plus its envelope; anything longer is not one of ours.
const MAX_FILE: u64 = MAX_PLAN as u64 + 64;

pub struct Saved {
    pub version: u64,
    /// The plan's JSON text, exactly as it was sent.
    pub plan: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum LifePlanError {
    /// The given version is not the stored one.
    Conflict,
    NotAnObject,
    TooLarge,
    /// The file is there and cannot be read as a plan. It is left as it is.
    Unreadable,
    WriteFailed,
}

pub struct LifePlan {
    dir: PathBuf,
    /// The last number given. Held across "compare the version, then write": of two writes made against one version only one
    /// succeeds.
    last: Mutex<u64>,
}

impl LifePlan {
    /// Reads nothing: the gateway starts whatever state the file is in.
    pub fn new(dir: &Path) -> LifePlan {
        LifePlan {
            dir: dir.to_path_buf(),
            last: Mutex::new(0),
        }
    }

    fn locked(&self) -> MutexGuard<'_, u64> {
        self.last.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn read(&self) -> Result<Option<Saved>, LifePlanError> {
        let _guard = self.locked();
        self.load()
    }

    /// Saves `plan` over the version `base` (0: nothing saved) and returns the new version.
    pub fn write(&self, base: u64, plan: &[u8], now_ms: i64) -> Result<u64, LifePlanError> {
        if plan.len() > MAX_PLAN {
            return Err(LifePlanError::TooLarge);
        }
        let plan = object_text(plan).ok_or(LifePlanError::NotAnObject)?;
        let mut last = self.locked();
        let current = self.load()?.map_or(0, |s| s.version);
        if current != base {
            return Err(LifePlanError::Conflict);
        }
        // past the clock as well as every earlier number, so a number is not used again after a delete
        let version = current
            .max(*last)
            .saturating_add(1)
            .max(u64::try_from(now_ms).unwrap_or(0));
        // counted before the write: a failed folder sync can leave the new file in place
        *last = version;
        self.replace(&format!("{HEAD}{version}{MID}{plan}}}"))
            .map_err(|_| LifePlanError::WriteFailed)?;
        Ok(version)
    }

    /// Removes the plan and any temporary file, if `base` is the stored version (0: nothing saved).
    pub fn delete(&self, base: u64) -> Result<(), LifePlanError> {
        let _guard = self.locked();
        if self.load()?.map_or(0, |s| s.version) != base {
            return Err(LifePlanError::Conflict);
        }
        // the temporary file first: a failure after this leaves the saved plan and its version as they were
        for name in [TMP, FILE] {
            remove(&self.dir.join(name)).map_err(|_| LifePlanError::WriteFailed)?;
        }
        sync_dir(&self.dir).map_err(|_| LifePlanError::WriteFailed)
    }

    fn load(&self) -> Result<Option<Saved>, LifePlanError> {
        let path = self.dir.join(FILE);
        // only a regular file is opened: opening a pipe would wait for a writer
        match fs::symlink_metadata(&path) {
            Ok(m) if m.is_file() => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            _ => return Err(LifePlanError::Unreadable),
        }
        let mut text = String::new();
        File::open(&path)
            .and_then(|f| f.take(MAX_FILE + 1).read_to_string(&mut text))
            .map_err(|_| LifePlanError::Unreadable)?;
        parse(&text).map(Some).ok_or(LifePlanError::Unreadable)
    }

    /// Temporary file, sync, rename over the target, sync the folder: a death at any point leaves the old file or the new one.
    fn replace(&self, text: &str) -> io::Result<()> {
        let tmp = self.dir.join(TMP);
        remove(&tmp)?;
        let written = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp)
            .and_then(|mut f| {
                f.write_all(text.as_bytes())?;
                f.sync_all()
            })
            .and_then(|()| fs::rename(&tmp, self.dir.join(FILE)));
        if written.is_err() {
            let _ = remove(&tmp);
        }
        written?;
        sync_dir(&self.dir)
    }
}

fn object_text(bytes: &[u8]) -> Option<&str> {
    let text = std::str::from_utf8(bytes).ok()?;
    serde_json::from_str::<Map<String, Value>>(text).ok()?;
    Some(text)
}

fn parse(text: &str) -> Option<Saved> {
    if text.len() as u64 > MAX_FILE {
        return None;
    }
    let (version, plan) = text
        .strip_prefix(HEAD)?
        .strip_suffix('}')?
        .split_once(MID)?;
    let version = version.parse().ok().filter(|v| *v > 0)?;
    object_text(plan.as_bytes())?;
    Some(Saved {
        version,
        plan: plan.to_string(),
    })
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

fn sync_dir(dir: &Path) -> io::Result<()> {
    File::open(dir)?.sync_all()
}
