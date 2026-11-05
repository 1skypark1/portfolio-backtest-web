mod common;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use common::*;
use pbl_toss::*;

const ACCT: AccountSeq = AccountSeq(7);

fn ok(body: &str) -> Resp {
    Resp::json(200, body)
}

/// Routes by path; token endpoint always succeeds with a long-lived token.
fn router(routes: impl Fn(&Req) -> Option<Resp> + Send + Sync + 'static) -> Stub {
    Stub::start(move |r| {
        if r.target.starts_with("/oauth2/token") {
            return ok(&token_body(86400));
        }
        routes(r).unwrap_or_else(|| {
            Resp::json(
                404,
                r#"{"error":{"requestId":"x","code":"order-not-found","message":""}}"#,
            )
        })
    })
}

#[test]
fn token_request_is_one_form_post_and_reads_need_it() {
    let stub = router(|r| {
        r.target
            .starts_with("/api/v1/accounts")
            .then(|| ok(r#"{"result":[]}"#))
    });
    let (c, _clk) = client(&stub, "tok1");
    // Before authenticating: no network call, typed error.
    let err = c.accounts().unwrap_err();
    assert_eq!(err.class(), ErrorClass::TokenUnavailable);
    assert_eq!(stub.requests().len(), 0);

    c.authenticate().unwrap();
    assert_eq!(c.token_issue_count(), 1);
    let reqs = stub.requests();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].method, "POST");
    assert_eq!(reqs[0].target, "/oauth2/token");
    assert_eq!(
        reqs[0].headers["content-type"],
        "application/x-www-form-urlencoded"
    );
    for want in [
        "grant_type=client_credentials",
        &format!("client_id={FAKE_CLIENT_ID}"),
        &format!("client_secret={FAKE_CLIENT_SECRET}"),
    ] {
        assert!(
            reqs[0].body.split('&').any(|p| p == want),
            "{} missing {want}",
            reqs[0].body
        );
    }
    // Secrets never go in the URL.
    assert!(!reqs[0].target.contains("secret"));

    c.accounts().unwrap();
    let reqs = stub.requests();
    assert_eq!(
        reqs[1].headers["authorization"],
        format!("Bearer {FAKE_TOKEN}")
    );
    assert_eq!(stub.count("POST", ""), 1);
}

#[test]
fn authenticate_twice_does_not_reissue() {
    let stub = router(|_| None);
    let (c, _clk) = client(&stub, "tok2");
    c.authenticate().unwrap();
    c.authenticate().unwrap();
    assert_eq!(stub.count("POST", "/oauth2/token"), 1);
}

#[test]
fn bad_token_responses_are_errors_and_leave_no_token() {
    for body in [
        r#"{"access_token":"t","token_type":"Bearer"}"#,
        r#"{"access_token":"t","token_type":"Bearer","expires_in":0}"#,
        r#"{"access_token":"","token_type":"Bearer","expires_in":10}"#,
        "not json",
    ] {
        let b = body.to_string();
        let stub = Stub::start(move |_| Resp::json(200, &b));
        let (c, _clk) = client(&stub, "tokbad");
        assert!(c.authenticate().is_err(), "{body}");
        assert_eq!(
            c.accounts().unwrap_err().class(),
            ErrorClass::TokenUnavailable
        );
    }
}

