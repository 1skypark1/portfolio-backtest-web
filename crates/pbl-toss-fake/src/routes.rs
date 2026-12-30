//! Request routing and the read endpoints. Shapes follow docs/m6/toss-shape.json; every value is synthetic.

use crate::dec::Dec;
use crate::model::*;
use crate::timeutil as t;
use serde_json::{Value, json};

pub struct Req {
    pub method: String,
    pub path: String,
    pub query: Vec<(String, String)>,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Req {
    pub fn q(&self, k: &str) -> Option<&str> {
        self.query
            .iter()
            .find(|(a, _)| a == k)
            .map(|(_, v)| v.as_str())
    }
    pub fn h(&self, k: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(a, _)| a == k)
            .map(|(_, v)| v.as_str())
    }
}

pub struct Resp {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

impl Resp {
    fn json(status: u16, v: Value) -> Resp {
        Resp {
            status,
            headers: vec![],
            body: v.to_string(),
        }
    }
    fn header(mut self, k: &str, v: &str) -> Resp {
        self.headers.push((k.into(), v.into()));
        self
    }
}

pub fn route_key(method: &str, path: &str) -> String {
    let p = match path.strip_prefix("/api/v1/orders/") {
        Some(rest) if !rest.is_empty() => "/api/v1/orders/{orderId}".to_string(),
        _ => path.to_string(),
    };
    format!("{method} {p}")
}

fn rate_group(method: &str, path: &str) -> (&'static str, u32) {
    match (method, path) {
        (_, "/oauth2/token") => ("AUTH", 5),
        ("POST", "/api/v1/orders") => ("ORDER", 10),
        (_, "/api/v1/accounts") => ("ACCOUNT", 1),
        (_, "/api/v1/holdings") => ("ASSET", 5),
        (_, p) if p.starts_with("/api/v1/orders") => ("ORDER_HISTORY", 5),
        (_, "/api/v1/buying-power" | "/api/v1/sellable-quantity" | "/api/v1/commissions") => {
            ("ORDER_INFO", 6)
        }
        (_, "/api/v1/prices") => ("MARKET_DATA", 15),
        (_, "/api/v1/candles") => ("MARKET_DATA_CHART", 20),
        (_, "/api/v1/exchange-rate" | "/api/v1/market-calendar/US") => ("MARKET_INFO", 3),
        _ => ("OTHER", 5),
    }
}

fn error(seq: u64, status: u16, code: &str, message: &str) -> Resp {
    let r = Resp::json(
        status,
        json!({"error": {"requestId": format!("fake-req-{seq}"), "code": code, "message": message}}),
    );
    if status == 401 {
        r.header("WWW-Authenticate", "Bearer")
    } else {
        r
    }
}

fn oauth_error(status: u16, code: &str) -> Resp {
    let r = Resp::json(
        status,
        json!({"error": code, "error_description": "synthetic"}),
    );
    if status == 401 {
        r.header("WWW-Authenticate", "Basic")
    } else {
        r
    }
}

fn fault_response(
    seq: u64,
    req: &Req,
    status: u16,
    code: &str,
    message: &str,
    retry_after: Option<u64>,
) -> Resp {
    let r = if req.path == "/oauth2/token" && matches!(status, 400 | 401 | 403) {
        let c = match status {
            400 => "invalid_request",
            401 => "invalid_client",
            _ => "access_denied",
        };
        oauth_error(status, c)
    } else {
        error(seq, status, code, message)
    };
    match retry_after {
        Some(s) => r.header("Retry-After", &s.to_string()),
        None => r,
    }
}

fn effective_rate_limit(s: &State, group: &str, now: i64, limit: u32) -> u32 {
    if s.scenario.toggles.enforce_rate_limits && group == "ORDER_INFO" {
        let kst = (now / 1000 + t::KST_OFFSET_SEC).rem_euclid(86400);
        if (9 * 3600..9 * 3600 + 600).contains(&kst) {
            return 3;
        }
    }
    limit
}

/// Phase two of a request: everything after fault matching. `fault` is the matched action, if any.
pub fn respond(s: &mut State, req: &Req, seq: u64, fault: Option<FaultAction>) -> Resp {
    let now = s.now_ms();
    let (group, base_limit) = rate_group(&req.method, &req.path);
    let limit = effective_rate_limit(s, group, now, base_limit);
    let mut resp = match fault {
        Some(FaultAction::Error {
            status,
            code,
            message,
            retry_after_sec,
        }) => fault_response(seq, req, status, &code, &message, retry_after_sec),
        _ => dispatch(s, req, seq, now, group, limit),
    };
    if resp.status == 429 {
        s.counts.rate_limited += 1;
    }
    if resp.status < 300 || resp.status == 429 {
        let used = s.window.get(group).map(|w| w.1).unwrap_or(0);
        resp = resp
            .header("X-RateLimit-Limit", &limit.to_string())
            .header(
                "X-RateLimit-Remaining",
                &limit.saturating_sub(used).to_string(),
            )
            .header("X-RateLimit-Reset", "1");
    }
    resp = resp.header("X-Request-Id", &format!("fake-req-{seq}"));
    if s.scenario.toggles.a17_date_header {
        resp = resp.header(
            "Date",
            &t::fmt_http_date(now + s.scenario.toggles.date_skew_sec * 1000),
        );
    }
    resp
}

fn dispatch(s: &mut State, req: &Req, seq: u64, now: i64, group: &'static str, limit: u32) -> Resp {
    if req.method != "GET" && req.path.starts_with("/api/v1/orders") {
        // Reserved for M7. The count is the point: an M6 gateway must never get here.
        return error(
            seq,
            501,
            "fake-orders-not-implemented",
            "order creation is not part of the M6 fake",
        );
    }
    if req.path == "/oauth2/token" {
        if req.method != "POST" {
            return error(seq, 404, "edge-blocked", "");
        }
        return token(s, req, seq, now);
    }
    if req.method != "GET" || !req.path.starts_with("/api/v1/") {
        return error(seq, 404, "edge-blocked", "");
    }
    // Authentication.
    let Some(auth) = req.h("authorization") else {
        return error(seq, 401, "edge-blocked", "missing Authorization");
    };
    let tok = auth.strip_prefix("Bearer ").unwrap_or("");
    match s.tokens.iter().find(|x| x.value == tok) {
        None => return error(seq, 401, "invalid-token", ""),
        Some(x) if x.revoked => return error(seq, 401, "token-revoked", ""),
        Some(x) if now >= x.expires_at_ms => return error(seq, 401, "expired-token", ""),
        Some(_) => {}
    }
    if s.scenario.toggles.enforce_rate_limits {
        let w = s
            .window
            .entry(group)
            .or_insert((tokio::time::Instant::now(), 0));
        if w.0.elapsed() >= std::time::Duration::from_secs(1) {
            *w = (tokio::time::Instant::now(), 0);
        }
        if w.1 >= limit {
            return error(seq, 429, "rate-limit-exceeded", "").header("Retry-After", "1");
        }
        w.1 += 1;
    }
    let needs_account = matches!(
        req.path.as_str(),
        "/api/v1/holdings"
            | "/api/v1/buying-power"
            | "/api/v1/sellable-quantity"
            | "/api/v1/commissions"
    ) || req.path.starts_with("/api/v1/orders");
    if needs_account {
        match req.h("x-tossinvest-account") {
            None => return error(seq, 400, "account-header-required", ""),
            Some(v) => match v.parse::<i64>() {
                Err(_) => {
                    return error(
                        seq,
                        400,
                        "invalid-request",
                        "account header must be an integer",
                    );
                }
                Ok(n) if n != s.scenario.account_seq => {
                    return error(seq, 404, "account-not-found", "");
                }
                Ok(_) => {}
            },
        }
    }
    let res = match req.path.as_str() {
        "/api/v1/accounts" => Ok(
            json!([{"accountNo": s.scenario.account_no, "accountSeq": s.scenario.account_seq, "accountType": "BROKERAGE"}]),
        ),
        "/api/v1/holdings" => Ok(holdings(s, req)),
        "/api/v1/orders" => orders_list(s, req, now),
        p if p.starts_with("/api/v1/orders/") => {
            order_detail(s, &p["/api/v1/orders/".len()..], now)
        }
        "/api/v1/buying-power" => buying_power(s, req),
        "/api/v1/sellable-quantity" => sellable(s, req),
        "/api/v1/commissions" => Ok(
            json!([{"marketCountry": "US", "commissionRate": s.scenario.commission_rate, "startDate": null, "endDate": null}]),
        ),
        "/api/v1/prices" => prices(s, req, now),
        "/api/v1/candles" => candles(s, req),
        "/api/v1/exchange-rate" => fx(s, req, now),
        "/api/v1/market-calendar/US" => calendar(s, req),
        _ => Err((404, "edge-blocked", String::new())),
    };
    match res {
        Ok(v) => Resp::json(200, json!({"result": v})),
        Err((st, code, msg)) => error(seq, st, code, &msg),
    }
}

type R = Result<Value, (u16, &'static str, String)>;

fn token(s: &mut State, req: &Req, seq: u64, now: i64) -> Resp {
    let ct = req.h("content-type").unwrap_or("");
    if !ct.starts_with("application/x-www-form-urlencoded") {
        return oauth_error(400, "invalid_request");
    }
    let form: Vec<(String, String)> = String::from_utf8_lossy(&req.body)
        .split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            (t::form_decode(k), t::form_decode(v))
        })
        .collect();
    let f = |k: &str| form.iter().find(|(a, _)| a == k).map(|(_, v)| v.as_str());
    if f("grant_type") != Some("client_credentials") {
        return oauth_error(400, "unsupported_grant_type");
    }
    if f("client_id") != Some(s.scenario.client_id.as_str())
        || f("client_secret") != Some(s.scenario.client_secret.as_str())
    {
        return oauth_error(401, "invalid_client");
    }
    // A new token invalidates every earlier one (A14, confirmed by M5).
    for old in s.tokens.iter_mut() {
        old.revoked = true;
    }
    s.token_seq += 1;
    let value = format!("{TOKEN_PREFIX}{:06}", s.token_seq);
    let ttl = s.scenario.token_ttl_sec;
    s.tokens.push(TokenRec {
        value: value.clone(),
        expires_at_ms: now + ttl * 1000,
        revoked: false,
    });
    s.counts.token_issues += 1;
    let _ = seq;
    Resp::json(
        200,
        json!({"access_token": value, "token_type": "Bearer", "expires_in": ttl}),
    )
}

