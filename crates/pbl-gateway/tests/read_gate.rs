//! Issue #230: the check, the order ack, the shadow report's calendar and the response shape check refuse to read the broker in
//! the same three cases (reads stopped, no broker, no token), each with its own code and reason.

mod common;

use common::*;
use pbl_account::admin::{Request, Response};
use pbl_account::code::Code;
use pbl_gateway::admin::{Admin, KeyHandler};
use pbl_gateway::broker::Broker;
use pbl_gateway::clock::GwClock;
use pbl_gateway::engine::{CheckReport, TossTokenControl};
use pbl_gateway::schedule::CheckKind;
use pbl_toss::{ClientCredentials, HostPolicy, ManualClock, Secret, TokenLock, TossClient};
use pbl_toss_fake::{FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, Fault, Scenario};
use std::sync::Arc;

const HALF_AN_HOUR: i64 = 30 * 60_000;

struct NoKeys;

impl KeyHandler for NoKeys {
    fn import(&self, _: &str, _: &str) -> Result<(), &'static str> {
        Err("unused")
    }
}

struct Gate {
    w: Web,
    admin: Arc<Admin>,
    /// An order the ledger has and the broker no longer lists, so it waits for an ack.
    order: String,
}

/// Halted by a mismatch (so there is something to ack), with the shadow period begun (so the report reads the calendar).
async fn mismatched() -> Gate {
    let w = start_web(Scenario::baseline_fixed(T0)).await;
    let h = &w.h;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));
    let order = h.ctl.inject_manual_order("TLT", "BUY", 1, "90.00");
    h.advance(HALF_AN_HOUR);
    assert_eq!(h.check(CheckKind::Regular).await.reconcile_ok, Some(true));
    h.ctl.remove_order(&order);
    h.advance(HALF_AN_HOUR);
    h.check(CheckKind::Regular).await;
    assert_eq!(h.halt_codes(), vec![Code::ReconcileMismatch]);
    let admin = Arc::new(Admin {
        app: w.app.clone(),
        keys: Arc::new(NoKeys),
    });
    Gate { w, admin, order }
}

impl Gate {
    /// The same gateway with a new broker client, which holds no token until it asks for one.
    fn forget_the_token(&self) {
        let h = &self.w.h;
        let cfg =
            pbl_toss::Config::new(&h.server.base_url(), HostPolicy::loopback_http_for_tests())
                .unwrap();
        let creds =
            ClientCredentials::new(Secret::new(FAKE_CLIENT_ID), Secret::new(FAKE_CLIENT_SECRET));
        let lock = TokenLock::acquire(&h.dir.join("token2.lock")).unwrap();
        let client =
            Arc::new(TossClient::new(cfg, creds, lock, Arc::new(ManualClock::new())).unwrap());
        let api: Arc<dyn pbl_toss::ReadApi + Send + Sync> = client.clone();
        h.gw.set_broker(
            Arc::new(Broker::new(api, None)),
            Some(Arc::new(TossTokenControl(client))),
        );
    }

    fn disconnect(&self) {
        self.w.h.gw.disconnect_broker();
    }

    async fn stop_reads(&self) {
        let h = &self.w.h;
        h.ctl.add_fault(Fault::ip_not_allowed());
        h.advance(HALF_AN_HOUR);
        h.check(CheckKind::Regular).await;
        assert_eq!(h.gw.reads_stopped(), Some(Code::IpNotAllowed));
        h.ctl.clear_faults();
    }

    fn token_fails(&self) {
        self.forget_the_token();
        self.w
            .h
            .ctl
            .add_fault(Fault::server_error().times(50).on_path("/oauth2/token"));
    }

    async fn call(&self, req: Request) -> Response {
        let admin = self.admin.clone();
        tokio::task::spawn_blocking(move || admin.handle(req))
            .await
            .unwrap()
    }

    async fn ack(&self) -> Response {
        self.call(Request::AckOrder {
            order_id: self.order.clone(),
        })
        .await
    }

    async fn shadow(&self) -> Response {
        self.call(Request::ShadowReport { redacted: true }).await
    }

    async fn shape(&self) -> Response {
        self.call(Request::TossShapeCheck {}).await
    }

