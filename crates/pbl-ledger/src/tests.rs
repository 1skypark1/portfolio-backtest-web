//! Tests use synthetic ledgers in fresh temp folders only. They never touch `Library/Application Support/pbl`.
use super::*;
use std::sync::atomic::{AtomicU32, Ordering};

static N: AtomicU32 = AtomicU32::new(0);
const T0: i64 = 1_793_000_000_000; // 2026-10-26, arbitrary synthetic time

struct Tmp(PathBuf);
impl Tmp {
    fn new() -> Tmp {
        let n = N.fetch_add(1, Ordering::SeqCst);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let p = std::env::temp_dir().join(format!(
            "pbl-ledger-test-{}-{n}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&p).unwrap();
        Tmp(p)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        if let Ok(rd) = fs::read_dir(&self.0) {
            for e in rd.flatten() {
                let _ = fs::set_permissions(
                    e.path(),
                    std::os::unix::fs::PermissionsExt::from_mode(0o600),
                );
            }
        }
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn fresh(t: &Tmp) -> Ledger {
    Ledger::init(t.path(), T0, 1, b"{\"synthetic\":true}").unwrap()
}

/// Raw connection that bypasses the crate, for tampering. With `drop_triggers` the append-only triggers are removed for the
/// edit and recreated on drop, so a test fails for the reason it names and not because the schema check fired first.
struct Raw(Connection, bool);
impl std::ops::Deref for Raw {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.0
    }
}
impl Drop for Raw {
    fn drop(&mut self) {
        if self.1 {
            self.0
                .execute_batch(
                    "CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
                     CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;",
                )
                .unwrap();
        }
    }
}
fn raw(t: &Tmp, drop_triggers: bool) -> Raw {
    let c = Connection::open(Ledger::ledger_path(t.path())).unwrap();
    if drop_triggers {
        c.execute_batch("DROP TRIGGER events_no_update; DROP TRIGGER events_no_delete;")
            .unwrap();
    }
    Raw(c, drop_triggers)
}

#[test]
fn ts_roundtrip_and_known_value() {
    assert_eq!(format_ts(0).unwrap(), "1970-01-01T00:00:00.000Z");
    assert_eq!(
        format_ts(951_782_400_000).unwrap(),
        "2000-02-29T00:00:00.000Z"
    );
    for ms in [
        0,
        1,
        999,
        86_399_999,
        T0,
        T0 + 123,
        4_102_444_800_000,
        253_402_300_799_999,
    ] {
        assert_eq!(parse_ts(&format_ts(ms).unwrap()), Some(ms));
    }
    assert_eq!(format_ts(-1), None);
    assert_eq!(parse_ts("2026-02-30T00:00:00.000Z"), None);
    assert_eq!(parse_ts("2026-11-05 00:00:00.000Z"), None);
    assert_eq!(parse_ts("2026-11-05T00:00:00Z"), None);
}

#[test]
fn hash_matches_the_contract_formula() {
    // Independent byte layout of L2.
    let mut m = Vec::new();
    m.extend_from_slice(b"pbl/ledger/v1");
    m.push(0);
    m.extend_from_slice(&7u64.to_be_bytes());
    m.extend_from_slice(b"2026-11-05T00:00:00.000Z");
    m.push(0);
    m.extend_from_slice(b"CHECK");
    m.push(0);
    m.extend_from_slice(&3u16.to_be_bytes());
    m.extend_from_slice(b"{}");
    m.extend_from_slice(&[9u8; 32]);
    let want: Hash = Sha256::digest(&m).into();
    assert_eq!(
        compute_hash(7, "2026-11-05T00:00:00.000Z", "CHECK", 3, b"{}", &[9u8; 32]),
        want
    );
}

#[test]
fn init_makes_genesis_and_anchor() {
    let t = Tmp::new();
    let l = fresh(&t);
    let (seq, hash) = l.tip();
    assert_eq!(seq, 1);
    let g = l.get(1).unwrap().unwrap();
    assert_eq!(g.kind, "GENESIS");
    assert_eq!(g.prev, GENESIS_PREV);
    assert_eq!(g.hash, hash);
    assert_eq!(g.payload, b"{\"synthetic\":true}");
    let a = fs::read_to_string(t.path().join(ANCHOR_FILE)).unwrap();
    assert_eq!(parse_anchor(&a), Some((1, hash)));
    assert_eq!(l.pragma_value("synchronous").unwrap(), "2"); // FULL
    assert_eq!(l.pragma_value("journal_mode").unwrap(), "wal");
    assert_eq!(l.pragma_value("fullfsync").unwrap(), "1");
    assert_eq!(l.pragma_value("checkpoint_fullfsync").unwrap(), "1");
    assert_eq!(l.pragma_value("locking_mode").unwrap(), "exclusive");
}

#[test]
fn files_are_private() {
    use std::os::unix::fs::PermissionsExt;
    let t = Tmp::new();
    let mut l = fresh(&t);
    l.append(T0 + 1, "CHECK", 1, b"{}").unwrap();
    for f in [LEDGER_FILE, ANCHOR_FILE] {
        let mode = fs::metadata(t.path().join(f)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode & 0o077, 0, "{f} is {mode:o}");
    }
}

#[test]
fn init_refuses_to_overwrite_and_open_never_creates() {
    let t = Tmp::new();
    assert!(matches!(Ledger::open(t.path()), Err(LedgerError::Missing)));
    assert_eq!(
        Ledger::open(t.path()).err().unwrap().code(),
        "LEDGER_MISSING"
    );
    assert!(
        !Ledger::ledger_path(t.path()).exists(),
        "open must not create the file"
    );
    drop(fresh(&t));
    assert!(matches!(
        Ledger::init(t.path(), T0, 1, b"{}"),
        Err(LedgerError::AlreadyExists(_))
    ));
    // A leftover anchor alone also blocks init.
    let t2 = Tmp::new();
    fs::write(t2.path().join(ANCHOR_FILE), "x").unwrap();
    assert!(matches!(
        Ledger::init(t2.path(), T0, 1, b"{}"),
        Err(LedgerError::AlreadyExists(_))
    ));
}

#[test]
fn append_chain_reopen_roundtrip() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let e2 = l.append(T0 + 10, "CONFIG_SET", 1, b"{\"a\":1}").unwrap();
    let e3 = l.append(T0 + 20, "CHECK", 2, b"").unwrap();
    assert_eq!((e2.seq, e3.seq), (2, 3));
    assert_eq!(e3.prev, e2.hash);
    let tip = l.tip();
    drop(l);
    let (l, rep) = Ledger::open(t.path()).unwrap();
    assert_eq!(
        rep,
        OpenReport {
            events: 3,
            tip_seq: 3,
            tip_hash: tip.1,
            anchor_repaired: false,
            anchor_lag: 0
        }
    );
    assert_eq!(l.get(2).unwrap().unwrap(), e2);
    let since = l.events_since(1, 10).unwrap();
    assert_eq!(since.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![2, 3]);
    assert_eq!(l.events_since(1, 1).unwrap().len(), 1);
    assert_eq!(l.last_of_kind("CHECK").unwrap().unwrap(), e3);
    assert!(l.has_kind("CONFIG_SET").unwrap());
    assert!(!l.has_kind("RECONCILE").unwrap());
    l.verify().unwrap();
}

#[test]
fn payload_bytes_are_preserved_exactly() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let blob: Vec<u8> = (0u8..=255).collect();
    let e = l.append(T0 + 1, "CHECK", 65535, &blob).unwrap();
    drop(l);
    let (l, _) = Ledger::open(t.path()).unwrap();
    let got = l.get(e.seq).unwrap().unwrap();
    assert_eq!(got.payload, blob);
    assert_eq!(got.v, 65535);
}

#[test]
fn invalid_kind_is_rejected_without_writing() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    assert!(matches!(
        l.append(T0, "", 1, b""),
        Err(LedgerError::InvalidInput(_))
    ));
    assert!(matches!(
        l.append(T0, "A\0B", 1, b""),
        Err(LedgerError::InvalidInput(_))
    ));
    assert_eq!(l.tip().0, 1);
}

