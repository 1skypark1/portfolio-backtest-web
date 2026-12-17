//! Halt state folded from the ledger, and the resume rules (H1-H5, L8).

use crate::code::Code;
use crate::event::{Event, HaltBy};
use crate::time::Millis;
use std::collections::BTreeSet;

/// One `HALT` since the last `RESUME`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HaltRecord {
    pub seq: u64,
    pub at: Millis,
    pub codes: Vec<Code>,
    pub by: HaltBy,
    pub order_ids: Vec<String>,
}

/// The state H1 computes from the ledger. Feed every event in order with [`HaltState::apply`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HaltState {
    pub halts: Vec<HaltRecord>,
    acks: BTreeSet<(String, u64)>,
    /// R5 failed and no `POSITION_ACK` followed.
    pub position_unexplained: bool,
}

impl HaltState {
    pub fn apply(&mut self, seq: u64, at: Millis, event: &Event) {
        match event {
            Event::Halt(h) => self.halts.push(HaltRecord {
                seq,
                at,
                codes: h.codes.clone(),
                by: h.by,
                order_ids: h.order_ids.clone().unwrap_or_default(),
            }),
            Event::Resume(_) => {
                self.halts.clear();
                self.acks.clear();
            }
            Event::OrderAck(a) => {
                self.acks.insert((a.order_id.clone(), a.halt_seq));
            }
            Event::PositionAck(_) => self.position_unexplained = false,
            // Only the owner's ack lifts it (R5): a later clean reconcile must not, because its baseline is the
            // observation that already contained the unexplained change.
            Event::Reconcile(r) if r.codes.contains(&Code::PositionUnexplained) => {
                self.position_unexplained = true
            }
            _ => {}
        }
    }

    /// H1: halted when a `HALT` follows the last `RESUME`. Survives a restart because it is folded from the ledger.
    pub fn is_halted(&self) -> bool {
        !self.halts.is_empty()
    }

    /// Distinct codes of all halts since the last resume, in first-seen order.
    pub fn codes(&self) -> Vec<Code> {
        let mut out = Vec::new();
        for h in &self.halts {
            for c in &h.codes {
                if !out.contains(c) {
                    out.push(*c);
                }
            }
        }
        out
    }

    pub fn last_halt(&self) -> Option<&HaltRecord> {
        self.halts.last()
    }

    /// Orders that need a per-order ack before a resume: `(orderId, haltSeq)` for every halt since the last resume
    /// (the owner's ack listing).
    pub fn pending_acks(&self) -> Vec<(String, u64)> {
        let mut out = Vec::new();
        for h in &self.halts {
            for o in &h.order_ids {
                if !self.acks.contains(&(o.clone(), h.seq)) {
                    out.push((o.clone(), h.seq));
                }
            }
        }
        out
    }

    /// The `haltSeq` values an ack of `order_id` covers. Empty means there is nothing to ack (refuse the request).
    pub fn ack_targets(&self, order_id: &str) -> Vec<u64> {
        self.pending_acks()
            .into_iter()
            .filter(|(o, _)| o == order_id)
            .map(|(_, s)| s)
            .collect()
    }
}

/// The halt to commit when a reconcile finds orders that break O9 or R3: `RECONCILE_MISMATCH` with the orders that need
/// their own ack before a resume.
pub fn mismatch_halt(findings: &[(String, crate::reconcile::Finding)]) -> Option<Event> {
    let mut ids: Vec<String> = findings.iter().map(|(id, _)| id.clone()).collect();
    ids.sort();
    ids.dedup();
    (!ids.is_empty()).then(|| {
        Event::Halt(crate::event::Halt {
            codes: vec![Code::ReconcileMismatch],
            by: HaltBy::System,
            order_ids: Some(ids),
        })
    })
}

