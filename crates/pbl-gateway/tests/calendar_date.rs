//! Issue #31: the trading day is the New York date. The broker's calendar answers for the Korean date when it is called without
//! `date` (assumption A22), so from Korean midnight to New York midnight a gateway that did not name the day judged the next day's
//! session: the regular checks and the post-close look stopped, a five-minute probe ran on, and the running daily candle was
//! written as the close (R8).
//!
//! The tests drive the gateway the way the service does (F38): the clocks move only to the instants `SchedState::next` gives (or to
//! New York midnight, where the next beat sees the new day) and the beat runs there. What they assert is what is seen from outside:
//! the checks that ran, ledger rows, `/log`, `fills/summary` and the replay.

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::{Event, FillObserved};
use pbl_account::snapshot::{SessionState, Side};
use pbl_account::target::{Policy, Rule, Target, TargetAsset};
use pbl_account::time::{Millis, TradingDate};
use pbl_gateway::nytime::{self, parse_rfc3339};
use pbl_gateway::reading::ReadStops;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::{CandleSpec, Dec, OffDayAnswer, QuoteTime, Scenario};

const MIN: i64 = 60_000;

fn utc(s: &str) -> i64 {
    parse_rfc3339(s).unwrap().0
}

/// A Korean wall time, `YYYY-MM-DDTHH:MM`.
fn kst(s: &str) -> i64 {
    utc(&format!("{s}:00.000+09:00"))
}

fn day(s: &str) -> TradingDate {
    TradingDate::parse(s).unwrap()
}

/// The first New York midnight after `now`.
fn ny_midnight_after(now: i64) -> i64 {
    let next = nytime::date_of_day(nytime::day_number(nytime::ny_date(Millis(now))) + 1);
    nytime::ny_wall(next, 0, 0).0
}

/// What the service does from now to `until` (included): the clocks move to the instant `SchedState::next` names, or to New York
/// midnight when that comes first (the next beat sees the new day there), and the beat runs. Returns the checks that ran.
async fn run_until(h: &Harness, until: i64) -> Vec<(i64, CheckKind)> {
    let mut out = Vec::new();
    for _ in 0..2_000 {
        let now = h.clock_ms();
        let next = {
            let timing = h.gw.timing(&h.gw.config());
            h.gw.sched.lock().unwrap().next(Millis(now), &timing).0.0
        };
        let at = next.max(now).min(ny_midnight_after(now));
        if at > until {
            if until > now {
                h.advance(until - now);
            }
            return out;
        }
        if at > now {
            h.advance(at - now);
        }
        let gw = h.gw.clone();
        if let Some(kind) = tokio::task::spawn_blocking(move || gw.tick())
            .await
            .unwrap()
        {
            out.push((at, kind));
        }
    }
    panic!("the schedule did not reach {until}");
}

fn kinds(run: &[(i64, CheckKind)]) -> Vec<CheckKind> {
    run.iter().map(|(_, k)| *k).collect()
}

fn asset(s: &str, w: u32) -> TargetAsset {
    TargetAsset {
        symbol: s.into(),
        weight_bp: w,
        lower_bp: None,
        upper_bp: None,
    }
}

/// A fixed-clock fake at `start` (a long-lived token: these tests span a night).
fn scenario(start: i64) -> Scenario {
    let mut s = Scenario::baseline_fixed(start);
    s.token_ttl_sec = 100_000_000;
    s
}

/// SPY and QQQ at 50/50 with 10 SPY ($5000) and 12 QQQ ($5160): inside the band, so nothing is planned until cash arrives.
async fn balanced_world(s: Scenario, start: i64, cash: &str) -> Harness {
    let h = start_at(s, start).await;
    h.ctl.remove_holding("TLT");
    h.ctl.set_holding("QQQ", 12, "400");
    h.ctl.set_usd_buying_power(cash);
    h.gw.propose_target(Target {
        assets: vec![asset("QQQ", 5000), asset("SPY", 5000)],
        rule: Rule::Band {
            band_bp: 500,
            policy: Policy::Full,
        },
        cooldown_hours: 0,
    })
    .unwrap();
    h.past_first_reconcile_grace();
    h
}

