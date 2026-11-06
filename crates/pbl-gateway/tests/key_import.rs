//! `key import` through the admin socket: the first import brings the broker client up; a later one stores the new keys and says
//! the service must be restarted (it does not swap a running client's keys). A fake broker factory keeps every call local.

mod common;

use common::*;
use pbl_account::admin::{Request, Response, Secret};
use pbl_gateway::admin;
use pbl_gateway::broker::Broker;
use pbl_gateway::clock::ManualGwClock;
use pbl_gateway::engine::TossTokenControl;
use pbl_gateway::keys::{KeyStore, MemoryKeyStore};
use pbl_gateway::run::{self, BrokerFactory, Options};
use pbl_toss::{ClientCredentials, HostPolicy, SystemClock, TokenLock, TossClient};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn import(id: &str, secret: &str) -> Request {
    Request::KeyImport {
        client_id: Secret::new(id),
        client_secret: Secret::new(secret),
    }
}

async fn start_service(
    dir: &std::path::Path,
    keys: Arc<MemoryKeyStore>,
    base: String,
    seen: Arc<Mutex<Vec<String>>>,
) -> run::Running {
    let factory: BrokerFactory = Arc::new(move |id, secret, lock: TokenLock, seq| {
        seen.lock().unwrap().push(id.to_string());
        if id == "id-broken" {
            return Err("config"); // the lock goes down with this failed build
        }
        let cfg = pbl_toss::Config::new(&base, HostPolicy::loopback_http_for_tests())
            .map_err(|_| "config")?;
        let creds =
            ClientCredentials::new(pbl_toss::Secret::new(id), pbl_toss::Secret::new(secret));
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
    // after a stop the previous process's locks are released a moment later
    for _ in 0..40 {
        match run::start(Options {
            dir: dir.to_path_buf(),
            keys: keys.clone(),
            clock: Arc::new(ManualGwClock::new(T0)),
            broker_factory: Some(factory.clone()),
            sockets: handed_socket(),
        })
        .await
        {
            Ok(r) => return r,
            Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
        }
    }
    panic!("the service did not start");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_import_stores_the_new_keys_and_asks_for_a_restart() {
    let fake = pbl_toss_fake::start(pbl_toss_fake::Scenario::baseline_fixed(T0)).await;
    // a short name: a Unix socket path must stay under 104 bytes
    let dir = tempdir("ki");
    std::fs::write(
        dir.join("settings.json"),
        r#"{"origin":"https://pbl.example.ts.net","rpId":"pbl.example.ts.net","bind":"127.0.0.1:0"}"#,
    )
    .unwrap();
    create_ledger(&dir, T0);
    let keys = Arc::new(MemoryKeyStore::default());
    let seen = Arc::new(Mutex::new(Vec::new()));

    let running = start_service(&dir, keys.clone(), fake.base_url(), seen.clone()).await;
    assert!(
        running.gw.broker.read().unwrap().is_none(),
        "no keys, no client"
    );

    // a build that fails does not give the token lock away: this process still holds it and the next import can succeed
    let r = admin::call(&dir, &import("id-broken", "x")).await.unwrap();
    assert!(matches!(r, Response::Refused { ref reason, .. } if reason == "config"));
    assert!(
        TokenLock::acquire(&dir.join("token.lock")).is_err(),
        "still held by the service"
    );
    assert!(running.gw.broker.read().unwrap().is_none());
    seen.lock().unwrap().clear();

    // the first import brings the client up at once
    let r = admin::call(&dir, &import("id-one", "secret-one"))
        .await
        .unwrap();
    assert_eq!(r, Response::Ok {});
    assert!(running.gw.broker.read().unwrap().is_some());
    assert_eq!(keys.load_toss().unwrap().unwrap().0, "id-one");

    // a later import (the yearly renewal): stored, not applied, and the answer says a restart is needed
    let r = admin::call(&dir, &import("id-two", "secret-two"))
        .await
        .unwrap();
    let Response::Refused { code, reason } = r else {
        panic!("{r:?}")
    };
    assert_eq!(code, None);
    assert_eq!(reason, "stored-restart-required");
    assert_eq!(
        keys.load_toss().unwrap().unwrap().0,
        "id-two",
        "the new keys are in the Keychain"
    );
    assert_eq!(
        seen.lock().unwrap().as_slice(),
        ["id-one"],
        "the running client was not rebuilt"
    );
    // empty keys are refused before anything is stored
    let r = admin::call(&dir, &import("", "x")).await.unwrap();
    assert!(matches!(r, Response::Refused { ref reason, .. } if reason == "empty-credentials"));
    assert_eq!(keys.load_toss().unwrap().unwrap().0, "id-two");

    // the restart builds the client from the stored keys
    running.shutdown().await;
    let running = start_service(&dir, keys.clone(), fake.base_url(), seen.clone()).await;
    assert!(running.gw.broker.read().unwrap().is_some());
    assert_eq!(seen.lock().unwrap().as_slice(), ["id-one", "id-two"]);
    running.shutdown().await;
    assert_eq!(fake.control().post_order_count(), 0);
}
