//! The size of each commit of the graph (files changed, insertions, deletions).
//!
//! Git diffs a commit to size it, which costs about twenty times the walk that
//! lists it. A commit never changes, so each is sized once and remembered, and
//! the missing ones are shared between a few processes.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex, PoisonError};

use futures::stream::{self, StreamExt as _, TryStreamExt as _};

use crate::domain::git::models::CommitGraphEntry;
use crate::error::AppError;
use crate::shared::git_cli::run_git_background;
use crate::shared::git_cli::version::{self, GitFeature};

use super::diff::parse_stat_line;
use super::util::FIRST_PARENT_MERGES;

const PROCESSES: usize = 4;
/// Below this, another process costs more than the diffs it takes over.
const MIN_COMMITS_PER_PROCESS: usize = 8;
/// About 3 MB. Past it everything is forgotten: the next page sizes its own.
const MAX_REMEMBERED: usize = 20_000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct CommitStat {
    pub(super) files_changed: i32,
    pub(super) additions: i32,
    pub(super) deletions: i32,
}

/// By commit **and** parents: the oldest commit of a shallow clone has no
/// parent, and so another size, until the rest of the history is fetched.
/// What else Git's count depends on is not part of the key: a change of the
/// diff settings (`diff.renames`, `diff.algorithm`) or of the attributes of a
/// file (`binary`, `-diff`) shows on the commits sized from then on.
static REMEMBERED: LazyLock<Mutex<HashMap<String, CommitStat>>> = LazyLock::new(Mutex::default);

fn key(commit: &CommitGraphEntry) -> String {
    format!("{} {}", commit.sha, commit.parents.join(" "))
}

/// The size of each of `commits`, in their order.
pub(super) async fn commit_stats(
    repo_path: &Path,
    commits: &[CommitGraphEntry],
) -> Result<Vec<CommitStat>, AppError> {
    let keys: Vec<String> = commits.iter().map(key).collect();
    let mut stats: Vec<Option<CommitStat>> = {
        let remembered = REMEMBERED.lock().unwrap_or_else(PoisonError::into_inner);
        keys.iter()
            .map(|key| remembered.get(key).copied())
            .collect()
    };
    let missing: Vec<String> = commits
        .iter()
        .zip(&stats)
        .filter(|(_, stat)| stat.is_none())
        .map(|(commit, _)| commit.sha.clone())
        .collect();
    if !missing.is_empty() {
        let sized = size_commits(repo_path, &missing).await?;
        let mut remembered = REMEMBERED.lock().unwrap_or_else(PoisonError::into_inner);
        if remembered.len() + sized.len() > MAX_REMEMBERED {
            remembered.clear();
        }
        for ((commit, key), stat) in commits.iter().zip(keys).zip(&mut stats) {
            if let (None, Some(&found)) = (&stat, sized.get(&commit.sha)) {
                *stat = Some(found);
                remembered.insert(key, found);
            }
        }
    }
    Ok(stats.into_iter().map(Option::unwrap_or_default).collect())
}

async fn size_commits(
    repo_path: &Path,
    shas: &[String],
) -> Result<HashMap<String, CommitStat>, AppError> {
    let share = shas.len().div_ceil(PROCESSES).max(MIN_COMMITS_PER_PROCESS);
    let shares: Vec<Vec<String>> = shas.chunks(share).map(<[String]>::to_vec).collect();
    let sized: Vec<_> = stream::iter(shares)
        .map(|shas| size_share(repo_path, shas))
        .buffer_unordered(PROCESSES)
        .try_collect()
        .await?;
    Ok(sized.into_iter().flatten().collect())
}