#[test]
fn token_endpoint_errors_are_classified_and_not_retried() {
    let stub = Stub::start(|_| {
        Resp::json(
            401,
            r#"{"error":"invalid_client","error_description":"bad"}"#,
        )
    });
    let (c, _clk) = client(&stub, "tok401");
    let e = c.authenticate().unwrap_err();
    assert_eq!(e.class(), ErrorClass::AuthInvalid);
    assert_eq!(stub.count("POST", "/oauth2/token"), 1);
    // A second explicit authenticate is a deliberate caller action; but the client itself never loops.
    assert_eq!(stub.requests().len(), 1);

    let stub = Stub::start(|_| Resp::json(403, r#"{"error":"access_denied"}"#));
    let (c, _clk) = client(&stub, "tok403");
    assert_eq!(
        c.authenticate().unwrap_err().class(),
        ErrorClass::IpNotAllowed
    );
}

#[test]
fn proactive_refresh_before_expiry_and_failure_does_not_loop() {
    let issued = Arc::new(AtomicUsize::new(0));
    let i2 = issued.clone();
    let stub = Stub::start(move |r| {
        if r.target.starts_with("/oauth2/token") {
            let n = i2.fetch_add(1, Ordering::SeqCst);
            if n == 0 {
                ok(&token_body(1000))
            } else {
                Resp::json(
                    500,
                    r#"{"error":{"requestId":"r","code":"internal-error","message":""}}"#,
                )
            }
        } else {
            ok(r#"{"result":[]}"#)
        }
    });
    let (c, clk) = client(&stub, "refresh");
    c.authenticate().unwrap();
    // Well before the refresh point: no new POST.
    clk.advance(Duration::from_secs(100));
    c.accounts().unwrap();
    assert_eq!(issued.load(Ordering::SeqCst), 1);
    // Past (expires_in - margin): one refresh attempt, which fails, but the old token is still valid, so the read succeeds.
    clk.advance(Duration::from_secs(800));
    c.accounts().unwrap();
    assert_eq!(issued.load(Ordering::SeqCst), 2);
    // Immediately again: no second attempt (min interval).
    for _ in 0..5 {
        clk.advance(Duration::from_millis(500));
        c.accounts().unwrap();
    }
    assert_eq!(issued.load(Ordering::SeqCst), 2);
    // After the min interval: exactly one more attempt.
    clk.advance(Duration::from_secs(70));
    c.accounts().unwrap();
    assert_eq!(issued.load(Ordering::SeqCst), 3);
}

#[test]
fn nothing_is_issued_automatically_after_expiry() {
    let issued = Arc::new(AtomicUsize::new(0));
    let i2 = issued.clone();
    let stub = Stub::start(move |r| {
        if r.target.starts_with("/oauth2/token") {
            match i2.fetch_add(1, Ordering::SeqCst) {
                0 => ok(&token_body(100)),
                1 => Resp::json(500, "{}"),
                _ => ok(&token_body(100)),
            }
        } else {
            ok(r#"{"result":[]}"#)
        }
    });
    let (c, clk) = client(&stub, "expired");
    c.authenticate().unwrap();
    clk.advance(Duration::from_secs(200));
    // Expired: reads fail locally, no POST (section 8.2: only a refresh *before* expiry is automatic).
    for _ in 0..5 {
        assert_eq!(
            c.accounts().unwrap_err().class(),
            ErrorClass::TokenUnavailable
        );
    }
    assert_eq!(issued.load(Ordering::SeqCst), 1);
    assert_eq!(stub.count("GET", ""), 0);
    // The gateway decides: explicit authenticate. A failure is remembered, so a caller loop cannot hammer the endpoint.
    assert!(c.authenticate().is_err());
    for _ in 0..5 {
        assert!(c.authenticate().is_err());
    }
    assert_eq!(issued.load(Ordering::SeqCst), 2);
    clk.advance(Duration::from_secs(61));
    c.authenticate().unwrap();
    assert_eq!(issued.load(Ordering::SeqCst), 3);
    c.accounts().unwrap();
}

#[test]
fn machine_sleep_counts_towards_token_expiry() {
    let stub = router(|r| {
        r.target
            .starts_with("/api/v1/accounts")
            .then(|| ok(r#"{"result":[]}"#))
    });
    let (c, clk) = client(&stub, "suspend");
    c.authenticate().unwrap(); // 86400 s
    clk.suspend(Duration::from_secs(90_000)); // the monotonic clock did not move
    assert_eq!(
        c.accounts().unwrap_err().class(),
        ErrorClass::TokenUnavailable
    );
    assert_eq!(
        stub.count("GET", ""),
        0,
        "an expired token must not be sent"
    );
    assert!(!c.auth_latched());
}

#[test]
fn a_401_from_a_refresh_race_retries_with_the_new_token_and_does_not_latch() {
    let issued = Arc::new(AtomicUsize::new(0));
    let i2 = issued.clone();
    let stub = Stub::start(move |r| {
        if r.target.starts_with("/oauth2/token") {
            let n = i2.fetch_add(1, Ordering::SeqCst);
            return ok(&format!(
                r#"{{"access_token":"tok-{n}","token_type":"Bearer","expires_in":1000}}"#
            ));
        }
        let auth = r.headers["authorization"].clone();
        if r.target.starts_with("/api/v1/prices") && auth == "Bearer tok-0" {
            // Slow response; by the time it ends, tok-0 has been replaced.
            std::thread::sleep(Duration::from_millis(400));
            return Resp::json(
                401,
                r#"{"error":{"requestId":"q","code":"invalid-token","message":""}}"#,
            );
        }
        if auth == "Bearer tok-1" {
            if r.target.starts_with("/api/v1/holdings") {
                ok(r#"{"result":{"items":[]}}"#)
            } else {
                ok(r#"{"result":[]}"#)
            }
        } else {
            Resp::json(
                401,
                r#"{"error":{"requestId":"q","code":"invalid-token","message":""}}"#,
            )
        }
    });
    let (c, clk) = client(&stub, "race");
    let c = Arc::new(c);
    c.authenticate().unwrap();
    let c2 = c.clone();
    let slow = std::thread::spawn(move || c2.prices(&["VOO"]).map(|r| r.value.len()));
    std::thread::sleep(Duration::from_millis(100));
    clk.advance(Duration::from_secs(800)); // past refresh_at
    c.holdings(ACCT, None).unwrap();
    let r = slow.join().unwrap();
    assert!(r.is_ok(), "{r:?}");
    assert!(!c.auth_latched());
    assert_eq!(issued.load(Ordering::SeqCst), 2);
}

#[test]
fn unreadable_error_bodies_still_latch_and_penalize() {
    // Not valid UTF-8.
    let stub = router(|r| {
        r.target
            .starts_with("/api/v1/accounts")
            .then(|| Resp::raw(401, &[0xff, 0xfe, 0xfd]))
    });
    let (c, _clk) = client(&stub, "badbody");
    c.authenticate().unwrap();
    assert_eq!(c.accounts().unwrap_err().class(), ErrorClass::AuthInvalid);
    assert!(c.auth_latched());

    let stub = router(|r| {
        r.target
            .starts_with("/api/v1/accounts")
            .then(|| Resp::raw(429, &[0xff, 0xfe]).with_header("Retry-After", "3"))
    });
    let (c, clk) = client(&stub, "badbody429");
    c.authenticate().unwrap();
    assert_eq!(c.accounts().unwrap_err().class(), ErrorClass::RateLimited);
    let _ = c.accounts();
    assert!(clk.slept() >= Duration::from_secs(3));
}

#[test]
fn reissue_only_recovers_a_token_latch() {
    let stub = router(|r| {
        r.target.starts_with("/api/v1/accounts").then(|| {
            Resp::json(
                403,
                r#"{"error":{"requestId":"q","code":"ip-not-allowed","message":""}}"#,
            )
        })
    });
    let (c, _clk) = client(&stub, "reissue_ip");
    c.authenticate().unwrap();
    // Not latched: no-op, no new token.
    c.reissue_after_auth_invalid(SingleIssuerConfirmed::owner_confirmed())
        .unwrap();
    assert_eq!(stub.count("POST", "/oauth2/token"), 1);
    // IP latch: a new token does not help, so none is issued.
    let _ = c.accounts();
    let e = c
        .reissue_after_auth_invalid(SingleIssuerConfirmed::owner_confirmed())
        .unwrap_err();
    assert_eq!(e.class(), ErrorClass::IpNotAllowed);
    assert_eq!(stub.count("POST", "/oauth2/token"), 1);
}

#[test]
fn a_401_on_a_read_latches_and_never_reissues_by_itself() {
    let stub = router(|r| {
        r.target.starts_with("/api/v1/accounts").then(|| {
            Resp::json(
                401,
                r#"{"error":{"requestId":"q","code":"token-revoked","message":"m"}}"#,
            )
        })
    });
    let (c, _clk) = client(&stub, "latch");
    c.authenticate().unwrap();
    let e = c.accounts().unwrap_err();
    assert_eq!(e.class(), ErrorClass::AuthInvalid);
    assert_eq!(e.code(), Some("token-revoked"));
    // Latched: further reads fail locally with the same class and no traffic.
    let before = stub.requests().len();
    for _ in 0..3 {
        assert_eq!(
            c.holdings(ACCT, None).unwrap_err().class(),
            ErrorClass::AuthInvalid
        );
    }
    assert_eq!(stub.requests().len(), before);
    assert_eq!(c.token_issue_count(), 1);
    assert_eq!(stub.count("POST", "/oauth2/token"), 1);
    assert!(c.auth_latched());
    // Owner-confirmed H5 reissue: exactly one new POST, clears the latch.
    c.reissue_after_auth_invalid(SingleIssuerConfirmed::owner_confirmed())
        .unwrap();
    assert_eq!(stub.count("POST", "/oauth2/token"), 2);
    assert!(!c.auth_latched());
}

#[test]
fn ip_not_allowed_also_latches() {
    let stub = router(|r| {
        r.target.starts_with("/api/v1/accounts").then(|| {
            Resp::json(
                403,
                r#"{"error":{"requestId":"q","code":"ip-not-allowed","message":""}}"#,
            )
        })
    });
    let (c, _clk) = client(&stub, "ipl");
    c.authenticate().unwrap();
    assert_eq!(c.accounts().unwrap_err().class(), ErrorClass::IpNotAllowed);
    let n = stub.requests().len();
    assert_eq!(c.accounts().unwrap_err().class(), ErrorClass::IpNotAllowed);
    assert_eq!(stub.requests().len(), n);
}

#[test]
fn reads_parse_with_unknown_enums_nulls_and_extra_fields() {
    let stub = router(|r| {
        let t = r.target.as_str();
        if t.starts_with("/api/v1/accounts") {
            Some(ok(
                r#"{"result":[{"accountNo":"123-45-678901","accountSeq":7,"accountType":"BRAND_NEW_TYPE","extra":1}]}"#,
            ))
        } else if t.starts_with("/api/v1/holdings") {
            Some(ok(
                r#"{"result":{"totalPurchaseAmount":{"krw":"0","usd":"100.5"},"marketValue":{"amount":{"krw":"0","usd":null},"amountAfterCost":{"krw":"0","usd":null}},
              "items":[{"symbol":"VOO","name":"Vanguard","marketCountry":"MARS","currency":"USD","quantity":"3","lastPrice":"500.10","averagePurchasePrice":"480",
              "marketValue":{"purchaseAmount":"1440","amount":"1500.3","amountAfterCost":"1499"},"profitLoss":{"amount":"60.3","amountAfterCost":"59","rate":"0.04","rateAfterCost":"0.039"},
              "dailyProfitLoss":{"amount":"1","rate":"0.001"},"cost":{"commission":"0.2","tax":null},"futureField":{"a":1}}]}}"#,
            ))
        } else if t.starts_with("/api/v1/orders/") {
            Some(ok(
                r#"{"result":{"orderId":"O-1","symbol":"VOO","side":"BUY","orderType":"LIMIT","timeInForce":"CLS","status":"PARTIAL_FILLED","price":"500.00","quantity":"3","orderAmount":null,"currency":"USD","orderedAt":"2026-11-05T22:00:00+09:00","canceledAt":null,
              "execution":{"filledQuantity":"1","averageFilledPrice":"499.9","filledAmount":"499.9","commission":null,"tax":null,"filledAt":null,"settlementDate":null}}}"#,
            ))
        } else if t.starts_with("/api/v1/orders") {
            Some(ok(
                r#"{"result":{"orders":[{"orderId":"O-2","symbol":"QQQ","side":"SIDEWAYS","orderType":"STOP","timeInForce":"GTC","status":"NEWSTATE","price":null,"quantity":"1","orderAmount":null,"currency":"EUR","orderedAt":"2026-11-05T22:00:00+09:00","canceledAt":null,
              "execution":{"filledQuantity":"0","averageFilledPrice":null,"filledAmount":null,"commission":null,"tax":null,"filledAt":null,"settlementDate":null}}],"nextCursor":null,"hasNext":false}}"#,
            ))
        } else if t.starts_with("/api/v1/buying-power") {
            Some(ok(
                r#"{"result":{"currency":"USD","cashBuyingPower":"1234.56"}}"#,
            ))
        } else if t.starts_with("/api/v1/sellable-quantity") {
            Some(ok(r#"{"result":{"sellableQuantity":"3"}}"#))
        } else if t.starts_with("/api/v1/commissions") {
            Some(ok(
                r#"{"result":[{"marketCountry":"US","commissionRate":"0.001","startDate":null,"endDate":null}]}"#,
            ))
        } else if t.starts_with("/api/v1/transactions") {
            Some(ok(
                r#"{"result":{"transactions":[{"transactionType":"DIVIDEND","marketCountry":"US","currency":"USD","symbol":null,"assetClass":null,"isinCode":null,"quantity":null,"filledPrice":null,"amount":"1.2","commission":"0","tax":"0.1","netAmount":"1.1","exchangeRate":null,"settlementDate":"2026-11-04","settled":true,"transactionTime":null,"isCancellation":false}],"nextCursor":"c2","hasNext":true}}"#,
            ))
        } else if t.starts_with("/api/v1/prices") {
            Some(ok(
                r#"{"result":[{"symbol":"VOO","timestamp":null,"lastPrice":"500.1","currency":"USD"}]}"#,
            ))
        } else if t.starts_with("/api/v1/candles") {
            Some(ok(
                r#"{"result":{"candles":[{"timestamp":"2026-11-04T00:00:00+09:00","openPrice":"1","highPrice":"2","lowPrice":"0.5","closePrice":"1.5","volume":"100","currency":"USD"}],"nextBefore":null}}"#,
            ))
        } else if t.starts_with("/api/v1/exchange-rate") {
            Some(ok(
                r#"{"result":{"baseCurrency":"USD","quoteCurrency":"KRW","rate":"1400.5","midRate":"1399","basisPoint":"10","rateChangeType":"SIDEWAYS","validFrom":"2026-11-05T10:00:00+09:00","validUntil":"2026-11-05T10:01:00+09:00"}}"#,
            ))
        } else if t.starts_with("/api/v1/market-calendar/US") {
            let day = r#"{"date":"2026-11-05","dayMarket":null,"preMarket":{"startTime":"a","endTime":"b"},"regularMarket":{"startTime":"2026-11-05T23:30:00+09:00","endTime":"2026-11-06T06:00:00+09:00"},"afterMarket":null}"#;
            Some(ok(&format!(
                r#"{{"result":{{"today":{day},"previousBusinessDay":{day},"nextBusinessDay":{day}}}}}"#
            )))
        } else if t.starts_with("/api/v1/stocks") {
            Some(ok(
                r#"{"result":[{"symbol":"VOO","market":"MOON","securityType":"ETF","status":"ACTIVE","currency":"USD","leverageFactor":null,"name":"x"}]}"#,
            ))
        } else {
            None
        }
    });
    let (c, _clk) = client(&stub, "parse");
    c.authenticate().unwrap();

    let a = c.accounts().unwrap().value;
    assert_eq!(a[0].account_seq, ACCT);
    assert_eq!(
        a[0].account_type,
        AccountType::Other("BRAND_NEW_TYPE".into())
    );
    // Account numbers are redacted in Debug.
    assert!(!format!("{:?}", a[0]).contains("123-45-678901"));
    assert_eq!(a[0].account_no.expose(), "123-45-678901");

    let h = c.holdings(ACCT, None).unwrap().value;
    assert_eq!(h.items[0].symbol, "VOO");
    assert_eq!(
        h.items[0].market_country,
        MarketCountry::Other("MARS".into())
    );
    assert_eq!(h.items[0].cost.tax, None);
    assert_eq!(h.items[0].quantity, "3");
    assert_eq!(
        h.total_purchase_amount.as_ref().unwrap().usd.as_deref(),
        Some("100.5")
    );

    let o = c.order(ACCT, "O-1").unwrap().value;
    assert_eq!(o.status, OrderStatus::PartialFilled);
    assert_eq!(o.execution.as_ref().unwrap().filled_quantity, "1");
    assert_eq!(o.execution.as_ref().unwrap().filled_at, None);

    let page = c.orders(ACCT, &OrdersQuery::open()).unwrap().value;
    assert_eq!(page.orders[0].side, Side::Other("SIDEWAYS".into()));
    assert_eq!(page.orders[0].order_type, OrderType::Other("STOP".into()));
    assert_eq!(
        page.orders[0].time_in_force,
        TimeInForce::Other("GTC".into())
    );
    assert_eq!(page.orders[0].status, OrderStatus::Other("NEWSTATE".into()));
    assert_eq!(page.orders[0].currency, Currency::Other("EUR".into()));
    assert!(!page.has_next);

    assert_eq!(
        c.buying_power(ACCT, "USD").unwrap().value.cash_buying_power,
        "1234.56"
    );
    assert_eq!(
        c.sellable_quantity(ACCT, "VOO")
            .unwrap()
            .value
            .sellable_quantity,
        "3"
    );
    assert_eq!(
        c.commissions(ACCT).unwrap().value[0].commission_rate,
        "0.001"
    );
    let t = c
        .transactions(ACCT, &TransactionsQuery::default())
        .unwrap()
        .value;
    assert!(t.has_next);
    assert_eq!(t.next_cursor.as_deref(), Some("c2"));
    assert_eq!(t.transactions[0].symbol, None);
    let p = c.prices(&["VOO", "QQQ"]).unwrap().value;
    assert_eq!(p[0].timestamp, None);
    let cd = c.candles(&CandlesQuery::daily("VOO")).unwrap().value;
    assert_eq!(cd.candles[0].close_price, "1.5");
    let fx = c.exchange_rate("USD", "KRW", None).unwrap().value;
    assert_eq!(
        fx.rate_change_type,
        RateChangeType::Other("SIDEWAYS".into())
    );
    let cal = c.market_calendar_us(None).unwrap().value;
    assert!(cal.today.regular_market.is_some() && cal.today.day_market.is_none());
    let s = c.stocks(&["VOO"]).unwrap().value;
    assert_eq!(s[0].market, "MOON");

    // Wire format checks.
    let reqs = stub.requests();
    let find = |p: &str| {
        reqs.iter()
            .find(|r| r.target.starts_with(p))
            .unwrap()
            .clone()
    };
    assert_eq!(
        find("/api/v1/holdings").headers["x-tossinvest-account"],
        "7"
    );
    assert!(
        !find("/api/v1/accounts")
            .headers
            .contains_key("x-tossinvest-account")
    );
    assert!(
        !find("/api/v1/prices")
            .headers
            .contains_key("x-tossinvest-account")
    );
    assert_eq!(
        find("/api/v1/prices").target,
        "/api/v1/prices?symbols=VOO%2CQQQ"
    );
    assert_eq!(find("/api/v1/orders?").target, "/api/v1/orders?status=OPEN");
    assert_eq!(find("/api/v1/orders/").target, "/api/v1/orders/O-1");
    assert_eq!(
        find("/api/v1/buying-power").target,
        "/api/v1/buying-power?currency=USD"
    );
    assert!(
        find("/api/v1/candles").target.contains("symbol=VOO")
            && find("/api/v1/candles").target.contains("interval=1d")
    );
    assert!(find("/api/v1/candles").target.contains("adjusted=false"));
    // Every non-token request is a GET: the client has no write path other than the token POST.
    assert!(
        reqs.iter()
            .all(|r| r.method == "GET" || r.target == "/oauth2/token")
    );
}

#[test]
fn path_and_query_values_are_percent_encoded() {
    let stub = router(|_| {
        Some(ok(
            r#"{"result":{"orders":[],"nextCursor":null,"hasNext":false}}"#,
        ))
    });
    let (c, _clk) = client(&stub, "enc");
    c.authenticate().unwrap();
    let mut q = OrdersQuery::closed();
    q.cursor = Some("a b&c=d/é".into());
    q.symbol = Some("A#B".into());
    c.orders(ACCT, &q).unwrap();
    let t = stub.requests().last().unwrap().target.clone();
    assert!(t.contains("cursor=a%20b%26c%3Dd%2F%C3%A9"), "{t}");
    assert!(t.contains("symbol=A%23B"), "{t}");
    let _ = c.order(ACCT, "../../oauth2/token?x=1");
    let t = stub.requests().last().unwrap().target.clone();
    assert!(
        t.starts_with("/api/v1/orders/..%2F..%2Foauth2%2Ftoken%3Fx%3D1"),
        "{t}"
    );
}

#[test]
fn response_meta_carries_request_id_date_and_rate_headers() {
    let stub = router(|_| {
        Some(
            ok(r#"{"result":[]}"#)
                .with_header("X-Request-Id", "req-9")
                .with_header("Date", "Thu, 05 Nov 2026 13:00:00 GMT")
                .with_header("X-RateLimit-Limit", "1")
                .with_header("X-RateLimit-Remaining", "0")
                .with_header("X-RateLimit-Reset", "1"),
        )
    });
    let (c, _clk) = client(&stub, "meta");
    c.authenticate().unwrap();
    let m = c.accounts().unwrap().meta;
    assert_eq!(m.request_id.as_deref(), Some("req-9"));
    assert_eq!(m.date.as_deref(), Some("Thu, 05 Nov 2026 13:00:00 GMT"));
    assert_eq!(m.rate_limit_limit.as_deref(), Some("1"));
    assert_eq!(m.rate_limit_remaining.as_deref(), Some("0"));
    assert_eq!(m.rate_limit_reset.as_deref(), Some("1"));
}

#[test]
fn http_429_penalizes_the_group_and_is_not_retried() {
    let stub = router(|r| {
        r.target.starts_with("/api/v1/accounts").then(|| {
            Resp::json(
                429,
                r#"{"error":{"requestId":"z","code":"rate-limit-exceeded","message":""}}"#,
            )
            .with_header("Retry-After", "2")
        })
    });
    let (c, clk) = client(&stub, "r429");
    c.authenticate().unwrap();
    let e = c.accounts().unwrap_err();
    assert_eq!(e.class(), ErrorClass::RateLimited);
    assert_eq!(e.retry_after(), Some(Duration::from_secs(2)));
    assert_eq!(stub.count("GET", "/api/v1/accounts"), 1); // no automatic retry
    // The next call to that group waits out Retry-After (manual clock: slept, not real time).
    let _ = c.accounts();
    assert!(clk.slept() >= Duration::from_secs(2), "{:?}", clk.slept());
    // Other groups unaffected.
    let before = clk.slept();
    let _ = c.prices(&["VOO"]);
    assert_eq!(clk.slept(), before);
}

#[test]
fn client_side_limit_spaces_calls_per_group() {
    let stub = router(|r| {
        r.target
            .starts_with("/api/v1/accounts")
            .then(|| ok(r#"{"result":[]}"#))
    });
    let (c, clk) = client(&stub, "lim");
    c.authenticate().unwrap();
    c.accounts().unwrap();
    assert_eq!(clk.slept(), Duration::ZERO);
    c.accounts().unwrap(); // ACCOUNT is 1/s
    assert!(clk.slept() >= Duration::from_secs(1));
}

#[test]
fn error_classes_through_the_client() {
    let cases: &[(u16, &str, ErrorClass)] = &[
        (404, "order-not-found", ErrorClass::NotFound),
        (500, "maintenance", ErrorClass::Maintenance),
        (400, "account-header-required", ErrorClass::BadRequest),
        (422, "x", ErrorClass::Unprocessable),
    ];
    for (status, code, class) in cases {
        let (s, cd) = (*status, code.to_string());
        let stub = router(move |_| {
            Some(Resp::json(
                s,
                &format!(r#"{{"error":{{"requestId":"q1","code":"{cd}","message":"m"}}}}"#),
            ))
        });
        let (c, _clk) = client(&stub, "errs");
        c.authenticate().unwrap();
        let e = c.order(ACCT, "O").unwrap_err();
        assert_eq!(e.class(), *class);
        assert_eq!(e.request_id(), Some("q1"));
        assert!(!c.auth_latched());
    }
}

#[test]
fn redirects_are_not_followed() {
    let stub = router(|r| {
        r.target.starts_with("/api/v1/accounts").then(|| Resp {
            status: 302,
            headers: vec![("Location".into(), "http://127.0.0.1:1/steal".into())],
            body: String::new(),
            raw: None,
        })
    });
    let (c, _clk) = client(&stub, "redir");
    c.authenticate().unwrap();
    let e = c.accounts().unwrap_err();
    assert_eq!(e.class(), ErrorClass::Unclassified);
    assert_eq!(stub.count("GET", "/api/v1/accounts"), 1);
}

#[test]
fn malformed_success_body_is_a_decode_error() {
    for body in ["not json", r#"{"result":"nope"}"#, r#"{"nothing":1}"#, ""] {
        let b = body.to_string();
        let stub = router(move |_| Some(Resp::json(200, &b)));
        let (c, _clk) = client(&stub, "dec");
        c.authenticate().unwrap();
        let e = c.buying_power(ACCT, "USD").unwrap_err();
        assert_eq!(e.class(), ErrorClass::Decode, "{body}");
    }
}

#[test]
fn transport_failures_are_typed_and_leak_nothing() {
    // Nothing listens on this port.
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    drop(l);
    let clock = Arc::new(ManualClock::new());
    let cfg = Config::new(
        &format!("http://127.0.0.1:{port}"),
        HostPolicy::loopback_http_for_tests(),
    )
    .unwrap();
    let c = TossClient::new(cfg, creds(), lock_in(&temp_dir("conn")), clock).unwrap();
    let e = c.authenticate().unwrap_err();
    assert_eq!(e.class(), ErrorClass::Transport);
    let d = format!("{e:?} {e}");
    assert!(!d.contains(FAKE_CLIENT_SECRET) && !d.contains(FAKE_CLIENT_ID));
}

#[test]
fn slow_server_times_out() {
    let stub = Stub::start(|_| {
        std::thread::sleep(Duration::from_millis(1500));
        Resp::json(200, "{}")
    });
    let clock = Arc::new(ManualClock::new());
    let cfg = Config::new(&stub.base_url(), HostPolicy::loopback_http_for_tests())
        .unwrap()
        .timeout(Duration::from_millis(300));
    let c = TossClient::new(cfg, creds(), lock_in(&temp_dir("slow")), clock).unwrap();
    let e = c.authenticate().unwrap_err();
    assert_eq!(e.class(), ErrorClass::Transport);
    assert!(
        matches!(
            e,
            ReadError::Transport {
                kind: TransportKind::Timeout
            }
        ),
        "{e:?}"
    );
}

#[test]
fn token_and_secrets_never_show_in_debug_output() {
    let stub = router(|r| {
        r.target.starts_with("/api/v1/accounts").then(|| Resp::json(401, r#"{"error":{"requestId":"q","code":"invalid-token","message":"bad stub.access.token-0003"}}"#))
    });
    let (c, _clk) = client(&stub, "leak");
    c.authenticate().unwrap();
    let e = c.accounts().unwrap_err();
    for s in [format!("{c:?}"), format!("{e:?}"), format!("{e}")] {
        for secret in [FAKE_TOKEN, FAKE_CLIENT_SECRET, FAKE_CLIENT_ID] {
            assert!(!s.contains(secret), "{s} contains {secret}");
        }
    }
}

#[test]
fn second_client_on_the_same_lock_cannot_be_built() {
    let dir = temp_dir("dup");
    let l1 = lock_in(&dir);
    assert!(TokenLock::acquire(&dir.join("token.lock")).is_err());
    drop(l1);
}
