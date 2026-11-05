use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::clock::Clock;
use crate::error::ReadError;

/// Rate groups from the Toss overview (docs/m6/toss-shape.md). There is no ORDER group: this crate sends no orders.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RateGroup {
    Auth,
    Account,
    Asset,
    Transaction,
    Stock,
    MarketInfo,
    MarketData,
    MarketDataChart,
    OrderHistory,
    OrderInfo,
}

impl RateGroup {
    /// Requests per second. `peak` is 09:00-09:10 KST, when ORDER_INFO drops to 3.
    pub fn per_second(self, peak: bool) -> usize {
        match self {
            RateGroup::Auth => 5,
            RateGroup::Account => 1,
            RateGroup::Asset => 5,
            RateGroup::Transaction => 5,
            RateGroup::Stock => 5,
            RateGroup::MarketInfo => 3,
            RateGroup::MarketData => 15,
            RateGroup::MarketDataChart => 20,
            RateGroup::OrderHistory => 5,
            RateGroup::OrderInfo => {
                if peak {
                    3
                } else {
                    6
                }
            }
        }
    }
}

/// The server's window edge is unknown, so keep a small margin over one second.
const WINDOW: Duration = Duration::from_millis(1050);

#[derive(Default)]
struct GroupState {
    /// Planned send times (monotonic), non-decreasing.
    sends: VecDeque<Duration>,
    blocked_until: Duration,
}

pub struct RateLimiter {
    clock: Arc<dyn Clock>,
    groups: Mutex<HashMap<RateGroup, GroupState>>,
}

impl RateLimiter {
    pub fn new(clock: Arc<dyn Clock>) -> RateLimiter {
        RateLimiter {
            clock,
            groups: Mutex::new(HashMap::new()),
        }
    }

    /// Reserve a slot and sleep until it. Returns the time waited. If the wait would exceed `max_wait`, nothing is reserved
    /// and nothing sleeps: the caller gets `ReadError::RateLimited` and decides.
    pub fn acquire(&self, group: RateGroup, max_wait: Duration) -> Result<Duration, ReadError> {
        let wait = {
            let now = self.clock.now();
            let peak = in_peak(self.clock.kst_second_of_day());
            let limit = group.per_second(peak);
            let mut groups = self.groups.lock().unwrap();
            let st = groups.entry(group).or_default();
            while st.sends.front().is_some_and(|t| *t + WINDOW <= now) {
                st.sends.pop_front();
            }
            let mut at = now.max(st.blocked_until);
            if st.sends.len() >= limit {
                at = at.max(st.sends[st.sends.len() - limit] + WINDOW);
            }
            let wait = at - now;
            if wait > max_wait {
                return Err(ReadError::RateLimited {
                    retry_after: wait,
                    group,
                });
            }
            st.sends.push_back(at);
            wait
        };
        if !wait.is_zero() {
            self.clock.sleep(wait);
        }
        Ok(wait)
    }

    /// Block a group for `d` (a 429 `Retry-After`).
    pub fn penalize(&self, group: RateGroup, d: Duration) {
        let until = self.clock.now() + d;
        let mut groups = self.groups.lock().unwrap();
        let st = groups.entry(group).or_default();
        st.blocked_until = st.blocked_until.max(until);
    }
}

fn in_peak(kst_second_of_day: u32) -> bool {
    (9 * 3600..9 * 3600 + 600).contains(&kst_second_of_day)
}
