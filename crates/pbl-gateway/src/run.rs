//! Starting the service (section 8.2): the refusals, the wiring and the beat.
//!
//! Order matters. The storage folder and the settings are checked first, then the socket launchd handed over (the service
//! never binds its port itself, see [`crate::launchd`]), then the token lock (a second gateway on the same machine must not
//! even read the ledger), then the ledger (never created here, L8), and only then the network side comes up.

use crate::admin::{self, Admin, KeyHandler};
use crate::authn::WebauthnAuthn;
use crate::broker::Broker;
use crate::clock::{GwClock, SystemGwClock};
use crate::core::Core;
use crate::engine::{Gateway, TokenControl, TossTokenControl};
use crate::http::{self, App};
use crate::keys::KeyStore;
use crate::life_plan::LifePlan;
use crate::push::{PushOut, WebPush};
use crate::session::AuthState;
use crate::settings::{self, ConfigRefusal, Settings};
use pbl_account::code::Code;
use pbl_account::event::{Event, SessionsRevoked};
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
    factory: Option<BrokerFactory>,
    dir: PathBuf,
    /// A broker client is up and owns the token lock.
    client_up: std::sync::atomic::AtomicBool,
}

/// Builds the broker client from credentials and the token lock. `None` in [`Options`] means the production one (the broker's
/// own host, nothing else); a test gives its own, which is a library-level seam: `main.rs` never sets it.
pub type BrokerFactory = Arc<
    dyn Fn(
            &str,
            &str,
            TokenLock,
            Option<i64>,
        ) -> Result<(Arc<Broker>, Arc<dyn TokenControl>), &'static str>
        + Send
        + Sync,
>;

fn production_broker(
    id: &str,
    secret: &str,
    lock: TokenLock,
    account_seq: Option<i64>,
) -> Result<(Arc<Broker>, Arc<dyn TokenControl>), &'static str> {
    let cfg = pbl_toss::Config::new(TOSS_BASE, HostPolicy::production()).map_err(|_| "config")?;
    let creds = ClientCredentials::new(Secret::new(id), Secret::new(secret));
    let client = Arc::new(TossClient::with_system_clock(cfg, creds, lock).map_err(|_| "config")?);
    let api: Arc<dyn pbl_toss::ReadApi + Send + Sync> = client.clone();
    let token: Arc<dyn TokenControl> = Arc::new(TossTokenControl(client));
    Ok((Arc::new(Broker::new(api, account_seq)), token))
}

impl BrokerWiring {
    fn build(&self, id: &str, secret: &str) -> Result<(), &'static str> {
        let lock = self
            .lock
            .lock()
            .unwrap()
            .take()
            .ok_or("stored-restart-required")?;
        let built = match &self.factory {
            Some(f) => f(id, secret, lock, self.gw.settings.account_seq),
            None => production_broker(id, secret, lock, self.gw.settings.account_seq),
        };
        let (broker, token) = match built {
            Ok(b) => b,
            Err(reason) => {
                // the lock went into the failed build and was dropped with it; this process keeps holding it (section 8.2) so
                // that the next import can try again
                if let Ok(lock) = TokenLock::acquire(&self.dir.join("token.lock")) {
                    *self.lock.lock().unwrap() = Some(lock);
                }
                return Err(reason);
            }
        };
        self.gw.set_broker(broker, Some(token));
        self.client_up
            .store(true, std::sync::atomic::Ordering::SeqCst);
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
        // Replacing the keys of a running client would mean giving up the token lock and issuing a token with keys nobody has
        // tried, with the old client already gone. The safe order is the owner's: the new keys are stored (above) and the service
        // is restarted, which builds the client from them and issues the one new token. The answer says so.
        if self.client_up.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("stored-restart-required");
        }
        self.build(id, secret)
    }
}

pub struct Options {
    pub dir: PathBuf,
    pub keys: Arc<dyn KeyStore>,
    pub clock: Arc<dyn GwClock>,
    /// `None` in the service. Tests give a factory that points the client at a fake server.
    pub broker_factory: Option<BrokerFactory>,
    /// What launchd handed over for the HTTP listener (`main.rs` asks launchd and nothing else). Tests hand a socket they bound;
    /// either way it must be the one configured loopback socket, or the service does not start.
    pub sockets: Result<Vec<std::os::fd::OwnedFd>, crate::launchd::ActivateError>,
}

