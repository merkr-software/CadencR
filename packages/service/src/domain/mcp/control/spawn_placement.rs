//! Where a spawned session will work, named in the spawn response so the
//! parent can report and merge the child's branch without asking it.
//!
//! A new worktree is provisioned on the child's first prompt; its branch and
//! path are reserved here first, exactly as provisioning would choose them.

use serde::Serialize;

use super::spawn_resolve::TargetProject;
use crate::app_state::AppState;
use crate::domain::git::commands::list_worktree_branches;
use crate::domain::workflow::worktree::reserve_new_worktree;
use crate::error::AppError;

#[derive(Debug, Default, Serialize)]
pub(super) struct SpawnPlacement {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) branch: Option<String>,
    #[serde(rename = "worktreePath", skip_serializing_if = "Option::is_none")]
    pub(super) worktree_path: Option<String>,
}

/// The branch and worktree of a spawned feature in `worktree_mode`: reserved
/// for a new worktree the initial message provisions, the reused branch and
/// its current worktree, nothing for the project checkout (or a new worktree
/// no prompt provisions yet).
pub(super) async fn reserve_placement(
    state: &AppState,
    project: &TargetProject,
    feature_id: i64,
    worktree_mode: &str,
    reuse_branch: Option<String>,
    launches: bool,
) -> Result<SpawnPlacement, AppError> {
    match (worktree_mode, reuse_branch) {
        ("new", _) if launches => {
            let (branch, path) =
                reserve_new_worktree(&state.read_pool, &state.write_pool, feature_id, project.id)
                    .await
                    .map_err(AppError::internal)?;
            Ok(SpawnPlacement {
                branch: Some(branch),
                worktree_path: Some(path),
            })
        }
        ("reuse", Some(branch)) => {
            let attached = list_worktree_branches(std::path::Path::new(&project.path)).await?;
            let worktree_path = attached
                .get(&branch)
                .map(|path| path.to_string_lossy().into_owned());
            Ok(SpawnPlacement {
                branch: Some(branch),
                worktree_path,
            })
        }
        _ => Ok(SpawnPlacement::default()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::git_cli::run_git;

    async fn state_with_project(path: &str) -> (AppState, TargetProject) {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'ledger', ?)")
            .bind(path)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (5, 1, 'Rate limiting')")
            .execute(&pool)
            .await
            .unwrap();
        let project = TargetProject {
            id: 1,
            name: "ledger".into(),
            path: path.into(),
        };
        (AppState::with_pool(pool), project)
    }

    #[tokio::test]
    async fn the_project_checkout_and_an_unlaunched_worktree_name_nothing() {
        let (state, project) = state_with_project("/tmp/ledger").await;
        for (mode, launches) in [("skip", true), ("new", false)] {
            let placement = reserve_placement(&state, &project, 5, mode, None, launches)
                .await
                .unwrap();
            assert!(placement.branch.is_none(), "{mode}");
            assert!(placement.worktree_path.is_none(), "{mode}");
        }
        let branch: Option<String> = sqlx::query_scalar(
            "SELECT value FROM feature_settings WHERE feature_id = 5 AND key = 'worktree_branch'",
        )
        .fetch_optional(&state.read_pool)
        .await
        .unwrap();
        assert_eq!(branch, None);
    }

    #[tokio::test]
    async fn a_reused_branch_names_the_worktree_it_is_checked_out_in() {
        let repo = tempfile::tempdir().unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.email", "test@example.com"][..],
            &["config", "user.name", "Test"][..],
            &["commit", "-q", "--allow-empty", "-m", "seed"][..],
        ] {
            run_git(args, repo.path()).await.unwrap();
        }
        let worktrees = tempfile::tempdir().unwrap();
        let tree = worktrees.path().join("lead");
        let tree_arg = tree.to_string_lossy().to_string();
        run_git(
            &["worktree", "add", "-q", "-b", "feature/lead", &tree_arg],
            repo.path(),
        )
        .await
        .unwrap();
        let (state, project) = state_with_project(&repo.path().to_string_lossy()).await;

        let placement = reserve_placement(
            &state,
            &project,
            5,
            "reuse",
            Some("feature/lead".into()),
            true,
        )
        .await
        .unwrap();

        assert_eq!(placement.branch.as_deref(), Some("feature/lead"));
        assert_eq!(
            std::fs::canonicalize(placement.worktree_path.unwrap()).unwrap(),
            std::fs::canonicalize(&tree).unwrap()
        );
    }
}
