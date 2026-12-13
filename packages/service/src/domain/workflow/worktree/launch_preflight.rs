//! A launch from another machine whose worktree or branch cannot be made
//! here is refused with a typed error before its conversation exists. Both
//! are only made at the first prompt: a failure found there leaves a
//! conversation with a failed set-up (and a queued launch reads as
//! delivered). Every such launch checks here: one handed over or queued
//! (`POST /api/mesh/sessions`) and one another machine's composer starts
//! (`POST /api/features` with `launch_branch`).

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use axum::http::StatusCode;

use super::new_branch::known_fork_point;
use crate::domain::git::commands::{list_worktree_branches, list_worktrees};
use crate::domain::git::worktree_context::resolve_source_git_root;
use crate::error::AppError;
use crate::shared::git_cli::head_commit_exists;
use crate::shared::path_rebase::same_folder;
use crate::shared::worktree_paths::worktree_path_under;

/// What a launch's first prompt makes in the project here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LaunchPlacement<'a> {
    /// Works in the project's folder, on the branch checked out there or
    /// one switched to first (whose checkout says why it cannot).
    ProjectFolder,
    /// A new branch forked in the project's folder from `base` as it is
    /// here, else from its `HEAD` (`git checkout -b` takes an unborn one).
    ProjectBranch { base: Option<&'a str> },
    /// A new worktree on a new branch forked from `base` as it is here,
    /// else from the project's `HEAD`.
    NewWorktree { base: Option<&'a str> },
    /// A new worktree forked from a base fetched once these checks pass.
    NewWorktreeFromFetched,
    /// The worktree of the existing `branch`: the one it is checked out in,
    /// else a new one under the worktrees root.
    BranchWorktree { branch: &'a str },
}

/// The project a launch goes to, as stored here.
#[derive(Debug, Clone, Copy)]
pub(crate) struct LaunchProject<'a> {
    pub name: &'a str,
    pub path: &'a Path,
}

/// Refuse a launch whose `placement` cannot be made in `project`, worktrees
/// living under `worktrees_root`. It reads this machine only (creating the
/// project's folder under the root, as the first prompt would), so it runs
/// before anything is fetched.
pub(crate) async fn refuse_unplaceable(
    project: LaunchProject<'_>,
    placement: LaunchPlacement<'_>,
    worktrees_root: impl FnOnce() -> Result<PathBuf, String>,
) -> Result<(), AppError> {
    let repo = project.path;
    require_folder(repo).await?;
    match placement {
        LaunchPlacement::NewWorktree { base: None } => require_commit(repo).await,
        LaunchPlacement::NewWorktree { base: Some(base) }
        | LaunchPlacement::ProjectBranch { base: Some(base) } => {
            require_fork_point(repo, base).await
        }
        LaunchPlacement::BranchWorktree { branch } => {
            let root = worktrees_root().map_err(AppError::internal)?;
            require_attachable(repo, project.name, branch, &root).await
        }
        LaunchPlacement::ProjectBranch { base: None }
        | LaunchPlacement::NewWorktreeFromFetched
        | LaunchPlacement::ProjectFolder => Ok(()),
    }
}

/// The project is known here but its folder is gone (moved or deleted):
/// nothing can run in it until it is back, so a retry cannot help.
async fn require_folder(repo: &Path) -> Result<(), AppError> {
    match tokio::fs::metadata(repo).await {
        Ok(metadata) if metadata.is_dir() => Ok(()),
        Ok(_) => Err(folder_missing(repo)),
        Err(error) if error.kind() == ErrorKind::NotFound => Err(folder_missing(repo)),
        Err(error) => Err(cannot_inspect(repo, &error)),
    }
}

fn folder_missing(repo: &Path) -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "MESH_PROJECT_FOLDER_MISSING",
        format!(
            "The project's folder on this machine ({}) is gone: put it back, or remove the \
             project there so the next launch clones it again.",
            repo.display()
        ),
    )
}

/// A new branch in the project's folder forks from `base` as the first
/// prompt will ([`known_fork_point`]): nothing is fetched for it, so it must
/// already be a commit here, or a branch of exactly one remote.
async fn require_fork_point(repo: &Path, base: &str) -> Result<(), AppError> {
    if known_fork_point(repo, base).await?.is_some() {
        return Ok(());
    }
    Err(AppError::coded(
        StatusCode::CONFLICT,
        "MESH_BASE_UNRESOLVED",
        format!(
            "`{base}` is neither a commit on this machine nor a branch of exactly one of the \
             project's remotes there, so a new branch cannot fork from it: fetch or create \
             `{base}` on this machine, or pick another base."
        ),
    ))
}

