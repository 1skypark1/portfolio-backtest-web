//! The life plan file (docs/CONTRACT.md section 8.12, W8): real requests against the real router, and the ledger beside it.

mod common;

use common::*;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::Scenario;
use serde_json::{Value, json};

const PATH: &str = "/api/v1/life-plan";

async fn web() -> (Web, String) {
    let w = start_web(Scenario::baseline_fixed(T0)).await;
    let cookie = w.login().await;
    (w, cookie)
}

async fn get(w: &Web, cookie: &str) -> Resp {
    w.req("GET", PATH, Some(cookie), None).await
}

async fn put(w: &Web, cookie: &str, version: u64, plan: &str) -> Resp {
    w.req(
        "PUT",
        &format!("{PATH}?version={version}"),
        Some(cookie),
        Some(plan),
    )
    .await
}

async fn delete(w: &Web, cookie: &str, version: u64) -> Resp {
    w.req(
        "DELETE",
        &format!("{PATH}?version={version}"),
        Some(cookie),
        None,
    )
    .await
}

fn version_of(r: &Resp) -> u64 {
    assert_eq!(r.status, 200, "{}", r.text());
    r.json()["version"].as_u64().expect("a version number")
}

#[tokio::test(flavor = "multi_thread")]
async fn a_saved_plan_is_read_back_as_it_was_sent() {
    let (w, c) = web().await;
    let r = get(&w, &c).await;
    assert_eq!(r.status, 200, "{}", r.text());
    assert_eq!(r.json(), json!({"version": 0, "plan": Value::Null}));

    // key order, spacing and number spelling come back untouched: the gateway does not interpret the content
    let plan = r#"{ "zz": 1.50, "aa": [1e2, "원"], "nested": {"k": null} }"#;
    let v = version_of(&put(&w, &c, 0, plan).await);
    assert!(v > 0);
    let r = get(&w, &c).await;
    assert_eq!(version_of(&r), v);
    assert!(r.text().contains(plan), "{}", r.text());
}

fn stored(w: &Web) -> Option<Vec<u8>> {
    std::fs::read(w.h.dir.join("life-plan.json")).ok()
}

/// Every file of the storage folder whose name starts like the plan's.
fn plan_files(w: &Web) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(&w.h.dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with("life-plan"))
        .collect();
    names.sort();
    names
}

