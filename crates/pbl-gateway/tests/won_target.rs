//! Issue #190: a plan is for the US market in dollars, so a target with a Korean symbol is refused wherever a new one comes in. One
//! that is already in the ledger is read as before, and neither a plan nor a contribution preview is made for it. Every symbol,
//! price and quantity here is made up.

mod common;

use common::*;
use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::event::{CheckEvent, Event, HaltBy, TargetProposed, TargetRef};
use pbl_account::plan::{GateContext, Outcome, PlanInput, Reason, replay_plan};
use pbl_account::target::{Period, Rule, Target};
use pbl_account::time::Millis;
use pbl_gateway::api;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::{CandleSpec, Dec, QuoteTime, Scenario, timeutil};

/// 20% `005930`, 50% SPY, 30% TLT.
fn won_target() -> Target {
    let mut t = target_3();
    t.assets[0].symbol = "005930".into();
    t.assets[0].weight_bp = 2000;
    t.assets[2].weight_bp = 3000;
    t
}

/// These tests move the clock by days; the broker client's own clock does not move, so the token must outlive that.
fn long_token() -> Scenario {
    let mut s = Scenario::baseline_fixed(T0);
    s.token_ttl_sec = 100_000_000;
    s
}

fn korean_holding(h: &Harness) {
    h.ctl.set_holding("005930", 3, "60000");
    h.ctl.set_quote("005930", "70000", QuoteTime::Now);
    korean_close(h);
}

/// The close of the previous business day, for the day the fake's clock is on.
fn korean_close(h: &Harness) {
    let close = Dec::parse("70000");
    let date = timeutil::fmt_date(timeutil::prev_weekday(timeutil::ny_days(h.ctl.now_ms())));
    h.ctl.set_candles(
        "005930",
        vec![CandleSpec {
            date,
            open: close,
            high: close,
            low: close,
            close,
            volume: Dec::int(1_000),
        }],
    );
}

/// `T0` is a Wednesday, so 72 hours later is a Saturday; the next session is two days on.
fn to_the_monday_after(h: &Harness, saturday: Millis) {
    h.advance(saturday.0 + 48 * 3_600_000 - h.clock_ms());
    h.refresh_days();
    korean_close(h);
}

/// What a gateway before the fix left in the ledger for a change that waits. Returns when it becomes valid.
fn record_pending(h: &Harness, target: Target) -> Millis {
    let target_hash = canon::hex(&target.hash().unwrap());
    let at = h.gw.clock.now();
    let effective_at = Millis(at.0 + 72 * 3_600_000);
    let proposed = Event::TargetProposed(TargetProposed {
        target,
        target_hash,
        effective_at,
    });
    h.gw.core.lock().unwrap().commit(at, &proposed).unwrap();
    effective_at
}

/// What a gateway before the fix left in the ledger: the target proposed and in effect.
fn record_target(h: &Harness, target: Target) {
    let target_hash = canon::hex(&target.hash().unwrap());
    let at = h.gw.clock.now();
    let mut core = h.gw.core.lock().unwrap();
    core.commit(
        at,
        &Event::TargetProposed(TargetProposed {
            target,
            target_hash: target_hash.clone(),
            effective_at: at,
        }),
    )
    .unwrap();
    core.commit(at, &Event::TargetEffective(TargetRef { target_hash }))
        .unwrap();
}

