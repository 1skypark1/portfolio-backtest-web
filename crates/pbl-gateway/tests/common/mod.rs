//! Test harness: a fake Toss server, a real ledger in a temporary folder and a gateway wired to both. Nothing here touches
//! a real account, key or ledger; every value is synthetic.
#![allow(dead_code)]

use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::event::{Event, Genesis};
use pbl_account::target::{Policy, Rule, Target, TargetAsset};
use pbl_account::time::Millis;
use pbl_gateway::broker::Broker;
use pbl_gateway::clock::ManualGwClock;
use pbl_gateway::core::Core;
use pbl_gateway::engine::{CheckReport, Gateway, TossTokenControl};
use pbl_gateway::nytime;
use pbl_gateway::push::RecordingPush;
use pbl_gateway::schedule::CheckKind;
use pbl_gateway::settings::Settings;
use pbl_toss::{ClientCredentials, HostPolicy, Secret, SystemClock, TokenLock, TossClient};
use pbl_toss_fake::{Control, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, Scenario, Server};
use std::path::PathBuf;
use std::sync::Arc;

/// 2026-11-04 16:00 UTC = 11:00 in New York (EST): inside the fake's standard 09:30-16:00 session, cutoff 15:00 New York.
pub const T0: i64 = 1_793_808_000_000;

pub struct Harness {
    pub dir: PathBuf,
    pub gw: Arc<Gateway>,
    pub server: Server,
    pub ctl: Control,
    pub clock: Arc<ManualGwClock>,
    pub push: Arc<RecordingPush>,
}

pub fn tempdir(tag: &str) -> PathBuf {
    let mut b = [0u8; 8];
    getrandom::fill(&mut b).unwrap();
    let p = std::env::temp_dir().join(format!(
        "pbl-gw-it-{tag}-{}",
        b.iter().map(|x| format!("{x:02x}")).collect::<String>()
    ));
    std::fs::create_dir_all(&p).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    p.canonicalize().unwrap()
}

pub fn settings_json() -> &'static str {
    r#"{"origin":"https://pbl.example.ts.net","rpId":"pbl.example.ts.net","checkIntervalMin":30}"#
}

pub fn target_3() -> Target {
    let a = |s: &str, w: u32| TargetAsset {
        symbol: s.into(),
        weight_bp: w,
        lower_bp: None,
        upper_bp: None,
    };
    Target {
        assets: vec![a("QQQ", 3000), a("SPY", 5000), a("TLT", 2000)],
        rule: Rule::Band {
            band_bp: 500,
            policy: Policy::Full,
        },
        cooldown_hours: 0,
    }
}

pub fn create_ledger(dir: &std::path::Path, now_ms: i64) {
    let genesis = Genesis {
        recovered: false,
        creation_trading_date: nytime::ny_date(Millis(now_ms)),
    };
    let payload = canon::jcs(&genesis).unwrap();
    pbl_ledger::Ledger::init(dir, now_ms, 1, &payload).unwrap();
}

/// Starts the fake with `scenario`, creates a new ledger at `T0` and wires a gateway to both.
pub async fn start(scenario: Scenario) -> Harness {
    start_at(scenario, T0).await
}

pub async fn start_at(scenario: Scenario, now_ms: i64) -> Harness {
    let server = pbl_toss_fake::start(scenario).await;
    let ctl = server.control();
    let dir = tempdir("gw");
    create_ledger(&dir, now_ms);
    let core = Core::open(&dir).unwrap();
    let settings: Settings = serde_json::from_str(settings_json()).unwrap();
    let clock = Arc::new(ManualGwClock::new(now_ms));
    let push = Arc::new(RecordingPush::default());
    let gw = Arc::new(Gateway::new(core, settings, clock.clone(), push.clone()));
    gw.sync_config();
    let cfg = pbl_toss::Config::new(&server.base_url(), HostPolicy::loopback_http_for_tests()).unwrap();
    let creds = ClientCredentials::new(Secret::new(FAKE_CLIENT_ID), Secret::new(FAKE_CLIENT_SECRET));
    let lock = TokenLock::acquire(&dir.join("token.lock")).unwrap();
    let client = Arc::new(TossClient::new(cfg, creds, lock, Arc::new(SystemClock::new())).unwrap());
    let c2 = client.clone();
    tokio::task::spawn_blocking(move || c2.authenticate().unwrap()).await.unwrap();
    let api: Arc<dyn pbl_toss::ReadApi + Send + Sync> = client.clone();
    gw.set_broker(
        Arc::new(Broker::new(api, None)),
        Some(Arc::new(TossTokenControl(client))),
    );
    Harness {
        dir,
        gw,
        server,
        ctl,
        clock,
        push,
    }
}

impl Harness {
    /// Runs one check on a blocking thread (the broker client is blocking).
    pub async fn check(&self, kind: CheckKind) -> CheckReport {
        let gw = self.gw.clone();
        tokio::task::spawn_blocking(move || gw.run_check(kind))
            .await
            .unwrap()
    }

    /// Moves both the gateway's clock and the fake's clock forward.
    pub fn advance(&self, ms: i64) {
        self.clock.advance(ms);
        self.ctl.advance_clock_ms(ms);
    }

    pub fn events(&self) -> Vec<(u64, Millis, Event)> {
        let core = self.gw.core.lock().unwrap();
        core.log_events(0, 10_000).unwrap()
    }

    pub fn kinds(&self) -> Vec<String> {
        self.events().iter().map(|(_, _, e)| e.kind().to_string()).collect()
    }

    pub fn halt_codes(&self) -> Vec<Code> {
        self.gw.core.lock().unwrap().all_halt_codes()
    }

    pub fn count(&self, kind: &str) -> usize {
        self.events().iter().filter(|(_, _, e)| e.kind() == kind).count()
    }

    /// Past `listGraceSec` since the ledger was created, so the first reconcile may run (L8).
    pub fn past_first_reconcile_grace(&self) {
        self.advance(121_000);
    }
}
