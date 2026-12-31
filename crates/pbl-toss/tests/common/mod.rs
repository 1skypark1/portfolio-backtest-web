//! Local HTTP stub for pbl-toss tests. Independent of pbl-toss-fake: a tiny handler-closure server.
#![allow(dead_code)]

#[path = "../../../pbl-gateway/tests/common/exit_cleanup.rs"]
mod exit_cleanup;

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pbl_toss::{ClientCredentials, Config, HostPolicy, ManualClock, Secret, TokenLock, TossClient};

#[derive(Debug, Clone)]
pub struct Req {
    pub method: String,
    pub target: String,
    pub headers: BTreeMap<String, String>,
    pub body: String,
}

pub struct Resp {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: String,
    /// When set, sent instead of `body` (for non-UTF-8 payloads).
    pub raw: Option<Vec<u8>>,
}

impl Resp {
    pub fn json(status: u16, body: &str) -> Resp {
        Resp {
            status,
            headers: vec![("Content-Type".into(), "application/json".into())],
            body: body.into(),
            raw: None,
        }
    }
    pub fn raw(status: u16, bytes: &[u8]) -> Resp {
        Resp {
            status,
            headers: vec![],
            body: String::new(),
            raw: Some(bytes.to_vec()),
        }
    }
    pub fn with_header(mut self, k: &str, v: &str) -> Resp {
        self.headers.push((k.into(), v.into()));
        self
    }
}

pub struct Stub {
    pub addr: SocketAddr,
    pub log: Arc<Mutex<Vec<Req>>>,
}

impl Stub {
    pub fn start(handler: impl Fn(&Req) -> Resp + Send + Sync + 'static) -> Stub {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let log = Arc::new(Mutex::new(Vec::new()));
        let handler = Arc::new(handler);
        let log2 = log.clone();
        std::thread::spawn(move || {
            for conn in listener.incoming() {
                let Ok(conn) = conn else { continue };
                let (h, l) = (handler.clone(), log2.clone());
                std::thread::spawn(move || serve(conn, h.as_ref(), &l));
            }
        });
        Stub { addr, log }
    }
    pub fn base_url(&self) -> String {
        format!("http://{}", self.addr)
    }
    pub fn requests(&self) -> Vec<Req> {
        self.log.lock().unwrap().clone()
    }
    pub fn count(&self, method: &str, path_prefix: &str) -> usize {
        self.requests()
            .iter()
            .filter(|r| r.method == method && r.target.starts_with(path_prefix))
            .count()
    }
}

fn serve(mut conn: TcpStream, handler: &dyn Fn(&Req) -> Resp, log: &Mutex<Vec<Req>>) {
    conn.set_read_timeout(Some(Duration::from_secs(5))).ok();
    let mut buf = Vec::new();
    let mut tmp = [0u8; 1024];
    let head_end = loop {
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p;
        }
        match conn.read(&mut tmp) {
            Ok(0) | Err(_) => return,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap().split(' ');
    let (method, target) = (
        first.next().unwrap().to_string(),
        first.next().unwrap().to_string(),
    );
    let headers: BTreeMap<String, String> = lines
        .filter_map(|l| {
            l.split_once(':')
                .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
        })
        .collect();
    let len: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let mut body = buf[head_end + 4..].to_vec();
    while body.len() < len {
        match conn.read(&mut tmp) {
            Ok(0) | Err(_) => break,
            Ok(n) => body.extend_from_slice(&tmp[..n]),
        }
    }
    let req = Req {
        method,
        target,
        headers,
        body: String::from_utf8_lossy(&body).to_string(),
    };
    log.lock().unwrap().push(req.clone());
    let resp = handler(&req);
    let payload: Vec<u8> = resp
        .raw
        .clone()
        .unwrap_or_else(|| resp.body.clone().into_bytes());
    let mut out = format!(
        "HTTP/1.1 {} X\r\nContent-Length: {}\r\nConnection: close\r\n",
        resp.status,
        payload.len()
    );
    for (k, v) in &resp.headers {
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    out.push_str("\r\n");
    let mut bytes = out.into_bytes();
    bytes.extend_from_slice(&payload);
    conn.write_all(&bytes).ok();
}

pub const FAKE_CLIENT_ID: &str = "stub-client-id-0001";
pub const FAKE_CLIENT_SECRET: &str = "stub-client-secret-0002";
pub const FAKE_TOKEN: &str = "stub.access.token-0003";

pub fn token_body(expires_in: i64) -> String {
    format!(r#"{{"access_token":"{FAKE_TOKEN}","token_type":"Bearer","expires_in":{expires_in}}}"#)
}

pub fn creds() -> ClientCredentials {
    ClientCredentials::new(Secret::new(FAKE_CLIENT_ID), Secret::new(FAKE_CLIENT_SECRET))
}

pub fn lock_in(dir: &std::path::Path) -> TokenLock {
    TokenLock::acquire(&dir.join("token.lock")).unwrap()
}

pub fn temp_dir(tag: &str) -> std::path::PathBuf {
    let p = std::env::temp_dir().join(format!(
        "pbl-toss-{tag}-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ));
    std::fs::create_dir_all(&p).unwrap();
    exit_cleanup::remove_at_exit(&p);
    p
}

/// Client against the stub with a manual clock (no real sleeping).
pub fn client(stub: &Stub, tag: &str) -> (TossClient, Arc<ManualClock>) {
    let clock = Arc::new(ManualClock::new());
    let cfg = Config::new(&stub.base_url(), HostPolicy::loopback_http_for_tests()).unwrap();
    let c = TossClient::new(cfg, creds(), lock_in(&temp_dir(tag)), clock.clone()).unwrap();
    (c, clock)
}
