//! What the owner (on the phone or at the Mac) can do to the state: halt, resume, ack, skip, targets.
//! Every change is a ledger event; the in-memory view follows the commit, never the other way round. The events of one owner
//! action are one ledger transaction (section 8.11 L3), written by [`commit_action`].
//!
//! An action takes the time of its events after it has the core lock: whoever held the lock before may have written a later event,
//! and the ledger takes an earlier time for a clock that ran back (L6).

use crate::broker::ReadFail;
use crate::core::{CommitError, Core, Rejection};
use crate::engine::{CheckReport, Gateway};
use crate::judgment::{ack_window, note_listed_fill};
use crate::schedule::CheckKind;
use crate::view::PendingTarget;
use pbl_account::code::Code;
use pbl_account::event::{
    Event, Halt, HaltBy, OrderAck, OrderObserved, PlanStateEvent, PositionAck, Resume,
    TargetProposed, TargetRef,
};
use pbl_account::halt::{ResumeChecks, ResumeRefusal, resume_check};
use pbl_account::order::{Origin, rebase};
use pbl_account::plan_state::{PlanState, transition};
use pbl_account::target::Target;
use pbl_account::time::Millis;
use std::sync::atomic::Ordering;

/// A request that was understood and refused. `reason` is a fixed identifier (never free text with data in it).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    pub code: Option<Code>,
    pub reason: &'static str,
}

/// Which waiting change a screen showed, in the values `GET /target` gives. The hash is of the contents, so a change that was
/// cancelled and proposed again has the same one; the time it becomes valid tells the two apart.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShownChange {
    hash_prefix: String,
    effective_at: Millis,
}

impl ShownChange {
    /// `None` when either value is not in the form `GET /target` gives it.
    pub fn parse(hash_prefix: &str, effective_at: &str) -> Option<ShownChange> {
        let hex = |b: u8| matches!(b, b'0'..=b'9' | b'a'..=b'f');
        if hash_prefix.len() != 8 || !hash_prefix.bytes().all(hex) {
            return None;
        }
        Some(ShownChange {
            hash_prefix: hash_prefix.to_string(),
            effective_at: Millis::parse(effective_at)?,
        })
    }

    fn is(&self, waiting: &PendingTarget) -> bool {
        waiting.hash.starts_with(&self.hash_prefix) && waiting.effective_at == self.effective_at
    }
}

fn refuse<T>(code: Option<Code>, reason: &'static str) -> Result<T, Refusal> {
    Err(Refusal { code, reason })
}

/// Commits one owner action's events, in order, in one ledger transaction (section 8.11 L3): all of them are recorded or none.
/// A failed write is refused with `LEDGER_WRITE_FAILED`, the memory halt [`Core::commit_all`] raised; when only the anchor
/// write failed the whole list is committed and folded anyway, and the refusal still tells the owner the write failed.
/// A resume whose halts could not be kept for the next start is refused without a write and without a halt of its own.
fn commit_action(core: &mut Core, now: Millis, events: &[Event]) -> Result<(), Refusal> {
    core.commit_all(now, events)
        .map(|_| ())
        .map_err(|e| match e {
            CommitError::Rejected(Rejection::HaltsNotKept) => Refusal {
                code: None,
                reason: "halts-file-write-failed",
            },
            CommitError::Unanchored
            | CommitError::Unsure(_)
            | CommitError::Rejected(Rejection::Ledger(_) | Rejection::Encode) => Refusal {
                code: Some(Code::LedgerWriteFailed),
                reason: "ledger-write-failed",
            },
        })
}

impl Gateway {
    /// H2: the owner halts, from the phone (a session) or the Mac. While an `OWNER_HALT` is already in force no event is added,
    /// but a resume that is under way is still refused ([`Gateway::resume`]).
    pub fn owner_halt(&self, by: HaltBy) -> Result<(), Refusal> {
        let mut core = self.core.lock().unwrap();
        let now = self.clock.now();
        self.owner_halt_requests.fetch_add(1, Ordering::SeqCst);
        if core.all_halt_codes().contains(&Code::OwnerHalt) {
            return Ok(());
        }
        commit_action(
            &mut core,
            now,
            &[Event::Halt(Halt {
                codes: vec![Code::OwnerHalt],
                by,
                order_ids: None,
            })],
        )
    }

