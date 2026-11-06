//! Creating and verifying the ledger works in the storage folder, with no gateway. Every test uses a temporary folder and
//! synthetic data; nothing here touches a real folder, ledger or key.
mod common;

use common::{FakeTerm, NOW_MS, Outcome, TempDir, cfg, go, own_uid};
use pbl_account::event::Event;
use pbl_ledger::Ledger;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::path::Path;

const DATE: &str = "2026-11-06";

/// A storage folder as the gateway wants it: owned by us, mode 0700.
fn storage() -> TempDir {
    let d = TempDir::new();
    fs::set_permissions(&d.0, fs::Permissions::from_mode(0o700)).unwrap();
    d
}

fn create(dir: &Path, extra: &[&str]) -> Outcome {
    let d = dir.to_str().unwrap();
    let mut args = vec!["--dir", d, "ledger", "init"];
    args.extend_from_slice(extra);
    go(
        &args,
        &cfg(Path::new("/nonexistent/x.sock")),
        &mut FakeTerm::owner(&[]),
    )
}

fn create_ok(dir: &Path) -> Outcome {
    create(dir, &["--trading-date", DATE])
}

fn verify_offline(dir: &Path) -> Outcome {
    let d = dir.to_str().unwrap();
    go(
        &["--dir", d, "ledger", "verify", "--offline"],
        &cfg(Path::new("/nonexistent/x.sock")),
        &mut FakeTerm::piped(),
    )
}

/// Output the owner sees must not carry the folder path.
fn no_path(o: &Outcome, dir: &Path) {
    let p = dir.to_str().unwrap();
    assert!(
        !o.out.contains(p) && !o.err.contains(p),
        "path leaked: {o:?}",
        o = (&o.out, &o.err)
    );
}

fn genesis_of(dir: &Path) -> (bool, String) {
    let (l, _) = Ledger::open(dir).unwrap();
    let e = l.get(1).unwrap().unwrap();
    assert_eq!(e.kind, "GENESIS");
    match Event::from_parts(&e.kind, e.v, &e.payload).unwrap() {
        Event::Genesis(g) => (g.recovered, g.creation_trading_date.to_string()),
        other => panic!("not a genesis: {other:?}"),
    }
}

fn files(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    v.sort();
    v
}

#[test]
fn a_fresh_folder_gets_a_verified_ledger_holding_only_genesis() {
    let d = storage();
    let o = create_ok(&d.0);
    assert_eq!(o.code, 0, "{}", o.err);
    assert!(o.out.contains("ledger created"), "{}", o.out);
    no_path(&o, &d.0);
    let r = Ledger::verify_readonly(&d.0).unwrap();
    assert_eq!(r.events, 1);
    assert_eq!(genesis_of(&d.0), (false, DATE.to_string()));
    let mode = |n: &str| fs::metadata(d.0.join(n)).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode("ledger.db"), 0o600);
    assert_eq!(mode("token.lock"), 0o600);
}

#[test]
fn an_existing_ledger_is_never_overwritten() {
    let d = storage();
    assert_eq!(create_ok(&d.0).code, 0);
    let before = (
        fs::read(d.0.join("ledger.db")).unwrap(),
        fs::read(d.0.join("ledger.anchor")).unwrap(),
    );
    let o = create_ok(&d.0);
    assert_eq!(o.code, 1);
    assert!(o.err.contains("already exists"), "{}", o.err);
    assert!(o.err.contains("--recover"), "{}", o.err);
    no_path(&o, &d.0);
    let after = (
        fs::read(d.0.join("ledger.db")).unwrap(),
        fs::read(d.0.join("ledger.anchor")).unwrap(),
    );
    assert_eq!(before, after);
}

#[test]
fn recover_archives_the_old_files_read_only_and_starts_a_new_ledger() {
    let d = storage();
    assert_eq!(create_ok(&d.0).code, 0);
    let old = fs::read(d.0.join("ledger.db")).unwrap();
    let o = create(&d.0, &["--recover", "--trading-date", DATE]);
    assert_eq!(o.code, 0, "{}", o.err);
    no_path(&o, &d.0);
    let names = files(&d.0);
    let archived: Vec<&String> = names
        .iter()
        .filter(|n| n.starts_with("ledger.broken-") && n.ends_with(".db"))
        .collect();
    assert_eq!(archived.len(), 1, "{names:?}");
    let a = d.0.join(archived[0]);
    assert_eq!(fs::read(&a).unwrap(), old, "the old bytes are kept");
    assert_eq!(fs::metadata(&a).unwrap().permissions().mode() & 0o222, 0);
    assert_eq!(genesis_of(&d.0), (true, DATE.to_string()));
}

