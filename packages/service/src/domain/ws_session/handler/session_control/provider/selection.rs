use crate::app_state::AppState;
use crate::domain::agents::adapter::{
    access_mode_wire, AgentRuntimeAdapter, PromptReceipts, RuntimeSpawnConfig,
};
use crate::domain::agents::permission_modes::{permission_mode_wire, resolve_permission_mode};
use crate::domain::agents::providers::{
    complete_live_entry, configured_access_mode, requested_or_default, RegisteredProvider,
};
use crate::domain::agents::selection::sidebar_workspace::SidebarWorkspace;
use crate::domain::settings::target_thinking_effort;
use crate::domain::ws_session::protocol::{ProviderSetOkPayload, ProviderSetPayload};
use crate::error::AppError;

use super::switch::{ProviderSetError, SwitchSnapshot};

pub(super) struct SwitchSelection {
    pub provider: String,
    pub runtime: RuntimeSpawnConfig,
    pub provider_changed: bool,
    pub receipts: PromptReceipts,
    pub permission_mode_wire: String,
}

pub(super) fn reply(
    provider: &str,
    runtime: &RuntimeSpawnConfig,
    receipts: PromptReceipts,
) -> ProviderSetOkPayload {
    let access_mode = runtime
        .access_mode
        .as_ref()
        .map(access_mode_wire)
        .map(str::to_string);

    ProviderSetOkPayload {
        provider: provider.to_string(),
        model: runtime.model.clone().unwrap_or_default(),
        profile: runtime.profile.clone(),
        runtime_overrides: runtime.overrides.clone(),
        thinking_effort: runtime.thinking_effort.clone(),
        fast_mode: runtime.fast_mode,
        supports_prompt_receipts: receipts.supported(),
        prompt_receipts_at_submission: receipts.at_submission(),
        codex_permission_mode: access_mode.clone(),
        access_mode,
    }
}

pub(super) async fn resolve(
    state: &AppState,
    registered: &RegisteredProvider,
    payload: &ProviderSetPayload,
    snapshot: SwitchSnapshot,
) -> Result<SwitchSelection, ProviderSetError> {
    let adapter = registered.adapter().as_adapter();
    let provider_changed = snapshot.provider != payload.provider;
    let previous_model = snapshot.model.clone();
    let feature_id = snapshot.feature_id;
    let mut runtime = snapshot.into_runtime();
    if provider_changed {
        let workspace = SidebarWorkspace::for_feature(&state.read_pool, feature_id)
            .await
            .map_err(|error| ProviderSetError::new(error.code(), error.to_string()))?;
        let profile = workspace
            .as_ref()
            .and_then(|workspace| workspace.profile_for(&payload.provider));
        reset_provider(adapter, profile, &mut runtime).await?;
    }
    let snapshot = adapter
        .model_snapshot(Some(&runtime.cwd), runtime.profile.as_deref())
        .await
        .map_err(|error| {
            let error = AppError::from_profile(error);
            ProviderSetError::new(error.code(), error.to_string())
        })?;
    let capabilities = snapshot.capabilities.ok_or_else(|| {
        ProviderSetError::new(
            "PROVIDER_MODE_DISCOVERY_FAILED",
            snapshot
                .entry
                .status_message
                .as_deref()
                .unwrap_or("model discovery failed"),
        )
    })?;
    if provider_changed {
        runtime.permission_mode = resolve_permission_mode(&capabilities, None);
        runtime.access_mode = if capabilities.access.is_some() {
            capabilities.access_mode(
                None,
                configured_access_mode(adapter)
                    .map_err(|error| ProviderSetError::new(error.code(), error.to_string()))?,
            )
        } else {
            None
        };
    }
    let requested_model = payload.model.as_deref().or_else(|| {
        (!provider_changed)
            .then_some(runtime.model.as_deref())
            .flatten()
    });
    let catalog = complete_live_entry(&state.read_pool, registered, snapshot.entry).await;
    let entry = requested_or_default(adapter, &catalog, requested_model);
    runtime.model = entry.as_ref().map(|entry| entry.id.clone());
    if provider_changed || runtime.model != previous_model {
        // A new provider/model resumes its last-used level, else its default,
        // exactly like a spawn without an explicit level.
        let effort = match entry.as_ref() {
            Some(entry) => target_thinking_effort(&state.read_pool, &payload.provider, entry)
                .await
                .map_err(|error| ProviderSetError::new(error.code(), error.to_string()))?,
            None => None,
        };
        runtime.thinking_effort = effort.clone();
        runtime.overrides.thinking_effort = effort;
    }
    if adapter.supports_profile_config_inheritance() {
        record_explicit_model(&mut runtime, payload.model.as_deref());
        // An unavailable CLI must not make a provider impossible to select.
        // A usable catalog, however, requires the effective configuration too.
        if runtime.model.is_some() {
            let effective = adapter
                .resolve_profile_effective_config(
                    runtime.profile.as_deref(),
                    &runtime.cwd,
                    &runtime.overrides,
                )
                .await
                .map_err(|error| {
                    ProviderSetError::new("PROFILE_CONFIG_ERROR", error.to_string())
                })?;
            runtime.model = effective.model;
            runtime.thinking_effort = effective.thinking_effort;
            runtime.fast_mode = effective.fast_mode;
        }
    }
    let mode_wire = runtime
        .permission_mode
        .as_ref()
        .map(permission_mode_wire)
        .unwrap_or_else(|| capabilities.default_mode.into_owned());
    Ok(SwitchSelection {
        provider: payload.provider.clone(),
        runtime,
        provider_changed,
        receipts: capabilities.receipts,
        permission_mode_wire: mode_wire,
    })
}

