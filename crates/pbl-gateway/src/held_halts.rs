//! The halts that the ledger does not surely have, in one small file beside it (docs/CONTRACT.md section 8.11 L3).
//!
//! H1 computes a halt from the ledger, so a halt that the ledger refused would be gone with the process. [`crate::core::Core`]
//! hands every change of that set to [`HeldHalts::keep`], which makes the file say the same; no set, no file. This module alone
//! reads, writes and removes the file during the service's life (`pbl ledger init` archives it with the ledger it belongs to, L8).
//! It decides nothing about halts: what a file means for the start is the core's part.
//!
//! The file has a format version and halt codes, nothing else: no order, symbol, quantity or amount.

use pbl_account::code::{Code, Kind};
use pbl_ledger::HELD_HALTS_FILE as FILE;
use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

const TMP: &str = "ledger.halts.tmp";
const MAGIC: &str = "pbl-held-halts v1\n";
/// Longer than the version and every code together.
const MAX_FILE: u64 = 4096;

/// The halt that takes the place of one which cannot come back as it was: whatever a damaged file held, a halt that names orders
/// ([`held_as`]), and a failed verification of a ledger that the start has verified. A resume lifts it, and a write that failed is what
/// is known of all three.
pub const STAND_IN: Code = Code::LedgerWriteFailed;
/// More damaged files than this are not kept apart; then the newest stays where it is and halts each start.
const MAX_ASIDE: u32 = 999;

/// What the start found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Found {
    Nothing,
    Codes(BTreeSet<Code>),
    /// Something is there that is not one of our files, or it cannot be read. It was left as it is.
    Damaged,
}

#[derive(Debug)]
enum Stored {
    Nothing,
    Codes(BTreeSet<Code>),
    /// Halts the next start as it is, with [`STAND_IN`]. It is never written over: it is put aside when no halt is held
    /// any more, or when a file that says more takes its place.
    Damaged,
    /// The next `keep` has to write or remove the file whatever the codes are: a write or a removal failed part way, or the start has
    /// just read codes from it.
    Unknown,
}

pub struct HeldHalts {
    dir: PathBuf,
    stored: Stored,
    /// The failure logged last, so that a disk that keeps failing is one log line and not one each beat.
    logged: Option<&'static str>,
}

impl HeldHalts {
    /// Only reads. The caller holds the ledger's lock (L7), so no other gateway writes the file.
    pub fn open(dir: &Path) -> (HeldHalts, Found) {
        let found = load(&dir.join(FILE));
        let stored = match &found {
            Found::Nothing => Stored::Nothing,
            Found::Codes(codes) => {
                let codes: Vec<_> = codes.iter().map(|c| c.as_str()).collect();
                crate::logline(&format!("HALTS_RESTORED {}", codes.join(",")));
                Stored::Unknown // the first `keep` writes or removes it
            }
            Found::Damaged => {
                crate::logline("HALTS_FILE_DAMAGED");
                Stored::Damaged
            }
        };
        let held = HeldHalts {
            dir: dir.to_path_buf(),
            stored,
            logged: None,
        };
        (held, found)
    }

    /// Makes the file say `codes`. Returns whether the next start will find them all. A failure is logged with a fixed code and changes
    /// no halt; the next call tries again.
    pub fn keep(&mut self, codes: &BTreeSet<Code>) -> bool {
        let (done, failure) = match &self.stored {
            Stored::Nothing if codes.is_empty() => return true,
            Stored::Codes(stored) if stored == codes => return true,
            Stored::Damaged if codes.is_empty() => (self.put_aside(), "HALTS_FILE_REMOVE_FAILED"),
            Stored::Damaged if codes.iter().all(|c| *c == STAND_IN) => return true,
            _ if codes.is_empty() => (self.remove(), "HALTS_FILE_REMOVE_FAILED"),
            _ => (self.write(codes), "HALTS_FILE_WRITE_FAILED"),
        };
        if done.is_ok() {
            self.logged = None;
            self.stored = if codes.is_empty() {
                Stored::Nothing
            } else {
                Stored::Codes(codes.clone())
            };
            return true;
        }
        if self.logged != Some(failure) {
            crate::logline(failure);
            self.logged = Some(failure);
        }
        if !matches!(self.stored, Stored::Damaged) {
            self.stored = Stored::Unknown;
        }
        false
    }

