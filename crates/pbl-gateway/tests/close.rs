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

/// SPY's daily candles for the given `(days from the Wednesday, close)` rows, Wednesday being the day of `T0`.
fn candles_on(h: &Harness, rows: &[(i64, &str)]) {
    let wed = t::ny_days(T0);
    let row = |off: i64, close: &str| {
        let d = Dec::parse(close);
        let mut day = wed;
        let mut n = off;
        while n != 0 {
            day = if n > 0 {
                t::next_weekday(day)
            } else {
                t::prev_weekday(day)
            };
            n += if n > 0 { -1 } else { 1 };
        }
        CandleSpec {
            date: t::fmt_date(day),
            open: d,
            high: d,
            low: d,
            close: d,
            volume: Dec::int(1_000_000),
        }
    };
    h.ctl
        .set_candles("SPY", rows.iter().map(|(o, c)| row(*o, c)).collect());
}

fn latest_by_price(h: &Harness, avg: &str) -> FillObserved {
    fills(h)
        .into_iter()
        .rfind(|f| f.avg_price_usd.to_string() == avg)
        .unwrap_or_else(|| panic!("no fill at {avg}"))
}

/// The candle of a day that has not closed is not a close, even when the broker already shows it (the intraday price).
#[tokio::test(flavor = "multi_thread")]
async fn the_unfinished_candle_of_today_is_never_taken_for_a_close() {
    let mut s = Scenario::baseline_fixed(T0);
    s.token_ttl_sec = 100_000_000;
    let h = start(s).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "505.00");
    h.ctl.fill_order(&id, 1, "505.00");
    h.ctl.close_order(&id);
    h.advance(60_000);
    h.check(CheckKind::Probe).await; // Wednesday: the fill, no close yet; no post-close check happens

    // Thursday, in the session: Wednesday's close exists, Thursday's candle is the intraday price
    let now = h.clock_ms();
    h.advance(parse_rfc3339("2026-11-05T16:00:00.000Z").unwrap().0 - now);
    h.refresh_days();
    candles_on(&h, &[(-1, "500"), (0, "510"), (1, "503")]);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 1, "504.00");
    h.ctl.fill_order(&id, 1, "504.00");
    h.ctl.close_order(&id);
    h.advance(60_000);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    assert_eq!(
        latest_by_price(&h, "505").diff_vs_close_bp,
        Some(-98),
        "Wednesday's fill gets Wednesday's close"
    );
    assert_eq!(
        latest_by_price(&h, "504").diff_vs_close_bp,
        None,
        "Thursday's fill must not be compared with Thursday's intraday candle"
    );
}

/// A close-of-day order that filled on Wednesday and is first seen on Thursday is compared with Wednesday's close.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_first_seen_on_a_later_day_is_compared_with_the_close_of_its_own_day() {
    let mut s = Scenario::baseline_fixed(T0);
    s.token_ttl_sec = 100_000_000;
    let h = start(s).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    // Wednesday 21:30Z, after the close: the order fills; no check sees it that day
    let now = h.clock_ms();
    h.advance(parse_rfc3339("2026-11-04T21:30:00.000Z").unwrap().0 - now);
    let id = h.ctl.inject_manual_order("SPY", "SELL", 1, "500.00");
    h.ctl.fill_order(&id, 1, "495.00");
    h.ctl.close_order(&id);
    // Thursday in the session: first seen now; Wednesday closed at 500, Thursday's candle is the intraday 520
    let now = h.clock_ms();
    h.advance(parse_rfc3339("2026-11-05T14:00:00.000Z").unwrap().0 - now);
    h.refresh_days();
    candles_on(&h, &[(-1, "500"), (0, "500"), (1, "520")]);
    let r = h.check(CheckKind::Regular).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    let f = latest_by_price(&h, "495");
    // (495 - 500) / 500 = -100 bp; against Thursday's 520 it would be -480
    assert_eq!(f.diff_vs_close_bp, Some(-100));
}

