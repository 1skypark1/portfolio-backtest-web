//! Folders for the tests that run as their own binaries. Each one is removed when the test binary exits, which libtest
//! does the same way after a pass and after a failed test. A guard per folder would not do: a harness is dropped while
//! a restarted gateway still uses its folder. A binary that is killed or aborts leaves its folders.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once, PoisonError};

static MADE: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

unsafe extern "C" {
    safe fn atexit(callback: extern "C" fn()) -> std::ffi::c_int;
}

pub fn remove_at_exit(dir: &Path) {
    static REGISTER: Once = Once::new();
    REGISTER.call_once(|| assert_eq!(atexit(remove_all), 0, "atexit"));
    MADE.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .push(dir.to_path_buf());
}

extern "C" fn remove_all() {
    for dir in MADE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .drain(..)
    {
        // a test that panicked may have left its folder without write access
        #[cfg(unix)]
        if std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        if let Err(e) = std::fs::remove_dir_all(&dir)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            eprintln!("exit_cleanup: {} is left: {e}", dir.display());
        }
    }
}
