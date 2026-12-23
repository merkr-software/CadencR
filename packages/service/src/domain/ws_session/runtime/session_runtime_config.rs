use crate::domain::agents::adapter::{RuntimePermissionMode, RuntimeSpawnConfig};
use crate::domain::agents::providers::bypass_permission_opt_in;
use crate::domain::agents::selection::sidebar_workspace::SidebarWorkspace;
use crate::domain::ws_session::persistence::{SessionRow, WsSessionPersistence};
use crate::error::AppError;

use super::default_permission_mode;

/// Read settings and persist a provider-selected default profile independently.
#[derive(bon::Builder)]
pub(in crate::domain::ws_session) struct RuntimeSettingsContext<'a> {
    read_pool: &'a sqlx::SqlitePool,
    write_pool: &'a sqlx::SqlitePool,
    /// Save a provider-selected default profile on a row that has none. Off
    /// for `session.init`, which saves it only once its handle is installed.
    #[builder(default = true)]
    persist_default_profile: bool,
}

pub(in crate::domain::ws_session) struct InitialProfileSelection {
    name: Option<String>,
    pub persist: bool,
}

/// The held profile wins, including the legacy profile of a resumed thread.
/// Only a new thread can take the current sidebar workspace's preference.
pub(in crate::domain::ws_session) fn initial_profile_selection(
    provider: &str,
    row: Option<&SessionRow>,
    workspace: Option<&SidebarWorkspace>,
) -> Result<InitialProfileSelection, AppError> {
    let runtime_session_id = row.and_then(|row| row.runtime_session_id.as_deref());
    let persisted = persisted_profile_selection(
        provider,
        row.and_then(|row| row.profile.as_deref()),
        runtime_session_id,
    )?;
    let prefer_workspace = runtime_session_id.is_none().then_some(workspace).flatten();
    Ok(InitialProfileSelection {
        persist: persisted.is_none(),
        name: persisted.or_else(|| {
            prefer_workspace
                .and_then(|workspace| workspace.profile_for(provider))
                .map(str::to_string)
        }),
    })
}

pub(in crate::domain::ws_session) async fn apply_provider_settings(
    context: &RuntimeSettingsContext<'_>,
    db_session_id: i64,
    provider: &str,
    selection: &InitialProfileSelection,
    runtime_config: &mut RuntimeSpawnConfig,
) -> Result<Option<String>, AppError> {
    let adapter = crate::domain::agents::providers::runtime_adapter(provider)
        .ok_or_else(|| AppError::BadRequest(format!("provider '{provider}' is not available")))?;
    let resolved = adapter
        .resolve_profile(selection.name.as_deref(), &runtime_config.cwd)
        .await
        .map_err(AppError::from_profile)?;
    if let Some(profile) = resolved {
        runtime_config.profile = Some(profile.identity.clone());
        runtime_config.env = (!profile.env.is_empty()).then_some(profile.env);
        runtime_config.env_unset = profile.env_unset;
        runtime_config.profile_revision = Some(profile.revision);
        runtime_config.profile_state_identity = profile.state_identity;
        if selection.persist && context.persist_default_profile {
            WsSessionPersistence::update_profile_static(
                context.write_pool,
                db_session_id,
                &profile.identity,
            )
            .await?;
        }
    }

    Ok(runtime_config.profile.clone())
}

/// Apply the provider's scoped bypass opt-in. Kept apart from the profile work
/// so a failed read reaches the caller as a settings error, not a profile one.
pub(in crate::domain::ws_session) async fn apply_bypass_opt_in(
    context: &RuntimeSettingsContext<'_>,
    project_id: i64,
    feature_id: i64,
    db_session_id: i64,
    provider: &str,
    runtime_config: &mut RuntimeSpawnConfig,
) -> Result<(), AppError> {
    let Some(adapter) = crate::domain::agents::providers::runtime_adapter(provider) else {
        return Ok(());
    };
    let Some(allow_bypass_permissions) = bypass_permission_opt_in(
        &*adapter,
        context.read_pool,
        Some(feature_id),
        Some(project_id),
    )
    .await?
    else {
        return Ok(());
    };

    runtime_config.allow_bypass_permissions = allow_bypass_permissions;

    if !allow_bypass_permissions
        && runtime_config.permission_mode == Some(RuntimePermissionMode::BypassPermissions)
    {
        tracing::warn!(
            db_session_id,
            feature_id,
            "bypassPermissions requested without provider bypass opt-in; \
             downgrading to provider default"
        );
        runtime_config.permission_mode = Some(default_permission_mode(provider));
    }
    Ok(())
}

fn persisted_profile_selection(
    provider: &str,
    persisted_profile: Option<&str>,
    runtime_session_id: Option<&str>,
) -> Result<Option<String>, AppError> {
    if let Some(profile) = persisted_profile {
        return Ok(Some(profile.to_string()));
    }
    if runtime_session_id.is_none() {
        return Ok(None);
    }
    let adapter = crate::domain::agents::providers::runtime_adapter(provider)
        .ok_or_else(|| AppError::BadRequest(format!("provider '{provider}' is not available")))?;
    if !adapter.supports_profile_config_inheritance() {
        return Ok(None);
    }
    Ok(adapter.default_profile_id().map(str::to_string))
}
