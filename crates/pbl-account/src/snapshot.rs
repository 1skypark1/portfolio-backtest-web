//! The observation (Snapshot) and its consistency rules (section 8.3, P2).

use crate::canon::{self, CanonError, Hash};
use crate::config::Config;
use crate::money::Decimal;
use crate::time::{Millis, TradingDate};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionState {
    Regular,
    Closed,
    Pre,
    After,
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
    pub limit_price_usd: Option<Decimal>,
    pub ordered_at: Millis,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Quote {
    pub symbol: String,
    pub price_usd: Decimal,
    /// Null when the broker gives no quote time (A13); P2 refuses a null.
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
    /// When each part (holdings, cash, orders, quotes, ...) was read.
    pub parts: BTreeMap<String, Millis>,
}

/// What `holdingsHash` covers: symbols and quantities only.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HoldingsDigest<'a> {
    symbol: &'a str,
    qty: u64,
}

impl Snapshot {
    pub fn hash(&self) -> Result<Hash, CanonError> {
        canon::hash_domain(canon::DOMAIN_SNAPSHOT, self)
    }

    /// Symbols and quantities, nothing else, so a price move does not change it (A5 compares it before sending).
    pub fn holdings_hash(&self) -> Result<Hash, CanonError> {
        let digest: Vec<HoldingsDigest<'_>> = self
            .holdings
            .iter()
            .filter(|h| h.qty > 0)
            .map(|h| HoldingsDigest {
                symbol: &h.symbol,
                qty: h.qty,
            })
            .collect();
        canon::hash_domain(canon::DOMAIN_SNAPSHOT, &digest)
    }

    pub fn holding(&self, symbol: &str) -> Option<&Holding> {
        self.holdings.iter().find(|h| h.symbol == symbol)
    }

    pub fn quote(&self, symbol: &str) -> Option<&Quote> {
        self.quotes.iter().find(|q| q.symbol == symbol)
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

    /// Structural checks that hold for any snapshot the gateway assembles.
    pub fn is_well_formed(&self) -> bool {
        self.holdings.windows(2).all(|w| w[0].symbol < w[1].symbol)
            && self.holdings.iter().all(|h| h.sellable_qty <= h.qty)
            && self.quotes.iter().all(|q| q.price_usd.is_positive())
            && self.prev_close.iter().all(|q| q.close_usd.is_positive())
            && !self.cash.usd_buying_power.micros().is_negative()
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
                state: SessionState::Regular,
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
