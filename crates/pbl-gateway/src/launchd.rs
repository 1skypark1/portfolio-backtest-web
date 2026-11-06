//! The HTTP listener comes from launchd (section 8.2 "바인드", SEC1 of the M6 review).
//!
//! The plist's `Sockets` entry makes launchd create and hold `127.0.0.1:<port>` for as long as the job is loaded, across
//! restarts, crashes and throttling. The service takes that socket (`launch_activate_socket`, called in `main.rs`, the only
//! unsafe code of the service) and never binds a port itself. A process that grabbed the port first therefore cannot be
//! mistaken for the gateway: launchd fails to create the socket, the service gets none and refuses to start, and the owner
//! treats the occupied port as a compromise (runbook).
//!
//! This module holds only safe code: the reasons launchd can give and the check of what it handed over. Tests hand a socket
//! they bound themselves through the same path; the service binary has no other way to get one.

use std::net::{SocketAddr, TcpListener};
use std::os::fd::OwnedFd;

/// The name of the socket entry in the plist (`Sockets` → `Listeners`).
pub const SOCKET_NAME: &str = "Listeners";

/// Why launchd handed over no socket.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActivateError {
    /// The process was not started by launchd as a job (`ESRCH`): run by hand, not through the plist.
    NotLaunchd,
    /// The job has no socket of that name (`ENOENT`): an old plist without `Sockets`, or launchd could not create it.
    NoSuchSocket,
    /// Already taken by this process (`EALREADY`).
    AlreadyActivated,
    /// Not macOS: there is no launchd.
    Unsupported,
    /// Any other answer.
    Other,
}

impl ActivateError {
    /// The fixed word in the start log line.
    pub fn word(self) -> &'static str {
        match self {
            ActivateError::NotLaunchd => "NOT_LAUNCHD",
            ActivateError::NoSuchSocket => "NO_SUCH_SOCKET",
            ActivateError::AlreadyActivated => "ALREADY_ACTIVATED",
            ActivateError::Unsupported => "UNSUPPORTED",
            ActivateError::Other => "OTHER",
        }
    }
}

/// Why the handed sockets were refused, as the fixed word of the start log line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// launchd gave nothing (`START LAUNCHD_SOCKET_MISSING <reason>`).
    Missing(ActivateError),
    /// launchd gave something other than the one configured socket (`START LAUNCHD_SOCKET_MISMATCH`).
    Mismatch,
}

impl Refusal {
    pub fn log_line(self) -> String {
        match self {
            Refusal::Missing(e) => format!("START LAUNCHD_SOCKET_MISSING {}", e.word()),
            Refusal::Mismatch => "START LAUNCHD_SOCKET_MISMATCH".to_string(),
        }
    }
}

/// Accepts and closes whatever waits on a socket the service will not serve. launchd starts the job again whenever its socket
/// is readable, so connections left in the queue would restart a refusing service every throttle interval. Bounded, so a flood
/// cannot keep a refusal from finishing.
pub fn drain(listener: &TcpListener) {
    if listener.set_nonblocking(true).is_err() {
        return;
    }
    for _ in 0..1024 {
        if listener.accept().is_err() {
            return;
        }
    }
}

/// The sockets launchd handed over, until the service starts serving on one. Dropped unused (any start refusal, before or
/// after the sockets were checked), every one of them is drained.
#[derive(Debug)]
pub struct Taken(Vec<TcpListener>);

impl Taken {
    /// Holds what launchd handed over from the first moment, so that no refusal can leave a queue behind.
    pub fn hold(handed: Result<Vec<OwnedFd>, ActivateError>) -> Result<Taken, Refusal> {
        let fds = handed.map_err(Refusal::Missing)?;
        if fds.is_empty() {
            return Err(Refusal::Missing(ActivateError::NoSuchSocket));
        }
        Ok(Taken(fds.into_iter().map(TcpListener::from).collect()))
    }

    /// The one socket must be a TCP socket on the configured address. `want` comes from `bind` in `settings.json`; port 0
    /// there accepts any port (tests). Leaves the listener non-blocking, ready for tokio.
    pub fn check(&self, want: SocketAddr) -> Result<(), Refusal> {
        let [listener] = self.0.as_slice() else {
            return Err(Refusal::Mismatch);
        };
        // a descriptor that is not a socket has no local address
        let addr = listener.local_addr().map_err(|_| Refusal::Mismatch)?;
        if addr.ip() != want.ip() || !addr.ip().is_loopback() {
            return Err(Refusal::Mismatch);
        }
        if want.port() != 0 && addr.port() != want.port() {
            return Err(Refusal::Mismatch);
        }
        listener
            .set_nonblocking(true)
            .map_err(|_| Refusal::Mismatch)
    }

    pub fn local_addr(&self) -> Option<SocketAddr> {
        self.0.first().and_then(|l| l.local_addr().ok())
    }

    /// Hands the checked socket over to be served; from here on nothing drains it. Call it last, when nothing can refuse.
    pub fn into_listener(mut self) -> Option<TcpListener> {
        if self.0.len() != 1 {
            return None;
        }
        self.0.pop()
    }
}

impl Drop for Taken {
    fn drop(&mut self) {
        for l in &self.0 {
            drain(l);
        }
    }
}

/// [`Taken::hold`] and [`Taken::check`] in one step. Every refused socket is drained (see [`drain`]).
pub fn take(
    handed: Result<Vec<OwnedFd>, ActivateError>,
    want: SocketAddr,
) -> Result<Taken, Refusal> {
    let taken = Taken::hold(handed)?;
    taken.check(want)?;
    Ok(taken)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lo() -> TcpListener {
        TcpListener::bind("127.0.0.1:0").unwrap()
    }

    #[test]
    fn the_one_configured_socket_is_taken() {
        let l = lo();
        let addr = l.local_addr().unwrap();
        let got = take(Ok(vec![l.into()]), addr).unwrap();
        assert_eq!(got.local_addr().unwrap(), addr);
        assert_eq!(got.into_listener().unwrap().local_addr().unwrap(), addr);
        // port 0 in `bind` takes any port on that address
        let l = lo();
        let addr = l.local_addr().unwrap();
        let any: SocketAddr = "127.0.0.1:0".parse().unwrap();
        assert_eq!(
            take(Ok(vec![l.into()]), any).unwrap().local_addr().unwrap(),
            addr
        );
    }

    #[test]
    fn anything_else_is_refused_with_a_fixed_word() {
        let want: SocketAddr = "127.0.0.1:0".parse().unwrap();
        assert_eq!(
            take(Err(ActivateError::NotLaunchd), want).unwrap_err(),
            Refusal::Missing(ActivateError::NotLaunchd)
        );
        assert_eq!(
            take(Ok(vec![]), want).unwrap_err(),
            Refusal::Missing(ActivateError::NoSuchSocket)
        );
        assert_eq!(
            take(Ok(vec![lo().into(), lo().into()]), want).unwrap_err(),
            Refusal::Mismatch
        );
        let l = lo();
        let mut other = l.local_addr().unwrap();
        other.set_port(other.port().wrapping_add(1).max(1));
        assert_eq!(
            take(Ok(vec![l.into()]), other).unwrap_err(),
            Refusal::Mismatch
        );
        assert_eq!(
            Refusal::Missing(ActivateError::NoSuchSocket).log_line(),
            "START LAUNCHD_SOCKET_MISSING NO_SUCH_SOCKET"
        );
        assert_eq!(
            Refusal::Mismatch.log_line(),
            "START LAUNCHD_SOCKET_MISMATCH"
        );
    }
}