    /// P12: the owner skips a plan. Only a `PROPOSED` plan can be skipped (P11).
    pub fn skip_plan(&self, plan_id: &str) -> Result<(), Refusal> {
        let mut core = self.core.lock().unwrap();
        let now = self.clock.now();
        let Some(rec) = core.view.plans.get(plan_id) else {
            return refuse(None, "unknown-plan");
        };
        if transition(rec.state, PlanState::Skipped, pbl_account::code::Stage::M6).is_err() {
            return refuse(None, "plan-not-open");
        }
        commit_action(
            &mut core,
            now,
            &[Event::PlanState(PlanStateEvent {
                plan_id: plan_id.to_string(),
                state: PlanState::Skipped,
                code: None,
            })],
        )
    }

    /// T2: a changed target waits `targetWaitHours`; the first one is valid at once. Returns when it becomes valid. A change that
    /// is still waiting is cancelled by the new one; the cancel, the proposal and (for the first target) its effect are one
    /// transaction.
    pub fn propose_target(&self, target: Target) -> Result<Millis, Refusal> {
        if target.validate().is_err() {
            return refuse(Some(Code::ConfigInvalid), "invalid-target");
        }
        let hash = match target.hash() {
            Ok(h) => pbl_account::canon::hex(&h),
            Err(_) => return refuse(Some(Code::ConfigInvalid), "invalid-target"),
        };
        let mut core = self.core.lock().unwrap();
        let now = self.clock.now();
        if core.view.target.as_ref().is_some_and(|(h, _)| *h == hash) {
            return refuse(None, "target-unchanged");
        }
        let first = core.view.target.is_none();
        let effective_at = if first {
            now
        } else {
            Millis(now.0 + i64::from(self.settings.target_wait_hours) * 3_600_000)
        };
        let mut events = Vec::with_capacity(3);
        if let Some(p) = &core.view.pending {
            events.push(Event::TargetCanceled(TargetRef {
                target_hash: p.hash.clone(),
            }));
        }
        events.push(Event::TargetProposed(TargetProposed {
            target,
            target_hash: hash.clone(),
            effective_at,
        }));
        if first {
            events.push(Event::TargetEffective(TargetRef { target_hash: hash }));
        }
        commit_action(&mut core, now, &events)?;
        Ok(effective_at)
    }

    /// T2: a waiting change can be cancelled from the phone, but only the one the owner was shown: another device may have replaced
    /// it since. What waits is compared and cancelled under one hold of the core lock, so no proposal can come in between.
    pub fn cancel_pending_target(&self, shown: &ShownChange) -> Result<(), Refusal> {
        let mut core = self.core.lock().unwrap();
        let now = self.clock.now();
        let Some(p) = &core.view.pending else {
            return refuse(None, "nothing-pending");
        };
        if !shown.is(p) {
            return refuse(None, "pending-changed");
        }
        let target_hash = p.hash.clone();
        commit_action(
            &mut core,
            now,
            &[Event::TargetCanceled(TargetRef { target_hash })],
        )
    }

    /// R5: the owner accepts the changes that `POSITION_UNEXPLAINED` reported, so plans are made again. The last `RECONCILE`
    /// already is the baseline. The ack does not move it: the latest `SNAPSHOT` can hold a change that still waits under R7 and
    /// that no `RECONCILE` has reported, and that change must stay visible to the next check. The event names no observation for
    /// the same reason. Without a report in force there is nothing to accept: the ack is refused and says whether a change waits.
    pub fn ack_position(&self) -> Result<(), Refusal> {
        let mut core = self.core.lock().unwrap();
        let now = self.clock.now();
        if core.view.last_snapshot.is_none() {
            return refuse(None, "no-observation");
        }
        if !core.view.halt.position_unexplained {
            return if core.view.reconcile_waits() {
                refuse(Some(Code::ReconcileStale), "still-waiting")
            } else {
                refuse(None, "nothing-reported")
            };
        }
        commit_action(
            &mut core,
            now,
            &[Event::PositionAck(PositionAck {
                snapshot_hash: None,
            })],
        )
    }

    /// H3: while `IP_NOT_ALLOWED` or `AUTH_INVALID` is in force no read goes to the broker. The code in force, if any.
    pub fn reads_stopped(&self) -> Option<Code> {
        self.core
            .lock()
            .unwrap()
            .all_halt_codes()
            .into_iter()
            .find(|c| c.stops_reads())
    }