// ---- L6 clock

#[test]
fn time_never_goes_backwards_within_the_skew_window() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let e = l.append(T0 - 4_000, "CHECK", 1, b"").unwrap(); // 4 s early: clamped to the previous time
    assert_eq!(parse_ts(&e.ts), Some(T0));
    let e = l.append(T0 - 5_000, "CHECK", 1, b"").unwrap(); // exactly 5 s early is still allowed
    assert_eq!(parse_ts(&e.ts), Some(T0));
    let e = l.append(T0 + 500, "CHECK", 1, b"").unwrap();
    assert_eq!(parse_ts(&e.ts), Some(T0 + 500));
}

#[test]
fn clock_skew_over_five_seconds_stops_the_write() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let err = l.append(T0 - 5_001, "CHECK", 1, b"").unwrap_err();
    assert!(matches!(err, LedgerError::ClockSkew { .. }));
    assert_eq!(err.code(), "CLOCK_SKEW");
    assert_eq!(l.tip().0, 1, "nothing may be written");
    drop(l);
    Ledger::open(t.path()).unwrap();
}

// ---- L7 single writer

#[test]
fn a_second_writer_is_locked_out() {
    let t = Tmp::new();
    let _l = fresh(&t);
    assert!(matches!(Ledger::open(t.path()), Err(LedgerError::Locked)));
    assert!(matches!(
        Ledger::verify_readonly(t.path()),
        Err(LedgerError::Locked)
    ));
}

#[test]
fn readonly_verify_works_when_the_writer_is_gone_and_writes_nothing() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    l.append(T0 + 1, "CHECK", 1, b"").unwrap();
    drop(l);
    // Make the anchor lag, as after a crash; readonly verify must report but not repair.
    let g_hash = {
        let (l, _) = Ledger::open(t.path()).unwrap();
        l.get(1).unwrap().unwrap().hash
    };
    fs::write(t.path().join(ANCHOR_FILE), anchor_text(1, &g_hash)).unwrap();
    let before = fs::read(t.path().join(ANCHOR_FILE)).unwrap();
    let rep = Ledger::verify_readonly(t.path()).unwrap();
    assert!(rep.anchor_repaired);
    assert_eq!(fs::read(t.path().join(ANCHOR_FILE)).unwrap(), before);
}

// ---- L4 append only

#[test]
fn update_and_delete_are_blocked_by_triggers() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    l.append(T0 + 1, "CHECK", 1, b"x").unwrap();
    drop(l);
    let c = raw(&t, false);
    assert!(
        c.execute("UPDATE events SET payload = x'00' WHERE seq = 2", [])
            .is_err()
    );
    assert!(c.execute("DELETE FROM events WHERE seq = 2", []).is_err());
    assert!(c.execute("DELETE FROM events", []).is_err());
    drop(c);
    Ledger::open(t.path()).unwrap();
}

#[test]
fn the_crate_has_no_update_or_delete_path() {
    // Guard against someone adding one later.
    let src = include_str!("lib.rs");
    let body = src.split("#[cfg(test)]").next().unwrap();
    for needle in [
        "UPDATE events",
        "DELETE FROM events",
        "DROP TABLE",
        "DROP TRIGGER",
    ] {
        assert!(
            !body.replace("CREATE TRIGGER", "").contains(needle),
            "found `{needle}`"
        );
    }
}

#[test]
fn projection_cannot_drop_the_event_table() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let ok = l
        .with_projection(|tx| {
            tx.execute_batch("CREATE TABLE IF NOT EXISTS proj_plans(k TEXT PRIMARY KEY, v TEXT); INSERT OR REPLACE INTO proj_plans VALUES('a','b');")?;
            tx.query_row("SELECT v FROM proj_plans WHERE k='a'", [], |r| r.get::<_, String>(0))
        })
        .unwrap();
    assert_eq!(ok, "b");
    let err = l
        .with_projection(|tx| tx.execute_batch("DROP TRIGGER events_no_delete;"))
        .unwrap_err();
    assert!(matches!(err, LedgerError::ChainBroken(_)));
    l.verify().unwrap();
    // Projection tables are not part of the chain: chain stays valid across their rebuild.
    l.with_projection(|tx| tx.execute_batch("DROP TABLE proj_plans;"))
        .unwrap();
    l.verify().unwrap();
}

// ---- tampering and chain breaks

fn assert_chain_broken(t: &Tmp) {
    let e = Ledger::open(t.path()).err().expect("open must fail");
    assert!(matches!(e, LedgerError::ChainBroken(_)), "got {e}");
    assert_eq!(e.code(), "LEDGER_CHAIN_BROKEN");
}

fn three(t: &Tmp) {
    let mut l = fresh(t);
    l.append(T0 + 1, "CHECK", 1, b"{\"n\":2}").unwrap();
    l.append(T0 + 2, "CHECK", 1, b"{\"n\":3}").unwrap();
}

#[test]
fn tampered_payload_breaks_the_chain() {
    let t = Tmp::new();
    three(&t);
    raw(&t, true)
        .execute(
            "UPDATE events SET payload = x'7b226e223a397d' WHERE seq = 2",
            [],
        )
        .unwrap();
    assert_chain_broken(&t);
}

#[test]
fn tampered_kind_ts_or_v_breaks_the_chain() {
    for sql in [
        "UPDATE events SET kind = 'HALT' WHERE seq = 2",
        "UPDATE events SET v = 9 WHERE seq = 2",
        "UPDATE events SET ts = '2026-10-26T00:00:00.000Z' WHERE seq = 3",
    ] {
        let t = Tmp::new();
        three(&t);
        raw(&t, true).execute(sql, []).unwrap();
        assert_chain_broken(&t);
    }
}

