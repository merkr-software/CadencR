//! A folder of regenerable files kept within a size budget.
//!
//! Writes are atomic but never synced: a copy a crash loses is only made again.

use std::io;
use std::path::Path;
use std::time::{Duration, SystemTime};

/// A temporary file this old was left by an interrupted write.
const STALE_TEMPORARY: Duration = Duration::from_secs(60 * 60);

/// Write `bytes` at `path`, readable by its owner only, then remove the least
/// recently modified files of its folder until the folder fits `budget`.
pub fn store(path: &Path, bytes: &[u8], budget: u64) -> io::Result<()> {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::other("a cached file needs a folder and a name"));
    };
    std::fs::create_dir_all(dir)?;
    let temporary = dir.join(format!(
        ".{}.{}.tmp",
        name.to_string_lossy(),
        uuid::Uuid::new_v4()
    ));
    if let Err(error) =
        write_new(&temporary, bytes).and_then(|()| std::fs::rename(&temporary, path))
    {
        super::discard::cleanup(
            std::fs::remove_file(&temporary),
            "remove a temporary cached file",
        );
        return Err(error);
    }
    evict(dir, path, budget)
}

/// Remove `path`; one another request removed meanwhile is no failure.
pub fn remove(path: &Path) -> io::Result<()> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    options.open(path)?.write_all(bytes)
}

/// Remove the least recently modified files until `dir` fits `budget`, never
/// `keep` (the file just stored), and any temporary file an interrupted write
/// left behind.
fn evict(dir: &Path, keep: &Path, budget: u64) -> io::Result<()> {
    let now = SystemTime::now();
    let mut files = Vec::new();
    let mut total = 0u64;
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        // Another request may evict the same file meanwhile.
        let metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        if !metadata.is_file() {
            continue;
        }
        let modified = metadata.modified()?;
        if entry.file_name().to_string_lossy().starts_with('.') {
            if now
                .duration_since(modified)
                .is_ok_and(|age| age > STALE_TEMPORARY)
            {
                remove(&path)?;
            }
            continue;
        }
        total = total.saturating_add(metadata.len());
        files.push((modified, path, metadata.len()));
    }
    files.sort();
    for (_, path, len) in files {
        if total <= budget {
            break;
        }
        if path != keep {
            remove(&path)?;
            total = total.saturating_sub(len);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stored_file_replaces_the_previous_one_and_stays_private() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("cache").join("a");
        store(&path, b"one", 100).unwrap();
        store(&path, b"two", 100).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"two");
        assert_eq!(
            std::fs::read_dir(path.parent().unwrap()).unwrap().count(),
            1
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn eviction_drops_the_least_recently_modified_beyond_the_budget() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let now = SystemTime::now();
        let file = |name: &str, len: usize, age_secs: u64| {
            let path = dir.join(name);
            std::fs::write(&path, vec![0; len]).unwrap();
            std::fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(now - Duration::from_secs(age_secs))
                .unwrap();
            path
        };
        let oldest = file("a.png", 40, 300);
        let older = file("b.png", 40, 200);
        let recent = file("c.png", 40, 100);
        let kept = file("d.png", 40, 400);
        let fresh_temporary = file(".e.png.1.tmp", 1000, 10);
        let stale_temporary = file(".f.png.2.tmp", 1000, 7200);
        evict(dir, &kept, 100).unwrap();
        assert!(!oldest.exists() && !older.exists());
        assert!(
            recent.exists() && kept.exists(),
            "the stored file always stays"
        );
        assert!(
            fresh_temporary.exists(),
            "a write in progress is left alone"
        );
        assert!(!stale_temporary.exists());
        evict(dir, &kept, 1000).unwrap();
        assert!(recent.exists(), "within budget nothing goes");
    }
}
