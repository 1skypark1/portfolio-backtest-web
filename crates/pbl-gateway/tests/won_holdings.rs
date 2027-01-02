//! Issue #150: a Korean holding is quoted in won. The observation keeps the quote as the broker gave it, and every reader values
//! it in dollars at the rate of the same observation. Issue #192: a fill has no rate, so the log leaves its won price out. Issue #194: a
//! Korean fill is not compared with a close. Every symbol, price and quantity here is made up.

mod common;

use common::*;
use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::event::{Event, SnapshotEvent};
use pbl_account::money::Decimal;
use pbl_account::snapshot::Snapshot;
use pbl_account::time::{Millis, TradingDate};
use pbl_gateway::api;
use pbl_gateway::nytime::parse_rfc3339;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::{CandleSpec, Dec, QuoteTime, Scenario, timeutil};
use serde_json::Value;

fn micros(v: &Value) -> i128 {
    Decimal::parse(v.as_str().unwrap()).unwrap().micros()
}

fn position<'a>(account: &'a Value, symbol: &str) -> &'a Value {
    account["positions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["symbol"] == symbol)
        .unwrap()
}

/// The baseline account ($9050 in three US ETFs, $1000 in cash, 1380.50 won to the dollar) and two Korean holdings.
async fn mixed_account() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.ctl.set_holding("005930", 3, "60000");
    h.ctl.set_quote("005930", "70000", QuoteTime::Now);
    h.ctl.set_holding("0126Z0", 7, "9000");
    h.ctl.set_quote("0126Z0", "10000", QuoteTime::Now);
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h
}

#[tokio::test(flavor = "multi_thread")]
async fn korean_holdings_are_added_in_dollars_and_the_rows_add_up_to_the_total() {
    let h = mixed_account().await;
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.codes.iter().all(|c| *c != Code::UnclassifiedResponse),
        "{r:?}"
    );
    let a = api::account(&h.gw);

    // 210,000 and 70,000 won at 1380.5
    assert_eq!(position(&a, "005930")["valueUsd"], "152.118798");
    assert_eq!(position(&a, "005930")["priceUsd"], "50.706266");
    assert_eq!(position(&a, "0126Z0")["valueUsd"], "50.706266");
    assert_eq!(position(&a, "0126Z0")["priceUsd"], "7.243752");
    assert_eq!(position(&a, "SPY")["valueUsd"], "5000.00");
    assert_eq!(position(&a, "SPY")["priceUsd"], "500.00");
    assert_eq!(a["totalUsd"], "10252.825064");
    let rows: i128 = a["positions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| micros(&p["valueUsd"]))
        .sum();
    assert_eq!(rows + micros(&a["cashUsd"]), micros(&a["totalUsd"]));
    // the won total is the dollar total at the same rate: 10,050 x 1380.5 + 280,000, within a won
    assert!((micros(&a["totalKrw"]) - 14_154_025_000_000).abs() < 1_000_000);
    assert_eq!(a["curve"][0]["totalUsd"], a["totalUsd"]);

    // outside the target: no part of the weights
    assert_eq!(position(&a, "005930")["band"], "untracked");
    assert_eq!(position(&a, "SPY")["weightPct"], 55.24);

    // the ledger keeps the quote as the broker gave it
    let core = h.gw.core.lock().unwrap();
    let (_, s, _) = core.view.last_snapshot.as_ref().unwrap();
    assert_eq!(s.quote("005930").unwrap().price_usd.to_string(), "70000");
    assert_eq!(s.holding("005930").unwrap().avg_price_usd, None);
}

/// An observation as a gateway before the fix wrote it: the won price under `priceUsd`.
const OLD: &str = r#"{"cash":{"krwBuyingPower":"0","usdBuyingPower":"100"},"commissionRate":"0.001","fxUsdKrw":"1250","holdings":[{"qty":2,"sellableQty":2,"symbol":"0126Z0"},{"avgPriceUsd":"480","qty":1,"sellableQty":1,"symbol":"SPY"}],"openOrders":[],"parts":{"cash":"2026-11-03T16:00:00.000Z","holdings":"2026-11-03T16:00:00.000Z","orders":"2026-11-03T16:00:00.000Z","quotes":"2026-11-03T16:00:00.000Z"},"prevClose":[],"quotes":[{"priceUsd":"10000","quoteAt":"2026-11-03T06:30:00.000Z","symbol":"0126Z0"},{"priceUsd":"500","quoteAt":"2026-11-03T16:00:00.000Z","symbol":"SPY"}],"session":{"closeAt":"2026-11-03T21:00:00.000Z","cutoffAt":null,"state":"OPEN"},"takenAt":"2026-11-03T16:00:00.000Z","tradingDate":"2026-11-03"}"#;

