//! What the owner (on the phone or at the Mac) can do to the state: halt, resume, ack, skip, targets.
//! Every change is a ledger event; the in-memory view follows the commit, never the other way round.

use crate::engine::{CheckReport, Gateway};
use crate::schedule::CheckKind;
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

/// A request that was understood and refused. `reason` is a fixed identifier (never free text with data in it).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    pub code: Option<Code>,
    pub reason: &'static str,
}

fn refuse<T>(code: Option<Code>, reason: &'static str) -> Result<T, Refusal> {
    Err(Refusal { code, reason })
}

impl Gateway {
    /// H2: the owner halts, from the phone (a session) or the Mac. Idempotent while an `OWNER_HALT` is already in force.
    pub fn owner_halt(&self, by: HaltBy) -> Result<(), Refusal> {
        let now = self.clock.now();
        let mut core = self.core.lock().unwrap();
        if core.all_halt_codes().contains(&Code::OwnerHalt) {
            return Ok(());
        }
        core.commit(
            now,
            &Event::Halt(Halt {
                codes: vec![Code::OwnerHalt],
                by,
                order_ids: None,
            }),
        )
        .map(|_| ())
        .map_err(|_| Refusal {
            code: Some(Code::LedgerWriteFailed),
            reason: "ledger-write-failed",
        })
    }

    /// P12: the owner skips a plan. Only a `PROPOSED` plan can be skipped (P11).
    pub fn skip_plan(&self, plan_id: &str) -> Result<(), Refusal> {
        let now = self.clock.now();
        let mut core = self.core.lock().unwrap();
        let Some(rec) = core.view.plans.get(plan_id) else {
            return refuse(None, "unknown-plan");
        };
        if transition(rec.state, PlanState::Skipped, pbl_account::code::Stage::M6).is_err() {
            return refuse(None, "plan-not-open");
        }
        core.commit(
            now,
            &Event::PlanState(PlanStateEvent {
                plan_id: plan_id.to_string(),
                state: PlanState::Skipped,
                code: None,
            }),
        )
        .map(|_| ())
        .map_err(|_| Refusal {
            code: Some(Code::LedgerWriteFailed),
            reason: "ledger-write-failed",
        })
    }

    /// T2: a changed target waits `targetWaitHours`; the first one is valid at once. Returns when it becomes valid.
    pub fn propose_target(&self, target: Target) -> Result<Millis, Refusal> {
        if target.validate().is_err() {
            return refuse(Some(Code::ConfigInvalid), "invalid-target");
        }
        let hash = match target.hash() {
            Ok(h) => pbl_account::canon::hex(&h),
            Err(_) => return refuse(Some(Code::ConfigInvalid), "invalid-target"),
        };
        let now = self.clock.now();
        let mut core = self.core.lock().unwrap();
        if core.view.target.as_ref().is_some_and(|(h, _)| *h == hash) {
            return refuse(None, "target-unchanged");
        }
        let first = core.view.target.is_none();
        let effective_at = if first {
            now
        } else {
            Millis(now.0 + i64::from(self.settings.target_wait_hours) * 3_600_000)
        };
        if let Some(p) = core.view.pending.clone() {
            let _ = core.commit(
                now,
                &Event::TargetCanceled(TargetRef {
                    target_hash: p.hash,
                }),
            );
        }
        let fail = |_| Refusal {
            code: Some(Code::LedgerWriteFailed),
            reason: "ledger-write-failed",
        };
        core.commit(
            now,
            &Event::TargetProposed(TargetProposed {
                target,
                target_hash: hash.clone(),
                effective_at,
            }),
        )
        .map_err(fail)?;
        if first {
            core.commit(
                now,
                &Event::TargetEffective(TargetRef { target_hash: hash }),
            )
            .map_err(fail)?;
        }
        Ok(effective_at)
    }

