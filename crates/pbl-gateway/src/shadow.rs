//! The shadow run (decision D5 and its supplement): report and replay.
//!
//! The run is counted from the ledger's first `RECONCILE{ok=true}` (if the first reconcile stopped, from the `RESUME` after
//! it; the first reconcile's `UNKNOWN_ORDER` is the install procedure, not an error). Everything here is a function of the
//! ledger, so a restart or a different process gives the same report.
//!
//! *Replay* re-runs the planner on what the ledger recorded and compares plan hashes (P1). The ledger keeps no calendar
//! facts, so which rule-day reason a check used is not recorded; a recorded `planHash` must be reproduced by one of the
//! reasons the target's rule allows, and the forced test plan by the `calendar` reason.

use crate::core::Core;
use crate::nytime::{self, day_number, weekday};
use crate::view::{CheckRec, LedgerView};
use pbl_account::admin::{CodeCount, ShadowReportRedacted};
use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_account::plan::{GateContext, Outcome, PlanInput, Reason, make_plan};
use pbl_account::time::{Millis, TradingDate};
use std::collections::{BTreeMap, BTreeSet};

/// A day counts as checked when one check that day read the broker to the end during the regular session: none of these codes.
const INCOMPLETE: [Code; 4] = [
    Code::RateLimited,
    Code::BrokerUnavailable,
    Code::UnclassifiedResponse,
    Code::SnapshotInconsistent,
];

pub struct Replay {
    pub plans_checked: u32,
    pub diffs: u32,
}

fn try_reasons(rule: &pbl_account::target::Rule) -> Vec<Reason> {
    use pbl_account::target::Rule;
    match rule {
        Rule::None {} => vec![Reason::Contribution],
        Rule::Calendar { .. } | Rule::Interval { .. } => {
            vec![Reason::Calendar, Reason::Contribution]
        }
        Rule::Band { .. } | Rule::Composite { .. } => {
            vec![Reason::Band, Reason::Calendar, Reason::Contribution]
        }
    }
}

fn hash_of(view: &LedgerView, reason: Reason, snapshot_hash: &str) -> Option<String> {
    let (_, snap, _) = view.last_snapshot.as_ref()?;
    // the check's own snapshot is the latest one before it
    let _ = snapshot_hash;
    let target = view.effective_target()?;
    let cfg = view.config.as_ref()?;
    let ctx = GateContext {
        halt_codes: view.halt.codes(),
        unknown_orders: view.has_unknown_orders(),
        position_unexplained: view.halt.position_unexplained,
        last_reconcile: view.reconcile_mark(),
        open_orders_reread: Some(snap.open_orders.clone()),
    };
    let mut id = || "replay".to_string();
    match make_plan(
        &PlanInput {
            target,
            snapshot: snap,
            config: cfg,
            reason,
            contribution_usd: None,
            now: snap.taken_at,
            context: &ctx,
        },
        &mut id,
    ) {
        Ok(Outcome::Plans { plans, .. }) => plans.first().map(|p| p.plan_hash.clone()),
        _ => None,
    }
}

/// Walks the whole ledger again and re-derives every recorded plan hash. Holds the core for the walk.
pub fn replay(core: &Core) -> Result<Replay, Code> {
    let mut view = LedgerView::default();
    let mut out = Replay {
        plans_checked: 0,
        diffs: 0,
    };
    let mut after = 0u64;
    loop {
        let batch = core.log_events(after, 500).map_err(|e| e.code())?;
        if batch.is_empty() {
            break;
        }
        for (seq, at, ev) in batch {
            match &ev {
                Event::PlanProposed(p) => {
                    out.plans_checked += 1;
                    let snap_ok = view
                        .snapshot_by_hash(&p.plan.snapshot_hash)
                        .is_some_and(|s| {
                            s.hash()
                                .is_ok_and(|h| canon::hex(&h) == p.plan.snapshot_hash)
                        });
                    let target_ok = view.targets.get(&p.plan.target_hash).is_some_and(|t| {
                        t.hash().is_ok_and(|h| canon::hex(&h) == p.plan.target_hash)
                    });
                    if !p.plan.hash_matches() || !snap_ok || !target_ok {
                        out.diffs += 1;
                    }
                }
                Event::Check(c) if c.plan_hash.is_some() || c.forced_plan_hash.is_some() => {
                    out.plans_checked += 1;
                    let snapshot_hash = view
                        .last_snapshot
                        .as_ref()
                        .map(|(h, _, _)| h.clone())
                        .unwrap_or_default();
                    let mut ok = true;
                    if let Some(want) = &c.plan_hash {
                        let reasons = view
                            .effective_target()
                            .map(|t| try_reasons(&t.rule))
                            .unwrap_or_default();
                        ok &= reasons.into_iter().any(|r| {
                            hash_of(&view, r, &snapshot_hash).as_deref() == Some(want.as_str())
                        });
                    }
                    if let Some(want) = &c.forced_plan_hash {
                        ok &= hash_of(&view, Reason::Calendar, &snapshot_hash).as_deref()
                            == Some(want.as_str());
                    }
                    if !ok {
                        out.diffs += 1;
                    }
                }
                _ => {}
            }
            view.apply(seq, at, &ev);
            after = seq;
        }
    }
    Ok(out)
}

