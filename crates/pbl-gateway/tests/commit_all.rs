//! `Core::commit_all` (section 8.11 L3): one judgment's events are committed in one ledger transaction and folded into the
//! view only after that commit. Mid-batch insert failures and process kills are covered by the ledger crate's own tests.

mod common;
#[path = "common/sqlite_fault.rs"]
mod sqlite_fault;

use common::{T0, create_ledger, tempdir};
use pbl_account::code::Code;
use pbl_account::event::{CheckEvent, Event, Halt, HaltBy, Resume};
use pbl_account::time::Millis;
use pbl_gateway::core::{CommitError, Core, Rejection};

fn judgment() -> Vec<Event> {
    vec![
        Event::Halt(Halt {
            codes: vec![Code::UnknownOrder],
            by: HaltBy::System,
            order_ids: Some(vec!["synthetic-order-1".into()]),
        }),
        Event::Check(CheckEvent {
            codes: vec![Code::UnknownOrder],
            plan_hash: None,
            forced_plan_hash: None,
        }),
        Event::Check(CheckEvent {
            codes: vec![],
            plan_hash: None,
            forced_plan_hash: None,
        }),
    ]
}

fn opened(tag: &str) -> Core {
    let dir = tempdir(tag);
    create_ledger(&dir, T0);
    Core::open(&dir).unwrap()
}

#[test]
fn a_committed_list_is_stored_and_folded_like_the_same_events_committed_one_by_one() {
    let (mut one, mut all) = (opened("commit-one"), opened("commit-all"));
    let now = Millis(T0 + 1_000);
    let singles: Vec<u64> = judgment()
        .iter()
        .map(|e| one.commit(now, e).unwrap())
        .collect();
    assert_eq!(all.commit_all(now, &judgment()).unwrap(), singles);
    assert_eq!(singles, vec![2, 3, 4]);
    assert_eq!(all.view.head_seq, 4);
    assert!(all.view.halted());
    assert_eq!(all.view.halt_codes(), one.view.halt_codes());
    assert_eq!(
        all.log_events(1, 10).unwrap(),
        one.log_events(1, 10).unwrap()
    );
    assert!(all.memory_halt_codes().is_empty());
    // What the live fold holds is what a restart folds from the ledger.
    let (dir, codes) = (all.dir().to_path_buf(), all.view.halt_codes());
    drop(all);
    let reopened = Core::open(&dir).unwrap();
    assert_eq!(reopened.view.head_seq, 4);
    assert_eq!(reopened.view.halt_codes(), codes);
}

#[test]
fn a_list_the_ledger_refuses_writes_nothing_folds_nothing_and_halts_in_memory() {
    let mut core = opened("commit-refused");
    let tip = core.tip();
    // A time the ledger cannot hold is refused before any write.
    let e = core
        .commit_all(Millis(253_402_300_800_000), &judgment())
        .unwrap_err();
    assert_eq!(
        e,
        CommitError::Rejected(Rejection::Ledger(Code::LedgerWriteFailed))
    );
    assert!(!e.in_view());
    assert_eq!(core.tip(), tip);
    assert_eq!(core.view.head_seq, 1);
    assert!(!core.view.halted());
    assert_eq!(core.memory_halt_codes(), vec![Code::LedgerWriteFailed]);
    assert!(core.is_halted());
    let dir = core.dir().to_path_buf();
    drop(core);
    let reopened = Core::open(&dir).unwrap();
    assert_eq!(reopened.view.head_seq, 1);
}

#[test]
fn an_anchor_failure_after_the_commit_folds_the_committed_list_and_halts_with_ledger_write_failed()
{
    let mut core = opened("commit-anchor");
    // The anchor write after the commit fails: the call reports the failure, but the list is in the ledger, so the live view
    // holds it as a restart would. The memory halt stays until it can be written.
    std::fs::create_dir(core.dir().join("ledger.anchor.tmp")).unwrap();
    let e = core
        .commit_all(Millis(T0 + 1_000), &judgment())
        .unwrap_err();
    assert_eq!(e, CommitError::Unanchored);
    assert!(e.in_view());
    assert_eq!(core.tip().0, 4);
    assert_eq!(core.view.head_seq, 4);
    assert_eq!(core.view.halt_codes(), vec![Code::UnknownOrder]);
    assert_eq!(core.memory_halt_codes(), vec![Code::LedgerWriteFailed]);
    // Once the ledger takes writes again the memory halt is written and cleared; the committed HALT stays in force.
    std::fs::remove_dir(core.dir().join("ledger.anchor.tmp")).unwrap();
    assert!(core.flush_system_halts(Millis(T0 + 2_000)));
    assert!(core.memory_halt_codes().is_empty());
    assert_eq!(core.view.head_seq, 5);
    let mut live_codes = core.view.halt_codes();
    live_codes.sort();
    assert!(
        live_codes.contains(&Code::UnknownOrder),
        "got {live_codes:?}"
    );
    assert!(
        live_codes.contains(&Code::LedgerWriteFailed),
        "got {live_codes:?}"
    );
    let dir = core.dir().to_path_buf();
    drop(core);
    let reopened = Core::open(&dir).unwrap();
    assert_eq!(reopened.view.head_seq, 5);
    let mut replayed = reopened.view.halt_codes();
    replayed.sort();
    assert_eq!(
        replayed, live_codes,
        "the live view is what a restart folds"
    );
}

