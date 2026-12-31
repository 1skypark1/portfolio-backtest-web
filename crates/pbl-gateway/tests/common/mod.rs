//! Test harness: a fake Toss server, a real ledger in a temporary folder and a gateway wired to both. Nothing here touches
//! a real account, key or ledger; every value is synthetic.
#![allow(dead_code)]

mod exit_cleanup;

use pbl_account::canon;
use pbl_account::code::Code;
use pbl_account::event::{Event, Genesis};
use pbl_account::target::{Policy, Rule, Target, TargetAsset};
use pbl_account::time::Millis;
use pbl_gateway::broker::Broker;
use pbl_gateway::clock::{GwClock, ManualGwClock};
use pbl_gateway::core::Core;
use pbl_gateway::engine::{CheckReport, Gateway, TossTokenControl};
use pbl_gateway::nytime;
use pbl_gateway::push::RecordingPush;
use pbl_gateway::schedule::CheckKind;
use pbl_gateway::settings::Settings;
use pbl_toss::{
    ClientCredentials, Clock as TossClock, HostPolicy, ManualClock, Secret, SystemClock, TokenLock,
    TossClient,
};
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
    exit_cleanup::remove_at_exit(&p);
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
    create_ledger_with(dir, now_ms, false);
}

/// `recovered` is what the recovery form of the ledger-creating command writes into GENESIS (L8).
pub fn create_ledger_with(dir: &std::path::Path, now_ms: i64, recovered: bool) {
    let genesis = Genesis {
        recovered,
        creation_trading_date: nytime::ny_date(Millis(now_ms)),
    };
    let payload = canon::jcs(&genesis).unwrap();
    pbl_ledger::Ledger::init(dir, now_ms, 1, &payload).unwrap();
}

/// Starts the fake with `scenario`, creates a new ledger at `T0` and wires a gateway to both.
pub async fn start(scenario: Scenario) -> Harness {
    start_at(scenario, T0).await
}

/// Starts with a real wall-clock limiter, for tests that assert wall-clock `Retry-After` waits.
pub async fn start_with_system_clock(scenario: Scenario) -> Harness {
    start_full_with_clock(
        scenario,
        T0,
        settings_json(),
        false,
        |c| c,
        Arc::new(SystemClock::new()),
    )
    .await
}

pub async fn start_at(scenario: Scenario, now_ms: i64) -> Harness {
    start_with(scenario, now_ms, settings_json()).await
}

pub async fn start_with(scenario: Scenario, now_ms: i64, settings_text: &str) -> Harness {
    start_full(scenario, now_ms, settings_text, false).await
}

/// A gateway on a ledger whose GENESIS says `recovered=true`.
pub async fn start_recovered(scenario: Scenario) -> Harness {
    start_full(scenario, T0, settings_json(), true).await
}

pub async fn start_full(
    scenario: Scenario,
    now_ms: i64,
    settings_text: &str,
    recovered: bool,
) -> Harness {
    start_full_on(scenario, now_ms, settings_text, recovered, |c| c).await
}

/// Starts like [`start`], but the gateway reads a [`OneShotClock`] over the harness clock, so a test can choose the time of one
/// read (the one a ledger write takes its time from) without moving the clock the broker reads are judged by.
pub async fn start_one_shot(scenario: Scenario) -> (Harness, Arc<OneShotClock>) {
    let mut slot = None;
    let h = start_full_on(scenario, T0, settings_json(), false, |inner| {
        let c = Arc::new(OneShotClock {
            inner,
            next: std::sync::Mutex::new(None),
        });
        slot = Some(c.clone());
        c
    })
    .await;
    (h, slot.unwrap())
}

/// The harness clock, except that the next read can be set once.
pub struct OneShotClock {
    inner: Arc<ManualGwClock>,
    next: std::sync::Mutex<Option<i64>>,
}

impl OneShotClock {
    pub fn next_read_at(&self, ms: i64) {
        *self.next.lock().unwrap() = Some(ms);
    }
}

impl GwClock for OneShotClock {
    fn now(&self) -> Millis {
        match self.next.lock().unwrap().take() {
            Some(ms) => Millis(ms),
            None => self.inner.now(),
        }
    }
}