#[test]
fn rewriting_an_event_and_its_hash_breaks_the_next_link() {
    let t = Tmp::new();
    three(&t);
    let c = raw(&t, true);
    let (ts, prev): (String, Vec<u8>) = c
        .query_row("SELECT ts, prev FROM events WHERE seq = 2", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    let prev: Hash = prev.try_into().unwrap();
    let new_payload = b"{\"n\":9}".to_vec();
    let h = compute_hash(2, &ts, "CHECK", 1, &new_payload, &prev);
    c.execute(
        "UPDATE events SET payload = ?1, hash = ?2 WHERE seq = 2",
        params![new_payload, h.as_slice()],
    )
    .unwrap();
    drop(c);
    assert_chain_broken(&t); // seq 3.prev no longer matches
}

#[test]
fn rewriting_the_whole_tail_is_caught_by_the_anchor() {
    // Attacker recomputes every hash after seq 2: the chain is self-consistent but the anchor (hash of seq 3) disagrees.
    let t = Tmp::new();
    three(&t);
    let c = raw(&t, true);
    let (ts2, prev2): (String, Vec<u8>) = c
        .query_row("SELECT ts, prev FROM events WHERE seq = 2", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    let prev2: Hash = prev2.try_into().unwrap();
    let p2 = b"{\"n\":9}".to_vec();
    let h2 = compute_hash(2, &ts2, "CHECK", 1, &p2, &prev2);
    let ts3: String = c
        .query_row("SELECT ts FROM events WHERE seq = 3", [], |r| r.get(0))
        .unwrap();
    let h3 = compute_hash(3, &ts3, "CHECK", 1, b"{\"n\":3}", &h2);
    c.execute(
        "UPDATE events SET payload=?1, hash=?2 WHERE seq=2",
        params![p2, h2.as_slice()],
    )
    .unwrap();
    c.execute(
        "UPDATE events SET prev=?1, hash=?2 WHERE seq=3",
        params![h2.as_slice(), h3.as_slice()],
    )
    .unwrap();
    drop(c);
    let e = Ledger::open(t.path()).err().unwrap();
    assert!(matches!(e, LedgerError::AnchorMismatch(_)), "got {e}");
    assert_eq!(e.code(), "LEDGER_ANCHOR_MISMATCH");
}

#[test]
fn deleting_a_middle_event_is_a_seq_gap() {
    let t = Tmp::new();
    three(&t);
    raw(&t, true)
        .execute("DELETE FROM events WHERE seq = 2", [])
        .unwrap();
    assert_chain_broken(&t);
}

#[test]
fn deleting_the_first_event_is_caught() {
    let t = Tmp::new();
    three(&t);
    raw(&t, true)
        .execute("DELETE FROM events WHERE seq = 1", [])
        .unwrap();
    assert_chain_broken(&t);
}

#[test]
fn reordered_seq_is_caught() {
    let t = Tmp::new();
    three(&t);
    // Swap seq 2 and 3 using a temporary key; contents stay valid, order does not.
    let c = raw(&t, true);
    c.execute_batch("UPDATE events SET seq = 99 WHERE seq = 2; UPDATE events SET seq = 2 WHERE seq = 3; UPDATE events SET seq = 3 WHERE seq = 99;")
        .unwrap();
    drop(c);
    assert_chain_broken(&t);
}

#[test]
fn well_formed_event_after_the_anchor_is_accepted_known_limit() {
    let t = Tmp::new();
    three(&t);
    let c = raw(&t, false);
    let (h3, ts3): (Vec<u8>, String) = c
        .query_row("SELECT hash, ts FROM events WHERE seq=3", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    let h3: Hash = h3.try_into().unwrap();
    let h4 = compute_hash(4, &ts3, "RESUME", 1, b"{}", &h3);
    c.execute(
        "INSERT INTO events VALUES (4, ?1, 'RESUME', 1, x'7b7d', ?2, ?3)",
        params![ts3, h3.as_slice(), h4.as_slice()],
    )
    .unwrap();
    drop(c);
    // Known limit, by design: a forged but well-formed event appended after the anchor is indistinguishable from a crash
    // between commit and anchor update, so open accepts it and moves the anchor. Everything at or before the anchor is protected.
    let (_, rep) = Ledger::open(t.path()).unwrap();
    assert!(rep.anchor_repaired);
}

#[test]
fn wrong_hash_length_or_type_is_caught() {
    let t = Tmp::new();
    three(&t);
    raw(&t, true)
        .execute("UPDATE events SET hash = x'00' WHERE seq = 3", [])
        .unwrap();
    assert_chain_broken(&t);
    let t = Tmp::new();
    three(&t);
    raw(&t, true)
        .execute("UPDATE events SET v = 'abc' WHERE seq = 3", [])
        .unwrap();
    assert_chain_broken(&t);
}

#[test]
fn a_missing_trigger_is_caught() {
    let t = Tmp::new();
    three(&t);
    raw(&t, false)
        .execute("DROP TRIGGER events_no_delete", [])
        .unwrap();
    assert_chain_broken(&t);
}

#[test]
fn first_event_must_be_genesis() {
    let t = Tmp::new();
    let l = fresh(&t);
    drop(l);
    let c = raw(&t, true);
    let (ts,): (String,) = c
        .query_row("SELECT ts FROM events WHERE seq=1", [], |r| {
            Ok((r.get(0)?,))
        })
        .unwrap();
    let h = compute_hash(1, &ts, "CHECK", 1, b"{}", &GENESIS_PREV);
    c.execute(
        "UPDATE events SET kind='CHECK', payload=x'7b7d', hash=?1 WHERE seq=1",
        params![h.as_slice()],
    )
    .unwrap();
    drop(c);
    fs::write(t.path().join(ANCHOR_FILE), anchor_text(1, &h)).unwrap();
    assert_chain_broken(&t);
}

#[test]
fn timestamps_going_backwards_are_caught() {
    let t = Tmp::new();
    three(&t);
    let c = raw(&t, true);
    let (prev, kind): (Vec<u8>, String) = c
        .query_row("SELECT prev, kind FROM events WHERE seq=3", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    let prev: Hash = prev.try_into().unwrap();
    let ts = format_ts(T0 - 1000).unwrap();
    let h = compute_hash(3, &ts, &kind, 1, b"{\"n\":3}", &prev);
    c.execute(
        "UPDATE events SET ts=?1, hash=?2 WHERE seq=3",
        params![ts, h.as_slice()],
    )
    .unwrap();
    drop(c);
    fs::write(t.path().join(ANCHOR_FILE), anchor_text(3, &h)).unwrap();
    assert_chain_broken(&t);
}

#[test]
fn a_truncated_or_garbage_database_file_is_refused() {
    let t = Tmp::new();
    three(&t);
    let p = Ledger::ledger_path(t.path());
    let bytes = fs::read(&p).unwrap();
    fs::write(&p, &bytes[..bytes.len() / 2]).unwrap();
    let _ = fs::remove_file(t.path().join("ledger.db-wal"));
    let _ = fs::remove_file(t.path().join("ledger.db-shm"));
    let e = Ledger::open(t.path())
        .err()
        .expect("must refuse a truncated file");
    assert!(
        matches!(
            e,
            LedgerError::ChainBroken(_) | LedgerError::AnchorMismatch(_)
        ),
        "got {e}"
    );

    let t = Tmp::new();
    three(&t);
    fs::write(
        Ledger::ledger_path(t.path()),
        b"this is not a database at all, just text",
    )
    .unwrap();
    let e = Ledger::open(t.path()).err().unwrap();
    assert!(matches!(e, LedgerError::ChainBroken(_)), "got {e}");
}

// ---- L5 anchor

#[test]
fn removing_the_tail_leaves_the_anchor_ahead() {
    let t = Tmp::new();
    three(&t);
    raw(&t, true)
        .execute("DELETE FROM events WHERE seq = 3", [])
        .unwrap();
    let e = Ledger::open(t.path()).err().unwrap();
    assert!(matches!(e, LedgerError::AnchorMismatch(_)), "got {e}");
}

#[test]
fn anchor_missing_malformed_or_wrong_hash_stops() {
    for case in 0..4 {
        let t = Tmp::new();
        three(&t);
        let a = t.path().join(ANCHOR_FILE);
        match case {
            0 => fs::remove_file(&a).unwrap(),
            1 => fs::write(&a, "garbage").unwrap(),
            2 => fs::write(&a, anchor_text(3, &[1u8; 32])).unwrap(),
            _ => fs::write(&a, anchor_text(2, &[2u8; 32])).unwrap(),
        }
        let e = Ledger::open(t.path()).err().unwrap();
        assert!(
            matches!(e, LedgerError::AnchorMismatch(_)),
            "case {case}: got {e}"
        );
    }
}

#[test]
fn anchor_one_behind_after_a_crash_is_repaired() {
    // Crash between commit and anchor rename: the event is in the ledger, the anchor still names the previous one.
    let t = Tmp::new();
    let mut l = fresh(&t);
    let e2 = l.append(T0 + 1, "CHECK", 1, b"{}").unwrap();
    let e3 = l.append(T0 + 2, "CHECK", 1, b"{}").unwrap();
    drop(l);
    fs::write(t.path().join(ANCHOR_FILE), anchor_text(2, &e2.hash)).unwrap();
    let (l, rep) = Ledger::open(t.path()).unwrap();
    assert!(rep.anchor_repaired);
    assert_eq!(rep.tip_seq, 3);
    l.verify().unwrap();
    assert_eq!(
        parse_anchor(&fs::read_to_string(t.path().join(ANCHOR_FILE)).unwrap()),
        Some((3, e3.hash))
    );
}

#[test]
fn a_leftover_anchor_temp_file_does_not_matter() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    fs::write(t.path().join(ANCHOR_TMP), "half written").unwrap();
    l.append(T0 + 1, "CHECK", 1, b"{}").unwrap();
    drop(l);
    Ledger::open(t.path()).unwrap();
}

#[test]
fn an_uncommitted_transaction_is_not_an_event() {
    // Dropping an open transaction is a normal rollback, not a crash: this only shows that uncommitted rows never become events.
    // The real process kill is `sigkill_while_appending_leaves_a_verifiable_chain` below.
    let t = Tmp::new();
    let mut l = fresh(&t);
    l.append(T0 + 1, "CHECK", 1, b"{}").unwrap();
    {
        let tx = l.conn.transaction().unwrap();
        tx.execute(
            "INSERT INTO events VALUES (3, '2026-10-26T00:00:00.000Z', 'CHECK', 1, x'', x'00', x'00')",
            [],
        )
        .unwrap();
        // dropped without commit => rollback
    }
    assert_eq!(l.tip().0, 2);
    l.verify().unwrap();
    drop(l);
    let (l, rep) = Ledger::open(t.path()).unwrap();
    assert_eq!(rep.tip_seq, 2);
    assert!(l.get(3).unwrap().is_none());
}

#[test]
fn a_failed_commit_leaves_state_unchanged_and_the_next_append_still_works() {
    // Make the insert fail (seq collision) without touching the writer's in-memory tip.
    let t = Tmp::new();
    let mut l = fresh(&t);
    l.conn.execute_batch("CREATE TRIGGER block_ins BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'disk full (simulated)'); END;").unwrap();
    let e = l.append(T0 + 1, "CHECK", 1, b"{}").unwrap_err();
    assert!(matches!(e, LedgerError::WriteFailed(_)));
    assert_eq!(e.code(), "LEDGER_WRITE_FAILED");
    assert_eq!(l.tip().0, 1);
    l.conn.execute_batch("DROP TRIGGER block_ins;").unwrap();
    let e2 = l.append(T0 + 2, "CHECK", 1, b"{}").unwrap();
    assert_eq!(e2.seq, 2);
    l.verify().unwrap();
}

#[test]
fn anchor_write_failure_is_reported_and_the_event_survives() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    // A directory squatting on the temp name makes the anchor write fail after the commit.
    fs::remove_file(t.path().join(ANCHOR_TMP)).ok();
    fs::create_dir(t.path().join(ANCHOR_TMP)).unwrap();
    let e = l.append(T0 + 1, "CHECK", 1, b"{}").unwrap_err();
    assert!(matches!(e, LedgerError::AnchorFailed(_)), "got {e}");
    assert_eq!(e.code(), "LEDGER_WRITE_FAILED");
    drop(l);
    fs::remove_dir(t.path().join(ANCHOR_TMP)).unwrap();
    let (l, rep) = Ledger::open(t.path()).unwrap();
    assert_eq!(rep.tip_seq, 2, "the committed event stays");
    assert!(rep.anchor_repaired);
    l.verify().unwrap();
}

#[test]
fn verify_detects_changes_made_while_open() {
    let t = Tmp::new();
    three(&t);
    let (l, _) = Ledger::open(t.path()).unwrap();
    fs::remove_file(t.path().join(ANCHOR_FILE)).unwrap();
    assert!(matches!(l.verify(), Err(LedgerError::AnchorMismatch(_))));
}

// ---- L8 recover

#[test]
fn recover_archives_the_old_ledger_read_only_and_starts_a_new_one() {
    use std::os::unix::fs::PermissionsExt;
    let t = Tmp::new();
    three(&t);
    raw(&t, true)
        .execute("UPDATE events SET payload = x'00' WHERE seq = 2", [])
        .unwrap();
    assert_chain_broken(&t);
    let old = fs::read(Ledger::ledger_path(t.path())).unwrap();
    let l = Ledger::init_recover(t.path(), T0 + 60_000, 1, b"{\"recovered\":true}").unwrap();
    assert_eq!(l.tip().0, 1);
    assert_eq!(l.get(1).unwrap().unwrap().payload, b"{\"recovered\":true}");
    drop(l);
    let names: Vec<String> = fs::read_dir(t.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    let archived: Vec<&String> = names
        .iter()
        .filter(|n| n.starts_with("ledger.broken-") && n.ends_with(".db"))
        .collect();
    assert_eq!(archived.len(), 1, "{names:?}");
    let ap = t.path().join(archived[0]);
    assert_eq!(
        fs::read(&ap).unwrap(),
        old,
        "the old ledger must be kept byte for byte"
    );
    assert_eq!(
        fs::metadata(&ap).unwrap().permissions().mode() & 0o222,
        0,
        "archive is read-only"
    );
    assert!(
        names
            .iter()
            .any(|n| n.starts_with("ledger.broken-") && n.ends_with(".anchor"))
    );
    Ledger::open(t.path()).unwrap();
}

#[test]
fn recover_needs_an_existing_ledger_and_refuses_name_clashes() {
    let t = Tmp::new();
    assert!(matches!(
        Ledger::init_recover(t.path(), T0, 1, b"{}"),
        Err(LedgerError::Missing)
    ));
    drop(fresh(&t));
    let stamp: String = format_ts(T0 + 1)
        .unwrap()
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect();
    fs::write(t.path().join(format!("ledger.broken-{stamp}.db")), b"x").unwrap();
    assert!(matches!(
        Ledger::init_recover(t.path(), T0 + 1, 1, b"{}"),
        Err(LedgerError::AlreadyExists(_))
    ));
    assert!(
        Ledger::ledger_path(t.path()).exists(),
        "a refused recover must leave the live files alone"
    );
}

/// L8: the halts that the old ledger refused stay with it. A new ledger does not start under them, and they are not dropped.
#[test]
fn the_held_halts_of_an_old_ledger_block_init_and_are_archived_by_recover() {
    for ledger_lost in [false, true] {
        let t = Tmp::new();
        drop(fresh(&t));
        fs::write(t.path().join(HELD_HALTS_FILE), b"held").unwrap();
        if ledger_lost {
            fs::remove_file(Ledger::ledger_path(t.path())).unwrap();
            fs::remove_file(t.path().join(ANCHOR_FILE)).unwrap();
            assert!(matches!(
                Ledger::init(t.path(), T0, 1, b"{}"),
                Err(LedgerError::AlreadyExists(p)) if p.ends_with(HELD_HALTS_FILE)
            ));
            assert!(!Ledger::ledger_path(t.path()).exists());
        }
        drop(Ledger::init_recover(t.path(), T0 + 60_000, 1, b"{}").unwrap());
        assert!(!t.path().join(HELD_HALTS_FILE).exists());
        let kept: Vec<_> = fs::read_dir(t.path())
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.extension().is_some_and(|x| x == "halts"))
            .collect();
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert_eq!(fs::read(&kept[0]).unwrap(), b"held");
    }
}

#[test]
fn recovered_ledger_state_is_empty_of_old_events() {
    // L8: the new ledger knows nothing of the old one; the gateway's first-reconciliation rule keys off `has_kind("RECONCILE")`.
    let t = Tmp::new();
    let mut l = fresh(&t);
    l.append(T0 + 1, "RECONCILE", 1, b"{}").unwrap();
    assert!(l.has_kind("RECONCILE").unwrap());
    drop(l);
    let l = Ledger::init_recover(t.path(), T0 + 5_000, 1, b"{\"recovered\":true}").unwrap();
    assert!(!l.has_kind("RECONCILE").unwrap());
}

// ---- review fixes

#[test]
fn recover_refuses_while_a_writer_is_alive_and_changes_nothing() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    l.append(T0 + 1, "CHECK", 1, b"{}").unwrap();
    let anchor_before = fs::read(t.path().join(ANCHOR_FILE)).unwrap();
    let e = Ledger::init_recover(t.path(), T0 + 9_000, 1, b"{}")
        .err()
        .unwrap();
    assert!(matches!(e, LedgerError::Locked), "got {e}");
    assert!(Ledger::ledger_path(t.path()).exists());
    assert_eq!(fs::read(t.path().join(ANCHOR_FILE)).unwrap(), anchor_before);
    l.append(T0 + 2, "CHECK", 1, b"{}").unwrap(); // the live writer is unharmed
    l.verify().unwrap();
}

#[test]
fn recover_handles_an_orphan_anchor_when_the_ledger_is_lost() {
    let t = Tmp::new();
    drop(fresh(&t));
    fs::remove_file(Ledger::ledger_path(t.path())).unwrap();
    // init alone must still refuse (the anchor is evidence of a lost ledger) ...
    assert!(matches!(
        Ledger::init(t.path(), T0 + 1, 1, b"{}"),
        Err(LedgerError::AlreadyExists(_))
    ));
    // ... and recover archives the anchor and starts fresh.
    let l = Ledger::init_recover(t.path(), T0 + 2, 1, b"{\"recovered\":true}").unwrap();
    drop(l);
    Ledger::open(t.path()).unwrap();
    let names: Vec<String> = fs::read_dir(t.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(
        names
            .iter()
            .any(|n| n.starts_with("ledger.broken-") && n.ends_with(".anchor")),
        "{names:?}"
    );
}

#[test]
fn a_read_only_ledger_file_is_not_reported_as_a_broken_chain() {
    use std::os::unix::fs::PermissionsExt;
    let t = Tmp::new();
    three(&t);
    let p = Ledger::ledger_path(t.path());
    fs::set_permissions(&p, fs::Permissions::from_mode(0o400)).unwrap();
    let e = Ledger::open(t.path()).err().unwrap();
    assert!(matches!(e, LedgerError::OpenFailed(_)), "got {e}");
    assert_ne!(e.code(), "LEDGER_CHAIN_BROKEN");
    fs::set_permissions(&p, fs::Permissions::from_mode(0o600)).unwrap();
    Ledger::open(t.path()).unwrap(); // content was never the problem
}

#[test]
fn a_silent_drop_insert_trigger_is_a_write_failure_not_a_phantom_commit() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    l.conn
        .execute_batch(
            "CREATE TRIGGER drop_ins BEFORE INSERT ON events BEGIN SELECT RAISE(IGNORE); END;",
        )
        .unwrap();
    let e = l.append(T0 + 1, "CHECK", 1, b"{}").unwrap_err();
    assert!(matches!(e, LedgerError::WriteFailed(_)), "got {e}");
    assert_eq!(l.tip().0, 1);
    // And such a trigger is refused at the next open.
    drop(l);
    assert_chain_broken(&t);
}

#[test]
fn a_projection_closure_cannot_write_events_or_add_triggers() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let tip = l.tip();
    let e = l
        .with_projection(|tx| {
            tx.execute(
                "INSERT INTO events VALUES (2, '2026-10-26T00:00:00.000Z', 'CHECK', 1, x'', x'00', x'00')",
                [],
            )
        })
        .unwrap_err();
    assert!(matches!(e, LedgerError::ChainBroken(_)), "got {e}");
    assert_eq!(l.get(2).unwrap(), None, "rolled back");
    let e = l
        .with_projection(|tx| {
            tx.execute_batch(
                "CREATE TRIGGER sneaky BEFORE INSERT ON events BEGIN SELECT RAISE(IGNORE); END;",
            )
        })
        .unwrap_err();
    assert!(matches!(e, LedgerError::ChainBroken(_)), "got {e}");
    assert_eq!(l.tip(), tip);
    l.append(T0 + 1, "CHECK", 1, b"{}").unwrap();
    l.verify().unwrap();
}

