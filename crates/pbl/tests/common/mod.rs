//! A fake admin socket and a scripted terminal for the CLI tests. Synthetic data only; nothing touches a real gateway.
#![allow(dead_code)]

use pbl::run::{Config, Terminal, run};
use pbl_account::admin::{self, Request, Response};
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

static COUNTER: AtomicUsize = AtomicUsize::new(0);

pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new() -> TempDir {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let p = std::env::temp_dir().join(format!("pbl-t-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&p).unwrap();
        TempDir(p)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub enum Reply {
    Frame(Vec<u8>),
    /// Accept the request and never answer (until the test ends).
    Silent,
}

impl Reply {
    pub fn ok(r: Response) -> Reply {
        Reply::Frame(admin::encode(&r).unwrap())
    }
}

pub struct FakeGateway {
    pub dir: TempDir,
    pub sock: PathBuf,
    stop: Arc<AtomicBool>,
    seen: Arc<Mutex<Vec<Request>>>,
    handle: Option<JoinHandle<()>>,
}

impl FakeGateway {
    pub fn start(replies: Vec<Reply>) -> FakeGateway {
        let dir = TempDir::new();
        let sock = dir.0.join("a.sock");
        let listener = UnixListener::bind(&sock).unwrap();
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (stop2, seen2) = (stop.clone(), seen.clone());
        let handle = thread::spawn(move || {
            let mut replies = replies.into_iter();
            while !stop2.load(Ordering::SeqCst) {
                let Ok((stream, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(5));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                let mut line = Vec::new();
                BufReader::new(&stream)
                    .read_until(b'\n', &mut line)
                    .unwrap();
                if let Ok(req) = admin::decode::<Request>(&line) {
                    seen2.lock().unwrap().push(req);
                }
                match replies.next() {
                    Some(Reply::Frame(b)) => {
                        let _ = (&stream).write_all(&b);
                    }
                    Some(Reply::Silent) => {
                        while !stop2.load(Ordering::SeqCst) {
                            thread::sleep(Duration::from_millis(5));
                        }
                    }
                    None => {}
                }
            }
        });
        FakeGateway {
            dir,
            sock,
            stop,
            seen,
            handle: Some(handle),
        }
    }

    /// Stops the server and returns the requests it decoded, in order.
    pub fn finish(mut self) -> Vec<Request> {
        self.stop.store(true, Ordering::SeqCst);
        self.handle.take().unwrap().join().unwrap();
        self.seen.lock().unwrap().clone()
    }
}

pub struct FakeTerm {
    pub interactive: bool,
    pub secrets: Vec<String>,
    pub prompts: Vec<String>,
    pub reads: usize,
}

impl FakeTerm {
    pub fn owner(secrets: &[&str]) -> FakeTerm {
        FakeTerm {
            interactive: true,
            secrets: secrets.iter().map(|s| s.to_string()).collect(),
            prompts: vec![],
            reads: 0,
        }
    }
    pub fn piped() -> FakeTerm {
        FakeTerm {
            interactive: false,
            secrets: vec![],
            prompts: vec![],
            reads: 0,
        }
    }
}

impl Terminal for FakeTerm {
    fn is_interactive(&self) -> bool {
        self.interactive
    }
    fn read_secret(&mut self, prompt: &str) -> io::Result<String> {
        self.prompts.push(prompt.to_string());
        self.reads += 1;
        if self.secrets.is_empty() {
            return Err(io::Error::other("no input"));
        }
        Ok(self.secrets.remove(0))
    }
    /// Scripted answers come from the same queue as the hidden values, in order.
    fn read_line(&mut self, prompt: &str) -> io::Result<String> {
        self.read_secret(prompt)
    }
}

pub struct Outcome {
    pub code: i32,
    pub out: String,
    pub err: String,
}

/// 2026-11-06T12:00:00Z, a Friday.
pub const NOW_MS: i64 = 1_793_966_400_000;

/// The user id that owns a folder this process just created, i.e. the running user, without asking the system.
pub fn own_uid() -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    let d = TempDir::new();
    std::fs::metadata(&d.0).ok().map(|m| m.uid())
}

pub fn cfg(sock: &std::path::Path) -> Config {
    Config {
        default_socket: Some(sock.to_path_buf()),
        default_dir: None,
        timeout: Duration::from_millis(1500),
        poll: Duration::from_millis(5),
        now_ms: NOW_MS,
        uid: own_uid,
    }
}

pub fn go(args: &[&str], cfg: &Config, term: &mut FakeTerm) -> Outcome {
    let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let code = run(&args, cfg, term, &mut out, &mut err);
    Outcome {
        code,
        out: String::from_utf8(out).unwrap(),
        err: String::from_utf8(err).unwrap(),
    }
}
