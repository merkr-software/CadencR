//! `git diff --name-status -z` + `--numstat -z` parsing and the staged/unstaged
//! merge that produces `Vec<ChangedFile>`. Used by both the branch-mode
//! and worktree-mode change listings.

use std::collections::HashMap;
use std::path::Path;

use crate::error::AppError;
use crate::models::{ChangedFile, FileStageState};
use crate::porcelain::{attach_stats, parse_porcelain_v2_entries, PorcelainFileEntry, StatusEntry};
use crate::shared::git_cli::run_git_background;
use crate::shared::git_z;

use super::stash::commit_diff;
use super::untracked_folders::{fold_large_untracked_folders, FoldedFolders};
use super::untracked_lines::{count_untracked_lines, UntrackedLines};
use super::util::{branch_read_error, FirstParentDiff};

/// Get list of changed files with per-file stats.
///
/// In `worktree` / `uncommitted` mode the result combines three sources:
/// one porcelain listing and the staged and unstaged numstats. Files appearing in both
/// staged and unstaged appear once with `is_staged: true` and stats summed.
/// In `branch` mode we run a single `target...HEAD` diff and `is_staged`
/// is always `false`.
pub async fn get_changed_files(
    worktree_path: &Path,
    mode: &str,
    target_branch: Option<&str>,
    commit_sha: Option<&str>,
) -> Result<Vec<ChangedFile>, AppError> {
    if let Some(sha) = commit_sha {
        return get_commit_changed_files(worktree_path, sha).await;
    }
    if mode == "worktree" || mode == "uncommitted" {
        return get_uncommitted_changed_files(worktree_path).await;
    }

    let branch = target_branch.unwrap_or("main");
    crate::shared::git_cli::guard_positionals(&[branch])?;
    let diff_arg = format!("{branch}...HEAD");

    let name_status_args = ["diff", "--name-status", "-z", diff_arg.as_str(), "--"];
    let numstat_args = ["diff", "--numstat", "-z", diff_arg.as_str(), "--"];
    let listings = tokio::try_join!(
        run_git_background(&name_status_args, worktree_path),
        run_git_background(&numstat_args, worktree_path),
    );
    let (name_status, numstat) = match listings {
        Ok(listings) => listings,
        Err(error) => return Err(branch_read_error(worktree_path, branch, error).await),
    };
    Ok(changed_files_with_stats(
        &name_status,
        &parse_numstat(&numstat),
        FileStageState::NotApplicable,
    ))
}

/// Changed-file list for a single commit (`sha^..sha`). `is_staged` is always
/// `false`.
///
/// `-M` enables rename detection so a rename shows as one `R*` entry (with
/// `old_file`) instead of an add + delete pair — matching `git diff` and letting
/// the per-file diff scope both paths. Merge commits — every stash is one — need
/// [`FirstParentDiff`]; without it `diff-tree` reports a merge as changing
/// nothing and the pane renders "No changes detected". Stashes pushed with
/// `--include-untracked` then get their untracked half appended from the third
/// parent, which the first-parent diff can't reach.
async fn get_commit_changed_files(
    worktree_path: &Path,
    sha: &str,
) -> Result<Vec<ChangedFile>, AppError> {
    crate::shared::git_cli::guard_positionals(&[sha])?;
    let target = FirstParentDiff::of(worktree_path, sha).await?;
    let (mode, revs) = ([&["-M"], target.flags].concat(), target.revs());
    let (mut files, untracked_parent) = tokio::try_join!(
        diff_tree_changed_files(worktree_path, &mode, &revs),
        commit_diff::untracked_parent(worktree_path, sha),
    )?;
    // The untracked parent is a root commit whose tree is exactly the swept-in
    // files, so the same listing against the empty tree reports them as the
    // additions they were. Rename detection is pointless there — no other side
    // to rename from.
    if let Some(parent) = untracked_parent {
        files.extend(diff_tree_changed_files(worktree_path, &[], &[&parent]).await?);
    }
    Ok(files)
}

