//! Starting the service (section 8.2): the refusals, the wiring and the beat.
//!
//! Order matters. The storage folder and the settings are checked first, then the token lock (a second gateway on the same
//! machine must not even read the ledger), then the ledger (never created here, L8), and only then the network side comes up.

use crate::admin::{self, Admin, KeyHandler};
use crate::authn::WebauthnAuthn;
use crate::broker::Broker;
use crate::clock::{GwClock, SystemGwClock};
use crate::core::Core;
use crate::engine::{Gateway, TokenControl, TossTokenControl};
use crate::http::{self, App};
use crate::keys::KeyStore;
use crate::push::{PushOut, WebPush};
use crate::session::AuthState;
use crate::settings::{self, Settings};
use pbl_account::code::Code;
use pbl_toss::{ClientCredentials, HostPolicy, Secret, TokenLock, TossClient};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The only broker host the service ever talks to with a token (section 8.2 "네트워크").
pub const TOSS_BASE: &str = "https://openapi.tossinvest.com";
const BEAT: Duration = Duration::from_secs(15);

/// Brings the broker client up from stored credentials. Holds the token lock until a client takes it.
pub struct BrokerWiring {
    gw: Arc<Gateway>,
    lock: Mutex<Option<TokenLock>>,
    keys: Arc<dyn KeyStore>,
}

impl BrokerWiring {
    fn build(&self, id: &str, secret: &str) -> Result<(), &'static str> {
        let lock = self
            .lock
            .lock()
            .unwrap()
            .take()
            .ok_or("client-already-running")?;
        let cfg =
            pbl_toss::Config::new(TOSS_BASE, HostPolicy::production()).map_err(|_| "config")?;
        let creds = ClientCredentials::new(Secret::new(id), Secret::new(secret));
        let client =
            Arc::new(TossClient::with_system_clock(cfg, creds, lock).map_err(|_| "config")?);
        let api: Arc<dyn pbl_toss::ReadApi + Send + Sync> = client.clone();
        let token: Arc<dyn TokenControl> = Arc::new(TossTokenControl(client));
        self.gw.set_broker(
            Arc::new(Broker::new(api, self.gw.settings.account_seq)),
            Some(token),
        );
        Ok(())
    }
}

impl KeyHandler for BrokerWiring {
    fn import(&self, id: &str, secret: &str) -> Result<(), &'static str> {
        if id.is_empty() || secret.is_empty() {
            return Err("empty-credentials");
        }
        self.keys
            .save_toss(id, secret)
            .map_err(|_| "keychain-unavailable")?;
        // a second import while a client runs would need the token lock back; replacing keys takes a restart
        self.build(id, secret)
    }
}

pub struct Options {
    pub dir: PathBuf,
    pub keys: Arc<dyn KeyStore>,
    pub clock: Arc<dyn GwClock>,
}

