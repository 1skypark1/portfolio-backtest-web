use pbl_toss::{ClientCredentials, Config, ConfigError, HostPolicy, Secret};

#[test]
fn production_policy_accepts_only_the_toss_https_host() {
    assert!(Config::new("https://openapi.tossinvest.com", HostPolicy::production()).is_ok());
    for bad in [
        "http://openapi.tossinvest.com",
        "https://openapi.tossinvest.com.evil.example",
        "https://evil.example",
        "https://openapi.tossinvest.com@evil.example",
        "https://evil.example/@openapi.tossinvest.com",
        "https://openapi.tossinvest.com:8443",
        "https://openapi.tossinvest.com/x",
        "https://openapi.tossinvest.com?x=1",
        "https://user:pw@openapi.tossinvest.com",
        "http://127.0.0.1:8080",
        "ftp://openapi.tossinvest.com",
        "openapi.tossinvest.com",
        "",
    ] {
        let err = Config::new(bad, HostPolicy::production()).unwrap_err();
        assert!(
            matches!(err, ConfigError::HostNotAllowed | ConfigError::InvalidUrl),
            "{bad}: {err:?}"
        );
    }
}

#[test]
fn loopback_policy_only_accepts_loopback_http() {
    let p = HostPolicy::loopback_http_for_tests;
    assert!(Config::new("http://127.0.0.1:9", p()).is_ok());
    assert!(Config::new("http://localhost:9", p()).is_ok());
    assert!(Config::new("http://[::1]:9", p()).is_ok());
    assert!(Config::new("http://example.com:9", p()).is_err());
    assert!(Config::new("http://127.0.0.1.evil.example:9", p()).is_err());
    assert!(Config::new("https://openapi.tossinvest.com", p()).is_err());
}

#[test]
fn secrets_never_appear_in_debug_or_display() {
    let s = Secret::new("super-secret-value-xyz");
    assert!(!format!("{s:?}").contains("super-secret"));
    let c = ClientCredentials::new(Secret::new("cid-abc-123"), Secret::new("csecret-def-456"));
    let d = format!("{c:?}");
    assert!(!d.contains("cid-abc") && !d.contains("csecret-def"), "{d}");
    assert_eq!(s.expose(), "super-secret-value-xyz");
}
