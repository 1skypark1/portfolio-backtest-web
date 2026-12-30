//! The shadow run's day counting (decision D5 and supplement 2): the first day is the first trading day that opens after the
//! start, the scheduled days are the broker calendar's trading days, a day is not counted until it has closed, and a replay that
//! could not run is an error. Each case follows the order the owner really installs in, with real times.

mod common;

use common::*;
use pbl_account::time::{Millis, TradingDate};
use pbl_gateway::broker::ReadFail;
use pbl_gateway::nytime::parse_rfc3339;
use pbl_gateway::schedule::CheckKind;
use pbl_gateway::shadow::{self, TradingDay};
use pbl_toss::{BusinessDay, MarketCalendar, Session};
use pbl_toss_fake::Scenario;

fn t(s: &str) -> i64 {
    parse_rfc3339(s).unwrap().0
}

fn day(date: &str, open: &str, close: &str) -> TradingDay {
    TradingDay {
        date: TradingDate::parse(date).unwrap(),
        open: Millis(t(open)),
        close: Millis(t(close)),
    }
}

/// Nov 2026 is standard time in New York: the regular session is 14:30Z-21:00Z.
fn nov(d: u32) -> TradingDay {
    day(
        &format!("2026-11-{d:02}"),
        &format!("2026-11-{d:02}T14:30:00.000Z"),
        &format!("2026-11-{d:02}T21:00:00.000Z"),
    )
}

fn long_token(start_ms: i64) -> Scenario {
    let mut s = Scenario::baseline_fixed(start_ms);
    s.token_ttl_sec = 100_000_000;
    s
}

/// Moves both clocks to `to_ms`, re-resolves the fake's calendar and candles for that day, and runs a planning check.
async fn check_at(h: &Harness, to_ms: i64) {
    let now = h.clock_ms();
    h.advance(to_ms - now);
    h.refresh_days();
    h.check(CheckKind::Regular).await;
}

fn report(
    h: &Harness,
    now_ms: i64,
    days: &[TradingDay],
    replay: Option<u32>,
) -> pbl_account::admin::ShadowReportRedacted {
    let core = h.gw.core.lock().unwrap();
    shadow::report(&core, Millis(now_ms), days, replay).redacted
}