#[tokio::test(flavor = "multi_thread")]
async fn a_reopened_ledger_draws_the_old_days_at_their_own_rate() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    let old: Snapshot = serde_json::from_str(OLD).unwrap();
    // the format did not change: what is read is written back byte for byte, so the hash is the old one too
    assert_eq!(String::from_utf8(canon::jcs(&old).unwrap()).unwrap(), OLD);
    let event = Event::Snapshot(Box::new(SnapshotEvent {
        snapshot_hash: canon::hex(&old.hash().unwrap()),
        snapshot: old,
    }));
    h.gw.core
        .lock()
        .unwrap()
        .commit(Millis(T0), &event)
        .unwrap();

    let h = h.restart();
    let day = TradingDate::parse("2026-11-03").unwrap();
    // 20,000 won at 1250 is $16, not $20,000
    let total = h.gw.core.lock().unwrap().view.curve[&day];
    assert_eq!(total.to_string(), "616");
    let a = api::account(&h.gw);
    assert_eq!(a["curve"][0]["totalUsd"], "616.00");
    assert_eq!(a["totalUsd"], "616.00");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_quote_whose_currency_is_not_its_markets_is_not_used() {
    for (symbol, currency) in [("005930", "USD"), ("SPY", "KRW"), ("SPY", "EUR")] {
        let h = mixed_account().await;
        h.ctl.set_quote_currency(symbol, currency);
        let r = h.check(CheckKind::Regular).await;
        {
            let core = h.gw.core.lock().unwrap();
            let (_, s, _) = core.view.last_snapshot.as_ref().unwrap();
            assert!(s.quote(symbol).is_none(), "{symbol} {currency}");
            assert!(s.quote("QQQ").is_some());
            assert!(core.view.curve.is_empty(), "no total, no point");
            // a target symbol without a quote blocks the plan; one outside the target does not matter to it
            assert_eq!(core.view.proposed_plans().count() == 0, symbol == "SPY");
        }
        assert_eq!(
            r.codes.contains(&Code::StaleQuote),
            symbol == "SPY",
            "{r:?}"
        );
        let a = api::account(&h.gw);
        assert_eq!(a["totalUsd"], "0.00");
        assert_eq!(position(&a, symbol)["priceUsd"], "0.00");
        assert_eq!(position(&a, symbol)["valueUsd"], "0.00");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_rate_a_korean_holding_and_the_total_are_unknown() {
    let h = mixed_account().await;
    h.ctl.set_fx_mid("0");
    h.check(CheckKind::Regular).await;
    let a = api::account(&h.gw);
    assert_eq!(a["totalUsd"], "0.00");
    assert_eq!(a["totalKrw"], "0.00");
    assert_eq!(position(&a, "005930")["valueUsd"], "0.00");
    assert_eq!(position(&a, "005930")["priceUsd"], "0.00");
    assert_eq!(position(&a, "SPY")["valueUsd"], "5000.00");
    assert_eq!(a["curve"], serde_json::json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_log_never_shows_a_won_price_as_dollars() {
    let h = mixed_account().await;
    h.check(CheckKind::Regular).await;
    // the owner buys and sells by hand: two Korean orders and a US one, seen first while they are still open
    let orders = [
        ("005930", "BUY", 1, "70000"),
        ("0126Z0", "SELL", 2, "10000"),
        ("SPY", "BUY", 1, "500"),
    ];
    let ids = orders.map(|(symbol, side, qty, price)| {
        let id = h.ctl.inject_manual_order(symbol, side, qty, price);
        (id, qty, price)
    });
    assert_eq!(h.ctl.order(&ids[0].0).unwrap().currency, "KRW");
    assert_eq!(h.ctl.order(&ids[2].0).unwrap().currency, "USD");
    h.advance(60_000);
    h.check(CheckKind::Probe).await;
    for (id, qty, price) in &ids {
        h.ctl.fill_order(id, *qty, price);
    }
    h.advance(60_000);
    h.check(CheckKind::Probe).await;

    for kind in ["ORDER_OBSERVED", "FILL_OBSERVED"] {
        let log = api::log(&h.gw, Some(kind), None);
        let rows = log["items"].as_array().unwrap();
        assert_eq!(rows.len(), 3, "{kind} {log}");
        for (symbol, side, qty, _) in orders {
            let row = rows.iter().find(|r| r["symbol"] == symbol).unwrap();
            assert_eq!((&row["side"], &row["qty"]), (&side.into(), &qty.into()));
            if symbol == "SPY" {
                assert_eq!(row["priceUsd"], "500.00", "{row}");
            } else {
                assert!(row.get("priceUsd").is_none(), "{kind} {row}");
            }
        }
    }

    // the ledger keeps the price as the broker gave it
    let core = h.gw.core.lock().unwrap();
    let fill = |id: &str| {
        let f = core.view.fills.iter().find(|f| f.order_id == id).unwrap();
        f.event.avg_price_usd.to_string()
    };
    assert_eq!(fill(&ids[0].0), "70000");
    assert_eq!(fill(&ids[1].0), "10000");
}

/// One Korean and one US fill by hand on the day of `T0`, then the check after that day's close with both closes readable.
/// `seen` says whether a check saw the fills before the close too. Returns the Korean order's id.
async fn a_korean_and_a_us_fill_past_the_close(seen: bool) -> (Harness, String) {
    let h = mixed_account().await;
    h.check(CheckKind::Regular).await;
    h.advance(1_000);
    let [korean, _] = [("005930", "69000"), ("SPY", "505")].map(|(symbol, price)| {
        let id = h.ctl.inject_manual_order(symbol, "BUY", 1, price);
        h.ctl.fill_order(&id, 1, price);
        h.ctl.close_order(&id);
        id
    });
    if seen {
        h.advance(60_000);
        h.check(CheckKind::Probe).await;
    }

    let evening = parse_rfc3339("2026-11-04T22:00:00.000Z").unwrap();
    h.advance(evening.0 - h.clock_ms());
    h.refresh_days();
    let today = timeutil::ny_days(h.ctl.now_ms());
    for (symbol, close) in [("005930", "70000"), ("SPY", "510")] {
        let close = Dec::parse(close);
        let rows = [timeutil::prev_weekday(today), today].map(|day| CandleSpec {
            date: timeutil::fmt_date(day),
            open: close,
            high: close,
            low: close,
            close,
            volume: Dec::int(1_000),
        });
        h.ctl.set_candles(symbol, rows.to_vec());
    }
    h.check(CheckKind::PostClose).await;
    (h, korean)
}

/// The Korean and the US fill's `closeDiffPct` in the log, and the mean of the summary.
fn close_diffs(h: &Harness) -> (Option<f64>, Option<f64>, Option<f64>) {
    let log = api::log(&h.gw, Some("FILL_OBSERVED"), None);
    let of = |symbol: &str| {
        let rows = log["items"].as_array().unwrap();
        let row = rows.iter().find(|r| r["symbol"] == symbol).unwrap();
        row["closeDiffPct"].as_f64()
    };
    let mean = api::fills_summary(&h.gw)["meanCloseDiffPct"].as_f64();
    (of("005930"), of("SPY"), mean)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_korean_fill_is_not_compared_with_a_close() {
    // written again after the close, or written once by the first check that sees it
    for seen in [true, false] {
        let (h, korean) = a_korean_and_a_us_fill_past_the_close(seen).await;
        // (505 - 510) / 510 = -98 bp; only the US fill has a difference, in the ledger as on the screen
        assert_eq!(close_diffs(&h), (None, Some(-0.98), Some(-0.98)), "{seen}");
        let core = h.gw.core.lock().unwrap();
        let fill = core.view.fills.iter().find(|f| f.order_id == korean);
        assert_eq!(fill.unwrap().event.diff_vs_close_bp, None, "{seen}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_close_difference_an_older_gateway_wrote_for_a_korean_fill_is_not_shown() {
    let (h, korean) = a_korean_and_a_us_fill_past_the_close(true).await;
    {
        let mut core = h.gw.core.lock().unwrap();
        let fill = core.view.fills.iter().find(|f| f.order_id == korean);
        let mut old = fill.unwrap().event.clone();
        old.diff_vs_close_bp = Some(-142);
        let at = h.gw.clock.now();
        core.commit(at, &Event::FillObserved(old)).unwrap();
        // the ledger holds it: what is tested is that no answer gives it
        let fill = core.view.fills.iter().find(|f| f.order_id == korean);
        assert_eq!(core.view.close_diff_bp(fill.unwrap()), Some(-142));
    }
    assert_eq!(close_diffs(&h), (None, Some(-0.98), Some(-0.98)));
}
