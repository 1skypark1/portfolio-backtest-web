//! Web Push delivery (section 8.13). The gateway commits `NOTIFY_SENT{k}` first (N4); this module only sends.

use pbl_notify::{Kind, Sender, Subscription};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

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
    pub fn subscribe(&self, json: &str) -> bool {
        if Subscription::from_json(json).is_err() {
            return false;
        }
        let mut subs = self.subs.lock().unwrap();
        // a canonical re-serialisation keeps the file free of whatever else the browser sent
        let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else {
            return false;
        };
        let Ok(canon) = serde_json::to_string(&v) else {
            return false;
        };
        if !subs.contains(&canon) {
            subs.push(canon);
            if subs.len() > MAX_SUBSCRIPTIONS {
                subs.remove(0);
            }
        }
        self.persist(&subs);
        true
    }

    pub fn count(&self) -> usize {
        self.subs.lock().unwrap().len()
    }

    fn persist(&self, subs: &[String]) {
        let Ok(text) = serde_json::to_string(subs) else {
            return;
        };
        let tmp = self.path.with_extension("json.tmp");
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        if let Ok(mut f) = opts.open(&tmp) {
            use std::io::Write;
            if f.write_all(text.as_bytes()).is_ok() && f.sync_all().is_ok() {
                let _ = std::fs::rename(&tmp, &self.path);
            }
        }
    }
}

impl PushOut for WebPush {
    fn send(&self, kind: Kind, now_unix: u64) {
        let sender = self.sender.lock().unwrap();
        let Some(sender) = sender.as_ref() else {
            return;
        };
        let subs = self.subs.lock().unwrap().clone();
        let mut gone = Vec::new();
        for raw in &subs {
            let Ok(sub) = Subscription::from_json(raw) else {
                continue;
            };
            if let Err(e) = sender.send(&sub, kind, now_unix) {
                // a subscription the push service no longer knows is dropped; anything else is a one-line code
                if matches!(e, pbl_notify::NotifyError::SubscriptionGone) {
                    gone.push(raw.clone());
                } else {
                    crate::logline("PUSH_SEND_FAILED");
                }
            }
        }
        if !gone.is_empty() {
            let mut subs = self.subs.lock().unwrap();
            subs.retain(|s| !gone.contains(s));
            self.persist(&subs);
        }
    }
}
