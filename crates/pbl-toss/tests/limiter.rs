use std::sync::Arc;
use std::time::Duration;

use pbl_toss::{ErrorClass, ManualClock, RateGroup, RateLimiter, ReadError};

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

#[test]
fn group_limits_match_the_spec() {
    assert_eq!(RateGroup::Account.per_second(false), 1);
    assert_eq!(RateGroup::Asset.per_second(false), 5);
    assert_eq!(RateGroup::OrderHistory.per_second(false), 5);
    assert_eq!(RateGroup::OrderInfo.per_second(false), 6);
    assert_eq!(RateGroup::OrderInfo.per_second(true), 3); // 09:00-09:10 KST
    assert_eq!(RateGroup::MarketInfo.per_second(false), 3);
    assert_eq!(RateGroup::Transaction.per_second(false), 5);
    assert_eq!(RateGroup::MarketData.per_second(false), 15);
    assert_eq!(RateGroup::MarketDataChart.per_second(false), 20);
    assert_eq!(RateGroup::Stock.per_second(false), 5);
    assert_eq!(RateGroup::Auth.per_second(false), 5);
}

#[test]
fn within_limit_no_wait_then_waits_for_window() {
    let clock = Arc::new(ManualClock::new());
    let lim = RateLimiter::new(clock.clone());
    for _ in 0..5 {
        assert_eq!(
            lim.acquire(RateGroup::Asset, Duration::from_secs(5))
                .unwrap(),
            Duration::ZERO
        );
    }
    // 6th call in the same instant must wait at least one second.
    let waited = lim
        .acquire(RateGroup::Asset, Duration::from_secs(5))
        .unwrap();
    assert!(waited >= Duration::from_secs(1), "waited {waited:?}");
    assert!(clock.slept() >= Duration::from_secs(1));
}

#[test]
fn groups_are_independent() {
    let clock = Arc::new(ManualClock::new());
    let lim = RateLimiter::new(clock.clone());
    lim.acquire(RateGroup::Account, Duration::from_secs(5))
        .unwrap();
    assert_eq!(
        lim.acquire(RateGroup::Asset, Duration::from_secs(5))
            .unwrap(),
        Duration::ZERO
    );
    let waited = lim
        .acquire(RateGroup::Account, Duration::from_secs(5))
        .unwrap();
    assert!(waited >= Duration::from_secs(1));
}

#[test]
fn old_calls_age_out_of_the_window() {
    let clock = Arc::new(ManualClock::new());
    let lim = RateLimiter::new(clock.clone());
    for _ in 0..5 {
        lim.acquire(RateGroup::Asset, Duration::from_secs(5))
            .unwrap();
    }
    clock.advance(ms(1200));
    assert_eq!(
        lim.acquire(RateGroup::Asset, Duration::from_secs(5))
            .unwrap(),
        Duration::ZERO
    );
}

#[test]
fn peak_window_uses_the_lower_order_info_limit() {
    // 09:00:05 KST
    let clock = Arc::new(ManualClock::at_kst_second_of_day(9 * 3600 + 5));
    let lim = RateLimiter::new(clock.clone());
    for _ in 0..3 {
        assert_eq!(
            lim.acquire(RateGroup::OrderInfo, Duration::from_secs(5))
                .unwrap(),
            Duration::ZERO
        );
    }
    assert!(
        lim.acquire(RateGroup::OrderInfo, Duration::from_secs(5))
            .unwrap()
            >= Duration::from_secs(1)
    );
}

#[test]
fn off_peak_order_info_allows_six() {
    let clock = Arc::new(ManualClock::at_kst_second_of_day(12 * 3600));
    let lim = RateLimiter::new(clock);
    for _ in 0..6 {
        assert_eq!(
            lim.acquire(RateGroup::OrderInfo, Duration::from_secs(5))
                .unwrap(),
            Duration::ZERO
        );
    }
}

#[test]
fn penalty_blocks_until_retry_after_and_never_busy_loops() {
    let clock = Arc::new(ManualClock::new());
    let lim = RateLimiter::new(clock.clone());
    lim.penalize(RateGroup::Asset, Duration::from_secs(3));
    let waited = lim
        .acquire(RateGroup::Asset, Duration::from_secs(10))
        .unwrap();
    assert!(waited >= Duration::from_secs(3));
}

#[test]
fn wait_longer_than_max_is_an_error_without_sleeping() {
    let clock = Arc::new(ManualClock::new());
    let lim = RateLimiter::new(clock.clone());
    lim.penalize(RateGroup::Asset, Duration::from_secs(60));
    let err = lim
        .acquire(RateGroup::Asset, Duration::from_secs(5))
        .unwrap_err();
    assert!(
        matches!(&err, ReadError::RateLimited { retry_after, .. } if *retry_after >= Duration::from_secs(55))
    );
    assert_eq!(err.class(), ErrorClass::RateLimited);
    assert_eq!(clock.slept(), Duration::ZERO);
}