/// L5, #196: the commit answered with an error although its frame reached the file. That is not the same as an anchor failure:
/// the list is not sure until a later commit succeeds.
#[test]
fn a_commit_that_reports_an_error_although_the_list_is_in_the_file_answers_unsure() {
    sqlite_fault::install();
    let mut core = opened("commit-unsure");
    let e = sqlite_fault::with("CHECK", sqlite_fault::Fault::Landed, || {
        core.commit_all(Millis(T0 + 1_000), &judgment())
    })
    .unwrap_err();
    assert_eq!(e, CommitError::Unsure(Code::LedgerWriteFailed));
    assert!(e.in_view());
    assert_eq!(core.view.head_seq, 4);
    assert_eq!(core.memory_halt_codes(), vec![Code::LedgerWriteFailed]);
}

fn halt(by: HaltBy, order_ids: Option<Vec<String>>, code: Code) -> Event {
    Event::Halt(Halt {
        codes: vec![code],
        by,
        order_ids,
    })
}

/// L3: a system halt that the ledger refuses is in force although nothing is written. A halt that names orders is not held back
/// (L8, O10), and neither is the owner's, which is answered with the refusal.
#[test]
fn a_refused_system_halt_is_held_back_and_a_halt_with_orders_or_of_the_owner_is_not() {
    let beyond = Millis(253_402_300_800_000);
    for (ev, held) in [
        (halt(HaltBy::System, None, Code::IpNotAllowed), true),
        (
            halt(
                HaltBy::System,
                Some(vec!["synthetic-order-1".into()]),
                Code::UnknownOrder,
            ),
            false,
        ),
        (halt(HaltBy::OwnerPhone, None, Code::OwnerHalt), false),
        (halt(HaltBy::OwnerMac, None, Code::OwnerHalt), false),
    ] {
        let mut core = opened("commit-held");
        assert!(core.commit(beyond, &ev).is_err());
        let mut want = vec![Code::LedgerWriteFailed];
        if let Event::Halt(h) = &ev
            && held
        {
            want.extend(&h.codes);
        }
        want.sort();
        assert_eq!(core.memory_halt_codes(), want, "{ev:?}");
    }
}

/// A `RESUME` whose halts cannot be put in the file is not written, and the answer says why.
#[test]
fn a_resume_without_the_halts_file_is_rejected_with_that_reason() {
    let mut core = opened("commit-no-file");
    core.commit(
        Millis(T0 + 1),
        &halt(HaltBy::System, None, Code::IpNotAllowed),
    )
    .unwrap();
    std::fs::create_dir(core.dir().join("ledger.halts.tmp")).unwrap();
    let resume = Event::Resume(Resume {
        codes: vec![Code::IpNotAllowed],
    });
    let e = core.commit(Millis(T0 + 2), &resume).unwrap_err();
    assert_eq!(e, CommitError::Rejected(Rejection::HaltsNotKept));
    assert_eq!(core.view.head_seq, 2);
}

#[test]
fn an_empty_list_commits_nothing() {
    let mut core = opened("commit-empty");
    let tip = core.tip();
    assert_eq!(
        core.commit_all(Millis(T0 + 1), &[]).unwrap(),
        Vec::<u64>::new()
    );
    assert_eq!(core.tip(), tip);
    assert!(!core.is_halted());
}

#[test]
fn a_restart_after_a_batch_without_its_anchor_is_not_an_anchor_alarm() {
    // The batch is committed and the process dies before the anchor is written: the next start sees a lag of the batch's
    // length. That is one commit, not a forged tail (DA7), so there is nothing to announce.
    let mut core = opened("commit-lag");
    std::fs::create_dir(core.dir().join("ledger.anchor.tmp")).unwrap();
    assert!(core.commit_all(Millis(T0 + 1_000), &judgment()).is_err());
    assert_eq!(core.tip().0, 4);
    let dir = core.dir().to_path_buf();
    drop(core);
    std::fs::remove_dir(dir.join("ledger.anchor.tmp")).unwrap();
    let reopened = Core::open(&dir).unwrap();
    assert_eq!(reopened.anchor_lag(), 3);
    assert_eq!(reopened.anchor_lag_to_announce(), 0);
}

#[test]
fn an_unanchored_tail_that_is_several_commits_is_still_an_alarm() {
    let mut core = opened("commit-lag-many");
    std::fs::create_dir(core.dir().join("ledger.anchor.tmp")).unwrap();
    for (i, ev) in judgment().iter().enumerate() {
        assert!(
            core.commit(Millis(T0 + 1_000 + i as i64), ev).is_err(),
            "each commit lands but its anchor write fails"
        );
    }
    let dir = core.dir().to_path_buf();
    drop(core);
    std::fs::remove_dir(dir.join("ledger.anchor.tmp")).unwrap();
    let reopened = Core::open(&dir).unwrap();
    assert_eq!(reopened.anchor_lag(), 3);
    assert_eq!(reopened.anchor_lag_to_announce(), 3);
}
