//! The observation (Snapshot) and its consistency rules (section 8.3, P2).

use crate::canon::{self, CanonError, Hash};
use crate::config::Config;
use crate::money::{Decimal, Rate, SCALE, div_floor};
use crate::time::{Millis, TradingDate};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum SessionState {
    Open,
    Closed,
    Pre,
    Post,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Session {
    pub state: SessionState,
    /// KST-derived instant of the regular close, null on a holiday (A11).
    pub close_at: Option<Millis>,
    /// `close_at` minus `leadMin`, as the gateway computed it. [`Session::cutoff`] recomputes it from the config.
    pub cutoff_at: Option<Millis>,
}

impl Session {
    pub fn cutoff(&self, cfg: &Config) -> Option<Millis> {
        self.close_at
            .map(|c| c.minus_secs(i64::from(cfg.lead_min) * 60))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Holding {
    pub symbol: String,
    pub qty: u64,
    pub sellable_qty: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avg_price_usd: Option<Decimal>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cash {
    pub usd_buying_power: Decimal,
    pub krw_buying_power: Decimal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Side {
    Buy,
    Sell,
}

/// A live order as the broker lists it. `order_id` stays inside the gateway; it never reaches an API response (W2).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenOrder {
    pub order_id: String,
    pub symbol: String,
    pub side: Side,
    pub qty: u64,
    pub filled_qty: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_price_usd: Option<Decimal>,
    pub ordered_at: Millis,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Quote {
    pub symbol: String,
    /// The broker's last price in the symbol's own currency: dollars, or won for a Korean one ([`is_won_symbol`]). The name is
    /// kept because the ledger and the snapshot hash hold it. [`Snapshot::value_usd`] is what gives dollars.
    pub price_usd: Decimal,
    /// Null when the broker gives no quote time (A13); P2 refuses a null.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote_at: Option<Millis>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PrevClose {
    pub symbol: String,
    pub close_usd: Decimal,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub taken_at: Millis,
    pub trading_date: TradingDate,
    pub session: Session,
    /// Ascending by symbol: the order is part of the hash.
    pub holdings: Vec<Holding>,
    pub cash: Cash,
    pub open_orders: Vec<OpenOrder>,
    pub quotes: Vec<Quote>,
    pub prev_close: Vec<PrevClose>,
    pub fx_usd_krw: Decimal,
    /// The broker's US commission rate as a fraction with at most six decimals (the gateway rounds a longer rate up) (`0.00015`, assumption A15); the fee estimate comes from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commission_rate: Option<Rate>,
    /// When each part (holdings, cash, orders, quotes, ...) was read.
    pub parts: BTreeMap<String, Millis>,
}

/// Whether a symbol trades in won. A KRX code has a digit in it (`005930`, `0126Z0`, `Q530036`); no US ticker has one.
pub fn is_won_symbol(symbol: &str) -> bool {
    symbol.bytes().any(|b| b.is_ascii_digit())
}

fn unique<'a>(items: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = std::collections::BTreeSet::new();
    items.into_iter().all(|x| seen.insert(x))
}

/// What `holdingsHash` covers: symbols and quantities only.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HoldingsDigest<'a> {
    symbol: &'a str,
    qty: u64,
}

impl Snapshot {
    /// `snapshotHash`. The arrays are sorted first (section 8.3) so the order the broker answered in does not matter.
    pub fn hash(&self) -> Result<Hash, CanonError> {
        let mut sorted = self.clone();
        sorted.holdings.sort_by(|a, b| a.symbol.cmp(&b.symbol));
        sorted.quotes.sort_by(|a, b| a.symbol.cmp(&b.symbol));
        sorted.prev_close.sort_by(|a, b| a.symbol.cmp(&b.symbol));
        sorted
            .open_orders
            .sort_by(|a, b| a.order_id.cmp(&b.order_id));
        canon::hash_domain(canon::DOMAIN_SNAPSHOT, &sorted)
    }

    /// `feeRatePpm = ceil(commissionRate × 10⁶)` (section 8.5 P8). `None` when the rate is missing or too large to be a
    /// fee rate, which blocks planning.
    pub fn fee_rate_ppm(&self) -> Option<u32> {
        let ppm = self.commission_rate.as_ref()?.ppm_ceil()?;
        (ppm <= 1_000_000).then_some(ppm as u32)
    }

    /// Symbols and quantities, nothing else, so a price move does not change it (A5 compares it before sending).
    pub fn holdings_hash(&self) -> Result<Hash, CanonError> {
        let mut digest: Vec<HoldingsDigest<'_>> = self
            .holdings
            .iter()
            .filter(|h| h.qty > 0)
            .map(|h| HoldingsDigest {
                symbol: &h.symbol,
                qty: h.qty,
            })
            .collect();
        digest.sort_by(|a, b| a.symbol.cmp(b.symbol));
        canon::hash_domain(canon::DOMAIN_SNAPSHOT, &digest)
    }

    pub fn holding(&self, symbol: &str) -> Option<&Holding> {
        self.holdings.iter().find(|h| h.symbol == symbol)
    }

    pub fn quote(&self, symbol: &str) -> Option<&Quote> {
        self.quotes.iter().find(|q| q.symbol == symbol)
    }

    /// `qty` shares at the quote, in dollars. A won price is turned into dollars at this observation's own rate, after the
    /// quantity, and rounded once to a micro-dollar (half up). `None` is a value that is not known: no quote, a price that
    /// is not above zero, no rate above zero for a won price, or an amount out of range.
    pub fn value_usd(&self, symbol: &str, qty: u64) -> Option<Decimal> {
        let price = self.quote(symbol)?.price_usd;
        if !price.is_positive() {
            return None;
        }
        let value = i128::from(qty).checked_mul(price.micros())?;
        let micros = if is_won_symbol(symbol) {
            let fx = self.fx_usd_krw.micros();
            if fx <= 0 {
                return None;
            }
            // floor(x + 1/2)
            div_floor(value.checked_mul(2 * SCALE)?.checked_add(fx)?, 2 * fx)
        } else {
            value
        };
        Decimal::from_micros(micros).ok()
    }

    pub fn prev_close_of(&self, symbol: &str) -> Option<&PrevClose> {
        self.prev_close.iter().find(|q| q.symbol == symbol)
    }

    /// P2 (b): every part was read within `maxSpreadSec` of the others.
    pub fn spread_ok(&self, cfg: &Config) -> bool {
        let (Some(min), Some(max)) = (self.parts.values().min(), self.parts.values().max()) else {
            return false;
        };
        max.0 - min.0 <= i64::from(cfg.max_spread_sec) * 1000
    }

    /// P2 (b): the open-order list read after the other parts equals the one read before them.
    pub fn open_orders_unchanged(&self, reread: &[OpenOrder]) -> bool {
        let key = |o: &OpenOrder| (o.order_id.clone(), o.filled_qty);
        let mut a: Vec<_> = self.open_orders.iter().map(key).collect();
        let mut b: Vec<_> = reread.iter().map(key).collect();
        a.sort();
        b.sort();
        a == b
    }

    /// A buying power below zero is a broker value that cannot be used (P8 blocks planning with `UNCLASSIFIED_RESPONSE`);
    /// it is not a mixed observation, so [`Snapshot::is_well_formed`] does not cover it.
    pub fn cash_is_usable(&self) -> bool {
        !self.cash.usd_buying_power.micros().is_negative()
    }

    /// Structural checks that hold for any snapshot the gateway assembles.
    pub fn is_well_formed(&self) -> bool {
        unique(self.holdings.iter().map(|h| h.symbol.as_str()))
            && unique(self.quotes.iter().map(|q| q.symbol.as_str()))
            && unique(self.prev_close.iter().map(|q| q.symbol.as_str()))
            && unique(self.open_orders.iter().map(|o| o.order_id.as_str()))
            && self.holdings.iter().all(|h| h.sellable_qty <= h.qty)
            && self.quotes.iter().all(|q| q.price_usd.is_positive())
            && self.prev_close.iter().all(|q| q.close_usd.is_positive())
    }
}

#[cfg(test)]
pub(crate) mod fixtures {
    use super::*;

    pub fn t(s: &str) -> Millis {
        Millis::parse(s).unwrap()
    }

    pub fn d(s: &str) -> Decimal {
        Decimal::parse(s).unwrap()
    }

    /// Monday 2000-01-03, 14:30 UTC taken, close 21:00 UTC, so the cutoff is 20:00 UTC with the default lead.
    pub fn snapshot(holdings: &[(&str, u64, &str)], cash: &str) -> Snapshot {
        let taken = t("2000-01-03T14:30:00.000Z");
        let mut parts = BTreeMap::new();
        for p in ["holdings", "cash", "orders", "quotes"] {
            parts.insert(p.to_string(), taken);
        }
        Snapshot {
            taken_at: taken,
            trading_date: TradingDate::parse("2000-01-03").unwrap(),
            session: Session {
                state: SessionState::Open,
                close_at: Some(t("2000-01-03T21:00:00.000Z")),
                cutoff_at: Some(t("2000-01-03T20:00:00.000Z")),
            },
            holdings: holdings
                .iter()
                .map(|(s, q, _)| Holding {
                    symbol: (*s).into(),
                    qty: *q,
                    sellable_qty: *q,
                    avg_price_usd: None,
                })
                .collect(),
            cash: Cash {
                usd_buying_power: d(cash),
                krw_buying_power: Decimal::ZERO,
            },
            open_orders: vec![],
            quotes: holdings
                .iter()
                .map(|(s, _, p)| Quote {
                    symbol: (*s).into(),
                    price_usd: d(p),
                    quote_at: Some(taken),
                })
                .collect(),
            prev_close: holdings
                .iter()
                .map(|(s, _, p)| PrevClose {
                    symbol: (*s).into(),
                    close_usd: d(p),
                })
                .collect(),
            fx_usd_krw: d("1380.5"),
            commission_rate: Rate::parse("0.00015"),
            parts,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::*;
    use super::*;

    #[test]
    fn holdings_hash_ignores_prices_but_not_quantities() {
        let a = snapshot(&[("AAA", 10, "10.00"), ("BBB", 5, "20.00")], "100");
        let mut b = a.clone();
        b.quotes[0].price_usd = d("11.00");
        b.cash.usd_buying_power = d("5");
        assert_eq!(a.holdings_hash().unwrap(), b.holdings_hash().unwrap());
        assert_ne!(a.hash().unwrap(), b.hash().unwrap());
        b.holdings[1].qty = 6;
        assert_ne!(a.holdings_hash().unwrap(), b.holdings_hash().unwrap());
    }

    #[test]
    fn a_korean_code_has_a_digit_and_a_us_ticker_none() {
        for s in ["005930", "0126Z0", "Q530036"] {
            assert!(is_won_symbol(s), "{s}");
        }
        for s in ["SPY", "BRK.B", "BF-B"] {
            assert!(!is_won_symbol(s), "{s}");
        }
    }

    #[test]
    fn a_won_quote_is_valued_in_dollars_at_the_rate_of_the_same_observation() {
        let mut a = snapshot(
            &[
                ("0126Z0", 7, "10000"),
                ("005930", 3, "70000"),
                ("SPY", 2, "500.25"),
            ],
            "0",
        );
        // 210,000 / 1380.5 = 152.1187975…, 70,000 / 1380.5 = 50.7062658…
        assert_eq!(a.value_usd("005930", 3), Some(d("152.118798")));
        assert_eq!(a.value_usd("0126Z0", 7), Some(d("50.706266")));
        assert_eq!(a.value_usd("SPY", 2), Some(d("1000.5")));
        assert_eq!(a.value_usd("NONE", 1), None);
        // rounded once, after the quantity: three times the rounded price would be 0.999999
        a.fx_usd_krw = d("3");
        a.quotes[0].price_usd = d("1");
        assert_eq!(a.value_usd("0126Z0", 1), Some(d("0.333333")));
        assert_eq!(a.value_usd("0126Z0", 3), Some(d("1")));
        assert_eq!(a.value_usd("0126Z0", 2), Some(d("0.666667")));
        // exactly half a micro-dollar goes up
        a.fx_usd_krw = d("2000000");
        assert_eq!(a.value_usd("0126Z0", 1), Some(d("0.000001")));
    }

    #[test]
    fn a_won_value_without_a_usable_rate_is_unknown_and_a_dollar_value_does_not_need_one() {
        let mut a = snapshot(&[("005930", 3, "70000"), ("SPY", 2, "500")], "0");
        for fx in ["0", "-1380.5"] {
            a.fx_usd_krw = d(fx);
            assert_eq!(a.value_usd("005930", 3), None, "{fx}");
            assert_eq!(a.value_usd("SPY", 2), Some(d("1000")), "{fx}");
        }
        // a price of zero is no price
        a.quotes[1].price_usd = Decimal::ZERO;
        assert_eq!(a.value_usd("SPY", 2), None);
        a.quotes[1].price_usd = d("500");
        // out of the range of an amount, and out of the range of the arithmetic
        a.fx_usd_krw = d("0.000001");
        assert_eq!(a.value_usd("005930", 1_000), None);
        a.quotes[0].price_usd = d("1000000000000");
        assert_eq!(a.value_usd("005930", u64::MAX), None);
        assert_eq!(a.value_usd("SPY", u64::MAX), None);
    }

    #[test]
    fn duplicates_make_a_snapshot_malformed() {
        let base = snapshot(&[("AAA", 1, "10.00"), ("BBB", 1, "10.00")], "0");
        assert!(base.is_well_formed());
        let mut q = base.clone();
        q.quotes.push(q.quotes[0].clone());
        assert!(!q.is_well_formed());
        let mut p = base.clone();
        p.prev_close.push(p.prev_close[0].clone());
        assert!(!p.is_well_formed());
        let mut h = base.clone();
        h.holdings.push(h.holdings[0].clone());
        assert!(!h.is_well_formed());
        let mut o = base.clone();
        let order = OpenOrder {
            order_id: "X".into(),
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 1,
            filled_qty: 0,
            limit_price_usd: None,
            ordered_at: base.taken_at,
        };
        o.open_orders = vec![order.clone(), order];
        assert!(!o.is_well_formed());
    }

    #[test]
    fn snapshot_hash_ignores_array_order() {
        let a = snapshot(&[("AAA", 10, "10.00"), ("BBB", 5, "20.00")], "100");
        let mut b = a.clone();
        b.holdings.reverse();
        b.quotes.reverse();
        b.prev_close.reverse();
        assert_eq!(a.hash().unwrap(), b.hash().unwrap());
    }

    #[test]
    fn fee_rate_is_the_rate_in_ppm() {
        let mut a = snapshot(&[("AAA", 1, "1.00")], "0");
        assert_eq!(a.fee_rate_ppm(), Some(150));
        a.commission_rate = None;
        assert_eq!(a.fee_rate_ppm(), None);
        a.commission_rate = Rate::parse("-0.1");
        assert_eq!(a.fee_rate_ppm(), None);
        a.commission_rate = Rate::parse("1.5");
        assert_eq!(a.fee_rate_ppm(), None);
    }

    #[test]
    fn serde_roundtrip_and_no_numbers_but_integers() {
        let a = snapshot(&[("AAA", 10, "10.00")], "100");
        let s = serde_json::to_string(&a).unwrap();
        assert_eq!(serde_json::from_str::<Snapshot>(&s).unwrap(), a);
        assert!(crate::canon::jcs(&a).is_ok());
    }

    #[test]
    fn spread_and_open_order_rules() {
        let cfg = Config::default();
        let mut a = snapshot(&[("AAA", 10, "10.00")], "100");
        assert!(a.spread_ok(&cfg));
        a.parts
            .insert("quotes".into(), t("2000-01-03T14:30:20.001Z"));
        assert!(!a.spread_ok(&cfg));
        a.parts
            .insert("quotes".into(), t("2000-01-03T14:30:20.000Z"));
        assert!(a.spread_ok(&cfg));
        a.parts.clear();
        assert!(!a.spread_ok(&cfg));

        let o = OpenOrder {
            order_id: "X1".into(),
            symbol: "AAA".into(),
            side: Side::Buy,
            qty: 5,
            filled_qty: 0,
            limit_price_usd: None,
            ordered_at: a.taken_at,
        };
        let mut s = snapshot(&[("AAA", 10, "10.00")], "100");
        s.open_orders = vec![o.clone()];
        assert!(s.open_orders_unchanged(std::slice::from_ref(&o)));
        let mut o2 = o.clone();
        o2.filled_qty = 1;
        assert!(!s.open_orders_unchanged(&[o2]));
        assert!(!s.open_orders_unchanged(&[]));
    }

    #[test]
    fn cutoff_comes_from_close_and_lead() {
        let s = snapshot(&[("AAA", 1, "1.00")], "0");
        assert_eq!(
            s.session.cutoff(&Config::default()),
            Some(t("2000-01-03T20:00:00.000Z"))
        );
    }
}