pub struct Running {
    pub gw: Arc<Gateway>,
    pub app: Arc<App>,
    pub http_addr: std::net::SocketAddr,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Running {
    pub fn stop(self) {
        for t in self.tasks {
            t.abort();
        }
    }

    /// Waits until the process is told to stop.
    pub async fn wait(self) {
        let _ = tokio::signal::ctrl_c().await;
        self.stop();
    }
}

/// The push sender and the public key the app subscribes with.
fn vapid(opts: &Options, subject: &str) -> Option<(pbl_notify::Sender, String)> {
    let raw = match opts.keys.load_vapid() {
        Ok(Some(k)) => k,
        Ok(None) => {
            let k = pbl_notify::VapidKey::generate_private_bytes().ok()?;
            opts.keys.save_vapid(&k).ok()?;
            k.to_vec()
        }
        Err(_) => return None,
    };
    let key = pbl_notify::VapidKey::from_private_bytes(&raw, subject).ok()?;
    let public = key.public_key_b64();
    Some((pbl_notify::Sender::new(key), public))
}

/// Starts everything. `Err(code)` is a section 8.14 start refusal; nothing is left running.
pub async fn start(opts: Options) -> Result<Running, Code> {
    let dir = settings::check_storage(&opts.dir)?;
    let settings = Settings::load(&dir)?;
    // the app folder is served without a login: it must not contain the storage folder (passkeys, sessions, settings) or be inside it
    if let Some(app) = settings.app_dir.as_deref() {
        let app = std::fs::canonicalize(app).map_err(|_| Code::ConfigInvalid)?;
        if app.starts_with(&dir) || dir.starts_with(&app) {
            return Err(Code::ConfigInvalid);
        }
    }
    let lock = TokenLock::acquire(&dir.join("token.lock")).map_err(|e| match e {
        pbl_toss::TokenLockError::Held => Code::TokenLockHeld,
        _ => Code::ConfigInvalid,
    })?;
    let core = Core::open(&dir).map_err(|e| {
        crate::logline(&format!("START {}", e.code()));
        e.code()
    })?;
    let push = Arc::new(WebPush::open(&dir));
    if let Some(sender) = vapid(
        &opts,
        settings
            .vapid_subject
            .as_deref()
            .unwrap_or("mailto:owner@example.invalid"),
    ) {
        push.set_sender(sender.0);
        push.set_public_key(sender.1);
    }
    let push_out: Arc<dyn PushOut> = push.clone();
    let gw = Arc::new(Gateway::new(
        core,
        settings.clone(),
        opts.clock.clone(),
        push_out,
    ));
    gw.sync_config();
    let wiring = Arc::new(BrokerWiring {
        gw: gw.clone(),
        lock: Mutex::new(Some(lock)),
        keys: opts.keys.clone(),
    });
    match opts.keys.load_toss() {
        Ok(Some((id, secret))) => {
            if wiring.build(&id, &secret).is_err() {
                crate::logline("START BROKER_NOT_BUILT");
            }
        }
        Ok(None) => crate::logline("START NO_KEYS"),
        Err(_) => crate::logline("START KEYCHAIN_UNAVAILABLE"),
    }
    let authn =
        WebauthnAuthn::new(&settings.rp_id, &settings.origin).map_err(|_| Code::ConfigInvalid)?;
    let auth = AuthState::open(&dir);
    {
        let core = gw.core.lock().unwrap();
        auth.sync_revoked(
            core.view
                .credentials
                .iter()
                .filter(|(_, revoked)| **revoked)
                .map(|(id, _)| id),
        );
    }
    let app = Arc::new(App {
        gw: gw.clone(),
        auth,
        authn: Box::new(authn),
        webpush: push,
    });
    let addr = settings.bind_addr().ok_or(Code::ConfigInvalid)?;
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|_| Code::ConfigInvalid)?;
    let http_addr = listener.local_addr().map_err(|_| Code::ConfigInvalid)?;
    let sock = admin::bind(&dir).await?;
    let admin_state = Arc::new(Admin {
        app: app.clone(),
        keys: wiring,
    });
    let mut tasks = Vec::new();
    let router = http::router(app.clone());
    tasks.push(tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    }));
    tasks.push(tokio::spawn(admin::serve(admin_state, sock, dir.clone())));
    let beat_gw = gw.clone();
    tasks.push(tokio::spawn(async move {
        let mut tick = tokio::time::interval(BEAT);
        loop {
            tick.tick().await;
            let g = beat_gw.clone();
            let _ = tokio::task::spawn_blocking(move || g.tick()).await;
        }
    }));
    crate::logline("STARTED");
    Ok(Running {
        gw,
        app,
        http_addr,
        tasks,
    })
}

/// The default storage folder of the service user (section 8.2).
pub fn default_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| Path::new(&h).join("Library/Application Support/pbl"))
}

pub fn system_clock() -> Arc<dyn GwClock> {
    Arc::new(SystemGwClock)
}
