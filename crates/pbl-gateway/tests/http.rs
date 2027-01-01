//! The HTTP surface (section 8.12, W1-W7, T3): sessions, Host/Origin rules, response shapes against the example files, secret
//! markers, enrollment, step-up for target changes, static files and the policy header.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;
use serde_json::Value;
use std::collections::BTreeSet;

/// The F26 world (an open order three days old and a filled one from today) with every time on the fake's fixed clock.
fn f26_fixed() -> Scenario {
    let mut s = Scenario::baseline_fixed(T0);
    let day = 86_400_000;
    let mut open = pbl_toss_fake::OrderSpec::pending("SPY", "BUY", 2, "498.00", T0 - 3 * day);
    open.order_id = "FAKE-ORD-F26-OPEN".into();
    let mut today = pbl_toss_fake::OrderSpec::pending("QQQ", "SELL", 1, "431.00", T0 - 1_000);
    today.order_id = "FAKE-ORD-F26-TODAY".into();
    today.status = "FILLED".into();
    today.filled_quantity = today.quantity;
    today.avg_fill_price = today.price;
    today.filled_at_ms = Some(T0 - 30_000);
    s.orders.push(open);
    s.orders.push(today);
    s
}

fn example(name: &str) -> Value {
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("api/examples")
        .join(name);
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

/// `a.b[].c` style paths of every key in a JSON value; an array contributes the paths of its elements under `[]`.
fn paths(v: &Value, prefix: &str, out: &mut BTreeSet<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                let p = if prefix.is_empty() {
                    k.clone()
                } else {
                    format!("{prefix}.{k}")
                };
                out.insert(p.clone());
                paths(x, &p, out);
            }
        }
        Value::Array(a) => {
            for x in a {
                paths(x, &format!("{prefix}[]"), out);
            }
        }
        _ => {}
    }
}

fn path_set(v: &Value) -> BTreeSet<String> {
    let mut s = BTreeSet::new();
    paths(v, "", &mut s);
    s
}

