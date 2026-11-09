//! Plan states (P11) and the skip memory (P12).

use crate::code::Stage;
use crate::plan::Reason;
use crate::time::{Millis, TradingDate};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum PlanState {
    Proposed,
    Approved,
    Executing,
    Done,
    Halted,
    Skipped,
    Expired,
    Superseded,
    Void,
}

impl PlanState {
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            PlanState::Done
                | PlanState::Halted
                | PlanState::Skipped
                | PlanState::Expired
                | PlanState::Superseded
                | PlanState::Void
        )
    }

    /// `APPROVED`, `HALTED` and `VOID` exist only from M7. `EXECUTING` is M6 too: a manual plan whose every leg is bound
    /// (P13).
    pub fn stage(self) -> Stage {
        match self {
            PlanState::Approved | PlanState::Halted | PlanState::Void => Stage::M7,
            _ => Stage::M6,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BadTransition {
    pub from: PlanState,
    pub to: PlanState,
}

/// Whether `from → to` is allowed in `stage`.
///
/// The transition table of section 8.5 P11. M6: `PROPOSED` ends in `DONE`, `SKIPPED`, `EXPIRED` or `SUPERSEDED`, or becomes
/// `EXECUTING` once every leg is bound (P13); `EXECUTING` ends in `DONE` or `EXPIRED`. M7 keeps those and adds `PROPOSED →
/// APPROVED → EXECUTING → DONE | HALTED`, `APPROVED → VOID`. An approved plan past `cutoffAt` is voided by the A5 check, not
/// expired.
pub fn allowed(from: PlanState, to: PlanState, stage: Stage) -> bool {
    use PlanState::*;
    let m6 = matches!(
        (from, to),
        (Proposed, Executing | Done | Skipped | Expired | Superseded) | (Executing, Done | Expired)
    );
    let m7 = matches!(
        (from, to),
        (Proposed, Approved) | (Approved, Executing | Void) | (Executing, Done | Halted)
    );
    match stage {
        Stage::M6 => m6,
        Stage::M7 => m6 || m7,
    }
}

pub fn transition(
    from: PlanState,
    to: PlanState,
    stage: Stage,
) -> Result<PlanState, BadTransition> {
    if allowed(from, to, stage) {
        Ok(to)
    } else {
        Err(BadTransition { from, to })
    }
}

/// A `PROPOSED` plan expires once `cutoffAt` has passed (the caller has already settled a plan whose every leg is bound). The
/// cutoff is when the legs must be bound, not the end of a plan's life: an `EXECUTING` plan ends with its bound orders (P13).
pub fn expired_at(state: PlanState, cutoff_at: Millis, now: Millis) -> bool {
    state == PlanState::Proposed && now >= cutoff_at
}

/// A plan as listed for the supersede rule.
#[derive(Clone, Debug)]
pub struct ListedPlan {
    pub plan_id: String,
    pub state: PlanState,
    pub reason: Reason,
}

/// P11: a new plan supersedes the earlier `PROPOSED` plans of the same reason.
pub fn superseded_by(new_reason: Reason, existing: &[ListedPlan]) -> Vec<String> {
    existing
        .iter()
        .filter(|p| p.state == PlanState::Proposed && p.reason == new_reason)
        .map(|p| p.plan_id.clone())
        .collect()
}

/// What the owner skipped (P12).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SkipMemory {
    pub reason: Reason,
    /// The symbols outside their band when the plan was made.
    pub breached: BTreeSet<String>,
    pub trading_date: TradingDate,
}

/// P12: a plan with the same reason and the same set of breached symbols as a skipped one is not announced again and
/// shows as "건너뜀". A changed set announces again; so does a calendar rebalance on a later day.
pub fn should_announce(
    skipped: Option<&SkipMemory>,
    reason: Reason,
    breached: &BTreeSet<String>,
    today: TradingDate,
) -> bool {
    match skipped {
        None => true,
        Some(s) => {
            if s.reason != reason || &s.breached != breached {
                return true;
            }
            reason == Reason::Calendar && today != s.trading_date
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [PlanState; 9] = [
        PlanState::Proposed,
        PlanState::Approved,
        PlanState::Executing,
        PlanState::Done,
        PlanState::Halted,
        PlanState::Skipped,
        PlanState::Expired,
        PlanState::Superseded,
        PlanState::Void,
    ];

    /// The M6 edges of the P11 transition table, and nothing else.
    #[test]
    fn m6_graph() {
        use PlanState::*;
        let mut edges = Vec::new();
        for from in ALL {
            for to in ALL {
                if allowed(from, to, Stage::M6) {
                    edges.push((from, to));
                }
            }
        }
        assert_eq!(
            edges,
            [
                (Proposed, Executing),
                (Proposed, Done),
                (Proposed, Skipped),
                (Proposed, Expired),
                (Proposed, Superseded),
                (Executing, Done),
                (Executing, Expired),
            ]
        );
        // a bound plan that is executing is neither skipped nor replaced, and an expired one never completes
        assert!(!allowed(Executing, Skipped, Stage::M6));
        assert!(!allowed(Executing, Superseded, Stage::M6));
        assert!(!allowed(Executing, Proposed, Stage::M6));
        assert!(!allowed(Expired, Done, Stage::M6));
        assert_eq!(
            transition(Expired, Done, Stage::M6),
            Err(BadTransition {
                from: Expired,
                to: Done
            })
        );
    }

    #[test]
    fn m7_adds_approval_path_and_terminal_states_stay_terminal() {
        assert!(allowed(PlanState::Proposed, PlanState::Approved, Stage::M7));
        assert!(allowed(
            PlanState::Approved,
            PlanState::Executing,
            Stage::M7
        ));
        assert!(allowed(PlanState::Approved, PlanState::Void, Stage::M7));
        assert!(allowed(PlanState::Executing, PlanState::Halted, Stage::M7));
        // M7 keeps the M6 edges (the manual path)
        assert!(allowed(PlanState::Executing, PlanState::Expired, Stage::M7));
        assert!(!allowed(
            PlanState::Proposed,
            PlanState::Approved,
            Stage::M6
        ));
        for from in ALL.into_iter().filter(|s| s.is_terminal()) {
            assert!(
                ALL.iter().all(|t| !allowed(from, *t, Stage::M7)),
                "{from:?}"
            );
        }
        assert_eq!(
            transition(PlanState::Done, PlanState::Proposed, Stage::M7),
            Err(BadTransition {
                from: PlanState::Done,
                to: PlanState::Proposed
            })
        );
    }

    #[test]
    fn cutoff_expires_proposed_plans_only() {
        let c = Millis(1000);
        assert!(!expired_at(PlanState::Proposed, c, Millis(999)));
        assert!(expired_at(PlanState::Proposed, c, Millis(1000)));
        assert!(!expired_at(PlanState::Skipped, c, Millis(5000)));
        // an executing plan is past the cutoff while it waits for the close; it ends with its orders
        assert!(!expired_at(PlanState::Executing, c, Millis(1000)));
        assert!(!expired_at(PlanState::Executing, c, Millis(5000)));
    }

    #[test]
    fn supersedes_same_reason_only() {
        let ps = vec![
            ListedPlan {
                plan_id: "A".into(),
                state: PlanState::Proposed,
                reason: Reason::Band,
            },
            ListedPlan {
                plan_id: "B".into(),
                state: PlanState::Proposed,
                reason: Reason::Calendar,
            },
            ListedPlan {
                plan_id: "C".into(),
                state: PlanState::Skipped,
                reason: Reason::Band,
            },
        ];
        assert_eq!(superseded_by(Reason::Band, &ps), vec!["A".to_string()]);
    }

    #[test]
    fn skip_memory_suppresses_repeats() {
        let day1 = TradingDate::parse("2000-01-03").unwrap();
        let day2 = TradingDate::parse("2000-01-04").unwrap();
        let set = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<BTreeSet<_>>();
        let skip = SkipMemory {
            reason: Reason::Band,
            breached: set(&["AAA"]),
            trading_date: day1,
        };
        assert!(!should_announce(
            Some(&skip),
            Reason::Band,
            &set(&["AAA"]),
            day2
        ));
        assert!(should_announce(
            Some(&skip),
            Reason::Band,
            &set(&["AAA", "BBB"]),
            day2
        ));
        assert!(should_announce(
            Some(&skip),
            Reason::Calendar,
            &set(&["AAA"]),
            day2
        ));
        assert!(should_announce(None, Reason::Band, &set(&["AAA"]), day1));
        let cal = SkipMemory {
            reason: Reason::Calendar,
            breached: set(&[]),
            trading_date: day1,
        };
        assert!(!should_announce(
            Some(&cal),
            Reason::Calendar,
            &set(&[]),
            day1
        ));
        assert!(should_announce(
            Some(&cal),
            Reason::Calendar,
            &set(&[]),
            day2
        ));
    }
}
