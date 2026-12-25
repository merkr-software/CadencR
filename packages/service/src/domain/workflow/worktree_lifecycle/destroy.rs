//! The project's destroy script, run inside a worktree right before a removal
//! endpoint deletes it (`destroy_worktree` project setting).

use std::collections::HashSet;
use std::future::Future;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

use sqlx::SqlitePool;
use tokio_util::sync::CancellationToken;

use crate::domain::git::commands;
use crate::domain::git::models::SuccessResponse;
use crate::domain::git::service::normalize_git_path;
use crate::domain::workflow::worktree::{
    resolve_destroy_commands, run_destroy_commands, DestroyError,
};

use super::dirty_worktree_response;

/// `blocked_reason` of a removal stopped by a failing destroy script; only an
/// explicit `skip_destroy_commands` goes past it.
pub(crate) const DESTROY_SCRIPT_FAILED: &str = "destroy_script_failed";

/// What the user agreed to lose by removing a worktree. Two separate
/// consents: discarding local changes does not skip their cleanup.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct RemovalConsent {
    /// Lose uncommitted and untracked changes (`git worktree remove --force`).
    pub force: bool,
    /// Remove the worktree without running its destroy commands: the user's
    /// choice once they failed, or an archive whose own step ran them.
    pub skip_destroy_commands: bool,
}

/// What a removal does once the destroy script has had its turn.
#[derive(Debug)]
pub(super) enum BeforeRemoval {
    /// Remove the worktree while holding the slot.
    Proceed(RemovalSlot),
    /// Keep the worktree and answer this.
    Stop(SuccessResponse),
}

/// Worktrees being removed: one removal (and destroy script) at a time per
/// folder, whether it comes from a window, another device or an archive.
static REMOVING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// A claim on one worktree's removal, released when dropped.
#[derive(Debug)]
pub(super) struct RemovalSlot(String);

impl RemovalSlot {
    fn claim(worktree_path: &str) -> Option<Self> {
        let key = normalize_git_path(worktree_path);
        let mut removing = REMOVING
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // A conversation's removal claims its project folder within the
        // worktree, an orphan's the worktree's root: either holds the other.
        let taken = removing
            .iter()
            .any(|other| Path::new(other).starts_with(&key) || Path::new(&key).starts_with(other));
        let claimed = !taken && removing.insert(key.clone());
        drop(removing);
        // Built only once claimed, after the lock is released: dropping a
        // slot releases its key, which must stay the first claimant's.
        claimed.then(|| Self(key))
    }
}

impl Drop for RemovalSlot {
    fn drop(&mut self) {
        let mut removing = REMOVING
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        removing.remove(&self.0);
    }
}

/// Run the project's destroy commands in `worktree_path`, only when the
/// removal is about to happen: a safe removal of a dirty worktree is refused
/// first, so confirming its force doesn't run the commands a second time.
pub(super) async fn run_destroy_script(
    read_pool: &SqlitePool,
    project_id: i64,
    worktree_path: &str,
    consent: RemovalConsent,
    cancellation: &CancellationToken,
) -> BeforeRemoval {
    let script_cwd = std::future::ready(Ok(worktree_path.to_string()));
    run_destroy_script_in(
        read_pool,
        project_id,
        worktree_path,
        script_cwd,
        consent,
        cancellation,
    )
    .await
}

