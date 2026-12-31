//! The gateway service for the browser tests (e2e/forecast-save.spec.ts): the same `run::start` the `pbl-gateway` binary
//! calls, on a new ledger in a temporary folder, with a fake broker, keys held in memory and a socket this process binds.
//! The binary itself takes its socket from launchd and nothing else, so it cannot run in a test. Everything is made up;
//! nothing here reads a real storage folder, keychain or broker.
//!
//! Usage: `e2e_gateway <built app dir> <data dir>`. It prints one line `PORT <port> DIR <storage folder>`, then answers
//! one line for each line of input: `code` gives a passkey enrollment code, `approve` approves the waiting passkey (what
//! the owner does at the Mac). It stops and removes its folder when the input ends.

use pbl_account::canon;
use pbl_account::event::Genesis;
use pbl_account::time::Millis;
use pbl_gateway::broker::Broker;
use pbl_gateway::clock::{GwClock, SystemGwClock};
use pbl_gateway::engine::TossTokenControl;
use pbl_gateway::keys::{KeyStore, MemoryKeyStore};
use pbl_gateway::nytime;
use pbl_gateway::run::{self, BrokerFactory, Options};
use pbl_toss::{ClientCredentials, HostPolicy, Secret, SystemClock, TokenLock, TossClient};
use pbl_toss_fake::{FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, Scenario};
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// The origin the tests open the app at; a TLS proxy in front of this process stands in for Tailscale Serve.
const HOST: &str = "pbl.example.ts.net";

#[tokio::main(flavor = "multi_thread")]
async fn main() {
    let mut args = std::env::args().skip(1);
    let (Some(app_dir), Some(data_dir)) = (args.next(), args.next()) else {
        eprintln!("usage: e2e_gateway <built app dir> <data dir>");
        std::process::exit(2);
    };
    let dir = storage_folder();
    // also removes the folder when a step below panics before the service stops
    let _cleanup = RemoveOnDrop(dir.clone());
    let settings = serde_json::json!({
        "origin": format!("https://{HOST}"),
        "rpId": HOST,
        "bind": "127.0.0.1:0",
        "appDir": app_dir,
        "dataDir": data_dir,
    });
    std::fs::write(dir.join("settings.json"), settings.to_string()).expect("settings");
    create_ledger(&dir);

    let fake = pbl_toss_fake::start(Scenario::baseline()).await;
    let base = fake.base_url();
    let keys = Arc::new(MemoryKeyStore::default());
    keys.save_toss(FAKE_CLIENT_ID, FAKE_CLIENT_SECRET)
        .expect("keys in memory");
    let factory: BrokerFactory = Arc::new(move |id, secret, lock: TokenLock, seq| {
        let cfg = pbl_toss::Config::new(&base, HostPolicy::loopback_http_for_tests())
            .map_err(|_| "config")?;
        let creds = ClientCredentials::new(Secret::new(id), Secret::new(secret));
        let client = Arc::new(
            TossClient::new(cfg, creds, lock, Arc::new(SystemClock::new()))
                .map_err(|_| "config")?,
        );
        let api: Arc<dyn pbl_toss::ReadApi + Send + Sync> = client.clone();
        Ok((
            Arc::new(Broker::new(api, seq)),
            Arc::new(TossTokenControl(client)) as _,
        ))
    });
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("a loopback port");
    let running = run::start(Options {
        dir: dir.clone(),
        keys,
        clock: Arc::new(SystemGwClock),
        broker_factory: Some(factory),
        sockets: Ok(vec![listener.into()]),
    })
    .await
    .expect("the service starts");

    say(&format!(
        "PORT {} DIR {}",
        running.http_addr.port(),
        dir.display()
    ));
    let app = running.app.clone();
    tokio::task::spawn_blocking(move || {
        for line in std::io::stdin().lock().lines() {
            let now = SystemGwClock.now().0;
            match line.expect("input").trim() {
                "code" => say(&app.auth.issue_enroll_code(now).0),
                "approve" => match app.auth.pending(now) {
                    Some((fingerprint, _)) => {
                        let answer = pbl_gateway::admin::approve_enrollment(&app, &fingerprint);
                        say(if answer == (pbl_account::admin::Response::Ok {}) {
                            "OK"
                        } else {
                            "REFUSED"
                        });
                    }
                    None => say("NONE"),
                },
                _ => say("?"),
            }
        }
    })
    .await
    .expect("input loop");
    running.shutdown().await;
}

struct RemoveOnDrop(PathBuf);

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn say(line: &str) {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{line}").expect("output");
    out.flush().expect("output");
}

/// A new folder only this user can read, as the service requires (section 8.2).
fn storage_folder() -> PathBuf {
    let mut b = [0u8; 8];
    getrandom::fill(&mut b).expect("random");
    let name: String = b.iter().map(|x| format!("{x:02x}")).collect();
    let path = std::env::temp_dir().join(format!("pbl-e2e-{name}"));
    std::fs::create_dir(&path).expect("a temporary folder");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))
            .expect("permissions");
    }
    path.canonicalize().expect("canonical")
}

fn create_ledger(dir: &Path) {
    let now = SystemGwClock.now().0;
    let genesis = Genesis {
        recovered: false,
        creation_trading_date: nytime::ny_date(Millis(now)),
    };
    let payload = canon::jcs(&genesis).expect("genesis");
    pbl_ledger::Ledger::init(dir, now, 1, &payload).expect("a new ledger in the temporary folder");
}