    pub fn ack_list(&self) -> Vec<(String, u64)> {
        self.core.lock().unwrap().view.halt.pending_acks()
    }

    /// O10: the owner accepts what the broker shows for one order. The ledger's view of it is rebased to the broker's current
    /// lists, read back to the day of the order (an order that they no longer show becomes `ABSENT`), then every halt that named it
    /// gets its `ORDER_ACK`. The rebase and the acks are one transaction.
    pub fn ack_order(&self, order_id: &str) -> Result<(), Refusal> {
        // one reader/writer of the order state at a time: a check that read its lists before this rebase must not commit after it
        let _gate = self.check_gate.lock().unwrap();
        let now = self.clock.now();
        if let Some(c) = self.reads_stopped() {
            return refuse(Some(c), "reads-stopped");
        }
        let (targets, rec, window) = {
            let core = self.core.lock().unwrap();
            let targets = core.view.halt.ack_targets(order_id);
            (
                targets,
                core.view.orders.get(order_id).cloned(),
                ack_window(&core.view, &self.fill_waits.lock().unwrap(), order_id, now),
            )
        };
        if targets.is_empty() {
            return refuse(None, "nothing-to-ack");
        }
        let Some(broker) = self.broker.read().unwrap().clone() else {
            return refuse(Some(Code::BrokerUnavailable), "no-broker");
        };
        let read_failed = |f: ReadFail| Refusal {
            code: Some(f.code()),
            reason: "read-failed",
        };
        // like a check: before the first one after a start the broker client holds no token
        let token = self.token.lock().unwrap().clone();
        if let Some(t) = token {
            t.authenticate().map_err(read_failed)?;
        }
        let lists = broker
            .orders(&window.from_kst, &window.to_kst, &*self.clock)
            .map_err(read_failed)?;
        let seen = lists.orders.iter().find(|b| b.order_id == order_id);
        let tracked = rebase(seen.map(|b| b.observed()).as_ref()).map_err(|_| Refusal {
            code: Some(Code::ReconcileMismatch),
            reason: "order-unreadable",
        })?;
        let mut core = self.core.lock().unwrap();
        // the reads can be slow: the ack is recorded, and a fill waits (R7), from now and not from the request
        let now = self.clock.now();
        let mut events = Vec::with_capacity(targets.len() + 1);
        if rec.as_ref().is_none_or(|r| r.tracked != tracked) {
            // the symbol/side/quantity come from the broker's row, or from the ledger's when the broker no longer lists it
            let (symbol, side, qty) = match (seen, &rec) {
                (Some(b), _) => (b.symbol.clone(), b.side, b.qty),
                (None, Some(r)) => (r.symbol.clone(), r.side, r.qty),
                (None, None) => return refuse(None, "unknown-order"),
            };
            events.push(Event::OrderObserved(OrderObserved {
                order_id: order_id.to_string(),
                origin: rec.as_ref().map_or(Origin::External, |r| r.origin),
                symbol,
                side,
                qty,
                filled_qty: tracked.filled_qty,
                state: tracked.state,
                avg_fill_price_usd: lists.fills.get(order_id).and_then(|f| f.avg_price),
                plan_id: None,
                leg_no: None,
            }));
        }
        // The ack can be the first to see this fill: more than the ledger knew, as the last listed fill or in the baseline, or less,
        // when the lists took some of it back. The holdings may not show the change yet (R7). Noted before the commit: if that
        // fails, the wait only delays the next reconcile.
        if let Some(b) = seen {
            let listed = core.view.order_fills.get(order_id).copied();
            let baseline = core.view.baseline.as_ref();
            let in_baseline = baseline.and_then(|b| b.order_fills.get(order_id)).copied();
            let mut waits = self.fill_waits.lock().unwrap();
            let is_new = b.filled_qty > listed.min(in_baseline).unwrap_or(0);
            note_listed_fill(
                &mut waits,
                order_id,
                b.filled_qty,
                listed,
                in_baseline,
                is_new,
                now,
            );
        }
        // the halts' codes are read before the commit; neither the rebase nor an ack changes them
        for seq in targets {
            let code = core
                .view
                .halt
                .halts
                .iter()
                .find(|h| h.seq == seq)
                .and_then(|h| {
                    h.codes
                        .iter()
                        .find(|c| matches!(c, Code::ReconcileMismatch | Code::UnknownOrder))
                        .copied()
                })
                .unwrap_or(Code::ReconcileMismatch);
            events.push(Event::OrderAck(OrderAck {
                order_id: order_id.to_string(),
                code,
                halt_seq: seq,
            }));
        }
        commit_action(&mut core, now, &events)
    }

