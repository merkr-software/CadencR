//! SHAs already computed for files nobody wrote since. An agent at work
//! refreshes the diff every few seconds: only what it wrote is hashed again.
//!
//! Like Git's index, this trusts a file's size, dates and inode. It also shares
//! the limit of the index: changing how content is normalized outside the
//! working tree (`core.autocrlf`, `info/attributes`) shows on a file once it
//! is written. The `.gitattributes` of the working tree are watched.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::Metadata;
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use crate::error::AppError;
use crate::shared::file_stamp::Stamp;

use super::super::diff_side::is_missing;
use super::disk::{self, DiskShas};

/// A file written this recently can be written again without its dates moving
/// (some filesystems count in whole seconds), so its SHA is not remembered.
const SETTLED_AFTER: Duration = Duration::from_secs(2);
const MAX_WORKTREES: usize = 16;

/// A regular file as the listing saw it, before it is hashed.
#[derive(Debug, Clone)]
pub(super) struct StampedFile {
    pub(super) path: String,
    stamp: Stamp,
    settled: bool,
}

impl StampedFile {
    /// `now` is read before `metadata`.
    pub(super) fn new(path: String, metadata: &Metadata, now: SystemTime) -> Self {
        // Before 1970, or in the future: a clock not to be trusted.
        let settled = u64::try_from(metadata.ctime()).is_ok_and(|seconds| {
            let changed = SystemTime::UNIX_EPOCH + Duration::from_secs(seconds + 1);
            now.duration_since(changed)
                .is_ok_and(|age| age >= SETTLED_AFTER)
        });
        Self {
            path,
            stamp: Stamp::from(metadata),
            settled,
        }
    }
}

/// Every `.gitattributes` that decides what Git hashes of the listed files.
type Attributes = BTreeMap<PathBuf, Stamp>;

/// The settled files of one listing.
#[derive(Default)]
struct Known {
    shas: HashMap<String, (Stamp, String)>,
    attributes: Attributes,
}

/// By worktree, the most recently listed last.
struct Worktrees(Mutex<Vec<(PathBuf, Arc<Known>)>>);

static WORKTREES: Worktrees = Worktrees::new();

impl Worktrees {
    const fn new() -> Self {
        Self(Mutex::new(Vec::new()))
    }

    fn recall(&self, worktree_path: &Path) -> Option<Arc<Known>> {
        let worktrees = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let (_, known) = worktrees.iter().find(|(path, _)| path == worktree_path)?;
        Some(Arc::clone(known))
    }

    fn remember(&self, worktree_path: &Path, known: Known) {
        let mut worktrees = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        worktrees.retain(|(path, _)| path != worktree_path);
        if worktrees.len() >= MAX_WORKTREES {
            worktrees.remove(0);
        }
        worktrees.push((worktree_path.to_path_buf(), Arc::new(known)));
    }
}

