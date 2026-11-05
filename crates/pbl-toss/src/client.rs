use std::io::Read;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::de::DeserializeOwned;

use crate::clock::{Clock, SystemClock};
use crate::dto::*;
use crate::error::{ErrorClass, ReadError, TransportKind, classify_http_error};
use crate::host::{Config, ConfigError};
use crate::limiter::{RateGroup, RateLimiter};
use crate::secret::{ClientCredentials, Secret};
use crate::token::TokenLock;

const SUCCESS_BODY_LIMIT: u64 = 8 * 1024 * 1024;
const ERROR_BODY_LIMIT: u64 = 64 * 1024;
/// A bogus huge `expires_in` must not mean "never refresh".
const MAX_TOKEN_LIFETIME: Duration = Duration::from_secs(2 * 24 * 3600);

/// Headers worth keeping from a response (docs/m6/toss-shape.md: `Date` and `X-RateLimit-*` are unverified until a real call).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ResponseMeta {
    pub request_id: Option<String>,
    pub date: Option<String>,
    pub rate_limit_limit: Option<String>,
    pub rate_limit_remaining: Option<String>,
    pub rate_limit_reset: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Reply<T> {
    pub value: T,
    pub meta: ResponseMeta,
}

/// The `accountSeq` sent as `X-Tossinvest-Account`.
pub use crate::dto::AccountSeq;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueryStatus {
    Open,
    Closed,
}

#[derive(Debug, Clone)]
pub struct OrdersQuery {
    pub status: QueryStatus,
    pub symbol: Option<String>,
    /// KST order date, `YYYY-MM-DD`.
    pub from: Option<String>,
    pub to: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<u32>,
}

