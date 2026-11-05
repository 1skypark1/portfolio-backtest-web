//! Response types, following docs/m6/toss-shape.json. Tolerance rules:
//! - unknown fields are ignored;
//! - every enum keeps unknown values in `Other(String)` (the spec allows new values at any time);
//! - amounts and quantities stay decimal strings (no float ever touches them);
//! - core fields are required (a missing one is a decode error, not a silent default); nullable fields are `Option`.
//!
//! Only `Debug` for the account number is redacted; other values are account data too, so nothing here may be logged.

use serde::{Deserialize, Deserializer};

use crate::secret::Secret;

pub type Decimal = String;

macro_rules! open_enum {
    ($(#[$m:meta])* $name:ident { $($var:ident => $s:literal),+ $(,)? }) => {
        $(#[$m])*
        #[derive(Debug, Clone, PartialEq, Eq)]
        pub enum $name { $($var,)+ Other(String) }
        impl $name {
            pub fn as_str(&self) -> &str {
                match self { $($name::$var => $s,)+ $name::Other(s) => s }
            }
        }
        impl From<String> for $name {
            fn from(s: String) -> Self {
                match s.as_str() { $($s => $name::$var,)+ _ => $name::Other(s) }
            }
        }
        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> { String::deserialize(d).map(Self::from) }
        }
    };
}

open_enum!(AccountType { Brokerage => "BROKERAGE", OverseasDerivatives => "OVERSEAS_DERIVATIVES", PensionSavings => "PENSION_SAVINGS", ReshoringInvestment => "RESHORING_INVESTMENT" });
open_enum!(Side { Buy => "BUY", Sell => "SELL" });
open_enum!(OrderType { Limit => "LIMIT", Market => "MARKET" });
open_enum!(TimeInForce { Day => "DAY", Cls => "CLS", Opg => "OPG" });
open_enum!(OrderStatus {
    Pending => "PENDING", PendingCancel => "PENDING_CANCEL", PendingReplace => "PENDING_REPLACE", PartialFilled => "PARTIAL_FILLED",
    Filled => "FILLED", Canceled => "CANCELED", Rejected => "REJECTED", CancelRejected => "CANCEL_REJECTED",
    ReplaceRejected => "REPLACE_REJECTED", Replaced => "REPLACED",
});
open_enum!(Currency { Krw => "KRW", Usd => "USD" });
open_enum!(MarketCountry { Kr => "KR", Us => "US" });
open_enum!(TransactionType {
    Buy => "BUY", Sell => "SELL", SecuritiesTransferIn => "SECURITIES_TRANSFER_IN", SecuritiesTransferOut => "SECURITIES_TRANSFER_OUT",
    Deposit => "DEPOSIT", Withdrawal => "WITHDRAWAL", ExchangeIn => "EXCHANGE_IN", ExchangeOut => "EXCHANGE_OUT",
    Dividend => "DIVIDEND", Interest => "INTEREST", Fee => "FEE",
});
open_enum!(AssetClass { Stock => "STOCK", Bond => "BOND", Option => "OPTION" });
open_enum!(RateChangeType { Up => "UP", Equal => "EQUAL", Down => "DOWN" });

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
pub struct AccountSeq(pub i64);

#[derive(Debug, Deserialize)]
pub(crate) struct Envelope<T> {
    pub result: T,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    /// Redacted in `Debug`. Must never reach a response, log or ledger (W2).
    pub account_no: Secret,
    pub account_seq: AccountSeq,
    pub account_type: AccountType,
}

#[derive(Debug, Clone, Deserialize)]
pub struct KrwUsd {
    pub krw: Decimal,
    #[serde(default)]
    pub usd: Option<Decimal>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketValueSummary {
    pub amount: KrwUsd,
    #[serde(default)]
    pub amount_after_cost: Option<KrwUsd>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Holdings {
    pub items: Vec<HoldingItem>,
    #[serde(default)]
    pub total_purchase_amount: Option<KrwUsd>,
    #[serde(default)]
    pub market_value: Option<MarketValueSummary>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HoldingMarketValue {
    #[serde(default)]
    pub purchase_amount: Option<Decimal>,
    #[serde(default)]
    pub amount: Option<Decimal>,
    #[serde(default)]
    pub amount_after_cost: Option<Decimal>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct HoldingCost {
    #[serde(default)]
    pub commission: Option<Decimal>,
    #[serde(default)]
    pub tax: Option<Decimal>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HoldingItem {
    pub symbol: String,
    #[serde(default)]
    pub name: Option<String>,
    pub market_country: MarketCountry,
    pub currency: Currency,
    pub quantity: Decimal,
    pub last_price: Decimal,
    pub average_purchase_price: Decimal,
    #[serde(default)]
    pub market_value: HoldingMarketValue,
    #[serde(default)]
    pub cost: HoldingCost,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Execution {
    pub filled_quantity: Decimal,
    #[serde(default)]
    pub average_filled_price: Option<Decimal>,
    #[serde(default)]
    pub filled_amount: Option<Decimal>,
    #[serde(default)]
    pub commission: Option<Decimal>,
    #[serde(default)]
    pub tax: Option<Decimal>,
    #[serde(default)]
    pub filled_at: Option<String>,
    #[serde(default)]
    pub settlement_date: Option<String>,
}

/// An order from the list or the detail endpoint. There is no `clientOrderId` here: the API does not return it (assumption A1 is false).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Order {
    pub order_id: String,
    pub symbol: String,
    pub side: Side,
    pub order_type: OrderType,
    pub time_in_force: TimeInForce,
    pub status: OrderStatus,
    #[serde(default)]
    pub price: Option<Decimal>,
    pub quantity: Decimal,
    #[serde(default)]
    pub order_amount: Option<Decimal>,
    pub currency: Currency,
    pub ordered_at: String,
    #[serde(default)]
    pub canceled_at: Option<String>,
    /// The spec says always present; `None` here means the server omitted it, which the caller must treat as "unknown", not "zero".
    #[serde(default)]
    pub execution: Option<Execution>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrdersPage {
    pub orders: Vec<Order>,
    #[serde(default)]
    pub next_cursor: Option<String>,
    pub has_next: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuyingPower {
    pub currency: Currency,
    pub cash_buying_power: Decimal,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SellableQuantity {
    pub sellable_quantity: Decimal,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Commission {
    pub market_country: MarketCountry,
    pub commission_rate: Decimal,
    #[serde(default)]
    pub start_date: Option<String>,
    #[serde(default)]
    pub end_date: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transaction {
    pub transaction_type: TransactionType,
    #[serde(default)]
    pub market_country: Option<MarketCountry>,
    #[serde(default)]
    pub currency: Option<Currency>,
    #[serde(default)]
    pub symbol: Option<String>,
    #[serde(default)]
    pub asset_class: Option<AssetClass>,
    #[serde(default)]
    pub quantity: Option<Decimal>,
    #[serde(default)]
    pub filled_price: Option<Decimal>,
    #[serde(default)]
    pub amount: Option<Decimal>,
    #[serde(default)]
    pub commission: Option<Decimal>,
    #[serde(default)]
    pub tax: Option<Decimal>,
    #[serde(default)]
    pub net_amount: Option<Decimal>,
    #[serde(default)]
    pub exchange_rate: Option<Decimal>,
    #[serde(default)]
    pub settlement_date: Option<String>,
    #[serde(default)]
    pub settled: Option<bool>,
    #[serde(default)]
    pub transaction_time: Option<String>,
    #[serde(default)]
    pub is_cancellation: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionsPage {
    pub transactions: Vec<Transaction>,
    #[serde(default)]
    pub next_cursor: Option<String>,
    pub has_next: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Price {
    pub symbol: String,
    /// Null when no trade has happened. A null quote time cannot prove freshness (contract P2, assumption A13).
    #[serde(default)]
    pub timestamp: Option<String>,
    pub last_price: Decimal,
    pub currency: Currency,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candle {
    pub timestamp: String,
    pub open_price: Decimal,
    pub high_price: Decimal,
    pub low_price: Decimal,
    pub close_price: Decimal,
    pub volume: Decimal,
    pub currency: Currency,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candles {
    /// Newest first.
    pub candles: Vec<Candle>,
    #[serde(default)]
    pub next_before: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExchangeRate {
    pub base_currency: Currency,
    pub quote_currency: Currency,
    pub rate: Decimal,
    pub mid_rate: Decimal,
    pub basis_point: Decimal,
    pub rate_change_type: RateChangeType,
    pub valid_from: String,
    pub valid_until: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub start_time: String,
    pub end_time: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusinessDay {
    pub date: String,
    #[serde(default)]
    pub day_market: Option<Session>,
    #[serde(default)]
    pub pre_market: Option<Session>,
    #[serde(default)]
    pub regular_market: Option<Session>,
    #[serde(default)]
    pub after_market: Option<Session>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketCalendar {
    pub today: BusinessDay,
    #[serde(default)]
    pub previous_business_day: Option<BusinessDay>,
    #[serde(default)]
    pub next_business_day: Option<BusinessDay>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stock {
    pub symbol: String,
    #[serde(default)]
    pub name: Option<String>,
    /// Kept as text: the market list is open-ended.
    pub market: String,
    pub security_type: String,
    pub status: String,
    pub currency: Currency,
    #[serde(default)]
    pub leverage_factor: Option<Decimal>,
}
