//! Reading the broker: assembles the observation (section 8.3 Snapshot) and the order lists from `ReadApi` calls.
//!
//! Nothing here writes to the ledger. A failed read is classified into the section 8.14 outcome the caller acts on
//! ([`ReadFail`]): a halt (`IP_NOT_ALLOWED`, `AUTH_INVALID`, `CLOCK_SKEW`) or a deferral. The broker's text never leaves this
//! module: only the status class is kept (the `pbl-toss` error type already drops messages).

use crate::nytime::{self, parse_rfc3339};
use pbl_account::code::Code;
use pbl_account::money::{Decimal, Rate};
use pbl_account::order::ListKind;
use pbl_account::reconcile::BrokerOrder;
use pbl_account::snapshot::{
    Cash, Holding, OpenOrder, PrevClose, Quote, Session, SessionState, Side, Snapshot,
    is_won_symbol,
};
use pbl_account::time::{Millis, TradingDate};
use pbl_toss::{
    AccountSeq, CandlesQuery, ErrorClass, OrdersQuery, QueryStatus, ReadApi, ReadError, Reply,
    ResponseMeta,
};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// A read that did not give a usable answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReadFail {
    /// Raises a halt (H3: reads stop for `IP_NOT_ALLOWED` and `AUTH_INVALID`).
    Halt(Code),
    /// Transient or unrecognised: try again at the next check; record the code.
    Defer(Code),
}

impl ReadFail {
    pub fn code(&self) -> Code {
        match self {
            ReadFail::Halt(c) | ReadFail::Defer(c) => *c,
        }
    }
}

pub fn classify(e: &ReadError) -> ReadFail {
    match e.class() {
        ErrorClass::AuthInvalid => ReadFail::Halt(Code::AuthInvalid),
        ErrorClass::IpNotAllowed => ReadFail::Halt(Code::IpNotAllowed),
        ErrorClass::RateLimited => ReadFail::Defer(Code::RateLimited),
        ErrorClass::Maintenance
        | ErrorClass::ServerError
        | ErrorClass::Transport
        | ErrorClass::TokenUnavailable => ReadFail::Defer(Code::BrokerUnavailable),
        _ => ReadFail::Defer(Code::UnclassifiedResponse),
    }
}

/// Parses the HTTP `Date` header (`Sun, 06 Nov 1994 08:49:37 GMT`).
pub fn parse_http_date(s: &str) -> Option<Millis> {
    let parts: Vec<&str> = s.split_whitespace().collect();
    if parts.len() != 6 || parts[5] != "GMT" {
        return None;
    }
    let day: i64 = parts[1].parse().ok()?;
    let month = match parts[2] {
        "Jan" => 1,
        "Feb" => 2,
        "Mar" => 3,
        "Apr" => 4,
        "May" => 5,
        "Jun" => 6,
        "Jul" => 7,
        "Aug" => 8,
        "Sep" => 9,
        "Oct" => 10,
        "Nov" => 11,
        "Dec" => 12,
        _ => return None,
    };
    let year: i64 = parts[3].parse().ok()?;
    let t: Vec<&str> = parts[4].split(':').collect();
    if t.len() != 3 {
        return None;
    }
    let (h, m, sec): (i64, i64, i64) = (t[0].parse().ok()?, t[1].parse().ok()?, t[2].parse().ok()?);
    let days = nytime::days_from_civil(year, month, day);
    if nytime::civil_from_days(days) != (year, month, day) || h > 23 || m > 59 || sec > 60 {
        return None;
    }
    Some(Millis(
        days * 86_400_000 + h * 3_600_000 + m * 60_000 + sec * 1000,
    ))
}

/// How a `market-calendar/US?date=` answer relates to the day asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CalendarAnswer {
    /// `today` is the day asked (its regular session is null when the market does not open that day).
    SameDay,
    /// `today` is the later day given and `previousBusinessDay` is before the day asked: the day asked has no session (a
    /// weekend, a holiday; the broker may answer either way, toss-shape, DA-R3).
    NextBusinessDay(TradingDate),
}

