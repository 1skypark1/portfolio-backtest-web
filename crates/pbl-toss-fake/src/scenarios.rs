//! M6 read scenarios F1 to F13, F26 and F27 (docs/m6/contract-8-draft.md section 4). Order scenarios F14 to F25 are M7.
//!
//! Each function builds the starting world (`fNN_*() -> Scenario`) or changes a running one (`fNN_stage(&Control, ..)`).
//! The fake only sets the world; the expected gateway outcome is in each doc comment and is asserted by the S8
//! integration tests.
//!
//! **About orders and the first reconcile (CONTRACT 8.11 L8).** A new ledger stops with `UNKNOWN_ORDER` when its first
//! reconcile sees an OPEN order or an order created on or after the ledger's creation trading day. So `baseline()` has no
//! orders at all, and the scenarios that need an order (F8, F9, F11) add it with a `*_stage` call *after* the gateway's
//! first reconcile. F26 is the opposite: its world already has the orders.

use crate::control::Control;
use crate::model::*;

fn start_ms(sc: &Scenario) -> i64 {
    match sc.clock {
        Clock::Fixed(ms) => ms,
        Clock::Real => std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64,
    }
}

/// F1: every request, token included, answers 403 `ip-not-allowed` (token endpoint: OAuth2 `access_denied`).
/// Expect `IP_NOT_ALLOWED` halt once, no calls after it (check that `ctl.requests()` stops growing), one `attention`.
pub fn f01_ip_not_allowed() -> Scenario {
    Scenario::baseline().with_fault(Fault::ip_not_allowed())
}

/// F2: another issuer takes the token. Call after the gateway has read once: every issued token answers 401
/// `token-revoked`. Expect `AUTH_INVALID` halt and `ctl.token_issues()` unchanged afterwards (no re-issue on 401).
pub fn f02_stage(ctl: &Control) {
    ctl.revoke_all_tokens();
}

/// F3: two gateways start together. The token endpoint is slowed so both would be in flight at once if the lock failed.
/// Expect the second `TOKEN_LOCK_HELD`, `ctl.token_issues() == 1`.
pub fn f03_concurrent_start() -> Scenario {
    Scenario::baseline().with_fault(Fault::delay(300).on_path("/oauth2/token"))
}

/// F4: the first `times` reads answer 429 with `Retry-After`. Expect the gateway to wait at least that long (compare
/// `RequestRecord::elapsed_ms` of consecutive requests), not to halt, and to record a missed check if the window passes.
pub fn f04_rate_limited(retry_after_sec: u64, times: u32) -> Scenario {
    Scenario::baseline().with_fault(
        Fault::rate_limited(retry_after_sec)
            .on_path("/api/v1/")
            .times(times),
    )
}

/// F5a: today is a holiday (no sessions). Expect `MARKET_CLOSED`.
pub fn f05_holiday() -> Scenario {
    Scenario::baseline().with_calendar(CalendarRule::Holiday)
}

/// F5b: early close (Fixed clock: 13:00 New York; Real clock: closes 90 minutes from start). Expect `cutoffAt` = close - leadMin.
pub fn f05_early_close() -> Scenario {
    Scenario::baseline().with_calendar(CalendarRule::EarlyClose)
}

/// F5c: after hours (Real clock: the regular session ended `minutes` ago). Expect `MARKET_CLOSED` or `PAST_CUTOFF`.
pub fn f05_after_hours(minutes: i64) -> Scenario {
    Scenario::baseline().with_calendar(CalendarRule::AfterClose { minutes })
}

/// F6a: SPY's quote is `age_sec` old. Expect `STALE_QUOTE`.
pub fn f06_stale_quote(age_sec: i64) -> Scenario {
    let mut sc = Scenario::baseline();
    if let Some(q) = sc.quotes.iter_mut().find(|q| q.symbol == "SPY") {
        q.time = QuoteTime::AgeSec(age_sec);
    }
    sc
}

/// F6b: quotes carry `timestamp: null` (A13 as the spec allows). Expect `STALE_QUOTE`.
pub fn f06_quote_time_null() -> Scenario {
    Scenario::baseline().with_toggles(|t| t.a13_timestamp = TimestampMode::Null)
}

