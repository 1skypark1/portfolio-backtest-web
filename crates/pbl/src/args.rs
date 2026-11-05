//! Hand-written argument parsing. Errors are fixed strings: an argument is never echoed back, because a mistyped secret
//! or order id must not end up in a terminal log.

use pbl_account::code::Code;
use std::path::PathBuf;
use std::str::FromStr;

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Status {
        redacted: bool,
    },
    Resume {
        codes: Vec<Code>,
        confirm_single_issuer: bool,
    },
    AckList,
    AckOrder(String),
    AckPosition,
    KeyImport,
    PasskeyEnroll,
    PasskeyList,
    PasskeyRevoke(String),
    LedgerInit {
        recover: bool,
    },
    LedgerVerify,
    ShadowReport {
        redacted: bool,
    },
    ShadowVerify,
    TossShapeCheck,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Invocation {
    pub socket: Option<PathBuf>,
    pub command: Command,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Parsed {
    Help,
    Run(Invocation),
}

#[derive(Debug, PartialEq, Eq)]
pub struct UsageError(pub &'static str);

const ID_MAX: usize = 128;

fn id(s: &str) -> Result<String, UsageError> {
    if s.is_empty()
        || s.len() > ID_MAX
        || s.starts_with('-')
        || s.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(UsageError("invalid id argument"));
    }
    Ok(s.to_string())
}

/// Accepts only the listed flags, each at most once, and no positional arguments. Returns which were present.
fn flags<'a>(rest: &'a [String], allowed: &[&'a str]) -> Result<Vec<&'a str>, UsageError> {
    let mut seen: Vec<&str> = vec![];
    for a in rest {
        match allowed.iter().find(|f| **f == a.as_str()) {
            Some(f) if !seen.contains(f) => seen.push(f),
            _ => return Err(UsageError("unexpected argument")),
        }
    }
    Ok(seen)
}

fn parse_codes(rest: &[String]) -> Result<Command, UsageError> {
    let mut codes = vec![];
    let mut confirm = false;
    let mut in_codes = false;
    let mut have_flag = false;
    for a in rest {
        match a.as_str() {
            "--codes" if !have_flag => {
                in_codes = true;
                have_flag = true;
            }
            "--confirm-single-issuer" if !confirm => {
                confirm = true;
                in_codes = false;
            }
            s if in_codes && !s.starts_with('-') => {
                for part in s.split(',') {
                    codes.push(
                        Code::from_str(part).map_err(|_| UsageError("unknown code in --codes"))?,
                    );
                }
            }
            _ => return Err(UsageError("unexpected argument")),
        }
    }
    if codes.is_empty() {
        return Err(UsageError(
            "this command needs --codes with every halt code since the last lift",
        ));
    }
    Ok(Command::Resume {
        codes,
        confirm_single_issuer: confirm,
    })
}

pub fn parse(args: &[String]) -> Result<Parsed, UsageError> {
    let mut i = 0;
    let mut socket = None;
    if args.first().map(String::as_str) == Some("--socket") {
        let p = args.get(1).ok_or(UsageError("--socket needs a path"))?;
        socket = Some(PathBuf::from(p));
        i = 2;
    }
    let words: Vec<&str> = args[i..].iter().map(String::as_str).take(2).collect();
    let rest_at = |n: usize| &args[(i + n).min(args.len())..];
    let command = match words.as_slice() {
        [] => return Err(UsageError("no command given")),
        ["help" | "--help" | "-h", ..] => return Ok(Parsed::Help),
        ["status", ..] => {
            let f = flags(rest_at(1), &["--redacted"])?;
            Command::Status {
                redacted: !f.is_empty(),
            }
        }
        ["resume", ..] => parse_codes(rest_at(1))?,
        ["ack", ..] => match rest_at(1) {
            [a] if a == "--list" => Command::AckList,
            [a] if a == "--position" => Command::AckPosition,
            [a] if !a.starts_with('-') => Command::AckOrder(id(a)?),
            _ => return Err(UsageError("ack takes --list, --position or one order id")),
        },
        ["key", "import"] => {
            if !rest_at(2).is_empty() {
                return Err(UsageError(
                    "this command takes no arguments; the values are typed at the prompt",
                ));
            }
            Command::KeyImport
        }
        ["passkey", "enroll"] => {
            flags(rest_at(2), &[])?;
            Command::PasskeyEnroll
        }
        ["passkey", "list"] => {
            flags(rest_at(2), &[])?;
            Command::PasskeyList
        }
        ["passkey", "revoke"] => match rest_at(2) {
            [a] => Command::PasskeyRevoke(id(a)?),
            _ => return Err(UsageError("passkey revoke takes one credential id")),
        },
        ["ledger", "init"] => Command::LedgerInit {
            recover: !flags(rest_at(2), &["--recover"])?.is_empty(),
        },
        ["ledger", "verify"] => {
            flags(rest_at(2), &[])?;
            Command::LedgerVerify
        }
        ["shadow", "report"] => Command::ShadowReport {
            redacted: !flags(rest_at(2), &["--redacted"])?.is_empty(),
        },
        ["shadow", "verify"] => {
            flags(rest_at(2), &[])?;
            Command::ShadowVerify
        }
        ["toss", "shape-check"] => {
            flags(rest_at(2), &[])?;
            Command::TossShapeCheck
        }
        _ => return Err(UsageError("unknown command")),
    };
    Ok(Parsed::Run(Invocation { socket, command }))
}

pub const USAGE: &str = "\
usage: pbl [--socket PATH] <command>

  status [--redacted]
  shadow report [--redacted]
  shadow verify
  ledger verify
  toss shape-check
  passkey list

owner terminal only (stdin must be a terminal):
  resume --codes CODE[,CODE...] [--confirm-single-issuer]
  ack --list | ack <orderId> | ack --position
  key import                       (client id and secret are typed at hidden prompts)
  passkey enroll
  passkey revoke <credentialId>
  ledger init [--recover]

The admin socket is --socket PATH, else $PBL_ADMIN_SOCKET, else the service user's pbl folder under $HOME.
";

#[cfg(test)]
mod tests {
    use super::*;

    fn p(a: &[&str]) -> Result<Parsed, UsageError> {
        parse(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }
    fn cmd(a: &[&str]) -> Command {
        match p(a).unwrap() {
            Parsed::Run(i) => i.command,
            Parsed::Help => panic!("help"),
        }
    }

    #[test]
    fn parses_every_command() {
        assert_eq!(
            cmd(&["status", "--redacted"]),
            Command::Status { redacted: true }
        );
        assert_eq!(cmd(&["status"]), Command::Status { redacted: false });
        assert_eq!(
            cmd(&[
                "resume",
                "--codes",
                "OWNER_HALT",
                "AUTH_INVALID",
                "--confirm-single-issuer"
            ]),
            Command::Resume {
                codes: vec![Code::OwnerHalt, Code::AuthInvalid],
                confirm_single_issuer: true
            }
        );
        assert_eq!(
            cmd(&[
                "resume",
                "--confirm-single-issuer",
                "--codes",
                "OWNER_HALT,IP_NOT_ALLOWED"
            ]),
            Command::Resume {
                codes: vec![Code::OwnerHalt, Code::IpNotAllowed],
                confirm_single_issuer: true
            }
        );
        assert_eq!(cmd(&["ack", "--list"]), Command::AckList);
        assert_eq!(cmd(&["ack", "O1"]), Command::AckOrder("O1".into()));
        assert_eq!(cmd(&["ack", "--position"]), Command::AckPosition);
        assert_eq!(cmd(&["key", "import"]), Command::KeyImport);
        assert_eq!(
            cmd(&["passkey", "revoke", "c"]),
            Command::PasskeyRevoke("c".into())
        );
        assert_eq!(
            cmd(&["ledger", "init", "--recover"]),
            Command::LedgerInit { recover: true }
        );
        assert_eq!(
            cmd(&["shadow", "report"]),
            Command::ShadowReport { redacted: false }
        );
        assert_eq!(cmd(&["toss", "shape-check"]), Command::TossShapeCheck);
    }

    #[test]
    fn rejects_repeats_unknowns_and_flag_like_ids() {
        assert!(p(&["status", "--redacted", "--redacted"]).is_err());
        assert!(p(&["ack", "-x"]).is_err());
        assert!(p(&["ack", "a b"]).is_err());
        assert!(p(&["resume", "--codes", "OWNER_HALT", "--codes", "AUTH_INVALID"]).is_err());
        assert!(p(&["resume", "OWNER_HALT"]).is_err());
        assert!(p(&["--socket"]).is_err());
    }

    #[test]
    fn errors_never_echo_arguments() {
        for a in [
            &["key", "import", "SECRETVALUE"][..],
            &["ack", "--SECRETVALUE"],
            &["resume", "--codes", "SECRETVALUE"],
            &["bogus", "SECRETVALUE"],
            &["status", "SECRETVALUE"],
        ] {
            let e = p(a).unwrap_err();
            assert!(!e.0.contains("SECRETVALUE"), "{a:?}");
        }
    }
}
