use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Time source for the limiter and token logic. Injected so tests never sleep.
pub trait Clock: Send + Sync {
    /// Monotonic time since an arbitrary origin.
    fn now(&self) -> Duration;
    fn sleep(&self, d: Duration);
    /// Wall-clock time since the Unix epoch. Token deadlines use this, because Toss expires tokens on wall time and the
    /// monotonic clock stops while the machine sleeps.
    fn wall(&self) -> Duration;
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
    fn wall(&self) -> Duration {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or(Duration::ZERO)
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
    wall_extra: Duration,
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
                wall_extra: Duration::ZERO,
            }),
        }
    }
    pub fn advance(&self, d: Duration) {
        self.inner.lock().unwrap().now += d;
    }
    /// Wall time passes but the monotonic clock does not: the machine slept.
    pub fn suspend(&self, d: Duration) {
        self.inner.lock().unwrap().wall_extra += d;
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
    fn wall(&self) -> Duration {
        {
            let s = self.inner.lock().unwrap();
            Duration::from_secs(1_800_000_000) + s.now + s.wall_extra
        }
    }
    fn kst_second_of_day(&self) -> u32 {
        let s = self.inner.lock().unwrap();
        let elapsed = s.now.as_secs().saturating_sub(1) + s.wall_extra.as_secs();
        ((u64::from(s.kst_start) + elapsed) % 86_400) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_clock_suspend_advances_kst_second_of_day() {
        let clock = ManualClock::at_kst_second_of_day(8 * 3600 + 59 * 60);
        clock.suspend(Duration::from_secs(60));
        assert_eq!(clock.kst_second_of_day(), 9 * 3600);
    }
}