fn money(d: Dec) -> Value {
    Value::String(d.to_string())
}

fn holdings(s: &State, req: &Req) -> Value {
    let filter = req.q("symbol");
    // the account's sums keep each currency apart, as the broker does
    let (mut purchase, mut value) = ([Dec::ZERO; 2], [Dec::ZERO; 2]);
    let (mut any_us, mut all_purchase, mut all_value) = (false, Dec::ZERO, Dec::ZERO);
    let items: Vec<Value> = s
        .holdings
        .values()
        .filter(|h| filter.is_none_or(|f| f == h.symbol) && !h.quantity.is_zero())
        .map(|h| {
            let last = s.quotes.get(&h.symbol).map(|q| q.price).unwrap_or(h.avg_price);
            let (p, v) = (h.quantity.mul(h.avg_price), h.quantity.mul(last));
            let (country, currency) = market_of(&h.symbol);
            let side = usize::from(currency == "USD");
            any_us |= side == 1;
            purchase[side] = purchase[side].add(p);
            value[side] = value[side].add(v);
            // the total rate is measured in won
            let won = if side == 1 { s.scenario.usd_krw_mid } else { Dec::int(1) };
            all_purchase = all_purchase.add(p.mul(won));
            all_value = all_value.add(v.mul(won));
            let pl = v.sub(p);
            json!({
                "symbol": h.symbol, "name": h.name, "marketCountry": country, "currency": currency,
                "quantity": money(h.quantity), "lastPrice": money(last), "averagePurchasePrice": money(h.avg_price),
                "marketValue": {"purchaseAmount": money(p), "amount": money(v), "amountAfterCost": money(v)},
                "profitLoss": {"amount": money(pl), "amountAfterCost": money(pl), "rate": money(pl.div(p)), "rateAfterCost": money(pl.div(p))},
                "dailyProfitLoss": {"amount": "0", "rate": "0"},
                "cost": {"commission": "0", "tax": null},
            })
        })
        .collect();
    let pl = [value[0].sub(purchase[0]), value[1].sub(purchase[1])];
    let rate = money(all_value.sub(all_purchase).div(all_purchase));
    let both = |d: [Dec; 2]| json!({"krw": money(d[0]), "usd": if any_us { money(d[1]) } else { Value::Null }});
    json!({
        "totalPurchaseAmount": both(purchase),
        "marketValue": {"amount": both(value), "amountAfterCost": both(value)},
        "profitLoss": {"amount": both(pl), "amountAfterCost": both(pl), "rate": rate, "rateAfterCost": rate},
        "dailyProfitLoss": {"amount": both([Dec::ZERO; 2]), "rate": "0"},
        "items": items,
    })
}

