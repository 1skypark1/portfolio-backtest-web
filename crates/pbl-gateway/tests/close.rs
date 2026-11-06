//! R8 `diffVsCloseBp`: a fill is compared with the day's official close once a check after the close can read it. The close of
//! a daily candle with `adjusted=false` (assumption A21). Without a close the field stays empty.

mod common;

use common::*;
use pbl_account::event::{Event, FillObserved};
use pbl_gateway::nytime::parse_rfc3339;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::timeutil as t;
use pbl_toss_fake::{CandleSpec, Dec, Scenario};

fn fills(h: &Harness) -> Vec<FillObserved> {
    h.events()
        .into_iter()
        .filter_map(|(_, _, e)| match e {
            Event::FillObserved(f) => Some(f),
            _ => None,
        })
        .collect()
}

/// The fake's candles for SPY: the previous business day's 500 and today's `today_close`.
fn candles(h: &Harness, today_close: Option<&str>) {
    let today = t::ny_days(h.ctl.now_ms());
    let row = |date: i64, close: &str| {
        let d = Dec::parse(close);
        CandleSpec {
            date: t::fmt_date(date),
            open: d,
            high: d,
            low: d,
            close: d,
            volume: Dec::int(1_000_000),
        }
    };
    let mut rows = vec![row(t::prev_weekday(today), "500")];
    if let Some(c) = today_close {
        rows.push(row(today, c));
    }
    h.ctl.set_candles("SPY", rows);
}

async fn world_with_a_fill() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true));
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "505.00");
    h.ctl.fill_order(&id, 1, "505.00");
    h.ctl.close_order(&id);
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    h
}

/// Moves to 22:00Z (17:00 in New York, after the close) and shows the close of the day.
async fn after_the_close(h: &Harness, close: Option<&str>) {
    let now = h.clock_ms();
    h.advance(parse_rfc3339("2026-11-04T22:00:00.000Z").unwrap().0 - now);
    h.refresh_days();
    candles(h, close);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_seen_in_the_session_gets_its_close_difference_at_the_check_after_the_close() {
    let h = world_with_a_fill().await;
    let before = fills(&h);
    assert_eq!(before.len(), 1);
    assert_eq!(
        before[0].diff_vs_close_bp, None,
        "the close does not exist yet"
    );
    assert_eq!(
        before[0].diff_vs_ref_bp, None,
        "a manual order outside any plan has no reference"
    );

    after_the_close(&h, Some("510")).await;
    h.check(CheckKind::PostClose).await;
    let all = fills(&h);
    assert_eq!(all.len(), 2, "the same fill, written again with the close");
    let last = all.last().unwrap();
    assert_eq!(
        (last.order_id.clone(), last.observed_at),
        (before[0].order_id.clone(), before[0].observed_at)
    );
    // (505 - 510) / 510 = -98.04 bp, toward zero
    assert_eq!(last.diff_vs_close_bp, Some(-98));
    // it is one fill: the count, the summary and the log show it once
    assert_eq!(h.gw.core.lock().unwrap().view.fills.len(), 1);
    assert_eq!(pbl_gateway::api::fills_summary(&h.gw)["count"], 1);
    let log = pbl_gateway::api::log(&h.gw, Some("FILL_OBSERVED"), None);
    assert_eq!(log["items"].as_array().unwrap().len(), 1, "{log}");
    // and it is not written a third time
    h.advance(5 * 60_000);
    h.check(CheckKind::PostClose).await;
    assert_eq!(fills(&h).len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_close_the_field_stays_empty_and_nothing_is_written() {
    let h = world_with_a_fill().await;
    after_the_close(&h, None).await; // no candle for today yet
    for _ in 0..3 {
        h.advance(5 * 60_000);
        let r = h.check(CheckKind::PostClose).await;
        assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    }
    let all = fills(&h);
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].diff_vs_close_bp, None);
    assert!(h.halt_codes().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_in_the_session_is_not_compared_with_a_close_that_does_not_exist() {
    // even when today's (in-progress) candle is readable, a check before the close must not use it
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    candles(&h, Some("503")); // a candle for today while the session is still open
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "505.00");
    h.ctl.fill_order(&id, 1, "505.00");
    h.ctl.close_order(&id);
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    let all = fills(&h);
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].diff_vs_close_bp, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_first_seen_after_the_close_is_written_once_with_the_close() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true));
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "SELL", 1, "500.00");
    h.ctl.fill_order(&id, 1, "495.00");
    h.ctl.close_order(&id);
    after_the_close(&h, Some("500")).await;
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    let all = fills(&h);
    assert_eq!(all.len(), 1, "one row, with the close already in it");
    // the ledger keeps (avg - close) / close for both reference prices; a sell below the close is -100 bp raw
    assert_eq!(all[0].diff_vs_close_bp, Some(-100));
}
