//! `pbl-gateway`: the service. One argument matters: `--dir <folder>`, the service user's storage folder (default
//! `~/Library/Application Support/pbl`). Everything else is in `settings.json` there. The exit status is 0 only for a clean stop;
//! a start refusal prints its section 8.14 code and exits 2 (launchd keeps the service down instead of restarting a
//! misconfigured one in a loop).

use pbl_gateway::keys::MacKeychain;
use pbl_gateway::run::{self, Options};
use std::path::PathBuf;
use std::sync::Arc;

#[tokio::main]
async fn main() {
    let mut dir: Option<PathBuf> = None;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--dir" => dir = args.next().map(PathBuf::from),
            "--version" => {
                println!("pbl-gateway {}", env!("CARGO_PKG_VERSION"));
                return;
            }
            other => {
                eprintln!("pbl-gateway: unknown argument {other}");
                std::process::exit(2);
            }
        }
    }
    let Some(dir) = dir.or_else(run::default_dir) else {
        eprintln!("pbl-gateway: no storage folder (set --dir or HOME)");
        std::process::exit(2);
    };
    let opts = Options {
        dir,
        keys: Arc::new(MacKeychain::new("pbl-gateway")),
        clock: run::system_clock(),
        broker_factory: None,
    };
    match run::start(opts).await {
        Ok(running) => running.wait().await,
        Err(code) => {
            eprintln!("pbl-gateway: {code}");
            std::process::exit(2);
        }
    }
}
