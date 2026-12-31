//! Starting the service (section 8.2): every refusal, and a clean start that opens nothing but loopback.
//! No test here gives the service broker keys: with keys it would call the real broker host.

mod common;
#[path = "common/sqlite_fault.rs"]
mod sqlite_fault;

use common::*;
use pbl_account::code::Code;
use pbl_gateway::clock::ManualGwClock;
use pbl_gateway::keys::MemoryKeyStore;
use pbl_gateway::launchd::ActivateError;
use pbl_gateway::run::{self, Options};
use std::path::Path;
use std::sync::Arc;

fn opts(dir: &Path) -> Options {
    Options {
        dir: dir.to_path_buf(),
        keys: Arc::new(MemoryKeyStore::default()),
        clock: Arc::new(ManualGwClock::new(T0)),
        broker_factory: None,
        sockets: handed_socket(),
    }
}

fn with_sockets(dir: &Path, sockets: Result<Vec<std::os::fd::OwnedFd>, ActivateError>) -> Options {
    Options {
        sockets,
        ..opts(dir)
    }
}

fn write_settings(dir: &Path, bind: &str) {
    std::fs::write(
        dir.join("settings.json"),
        format!(r#"{{"origin":"https://pbl.example.ts.net","rpId":"pbl.example.ts.net","bind":"{bind}"}}"#),
    )
    .unwrap();
}

fn ready(tag: &str) -> std::path::PathBuf {
    let dir = tempdir(tag);
    write_settings(&dir, "127.0.0.1:0");
    create_ledger(&dir, T0);
    dir
}

fn binary_refusal_stderr(dir: &Path) -> String {
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_pbl-gateway"))
        .arg("--dir")
        .arg(dir)
        .env_clear()
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    String::from_utf8(output.stderr).unwrap()
}

fn assert_binary_config_refusal(dir: &Path, reason: &str) {
    assert_eq!(
        binary_refusal_stderr(dir),
        format!("pbl-gateway: CONFIG_INVALID reason={reason}\n")
    );
}

#[test]
#[cfg(unix)]
fn the_binary_refuses_an_unknown_argument_without_echoing_it() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    for arg in [
        OsStr::new("fixture-private-path-or-value"),
        OsStr::from_bytes(b"fixture-private-path-or-value\xff"),
    ] {
        let output = std::process::Command::new(env!("CARGO_BIN_EXE_pbl-gateway"))
            .arg(arg)
            .env_clear()
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(2));
        assert!(output.stdout.is_empty());
        assert_eq!(output.stderr, b"pbl-gateway: START INVALID_ARGUMENT\n");
    }
}

#[test]
fn the_binary_reports_an_unknown_setting_without_echoing_it() {
    let dir = tempdir("private-fixture-path");
    std::fs::write(
        dir.join("settings.json"),
        r#"{"origin":"https://pbl.example.ts.net","rpId":"pbl.example.ts.net","ownerLogin":"fixture-owner","accountSeq":123456789,"SyntheticKeyMaterial":"fixture-secret"}"#,
    )
    .unwrap();
    assert_binary_config_refusal(&dir, "UNKNOWN_FIELD");
}

#[test]
fn the_binary_distinguishes_a_missing_setting_from_a_bad_value() {
    let dir = tempdir("private-fixture-path");
    let path = dir.join("settings.json");
    std::fs::write(
        &path,
        r#"{"rpId":"fixture-host","ownerLogin":"fixture-owner"}"#,
    )
    .unwrap();
    assert_binary_config_refusal(&dir, "MISSING_FIELD");

    std::fs::write(
        &path,
        r#"{"origin":"https://fixture-host","rpId":"fixture-host","accountSeq":"fixture-account","ownerLogin":"fixture-owner"}"#,
    )
    .unwrap();
    assert_binary_config_refusal(&dir, "INVALID_VALUE field=accountSeq");

    std::fs::write(
        &path,
        r#"{"origin":"https://fixture-host","rpId":"fixture-host","dataDir":"fixture-relative-path"}"#,
    )
    .unwrap();
    assert_binary_config_refusal(&dir, "INVALID_VALUE field=dataDir");
}