#[test]
fn genesis_only_first_and_kind_is_clean() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    assert!(matches!(
        l.append(T0 + 1, "GENESIS", 1, b"{}"),
        Err(LedgerError::InvalidInput(_))
    ));
    drop(l);
    // A forged second GENESIS (valid hashes) is refused by verification.
    let t = Tmp::new();
    three(&t);
    let c = raw(&t, true);
    let (ts, prev): (String, Vec<u8>) = c
        .query_row("SELECT ts, prev FROM events WHERE seq=3", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    let prev: Hash = prev.try_into().unwrap();
    let h = compute_hash(3, &ts, "GENESIS", 1, b"{\"n\":3}", &prev);
    c.execute(
        "UPDATE events SET kind='GENESIS', hash=?1 WHERE seq=3",
        params![h.as_slice()],
    )
    .unwrap();
    drop(c);
    fs::write(t.path().join(ANCHOR_FILE), anchor_text(3, &h)).unwrap();
    assert_chain_broken(&t);
    // A stored kind with NUL (valid hashes) is refused too.
    let t = Tmp::new();
    three(&t);
    let c = raw(&t, true);
    let (ts, prev): (String, Vec<u8>) = c
        .query_row("SELECT ts, prev FROM events WHERE seq=3", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    let prev: Hash = prev.try_into().unwrap();
    let h = compute_hash(3, &ts, "CH\0ECK", 1, b"{\"n\":3}", &prev);
    c.execute(
        "UPDATE events SET kind='CH' || char(0) || 'ECK', hash=?1 WHERE seq=3",
        params![h.as_slice()],
    )
    .unwrap();
    drop(c);
    fs::write(t.path().join(ANCHOR_FILE), anchor_text(3, &h)).unwrap();
    assert_chain_broken(&t);
}

#[test]
fn verify_heals_a_trailing_anchor_instead_of_calling_it_a_mismatch() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let e2 = l.append(T0 + 1, "CHECK", 1, b"{}").unwrap();
    l.append(T0 + 2, "CHECK", 1, b"{}").unwrap();
    fs::write(t.path().join(ANCHOR_FILE), anchor_text(2, &e2.hash)).unwrap();
    l.verify().unwrap();
    let a = fs::read_to_string(t.path().join(ANCHOR_FILE)).unwrap();
    assert_eq!(parse_anchor(&a).unwrap().0, 3);
}

