//! The shape check (`pbl toss shape-check`): the gateway makes the read calls and compares what came back with what the
//! contract assumes, so the CLI never holds a token (section 8.2). The answer is a count of differences; the names of the
//! differing assumptions go to the log as fixed words (no values).

use crate::broker::Broker;
use crate::clock::GwClock;
use pbl_toss::{CandlesQuery, OrdersQuery, ReadApi};

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ShapeReport {
    pub diffs: u32,
    pub notes: Vec<&'static str>,
}

impl ShapeReport {
    fn diff(&mut self, note: &'static str) {
        self.diffs += 1;
        self.notes.push(note);
    }
}

/// One pass over the read endpoints M6 uses. `symbol` is a held or target symbol for the per-symbol reads.
pub fn check(broker: &Broker, symbol: Option<&str>, clock: &dyn GwClock) -> ShapeReport {
    let api: &(dyn ReadApi + Send + Sync) = broker.api();
    let mut r = ShapeReport::default();
    let account = match api.accounts() {
        Ok(a) => {
            if a.meta.date.is_none() {
                r.diff("A17_NO_DATE_HEADER");
            }
            a.value
                .iter()
                .find(|x| x.account_type == pbl_toss::AccountType::Brokerage)
                .map(|x| x.account_seq)
        }
        Err(_) => {
            r.diff("ACCOUNTS_UNREADABLE");
            None
        }
    };
    let Some(acct) = account else {
        r.diff("NO_BROKERAGE_ACCOUNT");
        return r;
    };
    match api.orders(acct, &OrdersQuery::open()) {
        Ok(p) => {
            // A1: the list has no client order id. The types do not carry one, so a response with it would still decode;
            // what can be checked here is that every order has an execution block (A8).
            if p.value.orders.iter().any(|o| o.execution.is_none()) {
                r.diff("A8_ORDER_WITHOUT_EXECUTION");
            }
        }
        Err(_) => r.diff("ORDERS_UNREADABLE"),
    }
    if api.holdings(acct, None).is_err() {
        r.diff("HOLDINGS_UNREADABLE");
    }
    if api.buying_power(acct, "USD").is_err() {
        r.diff("BUYING_POWER_UNREADABLE");
    }
    match api.commissions(acct) {
        Ok(c) => {
            let us = c
                .value
                .iter()
                .find(|x| x.market_country == pbl_toss::MarketCountry::Us);
            match us {
                Some(u)
                    if pbl_account::money::Rate::parse(&u.commission_rate)
                        .and_then(|x| x.ppm_ceil())
                        .is_some() => {}
                _ => r.diff("A15_COMMISSION_RATE"),
            }
        }
        Err(_) => r.diff("COMMISSIONS_UNREADABLE"),
    }
    // the calendar is read as the checks read it: for New York's day (section 8.3)
    let today = crate::nytime::ny_date(clock.now());
    match api.market_calendar_us(Some(&today.to_string())) {
        Ok(c) => {
            if crate::broker::calendar_answer(today, &c.value).is_err() {
                r.diff("CALENDAR_OTHER_DAY");
            }
            if c.value.today.regular_market.is_some()
                && (c.value.previous_business_day.is_none() || c.value.next_business_day.is_none())
            {
                r.diff("A11_CALENDAR_NEIGHBOURS");
            }
        }
        Err(_) => r.diff("CALENDAR_UNREADABLE"),
    }
    // A22: without `date` the broker answers for the Korean date. Reported only; the checks always name the day. The two dates
    // differ only from Korean midnight to New York midnight, so only a check run then can see it.
    match api.market_calendar_us(None) {
        Ok(c) => {
            if c.value.today.date != today.to_string() {
                r.diff("A22_CALENDAR_DEFAULT_DATE");
            }
        }
        Err(_) => r.diff("CALENDAR_UNDATED_UNREADABLE"),
    }
    if let Some(s) = symbol {
        match api.prices(&[s]) {
            Ok(p) => {
                if p.value.iter().any(|x| x.timestamp.is_none()) {
                    r.diff("A13_QUOTE_WITHOUT_TIME");
                }
            }
            Err(_) => r.diff("PRICES_UNREADABLE"),
        }
        let mut q = CandlesQuery::daily(s);
        q.count = Some(3);
        match api.candles(&q) {
            Ok(c) => {
                if c.value.candles.is_empty() {
                    r.diff("A21_NO_CANDLES");
                }
            }
            Err(_) => r.diff("CANDLES_UNREADABLE"),
        }
        if api.sellable_quantity(acct, s).is_err() {
            r.diff("SELLABLE_UNREADABLE");
        }
    }
    if api.exchange_rate("USD", "KRW", None).is_err() {
        r.diff("FX_UNREADABLE");
    }
    r
}
