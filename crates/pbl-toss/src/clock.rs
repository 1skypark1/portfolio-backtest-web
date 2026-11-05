use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Time source for the limiter and token logic. Injected so tests never sleep.
pub trait Clock: Send + Sync {
    /// Monotonic time since an arbitrary origin.
    fn now(&self) -> Duration;
    fn sleep(&self, d: Duration);
    /// Seconds since 00:00 in KST (UTC+9), for the 09:00-09:10 KST peak limit.
    fn kst_second_of_day(&self) -> u32;
}

pub struct SystemClock {
    origin: Instant,
}

impl SystemClock {
    pub fn new() -> SystemClock {
        SystemClock {
            origin: Instant::now(),
        }
    }
}

impl Default for SystemClock {
    fn default() -> Self {
        Self::new()
    }
}

impl Clock for SystemClock {
    fn now(&self) -> Duration {
        self.origin.elapsed()
    }
    fn sleep(&self, d: Duration) {
        std::thread::sleep(d);
    }
    fn kst_second_of_day(&self) -> u32 {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        ((secs + 9 * 3600) % 86_400) as u32
    }
}

/// Deterministic clock: `sleep` advances time instantly and is recorded. For tests (also usable by S8's tests).
pub struct ManualClock {
    inner: Mutex<ManualState>,
}

struct ManualState {
    now: Duration,
    slept: Duration,
    kst_start: u32,
}

impl ManualClock {
    pub fn new() -> ManualClock {
        Self::at_kst_second_of_day(12 * 3600)
    }
    pub fn at_kst_second_of_day(s: u32) -> ManualClock {
        ManualClock {
            inner: Mutex::new(ManualState {
                now: Duration::from_secs(1),
                slept: Duration::ZERO,
                kst_start: s,
            }),
        }
    }
    pub fn advance(&self, d: Duration) {
        self.inner.lock().unwrap().now += d;
    }
    /// Total time spent in `sleep`.
    pub fn slept(&self) -> Duration {
        self.inner.lock().unwrap().slept
    }
}

impl Default for ManualClock {
    fn default() -> Self {
        Self::new()
    }
}

impl Clock for ManualClock {
    fn now(&self) -> Duration {
        self.inner.lock().unwrap().now
    }
    fn sleep(&self, d: Duration) {
        let mut s = self.inner.lock().unwrap();
        s.now += d;
        s.slept += d;
    }
    fn kst_second_of_day(&self) -> u32 {
        let s = self.inner.lock().unwrap();
        let elapsed = (s.now.as_secs().saturating_sub(1)) as u32;
        (s.kst_start + elapsed) % 86_400
    }
}