#[test]
fn open_reports_how_far_the_anchor_lagged() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let e2 = l.append(T0 + 1, "CHECK", 1, b"{}").unwrap();
    l.append(T0 + 2, "CHECK", 1, b"{}").unwrap();
    l.append(T0 + 3, "CHECK", 1, b"{}").unwrap();
    drop(l);
    fs::write(t.path().join(ANCHOR_FILE), anchor_text(2, &e2.hash)).unwrap();
    let (_, rep) = Ledger::open(t.path()).unwrap();
    assert_eq!(rep.anchor_lag, 2);
}

// ---- real process kill -------------------------------------------------------------------------------------------------
// The parent re-runs this test binary with `KILL_CHILD_ENV` set, so the child below appends until it is SIGKILLed.
// SIGKILL gives the process no chance to roll back or flush, so this is the closest an in-process test gets to a crash.
// (A power cut is not covered: the OS keeps written pages of a killed process.)

const KILL_CHILD_ENV: &str = "PBL_LEDGER_KILL_CHILD_DIR";

/// Child half. A no-op in a normal run; only does work when the parent set `KILL_CHILD_ENV`.
#[test]
fn kill_child_writer() {
    let Some(dir) = std::env::var_os(KILL_CHILD_ENV) else {
        return;
    };
    let (mut l, _) = Ledger::open(Path::new(&dir)).unwrap();
    let payload = vec![b'x'; 4096]; // a few pages per event widens the window in which a kill lands mid-write
    loop {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let seq = l.append(now, "CHECK", 1, &payload).unwrap().seq;
        println!("APPENDED {seq}");
    }
}

