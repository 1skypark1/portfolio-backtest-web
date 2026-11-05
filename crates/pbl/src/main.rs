//! Owner CLI entry point. All logic lives in the library so tests can drive it without a terminal.

use pbl::run::{Config, StdTerminal, default_socket, run};
use std::time::Duration;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cfg = Config {
        default_socket: default_socket(
            std::env::var_os("PBL_ADMIN_SOCKET"),
            std::env::var_os("HOME"),
        ),
        timeout: Duration::from_secs(120),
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