/// Checks that a calendar answer is about `asked` (section 8.3). Any other answer (an earlier day, a later day whose previous
/// business day is not before the day asked, such as a calendar that ignored `date`, an unreadable date) is not used.
pub fn calendar_answer(
    asked: TradingDate,
    cal: &pbl_toss::MarketCalendar,
) -> Result<CalendarAnswer, ReadFail> {
    let bad = ReadFail::Defer(Code::UnclassifiedResponse);
    let date = TradingDate::parse(&cal.today.date).ok_or(bad.clone())?;
    if date == asked {
        return Ok(CalendarAnswer::SameDay);
    }
    let prev = cal
        .previous_business_day
        .as_ref()
        .and_then(|p| TradingDate::parse(&p.date));
    if date > asked && prev.is_some_and(|p| p < asked) {
        Ok(CalendarAnswer::NextBusinessDay(date))
    } else {
        Err(bad)
    }
}

/// Largest allowed difference between the broker's `Date` and this machine's clock (`CLOCK_SKEW`, assumption A17).
pub const MAX_CLOCK_SKEW_MS: i64 = 30_000;

pub use crate::schedule::DayFacts;

/// One complete observation: the snapshot, the open-order list read once more after the other parts (P2), the day's
/// calendar facts, and whether the broker sent a `Date` header at all (assumption A17).
#[derive(Clone, Debug)]
pub struct Observation {
    pub snapshot: Snapshot,
    pub reread: Vec<OpenOrder>,
    pub facts: Option<DayFacts>,
    /// The regular session's open, null on a holiday (feeds the check schedule).
    pub open_at: Option<Millis>,
    /// Holdings read again after everything else equal the first read. A fill landing while the observation is assembled
    /// makes the parts disagree, and an observation that disagrees with itself is not used (P2 `SNAPSHOT_INCONSISTENT`).
    pub holdings_stable: bool,
    pub date_header_seen: bool,
}

pub struct Broker {
    api: Arc<dyn ReadApi + Send + Sync>,
    configured_seq: Option<i64>,
    account: std::sync::Mutex<Option<AccountSeq>>,
}

fn dec(s: &str) -> Result<Decimal, ReadFail> {
    Decimal::parse(s).map_err(|_| ReadFail::Defer(Code::UnclassifiedResponse))
}

/// A whole number of shares. A fraction is refused: the plan arithmetic is in whole shares (section 8.3).
fn qty(s: &str) -> Result<u64, ReadFail> {
    let d = dec(s)?;
    let m = d.micros();
    if m < 0 || m % 1_000_000 != 0 {
        return Err(ReadFail::Defer(Code::UnclassifiedResponse));
    }
    u64::try_from(m / 1_000_000).map_err(|_| ReadFail::Defer(Code::UnclassifiedResponse))
}

fn side(s: &pbl_toss::Side) -> Result<Side, ReadFail> {
    match s {
        pbl_toss::Side::Buy => Ok(Side::Buy),
        pbl_toss::Side::Sell => Ok(Side::Sell),
        pbl_toss::Side::Other(_) => Err(ReadFail::Defer(Code::UnclassifiedResponse)),
    }
}

fn time(s: &str) -> Result<Millis, ReadFail> {
    parse_rfc3339(s).ok_or(ReadFail::Defer(Code::UnclassifiedResponse))
}

fn order_to_open(o: &pbl_toss::Order) -> Result<OpenOrder, ReadFail> {
    Ok(OpenOrder {
        order_id: o.order_id.clone(),
        symbol: o.symbol.clone(),
        side: side(&o.side)?,
        qty: qty(&o.quantity)?,
        filled_qty: match &o.execution {
            Some(e) => qty(&e.filled_quantity)?,
            // The spec says `execution` is always there; a missing one is unknown, not zero (pbl-toss docs).
            None => return Err(ReadFail::Defer(Code::UnclassifiedResponse)),
        },
        limit_price_usd: match &o.price {
            Some(p) => Some(dec(p)?),
            None => None,
        },
        ordered_at: time(&o.ordered_at)?,
    })
}

