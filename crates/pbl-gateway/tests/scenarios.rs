//! The read-side fake-server scenarios F1-F13 and F26-F27 (docs/m6/contract-8-draft.md section 4).

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_account::plan_state::PlanState;
use pbl_account::snapshot::Side;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::scenarios as sc;
use pbl_toss_fake::{CalendarRule, Clock, QuoteTime, Scenario, TimestampMode};

fn fixed() -> Scenario {
    Scenario::baseline_fixed(T0)
}

fn at_fixed(mut s: Scenario) -> Scenario {
    s.clock = Clock::Fixed(T0);
    s
}

async fn reconciled(scenario: Scenario) -> Harness {
    let h = start(scenario).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    h
}

fn open_plan(h: &Harness) -> pbl_account::plan::Plan {
    let core = h.gw.core.lock().unwrap();
    core.view
        .proposed_plans()
        .next()
        .expect("a proposed plan")
        .plan
        .clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn f1_ip_not_allowed_halts_once_and_reads_stop() {
    let h = start(at_fixed(sc::f01_ip_not_allowed())).await;
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.halted_by_check, vec![Code::IpNotAllowed]);
    assert_eq!(h.halt_codes(), vec![Code::IpNotAllowed]);
    assert_eq!(h.push.kinds(), vec![pbl_notify::Kind::Attention]);
    let seen = h.ctl.requests().len();
    // reads are stopped (H3): later checks send nothing and write no second halt
    for _ in 0..3 {
        h.advance(600_000);
        let r = h.check(CheckKind::Regular).await;
        assert!(r.skipped);
    }
    assert_eq!(h.ctl.requests().len(), seen);
    assert_eq!(h.count("HALT"), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn f2_a_revoked_token_halts_with_auth_invalid_and_is_never_reissued() {
    let h = reconciled(fixed()).await;
    assert_eq!(h.ctl.token_issues(), 1);
    sc::f02_stage(&h.ctl);
    h.advance(600_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.halted_by_check, vec![Code::AuthInvalid], "{:?}", r);
    assert_eq!(h.ctl.token_issues(), 1);
    h.advance(600_000);
    h.check(CheckKind::Regular).await;
    assert_eq!(h.ctl.token_issues(), 1, "no new token on a 401 (H5)");

    // resume needs the owner's single-issuer confirmation, then exactly one new token
    let refusal = h.gw.resume(&[Code::AuthInvalid], false).unwrap_err();
    assert_eq!(refusal.reason, "needs-single-issuer-confirmation");
    // the fake revoked every token it had issued; a fresh one works
    let gw = h.gw.clone();
    let res = tokio::task::spawn_blocking(move || gw.resume(&[Code::AuthInvalid], true))
        .await
        .unwrap();
    assert!(res.is_ok(), "{:?}", res.err());
    assert_eq!(h.ctl.token_issues(), 2);
    assert!(h.halt_codes().is_empty());
    assert_eq!(h.count("RESUME"), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn f4_a_rate_limited_read_is_a_deferral_not_a_halt() {
    let h = start(at_fixed(sc::f04_rate_limited(1, 1))).await;
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.codes, vec![Code::RateLimited]);
    assert!(h.halt_codes().is_empty());
    let check = h.events().into_iter().rev().find_map(|(_, _, e)| match e {
        Event::Check(c) => Some(c),
        _ => None,
    });
    assert_eq!(check.unwrap().codes, vec![Code::RateLimited]);
    // the next attempt reads normally
    let r = h.check(CheckKind::Regular).await;
    assert!(!r.codes.contains(&Code::RateLimited), "{:?}", r.codes);
}

#[tokio::test(flavor = "multi_thread")]
async fn f5_a_holiday_blocks_with_market_closed() {
    let h = start(at_fixed(sc::f05_holiday())).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    assert!(r.codes.contains(&Code::MarketClosed), "{:?}", r.codes);
    assert!(r.proposed.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn f5_an_early_close_moves_the_cutoff() {
    let h = reconciled(at_fixed(sc::f05_early_close())).await;
    h.advance(60_000);
    h.check(CheckKind::Regular).await;
    let core = h.gw.core.lock().unwrap();
    let (_, snap, _) = core.view.last_snapshot.clone().unwrap();
    // 13:00 New York (EST) is 18:00Z; the cutoff is an hour before
    let close = snap.session.close_at.unwrap();
    assert_eq!(
        close,
        pbl_gateway::nytime::parse_rfc3339("2026-11-04T18:00:00.000Z").unwrap()
    );
    assert_eq!(snap.session.cutoff_at.unwrap().0, close.0 - 60 * 60_000);
}

#[tokio::test(flavor = "multi_thread")]
async fn f5_after_the_close_nothing_is_planned() {
    // 22:00 UTC is 17:00 in New York, an hour after the close
    let t = T0 + 6 * 3_600_000;
    let mut s = Scenario::baseline_fixed(t);
    s = s.with_calendar(CalendarRule::Standard);
    let h = start_at(s, t).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.codes.contains(&Code::MarketClosed) || r.codes.contains(&Code::PastCutoff),
        "{:?}",
        r.codes
    );
    assert!(r.proposed.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn f6_an_old_or_undated_quote_blocks_the_plan() {
    for scenario in [
        sc::f06_stale_quote(300),
        sc::f06_quote_time_null(),
        sc::f06_quote_time_absent(),
    ] {
        let h = start(at_fixed(scenario)).await;
        h.gw.propose_target(target_3()).unwrap();
        h.past_first_reconcile_grace();
        let r = h.check(CheckKind::Regular).await;
        assert!(r.codes.contains(&Code::StaleQuote), "{:?}", r.codes);
        assert!(r.proposed.is_empty());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn f7_holdings_that_change_while_reading_make_the_observation_unusable() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    sc::f07_stage(&h.ctl);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.codes.contains(&Code::SnapshotInconsistent),
        "{:?}",
        r.codes
    );
    assert_eq!(
        h.count("SNAPSHOT"),
        0,
        "an observation that disagrees with itself is not recorded"
    );
    assert_eq!(h.count("RECONCILE"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn f7_open_orders_that_change_between_reads_block_the_plan() {
    let h = reconciled(fixed()).await;
    h.advance(60_000);
    sc::f07_open_orders_change_stage(&h.ctl, "SPY");
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.codes.contains(&Code::SnapshotInconsistent) || r.codes.contains(&Code::OpenOrdersPresent),
        "{:?}",
        r.codes
    );
    assert!(r.proposed.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn f8_a_manual_order_matching_a_leg_is_bound_and_the_plan_completes() {
    let h = reconciled(fixed()).await;
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 1);
    let plan = open_plan(&h);
    let leg = &plan.legs[0];
    let side = if leg.side == Side::Buy { "BUY" } else { "SELL" };
    let id = sc::f08_inject_leg(
        &h.ctl,
        &leg.symbol,
        side,
        leg.qty as i64,
        &leg.limit_price_usd.to_string(),
    );
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    assert_eq!(h.count("MANUAL_MATCHED"), 1);
    assert_eq!(h.count("EXTERNAL_ORDER"), 0);
    {
        let core = h.gw.core.lock().unwrap();
        let rec = core.view.plans.get(&plan.plan_id).unwrap();
        // one leg of several may be bound; the plan is executing only when every leg is, and the order is still open
        let want = if plan.legs.len() == 1 {
            PlanState::Executing
        } else {
            PlanState::Proposed
        };
        assert_eq!(rec.state, want);
    }
    // the fill makes the holding move; the reconcile explains it from the order and stays OK
    sc::f08_fill_and_close(
        &h.ctl,
        &id,
        leg.qty as i64,
        &leg.limit_price_usd.to_string(),
    );
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert!(h.halt_codes().is_empty());
    assert_eq!(h.count("FILL_OBSERVED"), 1);
    if plan.legs.len() == 1 {
        let core = h.gw.core.lock().unwrap();
        assert_eq!(
            core.view.plans.get(&plan.plan_id).unwrap().state,
            PlanState::Done
        );
    }
    assert_eq!(h.ctl.post_order_count(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn f9_an_order_that_matches_no_leg_is_external_and_blocks_the_next_plan() {
    let h = reconciled(fixed()).await;
    h.advance(60_000);
    h.check(CheckKind::Regular).await;
    let old = open_plan(&h).plan_id;
    let id = sc::f09_stage(&h.ctl);
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(h.count("EXTERNAL_ORDER"), 1);
    assert!(h.halt_codes().is_empty(), "{:?}", h.halt_codes());
    // the live TLT order now sits in the plan's symbols, so the next plan is blocked and the old one stays proposed until its cutoff
    assert!(
        r.codes.contains(&Code::OpenOrdersPresent),
        "{:?} {id}",
        r.codes
    );
    assert_eq!(
        h.gw.core
            .lock()
            .unwrap()
            .view
            .plans
            .get(&old)
            .unwrap()
            .state,
        pbl_account::plan_state::PlanState::Proposed,
        "the old plan is not replaced"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn f10_an_unexplained_position_change_blocks_plans_until_the_owner_acks() {
    let h = reconciled(fixed()).await;
    sc::f10_stage(&h.ctl);
    // R5 with R7: a split and a transfer are not orders, but the first look cannot tell them from an order the list will show
    // later: it waits, with no plan and no reconcile written
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, None, "{:?}", r);
    assert!(r.codes.contains(&Code::ReconcileStale), "{:?}", r.codes);
    assert!(r.proposed.is_empty());
    assert!(!h.gw.core.lock().unwrap().view.halt.position_unexplained);
    // once the list grace has passed, the next check says it
    h.advance(130_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(false));
    assert!(
        r.codes.contains(&Code::PositionUnexplained),
        "{:?}",
        r.codes
    );
    assert!(h.halt_codes().is_empty(), "M6 blocks, it does not halt");
    // a later clean reconcile does not lift it: only the owner's ack does
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.codes.contains(&Code::PositionUnexplained),
        "{:?}",
        r.codes
    );
    assert!(r.proposed.is_empty());
    h.gw.ack_position().unwrap();
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        !r.codes.contains(&Code::PositionUnexplained),
        "{:?}",
        r.codes
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn f11_many_closed_orders_are_read_across_pages_without_a_mismatch() {
    let h = reconciled(fixed()).await;
    // One order comes after the baseline and one in its very second, whose fill counts as newer too (#123): the two cancel.
    h.advance(1_000);
    let ids = sc::f11_stage(&h.ctl, 130);
    h.advance(60_000);
    h.ctl.reset_counts();
    let r = h.check(CheckKind::Probe).await;
    let pages = h
        .ctl
        .requests_to("/api/v1/orders")
        .iter()
        .filter(|q| q.query.contains("status=CLOSED"))
        .count();
    assert!(
        pages >= 2,
        "130 closed rows need more than one page of 100 (the gateway asks for 100 a page)"
    );
    // most of them were placed before the baseline and show filled: one wait for the holdings (R7), then the reconcile is OK
    assert!(r.reconcile_deferred, "{:?}", r);
    h.advance(121_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(h.count("EXTERNAL_ORDER"), ids.len());
    assert!(h.halt_codes().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn f12_a_broker_date_far_from_the_gateway_clock_halts_with_clock_skew() {
    let h = start(at_fixed(sc::f12_clock_skew(90))).await;
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.halted_by_check, vec![Code::ClockSkew]);
    assert_eq!(h.halt_codes(), vec![Code::ClockSkew]);
}

#[tokio::test(flavor = "multi_thread")]
async fn f12_a_small_skew_or_a_missing_header_does_not_halt() {
    let h = start(at_fixed(sc::f12_clock_skew(10))).await;
    h.check(CheckKind::Regular).await;
    assert!(h.halt_codes().is_empty());
    let h = start(fixed()).await;
    h.ctl.set_toggles(|t| t.a17_date_header = false);
    h.check(CheckKind::Regular).await;
    assert!(h.halt_codes().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn f12_a_broker_date_skewed_only_on_the_last_holdings_reread_halts_with_clock_skew() {
    let h = start(fixed()).await;
    // In one check with no fills awaiting close, /api/v1/orders is called 4 times:
    // observe open (1), observe reread (2), orders OPEN (3), orders CLOSED (4).
    // Turning on skew right after call 4 skews ONLY the final holding_quantities() read.
    h.ctl.add_hook("/api/v1/orders", 4, false, |c| {
        c.set_toggles(|t| t.date_skew_sec = 90);
    });
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(h.ctl.requests_to("/api/v1/orders").len(), 4);
    assert_eq!(h.ctl.requests_to("/api/v1/holdings").len(), 3);
    assert_eq!(
        r.halted_by_check,
        vec![Code::ClockSkew],
        "the last holdings reread must still enforce clock skew: {r:?}"
    );
    assert_eq!(h.halt_codes(), vec![Code::ClockSkew]);
}

#[tokio::test(flavor = "multi_thread")]
async fn f13_an_unlisted_error_code_is_recorded_and_deferred() {
    let h = start(at_fixed(sc::f13_unknown_code(None))).await;
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.codes, vec![Code::UnclassifiedResponse]);
    assert!(h.halt_codes().is_empty());
    let errors: Vec<_> = h
        .events()
        .into_iter()
        .filter_map(|(_, _, e)| match e {
            Event::Error(x) => Some(x.code),
            _ => None,
        })
        .collect();
    assert_eq!(errors, vec![Code::UnclassifiedResponse]);
}

#[tokio::test(flavor = "multi_thread")]
async fn f26_a_late_order_after_the_first_reconcile_is_external_without_a_halt() {
    let h = reconciled(fixed()).await;
    let _ = sc::f26_late_order_stage(&h.ctl);
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    assert_eq!(h.count("EXTERNAL_ORDER"), 1);
    assert!(h.halt_codes().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn f26_a_rate_limited_first_read_does_not_count_as_the_first_reconcile() {
    use sc::F26Variant;
    let s = sc::f26_first_orders_read_429(F26Variant::OpenOrder, 1, Clock::Fixed(T0));
    let h = start(s).await;
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.codes, vec![Code::RateLimited]);
    assert_eq!(
        h.count("RECONCILE"),
        0,
        "a read that did not finish writes no RECONCILE (R9)"
    );
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(false));
    assert!(h.halt_codes().contains(&Code::UnknownOrder));
}

#[tokio::test(flavor = "multi_thread")]
async fn f27_a_known_order_that_vanishes_halts_and_needs_its_own_ack() {
    let s = sc::f26_scenario(sc::F26Variant::OpenOrder, Clock::Fixed(T0));
    let h = start(s).await;
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    assert!(h.halt_codes().contains(&Code::UnknownOrder));
    let id = sc::f26_order_ids(sc::F26Variant::OpenOrder)[0];
    // ack the first-reconcile target and resume
    let gw = h.gw.clone();
    let id2 = id.to_string();
    tokio::task::spawn_blocking(move || gw.ack_order(&id2))
        .await
        .unwrap()
        .unwrap();
    h.advance(60_000);
    let gw = h.gw.clone();
    let res = tokio::task::spawn_blocking(move || gw.resume(&[Code::UnknownOrder], false))
        .await
        .unwrap();
    assert!(res.is_ok(), "{:?}", res.err());
    assert!(h.halt_codes().is_empty());

    // now the broker loses the order the ledger knows (F27)
    assert!(sc::f27_order_vanishes(&h.ctl, id));
    h.advance(10 * 60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(false), "{:?}", r);
    assert!(h.halt_codes().contains(&Code::ReconcileMismatch));
    assert_eq!(h.ack_ids(), vec![id.to_string()]);
}

impl Harness {
    fn ack_ids(&self) -> Vec<String> {
        self.gw.ack_list().into_iter().map(|(id, _)| id).collect()
    }
}

#[allow(dead_code)]
fn unused(_: QuoteTime, _: TimestampMode) {}

#[tokio::test(flavor = "multi_thread")]
async fn after_an_ip_block_the_client_stays_silent_and_resume_is_refused() {
    let h = start(at_fixed(sc::f01_ip_not_allowed())).await;
    h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), vec![Code::IpNotAllowed]);
    // the owner re-registers the address at the broker; the client's latch still holds until the service restarts
    h.ctl.clear_faults();
    let before = h.ctl.requests().len();
    let gw = h.gw.clone();
    let r = tokio::task::spawn_blocking(move || gw.resume(&[Code::IpNotAllowed], false))
        .await
        .unwrap();
    let refusal = r.unwrap_err();
    assert_eq!(refusal.reason, "read-failed");
    assert_eq!(refusal.code, Some(Code::IpNotAllowed));
    assert_eq!(h.ctl.requests().len(), before, "no traffic while latched");
    assert_eq!(h.halt_codes(), vec![Code::IpNotAllowed]);
    assert_eq!(h.count("RESUME"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_ledger_clock_that_runs_backwards_halts_in_memory_and_is_written_when_it_recovers() {
    let h = reconciled(fixed()).await;
    let ok_time = h.clock_ms();
    // the system clock jumps 10 s behind the last event (L6 allows 5 s)
    h.clock.set(ok_time - 10_000);
    h.check(CheckKind::Probe).await;
    {
        let core = h.gw.core.lock().unwrap();
        assert!(
            core.all_halt_codes().contains(&Code::ClockSkew),
            "{:?}",
            core.all_halt_codes()
        );
        assert!(
            core.view.halt_codes().is_empty(),
            "nothing could be written yet"
        );
    }
    // the clock recovers: the next beat writes the halt, and it is then a halt like any other (H1)
    h.clock.set(ok_time + 60_000);
    let gw = h.gw.clone();
    tokio::task::spawn_blocking(move || gw.tick())
        .await
        .unwrap();
    assert_eq!(h.halt_codes(), vec![Code::ClockSkew]);
    assert_eq!(h.count("HALT"), 1);
}