    /// T2: a waiting change can be cancelled from the phone.
    pub fn cancel_pending_target(&self) -> Result<(), Refusal> {
        let now = self.clock.now();
        let mut core = self.core.lock().unwrap();
        let Some(p) = core.view.pending.clone() else {
            return refuse(None, "nothing-pending");
        };
        core.commit(
            now,
            &Event::TargetCanceled(TargetRef {
                target_hash: p.hash,
            }),
        )
        .map(|_| ())
        .map_err(|_| Refusal {
            code: Some(Code::LedgerWriteFailed),
            reason: "ledger-write-failed",
        })
    }

    /// R5: accept the latest observation as the new baseline.
    pub fn ack_position(&self) -> Result<(), Refusal> {
        let now = self.clock.now();
        let mut core = self.core.lock().unwrap();
        let Some((hash, _, _)) = core.view.last_snapshot.clone() else {
            return refuse(None, "no-observation");
        };
        core.commit(
            now,
            &Event::PositionAck(PositionAck {
                snapshot_hash: Some(hash),
            }),
        )
        .map(|_| ())
        .map_err(|_| Refusal {
            code: Some(Code::LedgerWriteFailed),
            reason: "ledger-write-failed",
        })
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
    /// list (an order the broker no longer lists becomes `ABSENT`), then every halt that named it gets its `ORDER_ACK`.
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
            let (last, open, creation) = self.window_inputs(&core, now);
            (
                targets,
                core.view.orders.get(order_id).cloned(),
                crate::engine::order_window(last, open, creation, now),
            )
        };
        if targets.is_empty() {
            return refuse(None, "nothing-to-ack");
        }
        let Some(broker) = self.broker.read().unwrap().clone() else {
            return refuse(Some(Code::BrokerUnavailable), "no-broker");
        };
        let lists = broker
            .orders(&window.0, &window.1, &*self.clock)
            .map_err(|f| Refusal {
                code: Some(f.code()),
                reason: "read-failed",
            })?;
        let seen = lists.orders.iter().find(|b| b.order_id == order_id);
        let tracked = rebase(seen.map(|b| b.observed()).as_ref()).map_err(|_| Refusal {
            code: Some(Code::ReconcileMismatch),
            reason: "order-unreadable",
        })?;
        let mut core = self.core.lock().unwrap();
        let fail = |_| Refusal {
            code: Some(Code::LedgerWriteFailed),
            reason: "ledger-write-failed",
        };
        if rec.as_ref().is_none_or(|r| r.tracked != tracked) {
            // the symbol/side/quantity come from the broker's row, or from the ledger's when the broker no longer lists it
            let (symbol, side, qty) = match (seen, &rec) {
                (Some(b), _) => (b.symbol.clone(), b.side, b.qty),
                (None, Some(r)) => (r.symbol.clone(), r.side, r.qty),
                (None, None) => return refuse(None, "unknown-order"),
            };
            core.commit(
                now,
                &Event::OrderObserved(OrderObserved {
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
                }),
            )
            .map_err(fail)?;
        }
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
            core.commit(
                now,
                &Event::OrderAck(OrderAck {
                    order_id: order_id.to_string(),
                    code,
                    halt_seq: seq,
                }),
            )
            .map_err(fail)?;
        }
        Ok(())
    }

    /// H4/H5: lift a halt. Refuses before it touches the broker when the request itself cannot pass; then makes the one read
    /// and the new reconcile the conditions ask for, and commits `RESUME` only if every condition holds.
    pub fn resume(
        &self,
        codes: &[Code],
        confirm_single_issuer: bool,
    ) -> Result<CheckReport, Refusal> {
        let now = self.clock.now();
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
        core.commit(
            now,
            &Event::Resume(Resume {
                codes: codes.to_vec(),
            }),
        )
        .map_err(|_| Refusal {
            code: Some(Code::LedgerWriteFailed),
            reason: "ledger-write-failed",
        })?;
        Ok(report)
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