/// F6c: the quote has no timestamp field at all (A13 false). Expect `STALE_QUOTE`.
pub fn f06_quote_time_absent() -> Scenario {
    Scenario::baseline().with_toggles(|t| t.a13_timestamp = TimestampMode::Absent)
}

/// F7: the holding changes between two reads. Every `/holdings` read flips SPY between an even and an odd quantity
/// right after answering, so any two reads of holdings disagree. Expect re-reads, then `SNAPSHOT_INCONSISTENT`.
pub fn f07_stage(ctl: &Control) {
    ctl.add_hook("/api/v1/holdings", 1, true, |c| {
        let q = c.holding_qty("SPY");
        let next = if q % 2 == 0 { q + 1 } else { q - 1 };
        c.set_holding("SPY", next, "480");
    });
}

/// F7 variant: the OPEN order list differs between the reads before and after the other reads (P2): after the first
/// order-list read, a manual order for `symbol` appears.
pub fn f07_open_orders_change_stage(ctl: &Control, symbol: &str) {
    let symbol = symbol.to_string();
    ctl.add_hook("/api/v1/orders", 1, false, move |c| {
        c.inject_manual_order(&symbol, "BUY", 1, "500.00");
    });
}

/// F8, step 1: a manual LOC order that matches a plan leg appears (not in the ledger). Returns its `orderId`.
/// Call after the first reconcile. Expect `MANUAL_MATCHED`.
pub fn f08_inject_leg(ctl: &Control, symbol: &str, side: &str, qty: i64, price: &str) -> String {
    ctl.inject_manual_order(symbol, side, qty, price)
}

/// F8, step 2: `filled` of the order's shares fill at `price`, then the order closes (CANCELED with the fill kept).
/// The holding moves with the fill. Expect `CLOSED_PARTIAL` and a reconcile that explains the position change.
pub fn f08_fill_and_close(ctl: &Control, id: &str, filled: i64, price: &str) {
    ctl.fill_order(id, filled, price);
    ctl.close_order(id);
}

/// F9: an order that matches no plan leg (a one-share sell of TLT). Expect `EXTERNAL_ORDER`. The open order now sits in the plan's
/// symbols, so the next plan is blocked (`OPEN_ORDERS_PRESENT`) and the old plan stays `PROPOSED` until its cutoff (decisions.md,
/// "S12: 통합 검토 뒤 정리"). Returns its `orderId`. Call after the first reconcile.
pub fn f09_stage(ctl: &Control) -> String {
    ctl.inject_manual_order("TLT", "SELL", 1, "94.00")
}

/// F10: SPY doubles with no order (split), plus an incoming transfer of 3 QQQ. Expect `POSITION_UNEXPLAINED`, and no
/// plan until the owner acknowledges the position. Call after the first reconcile.
pub fn f10_stage(ctl: &Control) {
    ctl.apply_split("SPY", 2);
    ctl.transfer_in("QQQ", 3, "420");
}

/// F11 world: orders appear in the list `delay_ms` after they are placed (detail too). Use with [`f11_stage`].
pub fn f11_scenario(delay_ms: i64) -> Scenario {
    Scenario::baseline().with_toggles(|t| {
        t.a9_list_delay_ms = delay_ms;
        t.a9_delay_applies_to_detail = true;
    })
}

/// F11 stage: `n` manual one-share orders (alternating BUY and SELL of SPY, already filled) placed in the past ending now, 1 s apart in
/// order time. With `n` even the position nets to zero. The gateway reads 100 CLOSED rows a page, so paging needs more than 100. During the delay window
/// they are invisible, so the gateway must raise no mismatch. Returns the ids.
pub fn f11_stage(ctl: &Control, n: usize) -> Vec<String> {
    let base = ctl.now_ms();
    (0..n)
        .map(|i| {
            let side = if i % 2 == 0 { "BUY" } else { "SELL" };
            let mut o =
                OrderSpec::pending("SPY", side, 1, "500.00", base - (n - 1 - i) as i64 * 1000);
            o.status = "FILLED".into();
            o.filled_quantity = o.quantity;
            o.avg_fill_price = o.price;
            o.filled_at_ms = Some(o.ordered_at_ms);
            let id = ctl.inject_order(o);
            let q = ctl.holding_qty("SPY");
            ctl.set_holding("SPY", if side == "BUY" { q + 1 } else { q - 1 }, "480");
            id
        })
        .collect()
}