fn visible(s: &State, o: &OrderSpec, now: i64, detail: bool) -> bool {
    let tg = &s.scenario.toggles;
    if o.origin != Origin::Ours && !tg.a10_manual_orders_listed {
        return false;
    }
    if detail && !tg.a9_delay_applies_to_detail {
        return true;
    }
    now >= o.ordered_at_ms + tg.a9_list_delay_ms
}

fn order_json(o: &OrderSpec, a1: bool) -> Value {
    let filled = !o.filled_quantity.is_zero();
    let mut v = json!({
        "orderId": o.order_id, "symbol": o.symbol, "side": o.side, "orderType": o.order_type, "timeInForce": o.time_in_force,
        "status": o.status, "price": o.price.map(money), "quantity": money(o.quantity), "orderAmount": null,
        "currency": o.currency, "orderedAt": t::fmt_kst(o.ordered_at_ms), "canceledAt": o.canceled_at_ms.map(t::fmt_kst),
        "execution": {
            "filledQuantity": money(o.filled_quantity),
            "averageFilledPrice": o.avg_fill_price.map(money),
            "filledAmount": o.avg_fill_price.filter(|_| filled).map(|p| money(p.mul(o.filled_quantity))),
            "commission": filled.then_some("0"), "tax": filled.then_some("0"),
            "filledAt": o.filled_at_ms.map(t::fmt_kst),
            "settlementDate": o.settlement_date,
        },
    });
    if a1 && let Some(c) = &o.client_order_id {
        v["clientOrderId"] = json!(c);
    }
    v
}

