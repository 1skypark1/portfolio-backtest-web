//! The orderly stop on SIGTERM (what `launchctl bootout` sends). This file holds one test because it signals its own process.

mod common;

use common::*;
use pbl_gateway::clock::ManualGwClock;
use pbl_gateway::keys::MemoryKeyStore;
use pbl_gateway::run::{self, Options};
use std::sync::Arc;
use std::time::Duration;

#[tokio::test(flavor = "multi_thread")]
async fn sigterm_stops_cleanly_closing_the_socket_and_releasing_the_locks() {
    let dir = tempdir("sigterm");
    std::fs::write(
        dir.join("settings.json"),
        r#"{"origin":"https://pbl.example.ts.net","rpId":"pbl.example.ts.net","bind":"127.0.0.1:0"}"#,
    )
    .unwrap();
    create_ledger(&dir, T0);
    let running = run::start(Options {
        dir: dir.clone(),
        keys: Arc::new(MemoryKeyStore::default()),
        clock: Arc::new(ManualGwClock::new(T0)),
        broker_factory: None,
        sockets: handed_socket(),
    })
    .await
    .unwrap();
    assert!(dir.join("admin.sock").exists());
    // the stop runs in a task, as in main(); the handlers are installed when it starts waiting
    let stopped = tokio::spawn(async move { running.wait().await });
    tokio::time::sleep(Duration::from_millis(400)).await;
    let status = std::process::Command::new("kill")
        .args(["-TERM", &std::process::id().to_string()])
        .status()
        .unwrap();
    assert!(status.success());
    tokio::time::timeout(Duration::from_secs(15), stopped)
        .await
        .expect("the service stops on SIGTERM")
        .unwrap();
    assert!(!dir.join("admin.sock").exists(), "the socket is cleaned up");
    // the ledger and the token lock are free again: a new start (or an offline `ledger verify`) can take them
    let mut released = false;
    for _ in 0..40 {
        if pbl_toss::TokenLock::acquire(&dir.join("token.lock")).is_ok()
            && pbl_gateway::core::Core::open(&dir).is_ok()
        {
            released = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(released, "ledger and token lock released");
}
