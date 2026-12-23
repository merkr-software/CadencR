//! Settings-form values a tab declares in `configuration`.
//!
//! Values are stored as JSON text, globally or per project, in
//! `plugin_tab_config`. Secrets are stored the same way, flagged `is_secret`,
//! and never leave the service through the host API: a set secret reads
//! `{ "is_set": true }`. The flag is kept with the value, so a manifest that
//! re-declares a secret as a plain field cannot read it back.
//! [`Settings::secret_for`] is the one way to read them, for server-side
//! substitution.

use axum::http::StatusCode;
use cadencr_plugin_core::tab::{TabConfigField, TabConfigFieldType, TabConfigScope, TabManifest};
use serde_json::Value;
use sqlx::SqlitePool;

use self::settings::{Scope, Values};
use super::models::PluginTabConfiguration;
use crate::error::AppError;

mod origins;
mod settings;
pub use settings::Settings;

/// Stored JSON values are small form inputs, not blobs.
const MAX_VALUE_BYTES: usize = 16 * 1024;

/// The form for `project_id` (or global only). Secrets are masked.
pub async fn read(
    pool: &SqlitePool,
    plugin_id: &str,
    manifest: &TabManifest,
    project_id: Option<i64>,
) -> Result<PluginTabConfiguration, AppError> {
    let settings = Settings::load(pool, plugin_id, manifest, project_id).await?;
    Ok(PluginTabConfiguration {
        fields: manifest.configuration.clone(),
        global: settings.masked(Scope::Global),
        project: project_id.map(|_| settings.masked(Scope::Project)),
    })
}

/// Apply `values` at `project_id` (global when `None`). `null` removes a
/// value. Every key must be a declared field of the matching scope and every
/// value must fit its type; nothing is written unless all of them do.
/// `acknowledged_origins` are the origins the user agreed to let the plugin
/// reach: a new value of an `origin` field must be one of them.
pub async fn write(
    pool: &SqlitePool,
    plugin_id: &str,
    manifest: &TabManifest,
    project_id: Option<i64>,
    values: &Values,
    acknowledged_origins: &[String],
) -> Result<(), AppError> {
    // The checks and the writes are one transaction: what is written for an
    // origin is for the one the check saw.
    let mut tx = pool.begin().await?;
    let before = Settings::load(&mut *tx, plugin_id, manifest, project_id).await?;
    // Not `with_capacity(values.len())`: the map is request-sized.
    let mut rows = Vec::new();
    for (key, value) in values {
        let field = declared(manifest, key)?;
        check_scope(field, project_id)?;
        if value.is_null() {
            rows.push((key.as_str(), None));
            continue;
        }
        let text = value.to_string();
        check_value(field, value, text.len())?;
        let secret = field.field_type == TabConfigFieldType::Secret;
        let origin = origins::saved_for(manifest, &before, values, field);
        rows.push((key.as_str(), Some((text, secret, origin))));
    }
    // Asked once every value can be saved: agreeing to an address the service
    // then refuses would mean nothing.
    let forgotten = origins::check_changes(manifest, &before, values, acknowledged_origins)?;
    rows.extend(forgotten.into_iter().map(|key| (key, None)));
    // Two partial unique indexes back the two row kinds, and an upsert's
    // conflict target must name the matching one.
    let upsert = if project_id.is_none() {
        "INSERT INTO plugin_tab_config (plugin_id, project_id, key, value, is_secret, origin) \
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (plugin_id, key) WHERE project_id IS NULL \
         DO UPDATE SET value = excluded.value, is_secret = excluded.is_secret, \
         origin = excluded.origin, updated_at = CURRENT_TIMESTAMP"
    } else {
        "INSERT INTO plugin_tab_config (plugin_id, project_id, key, value, is_secret, origin) \
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (plugin_id, project_id, key) \
         WHERE project_id IS NOT NULL \
         DO UPDATE SET value = excluded.value, is_secret = excluded.is_secret, \
         origin = excluded.origin, updated_at = CURRENT_TIMESTAMP"
    };
    for (key, row) in rows {
        let query = match row {
            Some((text, secret, origin)) => sqlx::query(upsert)
                .bind(plugin_id)
                .bind(project_id)
                .bind(key)
                .bind(text)
                .bind(secret)
                .bind(origin),
            None => sqlx::query(
                "DELETE FROM plugin_tab_config WHERE plugin_id = ? AND project_id IS ? AND key = ?",
            )
            .bind(plugin_id)
            .bind(project_id)
            .bind(key),
        };
        query.execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

fn declared<'a>(manifest: &'a TabManifest, key: &str) -> Result<&'a TabConfigField, AppError> {
    manifest
        .configuration
        .iter()
        .find(|field| field.key == key)
        .ok_or_else(|| invalid(format!("`{key}` is not a declared setting")))
}

