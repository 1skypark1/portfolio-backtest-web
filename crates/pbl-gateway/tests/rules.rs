//! Rules the contract states and the review asked to see tested: P11-P13, T2/T4, the post-close preview, H3 on owner reads,
//! the order of reads around a fill, revocation surviving a restart, and the scheduler not writing noise without keys.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{CredentialRef, Event};
use pbl_account::plan::Reason;
use pbl_account::plan_state::PlanState;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;

/// A world whose only plan is one funded buy of QQQ (SPY and QQQ at 50/50, 10 SPY, no QQQ, $5000 of cash), so a single manual
/// order can bind the whole plan. Only a funded plan is a binding candidate (P13).
async fn one_leg_world() -> Harness {
    use pbl_account::target::{Policy, Rule, Target, TargetAsset};
    let h = start(fixed()).await;
    h.ctl.remove_holding("TLT");
    h.ctl.remove_holding("QQQ");
    h.ctl.set_usd_buying_power("5000");
    let a = |s: &str| TargetAsset {
        symbol: s.into(),
        weight_bp: 5000,
        lower_bp: None,
        upper_bp: None,
    };
    h.gw.propose_target(Target {
        assets: vec![a("QQQ"), a("SPY")],
        rule: Rule::Band {
            band_bp: 500,
            policy: Policy::Full,
        },
        cooldown_hours: 0,
    })
    .unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 1, "{:?}", r.codes);
    h
}

fn the_plan(h: &Harness) -> pbl_account::plan::Plan {
    h.gw.core
        .lock()
        .unwrap()
        .view
        .proposed_plans()
        .next()
        .unwrap()
        .plan
        .clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn p13_a_single_leg_plan_is_done_only_when_its_order_is_fully_filled() {
    let h = one_leg_world().await;
    let plan = the_plan(&h);
    assert_eq!(plan.legs.len(), 1);
    let leg = &plan.legs[0];
    let id = h.ctl.inject_manual_order(
        &leg.symbol,
        "BUY",
        leg.qty as i64,
        &leg.limit_price_usd.to_string(),
    );
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    assert_eq!(h.count("MANUAL_MATCHED"), 1);
    let state = |h: &Harness, id: &str| h.gw.core.lock().unwrap().view.plans.get(id).unwrap().state;
    assert_eq!(
        state(&h, &plan.plan_id),
        PlanState::Executing,
        "every leg is bound: executing; an order that is still open does not finish the plan"
    );
    // closed without a fill: not done, the bound plan expires
    h.ctl.close_order(&id);
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    assert_eq!(
        state(&h, &plan.plan_id),
        PlanState::Expired,
        "an order that closed unfilled did not execute the plan"
    );

    // the same on a fresh world, filled: done
    let h = one_leg_world().await;
    let plan = the_plan(&h);
    let leg = &plan.legs[0];
    let id = h.ctl.inject_manual_order(
        &leg.symbol,
        "BUY",
        leg.qty as i64,
        &leg.limit_price_usd.to_string(),
    );
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    h.ctl
        .fill_order(&id, leg.qty as i64, &leg.limit_price_usd.to_string());
    h.ctl.close_order(&id);
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(state(&h, &plan.plan_id), PlanState::Done);
    assert_eq!(h.count("FILL_OBSERVED"), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn p12_a_skipped_plan_is_not_announced_again_until_the_breached_set_changes() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 1);
    let id = r.proposed[0].clone();
    h.gw.skip_plan(&id).unwrap();
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.proposed.is_empty(),
        "same reason, same breached symbols: shown as skipped, not announced"
    );
    assert!(r.plan_hash.is_some());
    assert_eq!(h.count("PLAN_PROPOSED"), 1);
    assert_eq!(h.push.kinds().len(), 1);
    // the plan screen shows the skipped one
    assert_eq!(
        h.gw.core.lock().unwrap().view.plans.get(&id).unwrap().state,
        PlanState::Skipped
    );
    // SPY far above its band as well: a different set, so it is announced again
    h.ctl.set_holding("SPY", 40, "480");
    h.advance(30 * 60_000);
    // the holding change has no order: it waits (R7), is reported, and the owner accepts it
    assert!(h.check(CheckKind::Probe).await.reconcile_deferred);
    h.advance(30 * 60_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(false));
    assert!(h.gw.core.lock().unwrap().view.halt.position_unexplained);
    h.gw.ack_position().unwrap();
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len().min(1), 1, "{:?}", r.codes);
}

