//! `service.log` and its rotated predecessors in one private directory.
//!
//! Rotation is by size: when the next line would take `service.log` past
//! [`Retention::max_file_bytes`], it becomes `service.1.log`, the older files
//! shift up one number and the last one is replaced. Every line is written
//! straight to the file (no buffer, no fsync), so a process crash keeps
//! everything logged before it.

use std::fs::File;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::Context;

use crate::shared::secure_fs;

pub(super) const CURRENT: &str = "service.log";
/// Held for the process lifetime, so two services never rotate one file.
const LOCK: &str = "service.log.lock";
/// How often a line first checks that `service.log` still has a name, so a
/// file a cache cleaner deleted is replaced instead of written unseen.
const NAME_CHECK: Duration = Duration::from_secs(60);

/// How much of the log is kept: about `(previous_files + 1) × max_file_bytes`.
#[derive(Clone, Copy, Debug)]
pub(super) struct Retention {
    max_file_bytes: u64,
    previous_files: usize,
}

impl Retention {
    /// Both must be positive: rotation renames the current file away, so
    /// keeping no previous file would never shrink anything.
    pub(super) const fn new(max_file_bytes: u64, previous_files: usize) -> Self {
        assert!(max_file_bytes > 0 && previous_files > 0);
        Self {
            max_file_bytes,
            previous_files,
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub(super) enum FileError {
    /// Another service holds the directory's lock: at startup, or since a
    /// cleaner deleted the folder and that service recreated it.
    #[error("another Cadencr service is already writing its log in {}", .0.display())]
    InUse(PathBuf),
    #[error(transparent)]
    Failed(#[from] anyhow::Error),
}

pub(super) struct RotatingFile {
    dir: PathBuf,
    file: File,
    len: u64,
    retention: Retention,
    name_checked: Instant,
    name_check: Duration,
    lock: File,
}

impl RotatingFile {
    /// Create the directory (`0700`), take its lock, then open `service.log`
    /// (`0600`, appending to what an earlier run left).
    pub(super) fn open(dir: &Path, retention: Retention) -> Result<Self, FileError> {
        secure_fs::create_dir_owner_only(dir)?;
        let lock = take_lock(dir)?;
        let path = dir.join(CURRENT);
        let file = secure_fs::open_owner_only_append(&path)?;
        let len = file
            .metadata()
            .with_context(|| format!("read the size of {}", path.display()))?
            .len();
        Ok(Self {
            dir: dir.to_path_buf(),
            file,
            len,
            retention,
            name_checked: Instant::now(),
            name_check: NAME_CHECK,
            lock,
        })
    }

    pub(super) fn path(&self) -> PathBuf {
        self.dir.join(CURRENT)
    }

    /// Append one formatted line, rotating first when it would not fit. On
    /// error nothing is written: the caller stops using this file.
    pub(super) fn append(&mut self, line: &[u8]) -> Result<(), FileError> {
        if self.name_checked.elapsed() >= self.name_check {
            self.name_checked = Instant::now();
            self.restore_names()?;
        }
        if self.len > 0
            && self.len.saturating_add(line.len() as u64) > self.retention.max_file_bytes
        {
            self.rotate()?;
        }
        self.file
            .write_all(line)
            .with_context(|| format!("write {}", self.path().display()))?;
        self.len = self.len.saturating_add(line.len() as u64);
        Ok(())
    }

    /// After a successful rotation `self.file` still names the renamed file,
    /// `service.1.log`: a failed reopen must stop the log, not keep it there.
    fn rotate(&mut self) -> Result<(), FileError> {
        // The folder may be gone since the last check: bring it and the lock
        // back first. Another service may own it now, and its files are not
        // this one's to shift.
        self.restore_lock()?;
        for number in (1..=self.retention.previous_files).rev() {
            let from = match number {
                1 => self.path(),
                _ => self.previous(number - 1),
            };
            rename_if_present(&from, &self.previous(number))?;
        }
        self.file = secure_fs::open_owner_only_append(&self.path())
            .context("reopen the service log after rotating it")?;
        self.len = 0;
        Ok(())
    }

    fn previous(&self, number: usize) -> PathBuf {
        self.dir.join(format!("service.{number}.log"))
    }

    /// At most once per [`NAME_CHECK`]: a cache cleaner may delete
    /// `service.log`, its lock or the whole folder. What is gone comes back,
    /// the lock first: a service started since may hold a new one, and then
    /// this one stops rather than share the file.
    fn restore_names(&mut self) -> Result<(), FileError> {
        self.restore_lock()?;
        if is_unnamed(&self.file, "the service log")? {
            secure_fs::create_dir_owner_only(&self.dir)?;
            self.file = secure_fs::open_owner_only_append(&self.path())
                .context("reopen the deleted service log")?;
            self.len = self
                .file
                .metadata()
                .context("read the size of the reopened service log")?
                .len();
        }
        Ok(())
    }

    fn restore_lock(&mut self) -> Result<(), FileError> {
        if !is_unnamed(&self.lock, "the service log's lock")? {
            return Ok(());
        }
        secure_fs::create_dir_owner_only(&self.dir)?;
        self.lock = take_lock(&self.dir)?;
        Ok(())
    }
}

fn take_lock(dir: &Path) -> Result<File, FileError> {
    let path = dir.join(LOCK);
    secure_fs::try_lock_owner_only(&path)
        .with_context(|| format!("lock {}", path.display()))?
        .ok_or_else(|| FileError::InUse(dir.to_path_buf()))
}

/// Whether `file` lost its last name (deleted while open).
#[cfg(unix)]
fn is_unnamed(file: &File, what: &str) -> anyhow::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    Ok(file
        .metadata()
        .with_context(|| format!("check that {what} still exists"))?
        .nlink()
        == 0)
}

#[cfg(not(unix))]
fn is_unnamed(_: &File, _: &str) -> anyhow::Result<bool> {
    // Windows refuses to delete a file another process holds open.
    Ok(false)
}

/// `rename` replaces the destination, which drops the oldest file. A missing
/// source only means fewer files were kept so far.
fn rename_if_present(from: &Path, to: &Path) -> anyhow::Result<()> {
    match std::fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => {
            Err(error).with_context(|| format!("rotate {} to {}", from.display(), to.display()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(dir: &Path, name: &str) -> String {
        std::fs::read_to_string(dir.join(name)).unwrap()
    }

    fn open(dir: &Path, retention: Retention) -> RotatingFile {
        RotatingFile::open(dir, retention)
            .map_err(anyhow::Error::from)
            .unwrap()
    }

    #[test]
    fn rotation_keeps_the_newest_lines_within_the_retention() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("logs");
        let mut log = open(&dir, Retention::new(10, 2));
        for line in [
            "aaaa\n", "bbbb\n", "cccc\n", "dddd\n", "eeee\n", "ffff\n", "gggg\n",
        ] {
            log.append(line.as_bytes()).unwrap();
        }

        assert_eq!(read(&dir, "service.log"), "gggg\n");
        assert_eq!(read(&dir, "service.1.log"), "eeee\nffff\n");
        assert_eq!(read(&dir, "service.2.log"), "cccc\ndddd\n");
        assert!(!dir.join("service.3.log").exists());
    }

    #[test]
    fn a_new_run_appends_and_counts_what_the_last_one_left() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("logs");
        let retention = Retention::new(10, 1);
        open(&dir, retention).append(b"first\n").unwrap();

        let mut next = open(&dir, retention);
        next.append(b"next\n").unwrap();
        assert_eq!(read(&dir, "service.log"), "next\n");
        assert_eq!(read(&dir, "service.1.log"), "first\n");
    }

    #[test]
    fn a_line_larger_than_a_file_is_still_written() {
        let root = tempfile::tempdir().unwrap();
        let mut log = open(root.path(), Retention::new(4, 1));
        log.append(b"longer than four\n").unwrap();
        assert_eq!(read(root.path(), "service.log"), "longer than four\n");
    }

    #[test]
    fn a_second_writer_is_refused_while_the_first_holds_the_directory() {
        let root = tempfile::tempdir().unwrap();
        let retention = Retention::new(1024, 1);
        let first = open(root.path(), retention);
        let refused = RotatingFile::open(root.path(), retention).err();
        assert!(matches!(refused, Some(FileError::InUse(_))), "{refused:?}");
        drop(first);
        secure_fs::retake_lock(|| RotatingFile::open(root.path(), retention));
    }

    #[cfg(unix)]
    #[test]
    fn the_directory_and_every_file_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("logs");
        std::fs::create_dir(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut log = open(&dir, Retention::new(4, 1));
        log.append(b"one\n").unwrap();
        log.append(b"two\n").unwrap();

        assert_eq!(mode(&dir), 0o700);
        for name in ["service.log", "service.1.log", "service.log.lock"] {
            assert_eq!(mode(&dir.join(name)), 0o600, "{name}");
        }
    }

    #[test]
    fn a_failed_rotation_writes_nothing() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("logs");
        let mut log = open(&dir, Retention::new(4, 1));
        log.append(b"one\n").unwrap();
        // A non-empty directory where the rotated file goes: no rename, even as root.
        std::fs::create_dir_all(dir.join("service.1.log").join("taken")).unwrap();

        let error = log.append(b"two\n").unwrap_err();
        assert!(format!("{error:#}").contains("rotate"), "{error:#}");
        assert_eq!(read(&dir, "service.log"), "one\n");
    }

    #[cfg(unix)]
    #[test]
    fn a_deleted_file_is_replaced_at_the_next_check() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("logs");
        let mut log = open(&dir, Retention::new(1024, 1));
        log.append(b"before\n").unwrap();
        std::fs::remove_dir_all(&dir).unwrap();

        // Between checks the line goes to the deleted file, unseen.
        log.append(b"unseen\n").unwrap();
        assert!(!dir.exists());
        log.name_check = Duration::ZERO;
        log.append(b"after\n").unwrap();
        assert_eq!(read(&dir, "service.log"), "after\n");
    }

    #[cfg(unix)]
    #[test]
    fn a_deleted_folder_comes_back_with_its_lock() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("logs");
        let mut log = open(&dir, Retention::new(1024, 1));
        log.name_check = Duration::ZERO;
        std::fs::remove_dir_all(&dir).unwrap();

        log.append(b"after\n").unwrap();
        assert_eq!(read(&dir, "service.log"), "after\n");
        assert!(matches!(
            RotatingFile::open(&dir, Retention::new(1024, 1)),
            Err(FileError::InUse(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn a_service_that_took_the_deleted_folder_keeps_it_alone() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("logs");
        let mut first = open(&dir, Retention::new(1024, 1));
        std::fs::remove_dir_all(&dir).unwrap();
        let mut second = open(&dir, Retention::new(1024, 1));

        first.name_check = Duration::ZERO;
        assert!(matches!(first.append(b"first\n"), Err(FileError::InUse(_))));
        second.append(b"second\n").unwrap();
        assert_eq!(read(&dir, "service.log"), "second\n");
    }

    #[cfg(unix)]
    #[test]
    fn a_rotation_due_after_the_folder_was_deleted_recreates_it() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("logs");
        let mut log = open(&dir, Retention::new(4, 1));
        log.append(b"one\n").unwrap();
        std::fs::remove_dir_all(&dir).unwrap();

        // Long before the next name check: the rotation itself restores the folder.
        log.append(b"two\n").unwrap();
        assert_eq!(read(&dir, "service.log"), "two\n");
        assert!(matches!(
            RotatingFile::open(&dir, Retention::new(4, 1)),
            Err(FileError::InUse(_))
        ));
    }

    #[test]
    fn a_path_that_is_not_a_directory_is_an_error() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("not-a-dir");
        std::fs::write(&file, b"").unwrap();
        assert!(matches!(
            RotatingFile::open(&file, Retention::new(1024, 1)),
            Err(FileError::Failed(_))
        ));
    }
}