/// `run_destroy_script`, with the commands run in `script_cwd` (a project's
/// folder within the worktree), worked out only when there are commands.
pub(super) async fn run_destroy_script_in(
    read_pool: &SqlitePool,
    project_id: i64,
    worktree_path: &str,
    script_cwd: impl Future<Output = Result<String, String>>,
    consent: RemovalConsent,
    cancellation: &CancellationToken,
) -> BeforeRemoval {
    let Some(slot) = RemovalSlot::claim(worktree_path) else {
        return BeforeRemoval::Stop(stopped("This worktree is already being removed."));
    };
    let path = Path::new(worktree_path);
    // A folder already gone leaves nothing to run the commands in.
    if consent.skip_destroy_commands || !path.is_dir() {
        return BeforeRemoval::Proceed(slot);
    }
    // Not the commands' own failure: resumed, never gone past.
    let commands = match resolve_destroy_commands(read_pool, project_id).await {
        Ok(Some(commands)) => commands,
        Ok(None) => return BeforeRemoval::Proceed(slot),
        Err(error) => return BeforeRemoval::Stop(stopped(&error)),
    };
    // A probe error is left to `git worktree remove`, whose own dirty check
    // then refuses or reports it.
    if !consent.force && matches!(commands::has_uncommitted_changes(path).await, Ok(true)) {
        return BeforeRemoval::Stop(dirty_worktree_response());
    }
    let script_cwd = match script_cwd.await {
        Ok(cwd) => cwd,
        Err(error) => return BeforeRemoval::Stop(stopped(&error)),
    };
    match run_destroy_commands(&commands, Path::new(&script_cwd), cancellation).await {
        Ok(()) => BeforeRemoval::Proceed(slot),
        Err(DestroyError::Failed(error)) => BeforeRemoval::Stop(failed(error)),
        Err(DestroyError::Cancelled) => BeforeRemoval::Stop(stopped(
            "The worktree removal was cancelled, so the worktree was kept.",
        )),
    }
}

/// The commands failed: the worktree stays until the user decides.
fn failed(error: String) -> SuccessResponse {
    SuccessResponse {
        success: false,
        error: Some(error),
        blocked_reason: Some(DESTROY_SCRIPT_FAILED.to_string()),
    }
}