fn check_value(field: &TabConfigField, value: &Value, bytes: usize) -> Result<(), AppError> {
    if field.accepts(value) && bytes <= MAX_VALUE_BYTES {
        return Ok(());
    }
    let key = &field.key;
    Err(invalid(match field.field_type {
        TabConfigFieldType::Origin => {
            format!("`{key}` must be an address like https://example.com, without a path")
        }
        kind => format!(
            "`{key}` must be a {kind:?} value of at most {} KiB",
            MAX_VALUE_BYTES / 1024
        ),
    }))
}

fn check_scope(field: &TabConfigField, project_id: Option<i64>) -> Result<(), AppError> {
    match (field.scope, project_id) {
        (TabConfigScope::Global, None) | (TabConfigScope::Project, Some(_)) => Ok(()),
        (TabConfigScope::Global, Some(_)) => Err(invalid(format!(
            "`{}` is a global setting; omit project_id",
            field.key
        ))),
        (TabConfigScope::Project, None) => Err(invalid(format!(
            "`{}` is a per-project setting; pass project_id",
            field.key
        ))),
    }
}

fn invalid(message: String) -> AppError {
    AppError::coded(
        StatusCode::BAD_REQUEST,
        "PLUGIN_TAB_CONFIG_INVALID",
        message,
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::domain::plugin_tabs::test_support::{insert_project, pool};

    fn manifest() -> TabManifest {
        serde_json::from_value(cadencr_plugin_core::tab::test_support::manifest_json_for(
            "graph",
            json!({}),
        ))
        .unwrap()
    }

    /// The values the plugin reads, and one secret for `target`.
    async fn resolved(
        pool: &SqlitePool,
        manifest: &TabManifest,
        project_id: Option<i64>,
    ) -> Values {
        Settings::load(pool, "graph", manifest, project_id)
            .await
            .unwrap()
            .values()
    }

    async fn secret(
        pool: &SqlitePool,
        manifest: &TabManifest,
        project_id: i64,
        key: &str,
    ) -> Option<String> {
        Settings::load(pool, "graph", manifest, Some(project_id))
            .await
            .unwrap()
            .secret_for(key, "https://any.example")
            .unwrap()
            .map(str::to_string)
    }

    #[tokio::test]
    async fn secrets_are_masked_and_only_readable_server_side() {
        let pool = pool().await;
        let manifest = manifest();
        let values = Values::from([
            ("gitlab_url".into(), json!("https://gitlab.example.com")),
            ("gitlab_token".into(), json!("glpat-secret")),
        ]);
        write(&pool, "graph", &manifest, None, &values, &[])
            .await
            .unwrap();
        let form = read(&pool, "graph", &manifest, None).await.unwrap();
        assert_eq!(form.global["gitlab_token"], json!({ "is_set": true }));
        assert_eq!(
            form.global["gitlab_url"],
            json!("https://gitlab.example.com")
        );
        assert!(!serde_json::to_string(&form)
            .unwrap()
            .contains("glpat-secret"));
        let project = insert_project(&pool, "p").await;
        assert_eq!(
            secret(&pool, &manifest, project, "gitlab_token")
                .await
                .as_deref(),
            Some("glpat-secret")
        );
        assert_eq!(
            secret(&pool, &manifest, project, "gitlab_url").await,
            None,
            "non-secrets are not readable through the secret path"
        );
        write(
            &pool,
            "graph",
            &manifest,
            None,
            &Values::from([("gitlab_token".into(), Value::Null)]),
            &[],
        )
        .await
        .unwrap();
        assert!(!read(&pool, "graph", &manifest, None)
            .await
            .unwrap()
            .global
            .contains_key("gitlab_token"));
    }

    #[tokio::test]
    async fn a_secret_redeclared_as_plain_stays_hidden() {
        let pool = pool().await;
        let manifest = manifest();
        write(
            &pool,
            "graph",
            &manifest,
            None,
            &Values::from([("gitlab_token".into(), json!("glpat-secret"))]),
            &[],
        )
        .await
        .unwrap();
        let mut widened = manifest.clone();
        for field in &mut widened.configuration {
            if field.key == "gitlab_token" {
                field.field_type = TabConfigFieldType::String;
            }
        }
        let project = insert_project(&pool, "p").await;
        let resolved = resolved(&pool, &widened, Some(project)).await;
        assert!(!resolved.contains_key("gitlab_token"));
        let form = read(&pool, "graph", &widened, None).await.unwrap();
        assert_eq!(form.global["gitlab_token"], json!({ "is_set": true }));
        assert_eq!(secret(&pool, &widened, project, "gitlab_token").await, None);
    }

    #[tokio::test]
    async fn scope_type_and_key_are_enforced_atomically() {
        let pool = pool().await;
        let manifest = manifest();
        let project = insert_project(&pool, "p").await;
        for (project_id, values) in [
            (
                Some(project),
                Values::from([("gitlab_url".into(), json!("x"))]),
            ),
            (None, Values::from([("group".into(), json!("directory"))])),
            (
                Some(project),
                Values::from([("group".into(), json!("nope"))]),
            ),
            (None, Values::from([("unknown".into(), json!("x"))])),
            (
                None,
                Values::from([("gitlab_url".into(), json!("x".repeat(17 * 1024)))]),
            ),
        ] {
            let error = write(&pool, "graph", &manifest, project_id, &values, &[])
                .await
                .unwrap_err();
            assert!(matches!(
                error,
                AppError::Coded {
                    code: "PLUGIN_TAB_CONFIG_INVALID",
                    ..
                }
            ));
        }
        let mixed = Values::from([
            ("gitlab_url".into(), json!("https://ok")),
            ("unknown".into(), json!("x")),
        ]);
        assert!(write(&pool, "graph", &manifest, None, &mixed, &[])
            .await
            .is_err());
        assert!(read(&pool, "graph", &manifest, None)
            .await
            .unwrap()
            .global
            .is_empty());
    }

    #[tokio::test]
    async fn resolution_prefers_project_then_global_then_default() {
        let pool = pool().await;
        let manifest = manifest();
        let project = insert_project(&pool, "p").await;
        let defaults = resolved(&pool, &manifest, Some(project)).await;
        assert_eq!(
            defaults,
            Values::from([("group".into(), json!("directory"))])
        );
        write(
            &pool,
            "graph",
            &manifest,
            Some(project),
            &Values::from([("group".into(), json!("extension"))]),
            &[],
        )
        .await
        .unwrap();
        write(
            &pool,
            "graph",
            &manifest,
            None,
            &Values::from([("gitlab_url".into(), json!("https://g"))]),
            &[],
        )
        .await
        .unwrap();
        let resolved = resolved(&pool, &manifest, Some(project)).await;
        assert_eq!(resolved["group"], json!("extension"));
        assert_eq!(resolved["gitlab_url"], json!("https://g"));
        let form = read(&pool, "graph", &manifest, Some(project))
            .await
            .unwrap();
        assert_eq!(form.project.unwrap()["group"], json!("extension"));
    }
}