fn bad(msg: &str) -> (u16, &'static str, String) {
    (400, "invalid-request", msg.into())
}

fn orders_list(s: &State, req: &Req, now: i64) -> R {
    let status = req.q("status").ok_or_else(|| bad("status is required"))?;
    if status != "OPEN" && status != "CLOSED" {
        return Err(bad("status must be OPEN or CLOSED"));
    }
    let date = |k: &str| -> Result<Option<i64>, _> {
        match req.q(k) {
            None => Ok(None),
            Some(v) => t::parse_date(v).map(Some).ok_or_else(|| bad("bad date")),
        }
    };
    let (from, to) = (date("from")?, date("to")?);
    let limit = match req.q("limit") {
        _ if status == "OPEN" => 20, // OPEN ignores limit and cursor
        None => 20,
        Some(v) => v
            .parse::<usize>()
            .ok()
            .filter(|n| (1..=100).contains(n))
            .ok_or_else(|| bad("limit must be 1..100"))?,
    };
    let cursor = match req.q("cursor") {
        _ if status == "OPEN" => None,
        None => None,
        Some(c) => {
            let rest = c.strip_prefix("c1_").ok_or_else(|| bad("bad cursor"))?;
            let (ms, id) = rest.split_once('_').ok_or_else(|| bad("bad cursor"))?;
            Some((
                ms.parse::<i64>().map_err(|_| bad("bad cursor"))?,
                id.to_string(),
            ))
        }
    };
    let mut rows: Vec<&OrderSpec> = s
        .orders
        .iter()
        .filter(|o| o.is_open() == (status == "OPEN"))
        .filter(|o| visible(s, o, now, false))
        .filter(|o| req.q("symbol").is_none_or(|f| f == o.symbol))
        .filter(|o| {
            let day = (o.ordered_at_ms / 1000 + t::KST_OFFSET_SEC).div_euclid(86400);
            from.is_none_or(|f| day >= f) && to.is_none_or(|e| day <= e)
        })
        .collect();
    rows.sort_by(|a, b| (b.ordered_at_ms, &b.order_id).cmp(&(a.ordered_at_ms, &a.order_id)));
    let a1 = s.scenario.toggles.a1_client_order_id;
    if status == "OPEN" {
        // OPEN ignores limit and cursor and returns everything.
        return Ok(
            json!({"orders": rows.iter().map(|o| order_json(o, a1)).collect::<Vec<_>>(), "nextCursor": null, "hasNext": false}),
        );
    }
    if let Some((ms, id)) = &cursor {
        rows.retain(|o| (o.ordered_at_ms, o.order_id.as_str()) < (*ms, id.as_str()));
    }
    let has_next = rows.len() > limit;
    rows.truncate(limit);
    let next = if has_next {
        rows.last()
            .map(|o| format!("c1_{}_{}", o.ordered_at_ms, o.order_id))
    } else {
        None
    };
    Ok(
        json!({"orders": rows.iter().map(|o| order_json(o, a1)).collect::<Vec<_>>(), "nextCursor": next, "hasNext": has_next}),
    )
}