    /// H4/H5: lift a halt. [`Gateway::begin_resume`] and [`ResumeRequest::run`] in one call.
    pub fn resume(
        &self,
        codes: &[Code],
        confirm_single_issuer: bool,
    ) -> Result<CheckReport, Refusal> {
        self.begin_resume().run(codes, confirm_single_issuer)
    }

    /// The moment a resume begins. It takes no lock, so that a resume which has to wait for one has begun before a halt that
    /// overtakes it there. A halt that the owner asks for from here on wins: either it is seen under the lock that the `RESUME` is
    /// committed in, and the resume is refused, or it gets that lock after the commit and is a new `HALT`.
    pub fn begin_resume(&self) -> ResumeRequest<'_> {
        ResumeRequest {
            gw: self,
            halt_requests: self.owner_halt_requests.load(Ordering::SeqCst),
        }
    }

    fn run_resume(
        &self,
        halt_requests: u64,
        codes: &[Code],
        confirm_single_issuer: bool,
    ) -> Result<CheckReport, Refusal> {
        let all_true = ResumeChecks {
            chain_ok: true,
            reconcile_ok: true,
            no_unknown_orders: true,
            confirm_single_issuer,
            read_succeeded: true,
            write_test_ok: true,
            clock_ok: true,
        };
        {
            let core = self.core.lock().unwrap();
            resume_check(&core.view.halt, codes, &all_true).map_err(map_refusal)?;
        }
        // H5: one new token, and only with the owner's confirmation
        if codes.contains(&Code::AuthInvalid) {
            let token = self.token.lock().unwrap().clone();
            if let Some(t) = token {
                t.reissue_after_auth_invalid().map_err(|c| Refusal {
                    code: Some(c),
                    reason: "reissue-failed",
                })?;
            }
        }
        let report = self.run_check_inner(CheckKind::Owner, true);
        if report.skipped {
            return refuse(
                report
                    .codes
                    .first()
                    .copied()
                    .or(report.halted_by_check.first().copied()),
                "read-failed",
            );
        }
        let mut core = self.core.lock().unwrap();
        if self.owner_halt_requests.load(Ordering::SeqCst) != halt_requests {
            return refuse(Some(Code::OwnerHalt), "halted-meanwhile");
        }
        // after the check, whose events have the time of its reads
        let now = self.clock.now();
        // the write test is its own decision, not part of the RESUME transaction: its result is one of the conditions judged
        // below, and it stays on the ledger when the resume is refused (section 8.11 L3, section 8.14 `LEDGER_WRITE_FAILED`)
        let write_ok = {
            let cfg = core
                .view
                .config
                .clone()
                .unwrap_or_else(|| self.settings.plan_config());
            core.commit(
                now,
                &Event::ConfigSet(pbl_account::event::ConfigSet { config: cfg }),
            )
            .is_ok()
        };
        // a clock problem found by this read halts again and the report is "skipped" above; a ledger clock problem fails the write
        let checks = ResumeChecks {
            chain_ok: core.verify_chain(),
            reconcile_ok: report.reconcile_ok == Some(true),
            no_unknown_orders: !core.view.has_unknown_orders(),
            confirm_single_issuer,
            read_succeeded: true,
            write_test_ok: write_ok,
            clock_ok: write_ok,
        };
        resume_check(&core.view.halt, codes, &checks).map_err(map_refusal)?;
        commit_action(
            &mut core,
            now,
            &[Event::Resume(Resume {
                codes: codes.to_vec(),
            })],
        )?;
        Ok(report)
    }
}

/// A resume that has begun and holds no lock yet.
pub struct ResumeRequest<'a> {
    gw: &'a Gateway,
    /// [`Gateway::owner_halt_requests`] when it began.
    halt_requests: u64,
}