/// Without a base a new worktree forks from HEAD, which a project without
/// any commit does not have.
async fn require_commit(repo: &Path) -> Result<(), AppError> {
    if head_commit_exists(repo).await? {
        return Ok(());
    }
    Err(AppError::coded(
        StatusCode::CONFLICT,
        "MESH_PROJECT_NO_COMMIT",
        "The project has no commit on this machine, so a new worktree has nothing to fork \
         from: push a first commit, or start the conversation in the project's folder.",
    ))
}

/// The pushed branch gets a worktree of its own: the one it is already
/// checked out in, else a new folder `git worktree add` can take. Checked
/// out in the project's own folder, it cannot get one.
async fn require_attachable(
    repo: &Path,
    project_name: &str,
    branch: &str,
    worktrees_root: &Path,
) -> Result<(), AppError> {
    let root = resolve_source_git_root(repo)
        .await
        .map_err(AppError::git_command)?;
    match list_worktree_branches(&root).await?.get(branch) {
        Some(worktree) if same_folder(worktree, &root) => Err(AppError::coded(
            StatusCode::CONFLICT,
            "MESH_BRANCH_CHECKED_OUT",
            format!(
                "`{branch}` is checked out in the project's folder on this machine, so it \
                 cannot get a worktree of its own: switch that folder to another branch, or \
                 hand over on a new branch."
            ),
        )),
        Some(worktree) => require_present(branch, worktree).await,
        None => {
            let path = worktree_path_under(worktrees_root, project_name, branch)
                .await
                .map_err(AppError::internal)?;
            require_unregistered(&root, branch, &path).await?;
            require_free(branch, &path).await
        }
    }
}

/// Git keeps a worktree it lists, of another branch or detached, even once
/// its folder is gone or empty: `git worktree add` refuses that path.
async fn require_unregistered(root: &Path, branch: &str, path: &Path) -> Result<(), AppError> {
    let worktrees = list_worktrees(root).await?;
    let Some(other) = worktrees
        .iter()
        .find(|worktree| same_folder(Path::new(&worktree.path), path))
    else {
        return Ok(());
    };
    Err(AppError::coded(
        StatusCode::CONFLICT,
        "MESH_WORKTREE_PATH_TAKEN",
        format!(
            "The folder for the worktree of `{branch}` on this machine ({}) is git's worktree \
             of `{}`: remove that worktree, or run `git worktree prune` if its folder was \
             deleted, and retry.",
            path.display(),
            other.branch
        ),
    ))
}

/// A worktree whose folder was deleted stays listed (`prunable`) until git
/// prunes it: the conversation would start in a missing folder.
async fn require_present(branch: &str, worktree: &Path) -> Result<(), AppError> {
    match tokio::fs::symlink_metadata(worktree).await {
        Ok(_) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Err(AppError::coded(
            StatusCode::CONFLICT,
            "MESH_WORKTREE_MISSING",
            format!(
                "The worktree of `{branch}` on this machine ({}) was deleted, but git still \
                 lists it: run `git worktree prune` in the project and retry.",
                worktree.display()
            ),
        )),
        Err(error) => Err(cannot_inspect(worktree, &error)),
    }
}

/// `git worktree add` takes a missing or empty folder, nothing else.
async fn require_free(branch: &str, path: &Path) -> Result<(), AppError> {
    let free = match tokio::fs::symlink_metadata(path).await {
        Err(error) if error.kind() == ErrorKind::NotFound => true,
        Err(error) => return Err(cannot_inspect(path, &error)),
        Ok(metadata) => is_empty_folder(path, metadata.is_symlink()).await?,
    };
    if free {
        return Ok(());
    }
    Err(AppError::coded(
        StatusCode::CONFLICT,
        "MESH_WORKTREE_PATH_TAKEN",
        format!(
            "The folder for the worktree of `{branch}` on this machine ({}) is already taken \
             and is not this branch's worktree: move it away and retry.",
            path.display()
        ),
    ))
}

/// Whether `path` is an empty folder, through symbolic links as git reads
/// it: a link to an empty folder takes the worktree. A link git cannot list
/// a folder through (dangling, looping, to a file or an unreadable folder)
/// is something else already there, as `git worktree add` says.
async fn is_empty_folder(path: &Path, link: bool) -> Result<bool, AppError> {
    let mut entries = match tokio::fs::read_dir(path).await {
        Ok(entries) => entries,
        Err(_) if link => return Ok(false),
        Err(error) if error.kind() == ErrorKind::NotADirectory => return Ok(false),
        Err(error) => return Err(cannot_inspect(path, &error)),
    };
    let first = entries
        .next_entry()
        .await
        .map_err(|error| cannot_inspect(path, &error))?;
    Ok(first.is_none())
}