fn refused(r: &Resp, status: u16, word: &str) {
    assert_eq!(
        (r.status, r.json()["error"].as_str()),
        (status, Some(word)),
        "{}",
        r.text()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_is_read_written_or_deleted_without_a_session() {
    let (w, c) = web().await;
    version_of(&put(&w, &c, 0, r#"{"a":1}"#).await);
    let before = stored(&w);
    for cookie in [None, Some("forged")] {
        for (m, p) in [
            ("GET", PATH.to_string()),
            ("PUT", format!("{PATH}?version=0")),
            ("DELETE", format!("{PATH}?version=0")),
        ] {
            let r = w.req(m, &p, cookie, Some("{}")).await;
            refused(&r, 401, "SESSION_REQUIRED");
        }
    }
    assert_eq!(stored(&w), before);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_host_origin_and_marker_checks_apply_to_the_plan() {
    let (w, c) = web().await;
    let v = version_of(&put(&w, &c, 0, r#"{"a":1}"#).await);
    let before = stored(&w);
    let cookie = ("cookie", format!("__Host-pbl={c}"));
    let host = ("host", HOST.to_string());
    let origin = ("origin", ORIGIN.to_string());
    let marker = ("x-pbl-request", "1".to_string());
    let evil = ("origin", "https://evil.example".to_string());
    let path = format!("{PATH}?version={v}");
    for method in ["PUT", "DELETE"] {
        for headers in [
            // no Origin, another Origin, no marker, another Host
            vec![host.clone(), cookie.clone(), marker.clone()],
            vec![host.clone(), cookie.clone(), marker.clone(), evil.clone()],
            vec![host.clone(), cookie.clone(), origin.clone()],
            vec![
                ("host", "127.0.0.1:8787".to_string()),
                cookie.clone(),
                origin.clone(),
                marker.clone(),
            ],
        ] {
            let r = w.raw(method, &path, &headers, Some("{}")).await;
            refused(&r, 403, "ORIGIN_MISMATCH");
        }
    }
    let r = w
        .raw("GET", PATH, &[host.clone(), cookie.clone(), evil], None)
        .await;
    refused(&r, 403, "ORIGIN_MISMATCH");
    assert_eq!(stored(&w), before);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_write_or_delete_against_another_version_changes_nothing() {
    let (w, c) = web().await;
    let first = version_of(&put(&w, &c, 0, r#"{"a":1}"#).await);
    let second = version_of(&put(&w, &c, first, r#"{"a":2}"#).await);
    assert!(second > first);
    let before = stored(&w);
    for stale in [0, first, second + 1] {
        refused(
            &put(&w, &c, stale, r#"{"a":3}"#).await,
            409,
            "version-conflict",
        );
        refused(&delete(&w, &c, stale).await, 409, "version-conflict");
    }
    assert_eq!(stored(&w), before);
    for bad in ["", "?version=", "?version=-1", "?version=+1", "?version=x"] {
        let r = w
            .req("PUT", &format!("{PATH}{bad}"), Some(&c), Some("{}"))
            .await;
        refused(&r, 400, "invalid_version");
        let r = w
            .req("DELETE", &format!("{PATH}{bad}"), Some(&c), None)
            .await;
        refused(&r, 400, "invalid_version");
    }
    assert_eq!(stored(&w), before);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_number_is_not_given_again_after_a_delete() {
    let (w, c) = web().await;
    let old = version_of(&put(&w, &c, 0, r#"{"a":1}"#).await);
    assert_eq!(delete(&w, &c, old).await.status, 204);
    // the gateway's clock has not moved
    let new = version_of(&put(&w, &c, 0, r#"{"a":2}"#).await);
    assert!(
        new > old,
        "a device holding the deleted plan must not match"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn of_writes_made_together_against_one_version_one_succeeds() {
    let (w, c) = web().await;
    let mut v = 0;
    for _ in 0..10 {
        let plans: Vec<String> = (0..4).map(|i| format!("{{\"writer\":{i}}}")).collect();
        let (a, b, d, e) = tokio::join!(
            put(&w, &c, v, &plans[0]),
            put(&w, &c, v, &plans[1]),
            put(&w, &c, v, &plans[2]),
            put(&w, &c, v, &plans[3]),
        );
        let answers = [a, b, d, e];
        let won: Vec<usize> = (0..4).filter(|i| answers[*i].status == 200).collect();
        assert_eq!(won.len(), 1);
        assert!(answers.iter().all(|r| r.status == 200 || r.status == 409));
        v = version_of(&answers[won[0]]);
        let r = get(&w, &c).await;
        assert_eq!(r.json()["plan"]["writer"], json!(won[0]));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_json_object_within_the_size_is_saved() {
    let (w, c) = web().await;
    for body in [
        "",
        "null",
        "[]",
        "[{}]",
        "1",
        "\"{}\"",
        "{",
        "{}{}",
        "{} x",
        "{\"a\":1e999}",
        "{\"a\":\"\\ud800\"}",
    ] {
        refused(&put(&w, &c, 0, body).await, 400, "invalid_plan");
    }
    // exactly the limit is taken, one byte more is not, and neither is one past the router's own body limit
    let sized = |n: usize| format!("{{\"a\":\"{}\"}}", "x".repeat(n - 8));
    for n in [32 * 1024 + 1, 64 * 1024 + 1] {
        refused(&put(&w, &c, 0, &sized(n)).await, 413, "plan-too-large");
    }
    assert_eq!(stored(&w), None);
    let exact = sized(32 * 1024);
    assert_eq!(exact.len(), 32 * 1024);
    version_of(&put(&w, &c, 0, &exact).await);
    assert!(get(&w, &c).await.text().contains(&exact));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_file_is_private_and_replaced_rather_than_written_over() {
    use std::io::Read;
    use std::os::unix::fs::PermissionsExt;
    let (w, c) = web().await;
    let path = w.h.dir.join("life-plan.json");
    // a temporary file a death left behind, wide open
    let tmp = w.h.dir.join("life-plan.json.tmp");
    std::fs::write(&tmp, "{\"half").unwrap();
    std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o644)).unwrap();
    let v = version_of(&put(&w, &c, 0, r#"{"a":"old"}"#).await);
    assert_eq!(plan_files(&w), ["life-plan.json"]);
    let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&path), 0o600);

    // a reader of the old file keeps the whole old text: the save went to another file and was renamed over it
    let mut open = std::fs::File::open(&path).unwrap();
    version_of(&put(&w, &c, v, r#"{"a":"new"}"#).await);
    let mut seen = String::new();
    open.read_to_string(&mut seen).unwrap();
    assert!(seen.contains("old") && !seen.contains("new"), "{seen}");
    assert_eq!(mode(&path), 0o600);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_death_during_a_save_leaves_the_saved_plan_readable() {
    let (w, c) = web().await;
    let v = version_of(&put(&w, &c, 0, r#"{"a":1}"#).await);
    std::fs::write(w.h.dir.join("life-plan.json.tmp"), "{\"version\":99,\"pl").unwrap();
    assert_eq!(
        get(&w, &c).await.json(),
        json!({"version": v, "plan": {"a": 1}})
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_delete_leaves_no_content_in_the_folder() {
    let (w, c) = web().await;
    let v = version_of(&put(&w, &c, 0, r#"{"a":1}"#).await);
    std::fs::write(w.h.dir.join("life-plan.json.tmp"), "{\"left\":1}").unwrap();
    assert_eq!(delete(&w, &c, v).await.status, 204);
    assert_eq!(plan_files(&w), [""; 0]);
    assert_eq!(
        get(&w, &c).await.json(),
        json!({"version": 0, "plan": null})
    );
    // nothing saved, only a leftover: deleting version 0 still removes it
    std::fs::write(w.h.dir.join("life-plan.json.tmp"), "{\"left\":1}").unwrap();
    assert_eq!(delete(&w, &c, 0).await.status, 204);
    assert_eq!(plan_files(&w), [""; 0]);
}

/// Runs a check with a target in force and asserts that it did its work and left nothing halted.
async fn checks_run(w: &Web) {
    w.h.gw.propose_target(target_3()).unwrap();
    w.h.past_first_reconcile_grace();
    let report = w.h.check(CheckKind::Regular).await;
    assert_eq!(report.proposed.len(), 1, "{:?}", report.codes);
    assert!(w.h.halt_codes().is_empty(), "{:?}", w.h.halt_codes());
    assert_eq!(w.h.count("ERROR"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_broken_file_is_left_as_it_is_and_checks_run() {
    let (w, c) = web().await;
    let path = w.h.dir.join("life-plan.json");
    for broken in [
        &b""[..],
        b"{",
        b"{\"version\":5,\"plan\":{",
        b"{\"version\":5,\"plan\":[]}",
        b"{\"version\":0,\"plan\":{}}",
        b"{\"version\":x,\"plan\":{}}",
        b"{}",
        b"\xff\xfe",
    ] {
        std::fs::write(&path, broken).unwrap();
        refused(&get(&w, &c).await, 500, "life-plan-unreadable");
        for v in [0, 5] {
            refused(
                &put(&w, &c, v, r#"{"a":1}"#).await,
                500,
                "life-plan-unreadable",
            );
            refused(&delete(&w, &c, v).await, 500, "life-plan-unreadable");
        }
        assert_eq!(std::fs::read(&path).unwrap(), broken);
    }
    checks_run(&w).await;
    // moving the file away is the way out: the store is empty again
    std::fs::remove_file(&path).unwrap();
    version_of(&put(&w, &c, 0, r#"{"a":1}"#).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_path_that_cannot_be_read_or_written_halts_nothing() {
    use std::os::unix::fs::PermissionsExt;
    let (w, c) = web().await;
    let path = w.h.dir.join("life-plan.json");
    // a folder where the file should be
    std::fs::create_dir(&path).unwrap();
    refused(&get(&w, &c).await, 500, "life-plan-unreadable");
    refused(&put(&w, &c, 0, "{}").await, 500, "life-plan-unreadable");
    std::fs::remove_dir(&path).unwrap();
    // no permission to read the file
    let v = version_of(&put(&w, &c, 0, r#"{"a":1}"#).await);
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
    refused(&get(&w, &c).await, 500, "life-plan-unreadable");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    // a temporary name that cannot be removed: nothing can be written, and the saved plan stays
    let tmp = w.h.dir.join("life-plan.json.tmp");
    std::fs::create_dir(&tmp).unwrap();
    let before = stored(&w);
    refused(
        &put(&w, &c, v, r#"{"a":2}"#).await,
        500,
        "life-plan-write-failed",
    );
    refused(&delete(&w, &c, v).await, 500, "life-plan-write-failed");
    assert_eq!(stored(&w), before);
    checks_run(&w).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_planted_marker_stays_in_its_own_file() {
    let (w, c) = web().await;
    w.h.gw.propose_target(target_3()).unwrap();
    w.h.past_first_reconcile_grace();
    w.h.check(CheckKind::Regular).await;
    const MARK: &str = "LIFE-MARKER-7f3a91";
    let events_before = w.h.events().len();
    let v = version_of(&put(&w, &c, 0, &format!("{{\"salary\":\"{MARK}\"}}")).await);
    // refused requests carry it too
    let mut seen = String::new();
    let mut take = |r: Resp| {
        seen.push_str(&r.text());
        for (k, x) in &r.headers {
            seen.push_str(k);
            seen.push_str(x);
        }
    };
    take(put(&w, &c, 0, &format!("{{\"x\":\"{MARK}\"}}")).await);
    take(put(&w, &c, v, &format!("[\"{MARK}\"]")).await);
    take(put(&w, &c, v, &format!("{{\"{MARK}\":")).await);
    assert_eq!(w.h.events().len(), events_before, "a save writes no event");
    for p in [
        "/api/v1/status",
        "/api/v1/account",
        "/api/v1/plans/current",
        "/api/v1/contribution?usd=100",
        "/api/v1/log",
        "/api/v1/fills/summary",
        "/api/v1/target",
    ] {
        take(w.req("GET", p, Some(&c), None).await);
    }
    assert!(!seen.contains(MARK), "another answer carries the plan");
    // the events a halt and its notification write carry none of it either
    assert_eq!(
        w.req("POST", "/api/v1/halt", Some(&c), None).await.status,
        204
    );
    // the ledger (and its WAL), the anchor, the sessions and every other file of the folder
    let mut looked = 0;
    for e in std::fs::read_dir(&w.h.dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_file() && p.file_name().unwrap() != "life-plan.json" {
            let bytes = std::fs::read(&p).unwrap();
            assert!(
                !bytes.windows(MARK.len()).any(|w| w == MARK.as_bytes()),
                "{p:?}"
            );
            looked += 1;
        }
    }
    assert!(looked >= 3, "{looked}");
}

#[tokio::test(flavor = "multi_thread")]
async fn plan_answers_are_not_cached() {
    let (w, c) = web().await;
    let v = version_of(&put(&w, &c, 0, "{}").await);
    for r in [
        get(&w, &c).await,
        put(&w, &c, v, "{}").await,
        put(&w, &c, 0, "{}").await,
        delete(&w, &c, 0).await,
        w.req("GET", PATH, None, None).await,
    ] {
        assert_eq!(r.header("cache-control"), Some("no-store"), "{}", r.status);
    }
}

/// Every line the process writes while the plan is saved, refused and failing: the test runs itself again as a child to
/// read its stderr.
#[tokio::test(flavor = "multi_thread")]
async fn the_process_log_carries_codes_and_never_the_plan() {
    const NAME: &str = "the_process_log_carries_codes_and_never_the_plan";
    const CHILD: &str = "PBL_TEST_LIFE_PLAN_LOG_CHILD";
    const MARK: &str = "LIFE-MARKER-log-5c2e";
    if std::env::var_os(CHILD).is_none() {
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args([NAME, "--exact", "--nocapture"])
            .env(CHILD, "1")
            .output()
            .unwrap();
        let text = [out.stdout, out.stderr].concat();
        let text = String::from_utf8_lossy(&text);
        assert!(out.status.success(), "{text}");
        for code in ["LIFE_PLAN_UNREADABLE", "LIFE_PLAN_WRITE_FAILED"] {
            assert!(
                text.contains(code),
                "the child did not get that far: {text}"
            );
        }
        assert!(!text.contains(MARK), "the log carries the plan");
        return;
    }
    let (w, c) = web().await;
    let plan = format!("{{\"salary\":\"{MARK}\"}}");
    let v = version_of(&put(&w, &c, 0, &plan).await);
    put(&w, &c, 0, &plan).await;
    put(&w, &c, v, &format!("[\"{MARK}\"]")).await;
    std::fs::create_dir(w.h.dir.join("life-plan.json.tmp")).unwrap();
    refused(&put(&w, &c, v, &plan).await, 500, "life-plan-write-failed");
    // a broken file that holds the content: a parse error must not quote it
    std::fs::write(
        w.h.dir.join("life-plan.json"),
        format!("{{\"version\":{MARK}"),
    )
    .unwrap();
    refused(&get(&w, &c).await, 500, "life-plan-unreadable");
    w.req("POST", "/api/v1/halt", Some(&c), None).await;
}
