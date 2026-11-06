//! Hand-written argument parsing. Errors are fixed strings: an argument is never echoed back, because a mistyped secret
//! or order id must not end up in a terminal log.

use pbl_account::code::Code;
use pbl_account::time::TradingDate;
use std::path::PathBuf;
use std::str::FromStr;

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Status {
        redacted: bool,
    },
    /// The Mac halt (`by = owner-mac`, H2).
    Halt,
    /// Ends every session (W3, `SESSIONS_REVOKED`).
    SessionsRevoke,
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
    /// Works in the storage folder, not through the socket (the gateway cannot run without a ledger).
    LedgerInit {
        recover: bool,
        trading_date: TradingDate,
    },
    /// `offline` reads the folder read-only; otherwise it asks the running gateway.
    LedgerVerify {
        offline: bool,
    },
    ShadowReport {
        redacted: bool,
    },
    ShadowVerify,
    TossShapeCheck,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Invocation {
    pub socket: Option<PathBuf>,
    pub dir: Option<PathBuf>,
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

fn parse_ledger_init(rest: &[String]) -> Result<Command, UsageError> {
    let mut recover = false;
    let mut date = None;
    let mut it = rest.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--recover" if !recover => recover = true,
            "--trading-date" if date.is_none() => {
                let v = it
                    .next()
                    .ok_or(UsageError("--trading-date needs a date (YYYY-MM-DD)"))?;
                date =
                    Some(TradingDate::parse(v).ok_or(UsageError("invalid --trading-date value"))?);
            }
            _ => return Err(UsageError("unexpected argument")),
        }
    }
    let trading_date = date.ok_or(UsageError(
        "ledger init needs --trading-date YYYY-MM-DD (the last New York trading day on or before today)",
    ))?;
    Ok(Command::LedgerInit {
        recover,
        trading_date,
    })
}