/// Kills and reaps the child even if the parent panics first.
struct KillOnDrop(std::process::Child);
impl Drop for KillOnDrop {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn sigkill_while_appending_leaves_a_verifiable_chain() {
    use std::io::{BufRead, BufReader, Read};
    use std::process::{Command, Stdio};
    let t = Tmp::new();
    drop(Ledger::init(t.path(), T0, 1, b"{}").unwrap());
    let exe = std::env::current_exe().unwrap();
    let mut repaired = 0;
    for round in 0..24u64 {
        let mut child = KillOnDrop(
            Command::new(&exe)
                .args([
                    "--exact",
                    "tests::kill_child_writer",
                    "--nocapture",
                    "--test-threads=1",
                ])
                .env(KILL_CHILD_ENV, t.path())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap(),
        );
        let mut out = BufReader::new(child.0.stdout.take().unwrap());
        // Kill after a varying number of appends plus a varying sub-millisecond delay so the signal lands at different
        // points inside the commit / anchor sequence.
        let want = 1 + (round * 5) % 9;
        let (mut seen, mut line) = (0, String::new());
        while seen < want {
            line.clear();
            if out.read_line(&mut line).unwrap() == 0 {
                panic!("child exited early in round {round}");
            }
            // libtest may print "test ... " on the same line before the child's output, so search instead of prefix-match
            if line.contains("APPENDED ") {
                seen += 1;
            }
        }
        std::thread::sleep(std::time::Duration::from_micros((round * 397) % 3000));
        child.0.kill().unwrap(); // SIGKILL on Unix
        child.0.wait().unwrap();
        // Everything the child printed before dying was a returned (committed) append, including lines still in the pipe.
        let mut rest = String::new();
        out.read_to_string(&mut rest).unwrap();
        let max_reported = rest
            .lines()
            .chain(std::iter::once(line.as_str()))
            .filter_map(|l| l.split("APPENDED ").nth(1)?.trim().parse::<u64>().ok())
            .max()
            .unwrap();

        let (l, rep) = Ledger::open(t.path())
            .unwrap_or_else(|e| panic!("round {round}: reopen failed: {e:?}"));
        // open and verify recompute every hash, check prev links and require a gapless seq from 1, so a torn event fails here
        l.verify()
            .unwrap_or_else(|e| panic!("round {round}: verify failed: {e:?}"));
        // reported appends survive; at most one commit happened after the last printed line
        assert!(
            rep.tip_seq >= max_reported && rep.tip_seq <= max_reported + 1,
            "round {round}: tip {} vs last reported {max_reported}",
            rep.tip_seq
        );
        if rep.anchor_repaired {
            repaired += 1;
        }
        drop(l);
    }
    // The ledger is still writable after all the kills.
    let (mut l, _) = Ledger::open(t.path()).unwrap();
    let next = l.tip_time_ms() + 1; // the child used the wall clock, so do not use a fixed time
    l.append(next, "CHECK", 1, b"{}").unwrap();
    l.verify().unwrap();
    eprintln!("kill rounds that needed an anchor repair: {repaired}/24");
}

// ---- batch append (L3: one judgment's events in one transaction) --------------------------------------------------------

fn batch3() -> [NewEvent<'static>; 3] {
    [
        NewEvent {
            kind: "HALT",
            v: 1,
            payload: b"{\"n\":1}",
        },
        NewEvent {
            kind: "EXTERNAL_ORDER",
            v: 1,
            payload: b"{\"n\":2}",
        },
        NewEvent {
            kind: "RECONCILE",
            v: 2,
            payload: b"{\"n\":3}",
        },
    ]
}

#[test]
fn a_batch_is_stored_exactly_as_the_same_events_appended_one_by_one() {
    let (a, b) = (Tmp::new(), Tmp::new());
    let (mut one, mut all) = (fresh(&a), fresh(&b));
    one.append(T0 + 7, "CHECK", 1, b"{}").unwrap();
    all.append(T0 + 7, "CHECK", 1, b"{}").unwrap();
    // 3 s before the tip: within the skew window, so every event takes the previous event's time (L6).
    let now = T0 + 7 - 3_000;
    let singles: Vec<Event> = batch3()
        .iter()
        .map(|e| one.append(now, e.kind, e.v, e.payload).unwrap())
        .collect();
    let batch = all.append_all(now, &batch3()).unwrap();
    assert_eq!(batch, singles);
    assert_eq!(
        batch.iter().map(|e| e.seq).collect::<Vec<_>>(),
        vec![3, 4, 5]
    );
    assert_eq!(batch[0].ts, "2026-10-26T07:33:20.007Z");
    assert_eq!(all.tip(), one.tip());
    let anchor = fs::read_to_string(b.path().join(ANCHOR_FILE)).unwrap();
    assert_eq!(
        parse_anchor(&anchor),
        Some((5, batch[2].hash)),
        "the anchor names the last event"
    );
    drop(all);
    let (l, rep) = Ledger::open(b.path()).unwrap();
    assert_eq!((rep.tip_seq, rep.anchor_lag), (5, 0));
    assert_eq!(l.events_since(2, 10).unwrap(), singles);
}

/// Asserts that the ledger in `t` still ends at `tip` with a matching anchor, both while open and after a reopen.
fn assert_untouched(t: &Tmp, l: Ledger, tip: (u64, Hash)) {
    assert_eq!(l.tip(), tip);
    assert_eq!(
        l.get(tip.0 + 1).unwrap(),
        None,
        "no event of the batch was stored"
    );
    l.verify().unwrap();
    drop(l);
    let anchor = fs::read_to_string(t.path().join(ANCHOR_FILE)).unwrap();
    assert_eq!(parse_anchor(&anchor), Some(tip));
    let (l, rep) = Ledger::open(t.path()).unwrap();
    assert_eq!(
        (rep.tip_seq, rep.tip_hash, rep.anchor_lag),
        (tip.0, tip.1, 0)
    );
    l.verify().unwrap();
}

#[test]
fn a_write_failure_in_the_middle_of_a_batch_stores_none_of_it() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    l.append(T0 + 1, "CHECK", 1, b"{}").unwrap();
    let tip = l.tip();
    // The second insert of the batch fails, after the first one went into the transaction.
    l.conn.execute_batch("CREATE TRIGGER boom BEFORE INSERT ON events WHEN NEW.kind = 'EXTERNAL_ORDER' BEGIN SELECT RAISE(ABORT, 'disk full (simulated)'); END;").unwrap();
    let e = l.append_all(T0 + 2, &batch3()).unwrap_err();
    assert!(matches!(e, LedgerError::WriteFailed(_)), "got {e}");
    assert_eq!(e.code(), "LEDGER_WRITE_FAILED");
    l.conn.execute_batch("DROP TRIGGER boom;").unwrap();
    assert_untouched(&t, l, tip);
}

