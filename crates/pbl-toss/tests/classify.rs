use pbl_toss::{ErrorClass, classify_http_error};
use std::time::Duration;

fn env(code: &str) -> String {
    format!(r#"{{"error":{{"requestId":"r1","code":"{code}","message":"acct 12345 secret"}}}}"#)
}

#[test]
fn status_and_code_map_to_classes() {
    let cases: &[(u16, &str, ErrorClass)] = &[
        (401, "invalid-token", ErrorClass::AuthInvalid),
        (401, "expired-token", ErrorClass::AuthInvalid),
        (401, "token-revoked", ErrorClass::AuthInvalid),
        (401, "something-new", ErrorClass::AuthInvalid),
        (403, "ip-not-allowed", ErrorClass::IpNotAllowed),
        (403, "forbidden", ErrorClass::Forbidden),
        (403, "edge-blocked", ErrorClass::Forbidden),
        (400, "invalid-request", ErrorClass::BadRequest),
        (400, "account-header-required", ErrorClass::BadRequest),
        (404, "order-not-found", ErrorClass::NotFound),
        (404, "account-not-found", ErrorClass::NotFound),
        (409, "request-in-progress", ErrorClass::Conflict),
        (422, "order-hours-closed", ErrorClass::Unprocessable),
        (429, "rate-limit-exceeded", ErrorClass::RateLimited),
        (429, "edge-rate-limit-exceeded", ErrorClass::RateLimited),
        (500, "internal-error", ErrorClass::ServerError),
        (500, "maintenance", ErrorClass::Maintenance),
        (503, "whatever", ErrorClass::ServerError),
        (418, "teapot", ErrorClass::Unclassified),
        (302, "", ErrorClass::Unclassified),
    ];
    for (status, code, want) in cases {
        let e = classify_http_error(*status, &env(code), None, None);
        assert_eq!(e.class(), *want, "{status} {code}");
    }
}

#[test]
fn only_auth_and_ip_halt_reads() {
    assert!(ErrorClass::AuthInvalid.halts_reads());
    assert!(ErrorClass::IpNotAllowed.halts_reads());
    for c in [
        ErrorClass::Forbidden,
        ErrorClass::NotFound,
        ErrorClass::RateLimited,
        ErrorClass::ServerError,
        ErrorClass::Maintenance,
    ] {
        assert!(!c.halts_reads(), "{c:?}");
    }
}

#[test]
fn server_message_is_dropped_but_code_and_request_id_kept() {
    let e = classify_http_error(422, &env("insufficient-buying-power"), None, None);
    let d = format!("{e:?} {e}");
    assert!(!d.contains("12345") && !d.contains("secret"), "{d}");
    assert!(d.contains("insufficient-buying-power"));
    assert_eq!(e.code(), Some("insufficient-buying-power"));
    assert_eq!(e.request_id(), Some("r1"));
}

#[test]
fn oauth_style_token_errors() {
    let e = classify_http_error(
        401,
        r#"{"error":"invalid_client","error_description":"x"}"#,
        None,
        None,
    );
    assert_eq!(e.class(), ErrorClass::AuthInvalid);
    assert_eq!(e.code(), Some("invalid_client"));
    let e = classify_http_error(403, r#"{"error":"access_denied"}"#, None, None);
    assert_eq!(e.class(), ErrorClass::IpNotAllowed);
    let e = classify_http_error(400, r#"{"error":"invalid_request"}"#, None, None);
    assert_eq!(e.class(), ErrorClass::BadRequest);
}

#[test]
fn garbage_and_empty_bodies_are_tolerated() {
    for body in [
        "",
        "<html>edge</html>",
        "null",
        "[]",
        r#"{"error":{"code":""}}"#,
        r#"{"error":42}"#,
    ] {
        let e = classify_http_error(500, body, None, None);
        assert_eq!(e.class(), ErrorClass::ServerError, "{body}");
    }
    let e = classify_http_error(403, "<html>edge</html>", None, None);
    assert_eq!(e.class(), ErrorClass::Forbidden);
}

#[test]
fn retry_after_is_carried_on_429() {
    let e = classify_http_error(
        429,
        &env("rate-limit-exceeded"),
        Some(Duration::from_secs(7)),
        None,
    );
    assert_eq!(e.retry_after(), Some(Duration::from_secs(7)));
}
