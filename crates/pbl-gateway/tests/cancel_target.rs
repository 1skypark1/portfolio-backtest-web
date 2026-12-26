//! Cancelling a waiting target change (T2, #168): the request names the change its screen showed, and only that one is cancelled.

mod common;

use common::*;
use pbl_account::event::{Event, TargetProposed, TargetRef};
use pbl_account::target::Target;
use pbl_account::time::Millis;
use pbl_toss_fake::Scenario;
use serde_json::Value;

const PENDING: &str = "/api/v1/target/pending";
const A_MINUTE: i64 = 60_000;

/// `target_3` with `bp` moved from its first asset to its second.
fn change(bp: u32) -> Target {
    let mut t = target_3();
    t.assets[0].weight_bp -= bp;
    t.assets[1].weight_bp += bp;
    t
}

/// A gateway with a target in force and `change(500)` waiting.
async fn with_change() -> (Web, String) {
    let w = start_web(Scenario::baseline_fixed(T0)).await;
    let cookie = w.login().await;
    w.h.gw.propose_target(target_3()).unwrap();
    w.h.advance(A_MINUTE);
    w.h.gw.propose_target(change(500)).unwrap();
    (w, cookie)
}

/// What a screen reads and shows.
async fn shown(w: &Web, cookie: &str) -> Value {
    let r = w.req("GET", "/api/v1/target", Some(cookie), None).await;
    r.json()["pending"].clone()
}

/// The cancel a screen sends for the change it shows, encoded as the browser does it.
fn cancel_of(view: &Value) -> String {
    format!(
        "{PENDING}?targetHashPrefix={}&effectiveAt={}",
        view["targetHashPrefix"].as_str().unwrap(),
        view["effectiveAt"].as_str().unwrap().replace(':', "%3A")
    )
}

async fn delete(w: &Web, cookie: &str, path: &str) -> (u16, String) {
    let r = w.req("DELETE", path, Some(cookie), None).await;
    let word = if r.status == 204 {
        String::new()
    } else {
        r.json()["error"].as_str().unwrap().to_string()
    };
    (r.status, word)
}

fn cancels(w: &Web) -> usize {
    w.h.count("TARGET_CANCELED")
}

#[tokio::test(flavor = "multi_thread")]
async fn the_change_the_screen_showed_is_cancelled() {
    let (w, cookie) = with_change().await;
    let a = shown(&w, &cookie).await;

    assert_eq!(delete(&w, &cookie, &cancel_of(&a)).await.0, 204);

    assert!(shown(&w, &cookie).await.is_null());
    assert_eq!(cancels(&w), 1);
}

/// The issue: one device shows A, another cancels A and proposes B, and the first one's cancel arrives.
#[tokio::test(flavor = "multi_thread")]
async fn a_cancel_for_a_change_that_was_replaced_leaves_the_new_one() {
    let (w, cookie) = with_change().await;
    let a = shown(&w, &cookie).await;
    assert_eq!(delete(&w, &cookie, &cancel_of(&a)).await.0, 204);
    w.h.gw.propose_target(change(1000)).unwrap();
    let b = shown(&w, &cookie).await;

    let answer = delete(&w, &cookie, &cancel_of(&a)).await;

    assert_eq!(answer, (409, "pending-changed".into()));
    assert_eq!(shown(&w, &cookie).await, b);
    assert_eq!(cancels(&w), 1);
}

