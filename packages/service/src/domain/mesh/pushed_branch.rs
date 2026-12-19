//! Bring a branch another machine pushed into this machine's clone, before a
//! conversation handed over from there works on it: fetch it from `origin`,
//! then create the local branch or fast-forward it. A local branch with
//! commits the pushed one lacks is never moved, and neither is one checked
//! out in the project's own folder or in a worktree with changes: a request
//! from another machine does not rewrite files someone works in.
//!
//! A new worktree forked from a pushed branch needs only its commit:
//! [`fetch_start_point`] fetches it and moves no local branch.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use axum::http::StatusCode;

use crate::domain::features::worktree_validation::validate_reuse_branch;
use crate::domain::git::commands::list_worktree_branches;
use crate::domain::git::workflow_service::local_branch_exists;
use crate::domain::projects::clone::batch_ssh_command;
use crate::error::AppError;
use crate::shared::git_cli::{
    git_command, run_git_output_with_env, run_git_probe_background, run_git_readonly_bounded,
    run_git_readonly_bytes, run_git_safe_refs,
};
use crate::shared::path_rebase::same_folder;

/// How a clean worktree follows its branch: never over an ignored file.
const FAST_FORWARD: [&str; 3] = ["merge", "--ff-only", "--no-overwrite-ignore"];

/// Well under the caller's wait for the whole hand-over.
const FETCH_TIMEOUT: Duration = Duration::from_secs(60);

/// Make `refs/heads/<branch>` in `repo` equal `origin`'s `<branch>`.
pub async fn bring_here(repo: &Path, branch: &str) -> Result<(), AppError> {
    require_name(branch)?;
    // Full names: a tag or a local `origin/<branch>` never stands in for them.
    let local = format!("refs/heads/{branch}");
    let remote = format!("refs/remotes/origin/{branch}");
    fetch(repo, branch).await?;
    if !local_branch_exists(repo, branch).await? {
        run_git_safe_refs(&["branch", "--track"], &[], &[branch, &remote], repo).await?;
        return Ok(());
    }
    let old = resolve(repo, &local).await?;
    let new = resolve(repo, &remote).await?;
    let (ahead, behind) = ahead_behind(repo, &old, &new).await?;
    if ahead > 0 {
        return Err(diverged(branch));
    }
    if behind == 0 {
        return Ok(());
    }
    let attached = list_worktree_branches(repo).await?;
    let Some(worktree) = attached.get(branch) else {
        // Moved only if nobody moved it since it was read.
        return run_git_safe_refs(&["update-ref"], &[], &[&local, &new, &old], repo)
            .await
            .map(drop);
    };
    if same_folder(worktree, &checkout_root(repo).await?)
        || has_changes(worktree).await?
        || overwrites_untracked(worktree, &old, &new).await?
    {
        return Err(checked_out(branch, worktree));
    }
    // A clean worktree: move its files with the branch, or not at all. The
    // check above names the files in the way; the merge itself refuses an
    // ignored file that appeared since (`--no-overwrite-ignore`).
    run_git_safe_refs(&FAST_FORWARD, &[], &[&new], worktree)
        .await
        .map(drop)
        .map_err(|_| checked_out(branch, worktree))
}

/// Fetch `origin`'s `<branch>` and name it as a start point:
/// `origin/<branch>`, the remote-tracking ref the fetch wrote. The local
/// `<branch>` is left as is: checked out, with changes or with commits of its
/// own, it never stands in the way of a new branch forked from the push.
pub async fn fetch_start_point(repo: &Path, branch: &str) -> Result<String, AppError> {
    require_name(branch)?;
    fetch(repo, branch).await?;
    let start = format!("origin/{branch}");
    let shadows = shadowing_refs(repo, &start).await?;
    if !shadows.is_empty() {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "MESH_BRANCH_AMBIGUOUS",
            format!(
                "`{start}` also names {} on this machine (or a ref whose name differs only \
                 in case, where the file system ignores case), not only the pushed \
                 `{branch}`: rename it and retry.",
                shadows.join(", ")
            ),
        ));
    }
    Ok(start)
}

