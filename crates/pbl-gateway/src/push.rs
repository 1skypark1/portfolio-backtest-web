//! Web Push delivery (section 8.13). The gateway commits `NOTIFY_SENT{k}` first (N4); this module only sends. The one
//! exception is [`send_once`], which the keeper's alerts use while there may be no gateway and no ledger to write.

use crate::keys::KeyStore;
use pbl_notify::{Kind, NotifyError, Sender, Subscription, VapidKey};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

/// Where a notification goes. Tests record the kinds; production posts to the stored subscriptions.
pub trait PushOut: Send + Sync {
    fn send(&self, kind: Kind, now_unix: u64);
}

/// Records kinds instead of sending them.
#[derive(Default)]
pub struct RecordingPush(pub Mutex<Vec<Kind>>);

impl PushOut for RecordingPush {
    fn send(&self, kind: Kind, _now_unix: u64) {
        self.0.lock().unwrap().push(kind);
    }
}

impl RecordingPush {
    pub fn kinds(&self) -> Vec<Kind> {
        self.0.lock().unwrap().clone()
    }
}

const MAX_SUBSCRIPTIONS: usize = 8;

/// The VAPID contact when `settings.json` names none.
pub const DEFAULT_SUBJECT: &str = "mailto:owner@example.invalid";

/// One request to one subscription.
type Post<'a> = dyn FnMut(&Subscription) -> Result<(), NotifyError> + 'a;

/// Why storing a push subscription failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubscribeError {
    Invalid,
    WriteFailed,
}

/// Subscriptions persist in `push.json` (the service user's folder); a sender exists once a VAPID key is installed.
pub struct WebPush {
    path: PathBuf,
    subs: Mutex<Vec<String>>,
    sender: Mutex<Option<Sender>>,
    /// The VAPID public key (uncompressed P-256 point, base64url, no padding): what the app passes as `applicationServerKey`.
    public_key: Mutex<Option<String>>,
}

impl WebPush {
    pub fn open(dir: &Path) -> WebPush {
        let path = dir.join("push.json");
        let subs: Vec<String> = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        WebPush {
            path,
            subs: Mutex::new(subs),
            sender: Mutex::new(None),
            public_key: Mutex::new(None),
        }
    }

    pub fn set_sender(&self, sender: Sender) {
        *self.sender.lock().unwrap() = Some(sender);
    }

    /// Publishes the public half of the VAPID key for `GET /push/key`. The private half never leaves the Keychain and the sender.
    pub fn set_public_key(&self, b64: String) {
        *self.public_key.lock().unwrap() = Some(b64);
    }

    pub fn public_key(&self) -> Option<String> {
        self.public_key.lock().unwrap().clone()
    }

    /// Stores one subscription (the JSON the browser's `PushSubscription.toJSON()` gives). A malformed one is refused.
    pub fn subscribe(&self, json: &str) -> Result<(), SubscribeError> {
        if Subscription::from_json(json).is_err() {
            return Err(SubscribeError::Invalid);
        }
        let mut subs = self.subs.lock().unwrap();
        // a canonical re-serialisation keeps the file free of whatever else the browser sent
        let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else {
            return Err(SubscribeError::Invalid);
        };
        let Ok(canon) = serde_json::to_string(&v) else {
            return Err(SubscribeError::Invalid);
        };
        let prev = subs.clone();
        if !subs.contains(&canon) {
            subs.push(canon);
            if subs.len() > MAX_SUBSCRIPTIONS {
                subs.remove(0);
            }
        }
        if self.persist(&subs).is_err() {
            *subs = prev;
            crate::logline("PUSH_WRITE_FAILED");
            return Err(SubscribeError::WriteFailed);
        }
        Ok(())
    }

    pub fn count(&self) -> usize {
        self.subs.lock().unwrap().len()
    }

    /// Posts to every stored subscription; returns how many took it and the ones the push service no longer knows.
    fn deliver(&self, post: &mut Post<'_>) -> (usize, Vec<String>) {
        let subs = self.subs.lock().unwrap().clone();
        let mut sent = 0;
        let mut gone = Vec::new();
        for raw in subs {
            let Ok(sub) = Subscription::from_json(&raw) else {
                continue;
            };
            match post(&sub) {
                Ok(()) => sent += 1,
                // a subscription the push service no longer knows is dropped; anything else is a one-line code
                Err(NotifyError::SubscriptionGone) => gone.push(raw),
                Err(_) => crate::logline("PUSH_SEND_FAILED"),
            }
        }
        (sent, gone)
    }