#[test]
fn the_binary_reports_duplicate_and_nested_setting_errors_without_values() {
    let dir = tempdir("private-fixture-path");
    let path = dir.join("settings.json");
    std::fs::write(
        &path,
        r#"{"origin":"https://fixture-host","rpId":"fixture-host","ownerLogin":"fixture-owner","ownerLogin":"fixture-other-owner"}"#,
    )
    .unwrap();
    assert_binary_config_refusal(&dir, "DUPLICATE_FIELD");

    let mut config = serde_json::json!({
        "origin": "https://fixture-host",
        "rpId": "fixture-host",
        "plan": pbl_account::config::Config::default(),
    });
    config["plan"]["caps"]["SyntheticNestedSecret"] = serde_json::json!("fixture-secret");
    std::fs::write(&path, config.to_string()).unwrap();
    assert_binary_config_refusal(&dir, "UNKNOWN_FIELD");

    config["plan"]["caps"]
        .as_object_mut()
        .unwrap()
        .remove("SyntheticNestedSecret");
    config["plan"]["feeReserveUsd"] = serde_json::json!("fixture-private-amount");
    std::fs::write(&path, config.to_string()).unwrap();
    assert_binary_config_refusal(&dir, "INVALID_VALUE field=plan");
}

#[cfg(unix)]
#[test]
fn the_binary_reports_refusals_in_startup_order() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempdir("private-fixture-path");
    let path = dir.join("settings.json");
    assert_binary_config_refusal(&dir.join("fixture-absent-dir"), "STORAGE_UNAVAILABLE");
    assert_binary_config_refusal(&dir, "SETTINGS_UNREADABLE");
    std::fs::write(&path, br#"{"origin":"fixture-secret"#).unwrap();
    assert_binary_config_refusal(&dir, "INVALID_JSON");

    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o750)).unwrap();
    assert_binary_config_refusal(&dir, "STORAGE_PERMISSIONS");
    std::fs::create_dir(dir.join(".git")).unwrap();
    assert_binary_config_refusal(&dir, "STORAGE_IN_WORK_TREE");

    let dir = tempdir("app-dir-fixture");
    let path = dir.join("settings.json");
    let mut config = serde_json::json!({
        "origin": "https://fixture-host",
        "rpId": "fixture-host",
        "bind": "192.0.2.1:8787",
        "appDir": dir
    });
    std::fs::write(&path, config.to_string()).unwrap();
    assert_binary_config_refusal(&dir, "BIND_NOT_LOOPBACK field=bind");

    config["bind"] = serde_json::json!("127.0.0.1:0");
    std::fs::write(&path, config.to_string()).unwrap();
    assert_binary_config_refusal(&dir, "APP_DIR_OVERLAP field=appDir");

    config["appDir"] = serde_json::json!(dir.join("fixture-absent-app"));
    std::fs::write(&path, config.to_string()).unwrap();
    assert_binary_config_refusal(&dir, "APP_DIR_UNAVAILABLE field=appDir");
}

