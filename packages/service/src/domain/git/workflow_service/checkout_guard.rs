//! A checkout another machine asks for (a launch "on branch" there) never
//! disturbs work in progress here: while the checkout has uncommitted changes
//! or an agent working in it, it is refused with a stable code instead. The
//! user's own branch picker keeps Git's behavior (see
//! `CheckoutBody::refuse_work_in_progress`).
//!
//! A launch's agent only shows as working once its first prompt is taken,
//! well after its checkout: until then the launch holds a
//! [`LaunchCheckout`], and another launch cannot switch that folder either.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use axum::http::StatusCode;
use sqlx::SqlitePool;

use crate::domain::features::archive::busy_session;
use crate::domain::git::commands::{canonical_dir, get_current_branch, has_uncommitted_changes};
use crate::domain::git::feature_dir::resolve_feature_dir_in_project;
use crate::error::AppError;
use crate::shared::git_cli::run_git_background;

pub(crate) const UNCOMMITTED_CHANGES: &str = "CHECKOUT_UNCOMMITTED_CHANGES";
pub(crate) const AGENT_WORKING: &str = "CHECKOUT_AGENT_WORKING";
pub(crate) const SWITCHED: &str = "CHECKOUT_BRANCH_SWITCHED";

/// Refuse switching `repo` to `branch` over work in progress. Already on
/// `branch`, the checkout changes nothing, so nothing is refused.
pub(super) async fn refuse_work_in_progress(
    pool: &SqlitePool,
    repo: &Path,
    branch: &str,
) -> Result<(), AppError> {
    if get_current_branch(repo).await?.as_deref() == Some(branch) {
        return Ok(());
    }
    if has_uncommitted_changes(repo).await? {
        return Err(refused(
            UNCOMMITTED_CHANGES,
            "The project's folder on this machine has uncommitted changes: commit or stash \
             them there first, or start the conversation in a new worktree.",
        ));
    }
    let root = checkout_root(repo).await?;
    if starting().contains_key(&root) || agent_works_in(pool, &root).await? {
        return Err(refused(
            AGENT_WORKING,
            "An agent is working in the project's folder on this machine: wait until it is \
             done, or start the conversation in a new worktree.",
        ));
    }
    Ok(())
}

/// Checkouts held for a conversation not yet started: root → how many
/// launches hold it.
static STARTING: LazyLock<Mutex<HashMap<PathBuf, usize>>> = LazyLock::new(Mutex::default);

fn starting() -> std::sync::MutexGuard<'static, HashMap<PathBuf, usize>> {
    STARTING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// A launch's hold on the project's folder, on `branch`, from its checkout
/// until its conversation's first prompt is taken (dropped then): no other
/// launch switches the folder meanwhile.
#[derive(Debug)]
pub(crate) struct LaunchCheckout {
    root: PathBuf,
    repo: PathBuf,
    branch: String,
}

impl LaunchCheckout {
    /// Hold `repo` on `branch`. Taken under the folder's Git permit, after
    /// [`refuse_work_in_progress`] let the checkout go on.
    pub(super) async fn hold(repo: &Path, branch: &str) -> Result<Self, AppError> {
        let root = checkout_root(repo).await?;
        *starting().entry(root.clone()).or_default() += 1;
        Ok(Self {
            root,
            repo: repo.to_path_buf(),
            branch: branch.to_string(),
        })
    }

    /// The folder is still on the launch's branch as its agent starts: the
    /// user's own branch picker is not held back, and may have switched it.
    pub(crate) async fn still_on_branch(&self) -> Result<(), AppError> {
        if get_current_branch(&self.repo).await?.as_deref() == Some(self.branch.as_str()) {
            return Ok(());
        }
        Err(refused(
            SWITCHED,
            &format!(
                "The project's folder on this machine left the branch `{}` before the \
                 conversation started: switch it back, or start the conversation in a new \
                 worktree.",
                self.branch
            ),
        ))
    }
}

impl Drop for LaunchCheckout {
    fn drop(&mut self) {
        let mut held = starting();
        if let Some(holders) = held.get_mut(&self.root) {
            *holders -= 1;
            if *holders == 0 {
                held.remove(&self.root);
            }
        }
    }
}

fn refused(code: &'static str, message: &str) -> AppError {
    AppError::Coded {
        status: StatusCode::CONFLICT,
        code,
        message: message.to_string(),
    }
}