/// What the account screen is told (section 8.12 `stale`).
fn stale(h: &Harness) -> bool {
    pbl_gateway::api::account(&h.gw)["stale"].as_bool().unwrap()
}

fn last_snapshot(h: &Harness) -> (TradingDate, SessionState) {
    let core = h.gw.core.lock().unwrap();
    let (_, s, _) = core.view.last_snapshot.as_ref().expect("a snapshot");
    (s.trading_date, s.session.state)
}

fn last_check_codes(h: &Harness) -> Vec<Code> {
    h.events()
        .iter()
        .rev()
        .find_map(|(_, _, e)| match e {
            Event::Check(c) => Some(c.codes.clone()),
            _ => None,
        })
        .expect("a CHECK row")
}

fn proposed(h: &Harness) -> usize {
    h.gw.core.lock().unwrap().view.proposed_plans().count()
}

// ---------------------------------------------------------------------------------------------------------------
// One night, winter and summer (rows 3, 5, 6, 7, 9, 10)

/// A Monday in New York and the hours Korea is ahead (14 in winter, 13 in summer).
struct Night {
    monday: &'static str,
    tuesday: &'static str,
    korea_ahead_h: i64,
}

impl Night {
    /// New York wall time `HH:MM` on `date`.
    fn ny(&self, date: &str, hhmm: &str) -> i64 {
        let off = 9 - self.korea_ahead_h; // -5 in winter, -4 in summer
        utc(&format!("{date}T{hhmm}:00.000{off:+03}:00"))
    }
}

const WINTER: Night = Night {
    monday: "2026-11-09",
    tuesday: "2026-11-10",
    korea_ahead_h: 14,
};
const SUMMER: Night = Night {
    monday: "2026-06-15",
    tuesday: "2026-06-16",
    korea_ahead_h: 13,
};

async fn a_night_after_korean_midnight(n: &Night) {
    let at = |hhmm: &str| n.ny(n.monday, hhmm);
    // Korean midnight in New York: 10:00 in winter, 11:00 in summer
    let korean_midnight = n.ny(n.tuesday, "00:00") - n.korea_ahead_h * 60 * MIN;
    let start = at("09:00");
    let h = balanced_world(scenario(start), start, "0").await;

    // the start-up probe, then the first regular check (open + 10 minutes: 23:40 KST in winter, 22:40 in summer), no plan
    let run = run_until(&h, at("09:40")).await;
    assert_eq!(kinds(&run), [CheckKind::Probe, CheckKind::Regular]);
    assert_eq!(run[1].0, at("09:40"));
    assert_eq!(proposed(&h), 0);

    // cash arrives; the first regular check after Korean midnight (00:10 KST) still judges New York's Monday: open, a plan
    h.ctl.set_usd_buying_power("3000");
    let first_after = korean_midnight + 10 * MIN;
    let run = run_until(&h, first_after).await;
    assert!(
        run.iter()
            .all(|(t, k)| *k == CheckKind::Regular && (t - at("09:40")) % (30 * MIN) == 0),
        "{run:?}"
    );
    assert_eq!(run.last().unwrap().0, first_after);
    assert_eq!(last_snapshot(&h), (day(n.monday), SessionState::Open));
    assert!(
        !last_check_codes(&h).contains(&Code::MarketClosed),
        "{:?}",
        last_check_codes(&h)
    );
    assert_eq!(proposed(&h), 1, "{:?}", last_check_codes(&h));

    assert!(!stale(&h));

    // from there to a minute before New York midnight (13:59 KST in winter, 12:59 in summer): a regular check every 30 minutes
    // while it is before the cutoff (15:00, an hour before the close), the post-close look at 16:30, and no probe at all
    let run = run_until(&h, n.ny(n.monday, "23:59")).await;
    let regular: Vec<i64> = run
        .iter()
        .filter(|(_, k)| *k == CheckKind::Regular)
        .map(|(t, _)| *t)
        .collect();
    let want: Vec<i64> = (1..)
        .map(|i| first_after + i * 30 * MIN)
        .take_while(|t| *t < at("15:00"))
        .collect();
    assert_eq!(regular, want);
    assert_eq!(*want.last().unwrap(), at("14:40"));
    assert_eq!(
        run.iter()
            .filter(|(_, k)| *k != CheckKind::Regular)
            .copied()
            .collect::<Vec<_>>(),
        [(at("16:30"), CheckKind::PostClose)]
    );
    assert_eq!(
        h.gw.sched.lock().unwrap().post_close_done,
        Some(day(n.monday))
    );
    // no look was owed since 16:30, so the values are not old
    assert!(!stale(&h));

    // New York midnight (14:00 KST in winter, 13:00 in summer): one probe learns Tuesday, and nothing more until its open
    let run = run_until(&h, n.ny(n.tuesday, "09:39")).await;
    assert_eq!(run, [(n.ny(n.tuesday, "00:00"), CheckKind::Probe)]);
    assert_eq!(last_snapshot(&h), (day(n.tuesday), SessionState::Pre));
    // the same all day long, until the check of 09:40 has been missing for a check interval
    assert!(!stale(&h));
    h.advance(n.ny(n.tuesday, "10:10") - h.clock_ms());
    assert!(!stale(&h));
    h.advance(1);
    assert!(stale(&h));
}