/// One commit's changed files, from a `--name-status` listing paired with the
/// `--numstat` line counts. `mode` carries the flags that decide what `rev` is
/// diffed against; `--root` is always passed so a root commit (and a stash's
/// untracked parent, which is one) diffs against the empty tree instead of
/// failing on an unresolvable `rev^`.
async fn diff_tree_changed_files(
    worktree_path: &Path,
    mode: &[&str],
    revs: &[&str],
) -> Result<Vec<ChangedFile>, AppError> {
    let args = |format| {
        let mut args = vec!["diff-tree", "--no-commit-id", "--root"];
        args.extend_from_slice(mode);
        args.extend_from_slice(&[format, "-z", "-r"]);
        args.extend_from_slice(revs);
        args
    };
    let (name_status_args, numstat_args) = (args("--name-status"), args("--numstat"));
    let (name_status, numstat) = tokio::try_join!(
        run_git_background(&name_status_args, worktree_path),
        run_git_background(&numstat_args, worktree_path),
    )?;
    Ok(changed_files_with_stats(
        &name_status,
        &parse_numstat(&numstat),
        FileStageState::NotApplicable,
    ))
}

/// Combine staged, unstaged and untracked into a single list of `ChangedFile`.
/// Past a couple of thousand untracked files, the largest untracked folders are
/// one row each (`folded_files`).
async fn get_uncommitted_changed_files(worktree_path: &Path) -> Result<Vec<ChangedFile>, AppError> {
    Ok(get_uncommitted_entries(worktree_path)
        .await?
        .into_iter()
        .map(|entry| ChangedFile {
            file: entry.path,
            status: entry.status_code,
            old_file: entry.old_path,
            additions: entry.additions,
            deletions: entry.deletions,
            line_count_unavailable: entry.line_count_unavailable,
            folded_files: entry.folded_files,
            is_staged: entry.stage_state.is_staged(),
            stage_state: entry.stage_state,
            conflict_kind: entry.conflict_kind,
        })
        .collect())
}

fn is_untracked(entry: &PorcelainFileEntry) -> bool {
    entry.stage_state == FileStageState::Untracked
}

/// The rows of a porcelain listing, and the untracked folders that stand for
/// the rows left out.
pub(super) async fn list_worktree_rows<'a>(
    worktree_path: &Path,
    porcelain: &'a str,
) -> Result<(Vec<StatusEntry<'a>>, FoldedFolders), AppError> {
    // Fold before allocating owned rows: a generated directory can have
    // hundreds of thousands of names but need just one row.
    let mut rows = parse_porcelain_v2_entries(porcelain);
    let untracked = rows
        .iter()
        .filter(|row| row.stage_state == FileStageState::Untracked)
        .map(|row| row.path)
        .collect();
    let folded = fold_large_untracked_folders(worktree_path, untracked).await?;
    if folded.iter().next().is_some() {
        rows.retain(|row| row.stage_state != FileStageState::Untracked || !folded.cover(row.path));
    }
    Ok((rows, folded))
}

/// Drop Git output and numstat maps before waiting on untracked file reads.
async fn read_worktree_rows(
    worktree_path: &Path,
) -> Result<(Vec<PorcelainFileEntry>, FoldedFolders), AppError> {
    let (porcelain, staged_num, unstaged_num) = tokio::try_join!(
        run_git_background(
            &["status", "--porcelain=v2", "-z", "--untracked-files=all"],
            worktree_path
        ),
        run_git_background(&["diff", "--cached", "--numstat", "-z"], worktree_path),
        run_git_background(&["diff", "--numstat", "-z"], worktree_path),
    )?;
    let (rows, folded) = list_worktree_rows(worktree_path, &porcelain).await?;
    let staged_stats = parse_numstat(&staged_num);
    drop(staged_num);
    let unstaged_stats = parse_numstat(&unstaged_num);
    drop(unstaged_num);
    let entries = rows
        .into_iter()
        .map(|row| attach_stats(row.into(), &staged_stats, &unstaged_stats))
        .collect();
    Ok((entries, folded))
}

