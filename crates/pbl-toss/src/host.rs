use std::time::Duration;

/// Where the client may connect. The production policy is the only host that ever sees the token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostPolicy {
    scheme: &'static str,
    hosts: &'static [&'static str],
    /// Production: default port only. Loopback: any port.
    any_port: bool,
}

impl HostPolicy {
    /// `https://openapi.tossinvest.com` and nothing else.
    pub fn production() -> HostPolicy {
        HostPolicy {
            scheme: "https",
            hosts: &["openapi.tossinvest.com"],
            any_port: false,
        }
    }
    /// Plain HTTP to a loopback address, for local stubs and `pbl-toss-fake`. A loopback address cannot leave the machine.
    /// The gateway's production wiring must not use it.
    pub fn loopback_http_for_tests() -> HostPolicy {
        HostPolicy {
            scheme: "http",
            hosts: &["127.0.0.1", "localhost", "[::1]"],
            any_port: true,
        }
    }
    pub(crate) fn https_only(&self) -> bool {
        self.scheme == "https"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigError {
    InvalidUrl,
    HostNotAllowed,
    Agent,
}

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            ConfigError::InvalidUrl => "invalid base url",
            ConfigError::HostNotAllowed => "host not in the allow-list",
            ConfigError::Agent => "http agent could not be built",
        })
    }
}

impl std::error::Error for ConfigError {}

#[derive(Debug, Clone)]
pub struct Config {
    pub(crate) base: String,
    pub(crate) policy: HostPolicy,
    pub(crate) timeout: Duration,
    pub(crate) refresh_margin: Duration,
    pub(crate) min_reissue_interval: Duration,
    pub(crate) max_rate_wait: Duration,
}

impl Config {
    /// `base_url` must be `scheme://host[:port]` with no userinfo, path, query or fragment, and must match `policy`.
    pub fn new(base_url: &str, policy: HostPolicy) -> Result<Config, ConfigError> {
        let (scheme, rest) = base_url.split_once("://").ok_or(ConfigError::InvalidUrl)?;
        let authority = rest.strip_suffix('/').unwrap_or(rest);
        if authority.is_empty() || authority.contains(['/', '?', '#', '@', '\\', ' ']) {
            return Err(ConfigError::InvalidUrl);
        }
        let (host, port) = split_host_port(authority)?;
        if scheme != policy.scheme {
            return Err(ConfigError::HostNotAllowed);
        }
        if !policy.hosts.iter().any(|h| h.eq_ignore_ascii_case(host)) {
            return Err(ConfigError::HostNotAllowed);
        }
        if port.is_some() && !policy.any_port {
            return Err(ConfigError::HostNotAllowed);
        }
        Ok(Config {
            base: format!("{scheme}://{authority}"),
            policy,
            timeout: Duration::from_secs(15),
            refresh_margin: Duration::from_secs(300),
            min_reissue_interval: Duration::from_secs(60),
            max_rate_wait: Duration::from_secs(5),
        })
    }

    /// Whole-request timeout.
    pub fn timeout(mut self, d: Duration) -> Config {
        self.timeout = d;
        self
    }
    /// Refresh the token this long before it expires (but not earlier than half its lifetime).
    pub fn refresh_margin(mut self, d: Duration) -> Config {
        self.refresh_margin = d;
        self
    }
    /// At most one automatic token refresh attempt per interval, success or failure.
    pub fn min_reissue_interval(mut self, d: Duration) -> Config {
        self.min_reissue_interval = d;
        self
    }
    /// A read that would have to wait longer than this for its rate slot returns `RateLimited` instead.
    pub fn max_rate_wait(mut self, d: Duration) -> Config {
        self.max_rate_wait = d;
        self
    }
}

fn split_host_port(authority: &str) -> Result<(&str, Option<u16>), ConfigError> {
    if authority.starts_with('[') {
        let end = authority.find(']').ok_or(ConfigError::InvalidUrl)?;
        let host = &authority[..=end];
        return match &authority[end + 1..] {
            "" => Ok((host, None)),
            p => Ok((
                host,
                Some(
                    p.strip_prefix(':')
                        .and_then(|p| p.parse().ok())
                        .ok_or(ConfigError::InvalidUrl)?,
                ),
            )),
        };
    }
    match authority.split_once(':') {
        None => Ok((authority, None)),
        Some((h, p)) => Ok((h, Some(p.parse().map_err(|_| ConfigError::InvalidUrl)?))),
    }
}
