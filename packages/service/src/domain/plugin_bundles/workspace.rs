//! The one project a plugin of several parts is built in.
//!
//! Its folder is an ordinary user project, `authoring_target = 'plugin'` and
//! `plugin_id = <id>`, holding one conversation with worktrees off: the steps
//! are the ones tab and theme authoring share
//! (`projects::authoring_workspace`). A part opened from the tabs or the theme
//! settings opens this project too.

use axum::http::StatusCode;
use sqlx::SqlitePool;

use super::members::{self, Bundle};
use super::models::PluginBundleWorkspace;
use crate::domain::projects::authoring_workspace::{self, AuthoredFolder};
use crate::domain::projects::models::ProjectAuthoringTarget;
use crate::error::AppError;
use crate::shared::git_cli::ensure_repository_with_initial_commit;

const COMMIT_EMAIL: &str = "plugins@cadencr.local";
const INITIAL_COMMIT_MESSAGE: &str = "New plugin";

/// The plugin's project and conversation, created on first use. Idempotent.
pub async fn ensure(pool: &SqlitePool, bundle_id: &str) -> Result<PluginBundleWorkspace, AppError> {
    let root = members::bundles_dir();
    ensure_for(pool, &members::get(&root, bundle_id)?).await
}

/// [`ensure`] for a plugin the caller already read.
pub async fn ensure_for(
    pool: &SqlitePool,
    bundle: &Bundle,
) -> Result<PluginBundleWorkspace, AppError> {
    let dir = &bundle.report.directory;
    let cwd = dir.to_string_lossy().to_string();
    let label = bundle.report.manifest.as_ref().map(|it| it.name.trim());
    let folder = AuthoredFolder {
        target: ProjectAuthoringTarget::Plugin,
        plugin_id: &bundle.id,
        cwd: &cwd,
        legacy_kind: None,
        conflict,
    };
    let existing = folder.find_project(pool).await?;
    ensure_repository(dir).await?;
    let name = authoring_workspace::prefixed_name("Plugin", label, &bundle.id);
    let project_id = folder.ensure_project(pool, existing, &name).await?;
    let title = label
        .filter(|label| !label.is_empty())
        .unwrap_or(&bundle.id);
    let (feature_id, _) = authoring_workspace::ensure_conversation(pool, project_id, title).await?;
    authoring_workspace::apply_worktree_skip(pool, project_id, feature_id).await?;
    Ok(PluginBundleWorkspace {
        bundle_id: bundle.id.clone(),
        project_id,
        feature_id,
        dir: cwd,
        tab_id: bundle.first_tab(),
    })
}

/// Make the plugin folder a repository when it is not one yet (a folder
/// created or copied by hand), so the Git tab can show what the agent changed.
pub async fn ensure_repository(dir: &std::path::Path) -> Result<(), AppError> {
    ensure_repository_with_initial_commit(dir, COMMIT_EMAIL, INITIAL_COMMIT_MESSAGE).await
}

fn conflict(bundle_id: &str, reason: &str) -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "PLUGIN_BUNDLE_PROJECT_OWNERSHIP_CONFLICT",
        format!("cannot open plugin `{bundle_id}` because {reason}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::plugin_bundles::members::tests::write_bundle;
    use crate::shared::test_db::migrated_pool;

    #[tokio::test]
    async fn a_folder_copied_by_hand_gets_one_marked_project() {
        let pool = migrated_pool().await;
        let root = members::bundles_dir();
        write_bundle(
            &root,
            "aurora",
            &[("page", "aurora-page"), ("tab", "aurora-tab")],
        );
        let first = ensure(&pool, "aurora").await.unwrap();
        let second = ensure(&pool, "aurora").await.unwrap();
        assert_eq!(
            (first.project_id, first.feature_id),
            (second.project_id, second.feature_id)
        );
        assert_eq!(first.tab_id.as_deref(), Some("aurora-tab"));
        let project: (String, Option<String>, Option<String>) =
            sqlx::query_as("SELECT name, authoring_target, plugin_id FROM projects WHERE id = ?")
                .bind(first.project_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            project,
            (
                "Plugin: aurora".into(),
                Some("plugin".into()),
                Some("aurora".into())
            )
        );
        assert!(root.join("aurora/.git").is_dir());
        assert!(ensure(&pool, "borealis").await.is_err());
    }
}