/// F12: `Date` is `skew_sec` ahead of the gateway's clock (use the same clock for both). Expect `CLOCK_SKEW` when the
/// skew is over 30 s. Combine with `ctl.set_toggles(|t| t.a17_date_header = false)` to test a missing header.
pub fn f12_clock_skew(skew_sec: i64) -> Scenario {
    Scenario::baseline().with_toggles(|t| t.date_skew_sec = skew_sec)
}

/// F13: a read answers 422 `fake-unlisted-code`, a code that is in no classification table. Expect a deferral with
/// `UNCLASSIFIED_RESPONSE` recorded and no halt. `path_prefix` picks the endpoint (default `/api/v1/buying-power`).
pub fn f13_unknown_code(path_prefix: Option<&str>) -> Scenario {
    Scenario::baseline()
        .with_fault(Fault::unknown_4xx().on_path(path_prefix.unwrap_or("/api/v1/buying-power")))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum F26Variant {
    /// A PENDING order placed three days ago (open, but not created on the ledger's day).
    OpenOrder,
    /// A FILLED order placed today (not open, but on or after the ledger's creation day).
    TodayOrder,
    Both,
}

/// F26: a world that already has the orders L8 cannot tell from "ours". Start the gateway with a new ledger (first
/// install or recovered). Expect `UNKNOWN_ORDER` at the first reconcile. Ids are given by [`f26_order_ids`].
/// The order times are relative to `clock`, so a test on a fixed clock passes it here (setting it afterwards left the
/// orders on the wall clock, and the open order drifted past the fixed "now" three days after it was written).
pub fn f26_scenario(variant: F26Variant, clock: Clock) -> Scenario {
    let mut sc = Scenario {
        clock,
        ..Scenario::baseline()
    };
    let now = start_ms(&sc);
    let day = 86_400_000;
    let mut open = OrderSpec::pending("SPY", "BUY", 2, "498.00", now - 3 * day);
    open.order_id = "FAKE-ORD-F26-OPEN".into();
    let mut today = OrderSpec::pending("QQQ", "SELL", 1, "431.00", now - 60_000);
    today.order_id = "FAKE-ORD-F26-TODAY".into();
    today.status = "FILLED".into();
    today.filled_quantity = today.quantity;
    today.avg_fill_price = today.price;
    today.filled_at_ms = Some(now - 30_000);
    if matches!(variant, F26Variant::OpenOrder | F26Variant::Both) {
        sc.orders.push(open);
    }
    if matches!(variant, F26Variant::TodayOrder | F26Variant::Both) {
        sc.orders.push(today);
    }
    sc
}

pub fn f26_order_ids(variant: F26Variant) -> Vec<&'static str> {
    match variant {
        F26Variant::OpenOrder => vec!["FAKE-ORD-F26-OPEN"],
        F26Variant::TodayOrder => vec!["FAKE-ORD-F26-TODAY"],
        F26Variant::Both => vec!["FAKE-ORD-F26-OPEN", "FAKE-ORD-F26-TODAY"],
    }
}

/// F26 variant: the first read of the order list answers 429 once; the next attempt must still stop on the orders.
pub fn f26_first_orders_read_429(
    variant: F26Variant,
    retry_after_sec: u64,
    clock: Clock,
) -> Scenario {
    f26_scenario(variant, clock).with_fault(
        Fault::rate_limited(retry_after_sec)
            .on_path("/api/v1/orders")
            .times(1),
    )
}

/// F26 variant: the same kind of order injected after the first reconcile. Expect `EXTERNAL_ORDER` and no halt.
pub fn f26_late_order_stage(ctl: &Control) -> String {
    ctl.inject_manual_order("SPY", "BUY", 2, "498.00")
}

/// F27, case 1: the order the ledger knows has vanished from the broker. Expect `RECONCILE_MISMATCH`.
pub fn f27_order_vanishes(ctl: &Control, id: &str) -> bool {
    ctl.remove_order(id)
}

/// F27, case 2: the filled quantity of a known order went down to `new_filled` (and the holding with it). Expect
/// `RECONCILE_MISMATCH`.
pub fn f27_fill_shrinks(ctl: &Control, id: &str, new_filled: i64, price: &str) -> bool {
    ctl.fill_order(id, new_filled, price)
}
