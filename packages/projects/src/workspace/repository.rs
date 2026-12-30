use super::models::Setting;
use crate::error::AppError;
use sqlx::SqlitePool;

use cadencr_agents::runtime::{model_setting_key, runtime_setting_key, validate_agent_type};

// Global settings now live in `~/.cadencr/settings/settings.json` rather than
// the SQLite `settings` table. These functions delegate to `settings_store`;
// the `_pool` parameter is retained so the many call sites (routes, the
// resolution cascade) stay unchanged. The legacy `settings` table is left
// intact as a backup but is no longer read or written.

/// A settings file that cannot be read is an error, not "unset": the caller
/// would otherwise act on a default the user may have changed (re-opening
/// onboarding, for one). The interface language initializes its upgrade state on first read.
pub async fn get_setting(_pool: &SqlitePool, key: &str) -> Result<Option<String>, AppError> {
    use cadencr_base::settings_store;
    if key == "ui_language" {
        return settings_store::interface_language_preference().await;
    }
    settings_store::global_read(key)
}

/// A switch that is on when absent. Read failures must reach the caller.
pub fn setting_enabled_by_default(key: &str) -> Result<bool, AppError> {
    cadencr_base::settings_store::global_inspect_document(|doc| enabled_by_default_in(doc, key))
}

/// A switch that is off when absent. Read failures must reach the caller.
pub fn setting_disabled_by_default(key: &str) -> Result<bool, AppError> {
    Ok(cadencr_base::settings_store::global_read(key)?.as_deref() == Some("true"))
}

pub fn enabled_by_default_in(
    doc: &serde_json::Map<String, serde_json::Value>,
    key: &str,
) -> Result<bool, AppError> {
    use cadencr_base::settings_store::{file, Scope};
    Ok(file::read_scalar(doc, Scope::Workspace, key)?.as_deref() != Some("false"))
}

pub async fn set_setting(_pool: &SqlitePool, key: &str, value: &str) -> Result<(), AppError> {
    cadencr_base::settings_store::global_set(key, value).await
}

pub async fn list_settings(_pool: &SqlitePool) -> Result<Vec<Setting>, AppError> {
    cadencr_base::settings_store::global_list()
}

pub async fn set_model_setting(
    pool: &SqlitePool,
    agent_type: &str,
    model_id: &str,
) -> Result<(), AppError> {
    if !validate_agent_type(agent_type) {
        return Err(AppError::BadRequest(format!(
            "Invalid model type: {}",
            agent_type
        )));
    }
    set_setting(pool, &model_setting_key(agent_type), model_id).await
}

pub async fn set_provider_setting(
    pool: &SqlitePool,
    agent_type: &str,
    provider_id: &str,
) -> Result<(), AppError> {
    if !validate_agent_type(agent_type) {
        return Err(AppError::BadRequest(format!(
            "Invalid provider type: {}",
            agent_type
        )));
    }

    let db_key = runtime_setting_key(agent_type);
    set_setting(pool, &db_key, provider_id).await
}

pub async fn get_prompt_history(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<Vec<String>, AppError> {
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT content FROM prompt_history WHERE project_id = ? ORDER BY created_at DESC LIMIT 100",
    )
    .bind(project_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|r| r.0).collect())
}

pub async fn add_prompt_entry(
    pool: &SqlitePool,
    project_id: i64,
    content: &str,
) -> Result<bool, AppError> {
    // Dedup: skip if the most recent entry has the same content
    let latest: Option<(String,)> = sqlx::query_as(
        "SELECT content FROM prompt_history WHERE project_id = ? ORDER BY created_at DESC LIMIT 1",
    )
    .bind(project_id)
    .fetch_optional(pool)
    .await?;

    if let Some((latest_content,)) = latest {
        if latest_content == content {
            return Ok(false); // skipped
        }
    }

    sqlx::query("INSERT INTO prompt_history (project_id, content) VALUES (?, ?)")
        .bind(project_id)
        .bind(content)
        .execute(pool)
        .await?;

    // Trim to 100 entries
    sqlx::query(
        "DELETE FROM prompt_history WHERE project_id = ? AND id NOT IN \
         (SELECT id FROM prompt_history WHERE project_id = ? ORDER BY created_at DESC LIMIT 100)",
    )
    .bind(project_id)
    .bind(project_id)
    .execute(pool)
    .await?;

    Ok(true) // inserted
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn setup_test_db() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE prompt_history (\
                id INTEGER PRIMARY KEY AUTOINCREMENT, \
                project_id INTEGER NOT NULL, \
                content TEXT NOT NULL, \
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP\
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    // Global settings get/set/list moved to JSON files; their behavior is
    // covered by `settings_store`'s own tests. The prompt-history helpers below
    // remain SQLite-backed.

    #[tokio::test]
    async fn test_add_prompt_entry_basic() {
        let pool = setup_test_db().await;

        let inserted = add_prompt_entry(&pool, 1, "hello world").await.unwrap();
        assert!(inserted);

        let history = get_prompt_history(&pool, 1).await.unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0], "hello world");
    }

    #[tokio::test]
    async fn test_add_prompt_entry_deduplication() {
        let pool = setup_test_db().await;

        let first = add_prompt_entry(&pool, 1, "duplicate prompt")
            .await
            .unwrap();
        assert!(first);

        let second = add_prompt_entry(&pool, 1, "duplicate prompt")
            .await
            .unwrap();
        assert!(!second); // skipped
    }

    #[tokio::test]
    async fn language_read_retries_initialization_after_the_settings_file_is_repaired() {
        use cadencr_base::settings_store::{file, global_dir, paths};
        let pool = setup_test_db().await;
        let path = paths::global_file(&global_dir());
        file::write_atomic(&path, "invalid json").unwrap();
        assert!(get_setting(&pool, "ui_language").await.is_err());
        file::write_atomic(&path, r#"{"onboarding_step":"completed"}"#).unwrap();
        assert_eq!(
            get_setting(&pool, "ui_language").await.unwrap().as_deref(),
            Some("legacy-english")
        );
    }

    /// An unreadable settings file used to read as "unset", which re-opened
    /// onboarding over a workspace that had finished it. A missing file is
    /// still a workspace with no overrides.
    #[tokio::test]
    async fn an_unreadable_settings_file_is_an_error_not_unset() {
        use axum::response::IntoResponse;
        let pool = setup_test_db().await;
        assert_eq!(get_setting(&pool, "onboarding_step").await.unwrap(), None);

        let path = cadencr_base::settings_store::paths::global_file(
            &cadencr_base::settings_store::global_dir(),
        );
        std::fs::create_dir_all(&path).unwrap();

        let error = get_setting(&pool, "onboarding_step").await.unwrap_err();
        assert!(
            error.to_string().contains(&path.display().to_string()),
            "{error}"
        );
        assert!(list_settings(&pool).await.is_err());
        assert_eq!(
            error.into_response().status(),
            axum::http::StatusCode::UNPROCESSABLE_ENTITY
        );
    }
}