impl ResumeRequest<'_> {
    /// Refuses before it touches the broker when the request itself cannot pass; then makes the one read and the new reconcile the
    /// conditions ask for, and commits `RESUME` only if every condition holds.
    pub fn run(self, codes: &[Code], confirm_single_issuer: bool) -> Result<CheckReport, Refusal> {
        self.gw
            .run_resume(self.halt_requests, codes, confirm_single_issuer)
    }
}

fn map_refusal(r: ResumeRefusal) -> Refusal {
    match r {
        ResumeRefusal::NotHalted => Refusal {
            code: None,
            reason: "not-halted",
        },
        ResumeRefusal::CodesMismatch { .. } => Refusal {
            code: None,
            reason: "codes-mismatch",
        },
        ResumeRefusal::ChainNotVerified => Refusal {
            code: Some(Code::LedgerChainBroken),
            reason: "chain-not-verified",
        },
        ResumeRefusal::ReconcileNotOk => Refusal {
            code: Some(Code::ReconcileMismatch),
            reason: "reconcile-not-ok",
        },
        ResumeRefusal::UnknownOrders => Refusal {
            code: Some(Code::OrderUnknown),
            reason: "unknown-orders",
        },
        ResumeRefusal::UnackedOrders(_) => Refusal {
            code: Some(Code::ReconcileMismatch),
            reason: "unacked-orders",
        },
        ResumeRefusal::NeedsSingleIssuerConfirmation => Refusal {
            code: Some(Code::AuthInvalid),
            reason: "needs-single-issuer-confirmation",
        },
        ResumeRefusal::NeedsSuccessfulRead => Refusal {
            code: Some(Code::IpNotAllowed),
            reason: "needs-successful-read",
        },
        ResumeRefusal::NeedsWriteTest => Refusal {
            code: Some(Code::LedgerWriteFailed),
            reason: "needs-write-test",
        },
        ResumeRefusal::NeedsClockCheck => Refusal {
            code: Some(Code::ClockSkew),
            reason: "needs-clock-check",
        },
        ResumeRefusal::NotResumable(c) => Refusal {
            code: Some(c),
            reason: "not-resumable",
        },
        ResumeRefusal::HaltWithoutOrderList(c) => Refusal {
            code: Some(c),
            reason: "halt-without-order-list",
        },
    }
}

#[cfg(test)]
mod tests {
    /// `pbl` shows a refusal reason only if it is 1-48 characters of lowercase letters and hyphens (its `reason_ok`). Every reason
    /// this crate gives to the admin socket must pass, or the owner reads "(unrecognized reason)".
    fn reasons_in(src: &str, opener: &str) -> Vec<String> {
        let mut out = Vec::new();
        let mut rest = src;
        while let Some(i) = rest.find(opener) {
            let after = &rest[i + opener.len()..];
            let mut depth = 1;
            let mut end = after.len();
            for (k, c) in after.char_indices() {
                match c {
                    '(' => depth += 1,
                    ')' => {
                        depth -= 1;
                        if depth == 0 {
                            end = k;
                            break;
                        }
                    }
                    _ => {}
                }
            }
            let call = &after[..end];
            if let Some(q2) = call.rfind('"')
                && let Some(q1) = call[..q2].rfind('"')
            {
                out.push(call[q1 + 1..q2].to_string());
            }
            rest = &after[end.min(after.len())..];
        }
        out
    }

    fn kebab(s: &str) -> bool {
        let b = s.as_bytes();
        (1..=48).contains(&b.len())
            && b[0].is_ascii_lowercase()
            && b.iter().all(|c| c.is_ascii_lowercase() || *c == b'-')
    }

    #[test]
    fn refusal_reasons_are_in_the_shape_the_cli_accepts() {
        let mut all = Vec::new();
        all.extend(reasons_in(include_str!("ops.rs"), "refuse("));
        all.extend(reasons_in(include_str!("ops.rs"), "reason:"));
        all.extend(reasons_in(include_str!("admin.rs"), "refused("));
        all.extend(reasons_in(include_str!("run.rs"), "Err("));
        assert!(all.len() > 20, "the scan found the calls: {}", all.len());
        for r in all {
            if r.is_empty() || r.contains(' ') || r.contains(':') || r.contains('{') {
                continue; // not a reason literal (a format string, a comment)
            }
            assert!(kebab(&r), "reason {r:?} would show as unrecognized");
        }
    }
}
