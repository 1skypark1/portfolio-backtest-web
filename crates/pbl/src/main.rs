//! Owner CLI entry point. All logic lives in the library so tests can drive it without a terminal.

use pbl::run::{Config, StdTerminal, default_dir, default_socket, run};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The running user's id, from `/usr/bin/id -u` (no libc dependency). `None` makes the commands that need it refuse.
fn running_uid() -> Option<u32> {
    let out = Command::new("/usr/bin/id")
        .arg("-u")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8(out.stdout).ok()?.trim().parse().ok()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn main() {
    let Some(args) = std::env::args_os()
        .skip(1)
        .map(|a| a.into_string().ok())
        .collect::<Option<Vec<String>>>()
    else {
        eprintln!("pbl: arguments must be valid UTF-8");
        std::process::exit(2);
    };
    let cfg = Config {
        default_socket: default_socket(
            std::env::var_os("PBL_ADMIN_SOCKET"),
            std::env::var_os("HOME"),
        ),
        default_dir: default_dir(std::env::var_os("PBL_DIR"), std::env::var_os("HOME")),
        timeout: Duration::from_secs(120),
        poll: Duration::from_secs(2),
        now_ms: now_ms(),
        uid: running_uid,
    };
    let code = run(
        &args,
        &cfg,
        &mut StdTerminal,
        &mut std::io::stdout(),
        &mut std::io::stderr(),
    );
    std::process::exit(code);
}
