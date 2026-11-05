use std::time::Duration;

use crate::limiter::RateGroup;

/// What the gateway needs to decide on. Derived from the HTTP status and the error code only.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorClass {
    /// 401: token invalid, expired or revoked. The gateway halts with `AUTH_INVALID`; this client never reissues by itself.
    AuthInvalid,
    /// 403 `ip-not-allowed` (token endpoint: `access_denied`). `IP_NOT_ALLOWED`.
    IpNotAllowed,
    /// Any other 403 (`forbidden`, `edge-blocked`).
    Forbidden,
    BadRequest,
    NotFound,
    Conflict,
    Unprocessable,
    RateLimited,
    /// 500 `maintenance`.
    Maintenance,
    ServerError,
    /// Anything else, including 3xx (redirects are never followed) and unknown 4xx.
    Unclassified,
    /// Timeout, connection failure, TLS.
    Transport,
    /// 2xx whose body did not parse.
    Decode,
    /// No usable token (never issued, or refresh failed and the old one expired).
    TokenUnavailable,
}

impl ErrorClass {
    /// Contract H3: reads stop on `IP_NOT_ALLOWED` and `AUTH_INVALID`.
    pub fn halts_reads(self) -> bool {
        matches!(self, ErrorClass::AuthInvalid | ErrorClass::IpNotAllowed)
    }
    /// Worth trying again later without any change (the caller owns the schedule; this client never retries).
    pub fn is_transient(self) -> bool {
        matches!(
            self,
            ErrorClass::RateLimited
                | ErrorClass::Maintenance
                | ErrorClass::ServerError
                | ErrorClass::Transport
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportKind {
    Timeout,
    Dns,
    Connect,
    Tls,
    Io,
    Other,
}

/// A failed read. Carries the status, a sanitized code and the request id. The server's `message` is dropped on purpose:
/// it may echo account data, and nothing here may print the URL, a header or a body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadError {
    Http {
        status: u16,
        class: ErrorClass,
        code: Option<String>,
        request_id: Option<String>,
        retry_after: Option<Duration>,
    },
    Transport {
        kind: TransportKind,
    },
    Decode {
        request_id: Option<String>,
    },
    /// The local limiter would have to wait longer than `max_rate_wait`. No request was sent.
    RateLimited {
        retry_after: Duration,
        group: RateGroup,
    },
    TokenUnavailable,
}

impl ReadError {
    pub fn class(&self) -> ErrorClass {
        match self {
            ReadError::Http { class, .. } => *class,
            ReadError::Transport { .. } => ErrorClass::Transport,
            ReadError::Decode { .. } => ErrorClass::Decode,
            ReadError::RateLimited { .. } => ErrorClass::RateLimited,
            ReadError::TokenUnavailable => ErrorClass::TokenUnavailable,
        }
    }
    pub fn code(&self) -> Option<&str> {
        match self {
            ReadError::Http { code, .. } => code.as_deref(),
            _ => None,
        }
    }
    pub fn request_id(&self) -> Option<&str> {
        match self {
            ReadError::Http { request_id, .. } | ReadError::Decode { request_id } => {
                request_id.as_deref()
            }
            _ => None,
        }
    }
    pub fn status(&self) -> Option<u16> {
        match self {
            ReadError::Http { status, .. } => Some(*status),
            _ => None,
        }
    }
    pub fn retry_after(&self) -> Option<Duration> {
        match self {
            ReadError::Http { retry_after, .. } => *retry_after,
            ReadError::RateLimited { retry_after, .. } => Some(*retry_after),
            _ => None,
        }
    }
}

impl std::fmt::Display for ReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ReadError::Http {
                status,
                class,
                code,
                request_id,
                ..
            } => {
                write!(f, "toss http {status} {class:?}")?;
                if let Some(c) = code {
                    write!(f, " code={c}")?;
                }
                if let Some(r) = request_id {
                    write!(f, " request_id={r}")?;
                }
                Ok(())
            }
            ReadError::Transport { kind } => write!(f, "toss transport error: {kind:?}"),
            ReadError::Decode { .. } => f.write_str("toss response could not be decoded"),
            ReadError::RateLimited { retry_after, .. } => {
                write!(f, "local rate limit: retry in {}s", retry_after.as_secs())
            }
            ReadError::TokenUnavailable => f.write_str("no usable toss token"),
        }
    }
}

impl std::error::Error for ReadError {}

/// Classify a non-2xx response. `body` is parsed leniently: the envelope `{"error":{"requestId","code",...}}` or the OAuth2
/// shape `{"error":"invalid_client",...}`; anything else just leaves `code` empty. Never fails.
pub fn classify_http_error(
    status: u16,
    body: &str,
    retry_after: Option<Duration>,
    header_request_id: Option<&str>,
) -> ReadError {
    let parsed: Option<serde_json::Value> = serde_json::from_str(body).ok();
    let (mut code, mut body_request_id) = (None, None);
    if let Some(err) = parsed.as_ref().and_then(|v| v.get("error")) {
        match err {
            serde_json::Value::Object(o) => {
                code = o.get("code").and_then(|c| c.as_str()).and_then(sanitize);
                body_request_id = o
                    .get("requestId")
                    .and_then(|c| c.as_str())
                    .and_then(sanitize);
            }
            serde_json::Value::String(s) => code = sanitize(s),
            _ => {}
        }
    }
    let class = match status {
        401 => ErrorClass::AuthInvalid,
        403 if matches!(code.as_deref(), Some("ip-not-allowed" | "access_denied")) => {
            ErrorClass::IpNotAllowed
        }
        403 => ErrorClass::Forbidden,
        400 => ErrorClass::BadRequest,
        404 => ErrorClass::NotFound,
        409 => ErrorClass::Conflict,
        422 => ErrorClass::Unprocessable,
        429 => ErrorClass::RateLimited,
        500 if code.as_deref() == Some("maintenance") => ErrorClass::Maintenance,
        500..=599 => ErrorClass::ServerError,
        _ => ErrorClass::Unclassified,
    };
    let request_id = body_request_id.or_else(|| header_request_id.and_then(sanitize));
    ReadError::Http {
        status,
        class,
        code,
        request_id,
        retry_after,
    }
}

/// Keep only short identifier-like strings, so a hostile or careless server cannot smuggle free text into our errors.
fn sanitize(s: &str) -> Option<String> {
    let ok = !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'));
    ok.then(|| s.to_string())
}
