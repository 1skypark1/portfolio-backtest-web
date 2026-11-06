//! One request, one answer over the Unix admin socket. Errors carry no path and no peer text.

use pbl_account::admin::{self, MAX_FRAME, Request, Response};
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

#[derive(Debug, PartialEq, Eq)]
pub enum ClientError {
    Connect,
    Send,
    NoAnswer,
    Closed,
    BadFrame,
}

impl fmt::Display for ClientError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            ClientError::Connect => "cannot reach the gateway admin socket",
            ClientError::Send => "could not send the request to the gateway",
            ClientError::NoAnswer => "the gateway did not answer in time",
            ClientError::Closed => "the gateway closed the connection without answering",
            ClientError::BadFrame => "the gateway answer was not a valid admin frame",
        })
    }
}

pub fn request(socket: &Path, req: &Request, timeout: Duration) -> Result<Response, ClientError> {
    let frame = admin::encode(req).map_err(|_| ClientError::Send)?;
    let mut stream = UnixStream::connect(socket).map_err(|_| ClientError::Connect)?;
    stream
        .set_read_timeout(Some(timeout))
        .map_err(|_| ClientError::Connect)?;
    stream
        .set_write_timeout(Some(timeout))
        .map_err(|_| ClientError::Connect)?;
    stream.write_all(&frame).map_err(|_| ClientError::Send)?;
    let mut line = Vec::new();
    let n = BufReader::new((&stream).take(MAX_FRAME as u64 + 2))
        .read_until(b'\n', &mut line)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut => ClientError::NoAnswer,
            _ => ClientError::Closed,
        })?;
    if n == 0 {
        return Err(ClientError::Closed);
    }
    admin::decode::<Response>(&line).map_err(|_| ClientError::BadFrame)
}
