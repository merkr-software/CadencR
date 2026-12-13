//! A launch from another machine whose worktree or branch cannot be created
//! is refused here, with a typed error, before its conversation exists. Both
//! are only made at the first prompt: a failure found there leaves a
//! conversation with a failed set-up, and a queued launch then reads as
//! delivered.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use axum::http::StatusCode;

use super::super::spawn_resolve::TargetProject;
use crate::domain::git::commands::{list_worktree_branches, list_worktrees};
use crate::domain::git::worktree_context::resolve_source_git_root;
use crate::domain::mesh::session_wire::PeerBranch;
use crate::domain::workflow::worktree::known_fork_point;
use crate::error::AppError;
use crate::shared::git_cli::head_commit_exists;
use crate::shared::path_rebase::same_folder;
use crate::shared::worktree_paths::worktree_path_under;

/// Refuse `branch` when its worktree or branch cannot be made in `project`,
/// worktrees living under `worktrees_root`. It reads this machine only (creating the
/// project's folder under the root, as the first prompt would), so it runs
/// before the pushed branch is fetched.
pub(super) async fn refuse_unplaceable(
    project: &TargetProject,
    branch: &PeerBranch,
    worktrees_root: impl FnOnce() -> Result<PathBuf, String>,
) -> Result<(), AppError> {
    let repo = Path::new(&project.path);
    match branch {
        PeerBranch::NewWorktree { base: None } => require_commit(repo).await,
        PeerBranch::PushedBranch { branch } => {
            let root = worktrees_root().map_err(AppError::internal)?;
            require_attachable(repo, &project.name, branch, &root).await
        }
        PeerBranch::ProjectBranch { base: Some(base) } => require_fork_point(repo, base).await,
        // A pushed base is fetched next; `git checkout -b` takes an unborn HEAD.
        PeerBranch::NewWorktree { base: Some(_) }
        | PeerBranch::ProjectBranch { base: None }
        | PeerBranch::OnBranch { .. }
        | PeerBranch::None => Ok(()),
    }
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
    fn project() -> (tempfile::TempDir, TargetProject, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("app");
        std::fs::create_dir(&repo).unwrap();
        git(&repo, &["init", "-q"]);
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
        git(&repo, &["branch", "feat/x"]);
        let project = TargetProject {
            id: 1,
            name: "app".into(),
            path: repo.to_string_lossy().into_owned(),
        };
        let root = dir.path().join("worktrees");
        (dir, project, root)
    }

    async fn refusal(project: &TargetProject, branch: &PeerBranch, root: &Path) -> Option<String> {
        let root = root.to_path_buf();
        refuse_unplaceable(project, branch, move || Ok(root))
            .await
            .err()
            .map(|error| error.code().to_string())
    }

    fn pushed() -> PeerBranch {
        PeerBranch::PushedBranch {
            branch: "feat/x".into(),
        }
    }

    #[tokio::test]
    async fn a_new_worktree_from_head_needs_a_commit() {
        let (dir, mut project, root) = project();
        let from_head = PeerBranch::NewWorktree { base: None };
        assert_eq!(refusal(&project, &from_head, &root).await, None);

        let empty = dir.path().join("empty");
        std::fs::create_dir(&empty).unwrap();
        git(&empty, &["init", "-q"]);
        project.path = empty.to_string_lossy().into_owned();
        let refused = refusal(&project, &from_head, &root).await;
        assert_eq!(refused.as_deref(), Some("MESH_PROJECT_NO_COMMIT"));
    }

    #[tokio::test]
    async fn a_pushed_branch_checked_out_in_the_project_folder_is_refused() {
        let (dir, project, root) = project();
        let repo = Path::new(&project.path);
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
        let repo = PathBuf::from(&project.path);
        let from_base = |base: &str| PeerBranch::ProjectBranch {
            base: Some(base.into()),
        };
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
        let repo = Path::new(&project.path);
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
}
