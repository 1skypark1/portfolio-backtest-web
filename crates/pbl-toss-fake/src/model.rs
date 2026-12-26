//! Scenario description and the mutable world state behind the fake.

use crate::dec::Dec;
use crate::timeutil as t;
use std::collections::BTreeMap;
use std::sync::Arc;

// Synthetic credentials. None of them has the shape of a real secret; tests assert they never leave the gateway
// (CONTRACT 8.12 W7).
pub const FAKE_CLIENT_ID: &str = "fake-client-id-0001";
pub const FAKE_CLIENT_SECRET: &str = "fake-client-secret-not-real";
pub const FAKE_ACCOUNT_NO: &str = "FAKE-ACCT-000-000";
pub const FAKE_ACCOUNT_SEQ: i64 = 7_000_001;
pub const TOKEN_PREFIX: &str = "fake-access-token-";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Clock {
    /// The fake's idea of "now" is frozen at this Unix ms. The gateway under test must use the same clock.
    Fixed(i64),
    /// System time. Calendar windows are then built relative to the moment the server starts.
    Real,
}

/// How the quote timestamp field behaves (assumption A13).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimestampMode {
    Present,
    /// Field present with `null`.
    Null,
    /// Field missing entirely.
    Absent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QuoteTime {
    /// Resolved at query time to the fake's now.
    Now,
    /// Resolved at query time to `now - n seconds`.
    AgeSec(i64),
    At(i64),
    Null,
}

/// Assumption toggles (CONTRACT 8.16 / draft section 4). Defaults are the documented-true side.
#[derive(Clone, Debug)]
pub struct Toggles {
    /// A1: list and detail carry `clientOrderId`. Confirmed false by the spec; default false.
    pub a1_client_order_id: bool,
    /// A5: a 429 on order creation still created the order. M7 only (there is no POST in M6); stored for S8/M7 tests.
    pub a5_rate_limited_create_makes_order: bool,
    /// A6: a sell fill's proceeds are buying power at once. False: they wait for `settle_pending()`.
    pub a6_sell_proceeds_reusable: bool,
    /// A9: milliseconds before a new order shows in the list (detail is gated by `a9_delay_applies_to_detail`).
    pub a9_list_delay_ms: i64,
    pub a9_delay_applies_to_detail: bool,
    /// A10: orders made outside the API (`Origin::Manual`/`External`) appear in the list and detail.
    pub a10_manual_orders_listed: bool,
    /// A13: quote timestamp field.
    pub a13_timestamp: TimestampMode,
    /// A17: send a `Date` header at all.
    pub a17_date_header: bool,
    /// Seconds added to the `Date` header relative to the fake's now (F12).
    pub date_skew_sec: i64,
    /// Enforce the per-group per-second limits from `toss-shape.json` with real 429s. Off by default (flaky for tests
    /// that did not ask for it); faults give deterministic 429s.
    pub enforce_rate_limits: bool,
    /// How `market-calendar/US` answers a `date` with no session (a weekend, a holiday). The real broker's answer for a
    /// Korean Saturday was that date with every session null (2026-11-07, issue #31); the other form is allowed by the
    /// gateway too (DA-R3), so both can be chosen.
    pub calendar_off_day: OffDayAnswer,
    /// `market-calendar/US` answers for the Korean date whatever `date` says (a broker that ignores the parameter). For tests
    /// of the gateway's answer check.
    pub calendar_ignores_date: bool,
}

/// The two forms of a calendar answer for a day without a regular session.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum OffDayAnswer {
    /// `today` is the day asked, every session null; the neighbours are the business days around it.
    #[default]
    SameDate,
    /// `today` is the next business day; `previousBusinessDay` is the business day before the day asked.
    NextBusinessDay,
}