fn order_detail(s: &State, id: &str, now: i64) -> R {
    match s
        .orders
        .iter()
        .find(|o| o.order_id == id && visible(s, o, now, true))
    {
        Some(o) => Ok(order_json(o, s.scenario.toggles.a1_client_order_id)),
        None => Err((404, "order-not-found", String::new())),
    }
}

fn buying_power(s: &State, req: &Req) -> R {
    match req.q("currency") {
        Some("USD") => Ok(json!({"currency": "USD", "cashBuyingPower": money(s.usd_cash)})),
        Some("KRW") => Ok(
            json!({"currency": "KRW", "cashBuyingPower": s.scenario.krw_buying_power.trunc_i64().to_string()}),
        ),
        _ => Err(bad("currency must be KRW or USD")),
    }
}

fn sellable(s: &State, req: &Req) -> R {
    let sym = req.q("symbol").ok_or_else(|| bad("symbol is required"))?;
    if !s.holdings.contains_key(sym) && !s.quotes.contains_key(sym) {
        return Err((404, "stock-not-found", String::new()));
    }
    let q = match s.sellable_override.get(sym) {
        Some(q) => *q,
        None => {
            let held = s.holdings.get(sym).map(|h| h.quantity).unwrap_or(Dec::ZERO);
            let reserved = s
                .orders
                .iter()
                .filter(|o| o.symbol == sym && o.side == "SELL" && o.is_open())
                .fold(Dec::ZERO, |a, o| a.add(o.quantity.sub(o.filled_quantity)));
            if held > reserved {
                held.sub(reserved)
            } else {
                Dec::ZERO
            }
        }
    };
    Ok(json!({"sellableQuantity": money(q)}))
}

fn prices(s: &State, req: &Req, now: i64) -> R {
    let syms: Vec<&str> = req
        .q("symbols")
        .ok_or_else(|| bad("symbols is required"))?
        .split(',')
        .filter(|x| !x.is_empty())
        .collect();
    if syms.is_empty() || syms.len() > 200 {
        return Err(bad("symbols must hold 1..200 entries"));
    }
    let mut out = vec![];
    for sym in syms {
        let q = s
            .quotes
            .get(sym)
            .ok_or((404, "stock-not-found", String::new()))?;
        let currency = s
            .quote_currency
            .get(sym)
            .map_or(market_of(sym).1, String::as_str);
        let mut v = json!({"symbol": q.symbol, "lastPrice": money(q.price), "currency": currency});
        let ts = match q.time {
            QuoteTime::Now => Some(now),
            QuoteTime::AgeSec(n) => Some(now - n * 1000),
            QuoteTime::At(ms) => Some(ms),
            QuoteTime::Null => None,
        };
        match s.scenario.toggles.a13_timestamp {
            TimestampMode::Present => v["timestamp"] = json!(ts.map(t::fmt_kst)),
            TimestampMode::Null => v["timestamp"] = Value::Null,
            TimestampMode::Absent => {}
        }
        out.push(v);
    }
    Ok(Value::Array(out))
}

