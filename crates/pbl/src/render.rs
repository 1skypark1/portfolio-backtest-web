//! Turns a gateway answer into terminal output. Only the variant a command expects is printed; anything else is
//! reported as a bad answer without showing its content. Text from the gateway is cleaned of control characters and a
//! refusal reason is shown only when it is a fixed identifier (the redaction rule of section 8.2 "진단 반출").

use crate::args::Command;
use pbl_account::admin::Response;
use pbl_account::time::Millis;

#[derive(Debug, PartialEq, Eq)]
pub struct Rendered {
    pub out: String,
    pub err: String,
    pub code: i32,
}

pub(crate) fn done(out: String) -> Rendered {
    Rendered {
        out,
        err: String::new(),
        code: 0,
    }
}

fn fail(err: &str) -> Rendered {
    Rendered {
        out: String::new(),
        err: format!("{err}\n"),
        code: 1,
    }
}

/// Printable characters only, bounded.
fn clean(s: &str) -> String {
    s.chars()
        .take(200)
        .map(|c| if c.is_control() { '?' } else { c })
        .collect()
}

/// A refusal reason is a lowercase kebab identifier with no digits, so an id, account number or amount cannot pass.
fn reason_ok(s: &str) -> bool {
    let b = s.as_bytes();
    (1..=48).contains(&b.len())
        && b[0].is_ascii_lowercase()
        && b.iter().all(|c| c.is_ascii_lowercase() || *c == b'-')
}

/// A passkey fingerprint: four groups of four lowercase hex digits.
pub fn fingerprint_ok(s: &str) -> bool {
    let parts: Vec<&str> = s.split('-').collect();
    parts.len() == 4
        && parts.iter().all(|p| {
            p.len() == 4
                && p.bytes()
                    .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
        })
}

/// Hash prefixes are short lowercase hex.
fn hash_prefix_ok(s: &str) -> bool {
    (1..=16).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
}

fn json(v: serde_json::Result<String>) -> Rendered {
    match v {
        Ok(s) => done(format!("{s}\n")),
        Err(_) => fail("could not format the answer"),
    }
}

pub fn stamp(m: Millis) -> String {
    serde_json::to_value(m)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default()
}

pub fn render(cmd: &Command, resp: Response) -> Rendered {
    if let Response::Refused { code, reason } = &resp {
        let code = code.map(|c| c.as_str()).unwrap_or("-");
        let reason = if reason_ok(reason) {
            reason.as_str()
        } else {
            "(unrecognized reason)"
        };
        return fail(&format!("refused: {code} {reason}"));
    }
    match (cmd, resp) {
        (Command::Resume { .. } | Command::AckOrder(_) | Command::AckPosition, Response::Ok {}) => {
            done("ok\n".into())
        }
        (Command::KeyImport, Response::Ok {}) => done("stored\n".into()),
        (Command::Halt, Response::Ok {}) => done("halted\n".into()),
        (Command::SessionsRevoke, Response::Ok {}) => done("sessions revoked\n".into()),
        (Command::PasskeyRevoke(_), Response::Ok {}) => done("revoked\n".into()),
        (Command::Status { .. }, Response::Status(s)) => {
            if !hash_prefix_ok(&s.head_hash_prefix) {
                return fail("the gateway status carried an invalid hash prefix");
            }
            json(serde_json::to_string_pretty(&s))
        }
        (Command::ShadowReport { .. }, Response::ShadowReport(r)) => {
            json(serde_json::to_string_pretty(&r))
        }
        (Command::AckList, Response::AckList { items }) => {
            if items.is_empty() {
                return done("none\n".into());
            }
            done(
                items
                    .iter()
                    .map(|i| format!("{}\thaltSeq={}\n", clean(&i.order_id), i.halt_seq))
                    .collect(),
            )
        }
        (Command::PasskeyList, Response::PasskeyList { items }) => {
            if items.is_empty() {
                return done("none\n".into());
            }
            done(
                items
                    .iter()
                    .map(|i| {
                        format!(
                            "{}\t{}\n",
                            clean(&i.credential_id),
                            if i.revoked { "revoked" } else { "active" }
                        )
                    })
                    .collect(),
            )
        }
        (Command::PasskeyEnroll, Response::EnrollCode { code, expires_at }) => done(format!(
            "enrollment code: {}\nexpires: {}\n",
            clean(code.expose()),
            stamp(expires_at)
        )),
        (
            Command::LedgerVerify { .. } | Command::ShadowVerify | Command::TossShapeCheck,
            Response::Verified { diffs },
        ) => {
            if diffs == 0 {
                done("ok: 0 differences\n".into())
            } else {
                Rendered {
                    out: format!("{diffs} differences\n"),
                    err: String::new(),
                    code: 1,
                }
            }
        }
        _ => fail("the gateway answered with something this command does not expect"),
    }
}