impl Default for Toggles {
    fn default() -> Self {
        Toggles {
            a1_client_order_id: false,
            a5_rate_limited_create_makes_order: false,
            a6_sell_proceeds_reusable: false,
            a9_list_delay_ms: 0,
            a9_delay_applies_to_detail: true,
            calendar_off_day: OffDayAnswer::SameDate,
            calendar_ignores_date: false,
            a10_manual_orders_listed: true,
            a13_timestamp: TimestampMode::Present,
            a17_date_header: true,
            date_skew_sec: 0,
            enforce_rate_limits: false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
    Ours,
    Manual,
    External,
}

#[derive(Clone, Debug)]
pub struct OrderSpec {
    pub order_id: String,
    /// Returned only when `Toggles::a1_client_order_id` is on.
    pub client_order_id: Option<String>,
    pub origin: Origin,
    pub symbol: String,
    pub side: String,
    pub order_type: String,
    pub time_in_force: String,
    pub status: String,
    pub price: Option<Dec>,
    pub quantity: Dec,
    pub filled_quantity: Dec,
    pub avg_fill_price: Option<Dec>,
    pub currency: String,
    pub ordered_at_ms: i64,
    pub canceled_at_ms: Option<i64>,
    pub filled_at_ms: Option<i64>,
    pub settlement_date: Option<String>,
    /// A PARTIAL_FILLED order is normally OPEN; set to list it under CLOSED (the enum map allows both).
    pub closed_partial: bool,
}

impl OrderSpec {
    /// A pending LIMIT+CLS (LOC) order with no fills, in the currency of the symbol's market.
    pub fn pending(
        symbol: &str,
        side: &str,
        qty: i64,
        price: &str,
        ordered_at_ms: i64,
    ) -> OrderSpec {
        OrderSpec {
            order_id: String::new(),
            client_order_id: None,
            origin: Origin::Manual,
            symbol: symbol.into(),
            side: side.into(),
            order_type: "LIMIT".into(),
            time_in_force: "CLS".into(),
            status: "PENDING".into(),
            price: Some(Dec::parse(price)),
            quantity: Dec::int(qty),
            filled_quantity: Dec::ZERO,
            avg_fill_price: None,
            currency: market_of(symbol).1.into(),
            ordered_at_ms,
            canceled_at_ms: None,
            filled_at_ms: None,
            settlement_date: None,
            closed_partial: false,
        }
    }
    pub fn is_open(&self) -> bool {
        match self.status.as_str() {
            "PENDING" | "PENDING_CANCEL" | "PENDING_REPLACE" => true,
            "PARTIAL_FILLED" => !self.closed_partial,
            _ => false,
        }
    }
}

#[derive(Clone, Debug)]
pub struct HoldingSpec {
    pub symbol: String,
    pub name: String,
    pub quantity: Dec,
    pub avg_price: Dec,
}

#[derive(Clone, Debug)]
pub struct QuoteSpec {
    pub symbol: String,
    /// In the symbol's own currency: won for a Korean stock.
    pub price: Dec,
    pub time: QuoteTime,
}

/// The `(marketCountry, currency)` of a symbol: a KRX code has a digit in it (`005930`, `0126Z0`), a US ticker has none.
pub(crate) fn market_of(symbol: &str) -> (&'static str, &'static str) {
    if symbol.bytes().any(|b| b.is_ascii_digit()) {
        ("KR", "KRW")
    } else {
        ("US", "USD")
    }
}

#[derive(Clone, Debug)]
pub struct CandleSpec {
    /// New York trading date `YYYY-MM-DD`.
    pub date: String,
    pub open: Dec,
    pub high: Dec,
    pub low: Dec,
    pub close: Dec,
    pub volume: Dec,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Session {
    pub start_ms: i64,
    pub end_ms: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CalDay {
    pub date: String,
    pub pre: Option<Session>,
    pub regular: Option<Session>,
    pub after: Option<Session>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Calendar {
    pub today: CalDay,
    pub previous: CalDay,
    pub next: CalDay,
}

/// How the calendar is built when the server starts (so one scenario works with a fixed or a real clock).
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)]
pub enum CalendarRule {
    /// Regular session around now: Fixed clock gives 09:30-16:00 New York of the clock's date; Real gives
    /// `now-120min .. now+180min`.
    Standard,
    /// Early close: Fixed 09:30-13:00 New York; Real `now-120min .. now+90min`.
    EarlyClose,
    /// Market closed all day (today has no sessions).
    Holiday,
    /// Regular session ended `minutes` ago (Real); Fixed uses the standard session of the date, so pick a clock after close.
    AfterClose {
        minutes: i64,
    },
    Custom(Calendar),
}

impl CalendarRule {
    pub fn resolve(&self, now_ms: i64, real: bool) -> Calendar {
        let today = t::ny_days(now_ms);
        let day = |d: i64, regular: Option<Session>, with_ext: bool| CalDay {
            date: t::fmt_date(d),
            pre: with_ext.then(|| Session {
                start_ms: t::ny_local_to_utc_ms(d, 4, 0),
                end_ms: t::ny_local_to_utc_ms(d, 9, 30),
            }),
            after: with_ext.then(|| Session {
                start_ms: t::ny_local_to_utc_ms(d, 16, 0),
                end_ms: t::ny_local_to_utc_ms(d, 20, 0),
            }),
            regular,
        };
        let std = |d: i64, close_h: i64| Session {
            start_ms: t::ny_local_to_utc_ms(d, 9, 30),
            end_ms: t::ny_local_to_utc_ms(d, close_h, 0),
        };
        let min = 60_000;
        let (prev_d, next_d) = (t::prev_weekday(today), t::next_weekday(today));
        let regular_today = match self {
            CalendarRule::Custom(c) => return c.clone(),
            CalendarRule::Holiday => None,
            CalendarRule::Standard if real => Some(Session {
                start_ms: now_ms - 120 * min,
                end_ms: now_ms + 180 * min,
            }),
            CalendarRule::EarlyClose if real => Some(Session {
                start_ms: now_ms - 120 * min,
                end_ms: now_ms + 90 * min,
            }),
            CalendarRule::AfterClose { minutes } if real => Some(Session {
                start_ms: now_ms - (minutes + 390) * min,
                end_ms: now_ms - minutes * min,
            }),
            CalendarRule::EarlyClose => Some(std(today, 13)),
            _ => Some(std(today, 16)),
        };
        Calendar {
            today: day(
                today,
                regular_today.clone(),
                !real && regular_today.is_some(),
            ),
            previous: day(prev_d, Some(std(prev_d, 16)), !real),
            next: day(next_d, Some(std(next_d, 16)), !real),
        }
    }
}

impl Calendar {
    /// The day `d` (days since epoch) as this calendar knows it: the three days it was built with keep their sessions (a
    /// holiday, an early close, a session around a real clock); any other weekday has the standard 09:30-16:00 New York
    /// session, a weekend none. `ext` adds the pre- and after-market sessions to a standard day.
    fn day_of(&self, d: i64, ext: bool) -> CalDay {
        let date = t::fmt_date(d);
        for known in [&self.today, &self.previous, &self.next] {
            if known.date == date {
                return known.clone();
            }
        }
        if !t::is_weekday(d) {
            return CalDay {
                date,
                ..CalDay::default()
            };
        }
        let s = |h: i64, m: i64, h2: i64, m2: i64| Session {
            start_ms: t::ny_local_to_utc_ms(d, h, m),
            end_ms: t::ny_local_to_utc_ms(d, h2, m2),
        };
        CalDay {
            date,
            pre: ext.then(|| s(4, 0, 9, 30)),
            regular: Some(s(9, 30, 16, 0)),
            after: ext.then(|| s(16, 0, 20, 0)),
        }
    }

    fn business(&self, d: i64, ext: bool) -> bool {
        self.day_of(d, ext).regular.is_some()
    }

    fn step_business(&self, mut d: i64, step: i64, ext: bool) -> i64 {
        for _ in 0..30 {
            d += step;
            if self.business(d, ext) {
                return d;
            }
        }
        d
    }

    /// The answer of `market-calendar/US?date=` for the day `asked` (days since epoch). The route asks for the Korean date
    /// when the request has no `date`, as the real broker does (assumption A22).
    pub fn answer(&self, asked: i64, off_day: OffDayAnswer, ext: bool) -> Calendar {
        let prev = self.step_business(asked, -1, ext);
        if self.business(asked, ext) || off_day == OffDayAnswer::SameDate {
            let next = self.step_business(asked, 1, ext);
            return Calendar {
                today: self.day_of(asked, ext),
                previous: self.day_of(prev, ext),
                next: self.day_of(next, ext),
            };
        }
        let day = self.step_business(asked, 1, ext);
        let next = self.step_business(day, 1, ext);
        Calendar {
            today: self.day_of(day, ext),
            previous: self.day_of(prev, ext),
            next: self.day_of(next, ext),
        }
    }
}

#[derive(Clone, Debug)]
#[allow(clippy::large_enum_variant)]
pub enum FaultAction {
    /// Respond with an error. 400/401/403 on `/oauth2/token` use the OAuth2 body, everything else the API envelope.
    Error {
        status: u16,
        code: String,
        message: String,
        retry_after_sec: Option<u64>,
    },
    /// Close the connection without answering.
    Drop,
    /// Answer normally after a delay.
    Delay { ms: u64 },
}

/// Matches requests and replaces (or delays) the normal answer. Faults run before authentication, so a blanket fault
/// also hits token requests.
#[derive(Clone, Debug)]
pub struct Fault {
    pub method: Option<String>,
    /// Prefix of the request path; `None` matches everything.
    pub path_prefix: Option<String>,
    /// Let this many matching requests through first.
    pub skip: u32,
    /// How many matching requests to affect after `skip`; `None` is forever.
    pub times: Option<u32>,
    pub action: FaultAction,
}

impl Fault {
    pub fn error(status: u16, code: &str) -> Fault {
        Fault {
            method: None,
            path_prefix: None,
            skip: 0,
            times: None,
            action: FaultAction::Error {
                status,
                code: code.into(),
                message: String::new(),
                retry_after_sec: None,
            },
        }
    }
    /// F1: 403 `ip-not-allowed` on every request.
    pub fn ip_not_allowed() -> Fault {
        Fault::error(403, "ip-not-allowed")
    }
    /// F4: 429 `rate-limit-exceeded` with `Retry-After`.
    pub fn rate_limited(retry_after_sec: u64) -> Fault {
        Fault {
            action: FaultAction::Error {
                status: 429,
                code: "rate-limit-exceeded".into(),
                message: "too many requests".into(),
                retry_after_sec: Some(retry_after_sec),
            },
            ..Fault::error(429, "")
        }
    }
    /// F13: a 4xx whose code is not in the classification table.
    pub fn unknown_4xx() -> Fault {
        Fault::error(422, "fake-unlisted-code")
    }
    pub fn server_error() -> Fault {
        Fault::error(500, "internal-error")
    }
    pub fn drop_connection() -> Fault {
        Fault {
            action: FaultAction::Drop,
            ..Fault::error(0, "")
        }
    }
    pub fn delay(ms: u64) -> Fault {
        Fault {
            action: FaultAction::Delay { ms },
            ..Fault::error(0, "")
        }
    }
    pub fn on_path(mut self, prefix: &str) -> Fault {
        self.path_prefix = Some(prefix.into());
        self
    }
    pub fn on_method(mut self, m: &str) -> Fault {
        self.method = Some(m.into());
        self
    }
    pub fn skip(mut self, n: u32) -> Fault {
        self.skip = n;
        self
    }
    pub fn times(mut self, n: u32) -> Fault {
        self.times = Some(n);
        self
    }
}

/// Everything needed to start a fake. Build with [`Scenario::baseline`] and adjust.
#[derive(Clone, Debug)]
pub struct Scenario {
    pub clock: Clock,
    pub client_id: String,
    pub client_secret: String,
    pub account_no: String,
    pub account_seq: i64,
    pub token_ttl_sec: i64,
    pub holdings: Vec<HoldingSpec>,
    pub usd_buying_power: Dec,
    pub krw_buying_power: Dec,
    pub quotes: Vec<QuoteSpec>,
    pub candles: Vec<(String, Vec<CandleSpec>)>,
    /// USD to KRW mid rate.
    pub usd_krw_mid: Dec,
    pub commission_rate: String,
    pub calendar: CalendarRule,
    pub orders: Vec<OrderSpec>,
    pub toggles: Toggles,
    pub faults: Vec<Fault>,
}

impl Scenario {
    /// A healthy synthetic account with a real clock and an open regular session: three ETFs, fresh quotes, USD cash,
    /// no orders. Because no order exists, a gateway starting with a new ledger sees nothing for L8 to stop on;
    /// scenarios that need orders add them (F26 before the first reconcile, F8/F9/F11 after it).
    pub fn baseline() -> Scenario {
        let hold = |s: &str, name: &str, q: i64, avg: &str| HoldingSpec {
            symbol: s.into(),
            name: name.into(),
            quantity: Dec::int(q),
            avg_price: Dec::parse(avg),
        };
        let quote = |s: &str, p: &str| QuoteSpec {
            symbol: s.into(),
            price: Dec::parse(p),
            time: QuoteTime::Now,
        };
        let candles = ["SPY:500", "QQQ:430", "TLT:95"]
            .iter()
            .map(|e| {
                let (s, p) = e.split_once(':').unwrap();
                let base = Dec::parse(p);
                let rows = (0..30)
                    .map(|i| {
                        let c = base.sub(Dec::int(i % 5));
                        CandleSpec {
                            date: String::new(),
                            open: c,
                            high: c.add(Dec::int(2)),
                            low: c.sub(Dec::int(2)),
                            close: c,
                            volume: Dec::int(1_000_000 + i * 1000),
                        }
                    })
                    .collect();
                (s.to_string(), rows)
            })
            .collect();
        Scenario {
            clock: Clock::Real,
            client_id: FAKE_CLIENT_ID.into(),
            client_secret: FAKE_CLIENT_SECRET.into(),
            account_no: FAKE_ACCOUNT_NO.into(),
            account_seq: FAKE_ACCOUNT_SEQ,
            token_ttl_sec: 86_400,
            holdings: vec![
                hold("SPY", "Synthetic S&P ETF", 10, "480"),
                hold("QQQ", "Synthetic Nasdaq ETF", 5, "400"),
                hold("TLT", "Synthetic Bond ETF", 20, "100"),
            ],
            usd_buying_power: Dec::parse("1000.00"),
            krw_buying_power: Dec::int(500_000),
            quotes: vec![
                quote("SPY", "500.00"),
                quote("QQQ", "430.00"),
                quote("TLT", "95.00"),
            ],
            candles,
            usd_krw_mid: Dec::parse("1380.50"),
            commission_rate: "0.001".into(),
            calendar: CalendarRule::Standard,
            orders: vec![],
            toggles: Toggles::default(),
            faults: vec![],
        }
    }

    /// Same world with a frozen clock; the gateway under test must be given the same instant.
    pub fn baseline_fixed(unix_ms: i64) -> Scenario {
        Scenario {
            clock: Clock::Fixed(unix_ms),
            ..Scenario::baseline()
        }
    }

    pub fn with_fault(mut self, f: Fault) -> Scenario {
        self.faults.push(f);
        self
    }
    pub fn with_toggles(mut self, f: impl FnOnce(&mut Toggles)) -> Scenario {
        f(&mut self.toggles);
        self
    }
    pub fn with_calendar(mut self, r: CalendarRule) -> Scenario {
        self.calendar = r;
        self
    }
    pub fn with_order(mut self, o: OrderSpec) -> Scenario {
        self.orders.push(o);
        self
    }
}

pub type HookFn = Arc<dyn Fn(&crate::control::Control) + Send + Sync>;

pub struct Hook {
    pub path_prefix: String,
    /// 1-based index (among matching requests since registration) at which to start firing.
    pub from_call: u64,
    pub repeat: bool,
    pub(crate) seen: u64,
    pub(crate) fired: bool,
    pub f: HookFn,
}

#[derive(Clone, Debug)]
pub struct RequestRecord {
    pub seq: u64,
    pub method: String,
    pub path: String,
    pub query: String,
    pub status: u16,
    /// Milliseconds since the server started (real time).
    pub elapsed_ms: u64,
    /// Fake-clock time when the request arrived.
    pub at_ms: i64,
    pub dropped: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Counts {
    /// Successful `POST /oauth2/token` calls (tokens issued).
    pub token_issues: u64,
    /// Every `POST /api/v1/orders` that reached the fake. M6 expects 0.
    pub post_orders: u64,
    pub requests: u64,
    pub rate_limited: u64,
    /// `"METHOD /path"` with ids collapsed (`/orders/{orderId}`).
    pub by_route: BTreeMap<String, u64>,
}

pub struct State {
    pub scenario: Scenario,
    pub now_fixed: Option<i64>,
    pub real_offset_ms: i64,
    pub orders: Vec<OrderSpec>,
    pub holdings: BTreeMap<String, HoldingSpec>,
    pub quotes: BTreeMap<String, QuoteSpec>,
    /// Symbols whose quote names another currency than their market's.
    pub quote_currency: BTreeMap<String, String>,
    pub usd_cash: Dec,
    pub pending_settlement: Dec,
    pub sellable_override: BTreeMap<String, Dec>,
    pub calendar: Calendar,
    pub faults: Vec<(Fault, u32)>,
    pub hooks: Vec<Hook>,
    pub tokens: Vec<TokenRec>,
    pub token_seq: u64,
    pub next_order_no: u64,
    pub counts: Counts,
    pub log: Vec<RequestRecord>,
    pub window: BTreeMap<&'static str, (tokio::time::Instant, u32)>,
    pub started: tokio::time::Instant,
}

pub struct TokenRec {
    pub value: String,
    pub expires_at_ms: i64,
    pub revoked: bool,
}

impl State {
    pub fn now_ms(&self) -> i64 {
        match self.now_fixed {
            Some(v) => v,
            None => {
                let d = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default();
                d.as_millis() as i64 + self.real_offset_ms
            }
        }
    }
}