impl OrdersQuery {
    /// OPEN ignores `limit` and `cursor` and returns everything.
    pub fn open() -> OrdersQuery {
        OrdersQuery {
            status: QueryStatus::Open,
            symbol: None,
            from: None,
            to: None,
            cursor: None,
            limit: None,
        }
    }
    /// CLOSED pages by `cursor` (default 20, max 100).
    pub fn closed() -> OrdersQuery {
        OrdersQuery {
            status: QueryStatus::Closed,
            ..OrdersQuery::open()
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct TransactionsQuery {
    /// Sent as repeated `transactionTypes=` parameters.
    pub transaction_types: Vec<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct CandlesQuery {
    pub symbol: String,
    /// `1d` or `1m`.
    pub interval: String,
    pub count: Option<u32>,
    pub before: Option<String>,
    /// The server default is `true`; the contract wants raw closes (P4, A21), so `daily` sets `false`.
    pub adjusted: bool,
}

impl CandlesQuery {
    pub fn daily(symbol: &str) -> CandlesQuery {
        CandlesQuery {
            symbol: symbol.to_string(),
            interval: "1d".into(),
            count: None,
            before: None,
            adjusted: false,
        }
    }
}

/// Proof that the owner confirmed there is no other token issuer (`--confirm-single-issuer`, contract H5). The gateway builds it
/// only from that flag.
#[derive(Debug, Clone, Copy)]
pub struct SingleIssuerConfirmed(());

impl SingleIssuerConfirmed {
    pub fn owner_confirmed() -> SingleIssuerConfirmed {
        SingleIssuerConfirmed(())
    }
}

/// Everything the gateway reads from Toss. There is no method that creates, amends or cancels an order.
pub trait ReadApi {
    fn accounts(&self) -> Result<Reply<Vec<Account>>, ReadError>;
    fn holdings(
        &self,
        account: AccountSeq,
        symbol: Option<&str>,
    ) -> Result<Reply<Holdings>, ReadError>;
    fn orders(
        &self,
        account: AccountSeq,
        query: &OrdersQuery,
    ) -> Result<Reply<OrdersPage>, ReadError>;
    fn order(&self, account: AccountSeq, order_id: &str) -> Result<Reply<Order>, ReadError>;
    fn buying_power(
        &self,
        account: AccountSeq,
        currency: &str,
    ) -> Result<Reply<BuyingPower>, ReadError>;
    fn sellable_quantity(
        &self,
        account: AccountSeq,
        symbol: &str,
    ) -> Result<Reply<SellableQuantity>, ReadError>;
    fn commissions(&self, account: AccountSeq) -> Result<Reply<Vec<Commission>>, ReadError>;
    fn transactions(
        &self,
        account: AccountSeq,
        query: &TransactionsQuery,
    ) -> Result<Reply<TransactionsPage>, ReadError>;
    fn prices(&self, symbols: &[&str]) -> Result<Reply<Vec<Price>>, ReadError>;
    fn candles(&self, query: &CandlesQuery) -> Result<Reply<Candles>, ReadError>;
    fn exchange_rate(
        &self,
        base: &str,
        quote: &str,
        date_time: Option<&str>,
    ) -> Result<Reply<ExchangeRate>, ReadError>;
    fn market_calendar_us(&self, date: Option<&str>) -> Result<Reply<MarketCalendar>, ReadError>;
    fn stocks(&self, symbols: &[&str]) -> Result<Reply<Vec<Stock>>, ReadError>;
}

struct Token {
    secret: Secret,
    /// Bumped on every issuance. A 401 on a request sent with an older generation is a refresh race, not a revoked token.
    generation: u64,
    refresh_at: Duration,
    expires_at: Duration,
}

#[derive(Default)]
struct TokenState {
    token: Option<Token>,
    last_attempt: Option<Duration>,
    last_error: Option<ReadError>,
    /// Set by a 401 / `ip-not-allowed` on a read or on issuance. While set, every call returns this error without traffic.
    latched: Option<ReadError>,
    issued: u32,
    generation: u64,
}

pub struct TossClient {
    cfg: Config,
    creds: ClientCredentials,
    _lock: TokenLock,
    agent: ureq::Agent,
    clock: Arc<dyn Clock>,
    limiter: RateLimiter,
    state: Mutex<TokenState>,
}

impl std::fmt::Debug for TossClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let st = self.state.lock().unwrap();
        f.debug_struct("TossClient")
            .field("base", &self.cfg.base)
            .field("has_token", &st.token.is_some())
            .field("issued", &st.issued)
            .field("latched", &st.latched.is_some())
            .finish()
    }
}

impl TossClient {
    /// Takes the token lock: a client exists only for a process that is the single issuer.
    pub fn new(
        cfg: Config,
        creds: ClientCredentials,
        lock: TokenLock,
        clock: Arc<dyn Clock>,
    ) -> Result<TossClient, ConfigError> {
        // Both settings are required: the default root store panics on the first HTTPS call without the webpki feature.
        let tls = ureq::tls::TlsConfig::builder()
            .provider(ureq::tls::TlsProvider::NativeTls)
            .root_certs(ureq::tls::RootCerts::PlatformVerifier)
            .build();
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(cfg.timeout))
            .max_redirects(0)
            .max_redirects_will_error(false)
            .http_status_as_error(false)
            .https_only(cfg.policy.https_only())
            // An environment proxy would see the bearer token; never use one.
            .proxy(None)
            .tls_config(tls)
            .build()
            .into();
        Ok(TossClient {
            cfg,
            creds,
            _lock: lock,
            agent,
            limiter: RateLimiter::new(clock.clone()),
            clock,
            state: Mutex::new(TokenState::default()),
        })
    }

    pub fn with_system_clock(
        cfg: Config,
        creds: ClientCredentials,
        lock: TokenLock,
    ) -> Result<TossClient, ConfigError> {
        TossClient::new(cfg, creds, lock, Arc::new(SystemClock::new()))
    }

    /// Successful token issuances by this client.
    pub fn token_issue_count(&self) -> u32 {
        self.state.lock().unwrap().issued
    }

    /// True after a 401 or `ip-not-allowed`: all reads fail locally until `reissue_after_auth_invalid`.
    pub fn auth_latched(&self) -> bool {
        self.state.lock().unwrap().latched.is_some()
    }

    /// Issue the first token. Does nothing if a token is already held. Errors when latched.
    pub fn authenticate(&self) -> Result<(), ReadError> {
        let mut st = self.state.lock().unwrap();
        if let Some(e) = &st.latched {
            return Err(e.clone());
        }
        let now_wall = self.clock.wall();
        if st.token.as_ref().is_some_and(|t| now_wall < t.expires_at) {
            return Ok(());
        }
        if let Some(e) = self.recent_failure(&st) {
            return Err(e);
        }
        self.issue_locked(&mut st)
    }

    /// The last issuance failure, if it was less than `min_reissue_interval` ago (so a caller loop cannot hammer the endpoint).
    fn recent_failure(&self, st: &TokenState) -> Option<ReadError> {
        let now = self.clock.now();
        let recent = st
            .last_attempt
            .is_some_and(|a| now.saturating_sub(a) < self.cfg.min_reissue_interval);
        if recent { st.last_error.clone() } else { None }
    }

    /// Contract H5: after `AUTH_INVALID`, the owner resumes and the gateway obtains exactly one new token. This is the only way
    /// out of the latch.
    pub fn reissue_after_auth_invalid(
        &self,
        _confirm: SingleIssuerConfirmed,
    ) -> Result<(), ReadError> {
        let mut st = self.state.lock().unwrap();
        match st.latched.clone() {
            // Nothing to recover from: do not issue (each issuance invalidates the previous token).
            None => Ok(()),
            // H5 covers AUTH_INVALID only; an IP block is fixed at Toss, not by a new token.
            Some(e) if e.class() != ErrorClass::AuthInvalid => Err(e),
            Some(_) => {
                st.latched = None;
                st.token = None;
                self.issue_locked(&mut st)
            }
        }
    }

    fn issue_locked(&self, st: &mut TokenState) -> Result<(), ReadError> {
        let now = self.clock.now();
        st.last_attempt = Some(now);
        let result = self.request_token();
        match result {
            Ok((secret, expires_in)) => {
                let t = self.clock.wall();
                let expires_in = expires_in.min(MAX_TOKEN_LIFETIME);
                st.generation += 1;
                let refresh_in = expires_in
                    .saturating_sub(self.cfg.refresh_margin)
                    .max(expires_in / 2);
                st.token = Some(Token {
                    secret,
                    generation: st.generation,
                    refresh_at: t + refresh_in,
                    expires_at: t + expires_in,
                });
                st.issued += 1;
                st.last_error = None;
                Ok(())
            }
            Err(e) => {
                if e.class().halts_reads() {
                    st.latched = Some(e.clone());
                }
                st.last_error = Some(e.clone());
                Err(e)
            }
        }
    }

    fn request_token(&self) -> Result<(Secret, Duration), ReadError> {
        self.limiter
            .acquire(RateGroup::Auth, self.cfg.max_rate_wait)?;
        let body = format!(
            "grant_type=client_credentials&client_id={}&client_secret={}",
            enc(self.creds.client_id().expose()),
            enc(self.creds.client_secret().expose())
        );
        let url = format!("{}/oauth2/token", self.cfg.base);
        let resp = self
            .agent
            .post(&url)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .header("Accept", "application/json")
            .send(body)
            .map_err(transport)?;
        let retry_after_hdr = resp
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let (status, meta, text) = read_response(resp)?;
        if !(200..300).contains(&status) {
            let retry_after = meta_retry_after(status, &retry_after_hdr);
            let e = classify_http_error(status, &text, retry_after, meta.request_id.as_deref());
            if e.class() == ErrorClass::RateLimited {
                self.limiter.penalize(
                    RateGroup::Auth,
                    retry_after.unwrap_or(Duration::from_secs(1)),
                );
            }
            return Err(e);
        }
        #[derive(serde::Deserialize)]
        struct TokenResponse {
            access_token: Secret,
            expires_in: i64,
        }
        let t: TokenResponse = serde_json::from_str(&text).map_err(|_| ReadError::Decode {
            request_id: meta.request_id.clone(),
        })?;
        if t.access_token.is_empty() || t.expires_in <= 0 {
            return Err(ReadError::Decode {
                request_id: meta.request_id,
            });
        }
        Ok((t.access_token, Duration::from_secs(t.expires_in as u64)))
    }

    /// The bearer token to use now. Refreshes ahead of expiry, at most once per `min_reissue_interval`, and never because of a 401.
    fn bearer(&self) -> Result<(Secret, u64), ReadError> {
        let mut st = self.state.lock().unwrap();
        if let Some(e) = &st.latched {
            return Err(e.clone());
        }
        let now_wall = self.clock.wall();
        let (secret, generation, refresh_at, expires_at) = match &st.token {
            None => return Err(ReadError::TokenUnavailable),
            Some(t) => (t.secret.clone(), t.generation, t.refresh_at, t.expires_at),
        };
        if now_wall < refresh_at {
            return Ok((secret, generation));
        }
        if now_wall >= expires_at {
            // Section 8.2: only a refresh *before* expiry is automatic. After that the gateway decides (`authenticate`).
            return Err(st.last_error.clone().unwrap_or(ReadError::TokenUnavailable));
        }
        let recently = st
            .last_attempt
            .is_some_and(|a| self.clock.now().saturating_sub(a) < self.cfg.min_reissue_interval);
        if !recently && self.issue_locked(&mut st).is_ok() {
            let t = st.token.as_ref().expect("just issued");
            return Ok((t.secret.clone(), t.generation));
        }
        if let Some(e) = &st.latched {
            return Err(e.clone());
        }
        Ok((secret, generation))
    }

    fn get<T: DeserializeOwned>(
        &self,
        group: RateGroup,
        path: &str,
        query: &[(&str, String)],
        account: Option<AccountSeq>,
    ) -> Result<Reply<T>, ReadError> {
        // A 401 on a request sent with an older token generation means a refresh happened while it was in flight (the new token
        // invalidated the old one). That is our own race, not a revoked token: retry the GET once with the current token.
        for attempt in 0..2 {
            let (token, generation) = self.bearer()?;
            self.limiter.acquire(group, self.cfg.max_rate_wait)?;
            match self.get_once(group, path, query, account, &token) {
                Err(e) if e.class() == ErrorClass::AuthInvalid => {
                    let mut st = self.state.lock().unwrap();
                    if st.generation != generation && attempt == 0 && st.latched.is_none() {
                        continue;
                    }
                    st.latched = Some(e.clone());
                    return Err(e);
                }
                other => return other,
            }
        }
        unreachable!("the second attempt always returns")
    }

    fn get_once<T: DeserializeOwned>(
        &self,
        group: RateGroup,
        path: &str,
        query: &[(&str, String)],
        account: Option<AccountSeq>,
        token: &Secret,
    ) -> Result<Reply<T>, ReadError> {
        let mut url = format!("{}{}", self.cfg.base, path);
        for (i, (k, v)) in query.iter().enumerate() {
            url.push(if i == 0 { '?' } else { '&' });
            url.push_str(k);
            url.push('=');
            url.push_str(&enc(v));
        }
        let mut req = self
            .agent
            .get(&url)
            .header("Authorization", format!("Bearer {}", token.expose()))
            .header("Accept", "application/json");
        if let Some(a) = account {
            req = req.header("X-Tossinvest-Account", a.0.to_string());
        }
        let resp = req.call().map_err(transport)?;
        let retry_after_hdr = resp
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let (status, meta, text) = read_response(resp)?;
        if !(200..300).contains(&status) {
            let retry_after = meta_retry_after(status, &retry_after_hdr);
            let e = classify_http_error(status, &text, retry_after, meta.request_id.as_deref());
            match e.class() {
                ErrorClass::RateLimited => self
                    .limiter
                    .penalize(group, retry_after.unwrap_or(Duration::from_secs(1))),
                ErrorClass::IpNotAllowed => self.state.lock().unwrap().latched = Some(e.clone()),
                _ => {}
            }
            return Err(e);
        }
        let env: Envelope<T> = serde_json::from_str(&text).map_err(|_| ReadError::Decode {
            request_id: meta.request_id.clone(),
        })?;
        Ok(Reply {
            value: env.result,
            meta,
        })
    }
}

/// `Retry-After` in seconds. A 429 without a usable value gets a conservative default so we never hammer.
fn meta_retry_after(status: u16, header: &Option<String>) -> Option<Duration> {
    if status != 429 {
        return None;
    }
    Some(Duration::from_secs(
        header
            .as_deref()
            .and_then(|h| h.trim().parse::<u64>().ok())
            .unwrap_or(5)
            .min(3600),
    ))
}

fn read_response(
    resp: ureq::http::Response<ureq::Body>,
) -> Result<(u16, ResponseMeta, String), ReadError> {
    let status = resp.status().as_u16();
    let h = |n: &str| {
        resp.headers()
            .get(n)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let meta = ResponseMeta {
        request_id: h("x-request-id"),
        date: h("date"),
        rate_limit_limit: h("x-ratelimit-limit"),
        rate_limit_remaining: h("x-ratelimit-remaining"),
        rate_limit_reset: h("x-ratelimit-reset"),
    };
    let limit = if (200..300).contains(&status) {
        SUCCESS_BODY_LIMIT
    } else {
        ERROR_BODY_LIMIT
    };
    let ok = (200..300).contains(&status);
    let mut body = resp.into_body();
    let mut bytes = Vec::new();
    let read = body.as_reader().take(limit + 1).read_to_end(&mut bytes);
    if let Err(e) = read {
        if ok {
            return Err(match e.kind() {
                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock => {
                    ReadError::Transport {
                        kind: TransportKind::Timeout,
                    }
                }
                _ => ReadError::Transport {
                    kind: TransportKind::Io,
                },
            });
        }
        // An unreadable error body must not hide the status: classify on status alone.
        bytes.clear();
    }
    if bytes.len() as u64 > limit {
        if ok {
            return Err(ReadError::Decode {
                request_id: meta.request_id,
            });
        }
        bytes.clear();
    }
    let text = if ok {
        String::from_utf8(bytes).map_err(|_| ReadError::Decode {
            request_id: meta.request_id.clone(),
        })?
    } else {
        String::from_utf8_lossy(&bytes).into_owned()
    };
    Ok((status, meta, text))
}

fn transport(e: ureq::Error) -> ReadError {
    use ureq::Error as E;
    let kind = match e {
        E::Timeout(_) => TransportKind::Timeout,
        E::HostNotFound => TransportKind::Dns,
        E::ConnectionFailed => TransportKind::Connect,
        E::Tls(_) | E::NativeTls(_) => TransportKind::Tls,
        E::Io(ref io)
            if matches!(
                io.kind(),
                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
            ) =>
        {
            TransportKind::Timeout
        }
        E::Io(ref io) if matches!(io.kind(), std::io::ErrorKind::ConnectionRefused) => {
            TransportKind::Connect
        }
        E::Io(_) => TransportKind::Io,
        _ => TransportKind::Other,
    };
    ReadError::Transport { kind }
}

/// Percent-encode everything except RFC 3986 unreserved characters. Used for query values and path segments.
fn enc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn opt(q: &mut Vec<(&'static str, String)>, k: &'static str, v: &Option<String>) {
    if let Some(v) = v {
        q.push((k, v.clone()));
    }
}

fn opt_num(q: &mut Vec<(&'static str, String)>, k: &'static str, v: Option<u32>) {
    if let Some(v) = v {
        q.push((k, v.to_string()));
    }
}

impl ReadApi for TossClient {
    fn accounts(&self) -> Result<Reply<Vec<Account>>, ReadError> {
        self.get(RateGroup::Account, "/api/v1/accounts", &[], None)
    }

    fn holdings(
        &self,
        account: AccountSeq,
        symbol: Option<&str>,
    ) -> Result<Reply<Holdings>, ReadError> {
        let q: Vec<_> = symbol
            .map(|s| ("symbol", s.to_string()))
            .into_iter()
            .collect();
        self.get(RateGroup::Asset, "/api/v1/holdings", &q, Some(account))
    }

    fn orders(
        &self,
        account: AccountSeq,
        query: &OrdersQuery,
    ) -> Result<Reply<OrdersPage>, ReadError> {
        let mut q = vec![(
            "status",
            if query.status == QueryStatus::Open {
                "OPEN"
            } else {
                "CLOSED"
            }
            .to_string(),
        )];
        opt(&mut q, "symbol", &query.symbol);
        opt(&mut q, "from", &query.from);
        opt(&mut q, "to", &query.to);
        opt(&mut q, "cursor", &query.cursor);
        opt_num(&mut q, "limit", query.limit);
        self.get(RateGroup::OrderHistory, "/api/v1/orders", &q, Some(account))
    }

    fn order(&self, account: AccountSeq, order_id: &str) -> Result<Reply<Order>, ReadError> {
        self.get(
            RateGroup::OrderHistory,
            &format!("/api/v1/orders/{}", enc(order_id)),
            &[],
            Some(account),
        )
    }

    fn buying_power(
        &self,
        account: AccountSeq,
        currency: &str,
    ) -> Result<Reply<BuyingPower>, ReadError> {
        self.get(
            RateGroup::OrderInfo,
            "/api/v1/buying-power",
            &[("currency", currency.to_string())],
            Some(account),
        )
    }

    fn sellable_quantity(
        &self,
        account: AccountSeq,
        symbol: &str,
    ) -> Result<Reply<SellableQuantity>, ReadError> {
        self.get(
            RateGroup::OrderInfo,
            "/api/v1/sellable-quantity",
            &[("symbol", symbol.to_string())],
            Some(account),
        )
    }

    fn commissions(&self, account: AccountSeq) -> Result<Reply<Vec<Commission>>, ReadError> {
        self.get(
            RateGroup::OrderInfo,
            "/api/v1/commissions",
            &[],
            Some(account),
        )
    }

    fn transactions(
        &self,
        account: AccountSeq,
        query: &TransactionsQuery,
    ) -> Result<Reply<TransactionsPage>, ReadError> {
        let mut q: Vec<(&str, String)> = query
            .transaction_types
            .iter()
            .map(|t| ("transactionTypes", t.clone()))
            .collect();
        opt(&mut q, "from", &query.from);
        opt(&mut q, "to", &query.to);
        opt(&mut q, "cursor", &query.cursor);
        opt_num(&mut q, "limit", query.limit);
        self.get(
            RateGroup::Transaction,
            "/api/v1/transactions",
            &q,
            Some(account),
        )
    }

    fn prices(&self, symbols: &[&str]) -> Result<Reply<Vec<Price>>, ReadError> {
        self.get(
            RateGroup::MarketData,
            "/api/v1/prices",
            &[("symbols", symbols.join(","))],
            None,
        )
    }

    fn candles(&self, query: &CandlesQuery) -> Result<Reply<Candles>, ReadError> {
        let mut q = vec![
            ("symbol", query.symbol.clone()),
            ("interval", query.interval.clone()),
        ];
        opt_num(&mut q, "count", query.count);
        opt(&mut q, "before", &query.before);
        q.push(("adjusted", query.adjusted.to_string()));
        self.get(RateGroup::MarketDataChart, "/api/v1/candles", &q, None)
    }

    fn exchange_rate(
        &self,
        base: &str,
        quote: &str,
        date_time: Option<&str>,
    ) -> Result<Reply<ExchangeRate>, ReadError> {
        let mut q = vec![
            ("baseCurrency", base.to_string()),
            ("quoteCurrency", quote.to_string()),
        ];
        if let Some(d) = date_time {
            q.push(("dateTime", d.to_string()));
        }
        self.get(RateGroup::MarketInfo, "/api/v1/exchange-rate", &q, None)
    }

    fn market_calendar_us(&self, date: Option<&str>) -> Result<Reply<MarketCalendar>, ReadError> {
        let q: Vec<_> = date.map(|d| ("date", d.to_string())).into_iter().collect();
        self.get(
            RateGroup::MarketInfo,
            "/api/v1/market-calendar/US",
            &q,
            None,
        )
    }

    fn stocks(&self, symbols: &[&str]) -> Result<Reply<Vec<Stock>>, ReadError> {
        self.get(
            RateGroup::Stock,
            "/api/v1/stocks",
            &[("symbols", symbols.join(","))],
            None,
        )
    }
}