pub(crate) async fn get_uncommitted_entries(
    worktree_path: &Path,
) -> Result<Vec<PorcelainFileEntry>, AppError> {
    let (mut entries, folded) = read_worktree_rows(worktree_path).await?;
    // Same count as `get_stats` — `git diff --numstat` skips these.
    let mut untracked: Vec<_> = entries
        .iter_mut()
        .filter(|entry| is_untracked(entry))
        .collect();
    let paths = untracked.iter().map(|entry| entry.path.clone()).collect();
    let counts = count_untracked_lines(worktree_path, paths).await?;
    for (entry, lines) in untracked.iter_mut().zip(counts) {
        match lines {
            UntrackedLines::Counted(lines) => entry.additions = lines as i32,
            UntrackedLines::Skipped => {}
            UntrackedLines::Unavailable => entry.line_count_unavailable = true,
        }
    }
    // Folders before the other untracked files: the commit dialog selects every
    // row, and one worth thousands of files must not hide under a long list.
    let first_untracked = entries.iter().position(is_untracked);
    let at = first_untracked.unwrap_or(entries.len());
    entries.splice(
        at..at,
        folded
            .iter()
            .map(|folder| PorcelainFileEntry::untracked_folder(&folder.path, folder.files)),
    );
    Ok(entries)
}

/// Line counts of a `--numstat -z` listing, keyed by (new) path.
pub(crate) fn parse_numstat(numstat: &str) -> HashMap<String, (i32, i32)> {
    git_z::numstat(numstat)
        .into_iter()
        .map(|entry| (entry.path, (entry.additions, entry.deletions)))
        .collect()
}