async fn size_share(
    repo_path: &Path,
    shas: Vec<String>,
) -> Result<Vec<(String, CommitStat)>, AppError> {
    let mut args = vec!["log", "--no-walk=unsorted", "--shortstat"];
    // A merge summarizes to nothing unless git is told which parent to diff
    // against, so a merge row used to read "0 files" while the diff pane it
    // opens shows the first-parent changes. Both sides now follow parent 1.
    // Older Git has no such flag: merge rows then read "0 files" while their
    // diff still opens.
    if version::supports(GitFeature::DiffMerges) {
        args.push(FIRST_PARENT_MERGES);
    }
    // Git appends the summary after the formatted output.
    args.push("--format=%x1e%H%x1f");
    args.extend(shas.iter().map(String::as_str));
    args.push("--");
    Ok(parse_stats(&run_git_background(&args, repo_path).await?))
}

fn parse_stats(output: &str) -> Vec<(String, CommitStat)> {
    output
        .split('\x1e')
        .filter_map(|record| record.split_once('\x1f'))
        .map(|(sha, summary)| {
            // An empty commit has no summary: all zeros.
            let stats = parse_stat_line(summary);
            let stat = CommitStat {
                files_changed: stats.files_changed,
                additions: stats.insertions,
                deletions: stats.deletions,
            };
            (sha.to_string(), stat)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::get_commit_graph;
    use super::*;
    use crate::shared::git_cli::run_git;

    fn stat(files_changed: i32, additions: i32, deletions: i32) -> CommitStat {
        CommitStat {
            files_changed,
            additions,
            deletions,
        }
    }

    /// `count` commits; the nth one adds n lines to a file of its own.
    async fn repo_with_commits(count: usize) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.email", "t@example.com"],
            &["config", "user.name", "T"],
            &["config", "commit.gpgsign", "false"],
        ] {
            run_git(args, path).await.unwrap();
        }
        for lines in 1..=count {
            std::fs::write(path.join(format!("{lines}.txt")), "x\n".repeat(lines)).unwrap();
            run_git(&["add", "."], path).await.unwrap();
            let message = lines.to_string();
            run_git(&["commit", "-q", "-m", &message], path)
                .await
                .unwrap();
        }
        dir
    }

    /// Sized by several processes, each commit keeps its own numbers; asked
    /// again, they come without Git (the repository is gone).
    #[tokio::test]
    async fn every_commit_is_sized_once() {
        let count = PROCESSES * MIN_COMMITS_PER_PROCESS + 3;
        let repo = repo_with_commits(count).await;
        let head = ["HEAD".to_string()];
        let commits = get_commit_graph(repo.path(), &head, 0, 100).await.unwrap();
        assert_eq!(commits.len(), count);
        for commit in &commits {
            let lines: i32 = commit.message.parse().unwrap();
            assert_eq!((commit.files_changed, commit.additions), (1, lines));
        }

        std::fs::remove_dir_all(repo.path().join(".git")).unwrap();
        let again = commit_stats(repo.path(), &commits).await.unwrap();
        let shown: Vec<_> = commits.iter().map(|c| stat(1, c.additions, 0)).collect();
        assert_eq!(again, shown);
    }

    /// The oldest commit of a shallow clone reads as adding every file, until
    /// its parent is there.
    #[tokio::test]
    async fn a_commit_is_sized_again_once_its_parent_is_fetched() {
        let origin = repo_with_commits(3).await;
        let clone = tempfile::tempdir().unwrap();
        let url = format!("file://{}", origin.path().display());
        run_git(&["clone", "-q", "--depth", "1", &url, "."], clone.path())
            .await
            .unwrap();
        let head = ["HEAD".to_string()];
        let shallow = get_commit_graph(clone.path(), &head, 0, 10).await.unwrap();
        assert_eq!((shallow.len(), shallow[0].files_changed), (1, 3));

        run_git(&["fetch", "-q", "--unshallow"], clone.path())
            .await
            .unwrap();
        let full = get_commit_graph(clone.path(), &head, 0, 10).await.unwrap();
        assert_eq!((full.len(), full[0].files_changed), (3, 1));
    }
}