    fn persist(&self, subs: &[String]) -> std::io::Result<()> {
        let text = serde_json::to_string(subs).map_err(std::io::Error::other)?;
        let tmp = self.path.with_extension("json.tmp");
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        use std::io::Write;
        let written = f
            .write_all(text.as_bytes())
            .and_then(|()| f.sync_all())
            .and_then(|()| std::fs::rename(&tmp, &self.path));
        if written.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        written
    }
}

impl PushOut for WebPush {
    fn send(&self, kind: Kind, now_unix: u64) {
        let sender = self.sender.lock().unwrap();
        let Some(sender) = sender.as_ref() else {
            return;
        };
        let (_, gone) = self.deliver(&mut |sub| sender.send(sub, kind, now_unix));
        if !gone.is_empty() {
            let mut subs = self.subs.lock().unwrap();
            subs.retain(|s| !gone.contains(s));
            if self.persist(&subs).is_err() {
                crate::logline("PUSH_WRITE_FAILED");
            }
        }
    }
}

/// One notification to the stored subscriptions, without a running gateway (`pbl-gateway --notify`). It only reads:
/// `push.json` is left to the gateway, a missing VAPID key is not made, and no ledger, token or broker is touched.
/// True when at least one push service took it.
pub fn send_once(
    dir: &Path,
    keys: &dyn KeyStore,
    post: &mut dyn FnMut(&Sender, &Subscription) -> Result<(), NotifyError>,
) -> bool {
    let push = WebPush::open(dir);
    // Before the Keychain is asked: with nobody to tell there is nothing to read there.
    if push.count() == 0 {
        return false;
    }
    let Ok(Some(raw)) = keys.load_vapid() else {
        return false;
    };
    // Read by itself: a settings file the gateway refuses is one of the reasons it can be down.
    let subject = std::fs::read_to_string(dir.join("settings.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|v| v.get("vapidSubject")?.as_str().map(str::to_owned));
    let Some(key) = subject
        .and_then(|s| VapidKey::from_private_bytes(&raw, &s).ok())
        .or_else(|| VapidKey::from_private_bytes(&raw, DEFAULT_SUBJECT).ok())
    else {
        return false;
    };
    let sender = Sender::new(key);
    push.deliver(&mut |sub| post(&sender, sub)).0 > 0
}

/// [`send_once`], given up after `limit`, since a Keychain or a push service may not answer. The caller ends the process
/// then. A subscription that hangs does not undo one that took it: a failure makes the keeper send to all of them again.
pub fn send_within<K, P>(limit: Duration, dir: PathBuf, keys: K, mut post: P) -> bool
where
    K: KeyStore + Send + 'static,
    P: FnMut(&Sender, &Subscription) -> Result<(), NotifyError> + Send + 'static,
{
    let took = Arc::new(AtomicBool::new(false));
    let seen = took.clone();
    let (done, ended) = mpsc::channel();
    std::thread::spawn(move || {
        let sent = send_once(&dir, &keys, &mut |sender, sub| {
            let answer = post(sender, sub);
            if answer.is_ok() {
                took.store(true, Ordering::SeqCst);
            }
            answer
        });
        let _ = done.send(sent);
    });
    ended
        .recv_timeout(limit)
        .unwrap_or_else(|_| seen.load(Ordering::SeqCst))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::MemoryKeyStore;

    /// A key store that fails the test on any write and on the broker credentials.
    struct ReadOnly(MemoryKeyStore);

    impl KeyStore for ReadOnly {
        fn load_toss(&self) -> Result<Option<(String, String)>, crate::keys::KeyError> {
            panic!("the broker credentials are not for an alert")
        }
        fn save_toss(&self, _: &str, _: &str) -> Result<(), crate::keys::KeyError> {
            panic!("no key is written")
        }
        fn load_vapid(&self) -> Result<Option<Vec<u8>>, crate::keys::KeyError> {
            self.0.load_vapid()
        }
        fn save_vapid(&self, _: &[u8]) -> Result<(), crate::keys::KeyError> {
            panic!("no key is written")
        }
    }

    fn folder(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pbl-send-once-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// `push.json` with two subscriptions; any P-256 point serves as the browser's key.
    fn subscribed(dir: &Path) -> Vec<u8> {
        let private = VapidKey::generate_private_bytes().unwrap();
        let point = VapidKey::from_private_bytes(&private, DEFAULT_SUBJECT)
            .unwrap()
            .public_key_b64();
        let sub = |name: &str| {
            format!(
                r#"{{"endpoint":"https://web.push.apple.com/{name}","keys":{{"p256dh":"{point}","auth":"AAAAAAAAAAAAAAAAAAAAAA"}}}}"#
            )
        };
        let text = serde_json::to_string(&[sub("gone"), sub("here")]).unwrap();
        std::fs::write(dir.join("push.json"), &text).unwrap();
        text.into_bytes()
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn keys_with_vapid() -> ReadOnly {
        let store = MemoryKeyStore::default();
        store
            .save_vapid(&VapidKey::generate_private_bytes().unwrap())
            .unwrap();
        ReadOnly(store)
    }

    #[test]
    fn it_sends_to_every_subscription_and_writes_nothing() {
        let dir = folder("sends");
        let before = subscribed(&dir);
        // a settings file the gateway would refuse does not stop the alert
        std::fs::write(dir.join("settings.json"), "{not json").unwrap();
        let mut asked = Vec::new();
        let sent = send_once(&dir, &keys_with_vapid(), &mut |_, sub| {
            asked.push(sub.endpoint.clone());
            if sub.endpoint.ends_with("gone") {
                Err(NotifyError::SubscriptionGone)
            } else {
                Ok(())
            }
        });
        assert!(sent);
        assert_eq!(asked.len(), 2);
        assert_eq!(std::fs::read(dir.join("push.json")).unwrap(), before);
        assert_eq!(names(&dir), ["push.json", "settings.json"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn without_a_key_or_a_subscription_it_sends_nothing_and_makes_neither() {
        let dir = folder("nothing");
        let never = |_: &Sender, _: &Subscription| -> Result<(), NotifyError> { panic!("sent") };
        assert!(!send_once(&dir, &keys_with_vapid(), &mut { never }));
        assert!(names(&dir).is_empty());
        subscribed(&dir);
        let no_key = ReadOnly(MemoryKeyStore::default());
        assert!(!send_once(&dir, &no_key, &mut { never }));
        assert_eq!(names(&dir), ["push.json"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn at_the_limit_a_push_that_was_taken_counts_and_one_that_hangs_does_not() {
        let dir = folder("limit");
        subscribed(&dir);
        let run = |hangs: &'static str, limit: u64| {
            send_within(
                Duration::from_secs(limit),
                dir.clone(),
                keys_with_vapid(),
                move |_, sub| {
                    if sub.endpoint.contains(hangs) {
                        std::thread::sleep(Duration::from_secs(3600));
                    }
                    Ok(())
                },
            )
        };
        // the first one ("gone") takes it, the second hangs
        assert!(run("here", 3));
        // the first one hangs, so nobody took it
        assert!(!run("gone", 1));
        // nothing hangs
        assert!(run("nobody", 60));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_send_that_reaches_nobody_is_a_failure() {
        let dir = folder("fails");
        subscribed(&dir);
        let sent = send_once(&dir, &keys_with_vapid(), &mut |_, _| {
            Err(NotifyError::Transport)
        });
        assert!(!sent);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn subscribe_returns_write_failed_and_keeps_memory_unchanged_when_persist_fails() {
        let dir = folder("persist-fails");
        let private = VapidKey::generate_private_bytes().unwrap();
        let point = VapidKey::from_private_bytes(&private, DEFAULT_SUBJECT)
            .unwrap()
            .public_key_b64();
        let sub = format!(
            r#"{{"endpoint":"https://web.push.apple.com/one","keys":{{"p256dh":"{point}","auth":"AAAAAAAAAAAAAAAAAAAAAA"}}}}"#
        );
        // Make `push.json` a directory so renaming the temp file onto it fails.
        std::fs::create_dir(dir.join("push.json")).unwrap();
        let wp = WebPush::open(&dir);
        assert_eq!(wp.subscribe(&sub), Err(SubscribeError::WriteFailed));
        assert_eq!(wp.count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