pub async fn start_full_on(
    scenario: Scenario,
    now_ms: i64,
    settings_text: &str,
    recovered: bool,
    gw_clock: impl FnOnce(Arc<ManualGwClock>) -> Arc<dyn GwClock>,
) -> Harness {
    start_full_with_clock(
        scenario,
        now_ms,
        settings_text,
        recovered,
        gw_clock,
        Arc::new(ManualClock::new()),
    )
    .await
}

async fn start_full_with_clock(
    scenario: Scenario,
    now_ms: i64,
    settings_text: &str,
    recovered: bool,
    gw_clock: impl FnOnce(Arc<ManualGwClock>) -> Arc<dyn GwClock>,
    toss_clock: Arc<dyn TossClock>,
) -> Harness {
    let server = pbl_toss_fake::start(scenario).await;
    let ctl = server.control();
    let dir = tempdir("gw");
    create_ledger_with(&dir, now_ms, recovered);
    let core = Core::open(&dir).unwrap();
    let settings: Settings = serde_json::from_str(settings_text).unwrap();
    let clock = Arc::new(ManualGwClock::new(now_ms));
    let push = Arc::new(RecordingPush::default());
    let gw = Arc::new(Gateway::new(
        core,
        settings,
        gw_clock(clock.clone()),
        push.clone(),
    ));
    gw.sync_config();
    let cfg =
        pbl_toss::Config::new(&server.base_url(), HostPolicy::loopback_http_for_tests()).unwrap();
    let creds =
        ClientCredentials::new(Secret::new(FAKE_CLIENT_ID), Secret::new(FAKE_CLIENT_SECRET));
    let lock = TokenLock::acquire(&dir.join("token.lock")).unwrap();
    let client = Arc::new(TossClient::new(cfg, creds, lock, toss_clock).unwrap());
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

/// The ledger, its WAL, its anchor and the held halts as they are on the disk at one moment.
pub struct LedgerFiles(Vec<(std::ffi::OsString, Vec<u8>)>);

impl LedgerFiles {
    fn paths(dir: &std::path::Path) -> Vec<PathBuf> {
        std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| {
                let name = p.file_name().unwrap().to_string_lossy();
                name.starts_with("ledger.") && p.is_file()
            })
            .collect()
    }

    pub fn now(dir: &std::path::Path) -> LedgerFiles {
        let read = |p: PathBuf| (p.file_name().unwrap().into(), std::fs::read(&p).unwrap());
        LedgerFiles(Self::paths(dir).into_iter().map(read).collect())
    }

    fn put_back(&self, dir: &std::path::Path) {
        for p in Self::paths(dir) {
            std::fs::remove_file(p).unwrap();
        }
        for (name, bytes) in &self.0 {
            std::fs::write(dir.join(name), bytes).unwrap();
        }
    }
}

/// The file of the halts that the ledger does not surely have (L3).
pub const HELD_HALTS: &str = pbl_ledger::HELD_HALTS_FILE;

pub fn on_disk(dir: &std::path::Path) -> Option<String> {
    std::fs::read_to_string(dir.join(HELD_HALTS)).ok()
}

pub fn sorted(mut codes: Vec<Code>) -> Vec<Code> {
    codes.sort();
    codes
}

/// Writes an event that changes nothing, at the gateway's time.
pub fn write_config(gw: &Gateway, core: &mut Core) {
    let config = gw.settings.plan_config();
    core.commit(
        gw.clock.now(),
        &Event::ConfigSet(pbl_account::event::ConfigSet { config }),
    )
    .unwrap();
}

impl Harness {
    /// The service stops and starts again on the same folder and the same fake broker: the ledger is reopened and folded, a new
    /// broker client takes the token lock. What a restart keeps is what the ledger holds.
    pub fn restart(self) -> Harness {
        self.restart_with(|_| {})
    }

    /// The process is killed and starts again. SQLite tidies its files up when a connection closes, which a killed process does not
    /// do, so the ledger's files are put back as they are now.
    pub fn kill(self) -> Harness {
        let files = LedgerFiles::now(&self.dir);
        self.killed_at(files)
    }

    /// Like [`Harness::kill`], at the moment `files` was taken.
    pub fn killed_at(self, files: LedgerFiles) -> Harness {
        self.restart_with(|dir| files.put_back(dir))
    }

