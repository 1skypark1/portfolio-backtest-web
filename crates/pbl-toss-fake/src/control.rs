//! Injection and observation API. Cheap to clone; all methods lock the shared world briefly.

use crate::dec::Dec;
use crate::model::*;
use std::sync::{Arc, Mutex, MutexGuard};

#[derive(Clone)]
pub struct Control {
    pub(crate) state: Arc<Mutex<State>>,
}

impl Control {
    pub(crate) fn new(state: State) -> Control {
        Control {
            state: Arc::new(Mutex::new(state)),
        }
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    // ---- clock ----

    pub fn now_ms(&self) -> i64 {
        self.lock().now_ms()
    }
    /// Freeze the clock at `unix_ms` (also switches a Real clock to fixed).
    pub fn set_clock_ms(&self, unix_ms: i64) {
        self.lock().now_fixed = Some(unix_ms);
    }
    /// Move the fake clock; a Real clock gets an offset, a Fixed one moves.
    pub fn advance_clock_ms(&self, delta: i64) {
        let mut s = self.lock();
        match s.now_fixed {
            Some(v) => s.now_fixed = Some(v + delta),
            None => s.real_offset_ms += delta,
        }
    }

    // ---- toggles, faults, tokens ----

    /// The closure runs under the state lock: it must not call other `Control` methods.
    pub fn set_toggles(&self, f: impl FnOnce(&mut Toggles)) {
        f(&mut self.lock().scenario.toggles);
    }
    pub fn add_fault(&self, f: Fault) {
        self.lock().faults.push((f, 0));
    }
    pub fn clear_faults(&self) {
        self.lock().faults.clear();
    }
    /// F2: every token issued so far starts answering 401 `token-revoked`. Issuing a new token still works and counts.
    pub fn revoke_all_tokens(&self) {
        for t in self.lock().tokens.iter_mut() {
            t.revoked = true;
        }
    }
    pub fn set_calendar(&self, c: Calendar) {
        self.lock().calendar = c;
    }
    pub fn set_calendar_rule(&self, r: CalendarRule) {
        let mut s = self.lock();
        let real = s.now_fixed.is_none();
        let now = s.now_ms();
        s.calendar = r.resolve(now, real);
    }
    pub fn set_fx_mid(&self, mid: &str) {
        self.lock().scenario.usd_krw_mid = Dec::parse(mid);
    }

    // ---- market data and account ----

    pub fn set_quote(&self, symbol: &str, price: &str, time: QuoteTime) {
        self.lock().quotes.insert(
            symbol.into(),
            QuoteSpec {
                symbol: symbol.into(),
                price: Dec::parse(price),
                time,
            },
        );
    }
    /// The quote of `symbol` says `currency`, whatever its market is.
    pub fn set_quote_currency(&self, symbol: &str, currency: &str) {
        self.lock()
            .quote_currency
            .insert(symbol.into(), currency.into());
    }
    pub fn remove_quote(&self, symbol: &str) {
        self.lock().quotes.remove(symbol);
    }
    pub fn set_holding(&self, symbol: &str, qty: i64, avg_price: &str) {
        let mut s = self.lock();
        let name = format!("Synthetic {symbol}");
        s.holdings.insert(
            symbol.into(),
            HoldingSpec {
                symbol: symbol.into(),
                name,
                quantity: Dec::int(qty),
                avg_price: Dec::parse(avg_price),
            },
        );
    }
    pub fn remove_holding(&self, symbol: &str) {
        self.lock().holdings.remove(symbol);
    }
    pub fn holding_qty(&self, symbol: &str) -> i64 {
        self.lock()
            .holdings
            .get(symbol)
            .map(|h| h.quantity.trunc_i64())
            .unwrap_or(0)
    }
    pub fn set_usd_buying_power(&self, usd: &str) {
        self.lock().usd_cash = Dec::parse(usd);
    }
    pub fn usd_buying_power(&self) -> String {
        self.lock().usd_cash.to_string()
    }
    /// Override `sellable-quantity` for a symbol (`None` returns to the computed value).
    pub fn set_sellable(&self, symbol: &str, qty: Option<i64>) {
        let mut s = self.lock();
        match qty {
            Some(q) => s.sellable_override.insert(symbol.into(), Dec::int(q)),
            None => s.sellable_override.remove(symbol),
        };
    }
    /// F10: a corporate action. Quantity multiplies, average price divides, no order exists.
    pub fn apply_split(&self, symbol: &str, factor: i64) {
        let mut s = self.lock();
        if let Some(h) = s.holdings.get_mut(symbol) {
            h.quantity = h.quantity.mul(Dec::int(factor));
            h.avg_price = h.avg_price.div(Dec::int(factor));
        }
    }
    /// F10: shares appear with no order (securities transfer in).
    pub fn transfer_in(&self, symbol: &str, qty: i64, avg_price: &str) {
        let mut s = self.lock();
        let h = s
            .holdings
            .entry(symbol.into())
            .or_insert_with(|| HoldingSpec {
                symbol: symbol.into(),
                name: format!("Synthetic {symbol}"),
                quantity: Dec::ZERO,
                avg_price: Dec::ZERO,
            });
        let (tq, tp) = (h.quantity.add(Dec::int(qty)), Dec::parse(avg_price));
        h.avg_price = h
            .quantity
            .mul(h.avg_price)
            .add(Dec::int(qty).mul(tp))
            .div(tq);
        h.quantity = tq;
    }
    /// A6: release proceeds that were held back while the toggle is off.
    pub fn settle_pending(&self) {
        let mut s = self.lock();
        s.usd_cash = s.usd_cash.add(s.pending_settlement);
        s.pending_settlement = Dec::ZERO;
    }

    // ---- candles ----

    pub fn set_candles(&self, symbol: &str, rows: Vec<CandleSpec>) {
        let mut s = self.lock();
        s.scenario.candles.retain(|(k, _)| k != symbol);
        s.scenario.candles.push((symbol.into(), rows));
    }

    // ---- orders ----

    /// Adds an order. An empty `order_id` gets a generated one. Returns the id.
    pub fn inject_order(&self, mut o: OrderSpec) -> String {
        let mut s = self.lock();
        if o.order_id.is_empty() {
            s.next_order_no += 1;
            o.order_id = format!("FAKE-ORD-{:06}", s.next_order_no);
        }
        let id = o.order_id.clone();
        s.orders.push(o);
        id
    }
    /// A manual (app-made) LOC order at the current fake time: the shape a hand-placed leg takes.
    pub fn inject_manual_order(&self, symbol: &str, side: &str, qty: i64, price: &str) -> String {
        let now = self.now_ms();
        self.inject_order(OrderSpec::pending(symbol, side, qty, price, now))
    }
    /// The closure runs under the state lock: it must not call other `Control` methods.
    pub fn edit_order(&self, id: &str, f: impl FnOnce(&mut OrderSpec)) -> bool {
        match self.lock().orders.iter_mut().find(|o| o.order_id == id) {
            Some(o) => {
                f(o);
                true
            }
            None => false,
        }
    }
    pub fn order(&self, id: &str) -> Option<OrderSpec> {
        self.lock()
            .orders
            .iter()
            .find(|o| o.order_id == id)
            .cloned()
    }
    /// F27: the order vanishes from the broker's list and detail.
    pub fn remove_order(&self, id: &str) -> bool {
        let mut s = self.lock();
        let n = s.orders.len();
        s.orders.retain(|o| o.order_id != id);
        s.orders.len() != n
    }
    /// Sets the cumulative filled quantity and average price, moves the holding and the cash by the difference, and
    /// updates the status (PARTIAL_FILLED or FILLED). An order in won moves the won cash, at once. A lower quantity than before reverses the difference (F27).
    pub fn fill_order(&self, id: &str, filled_qty: i64, avg_price: &str) -> bool {
        let mut s = self.lock();
        let now = s.now_ms();
        let reusable = s.scenario.toggles.a6_sell_proceeds_reusable;
        let Some(idx) = s.orders.iter().position(|o| o.order_id == id) else {
            return false;
        };
        let price = Dec::parse(avg_price);
        let (symbol, side, delta, money, won) = {
            let o = &mut s.orders[idx];
            let new_q = Dec::int(filled_qty);
            let delta = new_q.sub(o.filled_quantity);
            // Money moved: new cumulative notional minus the old one, so the cash always matches `filledAmount`.
            let old_notional = o.filled_quantity.mul(o.avg_fill_price.unwrap_or(Dec::ZERO));
            let money = new_q.mul(price).sub(old_notional);
            let was_open = o.is_open();
            o.filled_quantity = new_q;
            o.avg_fill_price = (filled_qty > 0).then_some(price);
            o.filled_at_ms = (filled_qty > 0).then_some(now);
            o.settlement_date = None;
            // A closed order never reopens: only its quantities change.
            if was_open {
                o.status = if new_q.is_zero() {
                    "PENDING"
                } else if new_q >= o.quantity {
                    "FILLED"
                } else {
                    "PARTIAL_FILLED"
                }
                .into();
            }
            let won = o.currency == "KRW";
            (o.symbol.clone(), o.side.clone(), delta, money, won)
        };
        let h = s
            .holdings
            .entry(symbol.clone())
            .or_insert_with(|| HoldingSpec {
                symbol: symbol.clone(),
                name: format!("Synthetic {symbol}"),
                quantity: Dec::ZERO,
                avg_price: price,
            });
        if side == "BUY" {
            let q = h.quantity.add(delta);
            if q > Dec::ZERO {
                h.avg_price = h.quantity.mul(h.avg_price).add(money).div(q);
            }
            h.quantity = q;
            if won {
                s.scenario.krw_buying_power = s.scenario.krw_buying_power.sub(money);
            } else {
                s.usd_cash = s.usd_cash.sub(money);
            }
        } else {
            h.quantity = h.quantity.sub(delta);
            if won {
                s.scenario.krw_buying_power = s.scenario.krw_buying_power.add(money);
            } else if reusable {
                s.usd_cash = s.usd_cash.add(money);
            } else {
                s.pending_settlement = s.pending_settlement.add(money);
            }
        }
        true
    }
    /// The order ends without more fills: status CANCELED (keeps whatever was filled), `canceledAt` set.
    pub fn close_order(&self, id: &str) -> bool {
        let now = self.now_ms();
        self.edit_order(id, |o| {
            o.status = "CANCELED".into();
            o.canceled_at_ms = Some(now);
        })
    }

    // ---- hooks ----

    /// Runs `f` after the response to the `from_call`-th request under `path_prefix` has been produced (so the client
    /// sees the old world once, then the changed one). With `repeat` it runs after every later match as well. `f`
    /// runs without the state lock and may call any `Control` method.
    pub fn add_hook(
        &self,
        path_prefix: &str,
        from_call: u64,
        repeat: bool,
        f: impl Fn(&Control) + Send + Sync + 'static,
    ) {
        self.lock().hooks.push(Hook {
            path_prefix: path_prefix.into(),
            from_call: from_call.max(1),
            repeat,
            seen: 0,
            fired: false,
            f: Arc::new(f),
        });
    }
    pub fn clear_hooks(&self) {
        self.lock().hooks.clear();
    }

    // ---- observation ----

    pub fn counts(&self) -> Counts {
        self.lock().counts.clone()
    }
    pub fn token_issues(&self) -> u64 {
        self.lock().counts.token_issues
    }
    pub fn post_order_count(&self) -> u64 {
        self.lock().counts.post_orders
    }
    pub fn requests(&self) -> Vec<RequestRecord> {
        self.lock().log.clone()
    }
    /// Requests whose path starts with `prefix`.
    pub fn requests_to(&self, prefix: &str) -> Vec<RequestRecord> {
        self.lock()
            .log
            .iter()
            .filter(|r| r.path.starts_with(prefix))
            .cloned()
            .collect()
    }
    pub fn reset_counts(&self) {
        let mut s = self.lock();
        s.counts = Counts::default();
        s.log.clear();
    }
    /// Strings that must never appear in any gateway response byte (W7): the fake credentials, the account number and
    /// sequence, and every access token issued so far.
    pub fn canaries(&self) -> Vec<String> {
        let s = self.lock();
        let mut v = vec![
            s.scenario.client_id.clone(),
            s.scenario.client_secret.clone(),
            s.scenario.account_no.clone(),
            s.scenario.account_seq.to_string(),
        ];
        v.extend(s.tokens.iter().map(|t| t.value.clone()));
        v.extend(s.orders.iter().map(|o| o.order_id.clone()));
        v
    }
}