fn stopped(error: &str) -> SuccessResponse {
    SuccessResponse {
        success: false,
        error: Some(error.to_string()),
        blocked_reason: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_env::EnvVarGuard;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::process::Command;

    const PROJECT: &str = "worktree-destroy-test-project";

    const SAFE: RemovalConsent = RemovalConsent {
        force: false,
        skip_destroy_commands: false,
    };

    #[test]
    fn a_worktree_and_its_project_folder_are_one_removal() {
        let root = tempfile::tempdir().expect("tempdir");
        let sub = root.path().join("packages").join("app");
        std::fs::create_dir_all(&sub).expect("sub-project");
        let (root, sub) = (root.path().to_str().unwrap(), sub.to_str().unwrap());

        let held = RemovalSlot::claim(sub).expect("first claim");
        assert!(RemovalSlot::claim(root).is_none());
        assert!(RemovalSlot::claim(sub).is_none());
        drop(held);
        let held = RemovalSlot::claim(root).expect("released");
        assert!(RemovalSlot::claim(sub).is_none());
        drop(held);
    }

    async fn destroy(pool: &SqlitePool, path: &str, consent: RemovalConsent) -> BeforeRemoval {
        run_destroy_script(pool, 3, path, consent, &CancellationToken::new()).await
    }

    fn proceeds_cleanly(outcome: &BeforeRemoval) -> bool {
        matches!(outcome, BeforeRemoval::Proceed(_))
    }

    async fn pool_with_script(script: &str) -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .connect(":memory:")
            .await
            .expect("pool");
        sqlx::query(
            "CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL DEFAULT '')",
        )
        .execute(&pool)
        .await
        .expect("projects table");
        sqlx::query("INSERT INTO projects (id, name) VALUES (3, ?)")
            .bind(PROJECT)
            .execute(&pool)
            .await
            .expect("project row");
        crate::domain::settings_store::project_set(&pool, 3, "destroy_worktree", script)
            .await
            .expect("destroy setting");
        pool
    }

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(args)
            .current_dir(dir)
            .status()
            .expect("git");
        assert!(status.success(), "git {args:?}");
    }

    /// A repository with one commit and a clean linked worktree.
    fn repo_with_worktree(root: &Path) -> std::path::PathBuf {
        let repo = root.join("repo");
        std::fs::create_dir(&repo).expect("repo dir");
        git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("README.md"), "hi\n").expect("readme");
        git(&repo, &["add", "."]);
        git(
            &repo,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-qm",
                "init",
            ],
        );
        let worktree = root.join("wt");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "feature/x",
                worktree.to_str().unwrap(),
            ],
        );
        worktree
    }

    #[tokio::test]
    async fn the_script_runs_inside_the_worktree_before_removal() {
        let _guard = crate::shared::test_env::async_env_lock().lock().await;
        let _shell = EnvVarGuard::set("SHELL", "/bin/sh");
        let root = tempfile::tempdir().expect("tempdir");
        let worktree = repo_with_worktree(root.path());
        let marker = root.path().join("ran-in");
        let pool = pool_with_script(&format!(
            "pwd > {}",
            cli_discovery::shell_quote(marker.as_os_str())
        ))
        .await;

        let outcome = destroy(&pool, worktree.to_str().unwrap(), SAFE).await;

        assert!(proceeds_cleanly(&outcome), "{outcome:?}");
        let ran_in = std::fs::read_to_string(&marker).expect("marker");
        assert_eq!(
            std::fs::canonicalize(ran_in.trim()).unwrap(),
            std::fs::canonicalize(&worktree).unwrap()
        );
    }

    #[tokio::test]
    async fn a_failing_script_keeps_the_worktree_even_when_changes_may_be_lost() {
        let _guard = crate::shared::test_env::async_env_lock().lock().await;
        let _shell = EnvVarGuard::set("SHELL", "/bin/sh");
        let root = tempfile::tempdir().expect("tempdir");
        let worktree = repo_with_worktree(root.path());
        let pool = pool_with_script("echo cannot stop db\nexit 4").await;
        let path = worktree.to_str().unwrap();

        for force in [false, true] {
            let consent = RemovalConsent { force, ..SAFE };
            let BeforeRemoval::Stop(response) = destroy(&pool, path, consent).await else {
                panic!("a failed destroy script must keep the worktree (force: {force})");
            };
            assert_eq!(
                response.blocked_reason.as_deref(),
                Some(DESTROY_SCRIPT_FAILED)
            );
            let error = response.error.unwrap();
            assert!(
                error.contains("status 4") && error.contains("cannot stop db"),
                "{error}"
            );
        }

        // Once the user chooses to, the removal goes on without them.
        let marker = root.path().join("ran");
        let pool = pool_with_script(&format!(
            "touch {}\nexit 4",
            cli_discovery::shell_quote(marker.as_os_str())
        ))
        .await;
        let skip = RemovalConsent {
            skip_destroy_commands: true,
            ..SAFE
        };
        assert!(proceeds_cleanly(&destroy(&pool, path, skip).await));
        assert!(!marker.exists(), "skipped commands ran again");
    }

    #[tokio::test]
    async fn one_removal_at_a_time_per_worktree() {
        let pool = pool_with_script("").await;
        let root = tempfile::tempdir().expect("tempdir");
        let path = root.path().to_str().unwrap();

        let first = destroy(&pool, path, SAFE).await;
        let BeforeRemoval::Stop(busy) = destroy(&pool, path, SAFE).await else {
            panic!("a second removal of the same worktree must wait for the first");
        };
        assert!(busy.error.unwrap().contains("already being removed"));
        drop(first);
        assert!(proceeds_cleanly(&destroy(&pool, path, SAFE).await));
    }

    #[tokio::test]
    async fn a_dirty_worktree_is_refused_before_the_script_runs() {
        let _guard = crate::shared::test_env::async_env_lock().lock().await;
        let _shell = EnvVarGuard::set("SHELL", "/bin/sh");
        let root = tempfile::tempdir().expect("tempdir");
        let worktree = repo_with_worktree(root.path());
        std::fs::write(worktree.join("wip.txt"), "draft").expect("dirty file");
        let marker = root.path().join("ran");
        let pool = pool_with_script(&format!(
            "touch {}",
            cli_discovery::shell_quote(marker.as_os_str())
        ))
        .await;

        let outcome = destroy(&pool, worktree.to_str().unwrap(), SAFE).await;

        let BeforeRemoval::Stop(response) = outcome else {
            panic!("a dirty worktree must be refused");
        };
        assert_eq!(response.blocked_reason.as_deref(), Some("dirty_worktree"));
        assert!(!marker.exists(), "the script ran before the refusal");
    }

    #[tokio::test]
    async fn no_script_or_no_folder_lets_the_removal_go_on() {
        let pool = pool_with_script("").await;
        let root = tempfile::tempdir().expect("tempdir");
        let present = root.path().to_str().unwrap();
        assert!(proceeds_cleanly(&destroy(&pool, present, SAFE).await));
        let missing = root.path().join("gone");
        let scripted = pool_with_script("exit 1").await;
        assert!(proceeds_cleanly(
            &destroy(&scripted, missing.to_str().unwrap(), SAFE).await
        ));
    }
}