/// The `.gitattributes` beside each of `files` and in every folder above it.
/// They need not be listed themselves: one that is committed, or was just
/// deleted, counts as much. Blocking.
fn attributes_of(worktree_path: &Path, files: &[StampedFile]) -> std::io::Result<Attributes> {
    let mut folders = BTreeSet::new();
    for file in files {
        for folder in Path::new(&file.path).ancestors().skip(1) {
            if !folders.insert(folder) {
                break; // Its own parents are there already.
            }
        }
    }
    let mut attributes = Attributes::new();
    for folder in folders {
        let path = worktree_path.join(folder).join(".gitattributes");
        match Stamp::of(&path) {
            Ok(Some(stamp)) => {
                attributes.insert(path, stamp);
            }
            Ok(None) => {}
            // Its folder became a file since the listing.
            Err(error) if is_missing(&error) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(attributes)
}

/// [`disk::hash_regular_files`], for the files written since they were last
/// hashed.
pub(super) async fn hash_regular_files(
    worktree_path: &Path,
    files: Vec<StampedFile>,
) -> Result<DiskShas, AppError> {
    hash_with(&WORKTREES, worktree_path, files).await
}

async fn hash_with(
    worktrees: &Worktrees,
    worktree_path: &Path,
    files: Vec<StampedFile>,
) -> Result<DiskShas, AppError> {
    let root = worktree_path.to_path_buf();
    let (files, attributes) = tokio::task::spawn_blocking(move || {
        let attributes = attributes_of(&root, &files).map_err(|error| {
            AppError::internal(format!("cannot inspect .gitattributes: {error}"))
        })?;
        Ok::<_, AppError>((files, attributes))
    })
    .await
    .map_err(|error| AppError::internal(error.to_string()))??;
    let before = worktrees
        .recall(worktree_path)
        .filter(|known| known.attributes == attributes)
        .unwrap_or_default();

    let mut all = DiskShas::default();
    let mut written = Vec::new();
    for file in &files {
        match before.shas.get(&file.path) {
            Some((stamp, sha)) if *stamp == file.stamp => {
                all.shas.push((file.path.clone(), sha.clone()));
            }
            _ => written.push(file.path.clone()),
        }
    }
    all.merge(disk::hash_regular_files(worktree_path, written).await?);

    let settled: HashMap<&str, Stamp> = files
        .iter()
        .filter(|file| file.settled)
        .map(|file| (file.path.as_str(), file.stamp))
        .collect();
    let shas = all
        .shas
        .iter()
        .filter_map(|(path, sha)| {
            let stamp = settled.get(path.as_str())?;
            Some((path.clone(), (*stamp, sha.clone())))
        })
        .collect();
    worktrees.remember(worktree_path, Known { shas, attributes });
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::git_cli::run_git;

    /// A repository, and what is known of its files.
    async fn repo() -> (tempfile::TempDir, Worktrees) {
        let dir = tempfile::tempdir().unwrap();
        run_git(&["init", "-q"], dir.path()).await.unwrap();
        (dir, Worktrees::new())
    }

    /// `name` as listed `age` after it was last written.
    fn listed(
        (repo, _): &(tempfile::TempDir, Worktrees),
        name: &str,
        age: Duration,
    ) -> StampedFile {
        let metadata = std::fs::symlink_metadata(repo.path().join(name)).unwrap();
        let written = SystemTime::UNIX_EPOCH + Duration::from_secs(metadata.ctime() as u64);
        StampedFile::new(name.to_string(), &metadata, written + age)
    }

    const LONG_AGO: Duration = Duration::from_secs(60);

    async fn hash(
        (repo, worktrees): &(tempfile::TempDir, Worktrees),
        files: &[StampedFile],
    ) -> DiskShas {
        hash_with(worktrees, repo.path(), files.to_vec())
            .await
            .unwrap()
    }

    /// A file written long ago is hashed once: its SHA comes back though the
    /// file is gone. One just written is read again.
    #[tokio::test]
    async fn only_settled_files_are_remembered() {
        let repo = repo().await;
        std::fs::write(repo.0.path().join("old.txt"), "old").unwrap();
        std::fs::write(repo.0.path().join("new.txt"), "new").unwrap();
        let files = [
            listed(&repo, "old.txt", LONG_AGO),
            listed(&repo, "new.txt", Duration::from_secs(1)),
        ];
        let first = hash(&repo, &files).await;
        assert_eq!(first.shas.len(), 2);

        std::fs::remove_file(repo.0.path().join("old.txt")).unwrap();
        std::fs::remove_file(repo.0.path().join("new.txt")).unwrap();
        let second = hash(&repo, &files).await;
        assert_eq!(second.shas.len(), 1);
        assert!(first.shas.contains(&second.shas[0]));
        assert_eq!(second.vanished, ["new.txt"]);
    }

    #[tokio::test]
    async fn a_file_written_since_is_hashed_again() {
        let repo = repo().await;
        let path = repo.0.path().join("a.txt");
        std::fs::write(&path, "one").unwrap();
        let before = hash(&repo, &[listed(&repo, "a.txt", LONG_AGO)]).await;
        // Same size, and its modification date set back: `ctime` still moved.
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&path, "two").unwrap();
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(modified).unwrap();
        let after = hash(&repo, &[listed(&repo, "a.txt", LONG_AGO)]).await;
        assert_ne!(before.shas, after.shas);
    }

    /// Git hashes the normalized content of a file it is told is text, whether
    /// or not what tells it is listed too.
    #[tokio::test]
    async fn attributes_that_come_or_go_hash_every_file_again() {
        let repo = repo().await;
        std::fs::create_dir(repo.0.path().join("docs")).unwrap();
        std::fs::write(repo.0.path().join("docs/a.txt"), "x\r\n").unwrap();
        let files = [listed(&repo, "docs/a.txt", LONG_AGO)];
        let raw = hash(&repo, &files).await.shas;

        for folder in ["docs", ""] {
            let attributes = repo.0.path().join(folder).join(".gitattributes");
            std::fs::write(&attributes, "*.txt text\n").unwrap();
            assert_ne!(hash(&repo, &files).await.shas, raw, "added in {folder:?}");
            std::fs::remove_file(&attributes).unwrap();
            assert_eq!(hash(&repo, &files).await.shas, raw, "gone from {folder:?}");
        }
    }

    #[test]
    fn the_worktrees_listed_longest_ago_are_forgotten() {
        let worktrees = Worktrees::new();
        let path = |index: usize| PathBuf::from(format!("/worktree/{index}"));
        for index in 0..MAX_WORKTREES {
            worktrees.remember(&path(index), Known::default());
        }
        worktrees.remember(&path(0), Known::default());
        worktrees.remember(&path(MAX_WORKTREES), Known::default());
        assert!(worktrees.recall(&path(0)).is_some());
        assert!(worktrees.recall(&path(1)).is_none());
    }
}
