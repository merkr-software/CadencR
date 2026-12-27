//! The writer behind the file layer. Lines wait in a small buffer until
//! startup knows where the file goes, then go straight into it. The file is
//! either written or off for the rest of the run: the first failure turns it
//! off, is reported once on stderr (outside the lock) and shows in Settings.
//! Nothing reaches `tracing`, the console or the service.

use std::cell::Cell;
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use super::rotating::{FileError, RotatingFile};
use super::status::{ServiceLogOffReason, ServiceLogStatus};
use crate::shared::discard;

/// Far more than startup logs before the data roots are pinned.
const WAITING_LIMIT: usize = 64 * 1024;
const OVERFLOW_NOTE: &[u8] =
    b"(earlier startup lines did not fit in the service log's buffer; the console has them)\n";

pub(super) struct ServiceLog {
    state: Mutex<State>,
    /// False once the file is off for good, so the layer stops formatting.
    accepting: AtomicBool,
}

enum State {
    /// Lines logged before the file's location was known.
    Waiting {
        lines: Vec<u8>,
        overflowed: bool,
    },
    Writing(RotatingFile),
    Off(ServiceLogOffReason),
}

thread_local! {
    /// Set while this thread holds the state: a line logged or a panic raised
    /// from inside a write must not wait for a lock its own thread holds.
    static HOLDING: Cell<bool> = const { Cell::new(false) };
}

struct Holding;

impl Holding {
    fn start() -> Self {
        HOLDING.set(true);
        Self
    }
}

impl Drop for Holding {
    fn drop(&mut self) {
        HOLDING.set(false);
    }
}

impl ServiceLog {
    pub(super) const fn new() -> Self {
        Self {
            state: Mutex::new(State::Waiting {
                lines: Vec::new(),
                overflowed: false,
            }),
            accepting: AtomicBool::new(true),
        }
    }

    pub(super) fn accepting(&self) -> bool {
        self.accepting.load(Ordering::Relaxed)
    }

    pub(super) fn status(&self) -> ServiceLogStatus {
        match &*self.lock() {
            State::Waiting { .. } => ServiceLogStatus::Off {
                reason: ServiceLogOffReason::Starting,
            },
            State::Writing(file) => ServiceLogStatus::Active {
                path: file.path().display().to_string(),
            },
            State::Off(reason) => ServiceLogStatus::Off { reason: *reason },
        }
    }

    /// Write the waiting lines into `file`, then keep writing there. An error
    /// means this run keeps no file (the state says why).
    pub(super) fn attach(&self, file: RotatingFile) -> anyhow::Result<PathBuf> {
        let path = file.path();
        let failure = {
            let mut state = self.lock();
            let _holding = Holding::start();
            let (lines, overflowed) = match &mut *state {
                State::Waiting { lines, overflowed } => (std::mem::take(lines), *overflowed),
                State::Writing(_) | State::Off(_) => {
                    anyhow::bail!("the service log was already opened")
                }
            };
            *state = State::Writing(file);
            let mut failure = self.append(&mut state, &lines);
            if overflowed && failure.is_none() {
                failure = self.append(&mut state, OVERFLOW_NOTE);
            }
            failure
        };
        match failure {
            None => Ok(path),
            Some(error) => Err(error),
        }
    }

    /// No file this run, for `reason`; lines logged until now are dropped
    /// (the console printed them).
    pub(super) fn turn_off(&self, reason: ServiceLogOffReason) {
        let mut state = self.lock();
        self.stop(&mut state, reason);
    }

    /// Close the file and release its lock: the service is stopping and a
    /// successor may want them. Later lines stay on the console.
    pub(super) fn close(&self) {
        let mut state = self.lock();
        self.stop(&mut state, ServiceLogOffReason::Stopped);
    }

    /// Append a line written outside `tracing` (a panic report). Skipped when
    /// this thread panicked while writing: it already holds the file.
    pub(super) fn record(&self, line: &str) {
        if HOLDING.get() {
            return;
        }
        let failure = {
            let mut state = self.lock();
            let _holding = Holding::start();
            self.append(&mut state, line.as_bytes())
        };
        report(failure);
    }

    /// On failure the file turns off for the run; the error is returned for
    /// the caller to report once the state is released.
    fn append(&self, state: &mut State, line: &[u8]) -> Option<anyhow::Error> {
        let State::Writing(file) = state else {
            return None;
        };
        let error = file.append(line).err()?;
        let reason = match &error {
            FileError::InUse(_) => ServiceLogOffReason::InUse,
            FileError::Failed(_) => ServiceLogOffReason::WriteFailed,
        };
        let error = anyhow::Error::from(error).context(format!(
            "Cadencr stopped writing its service log {} for this run",
            file.path().display()
        ));
        self.stop(state, reason);
        Some(error)
    }