#[test]
fn a_silently_dropped_insert_in_the_middle_of_a_batch_stores_none_of_it() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let tip = l.tip();
    l.conn.execute_batch("CREATE TRIGGER drop_one BEFORE INSERT ON events WHEN NEW.kind = 'EXTERNAL_ORDER' BEGIN SELECT RAISE(IGNORE); END;").unwrap();
    let e = l.append_all(T0 + 1, &batch3()).unwrap_err();
    assert!(matches!(e, LedgerError::WriteFailed(_)), "got {e}");
    l.conn.execute_batch("DROP TRIGGER drop_one;").unwrap();
    assert_untouched(&t, l, tip);
}

#[test]
fn a_refused_event_or_clock_anywhere_in_a_batch_writes_nothing() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let tip = l.tip();
    let mut bad = batch3();
    bad[2].kind = "GENESIS";
    assert!(matches!(
        l.append_all(T0 + 1, &bad),
        Err(LedgerError::InvalidInput(_))
    ));
    bad[2].kind = "";
    assert!(matches!(
        l.append_all(T0 + 1, &bad),
        Err(LedgerError::InvalidInput(_))
    ));
    let e = l.append_all(T0 - 5_001, &batch3()).unwrap_err();
    assert!(matches!(e, LedgerError::ClockSkew { .. }), "got {e}");
    let e = l.append_all(253_402_300_800_000, &batch3()).unwrap_err();
    assert!(matches!(e, LedgerError::InvalidInput(_)), "got {e}");
    assert_untouched(&t, l, tip);
}

#[test]
fn an_empty_batch_writes_nothing() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let tip = l.tip();
    assert_eq!(l.append_all(T0 + 1, &[]).unwrap(), vec![]);
    assert_untouched(&t, l, tip);
}

#[test]
fn an_anchor_failure_after_a_batch_commit_keeps_the_whole_batch() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    fs::create_dir(t.path().join(ANCHOR_TMP)).unwrap();
    let e = l.append_all(T0 + 1, &batch3()).unwrap_err();
    assert_eq!(e.code(), "LEDGER_WRITE_FAILED");
    drop(l);
    fs::remove_dir(t.path().join(ANCHOR_TMP)).unwrap();
    let (l, rep) = Ledger::open(t.path()).unwrap();
    assert_eq!(
        (rep.tip_seq, rep.anchor_repaired, rep.anchor_lag),
        (4, true, 3)
    );
    l.verify().unwrap();
}

#[test]
fn a_failed_anchor_write_is_retried_without_an_event() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let anchored = || parse_anchor(&fs::read_to_string(t.path().join(ANCHOR_FILE)).unwrap());
    let genesis = l.tip();
    fs::create_dir(t.path().join(ANCHOR_TMP)).unwrap();
    l.append(T0 + 1, "CHECK", 1, b"{}").unwrap_err();
    l.append_all(T0 + 2, &batch3()).unwrap_err();
    assert_eq!(l.retry_anchor().unwrap_err().code(), "LEDGER_WRITE_FAILED");
    assert_eq!(anchored(), Some(genesis));

    fs::remove_dir(t.path().join(ANCHOR_TMP)).unwrap();
    let tip = l.tip();
    l.retry_anchor().unwrap();
    assert_eq!((tip.0, l.tip()), (5, tip));
    assert_eq!(anchored(), Some(tip));

    // nothing is behind any more, so the anchor is left alone
    fs::remove_file(t.path().join(ANCHOR_FILE)).unwrap();
    l.retry_anchor().unwrap();
    assert!(!t.path().join(ANCHOR_FILE).exists());
}

const BATCH_KILL_CHILD_ENV: &str = "PBL_LEDGER_BATCH_KILL_CHILD_DIR";
const KILL_BATCH: u64 = 3;

/// Child half of the batch kill test: appends batches of `KILL_BATCH` events until it is SIGKILLed. No-op in a normal run.
#[test]
fn kill_child_batch_writer() {
    let Some(dir) = std::env::var_os(BATCH_KILL_CHILD_ENV) else {
        return;
    };
    let (mut l, _) = Ledger::open(Path::new(&dir)).unwrap();
    let payload = vec![b'x'; 4096];
    let batch = [NewEvent {
        kind: "CHECK",
        v: 1,
        payload: &payload,
    }; KILL_BATCH as usize];
    loop {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let seq = l.append_all(now, &batch).unwrap().last().unwrap().seq;
        println!("APPENDED {seq}");
    }
}