pub fn parse(args: &[String]) -> Result<Parsed, UsageError> {
    let mut i = 0;
    let mut socket = None;
    let mut dir = None;
    // Global options come first, each at most once, in any order.
    loop {
        match args.get(i).map(String::as_str) {
            Some("--socket") if socket.is_none() => {
                let p = args.get(i + 1).ok_or(UsageError("--socket needs a path"))?;
                socket = Some(PathBuf::from(p));
                i += 2;
            }
            Some("--dir") if dir.is_none() => {
                let p = args.get(i + 1).ok_or(UsageError("--dir needs a path"))?;
                dir = Some(PathBuf::from(p));
                i += 2;
            }
            _ => break,
        }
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
        ["halt", ..] => {
            flags(rest_at(1), &[])?;
            Command::Halt
        }
        ["sessions", "revoke"] => {
            flags(rest_at(2), &[])?;
            Command::SessionsRevoke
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
        ["ledger", "init"] => parse_ledger_init(rest_at(2))?,
        ["ledger", "verify"] => Command::LedgerVerify {
            offline: !flags(rest_at(2), &["--offline"])?.is_empty(),
        },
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
    Ok(Parsed::Run(Invocation {
        socket,
        dir,
        command,
    }))
}

pub const USAGE: &str = "\
usage: pbl [--socket PATH] [--dir PATH] <command>

  status [--redacted]
  halt                             (stops checks and plans; lifting it is `resume --codes OWNER_HALT`)
  sessions revoke                  (logs every phone out; a passkey login is needed again)
  shadow report [--redacted]
  shadow verify
  ledger verify [--offline]        (--offline reads the storage folder read-only; no gateway needed)
  toss shape-check
  passkey list

owner terminal only (stdin must be a terminal):
  resume --codes CODE[,CODE...] [--confirm-single-issuer]
  ack --list | ack <orderId> | ack --position
  key import                       (client id and secret are typed at hidden prompts)
  passkey enroll                   (prints a code for the phone, waits for its registration, shows the new passkey's
                                    fingerprint and activates it only when you type yes)
  passkey revoke <credentialId>
  ledger init --trading-date YYYY-MM-DD [--recover]
                                   (works in the storage folder with the gateway stopped; the date is the last
                                    New York trading day on or before today; when unsure, name an earlier
                                    trading day, which only widens the first reconcile)

The admin socket is --socket PATH, else $PBL_ADMIN_SOCKET, else the service user's pbl folder under $HOME.
The storage folder (ledger init, ledger verify --offline) is --dir PATH, else $PBL_DIR, else that same pbl folder.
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
        let d = TradingDate::parse("2026-11-06").unwrap();
        assert_eq!(
            cmd(&[
                "ledger",
                "init",
                "--recover",
                "--trading-date",
                "2026-11-06"
            ]),
            Command::LedgerInit {
                recover: true,
                trading_date: d
            }
        );
        assert_eq!(
            cmd(&["ledger", "init", "--trading-date", "2026-11-06"]),
            Command::LedgerInit {
                recover: false,
                trading_date: d
            }
        );
        assert_eq!(
            cmd(&["ledger", "verify"]),
            Command::LedgerVerify { offline: false }
        );
        assert_eq!(
            cmd(&["ledger", "verify", "--offline"]),
            Command::LedgerVerify { offline: true }
        );
        assert_eq!(
            cmd(&["shadow", "report"]),
            Command::ShadowReport { redacted: false }
        );
        assert_eq!(cmd(&["toss", "shape-check"]), Command::TossShapeCheck);
        assert_eq!(cmd(&["halt"]), Command::Halt);
        assert_eq!(cmd(&["sessions", "revoke"]), Command::SessionsRevoke);
    }

    #[test]
    fn rejects_repeats_unknowns_and_flag_like_ids() {
        assert!(p(&["status", "--redacted", "--redacted"]).is_err());
        assert!(p(&["ack", "-x"]).is_err());
        assert!(p(&["ack", "a b"]).is_err());
        assert!(p(&["resume", "--codes", "OWNER_HALT", "--codes", "AUTH_INVALID"]).is_err());
        assert!(p(&["resume", "OWNER_HALT"]).is_err());
        assert!(p(&["--socket"]).is_err());
        assert!(p(&["ledger", "init"]).is_err(), "the date is required");
        assert!(p(&["ledger", "init", "--trading-date"]).is_err());
        assert!(p(&["ledger", "init", "--trading-date", "2026-02-30"]).is_err());
        assert!(
            p(&[
                "ledger",
                "init",
                "--trading-date",
                "2026-11-06",
                "--trading-date",
                "2026-11-05"
            ])
            .is_err()
        );
        assert!(
            p(&[
                "ledger",
                "init",
                "--recover",
                "--recover",
                "--trading-date",
                "2026-11-06"
            ])
            .is_err()
        );
        assert!(p(&["ledger", "verify", "--offline", "--offline"]).is_err());
        assert!(p(&["--dir", "/a", "--dir", "/b", "status"]).is_err());
        assert!(p(&["halt", "now"]).is_err());
        assert!(p(&["sessions"]).is_err());
        assert!(p(&["sessions", "revoke", "all"]).is_err());
    }

    #[test]
    fn global_options_come_first_in_any_order() {
        let inv = |a: &[&str]| match p(a).unwrap() {
            Parsed::Run(i) => i,
            Parsed::Help => panic!("help"),
        };
        let a = inv(&["--dir", "/d", "--socket", "/s", "status"]);
        assert_eq!(a.dir, Some(PathBuf::from("/d")));
        assert_eq!(a.socket, Some(PathBuf::from("/s")));
        let b = inv(&["--socket", "/s", "--dir", "/d", "status"]);
        assert_eq!((a.dir, a.socket), (b.dir, b.socket));
        assert!(
            p(&["status", "--dir", "/d"]).is_err(),
            "not after the command"
        );
    }

    #[test]
    fn errors_never_echo_arguments() {
        for a in [
            &["key", "import", "SECRETVALUE"][..],
            &["ack", "--SECRETVALUE"],
            &["resume", "--codes", "SECRETVALUE"],
            &["bogus", "SECRETVALUE"],
            &["status", "SECRETVALUE"],
            &["ledger", "init", "--trading-date", "SECRETVALUE"],
        ] {
            let e = p(a).unwrap_err();
            assert!(!e.0.contains("SECRETVALUE"), "{a:?}");
        }
    }
}