/// Fill details the reconcile type does not carry (R8).
#[derive(Clone, Debug, Default)]
pub struct FillInfo {
    pub avg_price: Option<Decimal>,
    pub fee: Option<Decimal>,
    pub settlement: Option<TradingDate>,
    /// The broker's `filledAt`, when it gives one: the time of the order's last fill.
    pub filled_at: Option<Millis>,
}

impl FillInfo {
    /// The New York day of [`Self::filled_at`].
    pub fn filled_day(&self) -> Option<TradingDate> {
        self.filled_at.map(nytime::ny_date)
    }
}

fn fill_info(o: &pbl_toss::Order) -> FillInfo {
    let e = o.execution.as_ref();
    FillInfo {
        avg_price: e
            .and_then(|e| e.average_filled_price.as_deref())
            .and_then(|s| Decimal::parse(s).ok()),
        fee: e
            .and_then(|e| e.commission.as_deref())
            .and_then(|s| Decimal::parse(s).ok()),
        settlement: e
            .and_then(|e| e.settlement_date.as_deref())
            .and_then(|s| TradingDate::parse(s.get(..10)?)),
        filled_at: e
            .and_then(|e| e.filled_at.as_deref())
            .and_then(parse_rfc3339),
    }
}

/// The lists as read: the reconcile rows, one per order id, plus the fill details of the same reading by order id.
#[derive(Clone, Debug, Default)]
pub struct OrderLists {
    pub orders: Vec<BrokerOrder>,
    pub fills: BTreeMap<String, FillInfo>,
    /// Every order the OPEN list showed, also one whose row is now the later CLOSED one (L8).
    pub seen_open: BTreeSet<String>,
    /// Official closes (A21) of the days a fill may be compared with, by `(symbol, trading day)`. Filled in by the check only
    /// when the close exists, i.e. after the day's close; empty otherwise.
    pub closes: BTreeMap<(String, TradingDate), Decimal>,
    /// When the last page had arrived, so every fill in `orders` had been seen (R7). Filled in by the check.
    pub read_at: Millis,
}

fn order_to_broker(o: &pbl_toss::Order, list: ListKind) -> Result<BrokerOrder, ReadFail> {
    let open = order_to_open(o)?;
    Ok(BrokerOrder {
        order_id: open.order_id,
        symbol: open.symbol,
        side: open.side,
        qty: open.qty,
        filled_qty: open.filled_qty,
        list,
        limit_price_usd: open.limit_price_usd,
        ordered_at: open.ordered_at,
        trading_date: nytime::ny_date(open.ordered_at),
    })
}

impl Broker {
    pub fn new(api: Arc<dyn ReadApi + Send + Sync>, configured_account_seq: Option<i64>) -> Broker {
        Broker {
            api,
            configured_seq: configured_account_seq,
            account: std::sync::Mutex::new(None),
        }
    }

    pub fn api(&self) -> &(dyn ReadApi + Send + Sync) {
        self.api.as_ref()
    }

    fn account(&self, skew: &mut SkewCheck) -> Result<AccountSeq, ReadFail> {
        if let Some(a) = *self.account.lock().unwrap() {
            return Ok(a);
        }
        let reply = skew.track(self.api.accounts())?;
        let seq = match self.configured_seq {
            Some(s) => reply
                .value
                .iter()
                .find(|a| a.account_seq.0 == s)
                .map(|a| a.account_seq),
            None => {
                let brokerage: Vec<_> = reply
                    .value
                    .iter()
                    .filter(|a| a.account_type == pbl_toss::AccountType::Brokerage)
                    .collect();
                (brokerage.len() == 1).then(|| brokerage[0].account_seq)
            }
        };
        let seq = seq.ok_or(ReadFail::Defer(Code::UnclassifiedResponse))?;
        *self.account.lock().unwrap() = Some(seq);
        Ok(seq)
    }