/// The instant the shadow period starts (D5 supplement), or `None` while it has not started.
pub fn shadow_start(v: &LedgerView) -> Option<Millis> {
    let first = v.reconciles.first()?;
    if first.ok {
        return Some(first.at);
    }
    // the first reconcile stopped: counting starts at the first RESUME after it
    v.resumes
        .iter()
        .find(|(seq, _)| *seq > first.seq)
        .map(|(_, at)| *at)
}

fn is_error_halt(codes: &[Code]) -> bool {
    codes.iter().any(|c| *c != Code::OwnerHalt)
}

pub struct Report {
    pub redacted: ShadowReportRedacted,
}

/// `now_unix_day_start` is not needed: days come from the ledger's own timestamps.
pub fn report(core: &Core, now: Millis, replay_diffs: Option<u32>) -> Report {
    let v = &core.view;
    let Some(since) = shadow_start(v) else {
        return Report {
            redacted: ShadowReportRedacted {
                since: now,
                checks_expected: 0,
                checks_done: 0,
                errors: 0,
                plans_made: 0,
                blocks: vec![],
                replay_diffs,
            },
        };
    };
    let since_day = nytime::ny_date(since);
    let today = nytime::ny_date(now);
    let in_window = |at: Millis| at >= since;

    // days: weekdays from the start through today, minus days the broker's calendar showed closed
    let first = day_number(since_day);
    let last = day_number(today);
    let mut done_days: BTreeSet<TradingDate> = BTreeSet::new();
    let mut blocks: BTreeMap<Code, u32> = BTreeMap::new();
    for c in v.checks.iter().filter(|c| in_window(c.at)) {
        count_blocks(c, &mut blocks);
        // a probe before the open or a look after the close reads the broker but does not plan: it does not make the day checked
        if c.open && !c.codes.iter().any(|x| INCOMPLETE.contains(x)) {
            done_days.insert(nytime::ny_date(c.at));
        }
    }
    let mut expected = 0u32;
    let mut done = 0u32;
    let mut missed = 0u32;
    for d in first..=last {
        if !(1..=5).contains(&weekday(d)) {
            continue;
        }
        let date = nytime::date_of_day(d);
        if v.day_closed.get(&date).copied().unwrap_or(false) {
            continue;
        }
        // today is not missed until it has a check; it is only expected once one happened or it is over
        let was_done = done_days.contains(&date);
        if d == last && !was_done {
            continue;
        }
        expected += 1;
        if was_done {
            done += 1;
        } else {
            missed += 1;
        }
    }
    // errors (D5): a halt other than the owner's, a missed check, a replay difference, a chain failure, an unclassified answer.
    // The first reconcile's halt before the period began is not counted because the period starts after it.
    let mut errors = missed;
    errors += replay_diffs.unwrap_or(0);
    for h in &v.halt_history {
        if in_window(h.at) && is_error_halt(&h.codes) {
            errors += 1;
        }
    }
    // an answer outside the classification (a read the broker answered strangely, a commission rate that cannot be used, a
    // calendar without neighbours) always ends up in the check's codes, so counting there counts each one once
    errors += v
        .checks
        .iter()
        .filter(|c| in_window(c.at) && c.codes.contains(&Code::UnclassifiedResponse))
        .count() as u32;
    let plans_made = v.plan_proposed_at.iter().filter(|a| in_window(**a)).count() as u32;
    let mut blocks: Vec<CodeCount> = blocks
        .into_iter()
        .map(|(code, count)| CodeCount { code, count })
        .collect();
    blocks.sort_by(|a, b| b.count.cmp(&a.count).then(a.code.cmp(&b.code)));
    Report {
        redacted: ShadowReportRedacted {
            since,
            checks_expected: expected,
            checks_done: done,
            errors,
            plans_made,
            blocks,
            replay_diffs,
        },
    }
}

fn count_blocks(c: &CheckRec, blocks: &mut BTreeMap<Code, u32>) {
    for code in &c.codes {
        *blocks.entry(*code).or_default() += 1;
    }
}
