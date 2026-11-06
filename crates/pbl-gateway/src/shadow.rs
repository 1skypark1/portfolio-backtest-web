//! The shadow run (decision D5 and its supplement): report and replay.
//!
//! The run is counted from the ledger's first `RECONCILE{ok=true}` (if the first reconcile stopped, from the `RESUME` after
//! it; the first reconcile's `UNKNOWN_ORDER` is the install procedure, not an error). Everything here is a function of the
//! ledger, so a restart or a different process gives the same report.
//!
//! *Replay* re-runs the planner on what the ledger recorded and compares plan hashes (P1). The ledger keeps no calendar
//! facts, so which rule-day reason a check used is not recorded; a recorded `planHash` must be reproduced by one of the
//! reasons the target's rule allows, and the forced test plan by the `calendar` reason.

use crate::broker::ReadFail;
use crate::core::Core;
use crate::nytime;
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
    // R8: a later fill row that changed more than it may add was not applied; the ledger and the fold disagree on it
    out.diffs += view.fill_conflicts;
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

/// One trading day of the broker's calendar: the regular session's open and close.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TradingDay {
    pub date: TradingDate,
    pub open: Millis,
    pub close: Millis,
}

/// The broker calendar's trading days from `from` to `to` (decision D5 supplement 2: the scheduled days are the broker's, not
/// the weekdays). `calendar` answers one date at a time as `market-calendar/US?date=` does; the walk follows
/// `nextBusinessDay`, so holidays and weekends fall out by themselves. A calendar that does not move forward, or that cannot
/// be read, is an error: an empty list would read as "no day was scheduled".
pub fn trading_days(
    calendar: &dyn Fn(&str) -> Result<pbl_toss::MarketCalendar, ReadFail>,
    from: TradingDate,
    to: TradingDate,
) -> Result<Vec<TradingDay>, ReadFail> {
    let bad = || ReadFail::Defer(Code::UnclassifiedResponse);
    let mut out = Vec::new();
    let mut query = from;
    let mut finished = false;
    // a shadow run is weeks; the cap only stops a calendar that loops, and reaching it is an error, not a short list
    for _ in 0..400 {
        let c = calendar(&query.to_string())?;
        let date = TradingDate::parse(&c.today.date).ok_or_else(bad)?;
        // The answer must be for the day asked, or, when that day has no session (a weekend, a holiday: the real broker's answer
        // is not known, toss-shape), for the next business day with the previous one before the day asked. A calendar that
        // ignores `date` and hands back today would skip days; it is told apart because its previous business day is not before
        // the day asked.
        if date != query {
            let prev = c
                .previous_business_day
                .as_ref()
                .and_then(|p| TradingDate::parse(&p.date));
            if date < query || prev.is_none_or(|p| p >= query) {
                return Err(bad());
            }
        }
        if date > to {
            finished = true;
            break;
        }
        if let Some(r) = &c.today.regular_market {
            let open = nytime::parse_rfc3339(&r.start_time).ok_or_else(bad)?;
            let close = nytime::parse_rfc3339(&r.end_time).ok_or_else(bad)?;
            if close <= open {
                return Err(bad());
            }
            out.push(TradingDay { date, open, close });
        }
        let next = c
            .next_business_day
            .as_ref()
            .and_then(|n| TradingDate::parse(&n.date))
            .ok_or_else(bad)?;
        if next <= date {
            return Err(bad());
        }
        if next > to {
            finished = true;
            break;
        }
        query = next;
    }
    if !finished {
        return Err(bad());
    }
    Ok(out)
}

/// The shadow report. `days` are the broker calendar's trading days from the start to today ([`trading_days`]); `replay_diffs`
/// is `None` when the replay could not run, which is an error and not a zero (DA3).
pub fn report(core: &Core, now: Millis, days: &[TradingDay], replay_diffs: Option<u32>) -> Report {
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
    let in_window = |at: Millis| at >= since;

    let mut done_days: BTreeSet<TradingDate> = BTreeSet::new();
    let mut blocks: BTreeMap<Code, u32> = BTreeMap::new();
    for c in v.checks.iter().filter(|c| in_window(c.at)) {
        count_blocks(c, &mut blocks);
        // a probe before the open or a look after the close reads the broker but does not plan: it does not make the day checked
        if c.open && !c.codes.iter().any(|x| INCOMPLETE.contains(x)) {
            done_days.insert(nytime::ny_date(c.at));
        }
    }
    // D5 supplement 2: the first day is the first trading day that opens after the start (an install on a Korean morning is an
    // evening in New York, after that day's close); a day is counted only once it has closed.
    let mut expected = 0u32;
    let mut done = 0u32;
    let mut missed = 0u32;
    for d in days.iter().filter(|d| d.open > since && d.close <= now) {
        expected += 1;
        if done_days.contains(&d.date) {
            done += 1;
        } else {
            missed += 1;
        }
    }
    // errors (D5): a halt other than the owner's, a missed check, a replay difference (or a replay that did not run), a chain
    // failure, an unclassified answer. The first reconcile's halt before the period began is not counted because the period
    // starts after it.
    let mut errors = missed;
    errors += replay_diffs.unwrap_or(1);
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