#[test]
fn sigkill_while_appending_batches_leaves_whole_batches_and_a_verifiable_chain() {
    use std::io::{BufRead, BufReader, Read};
    use std::process::{Command, Stdio};
    let t = Tmp::new();
    drop(Ledger::init(t.path(), T0, 1, b"{}").unwrap());
    let exe = std::env::current_exe().unwrap();
    for round in 0..16u64 {
        let mut child = KillOnDrop(
            Command::new(&exe)
                .args([
                    "--exact",
                    "tests::kill_child_batch_writer",
                    "--nocapture",
                    "--test-threads=1",
                ])
                .env(BATCH_KILL_CHILD_ENV, t.path())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap(),
        );
        let mut out = BufReader::new(child.0.stdout.take().unwrap());
        let want = 1 + (round * 5) % 7;
        let (mut seen, mut line) = (0, String::new());
        while seen < want {
            line.clear();
            if out.read_line(&mut line).unwrap() == 0 {
                panic!("child exited early in round {round}");
            }
            if line.contains("APPENDED ") {
                seen += 1;
            }
        }
        std::thread::sleep(std::time::Duration::from_micros((round * 397) % 3000));
        child.0.kill().unwrap();
        child.0.wait().unwrap();
        let mut rest = String::new();
        out.read_to_string(&mut rest).unwrap();
        let max_reported = rest
            .lines()
            .chain(std::iter::once(line.as_str()))
            .filter_map(|l| l.split("APPENDED ").nth(1)?.trim().parse::<u64>().ok())
            .max()
            .unwrap();
        let (l, rep) = Ledger::open(t.path())
            .unwrap_or_else(|e| panic!("round {round}: reopen failed: {e:?}"));
        l.verify()
            .unwrap_or_else(|e| panic!("round {round}: verify failed: {e:?}"));
        // GENESIS plus whole batches only: a torn batch would leave a tip between batch ends.
        assert_eq!(
            (rep.tip_seq - 1) % KILL_BATCH,
            0,
            "round {round}: tip {} is inside a batch",
            rep.tip_seq
        );
        assert!(
            rep.tip_seq == max_reported || rep.tip_seq == max_reported + KILL_BATCH,
            "round {round}: tip {} vs last reported {max_reported}",
            rep.tip_seq
        );
        assert!(
            rep.anchor_lag == 0 || rep.anchor_lag == KILL_BATCH,
            "round {round}: lag {}",
            rep.anchor_lag
        );
        drop(l);
    }
    let (mut l, _) = Ledger::open(t.path()).unwrap();
    let next = l.tip_time_ms() + 1;
    l.append_all(next, &batch3()).unwrap();
    l.verify().unwrap();
}

#[test]
fn proj_kind_seq_stays_synced_paginates_and_rebuilds_on_drop_or_corruption() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let e2 = l.append(T0 + 1, "HALT", 1, br#"{"a":1}"#).unwrap();
    let _e3 = l.append(T0 + 2, "CHECK", 1, b"{}").unwrap();
    let batch = l
        .append_all(
            T0 + 3,
            &[
                NewEvent {
                    kind: "HALT",
                    v: 1,
                    payload: br#"{"a":2}"#,
                },
                NewEvent {
                    kind: "CHECK",
                    v: 1,
                    payload: b"{}",
                },
                NewEvent {
                    kind: "HALT",
                    v: 1,
                    payload: br#"{"a":3}"#,
                },
            ],
        )
        .unwrap();
    let e4 = &batch[0];
    let e6 = &batch[2];

    assert_eq!(l.last_of_kind("HALT").unwrap().as_ref(), Some(e6));
    assert_eq!(l.last_of_kind("MISSING").unwrap(), None);
    assert_eq!(
        l.events_of_kind_before("HALT", u64::MAX, 2).unwrap(),
        vec![e6.clone(), e4.clone()]
    );
    assert_eq!(
        l.events_of_kind_before("HALT", e4.seq, 10).unwrap(),
        vec![e2.clone()]
    );
    assert_eq!(l.events_of_kind_before("HALT", e2.seq, 10).unwrap(), vec![]);
    // `events` schema and append-only triggers are untouched.
    l.verify().unwrap();

    // Corrupt `proj_kind_seq` by dropping rows and verify explicit rebuild restores it.
    l.with_projection(|tx| tx.execute("DELETE FROM proj_kind_seq WHERE kind = 'HALT'", []))
        .unwrap();
    assert_eq!(l.last_of_kind("HALT").unwrap(), None);
    l.rebuild_kind_projection().unwrap();
    assert_eq!(l.last_of_kind("HALT").unwrap().as_ref(), Some(e6));

    // Drop `proj_kind_seq` completely and verify `Ledger::open` auto-rebuilds it.
    l.with_projection(|tx| tx.execute_batch("DROP TABLE proj_kind_seq;"))
        .unwrap();
    drop(l);
    let (l2, rep) = Ledger::open(t.path()).unwrap();
    assert_eq!(rep.tip_seq, 6);
    assert_eq!(l2.last_of_kind("HALT").unwrap().as_ref(), Some(e6));
    assert_eq!(
        l2.events_of_kind_before("HALT", e6.seq, 10).unwrap(),
        vec![e4.clone(), e2.clone()]
    );
    drop(l2);

    // Verify `open_with` visits verified events in order and fails on anchor mismatch.
    let mut visited = Vec::new();
    let (l3, _) = Ledger::open_with(t.path(), |seq, _ms, kind, v, payload| {
        visited.push((seq, kind.to_string(), v, payload.to_vec()));
        Ok::<(), ()>(())
    })
    .unwrap();
    assert_eq!(visited.len(), 6);
    assert_eq!(visited[0].0, 1);
    assert_eq!(visited[0].1, GENESIS_KIND);
    assert_eq!(visited[5].0, 6);
    assert_eq!(visited[5].1, "HALT");
    drop(l3);
}

#[test]
fn a_start_never_reads_the_kind_projection_an_earlier_one_left() {
    let t = Tmp::new();
    let mut l = fresh(&t);
    let halt = l.append(T0 + 1, "HALT", 1, b"{}").unwrap();
    l.append(T0 + 2, "CHECK", 1, b"{}").unwrap();
    drop(l);
    // A table of the same size and tip, but wrong: counting its rows cannot tell.
    let c = rusqlite::Connection::open(Ledger::ledger_path(t.path())).unwrap();
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS proj_kind_seq(kind TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(kind, seq)) WITHOUT ROWID;
         DELETE FROM proj_kind_seq;
         INSERT INTO proj_kind_seq VALUES ('GENESIS', 1), ('CHECK', 2), ('HALT', 3);",
    )
    .unwrap();
    drop(c);
    let (l, _) = Ledger::open(t.path()).unwrap();
    assert_eq!(l.last_of_kind("HALT").unwrap(), Some(halt));
}