/// Whether a conversation whose agent is working (or waiting at a gate, mid
/// turn) runs in the checkout whose root is `target`, whichever project names
/// it.
async fn agent_works_in(pool: &SqlitePool, target: &Path) -> Result<bool, AppError> {
    let busy: Vec<(i64, String)> = sqlx::query_as(concat!(
        "SELECT DISTINCT s.feature_id, p.path FROM agent_sessions s \
         JOIN features f ON f.id = s.feature_id \
         JOIN projects p ON p.id = f.project_id WHERE ",
        busy_session!()
    ))
    .fetch_all(pool)
    .await?;
    if busy.is_empty() {
        return Ok(false);
    }
    for (feature_id, project_path) in busy {
        let dir = resolve_feature_dir_in_project(pool, feature_id, &project_path).await?;
        // A recorded worktree that is gone has no agent working here.
        if dir.cwd().is_err() {
            continue;
        }
        if let Some(root) = dir.git_root().await? {
            if canonical_dir(&root) == target {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

async fn checkout_root(repo: &Path) -> Result<PathBuf, AppError> {
    let top = run_git_background(&["rev-parse", "--show-toplevel"], repo).await?;
    Ok(canonical_dir(Path::new(top.trim())))
}

/// `secret.env` is ignored on `main` of the repository `repo` and holds what
/// only this folder has; the branch `tracked` commits its own `secret.env`.
#[cfg(test)]
pub(crate) async fn ignored_file_tracked_by(repo: &Path) {
    let commit = ["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-qm"];
    std::fs::write(repo.join(".gitignore"), "secret.env\n").unwrap();
    for args in [
        &["add", ".gitignore"][..],
        &[&commit[..], &["ignore"]].concat(),
        &["checkout", "-q", "-b", "tracked"],
        &["rm", "-q", ".gitignore"],
    ] {
        crate::shared::git_cli::run_git(args, repo).await.unwrap();
    }
    std::fs::write(repo.join("secret.env"), "theirs\n").unwrap();
    for args in [
        &["add", "secret.env"][..],
        &[&commit[..], &["track"]].concat(),
        &["checkout", "-q", "main"],
    ] {
        crate::shared::git_cli::run_git(args, repo).await.unwrap();
    }
    std::fs::write(repo.join("secret.env"), "mine\n").unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_state::AppState;
    use crate::domain::git::workflow_service::checkout::checkout_project_branch;
    use crate::shared::git_cli::run_git;

    async fn git(repo: &Path, args: &[&str]) -> String {
        run_git(args, repo).await.unwrap().trim().to_string()
    }

    /// A repository on `main` with a branch `other`, registered as project 1.
    async fn project() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]).await;
        std::fs::write(repo.join("a.txt"), "a\n").unwrap();
        git(&repo, &["add", "a.txt"]).await;
        let commit = ["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-qm"];
        git(&repo, &[&commit[..], &["seed"]].concat()).await;
        git(&repo, &["branch", "other"]).await;
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'repo', ?)")
            .bind(repo.to_string_lossy().as_ref())
            .execute(&pool)
            .await
            .unwrap();
        (dir, AppState::with_pool(pool))
    }

    /// A conversation of project 1 whose agent is running, in `worktree`
    /// when given, else in the project's folder.
    async fn running_agent(state: &AppState, worktree: Option<&Path>) {
        let pool = &state.write_pool;
        let feature: i64 = sqlx::query_scalar(
            "INSERT INTO features (project_id, title, status) VALUES (1, 'f', 'active') RETURNING id",
        )
        .fetch_one(pool)
        .await
        .unwrap();
        if let Some(path) = worktree {
            sqlx::query(
                "INSERT INTO feature_settings (feature_id, key, value) VALUES (?, 'worktree_path', ?)",
            )
            .bind(feature)
            .bind(path.to_string_lossy().as_ref())
            .execute(pool)
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO agent_sessions (feature_id, agent_type, status) VALUES (?, 'session', 'running')",
        )
        .bind(feature)
        .execute(pool)
        .await
        .unwrap();
    }

    fn code(error: AppError) -> &'static str {
        match error {
            AppError::Coded { status, code, .. } => {
                assert_eq!(status, StatusCode::CONFLICT);
                code
            }
            other => panic!("expected a coded 409, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn uncommitted_changes_refuse_the_switch_git_would_carry() {
        let (dir, state) = project().await;
        let repo = dir.path().join("repo");
        // Not touched by `other`: Git alone would switch and carry it there.
        std::fs::write(repo.join("a.txt"), "edited\n").unwrap();
        std::fs::write(repo.join("new.txt"), "new\n").unwrap();

        let error = checkout_project_branch(&state, 1, "other")
            .await
            .unwrap_err();

        assert_eq!(code(error), UNCOMMITTED_CHANGES);
        assert_eq!(
            git(&repo, &["symbolic-ref", "--short", "HEAD"]).await,
            "main"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("a.txt")).unwrap(),
            "edited\n"
        );
    }

    #[tokio::test]
    async fn an_agent_working_in_the_folder_refuses_the_switch() {
        let (dir, state) = project().await;
        let repo = dir.path().join("repo");
        running_agent(&state, None).await;

        let error = checkout_project_branch(&state, 1, "other")
            .await
            .unwrap_err();

        assert_eq!(code(error), AGENT_WORKING);
        assert_eq!(
            git(&repo, &["symbolic-ref", "--short", "HEAD"]).await,
            "main"
        );
    }

    #[tokio::test]
    async fn an_agent_in_another_worktree_does_not_hold_the_folder() {
        let (dir, state) = project().await;
        let repo = dir.path().join("repo");
        let worktree = dir.path().join("wt");
        run_git(
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "side",
                &worktree.to_string_lossy(),
            ],
            &repo,
        )
        .await
        .unwrap();
        running_agent(&state, Some(&worktree)).await;

        checkout_project_branch(&state, 1, "other").await.unwrap();

        assert_eq!(
            git(&repo, &["symbolic-ref", "--short", "HEAD"]).await,
            "other"
        );
    }

    /// The first launch's agent shows as working only once its prompt is
    /// taken: until then its hold keeps a second launch from switching the
    /// folder under it, and one for the same branch still goes.
    #[tokio::test]
    async fn a_launch_starting_in_the_folder_holds_its_branch() {
        let (dir, state) = project().await;
        let repo = dir.path().join("repo");
        let first = checkout_project_branch(&state, 1, "other").await.unwrap();

        let error = checkout_project_branch(&state, 1, "main")
            .await
            .unwrap_err();
        assert_eq!(code(error), AGENT_WORKING);
        assert_eq!(
            git(&repo, &["symbolic-ref", "--short", "HEAD"]).await,
            "other"
        );
        let same = checkout_project_branch(&state, 1, "other").await.unwrap();
        first.still_on_branch().await.unwrap();

        drop((first, same));
        checkout_project_branch(&state, 1, "main").await.unwrap();
        assert_eq!(
            git(&repo, &["symbolic-ref", "--short", "HEAD"]).await,
            "main"
        );
    }

    /// The branch picker is not held back: a launch whose folder it switched
    /// meanwhile finds out before its agent starts.
    #[tokio::test]
    async fn a_launch_whose_folder_was_switched_finds_out_before_it_starts() {
        let (_dir, state) = project().await;
        let held = checkout_project_branch(&state, 1, "other").await.unwrap();
        let picker = crate::domain::git::models::CheckoutBody {
            project_id: 1,
            branch: "main".into(),
            feature_id: None,
            refuse_work_in_progress: false,
        };
        super::super::checkout::checkout(&state, picker)
            .await
            .unwrap();

        assert_eq!(code(held.still_on_branch().await.unwrap_err()), SWITCHED);
    }

    /// Git's default overwrites an ignored file the target branch tracks:
    /// another machine's launch never does, the user's own picker still may.
    #[tokio::test]
    async fn a_launch_never_overwrites_an_ignored_file() {
        let (dir, state) = project().await;
        let repo = dir.path().join("repo");
        ignored_file_tracked_by(&repo).await;

        let error = checkout_project_branch(&state, 1, "tracked")
            .await
            .unwrap_err();

        assert!(
            error.to_string().contains("would be overwritten"),
            "{error}"
        );
        assert_eq!(
            git(&repo, &["symbolic-ref", "--short", "HEAD"]).await,
            "main"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("secret.env")).unwrap(),
            "mine\n"
        );

        let picker = crate::domain::git::models::CheckoutBody {
            project_id: 1,
            branch: "tracked".into(),
            feature_id: None,
            refuse_work_in_progress: false,
        };
        super::super::checkout::checkout(&state, picker)
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(repo.join("secret.env")).unwrap(),
            "theirs\n",
            "the branch picker keeps Git's behavior"
        );
    }

    #[tokio::test]
    async fn already_on_the_branch_nothing_is_refused() {
        let (dir, state) = project().await;
        let repo = dir.path().join("repo");
        std::fs::write(repo.join("a.txt"), "edited\n").unwrap();
        running_agent(&state, None).await;

        checkout_project_branch(&state, 1, "main").await.unwrap();

        assert_eq!(
            std::fs::read_to_string(repo.join("a.txt")).unwrap(),
            "edited\n"
        );
    }
}
