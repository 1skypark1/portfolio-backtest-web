//! Cross-check against the independent plan verifier (docs/CONTRACT.md section 8.5, `scripts/verify_plan.py`).
//!
//! `data/verification/plan_cases.json` is written by the Python verifier from the contract text alone. Every case is run
//! through `pbl-account` and the result compared field by field: blocked codes, legs, `funded`, `shortUsd`, `cutoffAt`,
//! the four hashes, the P10 violations and `capExceeded`. The difference count must be 0 (section 8.15). This file does
//! not write to the vectors; a difference is reported with its case name and both values.

use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::config::{Caps, Config};
use pbl_account::money::Decimal;
use pbl_account::plan::{
    GateContext, InvariantContext, Leg, Outcome, Plan, PlanError, PlanInput, Reason, ReconcileMark,
    Variant, Violation, all_violations, gate, invariant_context, make_plan,
};
use pbl_account::snapshot::{OpenOrder, Side, Snapshot};
use pbl_account::target::Target;
use pbl_account::time::Millis;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::PathBuf;

fn cases() -> Vec<Value> {
    let path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../data/verification/plan_cases.json");
    let text = std::fs::read_to_string(path).expect("plan_cases.json");
    let v: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(v["format"], "pbl-plan-cases/v2");
    v["cases"].as_array().unwrap().clone()
}

struct Parsed {
    target: Target,
    snapshot: Snapshot,
    config: Config,
    config_valid: bool,
    context: GateContext,
    now: Millis,
    reason: Reason,
    halted: bool,
    contribution: Option<Decimal>,
}

fn ms(v: &Value) -> Millis {
    Millis::parse(v.as_str().unwrap()).unwrap()
}

fn parse(case: &Value) -> Parsed {
    let target: Target = serde_json::from_value(case["target"].clone()).unwrap();
    let mut snap_json = case["snapshot"].clone();
    let orders_after = snap_json["openOrders"].clone();
    snap_json["openOrders"] = json!([]);
    // The vectors write a commission rate the broker could not have sent as "abc"; an unreadable rate is a missing one.
    let rate_ok = snap_json["commissionRate"]
        .as_str()
        .is_some_and(|r| pbl_account::money::Rate::parse(r).is_some());
    if !rate_ok {
        snap_json.as_object_mut().unwrap().remove("commissionRate");
    }
    let mut snapshot: Snapshot = serde_json::from_value(snap_json).unwrap();
    let order = |o: &Value| OpenOrder {
        order_id: o["orderId"].as_str().unwrap().to_string(),
        symbol: o["symbol"].as_str().unwrap().to_string(),
        side: Side::Buy,
        qty: 1,
        filled_qty: 0,
        limit_price_usd: None,
        ordered_at: snapshot.taken_at,
    };
    snapshot.open_orders = orders_after.as_array().unwrap().iter().map(order).collect();
    let before: Vec<OpenOrder> = case["openOrdersBefore"]
        .as_array()
        .unwrap()
        .iter()
        .map(order)
        .collect();

    let c = &case["config"];
    let mut config = Config::default();
    let mut config_valid = true;
    match c["slipBp"].as_u64().and_then(|x| u32::try_from(x).ok()) {
        Some(x) => config.slip_bp = x,
        None => config_valid = false,
    }
    match Decimal::parse(c["feeReserveUsd"].as_str().unwrap_or("0")) {
        Ok(x) => config.fee_reserve_usd = x,
        Err(_) => config_valid = false,
    }
    config.max_quote_age_sec = c["maxQuoteAgeSec"].as_u64().unwrap() as u32;
    config.max_spread_sec = c["maxSpreadSec"].as_u64().unwrap() as u32;
    config.max_reconcile_age_sec = c["maxReconcileAgeSec"].as_u64().unwrap() as u32;
    config.lead_min = c["leadMin"].as_u64().unwrap() as u32;
    config.caps = Caps {
        max_legs: c["caps"]["maxLegs"].as_u64().map(|x| x as u32),
        max_notional_usd: c["caps"]["maxNotionalUsd"]
            .as_str()
            .map(|x| Decimal::parse(x).unwrap()),
    };
    config_valid &= config.is_valid();

    let st = &case["state"];
    let halted = st["halted"].as_bool().unwrap_or(false);
    let context = GateContext {
        halt_codes: if halted {
            vec![Code::OwnerHalt]
        } else {
            vec![]
        },
        last_reconcile: Some(ReconcileMark {
            at: ms(&st["reconcileAt"]),
            ok: st["reconcileOk"].as_bool().unwrap(),
        }),
        open_orders_reread: Some(before),
        ..GateContext::default()
    };
    let reason = match case["reason"].as_str().unwrap() {
        "band" => Reason::Band,
        "calendar" => Reason::Calendar,
        _ => Reason::Contribution,
    };
    Parsed {
        target,
        snapshot,
        config,
        config_valid,
        context,
        now: ms(&c["now"]),
        reason,
        halted,
        contribution: case["contributionUsd"]
            .as_str()
            .map(|x| Decimal::parse(x).unwrap()),
    }
}

fn letter(v: &Violation) -> &'static str {
    match v {
        Violation::A => "a",
        Violation::B => "b",
        Violation::C => "c",
        Violation::D => "d",
        Violation::E => "e",
        Violation::F => "f",
        Violation::Destination => "partial",
        Violation::I => "i",
    }
}

fn set(v: &Value) -> BTreeSet<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_str().unwrap().to_string())
        .collect()
}

