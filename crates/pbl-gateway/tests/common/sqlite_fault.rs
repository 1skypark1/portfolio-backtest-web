//! Makes the commit of a chosen event go wrong inside SQLite, with everything above it as it is. The faults belong to the thread that
//! arms them, so tests can run side by side. A test file takes it in with `#[path]`, as it needs `rusqlite` and `unsafe`.
#![allow(dead_code)]

use rusqlite::ffi;
use std::cell::{Cell, RefCell};
use std::ffi::{c_char, c_int, c_void};
use std::sync::Once;

pub enum Fault {
    /// The write of the marked page fails and nothing of it reaches the file: the ledger refuses the transaction.
    Refused,
    /// The last write of the transaction reaches the file and reports a failure. SQLite rolls back, but a start after a kill
    /// reads the whole transaction from the WAL.
    FrameLeft,
    /// The transaction is committed and `COMMIT` reports a failure all the same.
    Landed,
    /// Like `Landed`, and the read that follows fails too: the writer cannot tell where the ledger ends.
    LandedUnread,
    /// Like `Landed`, and the next transaction with this text on one of its pages is refused.
    LandedThenRefused(&'static str),
    /// Nothing fails. The call is made when the whole transaction is in the file and the commit has not returned.
    Meanwhile(Box<dyn Fn()>),
}

thread_local! {
    static ARMED: RefCell<Option<Fault>> = const { RefCell::new(None) };
    /// The text that names the transaction to go wrong.
    static MARK: Cell<&'static str> = const { Cell::new("") };
    /// The transaction being written has the mark.
    static HAS_MARK: Cell<bool> = const { Cell::new(false) };
    /// The frame whose header was just written ends the transaction.
    static LAST_FRAME: Cell<bool> = const { Cell::new(false) };
    static REFUSE_A_READ: Cell<bool> = const { Cell::new(false) };
    static REFUSE_ALL: Cell<bool> = const { Cell::new(false) };
}

type Write = unsafe extern "C" fn(c_int, *const c_void, usize) -> isize;
type PWrite = unsafe extern "C" fn(c_int, *const c_void, usize, i64) -> isize;

unsafe extern "C" {
    #[link_name = "write"]
    fn os_write(fd: c_int, buf: *const c_void, n: usize) -> isize;
    #[link_name = "pwrite"]
    fn os_pwrite(fd: c_int, buf: *const c_void, n: usize, at: i64) -> isize;
}

fn has_mark(bytes: &[u8]) -> bool {
    let mark = MARK.get().as_bytes();
    !mark.is_empty() && bytes.windows(mark.len()).any(|w| w == mark)
}

/// Called before each write that SQLite makes. True when it is not to be made and to be reported as failed.
fn refused(bytes: &[u8]) -> bool {
    if REFUSE_ALL.get() {
        return true;
    }
    ARMED.with_borrow_mut(|f| {
        let hit = matches!(f, Some(Fault::Refused)) && has_mark(bytes);
        if hit {
            *f = None;
        }
        hit
    })
}

/// Called after each write that SQLite made. True when it is to be reported as failed.
fn written(bytes: &[u8]) -> bool {
    if ARMED.with_borrow(|f| f.is_none()) {
        return false;
    }
    // a WAL frame is a header of 24 bytes, whose second word is not 0 on the last frame of a transaction, and then the page
    if bytes.len() == 24 {
        LAST_FRAME.set(bytes[4..8] != [0; 4]);
        return false;
    }
    if has_mark(bytes) {
        HAS_MARK.set(true);
    }
    if !(LAST_FRAME.take() && HAS_MARK.get()) {
        return false;
    }
    ARMED.with_borrow_mut(|f| match f {
        Some(Fault::FrameLeft) => {
            *f = None;
            true
        }
        Some(Fault::Meanwhile(call)) => {
            call();
            *f = None;
            false
        }
        _ => false,
    })
}

unsafe extern "C" fn write(fd: c_int, buf: *const c_void, n: usize) -> isize {
    let bytes = unsafe { std::slice::from_raw_parts(buf.cast::<u8>(), n) };
    if refused(bytes) {
        return 0;
    }
    let done = unsafe { os_write(fd, buf, n) };
    if written(bytes) { 0 } else { done }
}

unsafe extern "C" fn pwrite(fd: c_int, buf: *const c_void, n: usize, at: i64) -> isize {
    let bytes = unsafe { std::slice::from_raw_parts(buf.cast::<u8>(), n) };
    if refused(bytes) {
        return 0;
    }
    let done = unsafe { os_pwrite(fd, buf, n, at) };
    if written(bytes) { 0 } else { done }
}

unsafe extern "C" fn after_commit(
    _: *mut c_void,
    _: *mut ffi::sqlite3,
    _: *const c_char,
    _: c_int,
) -> c_int {
    if !HAS_MARK.get() {
        return ffi::SQLITE_OK;
    }
    ARMED.with_borrow_mut(|f| match f {
        Some(Fault::Landed | Fault::LandedUnread) => {
            REFUSE_A_READ.set(matches!(f, Some(Fault::LandedUnread)));
            *f = None;
            ffi::SQLITE_IOERR
        }
        Some(Fault::LandedThenRefused(next)) => {
            MARK.set(next);
            *f = Some(Fault::Refused);
            ffi::SQLITE_IOERR
        }
        _ => ffi::SQLITE_OK,
    })
}

/// SQLite sets its own WAL hook after the extensions are loaded, so ours goes in with the first commit.
unsafe extern "C" fn before_commit(db: *mut c_void) -> c_int {
    unsafe { ffi::sqlite3_wal_hook(db.cast(), Some(after_commit), std::ptr::null_mut()) };
    0
}

unsafe extern "C" fn authorize(
    _: *mut c_void,
    action: c_int,
    _: *const c_char,
    _: *const c_char,
    _: *const c_char,
    _: *const c_char,
) -> c_int {
    if action == ffi::SQLITE_SELECT && REFUSE_A_READ.take() {
        ffi::SQLITE_DENY
    } else {
        ffi::SQLITE_OK
    }
}

unsafe extern "C" fn each_connection(
    db: *mut ffi::sqlite3,
    _: *mut *mut c_char,
    _: *const ffi::sqlite3_api_routines,
) -> c_int {
    unsafe {
        ffi::sqlite3_commit_hook(db, Some(before_commit), db.cast());
        ffi::sqlite3_set_authorizer(db, Some(authorize), std::ptr::null_mut());
    }
    ffi::SQLITE_OK
}

/// Before the first ledger is opened.
pub fn install() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| unsafe {
        assert_eq!(
            ffi::sqlite3_auto_extension(Some(each_connection)),
            ffi::SQLITE_OK
        );
        let vfs = ffi::sqlite3_vfs_find(std::ptr::null());
        let set = (*vfs).xSetSystemCall.unwrap();
        let calls = [
            (
                c"write",
                std::mem::transmute::<Write, unsafe extern "C" fn()>(write),
            ),
            (
                c"pwrite",
                std::mem::transmute::<PWrite, unsafe extern "C" fn()>(pwrite),
            ),
        ];
        for (name, call) in calls {
            assert_eq!(set(vfs, name.as_ptr(), Some(call)), ffi::SQLITE_OK);
        }
    });
}

/// Runs `f` with `fault` for the first transaction with `mark` in it that this thread writes (an event kind, or a text of a
/// payload). Panics when there was none.
pub fn with<T>(mark: &'static str, fault: Fault, f: impl FnOnce() -> T) -> T {
    MARK.set(mark);
    HAS_MARK.set(false);
    ARMED.set(Some(fault));
    let out = f();
    assert!(ARMED.take().is_none(), "no {mark} was written");
    out
}

/// Runs `f` while every write that this thread makes to a database fails, as on a full disk: the ledger refuses all of them.
pub fn refusing_all<T>(f: impl FnOnce() -> T) -> T {
    REFUSE_ALL.set(true);
    let out = f();
    REFUSE_ALL.set(false);
    out
}

/// Runs `f`, and from the transaction with `mark` in it on, which is recorded, every write fails: the disk had room for that one.
pub fn refusing_after<T>(mark: &'static str, f: impl FnOnce() -> T) -> T {
    let full = Fault::Meanwhile(Box::new(|| REFUSE_ALL.set(true)));
    let out = with(mark, full, f);
    REFUSE_ALL.set(false);
    out
}
