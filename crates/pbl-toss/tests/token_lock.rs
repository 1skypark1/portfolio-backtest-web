mod common;
use pbl_toss::{TokenLock, TokenLockError};

#[test]
fn second_lock_on_same_file_is_refused_until_the_first_drops() {
    let dir = common::temp_dir("lock");
    let path = dir.join("token.lock");
    let first = TokenLock::acquire(&path).unwrap();
    let second = TokenLock::acquire(&path);
    assert!(matches!(second, Err(TokenLockError::Held)), "{second:?}");
    drop(first);
    assert!(TokenLock::acquire(&path).is_ok());
}

#[cfg(unix)]
#[test]
fn lock_file_is_private() {
    use std::os::unix::fs::PermissionsExt;
    let dir = common::temp_dir("lockmode");
    let path = dir.join("token.lock");
    let _l = TokenLock::acquire(&path).unwrap();
    let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
}
