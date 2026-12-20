use sqlx::SqlitePool;

use super::RegisteredProvider;
use crate::domain::agents::adapter::{
    parse_access_mode_wire, AgentRuntimeAdapter, RuntimeAccessMode,
};
use crate::domain::agents::runtime::ModelCatalogEntry;
use crate::domain::{settings, settings_store};
use crate::error::AppError;

/// Only providers with a workspace access setting get a default. Discovery
/// still decides which modes are supported in the target directory.
pub(crate) fn configured_access_mode(
    adapter: &dyn AgentRuntimeAdapter,
) -> Result<Option<RuntimeAccessMode>, AppError> {
    let Some(key) = adapter.access_mode_setting_key() else {
        return Ok(None);
    };
    let configured = settings_store::global_read(&key)?;
    Ok(Some(
        configured
            .as_deref()
            .and_then(parse_access_mode_wire)
            .unwrap_or(RuntimeAccessMode::Default),
    ))
}

/// None leaves the provider's policy alone. A participating provider requires
/// an explicit true, including when a deferred mode change re-arms bypass.
pub(crate) async fn bypass_permission_opt_in(
    adapter: &dyn AgentRuntimeAdapter,
    read_pool: &SqlitePool,
    feature_id: Option<i64>,
    project_id: Option<i64>,
) -> Result<Option<bool>, AppError> {
    let Some(key) = adapter.bypass_permission_setting_key() else {
        return Ok(None);
    };
    let resolved_project_id = match (project_id, feature_id) {
        (Some(project_id), _) => Some(project_id),
        (None, Some(feature_id)) => project_id_for_feature(read_pool, feature_id).await?,
        (None, None) => None,
    };

    let configured =
        settings::resolve_setting(read_pool, key, feature_id, resolved_project_id, None).await?;
    Ok(Some(configured.as_deref() == Some("true")))
}

async fn project_id_for_feature(
    read_pool: &SqlitePool,
    feature_id: i64,
) -> Result<Option<i64>, AppError> {
    let project_id = sqlx::query_scalar::<_, Option<i64>>(
        "SELECT project_id FROM features WHERE id = ? LIMIT 1",
    )
    .bind(feature_id)
    .fetch_optional(read_pool)
    .await?;
    Ok(project_id.flatten())
}

/// A failed optional model list leaves the provider catalog intact.
pub(super) async fn extra_models(
    pool: &SqlitePool,
    provider: &RegisteredProvider,
) -> Vec<ModelCatalogEntry> {
    let Some(load) = provider.metadata().extra_models else {
        return Vec::new();
    };
    match load(pool).await {
        Ok(models) => models,
        Err(error) => {
            tracing::warn!(%error, provider = provider.id(), "failed to load custom models");
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::{claude_code, codex, runtime_adapter};
    use crate::domain::settings_store::file::{SETTINGS_INVALID, SETTINGS_READ_FAILED};

    const BYPASS: &str = "claude_bypass_permissions_enabled";

    #[tokio::test]
    async fn bypass_requires_explicit_consent_at_the_most_specific_scope() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT);
             CREATE TABLE features (id INTEGER PRIMARY KEY, project_id INTEGER);
             CREATE TABLE feature_settings (feature_id INTEGER, key TEXT, value TEXT);
             INSERT INTO projects VALUES (7, 'example');
             INSERT INTO features VALUES (1, 7), (2, 7), (3, 7);
             INSERT INTO feature_settings VALUES
                (1, 'claude_bypass_permissions_enabled', 'true'),
                (2, 'claude_bypass_permissions_enabled', 'false');",
        )
        .execute(&pool)
        .await
        .unwrap();
        let adapter = runtime_adapter(claude_code::PROVIDER_ID).unwrap();
        let read = |feature, project| bypass_permission_opt_in(&*adapter, &pool, feature, project);
        assert_eq!(read(Some(3), None).await.unwrap(), Some(false));
        settings_store::global_set(BYPASS, "true").await.unwrap();
        assert_eq!(read(Some(3), None).await.unwrap(), Some(true));
        assert_eq!(read(Some(2), Some(7)).await.unwrap(), Some(false));
        settings_store::project_set(&pool, 7, BYPASS, "false")
            .await
            .unwrap();
        assert_eq!(read(None, Some(7)).await.unwrap(), Some(false));
        assert_eq!(read(Some(3), None).await.unwrap(), Some(false));
        assert_eq!(read(Some(1), None).await.unwrap(), Some(true));

        // A broken project must never fall through to a permissive workspace.
        let path = settings_store::project_path(&pool, 7).await.unwrap();
        std::fs::write(path, "{broken").unwrap();
        assert_eq!(
            read(Some(3), None).await.unwrap_err().code(),
            SETTINGS_INVALID
        );
        assert_eq!(read(Some(2), None).await.unwrap(), Some(false));
    }

    #[tokio::test]
    async fn a_feature_read_failure_cannot_grant_bypass_or_affect_unrelated_providers() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        settings_store::global_set(BYPASS, "true").await.unwrap();
        let claude = runtime_adapter(claude_code::PROVIDER_ID).unwrap();
        let other = runtime_adapter(codex::PROVIDER_ID).unwrap();
        for project in [None, Some(7)] {
            let error = bypass_permission_opt_in(&*claude, &pool, Some(1), project)
                .await
                .unwrap_err();
            assert_eq!(error.code(), "DATABASE_ERROR");
            assert_eq!(
                bypass_permission_opt_in(&*other, &pool, Some(1), project)
                    .await
                    .unwrap(),
                None
            );
        }
    }

    #[tokio::test]
    async fn missing_invalid_and_unreadable_workspace_controls_are_distinct() {
        let claude = runtime_adapter(claude_code::PROVIDER_ID).unwrap();
        let codex = runtime_adapter(codex::PROVIDER_ID).unwrap();
        let pool = SqlitePool::connect_lazy("sqlite::memory:").unwrap();
        assert_eq!(
            configured_access_mode(&*codex).unwrap(),
            Some(RuntimeAccessMode::Default)
        );
        let path = settings_store::paths::global_file(&settings_store::global_dir());
        std::fs::create_dir_all(&path).unwrap();
        for code in [SETTINGS_READ_FAILED, SETTINGS_INVALID] {
            assert_eq!(configured_access_mode(&*codex).unwrap_err().code(), code);
            assert_eq!(
                bypass_permission_opt_in(&*claude, &pool, None, None)
                    .await
                    .unwrap_err()
                    .code(),
                code
            );
            assert_eq!(configured_access_mode(&*claude).unwrap(), None);
            assert_eq!(
                super::super::provider_default_model(claude_code::PROVIDER_ID)
                    .await
                    .unwrap_err()
                    .code(),
                code
            );
            if code == SETTINGS_READ_FAILED {
                std::fs::remove_dir(&path).unwrap();
                std::fs::write(
                    &path,
                    r#"{"codex_permission_mode":[],"claude_bypass_permissions_enabled":{},"claude_code_active_profile":[]}"#,
                )
                .unwrap();
            }
        }
        settings_store::global_write_content(r#"{"codex_permission_mode":"autoReview"}"#)
            .await
            .unwrap();
        assert_eq!(
            configured_access_mode(&*codex).unwrap(),
            Some(RuntimeAccessMode::AutoReview)
        );
    }
}