pub struct Running {
    pub gw: Arc<Gateway>,
    pub app: Arc<App>,
    pub http_addr: std::net::SocketAddr,
    dir: PathBuf,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Running {
    /// Stops the listeners and the beat at once and removes the admin socket. The ledger needs no flush: every event is durable
    /// when it is committed, and a halt that it refused is in its own file (L3).
    pub fn stop(self) {
        for t in self.tasks {
            t.abort();
        }
        let _ = std::fs::remove_file(self.dir.join(crate::admin::SOCKET_FILE));
    }

    /// The orderly stop: no new connections or beats, a check in flight is given up to ten seconds to finish its writes, a halt
    /// the ledger could not take earlier gets one more try, then the socket goes. A halt that is refused again, or that a slower
    /// check raises after this, is in the file the next start reads (L3). Dropping the gateway afterwards releases the ledger and
    /// the token lock.
    pub async fn shutdown(self) {
        for t in &self.tasks {
            t.abort();
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            if self.gw.check_gate.try_lock().is_ok() || std::time::Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        {
            let mut core = self.gw.core.lock().unwrap();
            let now = self.gw.clock.now(); // under the lock, like the actions in `ops`
            core.flush_system_halts(now); // the next start announces it (H6)
        }
        crate::logline("STOPPED");
        self.stop();
    }

    /// Waits until the process is told to stop (SIGINT from a terminal, SIGTERM from `launchctl bootout`), then shuts down.
    pub async fn wait(self) {
        use tokio::signal::unix::{SignalKind, signal};
        // both handlers exist before the first wait, so a signal that arrives right after start is not lost
        let term = signal(SignalKind::terminate());
        let int = signal(SignalKind::interrupt());
        match (term, int) {
            (Ok(mut term), Ok(mut int)) => {
                tokio::select! {
                    _ = term.recv() => {}
                    _ = int.recv() => {}
                }
            }
            _ => {
                let _ = tokio::signal::ctrl_c().await;
            }
        }
        self.shutdown().await;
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
    start_with_reason(opts)
        .await
        .map_err(|refusal| refusal.code)
}

#[derive(Debug)]
pub struct StartRefusal {
    code: Code,
    reason: Option<ConfigRefusal>,
}

impl std::fmt::Display for StartRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.code)?;
        if let Some(reason) = self.reason {
            write!(f, " reason={reason}")?;
        }
        Ok(())
    }
}

impl StartRefusal {
    fn with_config_reason(code: Code, reason: ConfigRefusal) -> Self {
        Self {
            code,
            reason: (code == Code::ConfigInvalid).then_some(reason),
        }
    }
}

impl From<ConfigRefusal> for StartRefusal {
    fn from(reason: ConfigRefusal) -> Self {
        Self::with_config_reason(Code::ConfigInvalid, reason)
    }
}

