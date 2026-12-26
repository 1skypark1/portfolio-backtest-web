//! `pbl-gateway`: the service. `--dir <folder>` is the service user's storage folder (default
//! `~/Library/Application Support/pbl`). Everything else is in `settings.json` there.
//! The exit status is 0 only for a clean stop; a start refusal prints its section 8.14 code and exits 2 (launchd does not
//! restart it on its own, the keeper does; see the plist template).
//!
//! `--notify service_down|service_back` is not the service: it sends that one fixed push to every stored subscription and
//! exits, with 0 when at least one push service took it and with 1 when none did. The keeper runs it (section 8.13, N7). It
//! takes no socket, opens no ledger and writes no file.
//!
//! The HTTP listener is the socket launchd holds for the job (plist `Sockets`, section 8.2). The binary has no option, variable
//! or fallback that binds a port: started any other way it refuses with `CONFIG_INVALID` (`START LAUNCHD_SOCKET_MISSING`).

use pbl_gateway::keys::MacKeychain;
use pbl_gateway::launchd::ActivateError;
use pbl_gateway::push;
use pbl_gateway::run::{self, Options};
use pbl_notify::Kind;
use std::os::fd::OwnedFd;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

/// Asks launchd for the job's listening sockets (`launch_activate_socket`, <launch.h>, in libSystem). The only unsafe code of
/// the service; the library crate forbids unsafe code.
#[cfg(target_os = "macos")]
fn launchd_sockets() -> Result<Vec<OwnedFd>, ActivateError> {
    use std::ffi::{c_char, c_int, c_void};
    use std::os::fd::FromRawFd;

    unsafe extern "C" {
        fn launch_activate_socket(
            name: *const c_char,
            fds: *mut *mut c_int,
            cnt: *mut usize,
        ) -> c_int;
        fn free(ptr: *mut c_void);
        fn fcntl(fd: c_int, cmd: c_int, ...) -> c_int;
    }
    // macOS errno values (<sys/errno.h>)
    const ENOENT: c_int = 2;
    const ESRCH: c_int = 3;
    const EALREADY: c_int = 37;
    // <fcntl.h>
    const F_SETFD: c_int = 2;
    const FD_CLOEXEC: c_int = 1;

    let name = c"Listeners";
    debug_assert_eq!(name.to_str(), Ok(pbl_gateway::launchd::SOCKET_NAME));
    let mut fds: *mut c_int = std::ptr::null_mut();
    let mut cnt: usize = 0;
    // SAFETY: `name` is a NUL-terminated string that outlives the call; `fds` and `cnt` are valid out-pointers.
    let rc = unsafe { launch_activate_socket(name.as_ptr(), &mut fds, &mut cnt) };
    if rc != 0 {
        return Err(match rc {
            ESRCH => ActivateError::NotLaunchd,
            ENOENT => ActivateError::NoSuchSocket,
            EALREADY => ActivateError::AlreadyActivated,
            _ => ActivateError::Other,
        });
    }
    if fds.is_null() {
        return Ok(Vec::new());
    }
    let mut out = Vec::with_capacity(cnt);
    let mut bad = false;
    for i in 0..cnt {
        // SAFETY: on success launchd returns an array of `cnt` descriptors at `fds`; `i < cnt`.
        let fd = unsafe { *fds.add(i) };
        if fd < 0 {
            bad = true;
            continue;
        }
        // SAFETY: each descriptor is open and handed to this process to own; nothing else in it holds the number.
        out.push(unsafe { OwnedFd::from_raw_fd(fd) });
        // the listener must not leak into child processes (`/usr/bin/security` for the Keychain)
        // SAFETY: `fd` is open and owned (just above); F_SETFD takes one int argument.
        if unsafe { fcntl(fd, F_SETFD, FD_CLOEXEC) } == -1 {
            bad = true;
        }
    }
    // SAFETY: the array was allocated by launchd with malloc and is freed once, after its last read.
    unsafe { free(fds.cast()) };
    if bad {
        return Err(ActivateError::Other);
    }
    Ok(out)
}

#[cfg(not(target_os = "macos"))]
fn launchd_sockets() -> Result<Vec<OwnedFd>, ActivateError> {
    Err(ActivateError::Unsupported)
}

fn invalid_argument() -> ! {
    pbl_gateway::logline("START INVALID_ARGUMENT");
    std::process::exit(2);
}

/// Longer than this and the alert is given up, so that a Keychain or a push service that does not answer ends the run.
const NOTIFY_LIMIT: std::time::Duration = std::time::Duration::from_secs(45);

/// Only the two kinds that have no ledger record; the others go through N4.
fn alert_kind(name: Option<&str>) -> Option<Kind> {
    [Kind::ServiceDown, Kind::ServiceBack]
        .into_iter()
        .find(|k| Some(k.key()) == name)
}

fn notify(dir: &std::path::Path, kind: Kind) -> ! {
    // A subscription that hangs does not undo one that took it: a failure makes the keeper send to all of them again.
    let took = Arc::new(AtomicBool::new(false));
    let seen = took.clone();
    std::thread::spawn(move || {
        std::thread::sleep(NOTIFY_LIMIT);
        std::process::exit(if seen.load(Ordering::SeqCst) { 0 } else { 1 });
    });
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let sent = push::send_once(dir, &MacKeychain::new("pbl-gateway"), &mut |sender, sub| {
        let answer = sender.send(sub, kind, now);
        if answer.is_ok() {
            took.store(true, Ordering::SeqCst);
        }
        answer
    });
    std::process::exit(if sent { 0 } else { 1 });
}

#[tokio::main]
async fn main() {
    let mut dir: Option<PathBuf> = None;
    let mut alert: Option<Kind> = None;
    let mut args = std::env::args_os()
        .skip(1)
        .map(|arg| arg.into_string().unwrap_or_else(|_| invalid_argument()));
    while let Some(a) = args.next() {
        match a.as_str() {
            "--dir" => dir = args.next().map(PathBuf::from),
            "--notify" => match alert_kind(args.next().as_deref()) {
                Some(kind) => alert = Some(kind),
                None => invalid_argument(),
            },
            "--version" => {
                println!("pbl-gateway {}", env!("CARGO_PKG_VERSION"));
                return;
            }
            _ => invalid_argument(),
        }
    }
    let Some(dir) = dir.or_else(run::default_dir) else {
        eprintln!("pbl-gateway: no storage folder (set --dir or HOME)");
        std::process::exit(2);
    };
    if let Some(kind) = alert {
        notify(&dir, kind);
    }
    let opts = Options {
        dir,
        keys: Arc::new(MacKeychain::new("pbl-gateway")),
        clock: run::system_clock(),
        broker_factory: None,
        sockets: launchd_sockets(),
    };
    match run::start_with_reason(opts).await {
        Ok(running) => running.wait().await,
        Err(refusal) => {
            eprintln!("pbl-gateway: {refusal}");
            std::process::exit(2);
        }
    }
}

#[cfg(test)]
mod tests {
    /// A process that launchd did not start as this job has no socket to take, so the binary refuses to start.
    #[test]
    fn outside_its_launchd_job_there_is_no_socket() {
        assert!(super::launchd_sockets().is_err());
    }
}