/// The owner is in Korea: the service first runs at 09:00 KST, which is 19:00 the evening before in New York, after that day's
/// close. The first day to count is the next trading day (DA1).
#[tokio::test(flavor = "multi_thread")]
async fn a_korean_morning_install_starts_counting_at_the_next_open() {
    let start = t("2026-11-05T00:00:00.000Z");
    let h = start_at(long_token(start), start).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await; // the first reconcile, after the close of Nov 4 in New York
    check_at(&h, t("2026-11-05T16:00:00.000Z")).await;
    check_at(&h, t("2026-11-06T16:00:00.000Z")).await;
    let days = [nov(4), nov(5), nov(6)];
    let r = report(&h, t("2026-11-06T22:00:00.000Z"), &days, Some(0));
    assert_eq!(
        r.checks_expected, 2,
        "Nov 4 had closed before the start: it is not a scheduled day. {r:?}"
    );
    assert_eq!(r.checks_done, 2);
    assert_eq!(r.errors, 0, "{r:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_scheduled_trading_day_without_a_check_is_missed_and_a_closed_day_is_not_scheduled() {
    let h = start(long_token(T0)).await; // Wed Nov 4, 16:00Z, inside the session
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Regular).await; // Nov 4: done
    check_at(&h, t("2026-11-06T16:00:00.000Z")).await; // Nov 6: done; nothing on the 5th
    let now = t("2026-11-06T22:00:00.000Z");
    // Nov 4 opened before the start, so the first counted day is the next one that opens. The broker's calendar has no
    // session on Nov 5 (a holiday): the gateway being quiet that day is nothing.
    let r = report(&h, now, &[nov(4), nov(6)], Some(0));
    assert_eq!(
        (r.checks_expected, r.checks_done, r.errors),
        (1, 1, 0),
        "{r:?}"
    );
    // the same days with Nov 5 a trading day: a missed check, an error
    let r = report(&h, now, &[nov(4), nov(5), nov(6)], Some(0));
    assert_eq!(
        (r.checks_expected, r.checks_done, r.errors),
        (2, 1, 1),
        "{r:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_day_is_counted_only_after_it_has_closed() {
    let h = start(long_token(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Regular).await; // Nov 4, the install day, done (it opened before the start, so it is not counted)
    let days = [nov(4), nov(5)];
    // Nov 5 is under way and has no check yet: it is not scheduled yet (DA6)
    let r = report(&h, t("2026-11-05T18:00:00.000Z"), &days, Some(0));
    assert_eq!((r.checks_expected, r.errors), (0, 0), "{r:?}");
    // after its close with no check: now it is a miss, and a report drawn after the close shows it
    let r = report(&h, t("2026-11-05T21:30:00.000Z"), &days, Some(0));
    assert_eq!(
        (r.checks_expected, r.checks_done, r.errors),
        (1, 0, 1),
        "{r:?}"
    );
}

/// A check that the Mac slept through is recorded on the next day (issue #107). It saw the day before, and only that day is checked.
#[tokio::test(flavor = "multi_thread")]
async fn a_check_recorded_on_the_next_day_counts_for_the_day_it_saw() {
    let h = start(long_token(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Regular).await; // Nov 4, the install day
    let clock = h.clock.clone();
    // the third read of the holdings is the last one after the observation; 14 hours pass before it is answered.
    // The hook runs after the fake formats the Date header, so hide it or the skew check halts on the simulated sleep.
    h.ctl.set_toggles(|t| t.a17_date_header = false);
    h.ctl.add_hook("/api/v1/holdings", 3, false, move |ctl| {
        clock.advance(14 * 3_600_000);
        ctl.advance_clock_ms(14 * 3_600_000);
    });
    check_at(&h, t("2026-11-05T20:00:00.000Z")).await; // 15:00 in New York
    h.ctl.set_toggles(|t| t.a17_date_header = true);

    let now = t("2026-11-06T22:00:00.000Z");
    let counted = |days: &[TradingDay]| {
        let r = report(&h, now, days, Some(0));
        (r.checks_expected, r.checks_done, r.errors)
    };
    assert_eq!(counted(&[nov(5)]), (1, 1, 0), "seen on Nov 5");
    assert_eq!(counted(&[nov(6)]), (1, 0, 1), "nothing seen on Nov 6");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_replay_that_could_not_run_is_an_error_not_zero() {
    let h = start(long_token(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Regular).await;
    let now = t("2026-11-04T22:00:00.000Z");
    let ok = report(&h, now, &[nov(4)], Some(0));
    assert_eq!((ok.errors, ok.replay_diffs), (0, Some(0)));
    let failed = report(&h, now, &[nov(4)], None);
    assert_eq!(failed.errors, 1, "{failed:?}");
    assert_eq!(failed.replay_diffs, None, "unknown stays unknown");
}

fn bday(date: &str, regular: bool) -> BusinessDay {
    let s = |d: &str| {
        Some(Session {
            start_time: format!("{d}T23:30:00+09:00"),
            end_time: format!("{d}T23:59:00+09:00"),
        })
    };
    BusinessDay {
        date: date.into(),
        day_market: None,
        pre_market: None,
        regular_market: if regular { s(date) } else { None },
        after_market: None,
    }
}

#[test]
fn the_trading_days_come_from_walking_the_brokers_next_business_day() {
    // Nov 25 (Wed), Nov 26 Thanksgiving, Nov 27 (Fri), then the weekend, Nov 30 (Mon)
    let next_of = |d: &str| match d {
        "2026-11-25" => "2026-11-27", // the broker skips the holiday
        "2026-11-26" => "2026-11-27",
        "2026-11-27" => "2026-11-30",
        _ => "2026-12-01",
    };
    let cal = |d: &str| -> Result<MarketCalendar, ReadFail> {
        Ok(MarketCalendar {
            today: bday(d, d != "2026-11-26"),
            previous_business_day: None,
            next_business_day: Some(bday(next_of(d), true)),
        })
    };
    let from = TradingDate::parse("2026-11-26").unwrap(); // starting on the holiday itself
    let to = TradingDate::parse("2026-11-30").unwrap();
    let days = shadow::trading_days(&cal, from, to).unwrap();
    let dates: Vec<String> = days.iter().map(|d| d.date.to_string()).collect();
    assert_eq!(dates, ["2026-11-27", "2026-11-30"]);
    assert!(days.iter().all(|d| d.close > d.open));
    // a calendar that does not move forward is refused, never turned into an empty list
    let stuck = |_: &str| -> Result<MarketCalendar, ReadFail> {
        Ok(MarketCalendar {
            today: bday("2026-11-25", true),
            previous_business_day: None,
            next_business_day: Some(bday("2026-11-25", true)),
        })
    };
    assert!(shadow::trading_days(&stuck, from, to).is_err());
    // a calendar that ignores the date it was asked for (always answers with one day) is refused, not read as a short list
    let ignores_date = |_: &str| -> Result<MarketCalendar, ReadFail> {
        Ok(MarketCalendar {
            today: bday("2026-11-30", true),
            previous_business_day: None,
            next_business_day: Some(bday("2026-12-01", true)),
        })
    };
    assert!(shadow::trading_days(&ignores_date, from, to).is_err());
    // a range longer than the walk allows is an error, never a truncated list
    let daily = |d: &str| -> Result<MarketCalendar, ReadFail> {
        let n: u32 = d[8..10].parse().unwrap();
        let m: u32 = d[5..7].parse().unwrap();
        let nd = if n >= 28 { (m + 1, 1) } else { (m, n + 1) };
        Ok(MarketCalendar {
            today: bday(d, true),
            previous_business_day: None,
            next_business_day: Some(bday(&format!("2026-{:02}-{:02}", nd.0, nd.1), true)),
        })
    };
    let far = TradingDate::parse("2026-12-31").unwrap();
    let ok = shadow::trading_days(&daily, TradingDate::parse("2026-01-01").unwrap(), far);
    assert!(
        ok.is_err() || ok.unwrap().len() > 300,
        "a long walk is complete or an error"
    );
    let down = |_: &str| -> Result<MarketCalendar, ReadFail> {
        Err(ReadFail::Defer(pbl_account::code::Code::BrokerUnavailable))
    };
    assert_eq!(
        shadow::trading_days(&down, from, to).err(),
        Some(ReadFail::Defer(pbl_account::code::Code::BrokerUnavailable))
    );
}

/// DA7: the ledger tolerates one event of anchor lag (a crash between commit and anchor); more is logged and announced.
#[tokio::test(flavor = "multi_thread")]
async fn an_anchor_that_trails_by_more_than_one_event_is_announced() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.announce_anchor_lag(1);
    assert!(h.push.kinds().is_empty());
    assert_eq!(h.count("NOTIFY_SENT"), 0);
    h.gw.announce_anchor_lag(2);
    assert_eq!(h.push.kinds(), vec![pbl_notify::Kind::Attention]);
    assert_eq!(h.count("NOTIFY_SENT"), 1);
}

/// DA-R3: an install on a weekend or a holiday starts the walk on a day that has no session. The real broker's answer to such a
/// `date` is not known (toss-shape): it may name that day without a session, or name the next business day as `today`. Both must
/// read; a calendar that jumps over a business day must not.
#[test]
fn a_walk_that_starts_on_a_weekend_reads_under_both_readings_of_the_calendar() {
    let from = TradingDate::parse("2026-11-28").unwrap(); // Saturday
    let to = TradingDate::parse("2026-12-01").unwrap();
    // reading B: `today` is the next business day
    let jumps = |d: &str| -> Result<MarketCalendar, ReadFail> {
        let (today, prev, next) = match d {
            "2026-11-28" | "2026-11-29" | "2026-11-30" => {
                ("2026-11-30", "2026-11-27", "2026-12-01")
            }
            _ => ("2026-12-01", "2026-11-30", "2026-12-02"),
        };
        Ok(MarketCalendar {
            today: bday(today, true),
            previous_business_day: Some(bday(prev, true)),
            next_business_day: Some(bday(next, true)),
        })
    };
    let days = shadow::trading_days(&jumps, from, to).unwrap();
    let dates: Vec<String> = days.iter().map(|d| d.date.to_string()).collect();
    assert_eq!(dates, ["2026-11-30", "2026-12-01"]);
    // a report on that same weekend has no day yet, which is an empty list and not an error
    let sunday = TradingDate::parse("2026-11-29").unwrap();
    assert!(
        shadow::trading_days(&jumps, from, sunday)
            .unwrap()
            .is_empty()
    );
    // reading A: `today` is the asked day, without a session
    let names_the_day = |d: &str| -> Result<MarketCalendar, ReadFail> {
        let (next, regular) = match d {
            "2026-11-28" | "2026-11-29" => ("2026-11-30", false),
            "2026-11-30" => ("2026-12-01", true),
            _ => ("2026-12-02", true),
        };
        Ok(MarketCalendar {
            today: bday(d, regular),
            previous_business_day: Some(bday("2026-11-27", true)),
            next_business_day: Some(bday(next, true)),
        })
    };
    let days = shadow::trading_days(&names_the_day, from, to).unwrap();
    let dates: Vec<String> = days.iter().map(|d| d.date.to_string()).collect();
    assert_eq!(dates, ["2026-11-30", "2026-12-01"]);
    // a calendar that answers a later day although a business day lies between is refused (nothing may be skipped)
    let skips = |_: &str| -> Result<MarketCalendar, ReadFail> {
        Ok(MarketCalendar {
            today: bday("2026-11-30", true),
            previous_business_day: Some(bday("2026-11-27", true)),
            next_business_day: Some(bday("2026-12-01", true)),
        })
    };
    let thursday = TradingDate::parse("2026-11-26").unwrap();
    assert!(shadow::trading_days(&skips, thursday, to).is_err());
}