/// The fill written again with its close is the same fill: however far apart the two rows are, the log shows it once.
#[tokio::test(flavor = "multi_thread")]
async fn the_log_shows_a_fill_once_across_pages() {
    let h = world_with_a_fill().await;
    for _ in 0..18 {
        h.advance(30_000);
        h.check(CheckKind::Probe).await;
    }
    after_the_close(&h, Some("510")).await;
    h.check(CheckKind::PostClose).await;
    assert_eq!(fills(&h).len(), 2, "two rows in the ledger");
    let mut rows = 0;
    let mut pages = 0;
    let mut before = None;
    loop {
        let page = pbl_gateway::api::log(&h.gw, None, before);
        pages += 1;
        rows += page["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["kind"] == "FILL_OBSERVED")
            .count();
        match page["next"].as_u64() {
            Some(n) => before = Some(n),
            None => break,
        }
    }
    assert!(pages >= 2, "the two rows are on different pages");
    assert_eq!(rows, 1);
}

/// Everything public the ledger fold holds, printed. Two views that print the same hold the same state.
fn fold_state(v: &pbl_gateway::view::LedgerView) -> String {
    format!(
        "{:?}",
        (
            (v.head_seq, v.created_at, &v.genesis, &v.config),
            (&v.targets, &v.target, v.target_effective_at, &v.pending),
            (&v.halt, &v.plans, &v.skip),
            (&v.orders, &v.order_fills, &v.external_ids),
            (&v.matched_legs, &v.matched_order_of),
            (
                &v.last_snapshot,
                &v.baseline,
                &v.last_reconcile,
                v.has_reconcile
            ),
            (
                &v.reconciles,
                &v.checks,
                &v.fills,
                v.fill_conflicts,
                &v.errors
            ),
            (&v.notify_sent, &v.credentials, v.sessions_revoked_at),
            (v.last_resume_at, &v.resumes, &v.curve, &v.day_closed),
            (&v.halt_history, &v.plan_proposed_at),
        )
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn the_live_check_and_a_restart_fold_the_same_state_after_r7_and_r8() {
    let h = world_with_a_fill().await;
    // R7: a share arrives that no listed order explains; the check waits for the lists instead of judging it
    let held = h.ctl.holding_qty("SPY");
    h.ctl.set_holding("SPY", held + 1, "500.00");
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert!(r.reconcile_deferred, "{r:?}");
    // R8: after the close the fill gets its close difference; the unexplained share is judged by then
    after_the_close(&h, Some("510")).await;
    let r = h.check(CheckKind::PostClose).await;
    assert!(!r.reconcile_deferred, "{r:?}");
    let all = fills(&h);
    assert_eq!(all.len(), 2, "the fill and the same fill with its close");
    assert_eq!(all[1].diff_vs_close_bp, Some(-98));

    let live = fold_state(&h.gw.core.lock().unwrap().view);
    let h = h.restart();
    let folded = fold_state(&h.gw.core.lock().unwrap().view);
    assert_eq!(folded, live);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_clock_skew_only_on_the_close_read_halts_instead_of_returning_empty_closes() {
    let h = world_with_a_fill().await;
    after_the_close(&h, Some("510")).await;
    // In this check, /api/v1/holdings is called 3 times before broker.closes().
    // Turning on skew right after call 3 affects only the close candle read.
    h.ctl.add_hook("/api/v1/holdings", 3, false, |c| {
        c.set_toggles(|t| t.date_skew_sec = 90);
    });
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(
        r.halted_by_check,
        vec![pbl_account::code::Code::ClockSkew],
        "a halt from broker.closes() must not be swallowed into an empty close map: {r:?}"
    );
    assert_eq!(h.halt_codes(), vec![pbl_account::code::Code::ClockSkew]);
    assert_eq!(r.reconcile_ok, None, "{r:?}");
    assert_eq!(
        fills(&h).len(),
        1,
        "no close update written on a halted check"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_ip_not_allowed_on_the_close_read_halts_instead_of_returning_empty_closes() {
    let h = world_with_a_fill().await;
    after_the_close(&h, Some("510")).await;
    h.ctl.add_hook("/api/v1/holdings", 3, false, |c| {
        let mut f = pbl_toss_fake::Fault::ip_not_allowed();
        f.path_prefix = Some("/api/v1/candles".into());
        c.add_fault(f);
    });
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(
        r.halted_by_check,
        vec![pbl_account::code::Code::IpNotAllowed],
        "a halt from broker.closes() must not be swallowed into an empty close map: {r:?}"
    );
    assert_eq!(h.halt_codes(), vec![pbl_account::code::Code::IpNotAllowed]);
    assert_eq!(r.reconcile_ok, None, "{r:?}");
    assert_eq!(fills(&h).len(), 1);
}

async fn world_with_two_fills() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true));
    h.advance(1_000);
    for (symbol, price) in [("QQQ", "400.00"), ("SPY", "505.00")] {
        let id = h.ctl.inject_manual_order(symbol, "BUY", 1, price);
        h.ctl.fill_order(&id, 1, price);
        h.ctl.close_order(&id);
    }
    h.advance(60_000);
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(true), "{:?}", r);
    h
}

#[tokio::test(flavor = "multi_thread")]
async fn a_skewed_first_close_followed_by_a_deferrable_second_close_still_halts() {
    let h = world_with_two_fills().await;
    after_the_close(&h, Some("510")).await;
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
    h.ctl.set_candles(
        "QQQ",
        vec![row(t::prev_weekday(today), "400"), row(today, "405")],
    );

    // closes_to_ask requests QQQ then SPY (BTreeSet order).
    // Right before broker.closes(), turn on clock skew and make only the 2nd candle request (SPY) return a deferrable 422.
    h.ctl.add_hook("/api/v1/holdings", 3, false, |c| {
        c.set_toggles(|t| t.date_skew_sec = 90);
        let mut f = pbl_toss_fake::Fault::unknown_4xx();
        f.path_prefix = Some("/api/v1/candles".into());
        f.skip = 1;
        f.times = Some(1);
        c.add_fault(f);
    });
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(
        r.halted_by_check,
        vec![pbl_account::code::Code::ClockSkew],
        "a skew observed on the first close must not be lost when the second symbol defers: {r:?}"
    );
    assert_eq!(h.halt_codes(), vec![pbl_account::code::Code::ClockSkew]);
    assert_eq!(r.reconcile_ok, None, "{r:?}");
    assert_eq!(
        fills(&h).len(),
        2,
        "no close update written on a halted check"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_normal_or_headerless_first_close_followed_by_a_deferrable_second_close_does_not_halt() {
    for date_header in [true, false] {
        let h = world_with_two_fills().await;
        after_the_close(&h, Some("510")).await;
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
        h.ctl.set_candles(
            "QQQ",
            vec![row(t::prev_weekday(today), "400"), row(today, "405")],
        );

        h.ctl.add_hook("/api/v1/holdings", 3, false, move |c| {
            c.set_toggles(|t| t.a17_date_header = date_header);
            let mut f = pbl_toss_fake::Fault::unknown_4xx();
            f.path_prefix = Some("/api/v1/candles".into());
            f.skip = 1;
            f.times = Some(1);
            c.add_fault(f);
        });
        let r = h.check(CheckKind::PostClose).await;
        assert_eq!(
            r.reconcile_ok,
            Some(true),
            "date_header={date_header}: {r:?}"
        );
        assert!(
            h.halt_codes().is_empty(),
            "date_header={date_header}: {r:?}"
        );
        let all = fills(&h);
        assert_eq!(all.len(), 2, "date_header={date_header}");
        assert!(all.iter().all(|f| f.diff_vs_close_bp.is_none()));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_deferrable_error_on_the_close_read_leaves_the_close_empty_and_retries_next_check() {
    let h = world_with_a_fill().await;
    after_the_close(&h, Some("510")).await;
    h.ctl.add_hook("/api/v1/holdings", 3, false, |c| {
        let mut f = pbl_toss_fake::Fault::unknown_4xx();
        f.path_prefix = Some("/api/v1/candles".into());
        f.times = Some(1);
        c.add_fault(f);
    });
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(h.halt_codes().is_empty(), "{r:?}");
    assert_eq!(fills(&h).len(), 1);
    assert_eq!(fills(&h)[0].diff_vs_close_bp, None);

    // Next check after the transient failure succeeds and fills in the close.
    h.advance(5 * 60_000);
    let r = h.check(CheckKind::PostClose).await;
    assert_eq!(r.reconcile_ok, Some(true), "{r:?}");
    assert!(h.halt_codes().is_empty());
    let all = fills(&h);
    assert_eq!(all.len(), 2);
    assert_eq!(all[1].diff_vs_close_bp, Some(-98));
}
