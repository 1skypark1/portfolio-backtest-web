//! The ledger plus its fold: the only place that writes events. Every commit goes through [`Core::commit_all`] (or
//! [`Core::commit`] for one event), which appends to the ledger in one transaction (L3 durable) and only then updates the
//! in-memory view, so the view never gets ahead of the chain. The one exception is [`Core::flush_system_halts`], which
//! writes the pending memory halts itself because a refusal there must not raise a new one.

use crate::nytime;
use crate::view::LedgerView;
use pbl_account::code::Code;
use pbl_account::event::{Event, EventError, Halt, HaltBy};
use pbl_account::time::Millis;
use pbl_ledger::{Ledger, LedgerError, NewEvent};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

#[derive(Debug)]
pub enum StartError {
    /// The ledger is missing, broken or locked; the code is the section 8.14 start-refusal or halt code.
    Ledger(Code, String),
    /// An event in the ledger does not parse. The ledger is not used.
    Event(String),
}

impl StartError {
    pub fn code(&self) -> Code {
        match self {
            StartError::Ledger(c, _) => *c,
            StartError::Event(_) => Code::LedgerChainBroken,
        }
    }
}

#[derive(Debug)]
pub enum CommitError {
    /// The write failed; the process is halted in memory with this code until it can be written (L3, L6).
    Failed(Code),
    Encode,
}

pub fn ledger_error_code(e: &LedgerError) -> Code {
    match e {
        LedgerError::Missing => Code::LedgerMissing,
        LedgerError::AlreadyExists(_) | LedgerError::OpenFailed(_) => Code::ConfigInvalid,
        LedgerError::ChainBroken(_) => Code::LedgerChainBroken,
        LedgerError::AnchorMismatch(_) => Code::LedgerAnchorMismatch,
        LedgerError::WriteFailed(_) | LedgerError::InvalidInput(_) => Code::LedgerWriteFailed,
        LedgerError::ClockSkew { .. } => Code::ClockSkew,
        LedgerError::Locked => Code::LedgerWriteFailed,
    }
}

pub struct Core {
    dir: PathBuf,
    ledger: Ledger,
    pub view: LedgerView,
    /// Halt codes raised while the ledger could not take the event (write failure, clock skew), and the halt of a failed read that
    /// it refused ([`Core::hold_back_halts`]). They count as a halt in every gate until [`Core::flush_system_halts`] manages to
    /// commit them (H1 needs the ledger to remember).
    memory_halts: BTreeSet<Code>,
    anchor_lag: u64,
    /// The events after the anchor all carry one `ts`, the shape of one batch, so a lag above one is taken as the crash between
    /// a batch's commit and its anchor write (DA7). A heuristic: several commits of one check share their `now`, so a tail of
    /// repeated anchor failures or a forged tail with one `ts` is not caught by it (section 8.11 L5).
    anchor_tail_is_one_commit: bool,
}