/// W7: the response's key set is the example's. Keys under an array the response leaves empty cannot show, and `optional`
/// names keys the contract marks with `?`.
fn same_shape(resp: &Value, example: &Value, optional: &[&str]) {
    let got = path_set(resp);
    let want = path_set(example);
    for p in &got {
        assert!(
            want.contains(p),
            "response has a key the contract does not: {p}"
        );
    }
    for p in &want {
        if got.contains(p) || optional.contains(&p.as_str()) {
            continue;
        }
        // under an empty array in the response?
        let under_empty = p.match_indices("[]").any(|(i, _)| {
            let arr_path = &p[..i];
            let mut cur = resp;
            for seg in arr_path.split('.').filter(|s| !s.is_empty()) {
                let seg = seg.replace("[]", "");
                cur = &cur[seg.as_str()];
            }
            cur.as_array().is_some_and(|a| a.is_empty())
        });
        assert!(
            under_empty,
            "the contract key {p} is missing from the response"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn every_api_path_needs_a_session() {
    let w = start_web(fixed()).await;
    for (m, p) in [
        ("GET", "/api/v1/status"),
        ("GET", "/api/v1/account"),
        ("GET", "/api/v1/plans/current"),
        ("GET", "/api/v1/contribution?usd=100"),
        ("GET", "/api/v1/log"),
        ("GET", "/api/v1/fills/summary"),
        ("POST", "/api/v1/halt"),
        ("POST", "/api/v1/plans/x/skip"),
        ("POST", "/api/v1/target"),
        ("DELETE", "/api/v1/target/pending"),
        ("POST", "/api/v1/push/subscribe"),
        ("POST", "/api/v1/auth/logout"),
    ] {
        let r = w.req(m, p, None, Some("{}")).await;
        assert_eq!(r.status, 401, "{m} {p}");
        assert_eq!(r.json()["error"], "SESSION_REQUIRED");
    }
    // a forged or malformed cookie is no better
    let r = w.req("GET", "/api/v1/status", Some("forged"), None).await;
    assert_eq!(r.status, 401);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_host_is_refused_everywhere() {
    let w = start_web(fixed()).await;
    let cookie = w.login().await;
    for path in ["/", "/api/v1/status", "/data/series.json"] {
        let r = w
            .raw(
                "GET",
                path,
                &[
                    ("host", "127.0.0.1:8787".into()),
                    ("cookie", format!("__Host-pbl={cookie}")),
                ],
                None,
            )
            .await;
        assert_eq!(r.status, 403, "{path}");
        assert_eq!(r.json()["error"], "ORIGIN_MISMATCH");
    }
    let r = w.raw("GET", "/", &[], None).await;
    assert_eq!(r.status, 403, "no Host at all");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_state_change_needs_the_serve_origin_and_the_marker() {
    let w = start_web(fixed()).await;
    let cookie = w.login().await;
    let c = ("cookie", format!("__Host-pbl={cookie}"));
    let host = ("host", HOST.to_string());
    // no Origin
    let r = w
        .raw(
            "POST",
            "/api/v1/halt",
            &[host.clone(), c.clone(), ("x-pbl-request", "1".into())],
            None,
        )
        .await;
    assert_eq!(r.status, 403);
    // another Origin
    let r = w
        .raw(
            "POST",
            "/api/v1/halt",
            &[
                host.clone(),
                c.clone(),
                ("origin", "https://evil.example".into()),
                ("x-pbl-request", "1".into()),
            ],
            None,
        )
        .await;
    assert_eq!(r.status, 403);
    // no marker
    let r = w
        .raw(
            "POST",
            "/api/v1/halt",
            &[host.clone(), c.clone(), ("origin", ORIGIN.into())],
            None,
        )
        .await;
    assert_eq!(r.status, 403);
    // a cross-origin GET is refused too
    let r = w
        .raw(
            "GET",
            "/api/v1/status",
            &[
                host.clone(),
                c.clone(),
                ("origin", "https://evil.example".into()),
            ],
            None,
        )
        .await;
    assert_eq!(r.status, 403);
    assert!(!w.h.halt_codes().contains(&Code::OwnerHalt));
    // the right headers go through
    let r = w.req("POST", "/api/v1/halt", Some(&cookie), None).await;
    assert_eq!(r.status, 204);
    assert!(w.h.halt_codes().contains(&Code::OwnerHalt));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_forged_serve_identity_changes_nothing() {
    let w = start_web_with(fixed(), Some("owner@example.com"), None).await;
    // another login name is refused at the door
    let r = w
        .raw(
            "GET",
            "/",
            &[
                ("host", HOST.into()),
                ("tailscale-user-login", "someone@else.example".into()),
            ],
            None,
        )
        .await;
    assert_eq!(r.status, 403);
    // the owner's name opens the door and nothing more: the API still wants a session
    let r = w
        .raw(
            "GET",
            "/api/v1/status",
            &[
                ("host", HOST.into()),
                ("tailscale-user-login", "owner@example.com".into()),
            ],
            None,
        )
        .await;
    assert_eq!(r.status, 401);
}

#[tokio::test(flavor = "multi_thread")]
async fn enrollment_and_login_follow_the_rules() {
    let w = start_web(fixed()).await;
    // no code issued: nothing enrolls
    let r = w
        .req(
            "POST",
            "/api/v1/enroll/options",
            None,
            Some(r#"{"code":"deadbeef"}"#),
        )
        .await;
    assert_eq!(r.status, 403);
    assert_eq!(r.json()["error"], "ENROLL_CODE_INVALID");
    // login with no credential at all
    let r = w.req("POST", "/api/v1/auth/options", None, None).await;
    assert_eq!(r.status, 403);

    let cookie = w.login().await;
    assert!(!cookie.is_empty());
    assert_eq!(w.h.count("PASSKEY_ENROLLED"), 1);
    // the code was single use
    let (code, _) = w.app.auth.issue_enroll_code(w.h.clock_ms());
    assert!(w.app.auth.has_enroll_code(w.h.clock_ms()));
    let _ = code;

    // the cookie's attributes (W3)
    let o = w.req("POST", "/api/v1/auth/options", None, None).await;
    let ch = o.json()["publicKey"]["challenge"]
        .as_str()
        .unwrap()
        .to_string();
    let v = w
        .req(
            "POST",
            "/api/v1/auth/verify",
            None,
            Some(&format!(
                r#"{{"credential":{{"id":"cred-1","uv":true,"challenge":"{ch}"}}}}"#
            )),
        )
        .await;
    let sc = v.header("set-cookie").unwrap();
    for part in [
        "__Host-pbl=",
        "Secure",
        "HttpOnly",
        "SameSite=Strict",
        "Path=/",
        "Max-Age=604800",
    ] {
        assert!(sc.contains(part), "{sc}");
    }
    assert!(!sc.to_ascii_lowercase().contains("domain"));

    // user verification is required: UV=0 makes no session
    assert!(w.login_with("cred-1", false).await.is_none());
    // an unknown credential neither
    assert!(w.login_with("cred-9", true).await.is_none());
    // a challenge works once
    let o = w.req("POST", "/api/v1/auth/options", None, None).await;
    let ch = o.json()["publicKey"]["challenge"]
        .as_str()
        .unwrap()
        .to_string();
    let body = format!(r#"{{"credential":{{"id":"cred-1","uv":true,"challenge":"{ch}"}}}}"#);
    assert_eq!(
        w.req("POST", "/api/v1/auth/verify", None, Some(&body))
            .await
            .status,
        204
    );
    assert_eq!(
        w.req("POST", "/api/v1/auth/verify", None, Some(&body))
            .await
            .status,
        401
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn repeated_failed_logins_are_throttled() {
    let w = start_web(fixed()).await;
    w.login().await;
    for _ in 0..5 {
        assert!(w.login_with("cred-9", true).await.is_none());
    }
    let r = w.req("POST", "/api/v1/auth/options", None, None).await;
    assert_eq!(r.status, 429);
}

#[tokio::test(flavor = "multi_thread")]
async fn logout_and_revocation_end_sessions() {
    let w = start_web(fixed()).await;
    let a = w.login().await;
    let b = w.login_with("cred-1", true).await.unwrap();
    assert_eq!(
        w.req("GET", "/api/v1/status", Some(&a), None).await.status,
        200
    );
    assert_eq!(
        w.req("POST", "/api/v1/auth/logout", Some(&a), None)
            .await
            .status,
        204
    );
    assert_eq!(
        w.req("GET", "/api/v1/status", Some(&a), None).await.status,
        401
    );
    assert_eq!(
        w.req("GET", "/api/v1/status", Some(&b), None).await.status,
        200
    );
    // SESSIONS_REVOKED on the chain kills every older session
    w.h.advance(1_000);
    {
        let mut core = w.h.gw.core.lock().unwrap();
        let now = w.h.gw.clock.now();
        core.commit(
            now,
            &Event::SessionsRevoked(pbl_account::event::SessionsRevoked {}),
        )
        .unwrap();
    }
    assert_eq!(
        w.req("GET", "/api/v1/status", Some(&b), None).await.status,
        401
    );
    // a session made afterwards works
    w.h.advance(1_000);
    let c = w.login_with("cred-1", true).await.unwrap();
    assert_eq!(
        w.req("GET", "/api/v1/status", Some(&c), None).await.status,
        200
    );
    // revoking the credential ends its sessions at once
    assert!(w.app.auth.revoke_cred("cred-1"));
    assert_eq!(
        w.req("GET", "/api/v1/status", Some(&c), None).await.status,
        401
    );
}

async fn with_plan() -> Web {
    let w = start_web(fixed()).await;
    w.h.gw.propose_target(target_3()).unwrap();
    w.h.past_first_reconcile_grace();
    let r = w.h.check(CheckKind::Regular).await;
    assert_eq!(r.proposed.len(), 1, "{:?}", r.codes);
    w
}

#[tokio::test(flavor = "multi_thread")]
async fn responses_have_the_contract_keys() {
    let w = with_plan().await;
    let cookie = w.login().await;
    let get = |p: &'static str| {
        let c = cookie.clone();
        let w = &w;
        async move {
            let r = w.req("GET", p, Some(&c), None).await;
            assert_eq!(r.status, 200, "{p} {}", r.text());
            r.json()
        }
    };
    same_shape(
        &get("/api/v1/status").await,
        &example("status.json"),
        &["targetPending.effectiveAt"],
    );
    same_shape(&get("/api/v1/account").await, &example("account.json"), &[]);
    let plan = get("/api/v1/plans/current").await;
    same_shape(&plan, &example("plans-current.json"), &[]);
    assert_eq!(plan["plan"]["state"], "PROPOSED");
    same_shape(
        &get("/api/v1/contribution?usd=500").await,
        &example("contribution.json"),
        &[],
    );
    same_shape(
        &get("/api/v1/log").await,
        &example("log.json"),
        &[
            "items[].symbol",
            "items[].side",
            "items[].qty",
            "items[].priceUsd",
            "items[].diffPct",
            "items[].closeDiffPct",
        ],
    );
    same_shape(
        &get("/api/v1/fills/summary").await,
        &example("fills-summary.json"),
        &["meanCloseDiffPct"],
    );
    let key = pbl_notify::VapidKey::from_private_bytes(
        &pbl_notify::VapidKey::generate_private_bytes().unwrap(),
        "mailto:o@example.invalid",
    )
    .unwrap();
    w.app.webpush.set_public_key(key.public_key_b64());
    same_shape(
        &get("/api/v1/push/key").await,
        &example("push-key.json"),
        &[],
    );
    // the life plan: the gateway does not interpret it, so the example's plan is an empty object
    assert_eq!(
        get("/api/v1/life-plan").await,
        example("life-plan.none.json")
    );
    let r = w
        .req(
            "PUT",
            "/api/v1/life-plan?version=0",
            Some(&cookie),
            Some("{}"),
        )
        .await;
    same_shape(&r.json(), &example("life-plan-saved.json"), &[]);
    same_shape(
        &get("/api/v1/life-plan").await,
        &example("life-plan.json"),
        &[],
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn no_plan_answers_null() {
    let w = start_web(fixed()).await;
    let cookie = w.login().await;
    let r = w
        .req("GET", "/api/v1/plans/current", Some(&cookie), None)
        .await;
    assert_eq!(r.json(), example("plans-current.none.json"));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_executing_plan_is_the_current_plan_past_its_cutoff() {
    let w = with_plan().await;
    let cookie = w.login().await;
    let shown = w
        .req("GET", "/api/v1/plans/current", Some(&cookie), None)
        .await
        .json();
    // the owner places every leg of the shown plan; the next check binds them all (P13)
    for leg in shown["plan"]["legs"].as_array().unwrap() {
        w.h.ctl.inject_manual_order(
            leg["symbol"].as_str().unwrap(),
            leg["side"].as_str().unwrap(),
            leg["qty"].as_i64().unwrap(),
            leg["limitPriceUsd"].as_str().unwrap(),
        );
    }
    w.h.advance(60_000);
    w.h.check(CheckKind::Probe).await;
    // past the cutoff (15:00 New York, 20:00Z; T0 is 16:00Z) and before the close
    w.h.advance(4 * 3_600_000 + 10 * 60_000);
    w.h.check(CheckKind::Probe).await;
    let plan = w
        .req("GET", "/api/v1/plans/current", Some(&cookie), None)
        .await
        .json();
    assert_eq!(plan["plan"]["planId"], shown["plan"]["planId"]);
    assert_eq!(plan["plan"]["state"], "EXECUTING");
    assert!(
        plan["plan"]["legs"]
            .as_array()
            .unwrap()
            .iter()
            .all(|l| l["match"] == "matched"),
        "{plan}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_account_view_is_arithmetic_on_the_last_observation() {
    let w = with_plan().await;
    let cookie = w.login().await;
    let a = w
        .req("GET", "/api/v1/account", Some(&cookie), None)
        .await
        .json();
    // 10 SPY at 500, 5 QQQ at 430, 20 TLT at 95 and $1000 of cash
    assert_eq!(a["totalUsd"], "10050.00");
    assert_eq!(a["cashUsd"], "1000.00");
    assert_eq!(a["stale"], false);
    let p = a["positions"].as_array().unwrap();
    let qqq = p.iter().find(|x| x["symbol"] == "QQQ").unwrap();
    assert_eq!(qqq["valueUsd"], "2150.00");
    assert_eq!(qqq["targetPct"], 30.0);
    assert_eq!(qqq["lowerPct"], 25.0);
    assert_eq!(qqq["upperPct"], 35.0);
    assert_eq!(qqq["band"], "below");
    assert_eq!(
        p.iter().find(|x| x["symbol"] == "SPY").unwrap()["band"],
        "above"
    );
    assert_eq!(
        p.iter().find(|x| x["symbol"] == "TLT").unwrap()["band"],
        "inside"
    );
    assert_eq!(a["curve"].as_array().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_account_says_whether_its_target_judges_by_a_band() {
    use pbl_account::target::{Period, Policy, Rule};
    let policy = Policy::Full;
    let calendar = || Rule::Calendar {
        period: Period::Monthly,
    };
    let band = |band_bp| Rule::Band { band_bp, policy };
    let composite = Rule::Composite {
        band_bp: 500,
        policy,
    };
    let interval = Rule::Interval {
        months: 3,
        start_month: "2020-01".into(),
    };
    // (rule, limits of QQQ, bandRule, its lowerPct, its upperPct, its band); QQQ weighs 23.76% against a target of 30%
    let limits = Some((2500, 3500));
    for (rule, limits, judged, lower, upper, verdict) in [
        (band(500), None, true, 25.0, 35.0, "below"),
        (band(0), None, true, 30.0, 30.0, "below"),
        (composite, None, true, 25.0, 35.0, "below"),
        (calendar(), None, false, 30.0, 30.0, "inside"),
        (interval, None, false, 30.0, 30.0, "inside"),
        (Rule::None {}, None, false, 30.0, 30.0, "inside"),
        // limits written on the asset go out as they are, and nothing judges them
        (calendar(), limits, false, 25.0, 35.0, "inside"),
    ] {
        let name = format!("{rule:?} {limits:?}");
        let w = start_web(fixed()).await;
        let mut target = target_3();
        target.rule = rule;
        if let Some((lo, up)) = limits {
            target.assets[0].lower_bp = Some(lo);
            target.assets[0].upper_bp = Some(up);
        }
        w.h.gw.propose_target(target).unwrap();
        w.h.past_first_reconcile_grace();
        w.h.check(CheckKind::Regular).await;
        let cookie = w.login().await;
        let a = w
            .req("GET", "/api/v1/account", Some(&cookie), None)
            .await
            .json();
        assert_eq!(a["bandRule"], judged, "{name}");
        let p = a["positions"].as_array().unwrap();
        let qqq = p.iter().find(|x| x["symbol"] == "QQQ").unwrap();
        assert_eq!(qqq["lowerPct"], lower, "{name}");
        assert_eq!(qqq["upperPct"], upper, "{name}");
        assert_eq!(qqq["band"], verdict, "{name}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_account_has_no_band_rule_without_a_target_and_says_it_before_the_first_observation() {
    let w = start_web(fixed()).await;
    let cookie = w.login().await;
    let account = || async {
        w.req("GET", "/api/v1/account", Some(&cookie), None)
            .await
            .json()
    };
    let unread = account().await;
    assert_eq!(unread["asOf"], Value::Null);
    assert_eq!(unread["bandRule"], false);
    w.h.past_first_reconcile_grace();
    w.h.check(CheckKind::Regular).await;
    let read = account().await;
    assert_ne!(read["asOf"], Value::Null);
    assert_eq!(read["bandRule"], false);
    for p in read["positions"].as_array().unwrap() {
        assert_eq!(p["band"], "untracked");
    }
    // the field is about the rule, so it does not wait for an observation
    let w = start_web(fixed()).await;
    w.h.gw.propose_target(target_3()).unwrap();
    let cookie = w.login().await;
    let unread = w
        .req("GET", "/api/v1/account", Some(&cookie), None)
        .await
        .json();
    assert_eq!(unread["asOf"], Value::Null);
    assert_eq!(unread["bandRule"], true);
}

#[tokio::test(flavor = "multi_thread")]
async fn contribution_preview_sizes_from_the_last_observation() {
    let w = with_plan().await;
    let cookie = w.login().await;
    let r = w
        .req("GET", "/api/v1/contribution?usd=2000", Some(&cookie), None)
        .await
        .json();
    assert_eq!(r["usd"], "2000");
    let legs = r["legs"].as_array().unwrap();
    assert!(!legs.is_empty());
    let spent: f64 = legs
        .iter()
        .map(|l| l["costUsd"].as_str().unwrap().parse::<f64>().unwrap())
        .sum();
    let left: f64 = r["leftUsd"].as_str().unwrap().parse().unwrap();
    assert!((spent + left - 2000.0).abs() < 0.01, "{spent} {left}");
    for bad in ["", "abc", "-5", "0", "1e3"] {
        let r = w
            .req(
                "GET",
                &format!("/api/v1/contribution?usd={bad}"),
                Some(&cookie),
                None,
            )
            .await;
        assert_eq!(r.status, 400, "{bad}");
    }
    assert_eq!(
        w.req("GET", "/api/v1/contribution", Some(&cookie), None)
            .await
            .status,
        400
    );
    assert_eq!(w.h.ctl.post_order_count(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn skipping_a_plan_and_halting_from_the_phone() {
    let w = with_plan().await;
    let cookie = w.login().await;
    let plan = w
        .req("GET", "/api/v1/plans/current", Some(&cookie), None)
        .await
        .json();
    let id = plan["plan"]["planId"].as_str().unwrap().to_string();
    assert_eq!(
        w.req("POST", "/api/v1/plans/nope/skip", Some(&cookie), None)
            .await
            .status,
        404
    );
    assert_eq!(
        w.req(
            "POST",
            &format!("/api/v1/plans/{id}/skip"),
            Some(&cookie),
            None
        )
        .await
        .status,
        204
    );
    assert_eq!(
        w.req(
            "POST",
            &format!("/api/v1/plans/{id}/skip"),
            Some(&cookie),
            None
        )
        .await
        .status,
        409
    );
    let plan = w
        .req("GET", "/api/v1/plans/current", Some(&cookie), None)
        .await
        .json();
    assert_eq!(plan["plan"]["state"], "SKIPPED");

    assert_eq!(
        w.req("POST", "/api/v1/halt", Some(&cookie), None)
            .await
            .status,
        204
    );
    let st = w
        .req("GET", "/api/v1/status", Some(&cookie), None)
        .await
        .json();
    assert_eq!(st["halted"], true);
    assert_eq!(st["haltCodes"], serde_json::json!(["OWNER_HALT"]));
    assert_eq!(st["haltedBy"], "owner-phone");
    // there is no way to resume over HTTP (H4)
    for p in ["/api/v1/resume", "/api/v1/ack", "/api/v1/admin/resume"] {
        let r = w.req("POST", p, Some(&cookie), Some("{}")).await;
        assert_eq!(r.status, 404, "{p}");
    }
    assert!(w.h.halt_codes().contains(&Code::OwnerHalt));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_target_change_needs_a_fresh_signature_each_time() {
    let w = start_web(fixed()).await;
    let cookie = w.login().await;
    let t = serde_json::to_string(&target_3()).unwrap();
    // the session alone is not enough (T3)
    let r = w
        .req("POST", "/api/v1/target", Some(&cookie), Some(&t))
        .await;
    assert_eq!(r.status, 403);
    assert_eq!(r.json()["error"], "UV_REQUIRED");
    assert!(w.h.gw.core.lock().unwrap().view.target.is_none());
    // a fresh signature: the first target is valid at once
    w.step_up(&cookie).await;
    let r = w
        .req("POST", "/api/v1/target", Some(&cookie), Some(&t))
        .await;
    assert_eq!(r.status, 200, "{}", r.text());
    assert_eq!(
        r.json()["effectiveAt"],
        pbl_account::time::Millis(w.h.clock_ms()).to_string()
    );
    assert!(w.h.gw.core.lock().unwrap().view.target.is_some());
    // the signature was used up
    let mut changed = target_3();
    changed.assets[0].weight_bp = 2500;
    changed.assets[1].weight_bp = 5500;
    let c = serde_json::to_string(&changed).unwrap();
    assert_eq!(
        w.req("POST", "/api/v1/target", Some(&cookie), Some(&c))
            .await
            .status,
        403
    );
    // an invalid target does not burn the signature, and is a 400
    w.step_up(&cookie).await;
    assert_eq!(
        w.req(
            "POST",
            "/api/v1/target",
            Some(&cookie),
            Some(r#"{"assets":[]}"#)
        )
        .await
        .status,
        400
    );
    let r = w
        .req("POST", "/api/v1/target", Some(&cookie), Some(&c))
        .await;
    assert_eq!(r.status, 200, "{}", r.text());
    // the change waits 72 hours and shows as pending (T2)
    assert_eq!(
        r.json()["effectiveAt"],
        pbl_account::time::Millis(w.h.clock_ms() + 72 * 3_600_000).to_string()
    );
    let st = w
        .req("GET", "/api/v1/status", Some(&cookie), None)
        .await
        .json();
    assert!(st["targetPending"]["effectiveAt"].is_string());
    // and can be cancelled from the phone without a signature (tests/cancel_target.rs has the refusals)
    let p = w
        .req("GET", "/api/v1/target", Some(&cookie), None)
        .await
        .json()["pending"]
        .clone();
    let cancel = format!(
        "/api/v1/target/pending?targetHashPrefix={}&effectiveAt={}",
        p["targetHashPrefix"].as_str().unwrap(),
        p["effectiveAt"].as_str().unwrap()
    );
    assert_eq!(
        w.req("DELETE", &cancel, Some(&cookie), None).await.status,
        204
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_push_key_is_the_public_vapid_key_and_nothing_else() {
    use base64::Engine;
    let w = start_web(fixed()).await;
    // a session is needed
    let r = w.req("GET", "/api/v1/push/key", None, None).await;
    assert_eq!(r.status, 401);
    assert_eq!(r.json()["error"], "SESSION_REQUIRED");
    let cookie = w.login().await;
    // no key installed (the Keychain was unavailable): a plain 404, never a made-up key
    let r = w.req("GET", "/api/v1/push/key", Some(&cookie), None).await;
    assert_eq!(r.status, 404);
    assert_eq!(r.json()["error"], "no-push-key");

    let private = pbl_notify::VapidKey::generate_private_bytes().unwrap();
    let key =
        pbl_notify::VapidKey::from_private_bytes(&private, "mailto:owner@example.invalid").unwrap();
    w.app.webpush.set_public_key(key.public_key_b64());
    let r = w.req("GET", "/api/v1/push/key", Some(&cookie), None).await;
    assert_eq!(r.status, 200);
    let body = r.json();
    // exactly one key, and it is the contract's
    assert_eq!(body.as_object().unwrap().len(), 1);
    let k = body["publicKey"].as_str().unwrap();
    assert!(
        !k.contains('=') && !k.contains('+') && !k.contains('/'),
        "base64url without padding"
    );
    let point = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(k)
        .unwrap();
    assert_eq!(point.len(), 65, "an uncompressed P-256 point");
    assert_eq!(point[0], 0x04);
    // the private key is in no form in the answer, headers included (W2)
    let all = format!("{}{:?}", r.text(), r.headers);
    let hex: String = private.iter().map(|b| format!("{b:02x}")).collect();
    let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(private);
    assert!(!all.contains(&hex) && !all.contains(&b64));
    // read only
    assert_eq!(
        w.req("POST", "/api/v1/push/key", Some(&cookie), Some("{}"))
            .await
            .status,
        405
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn push_subscriptions_are_validated() {
    let w = start_web(fixed()).await;
    let cookie = w.login().await;
    let r = w
        .req(
            "POST",
            "/api/v1/push/subscribe",
            Some(&cookie),
            Some(r#"{"endpoint":"nonsense"}"#),
        )
        .await;
    assert_eq!(r.status, 400);
    let r = w
        .req(
            "POST",
            "/api/v1/push/subscribe",
            Some(&cookie),
            Some(r#"{"endpoint":"https://evil.example/x","keys":{"p256dh":"AA","auth":"AA"}}"#),
        )
        .await;
    assert_eq!(
        r.status, 400,
        "an endpoint outside the push hosts is not stored"
    );
    assert_eq!(w.app.webpush.count(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_log_pages_and_filters_without_leaking_ids() {
    let w = start_web(f26_fixed()).await;
    w.h.past_first_reconcile_grace();
    // the first fill is waited for (R7), and a waiting check writes two events only
    for _ in 0..26 {
        w.h.check(CheckKind::Probe).await;
        w.h.advance(1_000);
    }
    let cookie = w.login().await;
    let first = w
        .req("GET", "/api/v1/log", Some(&cookie), None)
        .await
        .json();
    let items = first["items"].as_array().unwrap();
    assert_eq!(items.len(), 50);
    let next = first["next"].as_u64().expect("more pages");
    let page2 = w
        .req(
            "GET",
            &format!("/api/v1/log?before={next}"),
            Some(&cookie),
            None,
        )
        .await
        .json();
    let seqs: Vec<u64> = items
        .iter()
        .chain(page2["items"].as_array().unwrap())
        .map(|i| i["seq"].as_u64().unwrap())
        .collect();
    assert!(
        seqs.windows(2).all(|p| p[0] > p[1]),
        "newest first, no repeats"
    );
    let only = w
        .req("GET", "/api/v1/log?kind=HALT", Some(&cookie), None)
        .await
        .json();
    assert!(
        only["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|i| i["kind"] == "HALT")
    );
    assert_eq!(only["items"].as_array().unwrap().len(), 1);
    assert_eq!(
        w.req("GET", "/api/v1/log?kind=NOPE", Some(&cookie), None)
            .await
            .status,
        400
    );
    assert_eq!(
        w.req("GET", "/api/v1/log?before=x", Some(&cookie), None)
            .await
            .status,
        400
    );
}

/// W7: the markers the fake planted (its token, account number, client id and secret, order ids) appear in no response.
#[tokio::test(flavor = "multi_thread")]
async fn no_secret_marker_reaches_any_response() {
    let w = start_web(f26_fixed()).await;
    w.h.gw.propose_target(target_3()).unwrap();
    w.h.past_first_reconcile_grace();
    w.h.check(CheckKind::Regular).await;
    let cookie = w.login().await;
    let mut markers = w.h.ctl.canaries();
    markers.extend(
        [
            pbl_toss_fake::FAKE_ACCOUNT_NO,
            pbl_toss_fake::FAKE_CLIENT_ID,
            pbl_toss_fake::FAKE_CLIENT_SECRET,
            "FAKE-ORD-F26-OPEN",
            "FAKE-ORD-F26-TODAY",
            "7000001",
        ]
        .map(String::from),
    );
    assert!(markers.len() >= 6);
    let mut bodies = String::new();
    for p in [
        "/api/v1/status",
        "/api/v1/account",
        "/api/v1/plans/current",
        "/api/v1/contribution?usd=100",
        "/api/v1/log",
        "/api/v1/log?kind=EXTERNAL_ORDER",
        "/api/v1/fills/summary",
        "/api/v1/tax/estimate",
        "/",
        "/data/series.json",
        "/missing",
    ] {
        let r = w.req("GET", p, Some(&cookie), None).await;
        bodies.push_str(&r.text());
        for (k, v) in &r.headers {
            bodies.push_str(k);
            bodies.push_str(v);
        }
    }
    for m in &markers {
        assert!(
            !bodies.contains(m.as_str()),
            "a response carries a planted marker"
        );
    }
    // and the order ids are not in the ledger log view even though the ledger has them
    assert!(w.h.count("EXTERNAL_ORDER") >= 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_app_is_served_without_login_under_the_policy() {
    let w = start_web(fixed()).await;
    let r = w.req("GET", "/", None, None).await;
    assert_eq!(r.status, 200);
    assert!(r.text().contains("lab"));
    assert!(r.header("content-type").unwrap().starts_with("text/html"));
    let csp = r.header("content-security-policy").unwrap();
    assert!(csp.contains("default-src 'self'") && csp.contains("connect-src 'self'"));
    assert_eq!(r.header("x-content-type-options"), Some("nosniff"));
    let r = w.req("GET", "/data/series.json", None, None).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.json(), serde_json::json!({"lab": true}));
    assert_eq!(r.header("content-type"), Some("application/json"));
    assert_eq!(r.header("cache-control"), Some("private, no-cache"));
    assert!(r.header("etag").is_some());
    // the policy is on errors too
    let r = w.req("GET", "/api/v1/status", None, None).await;
    assert_eq!(r.status, 401);
    assert!(r.header("content-security-policy").is_some());
    assert_eq!(r.header("cache-control"), Some("no-store"));
    // nothing leaves the app folder
    for p in [
        "/../Cargo.toml",
        "/%2e%2e/x",
        "/data/../../x",
        "/.git/config",
    ] {
        assert_eq!(w.req("GET", p, None, None).await.status, 404, "{p}");
    }
    // static paths take no writes
    assert_eq!(
        w.req("POST", "/index.html", None, Some("{}")).await.status,
        405
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_separate_data_dir_serves_only_data_requests_without_falling_back() {
    let data_dir = tempdir("separate-data");
    std::fs::write(data_dir.join("series.json"), r#"{"lab":"fresh"}"#).unwrap();
    std::fs::write(data_dir.join("index.html"), "not the app").unwrap();
    let w = start_web_with(fixed(), None, Some(&data_dir)).await;

    let series = w.req("GET", "/data/series.json", None, None).await;
    assert_eq!(series.status, 200);
    assert_eq!(series.json(), serde_json::json!({"lab": "fresh"}));
    assert_eq!(series.header("content-type"), Some("application/json"));
    assert_eq!(series.header("cache-control"), Some("private, no-cache"));
    assert!(series.header("etag").is_some());

    let html = w.req("GET", "/data/index.html", None, None).await;
    assert_eq!(html.status, 200);
    assert_eq!(
        html.header("content-type"),
        Some("application/octet-stream")
    );
    assert_eq!(html.header("x-content-type-options"), Some("nosniff"));
    assert_eq!(
        html.header("content-security-policy"),
        Some("sandbox; default-src 'none'")
    );

    let home = w.req("GET", "/", None, None).await;
    assert_eq!(home.status, 200);
    assert_eq!(home.text(), "<html><body>lab</body></html>");
    assert_eq!(w.req("GET", "/series.json", None, None).await.status, 404);
    assert_eq!(w.req("GET", "/data/", None, None).await.status, 404);

    std::fs::write(w.app_dir.join("data/old.json"), "{}").unwrap();
    let missing = w.req("GET", "/data/old.json", None, None).await;
    assert_eq!(missing.status, 404);
    assert_eq!(missing.header("cache-control"), Some("no-store"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_separate_data_dir_rejects_invalid_paths_and_non_files() {
    let parent = tempdir("data-paths");
    let data_dir = parent.join("served");
    std::fs::create_dir_all(data_dir.join("nested")).unwrap();
    std::fs::write(data_dir.join("nested/value.json"), "{}").unwrap();
    std::fs::write(data_dir.join(".hidden"), "hidden fixture").unwrap();
    std::fs::write(parent.join("marker.json"), "{}").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(parent.join("marker.json"), data_dir.join("link.json")).unwrap();
    let w = start_web_with(fixed(), None, Some(&data_dir)).await;

    assert_eq!(
        w.req("GET", "/data/nested/value.json", None, None)
            .await
            .status,
        200
    );
    for path in [
        "/data/../marker.json",
        "/data/%2e%2e/marker.json",
        "/data/.hidden",
        "/data/nested/",
        "/data//nested/value.json",
    ] {
        assert_eq!(w.req("GET", path, None, None).await.status, 404, "{path}");
    }
    #[cfg(unix)]
    assert_eq!(
        w.req("GET", "/data/link.json", None, None).await.status,
        404
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_data_dir_that_resolves_to_private_storage_is_skipped() {
    let parent = tempdir("data-root-change");
    let data_dir = parent.join("served");
    let w = start_web_with(fixed(), None, Some(&data_dir)).await;
    assert_eq!(
        w.req("GET", "/data/series.json", None, None).await.status,
        404
    );

    std::fs::write(w.h.dir.join("fixture.json"), "{}").unwrap();
    std::os::unix::fs::symlink(&w.h.dir, &data_dir).unwrap();
    assert_eq!(
        w.req("GET", "/data/fixture.json", None, None).await.status,
        404
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn get_target_shows_the_current_and_the_pending_target() {
    let w = start_web(fixed()).await;
    let cookie = w.login().await;
    let r = w.req("GET", "/api/v1/target", Some(&cookie), None).await;
    assert_eq!(r.status, 200);
    assert_eq!(
        r.json(),
        serde_json::json!({"current": null, "pending": null})
    );
    assert_eq!(w.req("GET", "/api/v1/target", None, None).await.status, 401);

    w.step_up(&cookie).await;
    let t = serde_json::to_string(&target_3()).unwrap();
    assert_eq!(
        w.req("POST", "/api/v1/target", Some(&cookie), Some(&t))
            .await
            .status,
        200
    );
    let r = w
        .req("GET", "/api/v1/target", Some(&cookie), None)
        .await
        .json();
    assert!(r["pending"].is_null());
    let cur = &r["current"];
    assert_eq!(cur["assets"].as_array().unwrap().len(), 3);
    assert_eq!(cur["assets"][0]["symbol"], "QQQ");
    assert_eq!(cur["assets"][0]["weightBp"], 3000);
    assert_eq!(
        cur["rule"],
        serde_json::json!({"kind": "band", "bandBp": 500, "policy": "full"})
    );
    assert_eq!(cur["cooldownHours"], 0);
    assert_eq!(cur["targetHashPrefix"].as_str().unwrap().len(), 8);
    assert_eq!(
        cur["effectiveAt"],
        pbl_account::time::Millis(w.h.clock_ms()).to_string()
    );

    // a change waits: both are shown
    let mut changed = target_3();
    changed.assets[0].weight_bp = 2500;
    changed.assets[1].weight_bp = 5500;
    w.step_up(&cookie).await;
    assert_eq!(
        w.req(
            "POST",
            "/api/v1/target",
            Some(&cookie),
            Some(&serde_json::to_string(&changed).unwrap())
        )
        .await
        .status,
        200
    );
    let r = w
        .req("GET", "/api/v1/target", Some(&cookie), None)
        .await
        .json();
    assert_eq!(r["current"]["assets"][0]["weightBp"], 3000);
    assert_eq!(r["pending"]["assets"][0]["weightBp"], 2500);
    assert_ne!(
        r["current"]["targetHashPrefix"],
        r["pending"]["targetHashPrefix"]
    );
    assert!(r["pending"]["proposedAt"].is_string() && r["pending"]["effectiveAt"].is_string());
    same_shape(
        &r,
        &example("target.json"),
        &[
            "current.assets[].lowerBp",
            "current.assets[].upperBp",
            "pending.assets[].lowerBp",
            "pending.assets[].upperBp",
        ],
    );
}

/// T5: `cooldownHours` is carried into the hash and never acts: the wait is `targetWaitHours`.
#[tokio::test(flavor = "multi_thread")]
async fn cooldown_hours_only_goes_into_the_hash() {
    let w = start_web(fixed()).await;
    let cookie = w.login().await;
    let mut a = target_3();
    a.cooldown_hours = 72;
    w.step_up(&cookie).await;
    assert_eq!(
        w.req(
            "POST",
            "/api/v1/target",
            Some(&cookie),
            Some(&serde_json::to_string(&a).unwrap())
        )
        .await
        .status,
        200
    );
    let mut b = a.clone();
    b.cooldown_hours = 0;
    w.step_up(&cookie).await;
    let r = w
        .req(
            "POST",
            "/api/v1/target",
            Some(&cookie),
            Some(&serde_json::to_string(&b).unwrap()),
        )
        .await;
    assert_eq!(r.status, 200, "a different value is a different target");
    assert_eq!(
        r.json()["effectiveAt"],
        pbl_account::time::Millis(w.h.clock_ms() + 72 * 3_600_000).to_string(),
        "the wait is targetWaitHours (72), whatever cooldownHours says"
    );
    assert_ne!(a.hash().unwrap(), b.hash().unwrap());
}

#[tokio::test(flavor = "multi_thread")]
async fn log_fill_rows_carry_the_side_and_an_adverse_positive_diff() {
    use pbl_account::snapshot::Side;
    // Only a funded plan's legs are bound, and only a bound order's fill has a reference price (P13, R8). With 20 SPY and $1000
    // the check is short of dollars: the funded plan is the `sellsOnly`, and its sell is the leg. With $100000 the `full` is
    // funded and buys only: its buy is the leg.
    for (cash, side) in [("1000", Side::Sell), ("100000", Side::Buy)] {
        let h = start(Scenario::baseline_fixed(T0)).await;
        h.ctl.set_holding("SPY", 20, "480");
        h.ctl.set_usd_buying_power(cash);
        h.gw.propose_target(target_3()).unwrap();
        h.past_first_reconcile_grace();
        let r = h.check(CheckKind::Regular).await;
        assert!(!r.proposed.is_empty(), "{:?}", r.codes);
        let leg =
            h.gw.core
                .lock()
                .unwrap()
                .view
                .proposed_plans()
                .filter(|p| p.plan.funded)
                .flat_map(|p| p.plan.legs.clone())
                .find(|l| l.side == side)
                .unwrap();
        // the fill is 1% worse than the reference
        let r = leg.ref_price_usd.micros();
        let worse = if side == Side::Buy {
            r + r / 100
        } else {
            r - r / 100
        };
        let worse = pbl_account::money::Decimal::from_micros(worse)
            .unwrap()
            .to_string();
        let name = if side == Side::Buy { "BUY" } else { "SELL" };
        let id = h.ctl.inject_manual_order(
            &leg.symbol,
            name,
            leg.qty as i64,
            &leg.limit_price_usd.to_string(),
        );
        h.advance(60_000);
        h.check(CheckKind::Probe).await;
        assert_eq!(h.count("MANUAL_MATCHED"), 1, "{name}");
        h.ctl.fill_order(&id, leg.qty as i64, &worse);
        h.ctl.close_order(&id);
        h.advance(60_000);
        h.check(CheckKind::Probe).await;
        let web = pbl_gateway::api::log(&h.gw, Some("FILL_OBSERVED"), None);
        let items = web["items"].as_array().unwrap();
        assert_eq!(items.len(), 1, "{web}");
        let it = &items[0];
        assert_eq!(
            it["diffPct"], 1.0,
            "a fill that cost 1% is +1.0 for a buy and for a sell: {it}"
        );
        assert_eq!(it["side"], name, "{it}");
        assert_eq!(
            it["symbol"],
            leg.symbol.as_str(),
            "a fill row names its symbol: {it}"
        );
    }
}

/// R-O6: the planted markers are also absent from the target and push-key answers, from every POST answer and from every error
/// body (401, 403, 404, 400, 405), and the session token and the push private key appear nowhere but where they belong.
#[tokio::test(flavor = "multi_thread")]
async fn no_marker_reaches_target_push_key_post_or_error_answers() {
    let w = start_web(f26_fixed()).await;
    w.h.gw.propose_target(target_3()).unwrap();
    w.h.past_first_reconcile_grace();
    w.h.check(CheckKind::Regular).await;
    let private = pbl_notify::VapidKey::generate_private_bytes().unwrap();
    let key =
        pbl_notify::VapidKey::from_private_bytes(&private, "mailto:o@example.invalid").unwrap();
    w.app.webpush.set_public_key(key.public_key_b64());
    let cookie = w.login().await;

    let mut markers = w.h.ctl.canaries();
    markers.extend(
        [
            pbl_toss_fake::FAKE_ACCOUNT_NO,
            pbl_toss_fake::FAKE_CLIENT_ID,
            pbl_toss_fake::FAKE_CLIENT_SECRET,
            "FAKE-ORD-F26-OPEN",
            "FAKE-ORD-F26-TODAY",
            "7000001",
            cookie.as_str(),
        ]
        .map(String::from),
    );
    {
        use base64::Engine;
        markers.push(private.iter().map(|b| format!("{b:02x}")).collect());
        markers.push(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(private));
    }
    let mut seen = String::new();
    let mut take = |r: Resp| {
        seen.push_str(&r.text());
        for (k, v) in &r.headers {
            seen.push_str(k);
            seen.push_str(v);
        }
        r.status
    };
    // reads
    for p in [
        "/api/v1/target",
        "/api/v1/push/key",
        "/api/v1/status",
        "/api/v1/log?kind=EXTERNAL_ORDER",
        "/api/v1/log?kind=NOPE",
        "/api/v1/contribution?usd=abc",
        "/api/v1/tax/estimate",
        "/api/v1/nothing",
        "/missing",
    ] {
        take(w.req("GET", p, Some(&cookie), None).await);
    }
    // state changes and their errors
    assert_eq!(
        take(
            w.req("POST", "/api/v1/plans/nope/skip", Some(&cookie), None)
                .await
        ),
        404
    );
    assert_eq!(
        take(
            w.req("POST", "/api/v1/target", Some(&cookie), Some("{garbage"))
                .await
        ),
        400
    );
    let t = serde_json::to_string(&target_3()).unwrap();
    assert_eq!(
        take(
            w.req("POST", "/api/v1/target", Some(&cookie), Some(&t))
                .await
        ),
        403
    );
    assert_eq!(
        take(
            w.req("POST", "/api/v1/push/subscribe", Some(&cookie), Some("{}"))
                .await
        ),
        400
    );
    assert_eq!(
        take(
            w.req("POST", "/api/v1/push/key", Some(&cookie), Some("{}"))
                .await
        ),
        405
    );
    assert_eq!(
        take(
            w.req(
                "POST",
                "/api/v1/enroll/options",
                None,
                Some(r#"{"code":"nope"}"#)
            )
            .await
        ),
        403
    );
    assert_eq!(
        take(w.req("POST", "/api/v1/auth/verify", None, Some("{}")).await),
        400
    );
    // refused at the door
    assert_eq!(take(w.req("GET", "/api/v1/status", None, None).await), 401);
    assert_eq!(take(w.req("POST", "/api/v1/halt", None, None).await), 401);
    assert_eq!(
        take(
            w.raw(
                "GET",
                "/api/v1/status",
                &[("host", "127.0.0.1:1".into())],
                None
            )
            .await
        ),
        403
    );
    assert_eq!(
        take(
            w.raw(
                "POST",
                "/api/v1/halt",
                &[
                    ("host", HOST.into()),
                    ("cookie", format!("__Host-pbl={cookie}"))
                ],
                None
            )
            .await
        ),
        403
    );
    // the success answers of the writes
    assert_eq!(
        take(w.req("POST", "/api/v1/halt", Some(&cookie), None).await),
        204
    );
    assert_eq!(
        take(
            w.req("POST", "/api/v1/auth/logout", Some(&cookie), None)
                .await
        ),
        204
    );
    // the logout answer expires the cookie with an empty value; the token itself is in no answer above
    for m in &markers {
        assert!(
            !seen.contains(m.as_str()),
            "a planted marker is in an answer"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn static_cache_control_etag_gzip_head_and_invalidation() {
    use flate2::read::GzDecoder;
    use std::io::Read;

    let w = start_web(fixed()).await;
    let assets_dir = w.app_dir.join("assets");
    std::fs::create_dir_all(&assets_dir).unwrap();

    // Large compressible JSON (> 1024 bytes)
    let large_json = format!(
        r#"{{"items":[{}]}}"#,
        (0..200)
            .map(|i| format!(r#"{{"id":{i},"name":"asset-{i}","value":123.456}}"#))
            .collect::<Vec<_>>()
            .join(",")
    );
    std::fs::write(w.app_dir.join("data/big.json"), &large_json).unwrap();
    // Hashed immutable assets
    let js_body = "export const hello = 'world';\n".repeat(100);
    std::fs::write(assets_dir.join("index-DaHEWX83.js"), &js_body).unwrap();
    let wasm_body: Vec<u8> = (0..4096).map(|i| (i % 16) as u8).collect();
    std::fs::write(assets_dir.join("pbl_wasm_bg-JKPy2CJ-.wasm"), &wasm_body).unwrap();
    // Root helper files
    std::fs::write(
        w.app_dir.join("theme-init.js"),
        "document.documentElement.dataset.theme='dark';",
    )
    .unwrap();
    std::fs::write(w.app_dir.join("sw.js"), "// service worker").unwrap();

    // 1. Cache-Control policies
    let home = w.raw("GET", "/", &[("host", HOST.into())], None).await;
    assert_eq!(home.status, 200);
    assert_eq!(home.header("cache-control"), Some("no-cache"));
    assert!(home.header("etag").is_some());

    for p in ["/index.html", "/theme-init.js", "/sw.js"] {
        let r = w.raw("GET", p, &[("host", HOST.into())], None).await;
        assert_eq!(r.status, 200, "{p}");
        assert_eq!(r.header("cache-control"), Some("no-cache"), "{p}");
        assert!(r.header("etag").is_some(), "{p}");
    }

    for p in [
        "/assets/index-DaHEWX83.js",
        "/assets/pbl_wasm_bg-JKPy2CJ-.wasm",
    ] {
        let r = w.raw("GET", p, &[("host", HOST.into())], None).await;
        assert_eq!(r.status, 200, "{p}");
        assert_eq!(
            r.header("cache-control"),
            Some("public, max-age=31536000, immutable"),
            "{p}"
        );
        assert!(r.header("etag").is_some(), "{p}");
        assert_eq!(r.header("vary"), Some("Accept-Encoding"), "{p}");
    }

    // 2. If-None-Match -> 304 Not Modified (single, list, *, mismatch -> 200)
    let big = w
        .raw("GET", "/data/big.json", &[("host", HOST.into())], None)
        .await;
    assert_eq!(big.status, 200);
    assert_eq!(big.header("cache-control"), Some("private, no-cache"));
    assert_eq!(big.header("content-encoding"), None);
    assert_eq!(big.header("vary"), Some("Accept-Encoding"));
    assert_eq!(big.text(), large_json);
    let etag = big.header("etag").unwrap().to_string();

    for inm in [
        etag.clone(),
        format!("\"other\", {etag}, \"third\""),
        "*".to_string(),
    ] {
        let r = w
            .raw(
                "GET",
                "/data/big.json",
                &[("host", HOST.into()), ("if-none-match", inm.clone())],
                None,
            )
            .await;
        assert_eq!(r.status, 304, "inm={inm}");
        assert!(r.body.is_empty(), "inm={inm}");
        assert_eq!(r.header("etag"), Some(etag.as_str()));
        assert_eq!(r.header("cache-control"), Some("private, no-cache"));
        assert_eq!(r.header("vary"), Some("Accept-Encoding"));
        assert!(r.header("content-security-policy").is_some());
    }

    let mismatch = w
        .raw(
            "GET",
            "/data/big.json",
            &[
                ("host", HOST.into()),
                ("if-none-match", "\"deadbeef\"".into()),
            ],
            None,
        )
        .await;
    assert_eq!(mismatch.status, 200);
    assert_eq!(mismatch.text(), large_json);

    // 3. Accept-Encoding: gzip negotiation
    let gz = w
        .raw(
            "GET",
            "/data/big.json",
            &[
                ("host", HOST.into()),
                ("accept-encoding", "gzip, deflate".into()),
            ],
            None,
        )
        .await;
    assert_eq!(gz.status, 200);
    assert_eq!(gz.header("content-encoding"), Some("gzip"));
    assert_eq!(gz.header("vary"), Some("Accept-Encoding"));
    assert_eq!(gz.header("etag"), Some(etag.as_str()));
    assert!(gz.body.len() < large_json.len());
    assert_eq!(
        gz.header("content-length"),
        Some(gz.body.len().to_string().as_str())
    );
    let mut decoded = String::new();
    GzDecoder::new(gz.body.as_slice())
        .read_to_string(&mut decoded)
        .unwrap();
    assert_eq!(decoded, large_json);

    // gzip;q=0 returns uncompressed
    let no_gz = w
        .raw(
            "GET",
            "/data/big.json",
            &[
                ("host", HOST.into()),
                ("accept-encoding", "gzip;q=0, br".into()),
            ],
            None,
        )
        .await;
    assert_eq!(no_gz.status, 200);
    assert_eq!(no_gz.header("content-encoding"), None);
    assert_eq!(no_gz.header("vary"), Some("Accept-Encoding"));
    assert_eq!(no_gz.text(), large_json);

    // Small file (< 1024 B) is not gzipped even when gzip is accepted
    let small = w
        .raw(
            "GET",
            "/data/series.json",
            &[("host", HOST.into()), ("accept-encoding", "gzip".into())],
            None,
        )
        .await;
    assert_eq!(small.status, 200);
    assert_eq!(small.header("content-encoding"), None);
    assert_eq!(small.header("vary"), Some("Accept-Encoding"));

    // 4. HEAD fast path returns accurate headers and empty body
    let head_raw = w
        .raw("HEAD", "/data/big.json", &[("host", HOST.into())], None)
        .await;
    assert_eq!(head_raw.status, 200);
    assert!(head_raw.body.is_empty());
    assert_eq!(head_raw.header("content-type"), Some("application/json"));
    assert_eq!(head_raw.header("etag"), Some(etag.as_str()));
    assert_eq!(head_raw.header("content-encoding"), None);
    assert_eq!(
        head_raw.header("content-length"),
        Some(large_json.len().to_string().as_str())
    );

    let head_gz = w
        .raw(
            "HEAD",
            "/data/big.json",
            &[("host", HOST.into()), ("accept-encoding", "gzip".into())],
            None,
        )
        .await;
    assert_eq!(head_gz.status, 200);
    assert!(head_gz.body.is_empty());
    assert_eq!(head_gz.header("content-encoding"), Some("gzip"));
    assert_eq!(
        head_gz.header("content-length"),
        Some(gz.body.len().to_string().as_str())
    );

    // 5. File replacement invalidates cache and changes ETag
    let updated_json = r#"{"replaced":true}"#;
    let tmp = w.app_dir.join("data/big.json.tmp");
    std::fs::write(&tmp, updated_json).unwrap();
    std::fs::rename(&tmp, w.app_dir.join("data/big.json")).unwrap();
    let after = w
        .raw(
            "GET",
            "/data/big.json",
            &[("host", HOST.into()), ("if-none-match", etag.clone())],
            None,
        )
        .await;
    assert_eq!(after.status, 200);
    assert_eq!(after.text(), updated_json);
    assert_ne!(after.header("etag"), Some(etag.as_str()));
}