    fn stop(&self, state: &mut State, reason: ServiceLogOffReason) {
        *state = State::Off(reason);
        self.accepting.store(false, Ordering::Relaxed);
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        // A panic mid-write leaves complete state behind: at worst one partial line.
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn report(failure: Option<anyhow::Error>) {
    if let Some(error) = failure {
        discard::stderr_notice(format_args!("{error:#}; the console keeps every line"));
    }
}

/// Never fails: a line the file cannot take turns it off (reported once), and
/// the console has the line, so `tracing` has nothing to retry or print.
impl io::Write for &ServiceLog {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if HOLDING.get() {
            // Logged from inside a write (a rotation, say): dropped, or the
            // lock this thread holds would deadlock.
            return Ok(buf.len());
        }
        let failure = {
            let mut state = self.lock();
            let _holding = Holding::start();
            match &mut *state {
                State::Waiting { lines, overflowed } => {
                    if lines.len() + buf.len() <= WAITING_LIMIT {
                        lines.extend_from_slice(buf);
                    } else {
                        *overflowed = true;
                    }
                    None
                }
                State::Writing(_) => self.append(&mut state, buf),
                State::Off(_) => None,
            }
        };
        report(failure);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        // Every line is already written straight to the file.
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write as _;
    use std::path::Path;

    use super::super::rotating::Retention;
    use super::*;

    const RETENTION: Retention = Retention::new(1024 * 1024, 1);

    fn open_in(log: &ServiceLog, dir: &Path) -> anyhow::Result<PathBuf> {
        log.attach(RotatingFile::open(dir, RETENTION)?)
    }

    fn off(reason: ServiceLogOffReason) -> ServiceLogStatus {
        ServiceLogStatus::Off { reason }
    }

    #[test]
    fn lines_logged_before_the_file_opens_come_first() {
        let root = tempfile::tempdir().unwrap();
        let log = ServiceLog::new();
        (&log).write_all(b"early\n").unwrap();
        assert_eq!(log.status(), off(ServiceLogOffReason::Starting));
        let path = open_in(&log, root.path()).unwrap();
        (&log).write_all(b"late\n").unwrap();
        log.record("recorded\n");

        assert_eq!(path, root.path().join("service.log"));
        assert_eq!(
            log.status(),
            ServiceLogStatus::Active {
                path: path.display().to_string()
            }
        );
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "early\nlate\nrecorded\n"
        );
    }

    #[test]
    fn a_full_buffer_leaves_a_note_instead_of_growing() {
        let root = tempfile::tempdir().unwrap();
        let log = ServiceLog::new();
        let line = [b'x'; 1024];
        for _ in 0..(WAITING_LIMIT / line.len() + 2) {
            (&log).write_all(&line).unwrap();
        }
        let path = open_in(&log, root.path()).unwrap();

        let written = std::fs::read(path).unwrap();
        assert_eq!(written.len(), WAITING_LIMIT + OVERFLOW_NOTE.len());
        assert!(written.ends_with(OVERFLOW_NOTE));
    }

    #[test]
    fn a_log_that_could_not_open_is_off_and_logging_goes_on() {
        let log = ServiceLog::new();
        (&log).write_all(b"early\n").unwrap();
        log.turn_off(ServiceLogOffReason::InUse);

        assert_eq!((&log).write(b"after\n").unwrap(), 6);
        log.record("panic\n");
        assert_eq!(log.status(), off(ServiceLogOffReason::InUse));
        assert!(!log.accepting());
    }

    #[test]
    fn a_failed_write_turns_the_file_off_for_the_run() {
        let root = tempfile::tempdir().unwrap();
        let log = ServiceLog::new();
        let file = RotatingFile::open(root.path(), Retention::new(4, 1)).unwrap();
        log.attach(file).unwrap();
        (&log).write_all(b"one\n").unwrap();
        // Rotation cannot rename onto a non-empty directory.
        std::fs::create_dir_all(root.path().join("service.1.log").join("taken")).unwrap();

        assert_eq!((&log).write(b"two\n").unwrap(), 4);
        assert_eq!(log.status(), off(ServiceLogOffReason::WriteFailed));
        assert!(!log.accepting());
        (&log).write_all(b"three\n").unwrap();
        assert_eq!(
            std::fs::read_to_string(root.path().join("service.log")).unwrap(),
            "one\n"
        );
    }

    #[test]
    fn closing_releases_the_folder_for_a_successor() {
        let root = tempfile::tempdir().unwrap();
        let log = ServiceLog::new();
        open_in(&log, root.path()).unwrap();
        log.close();
        assert_eq!(log.status(), off(ServiceLogOffReason::Stopped));
        assert!(!log.accepting());
        let successor = ServiceLog::new();
        assert!(open_in(&successor, root.path()).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn losing_the_folder_to_another_service_turns_the_file_off_as_in_use() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("logs");
        let log = ServiceLog::new();
        let file = RotatingFile::open(&dir, Retention::new(4, 1)).unwrap();
        log.attach(file).unwrap();
        (&log).write_all(b"one\n").unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        let mut other = RotatingFile::open(&dir, Retention::new(4, 1)).unwrap();
        other.append(b"its\n").unwrap();

        // The next line is due a rotation, which finds the folder taken and
        // leaves the other service's files where they are.
        (&log).write_all(b"two\n").unwrap();
        assert_eq!(log.status(), off(ServiceLogOffReason::InUse));
        assert_eq!(
            std::fs::read_to_string(dir.join("service.log")).unwrap(),
            "its\n"
        );
        assert!(!dir.join("service.1.log").exists());
    }

    #[test]
    fn writing_from_inside_a_write_neither_waits_nor_writes() {
        let root = tempfile::tempdir().unwrap();
        let log = ServiceLog::new();
        let path = open_in(&log, root.path()).unwrap();
        {
            // What a `tracing` call or a panic during a rotation would meet.
            let _state = log.lock();
            let _holding = Holding::start();
            assert_eq!((&log).write(b"nested\n").unwrap(), 7);
            log.record("nested panic\n");
        }
        (&log).write_all(b"after\n").unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "after\n");
    }

    #[test]
    fn the_file_opens_once() {
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let log = ServiceLog::new();
        open_in(&log, root.path()).unwrap();
        assert!(open_in(&log, other.path()).is_err());
        (&log).write_all(b"still written\n").unwrap();
        assert_eq!(
            std::fs::read_to_string(root.path().join("service.log")).unwrap(),
            "still written\n"
        );
    }
}