/// A look that fails when none was owed yet (the one at the start) makes the values old one interval after its first failure.
#[tokio::test(flavor = "multi_thread")]
async fn a_look_that_keeps_failing_makes_the_account_old_before_the_next_scheduled_one() {
    let n = &WINTER;
    let start = n.ny(n.monday, "12:00");
    let h = balanced_world(scenario(start), start, "0").await;
    run_until(&h, n.ny(n.monday, "17:00")).await;
    assert!(!stale(&h));
    let fail = |h: &Harness| {
        let at = Millis(h.clock_ms());
        let mut sched = h.gw.sched.lock().unwrap();
        sched.record(CheckKind::Probe, at, None, false);
    };
    fail(&h);
    h.advance(25 * MIN);
    fail(&h);
    h.advance(5 * MIN);
    assert!(!stale(&h));
    h.advance(1);
    assert!(stale(&h));
    // one that succeeds ends it
    let failed = Millis(h.clock_ms());
    h.advance(1);
    h.check(CheckKind::Probe).await;
    assert!(!stale(&h));
    // a failure from before the observation says nothing of it, also when the look that stored it did not complete
    h.gw.sched.lock().unwrap().failing_since = Some(failed);
    h.advance(31 * MIN);
    assert!(!stale(&h));
}

#[tokio::test(flavor = "multi_thread")]
async fn winter_the_night_runs_on_new_york_s_day_past_korean_midnight() {
    a_night_after_korean_midnight(&WINTER).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn summer_the_night_runs_on_new_york_s_day_past_korean_midnight() {
    a_night_after_korean_midnight(&SUMMER).await;
}

// ---------------------------------------------------------------------------------------------------------------
// The close difference of a fill seen before the close (rows 8, 13, 15)

/// Invented fills and prices for the night of Monday 2026-11-16 (the shape of issue #31's night): symbol, fill price, the day's candle at
/// 00:10 KST (still running), the official close.
const FILLS: [(&str, &str, &str, &str); 4] = [
    ("SGOV", "100.2499", "100.25", "100.25"),
    ("SCHD", "27.6984", "27.80", "28.02"),
    ("QQQM", "310.1288", "311.40", "313.00"),
    ("GLDM", "62.1802", "62.10", "62.55"),
];

fn candle(date: &str, close: &str) -> CandleSpec {
    let d = Dec::parse(close);
    CandleSpec {
        date: date.into(),
        open: d,
        high: d,
        low: d,
        close: d,
        volume: Dec::int(1_000_000),
    }
}

/// Today's candle (`close_of_day`, a running value before the close) and Friday's (the previous close).
fn set_candles(
    h: &Harness,
    which: impl Fn(&(&'static str, &'static str, &'static str, &'static str)) -> &'static str,
) {
    for f in &FILLS {
        h.ctl.set_candles(
            f.0,
            vec![candle("2026-11-16", which(f)), candle("2026-11-13", f.2)],
        );
    }
}

/// The world of a fill night: four funds at a quarter each, no holdings, dollars to invest. Started at 23:00 KST on Monday
/// 2026-11-16; returns after the 00:10 KST check that saw the four orders filled.
async fn the_fill_night() -> Harness {
    let start = kst("2026-11-16T23:00");
    let mut s = scenario(start);
    s.holdings.clear();
    s.candles.clear();
    s.quotes.clear();
    let h = start_at(s, start).await;
    for (sym, _, running, _) in &FILLS {
        h.ctl.set_quote(sym, running, QuoteTime::Now);
    }
    set_candles(&h, |f| f.2);
    h.ctl.set_usd_buying_power("1500");
    h.gw.propose_target(Target {
        assets: ["GLDM", "QQQM", "SCHD", "SGOV"]
            .iter()
            .map(|s| asset(s, 2500))
            .collect(),
        rule: Rule::Band {
            band_bp: 500,
            policy: Policy::Full,
        },
        cooldown_hours: 0,
    })
    .unwrap();
    h.past_first_reconcile_grace();
    run_until(&h, kst("2026-11-16T23:40")).await;
    let plan =
        h.gw.core
            .lock()
            .unwrap()
            .view
            .proposed_plans()
            .next()
            .expect("a plan at 23:40")
            .plan
            .clone();
    assert_eq!(plan.legs.len(), 4);
    for leg in &plan.legs {
        assert_eq!(leg.side, Side::Buy);
        let id = h.ctl.inject_manual_order(
            &leg.symbol,
            "BUY",
            leg.qty as i64,
            &leg.limit_price_usd.to_string(),
        );
        let price = FILLS.iter().find(|f| f.0 == leg.symbol).unwrap().1;
        h.ctl.fill_order(&id, leg.qty as i64, price);
    }
    let run = run_until(&h, kst("2026-11-17T00:10")).await;
    assert_eq!(
        run.last(),
        Some(&(kst("2026-11-17T00:10"), CheckKind::Regular))
    );
    h
}

fn fill_rows(h: &Harness) -> Vec<(u64, Millis, FillObserved)> {
    h.events()
        .into_iter()
        .filter_map(|(seq, at, e)| match e {
            Event::FillObserved(f) => Some((seq, at, f)),
            _ => None,
        })
        .collect()
}

/// `/log`'s close difference by symbol, in percent (adverse positive; all four are buys).
fn log_close_diffs(h: &Harness) -> Vec<(String, Option<f64>)> {
    let log = pbl_gateway::api::log(&h.gw, Some("FILL_OBSERVED"), None);
    let mut out: Vec<(String, Option<f64>)> = log["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| {
            (
                i["symbol"].as_str().unwrap().to_string(),
                i["closeDiffPct"].as_f64(),
            )
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn by_symbol(v: &[(&str, Option<f64>)]) -> Vec<(String, Option<f64>)> {
    let mut out: Vec<(String, Option<f64>)> = v.iter().map(|(s, d)| (s.to_string(), *d)).collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// What the gateway before #31 wrote at 00:10 KST (10:10 New York on the fill day): the fills again, with the difference to the
/// running candle, in whole bp cut toward zero as the ledger keeps them (this file's tests on the old code wrote exactly these).
fn write_the_old_rows(h: &Harness) {
    let at = Millis(kst("2026-11-17T00:10") + 1_000);
    let old: [(&str, i64); 4] = [("SGOV", 0), ("SCHD", -36), ("QQQM", -40), ("GLDM", 12)];
    let rows = fill_rows(h);
    let mut core = h.gw.core.lock().unwrap();
    for (_, _, f) in rows {
        let symbol = core.view.orders.get(&f.order_id).unwrap().symbol.clone();
        let mut e = f.clone();
        e.diff_vs_close_bp = Some(old.iter().find(|o| o.0 == symbol).unwrap().1);
        core.commit(at, &Event::FillObserved(e)).unwrap();
    }
}

async fn the_close_is_written_after_the_close(with_old_rows: bool) {
    let h = the_fill_night().await;
    // seen at 00:10 KST, before the close: no close difference (row 8)
    let rows = fill_rows(&h);
    assert_eq!(rows.len(), 4);
    assert!(
        rows.iter().all(|(_, _, f)| f.diff_vs_close_bp.is_none()),
        "{rows:?}"
    );
    if with_old_rows {
        write_the_old_rows(&h);
        // the values written before the close are not believed: none is shown (row 13)
        assert!(
            log_close_diffs(&h).iter().all(|(_, d)| d.is_none()),
            "{:?}",
            log_close_diffs(&h)
        );
    }
    // the day closes at 06:00 KST with the official closes; the post-close look at 06:30 writes them
    run_until(&h, kst("2026-11-17T05:59")).await;
    set_candles(&h, |f| f.3);
    let run = run_until(&h, kst("2026-11-17T06:30")).await;
    assert_eq!(
        run.last(),
        Some(&(kst("2026-11-17T06:30"), CheckKind::PostClose))
    );
    // against the official closes the fills were −1.148%, −0.917%, −0.591%, −0.0001% (before truncation to whole bp);
    // the ledger keeps whole bp cut toward zero (rows 8, 15)
    let want = by_symbol(&[
        ("SGOV", Some(0.0)),
        ("SCHD", Some(-1.14)),
        ("QQQM", Some(-0.91)),
        ("GLDM", Some(-0.59)),
    ]);
    assert_eq!(log_close_diffs(&h), want);
    let summary = pbl_gateway::api::fills_summary(&h.gw);
    // (0 − 114 − 91 − 59) / 4 = −66 bp
    assert_eq!(
        summary["meanCloseDiffPct"].as_f64(),
        Some(-0.66),
        "{summary}"
    );
    // nothing was refused: the replay finds no difference (row 13)
    assert_eq!(
        pbl_gateway::shadow::replay(&h.gw.core.lock().unwrap())
            .unwrap()
            .diffs,
        0
    );
    let refill: Vec<_> = fill_rows(&h)
        .into_iter()
        .filter(|(_, at, _)| at.0 == kst("2026-11-17T06:30"))
        .collect();
    assert_eq!(refill.len(), 4, "one row per fill at 06:30");

    // a value written after 16:00 New York stands: a later row with another value is refused as before (row 13)
    let (_, _, f) = refill[0].clone();
    let mut other = f.clone();
    other.diff_vs_close_bp = Some(f.diff_vs_close_bp.unwrap() + 7);
    h.gw.core
        .lock()
        .unwrap()
        .commit(Millis(kst("2026-11-17T07:00")), &Event::FillObserved(other))
        .unwrap();
    assert_eq!(log_close_diffs(&h), want);
    assert_eq!(
        pbl_gateway::shadow::replay(&h.gw.core.lock().unwrap())
            .unwrap()
            .diffs,
        1
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_seen_before_the_close_gets_the_official_close_after_it() {
    the_close_is_written_after_the_close(false).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_four_rows_of_2026_11_16_are_written_again_with_the_official_closes() {
    the_close_is_written_after_the_close(true).await;
}

/// A fill night with the old rows, then the gateway is down until `at`, when the new build starts (the upgrade): its start-up
/// probe is the first check.
async fn upgraded_at(at: i64) -> Harness {
    let h = the_fill_night().await;
    write_the_old_rows(&h);
    set_candles(&h, |f| f.3);
    h.advance(at - h.clock_ms());
    let h = h.restart();
    let run = run_until(&h, at).await;
    assert_eq!(run, [(at, CheckKind::Probe)]);
    h
}

#[tokio::test(flavor = "multi_thread")]
async fn the_start_up_probe_of_the_weekend_upgrade_writes_the_four_closes() {
    // Saturday 2026-11-21 10:00 KST (the weekend upgrade, as owner-steps L3 plans it): within the horizon, the probe asks for the closes and writes them
    let h = upgraded_at(kst("2026-11-21T10:00")).await;
    assert_eq!(
        log_close_diffs(&h),
        by_symbol(&[
            ("SGOV", Some(0.0)),
            ("SCHD", Some(-1.14)),
            ("QQQM", Some(-0.91)),
            ("GLDM", Some(-0.59)),
        ])
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_value_written_before_the_close_and_past_the_horizon_stays_empty() {
    // the same start a minute after the eight-day horizon (2026-11-24 10:10 New York): the old values are not written again and
    // stay out of the log and the mean (row 14)
    let h = upgraded_at(kst("2026-11-25T00:11")).await;
    assert!(
        log_close_diffs(&h).iter().all(|(_, d)| d.is_none()),
        "{:?}",
        log_close_diffs(&h)
    );
    let summary = pbl_gateway::api::fills_summary(&h.gw);
    assert!(summary.get("meanCloseDiffPct").is_none(), "{summary}");
    assert_eq!(summary["count"], 4);
}

// ---------------------------------------------------------------------------------------------------------------
// Answers about another day (row 4), a start on a Korean Saturday (row 11), holidays (row 12)

#[tokio::test(flavor = "multi_thread")]
async fn an_answer_about_another_day_is_not_used() {
    let start = kst("2026-11-09T23:00");
    let h = balanced_world(scenario(start), start, "3000").await;
    run_until(&h, kst("2026-11-09T23:40")).await;
    let snapshots = h.count("SNAPSHOT");
    let plans = h.count("PLAN_PROPOSED");
    // the broker starts ignoring `date`: after Korean midnight it answers about Tuesday, with Monday as the previous business day
    h.ctl.set_toggles(|t| t.calendar_ignores_date = true);
    let run = run_until(&h, kst("2026-11-10T00:10")).await;
    assert_eq!(run, [(kst("2026-11-10T00:10"), CheckKind::Regular)]);
    assert_eq!(last_check_codes(&h), [Code::UnclassifiedResponse]);
    // nothing was judged from it: no snapshot, no plan
    assert_eq!(
        (h.count("SNAPSHOT"), h.count("PLAN_PROPOSED")),
        (snapshots, plans)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_on_a_korean_saturday_makes_no_probe_chain() {
    // 12:55 KST on Saturday 2026-11-07 is 22:55 on Friday in New York
    let start = kst("2026-11-07T12:55");
    let h = balanced_world(scenario(start), start, "0").await;
    let run = run_until(&h, kst("2026-11-07T13:59")).await;
    assert_eq!(
        kinds(&run)
            .iter()
            .filter(|k| **k == CheckKind::Probe)
            .count(),
        1,
        "{run:?}"
    );
    assert_eq!(last_snapshot(&h).0, day("2026-11-06"));
    // New York's Saturday begins at 14:00 KST: one probe, then nothing until Sunday
    let run = run_until(&h, kst("2026-11-08T13:59")).await;
    assert_eq!(run, [(kst("2026-11-07T14:00"), CheckKind::Probe)]);
    assert_eq!(last_snapshot(&h), (day("2026-11-07"), SessionState::Closed));
}

async fn a_holiday_is_learned_once(answer: OffDayAnswer) {
    // Thanksgiving, Thursday 2026-11-26; 12:00 in New York is 02:00 KST on Friday
    let start = utc("2026-11-26T12:00:00.000-05:00");
    let mut s = scenario(start).with_calendar(pbl_toss_fake::CalendarRule::Holiday);
    s.toggles.calendar_off_day = answer;
    let h = balanced_world(s, start, "0").await;
    let run = run_until(&h, utc("2026-11-26T23:59:00.000-05:00")).await;
    assert_eq!(kinds(&run), [CheckKind::Probe], "{answer:?}");
    assert_eq!(last_snapshot(&h), (day("2026-11-26"), SessionState::Closed));
    // the next New York day: one probe learns Friday
    let run = run_until(&h, utc("2026-11-27T09:39:00.000-05:00")).await;
    assert_eq!(
        run,
        [(utc("2026-11-27T00:00:00.000-05:00"), CheckKind::Probe)],
        "{answer:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_holiday_answered_with_its_own_date_is_learned_once() {
    a_holiday_is_learned_once(OffDayAnswer::SameDate).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_holiday_answered_with_the_next_business_day_is_learned_once() {
    a_holiday_is_learned_once(OffDayAnswer::NextBusinessDay).await;
}

// ---------------------------------------------------------------------------------------------------------------
// The fake's calendar through the real client (row 1), and the shape check (row 16)

fn api(h: &Harness) -> std::sync::Arc<pbl_gateway::broker::Broker> {
    // a token is asked over blocking HTTP
    tokio::task::block_in_place(|| h.gw.open_reads(ReadStops::Obey)).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn the_fake_calendar_answers_the_korean_date_without_date_and_the_date_asked_with_it() {
    // 00:10 KST on Tuesday 2026-11-10 is 10:10 on Monday in New York
    let start = kst("2026-11-10T00:10");
    let h = start_at(scenario(start), start).await;
    // the first check takes the token
    h.check(CheckKind::Probe).await;
    let b = api(&h);
    let none = b.api().market_calendar_us(None).unwrap().value;
    assert_eq!(none.today.date, "2026-11-10");
    let monday = b
        .api()
        .market_calendar_us(Some("2026-11-09"))
        .unwrap()
        .value;
    assert_eq!(monday.today.date, "2026-11-09");
    assert_eq!(
        monday.today.regular_market.as_ref().unwrap().start_time,
        "2026-11-09T23:30:00.000+09:00"
    );
    assert_eq!(monday.previous_business_day.unwrap().date, "2026-11-06");
    assert_eq!(monday.next_business_day.unwrap().date, "2026-11-10");
    // a Saturday asked: by default that date with no session (what Toss answered on 2026-11-07), or the next business day
    let sat = b
        .api()
        .market_calendar_us(Some("2026-11-07"))
        .unwrap()
        .value;
    assert_eq!(sat.today.date, "2026-11-07");
    assert!(sat.today.regular_market.is_none());
    assert_eq!(sat.previous_business_day.unwrap().date, "2026-11-06");
    assert_eq!(sat.next_business_day.unwrap().date, "2026-11-09");
    h.ctl
        .set_toggles(|t| t.calendar_off_day = OffDayAnswer::NextBusinessDay);
    let sat = b
        .api()
        .market_calendar_us(Some("2026-11-07"))
        .unwrap()
        .value;
    assert_eq!(sat.today.date, "2026-11-09");
    assert!(sat.today.regular_market.is_some());
    assert_eq!(sat.previous_business_day.unwrap().date, "2026-11-06");
    assert_eq!(sat.next_business_day.unwrap().date, "2026-11-10");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_shape_check_reports_a_default_calendar_date_that_is_not_new_york_s() {
    use pbl_gateway::clock::GwClock;
    // before Korean midnight the two dates agree; after it the default answer is a day ahead
    for (at, differs) in [
        (kst("2026-11-09T23:40"), false),
        (kst("2026-11-10T00:10"), true),
    ] {
        let h = start_at(scenario(at), at).await;
        h.check(CheckKind::Probe).await;
        let clock: &dyn GwClock = &*h.clock;
        let r = pbl_gateway::shape::check(&api(&h), Some("SPY"), clock);
        assert_eq!(
            r.notes.contains(&"A22_CALENDAR_DEFAULT_DATE"),
            differs,
            "{r:?}"
        );
        assert_eq!(r.diffs, u32::from(differs), "{r:?}");
    }
}