/// The hash is of the contents, so a change proposed again has the same one: its time tells the two apart.
#[tokio::test(flavor = "multi_thread")]
async fn a_cancel_for_a_change_that_was_proposed_again_leaves_the_new_one() {
    let (w, cookie) = with_change().await;
    let a = shown(&w, &cookie).await;
    assert_eq!(delete(&w, &cookie, &cancel_of(&a)).await.0, 204);
    w.h.advance(A_MINUTE);
    w.h.gw.propose_target(change(500)).unwrap();
    let again = shown(&w, &cookie).await;
    assert_eq!(again["targetHashPrefix"], a["targetHashPrefix"]);

    let answer = delete(&w, &cookie, &cancel_of(&a)).await;

    assert_eq!(answer, (409, "pending-changed".into()));
    assert_eq!(shown(&w, &cookie).await, again);
    assert_eq!(cancels(&w), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancel_that_does_not_name_a_change_is_refused() {
    let (w, cookie) = with_change().await;
    let a = shown(&w, &cookie).await;
    let hash = a["targetHashPrefix"].as_str().unwrap();
    let at = a["effectiveAt"].as_str().unwrap();

    for query in [
        String::new(),
        format!("?targetHashPrefix={hash}"),
        format!("?effectiveAt={at}"),
        format!("?targetHashPrefix=&effectiveAt={at}"),
        format!("?targetHashPrefix={}&effectiveAt={at}", &hash[..7]),
        format!("?targetHashPrefix=ZZZZZZZZ&effectiveAt={at}"),
        format!("?targetHashPrefix={hash}&effectiveAt=soon"),
    ] {
        let answer = delete(&w, &cookie, &format!("{PENDING}{query}")).await;
        assert_eq!(answer, (400, "invalid_pending".into()), "{query}");
    }

    assert_eq!(shown(&w, &cookie).await, a);
    assert_eq!(cancels(&w), 0);
}

/// A change takes effect when a check records it, not when its time comes (T2).
#[tokio::test(flavor = "multi_thread")]
async fn a_change_whose_time_came_can_be_cancelled_until_a_check_records_it() {
    let (w, cookie) = with_change().await;
    let a = shown(&w, &cookie).await;
    w.h.advance(73 * 3_600_000);

    assert_eq!(delete(&w, &cookie, &cancel_of(&a)).await.0, 204);

    assert!(shown(&w, &cookie).await.is_null());
    assert_eq!(w.h.count("TARGET_EFFECTIVE"), 1, "only the first target's");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancel_with_nothing_waiting_is_refused() {
    let (w, cookie) = with_change().await;
    let a = shown(&w, &cookie).await;
    assert_eq!(delete(&w, &cookie, &cancel_of(&a)).await.0, 204);

    let answer = delete(&w, &cookie, &cancel_of(&a)).await;

    assert_eq!(answer, (409, "nothing-pending".into()));
    assert_eq!(cancels(&w), 1);
}

/// The change is compared with what waits once the cancel has the state lock, not with what waited when it was sent. This does not
/// show that the compare and the record share one lock: the single guard held through `cancel_pending_target` (src/ops.rs) is what
/// makes them one step.
#[tokio::test(flavor = "multi_thread")]
async fn a_change_replaced_while_the_cancel_waits_for_the_lock_leaves_the_new_one() {
    let (w, cookie) = with_change().await;
    let a = w.h.shown_change();
    let b = change(1000);
    let hash = pbl_account::canon::hex(&b.hash().unwrap());

    let answer = std::thread::scope(|s| {
        let mut core = w.h.gw.core.lock().unwrap();
        let cancel = s.spawn(|| w.h.gw.cancel_pending_target(&a));
        // time for the cancel to reach the lock; a slower thread can only make this test weaker, never fail it
        std::thread::sleep(std::time::Duration::from_millis(200));
        let now = w.h.gw.clock.now();
        let old = core.view.pending.as_ref().unwrap().hash.clone();
        core.commit_all(
            now,
            &[
                Event::TargetCanceled(TargetRef { target_hash: old }),
                Event::TargetProposed(TargetProposed {
                    target: b,
                    target_hash: hash.clone(),
                    effective_at: Millis(now.0 + 72 * 3_600_000),
                }),
            ],
        )
        .unwrap();
        drop(core);
        cancel.join().unwrap()
    });

    assert_eq!(answer.unwrap_err().reason, "pending-changed");
    let waiting = shown(&w, &cookie).await;
    assert_eq!(waiting["targetHashPrefix"], hash[..8]);
    assert_eq!(cancels(&w), 1);
}