    /// The open list, as order rows.
    fn open_orders(
        &self,
        acct: AccountSeq,
        skew: &mut SkewCheck,
    ) -> Result<Vec<pbl_toss::Order>, ReadFail> {
        let page = skew.track(self.api.orders(acct, &OrdersQuery::open()))?;
        Ok(page.value.orders)
    }

    /// Reads everything section 8.3 puts in a Snapshot. `symbols` are the target's symbols (quotes and previous closes are
    /// read for them and for held symbols; the previous close only for the target's).
    pub fn observe(
        &self,
        now: Millis,
        target_symbols: &[String],
        clock: &dyn crate::clock::GwClock,
    ) -> Result<Observation, ReadFail> {
        let mut skew = SkewCheck::new(clock);
        let acct = self.account(&mut skew)?;
        let mut parts: BTreeMap<String, Millis> = BTreeMap::new();
        let stamp = |parts: &mut BTreeMap<String, Millis>, name: &str| {
            parts.insert(name.to_string(), clock.now());
        };

        // calendar: always for the New York day of `now`. Without `date` the broker answers for the Korean date, a day ahead
        // from Korean midnight to New York midnight (assumption A22, issue #31), and every judgement of "today" below (the
        // session, the day's close for R8, the schedule) would be about the wrong day.
        let trading_date = nytime::ny_date(now);
        let cal = skew
            .track(self.api.market_calendar_us(Some(&trading_date.to_string())))?
            .value;
        stamp(&mut parts, "calendar");
        let answer = calendar_answer(trading_date, &cal)?;
        // the day whose close is "the previous close": the calendar's previous business day. Picking it by date, and not as
        // "the newest candle before today", means a candle stamped in a way this code does not expect leaves the close missing
        // (the plan is then blocked `SNAPSHOT_INCONSISTENT`, visibly) instead of quietly taking the wrong day's close.
        let prev_day = cal
            .previous_business_day
            .as_ref()
            .and_then(|b| TradingDate::parse(&b.date));
        let mut open_at = None;
        let (session, facts) = {
            // an answer about the next business day says the day asked has no session
            let regular = match answer {
                CalendarAnswer::SameDay => &cal.today.regular_market,
                CalendarAnswer::NextBusinessDay(_) => &None,
            };
            let (state, close_at) = match regular {
                None => (SessionState::Closed, None),
                Some(s) => {
                    let start = time(&s.start_time)?;
                    let end = time(&s.end_time)?;
                    open_at = Some(start);
                    let st = if now >= start && now < end {
                        SessionState::Open
                    } else if now < start {
                        SessionState::Pre
                    } else {
                        SessionState::Post
                    };
                    (st, Some(end))
                }
            };
            let month_of = |d: &str| TradingDate::parse(d).map(nytime::year_month);
            let this_month = nytime::year_month(trading_date);
            let first = cal
                .previous_business_day
                .as_ref()
                .and_then(|b| month_of(&b.date))
                .map(|m| m != this_month);
            let last = cal
                .next_business_day
                .as_ref()
                .and_then(|b| month_of(&b.date))
                .map(|m| m != this_month);
            let facts = match (first, last) {
                // the neighbours of an answer about another day are not this day's
                _ if answer != CalendarAnswer::SameDay => None,
                (Some(f), Some(l)) => Some(DayFacts {
                    date: trading_date,
                    is_first_of_month: f,
                    is_last_of_month: l,
                }),
                _ => None,
            };
            (
                Session {
                    state,
                    close_at,
                    cutoff_at: None,
                },
                facts,
            )
        };

        // holdings
        let holdings_reply = skew.track(self.api.holdings(acct, None))?.value;
        stamp(&mut parts, "holdings");
        let mut holdings = Vec::new();
        for item in &holdings_reply.items {
            let q = qty(&item.quantity)?;
            if q == 0 {
                continue;
            }
            holdings.push((
                item.symbol.clone(),
                q,
                item.currency.clone(),
                item.average_purchase_price.clone(),
            ));
        }

        // cash
        let usd = skew.track(self.api.buying_power(acct, "USD"))?.value;
        let krw = skew.track(self.api.buying_power(acct, "KRW"))?.value;
        stamp(&mut parts, "cash");
        let cash = Cash {
            usd_buying_power: dec(&usd.cash_buying_power)?,
            krw_buying_power: dec(&krw.cash_buying_power)?,
        };

        // open orders
        let open_rows = self.open_orders(acct, &mut skew)?;
        stamp(&mut parts, "orders");
        let mut open_orders = open_rows
            .iter()
            .map(order_to_open)
            .collect::<Result<Vec<_>, _>>()?;
        open_orders.sort_by(|a, b| a.order_id.cmp(&b.order_id));

        // sellable per holding
        let mut snap_holdings = Vec::new();
        for (symbol, q, currency, avg) in &holdings {
            let sellable = qty(&skew
                .track(self.api.sellable_quantity(acct, symbol))?
                .value
                .sellable_quantity)?;
            snap_holdings.push(Holding {
                symbol: symbol.clone(),
                qty: *q,
                sellable_qty: sellable.min(*q),
                avg_price_usd: if *currency == pbl_toss::Currency::Usd {
                    Decimal::parse(avg).ok()
                } else {
                    None
                },
            });
        }
        snap_holdings.sort_by(|a, b| a.symbol.cmp(&b.symbol));
        stamp(&mut parts, "sellable");

        // quotes
        let mut symbols: BTreeSet<String> = target_symbols.iter().cloned().collect();
        symbols.extend(snap_holdings.iter().map(|h| h.symbol.clone()));
        let symbol_list: Vec<String> = symbols.into_iter().collect();
        let mut quotes = Vec::new();
        for chunk in symbol_list.chunks(20) {
            let refs: Vec<&str> = chunk.iter().map(String::as_str).collect();
            let prices = skew.track(self.api.prices(&refs))?.value;
            for p in prices {
                // The snapshot does not hold the currency: its readers tell it from the symbol. A price in any other currency
                // would be read wrong, so it is left out and the symbol has no quote.
                let expected = if is_won_symbol(&p.symbol) {
                    pbl_toss::Currency::Krw
                } else {
                    pbl_toss::Currency::Usd
                };
                if p.currency != expected {
                    continue;
                }
                quotes.push(Quote {
                    symbol: p.symbol,
                    price_usd: dec(&p.last_price)?,
                    quote_at: match p.timestamp.as_deref() {
                        Some(t) => Some(time(t)?),
                        None => None,
                    },
                });
            }
        }
        quotes.sort_by(|a, b| a.symbol.cmp(&b.symbol));
        stamp(&mut parts, "quotes");

        // previous closes: raw daily candles, newest first; the newest one dated before today's trading day
        let mut prev_close = Vec::new();
        for symbol in target_symbols {
            let mut q = CandlesQuery::daily(symbol);
            q.count = Some(5);
            let candles = skew.track(self.api.candles(&q))?.value.candles;
            let mut found = None;
            for c in &candles {
                let at = time(&c.timestamp)?;
                // the broker writes a day's candle at the local midnight of its market, in KST (A21)
                let day = candle_day(at);
                let wanted = match prev_day {
                    Some(p) => day == p,
                    None => day < trading_date,
                };
                if wanted {
                    found = Some(PrevClose {
                        symbol: symbol.clone(),
                        close_usd: dec(&c.close_price)?,
                    });
                    break;
                }
            }
            if let Some(f) = found {
                prev_close.push(f);
            }
        }
        prev_close.sort_by(|a, b| a.symbol.cmp(&b.symbol));
        stamp(&mut parts, "prevClose");

        // fx and commission
        let fx = skew
            .track(self.api.exchange_rate("USD", "KRW", None))?
            .value;
        let fx_usd_krw = dec(&fx.mid_rate)?;
        stamp(&mut parts, "fx");
        let commissions = skew.track(self.api.commissions(acct))?.value;
        stamp(&mut parts, "commission");
        let commission_rate = commissions
            .iter()
            .find(|c| c.market_country == pbl_toss::MarketCountry::Us)
            .and_then(|c| Rate::parse(&c.commission_rate));

        // the open list once more, after everything else (P2)
        let reread_rows = self.open_orders(acct, &mut skew)?;
        let reread = reread_rows
            .iter()
            .map(order_to_open)
            .collect::<Result<Vec<_>, _>>()?;
        stamp(&mut parts, "ordersReread");
        let again = skew.track(self.api.holdings(acct, None))?.value;
        let mut again_qty: Vec<(String, u64)> = Vec::new();
        for item in &again.items {
            let q = qty(&item.quantity)?;
            if q > 0 {
                again_qty.push((item.symbol.clone(), q));
            }
        }
        again_qty.sort();
        let mut first_qty: Vec<(String, u64)> =
            holdings.iter().map(|h| (h.0.clone(), h.1)).collect();
        first_qty.sort();
        let holdings_stable = again_qty == first_qty;

        skew.finish()?;
        let taken_at = clock.now();
        let mut session = session;
        session.cutoff_at = None;
        Ok(Observation {
            snapshot: Snapshot {
                taken_at,
                trading_date,
                session,
                holdings: snap_holdings,
                cash,
                open_orders,
                quotes,
                prev_close,
                fx_usd_krw,
                commission_rate,
                parts,
            },
            reread,
            facts,
            open_at,
            holdings_stable,
            date_header_seen: skew.seen_header,
        })
    }

