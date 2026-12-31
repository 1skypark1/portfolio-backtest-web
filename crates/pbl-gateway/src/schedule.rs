//! The check schedule (section 8.9 R2, 8.5 P3) and the rule-day decision (section 8.3 `rule`).
//!
//! Two separate questions live here:
//! * *which kind of plan does today call for* ([`due_reason`]): the day-of-month facts go through `pbl-core::schedule`, the
//!   same predicates the backtest uses;
//! * *when does the gateway look* ([`SchedState`]): a first look when it starts, then every `check_interval_min` minutes from
//!   `open + first_check_after_open_min` to the cutoff, one look `post_close_min` after the close (R2), and one probe a day on
//!   closed days so a holiday is recorded.

use crate::nytime::{self, month_index_of, year_month};
use pbl_account::plan::Reason;
use pbl_account::target::{Period, Rule};
use pbl_account::time::{Millis, TradingDate};
use pbl_core::schedule as rules;

/// The calendar facts of one trading day that decide which rules act.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DayFacts {
    pub date: TradingDate,
    pub is_first_of_month: bool,
    pub is_last_of_month: bool,
}

/// What today calls for under `rule`: a band judgement, a full restore (`calendar`), or nothing.
///
/// A real account decides on the first trading day after the close it judges (section 8.5 P4: the previous close is the
/// judgement price, the trade is today's close), so `composite` checks its band on the *first* trading day of a month where the
/// backtest checks on the last day of the previous month; the predicate is the same.
pub fn due_reason(rule: &Rule, facts: &DayFacts) -> Option<Reason> {
    let (_, month) = year_month(facts.date);
    match rule {
        Rule::None {} => None,
        Rule::Calendar { period } => {
            let step = match period {
                Period::Monthly => 1,
                Period::Quarterly => 3,
                Period::Semiannual => 6,
                Period::Annual => 12,
            };
            rules::calendar_due(facts.is_last_of_month, month, step).then_some(Reason::Calendar)
        }
        Rule::Interval {
            months,
            start_month,
        } => {
            let (y, m) = year_month(facts.date);
            let idx = y * 12 + m - 1;
            let start = month_index_of(start_month)?;
            // before the start month there is nothing to be due; the predicate would wrap around on a negative difference
            if idx < start || *months == 0 {
                return None;
            }
            rules::interval_due(facts.is_last_of_month, idx, start, i64::from(*months))
                .then_some(Reason::Calendar)
        }
        Rule::Band { .. } => Some(Reason::Band),
        Rule::Composite { .. } => {
            if rules::composite_restore_due(facts.is_first_of_month, month) {
                Some(Reason::Calendar)
            } else if rules::composite_check_due(facts.is_first_of_month) {
                Some(Reason::Band)
            } else {
                None
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CheckKind {
    /// The first look after a start, or the daily probe: reconcile, no plan.
    Probe,
    /// A planning check inside the window (R2: reconcile first, then plan).
    Regular,
    /// The first look after the close (R2): reconcile, no plan.
    PostClose,
    /// A reconcile asked for by the owner (resume, ack); no plan.
    Owner,
}

impl CheckKind {
    pub fn plans(self) -> bool {
        self == CheckKind::Regular
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Timing {
    pub interval_min: u32,
    pub first_after_open_min: u32,
    pub post_close_min: u32,
    pub lead_min: u32,
}

/// What the scheduler knows of today. Rebuilt after every observation; lost on restart (the start-up probe refills it).
#[derive(Clone, Debug, Default)]
pub struct SchedState {
    pub date: Option<TradingDate>,
    pub open: Option<Millis>,
    pub close: Option<Millis>,
    pub last_regular: Option<Millis>,
    pub last_attempt: Option<Millis>,
    /// The first of the attempts that have failed since the last one that did not.
    pub failing_since: Option<Millis>,
    pub post_close_done: Option<TradingDate>,
}

const MIN: i64 = 60_000;
const RETRY_MS: i64 = 5 * MIN;

fn next_ny_midnight_plus(now: Millis, add_min: i64) -> Millis {
    let day = nytime::day_number(nytime::ny_date(now)) + 1;
    // 00:00 New York of the next day using the offset at midnight (not noon), so DST nights do not shift by an hour.
    let midnight = nytime::ny_wall(nytime::date_of_day(day), 0, 0);
    Millis(midnight.0 + add_min * MIN)
}

impl SchedState {
    pub fn learn(&mut self, date: TradingDate, open: Option<Millis>, close: Option<Millis>) {
        if self.date != Some(date) {
            self.date = Some(date);
            self.last_regular = None;
        }
        self.open = open;
        self.close = close;
    }

    /// The instant of the next look and its kind.
    pub fn next(&self, now: Millis, t: &Timing) -> (Millis, CheckKind) {
        let today = nytime::ny_date(now);
        if self.date != Some(today) {
            // today's calendar is not known yet: a probe, then retry after a failed one
            return match self.last_attempt {
                Some(a) if a.0 + RETRY_MS > now.0 && a.0 <= now.0 => {
                    (Millis(a.0 + RETRY_MS), CheckKind::Probe)
                }
                _ => (now, CheckKind::Probe),
            };
        }
        let (Some(open), Some(close)) = (self.open, self.close) else {
            // a holiday or an unreadable calendar: one more probe tomorrow
            return (next_ny_midnight_plus(now, 30), CheckKind::Probe);
        };
        let cutoff = Millis(close.0 - i64::from(t.lead_min) * MIN);
        let first = Millis(open.0 + i64::from(t.first_after_open_min) * MIN);
        let regular = match self.last_regular {
            None => first,
            Some(l) => Millis((l.0 + i64::from(t.interval_min) * MIN).max(first.0)),
        };
        let post = Millis(close.0 + i64::from(t.post_close_min) * MIN);
        let post_pending = self.post_close_done != Some(today);
        if regular < cutoff {
            // a failed attempt is tried again after a short wait, not a whole interval
            let when = match self.last_attempt {
                Some(a)
                    if self.last_regular.is_none_or(|l| a > l) && a.0 + RETRY_MS > regular.0 =>
                {
                    Millis(a.0 + RETRY_MS)
                }
                _ => regular,
            };
            if when < cutoff {
                return (when, CheckKind::Regular);
            }
        }
        if post_pending {
            // a post-close look that failed is tried again after a short wait
            let when = match self.last_attempt {
                Some(a) if a >= post => Millis(a.0 + RETRY_MS),
                _ => post,
            };
            return (when, CheckKind::PostClose);
        }
        (next_ny_midnight_plus(now, 30), CheckKind::Probe)
    }

    /// The first look that is owed after an observation at `seen` of the trading day `date`. `open` is null when it is not known
    /// any more (the ledger keeps only the close); the regular checks are then taken to have begun.
    pub fn owed_after(
        seen: Millis,
        date: TradingDate,
        open: Option<Millis>,
        close: Option<Millis>,
        t: &Timing,
    ) -> Millis {
        let after_post = close.is_some_and(|c| seen.0 >= c.0 + i64::from(t.post_close_min) * MIN);
        let state = SchedState {
            date: Some(date),
            open: close.and(open.or(Some(seen))),
            close,
            // a look before the first regular check does not stand in for it
            last_regular: open
                .is_none_or(|o| seen.0 >= o.0 + i64::from(t.first_after_open_min) * MIN)
                .then_some(seen),
            last_attempt: None,
            failing_since: None,
            post_close_done: after_post.then_some(date),
        };
        state.next(seen, t).0
    }

    pub fn due(&self, now: Millis, t: &Timing) -> Option<CheckKind> {
        let (at, kind) = self.next(now, t);
        (at <= now).then_some(kind)
    }

    /// Notes an attempt. Only a check that read the broker to the end and whose observation and reconcile are in the ledger (`ok`)
    /// counts as the day's regular check or post-close look; a failed one is tried again soon.
    pub fn record(&mut self, kind: CheckKind, at: Millis, date: Option<TradingDate>, ok: bool) {
        self.last_attempt = Some(at);
        if !ok {
            self.failing_since.get_or_insert(at);
            return;
        }
        self.failing_since = None;
        match kind {
            CheckKind::Regular => self.last_regular = Some(at),
            CheckKind::PostClose => self.post_close_done = date.or(self.date),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pbl_account::target::Policy;

    fn d(s: &str) -> TradingDate {
        TradingDate::parse(s).unwrap()
    }
    fn t(s: &str) -> Millis {
        nytime::parse_rfc3339(s).unwrap()
    }
    fn facts(date: &str, first: bool, last: bool) -> DayFacts {
        DayFacts {
            date: d(date),
            is_first_of_month: first,
            is_last_of_month: last,
        }
    }

    #[test]
    fn band_is_due_every_day_and_none_never() {
        let band = Rule::Band {
            band_bp: 500,
            policy: Policy::Full,
        };
        assert_eq!(
            due_reason(&band, &facts("2026-11-10", false, false)),
            Some(Reason::Band)
        );
        assert_eq!(
            due_reason(&Rule::None {}, &facts("2026-11-30", true, true)),
            None
        );
    }

    #[test]
    fn calendar_rules_act_on_the_last_trading_day() {
        let monthly = Rule::Calendar {
            period: Period::Monthly,
        };
        let quarterly = Rule::Calendar {
            period: Period::Quarterly,
        };
        assert_eq!(
            due_reason(&monthly, &facts("2026-11-30", false, true)),
            Some(Reason::Calendar)
        );
        assert_eq!(
            due_reason(&monthly, &facts("2026-11-27", false, false)),
            None
        );
        // November is not a quarter end, December is
        assert_eq!(
            due_reason(&quarterly, &facts("2026-11-30", false, true)),
            None
        );
        assert_eq!(
            due_reason(&quarterly, &facts("2026-12-31", false, true)),
            Some(Reason::Calendar)
        );
    }

    #[test]
    fn interval_counts_from_the_start_month() {
        let rule = Rule::Interval {
            months: 2,
            start_month: "2026-01".into(),
        };
        assert_eq!(
            due_reason(&rule, &facts("2026-03-31", false, true)),
            Some(Reason::Calendar)
        );
        assert_eq!(due_reason(&rule, &facts("2026-02-27", false, true)), None);
        // before the start month nothing is due
        assert_eq!(due_reason(&rule, &facts("2025-11-28", false, true)), None);
    }

    #[test]
    fn composite_checks_band_on_first_day_and_restores_in_january_and_july() {
        let rule = Rule::Composite {
            band_bp: 500,
            policy: Policy::Full,
        };
        assert_eq!(
            due_reason(&rule, &facts("2026-02-02", true, false)),
            Some(Reason::Band)
        );
        assert_eq!(due_reason(&rule, &facts("2026-02-03", false, false)), None);
        // restore beats the band check on the same day
        assert_eq!(
            due_reason(&rule, &facts("2026-01-02", true, false)),
            Some(Reason::Calendar)
        );
        assert_eq!(
            due_reason(&rule, &facts("2026-07-01", true, false)),
            Some(Reason::Calendar)
        );
    }

    fn timing() -> Timing {
        Timing {
            interval_min: 30,
            first_after_open_min: 10,
            post_close_min: 30,
            lead_min: 60,
        }
    }

    fn state() -> SchedState {
        let mut s = SchedState::default();
        // 2026-11-05 (EST): regular session 14:30Z-21:00Z
        s.learn(
            d("2026-11-05"),
            Some(t("2026-11-05T14:30:00.000Z")),
            Some(t("2026-11-05T21:00:00.000Z")),
        );
        s
    }

    #[test]
    fn unknown_day_means_probe_now() {
        let s = SchedState::default();
        let now = t("2026-11-05T13:00:00.000Z");
        assert_eq!(s.next(now, &timing()), (now, CheckKind::Probe));
    }

    #[test]
    fn regular_checks_run_from_open_plus_delay_every_interval_until_cutoff() {
        let mut s = state();
        let tm = timing();
        let now = t("2026-11-05T14:35:00.000Z");
        assert_eq!(
            s.next(now, &tm),
            (t("2026-11-05T14:40:00.000Z"), CheckKind::Regular)
        );
        s.record(
            CheckKind::Regular,
            t("2026-11-05T14:40:00.000Z"),
            Some(d("2026-11-05")),
            true,
        );
        assert_eq!(
            s.next(t("2026-11-05T14:41:00.000Z"), &tm),
            (t("2026-11-05T15:10:00.000Z"), CheckKind::Regular)
        );
        // the last regular check before the cutoff (20:00Z), then the post-close look at 21:30Z
        s.record(
            CheckKind::Regular,
            t("2026-11-05T19:40:00.000Z"),
            Some(d("2026-11-05")),
            true,
        );
        assert_eq!(
            s.next(t("2026-11-05T19:41:00.000Z"), &tm),
            (t("2026-11-05T21:30:00.000Z"), CheckKind::PostClose)
        );
        s.record(
            CheckKind::PostClose,
            t("2026-11-05T21:30:00.000Z"),
            Some(d("2026-11-05")),
            true,
        );
        let (at, kind) = s.next(t("2026-11-05T21:31:00.000Z"), &tm);
        assert_eq!(kind, CheckKind::Probe);
        // next probe: 00:30 New York on the 6th = 05:30Z
        assert_eq!(at, t("2026-11-06T05:30:00.000Z"));
    }

    #[test]
    fn a_failed_attempt_is_retried_after_five_minutes() {
        let mut s = state();
        let tm = timing();
        s.last_attempt = Some(t("2026-11-05T14:40:00.000Z")); // attempted, not recorded as regular
        assert_eq!(
            s.next(t("2026-11-05T14:41:00.000Z"), &tm),
            (t("2026-11-05T14:45:00.000Z"), CheckKind::Regular)
        );
    }

    #[test]
    fn a_failed_check_is_not_the_days_check_and_is_retried_after_five_minutes() {
        let mut s = state();
        let tm = timing();
        let day = Some(d("2026-11-05"));
        s.record(
            CheckKind::Regular,
            t("2026-11-05T14:40:00.000Z"),
            day,
            false,
        );
        assert_eq!(s.last_regular, None);
        assert_eq!(
            s.next(t("2026-11-05T14:41:00.000Z"), &tm),
            (t("2026-11-05T14:45:00.000Z"), CheckKind::Regular)
        );
        // a post-close look that failed is still owed, five minutes later
        s.record(CheckKind::Regular, t("2026-11-05T19:40:00.000Z"), day, true);
        s.record(
            CheckKind::PostClose,
            t("2026-11-05T21:30:00.000Z"),
            day,
            false,
        );
        assert_eq!(s.post_close_done, None);
        assert_eq!(
            s.next(t("2026-11-05T21:31:00.000Z"), &tm),
            (t("2026-11-05T21:35:00.000Z"), CheckKind::PostClose)
        );
    }

    #[test]
    fn a_holiday_waits_for_tomorrow() {
        let mut s = SchedState::default();
        s.learn(d("2026-11-26"), None, None);
        let (at, kind) = s.next(t("2026-11-26T15:00:00.000Z"), &timing());
        assert_eq!(kind, CheckKind::Probe);
        assert_eq!(at, t("2026-11-27T05:30:00.000Z"));
    }

    #[test]
    fn the_look_owed_after_an_observation_follows_the_schedule() {
        let day = d("2026-11-05");
        let open = Some(t("2026-11-05T14:30:00.000Z"));
        let close = Some(t("2026-11-05T21:00:00.000Z"));
        for (seen, open, close, owed) in [
            // the probe at New York midnight: the first check after the open
            ("05:00", open, close, "2026-11-05T14:40:00.000Z"),
            ("14:20", open, close, "2026-11-05T14:40:00.000Z"),
            // in the session: one interval later
            ("15:10", open, close, "2026-11-05T15:40:00.000Z"),
            // the last check before the cutoff, and a look between the close and the post-close look
            ("19:40", open, close, "2026-11-05T21:30:00.000Z"),
            ("21:10", open, close, "2026-11-05T21:30:00.000Z"),
            // the post-close look: the next day's probe
            ("21:30", open, close, "2026-11-06T05:30:00.000Z"),
            // a holiday
            ("05:00", None, None, "2026-11-06T05:30:00.000Z"),
            // an open that is not known delays nothing
            ("05:00", None, close, "2026-11-05T05:30:00.000Z"),
            ("21:30", None, close, "2026-11-06T05:30:00.000Z"),
        ] {
            let at = t(&format!("2026-11-05T{seen}:00.000Z"));
            assert_eq!(
                SchedState::owed_after(at, day, open, close, &timing()),
                t(owed),
                "{seen} {open:?} {close:?}"
            );
        }
    }

    #[test]
    fn dst_spring_forward_midnight_probe_waits_until_sunday_0030_est() {
        // Issue #206: 2027-03-14 is the second Sunday of March (EST -> EDT at 02:00 EST / 07:00Z).
        // Saturday 2027-03-13 is a closed day: the morning probe learns (None, None), and the next probe
        // must be Sunday 00:30 EST (05:30Z), NOT 04:30Z (Saturday 23:30 EST).
        let tm = timing();
        let mut s = SchedState::default();
        s.learn(d("2027-03-13"), None, None);
        let (at, kind) = s.next(t("2027-03-13T05:30:00.000Z"), &tm);
        assert_eq!(kind, CheckKind::Probe);
        assert_eq!(at, t("2027-03-14T05:30:00.000Z"));
        // At Saturday 23:30 EST (04:30Z) the probe must NOT be due yet.
        assert_eq!(s.due(t("2027-03-14T04:30:00.000Z"), &tm), None);
        assert_eq!(
            s.due(t("2027-03-14T05:30:00.000Z"), &tm),
            Some(CheckKind::Probe)
        );
    }

    #[test]
    fn dst_fall_back_midnight_probe_waits_until_sunday_0030_edt() {
        // 2027-11-07 is the first Sunday of November (EDT -> EST at 02:00 EDT / 06:00Z).
        // Saturday 2027-11-06 is a closed day: the next probe must be Sunday 00:30 EDT (04:30Z),
        // NOT 05:30Z (Sunday 01:30 EDT).
        let tm = timing();
        let mut s = SchedState::default();
        s.learn(d("2027-11-06"), None, None);
        let (at, kind) = s.next(t("2027-11-06T04:30:00.000Z"), &tm);
        assert_eq!(kind, CheckKind::Probe);
        assert_eq!(at, t("2027-11-07T04:30:00.000Z"));
        assert_eq!(s.due(t("2027-11-07T03:59:59.000Z"), &tm), None);
        assert_eq!(
            s.due(t("2027-11-07T04:30:00.000Z"), &tm),
            Some(CheckKind::Probe)
        );
    }
}
