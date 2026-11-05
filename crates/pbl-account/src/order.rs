//! Order states and the transitions the broker's lists cause (section 8.7: O9, O10, observation rows).
//!
//! Transitions caused by sending (`INTENDED`, `UNKNOWN`, `REJECTED`) belong to M7; this module only holds the states and
//! the observation side, which M6 needs for orders it did not send.

use crate::code::Code;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OrderState {
    Intended,
    Accepted,
    Partial,
    Unknown,
    Filled,
    ClosedPartial,
    ClosedUnfilled,
    Rejected,
    Absent,
}

impl OrderState {
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            OrderState::Filled
                | OrderState::ClosedPartial
                | OrderState::ClosedUnfilled
                | OrderState::Rejected
                | OrderState::Absent
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    Ours,
    Manual,
    External,
}

/// Which broker list an order was read from. Whether an order is closed is decided by the list, not by its status
/// string (A8: `PARTIAL_FILLED` can be on either).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ListKind {
    Open,
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Observed {
    pub list: ListKind,
    pub qty: u64,
    pub filled_qty: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tracked {
    pub state: OrderState,
    pub filled_qty: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mismatch {
    /// Filled quantity went down (O9).
    FilledDecreased,
    /// A final state changed (O9).
    TerminalChanged,
    /// The ledger state cannot be moved by an observation.
    NotObservable,
    /// Quantity zero or filled above quantity.
    Invalid,
}

impl Mismatch {
    pub fn code(self) -> Code {
        Code::ReconcileMismatch
    }
}

/// The state an observation shows by itself (the "관측" rows of the table).
pub fn observed_state(o: &Observed) -> Result<OrderState, Mismatch> {
    if o.qty == 0 || o.filled_qty > o.qty {
        return Err(Mismatch::Invalid);
    }
    Ok(if o.filled_qty == o.qty {
        OrderState::Filled
    } else {
        match (o.list, o.filled_qty) {
            (ListKind::Open, 0) => OrderState::Accepted,
            (ListKind::Open, _) => OrderState::Partial,
            (ListKind::Closed, 0) => OrderState::ClosedUnfilled,
            (ListKind::Closed, _) => OrderState::ClosedPartial,
        }
    })
}

/// Applies one observation to the ledger's view of an order. `prev` is `None` for a manual or external order seen for the
/// first time, which enters at the observed state without passing `INTENDED`/`UNKNOWN`/`ABSENT`.
pub fn apply_observation(prev: Option<Tracked>, obs: &Observed) -> Result<Tracked, Mismatch> {
    let state = observed_state(obs)?;
    let new = Tracked {
        state,
        filled_qty: obs.filled_qty,
    };
    let Some(p) = prev else { return Ok(new) };
    match p.state {
        // `UNKNOWN` met exactly one broker order (U3): it takes the observed state.
        OrderState::Unknown => Ok(new),
        OrderState::Accepted | OrderState::Partial => {
            if obs.filled_qty < p.filled_qty {
                return Err(Mismatch::FilledDecreased);
            }
            Ok(new)
        }
        OrderState::Filled | OrderState::ClosedPartial | OrderState::ClosedUnfilled => {
            if obs.filled_qty < p.filled_qty {
                return Err(Mismatch::FilledDecreased);
            }
            if new == p {
                Ok(p)
            } else {
                Err(Mismatch::TerminalChanged)
            }
        }
        OrderState::Intended | OrderState::Rejected | OrderState::Absent => {
            Err(Mismatch::NotObservable)
        }
    }
}

/// O10: after the owner accepts a mismatch, the broker's current view is the new baseline; an order the broker no longer
/// lists becomes `ABSENT` with nothing filled.
pub fn rebase(obs: Option<&Observed>) -> Result<Tracked, Mismatch> {
    match obs {
        Some(o) => Ok(Tracked {
            state: observed_state(o)?,
            filled_qty: o.filled_qty,
        }),
        None => Ok(Tracked {
            state: OrderState::Absent,
            filled_qty: 0,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn ob(list: ListKind, qty: u64, filled: u64) -> Observed {
        Observed {
            list,
            qty,
            filled_qty: filled,
        }
    }
    fn tr(state: OrderState, filled: u64) -> Option<Tracked> {
        Some(Tracked {
            state,
            filled_qty: filled,
        })
    }

    #[test]
    fn observation_rows() {
        use ListKind::*;
        use OrderState::*;
        assert_eq!(observed_state(&ob(Open, 10, 0)), Ok(Accepted));
        assert_eq!(observed_state(&ob(Open, 10, 4)), Ok(Partial));
        assert_eq!(observed_state(&ob(Open, 10, 10)), Ok(Filled));
        assert_eq!(observed_state(&ob(Closed, 10, 10)), Ok(Filled));
        assert_eq!(observed_state(&ob(Closed, 10, 4)), Ok(ClosedPartial));
        assert_eq!(observed_state(&ob(Closed, 10, 0)), Ok(ClosedUnfilled));
        assert_eq!(observed_state(&ob(Open, 0, 0)), Err(Mismatch::Invalid));
        assert_eq!(observed_state(&ob(Open, 5, 6)), Err(Mismatch::Invalid));
    }

    #[test]
    fn forward_moves_are_accepted() {
        use ListKind::*;
        use OrderState::*;
        assert_eq!(
            apply_observation(tr(Accepted, 0), &ob(Open, 10, 3))
                .unwrap()
                .state,
            Partial
        );
        assert_eq!(
            apply_observation(tr(Partial, 3), &ob(Open, 10, 3))
                .unwrap()
                .state,
            Partial
        );
        assert_eq!(
            apply_observation(tr(Partial, 3), &ob(Closed, 10, 3))
                .unwrap()
                .state,
            ClosedPartial
        );
        assert_eq!(
            apply_observation(tr(Accepted, 0), &ob(Closed, 10, 0))
                .unwrap()
                .state,
            ClosedUnfilled
        );
        assert_eq!(
            apply_observation(tr(Accepted, 0), &ob(Open, 10, 10))
                .unwrap()
                .state,
            Filled
        );
        assert_eq!(
            apply_observation(None, &ob(Closed, 10, 10)).unwrap().state,
            Filled
        );
        assert_eq!(
            apply_observation(tr(Unknown, 0), &ob(Open, 10, 0))
                .unwrap()
                .state,
            Accepted
        );
    }

    #[test]
    fn backward_moves_are_mismatches() {
        use ListKind::*;
        use OrderState::*;
        assert_eq!(
            apply_observation(tr(Partial, 4), &ob(Open, 10, 3)),
            Err(Mismatch::FilledDecreased)
        );
        assert_eq!(
            apply_observation(tr(Filled, 10), &ob(Open, 10, 9)),
            Err(Mismatch::FilledDecreased)
        );
        assert_eq!(
            apply_observation(tr(Filled, 10), &ob(Closed, 10, 10))
                .unwrap()
                .state,
            Filled
        );
        assert_eq!(
            apply_observation(tr(ClosedUnfilled, 0), &ob(Open, 10, 0)),
            Err(Mismatch::TerminalChanged)
        );
        assert_eq!(
            apply_observation(tr(ClosedPartial, 4), &ob(Closed, 10, 6)),
            Err(Mismatch::TerminalChanged)
        );
        assert_eq!(
            apply_observation(tr(Absent, 0), &ob(Open, 10, 0)),
            Err(Mismatch::NotObservable)
        );
        assert_eq!(
            apply_observation(tr(Intended, 0), &ob(Open, 10, 0)),
            Err(Mismatch::NotObservable)
        );
    }

    #[test]
    fn o10_rebase() {
        let o = ob(ListKind::Closed, 10, 2);
        assert_eq!(
            rebase(Some(&o)),
            Ok(Tracked {
                state: OrderState::ClosedPartial,
                filled_qty: 2
            })
        );
        assert_eq!(
            rebase(None),
            Ok(Tracked {
                state: OrderState::Absent,
                filled_qty: 0
            })
        );
        // A later observation follows O9 from the new baseline, so the same shortfall does not trip again.
        let base = rebase(Some(&o)).unwrap();
        assert!(apply_observation(Some(base), &o).is_ok());
    }

    proptest! {
        /// O9: along any sequence of observations the filled quantity never decreases and a final state never changes
        /// without an error.
        #[test]
        fn observations_are_monotonic(steps in prop::collection::vec((any::<bool>(), 0u64..=10), 1..12)) {
            let mut cur: Option<Tracked> = None;
            for (closed, filled) in steps {
                let o = ob(if closed { ListKind::Closed } else { ListKind::Open }, 10, filled);
                match apply_observation(cur, &o) {
                    Ok(next) => {
                        if let Some(c) = cur {
                            prop_assert!(next.filled_qty >= c.filled_qty);
                            if c.state.is_terminal() { prop_assert_eq!(next, c); }
                        }
                        cur = Some(next);
                    }
                    Err(e) => {
                        let c = cur.expect("first observation cannot fail for a valid order");
                        prop_assert!(filled < c.filled_qty || c.state.is_terminal(), "{e:?}");
                    }
                }
            }
        }
    }
}