    /// The daily closes (raw, `adjusted=false`) of `symbols` for the last days, by `(symbol, day)`. A symbol whose candles cannot
    /// be read is simply absent; the first failure that says the broker is down or the answer is odd is returned, except that a
    /// clock skew already seen on an earlier reply takes precedence over a later deferrable error.
    pub fn closes(
        &self,
        symbols: &[String],
        clock: &dyn crate::clock::GwClock,
    ) -> Result<BTreeMap<(String, TradingDate), Decimal>, ReadFail> {
        let mut skew = SkewCheck::new(clock);
        let result = (|| {
            let mut out = BTreeMap::new();
            for symbol in symbols {
                let mut q = CandlesQuery::daily(symbol);
                q.count = Some(10);
                let candles = skew.track(self.api.candles(&q))?.value.candles;
                for c in &candles {
                    let day = candle_day(time(&c.timestamp)?);
                    out.insert((symbol.clone(), day), dec(&c.close_price)?);
                }
            }
            Ok(out)
        })();
        match result {
            Err(f @ ReadFail::Halt(_)) => Err(f),
            other => {
                skew.finish()?;
                other
            }
        }
    }

    /// Held quantities (symbol, whole shares), ascending: the cheap re-read that brackets the order lists.
    pub fn holding_quantities(
        &self,
        clock: &dyn crate::clock::GwClock,
    ) -> Result<Vec<(String, u64)>, ReadFail> {
        let mut skew = SkewCheck::new(clock);
        let acct = self.account(&mut skew)?;
        let h = skew.track(self.api.holdings(acct, None))?.value;
        let mut out = Vec::new();
        for item in &h.items {
            let q = qty(&item.quantity)?;
            if q > 0 {
                out.push((item.symbol.clone(), q));
            }
        }
        out.sort();
        skew.finish()?;
        Ok(out)
    }

