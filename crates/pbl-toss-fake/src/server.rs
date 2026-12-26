//! Minimal HTTP/1.1 server on 127.0.0.1 (hand-rolled so the fake controls headers such as `Date`, connection drops
//! and timing; it shares nothing with the real client).

use crate::control::Control;
use crate::model::*;
use crate::routes::{self, Req, Resp};
use crate::timeutil as t;
use std::collections::BTreeMap;
use std::net::SocketAddr;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinHandle;

/// The fake lives only as long as this handle: keep it alive for the whole test.
#[must_use = "dropping the Server shuts the fake down"]
pub struct Server {
    addr: SocketAddr,
    ctl: Control,
    shutdown: watch::Sender<bool>,
    task: JoinHandle<()>,
}

/// Starts a fake on an ephemeral port of 127.0.0.1 (never any other interface).
#[must_use = "dropping the Server shuts the fake down"]
pub async fn start(scenario: Scenario) -> Server {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .expect("bind 127.0.0.1");
    let addr = listener.local_addr().expect("local addr");
    let ctl = Control::new(initial_state(scenario));
    let (tx, rx) = watch::channel(false);
    let c2 = ctl.clone();
    let task = tokio::spawn(async move {
        let mut stop = rx.clone();
        loop {
            tokio::select! {
                _ = stop.changed() => break,
                acc = listener.accept() => {
                    let Ok((sock, _)) = acc else { continue };
                    let (c, r) = (c2.clone(), rx.clone());
                    tokio::spawn(async move { serve_conn(sock, c, r).await });
                }
            }
        }
    });
    Server {
        addr,
        ctl,
        shutdown: tx,
        task,
    }
}

impl Server {
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }
    /// `http://127.0.0.1:<port>`
    pub fn base_url(&self) -> String {
        format!("http://{}", self.addr)
    }
    pub fn control(&self) -> Control {
        self.ctl.clone()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.shutdown.send(true);
        self.task.abort();
    }
}

fn initial_state(sc: Scenario) -> State {
    let (now_fixed, real) = match sc.clock {
        Clock::Fixed(ms) => (Some(ms), false),
        Clock::Real => (None, true),
    };
    let mut st = State {
        now_fixed,
        real_offset_ms: 0,
        orders: sc.orders.clone(),
        holdings: sc
            .holdings
            .iter()
            .map(|h| (h.symbol.clone(), h.clone()))
            .collect(),
        quotes: sc
            .quotes
            .iter()
            .map(|q| (q.symbol.clone(), q.clone()))
            .collect(),
        quote_currency: BTreeMap::new(),
        usd_cash: sc.usd_buying_power,
        pending_settlement: crate::dec::Dec::ZERO,
        sellable_override: BTreeMap::new(),
        calendar: Calendar::default(),
        faults: sc.faults.iter().cloned().map(|f| (f, 0)).collect(),
        hooks: vec![],
        tokens: vec![],
        token_seq: 0,
        next_order_no: 0,
        counts: Counts::default(),
        log: vec![],
        window: BTreeMap::new(),
        started: tokio::time::Instant::now(),
        scenario: sc,
    };
    let now = st.now_ms();
    st.calendar = st.scenario.calendar.resolve(now, real);
    // Give generated candles real trading dates: newest is the previous business day, walking back over weekdays.
    let mut d = t::parse_date(&st.calendar.previous.date).unwrap_or(0);
    let dates: Vec<String> = (0..400)
        .map(|_| {
            let s = t::fmt_date(d);
            d = t::prev_weekday(d);
            s
        })
        .collect();
    for (_, rows) in st.scenario.candles.iter_mut() {
        for (i, c) in rows.iter_mut().enumerate() {
            if c.date.is_empty() {
                c.date = dates[i.min(dates.len() - 1)].clone();
            }
        }
    }
    let mut n = 0u64;
    for o in st.orders.iter_mut() {
        if o.order_id.is_empty() {
            n += 1;
            o.order_id = format!("FAKE-ORD-{n:06}");
        }
    }
    st.next_order_no = n;
    st
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        422 => "Unprocessable Entity",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        _ => "Status",
    }
}