/// The refs git also reads `start` as, besides `refs/remotes/<start>`
/// (`git help revisions`). With any of them `start` is ambiguous: `git
/// worktree add` refuses it, even when they name the same commit. Each is
/// looked up as git looks `start` up, in its ref store: a loose ref differing
/// only in case answers for it where the file system ignores case (APFS, the
/// macOS default), whatever `core.ignorecase` says; a packed one never does.
async fn shadowing_refs(repo: &Path, start: &str) -> Result<Vec<String>, AppError> {
    let mut shadows = Vec::new();
    for candidate in [
        format!("refs/{start}"),
        format!("refs/tags/{start}"),
        format!("refs/heads/{start}"),
    ] {
        let lookup = ["show-ref", "--verify", "--quiet", candidate.as_str()];
        if run_git_probe_background(&lookup, repo).await?.is_some() {
            shadows.push(candidate);
        }
    }
    Ok(shadows)
}

/// A name git would read differently (padded, an option) is refused as is.
fn require_name(branch: &str) -> Result<(), AppError> {
    if validate_reuse_branch(branch).ok().as_deref() != Some(branch) {
        return Err(invalid(branch));
    }
    Ok(())
}

async fn fetch(repo: &Path, branch: &str) -> Result<(), AppError> {
    let refspec = format!("+refs/heads/{branch}:refs/remotes/origin/{branch}");
    let mut command = git_command();
    command
        .args(["fetch", "--no-tags", "origin", &refspec])
        .current_dir(repo)
        .env("GIT_ASKPASS", "")
        .env("SSH_ASKPASS", "")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    // Asked from another machine: nobody here can answer an SSH prompt.
    if let Some(ssh) = batch_ssh_command(repo).await {
        command.env("GIT_SSH_COMMAND", ssh);
    }
    let output = match tokio::time::timeout(FETCH_TIMEOUT, command.output()).await {
        Ok(output) => output
            .map_err(|error| AppError::git_command(format!("cannot run git fetch: {error}")))?,
        Err(_) => return Err(not_fetched(branch, "the fetch timed out after 60 s")),
    };
    if output.status.success() {
        return Ok(());
    }
    Err(not_fetched(
        branch,
        String::from_utf8_lossy(&output.stderr).trim(),
    ))
}

async fn resolve(repo: &Path, reference: &str) -> Result<String, AppError> {
    let spec = format!("{reference}^{{commit}}");
    run_git_readonly_bounded(&["rev-parse", "--verify", "--end-of-options", &spec], repo)
        .await
        .map(|sha| sha.trim().to_string())
}

/// The folder of the checkout `repo` is in: a project may be a subfolder.
async fn checkout_root(repo: &Path) -> Result<PathBuf, AppError> {
    run_git_readonly_bounded(&["rev-parse", "--show-toplevel"], repo)
        .await
        .map(|root| PathBuf::from(root.trim()))
}

/// Commits `old` has that `new` lacks, and the reverse.
async fn ahead_behind(repo: &Path, old: &str, new: &str) -> Result<(u64, u64), AppError> {
    let range = format!("{old}...{new}");
    let counts =
        run_git_readonly_bounded(&["rev-list", "--left-right", "--count", &range], repo).await?;
    let mut parts = counts.split_whitespace().map(str::parse::<u64>);
    match (parts.next(), parts.next()) {
        (Some(Ok(ahead)), Some(Ok(behind))) => Ok((ahead, behind)),
        _ => Err(AppError::git_command(format!(
            "unexpected `git rev-list --count` output: {counts}"
        ))),
    }
}

/// A file the pushed commits add already sits in the worktree, untracked or
/// ignored (a local `.env`): a fast-forward would replace it.
async fn overwrites_untracked(worktree: &Path, old: &str, new: &str) -> Result<bool, AppError> {
    let added = run_git_readonly_bytes(
        &[
            "diff",
            "--name-only",
            "-z",
            "--no-renames",
            "--diff-filter=A",
            old,
            new,
        ],
        worktree,
    )
    .await?;
    Ok(added
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .any(|path| occupied(worktree, path)))
}

/// Something sits at the repository path `path` (bytes as Git wrote them).
#[cfg(unix)]
fn occupied(worktree: &Path, path: &[u8]) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let path = Path::new(std::ffi::OsStr::from_bytes(path));
    worktree.join(path).symlink_metadata().is_ok()
}

/// Elsewhere a path that is not UTF-8 cannot be checked: count it as in the
/// way rather than move files around it.
#[cfg(not(unix))]
fn occupied(worktree: &Path, path: &[u8]) -> bool {
    std::str::from_utf8(path).map_or(true, |path| worktree.join(path).symlink_metadata().is_ok())
}

