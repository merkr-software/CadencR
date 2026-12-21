//! Untracked folders too large to handle file by file. A folder of generated
//! data nobody ignored (exports, caches, a virtualenv) can hold hundreds of
//! thousands of files; one row each froze the Git tab until the renderer ran
//! out of memory. Past a threshold the largest such folders become one row, as
//! `git status` shows them by default.
//!
//! This does not bound every listing: files beside a tracked one have no
//! untracked folder to stand for them, and stay listed however many they are.

use std::cmp::Reverse;
use std::path::Path;

use crate::error::AppError;
use crate::shared::git_cli::{run_git_background, run_git_safe_background};
use crate::shared::git_z;

/// Untracked rows listed before folders start to fold.
const MAX_LISTED_UNTRACKED: usize = 2_000;

#[derive(Debug, PartialEq, Eq)]
pub(super) struct FoldedFolder {
    /// As Git names it: relative to the listing's directory, ending with `/`.
    pub(super) path: String,
    pub(super) files: usize,
}

/// The folders that stand for their files, in path order. None contains another.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct FoldedFolders(Vec<FoldedFolder>);

impl FoldedFolders {
    pub(super) fn iter(&self) -> impl Iterator<Item = &FoldedFolder> {
        self.0.iter()
    }

    /// Whether one of the folders stands for the untracked file `path`.
    pub(super) fn cover(&self, path: &str) -> bool {
        // The only folder that can hold it is the one sorted just before it.
        let next = self
            .0
            .partition_point(|folder| folder.path.as_str() <= path);
        next > 0 && path.starts_with(&self.0[next - 1].path)
    }
}

/// Pick the largest entirely untracked folders of `untracked` (every untracked
/// file under `root`) until it takes at most [`MAX_LISTED_UNTRACKED`] rows, or
/// no such folder is left.
pub(super) async fn fold_large_untracked_folders(
    root: &Path,
    untracked: Vec<&str>,
) -> Result<FoldedFolders, AppError> {
    if untracked.len() <= MAX_LISTED_UNTRACKED {
        return Ok(FoldedFolders::default());
    }
    // Git itself says which folders hold nothing tracked.
    let listing = run_git_background(
        &[
            "ls-files",
            "--others",
            "--exclude-standard",
            "--directory",
            "--no-empty-directory",
            "-z",
        ],
        root,
    )
    .await?;
    let mut folders = git_z::paths(&listing);
    folders.retain(|path| path.ends_with('/'));
    Ok(fold(untracked, folders, MAX_LISTED_UNTRACKED))
}

fn fold(mut files: Vec<&str>, mut folders: Vec<String>, max_rows: usize) -> FoldedFolders {
    // Sorted, the files of one folder are contiguous.
    files.sort_unstable();
    folders.sort_unstable();
    // Two names that are not UTF-8 can decode to the same one.
    folders.dedup();
    let mut folders: Vec<_> = folders
        .into_iter()
        .map(|path| {
            let start = files.partition_point(|file| *file < path.as_str());
            let count = files[start..].partition_point(|file| file.starts_with(&path));
            FoldedFolder { path, files: count }
        })
        .collect();
    folders.sort_by_key(|folder| Reverse(folder.files));

    let mut rows = files.len();
    // A folder of one file is no shorter as a folder row.
    let mut folded: Vec<_> = folders
        .into_iter()
        .take_while(|folder| {
            let shorter = rows > max_rows && folder.files > 1;
            if shorter {
                rows -= folder.files - 1;
            }
            shorter
        })
        .collect();
    folded.sort_unstable_by(|left, right| left.path.cmp(&right.path));
    FoldedFolders(folded)
}

