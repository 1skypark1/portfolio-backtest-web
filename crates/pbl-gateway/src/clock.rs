//! The gateway's own wall clock. Everything that needs "now" takes a [`GwClock`], so tests drive time.

use pbl_account::time::Millis;
use std::sync::atomic::{AtomicI64, Ordering};

pub trait GwClock: Send + Sync {
    fn now(&self) -> Millis;
}

pub struct SystemGwClock;

impl GwClock for SystemGwClock {
    fn now(&self) -> Millis {
        let ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        Millis(ms)
    }
}

/// A clock that only moves when told to.
pub struct ManualGwClock(AtomicI64);

impl ManualGwClock {
    pub fn new(start_ms: i64) -> ManualGwClock {
        ManualGwClock(AtomicI64::new(start_ms))
    }
    pub fn set(&self, ms: i64) {
        self.0.store(ms, Ordering::SeqCst);
    }
    pub fn advance(&self, delta_ms: i64) {
        self.0.fetch_add(delta_ms, Ordering::SeqCst);
    }
}

impl GwClock for ManualGwClock {
    fn now(&self) -> Millis {
        Millis(self.0.load(Ordering::SeqCst))
    }
}