async fn reset_provider(
    adapter: &dyn AgentRuntimeAdapter,
    profile: Option<&str>,
    runtime: &mut RuntimeSpawnConfig,
) -> Result<(), ProviderSetError> {
    let profile = adapter
        .resolve_profile_for_selection(profile, &runtime.cwd)
        .await
        .map_err(|error| {
            let error = AppError::from_profile(error);
            ProviderSetError::new(error.coded_error_or("PROFILE_ERROR"), error.to_string())
        })?;
    runtime.profile = profile.as_ref().map(|profile| profile.identity.clone());
    runtime.env = profile
        .as_ref()
        .map(|profile| profile.env.clone())
        .filter(|env| !env.is_empty());
    runtime.env_unset = profile
        .as_ref()
        .map(|profile| profile.env_unset.clone())
        .unwrap_or_default();
    runtime.profile_revision = profile.as_ref().map(|profile| profile.revision.clone());
    runtime.profile_state_identity = profile.and_then(|profile| profile.state_identity);
    runtime.overrides = Default::default();
    runtime.thinking_effort = None;
    runtime.fast_mode = false;
    runtime.allow_bypass_permissions = false;
    Ok(())
}

fn record_explicit_model(runtime: &mut RuntimeSpawnConfig, requested_model: Option<&str>) {
    if requested_model.is_some() {
        runtime.overrides.model = runtime.model.clone();
    }
}

#[cfg(test)]
mod tests {
    use super::record_explicit_model;
    use crate::domain::agents::adapter::{RuntimeConfigOverrides, RuntimeSpawnConfig};

    #[test]
    fn explicit_model_is_launch_override_without_resetting_other_overrides() {
        let mut runtime = RuntimeSpawnConfig {
            model: Some("selected-codex-model".into()),
            overrides: RuntimeConfigOverrides {
                model: Some("old-model".into()),
                thinking_effort: Some("high".into()),
                fast_mode: Some(false),
            },
            ..Default::default()
        };
        record_explicit_model(&mut runtime, Some("selected-codex-model"));
        assert_eq!(
            runtime.overrides.model.as_deref(),
            Some("selected-codex-model")
        );
        assert_eq!(runtime.overrides.thinking_effort.as_deref(), Some("high"));
        assert_eq!(runtime.overrides.fast_mode, Some(false));
    }

    #[test]
    fn inferred_default_remains_inherited() {
        let mut runtime = RuntimeSpawnConfig {
            model: Some("native-default".into()),
            ..Default::default()
        };
        record_explicit_model(&mut runtime, None);
        assert!(runtime.overrides.model.is_none());
    }
}