/// Refuse to commit `folders` (paths ending with `/`) as a whole unless each
/// still holds nothing but untracked files. `git add` would otherwise take
/// tracked changes the row never stood for, and record a repository nested in
/// one as a bare link, without its files.
pub(crate) async fn ensure_untracked_folders(
    root: &Path,
    folders: &[&str],
) -> Result<(), AppError> {
    if folders.is_empty() {
        return Ok(());
    }
    let ls_files = ["--literal-pathspecs", "ls-files"];
    let (tracked, untracked) = tokio::try_join!(
        run_git_safe_background(&ls_files, &["-z"], folders, root),
        run_git_safe_background(
            &ls_files,
            &["--others", "--exclude-standard", "-z"],
            folders,
            root
        ),
    )?;
    let untracked = git_z::paths(&untracked);
    if let Some(nested) = untracked.iter().find(|path| path.ends_with('/')) {
        return Err(AppError::BadRequest(format!(
            "{nested} is a Git repository of its own.\nUnselect it, or add it to .gitignore: a commit would only record a link to it."
        )));
    }
    for folder in folders {
        let holds = |path: &String| path.starts_with(folder);
        if git_z::paths(&tracked).iter().any(holds) || !untracked.iter().any(holds) {
            return Err(AppError::Conflict(format!(
                "{folder} is no longer an untracked folder.\nCheck the list of changes, then commit again."
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::git_cli::run_git;

    fn folders(paths: &[&str]) -> Vec<String> {
        paths.iter().map(ToString::to_string).collect()
    }

    fn rows(folded: &FoldedFolders) -> Vec<(&str, usize)> {
        folded
            .iter()
            .map(|folder| (folder.path.as_str(), folder.files))
            .collect()
    }

    fn write(repo: &Path, path: &str, content: &str) {
        let path = repo.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }

    async fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        run_git(&["init", "-q"], dir.path()).await.unwrap();
        dir
    }

    /// The largest folder goes first, and folding stops as soon as the list is
    /// short enough: the user's own new files stay listed.
    #[test]
    fn the_largest_folders_fold_until_the_list_is_short_enough() {
        let files = vec![
            "dump/a",
            "dump/b/c",
            "dump/d",
            "dump/e",
            "dump.txt",
            "src/new/x",
            "src/new/y",
            "top",
        ];
        let folded = fold(files, folders(&["src/new/", "dump/"]), 5);
        assert_eq!(rows(&folded), [("dump/", 4)]);
        for (path, covered) in [
            ("dump/a", true),
            ("dump/b/c", true),
            ("dump.txt", false),
            ("dumpling", false),
            ("a", false),
            ("src/new/x", false),
        ] {
            assert_eq!(folded.cover(path), covered, "{path}");
        }
    }

    /// Files next to tracked ones have no folder of their own to fold into.
    #[test]
    fn files_without_an_untracked_folder_stay_listed() {
        let folded = fold(vec!["a", "b", "one/c"], folders(&["one/"]), 1);
        assert_eq!(folded, FoldedFolders::default());
    }

    #[tokio::test]
    async fn a_repository_with_a_huge_untracked_folder_lists_it_once() {
        let dir = repo().await;
        let repo = dir.path();
        for index in 0..=MAX_LISTED_UNTRACKED {
            write(repo, &format!("exports/day/{index}.csv"), "a\n");
        }
        write(repo, "new.rs", "one\ntwo\n");

        let entries = super::super::get_uncommitted_entries(repo).await.unwrap();
        let rows: Vec<_> = entries
            .iter()
            .map(|entry| (entry.path.as_str(), entry.folded_files, entry.additions))
            .collect();
        let files = MAX_LISTED_UNTRACKED as u32 + 1;
        assert_eq!(rows, [("exports/", Some(files), 0), ("new.rs", None, 2)]);
        assert!(entries[0].line_count_unavailable);

        // The total counts every file, says it is partial, and reads the ones
        // the list shows: the folder does not use up the budget first.
        let stats = super::super::get_stats(repo, "worktree", None)
            .await
            .unwrap();
        assert_eq!(stats.files_changed, files as i32 + 1);
        assert_eq!(stats.unavailable_line_counts, files);
        assert_eq!(stats.insertions, 2);
    }

    #[tokio::test]
    async fn only_a_folder_of_untracked_files_can_be_committed_whole() {
        let dir = repo().await;
        let repo = dir.path();
        for path in ["dump/a", "dump/b", "mixed/new", "mixed/tracked", "a[b]/c"] {
            write(repo, path, "x\n");
        }
        run_git(&["add", "mixed/tracked"], repo).await.unwrap();
        write(repo, "vendor/file", "x\n");
        for nested in ["nested", "vendor/lib"] {
            let nested = repo.join(nested);
            run_git(&["init", "-q", &nested.to_string_lossy()], repo)
                .await
                .unwrap();
        }

        ensure_untracked_folders(repo, &["dump/", "a[b]/"])
            .await
            .unwrap();
        for (folder, reason) in [
            ("nested/", "nested/ is a Git repository"),
            ("vendor/", "vendor/lib/ is a Git repository"),
            ("mixed/", "mixed/ is no longer an untracked folder"),
            ("gone/", "gone/ is no longer an untracked folder"),
        ] {
            let error = ensure_untracked_folders(repo, &["dump/", folder])
                .await
                .unwrap_err();
            assert!(error.to_string().contains(reason), "{folder}: {error}");
        }
    }
}