    /// The OPEN list, then the CLOSED list from `from` (KST day) to `to`, to the end (R4, R9: a list not read to the end is not
    /// used). These are separate reads, so an order that closes between them is on both, and one can also be on two pages of
    /// CLOSED. The latest reading of an order replaces the earlier ones: its fills count once (R5).
    pub fn orders(
        &self,
        from_kst: &str,
        to_kst: &str,
        clock: &dyn crate::clock::GwClock,
    ) -> Result<OrderLists, ReadFail> {
        let mut skew = SkewCheck::new(clock);
        let acct = self.account(&mut skew)?;
        let mut rows: BTreeMap<String, BrokerOrder> = BTreeMap::new();
        let mut fills: BTreeMap<String, FillInfo> = BTreeMap::new();
        let mut seen_open: BTreeSet<String> = BTreeSet::new();
        for o in self.open_orders(acct, &mut skew)? {
            seen_open.insert(o.order_id.clone());
            fills.insert(o.order_id.clone(), fill_info(&o));
            rows.insert(o.order_id.clone(), order_to_broker(&o, ListKind::Open)?);
        }
        let mut cursor: Option<String> = None;
        for _ in 0..200 {
            let mut q = OrdersQuery::closed();
            q.from = Some(from_kst.to_string());
            q.to = Some(to_kst.to_string());
            q.limit = Some(100);
            q.cursor = cursor.clone();
            debug_assert!(q.status == QueryStatus::Closed);
            let page = skew.track(self.api.orders(acct, &q))?.value;
            for o in &page.orders {
                fills.insert(o.order_id.clone(), fill_info(o));
                rows.insert(o.order_id.clone(), order_to_broker(o, ListKind::Closed)?);
            }
            if !page.has_next {
                skew.finish()?;
                return Ok(OrderLists {
                    orders: rows.into_values().collect(),
                    fills,
                    seen_open,
                    closes: BTreeMap::new(),
                    read_at: Millis::default(),
                });
            }
            cursor = page.next_cursor.clone();
            if cursor.is_none() {
                return Err(ReadFail::Defer(Code::UnclassifiedResponse));
            }
        }
        // 200 pages of 100 closed orders in a window of days is not a normal answer
        Err(ReadFail::Defer(Code::UnclassifiedResponse))
    }
}