async fn read_request(sock: &mut TcpStream, buf: &mut Vec<u8>) -> Option<Req> {
    loop {
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..end]).into_owned();
            let mut lines = head.split("\r\n");
            let mut first = lines.next()?.split(' ');
            let (method, target) = (first.next()?.to_string(), first.next()?.to_string());
            let headers: Vec<(String, String)> = lines
                .filter_map(|l| l.split_once(':'))
                .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
                .collect();
            let len = headers
                .iter()
                .find(|(k, _)| k == "content-length")
                .and_then(|(_, v)| v.parse::<usize>().ok())
                .unwrap_or(0);
            if len > 1 << 20 {
                return None;
            }
            while buf.len() < end + 4 + len {
                let mut tmp = [0u8; 4096];
                let n = sock.read(&mut tmp).await.ok()?;
                if n == 0 {
                    return None;
                }
                buf.extend_from_slice(&tmp[..n]);
            }
            let body = buf[end + 4..end + 4 + len].to_vec();
            buf.drain(..end + 4 + len);
            let (path, qs) = target.split_once('?').unwrap_or((&target, ""));
            let query = qs
                .split('&')
                .filter(|p| !p.is_empty())
                .map(|p| {
                    let (k, v) = p.split_once('=').unwrap_or((p, ""));
                    (t::pct_decode(k), t::pct_decode(v))
                })
                .collect();
            return Some(Req {
                method,
                path: t::pct_decode(path),
                query,
                headers,
                body,
            });
        }
        if buf.len() > 64 * 1024 {
            return None;
        }
        let mut tmp = [0u8; 4096];
        let n = sock.read(&mut tmp).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
}

enum Outcome {
    Reply(Resp),
    Drop,
}

async fn serve_conn(mut sock: TcpStream, ctl: Control, mut stop: watch::Receiver<bool>) {
    let mut buf = Vec::new();
    loop {
        let req = tokio::select! {
            _ = stop.changed() => return,
            r = read_request(&mut sock, &mut buf) => match r { Some(r) => r, None => return },
        };
        let close = req
            .h("connection")
            .is_some_and(|v| v.eq_ignore_ascii_case("close"));
        match handle(&ctl, req).await {
            Outcome::Drop => return,
            Outcome::Reply(r) => {
                let mut out = format!(
                    "HTTP/1.1 {} {}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n",
                    r.status,
                    reason(r.status),
                    r.body.len()
                );
                for (k, v) in &r.headers {
                    out.push_str(&format!("{k}: {v}\r\n"));
                }
                out.push_str(if close {
                    "connection: close\r\n\r\n"
                } else {
                    "connection: keep-alive\r\n\r\n"
                });
                out.push_str(&r.body);
                if sock.write_all(out.as_bytes()).await.is_err() || close {
                    return;
                }
            }
        }
    }
}

async fn handle(ctl: &Control, req: Req) -> Outcome {
    // Phase 1: count the request and match a fault.
    let (seq, fault, at_ms, started) = {
        let mut s = ctl.lock();
        s.counts.requests += 1;
        let seq = s.counts.requests;
        let key = routes::route_key(&req.method, &req.path);
        if req.method != "GET" && req.path.starts_with("/api/v1/orders") {
            s.counts.post_orders += 1;
        }
        *s.counts.by_route.entry(key).or_insert(0) += 1;
        let mut hit = None;
        for (f, seen) in s.faults.iter_mut() {
            let m_ok = f.method.as_ref().is_none_or(|m| *m == req.method);
            let p_ok = f
                .path_prefix
                .as_ref()
                .is_none_or(|p| req.path.starts_with(p.as_str()));
            if !(m_ok && p_ok) {
                continue;
            }
            *seen += 1;
            let k = *seen;
            if k > f.skip && f.times.is_none_or(|n| k - f.skip <= n) {
                hit = Some(f.action.clone());
                break;
            }
        }
        (seq, hit, s.now_ms(), s.started)
    };
    let mut fault = fault;
    match fault.take() {
        Some(FaultAction::Delay { ms }) => {
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await
        }
        other => fault = other,
    }
    // Phase 2: build the answer, log it, collect hooks that are due.
    let dropped = matches!(fault, Some(FaultAction::Drop));
    let (outcome, due) = {
        let mut s = ctl.lock();
        let resp = if dropped {
            None
        } else {
            Some(routes::respond(&mut s, &req, seq, fault))
        };
        s.log.push(RequestRecord {
            seq,
            method: req.method.clone(),
            path: req.path.clone(),
            query: req
                .query
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join("&"),
            status: resp.as_ref().map(|r| r.status).unwrap_or(0),
            elapsed_ms: started.elapsed().as_millis() as u64,
            at_ms,
            dropped,
        });
        let mut due: Vec<HookFn> = vec![];
        for h in s.hooks.iter_mut() {
            if req.path.starts_with(&h.path_prefix) {
                h.seen += 1;
                if h.seen >= h.from_call && (h.repeat || !h.fired) {
                    h.fired = true;
                    due.push(h.f.clone());
                }
            }
        }
        (resp.map(Outcome::Reply).unwrap_or(Outcome::Drop), due)
    };
    for f in due {
        f(ctl);
    }
    outcome
}
