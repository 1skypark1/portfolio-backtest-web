//! `pbl-gateway --notify` (CONTRACT section 8.13), on the binary itself. Only paths that end before the Keychain is asked.

#[path = "common/exit_cleanup.rs"]
mod exit_cleanup;

use std::process::Command;

fn run(args: &[&str]) -> Option<i32> {
    Command::new(env!("CARGO_BIN_EXE_pbl-gateway"))
        .args(args)
        .output()
        .unwrap()
        .status
        .code()
}

#[test]
fn with_nobody_to_tell_it_fails_and_leaves_the_folder_empty() {
    let dir = std::env::temp_dir().join(format!("pbl-notify-argument-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    exit_cleanup::remove_at_exit(&dir);
    let at = dir.to_str().unwrap();
    for kind in ["service_down", "service_back"] {
        assert_eq!(run(&["--notify", kind, "--dir", at]), Some(1), "{kind}");
    }
    // no ledger, no token lock, no settings, no subscription file
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
}

/// The other kinds carry a ledger record (N4), so the command line cannot send them.
#[test]
fn any_other_kind_is_an_invalid_argument() {
    for args in [
        &["--notify", "plan_ready"][..],
        &["--notify", "attention"],
        &["--notify", "nothing"],
        &["--notify"],
    ] {
        assert_eq!(run(args), Some(2), "{args:?}");
    }
}

#[test]
fn trailing_dir_without_a_value_is_an_invalid_argument() {
    for args in [&["--dir"][..], &["--dir", ""]] {
        let out = Command::new(env!("CARGO_BIN_EXE_pbl-gateway"))
            .args(args)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(2), "{args:?}");
        let combined = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(
            combined.contains("START INVALID_ARGUMENT"),
            "{args:?}: {combined}"
        );
    }
}