async fn old_ledger(target: Target) -> Harness {
    let h = start(long_token()).await;
    korean_holding(&h);
    record_target(&h, target);
    let h = h.restart();
    h.past_first_reconcile_grace();
    h
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_target_with_a_korean_symbol_is_refused_and_nothing_is_written() {
    let h = start(long_token()).await;
    let before = h.events().len();
    let refusal = h.gw.propose_target(won_target()).unwrap_err();
    assert_eq!(refusal.code, Some(Code::ConfigInvalid));
    assert_eq!(refusal.reason, "invalid-target");
    assert_eq!(h.events().len(), before);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_phone_gets_a_400_and_keeps_its_signature() {
    let w = start_web(Scenario::baseline_fixed(T0)).await;
    let cookie = w.login().await;
    let post = async |t: &Target| {
        let body = serde_json::to_string(t).unwrap();
        w.req("POST", "/api/v1/target", Some(&cookie), Some(&body))
            .await
    };
    w.step_up(&cookie).await;
    let r = post(&won_target()).await;
    assert_eq!(r.status, 400, "{}", r.text());
    assert_eq!(r.json()["error"], "invalid_target");
    assert_eq!(w.h.count("TARGET_PROPOSED"), 0);
    // the refusal came before the signature was used
    assert_eq!(post(&target_3()).await.status, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recorded_korean_target_is_read_but_not_planned_and_nothing_halts() {
    let h = old_ledger(won_target()).await;
    assert_eq!(
        api::target(&h.gw)["current"]["assets"][0]["symbol"],
        "005930"
    );
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.codes, [Code::ConfigInvalid], "{r:?}");
    assert_eq!(h.count("PLAN_PROPOSED"), 0);
    assert!(h.halt_codes().is_empty(), "{:?}", h.halt_codes());
    {
        let core = h.gw.core.lock().unwrap();
        assert!(core.view.reconcile_mark().unwrap().ok);
        let c = core.view.checks.last().unwrap();
        assert_eq!((&c.plan_hash, &c.forced_plan_hash), (&None, &None));
    }
    // the log says why
    let log = api::log(&h.gw, Some("CHECK"), None);
    assert_eq!(log["items"][0]["code"], "CONFIG_INVALID", "{log}");

    // a halt is reported as it is with any other target
    h.gw.owner_halt(HaltBy::OwnerPhone).unwrap();
    let r = h.check(CheckKind::Regular).await;
    assert!(r.codes.contains(&Code::OwnerHalt), "{r:?}");
    assert!(!r.codes.contains(&Code::ConfigInvalid), "{r:?}");
    assert_eq!(h.halt_codes(), [Code::OwnerHalt]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recorded_korean_target_gives_only_its_reason_under_every_rule() {
    for rule in [
        Rule::None {},
        Rule::Calendar {
            period: Period::Monthly,
        },
        won_target().rule,
    ] {
        let mut t = won_target();
        t.rule = rule;
        let h = old_ledger(t).await;
        // the broker's quote is hours old, as it is while the Korean market is closed
        h.ctl
            .set_quote("005930", "70000", QuoteTime::AgeSec(8 * 3600));
        let r = h.check(CheckKind::Regular).await;
        assert_eq!(r.codes, [Code::ConfigInvalid], "{r:?}");
        let log = api::log(&h.gw, Some("CHECK"), None);
        assert_eq!(log["items"][0]["code"], "CONFIG_INVALID", "{log}");
        assert_eq!(h.count("PLAN_PROPOSED"), 0);
        assert!(h.halt_codes().is_empty());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_contribution_preview_of_a_recorded_korean_target_is_refused_with_a_reason() {
    let w = start_web(Scenario::baseline_fixed(T0)).await;
    korean_holding(&w.h);
    record_target(&w.h, won_target());
    w.h.past_first_reconcile_grace();
    w.h.check(CheckKind::Regular).await;
    let cookie = w.login().await;
    let r = w
        .req("GET", "/api/v1/contribution?usd=2000", Some(&cookie), None)
        .await;
    assert_eq!(r.status, 409, "{}", r.text());
    assert_eq!(r.json(), serde_json::json!({"error": "invalid_target"}));
    // a wrong amount is still the request's own fault
    let r = w
        .req("GET", "/api/v1/contribution?usd=abc", Some(&cookie), None)
        .await;
    assert_eq!((r.status, r.text().contains("invalid_amount")), (400, true));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_valid_target_replaces_a_recorded_korean_one_and_the_holding_does_not_block_it() {
    let h = old_ledger(won_target()).await;
    h.check(CheckKind::Regular).await;
    let at = h.gw.propose_target(target_3()).unwrap();
    to_the_monday_after(&h, at);
    // this check read the closes of the old target's symbols, and QQQ is not one of them
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.codes, [Code::SnapshotInconsistent], "{r:?}");
    let r = h.check(CheckKind::Regular).await;
    assert!(!r.codes.contains(&Code::ConfigInvalid), "{r:?}");
    assert!(h.count("PLAN_PROPOSED") > 0, "{r:?}");
    assert!(api::contribution(&h.gw, "2000").is_ok());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recorded_korean_change_that_waits_becomes_valid_and_blocks_or_can_be_cancelled() {
    for cancel in [false, true] {
        let h = start(long_token()).await;
        korean_holding(&h);
        h.gw.propose_target(target_3()).unwrap();
        let effective_at = record_pending(&h, won_target());
        let h = h.restart();
        h.past_first_reconcile_grace();
        // while it waits, the target in effect is planned
        let r = h.check(CheckKind::Regular).await;
        assert!(!r.codes.contains(&Code::ConfigInvalid), "{r:?}");
        if cancel {
            h.gw.cancel_pending_target(&h.shown_change()).unwrap();
        }
        to_the_monday_after(&h, effective_at);
        let planned = h.count("PLAN_PROPOSED");
        let r = h.check(CheckKind::Regular).await;
        assert_eq!(r.codes.contains(&Code::ConfigInvalid), !cancel, "{r:?}");
        assert_eq!(h.count("PLAN_PROPOSED") > planned, cancel, "{r:?}");
        assert!(h.halt_codes().is_empty());
    }
}

/// A check of an older gateway did record plan hashes for such a target. The replay still derives them, so the shadow report
/// counts no difference.
#[tokio::test(flavor = "multi_thread")]
async fn the_replay_of_an_old_check_with_a_korean_target_is_not_a_difference() {
    let h = old_ledger(won_target()).await;
    h.check(CheckKind::Regular).await;
    let config = h.gw.config();
    {
        let mut core = h.gw.core.lock().unwrap();
        let (_, snap, _) = core.view.last_snapshot.clone().unwrap();
        let context = GateContext {
            last_reconcile: core.view.reconcile_mark(),
            open_orders_reread: Some(vec![]),
            ..GateContext::default()
        };
        let hash = |reason| {
            let out = replay_plan(
                &PlanInput {
                    target: &won_target(),
                    snapshot: &snap,
                    config: &config,
                    reason,
                    contribution_usd: None,
                    now: snap.taken_at,
                    context: &context,
                },
                &mut || "old".into(),
            );
            match out {
                Ok(Outcome::Plans { plans, .. }) => Some(plans[0].plan_hash.clone()),
                other => panic!("{other:?}"),
            }
        };
        let check = CheckEvent {
            codes: vec![],
            plan_hash: hash(Reason::Band),
            forced_plan_hash: hash(Reason::Calendar),
        };
        let at: Millis = h.gw.clock.now();
        core.commit(at, &Event::Check(check)).unwrap();
    }
    let replay = pbl_gateway::shadow::replay(&h.gw.core.lock().unwrap()).unwrap();
    assert_eq!((replay.plans_checked, replay.diffs), (1, 0));
}