/// Tracked files differ from `HEAD`.
async fn has_changes(worktree: &Path) -> Result<bool, AppError> {
    let output = run_git_output_with_env(&["diff", "--quiet", "HEAD", "--"], worktree, &[]).await?;
    match output.status.code() {
        Some(0) => Ok(false),
        Some(1) => Ok(true),
        _ => Err(AppError::git_command(format!(
            "git diff failed in {}: {}",
            worktree.display(),
            String::from_utf8_lossy(&output.stderr).trim()
        ))),
    }
}

fn invalid(branch: &str) -> AppError {
    AppError::coded(
        StatusCode::BAD_REQUEST,
        "MESH_BRANCH_INVALID",
        format!("`{branch}` is not a branch name"),
    )
}

fn not_fetched(branch: &str, why: &str) -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "MESH_BRANCH_NOT_FETCHED",
        format!(
            "This machine could not fetch `{branch}` from origin: {why}. Push the branch from \
             the machine that hands over, then retry."
        ),
    )
}

fn checked_out(branch: &str, worktree: &Path) -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "MESH_BRANCH_CHECKED_OUT",
        format!(
            "`{branch}` is checked out in {} on this machine, behind the pushed commit, and \
             was not moved from another machine (it is the project folder, has changes, or \
             holds untracked files the pushed commits would replace). Update it there, or hand \
             over on a new branch.",
            worktree.display()
        ),
    )
}

