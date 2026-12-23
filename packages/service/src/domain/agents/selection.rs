//! Single source of truth for a session's runtime `(provider, model)` pair.
//!
//! Both the HTTP settings surface and the WebSocket session lifecycle resolve
//! here. The returned model belongs to the resolved provider's catalog.

use std::path::Path;

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use utoipa::ToSchema;

use super::providers::{
    canonical_provider_or_error, provider_catalog_entry_live_for_models,
    provider_model_catalog_entry, provider_registry,
};
use super::runtime::{model_setting_key, runtime_setting_key, ProviderCatalogEntry};
use crate::domain::settings::{self, SettingOrigin};
use crate::error::AppError;

mod error;
pub use error::SelectionError;
mod last_used;
pub use last_used::{remember_session_selection, resolve_selection};
pub(crate) use last_used::{resolve_session_selection, PromptedSelection};
pub(crate) mod sidebar_workspace;
use sidebar_workspace::SidebarWorkspace;

/// Where each half of the selection came from. `ProviderDefault` means no level
/// set it and the provider's own default applies — the frontend renders that as
/// an inherited default rather than an override.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SelectionOrigin {
    Feature,
    Project,
    Global,
    ProviderDefault,
}

impl From<SettingOrigin> for SelectionOrigin {
    fn from(origin: SettingOrigin) -> Self {
        match origin {
            SettingOrigin::Feature => SelectionOrigin::Feature,
            SettingOrigin::Project => SelectionOrigin::Project,
            SettingOrigin::Global => SelectionOrigin::Global,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ResolvedSelection {
    pub provider_id: String,
    pub model_id: String,
    pub provider_origin: SelectionOrigin,
    pub model_origin: SelectionOrigin,
}

pub(crate) async fn resolve_configured_selection(
    read_pool: &SqlitePool,
    cwd: Option<&Path>,
    agent_type: &str,
    feature_id: Option<i64>,
    profile: Option<&str>,
    workspace: Option<&SidebarWorkspace>,
) -> Result<ResolvedSelection, SelectionError> {
    let (provider_id, provider_origin) =
        resolve_provider(read_pool, agent_type, feature_id, cwd, profile, workspace).await?;
    let profile =
        profile.or_else(|| workspace.and_then(|workspace| workspace.profile_for(&provider_id)));
    let (model_id, model_origin) = resolve_model(
        read_pool,
        cwd,
        agent_type,
        &provider_id,
        feature_id,
        profile,
    )
    .await?;

    Ok(ResolvedSelection {
        provider_id,
        model_id,
        provider_origin,
        model_origin,
    })
}

/// An unknown or misspelled stored provider id degrades to the default provider
/// rather than failing: the user can still start a session and fix the setting.
async fn resolve_provider(
    read_pool: &SqlitePool,
    agent_type: &str,
    feature_id: Option<i64>,
    cwd: Option<&Path>,
    profile: Option<&str>,
    workspace: Option<&SidebarWorkspace>,
) -> Result<(String, SelectionOrigin), SelectionError> {
    let key = runtime_setting_key(agent_type);
    let stored = settings::resolve_setting_with_origin(read_pool, &key, feature_id, None).await?;

    Ok(match stored {
        Some((raw, origin)) => match canonical_provider_or_error(&raw) {
            Ok(provider_id) => {
                let provider_profile = profile.or_else(|| {
                    workspace.and_then(|workspace| workspace.profile_for(&provider_id))
                });
                if provider_is_available(read_pool, cwd, provider_profile, &provider_id).await? {
                    (provider_id, origin.into())
                } else {
                    // A stored provider whose CLI is missing would start a
                    // session that cannot run. Surface the substitution instead
                    // of silently honoring a dead selection.
                    tracing::warn!(
                        stored_provider = %provider_id,
                        "stored provider is not available on this machine; falling back to the catalog default"
                    );
                    (
                        available_default_provider(read_pool, cwd, profile, workspace).await?,
                        SelectionOrigin::ProviderDefault,
                    )
                }
            }
            Err(error) => {
                tracing::warn!(
                    stored_provider = %raw,
                    %error,
                    "stored provider is not a known provider; falling back to the default"
                );
                (
                    available_default_provider(read_pool, cwd, profile, workspace).await?,
                    SelectionOrigin::ProviderDefault,
                )
            }
        },
        None => (
            available_default_provider(read_pool, cwd, profile, workspace).await?,
            SelectionOrigin::ProviderDefault,
        ),
    })
}

/// The default provider as the frontend sees it: the live catalog's default,
/// which prefers the first registered provider only when it is actually
/// available. Resolving against the registry alone would hand new sessions a
/// provider whose CLI is not installed on this machine.
///
/// Called on the fallback paths: unset provider, unknown provider, or a stored
/// provider whose CLI is not available on this machine.
async fn available_default_provider(
    read_pool: &SqlitePool,
    cwd: Option<&Path>,
    profile: Option<&str>,
    workspace: Option<&SidebarWorkspace>,
) -> Result<String, SelectionError> {
    let default = crate::domain::agents::providers::default_provider_id();
    let default_profile =
        profile.or_else(|| workspace.and_then(|workspace| workspace.profile_for(default)));
    if provider_is_available(read_pool, cwd, default_profile, default).await? {
        return Ok(default.to_string());
    }
    Ok(
        crate::domain::agents::providers::provider_catalog_live_for_cwd(read_pool, cwd, profile)
            .await
            .default_provider,
    )
}

/// Whether `provider_id`'s CLI is actually usable here. Probes that one
/// adapter only — resolution must never wait on the slowest provider.
async fn provider_is_available(
    read_pool: &SqlitePool,
    cwd: Option<&Path>,
    profile: Option<&str>,
    provider_id: &str,
) -> Result<bool, SelectionError> {
    let Some(registered) = provider_registry().get(provider_id) else {
        return Ok(false);
    };
    let entry = provider_catalog_entry_live_for_models(read_pool, cwd, profile, registered)
        .await
        .map_err(AppError::from_profile)?;
    Ok(entry.status == crate::domain::agents::runtime::ProviderStatus::Available)
}

/// Only consult the resolved provider. A deferred selection is validated at launch.
async fn resolve_model(
    read_pool: &SqlitePool,
    cwd: Option<&Path>,
    agent_type: &str,
    provider_id: &str,
    feature_id: Option<i64>,
    profile: Option<&str>,
) -> Result<(String, SelectionOrigin), SelectionError> {
    let key = model_setting_key(agent_type);
    let stored = settings::resolve_setting_with_origin(read_pool, &key, feature_id, None).await?;

    if let Some((model_id, origin)) = stored {
        if let Some(model) =
            provider_model_catalog_entry(read_pool, cwd, provider_id, Some(&model_id), profile)
                .await?
        {
            return Ok((model.id, origin.into()));
        }
        tracing::info!(
            provider_id,
            model_id = %model_id,
            "stored model does not belong to the resolved provider; using the provider default"
        );
    }

    if let Some(model_id) = light_default(read_pool, cwd, agent_type, provider_id, profile).await? {
        return Ok((model_id, SelectionOrigin::ProviderDefault));
    }
    provider_model_catalog_entry(read_pool, cwd, provider_id, None, profile)
        .await?
        .map(|model| (model.id, SelectionOrigin::ProviderDefault))
        .ok_or_else(|| SelectionError::NoModelAvailable {
            provider_id: provider_id.to_string(),
        })
}

/// Naming a session takes a few words, not the provider's strongest model:
/// unless the user picked one, it runs on the provider's light model when the
/// live catalog of that profile lists it (a gateway profile may not serve it).
async fn light_default(
    read_pool: &SqlitePool,
    cwd: Option<&Path>,
    agent_type: &str,
    provider_id: &str,
    profile: Option<&str>,
) -> Result<Option<String>, SelectionError> {
    if agent_type != "auto_name" {
        return Ok(None);
    }
    let Some(registered) = provider_registry().get(provider_id) else {
        return Ok(None);
    };
    let Some(light_model) = registered.metadata().light_model() else {
        return Ok(None);
    };
    let catalog = provider_catalog_entry_live_for_models(read_pool, cwd, profile, registered)
        .await
        .map_err(AppError::from_profile)?;
    Ok(listed(light_model.to_string(), &catalog))
}

/// `model` when `catalog` lists it. A light model the provider retired is
/// absent from its live catalog: naming then keeps the default model instead
/// of failing on an unknown id.
fn listed(model: String, catalog: &ProviderCatalogEntry) -> Option<String> {
    catalog
        .models
        .iter()
        .any(|entry| entry.id == model)
        .then_some(model)
}

#[cfg(test)]
mod tests {
    use sqlx::SqlitePool;

    use crate::domain::agents::runtime::DEFAULT_PROVIDER;

    use super::{
        listed, provider_model_catalog_entry, provider_registry, resolve_model, resolve_provider,
        resolve_selection, SelectionOrigin,
    };

    /// Pool with a feature-level SQLite surface (features + feature_settings)
    /// and a projects table for project-file name resolution.
    async fn pool_with_feature(model: Option<&str>, provider: Option<&str>) -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query(
            r#"CREATE TABLE features (
                id INTEGER PRIMARY KEY,
                project_id INTEGER,
                model_session TEXT,
                agent_runtime_session TEXT
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL DEFAULT '/tmp')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE feature_settings (feature_id INTEGER NOT NULL, key TEXT NOT NULL, value TEXT, PRIMARY KEY(feature_id, key))",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO projects (id, name) VALUES (1, 'proj')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO features (id, project_id, model_session, agent_runtime_session) VALUES (7, 1, ?, ?)",
        )
        .bind(model)
        .bind(provider)
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    /// Whether the stored `claude_code` provider's CLI is probeable on this
    /// machine. The live catalog only lists available providers, so this is the
    /// same signal `resolve_provider` validates against.
    fn stored_provider_available(
        catalog: &crate::domain::agents::runtime::AgentCatalogResponse,
    ) -> bool {
        catalog
            .providers
            .iter()
            .any(|provider| provider.id == "claude_code")
    }

    /// The stored provider is honored with its Feature origin when its CLI is
    /// installed; when it is not, the fallback keeps a usable provider and
    /// reports the substitution instead of a dead selection.
    #[tokio::test]
    async fn feature_override_wins_and_reports_feature_origin() {
        let pool = pool_with_feature(None, Some("claude_code")).await;

        let selection = resolve_selection(&pool, None, "session", Some(7), None)
            .await
            .expect("resolvable");

        let catalog =
            crate::domain::agents::providers::provider_catalog_live_for_cwd(&pool, None, None)
                .await;

        if stored_provider_available(&catalog) {
            assert_eq!(selection.provider_id, "claude_code");
            assert_eq!(selection.provider_origin, SelectionOrigin::Feature);
        } else {
            assert_eq!(selection.provider_id, catalog.default_provider);
            assert_eq!(selection.provider_origin, SelectionOrigin::ProviderDefault);
        }
    }

    /// A stored provider that is a *known* provider must be honored when its CLI
    /// is installed, and dropped for the catalog default when it is not. The
    /// review case: `claude_code` stored in settings on a Codex/OpenCode-only
    /// machine must not be handed to a new session.
    #[tokio::test]
    async fn stored_provider_is_honored_only_when_its_cli_is_available() {
        let pool = pool_with_feature(None, Some("claude_code")).await;

        let (provider_id, origin) = resolve_provider(&pool, "session", Some(7), None, None, None)
            .await
            .unwrap();

        let catalog =
            crate::domain::agents::providers::provider_catalog_live_for_cwd(&pool, None, None)
                .await;

        if stored_provider_available(&catalog) {
            assert_eq!(provider_id, "claude_code");
            assert_eq!(origin, SelectionOrigin::Feature);
        } else {
            assert_eq!(provider_id, catalog.default_provider);
            assert_eq!(origin, SelectionOrigin::ProviderDefault);
        }
    }

    #[tokio::test]
    async fn unset_provider_falls_back_to_the_default_provider() {
        let pool = pool_with_feature(None, None).await;

        let selection = resolve_selection(&pool, None, "session", Some(7), None)
            .await
            .expect("resolvable");

        assert_eq!(selection.provider_id, DEFAULT_PROVIDER);
        assert_eq!(selection.provider_origin, SelectionOrigin::ProviderDefault);
    }

    /// The unset-provider fallback must agree with what `/api/agent-catalog`
    /// advertises — the live catalog's default — not simply the first
    /// registered provider. On a machine without Claude, resolving against the
    /// registry alone would hand new sessions a provider whose CLI is not
    /// installed.
    #[tokio::test]
    async fn unset_provider_falls_back_to_an_available_provider() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();

        let (provider_id, origin) = resolve_provider(&pool, "session", None, None, None, None)
            .await
            .unwrap();

        let catalog =
            crate::domain::agents::providers::provider_catalog_live_for_cwd(&pool, None, None)
                .await;

        assert_eq!(provider_id, catalog.default_provider);
        assert_eq!(origin, SelectionOrigin::ProviderDefault);
    }

    /// The invariant this whole change exists for: a stored model that does not
    /// belong to the resolved provider must never be returned. Pairing an
    /// opencode model id with claude_code is exactly the bug being fixed.
    #[tokio::test]
    async fn model_outside_the_resolved_provider_catalog_falls_back_to_its_default() {
        let pool = pool_with_feature(Some("lmstudio/qwen-3.6:35b-a3b"), Some("claude_code")).await;

        let selection = resolve_selection(&pool, None, "session", Some(7), None)
            .await
            .expect("resolvable");

        assert_eq!(selection.provider_id, "claude_code");
        assert_ne!(selection.model_id, "lmstudio/qwen-3.6:35b-a3b");
        assert_eq!(selection.model_origin, SelectionOrigin::ProviderDefault);
    }

    /// Naming takes the light model only from a catalog that lists it.
    #[test]
    fn the_light_model_counts_only_when_the_catalog_lists_it() {
        let mut catalog = crate::domain::agents::runtime::ProviderCatalogEntry::unavailable(
            "claude_code",
            "Claude",
            "probe failed",
        );
        assert_eq!(listed("haiku".to_string(), &catalog), None);

        catalog.models = vec![
            crate::domain::agents::runtime::ModelCatalogEntry::alias("opus", "Opus"),
            crate::domain::agents::runtime::ModelCatalogEntry::alias("haiku", "Haiku"),
        ];
        assert_eq!(
            listed("haiku".to_string(), &catalog).as_deref(),
            Some("haiku")
        );
    }

    /// Codex names on its cheapest model; a catalog that no longer lists it
    /// (model retired, gateway profile) leaves naming on the default model.
    #[test]
    fn a_retired_light_model_falls_back_to_the_default() {
        let codex = crate::domain::agents::codex::PROVIDER_ID;
        let light = provider_registry()
            .get(codex)
            .unwrap()
            .metadata()
            .light_model()
            .expect("Codex declares a light model")
            .to_string();
        assert_eq!(light, "gpt-6-luna");
        let mut catalog = crate::domain::agents::runtime::ProviderCatalogEntry::unavailable(
            codex,
            "Codex",
            "probe failed",
        );
        catalog.models = vec![crate::domain::agents::runtime::ModelCatalogEntry::alias(
            "gpt-6.2-sol",
            "GPT-6.2 Sol",
        )];
        assert_eq!(listed(light.clone(), &catalog), None);

        catalog
            .models
            .push(crate::domain::agents::runtime::ModelCatalogEntry::alias(
                "gpt-6-luna",
                "GPT-6 Luna",
            ));
        assert_eq!(listed(light, &catalog).as_deref(), Some("gpt-6-luna"));
        assert!(provider_registry().get("not_a_provider").is_none());
    }

    /// A naming model the user picked wins over the light model, and a
    /// session keeps the provider default.
    #[tokio::test]
    async fn a_picked_naming_model_wins_over_the_light_model() {
        let pool = pool_with_feature(None, None).await;
        sqlx::query(
            "INSERT INTO feature_settings (feature_id, key, value) VALUES (7, ?, 'sonnet')",
        )
        .bind(crate::domain::agents::runtime::model_setting_key(
            "auto_name",
        ))
        .execute(&pool)
        .await
        .unwrap();

        let naming = resolve_model(&pool, None, "auto_name", "claude_code", Some(7), None)
            .await
            .unwrap();
        let session = resolve_model(&pool, None, "session", "claude_code", None, None)
            .await
            .unwrap();

        assert_eq!(naming, ("sonnet".to_string(), SelectionOrigin::Feature));
        let provider_default = provider_model_catalog_entry(&pool, None, "claude_code", None, None)
            .await
            .unwrap()
            .expect("Claude default model");
        assert_eq!(
            session,
            (provider_default.id, SelectionOrigin::ProviderDefault)
        );
    }

    #[tokio::test]
    async fn unknown_provider_id_falls_back_to_the_default_provider() {
        let pool = pool_with_feature(None, Some("not_a_provider")).await;

        let selection = resolve_selection(&pool, None, "session", Some(7), None)
            .await
            .expect("resolvable");

        assert_eq!(selection.provider_id, DEFAULT_PROVIDER);
    }

    #[tokio::test]
    async fn an_invalid_default_profile_cannot_choose_another_provider() {
        let pool = pool_with_feature(None, None).await;
        crate::domain::settings_store::global_write_content(r#"{"claude_code_active_profile":[]}"#)
            .await
            .unwrap();
        let error = resolve_selection(&pool, None, "session", None, None)
            .await
            .unwrap_err();
        assert_eq!(
            error.code(),
            crate::domain::settings_store::file::SETTINGS_INVALID
        );
    }

    #[test]
    fn an_unreadable_selection_answers_422_with_the_cause() {
        use axum::response::IntoResponse;
        let source = crate::error::AppError::coded(
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            crate::domain::settings_store::file::SETTINGS_READ_FAILED,
            "boom",
        );
        let error = crate::error::AppError::from(super::SelectionError::from(source));
        assert!(error.to_string().contains("boom"), "{error}");
        assert_eq!(
            error.into_response().status(),
            axum::http::StatusCode::UNPROCESSABLE_ENTITY
        );
    }
}