#[test]
fn a_missing_data_dir_does_not_mask_the_binary_launchd_refusal() {
    let dir = tempdir("no-launchd-fixture");
    let config = serde_json::json!({
        "origin": "https://fixture-host",
        "rpId": "fixture-host",
        "dataDir": dir.join("fixture-absent-data")
    });
    std::fs::write(dir.join("settings.json"), config.to_string()).unwrap();

    let stderr = binary_refusal_stderr(&dir);
    let mut lines = stderr.lines();
    let launchd_reason = lines
        .next()
        .and_then(|line| line.strip_prefix("pbl-gateway: START LAUNCHD_SOCKET_MISSING "));
    assert!(matches!(
        launchd_reason,
        Some("NOT_LAUNCHD" | "NO_SUCH_SOCKET" | "ALREADY_ACTIVATED" | "UNSUPPORTED" | "OTHER")
    ));
    assert_eq!(
        lines.next(),
        Some("pbl-gateway: CONFIG_INVALID reason=LAUNCHD_SOCKET_MISSING")
    );
    assert_eq!(lines.next(), None);
    assert!(!dir.join("token.lock").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_invalid_webauthn_setting_reports_its_field_without_the_value() {
    let dir = ready("badorigin");
    for (origin, rp_id, diagnostic) in [
        (
            "https://fixture-host:bad",
            "fixture-host",
            "CONFIG_INVALID reason=INVALID_VALUE field=origin",
        ),
        (
            "https://192.0.2.1",
            "fixture-host",
            "CONFIG_INVALID reason=INVALID_VALUE field=origin",
        ),
        (
            "https://fixture-host",
            "https://fixture-host",
            "CONFIG_INVALID reason=INVALID_VALUE field=rpId",
        ),
        (
            "https://fixture-other",
            "fixture-host",
            "CONFIG_INVALID reason=WEBAUTHN_CONFIG",
        ),
    ] {
        std::fs::write(
            dir.join("settings.json"),
            format!(r#"{{"origin":"{origin}","rpId":"{rp_id}","bind":"127.0.0.1:0"}}"#),
        )
        .unwrap();

        let refusal = run::start_with_reason(opts(&dir))
            .await
            .err()
            .expect("invalid WebAuthn configuration refuses startup");
        assert_eq!(refusal.to_string(), diagnostic);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_service_starts_when_the_configured_data_dir_is_missing() {
    let dir = ready("nodata");
    let data_dir = tempdir("data-dir-parent").join("not-created");
    let path = dir.join("settings.json");
    let mut config: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    config["dataDir"] = serde_json::json!(data_dir);
    std::fs::write(path, config.to_string()).unwrap();

    let running = run::start(opts(&dir)).await.expect("start without dataDir");
    assert!(!data_dir.exists());
    running.stop();
}

async fn refused(o: Options) -> Code {
    match run::start(o).await {
        Ok(r) => {
            r.stop();
            panic!("the service started");
        }
        Err(c) => c,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_ledger_is_never_created() {
    let dir = tempdir("noledger");
    write_settings(&dir, "127.0.0.1:0");
    assert_eq!(refused(opts(&dir)).await, Code::LedgerMissing);
    assert!(
        !dir.join("ledger.db").exists(),
        "L8: the gateway does not create a ledger"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bad_settings_file_or_a_non_loopback_bind_refuses_to_start() {
    let dir = ready("badbind");
    for bind in ["0.0.0.0:8787", "192.168.1.9:8787", "[::]:8787"] {
        write_settings(&dir, bind);
        assert_eq!(refused(opts(&dir)).await, Code::ConfigInvalid, "{bind}");
    }
    std::fs::write(dir.join("settings.json"), "{ not json").unwrap();
    assert_eq!(refused(opts(&dir)).await, Code::ConfigInvalid);
    std::fs::remove_file(dir.join("settings.json")).unwrap();
    assert_eq!(refused(opts(&dir)).await, Code::ConfigInvalid);
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_folder_open_to_others_or_inside_a_work_tree_refuses_to_start() {
    use std::os::unix::fs::PermissionsExt;
    let dir = ready("perm");
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(refused(opts(&dir)).await, Code::ConfigInvalid);
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o770)).unwrap();
    assert_eq!(refused(opts(&dir)).await, Code::ConfigInvalid);
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();

    let repo = tempdir("worktree");
    std::fs::create_dir(repo.join(".git")).unwrap();
    let inner = repo.join("pbl");
    std::fs::create_dir(&inner).unwrap();
    std::fs::set_permissions(&inner, std::fs::Permissions::from_mode(0o700)).unwrap();
    write_settings(&inner, "127.0.0.1:0");
    create_ledger(&inner, T0);
    assert_eq!(refused(opts(&inner)).await, Code::ConfigInvalid);
}

#[tokio::test(flavor = "multi_thread")]
async fn f3_a_second_gateway_cannot_take_the_token_lock() {
    let dir = ready("lock");
    let first = run::start(opts(&dir)).await.expect("first start");
    // the same folder, the same machine: the lock is held
    assert_eq!(refused(opts(&dir)).await, Code::TokenLockHeld);
    first.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_ledger_that_fails_its_anchor_does_not_start() {
    let dir = ready("anchor");
    std::fs::write(dir.join("ledger.anchor"), "pbl-ledger-anchor v1\n999 00\n").unwrap();
    let c = refused(opts(&dir)).await;
    assert!(
        matches!(c, Code::LedgerAnchorMismatch | Code::LedgerChainBroken),
        "{c:?}"
    );
}

/// SEC1: the service never binds the port itself. Without the socket launchd holds for it, it does not start, so a process
/// that took the port first cannot be mistaken for the gateway, and nothing (no token lock, no admin socket) is taken.
#[tokio::test(flavor = "multi_thread")]
async fn without_the_launchd_socket_the_service_does_not_start() {
    let dir = ready("nolaunchd");
    for e in [
        ActivateError::NotLaunchd,
        ActivateError::NoSuchSocket,
        ActivateError::AlreadyActivated,
        ActivateError::Unsupported,
        ActivateError::Other,
    ] {
        assert_eq!(
            refused(with_sockets(&dir, Err(e))).await,
            Code::ConfigInvalid,
            "{e:?}"
        );
    }
    assert_eq!(
        refused(with_sockets(&dir, Ok(vec![]))).await,
        Code::ConfigInvalid,
        "no socket at all"
    );
    assert!(!dir.join("admin.sock").exists(), "no admin socket was made");
    assert!(
        pbl_toss::TokenLock::acquire(&dir.join("token.lock")).is_ok(),
        "the token lock was not taken"
    );
}

/// The socket check comes before the token lock: with the lock already held and no socket, the refusal is the socket's.
#[tokio::test(flavor = "multi_thread")]
async fn the_socket_is_checked_before_the_token_lock() {
    let dir = ready("order");
    let _held = pbl_toss::TokenLock::acquire(&dir.join("token.lock")).unwrap();
    assert_eq!(
        refused(with_sockets(&dir, Err(ActivateError::NoSuchSocket))).await,
        Code::ConfigInvalid
    );
    assert_eq!(refused(opts(&dir)).await, Code::TokenLockHeld);
}

/// A refusal after the socket was handed over empties its queue first. launchd starts the job again whenever the socket is
/// readable, so connections left waiting would restart a refusing service every throttle interval.
#[tokio::test(flavor = "multi_thread")]
async fn a_refusal_empties_the_handed_socket_queue() {
    let dir = tempdir("drain");
    write_settings(&dir, "127.0.0.1:0"); // no ledger: LEDGER_MISSING after the socket was taken
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let launchd_copy = l.try_clone().unwrap();
    let addr = l.local_addr().unwrap();
    let waiting: Vec<_> = (0..3)
        .map(|_| std::net::TcpStream::connect(addr).unwrap())
        .collect();
    assert_eq!(
        refused(with_sockets(&dir, Ok(vec![l.into()]))).await,
        Code::LedgerMissing
    );
    launchd_copy.set_nonblocking(true).unwrap();
    assert_eq!(
        launchd_copy.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock,
        "nothing left waiting"
    );
    drop(waiting);
    // a refusal before the socket is even looked at (no settings file) drains too
    let dir0 = tempdir("drain0");
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let copy0 = l.try_clone().unwrap();
    let _c0 = std::net::TcpStream::connect(l.local_addr().unwrap()).unwrap();
    assert_eq!(
        refused(with_sockets(&dir0, Ok(vec![l.into()]))).await,
        Code::ConfigInvalid
    );
    copy0.set_nonblocking(true).unwrap();
    assert_eq!(
        copy0.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    // and one after the HTTP side is ready: the admin socket path is taken by a regular file
    let dir1 = ready("drain1");
    std::fs::write(dir1.join("admin.sock"), "").unwrap();
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let copy1 = l.try_clone().unwrap();
    let _c1 = std::net::TcpStream::connect(l.local_addr().unwrap()).unwrap();
    assert_eq!(
        refused(with_sockets(&dir1, Ok(vec![l.into()]))).await,
        Code::ConfigInvalid
    );
    copy1.set_nonblocking(true).unwrap();
    assert_eq!(
        copy1.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    // the same for a socket refused as the wrong one
    let other = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let copy = other.try_clone().unwrap();
    let _c = std::net::TcpStream::connect(other.local_addr().unwrap()).unwrap();
    let a = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let dir2 = ready("drain2");
    assert_eq!(
        refused(with_sockets(&dir2, Ok(vec![other.into(), a.into()]))).await,
        Code::ConfigInvalid
    );
    copy.set_nonblocking(true).unwrap();
    assert_eq!(
        copy.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

/// The handed socket must be the configured loopback address: one socket, the same address and port as `bind`.
#[tokio::test(flavor = "multi_thread")]
async fn a_handed_socket_on_another_address_or_more_than_one_refuses_to_start() {
    let dir = ready("mismatch");
    // `bind` names a port; a socket on any other port is not the one launchd was told to hold
    let other = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let busy = other.local_addr().unwrap().port();
    let wanted = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = wanted.local_addr().unwrap().port();
    drop(wanted);
    write_settings(&dir, &format!("127.0.0.1:{port}"));
    assert_ne!(busy, port);
    assert_eq!(
        refused(with_sockets(&dir, Ok(vec![other.into()]))).await,
        Code::ConfigInvalid
    );
    // IPv6 loopback is not the configured IPv4 loopback
    write_settings(&dir, "127.0.0.1:0");
    if let Ok(v6) = std::net::TcpListener::bind("[::1]:0") {
        assert_eq!(
            refused(with_sockets(&dir, Ok(vec![v6.into()]))).await,
            Code::ConfigInvalid
        );
    }
    // two sockets: not the plist this service installs
    let a = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let b = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    assert_eq!(
        refused(with_sockets(&dir, Ok(vec![a.into(), b.into()]))).await,
        Code::ConfigInvalid
    );
    // a descriptor that is not a socket
    let f = std::fs::File::open(dir.join("settings.json")).unwrap();
    assert_eq!(
        refused(with_sockets(&dir, Ok(vec![f.into()]))).await,
        Code::ConfigInvalid
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_service_serves_on_the_socket_it_was_handed() {
    let dir = ready("handed");
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap();
    write_settings(&dir, &addr.to_string());
    let running = run::start(with_sockets(&dir, Ok(vec![l.into()])))
        .await
        .expect("start");
    assert_eq!(running.http_addr, addr);
    let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    s.write_all(
        b"GET /api/v1/status HTTP/1.1\r\nhost: pbl.example.ts.net\r\nconnection: close\r\n\r\n",
    )
    .await
    .unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).await.unwrap();
    assert!(out.starts_with("HTTP/1.1 401"), "{out}");
    running.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_clean_start_listens_on_loopback_and_serves_the_socket() {
    let dir = ready("clean");
    let running = run::start(opts(&dir)).await.expect("start");
    assert!(running.http_addr.ip().is_loopback());
    // the API wants a session; without keys no broker call is made and the first beat defers
    let mut s = tokio::net::TcpStream::connect(running.http_addr)
        .await
        .unwrap();
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    s.write_all(
        b"GET /api/v1/status HTTP/1.1\r\nhost: pbl.example.ts.net\r\nconnection: close\r\n\r\n",
    )
    .await
    .unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).await.unwrap();
    assert!(out.starts_with("HTTP/1.1 401"), "{out}");
    let r = pbl_gateway::admin::call(
        &dir,
        &pbl_account::admin::Request::Status { redacted: true },
    )
    .await
    .unwrap();
    assert!(matches!(r, pbl_account::admin::Response::Status(_)));
    // the start-up probe without keys is a deferral, not a halt, and nothing was sent to a broker
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(!running.gw.core.lock().unwrap().is_halted());
    // the configured plan settings are on the chain before any plan uses them (P1)
    assert_eq!(
        running.gw.core.lock().unwrap().view.config,
        Some(pbl_account::config::Config::default())
    );
    running.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn the_served_app_folder_may_not_be_or_contain_the_storage_folder() {
    let dir = ready("appdir");
    for app in [
        dir.clone(),
        dir.join("sub"),
        dir.parent().unwrap().to_path_buf(),
    ] {
        std::fs::create_dir_all(&app).ok();
        std::fs::write(
            dir.join("settings.json"),
            format!(
                r#"{{"origin":"https://pbl.example.ts.net","rpId":"pbl.example.ts.net","bind":"127.0.0.1:0","appDir":"{}"}}"#,
                app.display()
            ),
        )
        .unwrap();
        assert_eq!(
            refused(opts(&dir)).await,
            Code::ConfigInvalid,
            "{}",
            app.display()
        );
    }
}

/// SEC-R1 (W3): every start revokes every session, so that a cookie taken while the port stood empty (after a reboot, before the
/// service user logged in; while the service was stopped) is dead once the real service is up. The revocation is in the ledger.
#[tokio::test(flavor = "multi_thread")]
async fn every_start_revokes_all_sessions_and_writes_it_down() {
    use pbl_account::event::Event;
    use pbl_gateway::session::AuthState;
    let dir = ready("revoke");
    // sessions left by an earlier run, on disk
    let before = AuthState::open(&dir);
    before.start_session("cred-a", T0 - 60_000, 7);
    before.start_session("cred-b", T0 - 30_000, 7);
    assert_eq!(AuthState::open(&dir).session_count(), 2);

    let first = run::start(opts(&dir)).await.expect("start");
    assert_eq!(first.app.auth.session_count(), 0, "in memory");
    assert_eq!(
        AuthState::open(&dir).session_count(),
        0,
        "and on disk: a later start must not read them back"
    );
    let revoked = |r: &run::Running| {
        r.gw.core
            .lock()
            .unwrap()
            .log_events(0, 1000)
            .unwrap()
            .into_iter()
            .filter(|(_, _, e)| matches!(e, Event::SessionsRevoked(_)))
            .count()
    };
    assert_eq!(revoked(&first), 1);
    assert!(
        first
            .gw
            .core
            .lock()
            .unwrap()
            .view
            .sessions_revoked_at
            .is_some()
    );
    first.stop();

    // a session made while the service was down is revoked by the next start too, and the event is written again
    AuthState::open(&dir).start_session("cred-a", T0 + 1_000, 7);
    let second = start_again(&dir).await;
    assert_eq!(second.app.auth.session_count(), 0);
    assert_eq!(revoked(&second), 2);
    second.stop();
}

/// W3: the start log says that the revocation of the sessions is not written only when the ledger does not show it. The test runs
/// itself again as a child for each answer of the commit, to read its stderr.
#[test]
fn the_start_log_says_not_written_only_when_the_revocation_is_not_in_the_ledger() {
    const NAME: &str =
        "the_start_log_says_not_written_only_when_the_revocation_is_not_in_the_ledger";
    const CHILD: &str = "PBL_TEST_START_LOG_CHILD";
    let Ok(write) = std::env::var(CHILD) else {
        for (write, not_written) in [
            ("recorded", false),
            ("unanchored", false),
            ("unsure", false),
            ("refused", true),
        ] {
            let out = std::process::Command::new(std::env::current_exe().unwrap())
                .args([NAME, "--exact", "--nocapture"])
                .env(CHILD, write)
                .output()
                .unwrap();
            let text = [out.stdout, out.stderr].concat();
            let text = String::from_utf8_lossy(&text);
            assert!(out.status.success(), "{write}: {text}");
            assert!(text.contains("START NO_KEYS"), "{write}: {text}");
            assert_eq!(
                text.contains("START SESSIONS_REVOKED_NOT_WRITTEN"),
                not_written,
                "{write}: {text}"
            );
        }
        return;
    };
    sqlite_fault::install();
    let dir = ready("log");
    // one thread, so that the fault is armed on the thread that starts the service
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let start = || rt.block_on(run::start(opts(&dir))).expect("start");
    let running = match write.as_str() {
        "unanchored" => {
            std::fs::create_dir(dir.join("ledger.anchor.tmp")).unwrap();
            start()
        }
        "unsure" => sqlite_fault::with("SESSIONS_REVOKED", sqlite_fault::Fault::Landed, start),
        "refused" => sqlite_fault::with("SESSIONS_REVOKED", sqlite_fault::Fault::Refused, start),
        _ => start(),
    };
    {
        let core = running.gw.core.lock().unwrap();
        assert_eq!(core.view.sessions_revoked_at.is_some(), write != "refused");
        assert_eq!(core.is_halted(), write != "recorded");
    }
    running.stop();
}

/// Starts on a folder a gateway was just stopped on. `stop` aborts the tasks; the token lock (held through the admin task)
/// and the ledger lock (held by the gateway, which the tasks share) go when the runtime drops them, a moment later, so the
/// next start may need a retry. `start` takes the token lock first and opens the ledger second, so it is refused with
/// TokenLockHeld until the admin task is dropped and with LedgerWriteFailed while other gateway holders remain; under load
/// the admin task is dropped late.
async fn start_again(dir: &Path) -> run::Running {
    for _ in 0..100 {
        match run::start(opts(dir)).await {
            Ok(r) => return r,
            Err(Code::LedgerWriteFailed | Code::TokenLockHeld) => {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await
            }
            Err(c) => panic!("the next start was refused: {c:?}"),
        }
    }
    panic!("the locks of the earlier start were never released");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_broken_life_plan_file_does_not_hold_the_start_up() {
    let dir = ready("plan");
    let path = dir.join("life-plan.json");
    std::fs::write(&path, b"{\"version\":").unwrap();
    let running = run::start(opts(&dir)).await.expect("start");
    running.shutdown().await;
    assert_eq!(std::fs::read(&path).unwrap(), b"{\"version\":");

    // nor does something that is not a file at all, or a temporary name that cannot be written
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    std::fs::create_dir(dir.join("life-plan.json.tmp")).unwrap();
    start_again(&dir).await.shutdown().await;
}