#[test]
fn recover_with_nothing_to_archive_is_refused_and_creates_nothing() {
    let d = storage();
    let o = create(&d.0, &["--recover", "--trading-date", DATE]);
    assert_eq!(o.code, 1);
    assert!(!d.0.join("ledger.db").exists());
    no_path(&o, &d.0);
}

#[test]
fn a_gateway_answering_on_the_socket_blocks_creation() {
    let d = storage();
    let _live = UnixListener::bind(d.0.join("admin.sock")).unwrap();
    let o = create_ok(&d.0);
    assert_eq!(o.code, 1);
    assert!(o.err.contains("running"), "{}", o.err);
    assert!(!d.0.join("ledger.db").exists());
    no_path(&o, &d.0);
}

#[test]
fn a_leftover_socket_file_does_not_block_creation() {
    let d = storage();
    drop(UnixListener::bind(d.0.join("admin.sock")).unwrap());
    assert!(d.0.join("admin.sock").exists());
    assert_eq!(create_ok(&d.0).code, 0);
}

#[test]
fn a_regular_file_where_the_socket_belongs_blocks_creation() {
    // Not a socket we can positively call dead: stop rather than guess.
    let d = storage();
    fs::write(d.0.join("admin.sock"), b"x").unwrap();
    let o = create_ok(&d.0);
    assert_eq!(o.code, 1);
    assert!(o.err.contains("not a socket"), "{}", o.err);
    assert!(!d.0.join("ledger.db").exists());
}

#[test]
fn a_held_token_lock_blocks_creation_until_it_is_released() {
    let d = storage();
    let f = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(d.0.join("token.lock"))
        .unwrap();
    f.try_lock().unwrap();
    let o = create_ok(&d.0);
    assert_eq!(o.code, 1);
    assert!(o.err.contains("lock"), "{}", o.err);
    assert!(!d.0.join("ledger.db").exists());
    no_path(&o, &d.0);
    drop(f);
    assert_eq!(create_ok(&d.0).code, 0);
}

#[test]
fn the_token_lock_is_released_after_creation_so_the_gateway_can_start() {
    let d = storage();
    assert_eq!(create_ok(&d.0).code, 0);
    let f = fs::OpenOptions::new()
        .write(true)
        .open(d.0.join("token.lock"))
        .unwrap();
    assert!(f.try_lock().is_ok());
}

#[test]
fn the_folder_must_exist_be_private_and_belong_to_the_running_user() {
    // missing
    let base = storage();
    let missing = base.0.join("nope");
    let o = create_ok(&missing);
    assert_eq!(o.code, 1);
    assert!(!missing.exists(), "the folder is never created here");
    no_path(&o, &missing);

    // group/other access
    let open = TempDir::new();
    fs::set_permissions(&open.0, fs::Permissions::from_mode(0o755)).unwrap();
    let o = create_ok(&open.0);
    assert_eq!(o.code, 1);
    assert!(o.err.contains("0700"), "{}", o.err);
    assert!(!open.0.join("ledger.db").exists());

    // not writable by the owner
    let ro = TempDir::new();
    fs::set_permissions(&ro.0, fs::Permissions::from_mode(0o500)).unwrap();
    assert_eq!(create_ok(&ro.0).code, 1);
    fs::set_permissions(&ro.0, fs::Permissions::from_mode(0o700)).unwrap();

    // someone else's folder, and an unknown running user
    let d = storage();
    let c = |uid: fn() -> Option<u32>| {
        let mut c = cfg(Path::new("/nonexistent/x.sock"));
        c.uid = uid;
        c
    };
    let dir = d.0.to_str().unwrap().to_string();
    let args = ["--dir", &dir, "ledger", "init", "--trading-date", DATE];
    assert_ne!(own_uid(), Some(u32::MAX - 1));
    let o = go(&args, &c(|| Some(u32::MAX - 1)), &mut FakeTerm::owner(&[]));
    assert_eq!(o.code, 1);
    assert!(!d.0.join("ledger.db").exists());
    let o = go(&args, &c(|| None), &mut FakeTerm::owner(&[]));
    assert_eq!(o.code, 1);
    assert!(!d.0.join("ledger.db").exists());
}

#[test]
fn a_folder_inside_a_git_checkout_is_refused() {
    let repo = TempDir::new();
    fs::create_dir(repo.0.join(".git")).unwrap();
    let inner = repo.0.join("store");
    fs::create_dir(&inner).unwrap();
    fs::set_permissions(&inner, fs::Permissions::from_mode(0o700)).unwrap();
    let o = create_ok(&inner);
    assert_eq!(o.code, 1);
    assert!(!inner.join("ledger.db").exists());
}