    fn restart_with(self, while_stopped: impl FnOnce(&std::path::Path)) -> Harness {
        let Harness {
            dir,
            gw,
            server,
            ctl,
            clock,
            push,
        } = self;
        let settings = gw.settings.clone();
        drop(gw);
        while_stopped(&dir);
        let core = Core::open(&dir).expect("the ledger reopens");
        let gw = Arc::new(Gateway::new(core, settings, clock.clone(), push.clone()));
        gw.sync_config();
        let cfg = pbl_toss::Config::new(&server.base_url(), HostPolicy::loopback_http_for_tests())
            .unwrap();
        let creds =
            ClientCredentials::new(Secret::new(FAKE_CLIENT_ID), Secret::new(FAKE_CLIENT_SECRET));
        let lock =
            TokenLock::acquire(&dir.join("token.lock")).expect("the token lock was released");
        let client =
            Arc::new(TossClient::new(cfg, creds, lock, Arc::new(ManualClock::new())).unwrap());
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

    /// No check is due today, so a beat only writes what is held back.
    pub fn a_holiday(&self) {
        let today = nytime::ny_date(self.clock.now());
        self.gw.sched.lock().unwrap().learn(today, None, None);
    }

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
        self.events()
            .iter()
            .map(|(_, _, e)| e.kind().to_string())
            .collect()
    }

    pub fn halt_codes(&self) -> Vec<Code> {
        self.gw.core.lock().unwrap().all_halt_codes()
    }

    pub fn count(&self, kind: &str) -> usize {
        self.events()
            .iter()
            .filter(|(_, _, e)| e.kind() == kind)
            .count()
    }

    /// The change that waits now, as a screen that just read it would name it.
    pub fn shown_change(&self) -> pbl_gateway::ops::ShownChange {
        let t = pbl_gateway::api::target(&self.gw);
        let field = |k: &str| t["pending"][k].as_str().unwrap().to_string();
        pbl_gateway::ops::ShownChange::parse(&field("targetHashPrefix"), &field("effectiveAt"))
            .unwrap()
    }

    /// Runs `request` on its own thread while this one holds the state lock, lets `wait_ms` pass and an event of that later time be
    /// written, and only then lets the request go on. Returns its answer.
    pub fn held_up<T: Send>(&self, wait_ms: i64, request: impl FnOnce() -> T + Send) -> T {
        std::thread::scope(|s| {
            let mut core = self.gw.core.lock().unwrap();
            let t = s.spawn(request);
            // time for the request to reach the lock; a slower thread can only make a test weaker, never fail it
            std::thread::sleep(std::time::Duration::from_millis(200));
            self.advance(wait_ms);
            write_config(&self.gw, &mut core);
            drop(core);
            t.join().unwrap()
        })
    }

    /// Past `listGraceSec` since the ledger was created, so the first reconcile may run (L8).
    pub fn past_first_reconcile_grace(&self) {
        self.advance(121_000);
    }
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP side: the real router on a loopback port, reached with a raw HTTP/1.1 client

use pbl_gateway::authn::{Authn, AuthnError, LoginOk, StoredCred};
use pbl_gateway::http::{App, router};
use pbl_gateway::life_plan::LifePlan;
use pbl_gateway::push::WebPush;
use pbl_gateway::session::AuthState;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

pub const HOST: &str = "pbl.example.ts.net";
pub const ORIGIN: &str = "https://pbl.example.ts.net";

pub struct Web {
    pub h: Harness,
    pub app: Arc<App>,
    pub addr: std::net::SocketAddr,
    pub app_dir: PathBuf,
}

pub struct Resp {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Resp {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
    pub fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.body).unwrap_or(serde_json::Value::Null)
    }
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).to_string()
    }
}

pub async fn start_web(scenario: Scenario) -> Web {
    start_web_with(scenario, None, None).await
}