/// The market-local day a daily candle belongs to: the candle's timestamp is its local midnight written in KST, i.e. 13:00 or
/// 14:00 on the same calendar day (A21). Reading the KST date gives that day.
fn candle_day(at: Millis) -> TradingDate {
    let s = nytime::kst_date_string(at);
    TradingDate::parse(&s).expect("kst date")
}

/// Watches the `Date` header of every reply for clock skew against this machine (assumption A17).
struct SkewCheck<'a> {
    clock: &'a dyn crate::clock::GwClock,
    seen_header: bool,
    skewed: bool,
}

impl<'a> SkewCheck<'a> {
    fn new(clock: &'a dyn crate::clock::GwClock) -> Self {
        SkewCheck {
            clock,
            seen_header: false,
            skewed: false,
        }
    }

    fn track<T>(&mut self, r: Result<Reply<T>, ReadError>) -> Result<Reply<T>, ReadFail> {
        match r {
            Ok(reply) => {
                self.note(&reply.meta);
                Ok(reply)
            }
            Err(e) => Err(classify(&e)),
        }
    }

    fn note(&mut self, meta: &ResponseMeta) {
        if let Some(d) = meta.date.as_deref() {
            self.seen_header = true;
            if let Some(broker) = parse_http_date(d)
                && (broker.0 - self.clock.now().0).abs() > MAX_CLOCK_SKEW_MS
            {
                self.skewed = true;
            }
        }
    }

    /// A skewed clock is a halt, whatever else the reads said.
    fn finish(&self) -> Result<(), ReadFail> {
        if self.skewed {
            Err(ReadFail::Halt(Code::ClockSkew))
        } else {
            Ok(())
        }
    }
}