impl Core {
    /// Opens an existing ledger (L8: never creates), verifies chain and anchor (L5) and folds every event.
    pub fn open(dir: &Path) -> Result<Core, StartError> {
        let (ledger, report) = Ledger::open(dir)
            .map_err(|e| StartError::Ledger(ledger_error_code(&e), e.code().to_string()))?;
        let mut view = LedgerView::default();
        let mut after = 0u64;
        loop {
            let batch = ledger
                .events_since(after, 500)
                .map_err(|e| StartError::Ledger(ledger_error_code(&e), e.code().to_string()))?;
            if batch.is_empty() {
                break;
            }
            for e in &batch {
                let at = pbl_ledger::parse_ts(&e.ts)
                    .map(Millis)
                    .ok_or_else(|| StartError::Event(format!("seq {} time", e.seq)))?;
                let ev = Event::from_parts(&e.kind, e.v, &e.payload).map_err(|err| {
                    StartError::Event(format!("seq {}: {}", e.seq, event_error_name(&err)))
                })?;
                view.apply(e.seq, at, &ev);
                after = e.seq;
            }
        }
        let anchor_tail_is_one_commit = report.anchor_lag > 1
            && ledger
                .events_since(
                    report.tip_seq - report.anchor_lag,
                    report.anchor_lag as usize,
                )
                .is_ok_and(|tail| {
                    tail.len() as u64 == report.anchor_lag
                        && tail.iter().all(|e| e.ts == tail[0].ts)
                });
        Ok(Core {
            dir: dir.to_path_buf(),
            ledger,
            view,
            memory_halts: BTreeSet::new(),
            anchor_lag: report.anchor_lag,
            anchor_tail_is_one_commit,
        })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn anchor_lag(&self) -> u64 {
        self.anchor_lag
    }

    /// The lag [`crate::engine::Gateway::announce_anchor_lag`] should judge: zero when the unanchored tail is one commit, which
    /// is how a crash between a batch's commit and its anchor write looks (section 8.11 L5).
    pub fn anchor_lag_to_announce(&self) -> u64 {
        if self.anchor_tail_is_one_commit {
            0
        } else {
            self.anchor_lag
        }
    }

    pub fn tip(&self) -> (u64, pbl_ledger::Hash) {
        self.ledger.tip()
    }

    pub fn verify_chain(&self) -> bool {
        self.ledger.verify().is_ok()
    }

    /// Append one event; see [`Core::commit_all`] for what an `Err` leaves behind.
    pub fn commit(&mut self, now: Millis, ev: &Event) -> Result<u64, CommitError> {
        let seqs = self.commit_all(now, std::slice::from_ref(ev))?;
        Ok(seqs[0])
    }

    /// Append one decision's events (a check judgment's or an owner action's), in order, in one ledger transaction (section
    /// 8.11 L3), and fold them into the view once that transaction is committed. Returns their `seq`s. An event that does not
    /// encode is `Encode` and nothing is written. On `Failed` the error code is in [`Core::all_halt_codes`] and either
    /// nothing was recorded and the view is unchanged, or the whole list was committed anyway (only the anchor write failed,
    /// or the commit reported an error after its frame reached the disk); then the view folds the list too, as the next start
    /// would, so a committed `HALT` and its `orderIds` are in force even after [`Core::flush_system_halts`] clears the memory
    /// halt.
    pub fn commit_all(&mut self, now: Millis, evs: &[Event]) -> Result<Vec<u64>, CommitError> {
        let (stored, result) = self.append_and_fold(now, evs)?;
        result.map_err(|e| {
            let code = ledger_error_code(&e);
            self.raise_write_failure(code, stored);
            CommitError::Failed(code)
        })
    }

    /// Appends the list in one transaction and folds it if it is in the ledger. Returns whether it is, beside the ledger's answer:
    /// an `Err` with `true` is a list that is stored although the write reported a failure (its anchor, see
    /// [`Core::commit_all`]).
    fn append_and_fold(
        &mut self,
        now: Millis,
        evs: &[Event],
    ) -> Result<(bool, Result<Vec<u64>, LedgerError>), CommitError> {
        let parts = evs
            .iter()
            .map(|ev| ev.to_parts())
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| CommitError::Encode)?;
        let new: Vec<NewEvent<'_>> = parts
            .iter()
            .map(|(kind, v, payload)| NewEvent {
                kind,
                v: *v,
                payload,
            })
            .collect();
        let before = self.ledger.tip().0;
        let result = self.ledger.append_all(now.0, &new);
        // One transaction: the ledger tip moved by the whole list or not at all.
        let stored = self.ledger.tip().0 == before + evs.len() as u64;
        if stored {
            let at = Millis(self.ledger.tip_time_ms());
            for (i, ev) in evs.iter().enumerate() {
                self.view.apply(before + 1 + i as u64, at, ev);
            }
        }
        Ok((stored, result.map(|s| s.iter().map(|e| e.seq).collect())))
    }