/// Starts the service with a fixed diagnostic for the binary to log on refusal.
pub async fn start_with_reason(mut opts: Options) -> Result<Running, StartRefusal> {
    // what launchd handed over is held first, so that every refusal below drains its queue (launchd would otherwise start
    // the refusing service again each throttle interval); taken out of the options so nothing else can reach the descriptors
    let handed = crate::launchd::Taken::hold(std::mem::replace(
        &mut opts.sockets,
        Err(crate::launchd::ActivateError::AlreadyActivated),
    ));
    let dir = settings::check_storage_with_reason(&opts.dir)?;
    let settings = Settings::load_with_reason(&dir)?;
    // the app folder is served without a login: it must not contain the storage folder (passkeys, sessions, settings) or be inside it
    if let Some(app) = settings.app_dir.as_deref() {
        let app = std::fs::canonicalize(app).map_err(|_| ConfigRefusal::AppDirUnavailable)?;
        if app.starts_with(&dir) || dir.starts_with(&app) {
            return Err(ConfigRefusal::AppDirOverlap.into());
        }
    }
    let want = settings
        .bind_addr()
        .ok_or(ConfigRefusal::InvalidValue(Some("bind")))?;
    let http_socket = handed
        .and_then(|t| t.check(want).map(|()| t))
        .map_err(|r| {
            crate::logline(&r.log_line());
            match r {
                crate::launchd::Refusal::Missing(_) => ConfigRefusal::LaunchdSocketMissing,
                crate::launchd::Refusal::Mismatch => ConfigRefusal::LaunchdSocketMismatch,
            }
        })?;
    let lock = TokenLock::acquire(&dir.join("token.lock")).map_err(|e| {
        let code = match e {
            pbl_toss::TokenLockError::Held => Code::TokenLockHeld,
            _ => Code::ConfigInvalid,
        };
        StartRefusal::with_config_reason(code, ConfigRefusal::TokenLockUnavailable)
    })?;
    let core = Core::open(&dir).map_err(|e| {
        let code = e.code();
        crate::logline(&format!("START {code}"));
        StartRefusal::with_config_reason(code, ConfigRefusal::LedgerUnavailable)
    })?;
    let push = Arc::new(WebPush::open(&dir));
    if let Some(sender) = vapid(
        &opts,
        settings
            .vapid_subject
            .as_deref()
            .unwrap_or(crate::push::DEFAULT_SUBJECT),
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
    let lag = gw.core.lock().unwrap().anchor_lag_to_announce();
    gw.announce_anchor_lag(lag);
    let wiring = Arc::new(BrokerWiring {
        gw: gw.clone(),
        lock: Mutex::new(Some(lock)),
        keys: opts.keys.clone(),
        factory: opts.broker_factory.clone(),
        dir: dir.clone(),
        client_up: std::sync::atomic::AtomicBool::new(false),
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
    let authn = WebauthnAuthn::new(&settings.rp_id, &settings.origin).map_err(|_| {
        use webauthn_rs::prelude::Url;

        // Identify a malformed field on refusal while keeping the existing authentication checks.
        if !matches!(Url::parse(&settings.origin), Ok(url) if url.domain().is_some()) {
            ConfigRefusal::InvalidValue(Some("origin"))
        } else if !matches!(Url::parse(&format!("https://{}", settings.rp_id)),
            Ok(url) if url.domain() == Some(settings.rp_id.as_str()))
        {
            ConfigRefusal::InvalidValue(Some("rpId"))
        } else {
            ConfigRefusal::WebauthnConfig
        }
    })?;
    let auth = AuthState::open(&dir);
    // W3: every start revokes every session. A cookie taken while the port stood empty (after a reboot before the service user
    // logged in, or while the service was stopped) must not outlive the restart. The sessions go first, in memory and on disk;
    // the event follows so that the ledger says it too. A ledger that cannot take it leaves the gateway halted in memory like any
    // other failed write, and the sessions are gone either way. The log says "not written" only when the
    // ledger does not show it.
    auth.clear_sessions();
    {
        let now = gw.clock.now();
        let mut core = gw.core.lock().unwrap();
        if core
            .commit(now, &Event::SessionsRevoked(SessionsRevoked {}))
            .is_err_and(|e| !e.in_view())
        {
            crate::logline("START SESSIONS_REVOKED_NOT_WRITTEN");
        }
    }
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
        storage_dir: dir.clone(),
        auth,
        authn: Box::new(authn),
        webpush: push,
        life_plan: Arc::new(LifePlan::new(&dir)),
    });
    let http_addr = http_socket
        .local_addr()
        .ok_or(ConfigRefusal::HttpSocketUnavailable)?;
    let sock = admin::bind(&dir).await.map_err(|code| {
        StartRefusal::with_config_reason(code, ConfigRefusal::AdminSocketUnavailable)
    })?;
    // the last step that can refuse is done: from here the socket is served, not drained
    let http_socket = http_socket
        .into_listener()
        .ok_or(ConfigRefusal::HttpSocketUnavailable)?;
    let listener = tokio::net::TcpListener::from_std(http_socket)
        .map_err(|_| ConfigRefusal::HttpSocketUnavailable)?;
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
        // here and not before the sockets are served: a slow push service must not hold the start up
        let g = beat_gw.clone();
        let _ = tokio::task::spawn_blocking(move || g.announce_halt_left_by_the_stop()).await;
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
        dir,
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