/// What the gateway found when a resume request arrived.
#[derive(Clone, Debug, Default)]
pub struct ResumeChecks {
    /// The chain and the anchor verify (H4).
    pub chain_ok: bool,
    /// A new reconcile ran and is OK.
    pub reconcile_ok: bool,
    pub no_unknown_orders: bool,
    /// The single-issuer confirmation was given (H5).
    pub confirm_single_issuer: bool,
    /// One read succeeded after the halt, needed after `IP_NOT_ALLOWED`.
    pub read_succeeded: bool,
    /// The ledger write test passed, needed after `LEDGER_WRITE_FAILED`.
    pub write_test_ok: bool,
    /// The system clock agrees with the broker and the ledger, needed after `CLOCK_SKEW`.
    pub clock_ok: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResumeRefusal {
    NotHalted,
    /// The codes given must be exactly the codes accumulated since the last `RESUME`.
    CodesMismatch {
        missing: Vec<Code>,
        extra: Vec<Code>,
    },
    ChainNotVerified,
    ReconcileNotOk,
    UnknownOrders,
    UnackedOrders(Vec<(String, u64)>),
    NeedsSingleIssuerConfirmation,
    NeedsSuccessfulRead,
    NeedsWriteTest,
    NeedsClockCheck,
    /// The code is lifted by a new build or by a different procedure (ledger recovery).
    NotResumable(Code),
    /// A `RECONCILE_MISMATCH` or `UNKNOWN_ORDER` halt without the list of orders to ack cannot be lifted by an ack, so
    /// it is refused rather than passed through (L8, O10).
    HaltWithoutOrderList(Code),
}

/// H4/H5 and the per-code conditions of section 8.14. `Ok` means the gateway may commit `RESUME{codes}`.
pub fn resume_check(
    state: &HaltState,
    requested: &[Code],
    checks: &ResumeChecks,
) -> Result<(), ResumeRefusal> {
    if !state.is_halted() {
        return Err(ResumeRefusal::NotHalted);
    }
    let have: BTreeSet<Code> = state.codes().into_iter().collect();
    let want: BTreeSet<Code> = requested.iter().copied().collect();
    if have != want {
        return Err(ResumeRefusal::CodesMismatch {
            missing: have.difference(&want).copied().collect(),
            extra: want.difference(&have).copied().collect(),
        });
    }
    if have.contains(&Code::LedgerChainBroken) {
        return Err(ResumeRefusal::NotResumable(Code::LedgerChainBroken));
    }
    if have.contains(&Code::LedgerAnchorMismatch) {
        return Err(ResumeRefusal::NotResumable(Code::LedgerAnchorMismatch));
    }
    for h in &state.halts {
        for c in [Code::ReconcileMismatch, Code::UnknownOrder] {
            if h.codes.contains(&c) && h.order_ids.is_empty() {
                return Err(ResumeRefusal::HaltWithoutOrderList(c));
            }
        }
    }
    if !checks.chain_ok {
        return Err(ResumeRefusal::ChainNotVerified);
    }
    if !checks.reconcile_ok {
        return Err(ResumeRefusal::ReconcileNotOk);
    }
    if !checks.no_unknown_orders {
        return Err(ResumeRefusal::UnknownOrders);
    }
    let pending = state.pending_acks();
    if !pending.is_empty() {
        return Err(ResumeRefusal::UnackedOrders(pending));
    }
    if have.contains(&Code::AuthInvalid) && !checks.confirm_single_issuer {
        return Err(ResumeRefusal::NeedsSingleIssuerConfirmation);
    }
    if have.contains(&Code::IpNotAllowed) && !checks.read_succeeded {
        return Err(ResumeRefusal::NeedsSuccessfulRead);
    }
    if have.contains(&Code::LedgerWriteFailed) && !checks.write_test_ok {
        return Err(ResumeRefusal::NeedsWriteTest);
    }
    if have.contains(&Code::ClockSkew) && !checks.clock_ok {
        return Err(ResumeRefusal::NeedsClockCheck);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::{Halt, OrderAck, PositionAck, ReconcileEvent, Resume};
    use crate::money::Decimal;

    fn halt(codes: &[Code], ids: Option<&[&str]>) -> Event {
        Event::Halt(Halt {
            codes: codes.to_vec(),
            by: HaltBy::System,
            order_ids: ids.map(|v| v.iter().map(|s| s.to_string()).collect()),
        })
    }

    fn all_ok() -> ResumeChecks {
        ResumeChecks {
            chain_ok: true,
            reconcile_ok: true,
            no_unknown_orders: true,
            confirm_single_issuer: true,
            read_succeeded: true,
            write_test_ok: true,
            clock_ok: true,
        }
    }

    fn fold(events: &[Event]) -> HaltState {
        let mut s = HaltState::default();
        for (i, e) in events.iter().enumerate() {
            s.apply(i as u64 + 1, Millis(i as i64), e);
        }
        s
    }

    #[test]
    fn halted_until_resume_and_across_replays() {
        let ev = vec![halt(&[Code::OwnerHalt], None)];
        assert!(fold(&ev).is_halted());
        let mut ev2 = ev.clone();
        ev2.push(Event::Resume(Resume {
            codes: vec![Code::OwnerHalt],
        }));
        assert!(!fold(&ev2).is_halted());
        ev2.push(halt(&[Code::ClockSkew], None));
        assert!(fold(&ev2).is_halted());
        assert_eq!(fold(&ev2).codes(), vec![Code::ClockSkew]);
    }

    #[test]
    fn codes_must_match_exactly() {
        let s = fold(&[
            halt(&[Code::OwnerHalt], None),
            halt(&[Code::ClockSkew, Code::OwnerHalt], None),
        ]);
        assert_eq!(s.codes(), vec![Code::OwnerHalt, Code::ClockSkew]);
        assert_eq!(
            resume_check(&s, &[Code::OwnerHalt], &all_ok()),
            Err(ResumeRefusal::CodesMismatch {
                missing: vec![Code::ClockSkew],
                extra: vec![]
            })
        );
        assert_eq!(
            resume_check(
                &s,
                &[Code::OwnerHalt, Code::ClockSkew, Code::AuthInvalid],
                &all_ok()
            ),
            Err(ResumeRefusal::CodesMismatch {
                missing: vec![],
                extra: vec![Code::AuthInvalid]
            })
        );
        assert_eq!(
            resume_check(&s, &[Code::ClockSkew, Code::OwnerHalt], &all_ok()),
            Ok(())
        );
        assert_eq!(
            resume_check(&HaltState::default(), &[], &all_ok()),
            Err(ResumeRefusal::NotHalted)
        );
    }

    #[test]
    fn l8_per_order_acks_gate_resume() {
        let mut ev = vec![halt(&[Code::UnknownOrder], Some(&["A", "B"]))];
        let s = fold(&ev);
        assert_eq!(
            s.pending_acks(),
            vec![("A".to_string(), 1), ("B".to_string(), 1)]
        );
        assert_eq!(
            resume_check(&s, &[Code::UnknownOrder], &all_ok()),
            Err(ResumeRefusal::UnackedOrders(vec![
                ("A".into(), 1),
                ("B".into(), 1)
            ]))
        );
        assert_eq!(s.ack_targets("A"), vec![1]);
        assert!(s.ack_targets("Z").is_empty());
        ev.push(Event::OrderAck(OrderAck {
            order_id: "A".into(),
            code: Code::UnknownOrder,
            halt_seq: 1,
        }));
        let s = fold(&ev);
        assert_eq!(
            resume_check(&s, &[Code::UnknownOrder], &all_ok()),
            Err(ResumeRefusal::UnackedOrders(vec![("B".into(), 1)]))
        );
        // an ack for another halt's seq does not count
        ev.push(Event::OrderAck(OrderAck {
            order_id: "B".into(),
            code: Code::UnknownOrder,
            halt_seq: 99,
        }));
        assert!(resume_check(&fold(&ev), &[Code::UnknownOrder], &all_ok()).is_err());
        ev.push(Event::OrderAck(OrderAck {
            order_id: "B".into(),
            code: Code::UnknownOrder,
            halt_seq: 1,
        }));
        assert_eq!(
            resume_check(&fold(&ev), &[Code::UnknownOrder], &all_ok()),
            Ok(())
        );
    }

    #[test]
    fn per_code_conditions() {
        let mk = |c: Code| fold(&[halt(&[c], None)]);
        let mut c = all_ok();
        c.confirm_single_issuer = false;
        assert_eq!(
            resume_check(&mk(Code::AuthInvalid), &[Code::AuthInvalid], &c),
            Err(ResumeRefusal::NeedsSingleIssuerConfirmation)
        );
        c = all_ok();
        c.read_succeeded = false;
        assert_eq!(
            resume_check(&mk(Code::IpNotAllowed), &[Code::IpNotAllowed], &c),
            Err(ResumeRefusal::NeedsSuccessfulRead)
        );
        c = all_ok();
        c.write_test_ok = false;
        assert_eq!(
            resume_check(&mk(Code::LedgerWriteFailed), &[Code::LedgerWriteFailed], &c),
            Err(ResumeRefusal::NeedsWriteTest)
        );
        c = all_ok();
        c.clock_ok = false;
        assert_eq!(
            resume_check(&mk(Code::ClockSkew), &[Code::ClockSkew], &c),
            Err(ResumeRefusal::NeedsClockCheck)
        );
        c = all_ok();
        c.reconcile_ok = false;
        assert_eq!(
            resume_check(&mk(Code::OwnerHalt), &[Code::OwnerHalt], &c),
            Err(ResumeRefusal::ReconcileNotOk)
        );
        c = all_ok();
        c.chain_ok = false;
        assert_eq!(
            resume_check(&mk(Code::OwnerHalt), &[Code::OwnerHalt], &c),
            Err(ResumeRefusal::ChainNotVerified)
        );
        c = all_ok();
        c.no_unknown_orders = false;
        assert_eq!(
            resume_check(&mk(Code::OwnerHalt), &[Code::OwnerHalt], &c),
            Err(ResumeRefusal::UnknownOrders)
        );
        // a broken chain is not resumed at all; the ledger is recovered instead
        assert_eq!(
            resume_check(
                &mk(Code::LedgerChainBroken),
                &[Code::LedgerChainBroken],
                &all_ok()
            ),
            Err(ResumeRefusal::NotResumable(Code::LedgerChainBroken))
        );
    }

    #[test]
    fn mismatch_halts_need_an_order_list() {
        use crate::order::Mismatch;
        use crate::reconcile::Finding;
        let ev = mismatch_halt(&[
            ("B".into(), Finding::Missing),
            ("A".into(), Finding::Illegal(Mismatch::FilledDecreased)),
            ("A".into(), Finding::Missing),
        ])
        .unwrap();
        let Event::Halt(h) = &ev else { panic!() };
        assert_eq!(
            (h.codes.clone(), h.order_ids.clone()),
            (
                vec![Code::ReconcileMismatch],
                Some(vec!["A".to_string(), "B".to_string()])
            )
        );
        assert!(mismatch_halt(&[]).is_none());
        assert_eq!(
            resume_check(
                &fold(&[halt(&[Code::ReconcileMismatch], None)]),
                &[Code::ReconcileMismatch],
                &all_ok()
            ),
            Err(ResumeRefusal::HaltWithoutOrderList(Code::ReconcileMismatch))
        );
        assert_eq!(
            resume_check(
                &fold(&[halt(&[Code::UnknownOrder], Some(&[]))]),
                &[Code::UnknownOrder],
                &all_ok()
            ),
            Err(ResumeRefusal::HaltWithoutOrderList(Code::UnknownOrder))
        );
    }

    #[test]
    fn position_ack_clears_the_block() {
        let rec = |codes: Vec<Code>| {
            Event::Reconcile(ReconcileEvent {
                snapshot_hash: "aa".repeat(32),
                ok: codes.is_empty(),
                codes,
                positions: vec![],
                cash_delta_usd: Decimal::ZERO,
                unrecorded_fills: std::collections::BTreeMap::new(),
            })
        };
        let s = fold(&[rec(vec![Code::PositionUnexplained])]);
        assert!(s.position_unexplained && !s.is_halted());
        let s = fold(&[
            rec(vec![Code::PositionUnexplained]),
            Event::PositionAck(PositionAck {
                snapshot_hash: None,
            }),
        ]);
        assert!(!s.position_unexplained);
        let s = fold(&[rec(vec![Code::PositionUnexplained]), rec(vec![])]);
        assert!(s.position_unexplained, "a clean reconcile does not lift it");
        let s = fold(&[
            rec(vec![Code::PositionUnexplained]),
            rec(vec![]),
            Event::PositionAck(PositionAck {
                snapshot_hash: None,
            }),
        ]);
        assert!(!s.position_unexplained);
    }
}