#[tokio::test(flavor = "multi_thread")]
async fn t2_t4_a_changed_target_waits_and_plans_use_the_valid_one_until_then() {
    // days pass on the fake's clock, which also judges token expiry: keep the token alive so the test stays about targets
    let mut sc = fixed();
    sc.token_ttl_sec = 100_000_000;
    let h = start(sc).await;
    h.gw.propose_target(target_3()).unwrap();
    let old_hash =
        h.gw.core
            .lock()
            .unwrap()
            .view
            .target
            .as_ref()
            .unwrap()
            .0
            .clone();
    let mut changed = target_3();
    changed.assets[0].weight_bp = 2500;
    changed.assets[1].weight_bp = 5500;
    let at = h.gw.propose_target(changed).unwrap();
    assert_eq!(at.0, h.clock_ms() + 72 * 3_600_000);
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 1);
    {
        let core = h.gw.core.lock().unwrap();
        let plan = core.view.proposed_plans().next().unwrap();
        assert_eq!(
            plan.plan.target_hash, old_hash,
            "T4: a pending target makes no plan"
        );
        assert!(core.view.pending.is_some());
    }
    // past the wait the target becomes valid at the next observation and the next plan uses it
    h.advance(72 * 3_600_000 + 60_000);
    h.refresh_days();
    h.check(CheckKind::Regular).await;
    let core = h.gw.core.lock().unwrap();
    assert!(core.view.pending.is_none());
    assert_ne!(core.view.target.as_ref().unwrap().0, old_hash);
    drop(core);
    assert_eq!(h.count("TARGET_EFFECTIVE"), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn p11_a_plan_expires_at_its_cutoff() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    let id = r.proposed[0].clone();
    // 15:00 New York is 20:00Z; T0 is 16:00Z
    h.advance(4 * 3_600_000 + 5 * 60_000);
    h.check(CheckKind::Probe).await;
    assert_eq!(
        h.gw.core.lock().unwrap().view.plans.get(&id).unwrap().state,
        PlanState::Expired
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn p11_a_plan_with_other_legs_supersedes_the_open_one() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    let first = r.proposed[0].clone();
    // QQQ falls far below its target so the plan's quantities change
    h.ctl.set_quote("QQQ", "300", pbl_toss_fake::QuoteTime::Now);
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        !r.proposed.is_empty(),
        "the legs changed, so there is a new plan: {:?}",
        r.codes
    );
    let core = h.gw.core.lock().unwrap();
    assert_eq!(
        core.view.plans.get(&first).unwrap().plan.reason,
        Reason::Band
    );
    assert_eq!(
        core.view.plans.get(&first).unwrap().state,
        PlanState::Superseded
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_funded_flip_of_the_same_legs_is_a_new_plan() {
    let h = start(fixed()).await;
    h.ctl.set_usd_buying_power("0");
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 1);
    let first = r.proposed[0].clone();
    assert!(
        !h.gw
            .core
            .lock()
            .unwrap()
            .view
            .plans
            .get(&first)
            .unwrap()
            .plan
            .funded
    );
    // the owner converts money: same shares, now covered
    h.ctl.set_usd_buying_power("1000");
    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 1, "{:?}", r.codes);
    let core = h.gw.core.lock().unwrap();
    assert_eq!(
        core.view.plans.get(&first).unwrap().state,
        PlanState::Superseded
    );
    assert!(core.view.plans.get(&r.proposed[0]).unwrap().plan.funded);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_contribution_preview_still_sizes_after_the_close() {
    let w = start_web(fixed()).await;
    w.h.gw.propose_target(target_3()).unwrap();
    w.h.past_first_reconcile_grace();
    // 22:00Z is 17:00 in New York: the session is over
    w.h.advance(6 * 3_600_000);
    w.h.refresh_days();
    w.h.check(CheckKind::PostClose).await;
    let cookie = w.login().await;
    let r = w
        .req("GET", "/api/v1/contribution?usd=2000", Some(&cookie), None)
        .await
        .json();
    assert!(!r["legs"].as_array().unwrap().is_empty(), "{r}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_between_the_holdings_read_and_the_order_lists_makes_the_observation_unusable() {
    let h = start(fixed()).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    // the fourth order-list read of a check is the CLOSED list (two OPEN reads in the observation, one OPEN and then CLOSED
    // in the lists); a fill lands right after it
    h.ctl.add_hook("/api/v1/orders", 4, false, |c| {
        let q = c.holding_qty("SPY");
        c.set_holding("SPY", q + 1, "480");
    });
    let r = h.check(CheckKind::Regular).await;
    assert!(r.codes.contains(&Code::SnapshotInconsistent), "{:?}", r);
    assert_eq!(h.count("RECONCILE"), 0);
    assert_eq!(h.count("SNAPSHOT"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn h3_owner_reads_stop_with_the_halt() {
    let h = start(Scenario::baseline_fixed(T0).with_fault(pbl_toss_fake::Fault::ip_not_allowed()))
        .await;
    h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), vec![Code::IpNotAllowed]);
    let before = h.ctl.requests().len();
    assert_eq!(h.gw.reads_stopped(), Some(Code::IpNotAllowed));
    let gw = h.gw.clone();
    let r = tokio::task::spawn_blocking(move || gw.ack_order("x"))
        .await
        .unwrap();
    // there is nothing to ack, which is said before the broker is opened; nothing is read either way
    assert_eq!(r.unwrap_err().reason, "nothing-to-ack");
    assert_eq!(h.ctl.requests().len(), before);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_revocation_on_the_chain_holds_after_a_restart_even_if_the_file_lost_it() {
    let w = start_web(fixed()).await;
    w.app.auth.add_cred(pbl_gateway::authn::StoredCred {
        id: "c1".into(),
        json: "{}".into(),
    });
    {
        let mut core = w.h.gw.core.lock().unwrap();
        let now = w.h.gw.clock.now();
        core.commit(
            now,
            &Event::PasskeyEnrolled(CredentialRef {
                credential_id: "c1".into(),
            }),
        )
        .unwrap();
        core.commit(
            now,
            &Event::PasskeyRevoked(CredentialRef {
                credential_id: "c1".into(),
            }),
        )
        .unwrap();
    }
    // the passkey file still says "active" (the revoking write was lost)
    let restarted = pbl_gateway::session::AuthState::open(&w.h.dir);
    assert!(restarted.is_active("c1"));
    let core = w.h.gw.core.lock().unwrap();
    restarted.sync_revoked(
        core.view
            .credentials
            .iter()
            .filter(|(_, r)| **r)
            .map(|(id, _)| id),
    );
    assert!(!restarted.is_active("c1"));
}

#[tokio::test(flavor = "multi_thread")]
async fn without_keys_the_beat_writes_no_noise() {
    let h = start(fixed()).await;
    h.gw.disconnect_broker();
    for _ in 0..20 {
        let gw = h.gw.clone();
        tokio::task::spawn_blocking(move || gw.tick())
            .await
            .unwrap();
        h.advance(15_000);
    }
    assert_eq!(h.count("CHECK"), 0);
}

#[test]
fn a_session_check_does_not_deadlock_against_a_revocation() {
    use pbl_gateway::authn::StoredCred;
    let dir = tempdir("deadlock");
    let auth = std::sync::Arc::new(pbl_gateway::session::AuthState::open(&dir));
    auth.add_cred(StoredCred {
        id: "c1".into(),
        json: "{}".into(),
    });
    let token = auth.start_session("c1", 0, 7);
    let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut threads = Vec::new();
    for _ in 0..4 {
        let (a, t, d) = (auth.clone(), token.clone(), done.clone());
        threads.push(std::thread::spawn(move || {
            while !d.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = a.check(&t, 1, None);
            }
        }));
    }
    for i in 0..200 {
        auth.add_cred(StoredCred {
            id: format!("x{i}"),
            json: "{}".into(),
        });
        auth.revoke_cred(&format!("x{i}"));
        auth.revoke_cred("c1");
        auth.add_cred(StoredCred {
            id: "c1".into(),
            json: "{}".into(),
        });
    }
    done.store(true, std::sync::atomic::Ordering::Relaxed);
    for t in threads {
        t.join().unwrap();
    }
}