    /// The memory halt of a failed write. A list that is stored without its anchor, while a halt with this code is in force in the
    /// ledger, adds nothing: the ledger remembers that halt already (H1), and raising it again would record it once more at each
    /// flush for as long as the anchor fails. A list that the ledger refused always raises it.
    fn raise_write_failure(&mut self, code: Code, stored: bool) {
        if !(stored && self.view.halt_codes().contains(&code)) {
            self.memory_halts.insert(code);
        }
    }

    /// Keeps halts that the ledger refused in force in memory, like the failure that [`Core::commit_all`] raised for them. Not for
    /// a halt that names orders: [`Core::flush_system_halts`] writes the codes alone, and without its orders such a halt cannot be
    /// lifted (L8, O10).
    pub fn hold_back_halts(&mut self, codes: &[Code]) {
        self.memory_halts.extend(codes);
    }

    pub fn memory_halt_codes(&self) -> Vec<Code> {
        self.memory_halts.iter().copied().collect()
    }

    /// Halt codes in force: those in the ledger (H1) and those that could not be written yet.
    pub fn all_halt_codes(&self) -> Vec<Code> {
        let mut v = self.view.halt_codes();
        for c in &self.memory_halts {
            if !v.contains(c) {
                v.push(*c);
            }
        }
        v
    }

    pub fn is_halted(&self) -> bool {
        self.view.halted() || !self.memory_halts.is_empty()
    }

    /// Tries to write the halts that were raised while the ledger could not take them. Returns true when they are in the ledger,
    /// also when only the anchor of that write failed: they are not written again, and the failed anchor is a halt of its own
    /// unless the ledger has that one in force. Halts that the ledger refuses stay in memory for the next try.
    /// An anchor that is still behind is tried again first, also when no halt is held back: then no other write may come for long.
    pub fn flush_system_halts(&mut self, now: Millis) -> bool {
        // a failure adds nothing: the write that left the anchor behind has raised its halt
        let _ = self.ledger.retry_anchor();
        let pending: Vec<Code> = self.memory_halts.iter().copied().collect();
        if pending.is_empty() {
            return false;
        }
        let ev = Event::Halt(Halt {
            codes: pending.clone(),
            by: HaltBy::System,
            order_ids: None,
        });
        let Ok((true, result)) = self.append_and_fold(now, std::slice::from_ref(&ev)) else {
            return false;
        };
        for c in pending {
            self.memory_halts.remove(&c);
        }
        if let Err(e) = result {
            self.raise_write_failure(ledger_error_code(&e), true);
        }
        true
    }

    pub fn log_events(
        &self,
        after: u64,
        limit: usize,
    ) -> Result<Vec<(u64, Millis, Event)>, StartError> {
        let batch = self
            .ledger
            .events_since(after, limit)
            .map_err(|e| StartError::Ledger(ledger_error_code(&e), e.code().to_string()))?;
        let mut out = Vec::with_capacity(batch.len());
        for e in batch {
            let at = pbl_ledger::parse_ts(&e.ts)
                .map(Millis)
                .ok_or_else(|| StartError::Event("time".into()))?;
            let ev = Event::from_parts(&e.kind, e.v, &e.payload)
                .map_err(|err| StartError::Event(event_error_name(&err).into()))?;
            out.push((e.seq, at, ev));
        }
        Ok(out)
    }

    pub fn newest_events(&self, count: usize) -> Result<Vec<(u64, Millis, Event)>, StartError> {
        let head = self.view.head_seq;
        let from = head.saturating_sub(count as u64);
        self.log_events(from, count)
    }

    pub fn ny_today(&self, now: Millis) -> pbl_account::time::TradingDate {
        nytime::ny_date(now)
    }
}

fn event_error_name(e: &EventError) -> &'static str {
    match e {
        EventError::UnknownKind(_) => "unknown kind",
        EventError::UnsupportedVersion { .. } => "unsupported version",
        EventError::Payload => "payload",
        EventError::NotCanonical => "not canonical",
        EventError::Canon(_) => "canon",
    }
}
