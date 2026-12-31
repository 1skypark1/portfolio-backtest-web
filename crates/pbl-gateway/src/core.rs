//! The ledger plus its fold: the only place that writes events. Every commit goes through [`Core::commit_all`] (or
//! [`Core::commit`] for one event), which appends to the ledger in one transaction (L3 durable) and only then updates the
//! in-memory view, so the view never gets ahead of the chain. The one exception is [`Core::flush_system_halts`], which
//! writes the pending memory halts itself because a refusal there must not raise a new one.

use crate::held_halts::{Found, HeldHalts, STAND_IN, can_be_held, held_as};
use crate::nytime;
use crate::view::LedgerView;
use pbl_account::code::Code;
use pbl_account::event::{Event, EventError, Halt, HaltBy};
use pbl_account::time::Millis;
use pbl_ledger::{Ledger, LedgerError, NewEvent, OpenWithError};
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

/// What a commit answers when the list is not surely recorded. `Ok` is the one answer that means durably recorded: committed and
/// anchored (L3, O2). Each other case leaves a different ledger behind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommitError {
    /// The list is committed and only its anchor write failed: the next start finds it (L3, L5). The write failure is a halt.
    Unanchored,
    /// The commit answered with an error, with this halt code, although the list is in the ledger file. It is not sure until a
    /// later commit succeeds (L5, #196).
    Unsure(Code),
    /// The ledger does not show the list: nothing of it is recorded as far as this process can tell.
    Rejected(Rejection),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rejection {
    /// The ledger refused the write; the process is halted in memory with this code until it can be written (L3, L6), or until a
    /// check drops it because the ledger has a halt with this code in force already ([`Core::drop_halts_in_force`]). A write that
    /// failed inside the file system can still show after a restart (L5).
    Ledger(Code),
    /// An event of the list does not encode.
    Encode,
    /// A `RESUME` was not written, because the halts it lifts could not be put in the file for the next start (L3).
    HaltsNotKept,
}

impl CommitError {
    /// The list is in the ledger file and the view has folded it, so it is in force. It says nothing about durability.
    pub fn in_view(&self) -> bool {
        match self {
            CommitError::Unanchored | CommitError::Unsure(_) => true,
            CommitError::Rejected(_) => false,
        }
    }

    /// The transaction is committed and the next start finds it (L3). Not so for `Unsure`, which `in_view` takes too.
    pub fn is_committed(&self) -> bool {
        matches!(self, CommitError::Unanchored)
    }

    /// The halt code of the ledger failure behind this answer, if there was one.
    pub fn failure_code(&self) -> Option<Code> {
        match self {
            CommitError::Unanchored => Some(Code::LedgerWriteFailed),
            CommitError::Unsure(code) | CommitError::Rejected(Rejection::Ledger(code)) => {
                Some(*code)
            }
            CommitError::Rejected(Rejection::Encode | Rejection::HaltsNotKept) => None,
        }
    }
}

pub fn ledger_error_code(e: &LedgerError) -> Code {
    match e {
        LedgerError::Missing => Code::LedgerMissing,
        LedgerError::AlreadyExists(_) | LedgerError::OpenFailed(_) => Code::ConfigInvalid,
        LedgerError::ChainBroken(_) => Code::LedgerChainBroken,
        LedgerError::AnchorMismatch(_) => Code::LedgerAnchorMismatch,
        LedgerError::WriteFailed(_)
        | LedgerError::AnchorFailed(_)
        | LedgerError::InvalidInput(_) => Code::LedgerWriteFailed,
        LedgerError::ClockSkew { .. } => Code::ClockSkew,
        LedgerError::Locked => Code::LedgerWriteFailed,
    }
}

pub struct Core {
    dir: PathBuf,
    ledger: Ledger,
    pub view: LedgerView,
    /// Halt codes raised while the ledger could not take the event (write failure, clock skew), and the halt of a failed read or of the
    /// plan phase that it refused ([`Core::hold_back_halts`]). They count as a halt in every gate until
    /// [`Core::flush_system_halts`] manages to commit them (H1 needs the ledger to remember), or until
    /// [`Core::drop_halts_in_force`] drops those that the ledger has in force already. Until then `held` remembers them for the next
    /// start.
    memory_halts: BTreeSet<Code>,
    /// Halt codes in force in the ledger whose write reported a failure, or that a restart found in the file as well, or that a
    /// `RESUME` was to lift whose write is under way or was refused. The next start may not find them in the ledger (L3), so they
    /// stay in the file until a later write succeeds. They are no halt of their own. A halt that names orders is left out: the file
    /// has no orders, and the failed write is a halt beside it ([`held_as`] for a `RESUME`, whose failure is not known yet).
    unsettled: BTreeSet<Code>,
    held: HeldHalts,
    anchor_lag: u64,
    /// The events after the anchor all carry one `ts`, the shape of one batch, so a lag above one is taken as the crash between
    /// a batch's commit and its anchor write (DA7). A heuristic: several commits of one check share their `now`, so a tail of
    /// repeated anchor failures or a forged tail with one `ts` is not caught by it (section 8.11 L5).
    anchor_tail_is_one_commit: bool,
}