fn candles(s: &State, req: &Req) -> R {
    let sym = req.q("symbol").ok_or_else(|| bad("symbol is required"))?;
    match req.q("interval") {
        Some("1d") => {}
        Some("1m") => {
            return Err((
                400,
                "unsupported-interval",
                "the fake serves daily candles only".into(),
            ));
        }
        _ => return Err(bad("interval must be 1m or 1d")),
    }
    let count = match req.q("count") {
        None => 100,
        Some(v) => v
            .parse::<usize>()
            .ok()
            .filter(|n| (1..=200).contains(n))
            .ok_or_else(|| bad("count must be 1..200"))?,
    };
    if let Some(a) = req.q("adjusted")
        && a != "true"
        && a != "false"
    {
        return Err(bad("adjusted must be a boolean"));
    }
    let before = match req.q("before") {
        None => None,
        Some(b) => Some(t::parse_rfc3339(b).ok_or_else(|| bad("bad before"))?),
    };
    let rows = s
        .scenario
        .candles
        .iter()
        .find(|(k, _)| k == sym)
        .map(|(_, r)| r)
        .ok_or((404, "stock-not-found", String::new()))?;
    let ts = |c: &CandleSpec| t::ny_local_to_utc_ms(t::parse_date(&c.date).unwrap_or(0), 0, 0);
    let mut list: Vec<&CandleSpec> = rows
        .iter()
        .filter(|c| before.is_none_or(|b| ts(c) < b))
        .collect();
    list.sort_by_key(|c| std::cmp::Reverse(ts(c)));
    let more = list.len() > count;
    list.truncate(count);
    let next = if more {
        list.last().map(|c| t::fmt_kst(ts(c)))
    } else {
        None
    };
    let items: Vec<Value> = list
        .iter()
        .map(|c| json!({"timestamp": t::fmt_kst(ts(c)), "openPrice": money(c.open), "highPrice": money(c.high), "lowPrice": money(c.low), "closePrice": money(c.close), "volume": money(c.volume), "currency": market_of(sym).1}))
        .collect();
    Ok(json!({"candles": items, "nextBefore": next}))
}

fn fx(s: &State, req: &Req, now: i64) -> R {
    let (b, q) = (req.q("baseCurrency"), req.q("quoteCurrency"));
    if b.is_none() || q.is_none() {
        return Err(bad("baseCurrency and quoteCurrency are required"));
    }
    if (b, q) != (Some("USD"), Some("KRW")) {
        return Err((404, "exchange-rate-not-found", String::new()));
    }
    let mid = s.scenario.usd_krw_mid;
    let rate = mid.add(Dec::parse("1.50"));
    Ok(json!({
        "baseCurrency": "USD", "quoteCurrency": "KRW", "rate": money(rate), "midRate": money(mid),
        "basisPoint": money(rate.sub(mid).mul(Dec::int(10_000)).div(mid)), "rateChangeType": "EQUAL",
        "validFrom": t::fmt_kst(now - 60_000), "validUntil": t::fmt_kst(now + 60_000),
    }))
}

fn calendar(s: &State, req: &Req) -> R {
    // without `date` the real broker answers for the Korean date, not the New York one (assumption A22, issue #31)
    let asked = match req.q("date") {
        Some(d) if !s.scenario.toggles.calendar_ignores_date => {
            t::parse_date(d).ok_or_else(|| bad("bad date"))?
        }
        _ => t::kst_days(s.now_ms()),
    };
    let sess = |x: &Option<Session>| match x {
        Some(x) => json!({"startTime": t::fmt_kst(x.start_ms), "endTime": t::fmt_kst(x.end_ms)}),
        None => Value::Null,
    };
    let day = |d: &CalDay| json!({"date": d.date, "dayMarket": null, "preMarket": sess(&d.pre), "regularMarket": sess(&d.regular), "afterMarket": sess(&d.after)});
    let c = s.calendar.answer(
        asked,
        s.scenario.toggles.calendar_off_day,
        s.now_fixed.is_some(),
    );
    Ok(
        json!({"today": day(&c.today), "previousBusinessDay": day(&c.previous), "nextBusinessDay": day(&c.next)}),
    )
}
