use std::fs::{File, OpenOptions};
use std::path::Path;

/// Exclusive advisory lock on `token.lock`. Holding it is the proof that this process is the only token issuer on the
/// machine: Toss allows one token per client and a new token invalidates the previous one. The lock is released when this is
/// dropped (or the process exits). `TossClient::new` takes ownership of one, so a client cannot exist without it.
#[derive(Debug)]
pub struct TokenLock {
    _file: File,
}

#[derive(Debug)]
pub enum TokenLockError {
    /// Another process holds the lock (`TOKEN_LOCK_HELD`).
    Held,
    Io(std::io::ErrorKind),
}

impl std::fmt::Display for TokenLockError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TokenLockError::Held => f.write_str("token lock is held by another process"),
            TokenLockError::Io(k) => write!(f, "token lock i/o error: {k:?}"),
        }
    }
}

impl std::error::Error for TokenLockError {}

impl TokenLock {
    /// `path` is the lock file itself (the service user's folder joined with `token.lock`). Created with mode 0600.
    pub fn acquire(path: &Path) -> Result<TokenLock, TokenLockError> {
        let mut opts = OpenOptions::new();
        opts.create(true).write(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let file = opts.open(path).map_err(|e| TokenLockError::Io(e.kind()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))
                .map_err(|e| TokenLockError::Io(e.kind()))?;
        }
        match file.try_lock() {
            Ok(()) => Ok(TokenLock { _file: file }),
            Err(std::fs::TryLockError::WouldBlock) => Err(TokenLockError::Held),
            Err(std::fs::TryLockError::Error(e)) => Err(TokenLockError::Io(e.kind())),
        }
    }
}