impl Core {
    /// Opens an existing ledger (L8: never creates), verifies chain and anchor (L5) and folds every event in a single
    /// scan. Halts that the last process could not write are in force again (L3), in memory until
    /// [`Core::flush_system_halts`] writes them.
    pub fn open(dir: &Path) -> Result<Core, StartError> {
        let mut view = LedgerView::default();
        let (ledger, report) = Ledger::open_with(dir, |seq, ts_ms, kind, v, payload| {
            let ev = Event::from_parts_unchecked_canon(kind, v, payload).map_err(|err| {
                StartError::Event(format!("seq {seq}: {}", event_error_name(&err)))
            })?;
            view.apply(seq, Millis(ts_ms), &ev);
            Ok(())
        })
        .map_err(|e| match e {
            OpenWithError::Ledger(l) => {
                StartError::Ledger(ledger_error_code(&l), l.code().to_string())
            }
            OpenWithError::Visitor(v) => v,
        })?;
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
        let (held, found) = HeldHalts::open(dir);
        let (unsettled, memory_halts) = halts_at_start(found, &view.halt_codes());
        Ok(Core {
            dir: dir.to_path_buf(),
            ledger,
            view,
            memory_halts,
            unsettled,
            held,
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

    /// Append one event; see [`Core::commit_all`] for what each answer leaves behind.
    pub fn commit(&mut self, now: Millis, ev: &Event) -> Result<u64, CommitError> {
        let seqs = self.commit_all(now, std::slice::from_ref(ev))?;
        Ok(seqs[0])
    }

    /// Append one decision's events (a check judgment's or an owner action's), in order, in one ledger transaction (section
    /// 8.11 L3), and fold them into the view once that transaction is committed. Returns their `seq`s, which says that the list is
    /// durably recorded. Every other answer is a [`CommitError`]. A ledger failure's code is in [`Core::all_halt_codes`]. With
    /// `Unanchored` and `Unsure` the whole list is in the ledger and the view folds it, as the next start would, so a committed
    /// `HALT` and its `orderIds` are in force even after [`Core::flush_system_halts`] clears the memory halt. With `Rejected`
    /// the view is unchanged, and a system halt of the list that names no orders is held back in memory
    /// ([`Core::hold_back_halts`]). The owner's halt is not: its refusal is the answer.
    ///
    /// A `RESUME` lifts its halts only when it is surely committed (L3). They are in the file before it is written, or it is not
    /// written (`Rejected(HaltsNotKept)`). When its commit reports a failure they stay in force, whatever the ledger says now or at the next
    /// start: in the view when the `RESUME` is not in the ledger, and in memory when it is, until the next flush writes them again.
    pub fn commit_all(&mut self, now: Millis, evs: &[Event]) -> Result<Vec<u64>, CommitError> {
        let unsettled_before = self.unsettled.clone();
        let lifted = self.lifted_by(evs);
        self.unsettled.extend(&lifted);
        let answer = if lifted.is_empty() || self.keep_held_halts() {
            self.append_and_fold(now, evs)
        } else {
            Err(CommitError::Rejected(Rejection::HaltsNotKept))
        };
        // The RESUME was not tried, or it is committed and only its anchor failed: the file need not hold what it lifts.
        if matches!(answer, Err(_) | Ok((_, Err(LedgerError::AnchorFailed(_))))) {
            self.unsettled = unsettled_before;
        }
        let result = answer.and_then(|(stored, result)| {
            let e = match result {
                Ok(seqs) => return Ok(seqs),
                Err(e) => e,
            };
            let code = ledger_error_code(&e);
            if stored && !matches!(e, LedgerError::AnchorFailed(_)) {
                self.memory_halts.extend(lifted); // the view has folded the RESUME
            }
            if stored {
                let halts = evs.iter().filter_map(|ev| match ev {
                    Event::Halt(h) => Some(&h.codes),
                    _ => None,
                });
                self.unsettled
                    .extend(halts.flatten().filter(|c| can_be_held(**c)));
            }
            self.raise_write_failure(code, stored);
            Err(match e {
                LedgerError::AnchorFailed(_) if stored => CommitError::Unanchored,
                _ if stored => CommitError::Unsure(code),
                _ => CommitError::Rejected(Rejection::Ledger(code)),
            })
        });
        if matches!(result, Err(CommitError::Rejected(_))) {
            let halts = evs.iter().filter_map(|ev| match ev {
                Event::Halt(h) if h.by == HaltBy::System && h.order_ids.is_none() => Some(&h.codes),
                _ => None,
            });
            self.hold_back_halts(&halts.flatten().copied().collect::<Vec<_>>());
        }
        self.keep_held_halts();
        result
    }

    /// The halts in force that a `RESUME` in the list lifts, as the file holds them.
    fn lifted_by(&self, evs: &[Event]) -> BTreeSet<Code> {
        if !evs.iter().any(|ev| matches!(ev, Event::Resume(_))) {
            return BTreeSet::new();
        }
        self.view.halt_codes().into_iter().map(held_as).collect()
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
            .map_err(|_| CommitError::Rejected(Rejection::Encode))?;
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
        if result.is_ok() && !evs.is_empty() {
            self.unsettled.clear(); // a write that succeeded covers those before it
        }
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

    /// Keeps halts that the ledger refused in force in memory, like the failure raised for them. [`Core::commit_all`] does this
    /// for the system halts it rejects; not for a halt that names orders, as [`Core::flush_system_halts`] writes the codes alone,
    /// and without its orders such a halt cannot be lifted (L8, O10).
    pub fn hold_back_halts(&mut self, codes: &[Code]) {
        self.memory_halts.extend(codes);
        self.keep_held_halts();
    }

    /// For a check of the schedule that the ledger did not take: a halt that the ledger has in force already is not held back
    /// beside it, or a ledger that takes a `HALT` and not the check would record one more at each try. A start does the same with the
    /// halts in the file. Whatever of the halt in force is not sure stays in the file (`unsettled`).
    pub fn drop_halts_in_force(&mut self) {
        let in_force = self.view.halt_codes();
        self.memory_halts.retain(|c| !in_force.contains(c));
        self.keep_held_halts();
    }

    /// Makes the file say what the ledger does not surely have. Called after every change of that, and by each flush, so that a
    /// file that could not be written or removed is tried again on every beat. Returns whether the file says it.
    fn keep_held_halts(&mut self) -> bool {
        let codes = self.memory_halts.union(&self.unsettled).copied().collect();
        self.held.keep(&codes)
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
    /// The file of the held halts follows last, so a death in between halts once more and never less.
    pub fn flush_system_halts(&mut self, now: Millis) -> bool {
        let written = self.write_memory_halts(now);
        self.keep_held_halts();
        written
    }

    fn write_memory_halts(&mut self, now: Millis) -> bool {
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
        self.memory_halts.clear();
        if let Err(e) = result {
            self.unsettled.extend(pending);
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

    /// Up to `limit` events of `kind` with `seq < before`, descending by `seq`, via the L4
    /// `proj_kind_seq` projection.
    pub fn log_events_of_kind_before(
        &self,
        kind: &str,
        before: u64,
        limit: usize,
    ) -> Result<Vec<(u64, Millis, Event)>, StartError> {
        let batch = self
            .ledger
            .events_of_kind_before(kind, before, limit)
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

/// The halts a start takes from the file: those that the ledger has in force already, and those that it does not have.
///
/// A ledger that failed its verification in the last process halts with [`STAND_IN`] now: this start has just verified the chain and
/// the anchor (L5), and a halt that only `ledger init --recover` lifts would make the owner archive a ledger that is whole.
fn halts_at_start(found: Found, in_force: &[Code]) -> (BTreeSet<Code>, BTreeSet<Code>) {
    let codes = match found {
        Found::Nothing => BTreeSet::new(),
        Found::Damaged => BTreeSet::from([STAND_IN]),
        Found::Codes(codes) => codes,
    };
    codes
        .into_iter()
        .map(|c| match c {
            Code::LedgerChainBroken | Code::LedgerAnchorMismatch if !in_force.contains(&c) => {
                STAND_IN
            }
            c => c,
        })
        .partition(|c| in_force.contains(c))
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