/// Rows of a `--name-status -z` listing with their `--numstat` counts.
fn changed_files_with_stats(
    name_status: &str,
    stat_map: &HashMap<String, (i32, i32)>,
    stage_state: FileStageState,
) -> Vec<ChangedFile> {
    git_z::name_status(name_status)
        .into_iter()
        .map(|entry| {
            let (additions, deletions) = stat_map.get(&entry.path).copied().unwrap_or((0, 0));
            ChangedFile {
                file: entry.path,
                status: entry.status,
                old_file: entry.old_path,
                additions,
                deletions,
                line_count_unavailable: false,
                folded_files: None,
                is_staged: stage_state.is_staged(),
                stage_state,
                conflict_kind: None,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_status_rows_carry_stats_and_stage_state() {
        let stats = parse_numstat("3\t1\ta.rs\0");
        let staged = changed_files_with_stats("M\0a.rs\0", &stats, FileStageState::Staged);
        assert_eq!(staged.len(), 1);
        assert_eq!(staged[0].file, "a.rs");
        assert_eq!(staged[0].status, "M");
        assert!(staged[0].is_staged);
        assert_eq!((staged[0].additions, staged[0].deletions), (3, 1));

        let unstaged = changed_files_with_stats("M\0a.rs\0", &stats, FileStageState::Unstaged);
        assert!(!unstaged[0].is_staged);
    }

    #[test]
    fn renames_get_the_stats_of_their_new_path() {
        let stats = parse_numstat("3\t1\t\0src/old.rs\0src/new.rs\0");
        let cf = changed_files_with_stats(
            "R090\0src/old.rs\0src/new.rs\0",
            &stats,
            FileStageState::Unstaged,
        );
        assert_eq!(cf.len(), 1);
        assert_eq!(cf[0].file, "src/new.rs");
        assert_eq!(cf[0].old_file.as_deref(), Some("src/old.rs"));
        assert_eq!((cf[0].additions, cf[0].deletions), (3, 1));
    }

    fn git(repo: &Path, args: &[&str]) {
        let output = std::process::Command::new("git")
            .args(args)
            .current_dir(repo)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("HOME", repo)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn init(repo: &Path) {
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.email", "test@example.com"],
            &["config", "user.name", "Test"],
            &["config", "commit.gpgsign", "false"],
        ] {
            git(repo, args);
        }
        for path in ["staged", "unstaged", "both", "old", "deleted"] {
            std::fs::write(repo.join(path), b"base\n").unwrap();
        }
        git(repo, &["add", "."]);
        git(repo, &["commit", "-q", "-m", "seed"]);
    }

    fn find<'a>(files: &'a [ChangedFile], path: &str) -> &'a ChangedFile {
        files.iter().find(|file| file.file == path).unwrap()
    }

    /// The commit sha of the most recent stash — what the diff pane opens.
    async fn stash_sha(repo: &Path) -> String {
        crate::shared::git_cli::run_git(&["rev-parse", "refs/stash"], repo)
            .await
            .unwrap()
            .trim()
            .to_string()
    }

    #[tokio::test]
    async fn real_worktree_rows_share_canonical_state_and_rename_metadata() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init(repo);
        std::fs::write(repo.join("staged"), b"staged\n").unwrap();
        git(repo, &["add", "staged"]);
        std::fs::write(repo.join("unstaged"), b"unstaged\n").unwrap();
        std::fs::write(repo.join("both"), b"index\n").unwrap();
        git(repo, &["add", "both"]);
        std::fs::write(repo.join("both"), b"worktree\n").unwrap();
        git(repo, &["mv", "old", "new"]);
        std::fs::remove_file(repo.join("deleted")).unwrap();
        std::fs::write(repo.join("untracked"), b"new\n").unwrap();

        let files = get_uncommitted_changed_files(repo).await.unwrap();

        assert_eq!(find(&files, "staged").stage_state, FileStageState::Staged);
        assert_eq!(
            find(&files, "unstaged").stage_state,
            FileStageState::Unstaged
        );
        assert_eq!(find(&files, "both").stage_state, FileStageState::Both);
        assert_eq!(
            find(&files, "untracked").stage_state,
            FileStageState::Untracked
        );
        assert_eq!(
            (
                find(&files, "untracked").additions,
                find(&files, "untracked").deletions
            ),
            (1, 0),
            "untracked text files must get a synthesized +N numstat"
        );
        assert_eq!(find(&files, "deleted").status, "D");
        let renamed = find(&files, "new");
        assert_eq!(renamed.old_file.as_deref(), Some("old"));
        assert!(renamed.status.starts_with('R'));
    }

    /// Branch and commit listings keep accented, spaced and newline names
    /// verbatim and pair renames with their stats. Line-based parsing split
    /// the newline name in two and lost rename stats.
    #[tokio::test]
    async fn branch_and_commit_listings_keep_awkward_names() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init(repo);
        std::fs::write(repo.join("résumé.md"), b"one\ntwo\n").unwrap();
        git(repo, &["add", "."]);
        git(repo, &["commit", "-q", "-m", "accented"]);
        git(repo, &["checkout", "-q", "-b", "feature"]);
        std::fs::create_dir(repo.join("dossier é")).unwrap();
        git(repo, &["mv", "résumé.md", "dossier é/résumé final.md"]);
        std::fs::write(repo.join("line\nbreak.txt"), b"a\nb\nc\n").unwrap();
        std::fs::write(repo.join("staged"), b"edited\nmore\n").unwrap();
        git(repo, &["add", "."]);
        git(repo, &["commit", "-q", "-m", "feature"]);

        let branch = get_changed_files(repo, "branch", Some("main"), None)
            .await
            .unwrap();
        let commit = get_changed_files(repo, "commit", None, Some("HEAD"))
            .await
            .unwrap();
        for files in [branch, commit] {
            assert_eq!(files.len(), 3, "{files:?}");
            let renamed = find(&files, "dossier é/résumé final.md");
            assert_eq!(renamed.old_file.as_deref(), Some("résumé.md"));
            assert!(renamed.status.starts_with('R'));
            let added = find(&files, "line\nbreak.txt");
            assert_eq!((added.status.as_str(), added.additions), ("A", 3));
            assert_eq!(find(&files, "staged").additions, 2);
        }
    }

    #[tokio::test]
    async fn untracked_files_get_line_count_numstats() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init(repo);
        std::fs::write(repo.join("fresh.rs"), b"one\ntwo\nthree\n").unwrap();

        let files = get_uncommitted_changed_files(repo).await.unwrap();
        assert_eq!(
            (
                find(&files, "fresh.rs").additions,
                find(&files, "fresh.rs").deletions
            ),
            (3, 0)
        );
    }

    #[tokio::test]
    async fn untracked_directories_expand_to_file_entries() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init(repo);
        std::fs::create_dir_all(repo.join(".impeccable/rules")).unwrap();
        std::fs::write(repo.join(".impeccable/config.json"), b"{}\n").unwrap();
        std::fs::write(repo.join(".impeccable/rules/default.md"), b"# Rule\n").unwrap();

        let files = get_uncommitted_changed_files(repo).await.unwrap();
        let paths: Vec<_> = files.iter().map(|file| file.file.as_str()).collect();

        assert_eq!(
            paths,
            [".impeccable/config.json", ".impeccable/rules/default.md"]
        );
        assert!(files
            .iter()
            .all(|file| file.stage_state == FileStageState::Untracked));
    }

    #[tokio::test]
    async fn unmerged_path_uses_per_column_max_without_losing_or_doubling_stats() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init(repo);
        git(repo, &["checkout", "-q", "-b", "other"]);
        std::fs::write(repo.join("both"), b"other\n").unwrap();
        git(repo, &["commit", "-qam", "other"]);
        git(repo, &["checkout", "-q", "main"]);
        std::fs::write(repo.join("both"), b"main\n").unwrap();
        git(repo, &["commit", "-qam", "main"]);
        let merge = std::process::Command::new("git")
            .args(["merge", "other"])
            .current_dir(repo)
            .output()
            .unwrap();
        assert!(!merge.status.success());

        let staged = run_git_background(&["diff", "--cached", "--numstat", "-z"], repo)
            .await
            .unwrap();
        let unstaged = run_git_background(&["diff", "--numstat", "-z"], repo)
            .await
            .unwrap();
        let staged_stats = parse_numstat(&staged).get("both").copied();
        let unstaged_stats = parse_numstat(&unstaged).get("both").copied();
        let staged_stats = staged_stats.unwrap_or_default();
        let unstaged_stats = unstaged_stats.unwrap_or_default();
        assert_eq!(staged_stats, (0, 0));
        assert!(unstaged_stats.0 > 0, "expected conflict-marker additions");
        let expected_stats = (
            staged_stats.0.max(unstaged_stats.0),
            staged_stats.1.max(unstaged_stats.1),
        );
        let files = get_uncommitted_changed_files(repo).await.unwrap();
        let conflicts: Vec<_> = files.iter().filter(|file| file.file == "both").collect();

        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].stage_state, FileStageState::Conflicted);
        assert_eq!(conflicts[0].additions, expected_stats.0);
        assert_eq!(conflicts[0].deletions, expected_stats.1);

        std::fs::write(repo.join("both"), b"").unwrap();
        let unstaged = run_git_background(&["diff", "--numstat", "-z"], repo)
            .await
            .unwrap();
        let deletion_stats = parse_numstat(&unstaged).get("both").copied().unwrap();
        assert!(deletion_stats.1 > 0, "expected conflicted deletions");
        let files = get_uncommitted_changed_files(repo).await.unwrap();
        let conflict = find(&files, "both");
        assert_eq!(conflict.additions, deletion_stats.0);
        assert_eq!(conflict.deletions, deletion_stats.1);
    }

    /// A root commit has no parent to diff against, so without `--root` it
    /// listed nothing while the per-file diff (which always passed `--root`)
    /// happily rendered its contents.
    #[tokio::test]
    async fn root_commit_lists_its_files_against_the_empty_tree() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init(repo);
        let sha = crate::shared::git_cli::run_git(&["rev-parse", "HEAD"], repo)
            .await
            .unwrap()
            .trim()
            .to_string();

        let files = get_changed_files(repo, "commit", None, Some(&sha))
            .await
            .unwrap();
        assert_eq!(files.len(), 5, "{files:?}");
        assert_eq!(find(&files, "staged").status, "A");
    }

    /// Opening a stash used to land on "No changes detected": a stash is a
    /// merge commit, and `diff-tree` says a merge changed nothing unless told
    /// which parent to follow. Its untracked files need the third parent on top
    /// of that.
    #[tokio::test]
    async fn stash_commit_lists_tracked_and_untracked_changes() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init(repo);
        std::fs::write(repo.join("staged"), b"base\nstaged edit\n").unwrap();
        git(repo, &["add", "staged"]);
        std::fs::write(repo.join("unstaged"), b"base\nunstaged edit\n").unwrap();
        std::fs::create_dir(repo.join("src")).unwrap();
        std::fs::write(repo.join("src/fresh.rs"), b"one\ntwo\n").unwrap();
        git(repo, &["stash", "push", "-u", "-q", "-m", "mixed"]);

        let sha = stash_sha(repo).await;

        let files = get_changed_files(repo, "commit", None, Some(&sha))
            .await
            .unwrap();

        // Staged and unstaged tracked edits both land in the stash's tree.
        assert_eq!(find(&files, "staged").status, "M");
        assert_eq!(find(&files, "unstaged").status, "M");
        // The untracked file arrives from the third parent as an addition.
        let fresh = find(&files, "src/fresh.rs");
        assert_eq!(fresh.status, "A");
        assert_eq!((fresh.additions, fresh.deletions), (2, 0));
        assert_eq!(files.len(), 3, "{files:?}");
    }

    /// A stash without `-u` has only two parents; nothing extra may be pulled
    /// in, and the tracked edits must still show.
    #[tokio::test]
    async fn stash_without_untracked_files_lists_only_tracked_changes() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init(repo);
        std::fs::write(repo.join("unstaged"), b"base\nedit\n").unwrap();
        std::fs::write(repo.join("ignored-by-stash"), b"untracked\n").unwrap();
        git(repo, &["stash", "push", "-q", "-m", "tracked only"]);

        let sha = stash_sha(repo).await;

        let files = get_changed_files(repo, "commit", None, Some(&sha))
            .await
            .unwrap();
        assert_eq!(files.len(), 1, "{files:?}");
        assert_eq!(find(&files, "unstaged").status, "M");
    }

    #[tokio::test]
    async fn nested_rename_uses_machine_readable_numstat_path() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        init(repo);
        std::fs::create_dir(repo.join("src")).unwrap();
        std::fs::write(repo.join("src/old.rs"), b"one\ntwo\nthree\n").unwrap();
        git(repo, &["add", "src/old.rs"]);
        git(repo, &["commit", "-q", "-m", "nested"]);
        git(repo, &["mv", "src/old.rs", "src/new.rs"]);
        std::fs::write(repo.join("src/new.rs"), b"one\ntwo\nthree\nfour\n").unwrap();

        let files = get_uncommitted_changed_files(repo).await.unwrap();
        let renamed = find(&files, "src/new.rs");

        assert_eq!(renamed.old_file.as_deref(), Some("src/old.rs"));
        assert_eq!(renamed.additions, 1);
        assert_eq!(renamed.deletions, 0);
    }
}