fn cannot_inspect(path: &Path, error: &std::io::Error) -> AppError {
    AppError::internal(format!("cannot inspect {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        let output = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t"])
            .args([
                "-c",
                "init.defaultBranch=main",
                "-c",
                "commit.gpgSign=false",
            ])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(output.status.success(), "git {args:?}: {output:?}");
    }

    /// A project `app` with one commit on `main` and a `feat/x` branch, and
    /// the root its worktrees go under.
    fn project() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("app");
        std::fs::create_dir(&repo).unwrap();
        git(&repo, &["init", "-q"]);
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
        git(&repo, &["branch", "feat/x"]);
        let root = dir.path().join("worktrees");
        (dir, repo, root)
    }

    async fn refusal(repo: &Path, placement: &LaunchPlacement<'_>, root: &Path) -> Option<String> {
        let root = root.to_path_buf();
        let project = LaunchProject {
            name: "app",
            path: repo,
        };
        refuse_unplaceable(project, *placement, move || Ok(root))
            .await
            .err()
            .map(|error| error.code().to_string())
    }

    fn pushed() -> LaunchPlacement<'static> {
        LaunchPlacement::BranchWorktree { branch: "feat/x" }
    }

    #[tokio::test]
    async fn a_new_worktree_from_head_needs_a_commit() {
        let (dir, mut project, root) = project();
        let from_head = LaunchPlacement::NewWorktree { base: None };
        assert_eq!(refusal(&project, &from_head, &root).await, None);

        let empty = dir.path().join("empty");
        std::fs::create_dir(&empty).unwrap();
        git(&empty, &["init", "-q"]);
        project = empty;
        let refused = refusal(&project, &from_head, &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_PROJECT_NO_COMMIT"));
    }

    #[tokio::test]
    async fn a_pushed_branch_checked_out_in_the_project_folder_is_refused() {
        let (dir, project, root) = project();
        let repo = project.as_path();
        git(repo, &["switch", "-q", "feat/x"]);
        let refused = refusal(&project, &pushed(), &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_BRANCH_CHECKED_OUT"));

        // In a worktree of its own, the launch reuses that worktree.
        git(repo, &["switch", "-q", "main"]);
        let elsewhere = dir.path().join("elsewhere");
        git(
            repo,
            &[
                "worktree",
                "add",
                "-q",
                elsewhere.to_str().unwrap(),
                "feat/x",
            ],
        );
        assert_eq!(refusal(&project, &pushed(), &root).await, None);

        // Unless its folder was deleted: git still lists it.
        std::fs::remove_dir_all(&elsewhere).unwrap();
        let refused = refusal(&project, &pushed(), &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_WORKTREE_MISSING"));
    }

    #[tokio::test]
    async fn only_a_missing_or_empty_folder_can_take_the_worktree() {
        let (_dir, project, root) = project();
        assert_eq!(refusal(&project, &pushed(), &root).await, None);

        let folder = root.join("app").join("feat-x");
        std::fs::create_dir_all(&folder).unwrap();
        assert_eq!(refusal(&project, &pushed(), &root).await, None);

        std::fs::write(folder.join("keep.txt"), "stray").unwrap();
        let refused = refusal(&project, &pushed(), &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_WORKTREE_PATH_TAKEN"));

        std::fs::remove_dir_all(&folder).unwrap();
        std::fs::write(&folder, "a file").unwrap();
        let refused = refusal(&project, &pushed(), &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_WORKTREE_PATH_TAKEN"));
    }

    /// A branch in the project's folder forks from what the first prompt
    /// resolves `base` to: a commit here, or the branch of the one remote
    /// that has it.
    #[tokio::test]
    async fn a_project_branch_needs_a_base_it_can_fork_from() {
        let (_dir, project, root) = project();
        let repo = project.clone();
        let from_base = |base| LaunchPlacement::ProjectBranch { base: Some(base) };
        assert_eq!(refusal(&project, &from_base("feat/x"), &root).await, None);
        let refused = refusal(&project, &from_base("feat/gone"), &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_BASE_UNRESOLVED"));

        // Only on a remote: its branch there is the fork point, unless two
        // remotes have it.
        git(
            &repo,
            &["remote", "add", "origin", "https://example.test/a.git"],
        );
        git(
            &repo,
            &["update-ref", "refs/remotes/origin/feat/gone", "HEAD"],
        );
        assert_eq!(
            refusal(&project, &from_base("feat/gone"), &root).await,
            None
        );
        git(
            &repo,
            &["remote", "add", "fork", "https://example.test/b.git"],
        );
        git(
            &repo,
            &["update-ref", "refs/remotes/fork/feat/gone", "HEAD"],
        );
        let refused = refusal(&project, &from_base("feat/gone"), &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_BASE_UNRESOLVED"));
    }

    /// `git worktree add` reads the folder through a symbolic link: a link to
    /// an empty folder takes the worktree, a dangling one or one to a full
    /// folder does not.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_link_to_an_empty_folder_can_take_the_worktree() {
        let (dir, project, root) = project();
        let folder = root.join("app").join("feat-x");
        std::fs::create_dir_all(folder.parent().unwrap()).unwrap();
        let target = dir.path().join("elsewhere");
        std::os::unix::fs::symlink(&target, &folder).unwrap();
        let refused = refusal(&project, &pushed(), &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_WORKTREE_PATH_TAKEN"));

        std::fs::create_dir(&target).unwrap();
        assert_eq!(refusal(&project, &pushed(), &root).await, None);

        // A link looping on itself or to a file: git says it already exists.
        let other = dir.path().join("other");
        for (to, what) in [(&folder, "a loop"), (&other, "a file")] {
            std::fs::write(&other, "a file").unwrap();
            std::fs::remove_file(&folder).unwrap();
            std::os::unix::fs::symlink(to, &folder).unwrap();
            let refused = refusal(&project, &pushed(), &root).await;
            assert_eq!(
                refused.as_deref(),
                Some("MESH_WORKTREE_PATH_TAKEN"),
                "{what}"
            );
        }
        std::fs::remove_file(&folder).unwrap();
        std::os::unix::fs::symlink(&target, &folder).unwrap();
        std::fs::write(target.join("keep.txt"), "stray").unwrap();
        let refused = refusal(&project, &pushed(), &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_WORKTREE_PATH_TAKEN"));
    }

    #[tokio::test]
    async fn a_folder_git_keeps_for_another_worktree_is_taken() {
        let (_dir, project, root) = project();
        let repo = project.as_path();
        // `feat-x` maps to the folder of `feat/x` too; its folder deleted,
        // detached or not, git still holds the path.
        git(repo, &["branch", "feat-x"]);
        let folder = root.join("app").join("feat-x");
        std::fs::create_dir_all(folder.parent().unwrap()).unwrap();
        for detach in [false, true] {
            let mut add = vec!["worktree", "add", "-q", folder.to_str().unwrap(), "feat-x"];
            if detach {
                add.insert(3, "--detach");
            }
            git(repo, &add);
            std::fs::remove_dir_all(&folder).unwrap();
            let refused = refusal(&project, &pushed(), &root).await;
            assert_eq!(
                refused.as_deref(),
                Some("MESH_WORKTREE_PATH_TAKEN"),
                "{add:?}"
            );
            git(repo, &["worktree", "prune"]);
        }
        assert_eq!(refusal(&project, &pushed(), &root).await, None);
    }

    /// A new worktree made from a base as it is here (another machine's
    /// composer) needs that base here; one whose base is fetched first is
    /// left to the fetch.
    #[tokio::test]
    async fn a_new_worktree_needs_a_base_here_unless_it_is_fetched() {
        let (_dir, project, root) = project();
        let from = |base| LaunchPlacement::NewWorktree { base: Some(base) };
        assert_eq!(refusal(&project, &from("feat/x"), &root).await, None);
        let refused = refusal(&project, &from("feat/gone"), &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_BASE_UNRESOLVED"));
        let fetched = LaunchPlacement::NewWorktreeFromFetched;
        assert_eq!(refusal(&project, &fetched, &root).await, None);
    }

    /// A project whose folder is gone (or is no longer a folder) is refused
    /// whatever the launch makes in it.
    #[tokio::test]
    async fn every_launch_into_a_missing_project_folder_is_refused() {
        let (dir, project, root) = project();
        let gone = dir.path().join("moved-away");
        let file = dir.path().join("a-file");
        std::fs::write(&file, "not a folder").unwrap();
        let placements = [
            LaunchPlacement::ProjectFolder,
            LaunchPlacement::ProjectBranch { base: None },
            LaunchPlacement::ProjectBranch { base: Some("main") },
            LaunchPlacement::NewWorktree { base: None },
            LaunchPlacement::NewWorktree { base: Some("main") },
            LaunchPlacement::NewWorktreeFromFetched,
            pushed(),
        ];
        for placement in placements {
            assert_eq!(refusal(&project, &placement, &root).await, None);
            for missing in [&gone, &file] {
                let refused = refusal(missing, &placement, &root).await;
                assert_eq!(
                    refused.as_deref(),
                    Some("MESH_PROJECT_FOLDER_MISSING"),
                    "{placement:?} in {}",
                    missing.display()
                );
            }
        }
    }
}
