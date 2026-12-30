//! Exercises the fake through raw HTTP/1.1 over a TCP socket (no HTTP client dependency, and none shared with pbl-toss).

use pbl_toss_fake::scenarios::*;
use pbl_toss_fake::*;
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

struct Out {
    status: u16,
    headers: Vec<(String, String)>,
    json: Value,
}

impl Out {
    fn h(&self, k: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(a, _)| a.eq_ignore_ascii_case(k))
            .map(|(_, v)| v.as_str())
    }
    fn keys(&self, pointer: &str) -> Vec<String> {
        let mut v: Vec<String> = self
            .json
            .pointer(pointer)
            .and_then(|x| x.as_object())
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        v.sort();
        v
    }
}

async fn http(
    addr: std::net::SocketAddr,
    method: &str,
    target: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> Option<Out> {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let mut req = format!(
        "{method} {target} HTTP/1.1\r\nhost: {addr}\r\nconnection: close\r\ncontent-length: {}\r\n",
        body.len()
    );
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    req.push_str(body);
    s.write_all(req.as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).await.unwrap();
    if raw.is_empty() {
        return None;
    }
    let text = String::from_utf8(raw).unwrap();
    let (head, body) = text.split_once("\r\n\r\n").unwrap();
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .unwrap()
        .split(' ')
        .nth(1)
        .unwrap()
        .parse()
        .unwrap();
    let headers = lines
        .filter_map(|l| l.split_once(": "))
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    Some(Out {
        status,
        headers,
        json: serde_json::from_str(body).unwrap_or(Value::Null),
    })
}

async fn token(addr: std::net::SocketAddr) -> String {
    let body = format!(
        "grant_type=client_credentials&client_id={FAKE_CLIENT_ID}&client_secret={FAKE_CLIENT_SECRET}"
    );
    let r = http(
        addr,
        "POST",
        "/oauth2/token",
        &[("content-type", "application/x-www-form-urlencoded")],
        &body,
    )
    .await
    .unwrap();
    assert_eq!(r.status, 200, "{:?}", r.json);
    r.json["access_token"].as_str().unwrap().to_string()
}

async fn get(addr: std::net::SocketAddr, tok: &str, target: &str) -> Out {
    let acct = FAKE_ACCOUNT_SEQ.to_string();
    let auth = format!("Bearer {tok}");
    http(
        addr,
        "GET",
        target,
        &[("authorization", &auth), ("x-tossinvest-account", &acct)],
        "",
    )
    .await
    .expect("reply")
}

#[tokio::test]
async fn binds_loopback_and_issues_tokens() {
    let srv = start(Scenario::baseline()).await;
    assert!(srv.addr().ip().is_loopback());
    let t1 = token(srv.addr()).await;
    assert!(t1.starts_with(TOKEN_PREFIX));
    assert_eq!(srv.control().token_issues(), 1);
    // A newer token invalidates the older one.
    let t2 = token(srv.addr()).await;
    let old = get(srv.addr(), &t1, "/api/v1/accounts").await;
    assert_eq!(
        (old.status, old.json["error"]["code"].as_str()),
        (401, Some("token-revoked"))
    );
    assert_eq!(get(srv.addr(), &t2, "/api/v1/accounts").await.status, 200);
    // Bad credentials use the OAuth2 body.
    let bad = http(
        srv.addr(),
        "POST",
        "/oauth2/token",
        &[("content-type", "application/x-www-form-urlencoded")],
        "grant_type=client_credentials&client_id=x&client_secret=y",
    )
    .await
    .unwrap();
    assert_eq!(
        (bad.status, bad.json["error"].as_str()),
        (401, Some("invalid_client"))
    );
    assert_eq!(srv.control().token_issues(), 2);
}

#[tokio::test]
async fn auth_and_account_header_errors() {
    let srv = start(Scenario::baseline()).await;
    let a = srv.addr();
    let none = http(a, "GET", "/api/v1/accounts", &[], "").await.unwrap();
    assert_eq!(
        (none.status, none.json["error"]["code"].as_str()),
        (401, Some("edge-blocked"))
    );
    assert!(none.h("www-authenticate").is_some() && none.h("x-request-id").is_some());
    let junk = http(
        a,
        "GET",
        "/api/v1/accounts",
        &[("authorization", "Bearer nope")],
        "",
    )
    .await
    .unwrap();
    assert_eq!(junk.json["error"]["code"], "invalid-token");
    let tok = token(a).await;
    let auth = format!("Bearer {tok}");
    let no_acct = http(
        a,
        "GET",
        "/api/v1/holdings",
        &[("authorization", &auth)],
        "",
    )
    .await
    .unwrap();
    assert_eq!(
        (no_acct.status, no_acct.json["error"]["code"].as_str()),
        (400, Some("account-header-required"))
    );
    let wrong = http(
        a,
        "GET",
        "/api/v1/holdings",
        &[("authorization", &auth), ("x-tossinvest-account", "1")],
        "",
    )
    .await
    .unwrap();
    assert_eq!(
        (wrong.status, wrong.json["error"]["code"].as_str()),
        (404, Some("account-not-found"))
    );
    assert_eq!(get(a, &tok, "/api/v1/orders").await.status, 400); // status is required
}

#[tokio::test]
async fn read_shapes_match_the_spec_key_sets() {
    let srv = start(Scenario::baseline()).await;
    let a = srv.addr();
    let tok = token(a).await;

    let acc = get(a, &tok, "/api/v1/accounts").await;
    assert_eq!(acc.json["result"][0]["accountType"], "BROKERAGE");
    assert_eq!(acc.json["result"][0]["accountSeq"], FAKE_ACCOUNT_SEQ);

    let h = get(a, &tok, "/api/v1/holdings").await;
    assert_eq!(
        h.keys("/result"),
        [
            "dailyProfitLoss",
            "items",
            "marketValue",
            "profitLoss",
            "totalPurchaseAmount"
        ]
    );
    assert_eq!(
        h.keys("/result/items/0"),
        [
            "averagePurchasePrice",
            "cost",
            "currency",
            "dailyProfitLoss",
            "lastPrice",
            "marketCountry",
            "marketValue",
            "name",
            "profitLoss",
            "quantity",
            "symbol"
        ]
    );
    assert_eq!(
        h.keys("/result/items/0/marketValue"),
        ["amount", "amountAfterCost", "purchaseAmount"]
    );
    assert_eq!(h.json["result"]["items"][0]["symbol"], "QQQ");
    assert_eq!(h.json["result"]["items"][0]["quantity"], "5");
    assert!(h.json["result"]["items"][0]["cost"]["tax"].is_null());
    assert!(
        h.json.get("cash").is_none() && h.json["result"].get("cash").is_none(),
        "holdings carry no cash (A15)"
    );

    let bp = get(a, &tok, "/api/v1/buying-power?currency=USD").await;
    assert_eq!(bp.keys("/result"), ["cashBuyingPower", "currency"]);
    assert_eq!(bp.json["result"]["cashBuyingPower"], "1000");
    assert_eq!(
        get(a, &tok, "/api/v1/buying-power?currency=KRW").await.json["result"]["cashBuyingPower"],
        "500000"
    );
    assert_eq!(
        get(a, &tok, "/api/v1/buying-power?currency=EUR")
            .await
            .status,
        400
    );
    assert_eq!(
        get(a, &tok, "/api/v1/sellable-quantity?symbol=SPY")
            .await
            .json["result"]["sellableQuantity"],
        "10"
    );
    assert_eq!(
        get(a, &tok, "/api/v1/sellable-quantity?symbol=NOPE")
            .await
            .status,
        404
    );
    assert_eq!(
        get(a, &tok, "/api/v1/commissions").await.keys("/result/0"),
        ["commissionRate", "endDate", "marketCountry", "startDate"]
    );

    let p = get(a, &tok, "/api/v1/prices?symbols=SPY,QQQ").await;
    assert_eq!(
        p.keys("/result/0"),
        ["currency", "lastPrice", "symbol", "timestamp"]
    );
    assert_eq!(p.json["result"].as_array().unwrap().len(), 2);
    assert_eq!(
        get(a, &tok, "/api/v1/prices?symbols=NOPE").await.json["error"]["code"],
        "stock-not-found"
    );

    let fx = get(
        a,
        &tok,
        "/api/v1/exchange-rate?baseCurrency=USD&quoteCurrency=KRW",
    )
    .await;
    assert_eq!(
        fx.keys("/result"),
        [
            "baseCurrency",
            "basisPoint",
            "midRate",
            "quoteCurrency",
            "rate",
            "rateChangeType",
            "validFrom",
            "validUntil"
        ]
    );

    let cal = get(a, &tok, "/api/v1/market-calendar/US").await;
    assert_eq!(
        cal.keys("/result"),
        ["nextBusinessDay", "previousBusinessDay", "today"]
    );
    assert_eq!(
        cal.keys("/result/today"),
        [
            "afterMarket",
            "date",
            "dayMarket",
            "preMarket",
            "regularMarket"
        ]
    );
    // A named weekday: without `date` the answer is for today in Korea, which has no session on a weekend.
    let weekday = get(a, &tok, "/api/v1/market-calendar/US?date=2026-11-06").await;
    assert_eq!(
        weekday.keys("/result/today/regularMarket"),
        ["endTime", "startTime"]
    );

    let c = get(a, &tok, "/api/v1/candles?symbol=SPY&interval=1d&count=5").await;
    assert_eq!(
        c.keys("/result/candles/0"),
        [
            "closePrice",
            "currency",
            "highPrice",
            "lowPrice",
            "openPrice",
            "timestamp",
            "volume"
        ]
    );
    assert_eq!(c.json["result"]["candles"].as_array().unwrap().len(), 5);
    assert!(c.json["result"]["nextBefore"].is_string());
    let ts: Vec<&str> = c.json["result"]["candles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["timestamp"].as_str().unwrap())
        .collect();
    assert!(ts.windows(2).all(|w| w[0] > w[1]), "newest first");
    let next = c.json["result"]["nextBefore"]
        .as_str()
        .unwrap()
        .replace('+', "%2B");
    let c2 = get(
        a,
        &tok,
        &format!("/api/v1/candles?symbol=SPY&interval=1d&count=100&before={next}"),
    )
    .await;
    assert_eq!(c2.json["result"]["candles"].as_array().unwrap().len(), 25); // 30 rows minus the 5 already read; `before` is exclusive
    assert!(c2.json["result"]["nextBefore"].is_null());

    let ol = get(a, &tok, "/api/v1/orders?status=OPEN").await;
    assert_eq!(ol.keys("/result"), ["hasNext", "nextCursor", "orders"]);
    assert_eq!(srv.control().post_order_count(), 0);
}

#[tokio::test]
async fn post_orders_is_counted_and_refused() {
    let srv = start(Scenario::baseline()).await;
    let tok = token(srv.addr()).await;
    let auth = format!("Bearer {tok}");
    let r = http(
        srv.addr(),
        "POST",
        "/api/v1/orders",
        &[
            ("authorization", &auth),
            ("content-type", "application/json"),
        ],
        "{}",
    )
    .await
    .unwrap();
    assert_eq!(r.status, 501);
    assert_eq!(srv.control().post_order_count(), 1);
}

#[tokio::test]
async fn f01_blanket_403_hits_the_token_endpoint_too() {
    let srv = start(f01_ip_not_allowed()).await;
    let r = http(
        srv.addr(),
        "POST",
        "/oauth2/token",
        &[("content-type", "application/x-www-form-urlencoded")],
        "grant_type=client_credentials",
    )
    .await
    .unwrap();
    assert_eq!(
        (r.status, r.json["error"].as_str()),
        (403, Some("access_denied"))
    );
    let r2 = http(srv.addr(), "GET", "/api/v1/accounts", &[], "")
        .await
        .unwrap();
    assert_eq!(
        (r2.status, r2.json["error"]["code"].as_str()),
        (403, Some("ip-not-allowed"))
    );
    assert_eq!(srv.control().token_issues(), 0);
    assert_eq!(srv.control().requests().len(), 2);
}

#[tokio::test]
async fn f02_revoked_tokens_answer_401_without_new_issue() {
    let srv = start(Scenario::baseline()).await;
    let tok = token(srv.addr()).await;
    assert_eq!(get(srv.addr(), &tok, "/api/v1/accounts").await.status, 200);
    f02_stage(&srv.control());
    let r = get(srv.addr(), &tok, "/api/v1/accounts").await;
    assert_eq!(
        (r.status, r.json["error"]["code"].as_str()),
        (401, Some("token-revoked"))
    );
    assert_eq!(srv.control().token_issues(), 1);
}

#[tokio::test]
async fn f04_429_with_retry_after_then_recovers() {
    let srv = start(f04_rate_limited(3, 2)).await;
    let tok = token(srv.addr()).await; // token path is not under /api/v1/
    let r = get(srv.addr(), &tok, "/api/v1/accounts").await;
    assert_eq!((r.status, r.h("retry-after")), (429, Some("3")));
    assert!(r.h("x-ratelimit-limit").is_some());
    assert_eq!(get(srv.addr(), &tok, "/api/v1/accounts").await.status, 429);
    assert_eq!(get(srv.addr(), &tok, "/api/v1/accounts").await.status, 200);
    assert_eq!(srv.control().counts().rate_limited, 2);
}

#[tokio::test]
async fn f05_calendar_variants() {
    for (sc, regular_null) in [
        (f05_holiday(), true),
        (f05_early_close(), false),
        (Scenario::baseline_fixed(1_793_898_000_000), false),
    ] {
        let srv = start(sc).await;
        let tok = token(srv.addr()).await;
        // the rule is about New York's day of the clock; without `date` the answer is for the Korean date (A22), which is another
        // day for part of every day, so the test names the day
        let ny = pbl_toss_fake::timeutil::fmt_date(pbl_toss_fake::timeutil::ny_days(
            srv.control().now_ms(),
        ));
        let cal = get(
            srv.addr(),
            &tok,
            &format!("/api/v1/market-calendar/US?date={ny}"),
        )
        .await;
        assert_eq!(
            cal.json["result"]["today"]["regularMarket"].is_null(),
            regular_null
        );
    }
    // Fixed clock 2026-11-05T17:00Z: regular session is 09:30-16:00 New York (EST) = 23:30 to 06:00 KST next day.
    let srv = start(Scenario::baseline_fixed(1_793_898_000_000)).await;
    let tok = token(srv.addr()).await;
    // 17:00Z is 02:00 KST on the 6th: without `date` the answer is about the Korean date (A22)
    let korean = get(srv.addr(), &tok, "/api/v1/market-calendar/US").await;
    assert_eq!(korean.json["result"]["today"]["date"], "2026-11-06");
    let cal = get(
        srv.addr(),
        &tok,
        "/api/v1/market-calendar/US?date=2026-11-05",
    )
    .await;
    let t = &cal.json["result"]["today"];
    assert_eq!(t["date"], "2026-11-05");
    assert_eq!(
        t["regularMarket"]["startTime"],
        "2026-11-05T23:30:00.000+09:00"
    );
    assert_eq!(
        t["regularMarket"]["endTime"],
        "2026-11-06T06:00:00.000+09:00"
    );
    assert_eq!(
        cal.json["result"]["previousBusinessDay"]["date"],
        "2026-11-04"
    );
    assert_eq!(cal.json["result"]["nextBusinessDay"]["date"], "2026-11-06");
}

#[tokio::test]
async fn f06_quote_time_modes() {
    let srv = start(f06_stale_quote(600)).await;
    let tok = token(srv.addr()).await;
    let p = get(srv.addr(), &tok, "/api/v1/prices?symbols=SPY,QQQ").await;
    let ts = |i: usize| {
        p.json["result"][i]["timestamp"]
            .as_str()
            .unwrap()
            .to_string()
    };
    assert_ne!(ts(0), ts(1));
    let srv = start(f06_quote_time_null()).await;
    let tok = token(srv.addr()).await;
    let p = get(srv.addr(), &tok, "/api/v1/prices?symbols=SPY").await;
    assert!(
        p.json["result"][0]["timestamp"].is_null()
            && p.json["result"][0]
                .as_object()
                .unwrap()
                .contains_key("timestamp")
    );
    let srv = start(f06_quote_time_absent()).await;
    let tok = token(srv.addr()).await;
    let p = get(srv.addr(), &tok, "/api/v1/prices?symbols=SPY").await;
    assert!(
        !p.json["result"][0]
            .as_object()
            .unwrap()
            .contains_key("timestamp")
    );
}

#[tokio::test]
async fn f07_holdings_change_between_reads() {
    let srv = start(Scenario::baseline()).await;
    let ctl = srv.control();
    let tok = token(srv.addr()).await;
    f07_stage(&ctl);
    let q = |o: &Out| {
        o.json["result"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["symbol"] == "SPY")
            .unwrap()["quantity"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let a = get(srv.addr(), &tok, "/api/v1/holdings").await;
    let b = get(srv.addr(), &tok, "/api/v1/holdings").await;
    assert_ne!(q(&a), q(&b));
}

#[tokio::test]
async fn f08_manual_partial_fill_and_close() {
    let srv = start(Scenario::baseline()).await;
    let (ctl, a) = (srv.control(), srv.addr());
    let tok = token(a).await;
    let id = f08_inject_leg(&ctl, "QQQ", "BUY", 5, "431.00");
    let open = get(a, &tok, "/api/v1/orders?status=OPEN").await;
    let o = &open.json["result"]["orders"][0];
    assert_eq!(
        (
            o["orderId"].as_str(),
            o["status"].as_str(),
            o["timeInForce"].as_str()
        ),
        (Some(id.as_str()), Some("PENDING"), Some("CLS"))
    );
    assert_eq!(
        open.keys("/result/orders/0"),
        [
            "canceledAt",
            "currency",
            "execution",
            "orderAmount",
            "orderId",
            "orderType",
            "orderedAt",
            "price",
            "quantity",
            "side",
            "status",
            "symbol",
            "timeInForce"
        ]
    );
    assert!(
        o.get("clientOrderId").is_none(),
        "A1 is false: no clientOrderId"
    );
    assert_eq!(
        open.keys("/result/orders/0/execution"),
        [
            "averageFilledPrice",
            "commission",
            "filledAmount",
            "filledAt",
            "filledQuantity",
            "settlementDate",
            "tax"
        ]
    );
    assert_eq!(o["execution"]["filledQuantity"], "0");
    assert!(o["execution"]["averageFilledPrice"].is_null());
    let sellable_before = get(a, &tok, "/api/v1/sellable-quantity?symbol=QQQ")
        .await
        .json["result"]["sellableQuantity"]
        .clone();
    f08_fill_and_close(&ctl, &id, 3, "431.00");
    assert!(
        get(a, &tok, "/api/v1/orders?status=OPEN").await.json["result"]["orders"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let closed = get(a, &tok, "/api/v1/orders?status=CLOSED").await;
    let o = &closed.json["result"]["orders"][0];
    assert_eq!(
        (
            o["status"].as_str(),
            o["execution"]["filledQuantity"].as_str(),
            o["execution"]["averageFilledPrice"].as_str()
        ),
        (Some("CANCELED"), Some("3"), Some("431"))
    );
    assert!(o["canceledAt"].is_string() && o["execution"]["filledAt"].is_string());
    assert_eq!(ctl.holding_qty("QQQ"), 8);
    assert_eq!(sellable_before, "5");
    let detail = get(a, &tok, &format!("/api/v1/orders/{id}")).await;
    assert_eq!(detail.json["result"]["orderId"], id.as_str());
    assert_eq!(
        get(a, &tok, "/api/v1/orders/NOPE").await.json["error"]["code"],
        "order-not-found"
    );
    // 1293 dollars left the cash; buy proceeds do not come back.
    assert_eq!(ctl.usd_buying_power(), "-293");
}

#[tokio::test]
async fn a6_sell_proceeds_follow_the_toggle() {
    for (reusable, expect) in [(false, "1000"), (true, "1950")] {
        let srv =
            start(Scenario::baseline().with_toggles(|t| t.a6_sell_proceeds_reusable = reusable))
                .await;
        let ctl = srv.control();
        let id = ctl.inject_manual_order("SPY", "SELL", 2, "500");
        ctl.fill_order(&id, 2, "475");
        assert_eq!(ctl.usd_buying_power(), expect);
        if !reusable {
            ctl.settle_pending();
            assert_eq!(ctl.usd_buying_power(), "1950");
        }
    }
}

#[tokio::test]
async fn f10_split_and_transfer_change_holdings_without_orders() {
    let srv = start(Scenario::baseline()).await;
    let ctl = srv.control();
    f10_stage(&ctl);
    assert_eq!((ctl.holding_qty("SPY"), ctl.holding_qty("QQQ")), (20, 8));
    let tok = token(srv.addr()).await;
    assert!(
        get(srv.addr(), &tok, "/api/v1/orders?status=OPEN")
            .await
            .json["result"]["orders"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(
        get(srv.addr(), &tok, "/api/v1/orders?status=CLOSED")
            .await
            .json["result"]["orders"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn f11_delay_and_paging() {
    let srv = start(f11_scenario(400)).await;
    let (ctl, a) = (srv.control(), srv.addr());
    let tok = token(a).await;
    // Move the fake clock forward so the staged orders are older than the list delay.
    f11_stage(&ctl, 46);
    let r = get(a, &tok, "/api/v1/orders?status=CLOSED&limit=100").await;
    assert!(
        r.json["result"]["orders"].as_array().unwrap().len() < 46,
        "recent orders are still hidden by the delay"
    );
    ctl.advance_clock_ms(60_000);
    let page1 = get(a, &tok, "/api/v1/orders?status=CLOSED").await;
    assert_eq!(page1.json["result"]["orders"].as_array().unwrap().len(), 20);
    assert_eq!(page1.json["result"]["hasNext"], true);
    let mut seen = std::collections::BTreeSet::new();
    let mut cursor = None::<String>;
    loop {
        let target = match &cursor {
            Some(c) => format!("/api/v1/orders?status=CLOSED&limit=20&cursor={c}"),
            None => "/api/v1/orders?status=CLOSED&limit=20".to_string(),
        };
        let p = get(a, &tok, &target).await;
        for o in p.json["result"]["orders"].as_array().unwrap() {
            assert!(
                seen.insert(o["orderId"].as_str().unwrap().to_string()),
                "no duplicates across pages"
            );
        }
        match p.json["result"]["nextCursor"].as_str() {
            Some(c) => cursor = Some(c.to_string()),
            None => break,
        }
    }
    assert_eq!(seen.len(), 46);
    assert_eq!(ctl.holding_qty("SPY"), 10);
    assert_eq!(
        get(a, &tok, "/api/v1/orders?status=CLOSED&limit=101")
            .await
            .status,
        400
    );
    let one_day = get(
        a,
        &tok,
        "/api/v1/orders?status=CLOSED&limit=100&from=2000-01-01&to=2000-01-02",
    )
    .await;
    assert!(
        one_day.json["result"]["orders"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn a10_manual_orders_can_be_hidden() {
    let srv =
        start(Scenario::baseline().with_toggles(|t| t.a10_manual_orders_listed = false)).await;
    let tok = token(srv.addr()).await;
    let id = srv.control().inject_manual_order("SPY", "BUY", 1, "500");
    assert!(
        get(srv.addr(), &tok, "/api/v1/orders?status=OPEN")
            .await
            .json["result"]["orders"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        get(srv.addr(), &tok, &format!("/api/v1/orders/{id}"))
            .await
            .status,
        404
    );
}

#[tokio::test]
async fn a1_toggle_adds_client_order_id() {
    let srv = start(Scenario::baseline().with_toggles(|t| t.a1_client_order_id = true)).await;
    let tok = token(srv.addr()).await;
    let mut o = OrderSpec::pending("SPY", "BUY", 1, "500", srv.control().now_ms());
    o.origin = Origin::Ours;
    o.client_order_id = Some("pbl1-FAKE".into());
    srv.control().inject_order(o);
    let r = get(srv.addr(), &tok, "/api/v1/orders?status=OPEN").await;
    assert_eq!(r.json["result"]["orders"][0]["clientOrderId"], "pbl1-FAKE");
}

#[tokio::test]
async fn f12_date_header_skew_and_absence() {
    let srv =
        start(Scenario::baseline_fixed(1_793_898_000_000).with_toggles(|t| t.date_skew_sec = 120))
            .await;
    let tok = token(srv.addr()).await;
    let r = get(srv.addr(), &tok, "/api/v1/accounts").await;
    assert_eq!(r.h("date"), Some("Thu, 05 Nov 2026 17:02:00 GMT"));
    srv.control().set_toggles(|t| t.a17_date_header = false);
    assert!(
        get(srv.addr(), &tok, "/api/v1/accounts")
            .await
            .h("date")
            .is_none()
    );
}

#[tokio::test]
async fn f13_unknown_code_is_a_plain_4xx() {
    let srv = start(f13_unknown_code(None)).await;
    let tok = token(srv.addr()).await;
    let r = get(srv.addr(), &tok, "/api/v1/buying-power?currency=USD").await;
    assert_eq!(
        (r.status, r.json["error"]["code"].as_str()),
        (422, Some("fake-unlisted-code"))
    );
    assert_eq!(
        get(srv.addr(), &tok, "/api/v1/commissions").await.status,
        200
    );
}

#[tokio::test]
async fn f26_world_has_orders_before_the_first_read() {
    let srv = start(f26_scenario(F26Variant::Both, Clock::Real)).await;
    let tok = token(srv.addr()).await;
    let open = get(srv.addr(), &tok, "/api/v1/orders?status=OPEN").await;
    assert_eq!(
        open.json["result"]["orders"][0]["orderId"],
        "FAKE-ORD-F26-OPEN"
    );
    let closed = get(srv.addr(), &tok, "/api/v1/orders?status=CLOSED").await;
    assert_eq!(
        closed.json["result"]["orders"][0]["orderId"],
        "FAKE-ORD-F26-TODAY"
    );
    let srv = start(f26_first_orders_read_429(
        F26Variant::OpenOrder,
        1,
        Clock::Real,
    ))
    .await;
    let tok = token(srv.addr()).await;
    assert_eq!(
        get(srv.addr(), &tok, "/api/v1/orders?status=OPEN")
            .await
            .status,
        429
    );
    assert_eq!(
        get(srv.addr(), &tok, "/api/v1/orders?status=OPEN")
            .await
            .json["result"]["orders"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn f27_vanishing_and_shrinking() {
    let srv = start(Scenario::baseline()).await;
    let (ctl, a) = (srv.control(), srv.addr());
    let tok = token(a).await;
    let id = f08_inject_leg(&ctl, "SPY", "BUY", 5, "500");
    ctl.fill_order(&id, 4, "500");
    assert!(f27_fill_shrinks(&ctl, &id, 2, "500"));
    assert_eq!(ctl.holding_qty("SPY"), 12);
    let o = get(a, &tok, "/api/v1/orders?status=OPEN").await;
    assert_eq!(
        o.json["result"]["orders"][0]["execution"]["filledQuantity"],
        "2"
    );
    assert!(f27_order_vanishes(&ctl, &id));
    assert!(
        get(a, &tok, "/api/v1/orders?status=OPEN").await.json["result"]["orders"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        get(a, &tok, &format!("/api/v1/orders/{id}")).await.status,
        404
    );
}

#[tokio::test]
async fn drop_fault_and_request_log() {
    let srv = start(
        Scenario::baseline().with_fault(
            Fault::drop_connection()
                .on_path("/api/v1/commissions")
                .times(1),
        ),
    )
    .await;
    let tok = token(srv.addr()).await;
    let acct = FAKE_ACCOUNT_SEQ.to_string();
    let auth = format!("Bearer {tok}");
    let r = http(
        srv.addr(),
        "GET",
        "/api/v1/commissions",
        &[("authorization", &auth), ("x-tossinvest-account", &acct)],
        "",
    )
    .await;
    assert!(r.is_none(), "connection closed with no reply");
    assert_eq!(
        get(srv.addr(), &tok, "/api/v1/commissions").await.status,
        200
    );
    let log = srv.control().requests_to("/api/v1/commissions");
    assert_eq!((log.len(), log[0].dropped, log[1].status), (2, true, 200));
    assert_eq!(
        srv.control().counts().by_route["GET /api/v1/commissions"],
        2
    );
}

#[tokio::test]
async fn enforced_rate_limit_returns_429() {
    let srv = start(Scenario::baseline().with_toggles(|t| t.enforce_rate_limits = true)).await;
    let tok = token(srv.addr()).await;
    assert_eq!(get(srv.addr(), &tok, "/api/v1/accounts").await.status, 200); // ACCOUNT allows 1 per second
    let r = get(srv.addr(), &tok, "/api/v1/accounts").await;
    assert_eq!((r.status, r.h("retry-after")), (429, Some("1")));
}

#[tokio::test]
async fn canaries_list_covers_credentials_and_tokens() {
    let srv = start(Scenario::baseline()).await;
    let tok = token(srv.addr()).await;
    let c = srv.control().canaries();
    for needle in [
        FAKE_CLIENT_ID,
        FAKE_CLIENT_SECRET,
        FAKE_ACCOUNT_NO,
        tok.as_str(),
    ] {
        assert!(c.iter().any(|x| x == needle), "{needle}");
    }
}

#[tokio::test]
async fn closed_orders_stay_closed_and_cash_follows_filled_amount() {
    let srv = start(Scenario::baseline()).await;
    let (ctl, a) = (srv.control(), srv.addr());
    let tok = token(a).await;
    let id = f08_inject_leg(&ctl, "SPY", "BUY", 5, "500");
    ctl.fill_order(&id, 3, "100");
    ctl.fill_order(&id, 5, "102"); // cumulative average now 102: 510 moved in total
    assert_eq!(ctl.usd_buying_power(), "490");
    ctl.close_order(&id);
    ctl.fill_order(&id, 4, "102");
    let o = ctl.order(&id).unwrap();
    assert!(!o.is_open(), "a closed order never reopens");
    assert!(
        get(a, &tok, "/api/v1/orders?status=OPEN&limit=500&cursor=junk")
            .await
            .json["result"]["orders"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn post_like_writes_under_orders_are_counted() {
    let srv = start(Scenario::baseline()).await;
    let _ = http(srv.addr(), "DELETE", "/api/v1/orders/x", &[], "").await;
    let _ = http(srv.addr(), "POST", "/api/v1/orders/", &[], "").await;
    assert_eq!(srv.control().post_order_count(), 2);
}

#[tokio::test]
async fn unencoded_plus_in_before_works() {
    let srv = start(Scenario::baseline()).await;
    let tok = token(srv.addr()).await;
    let c = get(
        srv.addr(),
        &tok,
        "/api/v1/candles?symbol=SPY&interval=1d&count=5",
    )
    .await;
    let next = c.json["result"]["nextBefore"].as_str().unwrap();
    let c2 = get(
        srv.addr(),
        &tok,
        &format!("/api/v1/candles?symbol=SPY&interval=1d&before={next}"),
    )
    .await;
    assert_eq!(c2.status, 200);
}

#[tokio::test]
async fn f26_today_order_fills_after_it_was_placed() {
    let sc = f26_scenario(
        F26Variant::TodayOrder,
        pbl_toss_fake::Clock::Fixed(1_800_000_000_000),
    );
    let today = sc
        .orders
        .iter()
        .find(|o| o.order_id == "FAKE-ORD-F26-TODAY")
        .unwrap();
    let filled = today.filled_at_ms.unwrap();
    assert!(
        filled >= today.ordered_at_ms,
        "filled_at_ms {filled} < ordered_at_ms {}",
        today.ordered_at_ms
    );
}

#[tokio::test]
async fn order_info_peak_headers_match_enforced_limit() {
    // 2026-11-05 00:05:00Z = 09:05:00 KST (inside the 09:00-09:10 peak window).
    let mut sc = Scenario::baseline_fixed(1_793_837_100_000);
    sc.toggles.enforce_rate_limits = true;
    let srv = start(sc).await;
    let tok = token(srv.addr()).await;
    let r1 = get(srv.addr(), &tok, "/api/v1/buying-power?currency=USD").await;
    assert_eq!(r1.status, 200);
    assert_eq!(r1.h("x-ratelimit-limit"), Some("3"));
    assert_eq!(r1.h("x-ratelimit-remaining"), Some("2"));
}