#[test]
fn the_trading_date_must_be_a_recent_new_york_weekday() {
    let d = storage();
    for (date, why) in [
        ("2026-11-07", "saturday"),
        ("2026-11-08", "sunday"),
        ("2026-11-09", "future"),
        ("2026-10-26", "more than ten days back"),
        ("2026-02-30", "not a date"),
        ("20261106", "wrong shape"),
        ("", "empty"),
    ] {
        let o = create(&d.0, &["--trading-date", date]);
        assert_eq!(o.code, 2, "{why}: {}", o.err);
        assert!(!d.0.join("ledger.db").exists(), "{why}");
        assert!(!o.err.contains(date) || date.is_empty(), "{why} echoed");
    }
    // missing entirely
    let o = create(&d.0, &[]);
    assert_eq!(o.code, 2);
    assert!(o.err.contains("--trading-date"), "{}", o.err);
    // the Thursday before is fine, and so is today
    assert_eq!(create(&d.0, &["--trading-date", "2026-11-05"]).code, 0);
}

#[test]
fn the_ten_day_window_includes_its_first_day_and_stops_after_it() {
    // today is Friday 2026-11-06: ten days back is Tuesday 2026-10-27, eleven days back is Monday 2026-10-26
    let a = storage();
    assert_eq!(create(&a.0, &["--trading-date", "2026-10-27"]).code, 0);
    let b = storage();
    assert_eq!(create(&b.0, &["--trading-date", "2026-10-26"]).code, 2);
}

#[test]
fn today_in_new_york_is_judged_conservatively() {
    // 02:00Z on Saturday is still Friday evening in New York: Friday is the newest date allowed, Saturday is not.
    let d = storage();
    let at = |ms: i64, date: &str, dir: &Path| {
        let mut c = cfg(Path::new("/nonexistent/x.sock"));
        c.now_ms = ms;
        let dir = dir.to_str().unwrap();
        go(
            &["--dir", dir, "ledger", "init", "--trading-date", date],
            &c,
            &mut FakeTerm::owner(&[]),
        )
    };
    let sat_0200z = NOW_MS + (24 + 14) * 3_600_000;
    assert_eq!(at(sat_0200z, "2026-11-07", &d.0).code, 2);
    assert_eq!(at(sat_0200z, "2026-11-06", &d.0).code, 0);
}

#[test]
fn offline_verify_reads_the_folder_without_a_gateway_or_a_terminal() {
    let d = storage();
    assert_eq!(create_ok(&d.0).code, 0);
    let before = (
        fs::read(d.0.join("ledger.db")).unwrap(),
        fs::read(d.0.join("ledger.anchor")).unwrap(),
    );
    let names_before = files(&d.0);
    let o = verify_offline(&d.0);
    assert_eq!(o.code, 0, "{}", o.err);
    assert_eq!(names_before, files(&d.0), "no file is added or removed");
    assert!(o.out.starts_with("ok: 1 events"), "{}", o.out);
    no_path(&o, &d.0);
    let after = (
        fs::read(d.0.join("ledger.db")).unwrap(),
        fs::read(d.0.join("ledger.anchor")).unwrap(),
    );
    assert_eq!(before, after, "read-only");
}

#[test]
fn offline_verify_reports_a_broken_or_missing_ledger_by_code_only() {
    let d = storage();
    let o = verify_offline(&d.0);
    assert_eq!(o.code, 1);
    assert!(o.err.contains("LEDGER_MISSING"), "{}", o.err);

    assert_eq!(create_ok(&d.0).code, 0);
    fs::write(d.0.join("ledger.anchor"), b"garbage").unwrap();
    let o = verify_offline(&d.0);
    assert_eq!(o.code, 1);
    assert!(o.err.contains("LEDGER_ANCHOR_MISMATCH"), "{}", o.err);
    assert!(!o.err.contains("garbage"));
    no_path(&o, &d.0);
}

#[test]
fn offline_verify_says_so_when_a_writer_holds_the_ledger() {
    let d = storage();
    assert_eq!(create_ok(&d.0).code, 0);
    let (_writer, _) = Ledger::open(&d.0).unwrap();
    let o = verify_offline(&d.0);
    assert_eq!(o.code, 1);
    assert!(o.err.contains("in use"), "{}", o.err);
    no_path(&o, &d.0);
}

#[test]
fn verify_through_the_socket_still_fails_closed_when_there_is_no_socket() {
    let c = cfg(Path::new("/nonexistent/x.sock"));
    let o = go(&["ledger", "verify"], &c, &mut FakeTerm::piped());
    assert_eq!(o.code, 1);
}