/// Runs one case; returns the differences (empty when it agrees).
fn run(case: &Value) -> Vec<String> {
    let name = case["name"].as_str().unwrap();
    let p = parse(case);
    let exp = &case["expected"];
    let mut diffs = Vec::new();
    let mut diff = |what: &str, ours: String, theirs: String| {
        if ours != theirs {
            diffs.push(format!(
                "{name}: {what}\n    pbl-account: {ours}\n    verifier:    {theirs}"
            ));
        }
    };
    let input = PlanInput {
        target: &p.target,
        snapshot: &p.snapshot,
        config: &p.config,
        reason: p.reason,
        contribution_usd: p.contribution,
        now: p.now,
        context: &p.context,
    };

    if case["op"] == "check" {
        let legs: Vec<Leg> = serde_json::from_value(case["legs"].clone()).unwrap();
        let plan = Plan {
            rule_version: "1".to_string(),
            plan_id: "P".into(),
            target_hash: String::new(),
            snapshot_hash: String::new(),
            holdings_hash: String::new(),
            reason: p.reason,
            variant: Variant::Full,
            funded: case["funded"].as_bool().unwrap(),
            short_usd: Decimal::ZERO,
            legs,
            caps: p.config.caps.clone(),
            cutoff_at: p.now,
            created_at: p.now,
            plan_hash: String::new(),
        };
        let ctx: InvariantContext = invariant_context(&input).unwrap();
        let (bad, over) = all_violations(&plan, &p.snapshot, &p.target, &ctx).unwrap();
        let ours: BTreeSet<String> = bad.iter().map(|v| letter(v).to_string()).collect();
        diff(
            "invariantViolations",
            format!("{ours:?}"),
            format!("{:?}", set(&exp["invariantViolations"])),
        );
        diff(
            "capExceeded",
            over.to_string(),
            exp["capExceeded"].to_string(),
        );
        return diffs;
    }

    // blocked: the same set the verifier reports (its gates also carry OWNER_HALT and CONFIG_INVALID)
    let mut blocked: BTreeSet<String> = BTreeSet::new();
    if p.config_valid {
        for c in gate(&p.snapshot, &p.target, &p.config, &p.context, p.now) {
            blocked.insert(c.as_str().to_string());
        }
    } else {
        blocked.insert("CONFIG_INVALID".into());
        // the verifier evaluates the other gates too
        for c in gate(&p.snapshot, &p.target, &p.config, &p.context, p.now) {
            blocked.insert(c.as_str().to_string());
        }
    }
    if p.halted {
        blocked.insert("OWNER_HALT".into());
    }
    if !blocked.is_empty() {
        diff(
            "blocked",
            format!("{blocked:?}"),
            format!("{:?}", set(&exp["blocked"])),
        );
        return diffs;
    }
    diff(
        "blocked",
        "{}".into(),
        format!("{:?}", set(&exp["blocked"])).replace("{}", "{}"),
    );
    let mut n = 0;
    let out = make_plan(&input, &mut || {
        n += 1;
        format!("{n:026}")
    });
    let (plans, display) = match out {
        Ok(Outcome::Plans { plans, display, .. }) => (plans, display),
        Ok(Outcome::NoAction) => {
            diff("triggered", "false".into(), exp["triggered"].to_string());
            return diffs;
        }
        Ok(other) => {
            diffs.push(format!("{name}: unexpected outcome {other:?}"));
            return diffs;
        }
        Err(PlanError::Invariant(v)) => {
            diff(
                "invariantViolations",
                format!("[{}]", letter(&v)),
                exp["invariantViolations"].to_string(),
            );
            return diffs;
        }
        Err(e) => {
            diffs.push(format!("{name}: error {e:?}"));
            return diffs;
        }
    };
    let want_variant = match case["variant"].as_str().unwrap() {
        "sellsOnly" => Variant::SellsOnly,
        "buysOnly" => Variant::BuysOnly,
        _ => Variant::Full,
    };
    let Some(plan) = plans.iter().find(|pl| pl.variant == want_variant) else {
        diff(
            "triggered",
            "no plan of that variant".into(),
            exp["triggered"].to_string(),
        );
        return diffs;
    };
    diff("triggered", "true".into(), exp["triggered"].to_string());
    diff("funded", plan.funded.to_string(), exp["funded"].to_string());
    diff(
        "shortUsd",
        plan.short_usd.to_string(),
        exp["shortUsd"].as_str().unwrap().to_string(),
    );
    let ours_legs = serde_json::to_value(&plan.legs).unwrap();
    diff("legs", ours_legs.to_string(), exp["legs"].to_string());
    diff(
        "cutoffAt",
        plan.cutoff_at.to_string(),
        exp["cutoffAt"].as_str().unwrap().to_string(),
    );
    diff(
        "targetHash",
        plan.target_hash.clone(),
        exp["targetHash"].as_str().unwrap().to_string(),
    );
    diff(
        "snapshotHash",
        plan.snapshot_hash.clone(),
        exp["snapshotHash"].as_str().unwrap().to_string(),
    );
    diff(
        "holdingsHash",
        plan.holdings_hash.clone(),
        exp["holdingsHash"].as_str().unwrap().to_string(),
    );
    diff(
        "planHash",
        plan.plan_hash.clone(),
        exp["planHash"].as_str().unwrap().to_string(),
    );
    diff(
        "capExceeded",
        display.contains(&Code::CapExceeded).to_string(),
        exp["capExceeded"].to_string(),
    );
    let _ = canon::hex(&[0]);
    diffs
}

#[test]
fn every_verifier_case_agrees() {
    let cases = cases();
    assert!(cases.len() >= 50, "{} cases", cases.len());
    let mut all = Vec::new();
    for c in &cases {
        all.extend(run(c));
    }
    assert!(
        all.is_empty(),
        "{} difference(s) in {} cases:\n{}",
        all.len(),
        cases.len(),
        all.join("\n")
    );
}