    /// The refusals of the three owner requests, none of which may write or ask the broker for anything but what `asks` says.
    async fn refusals(&self, asks: &[&str]) -> [Response; 3] {
        let h = &self.w.h;
        let events = h.events().len();
        h.ctl.reset_counts();
        let got = [self.ack().await, self.shadow().await, self.shape().await];
        assert_eq!(h.events().len(), events, "a refusal writes nothing");
        for r in h.ctl.requests() {
            assert!(asks.contains(&r.path.as_str()), "asked for {}", r.path);
        }
        got
    }
}

fn refused(code: Code, reason: &str) -> Response {
    Response::Refused {
        code: Some(code),
        reason: reason.to_string(),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn while_reads_are_stopped_nothing_reads_the_broker() {
    let g = mismatched().await;
    g.stop_reads().await;
    let want = refused(Code::IpNotAllowed, "reads-stopped");
    assert_eq!(g.refusals(&[]).await, [want.clone(), want.clone(), want]);

    let events = g.w.h.events().len();
    g.w.h.ctl.reset_counts();
    g.w.h.advance(HALF_AN_HOUR);
    let report = g.w.h.check(CheckKind::Regular).await;
    assert_eq!(
        report,
        CheckReport {
            skipped: true,
            ..Default::default()
        }
    );
    assert_eq!(g.w.h.events().len(), events);
    assert!(g.w.h.ctl.requests().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_broker_each_request_says_so() {
    let g = mismatched().await;
    g.disconnect();
    let want = refused(Code::BrokerUnavailable, "no-broker");
    assert_eq!(g.refusals(&[]).await, [want.clone(), want.clone(), want]);

    let events = g.w.h.events().len();
    g.w.h.advance(HALF_AN_HOUR);
    let report = g.w.h.check(CheckKind::Regular).await;
    assert_eq!(
        report,
        CheckReport {
            codes: vec![Code::BrokerUnavailable],
            skipped: true,
            ..Default::default()
        }
    );
    assert_eq!(g.w.h.events().len(), events, "no keys is no CHECK");
    // it asks again in five minutes
    let now = g.w.h.clock.now();
    let cfg = g.w.h.gw.config();
    let timing = g.w.h.gw.timing(&cfg);
    let sched = g.w.h.gw.sched.lock().unwrap();
    assert_eq!(sched.due(now, &timing), None);
    assert!(
        sched
            .due(pbl_account::time::Millis(now.0 + 300_000), &timing)
            .is_some()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_token_that_cannot_be_had_is_refused_in_each_requests_own_words() {
    let g = mismatched().await;
    g.token_fails();
    let code = Code::BrokerUnavailable;
    assert_eq!(
        g.refusals(&["/oauth2/token"]).await,
        [
            refused(code, "read-failed"),
            refused(code, "calendar-unreadable"),
            refused(code, "read-failed"),
        ]
    );

    g.w.h.advance(HALF_AN_HOUR);
    let report = g.w.h.check(CheckKind::Regular).await;
    assert_eq!((report.codes, report.skipped), (vec![code], true));
}

/// Two reasons at once: the shape check names the stop first, as the other requests do.
#[tokio::test(flavor = "multi_thread")]
async fn a_shape_check_with_reads_stopped_and_no_broker_names_the_stop() {
    let g = mismatched().await;
    g.stop_reads().await;
    g.disconnect();
    assert_eq!(
        g.shape().await,
        refused(Code::IpNotAllowed, "reads-stopped")
    );
}

/// With nothing to ack, the answer comes before the broker is opened, stopped or not.
#[tokio::test(flavor = "multi_thread")]
async fn an_ack_of_nothing_says_so_before_the_broker_is_opened() {
    let g = mismatched().await;
    g.stop_reads().await;
    g.w.h.ctl.reset_counts();
    let got = g
        .call(Request::AckOrder {
            order_id: "no-such-order".into(),
        })
        .await;
    assert_eq!(
        got,
        Response::Refused {
            code: None,
            reason: "nothing-to-ack".into()
        }
    );
    assert!(g.w.h.ctl.requests().is_empty());
}