    /// Like the anchor (L5): temporary file, full sync, rename over the target, sync the folder. A death at any point leaves the old
    /// file or the new one. A damaged file is put aside once the new one is whole, so only a death between the two renames, which
    /// follow each other at once, leaves none.
    fn write(&mut self, codes: &BTreeSet<Code>) -> io::Result<()> {
        let tmp = self.dir.join(TMP);
        gone(fs::remove_file(&tmp))?;
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp)?;
        f.write_all(text(codes).as_bytes())?;
        f.sync_all()?;
        drop(f);
        let file = self.dir.join(FILE);
        if matches!(self.stored, Stored::Damaged) {
            let aside = self.free_name()?;
            gone(fs::rename(&file, &aside))?;
            if let Err(e) = fs::rename(&tmp, &file) {
                // it halts the next start, which nothing else does now
                if fs::rename(&aside, &file).is_err() {
                    self.stored = Stored::Unknown; // no file at all: the next try writes one whatever the codes are
                }
                return Err(e);
            }
            self.stored = Stored::Unknown;
            crate::logline("HALTS_FILE_PUT_ASIDE");
        } else {
            fs::rename(&tmp, &file)?;
        }
        self.sync_dir()
    }

    fn remove(&self) -> io::Result<()> {
        gone(fs::remove_file(self.dir.join(FILE)))?;
        self.sync_dir()
    }

    /// Renames a damaged file to the first free `ledger.halts.broken-<n>`: it is evidence, and it must not halt the next start.
    fn put_aside(&mut self) -> io::Result<()> {
        gone(fs::rename(self.dir.join(FILE), self.free_name()?))?;
        self.stored = Stored::Unknown; // what is left to do is no longer about the damaged file
        self.sync_dir()?;
        crate::logline("HALTS_FILE_PUT_ASIDE");
        Ok(())
    }

    /// Runs under the state lock, so a folder that fails ends the search.
    fn free_name(&self) -> io::Result<PathBuf> {
        for n in 1..=MAX_ASIDE {
            let path = self.dir.join(format!("{FILE}.broken-{n}"));
            match fs::symlink_metadata(&path) {
                Ok(_) => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(path),
                Err(e) => return Err(e),
            }
        }
        Err(io::ErrorKind::AlreadyExists.into())
    }

    fn sync_dir(&self) -> io::Result<()> {
        File::open(&self.dir)?.sync_all()
    }
}

/// A file that is not there needs no removal.
fn gone(r: io::Result<()>) -> io::Result<()> {
    match r {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        r => r,
    }
}

fn text(codes: &BTreeSet<Code>) -> String {
    let codes: Vec<_> = codes.iter().map(|c| c.as_str()).collect();
    format!("{MAGIC}{}\n", codes.join(","))
}

fn load(path: &Path) -> Found {
    // only a regular file is opened: opening a pipe would wait for a writer
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_file() => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Found::Nothing,
        _ => return Found::Damaged,
    }
    let mut text = String::new();
    let read = File::open(path).and_then(|f| f.take(MAX_FILE + 1).read_to_string(&mut text));
    match read.ok().and_then(|_| parse(&text)) {
        Some(codes) => Found::Codes(codes),
        None => Found::Damaged,
    }
}

/// The closing newline shows that the text is whole.
fn parse(text: &str) -> Option<BTreeSet<Code>> {
    if text.len() as u64 > MAX_FILE {
        return None;
    }
    text.strip_prefix(MAGIC)?
        .strip_suffix('\n')?
        .split(',')
        .map(|c| c.parse().ok().filter(|c| can_be_held(*c)))
        .collect()
}

/// A halt that codes alone describe. One that names orders is lifted order by order (L8, O10), so without them nothing could.
pub fn can_be_held(code: Code) -> bool {
    code.kind() == Kind::Halt && !matches!(code, Code::ReconcileMismatch | Code::UnknownOrder)
}

/// What the file can say for a halt with this code.
pub fn held_as(code: Code) -> Code {
    if can_be_held(code) { code } else { STAND_IN }
}