pub async fn start_web_with(
    scenario: Scenario,
    owner_login: Option<&str>,
    data_dir: Option<&std::path::Path>,
) -> Web {
    let app_dir = tempdir("app");
    std::fs::write(app_dir.join("index.html"), "<html><body>lab</body></html>").unwrap();
    std::fs::create_dir(app_dir.join("data")).unwrap();
    std::fs::write(app_dir.join("data/series.json"), "{\"lab\":true}").unwrap();
    let mut settings: serde_json::Value = serde_json::from_str(settings_json()).unwrap();
    settings["appDir"] = serde_json::json!(app_dir.to_string_lossy());
    if let Some(o) = owner_login {
        settings["ownerLogin"] = serde_json::json!(o);
    }
    if let Some(dir) = data_dir {
        settings["dataDir"] = serde_json::json!(dir);
    }
    let h = start_with(scenario, T0, &settings.to_string()).await;
    let app = Arc::new(App {
        gw: h.gw.clone(),
        storage_dir: h.dir.clone(),
        auth: AuthState::open(&h.dir),
        authn: Box::new(FakeAuthn::default()),
        webpush: Arc::new(WebPush::open(&h.dir)),
        life_plan: Arc::new(LifePlan::new(&h.dir)),
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = router(app.clone());
    tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    Web {
        h,
        app,
        addr,
        app_dir,
    }
}

impl Web {
    /// A request with the right Host, Origin and marker unless `raw_headers` says otherwise.
    pub async fn req(
        &self,
        method: &str,
        path: &str,
        cookie: Option<&str>,
        body: Option<&str>,
    ) -> Resp {
        let mut headers = vec![("host", HOST.to_string())];
        if method != "GET" {
            headers.push(("origin", ORIGIN.to_string()));
            headers.push(("x-pbl-request", "1".to_string()));
        }
        if let Some(c) = cookie {
            headers.push(("cookie", format!("__Host-pbl={c}")));
        }
        self.raw(method, path, &headers, body).await
    }

    pub async fn raw(
        &self,
        method: &str,
        path: &str,
        headers: &[(&str, String)],
        body: Option<&str>,
    ) -> Resp {
        let body = body.unwrap_or("");
        let mut s = TcpStream::connect(self.addr).await.unwrap();
        let mut req = format!(
            "{method} {path} HTTP/1.1\r\nconnection: close\r\ncontent-length: {}\r\n",
            body.len()
        );
        if !body.is_empty() {
            req.push_str("content-type: application/json\r\n");
        }
        for (k, v) in headers {
            req.push_str(&format!("{k}: {v}\r\n"));
        }
        req.push_str("\r\n");
        req.push_str(body);
        s.write_all(req.as_bytes()).await.unwrap();
        let mut raw = Vec::new();
        s.read_to_end(&mut raw).await.unwrap();
        let split = raw
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("response head");
        let head = String::from_utf8_lossy(&raw[..split]).to_string();
        let mut lines = head.split("\r\n");
        let status: u16 = lines
            .next()
            .unwrap()
            .split(' ')
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        let headers: Vec<(String, String)> = lines
            .filter_map(|l| {
                l.split_once(": ")
                    .map(|(k, v)| (k.to_string(), v.to_string()))
            })
            .collect();
        let mut body = raw[split + 4..].to_vec();
        if headers
            .iter()
            .any(|(k, v)| k.eq_ignore_ascii_case("transfer-encoding") && v.contains("chunked"))
        {
            body = dechunk(&body);
        }
        Resp {
            status,
            headers,
            body,
        }
    }

    /// Enrolls one fake credential and logs in; returns the session cookie value.
    pub async fn login(&self) -> String {
        if self.app.auth.active_creds().is_empty() {
            let (code, _) = self.app.auth.issue_enroll_code(self.h.clock_ms());
            let o = self
                .req(
                    "POST",
                    "/api/v1/enroll/options",
                    None,
                    Some(&format!("{{\"code\":\"{code}\"}}")),
                )
                .await;
            assert_eq!(o.status, 200, "{}", o.text());
            let ch = o.json()["publicKey"]["challenge"]
                .as_str()
                .unwrap()
                .to_string();
            let v = self
                .req("POST", "/api/v1/enroll/verify", None, Some(&format!("{{\"code\":\"{code}\",\"credential\":{{\"id\":\"cred-1\",\"challenge\":\"{ch}\"}}}}")))
                .await;
            assert_eq!(v.status, 204, "{}", v.text());
            self.approve_pending();
        }
        self.login_with("cred-1", true).await.expect("login")
    }

    /// What the owner does at the Mac after the phone registers a passkey (SEC2): approve the one waiting.
    pub fn approve_pending(&self) {
        let (fp, _) = self
            .app
            .auth
            .pending(self.h.clock_ms())
            .expect("a passkey waits for approval");
        assert_eq!(
            pbl_gateway::admin::approve_enrollment(&self.app, &fp),
            pbl_account::admin::Response::Ok {}
        );
    }

    pub async fn login_with(&self, id: &str, uv: bool) -> Option<String> {
        let o = self.req("POST", "/api/v1/auth/options", None, None).await;
        assert_eq!(o.status, 200, "{}", o.text());
        let ch = o.json()["publicKey"]["challenge"]
            .as_str()
            .unwrap()
            .to_string();
        let body =
            format!("{{\"credential\":{{\"id\":\"{id}\",\"uv\":{uv},\"challenge\":\"{ch}\"}}}}");
        let v = self
            .req("POST", "/api/v1/auth/verify", None, Some(&body))
            .await;
        if v.status != 204 {
            return None;
        }
        let c = v.header("set-cookie").expect("cookie");
        Some(
            c.strip_prefix("__Host-pbl=")
                .unwrap()
                .split(';')
                .next()
                .unwrap()
                .to_string(),
        )
    }

    /// A fresh passkey signature on the session (T3).
    pub async fn step_up(&self, cookie: &str) {
        let o = self.req("POST", "/api/v1/auth/options", None, None).await;
        let ch = o.json()["publicKey"]["challenge"]
            .as_str()
            .unwrap()
            .to_string();
        let body = format!(
            "{{\"purpose\":\"target\",\"credential\":{{\"id\":\"cred-1\",\"uv\":true,\"challenge\":\"{ch}\"}}}}"
        );
        let v = self
            .req("POST", "/api/v1/auth/verify", Some(cookie), Some(&body))
            .await;
        assert_eq!(v.status, 204, "{}", v.text());
    }
}

impl Harness {
    pub fn clock_ms(&self) -> i64 {
        use pbl_gateway::clock::GwClock;
        self.clock.now().0
    }
}

fn dechunk(b: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let Some(nl) = b[i..].windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let size = usize::from_str_radix(std::str::from_utf8(&b[i..i + nl]).unwrap().trim(), 16)
            .unwrap_or(0);
        i += nl + 2;
        if size == 0 {
            break;
        }
        out.extend_from_slice(&b[i..i + size]);
        i += size + 2;
    }
    out
}

impl Harness {
    /// After the fake's clock has moved to another day: today's calendar and the previous business day's candles for the
    /// three baseline symbols, as a real broker would show them.
    pub fn refresh_days(&self) {
        use pbl_toss_fake::timeutil as t;
        self.ctl
            .set_calendar_rule(pbl_toss_fake::CalendarRule::Standard);
        let prev = t::prev_weekday(t::ny_days(self.ctl.now_ms()));
        for (sym, px) in [("SPY", "500"), ("QQQ", "430"), ("TLT", "95")] {
            let d = pbl_toss_fake::Dec::parse(px);
            self.ctl.set_candles(
                sym,
                vec![pbl_toss_fake::CandleSpec {
                    date: t::fmt_date(prev),
                    open: d,
                    high: d,
                    low: d,
                    close: d,
                    volume: pbl_toss_fake::Dec::int(1_000_000),
                }],
            );
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// A fake WebAuthn ceremony for the HTTP tests. It lives here, in a test helper, and not in the library: no build of the
// service can wire it in. Options carry a random challenge; a response is `{"id", "uv", "challenge"}` and verifies when the
// challenge is pending (once), the credential is registered and `uv` is true. The real ceremony is in tests/webauthn.rs.

use serde_json::Value;
use std::collections::HashSet;
use std::sync::Mutex;

#[derive(Default)]
pub struct FakeAuthn {
    logins: Mutex<HashSet<String>>,
    enrolls: Mutex<HashSet<String>>,
}

fn fake_challenge() -> String {
    use base64::Engine;
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).unwrap();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

impl Authn for FakeAuthn {
    fn login_options(&self, creds: &[StoredCred], _now_ms: i64) -> Result<Value, AuthnError> {
        if creds.is_empty() {
            return Err(AuthnError::NoCredentials);
        }
        let c = fake_challenge();
        self.logins.lock().unwrap().insert(c.clone());
        Ok(
            serde_json::json!({"publicKey": {"challenge": c, "rpId": "fake", "userVerification": "required",
            "allowCredentials": creds.iter().map(|c| serde_json::json!({"type":"public-key","id":c.id})).collect::<Vec<_>>()}}),
        )
    }

    fn login_verify(
        &self,
        response: &Value,
        creds: &[StoredCred],
        _now_ms: i64,
    ) -> Result<LoginOk, AuthnError> {
        let challenge = response
            .get("challenge")
            .and_then(Value::as_str)
            .ok_or(AuthnError::Rejected)?;
        if !self.logins.lock().unwrap().remove(challenge) {
            return Err(AuthnError::Rejected);
        }
        let id = response
            .get("id")
            .and_then(Value::as_str)
            .ok_or(AuthnError::Rejected)?;
        if !creds.iter().any(|c| c.id == id) {
            return Err(AuthnError::Rejected);
        }
        if response.get("uv").and_then(Value::as_bool) != Some(true) {
            return Err(AuthnError::NoUserVerification);
        }
        Ok(LoginOk {
            credential_id: id.to_string(),
            updated: None,
        })
    }

    fn enroll_options(&self, _existing: &[StoredCred], _now_ms: i64) -> Result<Value, AuthnError> {
        let c = fake_challenge();
        self.enrolls.lock().unwrap().insert(c.clone());
        Ok(serde_json::json!({"publicKey": {"challenge": c, "rp": {"id": "fake"}}}))
    }

    fn enroll_verify(&self, response: &Value, _now_ms: i64) -> Result<StoredCred, AuthnError> {
        let challenge = response
            .get("challenge")
            .and_then(Value::as_str)
            .ok_or(AuthnError::Rejected)?;
        if !self.enrolls.lock().unwrap().remove(challenge) {
            return Err(AuthnError::Rejected);
        }
        let id = response
            .get("id")
            .and_then(Value::as_str)
            .ok_or(AuthnError::Rejected)?;
        Ok(StoredCred {
            id: id.to_string(),
            json: "{}".to_string(),
        })
    }
}

/// What launchd hands the service (section 8.2): one listening socket on loopback. Tests bind it themselves on any port; the
/// service never binds one.
pub fn handed_socket() -> Result<Vec<std::os::fd::OwnedFd>, pbl_gateway::launchd::ActivateError> {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    Ok(vec![l.into()])
}

/// The baseline fake scenario pinned to `T0`.
pub fn fixed() -> Scenario {
    Scenario::baseline_fixed(T0)
}

/// Whether the ledger currently has an unexplained holding change waiting for owner ack.
pub fn position_unexplained(h: &Harness) -> bool {
    h.gw.core.lock().unwrap().view.halt.position_unexplained
}

/// The first day that the last CLOSED order query asked for.
pub fn closed_read_from(h: &Harness) -> String {
    let queries = h.ctl.requests().into_iter().rev().map(|r| r.query);
    let closed = queries.into_iter().find(|q| q.contains("status=CLOSED"));
    let closed = closed.expect("a CLOSED query");
    let from = closed.split('&').find_map(|p| p.strip_prefix("from="));
    from.expect("never open-ended").to_string()
}

/// Makes writing `ledger.anchor.tmp` fail by occupying that path with a directory.
pub fn block_anchor(h: &Harness) {
    std::fs::create_dir(h.dir.join("ledger.anchor.tmp")).unwrap();
}

/// The owner accepts the order as the broker shows it and resumes `RECONCILE_MISMATCH`.
pub async fn clear(h: &Harness, id: &str) {
    let (gw, id) = (h.gw.clone(), id.to_string());
    tokio::task::spawn_blocking(move || {
        gw.ack_order(&id).unwrap();
        gw.resume(&[Code::ReconcileMismatch], false).unwrap();
    })
    .await
    .unwrap();
}

/// Whether any `RECONCILE` event reported an unexplained change for `symbol`.
pub fn reported_symbol(h: &Harness, symbol: &str) -> bool {
    h.events().iter().any(|(_, _, e)| match e {
        Event::Reconcile(r) => r
            .positions
            .iter()
            .any(|p| p.symbol == symbol && p.delta_qty != p.explained_qty),
        _ => false,
    })
}