fn diverged(branch: &str) -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "MESH_BRANCH_DIVERGED",
        format!(
            "This machine's `{branch}` has commits the pushed `{branch}` does not: it was \
             not moved. Reconcile the two (push them, or delete the local branch) and retry."
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn git(dir: &Path, args: &[&str]) -> String {
        let output = std::process::Command::new("git")
            .args([
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "-c",
                "init.defaultBranch=main",
                "-c",
                "commit.gpgSign=false",
                "-c",
                "tag.gpgSign=false",
            ])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(output.status.success(), "git {args:?}: {output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_string()
    }

    /// A bare origin, the machine that pushes and the machine that receives.
    fn machines() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let origin = root.path().join("origin.git");
        std::fs::create_dir(&origin).unwrap();
        git(&origin, &["init", "-q", "--bare"]);
        let source = root.path().join("source");
        let target = root.path().join("target");
        let url = origin.to_str().unwrap();
        git(root.path(), &["clone", "-q", url, "source"]);
        git(&source, &["commit", "-q", "--allow-empty", "-m", "init"]);
        git(&source, &["push", "-q", "origin", "HEAD:main"]);
        git(root.path(), &["clone", "-q", url, "target"]);
        (root, source, target)
    }

    fn push_commit(source: &Path, message: &str) -> String {
        git(source, &["commit", "-q", "--allow-empty", "-m", message]);
        git(source, &["push", "-q", "origin", "HEAD:feat/x"]);
        git(source, &["rev-parse", "HEAD"])
    }

    #[tokio::test]
    async fn the_pushed_branch_is_created_then_fast_forwarded() {
        let (_root, source, target) = machines();
        git(&source, &["switch", "-q", "-c", "feat/x"]);
        let first = push_commit(&source, "one");
        bring_here(&target, "feat/x").await.unwrap();
        assert_eq!(git(&target, &["rev-parse", "feat/x"]), first);

        let second = push_commit(&source, "two");
        bring_here(&target, "feat/x").await.unwrap();
        assert_eq!(git(&target, &["rev-parse", "feat/x"]), second);
    }

    #[tokio::test]
    async fn a_clean_worktree_moves_with_its_branch_and_a_diverged_one_stays() {
        let (root, source, target) = machines();
        git(&source, &["switch", "-q", "-c", "feat/x"]);
        push_commit(&source, "one");
        bring_here(&target, "feat/x").await.unwrap();
        let worktree = root.path().join("wt");
        git(
            &target,
            &[
                "worktree",
                "add",
                "-q",
                worktree.to_str().unwrap(),
                "feat/x",
            ],
        );
        let pushed = push_commit(&source, "two");
        bring_here(&target, "feat/x").await.unwrap();
        assert_eq!(git(&worktree, &["rev-parse", "HEAD"]), pushed);

        git(
            &worktree,
            &["commit", "-q", "--allow-empty", "-m", "local only"],
        );
        let local = git(&worktree, &["rev-parse", "HEAD"]);
        let error = bring_here(&target, "feat/x").await.unwrap_err();
        assert_eq!(error.code(), "MESH_BRANCH_DIVERGED");
        assert_eq!(git(&worktree, &["rev-parse", "HEAD"]), local);
    }

    #[tokio::test]
    async fn a_branch_checked_out_in_the_project_folder_or_with_changes_is_not_moved() {
        let (root, source, target) = machines();
        let main = git(&target, &["rev-parse", "HEAD"]);
        git(&source, &["switch", "-q", "-c", "feat/x"]);
        push_commit(&source, "one");
        git(&source, &["push", "-q", "origin", "HEAD:main"]);
        let error = bring_here(&target, "main").await.unwrap_err();
        assert_eq!(error.code(), "MESH_BRANCH_CHECKED_OUT");
        assert_eq!(git(&target, &["rev-parse", "HEAD"]), main);
        // A project in a subfolder of the checkout is the same folder.
        let sub = target.join("sub");
        std::fs::create_dir(&sub).unwrap();
        let error = bring_here(&sub, "main").await.unwrap_err();
        assert_eq!(error.code(), "MESH_BRANCH_CHECKED_OUT");
        assert_eq!(git(&target, &["rev-parse", "HEAD"]), main);

        bring_here(&target, "feat/x").await.unwrap();
        let worktree = root.path().join("wt");
        git(
            &target,
            &[
                "worktree",
                "add",
                "-q",
                worktree.to_str().unwrap(),
                "feat/x",
            ],
        );
        std::fs::write(worktree.join("notes.txt"), "draft").unwrap();
        git(&worktree, &["add", "notes.txt"]);
        push_commit(&source, "two");
        let error = bring_here(&target, "feat/x").await.unwrap_err();
        assert_eq!(error.code(), "MESH_BRANCH_CHECKED_OUT");
    }

    /// A tag named like the branch does not hide its local-only commits.
    #[tokio::test]
    async fn a_tag_named_like_the_branch_does_not_hide_local_commits() {
        let (_root, source, target) = machines();
        git(&source, &["switch", "-q", "-c", "feat/x"]);
        let pushed = push_commit(&source, "one");
        bring_here(&target, "feat/x").await.unwrap();
        let tree = git(&target, &["rev-parse", "feat/x^{tree}"]);
        let local = git(
            &target,
            &["commit-tree", &tree, "-p", "feat/x", "-m", "local"],
        );
        git(&target, &["update-ref", "refs/heads/feat/x", &local]);
        git(&target, &["tag", "feat/x", &pushed]);
        push_commit(&source, "two");
        let error = bring_here(&target, "feat/x").await.unwrap_err();
        assert_eq!(error.code(), "MESH_BRANCH_DIVERGED");
        assert_eq!(git(&target, &["rev-parse", "refs/heads/feat/x"]), local);
    }

    /// An ignored file the pushed commits start tracking is not replaced.
    #[tokio::test]
    async fn an_ignored_file_the_push_would_replace_keeps_the_worktree_still() {
        let (root, source, target) = machines();
        git(&source, &["switch", "-q", "-c", "feat/x"]);
        push_commit(&source, "one");
        bring_here(&target, "feat/x").await.unwrap();
        let worktree = root.path().join("wt");
        let worktree_arg = worktree.to_str().unwrap();
        git(&target, &["worktree", "add", "-q", worktree_arg, "feat/x"]);
        std::fs::write(target.join(".git/info/exclude"), ".env\n").unwrap();
        std::fs::write(worktree.join(".env"), "SECRET=local").unwrap();
        std::fs::write(source.join(".env"), "SECRET=pushed").unwrap();
        git(&source, &["add", "-f", ".env"]);
        git(&source, &["commit", "-q", "-m", "track env"]);
        git(&source, &["push", "-q", "origin", "HEAD:feat/x"]);
        let before = git(&worktree, &["rev-parse", "HEAD"]);
        let error = bring_here(&target, "feat/x").await.unwrap_err();
        assert_eq!(error.code(), "MESH_BRANCH_CHECKED_OUT");
        let kept = std::fs::read_to_string(worktree.join(".env")).unwrap();
        assert_eq!(kept, "SECRET=local");
        assert_eq!(git(&worktree, &["rev-parse", "HEAD"]), before);
    }

    /// A path that starts with a space is checked as is (a trimmed read
    /// probed another name), and so is one that is not UTF-8.
    #[tokio::test]
    async fn untracked_paths_are_checked_byte_for_byte() {
        let (root, source, target) = machines();
        git(&source, &["switch", "-q", "-c", "feat/x"]);
        push_commit(&source, "one");
        bring_here(&target, "feat/x").await.unwrap();
        let worktree = root.path().join("wt");
        let worktree_arg = worktree.to_str().unwrap();
        git(&target, &["worktree", "add", "-q", worktree_arg, "feat/x"]);
        std::fs::write(target.join(".git/info/exclude"), "* env\n").unwrap();
        std::fs::write(worktree.join(" env"), "SECRET=local").unwrap();
        std::fs::write(source.join(" env"), "SECRET=pushed").unwrap();
        git(&source, &["add", "-f", " env"]);
        git(&source, &["commit", "-q", "-m", "track env"]);
        git(&source, &["push", "-q", "origin", "HEAD:feat/x"]);
        git(&target, &["fetch", "-q", "origin", "feat/x"]);
        let old = git(&worktree, &["rev-parse", "HEAD"]);
        let new = git(&source, &["rev-parse", "HEAD"]);
        assert!(overwrites_untracked(&worktree, &old, &new).await.unwrap());
        let error = bring_here(&target, "feat/x").await.unwrap_err();
        assert_eq!(error.code(), "MESH_BRANCH_CHECKED_OUT");
        let kept = std::fs::read_to_string(worktree.join(" env")).unwrap();
        assert_eq!(kept, "SECRET=local");
    }

    /// An ignored file that appears after the check is still not replaced:
    /// the merge refuses it itself.
    #[tokio::test]
    async fn the_fast_forward_never_overwrites_an_ignored_file() {
        let (root, source, target) = machines();
        git(&source, &["switch", "-q", "-c", "feat/x"]);
        push_commit(&source, "one");
        bring_here(&target, "feat/x").await.unwrap();
        let worktree = root.path().join("wt");
        let worktree_arg = worktree.to_str().unwrap();
        git(&target, &["worktree", "add", "-q", worktree_arg, "feat/x"]);
        std::fs::write(target.join(".git/info/exclude"), ".env\n").unwrap();
        std::fs::write(source.join(".env"), "SECRET=pushed").unwrap();
        git(&source, &["add", "-f", ".env"]);
        git(&source, &["commit", "-q", "-m", "track env"]);
        let new = git(&source, &["rev-parse", "HEAD"]);
        git(&source, &["push", "-q", "origin", "HEAD:feat/x"]);
        git(&target, &["fetch", "-q", "origin", "feat/x"]);
        // As if created between the check and the merge.
        std::fs::write(worktree.join(".env"), "SECRET=local").unwrap();
        let merged = run_git_safe_refs(&FAST_FORWARD, &[], &[&new], &worktree).await;
        assert!(merged.is_err());
        let kept = std::fs::read_to_string(worktree.join(".env")).unwrap();
        assert_eq!(kept, "SECRET=local");
    }

    /// A new worktree only forks from the push: the local branch, checked
    /// out in the project folder or in a worktree with changes, behind or
    /// with commits of its own, stays where it is.
    #[tokio::test]
    async fn a_start_point_is_fetched_without_moving_a_checked_out_branch() {
        let (root, source, target) = machines();
        let main = git(&target, &["rev-parse", "HEAD"]);
        git(
            &target,
            &["commit", "-q", "--allow-empty", "-m", "local only"],
        );
        let local_main = git(&target, &["rev-parse", "HEAD"]);
        assert_ne!(local_main, main);
        git(&source, &["commit", "-q", "--allow-empty", "-m", "pushed"]);
        git(&source, &["push", "-q", "origin", "HEAD:main"]);
        let pushed_main = git(&source, &["rev-parse", "HEAD"]);
        assert_eq!(
            bring_here(&target, "main").await.unwrap_err().code(),
            "MESH_BRANCH_DIVERGED"
        );

        let start = fetch_start_point(&target, "main").await.unwrap();
        assert_eq!(start, "origin/main");
        assert_eq!(git(&target, &["rev-parse", &start]), pushed_main);
        assert_eq!(git(&target, &["rev-parse", "main"]), local_main);

        git(&source, &["switch", "-q", "-c", "feat/x"]);
        push_commit(&source, "one");
        bring_here(&target, "feat/x").await.unwrap();
        let worktree = root.path().join("wt");
        let worktree_arg = worktree.to_str().unwrap();
        git(&target, &["worktree", "add", "-q", worktree_arg, "feat/x"]);
        std::fs::write(worktree.join("notes.txt"), "draft").unwrap();
        git(&worktree, &["add", "notes.txt"]);
        let local_x = git(&worktree, &["rev-parse", "HEAD"]);
        let pushed_x = push_commit(&source, "two");
        let start = fetch_start_point(&target, "feat/x").await.unwrap();
        assert_eq!(git(&target, &["rev-parse", &start]), pushed_x);
        assert_eq!(git(&worktree, &["rev-parse", "HEAD"]), local_x);
    }

    /// A local `origin/<branch>` would be what git forks from: refused.
    #[tokio::test]
    async fn a_local_ref_shadowing_the_start_point_is_refused() {
        let (_root, source, target) = machines();
        git(&source, &["switch", "-q", "-c", "feat/x"]);
        push_commit(&source, "one");
        git(&target, &["branch", "origin/feat/x", "main"]);
        let error = fetch_start_point(&target, "feat/x").await.unwrap_err();
        assert_eq!(error.code(), "MESH_BRANCH_AMBIGUOUS");
    }

    /// `git worktree add` refuses an ambiguous start point whatever commit
    /// each name holds: a shadow on the pushed commit is refused too.
    #[tokio::test]
    async fn a_shadow_on_the_pushed_commit_is_refused_too() {
        let (_root, source, target) = machines();
        git(&source, &["switch", "-q", "-c", "feat/x"]);
        let pushed = push_commit(&source, "one");
        let shadows: [&[&str]; 3] = [
            &["branch", "origin/feat/x", &pushed],
            &["tag", "origin/feat/x", &pushed],
            &["update-ref", "refs/origin/feat/x", &pushed],
        ];
        let removals: [&[&str]; 3] = [
            &["branch", "-D", "origin/feat/x"],
            &["tag", "-d", "origin/feat/x"],
            &["update-ref", "-d", "refs/origin/feat/x"],
        ];
        for (shadow, removal) in shadows.iter().zip(removals) {
            fetch_start_point(&target, "feat/x").await.unwrap();
            git(&target, shadow);
            let error = fetch_start_point(&target, "feat/x").await.unwrap_err();
            assert_eq!(error.code(), "MESH_BRANCH_AMBIGUOUS", "{shadow:?}");
            git(&target, removal);
        }
        // A branch below the name is no shadow.
        git(&target, &["branch", "origin/feat/x/sub", &pushed]);
        assert_eq!(
            fetch_start_point(&target, "feat/x").await.unwrap(),
            "origin/feat/x"
        );
    }

    #[tokio::test]
    async fn a_shadow_differing_only_in_case_counts_only_where_git_reads_it() {
        let (_root, source, target) = machines();
        git(&source, &["switch", "-q", "-c", "feat/x"]);
        let pushed = push_commit(&source, "one");
        fetch_start_point(&target, "feat/x").await.unwrap();
        git(&target, &["branch", "Origin/feat/x", &pushed]);
        // `refs/heads/origin` opens `refs/heads/Origin` where case is ignored.
        let folds = target.join(".git/refs/heads/origin").exists();
        for ignorecase in ["true", "false"] {
            git(&target, &["config", "core.ignorecase", ignorecase]);
            let start = fetch_start_point(&target, "feat/x").await;
            if folds {
                let refused = start.unwrap_err().code();
                assert_eq!(refused, "MESH_BRANCH_AMBIGUOUS", "loose, {ignorecase}");
            } else {
                assert_eq!(start.unwrap(), "origin/feat/x", "loose, {ignorecase}");
            }
        }
        git(&target, &["pack-refs", "--all"]);
        for ignorecase in ["true", "false"] {
            git(&target, &["config", "core.ignorecase", ignorecase]);
            let start = fetch_start_point(&target, "feat/x").await;
            assert_eq!(start.unwrap(), "origin/feat/x", "packed, {ignorecase}");
        }
    }

    #[tokio::test]
    async fn a_branch_that_was_not_pushed_or_is_not_a_name_is_refused() {
        let (_root, _source, target) = machines();
        let error = bring_here(&target, "never-pushed").await.unwrap_err();
        assert_eq!(error.code(), "MESH_BRANCH_NOT_FETCHED");
        let error = fetch_start_point(&target, "never-pushed")
            .await
            .unwrap_err();
        assert_eq!(error.code(), "MESH_BRANCH_NOT_FETCHED");
        for name in ["-x", "a..b", "bad name", " main"] {
            let error = bring_here(&target, name).await.unwrap_err();
            assert_eq!(error.code(), "MESH_BRANCH_INVALID", "{name}");
            let error = fetch_start_point(&target, name).await.unwrap_err();
            assert_eq!(error.code(), "MESH_BRANCH_INVALID", "{name}");
        }
    }
}
